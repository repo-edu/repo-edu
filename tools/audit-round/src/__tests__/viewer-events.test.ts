import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { stripVTControlCharacters } from "node:util"
import { execa } from "execa"
import { runAssistantPhase } from "../assistant.js"
import { interruptedMessage } from "../assistant-process.js"
import { observedOutput } from "../feedback.js"
import { writeFileAuditRecord } from "../file-audit-records.js"
import { multiFileRoundRun, runMultiFileRound } from "../file-audit-round.js"
import { fileAuditFolder, fileAuditLabel } from "../file-target.js"
import {
  implementationIdentity,
  implementationRun,
} from "../implement-output.js"
import {
  auditOutcomeSummary,
  designOutcomeSummary,
  fixOutcomeSummary,
  mergeOutcomeSummary,
  phaseOutcomeSummary,
  pickOutcomeSummary,
  rebutOutcomeSummary,
  ruleOutcomeSummary,
  tryReportOutcomeSummary,
  vetOutcomeSummary,
} from "../phase-outcome.js"
import {
  readFileAuditRoundData,
  roundDataFilename,
  writeRoundData,
} from "../round-data-files.js"
import { phaseFilename } from "../round-paths.js"
import { RunClock } from "../run-clock.js"
import type { RoundSettings } from "../settings.js"
import { type TerminalWriteMode, terminalLineKind } from "../terminal.js"
import {
  auditorLaneId,
  slotPhaseGroupKey,
  ViewerRunEmitter,
} from "../viewer-events.js"
import { resolveViewerCacheRoot, viewerSocketPath } from "../viewer-host.js"
import {
  DEFAULT_LANE_ID,
  VIEWER_URL,
  type ViewerEvent,
  type ViewerSink,
  viewerEventSchema,
  viewerRequestSchema,
  viewerRunEntrySchema,
} from "../viewer-protocol.js"
import { input as assistantInput } from "./assistant-fixture.js"
import {
  closeRun,
  pinned,
  RoundOutput,
  roundRun,
  runCommand,
  singleAuditorSettings,
  splitAuditorSettings,
  testFixer,
  testSettings,
} from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import {
  finishedFix,
  finishedPhase,
  fixture,
  phaseStream,
  recorded,
  releases,
  reply,
  testContext,
  testSetup,
} from "./helpers.js"
import {
  auditFixture,
  fixtureFinding,
  roundFixture,
  vetFixture,
} from "./round-fixture.js"
import {
  clean,
  commitAll as commitSplitAll,
  completed,
  moveDesign,
  picked,
  source as splitSourceFile,
} from "./split-fixture.js"
import {
  linesOf,
  noSplitDesign,
  splitNextFixture,
  writeSources,
} from "./split-next-fixture.js"

function validatedCollector(): {
  readonly events: ViewerEvent[]
  readonly sink: ViewerSink
} {
  const events: ViewerEvent[] = []
  return {
    events,
    sink: {
      emit(event) {
        events.push(viewerEventSchema.parse(event))
      },
    },
  }
}

test("viewer-protocol exports fixed URL, strict schemas and zero Node built-ins, and viewer-host resolves cache root and socket path", async () => {
  assert.equal(VIEWER_URL, "http://127.0.0.1:4317")
  assert.equal(resolveViewerCacheRoot("/custom/cache"), "/custom/cache")
  assert.equal(
    resolveViewerCacheRoot(undefined, { XDG_CACHE_HOME: "/xdg-cache" }),
    "/xdg-cache/audit-round",
  )
  assert.equal(
    viewerSocketPath("/xdg-cache/audit-round"),
    "/xdg-cache/audit-round/viewer.sock",
  )

  const protocolSource = await readFile(
    new URL("../viewer-protocol.ts", import.meta.url),
    "utf8",
  )
  assert.doesNotMatch(protocolSource, /["']node:/)

  const entry = viewerRunEntrySchema.parse({
    runId: "run-1",
    command: "audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    status: "awaiting-ruling",
    startedAt: 1000,
    endedAt: null,
    waitingRulings: [
      {
        target: "try-demo-1",
        title: "Seed build of demo",
        laneId: "chain-1",
        roundId: "build-1-1",
        slotKey: "implement 1",
      },
    ],
  })
  assert.equal(entry.status, "awaiting-ruling")
  assert.throws(() =>
    viewerRunEntrySchema.parse({ ...entry, status: "unknown-status" }),
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      type: "run-started",
      runId: "",
      timestamp: 1000,
      command: "audit-round",
      commandKind: "round",
      target: "x",
      title: "x",
    }),
  )
  const legacyRunStarted = viewerEventSchema.parse({
    type: "run-started",
    runId: "run-1",
    timestamp: 1000,
    command: "audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
  })
  assert.deepEqual(
    legacyRunStarted.type === "run-started" ? legacyRunStarted.continues : null,
    [],
  )
  const continuingRunStarted = viewerEventSchema.parse({
    type: "run-started",
    runId: "run-2",
    timestamp: 1000,
    command: "audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: ["try-demo-1", "try-demo-2"],
  })
  assert.deepEqual(
    continuingRunStarted.type === "run-started"
      ? continuingRunStarted.continues
      : null,
    ["try-demo-1", "try-demo-2"],
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      type: "run-started",
      runId: "run-2",
      timestamp: 1000,
      command: "audit-round round demo",
      commandKind: "round",
      target: "demo",
      title: "Audit round of demo",
      continues: [""],
    }),
  )

  const legacyRoundStarted = viewerEventSchema.parse({
    type: "round-started",
    runId: "run-1",
    timestamp: 1005,
    laneId: "default",
    roundId: "round-1",
    name: "Audit round",
    title: "Plan audit of demo",
    label: "detail R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/round-1.log",
    markdownPath: "/tmp/round-1.md",
    phases: [],
  })
  assert.equal(
    legacyRoundStarted.type === "round-started"
      ? legacyRoundStarted.stopAfter
      : null,
    false,
  )
  const stoppableRoundStarted = viewerEventSchema.parse({
    type: "round-started",
    runId: "run-1",
    timestamp: 1006,
    laneId: "default",
    roundId: "round-2",
    name: "Audit round",
    title: "Plan audit of demo",
    label: "detail R2",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/round-2.log",
    markdownPath: "/tmp/round-2.md",
    phases: [],
    stopAfter: true,
  })
  assert.equal(
    stoppableRoundStarted.type === "round-started"
      ? stoppableRoundStarted.stopAfter
      : null,
    true,
  )

  const stopRequested = viewerEventSchema.parse({
    type: "stop-requested",
    runId: "run-1",
    timestamp: 1007,
  })
  assert.equal(stopRequested.type, "stop-requested")
  assert.throws(() =>
    viewerEventSchema.parse({
      type: "stop-requested",
      runId: "run-1",
      timestamp: 1007,
      roundId: "round-1",
    }),
  )

  assert.deepEqual(viewerRequestSchema.parse({ type: "stop-after-round" }), {
    type: "stop-after-round",
  })
  assert.throws(() =>
    viewerRequestSchema.parse({ type: "stop-after-round", extra: true }),
  )
  assert.throws(() => viewerRequestSchema.parse({ type: "cancel" }))

  const keptSlot = viewerEventSchema.parse({
    type: "slot-kept",
    runId: "run-2",
    timestamp: 1010,
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    phaseGroupKey: "audit",
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    reportPath: "/evidence/audit-2.otx.md",
    outcome: "2 findings: B1 C1",
  })
  assert.equal(keptSlot.type, "slot-kept")
  assert.deepEqual(
    keptSlot.type === "slot-kept"
      ? {
          laneId: keptSlot.laneId,
          slotKey: keptSlot.slotKey,
          auditor: keptSlot.auditor,
          phaseGroupKey: keptSlot.phaseGroupKey,
          selection: keptSlot.selection,
          reportPath: keptSlot.reportPath,
          outcome: keptSlot.outcome,
        }
      : null,
    {
      laneId: "chain-1",
      slotKey: "audit 2",
      auditor: 2,
      phaseGroupKey: "audit",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      reportPath: "/evidence/audit-2.otx.md",
      outcome: "2 findings: B1 C1",
    },
  )
  assert.throws(() => {
    const { auditor: _auditor, ...withoutAuditor } = keptSlot as Record<
      string,
      unknown
    >
    return viewerEventSchema.parse(withoutAuditor)
  })
  assert.throws(() => {
    const { outcome: _outcome, ...withoutOutcome } = keptSlot as Record<
      string,
      unknown
    >
    return viewerEventSchema.parse(withoutOutcome)
  })
  assert.throws(() =>
    viewerEventSchema.parse({
      ...(keptSlot as object),
      phase: "vet",
    }),
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      ...(keptSlot as object),
      phaseGroupKey: "",
    }),
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      ...(keptSlot as object),
      reportPath: "",
    }),
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      ...(keptSlot as object),
      extra: true,
    }),
  )

  const slotOutcome = viewerEventSchema.parse({
    type: "slot-outcome",
    runId: "run-2",
    timestamp: 1015,
    laneId: null,
    roundId: "round-1",
    slotKey: "fix",
    outcome: "3 kept, 1 dropped",
  })
  assert.equal(slotOutcome.type, "slot-outcome")
  assert.throws(() =>
    viewerEventSchema.parse({
      ...(slotOutcome as object),
      outcome: "",
    }),
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      ...(slotOutcome as object),
      outcome: null,
    }),
  )

  for (const status of ["building", "auditing"] as const) {
    const chainStatus = viewerEventSchema.parse({
      type: "lane-updated",
      runId: "run-2",
      timestamp: 1020,
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: "/tmp/copy-1",
      status,
    })
    assert.equal(
      chainStatus.type === "lane-updated" ? chainStatus.status : null,
      status,
    )
  }
  assert.throws(() =>
    viewerEventSchema.parse({
      type: "run-finished",
      runId: "run-1",
      timestamp: 2000,
      status: "awaiting-ruling",
      exitCode: 0,
      elapsedMs: 1000,
    }),
  )

  const legacySlotStarted = viewerEventSchema.parse({
    type: "slot-started",
    runId: "run-1",
    timestamp: 1000,
    laneId: "default",
    roundId: "round-1",
    slotKey: "vet gbx",
    phase: "vet",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh" },
    mode: "fresh",
    reportPath: "/evidence/vet.md",
    clock: { slotMs: 0, spanLabel: "round", spanMs: 0, runMs: 0 },
  })
  assert.equal(legacySlotStarted.type, "slot-started")
  assert.equal(
    legacySlotStarted.type === "slot-started"
      ? legacySlotStarted.auditor
      : "bad",
    null,
  )
  assert.throws(() => {
    const { auditor: _auditor, ...withoutAuditor } =
      legacySlotStarted as Record<string, unknown>
    return viewerEventSchema.parse(withoutAuditor)
  })
  assert.deepEqual(
    legacySlotStarted.type === "slot-started"
      ? legacySlotStarted.selection
      : null,
    { model: "gemini-4-neon", effort: "xhigh", tag: null },
  )
  assert.equal(
    legacySlotStarted.type === "slot-started"
      ? legacySlotStarted.phaseGroupKey
      : "bad",
    undefined,
  )

  const groupedSlotStarted = viewerEventSchema.parse({
    type: "slot-started",
    runId: "run-1",
    timestamp: 1050,
    laneId: "chain-1",
    roundId: "chain-1-round-2",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    phaseGroupKey: "audit",
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
    mode: "fresh",
    reportPath: "/evidence/audit-1.md",
    clock: { slotMs: 0, spanLabel: "chain 1", spanMs: 0, runMs: 0 },
  })
  assert.equal(
    groupedSlotStarted.type === "slot-started"
      ? groupedSlotStarted.auditor
      : null,
    1,
  )
  assert.equal(
    groupedSlotStarted.type === "slot-started"
      ? groupedSlotStarted.phaseGroupKey
      : null,
    "audit",
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      ...(groupedSlotStarted as object),
      phaseGroupKey: "",
    }),
  )
  assert.equal(auditorLaneId(2), "auditor-2")
  assert.equal(slotPhaseGroupKey("audit", "audit 1", false), "audit 1")
  assert.equal(slotPhaseGroupKey("audit", "audit 1", true), "audit")
  assert.equal(slotPhaseGroupKey("vet", "vet 1 gbh", true), "vet")
  assert.equal(slotPhaseGroupKey("rebut", "rebut 2", true), "rebut")
  assert.equal(slotPhaseGroupKey("rule", "rule 2", true), "rule")
  assert.equal(slotPhaseGroupKey("merge", "merge", true), "merge")
  assert.equal(slotPhaseGroupKey("step", "pnpm check"), "step:pnpm check")

  const legacyModel = viewerEventSchema.parse({
    type: "model",
    runId: "run-1",
    timestamp: 1100,
    laneId: "default",
    roundId: "round-1",
    slotKey: "vet gbx",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh" },
    clock: { slotMs: 100, spanLabel: "round", spanMs: 100, runMs: 100 },
  })
  assert.equal(legacyModel.type, "model")
  assert.deepEqual(
    legacyModel.type === "model" ? legacyModel.selection : null,
    { model: "gemini-4-neon", effort: "xhigh", tag: null },
  )

  assert.throws(() =>
    viewerEventSchema.parse({
      type: "model",
      runId: "run-1",
      timestamp: 1100,
      laneId: "default",
      roundId: "round-1",
      slotKey: "vet gbx",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "bad" },
      clock: { slotMs: 100, spanLabel: "round", spanMs: 100, runMs: 100 },
    }),
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      type: "model",
      runId: "run-1",
      timestamp: 1100,
      laneId: "default",
      roundId: "round-1",
      slotKey: "vet gbx",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", extra: 1 },
      clock: { slotMs: 100, spanLabel: "round", spanMs: 100, runMs: 100 },
    }),
  )

  const roundLaneUpdate = viewerEventSchema.parse({
    type: "lane-updated",
    runId: "run-1",
    timestamp: 1150,
    laneId: "auditor-1",
    roundId: "round-1",
    kind: "auditor",
    index: 1,
    label: "Auditor 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "high",
    worktreePath: null,
    status: "in-progress",
  })
  assert.equal(
    roundLaneUpdate.type === "lane-updated" ? roundLaneUpdate.roundId : null,
    "round-1",
  )
  const runWideLaneUpdate = viewerEventSchema.parse({
    type: "lane-updated",
    runId: "run-1",
    timestamp: 1150,
    laneId: "default",
    roundId: null,
    kind: "default",
    index: 1,
    label: "demo",
    assistant: null,
    model: null,
    effort: null,
    worktreePath: null,
    status: "in-progress",
  })
  assert.equal(
    runWideLaneUpdate.type === "lane-updated"
      ? runWideLaneUpdate.roundId
      : "bad",
    null,
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      type: "lane-updated",
      runId: "run-1",
      timestamp: 1150,
      laneId: "auditor-1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      worktreePath: null,
      status: "in-progress",
    }),
  )
  assert.throws(() =>
    viewerEventSchema.parse({
      type: "lane-updated",
      runId: "run-1",
      timestamp: 1150,
      laneId: "auditor-1",
      roundId: "",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      worktreePath: null,
      status: "in-progress",
    }),
  )
})

test("RoundOutput classifies terminal line kinds, streams unheld vet text and unconditional tools, tracks RunClock readings and emits supplied ruling text", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10_000 })
  const writes: { readonly text: string; readonly mode?: TerminalWriteMode }[] =
    []
  const { events, sink } = validatedCollector()
  const emitter = new ViewerRunEmitter("run-unit", Date.now, sink)
  const run = await roundRun(
    { ...testSetup(f.root), plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  const rulingFile = join(f.root, "ruling.md")

  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    verbose: false,
    viewer: emitter,
    terminal: {
      write(text, mode) {
        writes.push({ text, mode })
      },
      status() {},
      clear() {},
    },
  })
  t.after(() => output.close())

  // Opening box is milestone; models table is detail.
  assert.equal(terminalLineKind(writes[0]?.mode), "milestone")
  assert.match(writes[0]?.text ?? "", /Implementation audit of/)
  assert.equal(terminalLineKind(writes[1]?.mode), "detail")
  assert.match(writes[1]?.text ?? "", /audit\s+codex/)

  const roundStarted = events.find((event) => event.type === "round-started")
  assert.ok(roundStarted && roundStarted.type === "round-started")
  assert.equal(roundStarted.laneId, DEFAULT_LANE_ID)
  assert.equal(roundStarted.label, "S1 R1")
  assert.equal(roundStarted.spanLabel, "round")
  assert.ok(roundStarted.phases.length > 0)

  // Vet slot holds plain terminal and transcript prose until finish, but streams text immediately to viewer.
  t.mock.timers.tick(5_000)
  const vetRecorder = await output.phase.start(
    {
      phase: "vet",
      findings: [],
      assistant: "claude",
      model: pinned("claude"),
      ...testContext(f.root),
      arguments: [run.documents.report, run.documents.vets[0]],
      sessionId: null,
    },
    "vet prompt",
  )
  const vetStartEvent = events.find(
    (event) => event.type === "slot-started" && event.phase === "vet",
  )
  assert.ok(vetStartEvent && vetStartEvent.type === "slot-started")
  assert.deepEqual(vetStartEvent.selection, {
    model: "claude-opus-5",
    effort: "high",
    tag: "abh",
  })
  assert.equal(vetStartEvent.reportPath, run.documents.vets[0])
  assert.equal(vetStartEvent.clock.slotMs, 0)
  assert.equal(vetStartEvent.clock.spanMs, 5_000)
  assert.equal(vetStartEvent.clock.runMs, 5_000)

  t.mock.timers.tick(2_000)
  await vetRecorder.observe({ type: "session", sessionId: "vet-sess" })
  await vetRecorder.observe({
    type: "model",
    selection: { model: "claude-opus-5", effort: "high" },
  })
  const vetModelEvent = events.find(
    (event) =>
      event.type === "model" && event.slotKey === vetStartEvent.slotKey,
  )
  assert.ok(vetModelEvent && vetModelEvent.type === "model")
  assert.deepEqual(vetModelEvent.selection, {
    model: "claude-opus-5",
    effort: "high",
    tag: "abh",
  })
  await vetRecorder.observe({
    type: "context",
    tokens: 12_000,
    window: 200_000,
  })
  // Tool line emits to viewer even with verbose=false and without 160-char truncation.
  const longInvocation = `Read ${"a".repeat(200)}.ts`
  await vetRecorder.observe({
    type: "tool",
    invocation: longInvocation,
    detail: null,
    stage: "started",
  })
  assert.ok(
    !writes.some((entry) => entry.text.includes(longInvocation.slice(0, 40))),
    "verbose=false must not print tool lines to terminal",
  )
  const toolEvent = events.find((event) => event.type === "tool")
  assert.ok(toolEvent && toolEvent.type === "tool")
  assert.equal(toolEvent.invocation, longInvocation)
  assert.equal(toolEvent.stepMs, 2_000)
  assert.deepEqual(toolEvent.context, { tokens: 12_000, window: 200_000 })
  assert.equal(toolEvent.contextDelta, null)

  await vetRecorder.observe({ type: "diagnostic", text: "stderr line" })
  await vetRecorder.observe({ type: "compaction" })
  await vetRecorder.observe({
    type: "text",
    text: "Live vet prose before finish.",
  })

  // Plain terminal and .md transcript have NOT received the held vet text yet,
  // while the viewer already received the live text event.
  assert.ok(
    !writes.some((entry) =>
      entry.text.includes("Live vet prose before finish."),
    ),
  )
  assert.doesNotMatch(
    await readFile(output.paths.markdown, "utf8"),
    /Live vet prose before finish\./,
  )
  const textEventsBeforeFinish = events.filter((event) => event.type === "text")
  assert.equal(textEventsBeforeFinish.length, 1)
  assert.equal(textEventsBeforeFinish[0]?.text, "Live vet prose before finish.")

  await vetRecorder.finish({ status: "finished", sessionId: "vet-sess" })
  vetRecorder.release()

  // After finish, plain terminal and transcript flushed the held vet text once,
  // and viewer did not receive a duplicate text event.
  assert.equal(events.filter((event) => event.type === "text").length, 1)
  assert.ok(
    writes.some(
      (entry) =>
        entry.text === "Live vet prose before finish." &&
        entry.mode === "markdown" &&
        terminalLineKind(entry.mode) === "detail",
    ),
  )
  assert.match(
    await readFile(output.paths.markdown, "utf8"),
    /Live vet prose before finish\./,
  )

  // Check terminal line kinds on key writes:
  const findWrite = (pattern: RegExp) =>
    writes.find((entry) => pattern.test(entry.text))
  assert.equal(
    terminalLineKind(findWrite(/starting claude/)?.mode),
    "milestone",
  )
  assert.equal(terminalLineKind(findWrite(/session vet-sess/)?.mode), "detail")
  assert.equal(
    terminalLineKind(findWrite(/claude claude-opus-5 high/)?.mode),
    "detail",
  )
  assert.equal(terminalLineKind(findWrite(/stderr line/)?.mode), "detail")
  assert.equal(
    terminalLineKind(findWrite(/^Warning: The vet .* compacted\./)?.mode),
    "milestone",
  )
  assert.equal(terminalLineKind(findWrite(/\] finished$/)?.mode), "milestone")

  // Ruling wait excludes user wait time from RunClock and emits the supplied ruling text.
  output.beginRuling(
    {
      target: "example",
      title: output.title,
      ruling: rulingFile,
      reports: [run.documents.report, run.documents.vets[0]],
      fixerSide: "auditor",
      questions: [],
      panel: ["abh"],
    },
    "# Ruling\n\nPick option A or B.\n",
  )
  t.mock.timers.tick(10 * 60_000)
  output.endRuling(reply("Choose option A."))

  const rulingRequested = events.find(
    (event) => event.type === "ruling-requested",
  )
  assert.ok(rulingRequested && rulingRequested.type === "ruling-requested")
  assert.equal(rulingRequested.rulingText, "# Ruling\n\nPick option A or B.\n")
  assert.equal(rulingRequested.slotKey, vetStartEvent.slotKey)
  const rulingAnswered = events.find(
    (event) => event.type === "ruling-answered",
  )
  assert.ok(rulingAnswered && rulingAnswered.type === "ruling-answered")
  assert.equal(rulingAnswered.target, "example")
  assert.equal(rulingAnswered.answered, true)
  assert.equal(rulingAnswered.summary, "Choose option A.")

  // Next slot's span/run clock excluded the 10-minute ruling wait.
  await output.step(
    "pnpm check",
    async () => {
      t.mock.timers.tick(3_000)
      return "passed"
    },
    (value) => value,
  )
  const stepStartEvent = events.find(
    (event) => event.type === "slot-started" && event.slotKey === "pnpm check",
  )
  assert.ok(stepStartEvent && stepStartEvent.type === "slot-started")
  assert.equal(stepStartEvent.selection, null)

  const stepFinished = events.find(
    (event) => event.type === "slot-finished" && event.slotKey === "pnpm check",
  )
  assert.ok(stepFinished && stepFinished.type === "slot-finished")
  assert.equal(stepFinished.outcome, "passed")
  assert.equal(stepFinished.clock.slotMs, 3_000)
  assert.equal(stepFinished.clock.spanMs, 10_000)
  assert.equal(stepFinished.clock.runMs, 10_000)

  // Watch document logs a plain grade line, emits a coloured grade milestone before detail Markdown, and attaches grade to `report`.
  output.watchDocument("# Watch\n\nGreen.", "/evidence/watch.md", "red")
  assert.equal(writes.at(-2)?.text, "[watch] grade: red")
  assert.equal(writes.at(-2)?.mode, "grade:red")
  assert.equal(terminalLineKind(writes.at(-2)?.mode), "milestone")
  assert.equal(terminalLineKind(writes.at(-1)?.mode), "detail")
  const watchReport = events.find(
    (event) => event.type === "report" && event.kind === "watch",
  )
  assert.ok(watchReport && watchReport.type === "report")
  assert.equal(watchReport.path, "/evidence/watch.md")
  assert.equal(watchReport.content, "# Watch\n\nGreen.")
  assert.equal(watchReport.grade, "red")
  const logAfterWatch = await readFile(run.paths.log, "utf8")
  assert.ok(logAfterWatch.includes("[watch] grade: red"))
  assert.equal(stripVTControlCharacters(logAfterWatch), logAfterWatch)
})

test("RoundOutput emits capability tags on audit slot-started and model feedback events", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 20_000 })
  const { events, sink } = validatedCollector()
  const emitter = new ViewerRunEmitter("run-tags", Date.now, sink)
  const run = await roundRun(
    { ...testSetup(f.root), plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    viewer: emitter,
    terminal: {
      write() {},
      status() {},
      clear() {},
    },
  })
  t.after(() => output.close())

  const auditRecorder = await output.phase.start(
    {
      phase: "audit",
      assistant: "codex",
      model: pinned("codex"),
      ...testContext(f.root),
      reportScope: { target: "example", planPhase: null, heads: [] },
      arguments: [run.documents.report, "example.md", "1"],
      sessionId: null,
    },
    "audit prompt",
  )
  await auditRecorder.observe({
    type: "model",
    selection: { model: "gpt-6-astra", effort: "xhigh" },
  })
  await auditRecorder.observe({
    type: "model",
    selection: { model: "gpt-6-astra", effort: null },
  })
  await auditRecorder.finish({
    status: "finished",
    sessionId: "audit-sess",
  })
  auditRecorder.release()

  const auditStart = events.find(
    (event) => event.type === "slot-started" && event.phase === "audit",
  )
  assert.ok(auditStart && auditStart.type === "slot-started")
  assert.deepEqual(auditStart.selection, {
    model: "gpt-5.6-sol",
    effort: "high",
    tag: "obh",
  })

  const modelEvents = events.filter((event) => event.type === "model")
  assert.equal(modelEvents.length, 2)
  assert.deepEqual(modelEvents[0]?.selection, {
    model: "gpt-6-astra",
    effort: "xhigh",
    tag: "otx",
  })
  assert.deepEqual(modelEvents[1]?.selection, {
    model: "gpt-6-astra",
    effort: null,
    tag: null,
  })
})

test("parallel seed-try emits lane, build, chain, vetter, ruling, notice and try-report events", async (t) => {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
    true,
  )
  const seedSource = "packages/application/src/create-handler.ts"
  const seedName = "create-result"
  await mkdir(join(f.repoRoot, "packages/application/src"), { recursive: true })
  await mkdir(join(f.repoRoot, "tools/architecture-check/src"), {
    recursive: true,
  })
  await writeFile(
    join(f.repoRoot, "tools/architecture-check/src/area-model.json"),
    JSON.stringify({
      schemaVersion: 1,
      areas: [
        {
          id: "pkg-application",
          name: "Application package",
          kind: "partition",
          members: [{ type: "pattern", path: "^packages/application/src/" }],
        },
      ],
    }),
  )
  await writeFile(
    join(f.repoRoot, seedSource),
    "export const create = () => true\n",
  )
  await execa("git", ["add", "--all"], { cwd: f.repoRoot })
  await execa(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "gbh growth-none c1 chore(repo): seed fixture",
    ],
    { cwd: f.repoRoot },
  )
  const startCommit = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout

  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    result: "findings",
    head: startCommit,
    lines: 1,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: seedName,
        scope: "what Create returns",
        files: [seedSource],
        tier: "B",
        rarity: "rare",
        harm: "high",
      },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5-5",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })
  const sourceFolder = fileAuditFolder(f.evidenceRoot, seedSource)
  await mkdir(sourceFolder, { recursive: true })
  const label = fileAuditLabel(seedSource)
  writeRoundData(join(sourceFolder, roundDataFilename(label, "file")), {
    target: label,
    round: 1,
    tag: "abh",
    started: "2026-12-09T09:00:00.000Z",
    status: "finished",
    settings: {
      vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "high",
      chosenBy: "settings",
    },
    source: seedSource,
    judgedRepos: ["repo-edu"],
    knownSeeds: [],
    phases: [],
    findings: [
      {
        number: 1,
        title: "Create reports success when part of its work failed",
        tier: "B",
        reach: "end-user",
        rarity: "rare",
        harm: "high",
        seed: {
          name: seedName,
          scope: "what Create returns",
          files: [seedSource],
        },
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-application", covers: [] },
        reviews: [{ vet: "abh", verdict: "accept", answer: null }],
        outcome: "seed",
        finalTier: "B",
        finalReach: "end-user",
        finalRarity: "rare",
      },
    ],
    commits: [],
    judge: null,
  })
  await writeFile(
    join(sourceFolder, `${phaseFilename(`${label}-01`, "audit", "abh")}.md`),
    `# File audit workflow

Target: ${seedSource}
Judged repos: repo-edu@${startCommit.slice(0, 6)}

Nothing dropped.

## Findings

### 1. B: Create reports success when part of its work failed

[area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:high]

Needs a plan: yes. The result shape read by callers must change.

#### Seed

- Name: \`${seedName}\`
- Scope: what Create returns
- Files: \`${seedSource}\`
`,
  )

  const twoVetterSeedSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
          { assistant: "claude", model: "opus", effort: "high" },
        ],
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
      },
    },
  }

  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix the bug.",
    "- Burden: unchanged.",
  ].join("\n")

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): build in gemini copy",
              },
            ],
            stream: await phaseStream(
              "gemini",
              finishedPhase,
              "gemini-build-1",
            ),
          },
          claude: {
            turns: [
              {
                document: { text: "# Build ruling\n\nChoose banner copy.\n" },
                stream: await phaseStream(
                  "claude",
                  {
                    status: "needs-ruling",
                    reason: null,
                    closingNote: "Waiting for build ruling.",
                  },
                  "claude-build-2",
                ),
              },
              {
                commits: [
                  {
                    roundStamp: false,
                    subject:
                      "abh growth-none !B1 redesign(pkg-application): build in claude copy",
                  },
                ],
                stream: await phaseStream(
                  "claude",
                  finishedPhase,
                  "claude-build-2",
                ),
              },
            ],
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              auditFixture([]),
              "audit-clean",
            ),
          },
        },
        results: {
          claude: [
            auditFixture([bFinding]),
            auditFixture([]),
            auditFixture([]),
          ],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              vetFixture("accept"),
              "vet-claude",
            ),
          },
          gemini: {
            stream: await phaseStream(
              "gemini",
              vetFixture("accept"),
              "vet-gemini",
            ),
          },
        },
        result: vetFixture("accept"),
      },
      fix: {
        assistants: {
          gemini: {
            commits: [
              {
                subject:
                  "abh growth-none b1 fix(pkg-application): fix finding in gemini copy",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fixed.",
              },
              "fix-gemini",
            ),
          },
          claude: {
            commits: [
              {
                subject:
                  "abh growth-none b1 fix(pkg-application): fix finding in claude copy",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fixed.",
              },
              "fix-claude",
            ),
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                result: {
                  parts: [
                    {
                      description: "Returns failed teams",
                      builds: {
                        "1": {
                          afterBuild: "fixed",
                          atEnd: "fixed",
                          basis: "read",
                          note: "",
                        },
                        "2": {
                          afterBuild: "fixed",
                          atEnd: "fixed",
                          basis: "read",
                          note: "",
                        },
                      },
                    },
                  ],
                  builds: {
                    "1": {
                      seedSteps: {
                        wrongResultGone: true,
                        basis: "read",
                        trace: "Traced 1.",
                      },
                      seriousFindings: {
                        "r1-f1": {
                          origin: "left-open",
                          basis: "read",
                          explanation: "Left open in build 1.",
                        },
                      },
                      productChoices: [],
                      beyondScope: [],
                      testCases: [],
                      untestedFixedParts: [],
                    },
                    "2": {
                      seedSteps: {
                        wrongResultGone: true,
                        basis: "read",
                        trace: "Traced 2.",
                      },
                      seriousFindings: {},
                      productChoices: [],
                      beyondScope: [],
                      testCases: [],
                      untestedFixedParts: [],
                    },
                  },
                },
              },
              "report-session",
            ),
          },
        },
      },
    },
  })

  const { events, sink: baseSink } = validatedCollector()
  let resolveChain1Audit!: () => void
  const chain1AuditFinished = new Promise<void>((resolve) => {
    resolveChain1Audit = resolve
  })
  const sink: ViewerSink = {
    emit(event) {
      baseSink.emit(event)
      if (
        event.type === "slot-finished" &&
        event.laneId === "chain-1" &&
        event.slotKey === "audit"
      )
        resolveChain1Audit()
    },
  }
  const modes: { readonly text: string; readonly mode?: TerminalWriteMode }[] =
    []
  let offsetMs = 10_000
  const exit = await runCommand(["file-audit", "build", seedName], f.runtime, {
    ...f.options,
    terminal: {
      write(text, mode) {
        modes.push({ text, mode })
        f.options.terminal.write(text)
      },
      status: f.options.terminal.status,
      clear: f.options.terminal.clear,
    },
    settings: twoVetterSeedSettings,
    now: () => {
      offsetMs += 5_000
      return Date.now() + offsetMs
    },
    seedTry: { installCopy: async () => {} },
    awaitAnswer: async () => {
      await chain1AuditFinished
      return reply("Use the short banner.")
    },
    viewer: sink,
    runId: () => "seed-try-run",
  })

  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))
  assert.equal(events[0]?.type, "run-started")
  assert.equal(events[0].target, seedName)
  assert.deepEqual(events[0].continues, [])
  assert.equal(events.at(-1)?.type, "run-finished")
  assert.ok(events.every((event) => event.runId === "seed-try-run"))

  // Both coder chains emitted lane updates with building/auditing statuses, role labels, roundId: null, distinct worktree paths and finished status.
  const laneEvents = events.filter((event) => event.type === "lane-updated")
  for (const [offset, laneId] of ["chain-1", "chain-2"].entries()) {
    const lane = laneEvents.filter((event) => event.laneId === laneId)
    assert.ok(lane.length > 0, `expected lane-updated events for ${laneId}`)
    assert.equal(lane[0]?.kind, "chain")
    assert.ok(lane.every((event) => event.roundId === null))
    assert.ok(lane.every((event) => event.label === `Coder ${offset + 1}`))
    assert.ok(lane[0]?.worktreePath?.includes("repo-edu-try-"))
    assert.ok(lane.some((event) => event.status === "building"))
    assert.ok(lane.some((event) => event.status === "auditing"))
    assert.ok(lane.every((event) => event.status !== "in-progress"))
    assert.equal(lane.at(-1)?.status, "finished")
  }

  // Build slots and chain rounds belong to their coder lanes, with runner-supplied labels and level-2 parallel vetters.
  const roundStarts = events.filter((event) => event.type === "round-started")
  assert.deepEqual(
    roundStarts
      .filter((event) => event.laneId === "chain-1")
      .map((event) => event.label),
    ["build 1", "R1", "R2"],
  )
  assert.deepEqual(
    roundStarts
      .filter((event) => event.laneId === "chain-2")
      .map((event) => event.label),
    ["build 2", "R1"],
  )
  const slotStarts = events.filter((event) => event.type === "slot-started")
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === "chain-1" && event.slotKey === "implement 1",
    ),
  )
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === "chain-2" && event.slotKey === "implement 2",
    ),
  )
  const vetStarts = slotStarts.filter((event) => event.phase === "vet")
  assert.ok(
    vetStarts.length >= 2,
    "expected parallel vetters inside a chain round",
  )
  assert.ok(vetStarts.every((event) => event.reportPath !== null))
  assert.ok(
    new Set(vetStarts.map((event) => event.slotKey)).size >= 2,
    "expected distinct level-2 vetter slot keys",
  )

  // Build 2 ruling carried the ruling file's Markdown and cleared via ruling-answered.
  const rulingRequested = events.find(
    (event) => event.type === "ruling-requested",
  )
  assert.ok(rulingRequested && rulingRequested.type === "ruling-requested")
  assert.equal(rulingRequested.laneId, "chain-2")
  assert.equal(rulingRequested.ruling.target, `try-${seedName}-2`)
  assert.equal(
    rulingRequested.rulingText,
    "# Build ruling\n\nChoose banner copy.\n",
  )
  const rulingAnswered = events.find(
    (event) => event.type === "ruling-answered",
  )
  assert.ok(rulingAnswered && rulingAnswered.type === "ruling-answered")
  assert.equal(rulingAnswered.laneId, "chain-2")
  assert.equal(rulingAnswered.target, `try-${seedName}-2`)
  assert.equal(rulingAnswered.answered, true)

  // Chain messages emitted as lane-attributed notices.
  assert.ok(
    events.some(
      (event) =>
        event.type === "notice" &&
        (event.laneId === "chain-1" || event.laneId === "chain-2") &&
        event.text.includes("Chain "),
    ),
  )

  // Converging try-report ran with laneId=null and emitted a report event; Markdown write is detail, Report: line is milestone.
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === null && event.slotKey === "try-report",
    ),
  )
  const tryReport = events.find(
    (event) => event.type === "report" && event.kind === "try-report",
  )
  assert.ok(tryReport && tryReport.type === "report")
  assert.equal(tryReport.laneId, null)
  assert.match(tryReport.content, /# Seed try report: create-result/)
  const markdownWrite = modes.find((entry) =>
    entry.text.includes("# Seed try report: create-result"),
  )
  assert.equal(terminalLineKind(markdownWrite?.mode), "detail")
  const reportPathWrite = modes.find((entry) =>
    entry.text.startsWith("Report: "),
  )
  assert.equal(terminalLineKind(reportPathWrite?.mode), "milestone")

  const finished = events.at(-1)
  assert.ok(finished && finished.type === "run-finished")
  assert.equal(finished.status, "finished")
  assert.equal(finished.exitCode, 0)
})

test("parallel multi-auditor file round emits auditor lanes, nested vetters, converged merge/fix, linked ruling reports and direct-fix notice", async (t) => {
  const target = "packages/alpha/src/parallel.ts"
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
    true,
  )
  await writeFile(
    join(f.repoRoot, "tsconfig.base.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext" } }),
  )
  await writeFile(
    join(f.repoRoot, "tools/architecture-check/src/area-model.json"),
    JSON.stringify({
      schemaVersion: 1,
      areas: [
        {
          id: "pkg-alpha",
          name: "Alpha package",
          kind: "partition",
          members: [{ type: "pattern", path: "^packages/alpha/src/" }],
        },
      ],
    }),
  )
  await writeSources(f.repoRoot, { [target]: linesOf(14) })

  const multiSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      auditors: [
        { assistant: "claude", model: "opus", effort: "high" },
        { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
      ],
      vetters: [
        { assistant: "claude", model: "opus", effort: "high" },
        { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
      ],
      merger: { assistant: "claude", model: "opus", effort: "high" },
    },
  }

  const finding = {
    title: "Parallel guard missing",
    tier: "B",
    growthPattern: "none",
    reach: "end-user",
    rarity: "ordinary",
    harm: null,
    complexity: "low",
    needsPlan: false,
    planReason: "Guard stays inside parallel.ts.",
    correction: "Check empty input before reading.",
    seed: null,
    location: { kind: "repo-edu", area: "pkg-alpha", covers: [] },
    evidence: "Trigger at parallel.ts:4.",
  }

  // Trigger a pre-fix ruling by having vetter 1 accept and vetter 2 refer to user.
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              auditFixture([finding], "Nothing dropped."),
              "audit-1",
            ),
          },
          gemini: {
            stream: await phaseStream(
              "gemini",
              auditFixture(
                [{ ...finding, title: "Missing empty guard" }],
                "Nothing dropped.",
              ),
              "audit-2",
            ),
          },
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "vet-a"),
          },
          gemini: {
            stream: await phaseStream(
              "gemini",
              vetFixture("needs-user-ruling", "Product choice."),
              "vet-g",
            ),
          },
        },
      },
      rebut: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                report: {
                  answers: {
                    1: {
                      gbh: {
                        answer: "for-user-ruling",
                        explanation: "Leaving to user.",
                      },
                    },
                  },
                },
              },
              "rebut-1",
            ),
          },
          gemini: {
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                report: {
                  answers: {
                    1: {
                      gbh: {
                        answer: "for-user-ruling",
                        explanation: "Leaving to user.",
                      },
                    },
                  },
                },
              },
              "rebut-2",
            ),
          },
        },
      },
      merge: {
        stream: await phaseStream(
          "claude",
          {
            status: "finished",
            reason: null,
            report: {
              entries: [
                {
                  sources: [
                    { auditor: 1, finding: 1 },
                    { auditor: 2, finding: 1 },
                  ],
                  chosen: { auditor: 1, finding: 1 },
                  tier: "B",
                  reason: "Both name parallel.ts:4.",
                },
              ],
            },
          },
          "merge-1",
        ),
      },
      fix: {
        ...(f.phases.fix as object),
        commits: [
          {
            cwd: f.repoRoot,
            subject: "abh growth-none !B1 fix(pkg-alpha): guard parallel input",
            body: "- [B] [finding:1] [area:pkg-alpha] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Parallel guard missing: Check empty input before reading.",
          },
        ],
        result: { ...finishedFix, seeds: [] },
      },
    },
  })

  const { events, sink } = validatedCollector()
  const exit = await runCommand(["file-audit", "run", target], f.runtime, {
    ...f.options,
    settings: multiSettings,
    viewer: sink,
    runId: () => "multi-file-run",
    awaitAnswer: async () => ({
      rulings: [{ finding: 1, winner: "report", reason: "Guard is required." }],
      choices: [{ finding: 1, choice: "Add empty guard in parallel.ts." }],
      reply: "",
    }),
  })

  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))
  assert.equal(events[0]?.type, "run-started")
  assert.equal(events[0].target, target)
  assert.deepEqual(events[0].continues, [fileAuditLabel(target)])
  assert.equal(events.at(-1)?.type, "run-finished")
  const multiRoundStarted = events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(multiRoundStarted && multiRoundStarted.type === "round-started")
  assert.equal(multiRoundStarted.label, "R1")

  // Both auditor lanes emitted and finished before shared merge starts.
  const laneEvents = events.filter((event) => event.type === "lane-updated")
  const mergeStartIndex = events.findIndex(
    (event) =>
      event.type === "slot-started" &&
      event.laneId === null &&
      event.slotKey === "merge",
  )
  assert.ok(mergeStartIndex > 0)
  for (const laneId of ["auditor-1", "auditor-2"]) {
    const lane = laneEvents.filter((event) => event.laneId === laneId)
    assert.ok(lane.length >= 2)
    assert.equal(lane[0]?.kind, "auditor")
    assert.equal(lane.at(-1)?.status, "finished")
    const finishedIndex = events.findIndex(
      (event) =>
        event.type === "lane-updated" &&
        event.laneId === laneId &&
        event.status === "finished",
    )
    assert.ok(
      finishedIndex !== -1 && finishedIndex < mergeStartIndex,
      `${laneId} must publish finished before merge starts`,
    )
  }

  // Each auditor lane ran its audit, two parallel vetters and rebuttal; merge and fix converged on laneId=null.
  const slotStarts = events.filter((event) => event.type === "slot-started")
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === "auditor-1" && event.slotKey === "audit 1",
    ),
  )
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === "auditor-2" && event.slotKey === "audit 2",
    ),
  )
  assert.equal(
    slotStarts.filter(
      (event) => event.laneId === "auditor-1" && event.phase === "vet",
    ).length,
    2,
  )
  assert.equal(
    slotStarts.filter(
      (event) => event.laneId === "auditor-2" && event.phase === "vet",
    ).length,
    2,
  )
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === "auditor-1" && event.slotKey === "rebut 1",
    ),
  )
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === "auditor-2" && event.slotKey === "rebut 2",
    ),
  )
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === null && event.slotKey === "merge",
    ),
  )
  assert.ok(
    slotStarts.some(
      (event) => event.laneId === null && event.slotKey === "fix",
    ),
  )

  // Every report path in the pre-fix ruling alert matches a slot-started reportPath, and rulingText is null.
  const reportPaths = new Set(
    slotStarts
      .map((event) => event.reportPath)
      .filter((path): path is string => path !== null),
  )
  const rulingRequested = events.find(
    (event) => event.type === "ruling-requested",
  )
  assert.ok(rulingRequested && rulingRequested.type === "ruling-requested")
  assert.equal(rulingRequested.laneId, null)
  assert.equal(rulingRequested.ruling.ruling, null)
  assert.equal(rulingRequested.rulingText, null)
  assert.ok(rulingRequested.ruling.reports.length >= 7)
  for (const path of rulingRequested.ruling.reports) {
    assert.ok(
      reportPaths.has(path),
      `ruling report path ${path} must match a slot-started reportPath`,
    )
  }

  // Direct-fix notice and result line emitted as notices.
  assert.ok(
    events.some(
      (event) =>
        event.type === "notice" && event.text.includes("Direct fix landed:"),
    ),
  )
})

test("split emits parallel design slots, pick and design report documents, runner steps and clean run-finished, while read-only commands emit no viewer events", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  await mkdir(join(f.repoRoot, "packages/demo/src"), { recursive: true })
  await writeFile(
    join(f.repoRoot, splitSourceFile),
    "export const a = 1\nexport const b = 2\n",
  )
  await commitSplitAll(f.repoRoot, "add source")

  const cli = testSettings.split.picker
  const config: RoundSettings = {
    ...testSettings,
    split: {
      ...testSettings.split,
      designers: [
        { ...cli, density: "normal" },
        { ...cli, density: "coarse" },
      ],
      picker: cli,
    },
  }
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              completed(moveDesign()),
              "design-1",
            ),
          },
        },
        results: {
          claude: [
            completed(moveDesign("Holds b.")),
            completed(moveDesign("Holds b helper.")),
          ],
        },
      },
      pick: {
        stream: await phaseStream(
          "claude",
          completed({
            ...picked(1),
            judgements: {
              1: "Moves b out cleanly.",
              2: "Leaves b in place.",
            },
          }),
          "pick-1",
        ),
      },
    },
  })

  // Quick read-only command emits zero viewer events.
  const readOnly = validatedCollector()
  assert.equal(
    await runCommand(["plan"], f.runtime, {
      ...f.options,
      viewer: readOnly.sink,
    }),
    0,
  )
  assert.equal(readOnly.events.length, 0)

  // Split run emits design slots, pick slot, design + pick report events, runner steps and finished run.
  const { events, sink } = validatedCollector()
  const exit = await runCommand(["split", "run", splitSourceFile], f.runtime, {
    ...f.options,
    settings: config,
    viewer: sink,
    runId: () => "split-run",
    split: {
      attempt: async () => clean,
      check: async () => null,
    },
  })
  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))
  assert.equal(events[0]?.type, "run-started")
  assert.deepEqual(events[0].continues, [])

  const splitRoundStarted = events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(splitRoundStarted && splitRoundStarted.type === "round-started")
  assert.equal(splitRoundStarted.label, "split")

  const slotStarts = events.filter((event) => event.type === "slot-started")
  assert.ok(slotStarts.some((event) => event.slotKey === "design 1"))
  assert.ok(slotStarts.some((event) => event.slotKey === "design 2"))
  assert.ok(slotStarts.some((event) => event.slotKey === "pick"))
  assert.ok(
    slotStarts.some(
      (event) => event.phase === "step" && event.slotKey === "pnpm check",
    ),
  )
  assert.ok(slotStarts.every((event) => event.auditor === null))

  const slotFinishes = events.filter((event) => event.type === "slot-finished")
  assert.equal(
    slotFinishes.find((event) => event.slotKey === "design 1")?.outcome,
    "moves (1 target)",
  )
  assert.equal(
    slotFinishes.find((event) => event.slotKey === "design 2")?.outcome,
    "moves (1 target)",
  )
  assert.equal(
    slotFinishes.find((event) => event.slotKey === "pick")?.outcome,
    "picked #1",
  )

  const reports = events.filter((event) => event.type === "report")
  assert.equal(
    reports.filter((event) => event.kind === "design").length,
    2,
    "expected both saved design documents as report events",
  )
  assert.equal(
    reports.filter((event) => event.kind === "pick").length,
    1,
    "expected pick report document as a report event",
  )

  const finished = events.at(-1)
  assert.ok(finished && finished.type === "run-finished")
  assert.equal(finished.status, "finished")
  assert.equal(finished.exitCode, 0)
})

test("standalone single-phase splits label round-started with the phase name while multi-phase and zero-phase splits keep split", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  await mkdir(join(f.repoRoot, "packages/demo/src"), { recursive: true })
  await writeFile(
    join(f.repoRoot, splitSourceFile),
    "export const a = 1\nexport const b = 2\n",
  )
  await commitSplitAll(f.repoRoot, "add source")

  const cli = testSettings.split.picker
  const config: RoundSettings = {
    ...testSettings,
    split: {
      ...testSettings.split,
      designers: [
        { ...cli, density: "normal" },
        { ...cli, density: "coarse" },
      ],
      picker: cli,
    },
  }
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              completed(moveDesign()),
              "design-1",
            ),
          },
        },
        results: {
          claude: [
            completed(moveDesign("Holds b.")),
            completed(moveDesign("Holds b helper.")),
            completed(moveDesign("Holds b alt.")),
          ],
        },
      },
      pick: {
        stream: await phaseStream(
          "claude",
          completed({
            ...picked(1),
            judgements: {
              1: "Moves b out cleanly.",
              2: "Leaves b in place.",
            },
          }),
          "pick-1",
        ),
      },
    },
  })

  // 1. Standalone single-designer `split design` uses `design` as its round label.
  const singleDesign = validatedCollector()
  const singleDesignExit = await runCommand(
    ["split", "design", splitSourceFile, "--models", "claude"],
    f.runtime,
    {
      ...f.options,
      settings: config,
      viewer: singleDesign.sink,
      runId: () => "split-design-one",
    },
  )
  assert.equal(singleDesignExit, 0, [...f.errors, ...f.visible].join("\n"))
  const singleDesignRound = singleDesign.events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(singleDesignRound && singleDesignRound.type === "round-started")
  assert.equal(singleDesignRound.label, "design")
  assert.equal(singleDesignRound.spanLabel, "split")
  assert.deepEqual(
    singleDesignRound.phases.map((entry) => entry.phase),
    ["design"],
  )

  // 2. Multi-designer `split design` keeps `split` as its round label.
  const multiDesign = validatedCollector()
  const multiDesignExit = await runCommand(
    ["split", "design", splitSourceFile],
    f.runtime,
    {
      ...f.options,
      settings: config,
      viewer: multiDesign.sink,
      runId: () => "split-design-many",
    },
  )
  assert.equal(multiDesignExit, 0, [...f.errors, ...f.visible].join("\n"))
  const multiDesignRound = multiDesign.events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(multiDesignRound && multiDesignRound.type === "round-started")
  assert.equal(multiDesignRound.label, "split")
  assert.deepEqual(
    multiDesignRound.phases.map((entry) => entry.phase),
    ["design", "design"],
  )

  // 3. Standalone `split pick` uses `pick` as its round label.
  const pickCollector = validatedCollector()
  const pickExit = await runCommand(
    ["split", "pick", splitSourceFile, "1", "2"],
    f.runtime,
    {
      ...f.options,
      settings: config,
      viewer: pickCollector.sink,
      runId: () => "split-pick-one",
    },
  )
  assert.equal(pickExit, 0, [...f.errors, ...f.visible].join("\n"))
  const pickRound = pickCollector.events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(pickRound && pickRound.type === "round-started")
  assert.equal(pickRound.label, "pick")
  assert.equal(pickRound.spanLabel, "split")
  assert.deepEqual(
    pickRound.phases.map((entry) => entry.phase),
    ["pick"],
  )

  // 4. Zero-phase `split try` keeps `split` as its round label.
  const tryCollector = validatedCollector()
  const tryExit = await runCommand(
    ["split", "try", splitSourceFile, "1"],
    f.runtime,
    {
      ...f.options,
      settings: config,
      viewer: tryCollector.sink,
      runId: () => "split-try-one",
      split: {
        attempt: async () => clean,
      },
    },
  )
  assert.equal(tryExit, 0, [...f.errors, ...f.visible].join("\n"))
  const tryRound = tryCollector.events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(tryRound && tryRound.type === "round-started")
  assert.equal(tryRound.label, "split")
  assert.deepEqual(tryRound.phases, [])
})

test("unanswered rulings in a round and in a nested deferral chain emit interrupted on default lane and run-finished", async (t) => {
  // 1. Direct round ending unanswered without an Interrupted signal.
  const direct = await roundFixture(t, "codex", "repo-edu", true)
  const directCollector = validatedCollector()
  const directExit = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    direct.runtime,
    {
      ...direct.options,
      settings: singleAuditorSettings,
      awaitAnswer: async () => null,
      viewer: directCollector.sink,
      runId: () => "unanswered-direct-run",
    },
  )
  assert.equal(directExit, 0, [...direct.errors, ...direct.visible].join("\n"))
  const directDefaultLanes = directCollector.events
    .filter((event) => event.type === "lane-updated")
    .filter((event) => event.laneId === DEFAULT_LANE_ID)
  assert.ok(directDefaultLanes.length >= 2)
  assert.ok(directDefaultLanes.every((event) => event.roundId === null))
  const directLaneEnd = directDefaultLanes.at(-1)
  assert.ok(directLaneEnd && directLaneEnd.type === "lane-updated")
  assert.equal(directLaneEnd.status, "interrupted")
  const directFinished = directCollector.events.at(-1)
  assert.ok(directFinished && directFinished.type === "run-finished")
  assert.equal(directFinished.status, "interrupted")
  assert.equal(directFinished.exitCode, 0)

  // 2. Nested chained deferral round ending unanswered after the parent round finished.
  const nested = await roundFixture(t, "codex", "repo-edu", false, "c")
  const deferralRatings =
    "[growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none]"
  await nested.configure({
    phases: {
      ...nested.phases,
      audit: {
        ...(nested.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: [
          await phaseStream(
            "codex",
            auditFixture([
              {
                ...fixtureFinding,
                title: "Decide the plan correction",
                tier: "C",
                location: {
                  kind: "deferred",
                  repository: "plan",
                  plan: "../plan/example.md#decisions",
                },
                evidence: "The plan needs the deferred decision.",
              },
            ]),
            "audit-session",
          ),
          await phaseStream(
            "claude",
            auditFixture([
              {
                ...fixtureFinding,
                title: "Apply the deferred decision",
                location: {
                  kind: "planning",
                  field: "missing",
                  section: "decisions",
                },
                evidence: "Apply the deferred correction.",
              },
            ]),
            "audit-session",
          ),
        ],
      },
      vet: {
        ...(nested.phases.vet as Record<string, unknown>),
        result: vetFixture("accept"),
      },
      fix: {
        ...(nested.phases.fix as Record<string, unknown>),
        commits: [],
        turns: [
          {
            commits: [
              {
                cwd: nested.repoRoot,
                subject: "example/impl-audit-1 oth c1: defer the plan decision",
                body: `- [C] [finding:1] [plan:../plan/example.md#decisions] ${deferralRatings} Plan decision: the plan needs a decision.`,
              },
            ],
            stream: await phaseStream(
              "codex",
              {
                status: "finished",
                reason: null,
                closingNote: "Deferred to the plan.",
                settling: null,
              },
              "fix-session",
            ),
          },
          {
            commits: [],
            document: { text: "Choose how to update the plan." },
            stream: await phaseStream(
              "codex",
              {
                status: "needs-ruling",
                reason: null,
                closingNote: "Waiting on chained deferral ruling.",
                settling: null,
              },
              "fix-session",
            ),
          },
        ],
      },
    },
  })

  const nestedCollector = validatedCollector()
  const nestedExit = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    nested.runtime,
    {
      ...nested.options,
      settings: splitAuditorSettings,
      awaitAnswer: async () => null,
      viewer: nestedCollector.sink,
      runId: () => "unanswered-nested-run",
    },
  )
  assert.equal(nestedExit, 0, [...nested.errors, ...nested.visible].join("\n"))
  assert.match(
    nested.visible.join("\n"),
    /chained deferral round ended with awaiting ruling/,
  )
  const nestedDefaultLanes = nestedCollector.events
    .filter((event) => event.type === "lane-updated")
    .filter((event) => event.laneId === DEFAULT_LANE_ID)
  assert.ok(nestedDefaultLanes.length >= 2)
  assert.ok(nestedDefaultLanes.every((event) => event.roundId === null))
  const nestedLaneEnd = nestedDefaultLanes.at(-1)
  assert.ok(nestedLaneEnd && nestedLaneEnd.type === "lane-updated")
  assert.equal(nestedLaneEnd.status, "interrupted")
  const nestedFinished = nestedCollector.events.at(-1)
  assert.ok(nestedFinished && nestedFinished.type === "run-finished")
  assert.equal(nestedFinished.status, "interrupted")
  assert.equal(nestedFinished.exitCode, 0)
})

test("round-started carries runner-supplied strip labels for planning, scoped implementation, implementation steps, closes and span fallbacks", async (t) => {
  const f = await fixture(t)
  const { events, sink } = validatedCollector()
  const emitter = new ViewerRunEmitter("run-labels", Date.now, sink)
  const silentTerminal = {
    write() {},
    status() {},
    clear() {},
  }
  const clock = new RunClock(Date.now)

  // 1. Planning rounds count from the latest marker with phase prefixes, chained deferral rounds use defer labels and scoped implementation rounds prefix their scope with S.
  const planning = testSetup(f.root, "planning")
  const deferral = {
    deferringRepository: "repo-edu" as const,
    sha: "d".repeat(40),
    position: 1,
    tier: "b" as const,
    destination: "plan",
    title: "Fixture deferral",
  }
  const emitRound = (run: ConstructorParameters<typeof RoundOutput>[0]) =>
    new RoundOutput(run, {
      clock,
      viewer: emitter,
      terminal: silentTerminal,
    }).close()

  emitRound(
    await roundRun(
      { ...planning, plan: "example-widen.md" },
      Date.now(),
      releases,
    ),
  )
  emitRound(
    await roundRun(
      { ...planning, plan: "example-widen.md" },
      Date.now(),
      releases,
    ),
  )
  await writeFile(
    join(planning.roundRoot, "example-plan-audit-03-0-settle.md"),
    "",
  )
  emitRound(
    await roundRun({ ...planning, plan: "example.md" }, Date.now(), releases),
  )
  emitRound(
    await roundRun({ ...planning, plan: "example.md" }, Date.now(), releases),
  )
  emitRound(
    await roundRun(
      {
        ...planning,
        plan: "example.md",
        deferrals: [deferral],
        implementationSeriesScope: "2-4",
      },
      Date.now(),
      releases,
    ),
  )
  emitRound(
    await roundRun(
      { ...planning, plan: "example.md", deferrals: [deferral] },
      Date.now(),
      releases,
    ),
  )
  await writeFile(
    join(planning.roundRoot, "example-plan-audit-08-0-reopen.md"),
    "",
  )
  emitRound(
    await roundRun(
      { ...planning, plan: "example-widen.md" },
      Date.now(),
      releases,
    ),
  )

  emitRound(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1" },
      Date.now(),
      releases,
    ),
  )
  emitRound(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1-2" },
      Date.now(),
      releases,
    ),
  )
  emitRound(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1-2" },
      Date.now(),
      releases,
    ),
  )
  emitRound(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "3-4" },
      Date.now(),
      releases,
    ),
  )

  // 2. Implementation step carries `S<n>`.
  const identity = implementationIdentity(
    testFixer.fixer,
    releases,
    testSettings,
  )
  const stepRun = implementationRun(
    "example.md",
    testContext(f.root).roundRoot,
    2,
    Date.now(),
    releases,
    testSettings,
    identity,
    null,
  )
  emitRound(stepRun)

  // 3. Close run carries `close`.
  const close = await closeRun(
    "example.md",
    testContext(f.root),
    Date.now(),
    releases,
  )
  emitRound(close)

  // 4. A run without explicit label falls back to `span`, or `"round"` when neither is set.
  emitRound({
    ...close,
    label: undefined,
    span: "build 1",
    paths: { ...close.paths, log: join(f.root, "build-1.log") },
  })
  emitRound({
    ...close,
    label: undefined,
    span: undefined,
    paths: { ...close.paths, log: join(f.root, "fallback.log") },
  })

  const labels = events
    .filter((event) => event.type === "round-started")
    .map((event) => event.label)
  assert.deepEqual(labels, [
    "widen R1",
    "widen R2",
    "detail R1",
    "detail R2",
    "S2-4 defer",
    "defer",
    "widen R1",
    "S1 R1",
    "S1-2 R1",
    "S1-2 R2",
    "S3-4 R1",
    "S2",
    "close",
    "build 1",
    "round",
  ])
})

test("file-audit run next includes selection time and both next commands label rounds by file place", async (t) => {
  // 1. Single-auditor and multi-auditor `file-audit run next 2` prefix each round with `file <k>`.
  const fileAuditFixture = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
    true,
  )
  await writeFile(
    join(fileAuditFixture.repoRoot, "tsconfig.base.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext" } }),
  )
  await writeFile(
    join(
      fileAuditFixture.repoRoot,
      "tools/architecture-check/src/area-model.json",
    ),
    JSON.stringify({
      schemaVersion: 1,
      areas: [
        {
          id: "pkg-alpha",
          name: "Alpha package",
          kind: "partition",
          members: [{ type: "pattern", path: "^packages/alpha/src/" }],
        },
      ],
    }),
  )
  await writeSources(fileAuditFixture.repoRoot, {
    "packages/alpha/src/one.ts": linesOf(14),
    "packages/alpha/src/two.ts": linesOf(12),
    "packages/alpha/src/three.ts": linesOf(10),
    "packages/alpha/src/four.ts": linesOf(8),
    "packages/alpha/src/five.ts": linesOf(6),
  })
  await fileAuditFixture.configure({
    phases: {
      ...fileAuditFixture.phases,
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              auditFixture([], "Nothing dropped."),
              "audit-claude",
            ),
          },
          gemini: {
            stream: await phaseStream(
              "gemini",
              auditFixture([], "Nothing dropped."),
              "audit-gemini",
            ),
          },
        },
        result: auditFixture([], "Nothing dropped."),
      },
    },
  })

  const singleFileCollector = validatedCollector()
  const singleFileSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
    },
  }
  const singleExit = await runCommand(
    ["file-audit", "run", "next", "2"],
    fileAuditFixture.runtime,
    {
      ...fileAuditFixture.options,
      settings: singleFileSettings,
      viewer: singleFileCollector.sink,
      runId: () => "file-audit-next-single",
    },
  )
  assert.equal(
    singleExit,
    0,
    [...fileAuditFixture.errors, ...fileAuditFixture.visible].join("\n"),
  )
  const singleRounds = singleFileCollector.events
    .map((event, index) => ({ event, index }))
    .filter(
      (
        entry,
      ): entry is {
        event: Extract<ViewerEvent, { type: "round-started" }>
        index: number
      } => entry.event.type === "round-started",
    )
  assert.deepEqual(
    singleRounds.map((entry) => entry.event.label),
    ["file 1 R1", "file 2 R1"],
  )
  assert.notEqual(singleRounds[0].event.roundId, singleRounds[1].event.roundId)
  const singleLaneUpdates = singleFileCollector.events
    .map((event, index) => ({ event, index }))
    .filter(
      (
        entry,
      ): entry is {
        event: Extract<ViewerEvent, { type: "lane-updated" }>
        index: number
      } =>
        entry.event.type === "lane-updated" &&
        entry.event.laneId === DEFAULT_LANE_ID,
    )
  assert.equal(singleLaneUpdates.length, 4)
  const expectedSingleFiles = [
    "packages/alpha/src/one.ts",
    "packages/alpha/src/two.ts",
  ]
  for (const [roundOffset, roundEntry] of singleRounds.entries()) {
    const expectedSource = expectedSingleFiles[roundOffset]
    assert.equal(roundEntry.event.target, fileAuditLabel(expectedSource))
    const fileUpdates = singleLaneUpdates.slice(
      roundOffset * 2,
      roundOffset * 2 + 2,
    )
    assert.deepEqual(
      fileUpdates.map((entry) => entry.event.status),
      ["in-progress", "finished"],
    )
    for (const update of fileUpdates) {
      assert.equal(update.event.roundId, roundEntry.event.roundId)
      assert.equal(update.event.label, expectedSource)
      assert.ok(
        update.index > roundEntry.index,
        `expected lane update for ${roundEntry.event.label} after its round-started`,
      )
    }
  }
  assert.ok(
    singleLaneUpdates[1].index < singleRounds[1].index,
    "expected file 1 lane updates to complete before file 2 round-started",
  )

  const multiFileCollector = validatedCollector()
  const multiFileSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      auditors: [
        { assistant: "claude", model: "opus", effort: "high" },
        { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
      ],
    },
  }
  const startedAt = Date.now()
  let now = startedAt
  const multiExit = await runCommand(
    ["file-audit", "run", "next", "2"],
    fileAuditFixture.runtime,
    {
      ...fileAuditFixture.options,
      settings: multiFileSettings,
      viewer: multiFileCollector.sink,
      now: () => now,
      runId: () => {
        // The runner selects the first file before attaching to the viewer.
        now += 10_000
        return "file-audit-next-multi"
      },
    },
  )
  assert.equal(
    multiExit,
    0,
    [...fileAuditFixture.errors, ...fileAuditFixture.visible].join("\n"),
  )
  const start = multiFileCollector.events[0]
  assert.equal(start.type, "run-started")
  assert.equal(start.timestamp, startedAt)
  assert.equal(start.target, "Audit · three.ts (up to 2 files)")
  assert.equal(
    start.title,
    "Up to 2 file audits starting with packages/alpha/src/three.ts",
  )
  assert.equal(start.command, "audit-round file-audit run next 2")
  assert.deepEqual(start.continues, [
    fileAuditLabel("packages/alpha/src/three.ts"),
  ])
  const firstSlot = multiFileCollector.events.find(
    (event) => event.type === "slot-started",
  )
  assert.ok(firstSlot)
  assert.equal(firstSlot.clock.runMs, 10_000)
  assert.equal(firstSlot.timestamp - start.timestamp, firstSlot.clock.runMs)
  const multiRounds = multiFileCollector.events.filter(
    (event) => event.type === "round-started",
  )
  assert.deepEqual(
    multiRounds.map((event) => event.label),
    ["file 1 R1", "file 2 R1"],
  )
  const multiLaneUpdates = multiFileCollector.events.filter(
    (event) => event.type === "lane-updated",
  )
  for (const round of multiRounds) {
    for (const [pos, laneId] of ["auditor-1", "auditor-2"].entries()) {
      const updates = multiLaneUpdates.filter(
        (event) => event.roundId === round.roundId && event.laneId === laneId,
      )
      assert.deepEqual(
        updates.map((event) => [event.label, event.status]),
        [
          [`Auditor ${pos + 1}`, "in-progress"],
          [`Auditor ${pos + 1}`, "finished"],
        ],
      )
    }
  }

  const lastFile = validatedCollector()
  assert.equal(
    await runCommand(
      ["file-audit", "run", "next", "--area", "pkg-alpha"],
      fileAuditFixture.runtime,
      {
        ...fileAuditFixture.options,
        settings: singleFileSettings,
        viewer: lastFile.sink,
      },
    ),
    0,
    fileAuditFixture.errors.join("\n"),
  )
  const lastStart = lastFile.events[0]
  assert.equal(lastStart.type, "run-started")
  assert.equal(lastStart.target, "Audit · five.ts")
  assert.equal(lastStart.title, "File audit of packages/alpha/src/five.ts")
  assert.equal(
    lastStart.command,
    "audit-round file-audit run next --area pkg-alpha",
  )
  assert.deepEqual(lastStart.continues, [
    fileAuditLabel("packages/alpha/src/five.ts"),
  ])

  // 2. `split run next 2` labels each split round with `file <k>`.
  const { f: splitFixture, config: splitConfig } = await splitNextFixture(
    t,
    {
      "packages/demo/src/first.ts": linesOf(10),
      "packages/demo/src/second.ts": linesOf(8),
    },
    { lineFloor: 3, growthBound: 3 },
  )
  await splitFixture.configure({
    phases: {
      ...splitFixture.phases,
      design: {
        streams: [
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "First is fine.")),
            "design-first",
          ),
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "Second is fine.")),
            "design-second",
          ),
        ],
      },
    },
  })
  const splitCollector = validatedCollector()
  const splitExit = await runCommand(
    ["split", "run", "next", "2"],
    splitFixture.runtime,
    {
      ...splitFixture.options,
      settings: splitConfig,
      viewer: splitCollector.sink,
      runId: () => "split-next",
    },
  )
  assert.equal(
    splitExit,
    0,
    [...splitFixture.errors, ...splitFixture.visible].join("\n"),
  )
  assert.equal(splitCollector.events[0]?.type, "run-started")
  assert.deepEqual(splitCollector.events[0].continues, [])
  assert.deepEqual(
    splitCollector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["file 1", "file 2"],
  )
})

test("thrown assistant phases emit slot-finished with the failure reason and keep reason null on interruption", async (t) => {
  const silentTerminal = {
    write() {},
    status() {},
    clear() {},
  }

  // 1. Thrown assistant failure (non-zero exit code) carries its error text on slot-finished.reason.
  const failedFixture = await fixture(t, { exitCode: 7 })
  const failedCollector = validatedCollector()
  const failedEmitter = new ViewerRunEmitter(
    "run-thrown",
    Date.now,
    failedCollector.sink,
  )
  const failedRun = await roundRun(
    { ...testSetup(failedFixture.root), plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  const failedOutput = new RoundOutput(failedRun, {
    clock: new RunClock(Date.now),
    viewer: failedEmitter,
    terminal: silentTerminal,
  })
  t.after(() => failedOutput.close())

  const failedResult = await runAssistantPhase(
    assistantInput("claude", failedFixture.root),
    failedOutput.phase,
    failedFixture.runtime,
  )
  assert.equal(failedResult.status, "failed")
  assert.ok(failedResult.reason.length > 0)

  const failedSlots = failedCollector.events.filter(
    (event) => event.type === "slot-finished",
  )
  assert.equal(failedSlots.length, 1)
  assert.equal(failedSlots[0]?.status, "failed")
  assert.equal(failedSlots[0]?.reason, failedResult.reason)

  // 2. Interruption via stop signal emits status "interrupted" and keeps reason null.
  const interruptedFixture = await fixture(t, {
    stream: '{"type":"thread.started","thread_id":"test-session"}\n',
    wait: true,
  })
  const interruptedCollector = validatedCollector()
  const interruptedEmitter = new ViewerRunEmitter(
    "run-interrupted",
    Date.now,
    interruptedCollector.sink,
  )
  const abort = new AbortController()
  const interruptedRun = await roundRun(
    { ...testSetup(interruptedFixture.root), plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  const interruptedOutput = new RoundOutput(interruptedRun, {
    clock: new RunClock(Date.now),
    viewer: interruptedEmitter,
    signal: abort.signal,
    terminal: silentTerminal,
  })
  t.after(() => interruptedOutput.close())

  const interruptedPhase = observedOutput(interruptedOutput.phase, () => {
    abort.abort(new Error(interruptedMessage))
  })
  const interruptedResult = await runAssistantPhase(
    assistantInput("codex", interruptedFixture.root),
    interruptedPhase,
    { ...interruptedFixture.runtime, signal: abort.signal },
  )
  assert.equal(interruptedResult.status, "failed")

  const interruptedSlots = interruptedCollector.events.filter(
    (event) => event.type === "slot-finished",
  )
  assert.equal(interruptedSlots.length, 1)
  assert.equal(interruptedSlots[0]?.status, "interrupted")
  assert.equal(interruptedSlots[0]?.reason, null)
})

test("standard parallel plan round publishes per-lane review status immediately and preserves finished lanes if shared merge is interrupted", async (t) => {
  const f = await fixture(t)
  const silentTerminal = { write() {}, status() {}, clear() {} }
  const planSetup = testSetup(f.root, "planning")
  const makeMultiRun = async (name: string) => {
    const planPath = join(planSetup.activeRoot, `${name}.md`)
    await writeFile(planPath, "# Plan\n")
    return {
      planPath,
      run: await multiFileRoundRun(
        {
          ...planSetup,
          plan: planPath,
          auditors: [
            { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
            { assistant: "claude", model: "opus", effort: "high" },
          ],
          ...testFixer,
        },
        Date.now(),
        releases,
        testSettings,
        `pnpm audit-round round ${name}`,
      ),
    }
  }

  const makeDependencies = (
    output: RoundOutput,
    planPath: string,
    phases: {
      readonly audit: Parameters<
        typeof runMultiFileRound
      >[1]["runPhase"]["audit"]
      readonly vet: Parameters<typeof runMultiFileRound>[1]["runPhase"]["vet"]
      readonly rebut: Parameters<
        typeof runMultiFileRound
      >[1]["runPhase"]["rebut"]
      readonly rule: Parameters<typeof runMultiFileRound>[1]["runPhase"]["rule"]
      readonly merge: Parameters<
        typeof runMultiFileRound
      >[1]["runPhase"]["merge"]
    },
  ): Parameters<typeof runMultiFileRound>[1] => ({
    checkFile: async () => {},
    completeClean: async () => ({ commits: [], message: "clean" }),
    readHead: async () => "aaaaaa",
    readSteps: async () => [],
    requireCommittedFile: async () => {},
    resolvePlan: async () => planPath,
    fileExists: async () => false,
    archiveRoundData: async () => null,
    moveRoundFiles: async () => ({ folder: "", names: [] }),
    readRecords: async () => [],
    readRecord: async () => {
      throw new Error("Unexpected readRecord")
    },
    runPhase: {
      audit: async (input) => {
        const slot = await output.phase.start(input, "audit")
        const result = await phases.audit(input)
        await slot.finish(result)
        slot.release()
        return result
      },
      vet: async (input) => {
        const slot = await output.phase.start(input, "vet")
        const result = await phases.vet(input)
        await slot.finish(result)
        slot.release()
        return result
      },
      rebut: async (input) => {
        const slot = await output.phase.start(input, "rebut")
        const result = await phases.rebut(input)
        await slot.finish(result)
        slot.release()
        return result
      },
      rule: async (input) => {
        const slot = await output.phase.start(input, "rule")
        const result = await phases.rule(input)
        await slot.finish(result)
        slot.release()
        return result
      },
      merge: async (input) => {
        const slot = await output.phase.start(input, "merge")
        const result = await phases.merge(input)
        await slot.finish(result)
        slot.release()
        return result
      },
      fix: async () => {
        throw new Error("Unexpected fix phase")
      },
      watch: async () => {
        throw new Error("Unexpected watch phase")
      },
      close: async () => {
        throw new Error("Unexpected close phase")
      },
    },
    glance: async () => ({ due: false, text: "not due" }),
    chainGlance: async () => {
      throw new Error("Unexpected chain glance")
    },
    watchEvidence: async () => ({
      evidence: "",
      heads: { "repo-edu": "", plan: "" },
    }),
    seriesEvidence: async () => ({
      roundData: { file: "", rounds: [] },
      roundCommits: new Set(),
      roundCommitTimes: new Map(),
      commits: [],
    }),
    chainDeferrals: async () => "none",
    writeSettledRound: (commits, account, multiFile) =>
      output.writeSettledRound(commits, account, multiFile),
    setCommitCredit: (key) => output.setCommitCredit(key),
    setAuditorLaneStatus: (auditorIndex, status) =>
      output.setAuditorLaneStatus(auditorIndex, status),
    writeWatchDocument: async () => {},
    writeWatchRecord: async () => {},
    requestRuling: async () => null,
  })

  await mkdir(planSetup.activeRoot, { recursive: true })

  // Case 1: Lane 1 fails during its ruler while lane 2 finishes clean.
  const { planPath: firstPlanPath, run: firstRun } =
    await makeMultiRun("example-fail")
  const firstCollector = validatedCollector()
  const firstEmitter = new ViewerRunEmitter(
    "std-parallel-run-1",
    Date.now,
    firstCollector.sink,
  )
  const firstOutput = new RoundOutput(firstRun, {
    clock: new RunClock(Date.now),
    viewer: firstEmitter,
    terminal: silentTerminal,
  })
  t.after(() => firstOutput.close())

  // Opening a multi-auditor RoundOutput without a fixed laneId emits Level-1 auditor-1..auditor-2 before round-started.
  const openLanes = firstCollector.events.filter(
    (event) => event.type === "lane-updated",
  )
  assert.deepEqual(
    openLanes.map((event) => [event.laneId, event.kind, event.status]),
    [
      ["auditor-1", "auditor", "in-progress"],
      ["auditor-2", "auditor", "in-progress"],
    ],
  )
  const roundStartedIndex = firstCollector.events.findIndex(
    (event) => event.type === "round-started",
  )
  assert.ok(roundStartedIndex >= 2)
  const roundStarted = firstCollector.events[roundStartedIndex]
  assert.ok(roundStarted && roundStarted.type === "round-started")
  assert.equal(roundStarted.laneId, null)

  const firstRound = await runMultiFileRound(
    {
      ...firstRun.setup,
      slots: firstRun.slots,
      merger: firstRun.merger,
      documents: firstRun.documents,
      transcript: firstRun.paths.markdown,
      watch: null,
    },
    makeDependencies(firstOutput, firstPlanPath, {
      audit: async (input) => {
        await writeFile(input.arguments[0], "# Audit\n")
        return {
          status: "finished",
          sessionId: `a-${input.reportIndex}`,
          report: {
            settling: "",
            judgedRepos: ["plan"],
            findings:
              input.reportIndex === 1
                ? [
                    {
                      number: 1,
                      title: "Contested C finding",
                      tier: "C",
                      reach: "developer",
                      rarity: "ordinary",
                      complexity: "none",
                      growthPattern: "none",
                      location: {
                        kind: "planning",
                        field: "missing",
                        section: "decisions",
                      },
                    },
                  ]
                : [],
          },
        }
      },
      vet: async (input) => {
        await writeFile(input.arguments[1], "# Vet\n")
        return {
          status: "finished",
          sessionId: "v1",
          reviews: [{ number: 1, tier: "C", verdict: "drop" }],
        }
      },
      rebut: async (input) => {
        await writeFile(
          input.arguments[input.arguments.length - 1],
          "# Rebut\n",
        )
        return {
          status: "finished",
          sessionId: "b1",
          answers: [
            {
              number: 1,
              tier: "C",
              vet: firstRun.slots[0].vets[0].tag,
              answer: "contest",
            },
          ],
        }
      },
      rule: async () => ({
        status: "failed",
        sessionId: "r1",
        reason: "Ruler timed out.",
      }),
      merge: async () => {
        throw new Error("Failed lane must not enter merge")
      },
    }),
    releases,
    testSettings,
  )
  firstOutput.finish(firstRound)

  const firstSlotStarts = firstCollector.events.filter(
    (event) => event.type === "slot-started",
  )
  assert.ok(
    firstSlotStarts.some(
      (event) =>
        event.laneId === "auditor-1" &&
        event.slotKey === "audit 1" &&
        event.phaseGroupKey === "audit 1",
    ),
  )
  assert.ok(
    firstSlotStarts.some(
      (event) =>
        event.laneId === "auditor-1" &&
        event.slotKey === "rule 1" &&
        event.phaseGroupKey === "rule 1",
    ),
  )
  assert.ok(
    firstSlotStarts.some(
      (event) =>
        event.laneId === "auditor-2" &&
        event.slotKey === "audit 2" &&
        event.phaseGroupKey === "audit 2",
    ),
  )
  const firstFinalByLane = new Map(
    firstCollector.events
      .filter((event) => event.type === "lane-updated")
      .map((event) => [event.laneId, event.status]),
  )
  assert.equal(firstFinalByLane.get("auditor-1"), "failed")
  assert.equal(firstFinalByLane.get("auditor-2"), "finished")

  // Case 2: Both lanes finish with findings before merge starts; interrupting merge keeps both auditor lanes finished.
  const { planPath: secondPlanPath, run: secondRun } =
    await makeMultiRun("example-interrupt")
  const secondCollector = validatedCollector()
  const secondEmitter = new ViewerRunEmitter(
    "std-parallel-run-2",
    Date.now,
    secondCollector.sink,
  )
  const controller = new AbortController()
  const secondOutput = new RoundOutput(secondRun, {
    clock: new RunClock(Date.now),
    viewer: secondEmitter,
    terminal: silentTerminal,
    signal: controller.signal,
  })
  t.after(() => secondOutput.close())

  const secondRound = await runMultiFileRound(
    {
      ...secondRun.setup,
      slots: secondRun.slots,
      merger: secondRun.merger,
      documents: secondRun.documents,
      transcript: secondRun.paths.markdown,
      watch: null,
    },
    makeDependencies(secondOutput, secondPlanPath, {
      audit: async (input) => {
        await writeFile(input.arguments[0], "# Audit\n")
        return {
          status: "finished",
          sessionId: `a2-${input.reportIndex}`,
          report: {
            settling: "",
            judgedRepos: ["plan"],
            findings: [
              {
                number: 1,
                title: `Finding ${input.reportIndex}`,
                tier: "C",
                reach: "developer",
                rarity: "ordinary",
                complexity: "none",
                growthPattern: "none",
                location: {
                  kind: "planning",
                  field: "missing",
                  section: "decisions",
                },
              },
            ],
          },
        }
      },
      vet: async (input) => {
        await writeFile(input.arguments[1], "# Vet\n")
        return {
          status: "finished",
          sessionId: "v2",
          reviews: [{ number: 1, tier: "C", verdict: "accept" }],
        }
      },
      rebut: async () => {
        throw new Error("Accepted finding must skip rebuttal")
      },
      rule: async () => {
        throw new Error("Accepted finding must skip ruler")
      },
      merge: async () => {
        controller.abort(new Error(interruptedMessage))
        return {
          status: "failed",
          sessionId: "m1",
          reason: interruptedMessage,
        }
      },
    }),
    releases,
    testSettings,
  )
  secondOutput.finish(secondRound, controller.signal)

  const mergeStartedAt = secondCollector.events.findIndex(
    (event) =>
      event.type === "slot-started" &&
      event.laneId === null &&
      event.slotKey === "merge",
  )
  assert.ok(mergeStartedAt > 0)
  for (const laneId of ["auditor-1", "auditor-2"]) {
    const laneUpdates = secondCollector.events
      .map((event, index) => ({ event, index }))
      .filter(
        (
          entry,
        ): entry is {
          event: Extract<ViewerEvent, { type: "lane-updated" }>
          index: number
        } =>
          entry.event.type === "lane-updated" && entry.event.laneId === laneId,
      )
    assert.deepEqual(
      laneUpdates.map((entry) => entry.event.status),
      ["in-progress", "finished"],
    )
    assert.ok(
      laneUpdates[1].index < mergeStartedAt,
      `${laneId} must publish finished before merge starts`,
    )
  }
})

test("parallel seed-try emits Level-1 chain-1..chain-2 lanes with phaseGroupKey on parallel audit, vet, rebut and rule slots, chain-local merge/fix and full-width try-report", async (t) => {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
    true,
  )
  const seedSource = "packages/application/src/create-handler.ts"
  const seedName = "create-parallel-lanes"
  await mkdir(join(f.repoRoot, "packages/application/src"), { recursive: true })
  await mkdir(join(f.repoRoot, "tools/architecture-check/src"), {
    recursive: true,
  })
  await writeFile(
    join(f.repoRoot, "tools/architecture-check/src/area-model.json"),
    JSON.stringify({
      schemaVersion: 1,
      areas: [
        {
          id: "pkg-application",
          name: "Application package",
          kind: "partition",
          members: [{ type: "pattern", path: "^packages/application/src/" }],
        },
      ],
    }),
  )
  await writeFile(
    join(f.repoRoot, seedSource),
    "export const create = () => true\n",
  )
  const suppliedRuleSource = join(f.planRoot, "BOUNDARIES.md")
  await writeFile(suppliedRuleSource, "# Boundaries\n")
  await writeFile(
    join(f.repoRoot, ".agents/skills/rule/references/workflow.md"),
    "---\nreads:\n  - ../../../../../plan/BOUNDARIES.md\n---\n\nrule workflow\n",
  )
  await execa("git", ["add", "--all"], { cwd: f.repoRoot })
  await execa(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "gbh growth-none c1 chore(repo): seed parallel viewer fixture",
    ],
    { cwd: f.repoRoot },
  )
  const startCommit = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout

  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    result: "findings",
    head: startCommit,
    lines: 1,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: seedName,
        scope: "what Create returns",
        files: [seedSource],
        tier: "B",
        rarity: "rare",
        harm: "high",
      },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5-5",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })

  const parallelSeedSettings: RoundSettings = {
    ...testSettings,
    implementationAudit: {
      ...testSettings.implementationAudit,
      merger: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      ruler: { assistant: "claude", model: "opus", effort: "high" },
    },
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
          { assistant: "claude", model: "opus", effort: "high" },
        ],
        auditors: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }

  const cFinding = {
    ...fixtureFinding,
    tier: "C",
    title: "Narrow contested finding",
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [C] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Narrow contested finding: apply fix.",
    "- Burden: unchanged.",
  ].join("\n")

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): build 1",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "build-1"),
          },
          claude: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "abh growth-none !B1 redesign(pkg-application): build 2",
              },
            ],
            stream: await phaseStream("claude", finishedPhase, "build-2"),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([cFinding]), "ac"),
          },
          gemini: {
            stream: await phaseStream(
              "gemini",
              auditFixture([{ ...cFinding, title: "Duplicate C finding" }]),
              "ag",
            ),
          },
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              vetFixture("drop", "Disputed C finding."),
              "vc",
            ),
          },
        },
        result: vetFixture("drop", "Disputed C finding."),
      },
      rebut: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                report: {
                  answers: {
                    1: {
                      abh: { answer: "contest", explanation: "Still needed." },
                    },
                  },
                },
              },
              "rc",
            ),
          },
          gemini: {
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                report: {
                  answers: {
                    1: {
                      abh: { answer: "contest", explanation: "Still needed." },
                    },
                  },
                },
              },
              "rg",
            ),
          },
        },
      },
      rule: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                report: {
                  headDrift: "",
                  findings: {
                    1: {
                      points: [
                        {
                          question: "Does the finding hold?",
                          sources: [
                            { source: suppliedRuleSource, place: null },
                          ],
                          record: "Opened the boundary file and confirmed.",
                        },
                      ],
                      winner: "report",
                      reason: "Keep finding.",
                      openChoice: null,
                    },
                  },
                },
              },
              "rule-c",
            ),
          },
        },
      },
      merge: {
        usage: {
          path: join(f.root, "rollout-merge-o.jsonl"),
          text: await recorded("codex-rollout.jsonl"),
        },
        assistants: {
          codex: {
            stream: await phaseStream(
              "codex",
              {
                status: "finished",
                reason: null,
                report: {
                  entries: [
                    {
                      sources: [
                        { auditor: 1, finding: 1 },
                        { auditor: 2, finding: 1 },
                      ],
                      chosen: { auditor: 1, finding: 1 },
                      tier: "C",
                      reason: "Same C issue.",
                    },
                  ],
                },
              },
              "merge-o",
            ),
          },
        },
      },
      fix: {
        assistants: {
          gemini: {
            commits: [
              {
                subject:
                  "obh growth-none c1 fix(pkg-application): fix C finding in copy 1",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fixed.",
              },
              "fix-1",
            ),
          },
          claude: {
            commits: [
              {
                subject:
                  "obh growth-none c1 fix(pkg-application): fix C finding in copy 2",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fixed.",
              },
              "fix-2",
            ),
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                result: {
                  parts: [
                    {
                      description: "Returns failed teams",
                      builds: {
                        "1": {
                          afterBuild: "fixed",
                          atEnd: "fixed",
                          basis: "read",
                          note: "",
                        },
                        "2": {
                          afterBuild: "fixed",
                          atEnd: "fixed",
                          basis: "read",
                          note: "",
                        },
                      },
                    },
                  ],
                  builds: {
                    "1": {
                      seedSteps: {
                        wrongResultGone: true,
                        basis: "read",
                        trace: "Traced 1.",
                      },
                      seriousFindings: {},
                      productChoices: [],
                      beyondScope: [],
                      testCases: [],
                      untestedFixedParts: [],
                    },
                    "2": {
                      seedSteps: {
                        wrongResultGone: true,
                        basis: "read",
                        trace: "Traced 2.",
                      },
                      seriousFindings: {},
                      productChoices: [],
                      beyondScope: [],
                      testCases: [],
                      untestedFixedParts: [],
                    },
                  },
                },
              },
              "report-parallel",
            ),
          },
        },
      },
    },
  })

  const { events, sink } = validatedCollector()
  let offsetMs = 10_000
  const exit = await runCommand(["file-audit", "build", seedName], f.runtime, {
    ...f.options,
    settings: parallelSeedSettings,
    now: () => {
      offsetMs += 5_000
      return Date.now() + offsetMs
    },
    seedTry: { installCopy: async () => {} },
    viewer: sink,
    runId: () => "parallel-seed-try-viewer",
  })

  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))

  // Run-wide coder lanes (`chain-1`, `chain-2`) plus per-chain-round auditor lanes (`auditor-1`, `auditor-2`).
  const laneUpdates = events.filter((event) => event.type === "lane-updated")
  const runWideLaneIds = new Set(
    laneUpdates
      .filter((event) => event.roundId === null)
      .map((event) => event.laneId),
  )
  assert.deepEqual([...runWideLaneIds].sort(), ["chain-1", "chain-2"])

  const chainParallelRoundIds = new Set(
    events.flatMap((event) =>
      event.type === "round-started" &&
      (event.laneId === "chain-1" || event.laneId === "chain-2") &&
      event.name === "Audit round"
        ? [event.roundId]
        : [],
    ),
  )
  assert.ok(chainParallelRoundIds.size >= 2)
  for (const roundId of chainParallelRoundIds) {
    const roundAuditors = laneUpdates.filter(
      (event) => event.roundId === roundId && event.kind === "auditor",
    )
    assert.deepEqual(
      [...new Set(roundAuditors.map((event) => event.laneId))].sort(),
      ["auditor-1", "auditor-2"],
    )
    for (const laneId of ["auditor-1", "auditor-2"]) {
      const statuses = roundAuditors
        .filter((event) => event.laneId === laneId)
        .map((event) => event.status)
      assert.equal(statuses[0], "in-progress")
      assert.equal(statuses.at(-1), "finished")
    }
  }

  const slotStarts = events.filter((event) => event.type === "slot-started")
  const slotFinishes = events.filter((event) => event.type === "slot-finished")
  const slotOutcomes = events.filter((event) => event.type === "slot-outcome")
  for (const chainLane of ["chain-1", "chain-2"]) {
    const chainSlots = slotStarts.filter((event) => event.laneId === chainLane)
    assert.deepEqual(
      chainSlots
        .filter((event) => event.phase === "audit")
        .map((event) => [event.slotKey, event.auditor, event.phaseGroupKey])
        .sort(),
      [
        ["audit 1", 1, "audit"],
        ["audit 2", 2, "audit"],
      ],
    )
    assert.deepEqual(
      chainSlots
        .filter((event) => event.phase === "vet")
        .map((event) => [event.slotKey, event.auditor, event.phaseGroupKey])
        .sort(),
      [
        ["vet 1 abh", 1, "vet"],
        ["vet 2 abh", 2, "vet"],
      ],
    )
    assert.deepEqual(
      chainSlots
        .filter((event) => event.phase === "rebut")
        .map((event) => [event.slotKey, event.auditor, event.phaseGroupKey])
        .sort(),
      [
        ["rebut 1", 1, "rebut"],
        ["rebut 2", 2, "rebut"],
      ],
    )
    assert.deepEqual(
      chainSlots
        .filter((event) => event.phase === "rule")
        .map((event) => [event.slotKey, event.auditor, event.phaseGroupKey])
        .sort(),
      [
        ["rule 1", 1, "rule"],
        ["rule 2", 2, "rule"],
      ],
    )
    assert.ok(
      chainSlots.some(
        (event) =>
          event.slotKey === "merge" &&
          event.auditor === null &&
          event.phaseGroupKey === "merge",
      ),
    )
    assert.ok(
      chainSlots.some(
        (event) =>
          event.slotKey === "fix" &&
          event.auditor === null &&
          event.phaseGroupKey === "fix",
      ),
    )
    const chainFinishes = slotFinishes.filter(
      (event) => event.laneId === chainLane,
    )
    assert.equal(
      chainFinishes.find((event) => event.slotKey === "audit 1")?.outcome,
      "1 finding: C1",
    )
    assert.equal(
      chainFinishes.find((event) => event.slotKey === "vet 1 abh")?.outcome,
      "1 drop",
    )
    assert.equal(
      chainFinishes.find((event) => event.slotKey === "rebut 1")?.outcome,
      "1 contest",
    )
    assert.equal(
      chainFinishes.find((event) => event.slotKey === "rule 1")?.outcome,
      "1 ruled",
    )
    assert.equal(
      chainFinishes.find((event) => event.slotKey === "merge")?.outcome,
      "1 merged (from 2): C1",
    )
    assert.equal(
      chainFinishes.find((event) => event.slotKey === "fix")?.outcome,
      null,
    )
    const chainFixOutcome = slotOutcomes.find(
      (event) => event.laneId === chainLane && event.slotKey === "fix",
    )
    assert.equal(chainFixOutcome?.outcome, "1 kept")
  }

  // Only try-report converges at laneId: null and emits its builds/parts summary line.
  assert.deepEqual(
    slotStarts
      .filter((event) => event.laneId === null)
      .map((event) => [event.slotKey, event.auditor]),
    [["try-report", null]],
  )
  assert.equal(
    slotFinishes.find((event) => event.slotKey === "try-report")?.outcome,
    "2 builds, 1 fault part",
  )
})

test("two parallel rounds reusing auditor positions tag opening, outcome and closing lane updates with each round id and role label", async (t) => {
  const f = await fixture(t)
  const silentTerminal = { write() {}, status() {}, clear() {} }
  const planSetup = testSetup(f.root, "planning")
  await mkdir(planSetup.activeRoot, { recursive: true })
  const planPath = join(planSetup.activeRoot, "example.md")
  await writeFile(planPath, "# Plan\n")

  const collector = validatedCollector()
  const emitter = new ViewerRunEmitter(
    "parallel-reuse-run",
    Date.now,
    collector.sink,
  )
  const clock = new RunClock(Date.now)

  const run1 = await multiFileRoundRun(
    {
      ...planSetup,
      plan: planPath,
      auditors: [
        { assistant: "claude", model: "opus", effort: "high" },
        { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      ],
      ...testFixer,
    },
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round round example",
  )
  const failedResult = (
    run: Awaited<ReturnType<typeof multiFileRoundRun>>,
    sessionId: string,
    reason: string,
  ) => ({
    ...planSetup,
    status: "failed" as const,
    phase: "audit" as const,
    assistant: "codex" as const,
    model: pinned("codex"),
    sessionId,
    reason,
    commits: [],
    account: { settling: "", judgedRepos: ["plan"] as const, findings: [] },
    multiFile: {
      reports: (run.multiFileData?.reports ?? []).map((report) => ({
        auditorIndex: report.auditorIndex,
        tag: report.tag,
        account: { settling: "", judgedRepos: ["plan"] as const, findings: [] },
        commits: [],
        ownsFix: false,
      })),
      merge: null,
    },
  })

  const output1 = new RoundOutput(run1, {
    clock,
    viewer: emitter,
    terminal: silentTerminal,
  })
  t.after(() => output1.close())
  // Outcome update for auditor-1; auditor-2 stays unsettled until finish() emits its closing update.
  output1.setAuditorLaneStatus(1, "finished")
  output1.finish(failedResult(run1, "s1", "Auditor 2 failed."))

  const run2 = await multiFileRoundRun(
    {
      ...planSetup,
      plan: planPath,
      auditors: [
        { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        { assistant: "claude", model: "opus", effort: "high" },
      ],
      ...testFixer,
    },
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round round example",
  )
  const abortController = new AbortController()
  const output2 = new RoundOutput(run2, {
    clock,
    viewer: emitter,
    terminal: silentTerminal,
    signal: abortController.signal,
  })
  t.after(() => output2.close())
  output2.setAuditorLaneStatus(1, "finished")
  output2.setAuditorLaneStatus(2, "failed")
  abortController.abort(new Error(interruptedMessage))
  output2.finish(
    failedResult(run2, "s2", interruptedMessage),
    abortController.signal,
  )

  assert.notEqual(output1.roundId, output2.roundId)
  const laneUpdates = collector.events.filter(
    (event) => event.type === "lane-updated",
  )
  assert.deepEqual(
    laneUpdates.map((event) => [
      event.roundId,
      event.laneId,
      event.label,
      event.assistant,
      event.status,
    ]),
    [
      [output1.roundId, "auditor-1", "Auditor 1", "claude", "in-progress"],
      [output1.roundId, "auditor-2", "Auditor 2", "codex", "in-progress"],
      [output1.roundId, "auditor-1", "Auditor 1", "claude", "finished"],
      [output1.roundId, "auditor-2", "Auditor 2", "codex", "failed"],
      [output2.roundId, "auditor-1", "Auditor 1", "gemini", "in-progress"],
      [output2.roundId, "auditor-2", "Auditor 2", "claude", "in-progress"],
      [output2.roundId, "auditor-1", "Auditor 1", "gemini", "finished"],
      [output2.roundId, "auditor-2", "Auditor 2", "claude", "failed"],
      [output2.roundId, "auditor-2", "Auditor 2", "claude", "interrupted"],
    ],
  )
})

test("seed-try chain lane whose model alone changes emits a new lane-updated event with roundId null and role label", async (t) => {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
    true,
  )
  const seedSource = "packages/application/src/model-only.ts"
  const seedName = "model-only-change"
  await mkdir(join(f.repoRoot, "packages/application/src"), { recursive: true })
  await mkdir(join(f.repoRoot, "tools/architecture-check/src"), {
    recursive: true,
  })
  await writeFile(
    join(f.repoRoot, "tools/architecture-check/src/area-model.json"),
    JSON.stringify({
      schemaVersion: 1,
      areas: [
        {
          id: "pkg-application",
          name: "Application package",
          kind: "partition",
          members: [{ type: "pattern", path: "^packages/application/src/" }],
        },
      ],
    }),
  )
  await writeFile(
    join(f.repoRoot, seedSource),
    "export const check = () => true\n",
  )
  await execa("git", ["add", "--all"], { cwd: f.repoRoot })
  await execa(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "gbh growth-none c1 chore(repo): seed fixture",
    ],
    { cwd: f.repoRoot },
  )
  const startCommit = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout

  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    result: "findings",
    head: startCommit,
    lines: 1,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: seedName,
        scope: "what check returns",
        files: [seedSource],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })
  const sourceFolder = fileAuditFolder(f.evidenceRoot, seedSource)
  await mkdir(sourceFolder, { recursive: true })
  const label = fileAuditLabel(seedSource)
  writeRoundData(join(sourceFolder, roundDataFilename(label, "file")), {
    target: label,
    round: 1,
    tag: "abh",
    started: "2026-12-09T09:00:00.000Z",
    status: "finished",
    settings: {
      vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      chosenBy: "settings",
    },
    source: seedSource,
    judgedRepos: ["repo-edu"],
    knownSeeds: [],
    phases: [],
    findings: [
      {
        number: 1,
        title: "Check returns wrong flag",
        tier: "B",
        reach: "end-user",
        rarity: "ordinary",
        seed: {
          name: seedName,
          scope: "what check returns",
          files: [seedSource],
        },
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-application", covers: [] },
        reviews: [{ vet: "abh", verdict: "accept", answer: null }],
        outcome: "seed",
        finalTier: "B",
        finalReach: "end-user",
        finalRarity: "ordinary",
      },
    ],
    commits: [],
    judge: null,
  })
  await writeFile(
    join(sourceFolder, `${phaseFilename(`${label}-01`, "audit", "abh")}.md`),
    `# File audit workflow

Target: ${seedSource}
Judged repos: repo-edu@${startCommit.slice(0, 6)}

Nothing dropped.

## Findings

### 1. B: Check returns wrong flag

[area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary]

Needs a plan: yes. Callers depend on the return value.

#### Seed

- Name: \`${seedName}\`
- Scope: what check returns
- Files: \`${seedSource}\`
`,
  )

  const singleCoderSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        coders: [{ assistant: "claude", model: "opus", effort: "high" }],
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }

  const failedBuildStream = await phaseStream(
    "claude",
    {
      status: "failed",
      reason: "Transient stream error.",
      closingNote: "Stopped.",
    },
    "build-fail-1",
  )

  // Run 1: alias `opus` resolves to `claude-opus-5` and build fails, leaving status "failed".
  await f.configure({
    releases: { opus: "claude-opus-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: { claude: { stream: failedBuildStream } },
      },
    },
  })
  const firstCollector = validatedCollector()
  const firstExit = await runCommand(
    ["file-audit", "build", seedName],
    f.runtime,
    {
      ...f.options,
      settings: singleCoderSettings,
      seedTry: { installCopy: async () => {} },
      viewer: firstCollector.sink,
      runId: () => "seed-model-run-1",
    },
  )
  assert.equal(firstExit, 1)

  // Run 2: alias `opus` now resolves to `claude-opus-6`. Continuing updates only the model before build starts.
  await f.configure({
    releases: { opus: "claude-opus-6" },
    phases: {
      ...f.phases,
      implement: {
        assistants: { claude: { stream: failedBuildStream } },
      },
    },
  })
  const secondCollector = validatedCollector()
  const secondExit = await runCommand(
    ["file-audit", "build", seedName],
    f.runtime,
    {
      ...f.options,
      settings: singleCoderSettings,
      seedTry: { installCopy: async () => {} },
      viewer: secondCollector.sink,
      runId: () => "seed-model-run-2",
    },
  )
  assert.equal(secondExit, 1)

  assert.equal(firstCollector.events[0]?.type, "run-started")
  assert.deepEqual(firstCollector.events[0].continues, [])
  assert.equal(secondCollector.events[0]?.type, "run-started")
  assert.deepEqual(secondCollector.events[0].continues, [`try-${seedName}-1`])

  const chainUpdates = secondCollector.events
    .filter((event) => event.type === "lane-updated")
    .filter((event) => event.laneId === "chain-1")
  assert.ok(chainUpdates.length >= 4)
  assert.ok(chainUpdates.every((event) => event.roundId === null))
  assert.ok(chainUpdates.every((event) => event.label === "Coder 1"))
  // First two updates share every field (including label, worktreePath and status) except model;
  // then completeBuild sets the resumed failed build to building before the implementer runs.
  const [before, after, resumed, failedAgain] = chainUpdates
  assert.equal(before.model, "claude-opus-5")
  assert.equal(after.model, "claude-opus-6")
  assert.equal(before.status, after.status)
  assert.equal(before.label, after.label)
  assert.equal(before.assistant, after.assistant)
  assert.equal(before.effort, after.effort)
  assert.equal(before.worktreePath, after.worktreePath)
  assert.equal(before.roundId, after.roundId)
  assert.equal(resumed.status, "building")
  assert.equal(failedAgain.status, "failed")
})

test("single-auditor file round closes with the audit phase's reported model and null effort", async (t) => {
  const target = "packages/alpha/src/reported-model.ts"
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
    true,
  )
  await writeFile(
    join(f.repoRoot, "tsconfig.base.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext" } }),
  )
  await writeFile(
    join(f.repoRoot, "tools/architecture-check/src/area-model.json"),
    JSON.stringify({
      schemaVersion: 1,
      areas: [
        {
          id: "pkg-alpha",
          name: "Alpha package",
          kind: "partition",
          members: [{ type: "pattern", path: "^packages/alpha/src/" }],
        },
      ],
    }),
  )
  await writeSources(f.repoRoot, { [target]: linesOf(12) })

  const baseStream = await phaseStream(
    "claude",
    auditFixture([], "Nothing dropped."),
    "audit-reported-model",
  )
  const reportedStream = `${baseStream
    .trim()
    .split("\n")
    .map((line) => {
      const event = JSON.parse(line)
      if (event.type === "control_response") {
        event.response.response.applied.model = "claude-opus-6-reported"
        event.response.response.applied.effort = null
      }
      return JSON.stringify(event)
    })
    .join("\n")}\n`

  await f.configure({
    releases: { opus: "claude-opus-5" },
    phases: {
      ...f.phases,
      audit: {
        assistants: {
          claude: { stream: reportedStream },
        },
        result: auditFixture([], "Nothing dropped."),
      },
    },
  })

  const collector = validatedCollector()
  const singleSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
    },
  }
  const exit = await runCommand(["file-audit", "run", target], f.runtime, {
    ...f.options,
    settings: singleSettings,
    viewer: collector.sink,
    runId: () => "single-file-reported-model",
  })
  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))
  assert.equal(collector.events[0]?.type, "run-started")
  assert.deepEqual(collector.events[0].continues, [fileAuditLabel(target)])

  const laneUpdates = collector.events
    .filter((event) => event.type === "lane-updated")
    .filter((event) => event.laneId === DEFAULT_LANE_ID)
  assert.equal(laneUpdates.length, 2)
  assert.deepEqual(
    laneUpdates.map((event) => ({
      status: event.status,
      model: event.model,
      effort: event.effort,
    })),
    [
      { status: "in-progress", model: "claude-opus-5", effort: "high" },
      { status: "finished", model: "claude-opus-6-reported", effort: null },
    ],
  )

  const roundData = await readFileAuditRoundData(f.evidenceRoot, target)
  assert.equal(roundData.length, 1)
  assert.equal(roundData[0]?.lanes[0]?.auditor.model, "claude-opus-6-reported")
  assert.equal(roundData[0]?.lanes[0]?.auditor.effort, null)
})

test("reportEventSchema accepts optional grade on watch reports and rejects grade on non-watch reports", () => {
  const base = {
    runId: "r1",
    timestamp: 1_700_000_000_000,
    type: "report" as const,
    laneId: "default",
    roundId: "round-1",
    slotKey: "watch",
    path: "/evidence/watch.md",
    content: "# Watch",
  }
  assert.equal(
    viewerEventSchema.safeParse({ ...base, kind: "watch", grade: "amber" })
      .success,
    true,
  )
  assert.equal(
    viewerEventSchema.safeParse({ ...base, kind: "watch" }).success,
    true,
  )
  assert.equal(
    viewerEventSchema.safeParse({ ...base, kind: "design", grade: "red" })
      .success,
    false,
  )
  assert.equal(
    viewerEventSchema.safeParse({
      runId: "r1",
      timestamp: 1_700_000_000_000,
      type: "run-finished",
      status: "red-watch",
      exitCode: 0,
      elapsedMs: 1_000,
    }).success,
    true,
  )
  assert.equal(
    viewerEventSchema.safeParse({
      runId: "r1",
      timestamp: 1_700_000_000_000,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
      kind: "default",
      index: 1,
      label: "demo",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "red-watch",
    }).success,
    true,
  )
})

function assertRedWatchEnd(events: readonly ViewerEvent[]) {
  const lane = events.findLast(
    (event) =>
      event.type === "lane-updated" &&
      event.laneId === DEFAULT_LANE_ID &&
      event.roundId === null,
  )
  assert.ok(lane?.type === "lane-updated")
  assert.equal(lane.status, "red-watch")
  const end = events.at(-1)
  assert.ok(end?.type === "run-finished")
  assert.equal(end.status, "red-watch")
  assert.equal(end.exitCode, 0)
}

for (const reopen of [false, true]) {
  test(`run ends red-watch after settling when the detail fix ${reopen ? "reopens the plan" : "keeps the plan settled"}`, async (t) => {
    const f = await roundFixture(t, "codex", "plan", false, null, true, "plan")
    await execa("git", ["rm", "active/example.md"], { cwd: f.planRoot })
    await commitFixture(f.planRoot, "example/init ath: start in widening")
    const audit = f.phases.audit as { result: unknown }
    await f.configure({
      phases: {
        ...f.phases,
        audit: { ...audit, result: [auditFixture(), audit.result] },
        fix: {
          ...(f.phases.fix as Record<string, unknown>),
          moves: reopen
            ? [
                {
                  from: join(f.activeRoot, "example.md"),
                  to: join(f.activeRoot, "example-widen.md"),
                },
              ]
            : [],
        },
      },
    })

    const { events, sink } = validatedCollector()
    const exit = await runCommand(["run", "example"], f.runtime, {
      ...f.options,
      viewer: sink,
    })
    assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))
    assert.deepEqual(
      events
        .filter((event) => event.type === "round-started")
        .map((event) => event.label),
      ["widen R1", "detail R1"],
    )
    if (reopen)
      assert.match(f.visible.join("\n"), /changed from detailing to widening/)
    assertRedWatchEnd(events)
  })
}

test("a red watch ends the implementation series when a chained planning fix reopens the plan", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    true,
    "plan",
    false,
    true,
    true,
  )
  await commitFixture(
    f.repoRoot,
    "example/impl-audit-1 oth c1: defer the plan decision\n\n- [C] [plan:../plan/example.md#decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Plan decision: the plan needs a decision.",
  )
  await f.configure({
    phases: {
      ...f.phases,
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        moves: [
          {
            from: join(f.activeRoot, "example.md"),
            to: join(f.activeRoot, "example-widen.md"),
          },
        ],
      },
    },
  })

  const { events, sink } = validatedCollector()
  const exit = await runCommand(["round", "example", "1"], f.runtime, {
    ...f.options,
    viewer: sink,
  })
  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))
  assert.match(
    f.visible.join("\n"),
    /chained deferral round ended with phase change/,
  )
  assertRedWatchEnd(events)
})

test("a red watch on a plan run emits its stop notice at warning level and attaches grade to the watch report", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "b", true)
  await f.configure({
    phases: {
      ...f.phases,
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            ...((f.phases.fix as { commits: Record<string, unknown>[] })
              .commits[0] ?? {}),
            body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix the bug.",
          },
        ],
      },
    },
  })

  const collector = validatedCollector()
  const modes: { readonly text: string; readonly mode?: TerminalWriteMode }[] =
    []
  const exit = await runCommand(["round", "example.md", "1"], f.runtime, {
    ...f.options,
    settings: singleAuditorSettings,
    viewer: collector.sink,
    runId: () => "plan-red-watch-run",
    terminal: {
      write(text, mode) {
        modes.push({ text, mode })
        f.options.terminal.write(text)
      },
      status: f.options.terminal.status,
      clear: f.options.terminal.clear,
    },
  })

  assert.equal(exit, 0, f.errors.join("\n"))
  const watchReport = collector.events.find(
    (event) => event.type === "report" && event.kind === "watch",
  )
  assert.ok(watchReport && watchReport.type === "report")
  assert.equal(watchReport.grade, "red")

  const redNotice = collector.events.find(
    (event) =>
      event.type === "notice" &&
      event.text.includes("Auditor sequence stopped: the watch graded red."),
  )
  assert.ok(redNotice && redNotice.type === "notice")
  assert.equal(redNotice.level, "warning")

  assert.ok(
    modes.some(
      (entry) =>
        entry.text === "[watch] grade: red" && entry.mode === "grade:red",
    ),
  )

  assertRedWatchEnd(collector.events)
})

test("phase-outcome builds compact summary lines for every phase and omits phases without counts", () => {
  // Audit and kept audit (excluding unmatched fix bullets on kept stored entries).
  assert.equal(auditOutcomeSummary([]), "0 findings")
  assert.equal(auditOutcomeSummary([{ number: 1, tier: "B" }]), "1 finding: B1")
  assert.equal(
    auditOutcomeSummary([
      { number: 1, tier: "C" },
      { number: 2, tier: "A" },
      { number: 3, tier: "B" },
      { number: 4, tier: "B" },
      { number: null, tier: "D" },
    ]),
    "4 findings: A1 B2 C1",
  )

  // Vet: ordering, zero omission, single accept vs multi all-accept.
  assert.equal(vetOutcomeSummary([]), null)
  assert.equal(
    vetOutcomeSummary([{ number: 1, tier: "B", verdict: "accept" }]),
    "1 accept",
  )
  assert.equal(
    vetOutcomeSummary([
      { number: 1, tier: "A", verdict: "accept" },
      { number: 2, tier: "B", verdict: "accept" },
      { number: 3, tier: "B", verdict: "accept" },
      { number: 4, tier: "C", verdict: "accept" },
    ]),
    "all 4 accept",
  )
  assert.equal(
    vetOutcomeSummary([
      { number: 1, tier: "A", verdict: "drop" },
      { number: 2, tier: "B", verdict: "accept" },
      { number: 3, tier: "B", verdict: "revise", revisedTier: "C" },
      { number: 4, tier: "C", verdict: "accept" },
    ]),
    "2 accept, 1 revise, 1 drop",
  )
  assert.equal(
    vetOutcomeSummary([
      { number: 1, tier: "A", verdict: "accept" },
      { number: 2, tier: "B", verdict: "needs-user-ruling" },
      { number: 3, tier: "B", verdict: "accept" },
      { number: 4, tier: "C", verdict: "accept" },
    ]),
    "3 accept, 1 refer",
  )

  // Rebuttal: agree, contest, refer in order.
  assert.equal(rebutOutcomeSummary([]), null)
  assert.equal(
    rebutOutcomeSummary([
      { number: 1, tier: "B", vet: "otx", answer: "agree" },
      { number: 2, tier: "B", vet: "otx", answer: "agree" },
    ]),
    "2 agree",
  )
  assert.equal(
    rebutOutcomeSummary([
      { number: 1, tier: "B", vet: "otx", answer: "for-user-ruling" },
      { number: 2, tier: "B", vet: "abx", answer: "contest" },
    ]),
    "1 contest, 1 refer",
  )

  // Ruler: winner and open-choice counts (finding with both counts in both).
  assert.equal(ruleOutcomeSummary({ winners: [], sources: [] }), null)
  assert.equal(
    ruleOutcomeSummary({
      winners: [
        { number: 1, tier: "C", winner: "report", reason: "ok", choice: null },
        { number: 2, tier: "C", winner: ["abx"], reason: "ok", choice: null },
      ],
      sources: [],
    }),
    "2 ruled",
  )
  assert.equal(
    ruleOutcomeSummary({
      winners: [
        {
          number: 1,
          tier: "C",
          winner: "neither",
          reason: "split",
          choice: "Pick wording",
        },
      ],
      sources: [],
    }),
    "1 ruled, 1 open choice",
  )
  assert.equal(
    ruleOutcomeSummary({
      winners: [
        { number: 1, tier: "C", winner: "neither", reason: "r", choice: "A" },
        { number: 2, tier: "D", winner: "report", reason: "r", choice: "B" },
      ],
      sources: [],
    }),
    "2 ruled, 2 open choices",
  )

  // Merge: merged count, source count and tier summary.
  assert.equal(mergeOutcomeSummary({ groups: [], findings: [] }), null)
  const baseFinding = {
    number: 1,
    title: "F",
    tier: "B" as const,
    reach: "developer" as const,
    rarity: "ordinary" as const,
    complexity: "low" as const,
    growthPattern: "none",
    location: { kind: "plan" as const, section: "Problem" },
    reviews: [],
    outcome: null,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  }
  assert.equal(
    mergeOutcomeSummary({
      groups: [
        {
          number: 1,
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          reason: "same",
        },
        {
          number: 2,
          sources: [{ auditor: 1, finding: 2 }],
          chosen: { auditor: 1, finding: 2 },
        },
        {
          number: 3,
          sources: [{ auditor: 1, finding: 3 }],
          chosen: { auditor: 1, finding: 3 },
        },
        {
          number: 4,
          sources: [{ auditor: 2, finding: 2 }],
          chosen: { auditor: 2, finding: 2 },
        },
        {
          number: 5,
          sources: [{ auditor: 2, finding: 3 }],
          chosen: { auditor: 2, finding: 3 },
        },
      ],
      findings: [
        { ...baseFinding, number: 1, tier: "A" },
        { ...baseFinding, number: 2, tier: "B" },
        { ...baseFinding, number: 3, tier: "B" },
        { ...baseFinding, number: 4, tier: "C" },
        { ...baseFinding, number: 5, tier: "C" },
      ],
    }),
    "5 merged (from 6): A1 B2 C2",
  )

  // Design and pick.
  assert.equal(
    designOutcomeSummary({
      area: "tool-audit-round",
      kind: "moves",
      moves: [
        {
          target: "tools/audit-round/src/a.ts",
          responsibility: "a",
          ranges: [{ start: 1, end: 10 }],
        },
      ],
    }),
    "moves (1 target)",
  )
  assert.equal(
    designOutcomeSummary({
      area: "tool-audit-round",
      kind: "moves",
      moves: [
        {
          target: "tools/audit-round/src/a.ts",
          responsibility: "a",
          ranges: [{ start: 1, end: 10 }],
        },
        {
          target: "tools/audit-round/src/b.ts",
          responsibility: "b",
          ranges: [{ start: 11, end: 20 }],
        },
        {
          target: "tools/audit-round/src/c.ts",
          responsibility: "c",
          ranges: [{ start: 21, end: 30 }],
        },
      ],
    }),
    "moves (3 targets)",
  )
  assert.equal(
    designOutcomeSummary({
      area: "tool-audit-round",
      kind: "no-split",
      result: "fine",
      reason: "cohesive",
    }),
    "fine",
  )
  assert.equal(
    designOutcomeSummary({
      area: "tool-audit-round",
      kind: "no-split",
      result: "blocked",
      cure: "lift",
      reason: "closure",
    }),
    "blocked (lift)",
  )
  assert.equal(
    pickOutcomeSummary({
      judgements: { "2": "best" },
      reason: "clean",
      repairs: [],
      number: 2,
      replacement: null,
    }),
    "picked #2",
  )
  assert.equal(
    pickOutcomeSummary({
      judgements: { "2": "almost" },
      reason: "fixed range",
      repairs: ["adjusted range"],
      number: 2,
      replacement: {
        area: "tool-audit-round",
        kind: "moves",
        moves: [
          {
            target: "tools/audit-round/src/a.ts",
            responsibility: "a",
            ranges: [{ start: 1, end: 10 }],
          },
        ],
      },
    }),
    "picked #2 (repaired)",
  )
  assert.equal(
    pickOutcomeSummary({
      judgements: { "1": "unsafe" },
      reason: "stay whole",
      repairs: [],
      number: null,
      replacement: {
        area: "tool-audit-round",
        kind: "no-split",
        result: "fine",
        reason: "cohesive",
      },
    }),
    "no-split",
  )

  // Try report.
  const partState = {
    afterBuild: "fixed" as const,
    atEnd: "fixed" as const,
    basis: "ran" as const,
    note: "",
  }
  const buildAssessment = {
    seedSteps: { wrongResultGone: true, basis: "ran" as const, trace: "ok" },
    seriousFindings: {},
    productChoices: [],
    beyondScope: [],
    testCases: [],
    untestedFixedParts: [],
  }
  assert.equal(
    tryReportOutcomeSummary({
      parts: [
        { description: "p1", builds: { "1": partState, "2": partState } },
        { description: "p2", builds: { "1": partState, "2": partState } },
        { description: "p3", builds: { "1": partState, "2": partState } },
      ],
      builds: { "1": buildAssessment, "2": buildAssessment },
    }),
    "2 builds, 3 fault parts",
  )
  assert.equal(
    tryReportOutcomeSummary({
      parts: [{ description: "p1", builds: { "1": partState } }],
      builds: { "1": buildAssessment },
    }),
    "1 build, 1 fault part",
  )

  // Settled fix outcomes: kept, seeds, dropped, unasked, widening advice.
  assert.equal(
    fixOutcomeSummary(
      [
        { outcome: "kept" },
        { outcome: "kept" },
        { outcome: "kept" },
        { outcome: "dropped" },
      ],
      null,
    ),
    "3 kept, 1 dropped",
  )
  assert.equal(
    fixOutcomeSummary(
      [{ outcome: "seed" }, { outcome: "seed" }, { outcome: "dropped" }],
      null,
    ),
    "2 seeds, 1 dropped",
  )
  assert.equal(
    fixOutcomeSummary(
      [
        { outcome: "kept" },
        { outcome: "seed" },
        { outcome: "dropped" },
        { outcome: "unmatched" },
      ],
      null,
    ),
    "1 kept, 1 seed, 1 dropped, 1 unasked",
  )
  assert.equal(
    fixOutcomeSummary(
      [{ outcome: "kept" }, { outcome: "dropped" }],
      "settle. Shape is fixed.",
    ),
    "1 kept, 1 dropped, advise settle",
  )
  assert.equal(
    fixOutcomeSummary([{ outcome: "kept" }], "keep open. Check alternative."),
    "1 kept, keep open",
  )

  // Phase-level dispatch: fix needs-ruling, finished fix deferred to slot-outcome, watch/other null, failures null.
  assert.equal(
    phaseOutcomeSummary("fix", { status: "needs-ruling", sessionId: "s" }),
    "needs ruling",
  )
  assert.equal(
    phaseOutcomeSummary("fix", {
      status: "finished",
      sessionId: "s",
      settling: "settle. Ready.",
    }),
    null,
  )
  assert.equal(
    phaseOutcomeSummary("watch", {
      status: "finished",
      sessionId: "s",
      document: "# Watch",
      grade: "amber",
    }),
    null,
  )
  assert.equal(
    phaseOutcomeSummary("implement", {
      status: "needs-ruling",
      sessionId: "s",
    }),
    null,
  )
  assert.equal(
    phaseOutcomeSummary("implement", { status: "finished", sessionId: "s" }),
    null,
  )
  assert.equal(
    phaseOutcomeSummary("plan-design", {
      status: "finished",
      sessionId: "s",
      design: {
        structure: "s",
        behaviour: "b",
        choices: "c",
        feasibility: "f",
      },
    }),
    null,
  )
  assert.equal(
    phaseOutcomeSummary("plan-pick", { status: "finished", sessionId: "s" }),
    null,
  )
  assert.equal(
    phaseOutcomeSummary("close", { status: "finished", sessionId: "s" }),
    null,
  )
  assert.equal(
    phaseOutcomeSummary("audit", {
      status: "failed",
      sessionId: "s",
      reason: "boom",
    }),
    null,
  )
})

test("widening plan round emits assistant outcome lines and settled fix slot-outcome with widening advice", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    "b",
    false,
    "plan",
    false,
    true,
  )
  const wideningPlan = join(f.planRoot, "active/example-widen.md")
  await writeFile(wideningPlan, "# Widening plan\n")
  await execa("git", ["rm", "-q", "active/example.md"], { cwd: f.planRoot })
  await execa("git", ["add", "active/example-widen.md"], { cwd: f.planRoot })
  await execa(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "example/init gbh: open widening plan",
    ],
    { cwd: f.planRoot },
  )
  const wideningFixFinal = {
    ...finishedPhase,
    closingNote: "Widening fix complete.",
    settling: {
      recommendation: "settle",
      reason: "Shape is fixed.",
    },
  }
  const wideningAudit = auditFixture([
    {
      ...fixtureFinding,
      location: { kind: "planning", field: "missing", section: "decisions" },
    },
  ])
  wideningAudit.report.settling = {
    recommendation: "keep open",
    reason: "Fix finding first.",
  }
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: wideningAudit,
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        stream: await phaseStream("codex", wideningFixFinal, "fix-session"),
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              wideningFixFinal,
              "fix-session",
            ),
          },
          codex: {
            stream: await phaseStream("codex", wideningFixFinal, "fix-session"),
          },
          gemini: {
            stream: await phaseStream(
              "gemini",
              wideningFixFinal,
              "fix-session",
            ),
          },
        },
        commits: [
          {
            cwd: f.planRoot,
            subject: "example/plan-audit oth growth-none b1: fixture",
            commitSubject: "oth growth-none b1: fixture",
            body: "- B [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix.",
          },
        ],
      },
    },
  })

  const collector = validatedCollector()
  const exit = await runCommand(["round", "example"], f.runtime, {
    ...f.options,
    settings: singleAuditorSettings,
    viewer: collector.sink,
    runId: () => "widening-outcomes-run",
  })
  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))

  const auditFinish = collector.events.find(
    (event) => event.type === "slot-finished" && event.slotKey === "audit",
  )
  assert.ok(auditFinish && auditFinish.type === "slot-finished")
  assert.equal(auditFinish.outcome, "1 finding: B1")

  const vetFinish = collector.events.find(
    (event) =>
      event.type === "slot-finished" && event.slotKey.startsWith("vet "),
  )
  assert.ok(vetFinish && vetFinish.type === "slot-finished")
  assert.equal(vetFinish.outcome, "1 accept")

  const fixFinish = collector.events.find(
    (event) => event.type === "slot-finished" && event.slotKey === "fix",
  )
  assert.ok(fixFinish && fixFinish.type === "slot-finished")
  assert.equal(fixFinish.outcome, null)

  const fixOutcome = collector.events.find(
    (event) => event.type === "slot-outcome" && event.slotKey === "fix",
  )
  assert.ok(fixOutcome && fixOutcome.type === "slot-outcome")
  assert.equal(fixOutcome.outcome, "1 kept, advise settle")
})
