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
import { buildRunNavigation } from "../client/navigation.js"
import {
  computeAuditLaneClockMs,
  computeCoderClockMs,
  computeRoundClockMs,
  computeSlotElapsedMs,
  createInitialRunState,
  formatRulingOutcomeSummary,
  getRoundRulings,
  getVisibleKeptSlotsForRound,
  getWaitingRulings,
  isSlotAutoFollow,
  makeSlotId,
  qualifyEarlierRoundId,
  resolveKeptAuditLinkedSlot,
  resolveLaneIdentityForRound,
  resolveLiveRunRound,
  resolveRoundWatchGrade,
  resolveRulingCoderLabel,
  resolveRulingReportLocator,
  resolveShownItem,
  resolveStopAfterControl,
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

function makeSummary(
  runId: string,
  status: ViewerRunEntry["status"] = "running",
  startedAt = 1_000_000,
  endedAt: number | null = null,
): ViewerRunEntry {
  return {
    runId,
    command: `pnpm audit-round round ${runId}`,
    commandKind: "round",
    target: runId,
    title: `Round of ${runId}`,
    status,
    startedAt,
    endedAt,
    waitingRulings: [],
  }
}

test("format helpers and route parsing match viewer display rules", () => {
  assert.equal(formatDurationMs(0), "0 s")
  assert.equal(formatDurationMs(42_900), "42 s")
  assert.equal(formatDurationMs(60_000), "1:00 min")
  assert.equal(formatDurationMs(519_000), "8:39 min")
  assert.equal(formatDurationMs(3_600_000), "1:00 h")
  assert.equal(formatDurationMs(7_080_000), "1:58 h")
  assert.equal(formatElapsedMs(5_000), "5 s")
  assert.equal(formatElapsedMs(90_000), "1:30 min")
  assert.equal(formatElapsedMs(3_660_000), "1:01 h")
  assert.equal(formatTokens(42_400), "42k")
  assert.equal(formatTokens(42_600, 1), "42.6k")
  assert.equal(formatContext({ tokens: 42_000, window: 200_000 }), "42k (21%)")
  assert.equal(formatContext({ tokens: 42_000, window: null }), "42k")
  assert.equal(formatContext(null), null)
  assert.equal(formatContextDelta(4_200), "+4.2k")
  assert.equal(formatContextDelta(-1_500), "-1.5k")
  assert.equal(formatContextDelta(10), null)
  assert.equal(formatContextDelta(null), null)
  assert.equal(rulingCommand("/", "demo"), "/ruling demo")
  assert.equal(rulingCommand("$", "demo"), "$ruling demo")
  assert.equal(pathBasename("/a/b/c.md"), "c.md")
  assert.equal(pathBasename("c.md"), "c.md")
  assert.equal(runRoutePath("run 1/a"), "/runs/run%201%2Fa")
  assert.equal(parseRunRoute("/runs/run%201%2Fa"), "run 1/a")
  assert.equal(parseRunRoute("/"), null)
  assert.equal(parseRunRoute("/runs/%E0%A4%A"), null)
})

test("follow mode stays on running phase, moves to same-lane running sibling on end, rests when lane pauses and switches on next start", () => {
  const t0 = 1_000_000
  let state = createInitialRunState("follow-1")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }

  feed({
    runId: "follow-1",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    continues: [],
  })
  feed({
    runId: "follow-1",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: null,
    roundId: "r1",
    name: "detail R1",
    title: "Round 1",
    label: "detail R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })

  // Audit 1 starts and takes the pane.
  feed({
    runId: "follow-1",
    timestamp: t0 + 20,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: "/evidence/a1.md",
    clock: clock(0),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "audit 1"),
  })

  // Audit 2 starts in another lane while audit 1 still runs -> pane stays on audit 1.
  feed({
    runId: "follow-1",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/a2.md",
    clock: clock(0),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "audit 1"),
  })

  // Audit 1 finishes while audit 2 is still running in L2 -> nothing else runs in L1,
  // so the pane stays on ended audit 1 instead of jumping to L2.
  feed({
    runId: "follow-1",
    timestamp: t0 + 40,
    type: "slot-finished",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: "2 findings: B1 C1",
    tokens: [],
    clock: clock(20),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "audit 1"),
  })

  // Next phase that starts (vet 1 otx) takes the pane.
  feed({
    runId: "follow-1",
    timestamp: t0 + 50,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "vet 1 otx",
    phase: "vet",
    auditor: 1,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/v1-otx.md",
    clock: clock(0),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 1 otx"),
  })

  // Two more vetters start in L1 while vet 1 otx runs -> pane stays on vet 1 otx.
  feed({
    runId: "follow-1",
    timestamp: t0 + 60,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "vet 1 gtx",
    phase: "vet",
    auditor: 1,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gtx" },
    mode: "fresh",
    reportPath: "/evidence/v1-gtx.md",
    clock: clock(0),
  })
  feed({
    runId: "follow-1",
    timestamp: t0 + 70,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "vet 1 abx",
    phase: "vet",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/v1-abx.md",
    clock: clock(0),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 1 otx"),
  })

  // When vet 1 otx ends, the running same-lane sibling that started last (vet 1 abx) takes the pane.
  feed({
    runId: "follow-1",
    timestamp: t0 + 80,
    type: "slot-finished",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "vet 1 otx",
    status: "finished",
    reason: null,
    outcome: "all 2 accept",
    tokens: [],
    clock: clock(30),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 1 abx"),
  })

  // Clicking even a live phase holds the pane; Follow latest releases back to the newest running phase.
  state = runViewReducer(state, {
    type: "select-item",
    item: { kind: "slot", slotId: makeSlotId("r1", "vet 1 gtx") },
  })
  assert.equal(state.selection.mode, "held")
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 1 gtx"),
  })

  // Ending vet 1 gtx while held does NOT switch away.
  feed({
    runId: "follow-1",
    timestamp: t0 + 90,
    type: "slot-finished",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "vet 1 gtx",
    status: "finished",
    reason: null,
    outcome: "all 2 accept",
    tokens: [],
    clock: clock(30),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 1 gtx"),
  })

  // Follow latest returns to the running phase that started last (vet 1 abx).
  state = runViewReducer(state, { type: "follow-latest" })
  assert.equal(state.selection.mode, "follow")
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 1 abx"),
  })
})

test("subsequent replay-complete on reconnect keeps the followed running phase while still applying terminal status updates", () => {
  const t0 = 1_500_000
  let state = createInitialRunState("reconnect-1")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }

  feed({
    runId: "reconnect-1",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    continues: [],
  })
  feed({
    runId: "reconnect-1",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: null,
    roundId: "r1",
    name: "detail R1",
    title: "Round 1",
    label: "detail R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feed({
    runId: "reconnect-1",
    timestamp: t0 + 20,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: "/evidence/a1.md",
    clock: clock(0),
  })
  // Initial replay-complete selects audit 1 and marks the run replayed.
  state = runViewReducer(state, {
    type: "replay-complete",
    run: makeSummary("reconnect-1", "running", t0),
  })
  assert.equal(state.replayed, true)
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "audit 1"),
  })

  // Audit 2 starts in L2 while audit 1 still runs; reconnect sends replay-complete again.
  feed({
    runId: "reconnect-1",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/a2.md",
    clock: clock(0),
  })
  state = runViewReducer(state, {
    type: "replay-complete",
    run: makeSummary("reconnect-1", "running", t0),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "audit 1"),
  })

  // Missed events replayed before a later reconnect still drive follow transitions.
  feed({
    runId: "reconnect-1",
    timestamp: t0 + 40,
    type: "slot-finished",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: "1 finding: C1",
    tokens: [],
    clock: clock(20),
  })
  feed({
    runId: "reconnect-1",
    timestamp: t0 + 50,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "vet 1 otx",
    phase: "vet",
    auditor: 1,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/v1-otx.md",
    clock: clock(0),
  })
  state = runViewReducer(state, {
    type: "replay-complete",
    run: makeSummary("reconnect-1", "running", t0),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 1 otx"),
  })

  // A terminal reconnect still finalizes run and open slots without moving the pane.
  state = runViewReducer(state, {
    type: "replay-complete",
    run: makeSummary("reconnect-1", "disconnected", t0, t0 + 80),
  })
  assert.equal(state.status, "disconnected")
  assert.equal(
    state.slotsById[makeSlotId("r1", "vet 1 otx")]?.status,
    "disconnected",
  )
  assert.equal(
    state.slotsById[makeSlotId("r1", "audit 2")]?.status,
    "disconnected",
  )
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 1 otx"),
  })
})

test("History run opens on the phase that started last, even when an earlier-started phase finished later", () => {
  const t0 = 2_000_000
  let state = createInitialRunState("hist-1")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }

  feed({
    runId: "hist-1",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Round of demo",
    continues: [],
  })
  feed({
    runId: "hist-1",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: null,
    roundId: "r1",
    name: "R1",
    title: "R1",
    label: "R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  // Audit 1 starts first and finishes LAST.
  feed({
    runId: "hist-1",
    timestamp: t0 + 20,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "hist-1",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "hist-1",
    timestamp: t0 + 40,
    type: "slot-finished",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "audit 2",
    status: "finished",
    reason: null,
    outcome: "1 finding: B1",
    tokens: [],
    clock: clock(10),
  })
  feed({
    runId: "hist-1",
    timestamp: t0 + 50,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "vet 2 gtx",
    phase: "vet",
    auditor: 2,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gtx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "hist-1",
    timestamp: t0 + 60,
    type: "slot-finished",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "vet 2 gtx",
    status: "finished",
    reason: null,
    outcome: "1 accept",
    tokens: [],
    clock: clock(10),
  })
  // Audit 1 finishes last, after vet 2 already finished.
  feed({
    runId: "hist-1",
    timestamp: t0 + 70,
    type: "slot-finished",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: "0 findings",
    tokens: [],
    clock: clock(50),
  })
  feed({
    runId: "hist-1",
    timestamp: t0 + 80,
    type: "run-finished",
    status: "finished",
    exitCode: 0,
    elapsedMs: 80,
  })
  state = runViewReducer(state, {
    type: "replay-complete",
    run: makeSummary("hist-1", "finished", t0, t0 + 80),
  })

  // History replay shows the phase that started last (`vet 2 gtx`), not `audit 1`.
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "vet 2 gtx"),
  })
})

test("container clicks match shown phase with auditor-position, capability-tag and last-started tie-breakers without stored preference", () => {
  const t0 = 3_000_000
  let state = createInitialRunState("click-match-1")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }
  const addRound = (roundId: string, label: string, laneId: string | null) => {
    feed({
      runId: "click-match-1",
      timestamp: t0 + seq * 10,
      type: "round-started",
      laneId,
      roundId,
      name: label,
      title: label,
      label,
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: `/tmp/${roundId}.log`,
      markdownPath: null,
      phases: [],
      stopAfter: true,
    })
  }
  const addSlot = (
    roundId: string,
    laneId: string | null,
    slotKey: string,
    phase: ViewerEvent extends infer E
      ? E extends { type: "slot-started"; phase: infer P }
        ? P
        : never
      : never,
    auditor: number | null,
    tag: string,
  ) => {
    feed({
      runId: "click-match-1",
      timestamp: t0 + seq * 10,
      type: "slot-started",
      laneId,
      roundId,
      slotKey,
      phase,
      auditor,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    feed({
      runId: "click-match-1",
      timestamp: t0 + seq * 10,
      type: "slot-finished",
      laneId,
      roundId,
      slotKey,
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(100),
    })
  }

  feed({
    runId: "click-match-1",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run demo",
    continues: [],
  })

  // R1: L2 vet starts BEFORE L1 vet (mirroring log c08a2808), plus fix.
  addRound("r1", "detail R1", null)
  addSlot("r1", "auditor-1", "audit 1", "audit", 1, "atx")
  addSlot("r1", "auditor-2", "audit 2", "audit", 2, "otx")
  addSlot("r1", "auditor-2", "vet 2 atx", "vet", 2, "atx")
  addSlot("r1", "auditor-2", "vet 2 abx", "vet", 2, "abx")
  addSlot("r1", "auditor-1", "vet 1 atx", "vet", 1, "atx")
  addSlot("r1", "auditor-1", "vet 1 abx", "vet", 1, "abx")
  addSlot("r1", null, "fix", "fix", null, "otx")

  // R2: same pattern — L2 vet starts BEFORE L1 vet, plus fix.
  addRound("r2", "detail R2", null)
  addSlot("r2", "auditor-1", "audit 1", "audit", 1, "atx")
  addSlot("r2", "auditor-2", "audit 2", "audit", 2, "otx")
  addSlot("r2", "auditor-2", "vet 2 atx", "vet", 2, "atx")
  addSlot("r2", "auditor-2", "vet 2 abx", "vet", 2, "abx")
  addSlot("r2", "auditor-1", "vet 1 atx", "vet", 1, "atx")
  addSlot("r2", "auditor-1", "vet 1 abx", "vet", 1, "abx")
  addSlot("r2", null, "fix", "fix", null, "otx")

  // S1: implementation step (no fix).
  addRound("s1", "S1", "default")
  addSlot("s1", "default", "implement", "implement", null, "gbx")

  // Test 1 (auditor position): on L2's vet (atx) in R1, clicking R2 stays on L2's vet (atx)
  // even though L1's vet started last in R2.
  state = runViewReducer(state, {
    type: "select-item",
    item: { kind: "slot", slotId: makeSlotId("r1", "vet 2 atx") },
  })
  state = runViewReducer(state, { type: "select-round", roundId: "r2" })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r2", "vet 2 atx"),
  })

  // Test 2 (capability tag): on L2's vet (atx) in R2, clicking L1 opens L1's vet (atx)
  // rather than L1's later vet (abx) (mirroring log 5606fabe).
  state = runViewReducer(state, {
    type: "select-audit-lane",
    roundId: "r2",
    auditor: 1,
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r2", "vet 1 atx"),
  })

  // Clicking Σ from L1's vet falls back to Σ's newest item (`fix`).
  state = runViewReducer(state, {
    type: "select-audit-lane",
    roundId: "r2",
    auditor: null,
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r2", "fix"),
  })

  // Stepping from R2's fix to R1 keeps fix; stepping through S1 (no fix) loses fix and opens R1's newest item.
  state = runViewReducer(state, { type: "select-round", roundId: "r1" })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "fix"),
  })
  state = runViewReducer(state, { type: "select-round", roundId: "s1" })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("s1", "implement"),
  })
  state = runViewReducer(state, { type: "select-round", roundId: "r1" })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "fix"),
  })
})

test("buildRunNavigation builds two-level lane bar, coder clicks, phase labels, parallel sibling outlines and urgency marks", () => {
  const t0 = 4_000_000
  let state = createInitialRunState("seed-nav")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }

  feed({
    runId: "seed-nav",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build fix-lock",
    commandKind: "file-audit-build",
    target: "fix-lock",
    title: "Seed try of fix-lock",
    continues: [],
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 10,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: "/tmp/try-1",
    status: "auditing",
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 15,
    type: "lane-updated",
    laneId: "chain-2",
    roundId: null,
    kind: "chain",
    index: 2,
    label: "Coder 2",
    assistant: "gemini",
    model: "gemini-4-neon",
    effort: "xhigh",
    worktreePath: "/tmp/try-2",
    status: "building",
  })
  // Chain 1: build 1 (folded single phase) + R1 with 2 auditors + merge/fix.
  feed({
    runId: "seed-nav",
    timestamp: t0 + 20,
    type: "round-started",
    laneId: "chain-1",
    roundId: "b1",
    name: "Build 1",
    title: "Build 1",
    label: "build 1",
    target: "try-fix-lock-1",
    spanLabel: "build 1",
    openingNote: null,
    logPath: "/tmp/b1.log",
    markdownPath: null,
    phases: [
      {
        slotKey: "implement 1",
        phase: "implement",
        assistant: "claude",
        model: "claude-opus-5",
        effort: "xhigh",
        source: "settings",
      },
    ],
    stopAfter: false,
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 25,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "b1",
    slotKey: "implement 1",
    phase: "implement",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 0, "build 1"),
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 50,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "b1",
    slotKey: "implement 1",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(25, 25, 25, "build 1"),
  })
  // Per-round auditor lane facts inside chain-1-r1.
  feed({
    runId: "seed-nav",
    timestamp: t0 + 55,
    type: "lane-updated",
    laneId: "auditor-1",
    roundId: "c1-r1",
    kind: "auditor",
    index: 1,
    label: "Auditor 1",
    assistant: "claude",
    model: "claude-fable-5-2",
    effort: "xhigh",
    worktreePath: null,
    status: "in-progress",
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 56,
    type: "lane-updated",
    laneId: "auditor-2",
    roundId: "c1-r1",
    kind: "auditor",
    index: 2,
    label: "Auditor 2",
    assistant: "codex",
    model: "gpt-6.3-astra",
    effort: "xhigh",
    worktreePath: null,
    status: "finished",
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 60,
    type: "round-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    name: "R1",
    title: "Chain 1 R1",
    label: "R1",
    target: "try-fix-lock-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/c1-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 70,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: "/evidence/a1.md",
    clock: clock(0, 0, 25, "chain 1"),
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 80,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: "2 findings: B1 C1",
    tokens: [],
    clock: clock(10, 10, 35, "chain 1"),
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 85,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "vet 1 otx",
    phase: "vet",
    auditor: 1,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 15, 40, "chain 1"),
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 86,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "vet 1 gtx",
    phase: "vet",
    auditor: 1,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gtx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 16, 41, "chain 1"),
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 90,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 20, 45, "chain 1"),
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 95,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit 2",
    status: "finished",
    reason: null,
    outcome: "0 findings",
    tokens: [],
    clock: clock(5, 25, 50, "chain 1"),
  })
  // Chain 2 starts build 2, plus try-report starts later.
  feed({
    runId: "seed-nav",
    timestamp: t0 + 100,
    type: "round-started",
    laneId: "chain-2",
    roundId: "b2",
    name: "Build 2",
    title: "Build 2",
    label: "build 2",
    target: "try-fix-lock-2",
    spanLabel: "build 2",
    openingNote: null,
    logPath: "/tmp/b2.log",
    markdownPath: null,
    phases: [
      {
        slotKey: "implement 2",
        phase: "implement",
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "xhigh",
        source: "settings",
      },
    ],
    stopAfter: false,
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 105,
    type: "slot-started",
    laneId: "chain-2",
    roundId: "b2",
    slotKey: "implement 2",
    phase: "implement",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 0, "build 2"),
  })

  // Before any try-report starts, coder bar shows C1 and C2 (no Σ), with L1 & L2 indented under C1.
  const nav = buildRunNavigation(state, t0 + 1_000)
  assert.equal(nav.hasCoderBar, true)
  assert.equal(nav.hasAuditLaneBar, true)
  assert.equal(nav.showLaneBar, true)
  assert.deepEqual(
    nav.coders.map((c) => [c.label, c.selected, c.statusText, c.state]),
    [
      ["C1", true, "auditing", "running"],
      ["C2", false, "building", "running"],
    ],
  )
  assert.deepEqual(
    nav.coders[0].auditLanes.map((l) => [
      l.label,
      l.selected,
      l.state,
      l.runningPhase,
      l.tooltip.name,
      l.tooltip.modelLine,
      l.tooltip.statusText,
    ]),
    [
      [
        "L1",
        true,
        "running",
        "vet",
        "Auditor 1",
        "claude claude-fable-5-2 xhigh",
        "running",
      ],
      [
        "L2",
        false,
        "finished",
        null,
        "Auditor 2",
        "codex gpt-6.3-astra xhigh",
        "finished",
      ],
    ],
  )
  assert.equal(nav.coders[1].auditLanes.length, 0)
  // Round strip shows C1's rounds only; build 1 is folded.
  assert.deepEqual(
    nav.rounds.map((r) => [r.roundId, r.selected, r.folded !== null]),
    [
      ["b1", false, true],
      ["c1-r1", true, false],
    ],
  )
  // Phase row for L1 shows audit (atx) followed by parallel sibling group [vet (otx), vet (gtx)].
  assert.equal(nav.phaseRowUnits.length, 2)
  assert.equal(nav.phaseRowUnits[0].kind, "single")
  assert.equal(
    nav.phaseRowUnits[0].kind === "single"
      ? nav.phaseRowUnits[0].item.label
      : null,
    "audit (atx)",
  )
  assert.equal(nav.phaseRowUnits[1].kind, "parallel")
  assert.deepEqual(
    nav.phaseRowUnits[1].kind === "parallel"
      ? nav.phaseRowUnits[1].items.map((item) => item.label)
      : null,
    ["vet (otx)", "vet (gtx)"],
  )

  // Try report starts -> coder-level Σ appears; clicking Σ shows report round in strip.
  feed({
    runId: "seed-nav",
    timestamp: t0 + 200,
    type: "round-started",
    laneId: null,
    roundId: "try-report-1",
    name: "Try report",
    title: "Try report",
    label: "report",
    target: "fix-lock",
    spanLabel: "report",
    openingNote: null,
    logPath: "/tmp/report.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "seed-nav",
    timestamp: t0 + 210,
    type: "slot-started",
    laneId: null,
    roundId: "try-report-1",
    slotKey: "try-report",
    phase: "try-report",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 0, "report"),
  })
  state = runViewReducer(state, { type: "select-coder", chainLaneId: null })
  const reportNav = buildRunNavigation(state, t0 + 1_000)
  assert.deepEqual(
    reportNav.coders.map((c) => [c.label, c.selected]),
    [
      ["C1", false],
      ["C2", false],
      ["Σ", true],
    ],
  )
  assert.deepEqual(
    reportNav.rounds.map((r) => r.roundId),
    ["try-report-1"],
  )
  assert.equal(
    reportNav.phaseRowUnits[0]?.kind === "single"
      ? reportNav.phaseRowUnits[0].item.label
      : null,
    "try-report (atx)",
  )

  // Clicking C2 opens C2's newest round (b2, folded -> no phase row).
  state = runViewReducer(state, {
    type: "select-coder",
    chainLaneId: "chain-2",
  })
  const c2Nav = buildRunNavigation(state, t0 + 1_000)
  assert.equal(c2Nav.shownRoundId, "b2")
  assert.equal(c2Nav.showPhaseRow, false)
  assert.equal(c2Nav.rounds[0]?.folded?.tag, "gbx")
})

test("one-coder seed try hides coder bar and status word, listing coder rounds and report rounds in start order", () => {
  const t0 = 5_000_000
  let state = createInitialRunState("one-coder")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }
  feed({
    runId: "one-coder",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: [],
  })
  feed({
    runId: "one-coder",
    timestamp: t0 + 5,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: "/tmp/try-1",
    status: "building",
  })
  feed({
    runId: "one-coder",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: "chain-1",
    roundId: "b1",
    name: "Build 1",
    title: "Build 1",
    label: "build 1",
    target: "try-demo-1",
    spanLabel: "build 1",
    openingNote: null,
    logPath: "/tmp/b1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "one-coder",
    timestamp: t0 + 15,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "b1",
    slotKey: "implement 1",
    phase: "implement",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "one-coder",
    timestamp: t0 + 20,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "b1",
    slotKey: "implement 1",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(5),
  })
  feed({
    runId: "one-coder",
    timestamp: t0 + 30,
    type: "round-started",
    laneId: null,
    roundId: "rep-1",
    name: "Report",
    title: "Report",
    label: "report",
    target: "demo",
    spanLabel: "report",
    openingNote: null,
    logPath: "/tmp/rep.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "one-coder",
    timestamp: t0 + 35,
    type: "slot-started",
    laneId: null,
    roundId: "rep-1",
    slotKey: "try-report",
    phase: "try-report",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })

  const nav = buildRunNavigation(state, t0 + 100)
  assert.equal(nav.hasCoderBar, false)
  assert.equal(nav.showLaneBar, false)
  assert.deepEqual(
    nav.rounds.map((r) => [r.roundId, r.state]),
    [
      ["b1", "finished"],
      ["rep-1", "running"],
    ],
  )
})

test("phase labels preserve designer numbers, keep runner steps plain and ungrouped, and show single-lane continued rounds without a lane bar", () => {
  const t0 = 6_000_000
  let state = createInitialRunState("labels-1")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }
  feed({
    runId: "labels-1",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round split src/a.ts",
    commandKind: "split",
    target: "src/a.ts",
    title: "Split src/a.ts",
    continues: [],
  })
  feed({
    runId: "labels-1",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: "default",
    roundId: "split-1",
    name: "Split",
    title: "Split",
    label: "split",
    target: "src/a.ts",
    spanLabel: "split",
    openingNote: null,
    logPath: "/tmp/split.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  for (const [slotKey, phase, tag] of [
    ["design 1", "design", "atx"],
    ["design 2", "design", "otx"],
    ["pick", "pick", "atx"],
    ["try 1", "step", null],
    ["pnpm check", "step", null],
  ] as const) {
    feed({
      runId: "labels-1",
      timestamp: t0 + 20 + seq * 5,
      type: "slot-started",
      laneId: "default",
      roundId: "split-1",
      slotKey,
      phase,
      auditor: null,
      assistant: tag === null ? null : "claude",
      selection:
        tag === null
          ? null
          : { model: "claude-fable-5-2", effort: "xhigh", tag },
      mode: tag === null ? null : "fresh",
      reportPath: null,
      clock: clock(0),
    })
    feed({
      runId: "labels-1",
      timestamp: t0 + 22 + seq * 5,
      type: "slot-finished",
      laneId: "default",
      roundId: "split-1",
      slotKey,
      status: "finished",
      reason: null,
      outcome: tag === null ? "passed" : null,
      tokens: [],
      clock: clock(10),
    })
  }

  const nav = buildRunNavigation(state, t0 + 200)
  assert.equal(nav.showLaneBar, false)
  assert.deepEqual(
    nav.phaseRowUnits.map((unit) =>
      unit.kind === "parallel"
        ? `parallel:${unit.phase}:[${unit.items.map((i) => i.label).join(",")}]`
        : `single:${unit.item.label}`,
    ),
    [
      "parallel:design:[design 1 (atx),design 2 (otx)]",
      "single:pick (atx)",
      "single:try 1",
      "single:pnpm check",
    ],
  )

  // Continued multi-auditor round where only auditor 2 ran vet + shared fix:
  // no lane bar, audit 2 kept shows before vet 2 and fix, audit 1 kept stays hidden.
  let cont = createInitialRunState("cont-1")
  const feedC = (event: ViewerEvent) => {
    cont = runViewReducer(cont, { type: "viewer-event", event })
  }
  feedC({
    runId: "cont-1",
    timestamp: t0,
    type: "round-started",
    laneId: null,
    roundId: "r2",
    name: "R2",
    title: "R2",
    label: "R2",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/r2.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feedC({
    runId: "cont-1",
    timestamp: t0 + 5,
    type: "slot-kept",
    laneId: "auditor-1",
    roundId: "r2",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    reportPath: "/evidence/a1.md",
    outcome: "1 finding: B1",
  })
  feedC({
    runId: "cont-1",
    timestamp: t0 + 6,
    type: "slot-kept",
    laneId: "auditor-2",
    roundId: "r2",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    reportPath: "/evidence/a2.md",
    outcome: "2 findings: B1 C1",
  })
  // Before any live slot starts, kept audits do not open the round or show up.
  assert.equal(getVisibleKeptSlotsForRound(cont, "r2").length, 0)
  assert.equal(buildRunNavigation(cont, t0 + 10).rounds.length, 0)

  feedC({
    runId: "cont-1",
    timestamp: t0 + 10,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r2",
    slotKey: "vet 2 abx",
    phase: "vet",
    auditor: 2,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feedC({
    runId: "cont-1",
    timestamp: t0 + 20,
    type: "slot-started",
    laneId: null,
    roundId: "r2",
    slotKey: "fix",
    phase: "fix",
    auditor: null,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })

  const contNav = buildRunNavigation(cont, t0 + 50)
  assert.equal(contNav.showLaneBar, false)
  assert.deepEqual(
    contNav.phaseRowUnits.map((u) =>
      u.kind === "single" ? [u.item.kind, u.item.label] : null,
    ),
    [
      ["kept", "audit (otx)"],
      ["slot", "vet (abx)"],
      ["slot", "fix (otx)"],
    ],
  )
})

test("all non-slot notices including chain notices and ruling summaries route to runNotices in event order while slot notices stay in slots", () => {
  const t0 = 7_000_000
  let state = createInitialRunState("notices-1")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }
  feed({
    runId: "notices-1",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: [],
  })
  feed({
    runId: "notices-1",
    timestamp: t0 + 10,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: "/tmp/c1",
    status: "auditing",
  })
  feed({
    runId: "notices-1",
    timestamp: t0 + 15,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "notices-1",
    timestamp: t0 + 20,
    type: "notice",
    laneId: null,
    roundId: null,
    slotKey: null,
    level: "info",
    text: "Run-level note",
  })
  feed({
    runId: "notices-1",
    timestamp: t0 + 25,
    type: "notice",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: null,
    level: "warning",
    text: "Chain warning",
  })
  feed({
    runId: "notices-1",
    timestamp: t0 + 30,
    type: "notice",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit",
    level: "warning",
    text: "Slot compaction warning",
  })
  feed({
    runId: "notices-1",
    timestamp: t0 + 35,
    type: "ruling-answered",
    laneId: "chain-1",
    roundId: "c1-r1",
    target: "try-demo-1",
    answered: true,
    summary: "Keep finding 1",
  })

  assert.deepEqual(
    state.runNotices.map((n) => [n.laneId, n.text]),
    [
      [null, "Run-level note"],
      ["chain-1", "Chain warning"],
      ["chain-1", "Ruling answered (try-demo-1): Keep finding 1"],
    ],
  )
  const slot = state.slotsById[makeSlotId("c1-r1", "audit")]
  assert.equal(slot.items.length, 1)
  assert.equal(slot.items[0].kind, "notice")
})

test("reducer prefixes earlier run rounds, applies earlier-run-end, isolates notices/rulings/clocks and resolves report links across kept audits and earlier runs", () => {
  const t0 = 8_000_000
  let state = createInitialRunState("curr-2")
  const feedEarlier = (event: ViewerEvent) => {
    state = runViewReducer(state, { type: "viewer-event", event })
  }
  let seq = 0
  const feedCurrent = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }

  feedEarlier({
    runId: "prev-1",
    timestamp: t0,
    type: "lane-updated",
    laneId: "auditor-1",
    roundId: "r1",
    kind: "auditor",
    index: 1,
    label: "Auditor 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: null,
    status: "in-progress",
  })
  feedEarlier({
    runId: "prev-1",
    timestamp: t0 + 5,
    type: "round-started",
    laneId: null,
    roundId: "r1",
    name: "R1",
    title: "Earlier R1",
    label: "R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/prev-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feedEarlier({
    runId: "prev-1",
    timestamp: t0 + 10,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/a1.md",
    clock: clock(0),
  })
  feedEarlier({
    runId: "prev-1",
    timestamp: t0 + 20,
    type: "slot-finished",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: "1 finding: B1",
    tokens: [],
    clock: clock(10),
  })
  feedEarlier({
    runId: "prev-1",
    timestamp: t0 + 25,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/a2.md",
    clock: clock(0),
  })
  // Earlier non-slot notice and ruling stay isolated.
  feedEarlier({
    runId: "prev-1",
    timestamp: t0 + 30,
    type: "notice",
    laneId: null,
    roundId: "r1",
    slotKey: null,
    level: "warning",
    text: "Earlier warning",
  })
  feedEarlier({
    runId: "prev-1",
    timestamp: t0 + 35,
    type: "ruling-requested",
    laneId: null,
    roundId: "r1",
    slotKey: null,
    ruling: {
      target: "demo",
      title: "Earlier ruling",
      ruling: null,
      reports: [],
      fixerSide: null,
      questions: [],
      panel: [],
    },
    rulingText: null,
  })
  state = runViewReducer(state, {
    type: "earlier-run-end",
    runId: "prev-1",
    status: "disconnected",
  })

  const earlierRoundId = qualifyEarlierRoundId("prev-1", "r1")
  assert.equal(state.runNotices.length, 0)
  assert.equal(state.rulings.length, 0)
  assert.equal(
    state.slotsById[makeSlotId(earlierRoundId, "audit 2")]?.status,
    "disconnected",
  )

  // Current run continues R1 with kept audit 1 and kept audit 2, running vet 2 only.
  feedCurrent({
    runId: "curr-2",
    timestamp: t0 + 100,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Round of demo",
    continues: ["demo"],
  })
  feedCurrent({
    runId: "curr-2",
    timestamp: t0 + 105,
    type: "round-started",
    laneId: null,
    roundId: "r1",
    name: "R1",
    title: "Continued R1",
    label: "R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/curr-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feedCurrent({
    runId: "curr-2",
    timestamp: t0 + 106,
    type: "slot-kept",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    reportPath: "/evidence/a1.md",
    outcome: "1 finding: B1",
  })
  feedCurrent({
    runId: "curr-2",
    timestamp: t0 + 107,
    type: "slot-kept",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    reportPath: "/evidence/a2.md",
    outcome: "2 findings: B1 C1",
  })
  feedCurrent({
    runId: "curr-2",
    timestamp: t0 + 110,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "vet 2 abx",
    phase: "vet",
    auditor: 2,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/v2.md",
    clock: clock(0),
  })
  feedCurrent({
    runId: "curr-2",
    timestamp: t0 + 120,
    type: "ruling-requested",
    laneId: null,
    roundId: "r1",
    slotKey: null,
    ruling: {
      target: "demo",
      title: "Round 1",
      ruling: "/evidence/ruling.md",
      reports: [
        "/evidence/v2.md",
        "/evidence/a2.md",
        "/evidence/a1.md",
        "/evidence/missing.md",
      ],
      fixerSide: "neither",
      questions: [],
      panel: ["abx"],
    },
    rulingText: "# Ruling",
  })

  const ruling = state.rulings[0]
  assert.ok(ruling)
  assert.equal(ruling.status, "waiting")
  // Live current-run slot wins first.
  assert.deepEqual(
    resolveRulingReportLocator(state, ruling, "/evidence/v2.md"),
    {
      kind: "slot",
      slotId: makeSlotId("r1", "vet 2 abx"),
      slotKey: "vet 2 abx",
    },
  )
  // Visible kept audit 2 resolves as a kept item and links to earlier audit 2 slot.
  assert.deepEqual(
    resolveRulingReportLocator(state, ruling, "/evidence/a2.md"),
    { kind: "kept", slotId: makeSlotId("r1", "audit 2"), slotKey: "audit 2" },
  )
  assert.equal(
    resolveKeptAuditLinkedSlot(
      state,
      state.keptSlotsById[makeSlotId("r1", "audit 2")],
    )?.slotId,
    makeSlotId(earlierRoundId, "audit 2"),
  )
  // Hidden kept audit 1 falls back to the loaded earlier slot.
  assert.deepEqual(
    resolveRulingReportLocator(state, ruling, "/evidence/a1.md"),
    {
      kind: "slot",
      slotId: makeSlotId(earlierRoundId, "audit 1"),
      slotKey: "audit 1",
    },
  )
  // Missing report stays plain text (null).
  assert.equal(
    resolveRulingReportLocator(state, ruling, "/evidence/missing.md"),
    null,
  )

  // Earlier round keeps its disconnected status on L1 tooltip.
  state = runViewReducer(state, {
    type: "select-round",
    roundId: earlierRoundId,
  })
  const earlierNav = buildRunNavigation(state, t0 + 500)
  assert.equal(earlierNav.auditLanes[0]?.tooltip.statusText, "disconnected")
  assert.equal(earlierNav.auditLanes[1]?.state, "stopped")
})

test("clocks, ruling pause, deduplication, resumed slots, slot-outcome and chain auditor lane facts work across events", () => {
  const t0 = 9_000_000
  let state = createInitialRunState("clock-1")
  const feed = (index: number, event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: index,
    })
  }
  feed(0, {
    runId: "clock-1",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: [],
  })
  feed(1, {
    runId: "clock-1",
    timestamp: t0 + 10,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: "/tmp/c1",
    status: "auditing",
  })
  feed(2, {
    runId: "clock-1",
    timestamp: t0 + 20,
    type: "round-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    name: "R1",
    title: "R1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/c1-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed(3, {
    runId: "clock-1",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "fix",
    phase: "fix",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(100, 200, 300, "chain 1"),
  })
  feed(4, {
    runId: "clock-1",
    timestamp: t0 + 40,
    type: "text",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "fix",
    text: "First attempt.",
    clock: clock(110, 210, 310, "chain 1"),
  })
  // Duplicate event index is ignored.
  feed(4, {
    runId: "clock-1",
    timestamp: t0 + 45,
    type: "text",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "fix",
    text: "Duplicate ignored.",
    clock: clock(115, 215, 315, "chain 1"),
  })
  state = runViewReducer(state, {
    type: "replay-complete",
    run: makeSummary("clock-1", "running", t0),
  })

  const fixSlot = state.slotsById[makeSlotId("c1-r1", "fix")]
  assert.equal(fixSlot.items.length, 1)
  assert.equal(computeSlotElapsedMs(state, fixSlot, t0 + 1_040), 1_110)
  assert.equal(computeRoundClockMs(state, "c1-r1", t0 + 1_040), 1_210)
  assert.equal(computeCoderClockMs(state, "chain-1", t0 + 1_040), 1_310)
  assert.equal(computeAuditLaneClockMs(state, "c1-r1", null, t0 + 1_040), 1_210)

  // Ruling pauses clock on chain-1, creates a waiting ruling item and names Coder 1 for the chip.
  feed(5, {
    runId: "clock-1",
    timestamp: t0 + 50,
    type: "ruling-requested",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "fix",
    ruling: {
      target: "try-demo-1",
      title: "R1",
      ruling: "/evidence/ruling.md",
      reports: [],
      fixerSide: null,
      questions: [],
      panel: [],
    },
    rulingText: "# Question",
  })
  assert.equal(getWaitingRulings(state).length, 1)
  assert.equal(resolveRulingCoderLabel(state, state.rulings[0]), "Coder 1")
  assert.deepEqual(resolveShownItem(state), {
    kind: "ruling",
    rulingId: state.rulings[0].id,
  })
  assert.equal(computeSlotElapsedMs(state, fixSlot, t0 + 5_040), 110)
  assert.equal(computeCoderClockMs(state, "chain-1", t0 + 5_040), 310)

  // Resuming fix restarts slotMs near zero while spanMs continues; adds a resumed divider and preserves startedSeq.
  feed(6, {
    runId: "clock-1",
    timestamp: t0 + 60,
    type: "ruling-answered",
    laneId: "chain-1",
    roundId: "c1-r1",
    target: "try-demo-1",
    answered: true,
    summary: "Proceed",
  })
  feed(7, {
    runId: "clock-1",
    timestamp: t0 + 70,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "fix",
    phase: "fix",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "resumed",
    reportPath: null,
    clock: clock(2, 212, 312, "chain 1"),
  })
  assert.equal(computeAuditLaneClockMs(state, "c1-r1", null, t0 + 1_070), 1_212)
  feed(8, {
    runId: "clock-1",
    timestamp: t0 + 80,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "fix",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(10, 220, 320, "chain 1"),
  })
  assert.equal(computeAuditLaneClockMs(state, "c1-r1", null, t0 + 5_000), 220)
  feed(9, {
    runId: "clock-1",
    timestamp: t0 + 85,
    type: "slot-outcome",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "fix",
    outcome: "3 kept, 1 dropped",
  })
  const resumedFix = state.slotsById[makeSlotId("c1-r1", "fix")]
  assert.equal(resumedFix.startedSeq, 1)
  assert.ok(resumedFix.lastStartedSeq > resumedFix.startedSeq)
  assert.equal(resumedFix.items[1]?.kind, "resumed")
  assert.equal(resumedFix.outcome, "3 kept, 1 dropped")
  assert.equal(
    resolveLaneIdentityForRound(state, "chain-1", "c1-r1").label,
    "Coder 1",
  )
})

test("reducer tracks stopAfter per round, stop-requested confirmation, live-round label and POST request state", () => {
  const t0 = 1_700_000_900_000
  let state = createInitialRunState("curr-run")
  let seq = 0

  const feedEarlier = (event: ViewerEvent) => {
    state = runViewReducer(state, { type: "viewer-event", event })
  }
  const feedCurrent = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }

  feedEarlier({
    runId: "prev-run",
    timestamp: t0 - 5_000,
    type: "round-started",
    laneId: "default",
    roundId: "round-1",
    name: "detail R1",
    title: "Earlier round 1",
    label: "detail R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/prev-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 - 4_000,
    type: "stop-requested",
  })
  state = runViewReducer(state, {
    type: "earlier-run-end",
    runId: "prev-run",
    status: "interrupted",
  })

  feedCurrent({
    runId: "curr-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run demo",
    continues: ["demo"],
  })
  assert.equal(resolveLiveRunRound(state), null)
  assert.equal(resolveStopAfterControl(state), null)

  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 100,
    type: "round-started",
    laneId: "default",
    roundId: "round-1",
    name: "detail R1",
    title: "Round 1",
    label: "detail R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/curr-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 110,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "available",
    sending: false,
    error: null,
  })

  state = runViewReducer(state, { type: "stop-request-started" })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "available",
    sending: true,
    error: null,
  })
  state = runViewReducer(state, { type: "stop-request-sent" })
  state = runViewReducer(state, {
    type: "stop-request-failed",
    message: "Run is not connected.",
  })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "available",
    sending: false,
    error: "Run is not connected.",
  })

  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 500,
    type: "round-started",
    laneId: "default",
    roundId: "round-2",
    name: "detail R2",
    title: "Round 2",
    label: "detail R2",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/curr-r2.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 510,
    type: "slot-started",
    laneId: "default",
    roundId: "round-2",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 500),
  })

  // Selecting earlier round-1 still resolves live round as detail R2.
  state = runViewReducer(state, { type: "select-round", roundId: "round-1" })
  assert.equal(buildRunNavigation(state, t0 + 600).shownRoundId, "round-1")
  assert.equal(resolveLiveRunRound(state)?.label, "detail R2")

  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 700,
    type: "stop-requested",
  })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "stopping",
    roundLabel: "detail R2",
  })

  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 1_000,
    type: "run-finished",
    status: "interrupted",
    exitCode: 0,
    elapsedMs: 1_000,
  })
  assert.equal(resolveStopAfterControl(state), null)
})

test("watch report events populate slot and round watch grades and disable default auto-follow on watch slots", () => {
  const t0 = 1_700_000_900_000
  let state = createInitialRunState("watch-run")
  const feed = (index: number, event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: index,
    })
  }
  feed(0, {
    runId: "watch-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
    continues: [],
  })
  feed(1, {
    runId: "watch-run",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: "default",
    roundId: "round-1",
    name: "detail R1",
    title: "Round 1",
    label: "detail R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/w-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feed(2, {
    runId: "watch-run",
    timestamp: t0 + 20,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "obx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed(3, {
    runId: "watch-run",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "watch",
    phase: "watch",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.equal(
    isSlotAutoFollow(state, state.slotsById[makeSlotId("round-1", "audit")]),
    true,
  )
  assert.equal(
    isSlotAutoFollow(state, state.slotsById[makeSlotId("round-1", "watch")]),
    false,
  )
  feed(4, {
    runId: "watch-run",
    timestamp: t0 + 40,
    type: "slot-finished",
    laneId: "default",
    roundId: "round-1",
    slotKey: "watch",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(10_000),
  })
  assert.equal(resolveRoundWatchGrade(state, "round-1"), null)
  // Live order emits slot-finished before report: watchGrade still resolves cleanly.
  feed(5, {
    runId: "watch-run",
    timestamp: t0 + 50,
    type: "report",
    laneId: "default",
    roundId: "round-1",
    slotKey: "watch",
    kind: "watch",
    path: "/evidence/demo-01-9-watch.atx.md",
    content: "# Watch\n\nRed.",
    grade: "red",
  })
  assert.equal(resolveRoundWatchGrade(state, "round-1"), "red")
  // Explicit Follow toggle overrides watch default.
  const watchSlot = state.slotsById[makeSlotId("round-1", "watch")]
  state = runViewReducer(state, {
    type: "set-auto-follow",
    slotId: watchSlot.slotId,
    enabled: true,
  })
  assert.equal(isSlotAutoFollow(state, watchSlot), true)
})

test("ruling requests stay as ordered entries, follow oldest wait, advance by lane rule after answer and keep multiple requests per round", () => {
  const t0 = 10_000_000
  let state = createInitialRunState("ruling-flow")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }

  feed({
    runId: "ruling-flow",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Round of demo",
    continues: [],
  })
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: null,
    roundId: "r1",
    name: "detail R1",
    title: "Detail R1",
    label: "detail R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 20,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: "/evidence/a1.md",
    clock: clock(0),
  })
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 25,
    type: "slot-finished",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: "1 finding: B1",
    tokens: [],
    clock: clock(5_000),
  })
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/a2.md",
    clock: clock(0),
  })
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 35,
    type: "slot-finished",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "audit 2",
    status: "finished",
    reason: null,
    outcome: "1 finding: B1",
    tokens: [],
    clock: clock(5_000),
  })

  // Pre-fix ruling appears in Σ before merge/fix and immediately takes the pane in follow mode.
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 40,
    type: "ruling-requested",
    laneId: null,
    roundId: "r1",
    slotKey: null,
    ruling: {
      target: "demo",
      title: "Detail R1",
      ruling: null,
      reports: ["/evidence/a1.md", "/evidence/a2.md"],
      fixerSide: "neither",
      questions: [
        { finding: 1, needs: "winner" },
        { finding: 2, needs: "choice" },
      ],
      panel: ["otx", "abx"],
    },
    rulingText: null,
  })
  const firstRuling = state.rulings[0]
  assert.ok(firstRuling)
  assert.equal(firstRuling.status, "waiting")
  assert.equal(
    formatRulingOutcomeSummary(firstRuling),
    "2 open: 1 winner, 1 choice",
  )
  assert.deepEqual(resolveShownItem(state), {
    kind: "ruling",
    rulingId: firstRuling.id,
  })

  const navDuringFirst = buildRunNavigation(state, t0 + 45)
  assert.equal(navDuringFirst.hasAuditLaneBar, true)
  const sharedLane = navDuringFirst.auditLanes.find((l) => l.kind === "shared")
  assert.ok(sharedLane)
  assert.equal(sharedLane.selected, true)
  assert.equal(sharedLane.state, "awaiting-ruling")
  assert.equal(sharedLane.isWaitingRuling, true)
  assert.equal(navDuringFirst.phaseRowUnits.length, 1)
  assert.equal(navDuringFirst.phaseRowUnits[0]?.kind, "single")
  if (navDuringFirst.phaseRowUnits[0]?.kind === "single") {
    assert.equal(navDuringFirst.phaseRowUnits[0].item.kind, "ruling")
    assert.equal(navDuringFirst.phaseRowUnits[0].item.label, "ruling")
    assert.equal(navDuringFirst.phaseRowUnits[0].item.state, "awaiting-ruling")
  }

  // Answer closes first ruling; follow stays on ended ruling until fix starts.
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 50,
    type: "ruling-answered",
    laneId: null,
    roundId: "r1",
    target: "demo",
    answered: true,
    summary: "Finding 1 winner: otx; finding 2: apply",
  })
  assert.equal(state.rulings[0]?.status, "answered")
  assert.equal(
    state.rulings[0]?.answerSummary,
    "Finding 1 winner: otx; finding 2: apply",
  )
  assert.equal(formatRulingOutcomeSummary(state.rulings[0]), "answered")
  assert.equal(getWaitingRulings(state).length, 0)
  assert.deepEqual(resolveShownItem(state), {
    kind: "ruling",
    rulingId: firstRuling.id,
  })

  // Fix starts and takes the pane because first ruling has ended.
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 60,
    type: "slot-started",
    laneId: null,
    roundId: "r1",
    slotKey: "fix",
    phase: "fix",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.deepEqual(resolveShownItem(state), {
    kind: "slot",
    slotId: makeSlotId("r1", "fix"),
  })

  // Fix stops for a written ruling -> second entry kept beside first in event order.
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 70,
    type: "slot-finished",
    laneId: null,
    roundId: "r1",
    slotKey: "fix",
    status: "needs-ruling",
    reason: null,
    outcome: "needs ruling",
    tokens: [],
    clock: clock(10_000),
  })
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 75,
    type: "ruling-requested",
    laneId: null,
    roundId: "r1",
    slotKey: "fix",
    ruling: {
      target: "demo",
      title: "Detail R1",
      ruling: "/evidence/demo-01-7-ruling.abx.md",
      reports: [],
      fixerSide: null,
      questions: [],
      panel: [],
    },
    rulingText: "## Open item\n\nPick one.",
  })
  assert.equal(getRoundRulings(state, "r1").length, 2)
  const secondRuling = state.rulings[1]
  assert.ok(secondRuling)
  assert.equal(formatRulingOutcomeSummary(secondRuling), "reply needed")
  assert.deepEqual(resolveShownItem(state), {
    kind: "ruling",
    rulingId: secondRuling.id,
  })

  // Phase row in Σ preserves event order: first ruling, fix, second ruling.
  const navTwoRulings = buildRunNavigation(state, t0 + 80)
  assert.deepEqual(
    navTwoRulings.phaseRowUnits.map((unit) =>
      unit.kind === "single"
        ? `${unit.item.kind}:${unit.item.label}:${unit.item.state}`
        : "parallel",
    ),
    [
      "ruling:ruling:finished",
      "slot:fix (abx):stopped",
      "ruling:ruling:awaiting-ruling",
    ],
  )

  // An unmatched ruling-answered for the same target in another round leaves
  // secondRuling waiting while still recording the run-log notice.
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 85,
    type: "ruling-answered",
    laneId: null,
    roundId: "r2",
    target: "demo",
    answered: true,
    summary: "Other round answer.",
  })
  assert.equal(state.status, "awaiting-ruling")
  assert.equal(state.rulings[1]?.status, "waiting")
  assert.equal(state.rulings[1]?.answerSummary, null)
  assert.equal(getWaitingRulings(state).length, 1)
  assert.equal(
    state.runNotices.at(-1)?.text,
    "Ruling answered (demo): Other round answer.",
  )

  // Answer closes newest waiting request (secondRuling) without touching firstRuling.
  feed({
    runId: "ruling-flow",
    timestamp: t0 + 90,
    type: "ruling-answered",
    laneId: null,
    roundId: "r1",
    target: "demo",
    answered: true,
    summary: "Picked option A.",
  })
  assert.equal(
    state.rulings[0]?.answerSummary,
    "Finding 1 winner: otx; finding 2: apply",
  )
  assert.equal(state.rulings[1]?.status, "answered")
  assert.equal(state.rulings[1]?.answerSummary, "Picked option A.")
})

test("multiple concurrent waits show oldest first, Follow latest returns to oldest wait, and terminal endings close open rulings by run status", () => {
  const t0 = 11_000_000
  let state = createInitialRunState("seed-waits")
  let seq = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: seq++,
    })
  }

  feed({
    runId: "seed-waits",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: [],
  })
  feed({
    runId: "seed-waits",
    timestamp: t0 + 1,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "gemini",
    model: "gemini-4-neon",
    effort: "xhigh",
    worktreePath: "/tmp/c1",
    status: "auditing",
  })
  feed({
    runId: "seed-waits",
    timestamp: t0 + 2,
    type: "lane-updated",
    laneId: "chain-2",
    roundId: null,
    kind: "chain",
    index: 2,
    label: "Coder 2",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: "/tmp/c2",
    status: "auditing",
  })
  // Chain 1 opens directly on a ruling (no slots yet) -> gets a round button immediately.
  feed({
    runId: "seed-waits",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    name: "R1",
    title: "C1 R1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/c1-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "seed-waits",
    timestamp: t0 + 15,
    type: "ruling-requested",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: null,
    ruling: {
      target: "try-demo-1",
      title: "C1 R1",
      ruling: null,
      reports: [],
      fixerSide: null,
      questions: [{ finding: 1, needs: "winner-and-choice" }],
      panel: ["atx"],
    },
    rulingText: null,
  })
  const r1 = state.rulings[0]
  assert.ok(r1)
  assert.equal(formatRulingOutcomeSummary(r1), "2 open: 1 winner, 1 choice")
  assert.deepEqual(resolveShownItem(state), { kind: "ruling", rulingId: r1.id })

  const navC1 = buildRunNavigation(state, t0 + 20)
  assert.equal(navC1.rounds.length, 1)
  assert.equal(navC1.rounds[0]?.roundId, "c1-r1")
  assert.equal(navC1.rounds[0]?.isWaitingRuling, true)
  assert.equal(navC1.coders[0]?.disabled, false)
  assert.equal(navC1.coders[0]?.isWaitingRuling, true)

  // Chain 2 opens R1 with a running slot and then a second ruling.
  feed({
    runId: "seed-waits",
    timestamp: t0 + 25,
    type: "round-started",
    laneId: "chain-2",
    roundId: "c2-r1",
    name: "R1",
    title: "C2 R1",
    label: "R1",
    target: "try-demo-2",
    spanLabel: "chain 2",
    openingNote: null,
    logPath: "/tmp/c2-r1.log",
    markdownPath: null,
    phases: [
      {
        slotKey: "build",
        phase: "implement",
        assistant: "claude",
        model: "claude-opus-5",
        effort: "xhigh",
        source: "settings",
      },
    ],
    stopAfter: false,
  })
  feed({
    runId: "seed-waits",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "chain-2",
    roundId: "c2-r1",
    slotKey: "build",
    phase: "implement",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 0, "chain 2"),
  })
  // Starting a slot on chain-2 does not steal follow from waiting r1.
  assert.deepEqual(resolveShownItem(state), { kind: "ruling", rulingId: r1.id })

  feed({
    runId: "seed-waits",
    timestamp: t0 + 40,
    type: "ruling-requested",
    laneId: "chain-2",
    roundId: "c2-r1",
    slotKey: "build",
    ruling: {
      target: "try-demo-2",
      title: "C2 R1",
      ruling: "/evidence/c2-ruling.md",
      reports: [],
      fixerSide: null,
      questions: [],
      panel: [],
    },
    rulingText: "Choose API.",
  })
  const r2 = state.rulings[1]
  assert.ok(r2)
  // r1 waited longest so follow stays on r1.
  assert.deepEqual(resolveShownItem(state), { kind: "ruling", rulingId: r1.id })

  // Clicking chain-2 selects r2 (matching shown phase "ruling") and unfolds the single-phase round.
  state = runViewReducer(state, {
    type: "select-coder",
    chainLaneId: "chain-2",
  })
  assert.deepEqual(resolveShownItem(state), { kind: "ruling", rulingId: r2.id })
  const navC2 = buildRunNavigation(state, t0 + 45)
  assert.equal(navC2.rounds[0]?.folded, null)
  assert.equal(navC2.showPhaseRow, true)

  // Follow latest returns to the oldest waiting ruling (r1).
  state = runViewReducer(state, { type: "follow-latest" })
  assert.deepEqual(resolveShownItem(state), { kind: "ruling", rulingId: r1.id })

  // Answering r1 moves follow to remaining waiting ruling r2.
  feed({
    runId: "seed-waits",
    timestamp: t0 + 50,
    type: "ruling-answered",
    laneId: "chain-1",
    roundId: "c1-r1",
    target: "try-demo-1",
    answered: true,
    summary: "Answered C1",
  })
  assert.deepEqual(resolveShownItem(state), { kind: "ruling", rulingId: r2.id })

  // Disconnecting closes r2 as disconnected while leaving answered r1 untouched.
  const disconnectedState = runViewReducer(state, {
    type: "replay-complete",
    run: makeSummary("seed-waits", "disconnected", t0, t0 + 60),
  })
  assert.equal(getWaitingRulings(disconnectedState).length, 0)
  assert.equal(disconnectedState.rulings[0]?.status, "answered")
  assert.equal(disconnectedState.rulings[1]?.status, "disconnected")
  assert.equal(
    formatRulingOutcomeSummary(disconnectedState.rulings[1]),
    "disconnected, no answer recorded",
  )
  const navDisconnected = buildRunNavigation(disconnectedState, t0 + 65)
  assert.equal(navDisconnected.rounds[0]?.isWaitingRuling, false)
  assert.equal(navDisconnected.coders[1]?.isWaitingRuling, false)

  // Interrupted run-finished closes r2 as no-answer (stopped).
  const interruptedState = runViewReducer(state, {
    type: "viewer-event",
    event: {
      runId: "seed-waits",
      timestamp: t0 + 60,
      type: "run-finished",
      status: "interrupted",
      exitCode: 130,
      elapsedMs: 60,
    },
    eventIndex: seq++,
  })
  assert.equal(getWaitingRulings(interruptedState).length, 0)
  assert.equal(interruptedState.rulings[1]?.status, "no-answer")
  assert.equal(
    formatRulingOutcomeSummary(interruptedState.rulings[1]),
    "no answer",
  )

  // Terminal run-end also closes open rulings by run status.
  const endedDisconnected = runViewReducer(state, {
    type: "run-end",
    run: makeSummary("seed-waits", "disconnected", t0, t0 + 60),
  })
  assert.equal(endedDisconnected.rulings[1]?.status, "disconnected")
})

test("formatRulingOutcomeSummary handles pluralisation, omitted zero counts, winner-and-choice and written rulings", () => {
  const base = {
    id: "r1::ruling-1",
    seq: 1,
    laneId: null,
    roundId: "r1",
    slotKey: null,
    rulingText: null,
    requestedAt: 1,
    status: "waiting" as const,
    answeredAt: null,
    answerSummary: null,
  }
  assert.equal(
    formatRulingOutcomeSummary({
      ...base,
      ruling: {
        target: "demo",
        title: "R1",
        ruling: null,
        reports: [],
        fixerSide: null,
        questions: [{ finding: 1, needs: "choice" }],
        panel: [],
      },
    }),
    "1 open: 1 choice",
  )
  assert.equal(
    formatRulingOutcomeSummary({
      ...base,
      ruling: {
        target: "demo",
        title: "R1",
        ruling: null,
        reports: [],
        fixerSide: null,
        questions: [
          { finding: 1, needs: "winner" },
          { finding: 2, needs: "winner" },
        ],
        panel: ["atx"],
      },
    }),
    "2 open: 2 winners",
  )
  assert.equal(
    formatRulingOutcomeSummary({
      ...base,
      ruling: {
        target: "demo",
        title: "R1",
        ruling: null,
        reports: [],
        fixerSide: null,
        questions: [
          { finding: 1, needs: "winner-and-choice" },
          { finding: 2, needs: "choice" },
        ],
        panel: ["atx"],
      },
    }),
    "3 open: 1 winner, 2 choices",
  )
  assert.equal(
    formatRulingOutcomeSummary({
      ...base,
      ruling: {
        target: "demo",
        title: "R1",
        ruling: "/evidence/ruling.md",
        reports: [],
        fixerSide: null,
        questions: [],
        panel: [],
      },
      rulingText: "# Open",
    }),
    "reply needed",
  )
  assert.equal(
    formatRulingOutcomeSummary({
      ...base,
      status: "answered",
      ruling: {
        target: "demo",
        title: "R1",
        ruling: null,
        reports: [],
        fixerSide: null,
        questions: [{ finding: 1, needs: "choice" }],
        panel: [],
      },
    }),
    "answered",
  )
  assert.equal(
    formatRulingOutcomeSummary({
      ...base,
      status: "no-answer",
      ruling: {
        target: "demo",
        title: "R1",
        ruling: "/evidence/ruling.md",
        reports: [],
        fixerSide: null,
        questions: [],
        panel: [],
      },
    }),
    "no answer",
  )
  assert.equal(
    formatRulingOutcomeSummary({
      ...base,
      status: "disconnected",
      ruling: {
        target: "demo",
        title: "R1",
        ruling: null,
        reports: [],
        fixerSide: null,
        questions: [{ finding: 1, needs: "choice" }],
        panel: [],
      },
    }),
    "disconnected, no answer recorded",
  )
})
