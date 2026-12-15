import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  SlotClock,
  ViewerEvent,
  ViewerRunEntry,
} from "@repo-edu/audit-round/viewer-protocol"
import {
  formatContext,
  formatContextDelta,
  formatDurationMs,
  formatElapsedMs,
  formatTokens,
  parseRunRoute,
  pathBasename,
  rulingCommand,
  runRoutePath,
} from "../client/format.js"
import {
  CONVERGING_CONTAINER_KEY,
  computeActivePhaseLabel,
  computeLaneClockMs,
  computeSlotElapsedMs,
  createInitialRunState,
  hasExpandedRulingDocument,
  isRulingPausedForLane,
  isWaitingRulingOnSlot,
  makeSlotId,
  phaseGroupLabel,
  resolveVisibleSelection,
  runViewReducer,
} from "../client/run-reducer.js"

function clock(
  slotMs: number,
  spanMs = slotMs,
  runMs = spanMs,
  spanLabel = "round",
): SlotClock {
  return { slotMs, spanLabel, spanMs, runMs }
}

test("format helpers and route parsing match viewer display rules", () => {
  assert.equal(formatElapsedMs(0), "00:00")
  assert.equal(formatElapsedMs(65_900), "01:05")
  assert.equal(formatElapsedMs(3_665_000), "61:05")

  assert.equal(formatDurationMs(42_000), "42 s")
  assert.equal(formatDurationMs(510_000), "8:30 min")
  assert.equal(formatDurationMs(4_320_000), "1:12 h")

  assert.equal(formatTokens(42_000), "42k")
  assert.equal(formatTokens(12_340, 1), "12.3k")

  assert.equal(formatContext(null), null)
  assert.equal(formatContext({ tokens: 42_000, window: 200_000 }), "42k (21%)")
  assert.equal(formatContext({ tokens: 42_000, window: null }), "42k")

  assert.equal(formatContextDelta(null), null)
  assert.equal(formatContextDelta(20), null)
  assert.equal(formatContextDelta(4_200), "+4.2k")
  assert.equal(formatContextDelta(-1_500), "-1.5k")

  assert.equal(rulingCommand("/", "try-foo-2"), "/ruling try-foo-2")
  assert.equal(rulingCommand("$", "try-foo-2"), "$ruling try-foo-2")
  assert.equal(pathBasename("/tmp/a/b/report.md"), "report.md")
  assert.equal(parseRunRoute("/"), null)
  assert.equal(parseRunRoute("/runs/run%201"), "run 1")
  assert.equal(parseRunRoute("/runs/%E0%A4%A"), null)
  assert.equal(runRoutePath("run 1"), "/runs/run%201")
})

test("reducer tracks parallel seed-try lanes, nested vetters, per-lane ruling clock pause, resumed slots and converging try-report", () => {
  const t0 = 1_700_000_000_000
  const events: ViewerEvent[] = [
    {
      runId: "seed-run",
      timestamp: t0,
      type: "run-started",
      command: "pnpm audit-round file-audit build fix-bug",
      commandKind: "file-audit-build",
      target: "fix-bug",
      title: "Seed try of fix-bug",
    },
    {
      runId: "seed-run",
      timestamp: t0 + 100,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "claude",
      model: "claude-opus-4-6",
      effort: "high",
      worktreePath: "/tmp/repo-edu-try-1",
      status: "in-progress",
    },
    {
      runId: "seed-run",
      timestamp: t0 + 100,
      type: "lane-updated",
      laneId: "chain-2",
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "codex",
      model: "gpt-5.4",
      effort: "high",
      worktreePath: "/tmp/repo-edu-try-2",
      status: "in-progress",
    },
    // Build 1 and Build 2 start in parallel.
    {
      runId: "seed-run",
      timestamp: t0 + 1_000,
      type: "round-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      name: "Seed build",
      title: "Seed build 1",
      label: "build 1",
      target: "try-fix-bug-1",
      spanLabel: "build 1",
      openingNote: null,
      logPath: "/tmp/build-1.log",
      markdownPath: "/tmp/build-1.md",
      phases: [],
    },
    {
      runId: "seed-run",
      timestamp: t0 + 1_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      phase: "implement",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, 0, 0, "build 1"),
    },
    {
      runId: "seed-run",
      timestamp: t0 + 5_000,
      type: "tokens",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      models: [
        {
          model: "claude-opus-4-6",
          input: 10_000,
          cached: 2_000,
          output: 1_000,
        },
      ],
      clock: clock(4_000, 4_000, 4_000, "build 1"),
    },
    {
      runId: "seed-run",
      timestamp: t0 + 6_000,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [
        {
          model: "claude-opus-4-6",
          input: 12_000,
          cached: 2_500,
          output: 1_500,
        },
      ],
      clock: clock(5_000, 5_000, 5_000, "build 1"),
    },
    // Chain 1 opens round 1 with two parallel vetters.
    {
      runId: "seed-run",
      timestamp: t0 + 7_000,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      name: "Round",
      title: "Seed try chain 1: round 1",
      label: "R1",
      target: "try-fix-bug-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/chain-1-r1.log",
      markdownPath: "/tmp/chain-1-r1.md",
      phases: [],
    },
    {
      runId: "seed-run",
      timestamp: t0 + 8_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet abx",
      phase: "vet",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abx" },
      mode: "fresh",
      reportPath: "/tmp/vet-abx.md",
      clock: clock(0, 1_000, 1_000, "chain 1"),
    },
    {
      runId: "seed-run",
      timestamp: t0 + 8_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet gbx",
      phase: "vet",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/tmp/vet-gbx.md",
      clock: clock(0, 1_000, 1_000, "chain 1"),
    },
    {
      runId: "seed-run",
      timestamp: t0 + 9_000,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet abx",
      text: "Accepting finding 1.",
      clock: clock(1_000, 2_000, 2_000, "chain 1"),
    },
    // Build 2 starts and pauses for a ruling while chain-1 vetters keep running.
    {
      runId: "seed-run",
      timestamp: t0 + 2_000,
      type: "round-started",
      laneId: "chain-2",
      roundId: "build-2-3",
      name: "Seed build",
      title: "Seed build 2",
      label: "build 2",
      target: "try-fix-bug-2",
      spanLabel: "build 2",
      openingNote: null,
      logPath: "/tmp/build-2.log",
      markdownPath: "/tmp/build-2.md",
      phases: [],
    },
    {
      runId: "seed-run",
      timestamp: t0 + 2_000,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      phase: "implement",
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "high", tag: "obh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, 0, 0, "build 2"),
    },
    {
      runId: "seed-run",
      timestamp: t0 + 4_000,
      type: "text",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      text: "Before ruling prose.",
      clock: clock(2_000, 2_000, 2_000, "build 2"),
    },
    {
      runId: "seed-run",
      timestamp: t0 + 5_000,
      type: "slot-finished",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      status: "needs-ruling",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(3_000, 3_000, 3_000, "build 2"),
    },
    {
      runId: "seed-run",
      timestamp: t0 + 5_500,
      type: "ruling-requested",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      ruling: {
        target: "try-fix-bug-2",
        title: "Seed build 2",
        ruling: "/tmp/build-2-ruling.md",
        reports: [],
        fixerSide: null,
        questions: [],
        panel: [],
      },
      rulingText: "# Build ruling\n\nPick option A or B.",
    },
  ]

  let state = createInitialRunState("seed-run")
  for (const [index, event] of events.entries()) {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: index,
    })
  }

  assert.deepEqual(state.laneOrder, ["chain-1", "chain-2"])
  assert.equal(state.status, "awaiting-ruling")
  assert.equal(state.waitingRulings.length, 1)
  assert.equal(state.roundsById["build-1-1"].label, "build 1")
  assert.equal(state.roundsById["chain-1-round-2"].label, "R1")

  // Chain 1 shows both vetters in one phase group and its clock keeps ticking while chain 2 is paused.
  const chain1 = state.lanesById["chain-1"]
  const chain2 = state.lanesById["chain-2"]
  const visible1 = resolveVisibleSelection(state, chain1.container)
  assert.ok(visible1)
  assert.equal(visible1.roundId, "chain-1-round-2")
  assert.equal(visible1.group.groupKey, "vet")
  assert.equal(
    phaseGroupLabel(visible1.group, state.slotsById),
    "vet (abx gbx)",
  )
  assert.equal(visible1.group.slotIds.length, 2)
  assert.equal(
    computeActivePhaseLabel(state, chain1.container),
    "vet (abx gbx)",
  )

  assert.equal(isRulingPausedForLane(state, "chain-1"), false)
  assert.equal(isRulingPausedForLane(state, "chain-2"), true)
  const vetAbx = state.slotsById[makeSlotId("chain-1-round-2", "vet abx")]
  const impl2 = state.slotsById[makeSlotId("build-2-3", "implement 2")]
  assert.equal(isWaitingRulingOnSlot(state, impl2), true)
  assert.equal(isWaitingRulingOnSlot(state, vetAbx), false)

  // At t0 + 14_000: vetAbx last updated at t0 + 9_000 (slotMs=1000) -> 6000ms live; impl2 frozen at 3000ms.
  assert.equal(computeSlotElapsedMs(state, vetAbx, t0 + 14_000), 6_000)
  assert.equal(computeSlotElapsedMs(state, impl2, t0 + 14_000), 3_000)
  assert.equal(
    computeLaneClockMs(state, chain1.container, "chain-1", t0 + 14_000),
    7_000,
  )
  assert.equal(
    computeLaneClockMs(state, chain2.container, "chain-2", t0 + 14_000),
    3_000,
  )

  // Answering the ruling and resuming implement 2 preserves prior items and inserts a resumed divider.
  state = runViewReducer(state, {
    type: "viewer-event",
    eventIndex: events.length,
    event: {
      runId: "seed-run",
      timestamp: t0 + 15_000,
      type: "ruling-answered",
      laneId: "chain-2",
      roundId: "build-2-3",
      target: "try-fix-bug-2",
      answered: true,
      summary: "Use option A.",
    },
  })
  assert.equal(state.waitingRulings.length, 0)
  assert.equal(state.status, "running")
  assert.equal(state.lanesById["chain-2"].status, "in-progress")
  assert.match(
    state.lanesById["chain-2"].container.notices[0]?.text ?? "",
    /Use option A\./,
  )

  state = runViewReducer(state, {
    type: "viewer-event",
    eventIndex: events.length + 1,
    event: {
      runId: "seed-run",
      timestamp: t0 + 16_000,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      phase: "implement",
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "high", tag: "obh" },
      mode: "resumed",
      reportPath: null,
      clock: clock(3_000, 3_000, 3_000, "build 2"),
    },
  })
  const resumedImpl2 = state.slotsById[makeSlotId("build-2-3", "implement 2")]
  assert.equal(resumedImpl2.status, "running")
  assert.equal(resumedImpl2.mode, "resumed")
  assert.deepEqual(
    resumedImpl2.items.map((item) => item.kind),
    ["text", "resumed"],
  )

  // Converging try-report opens the converging container with its rendered report item.
  state = runViewReducer(state, {
    type: "viewer-event",
    eventIndex: events.length + 2,
    event: {
      runId: "seed-run",
      timestamp: t0 + 20_000,
      type: "slot-started",
      laneId: null,
      roundId: "try-report-4",
      slotKey: "try-report",
      phase: "try-report",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, 0, 0, "report"),
    },
  })
  state = runViewReducer(state, {
    type: "viewer-event",
    eventIndex: events.length + 3,
    event: {
      runId: "seed-run",
      timestamp: t0 + 22_000,
      type: "report",
      laneId: null,
      roundId: "try-report-4",
      slotKey: "try-report",
      kind: "try-report",
      path: "/tmp/report.md",
      content:
        "# Seed try report\n\n| Build | Status |\n| --- | --- |\n| 1 | ok |",
    },
  })

  const convergingVisible = resolveVisibleSelection(state, state.converging)
  assert.ok(convergingVisible)
  assert.equal(convergingVisible.roundId, "try-report-4")
  const tryReportSlot =
    state.slotsById[makeSlotId("try-report-4", "try-report")]
  assert.equal(tryReportSlot.items.length, 1)
  assert.equal(tryReportSlot.items[0]?.kind, "report")
})

test("reducer maps multi-auditor report paths, delays converging pane until merge starts, deduplicates replayed events and handles disconnect", () => {
  const t0 = 1_700_000_100_000
  let state = createInitialRunState("file-run")

  const feed = (event: ViewerEvent, eventIndex: number) => {
    state = runViewReducer(state, { type: "viewer-event", event, eventIndex })
  }

  feed(
    {
      runId: "file-run",
      timestamp: t0,
      type: "run-started",
      command: "pnpm audit-round file-audit run src/foo.ts",
      commandKind: "file-audit-run",
      target: "src/foo.ts",
      title: "File audit of src/foo.ts",
    },
    0,
  )
  feed(
    {
      runId: "file-run",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "round-1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-4-6",
      effort: "high",
      worktreePath: null,
      status: "in-progress",
    },
    1,
  )
  feed(
    {
      runId: "file-run",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "round-1",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    },
    2,
  )
  // Multi-auditor round-started emits laneId=null; converging container stays empty until merge starts.
  feed(
    {
      runId: "file-run",
      timestamp: t0 + 20,
      type: "round-started",
      laneId: null,
      roundId: "round-1",
      name: "Round",
      title: "File audit of src/foo.ts (round 1)",
      label: "R1",
      target: "src/foo.ts",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/fa.log",
      markdownPath: "/tmp/fa.md",
      phases: [],
    },
    3,
  )
  assert.equal(state.converging.roundIds.length, 0)

  feed(
    {
      runId: "file-run",
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit 1",
      phase: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/evidence/audit-1.md",
      clock: clock(0),
    },
    4,
  )
  feed(
    {
      runId: "file-run",
      timestamp: t0 + 40,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "rebut 1",
      phase: "rebut",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/evidence/rebut-1.md",
      clock: clock(0, 10, 10),
    },
    5,
  )
  feed(
    {
      runId: "file-run",
      timestamp: t0 + 50,
      type: "slot-started",
      laneId: null,
      roundId: "round-1",
      slotKey: "merge",
      phase: "merge",
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "high", tag: "obh" },
      mode: "fresh",
      reportPath: "/evidence/merge.md",
      clock: clock(0, 20, 20),
    },
    6,
  )

  // Duplicate event index on reconnect is ignored cleanly.
  feed(
    {
      runId: "file-run",
      timestamp: t0 + 55,
      type: "text",
      laneId: null,
      roundId: "round-1",
      slotKey: "merge",
      text: "duplicate should be ignored",
      clock: clock(5, 25, 25),
    },
    6,
  )
  assert.equal(state.slotsById[makeSlotId("round-1", "merge")].items.length, 0)

  // Report path index maps audit 1 and merge, while unknown earlier-run path is absent.
  const audit1Locator = state.reportPathToSlot["/evidence/audit-1.md"]
  assert.ok(audit1Locator)
  assert.equal(audit1Locator.laneId, "auditor-1")
  assert.equal(audit1Locator.slotKey, "audit 1")
  assert.equal(state.reportPathToSlot["/evidence/earlier-run.md"], undefined)
  assert.equal(state.converging.roundIds.length, 1)

  // Focus slot pins auditor-1 to audit 1 and clears unrelated maximization.
  state = runViewReducer(state, {
    type: "toggle-maximize-slot",
    slotId: makeSlotId("round-1", "merge"),
  })
  assert.deepEqual(state.maximizedPane, {
    kind: "slot",
    slotId: makeSlotId("round-1", "merge"),
  })
  state = runViewReducer(state, { type: "focus-slot", locator: audit1Locator })
  assert.equal(state.maximizedPane, null)
  assert.equal(state.focusedSlotId, audit1Locator.slotId)
  const visibleAuditor1 = resolveVisibleSelection(
    state,
    state.lanesById["auditor-1"].container,
  )
  assert.equal(visibleAuditor1?.group.groupKey, "audit 1")
  assert.equal(visibleAuditor1?.isPinned, true)
  assert.equal(visibleAuditor1?.hasNewer, true)

  // Follow latest returns auditor-1 to rebut 1.
  state = runViewReducer(state, {
    type: "follow-latest",
    containerKey: "auditor-1",
  })
  const unpinnedAuditor1 = resolveVisibleSelection(
    state,
    state.lanesById["auditor-1"].container,
  )
  assert.equal(unpinnedAuditor1?.group.groupKey, "rebut 1")
  assert.equal(unpinnedAuditor1?.isPinned, false)

  // Selecting converging container phase works with CONVERGING_CONTAINER_KEY.
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: CONVERGING_CONTAINER_KEY,
    roundId: "round-1",
    groupKey: "merge",
  })
  assert.equal(
    resolveVisibleSelection(state, state.converging)?.group.groupKey,
    "merge",
  )

  // Disconnection via run-end freezes still-running slots and marks them disconnected.
  const disconnectedSummary: ViewerRunEntry = {
    runId: "file-run",
    command: "pnpm audit-round file-audit run src/foo.ts",
    commandKind: "file-audit-run",
    target: "src/foo.ts",
    title: "File audit of src/foo.ts",
    status: "disconnected",
    startedAt: t0,
    endedAt: t0 + 90,
    waitingRulings: [],
  }
  state = runViewReducer(state, { type: "run-end", run: disconnectedSummary })
  assert.equal(state.status, "disconnected")
  assert.equal(
    state.slotsById[makeSlotId("round-1", "merge")].status,
    "disconnected",
  )
})

test("reducer updates slot fields, items and container clock across all slot event kinds", () => {
  const t0 = 1_700_000_200_000
  const events: ViewerEvent[] = [
    {
      runId: "slot-run",
      timestamp: t0,
      type: "run-started",
      command: "pnpm audit-round round demo",
      commandKind: "round",
      target: "demo",
      title: "Audit round of demo",
    },
    {
      runId: "slot-run",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      phase: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "slot-run",
      timestamp: t0 + 200,
      type: "session",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      sessionId: "sess-1",
      clock: clock(100),
    },
    {
      runId: "slot-run",
      timestamp: t0 + 300,
      type: "model",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      clock: clock(200),
    },
    {
      runId: "slot-run",
      timestamp: t0 + 400,
      type: "context",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      context: { tokens: 50_000, window: 200_000 },
      clock: clock(300),
    },
    {
      runId: "slot-run",
      timestamp: t0 + 500,
      type: "compaction",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      count: 1,
      clock: clock(400),
    },
    {
      runId: "slot-run",
      timestamp: t0 + 600,
      type: "tool",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      invocation: "read src/foo.ts",
      stepMs: 100,
      context: { tokens: 30_000, window: 200_000 },
      contextDelta: -20_000,
      clock: clock(500),
    },
    {
      runId: "slot-run",
      timestamp: t0 + 700,
      type: "diagnostic",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      text: "retrying once",
      clock: clock(600),
    },
    {
      runId: "slot-run",
      timestamp: t0 + 800,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: "clean",
      tokens: [],
      clock: clock(700),
    },
  ]

  let state = createInitialRunState("slot-run")
  for (const [index, event] of events.entries()) {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: index,
    })
  }

  const slot = state.slotsById[makeSlotId("round-1", "audit")]
  assert.equal(state.roundsById["round-1"].label, "round-1")
  assert.equal(slot.sessionId, "sess-1")
  assert.deepEqual(slot.selection, {
    model: "claude-opus-5",
    effort: "xhigh",
    tag: "abx",
  })
  assert.deepEqual(slot.context, { tokens: 30_000, window: 200_000 })
  assert.deepEqual(slot.peakContext, { tokens: 50_000, window: 200_000 })
  assert.equal(slot.compactionCount, 1)
  assert.equal(slot.toolCount, 1)
  assert.equal(slot.outcome, "clean")
  assert.equal(slot.status, "finished")
  assert.deepEqual(
    slot.items.map((item) => item.kind),
    ["tool", "diagnostic"],
  )
  assert.notEqual(slot.items[0]?.id, slot.items[1]?.id)
  assert.equal(state.lanesById.default.container.lastClock?.runMs, 700)
  assert.deepEqual(state.lanesById.default.container.latestContext, {
    tokens: 30_000,
    window: 200_000,
  })
})

test("pre-fix ruling with null slotKey pauses the lane clock without marking finished slots as waiting", () => {
  const t0 = 1_700_000_300_000
  const events: ViewerEvent[] = [
    {
      runId: "prefix-ruling-run",
      timestamp: t0,
      type: "run-started",
      command: "pnpm audit-round round demo",
      commandKind: "round",
      target: "demo",
      title: "Audit round of demo",
    },
    {
      runId: "prefix-ruling-run",
      timestamp: t0 + 50,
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
      status: "in-progress",
    },
    {
      runId: "prefix-ruling-run",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      phase: "audit",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/audit.md",
      clock: clock(0),
    },
    {
      runId: "prefix-ruling-run",
      timestamp: t0 + 2_100,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(2_000, 2_000, 2_000),
    },
    {
      runId: "prefix-ruling-run",
      timestamp: t0 + 2_200,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "rebut",
      phase: "rebut",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/rebut.md",
      clock: clock(0, 2_100, 2_100),
    },
    {
      runId: "prefix-ruling-run",
      timestamp: t0 + 3_200,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "rebut",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(1_000, 3_100, 3_100),
    },
    {
      runId: "prefix-ruling-run",
      timestamp: t0 + 3_500,
      type: "ruling-requested",
      laneId: "default",
      roundId: "round-1",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "Audit round of demo",
        ruling: null,
        reports: ["/evidence/audit.md", "/evidence/rebut.md"],
        fixerSide: null,
        questions: [{ finding: 1, needs: "winner" }],
        panel: ["abx", "otx"],
      },
      rulingText: null,
    },
  ]

  let state = createInitialRunState("prefix-ruling-run")
  for (const [index, event] of events.entries()) {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: index,
    })
  }

  const defaultLane = state.lanesById.default
  const auditSlot = state.slotsById[makeSlotId("round-1", "audit")]
  const rebutSlot = state.slotsById[makeSlotId("round-1", "rebut")]

  assert.equal(defaultLane.status, "awaiting-ruling")
  assert.equal(isRulingPausedForLane(state, "default"), true)
  assert.equal(
    computeLaneClockMs(state, defaultLane.container, "default", t0 + 10_000),
    3_100,
  )
  assert.equal(isWaitingRulingOnSlot(state, auditSlot), false)
  assert.equal(isWaitingRulingOnSlot(state, rebutSlot), false)
  assert.equal(auditSlot.status, "finished")
  assert.equal(rebutSlot.status, "finished")
})

test("focus-slot follows later phases when targeting the latest phase and pins when targeting an earlier phase", () => {
  const t0 = 1_700_000_400_000
  let state = createInitialRunState("focus-follow-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "focus-follow-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
  })
  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 100,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    phase: "audit",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: "/evidence/audit.md",
    clock: clock(0),
  })
  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 500,
    type: "slot-finished",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(400),
  })
  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 600,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "rebut",
    phase: "rebut",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: "/evidence/rebut.md",
    clock: clock(0, 500, 500),
  })
  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 900,
    type: "slot-finished",
    laneId: "default",
    roundId: "round-1",
    slotKey: "rebut",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(300, 800, 800),
  })

  // Focusing the latest phase (`rebut`) keeps the container unpinned so a later `fix` phase auto-follows.
  const rebutLocator = state.reportPathToSlot["/evidence/rebut.md"]
  assert.ok(rebutLocator)
  state = runViewReducer(state, { type: "focus-slot", locator: rebutLocator })
  assert.equal(state.focusedSlotId, rebutLocator.slotId)
  const visibleRebut = resolveVisibleSelection(
    state,
    state.lanesById.default.container,
  )
  assert.equal(visibleRebut?.group.groupKey, "rebut")
  assert.equal(visibleRebut?.isPinned, false)

  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 1_200,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "fix",
    phase: "fix",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 1_100, 1_100),
  })
  const visibleFix = resolveVisibleSelection(
    state,
    state.lanesById.default.container,
  )
  assert.equal(visibleFix?.group.groupKey, "fix")
  assert.equal(visibleFix?.isPinned, false)

  // Focusing an earlier phase (`audit`) pins the container so further phases stay behind it.
  const auditLocator = state.reportPathToSlot["/evidence/audit.md"]
  assert.ok(auditLocator)
  state = runViewReducer(state, { type: "focus-slot", locator: auditLocator })
  const pinnedAudit = resolveVisibleSelection(
    state,
    state.lanesById.default.container,
  )
  assert.equal(pinnedAudit?.group.groupKey, "audit")
  assert.equal(pinnedAudit?.isPinned, true)
  assert.equal(pinnedAudit?.hasNewer, true)

  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 1_500,
    type: "slot-finished",
    laneId: "default",
    roundId: "round-1",
    slotKey: "fix",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(300, 1_400, 1_400),
  })
  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 1_600,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "watch",
    phase: "watch",
    assistant: "claude",
    selection: { model: "claude-opus-5-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 1_500, 1_500),
  })
  const stillPinnedAudit = resolveVisibleSelection(
    state,
    state.lanesById.default.container,
  )
  assert.equal(stillPinnedAudit?.group.groupKey, "audit")
  assert.equal(stillPinnedAudit?.isPinned, true)
  assert.equal(stillPinnedAudit?.hasNewer, true)
})

test("phaseGroupLabel formats capability tags on all AI phases, preserves tags on partial model updates and leaves runner steps plain", () => {
  const t0 = 1_700_000_500_000
  let state = createInitialRunState("phase-label-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "phase-label-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
  })
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 100,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    phase: "audit",
    assistant: "claude",
    selection: { model: "opus", effort: "high", tag: "abh" },
    mode: "fresh",
    reportPath: "/evidence/audit.md",
    clock: clock(0),
  })
  assert.equal(
    computeActivePhaseLabel(state, state.lanesById.default.container),
    "audit (abh)",
  )

  // A runtime model event updates the tag, and a later model event with tag: null keeps it.
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 150,
    type: "model",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    assistant: "claude",
    selection: { model: "claude-opus-5-5", effort: "xhigh", tag: "abx" },
    clock: clock(50),
  })
  assert.equal(
    computeActivePhaseLabel(state, state.lanesById.default.container),
    "audit (abx)",
  )
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 180,
    type: "model",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    assistant: "claude",
    selection: { model: "claude-opus-5-5", effort: null, tag: null },
    clock: clock(80),
  })
  assert.equal(
    computeActivePhaseLabel(state, state.lanesById.default.container),
    "audit (abx)",
  )

  feed({
    runId: "phase-label-run",
    timestamp: t0 + 200,
    type: "slot-finished",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(100),
  })

  // Single vet slot formats as `vet (<tag>)`, then two vet slots format as `vet (<tag1> <tag2>)`.
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 300,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "vet gbx",
    phase: "vet",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: "/evidence/vet-gbx.md",
    clock: clock(0),
  })
  assert.equal(
    computeActivePhaseLabel(state, state.lanesById.default.container),
    "vet (gbx)",
  )
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 310,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "vet otx",
    phase: "vet",
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/vet-otx.md",
    clock: clock(0),
  })
  assert.equal(
    computeActivePhaseLabel(state, state.lanesById.default.container),
    "vet (gbx otx)",
  )

  // All remaining AI phases format capability tags too, and multi-auditor slots keep their index.
  for (const entry of [
    {
      roundId: "round-1",
      slotKey: "rebut",
      phase: "rebut" as const,
      laneId: "default" as string | null,
      tag: "abx",
    },
    {
      roundId: "round-1",
      slotKey: "rule",
      phase: "rule" as const,
      laneId: "default" as string | null,
      tag: "otx",
    },
    {
      roundId: "round-1",
      slotKey: "fix",
      phase: "fix" as const,
      laneId: "default" as string | null,
      tag: "gbx",
    },
    {
      roundId: "round-1",
      slotKey: "watch",
      phase: "watch" as const,
      laneId: "default" as string | null,
      tag: "abx",
    },
    {
      roundId: "round-1",
      slotKey: "implement 1",
      phase: "implement" as const,
      laneId: "default" as string | null,
      tag: "gbx",
    },
    {
      roundId: "round-1",
      slotKey: "pick",
      phase: "pick" as const,
      laneId: "default" as string | null,
      tag: "abx",
    },
    {
      roundId: "round-1",
      slotKey: "close",
      phase: "close" as const,
      laneId: "default" as string | null,
      tag: "gbx",
    },
    {
      roundId: "round-2",
      slotKey: "audit 1",
      phase: "audit" as const,
      laneId: "auditor-1" as string | null,
      tag: "abx",
    },
    {
      roundId: "round-2",
      slotKey: "merge",
      phase: "merge" as const,
      laneId: null,
      tag: "abx",
    },
    {
      roundId: "round-2",
      slotKey: "try-report",
      phase: "try-report" as const,
      laneId: null,
      tag: "otx",
    },
  ]) {
    feed({
      runId: "phase-label-run",
      timestamp: t0 + 400,
      type: "slot-started",
      laneId: entry.laneId,
      roundId: entry.roundId,
      slotKey: entry.slotKey,
      phase: entry.phase,
      assistant: "claude",
      selection: { model: "claude-opus-5-5", effort: "xhigh", tag: entry.tag },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
  }

  const defaultGroups =
    state.lanesById.default.container.phaseGroupsByRound["round-1"]
  assert.deepEqual(
    defaultGroups.map((group) => phaseGroupLabel(group, state.slotsById)),
    [
      "audit (abx)",
      "vet (gbx otx)",
      "rebut (abx)",
      "rule (otx)",
      "fix (gbx)",
      "watch (abx)",
      "implement 1 (gbx)",
      "pick (abx)",
      "close (gbx)",
    ],
  )
  assert.deepEqual(
    state.lanesById["auditor-1"].container.phaseGroupsByRound["round-2"].map(
      (group) => phaseGroupLabel(group, state.slotsById),
    ),
    ["audit 1 (abx)"],
  )
  assert.deepEqual(
    state.converging.phaseGroupsByRound["round-2"].map((group) =>
      phaseGroupLabel(group, state.slotsById),
    ),
    ["merge (abx)", "try-report (otx)"],
  )

  // Tagged design slots format as `design (<tag>)` and `design (<tag1> <tag2>)`.
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 450,
    type: "slot-started",
    laneId: "default",
    roundId: "round-4",
    slotKey: "design 1",
    phase: "design",
    assistant: "claude",
    selection: { model: "claude-opus-5-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.equal(
    computeActivePhaseLabel(state, state.lanesById.default.container),
    "design (abx)",
  )
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 460,
    type: "slot-started",
    laneId: "default",
    roundId: "round-4",
    slotKey: "design 2",
    phase: "design",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.equal(
    computeActivePhaseLabel(state, state.lanesById.default.container),
    "design (abx gbx)",
  )

  // Missing tags fall back to plain slotKey or `<phase> (<count>)`, and runner steps stay plain.
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 500,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "audit",
    phase: "audit",
    assistant: null,
    selection: null,
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 510,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "vet gbx",
    phase: "vet",
    assistant: null,
    selection: null,
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 515,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "fix",
    phase: "fix",
    assistant: null,
    selection: null,
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 517,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "design 1",
    phase: "design",
    assistant: null,
    selection: null,
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 518,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "pnpm check",
    phase: "step",
    assistant: null,
    selection: null,
    mode: null,
    reportPath: null,
    clock: clock(0),
  })
  assert.deepEqual(
    state.lanesById.default.container.phaseGroupsByRound["round-3"].map(
      (group) => phaseGroupLabel(group, state.slotsById),
    ),
    ["audit", "vet gbx", "fix", "design 1", "pnpm check"],
  )
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 520,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "vet otx",
    phase: "vet",
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 525,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "design 2",
    phase: "design",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.deepEqual(
    state.lanesById.default.container.phaseGroupsByRound["round-3"].map(
      (group) => phaseGroupLabel(group, state.slotsById),
    ),
    ["audit", "vet (2)", "fix", "design (2)", "pnpm check"],
  )
})

test("select-round preserves manual phase selection across rounds with missing-phase fallback and resets on follow-latest or live advance", () => {
  const t0 = 1_700_000_600_000
  let state = createInitialRunState("sticky-phase-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  const addRound = (roundId: string, label: string, offset: number) => {
    feed({
      runId: "sticky-phase-run",
      timestamp: t0 + offset,
      type: "round-started",
      laneId: "chain-1",
      roundId,
      name: "Round",
      title: `Round ${label}`,
      label,
      target: "demo",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: `/tmp/${roundId}.log`,
      markdownPath: `/tmp/${roundId}.md`,
      phases: [],
    })
  }

  const addSlot = (params: {
    readonly roundId: string
    readonly slotKey: string
    readonly phase: "implement" | "audit" | "vet" | "rebut" | "fix" | "watch"
    readonly offset: number
    readonly finished?: boolean
    readonly reportPath?: string | null
    readonly tag?: string
  }) => {
    feed({
      runId: "sticky-phase-run",
      timestamp: t0 + params.offset,
      type: "slot-started",
      laneId: "chain-1",
      roundId: params.roundId,
      slotKey: params.slotKey,
      phase: params.phase,
      assistant: "gemini",
      selection: {
        model: "gemini-4-neon",
        effort: "xhigh",
        tag: params.tag ?? "gbx",
      },
      mode: "fresh",
      reportPath: params.reportPath ?? null,
      clock: clock(0),
    })
    if (params.finished !== false) {
      feed({
        runId: "sticky-phase-run",
        timestamp: t0 + params.offset + 50,
        type: "slot-finished",
        laneId: "chain-1",
        roundId: params.roundId,
        slotKey: params.slotKey,
        status: "finished",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(50),
      })
    }
  }

  feed({
    runId: "sticky-phase-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
  })
  feed({
    runId: "sticky-phase-run",
    timestamp: t0 + 10,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "gemini",
    model: "gemini-4-neon",
    effort: "xhigh",
    worktreePath: "/tmp/try-1",
    status: "in-progress",
  })

  addRound("build-1-1", "build 1", 100)
  addSlot({
    roundId: "build-1-1",
    slotKey: "implement 1",
    phase: "implement",
    offset: 110,
  })

  addRound("round-1", "R1", 200)
  addSlot({
    roundId: "round-1",
    slotKey: "audit",
    phase: "audit",
    offset: 210,
    reportPath: "/evidence/r1-audit.md",
  })
  addSlot({
    roundId: "round-1",
    slotKey: "vet gbx",
    phase: "vet",
    offset: 310,
    reportPath: "/evidence/r1-vet-gbx.md",
  })
  addSlot({
    roundId: "round-1",
    slotKey: "rebut",
    phase: "rebut",
    offset: 410,
    reportPath: "/evidence/r1-rebut.md",
  })
  addSlot({
    roundId: "round-1",
    slotKey: "fix",
    phase: "fix",
    offset: 510,
  })
  addSlot({
    roundId: "round-1",
    slotKey: "watch",
    phase: "watch",
    offset: 610,
  })

  // R2 omits rebut and ends on fix.
  addRound("round-2", "R2", 700)
  addSlot({
    roundId: "round-2",
    slotKey: "audit",
    phase: "audit",
    offset: 710,
    reportPath: "/evidence/r2-audit.md",
  })
  addSlot({
    roundId: "round-2",
    slotKey: "vet gbx",
    phase: "vet",
    offset: 810,
  })
  addSlot({
    roundId: "round-2",
    slotKey: "fix",
    phase: "fix",
    offset: 910,
  })

  const visible = () =>
    resolveVisibleSelection(state, state.lanesById["chain-1"].container)

  // With no manual phase selection, select-round opens the target round's last phase.
  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-1",
  })
  assert.equal(visible()?.roundId, "round-1")
  assert.equal(visible()?.group.groupKey, "watch")
  assert.equal(visible()?.isPinned, true)

  // Selecting the current latest phase (`fix` on R2) stays unpinned yet keeps `fix` when switching to R1 (whose last phase is `watch`).
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "chain-1",
    roundId: "round-2",
    groupKey: "fix",
  })
  assert.equal(visible()?.roundId, "round-2")
  assert.equal(visible()?.group.groupKey, "fix")
  assert.equal(visible()?.isPinned, false)

  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-1",
  })
  assert.equal(visible()?.roundId, "round-1")
  assert.equal(visible()?.group.groupKey, "fix")
  assert.equal(visible()?.isPinned, true)
  assert.equal(visible()?.hasNewer, true)

  // Selecting `audit` on R1 keeps `audit` when switching to R2.
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "chain-1",
    roundId: "round-1",
    groupKey: "audit",
  })
  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-2",
  })
  assert.equal(visible()?.roundId, "round-2")
  assert.equal(visible()?.group.groupKey, "audit")
  assert.equal(visible()?.isPinned, true)

  // Selecting `rebut` on R1 falls back to R2's last phase (`fix`, unpinned because it is latest) and build 1's `implement 1`, then restores `rebut` on R1.
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "chain-1",
    roundId: "round-1",
    groupKey: "rebut",
  })
  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-2",
  })
  assert.equal(visible()?.roundId, "round-2")
  assert.equal(visible()?.group.groupKey, "fix")
  assert.equal(visible()?.isPinned, false)

  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "build-1-1",
  })
  assert.equal(visible()?.roundId, "build-1-1")
  assert.equal(visible()?.group.groupKey, "implement 1")
  assert.equal(visible()?.isPinned, true)

  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-1",
  })
  assert.equal(visible()?.roundId, "round-1")
  assert.equal(visible()?.group.groupKey, "rebut")
  assert.equal(visible()?.isPinned, true)

  // When R3 starts `vet`, selecting latest `vet` keeps preference across sibling vetter arrivals, and auto-advancing to `rebut` clears it.
  addRound("round-3", "R3", 1_000)
  addSlot({
    roundId: "round-3",
    slotKey: "audit",
    phase: "audit",
    offset: 1_010,
    reportPath: "/evidence/r3-audit.md",
  })
  addSlot({
    roundId: "round-3",
    slotKey: "vet abx",
    phase: "vet",
    offset: 1_110,
    finished: false,
    tag: "abx",
  })
  // Container stays pinned to R1 `rebut` while new events arrive.
  assert.equal(visible()?.roundId, "round-1")
  assert.equal(visible()?.group.groupKey, "rebut")

  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "chain-1",
    roundId: "round-3",
    groupKey: "vet",
  })
  assert.equal(visible()?.roundId, "round-3")
  assert.equal(visible()?.group.groupKey, "vet")
  assert.equal(visible()?.isPinned, false)

  // Adding sibling vetter `vet gbx` keeps `vet` as preferredGroupKey.
  addSlot({
    roundId: "round-3",
    slotKey: "vet gbx",
    phase: "vet",
    offset: 1_120,
    finished: false,
    tag: "gbx",
  })
  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-1",
  })
  assert.equal(visible()?.roundId, "round-1")
  assert.equal(visible()?.group.groupKey, "vet")

  // Return to R3 `vet` (unpinned) and advance live to `rebut`: preferredGroupKey clears so switching to R1 lands on R1's last phase (`watch`).
  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-3",
  })
  assert.equal(visible()?.roundId, "round-3")
  assert.equal(visible()?.group.groupKey, "vet")
  assert.equal(visible()?.isPinned, false)

  addSlot({
    roundId: "round-3",
    slotKey: "rebut",
    phase: "rebut",
    offset: 1_210,
    finished: false,
  })
  assert.equal(visible()?.roundId, "round-3")
  assert.equal(visible()?.group.groupKey, "rebut")
  assert.equal(visible()?.isPinned, false)

  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-1",
  })
  assert.equal(visible()?.roundId, "round-1")
  assert.equal(visible()?.group.groupKey, "watch")

  // `follow-latest` clears both pin and preferredGroupKey.
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "chain-1",
    roundId: "round-1",
    groupKey: "audit",
  })
  state = runViewReducer(state, {
    type: "follow-latest",
    containerKey: "chain-1",
  })
  assert.equal(visible()?.roundId, "round-3")
  assert.equal(visible()?.group.groupKey, "rebut")
  assert.equal(visible()?.isPinned, false)

  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-1",
  })
  assert.equal(visible()?.roundId, "round-1")
  assert.equal(visible()?.group.groupKey, "watch")

  // `focus-slot` records the focused phase group so a subsequent `select-round` keeps it.
  const r1AuditLocator = state.reportPathToSlot["/evidence/r1-audit.md"]
  assert.ok(r1AuditLocator)
  state = runViewReducer(state, { type: "focus-slot", locator: r1AuditLocator })
  assert.equal(visible()?.roundId, "round-1")
  assert.equal(visible()?.group.groupKey, "audit")

  state = runViewReducer(state, {
    type: "select-round",
    containerKey: "chain-1",
    roundId: "round-3",
  })
  assert.equal(visible()?.roundId, "round-3")
  assert.equal(visible()?.group.groupKey, "audit")
  assert.equal(visible()?.isPinned, true)
  assert.equal(visible()?.hasNewer, true)
})

test("manages ruling document visibility and unified slot/ruling maximisation transitions", () => {
  const t0 = 1_700_000_700_000
  let state = createInitialRunState("ruling-max-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  assert.equal(hasExpandedRulingDocument(state), false)

  feed({
    runId: "ruling-max-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
  })
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 10,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "build-1",
    slotKey: "implement 1",
    phase: "implement",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: "/evidence/impl-1.md",
    clock: clock(0, 0, 0, "build 1"),
  })
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 20,
    type: "slot-started",
    laneId: "chain-2",
    roundId: "build-2",
    slotKey: "implement 2",
    phase: "implement",
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/impl-2.md",
    clock: clock(0, 0, 0, "build 2"),
  })

  // Pre-fix ruling with null rulingText cannot be expanded or maximised.
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 30,
    type: "ruling-requested",
    laneId: "chain-1",
    roundId: "build-1",
    slotKey: "implement 1",
    ruling: {
      target: "try-demo-1",
      title: "Seed build 1",
      ruling: null,
      reports: [],
      fixerSide: null,
      questions: [{ finding: 1, needs: "winner" }],
      panel: ["abx"],
    },
    rulingText: null,
  })
  const ruling1Id = "try-demo-1::build-1"
  assert.equal(state.waitingRulings[0]?.documentHidden, false)
  assert.equal(hasExpandedRulingDocument(state), false)

  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: ruling1Id,
  })
  assert.equal(state.maximizedPane, null)
  state = runViewReducer(state, {
    type: "toggle-ruling-document",
    rulingId: ruling1Id,
  })
  assert.equal(state.waitingRulings[0]?.documentHidden, false)

  // Ruling with a document starts expanded (`documentHidden: false`).
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 40,
    type: "ruling-requested",
    laneId: "chain-2",
    roundId: "build-2",
    slotKey: "implement 2",
    ruling: {
      target: "try-demo-2",
      title: "Seed build 2",
      ruling: "/evidence/ruling-2.md",
      reports: ["/evidence/impl-2.md"],
      fixerSide: null,
      questions: [],
      panel: [],
    },
    rulingText: "# Ruling 2\n\nPick option A or B.",
  })
  const ruling2Id = "try-demo-2::build-2"
  assert.equal(state.waitingRulings[1]?.documentHidden, false)
  assert.equal(hasExpandedRulingDocument(state), true)

  // Hiding the document clears expanded state; maximising while hidden un-hides it.
  state = runViewReducer(state, {
    type: "toggle-ruling-document",
    rulingId: ruling2Id,
  })
  assert.equal(state.waitingRulings[1]?.documentHidden, true)
  assert.equal(hasExpandedRulingDocument(state), false)

  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: ruling2Id,
  })
  assert.deepEqual(state.maximizedPane, { kind: "ruling", rulingId: ruling2Id })
  assert.equal(state.waitingRulings[1]?.documentHidden, false)
  assert.equal(hasExpandedRulingDocument(state), true)

  // Hiding the document of a maximised ruling exits maximisation.
  state = runViewReducer(state, {
    type: "toggle-ruling-document",
    rulingId: ruling2Id,
  })
  assert.equal(state.waitingRulings[1]?.documentHidden, true)
  assert.equal(state.maximizedPane, null)

  // Re-requesting the same ruling resets `documentHidden` to false.
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 50,
    type: "ruling-requested",
    laneId: "chain-2",
    roundId: "build-2",
    slotKey: "implement 2",
    ruling: {
      target: "try-demo-2",
      title: "Seed build 2",
      ruling: "/evidence/ruling-2.md",
      reports: ["/evidence/impl-2.md"],
      fixerSide: null,
      questions: [],
      panel: [],
    },
    rulingText: "# Ruling 2\n\nUpdated options.",
  })
  assert.equal(state.waitingRulings[1]?.documentHidden, false)

  // Toggling maximise twice on the same ruling restores it, and `clear-maximize` clears either kind.
  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: ruling2Id,
  })
  assert.deepEqual(state.maximizedPane, { kind: "ruling", rulingId: ruling2Id })
  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: ruling2Id,
  })
  assert.equal(state.maximizedPane, null)

  // Swapping between ruling and slot maximisation and exiting via `clear-maximize` or `focus-slot`.
  const impl1Id = makeSlotId("build-1", "implement 1")
  const impl2Locator = state.reportPathToSlot["/evidence/impl-2.md"]
  assert.ok(impl2Locator)

  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: ruling2Id,
  })
  state = runViewReducer(state, {
    type: "toggle-maximize-slot",
    slotId: impl1Id,
  })
  assert.deepEqual(state.maximizedPane, { kind: "slot", slotId: impl1Id })

  state = runViewReducer(state, { type: "clear-maximize" })
  assert.equal(state.maximizedPane, null)

  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: ruling2Id,
  })
  state = runViewReducer(state, { type: "focus-slot", locator: impl2Locator })
  assert.equal(state.maximizedPane, null)
  assert.equal(state.focusedSlotId, impl2Locator.slotId)

  // Focusing the currently maximised slot preserves its maximisation, while answering an unrelated ruling leaves maximisation intact.
  state = runViewReducer(state, {
    type: "toggle-maximize-slot",
    slotId: impl2Locator.slotId,
  })
  state = runViewReducer(state, { type: "focus-slot", locator: impl2Locator })
  assert.deepEqual(state.maximizedPane, {
    kind: "slot",
    slotId: impl2Locator.slotId,
  })

  // Answering the maximised ruling clears `maximizedPane`, whereas answering another ruling keeps it.
  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: ruling2Id,
  })
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 60,
    type: "ruling-answered",
    laneId: "chain-1",
    roundId: "build-1",
    target: "try-demo-1",
    answered: true,
    summary: "Picked winner.",
  })
  assert.deepEqual(state.maximizedPane, { kind: "ruling", rulingId: ruling2Id })

  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 70,
    type: "ruling-answered",
    laneId: "chain-2",
    roundId: "build-2",
    target: "try-demo-2",
    answered: true,
    summary: "Option A.",
  })
  assert.equal(state.maximizedPane, null)

  // `run-finished` and `run-end` clear a maximised ruling while preserving a maximised slot.
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 80,
    type: "ruling-requested",
    laneId: "chain-2",
    roundId: "build-2",
    slotKey: "implement 2",
    ruling: {
      target: "try-demo-2",
      title: "Seed build 2",
      ruling: "/evidence/ruling-2.md",
      reports: [],
      fixerSide: null,
      questions: [],
      panel: [],
    },
    rulingText: "# Final ruling",
  })
  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: ruling2Id,
  })
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 90,
    type: "run-finished",
    status: "interrupted",
    exitCode: 0,
    elapsedMs: 90,
  })
  assert.equal(state.maximizedPane, null)

  state = runViewReducer(state, {
    type: "toggle-maximize-slot",
    slotId: impl1Id,
  })
  state = runViewReducer(state, {
    type: "run-end",
    run: {
      runId: "ruling-max-run",
      command: "pnpm audit-round file-audit build demo",
      commandKind: "file-audit-build",
      target: "demo",
      title: "Seed try of demo",
      status: "interrupted",
      startedAt: t0,
      endedAt: t0 + 100,
      waitingRulings: [],
    },
  })
  assert.deepEqual(state.maximizedPane, { kind: "slot", slotId: impl1Id })
})

test("tokens events advance slot and container clocks", () => {
  const t0 = 1_700_000_800_000
  let state = createInitialRunState("tokens-clock-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "tokens-clock-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
  })
  feed({
    runId: "tokens-clock-run",
    timestamp: t0 + 50,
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
    status: "in-progress",
  })
  feed({
    runId: "tokens-clock-run",
    timestamp: t0 + 100,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    phase: "audit",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 0),
  })
  feed({
    runId: "tokens-clock-run",
    timestamp: t0 + 3_100,
    type: "context",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    context: { tokens: 42_000, window: 200_000 },
    clock: clock(3_000, 3_000, 3_000),
  })
  feed({
    runId: "tokens-clock-run",
    timestamp: t0 + 6_100,
    type: "tokens",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    models: [
      {
        model: "gemini-4-neon",
        input: 40_385_600,
        cached: 37_731_900,
        output: 288_600,
      },
    ],
    clock: clock(6_000, 6_000, 6_000),
  })

  const slot = state.slotsById[makeSlotId("round-1", "audit")]
  assert.ok(slot)
  assert.equal(slot.clock.slotMs, 6_000)
  assert.equal(slot.lastClockAt, t0 + 6_100)
  assert.deepEqual(slot.context, { tokens: 42_000, window: 200_000 })
  assert.equal(state.lanesById.default.container.lastClock?.runMs, 6_000)
  assert.equal(
    state.lanesById.default.container.lastClock?.atTimestamp,
    t0 + 6_100,
  )
  assert.equal(computeSlotElapsedMs(state, slot, t0 + 8_100), 8_000)
  assert.equal(
    computeLaneClockMs(
      state,
      state.lanesById.default.container,
      "default",
      t0 + 8_100,
    ),
    8_000,
  )
})

test("phaseGroupKey stacks unbarriered parallel audit, vet, rebut and rule slots inside a seed-try chain lane, labels multi-slot groups and sorts auditor lanes contiguously", () => {
  const t0 = 1_700_000_900_000
  let state = createInitialRunState("seed-try-grouped")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "seed-try-grouped",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
  })
  feed({
    runId: "seed-try-grouped",
    timestamp: t0 + 10,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "gemini",
    model: "gemini-4-neon",
    effort: "high",
    worktreePath: "/tmp/repo-edu-try-demo-1",
    status: "in-progress",
  })
  feed({
    runId: "seed-try-grouped",
    timestamp: t0 + 20,
    type: "round-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    name: "Audit round",
    title: "Seed try chain 1: R1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/r1.log",
    markdownPath: "/tmp/r1.md",
    phases: [],
  })

  // Both parallel audits start in the shared `audit` phaseGroupKey.
  feed({
    runId: "seed-try-grouped",
    timestamp: t0 + 100,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit 1",
    phase: "audit",
    phaseGroupKey: "audit",
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
    mode: "fresh",
    reportPath: "/evidence/audit-1.md",
    clock: clock(0, 0, 0, "chain 1"),
  })
  feed({
    runId: "seed-try-grouped",
    timestamp: t0 + 110,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit 2",
    phase: "audit",
    phaseGroupKey: "audit",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "high", tag: "gbh" },
    mode: "fresh",
    reportPath: "/evidence/audit-2.md",
    clock: clock(0, 10, 10, "chain 1"),
  })

  // Unbarriered: audit 1 finishes and starts vet 1 while audit 2 is still running.
  feed({
    runId: "seed-try-grouped",
    timestamp: t0 + 200,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(100, 100, 100, "chain 1"),
  })
  feed({
    runId: "seed-try-grouped",
    timestamp: t0 + 210,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "vet 1 gbh",
    phase: "vet",
    phaseGroupKey: "vet",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "high", tag: "gbh" },
    mode: "fresh",
    reportPath: "/evidence/vet-1.md",
    clock: clock(0, 110, 110, "chain 1"),
  })

  // Newest running group (`vet`) is active while `audit` still holds running audit 2.
  const chain1 = () => state.lanesById["chain-1"]
  assert.equal(
    resolveVisibleSelection(state, chain1().container)?.group.groupKey,
    "vet",
  )

  // Once vet 1 finishes while audit 2 is still running, live view returns to `audit`.
  feed({
    runId: "seed-try-grouped",
    timestamp: t0 + 250,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "vet 1 gbh",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(40, 150, 150, "chain 1"),
  })
  assert.equal(
    resolveVisibleSelection(state, chain1().container)?.group.groupKey,
    "audit",
  )

  // Audit 2 finishes, vet 2 joins the existing `vet` group, then rebut/rule/merge/fix follow.
  feed({
    runId: "seed-try-grouped",
    timestamp: t0 + 300,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit 2",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(190, 200, 200, "chain 1"),
  })
  for (const slot of [
    {
      slotKey: "vet 2 abh",
      phase: "vet" as const,
      phaseGroupKey: "vet",
      tag: "abh",
      reportPath: "/evidence/vet-2.md",
    },
    {
      slotKey: "rebut 1",
      phase: "rebut" as const,
      phaseGroupKey: "rebut",
      tag: "abh",
      reportPath: "/evidence/rebut-1.md",
    },
    {
      slotKey: "rebut 2",
      phase: "rebut" as const,
      phaseGroupKey: "rebut",
      tag: "gbh",
      reportPath: "/evidence/rebut-2.md",
    },
    {
      slotKey: "rule 1",
      phase: "rule" as const,
      phaseGroupKey: "rule",
      tag: "otx",
      reportPath: "/evidence/rule-1.md",
    },
    {
      slotKey: "rule 2",
      phase: "rule" as const,
      phaseGroupKey: "rule",
      tag: null,
      reportPath: "/evidence/rule-2.md",
    },
    {
      slotKey: "merge",
      phase: "merge" as const,
      phaseGroupKey: "merge",
      tag: "obh",
      reportPath: "/evidence/merge.md",
    },
    {
      slotKey: "fix",
      phase: "fix" as const,
      phaseGroupKey: "fix",
      tag: "gbh",
      reportPath: null,
    },
  ]) {
    feed({
      runId: "seed-try-grouped",
      timestamp: t0 + 400,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: slot.slotKey,
      phase: slot.phase,
      phaseGroupKey: slot.phaseGroupKey,
      assistant: "claude",
      selection:
        slot.tag === null
          ? null
          : { model: "claude-opus-5", effort: "high", tag: slot.tag },
      mode: "fresh",
      reportPath: slot.reportPath,
      clock: clock(0, 200, 200, "chain 1"),
    })
  }

  const groups = chain1().container.phaseGroupsByRound["chain-1-round-1"]
  assert.deepEqual(
    groups.map((group) => [
      group.groupKey,
      group.slotIds.length,
      phaseGroupLabel(group, state.slotsById),
    ]),
    [
      ["audit", 2, "audit (abh gbh)"],
      ["vet", 2, "vet (gbh abh)"],
      ["rebut", 2, "rebut (abh gbh)"],
      ["rule", 2, "rule (2)"],
      ["merge", 1, "merge (obh)"],
      ["fix", 1, "fix (gbh)"],
    ],
  )

  // Report link locator targets the shared `audit` group and focuses `audit 2`.
  const audit2Locator = state.reportPathToSlot["/evidence/audit-2.md"]
  assert.deepEqual(audit2Locator, {
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    groupKey: "audit",
    slotKey: "audit 2",
    slotId: makeSlotId("chain-1-round-1", "audit 2"),
  })
  state = runViewReducer(state, { type: "focus-slot", locator: audit2Locator })
  assert.equal(state.focusedSlotId, audit2Locator.slotId)
  assert.equal(
    resolveVisibleSelection(state, chain1().container)?.group.groupKey,
    "audit",
  )

  // Contiguous lane ordering: auditor-1..auditor-2 stay together even when default (index 1) exists.
  let mixed = createInitialRunState("mixed-lanes")
  for (const [idx, event] of (
    [
      {
        runId: "mixed-lanes",
        timestamp: t0,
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
        status: "in-progress",
      },
      {
        runId: "mixed-lanes",
        timestamp: t0 + 10,
        type: "slot-started",
        laneId: "auditor-2",
        roundId: "r1",
        slotKey: "audit 2",
        phase: "audit",
        assistant: "gemini",
        selection: { model: "gemini-4-neon", effort: "high", tag: "gbh" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      },
      {
        runId: "mixed-lanes",
        timestamp: t0 + 20,
        type: "slot-started",
        laneId: "auditor-1",
        roundId: "r1",
        slotKey: "audit 1",
        phase: "audit",
        assistant: "claude",
        selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      },
    ] satisfies ViewerEvent[]
  ).entries()) {
    mixed = runViewReducer(mixed, {
      type: "viewer-event",
      event,
      eventIndex: idx,
    })
  }
  assert.deepEqual(mixed.laneOrder, ["auditor-1", "auditor-2", "default"])
  assert.equal(mixed.lanesById["auditor-1"]?.kind, "auditor")
  assert.equal(mixed.lanesById["auditor-2"]?.kind, "auditor")
})
