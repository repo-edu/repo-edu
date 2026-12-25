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
  formatTokens,
  parseRunRoute,
  pathBasename,
  rulingCommand,
  runRoutePath,
} from "../client/format.js"
import {
  type ChainLaneState,
  CONVERGING_CONTAINER_KEY,
  computeLaneClockMs,
  computeRunPaneClockMs,
  computeSlotElapsedMs,
  createInitialRunState,
  getVisibleKeptSlotsForPane,
  getVisibleRunRoundIds,
  hasExpandedRulingDocument,
  hasWaitingRulingInRound,
  isChainLane,
  isRulingPausedForLane,
  isSlotAutoFollow,
  isWaitingRulingOnPane,
  isWaitingRulingOnSlot,
  keptSlotLabel,
  makeSlotId,
  phaseGroupLabel,
  qualifyEarlierRoundId,
  resolveKeptAuditLinkedSlot,
  resolveLaneIdentityForRound,
  resolveLiveRunRound,
  resolvePhaseGroupWatchGrade,
  resolveRoundRunStatus,
  resolveRoundWatchGrade,
  resolveRulingLaneLabel,
  resolveRulingReportLocator,
  resolveRunView,
  resolveStopAfterControl,
  resolveVisibleRunPane,
  resolveVisibleSelection,
  runViewReducer,
} from "../client/run-reducer.js"

function assertChainLane(
  lane:
    | ReturnType<typeof createInitialRunState>["lanesById"][string]
    | undefined,
): ChainLaneState {
  assert.ok(lane !== undefined && isChainLane(lane), "expected chain lane")
  return lane
}

function clock(
  slotMs: number,
  spanMs = slotMs,
  runMs = spanMs,
  spanLabel = "round",
): SlotClock {
  return { slotMs, spanLabel, spanMs, runMs }
}

test("format helpers and route parsing match viewer display rules", () => {
  assert.equal(formatDurationMs(0), "0 s")
  assert.equal(formatDurationMs(59_999), "59 s")
  assert.equal(formatDurationMs(60_000), "1:00 min")
  assert.equal(formatDurationMs(3_599_999), "59:59 min")
  assert.equal(formatDurationMs(3_600_000), "1:00 h")
  assert.equal(formatDurationMs(7_093_309), "1:58 h")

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
      continues: [],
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
      stopAfter: false,
    },
    {
      runId: "seed-run",
      timestamp: t0 + 1_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      phase: "implement",
      auditor: null,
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
      stopAfter: false,
    },
    {
      runId: "seed-run",
      timestamp: t0 + 8_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet abx",
      phase: "vet",
      auditor: null,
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
      auditor: null,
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
      stopAfter: false,
    },
    {
      runId: "seed-run",
      timestamp: t0 + 2_000,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      phase: "implement",
      auditor: null,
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
  const chain1 = assertChainLane(state.lanesById["chain-1"])
  const chain2 = assertChainLane(state.lanesById["chain-2"])
  const visible1 = resolveVisibleSelection(
    state,
    chain1.container,
    chain1.laneId,
  )
  assert.ok(visible1)
  assert.equal(visible1.roundId, "chain-1-round-2")
  assert.equal(visible1.group.groupKey, "vet")
  assert.equal(phaseGroupLabel(visible1.group, state), "vet (abx gbx)")
  assert.equal(visible1.group.slotIds.length, 2)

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
  assert.equal(
    assertChainLane(state.lanesById["chain-2"]).status,
    "in-progress",
  )
  assert.match(
    assertChainLane(state.lanesById["chain-2"]).container.notices[0]?.text ??
      "",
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
      auditor: null,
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
      auditor: null,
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

  assert.equal(resolveRunView(state).shownRoundId, "try-report-4")
  const convergingVisible = resolveVisibleRunPane(state, "try-report-4", null)
  assert.ok(convergingVisible)
  assert.equal(convergingVisible.roundId, "try-report-4")
  assert.equal(convergingVisible.group.groupKey, "try-report")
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
      continues: [],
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
      stopAfter: false,
    },
    3,
  )
  assert.equal(resolveVisibleRunPane(state, "round-1", null), null)

  feed(
    {
      runId: "file-run",
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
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
      auditor: 1,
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
      auditor: null,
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
  assert.equal(
    state.runRoundPanes["round-1"]?.[CONVERGING_CONTAINER_KEY]?.phaseGroups
      .length,
    1,
  )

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
  const visibleAuditor1 = resolveVisibleRunPane(state, "round-1", "auditor-1")
  assert.equal(visibleAuditor1?.group.groupKey, "audit 1")
  assert.equal(visibleAuditor1?.isShowingEarlierPhase, true)
  assert.equal(resolveRunView(state).isHeld, true)

  // Follow latest returns auditor-1 to rebut 1.
  state = runViewReducer(state, { type: "follow-latest-run" })
  const unpinnedAuditor1 = resolveVisibleRunPane(state, "round-1", "auditor-1")
  assert.equal(unpinnedAuditor1?.group.groupKey, "rebut 1")
  assert.equal(unpinnedAuditor1?.isShowingEarlierPhase, false)
  assert.equal(resolveRunView(state).isHeld, false)

  // Selecting converging container phase works with CONVERGING_CONTAINER_KEY.
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: CONVERGING_CONTAINER_KEY,
    roundId: "round-1",
    groupKey: "merge",
  })
  assert.equal(
    resolveVisibleRunPane(state, "round-1", null)?.group.groupKey,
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
      continues: [],
    },
    {
      runId: "slot-run",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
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
  assert.equal(state.runRoundPanes["round-1"]?.default?.lastClock?.runMs, 700)
  assert.deepEqual(state.runRoundPanes["round-1"]?.default?.latestContext, {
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
      continues: [],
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
      auditor: null,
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
      auditor: null,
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
  assert.ok(defaultLane !== undefined && !isChainLane(defaultLane))
  const auditSlot = state.slotsById[makeSlotId("round-1", "audit")]
  const rebutSlot = state.slotsById[makeSlotId("round-1", "rebut")]

  assert.equal(state.status, "awaiting-ruling")
  assert.equal(defaultLane.facts?.status, "in-progress")
  assert.equal(isWaitingRulingOnPane(state, "round-1", "default"), true)
  assert.equal(isRulingPausedForLane(state, "default"), true)
  assert.equal(
    computeRunPaneClockMs(state, "round-1", "default", t0 + 10_000),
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
    continues: [],
  })
  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 100,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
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
    auditor: null,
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

  // Focusing the latest phase (`rebut`) keeps the run unheld so a later `fix` phase auto-follows.
  const rebutLocator = state.reportPathToSlot["/evidence/rebut.md"]
  assert.ok(rebutLocator)
  state = runViewReducer(state, { type: "focus-slot", locator: rebutLocator })
  assert.equal(state.focusedSlotId, rebutLocator.slotId)
  const visibleRebut = resolveVisibleRunPane(state, "round-1", "default")
  assert.equal(visibleRebut?.group.groupKey, "rebut")
  assert.equal(visibleRebut?.isShowingEarlierPhase, false)
  assert.equal(resolveRunView(state).isHeld, false)

  feed({
    runId: "focus-follow-run",
    timestamp: t0 + 1_200,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "fix",
    phase: "fix",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 1_100, 1_100),
  })
  const visibleFix = resolveVisibleRunPane(state, "round-1", "default")
  assert.equal(visibleFix?.group.groupKey, "fix")
  assert.equal(visibleFix?.isShowingEarlierPhase, false)
  assert.equal(resolveRunView(state).isHeld, false)

  // Focusing an earlier phase (`audit`) holds the run so further phases stay behind it.
  const auditLocator = state.reportPathToSlot["/evidence/audit.md"]
  assert.ok(auditLocator)
  state = runViewReducer(state, { type: "focus-slot", locator: auditLocator })
  const pinnedAudit = resolveVisibleRunPane(state, "round-1", "default")
  assert.equal(pinnedAudit?.group.groupKey, "audit")
  assert.equal(pinnedAudit?.isShowingEarlierPhase, true)
  assert.equal(resolveRunView(state).isHeld, true)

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
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 1_500, 1_500),
  })
  const stillPinnedAudit = resolveVisibleRunPane(state, "round-1", "default")
  assert.equal(stillPinnedAudit?.group.groupKey, "audit")
  assert.equal(stillPinnedAudit?.isShowingEarlierPhase, true)
  assert.equal(resolveRunView(state).isHeld, true)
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

  const latestLabel = (roundId: string, laneId: string | null = "default") => {
    const visible = resolveVisibleRunPane(state, roundId, laneId)
    assert.ok(visible)
    return phaseGroupLabel(visible.latestGroup, state)
  }

  feed({
    runId: "phase-label-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
    continues: [],
  })
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 100,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
    assistant: "claude",
    selection: { model: "opus", effort: "high", tag: "abh" },
    mode: "fresh",
    reportPath: "/evidence/audit.md",
    clock: clock(0),
  })
  assert.equal(latestLabel("round-1"), "audit (abh)")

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
  assert.equal(latestLabel("round-1"), "audit (abx)")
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
  assert.equal(latestLabel("round-1"), "audit (abx)")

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
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: "/evidence/vet-gbx.md",
    clock: clock(0),
  })
  assert.equal(latestLabel("round-1"), "vet (gbx)")
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 310,
    type: "slot-started",
    laneId: "default",
    roundId: "round-1",
    slotKey: "vet otx",
    phase: "vet",
    auditor: null,
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/vet-otx.md",
    clock: clock(0),
  })
  assert.equal(latestLabel("round-1"), "vet (gbx otx)")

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
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5-5", effort: "xhigh", tag: entry.tag },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
  }

  const defaultGroups = state.runRoundPanes["round-1"].default.phaseGroups
  assert.deepEqual(
    defaultGroups.map((group) => phaseGroupLabel(group, state)),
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
    state.runRoundPanes["round-2"]["auditor-1"].phaseGroups.map((group) =>
      phaseGroupLabel(group, state),
    ),
    ["audit 1 (abx)"],
  )
  assert.deepEqual(
    state.runRoundPanes["round-2"][CONVERGING_CONTAINER_KEY].phaseGroups.map(
      (group) => phaseGroupLabel(group, state),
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
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.equal(latestLabel("round-4"), "design (abx)")
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 460,
    type: "slot-started",
    laneId: "default",
    roundId: "round-4",
    slotKey: "design 2",
    phase: "design",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.equal(latestLabel("round-4"), "design (abx gbx)")

  // Missing tags fall back to plain slotKey or `<phase> (<count>)`, and runner steps stay plain.
  feed({
    runId: "phase-label-run",
    timestamp: t0 + 500,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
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
    auditor: null,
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
    auditor: null,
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
    auditor: null,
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
    auditor: null,
    assistant: null,
    selection: null,
    mode: null,
    reportPath: null,
    clock: clock(0),
  })
  assert.deepEqual(
    state.runRoundPanes["round-3"].default.phaseGroups.map((group) =>
      phaseGroupLabel(group, state),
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
    auditor: null,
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
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.deepEqual(
    state.runRoundPanes["round-3"].default.phaseGroups.map((group) =>
      phaseGroupLabel(group, state),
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
      stopAfter: false,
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
      auditor: null,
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
    continues: [],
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
    resolveVisibleSelection(
      state,
      assertChainLane(state.lanesById["chain-1"]).container,
      "chain-1",
    )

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
    continues: [],
  })
  feed({
    runId: "ruling-max-run",
    timestamp: t0 + 10,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "build-1",
    slotKey: "implement 1",
    phase: "implement",
    auditor: null,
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
    auditor: null,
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
    continues: [],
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
    auditor: null,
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
  assert.equal(state.runRoundPanes["round-1"]?.default?.lastClock?.runMs, 6_000)
  assert.equal(
    state.runRoundPanes["round-1"]?.default?.lastClock?.atTimestamp,
    t0 + 6_100,
  )
  assert.equal(computeSlotElapsedMs(state, slot, t0 + 8_100), 8_000)
  assert.equal(
    computeRunPaneClockMs(state, "round-1", "default", t0 + 8_100),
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
    continues: [],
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
    stopAfter: false,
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
    auditor: 1,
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
    auditor: 2,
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
    auditor: 1,
    phaseGroupKey: "vet",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "high", tag: "gbh" },
    mode: "fresh",
    reportPath: "/evidence/vet-1.md",
    clock: clock(0, 110, 110, "chain 1"),
  })

  // Newest running group (`vet`) is active while `audit` still holds running audit 2.
  const chain1 = () => assertChainLane(state.lanesById["chain-1"])
  assert.equal(
    resolveVisibleSelection(state, chain1().container, "chain-1")?.group
      .groupKey,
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
    resolveVisibleSelection(state, chain1().container, "chain-1")?.group
      .groupKey,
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
      auditor: (() => {
        const m = /^(?:audit|vet|rebut|rule) (\d+)\b/.exec(slot.slotKey)
        return m ? Number(m[1]) : null
      })(),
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
      phaseGroupLabel(group, state),
    ]),
    [
      ["audit", 2, "audit (abh gbh)"],
      ["vet", 2, "vet (gbh on 1 abh, abh on 2 gbh)"],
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
    resolveVisibleSelection(state, chain1().container, "chain-1")?.group
      .groupKey,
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
        auditor: 2,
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
        auditor: 1,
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

test("run owns one round choice across parallel rounds and steps, keeps per-round lane facts/clocks/context and clears effort on null outcome", () => {
  const t0 = 1_700_001_000_000
  let state = createInitialRunState("mixed-rounds-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "mixed-rounds-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    continues: [],
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 10,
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

  // Round 1 (detail R1): two auditors (Claude + Claude) + merge.
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 20,
    type: "lane-updated",
    laneId: "auditor-1",
    roundId: "d1",
    kind: "auditor",
    index: 1,
    label: "Auditor 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: null,
    status: "in-progress",
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 21,
    type: "lane-updated",
    laneId: "auditor-2",
    roundId: "d1",
    kind: "auditor",
    index: 2,
    label: "Auditor 2",
    assistant: "claude",
    model: "claude-fable-5-2",
    effort: "xhigh",
    worktreePath: null,
    status: "in-progress",
  })
  // Lane updates alone create no round order or visible round.
  assert.deepEqual(state.runRoundIds, [])
  assert.deepEqual(getVisibleRunRoundIds(state), [])

  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 30,
    type: "round-started",
    laneId: null,
    roundId: "d1",
    name: "Audit round",
    title: "Detailing round 1",
    label: "detail R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/d1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  // Round-started without slots still adds no visible round button.
  assert.deepEqual(getVisibleRunRoundIds(state), [])

  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 40,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "d1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/d1-a1.md",
    clock: clock(0, 0, 0),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 50,
    type: "context",
    laneId: "auditor-1",
    roundId: "d1",
    slotKey: "audit 1",
    context: { tokens: 106_000, window: 200_000 },
    clock: clock(63_700, 63_700, 63_700),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 60,
    type: "slot-finished",
    laneId: "auditor-1",
    roundId: "d1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(63_700, 63_700, 63_700),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 65,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "d1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: "/evidence/d1-a2.md",
    clock: clock(0, 0, 0),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 70,
    type: "slot-finished",
    laneId: "auditor-2",
    roundId: "d1",
    slotKey: "audit 2",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(81_200, 81_200, 81_200),
  })
  // Outcome update for auditor-2 replaces selection and clears effort when effort is null.
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 80,
    type: "lane-updated",
    laneId: "auditor-1",
    roundId: "d1",
    kind: "auditor",
    index: 1,
    label: "Auditor 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: null,
    status: "finished",
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 81,
    type: "lane-updated",
    laneId: "auditor-2",
    roundId: "d1",
    kind: "auditor",
    index: 2,
    label: "Auditor 2",
    assistant: "claude",
    model: "claude-fable-5-3",
    effort: null,
    worktreePath: null,
    status: "finished",
  })
  assert.deepEqual(resolveLaneIdentityForRound(state, "auditor-2", "d1"), {
    label: "Auditor 2",
    assistant: "claude",
    model: "claude-fable-5-3",
    effort: null,
    worktreePath: null,
  })

  // Opening lane update for next round arrives BEFORE its round-started event:
  // d1 stays shown with d1's own facts, clock and context; d2 gets no button yet.
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 90,
    type: "lane-updated",
    laneId: "auditor-2",
    roundId: "d2",
    kind: "auditor",
    index: 2,
    label: "Auditor 2",
    assistant: "codex",
    model: "gpt-6.2-astra",
    effort: "xhigh",
    worktreePath: null,
    status: "in-progress",
  })
  assert.deepEqual(getVisibleRunRoundIds(state), ["d1"])
  assert.equal(resolveRunView(state).shownRoundId, "d1")
  assert.equal(
    resolveLaneIdentityForRound(state, "auditor-2", "d1").assistant,
    "claude",
  )
  assert.equal(
    state.roundLaneFactsByRound.d1?.["auditor-2"]?.status,
    "finished",
  )

  // Round 2 (d2) opens and keeps its waiting lane facts, followed by S1, S2 and 3-auditor S1-2 R1.
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 100,
    type: "round-started",
    laneId: null,
    roundId: "d2",
    name: "Audit round",
    title: "Detailing round 2",
    label: "detail R2",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/d2.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 110,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "d2",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 100_000),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 120,
    type: "context",
    laneId: "auditor-2",
    roundId: "d2",
    slotKey: "audit 2",
    context: { tokens: 24_000, window: 128_000 },
    clock: clock(10_000, 10_000, 110_000),
  })
  // d1 clock stays frozen (never ticks) while d2 is live and ticking.
  assert.equal(
    computeRunPaneClockMs(state, "d1", "auditor-1", t0 + 5_120),
    63_700,
  )
  assert.equal(
    computeRunPaneClockMs(state, "d2", "auditor-2", t0 + 5_120),
    15_000,
  )
  assert.deepEqual(state.runRoundPanes.d1?.["auditor-1"]?.latestContext, {
    tokens: 106_000,
    window: 200_000,
  })
  assert.deepEqual(state.runRoundPanes.d2?.["auditor-2"]?.latestContext, {
    tokens: 24_000,
    window: 128_000,
  })

  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 130,
    type: "slot-finished",
    laneId: "auditor-2",
    roundId: "d2",
    slotKey: "audit 2",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(15_000, 15_000, 115_000),
  })
  assert.equal(
    computeRunPaneClockMs(state, "d2", "auditor-2", t0 + 20_000),
    15_000,
  )
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 200,
    type: "round-started",
    laneId: "default",
    roundId: "s1",
    name: "Implement",
    title: "Step 1",
    label: "S1",
    target: "demo",
    spanLabel: "S1",
    openingNote: null,
    logPath: "/tmp/s1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 210,
    type: "slot-started",
    laneId: "default",
    roundId: "s1",
    slotKey: "implement",
    phase: "implement",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 120_000),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 220,
    type: "slot-finished",
    laneId: "default",
    roundId: "s1",
    slotKey: "implement",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(5_000, 5_000, 125_000),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 300,
    type: "round-started",
    laneId: "default",
    roundId: "s2",
    name: "Implement",
    title: "Step 2",
    label: "S2",
    target: "demo",
    spanLabel: "S2",
    openingNote: null,
    logPath: "/tmp/s2.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 310,
    type: "slot-started",
    laneId: "default",
    roundId: "s2",
    slotKey: "implement",
    phase: "implement",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 130_000),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 320,
    type: "slot-finished",
    laneId: "default",
    roundId: "s2",
    slotKey: "implement",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(5_000, 5_000, 135_000),
  })
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 400,
    type: "round-started",
    laneId: null,
    roundId: "impl-r1",
    name: "Audit round",
    title: "Implementation audit 1",
    label: "S1-2 R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/impl-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  for (const idx of [1, 2, 3]) {
    feed({
      runId: "mixed-rounds-run",
      timestamp: t0 + 410 + idx,
      type: "slot-started",
      laneId: `auditor-${idx}`,
      roundId: "impl-r1",
      slotKey: `audit ${idx}`,
      phase: "audit",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: `/evidence/impl-a${idx}.md`,
      clock: clock(0, 0, 140_000),
    })
  }
  feed({
    runId: "mixed-rounds-run",
    timestamp: t0 + 420,
    type: "slot-started",
    laneId: null,
    roundId: "impl-r1",
    slotKey: "merge",
    phase: "merge",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/impl-merge.md",
    clock: clock(0, 0, 145_000),
  })

  assert.deepEqual(getVisibleRunRoundIds(state), [
    "d1",
    "d2",
    "s1",
    "s2",
    "impl-r1",
  ])
  assert.equal(resolveRunView(state).shownRoundId, "impl-r1")
  assert.equal(resolveRunView(state).isHeld, false)

  // Selecting S2 holds the run on S2 whose only pane is default.
  state = runViewReducer(state, { type: "select-run-round", roundId: "s2" })
  assert.equal(resolveRunView(state).shownRoundId, "s2")
  assert.equal(resolveRunView(state).isHeld, true)
  assert.deepEqual(Object.keys(state.runRoundPanes.s2 ?? {}), ["default"])
  assert.equal(
    resolveLaneIdentityForRound(state, "default", "s2").label,
    "demo",
  )

  // Chain-only actions (`select-round` and `follow-latest`) ignore run panes, converging and unknown keys without creating lanes.
  const beforeNonChain = state
  for (const containerKey of [
    "default",
    "auditor-1",
    CONVERGING_CONTAINER_KEY,
    "unknown-lane",
  ]) {
    assert.equal(
      runViewReducer(beforeNonChain, {
        type: "select-round",
        containerKey,
        roundId: "d1",
      }),
      beforeNonChain,
    )
    assert.equal(
      runViewReducer(beforeNonChain, {
        type: "follow-latest",
        containerKey,
      }),
      beforeNonChain,
    )
  }
})

test("earlier phase holds its round while another pane advances, survives switches through rounds lacking the phase, keeps choice on sibling slot and releases cleanly via links and Follow latest", () => {
  const t0 = 1_700_001_100_000
  let state = createInitialRunState("hold-rules-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "hold-rules-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    continues: [],
  })
  feed({
    runId: "hold-rules-run",
    timestamp: t0 + 10,
    type: "round-started",
    laneId: null,
    roundId: "r1",
    name: "Audit round",
    title: "Round 1",
    label: "R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  for (const [laneId, slotKey, reportPath] of [
    ["auditor-1", "audit 1", "/evidence/r1-a1.md"],
    ["auditor-2", "audit 2", "/evidence/r1-a2.md"],
  ] as const) {
    feed({
      runId: "hold-rules-run",
      timestamp: t0 + 20,
      type: "slot-started",
      laneId,
      roundId: "r1",
      slotKey,
      phase: "audit",
      auditor: laneId?.startsWith("auditor-")
        ? Number(laneId.slice("auditor-".length))
        : null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath,
      clock: clock(0),
    })
    feed({
      runId: "hold-rules-run",
      timestamp: t0 + 30,
      type: "slot-finished",
      laneId,
      roundId: "r1",
      slotKey,
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
  }
  feed({
    runId: "hold-rules-run",
    timestamp: t0 + 40,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "vet 1 gbx",
    phase: "vet",
    auditor: 1,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: "/evidence/r1-v1.md",
    clock: clock(0),
  })
  // User explicitly clicks `audit 2` (currently newest on auditor-2) and `audit 1` (earlier on auditor-1 -> holds r1).
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "auditor-2",
    roundId: "r1",
    groupKey: "audit 2",
  })
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "auditor-1",
    roundId: "r1",
    groupKey: "audit 1",
  })
  assert.equal(resolveRunView(state).shownRoundId, "r1")
  assert.equal(resolveRunView(state).isHeld, true)

  // Inside held r1, auditor-2 was showing its newest phase (`audit 2`) so starting `vet` advances auditor-2 and drops its phase choice, while auditor-1 stays on `audit 1`.
  feed({
    runId: "hold-rules-run",
    timestamp: t0 + 50,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "vet 2 abx",
    phase: "vet",
    auditor: 2,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/r1-v2a.md",
    clock: clock(0),
  })
  assert.equal(
    resolveVisibleRunPane(state, "r1", "auditor-1")?.group.groupKey,
    "audit 1",
  )
  assert.equal(
    resolveVisibleRunPane(state, "r1", "auditor-2")?.group.groupKey,
    "vet",
  )
  assert.equal(
    state.runSelection.preferredGroupKeyByPane["auditor-2"],
    undefined,
  )

  // Selecting `vet` on auditor-2 and receiving a sibling vetter slot leaves the choice intact.
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "auditor-2",
    roundId: "r1",
    groupKey: "vet",
  })
  feed({
    runId: "hold-rules-run",
    timestamp: t0 + 55,
    type: "slot-started",
    laneId: "auditor-2",
    roundId: "r1",
    slotKey: "vet 2 otx",
    phase: "vet",
    auditor: 2,
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/r1-v2b.md",
    clock: clock(0),
  })
  assert.equal(state.runSelection.preferredGroupKeyByPane["auditor-2"], "vet")

  // Finish r1's vet slots, then next round S1 (default only) starts: held r1 stays on screen!
  for (const [laneId, slotKey] of [
    ["auditor-1", "vet 1 gbx"],
    ["auditor-2", "vet 2 abx"],
    ["auditor-2", "vet 2 otx"],
  ] as const) {
    feed({
      runId: "hold-rules-run",
      timestamp: t0 + 80,
      type: "slot-finished",
      laneId,
      roundId: "r1",
      slotKey,
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(20),
    })
  }
  feed({
    runId: "hold-rules-run",
    timestamp: t0 + 100,
    type: "slot-started",
    laneId: "default",
    roundId: "s1",
    slotKey: "implement",
    phase: "implement",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed({
    runId: "hold-rules-run",
    timestamp: t0 + 110,
    type: "slot-finished",
    laneId: "default",
    roundId: "s1",
    slotKey: "implement",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(10),
  })
  assert.equal(resolveRunView(state).shownRoundId, "r1")
  assert.equal(resolveRunView(state).isHeld, true)

  // Switching to newest round S1 (which lacks auditor-1) releases the hold because a pane the round lacks holds nothing, while keeping auditor-1's choice for the next switch.
  state = runViewReducer(state, { type: "select-run-round", roundId: "s1" })
  assert.equal(resolveRunView(state).shownRoundId, "s1")
  assert.equal(resolveRunView(state).isHeld, false)
  assert.equal(
    state.runSelection.preferredGroupKeyByPane["auditor-1"],
    "audit 1",
  )

  // Switching back to r1 restores auditor-1 on `audit 1`.
  state = runViewReducer(state, { type: "select-run-round", roundId: "r1" })
  assert.equal(
    resolveVisibleRunPane(state, "r1", "auditor-1")?.group.groupKey,
    "audit 1",
  )
  assert.equal(resolveRunView(state).isHeld, true)

  // Round r2 opens with audit 1, rebut 1 on auditor-1 and audit 2, rebut 2 on auditor-2.
  feed({
    runId: "hold-rules-run",
    timestamp: t0 + 200,
    type: "round-started",
    laneId: null,
    roundId: "r2",
    name: "Audit round",
    title: "Round 2",
    label: "R2",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/r2.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  for (const [laneId, slotKey, phase, reportPath] of [
    ["auditor-1", "audit 1", "audit", "/evidence/r2-a1.md"],
    ["auditor-1", "rebut 1", "rebut", "/evidence/r2-r1.md"],
    ["auditor-2", "audit 2", "audit", "/evidence/r2-a2.md"],
    ["auditor-2", "rebut 2", "rebut", "/evidence/r2-r2.md"],
  ] as const) {
    feed({
      runId: "hold-rules-run",
      timestamp: t0 + 210,
      type: "slot-started",
      laneId,
      roundId: "r2",
      slotKey,
      phase,
      auditor: laneId?.startsWith("auditor-")
        ? Number(laneId.slice("auditor-".length))
        : null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath,
      clock: clock(0),
    })
    feed({
      runId: "hold-rules-run",
      timestamp: t0 + 220,
      type: "slot-finished",
      laneId,
      roundId: "r2",
      slotKey,
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
  }

  // Report link to r2 audit 1 chooses r2, auditor-1, audit 1 together; opening rebut 2 leaves auditor-1 on audit 1 and keeps the run held; opening rebut 1 releases the run.
  state = runViewReducer(state, { type: "follow-latest-run" })
  state = runViewReducer(state, { type: "select-run-round", roundId: "s1" })
  state = runViewReducer(state, {
    type: "focus-slot",
    locator: state.reportPathToSlot["/evidence/r2-a1.md"],
  })
  assert.equal(resolveRunView(state).shownRoundId, "r2")
  assert.equal(
    resolveVisibleRunPane(state, "r2", "auditor-1")?.group.groupKey,
    "audit 1",
  )
  assert.equal(resolveRunView(state).isHeld, true)

  state = runViewReducer(state, {
    type: "focus-slot",
    locator: state.reportPathToSlot["/evidence/r2-r2.md"],
  })
  assert.equal(
    resolveVisibleRunPane(state, "r2", "auditor-1")?.group.groupKey,
    "audit 1",
  )
  assert.equal(
    resolveVisibleRunPane(state, "r2", "auditor-2")?.group.groupKey,
    "rebut 2",
  )
  assert.equal(resolveRunView(state).isHeld, true)

  state = runViewReducer(state, {
    type: "focus-slot",
    locator: state.reportPathToSlot["/evidence/r2-r1.md"],
  })
  assert.equal(
    resolveVisibleRunPane(state, "r2", "auditor-1")?.group.groupKey,
    "rebut 1",
  )
  assert.equal(resolveRunView(state).isHeld, false)
})

test("maximised run slot keeps its round on the run bar, counts as held when newer work arrives, and follow-latest-run clears both maximised slots and maximised rulings", () => {
  const t0 = 1_700_001_200_000
  let state = createInitialRunState("max-follow-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "max-follow-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    continues: [],
  })
  feed({
    runId: "max-follow-run",
    timestamp: t0 + 10,
    type: "slot-started",
    laneId: "default",
    roundId: "s1",
    slotKey: "implement",
    phase: "implement",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  const s1SlotId = makeSlotId("s1", "implement")
  state = runViewReducer(state, {
    type: "toggle-maximize-slot",
    slotId: s1SlotId,
  })
  assert.equal(resolveRunView(state).shownRoundId, "s1")
  assert.equal(resolveRunView(state).isHeld, false)

  // S1 finishes and S1-2 R1 runs and waits on a ruling with a document.
  feed({
    runId: "max-follow-run",
    timestamp: t0 + 20,
    type: "slot-finished",
    laneId: "default",
    roundId: "s1",
    slotKey: "implement",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(10),
  })
  feed({
    runId: "max-follow-run",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/r1-a1.md",
    clock: clock(0),
  })
  feed({
    runId: "max-follow-run",
    timestamp: t0 + 40,
    type: "ruling-requested",
    laneId: null,
    roundId: "r1",
    slotKey: null,
    ruling: {
      target: "demo",
      title: "S1-2 R1",
      ruling: "/evidence/r1-ruling.md",
      reports: ["/evidence/r1-a1.md"],
      fixerSide: null,
      questions: [],
      panel: [],
    },
    rulingText: "# Ruling\n\nChoose option A.",
  })

  // S1 stays maximised and counts as held; shownRoundId stays s1.
  assert.deepEqual(state.maximizedPane, { kind: "slot", slotId: s1SlotId })
  assert.equal(resolveRunView(state).shownRoundId, "s1")
  assert.equal(resolveRunView(state).isHeld, true)
  assert.equal(hasWaitingRulingInRound(state, "r1"), true)
  assert.equal(hasWaitingRulingInRound(state, "s1"), false)

  // follow-latest-run leaves the maximised slot and returns to r1.
  state = runViewReducer(state, { type: "follow-latest-run" })
  assert.equal(state.maximizedPane, null)
  assert.equal(resolveRunView(state).shownRoundId, "r1")
  assert.equal(resolveRunView(state).isHeld, false)

  // Holding s1 and maximising the ruling document: follow-latest-run leaves the maximised ruling and returns to r1.
  state = runViewReducer(state, { type: "select-run-round", roundId: "s1" })
  state = runViewReducer(state, {
    type: "toggle-maximize-ruling",
    rulingId: "demo::r1",
  })
  assert.deepEqual(state.maximizedPane, {
    kind: "ruling",
    rulingId: "demo::r1",
  })
  assert.equal(resolveRunView(state).isHeld, true)

  state = runViewReducer(state, { type: "follow-latest-run" })
  assert.equal(state.maximizedPane, null)
  assert.equal(resolveRunView(state).shownRoundId, "r1")
  assert.equal(resolveRunView(state).isHeld, false)
})

test("routes all non-chain notices and answered ruling summaries to runNotices in event order and resolves off-screen ruling lane labels", () => {
  const t0 = 1_700_001_300_000
  let state = createInitialRunState("notices-and-labels")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "notices-and-labels",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit run next",
    commandKind: "file-audit-run",
    target: "next",
    title: "File audit (next)",
    continues: [],
  })
  feed({
    runId: "notices-and-labels",
    timestamp: t0 + 10,
    type: "lane-updated",
    laneId: "default",
    roundId: "file-1",
    kind: "default",
    index: 1,
    label: "src/first.ts",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: null,
    status: "finished",
  })
  feed({
    runId: "notices-and-labels",
    timestamp: t0 + 15,
    type: "notice",
    laneId: "default",
    roundId: "file-1",
    slotKey: null,
    level: "info",
    text: "First default notice.",
  })
  feed({
    runId: "notices-and-labels",
    timestamp: t0 + 20,
    type: "notice",
    laneId: null,
    roundId: null,
    slotKey: null,
    level: "warning",
    text: "Second warning notice.",
  })
  feed({
    runId: "notices-and-labels",
    timestamp: t0 + 30,
    type: "lane-updated",
    laneId: "default",
    roundId: "file-2",
    kind: "default",
    index: 1,
    label: "src/second.ts",
    assistant: "gemini",
    model: "gemini-4-neon",
    effort: "xhigh",
    worktreePath: null,
    status: "in-progress",
  })
  feed({
    runId: "notices-and-labels",
    timestamp: t0 + 40,
    type: "ruling-requested",
    laneId: "default",
    roundId: "file-2",
    slotKey: null,
    ruling: {
      target: "file-second.ts-abcde",
      title: "File audit of src/second.ts",
      ruling: null,
      reports: [],
      fixerSide: null,
      questions: [{ finding: 1, needs: "choice" }],
      panel: [],
    },
    rulingText: null,
  })

  // Off-screen file-2 ruling resolves to file-2's label even without slots or while file-1 is shown.
  assert.equal(
    resolveRulingLaneLabel(state, state.waitingRulings[0]),
    "src/second.ts",
  )

  feed({
    runId: "notices-and-labels",
    timestamp: t0 + 50,
    type: "ruling-answered",
    laneId: "default",
    roundId: "file-2",
    target: "file-second.ts-abcde",
    answered: true,
    summary: "Keep file-2 as seed.",
  })
  feed({
    runId: "notices-and-labels",
    timestamp: t0 + 60,
    type: "notice",
    laneId: "auditor-1",
    roundId: "file-2",
    slotKey: null,
    level: "info",
    text: "Fourth auditor notice.",
  })

  assert.deepEqual(
    state.runNotices.map((notice) => notice.text),
    [
      "First default notice.",
      "Second warning notice.",
      "Ruling answered (file-second.ts-abcde): Keep file-2 as seed.",
      "Fourth auditor notice.",
    ],
  )
})

test("continued rounds, clean rounds, slots without slot-started and auditor slots without round-started register on the run strip", () => {
  const t0 = 1_700_001_400_000
  let state = createInitialRunState("edge-rounds")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "edge-rounds",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    continues: [],
  })
  // 1. Continued round keeping every audit: lane updates + planned audits, only converging fix slot.
  feed({
    runId: "edge-rounds",
    timestamp: t0 + 10,
    type: "lane-updated",
    laneId: "auditor-1",
    roundId: "cont-fix",
    kind: "auditor",
    index: 1,
    label: "Auditor 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: null,
    status: "finished",
  })
  feed({
    runId: "edge-rounds",
    timestamp: t0 + 15,
    type: "round-started",
    laneId: null,
    roundId: "cont-fix",
    name: "Audit round",
    title: "Continued round",
    label: "R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/cont.log",
    markdownPath: null,
    phases: [
      {
        slotKey: "audit 1",
        phase: "audit",
        assistant: "claude",
        model: "claude-opus-5",
        effort: "xhigh",
        source: "settings",
      },
    ],
    stopAfter: false,
  })
  feed({
    runId: "edge-rounds",
    timestamp: t0 + 20,
    type: "slot-started",
    laneId: null,
    roundId: "cont-fix",
    slotKey: "fix",
    phase: "fix",
    auditor: null,
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.deepEqual(Object.keys(state.runRoundPanes["cont-fix"] ?? {}), [
    CONVERGING_CONTAINER_KEY,
  ])

  // 2. Clean round with no converging phase.
  feed({
    runId: "edge-rounds",
    timestamp: t0 + 30,
    type: "round-started",
    laneId: null,
    roundId: "clean-r",
    name: "Audit round",
    title: "Clean round",
    label: "R2",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/clean.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "edge-rounds",
    timestamp: t0 + 35,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "clean-r",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })

  // 3. Slot without slot-started event (text event only) and without round-started on an auditor lane.
  feed({
    runId: "edge-rounds",
    timestamp: t0 + 40,
    type: "text",
    laneId: "auditor-2",
    roundId: "no-start-r",
    slotKey: "audit 2",
    text: "Output without slot-started or round-started.",
    clock: clock(5),
  })

  assert.deepEqual(getVisibleRunRoundIds(state), [
    "cont-fix",
    "clean-r",
    "no-start-r",
  ])
  assert.deepEqual(Object.keys(state.runRoundPanes["no-start-r"] ?? {}), [
    "auditor-2",
  ])
})

test("keeps chain building and auditing lane statuses untouched across ruling events and accepts slot-kept", () => {
  const t0 = 1_700_000_900_000
  let state = createInitialRunState("chain-status-run")
  let eventIndex = 0
  const feed = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  feed({
    runId: "chain-status-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: ["try-demo-1", "try-demo-2"],
  })
  feed({
    runId: "chain-status-run",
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
    worktreePath: "/tmp/repo-edu-try-demo-1",
    status: "auditing",
  })
  feed({
    runId: "chain-status-run",
    timestamp: t0 + 20,
    type: "lane-updated",
    laneId: "chain-2",
    roundId: null,
    kind: "chain",
    index: 2,
    label: "Coder 2",
    assistant: "gemini",
    model: "gemini-4-neon",
    effort: "xhigh",
    worktreePath: "/tmp/repo-edu-try-demo-2",
    status: "building",
  })
  feed({
    runId: "chain-status-run",
    timestamp: t0 + 30,
    type: "round-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    name: "Audit round",
    title: "Seed try chain 1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/r1.log",
    markdownPath: "/tmp/r1.md",
    phases: [],
    stopAfter: false,
  })
  feed({
    runId: "chain-status-run",
    timestamp: t0 + 31,
    type: "slot-kept",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
    phaseGroupKey: "audit",
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    reportPath: "/tmp/audit.otx.md",
    outcome: "2 findings: B1 C1",
  })

  // Ruling request and answer leave chain statuses at auditing/building rather than overwriting with awaiting-ruling or in-progress.
  feed({
    runId: "chain-status-run",
    timestamp: t0 + 100,
    type: "ruling-requested",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: null,
    ruling: {
      target: "try-demo-1",
      title: "Seed try chain 1",
      ruling: null,
      reports: ["/tmp/audit.otx.md"],
      fixerSide: "neither",
      questions: [{ finding: 1, needs: "choice" }],
      panel: ["abx"],
    },
    rulingText: null,
  })
  assert.equal(state.status, "awaiting-ruling")
  assert.equal(state.waitingRulings.length, 1)
  assert.equal(assertChainLane(state.lanesById["chain-1"]).status, "auditing")
  assert.equal(assertChainLane(state.lanesById["chain-2"]).status, "building")

  feed({
    runId: "chain-status-run",
    timestamp: t0 + 200,
    type: "ruling-answered",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    target: "try-demo-1",
    answered: true,
    summary: "Keep the check.",
  })
  assert.equal(state.status, "running")
  assert.equal(state.waitingRulings.length, 0)
  assert.equal(assertChainLane(state.lanesById["chain-1"]).status, "auditing")
  assert.equal(assertChainLane(state.lanesById["chain-2"]).status, "building")
})

test("reducer prefixes earlier run rounds, applies earlier-run-end, isolates notices/rulings/clocks and leaves earlier-created chain lanes without status", () => {
  const t0 = 1_700_002_000_000
  let state = createInitialRunState("curr-run")
  const feedEarlier = (event: ViewerEvent) => {
    state = runViewReducer(state, { type: "viewer-event", event })
  }
  let currentIndex = 0
  const feedCurrent = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: currentIndex++,
    })
  }

  // Earlier run events: chain-1 runs build-1 and round-1 (still open when disconnected), plus a slot warning and filtered run-level events.
  feedEarlier({
    runId: "prev-run",
    timestamp: t0,
    type: "run-started",
    command: "pnpm audit-round file-audit build next",
    commandKind: "file-audit-build",
    target: "next",
    title: "Earlier title that must not replace shown run",
    continues: [],
  })
  feedEarlier({
    runId: "prev-run",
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
    worktreePath: "/tmp/old-worktree",
    status: "building",
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 + 20,
    type: "round-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    name: "Audit round",
    title: "Earlier round 1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/prev-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/r1-audit.otx.md",
    clock: clock(0, 0, 120_000, "chain 1"),
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 + 40,
    type: "notice",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit",
    level: "warning",
    text: "Context compacted during earlier audit.",
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 + 45,
    type: "notice",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: null,
    level: "warning",
    text: "Earlier chain-level warning that must not appear in current notices.",
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 + 50,
    type: "ruling-requested",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: null,
    ruling: {
      target: "try-demo-1",
      title: "Earlier wait",
      ruling: null,
      reports: [],
      fixerSide: null,
      questions: [{ finding: 1, needs: "choice" }],
      panel: [],
    },
    rulingText: null,
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 + 55,
    type: "ruling-answered",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    target: "try-demo-1",
    answered: true,
    summary: "Earlier answer that must not enter current notices.",
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 + 60,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(10_000, 10_000, 130_000, "chain 1"),
  })
  feedEarlier({
    runId: "prev-run",
    timestamp: t0 + 70,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "vet abx",
    phase: "vet",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/r1-vet.abx.md",
    clock: clock(5_000, 15_000, 135_000, "chain 1"),
  })

  // Before the shown run sends lane-updated, the chain created from earlier rounds has no status and no current-call clock.
  const chainBeforeMarker = assertChainLane(state.lanesById["chain-1"])
  assert.equal(chainBeforeMarker.status, null)
  assert.equal(chainBeforeMarker.label, "Coder 1")
  assert.equal(chainBeforeMarker.container.lastClock, null)
  assert.equal(chainBeforeMarker.container.notices.length, 0)
  assert.equal(state.runNotices.length, 0)
  assert.equal(state.waitingRulings.length, 0)
  assert.equal(state.title, "curr-run")

  // Marker ends prev-run's open vet slot as disconnected and records prev-run's ending status.
  state = runViewReducer(state, {
    type: "earlier-run-end",
    runId: "prev-run",
    status: "disconnected",
  })
  const prevRoundId = qualifyEarlierRoundId("prev-run", "chain-1-round-1")
  assert.equal(resolveRoundRunStatus(state, prevRoundId), "disconnected")
  assert.equal(
    state.slotsById[makeSlotId(prevRoundId, "audit")]?.status,
    "finished",
  )
  assert.equal(
    state.slotsById[makeSlotId(prevRoundId, "vet abx")]?.status,
    "disconnected",
  )
  // Earlier slot warning stays inside its slot's items.
  assert.deepEqual(
    state.slotsById[makeSlotId(prevRoundId, "audit")]?.items.map((item) =>
      item.kind === "notice" ? `${item.level}:${item.text}` : item.kind,
    ),
    ["warning:Context compacted during earlier audit."],
  )
  // Earlier slots keep recorded time and never tick.
  assert.equal(
    computeSlotElapsedMs(
      state,
      state.slotsById[makeSlotId(prevRoundId, "vet abx")],
      t0 + 60_000,
    ),
    5_000,
  )

  // Shown run starts with the SAME raw roundId ("chain-1-round-1"); prefixed earlier round stays distinct.
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 1_000,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: ["try-demo-1"],
  })
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 1_100,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: "/tmp/curr-worktree",
    status: "auditing",
  })
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 1_200,
    type: "round-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    name: "Audit round",
    title: "Continued round 1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/curr-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 1_210,
    type: "slot-kept",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "audit",
    phase: "audit",
    auditor: null,
    phaseGroupKey: "audit",
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    reportPath: "/evidence/r1-audit.otx.md",
    outcome: "1 finding: B1",
  })

  // Kept audit alone is not shown and adds no output to the continued round yet.
  const keptAudit = state.keptSlotsById[makeSlotId("chain-1-round-1", "audit")]
  assert.ok(keptAudit)
  assert.equal(keptSlotLabel(keptAudit), "audit (otx)")
  assert.deepEqual(
    getVisibleKeptSlotsForPane(state, "chain-1-round-1", "chain-1"),
    [],
  )

  // Live vet starts in chain-1-round-1: kept audit chip now shows and Follow latest follows the current round.
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 1_300,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "vet atx",
    phase: "vet",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: "/evidence/r1-vet.atx.md",
    clock: clock(0, 0, 0, "chain 1"),
  })

  const chain1 = assertChainLane(state.lanesById["chain-1"])
  assert.equal(chain1.status, "auditing")
  assert.deepEqual(chain1.container.roundIds, [prevRoundId, "chain-1-round-1"])
  assert.equal(
    resolveKeptAuditLinkedSlot(state, keptAudit)?.slotId,
    makeSlotId(prevRoundId, "audit"),
  )
  assert.equal(
    computeLaneClockMs(state, chain1.container, "chain-1", t0 + 5_300),
    4_000,
  )

  const liveSelection = resolveVisibleSelection(
    state,
    chain1.container,
    chain1.laneId,
  )
  assert.equal(liveSelection?.roundId, "chain-1-round-1")
  assert.equal(liveSelection?.group.groupKey, "vet")
  assert.equal(liveSelection?.keptSlot, null)
  assert.equal(liveSelection?.isPinned, false)

  // Selecting the kept audit chip holds the chain on the kept chip and Follow latest returns to live vet.
  state = runViewReducer(state, {
    type: "select-phase",
    containerKey: "chain-1",
    roundId: "chain-1-round-1",
    groupKey: "audit",
  })
  const keptSelection = resolveVisibleSelection(
    state,
    assertChainLane(state.lanesById["chain-1"]).container,
    "chain-1",
  )
  assert.equal(keptSelection?.roundId, "chain-1-round-1")
  assert.equal(keptSelection?.keptSlot?.slotId, keptAudit.slotId)
  assert.equal(keptSelection?.isPinned, true)
  assert.equal(keptSelection?.hasNewer, true)

  state = runViewReducer(state, {
    type: "follow-latest",
    containerKey: "chain-1",
  })
  assert.equal(
    resolveVisibleSelection(
      state,
      assertChainLane(state.lanesById["chain-1"]).container,
      "chain-1",
    )?.group.groupKey,
    "vet",
  )
})

test("reducer names checked audits on shared chain vet chips and resolves ruling report links across kept chips and loaded earlier runs", () => {
  const t0 = 1_700_002_500_000
  let state = createInitialRunState("vet-label-run")
  let eventIndex = 0
  const feedEarlier = (event: ViewerEvent) => {
    state = runViewReducer(state, { type: "viewer-event", event })
  }
  const feedCurrent = (event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: eventIndex++,
    })
  }

  // Earlier run ran parallel audit 1 (auh), audit 2 (otx) and vet 1 otx in chain-1, plus parallel auditor-1 on a plan round.
  feedEarlier({
    runId: "old-1",
    timestamp: t0,
    type: "round-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    name: "Audit round",
    title: "Chain 1 round 1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/old-c1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feedEarlier({
    runId: "old-1",
    timestamp: t0 + 10,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    phaseGroupKey: "audit",
    assistant: "claude",
    selection: { model: "claude-sonnet-4", effort: "high", tag: "auh" },
    mode: "fresh",
    reportPath: "/evidence/c1-audit-1.md",
    clock: clock(0),
  })
  feedEarlier({
    runId: "old-1",
    timestamp: t0 + 20,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit 1",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(10),
  })
  feedEarlier({
    runId: "old-1",
    timestamp: t0 + 30,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "vet 1 otx",
    phase: "vet",
    auditor: 1,
    phaseGroupKey: "vet",
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: "/evidence/c1-vet-1.md",
    clock: clock(0),
  })
  feedEarlier({
    runId: "old-1",
    timestamp: t0 + 40,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "vet 1 otx",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(10),
  })
  feedEarlier({
    runId: "old-1",
    timestamp: t0 + 50,
    type: "lane-updated",
    laneId: "auditor-1",
    roundId: "plan-r1",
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
    runId: "old-1",
    timestamp: t0 + 60,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "plan-r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/plan-audit-1.md",
    clock: clock(15),
  })
  state = runViewReducer(state, {
    type: "earlier-run-end",
    runId: "old-1",
    status: "disconnected",
  })

  // Shown run continues chain-1 with two kept audits (duplicate unlisted tag auh on audit 1 & audit 2) and runs vet 2 abx + vet 1 otx + vet 3 gbx (missing audit 3).
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_000,
    type: "run-started",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: ["try-demo-1"],
  })
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_010,
    type: "round-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    name: "Audit round",
    title: "Continued chain 1 round 1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/curr-c1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_020,
    type: "slot-kept",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    phaseGroupKey: "audit",
    assistant: "claude",
    selection: { model: "claude-sonnet-4", effort: "high", tag: "auh" },
    reportPath: "/evidence/c1-audit-1.md",
    outcome: "1 finding: B1",
  })
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_021,
    type: "slot-kept",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    phaseGroupKey: "audit",
    assistant: "claude",
    selection: { model: "claude-haiku-4", effort: "high", tag: "auh" },
    reportPath: "/evidence/c1-audit-2.md",
    outcome: "1 finding: C1",
  })
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_030,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "vet 2 abx",
    phase: "vet",
    auditor: 2,
    phaseGroupKey: "vet",
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: "/evidence/c1-vet-2.md",
    clock: clock(0),
  })

  const chain1Groups = () =>
    assertChainLane(state.lanesById["chain-1"]).container.phaseGroupsByRound[
      "c1-r1"
    ]
  assert.equal(phaseGroupLabel(chain1Groups()[0], state), "vet (abx on 2 auh)")

  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_040,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "vet 1 otx",
    phase: "vet",
    auditor: 1,
    phaseGroupKey: "vet",
    assistant: "codex",
    selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.equal(
    phaseGroupLabel(chain1Groups()[0], state),
    "vet (abx on 2 auh, otx on 1 auh)",
  )

  // A vet whose audit slot is not held keeps its own tag without `on ...`.
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_050,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: "vet 3 gbx",
    phase: "vet",
    auditor: 3,
    phaseGroupKey: "vet",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.equal(
    phaseGroupLabel(chain1Groups()[0], state),
    "vet (abx on 2 auh, otx on 1 auh, gbx)",
  )

  // Waiting ruling on c1-r1 resolves:
  // - live vet 2 -> live slot
  // - kept audit 1 & 2 (shown chips!) -> their kept chips in c1-r1
  // - kept vet 1 (no kept chip, earlier run loaded) -> earlier run's slot
  // - missing report -> null (plain text)
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_060,
    type: "ruling-requested",
    laneId: "chain-1",
    roundId: "c1-r1",
    slotKey: null,
    ruling: {
      target: "try-demo-1",
      title: "Chain 1 round 1",
      ruling: null,
      reports: [
        "/evidence/c1-audit-1.md",
        "/evidence/c1-audit-2.md",
        "/evidence/c1-vet-1.md",
        "/evidence/c1-vet-2.md",
        "/evidence/missing.md",
      ],
      fixerSide: "neither",
      questions: [{ finding: 1, needs: "choice" }],
      panel: ["abx", "otx"],
    },
    rulingText: null,
  })
  const chainRuling = state.waitingRulings[0]
  assert.equal(
    resolveRulingReportLocator(state, chainRuling, "/evidence/c1-audit-1.md")
      ?.slotId,
    makeSlotId("c1-r1", "audit 1"),
  )
  assert.equal(
    resolveRulingReportLocator(state, chainRuling, "/evidence/c1-audit-2.md")
      ?.slotId,
    makeSlotId("c1-r1", "audit 2"),
  )
  assert.equal(
    resolveRulingReportLocator(state, chainRuling, "/evidence/c1-vet-1.md")
      ?.slotId,
    makeSlotId(qualifyEarlierRoundId("old-1", "c1-r1"), "vet 1 otx"),
  )
  assert.equal(
    resolveRulingReportLocator(state, chainRuling, "/evidence/c1-vet-2.md")
      ?.slotId,
    makeSlotId("c1-r1", "vet 2 abx"),
  )
  assert.equal(
    resolveRulingReportLocator(state, chainRuling, "/evidence/missing.md"),
    null,
  )

  // Parallel plan round continuing at pre-fix wait (kept audit 1 NOT shown because auditor-1 has no live phase group):
  // report link falls back to the loaded earlier run's audit 1 slot, while an unshown kept audit with no earlier run stays null.
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_100,
    type: "round-started",
    laneId: null,
    roundId: "plan-r1",
    name: "Audit round",
    title: "Continued plan round",
    label: "R1",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/curr-plan.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_110,
    type: "slot-kept",
    laneId: "auditor-1",
    roundId: "plan-r1",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    phaseGroupKey: "audit 1",
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    reportPath: "/evidence/plan-audit-1.md",
    outcome: "1 finding: B1",
  })
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_111,
    type: "slot-kept",
    laneId: "auditor-2",
    roundId: "plan-r1",
    slotKey: "audit 2",
    phase: "audit",
    auditor: 2,
    phaseGroupKey: "audit 2",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    reportPath: "/evidence/plan-audit-2-unloaded.md",
    outcome: "0 findings",
  })
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_120,
    type: "ruling-requested",
    laneId: null,
    roundId: "plan-r1",
    slotKey: null,
    ruling: {
      target: "demo",
      title: "Continued plan round",
      ruling: null,
      reports: [
        "/evidence/plan-audit-1.md",
        "/evidence/plan-audit-2-unloaded.md",
      ],
      fixerSide: "neither",
      questions: [{ finding: 1, needs: "choice" }],
      panel: ["abx"],
    },
    rulingText: null,
  })
  const planRuling = state.waitingRulings[1]
  assert.equal(
    resolveRulingReportLocator(state, planRuling, "/evidence/plan-audit-1.md")
      ?.slotId,
    makeSlotId(qualifyEarlierRoundId("old-1", "plan-r1"), "audit 1"),
  )
  assert.equal(
    resolveRulingReportLocator(
      state,
      planRuling,
      "/evidence/plan-audit-2-unloaded.md",
    ),
    null,
  )
  // Auditor column (not a shared chain pane) keeps plain `vet (<tag>)` without `on <n>`.
  feedCurrent({
    runId: "vet-label-run",
    timestamp: t0 + 1_200,
    type: "slot-started",
    laneId: "auditor-1",
    roundId: "plan-r1",
    slotKey: "vet 1 gbx",
    phase: "vet",
    auditor: 1,
    phaseGroupKey: "vet",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  assert.equal(
    phaseGroupLabel(
      state.runRoundPanes["plan-r1"]["auditor-1"].phaseGroups[0],
      state,
    ),
    "vet (gbx)",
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

  // Replayed earlier-run rounds (even with stopAfter: true) and earlier stop-requested do not enable stop on the current run.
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
  assert.equal(state.stopRequested, false)
  assert.equal(resolveStopAfterControl(state), null)

  // Opening a round with stopAfter: true enables the control.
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

  // POST lifecycle never flips to stopping on its own; failed POST exposes the error beside the button.
  state = runViewReducer(state, { type: "stop-request-started" })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "available",
    sending: true,
    error: null,
  })
  state = runViewReducer(state, { type: "stop-request-sent" })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "available",
    sending: false,
    error: null,
  })
  state = runViewReducer(state, {
    type: "stop-request-failed",
    message: "Run is not connected.",
  })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "available",
    sending: false,
    error: "Run is not connected.",
  })

  // Opening round 2 clears the stale error and updates the live round label even while viewing round 1.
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
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "available",
    sending: false,
    error: null,
  })

  state = runViewReducer(state, {
    type: "select-run-round",
    roundId: "round-1",
  })
  assert.equal(resolveRunView(state).shownRoundId, "round-1")
  assert.equal(resolveLiveRunRound(state)?.label, "detail R2")

  // Runner stop-requested confirms with the live round's label, survives awaiting-ruling and ignores late POST errors.
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 700,
    type: "stop-requested",
  })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "stopping",
    roundLabel: "detail R2",
  })
  state = runViewReducer(state, {
    type: "stop-request-failed",
    message: "Stale error",
  })
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "stopping",
    roundLabel: "detail R2",
  })

  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 800,
    type: "ruling-requested",
    laneId: "default",
    roundId: "round-2",
    slotKey: null,
    ruling: {
      target: "demo",
      title: "Round 2",
      ruling: null,
      reports: [],
      fixerSide: "neither",
      questions: [{ finding: 1, needs: "choice" }],
      panel: ["abx"],
    },
    rulingText: null,
  })
  assert.equal(state.status, "awaiting-ruling")
  assert.deepEqual(resolveStopAfterControl(state), {
    kind: "stopping",
    roundLabel: "detail R2",
  })

  // Ending the run removes the control.
  feedCurrent({
    runId: "curr-run",
    timestamp: t0 + 1_000,
    type: "run-finished",
    status: "interrupted",
    exitCode: 0,
    elapsedMs: 1_000,
  })
  assert.equal(resolveStopAfterControl(state), null)

  // Moving from a stopAfter: true round into a stopAfter: false stage (such as implement S1) removes the button.
  let stageState = createInitialRunState("stage-run")
  stageState = runViewReducer(stageState, {
    type: "viewer-event",
    eventIndex: 0,
    event: {
      runId: "stage-run",
      timestamp: t0,
      type: "run-started",
      command: "pnpm audit-round run demo",
      commandKind: "run",
      target: "demo",
      title: "Run demo",
      continues: [],
    },
  })
  stageState = runViewReducer(stageState, {
    type: "viewer-event",
    eventIndex: 1,
    event: {
      runId: "stage-run",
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
      logPath: "/tmp/s-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    },
  })
  assert.equal(resolveStopAfterControl(stageState)?.kind, "available")
  stageState = runViewReducer(stageState, {
    type: "viewer-event",
    eventIndex: 2,
    event: {
      runId: "stage-run",
      timestamp: t0 + 500,
      type: "round-started",
      laneId: "default",
      roundId: "step-1",
      name: "Implement step 1",
      title: "Implement step 1",
      label: "S1",
      target: "demo",
      spanLabel: "step",
      openingNote: null,
      logPath: "/tmp/s-1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
  })
  assert.equal(resolveStopAfterControl(stageState), null)

  // A late stop-requested arriving after an ineligible stage opened must not name that step.
  stageState = runViewReducer(stageState, {
    type: "viewer-event",
    eventIndex: 3,
    event: {
      runId: "stage-run",
      timestamp: t0 + 600,
      type: "stop-requested",
    },
  })
  assert.deepEqual(resolveStopAfterControl(stageState), {
    kind: "stopping",
    roundLabel: null,
  })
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
    reportPath: "/evidence/audit.md",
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
  // Watch slots keep auto-follow off by default, while non-watch slots follow by default.
  const auditSlot = state.slotsById[makeSlotId("round-1", "audit")]
  const watchSlotBefore = state.slotsById[makeSlotId("round-1", "watch")]
  assert.equal(isSlotAutoFollow(state, auditSlot), true)
  assert.equal(isSlotAutoFollow(state, watchSlotBefore), false)

  feed(4, {
    runId: "watch-run",
    timestamp: t0 + 40,
    type: "report",
    laneId: "default",
    roundId: "round-1",
    slotKey: "watch",
    kind: "watch",
    path: "/evidence/demo-01-9-watch.atx.md",
    content: "# Demo: trajectory watch\n\nRed.",
    grade: "red",
  })

  // Still running -> round/group selectors do not show finished watch grade yet.
  assert.equal(resolveRoundWatchGrade(state, "round-1"), null)

  feed(5, {
    runId: "watch-run",
    timestamp: t0 + 50,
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

  const watchSlot = state.slotsById[makeSlotId("round-1", "watch")]
  assert.equal(watchSlot.watchGrade, "red")
  const reportItem = watchSlot.items.find((item) => item.kind === "report")
  assert.ok(reportItem && reportItem.kind === "report")
  assert.equal(reportItem.grade, "red")

  const defaultGroups =
    state.runRoundPanes["round-1"]?.default?.phaseGroups ?? []
  assert.equal(resolvePhaseGroupWatchGrade(state, defaultGroups[0]), null)
  assert.equal(resolvePhaseGroupWatchGrade(state, defaultGroups[1]), "red")
  assert.equal(resolveRoundWatchGrade(state, "round-1"), "red")

  // Explicit Follow toggle overrides the watch-slot default.
  state = runViewReducer(state, {
    type: "set-auto-follow",
    slotId: watchSlot.slotId,
    enabled: true,
  })
  assert.equal(isSlotAutoFollow(state, watchSlot), true)

  // Chain lane watch grades resolve per chain and round; failed watch returns null; legacy report without grade returns null.
  feed(6, {
    runId: "watch-run",
    timestamp: t0 + 60,
    type: "round-started",
    laneId: "chain-1",
    roundId: "chain-1-r1",
    name: "R1",
    title: "Chain 1 R1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/c1-r1.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed(7, {
    runId: "watch-run",
    timestamp: t0 + 70,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-r1",
    slotKey: "watch",
    phase: "watch",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed(8, {
    runId: "watch-run",
    timestamp: t0 + 80,
    type: "report",
    laneId: "chain-1",
    roundId: "chain-1-r1",
    slotKey: "watch",
    kind: "watch",
    path: "/evidence/chain-watch.atx.md",
    content: "# Chain Watch\n\nAmber.",
    grade: "amber",
  })
  feed(9, {
    runId: "watch-run",
    timestamp: t0 + 90,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "chain-1-r1",
    slotKey: "watch",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(5_000),
  })
  assert.equal(resolveRoundWatchGrade(state, "chain-1-r1", "chain-1"), "amber")

  // Failed watch round and gradeless legacy watch round resolve to null.
  feed(10, {
    runId: "watch-run",
    timestamp: t0 + 100,
    type: "round-started",
    laneId: "default",
    roundId: "round-2",
    name: "detail R2",
    title: "Round 2",
    label: "detail R2",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/w-r2.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feed(11, {
    runId: "watch-run",
    timestamp: t0 + 110,
    type: "slot-started",
    laneId: "default",
    roundId: "round-2",
    slotKey: "watch",
    phase: "watch",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed(12, {
    runId: "watch-run",
    timestamp: t0 + 120,
    type: "report",
    laneId: "default",
    roundId: "round-2",
    slotKey: "watch",
    kind: "watch",
    path: "/evidence/demo-02-9-watch.atx.md",
    content: "# Legacy",
  })
  feed(13, {
    runId: "watch-run",
    timestamp: t0 + 130,
    type: "slot-finished",
    laneId: "default",
    roundId: "round-2",
    slotKey: "watch",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(5_000),
  })
  assert.equal(resolveRoundWatchGrade(state, "round-2"), null)

  // Standalone watch report keeps grade.
  feed(14, {
    runId: "watch-run",
    timestamp: t0 + 140,
    type: "report",
    laneId: null,
    roundId: null,
    slotKey: null,
    kind: "watch",
    path: "/evidence/standalone.md",
    content: "# Standalone",
    grade: "green",
  })
  assert.equal(state.standaloneReports.at(-1)?.grade, "green")

  // Live runner order emits `slot-finished` before `report`: watchGrade and round grade still resolve cleanly.
  feed(15, {
    runId: "watch-run",
    timestamp: t0 + 150,
    type: "round-started",
    laneId: "default",
    roundId: "round-3",
    name: "detail R3",
    title: "Round 3",
    label: "detail R3",
    target: "demo",
    spanLabel: "round",
    openingNote: null,
    logPath: "/tmp/w-r3.log",
    markdownPath: null,
    phases: [],
    stopAfter: true,
  })
  feed(16, {
    runId: "watch-run",
    timestamp: t0 + 160,
    type: "slot-started",
    laneId: "default",
    roundId: "round-3",
    slotKey: "watch",
    phase: "watch",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0),
  })
  feed(17, {
    runId: "watch-run",
    timestamp: t0 + 170,
    type: "slot-finished",
    laneId: "default",
    roundId: "round-3",
    slotKey: "watch",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(4_000),
  })
  assert.equal(resolveRoundWatchGrade(state, "round-3"), null)
  feed(18, {
    runId: "watch-run",
    timestamp: t0 + 180,
    type: "report",
    laneId: "default",
    roundId: "round-3",
    slotKey: "watch",
    kind: "watch",
    path: "/evidence/demo-03-9-watch.atx.md",
    content: "# Live order",
    grade: "green",
  })
  const liveWatchSlot = state.slotsById[makeSlotId("round-3", "watch")]
  assert.equal(liveWatchSlot.status, "finished")
  assert.equal(liveWatchSlot.watchGrade, "green")
  assert.equal(resolveRoundWatchGrade(state, "round-3"), "green")
})

test("reducer keeps kept-audit outcome and auditor, applies slot-outcome to current and earlier runs and stores chain auditor lane facts", () => {
  const t0 = 5_000_000
  let state = createInitialRunState("curr-run")
  const feed = (index: number, event: ViewerEvent) => {
    state = runViewReducer(state, {
      type: "viewer-event",
      event,
      eventIndex: index,
    })
  }

  // Earlier run round 1 finishes a fix and then receives slot-outcome.
  feed(0, {
    runId: "prev-run",
    timestamp: t0,
    type: "round-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    name: "Audit round",
    title: "Round 1",
    label: "R1",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/prev.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed(1, {
    runId: "prev-run",
    timestamp: t0 + 10,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "fix",
    phase: "fix",
    auditor: null,
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 0, 0, "chain 1"),
  })
  feed(2, {
    runId: "prev-run",
    timestamp: t0 + 20,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "fix",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(20, 20, 20, "chain 1"),
  })
  feed(3, {
    runId: "prev-run",
    timestamp: t0 + 25,
    type: "slot-outcome",
    laneId: "chain-1",
    roundId: "chain-1-round-1",
    slotKey: "fix",
    outcome: "2 kept, 1 dropped",
  })

  // Current run opens with chain-1, per-round auditor-1/auditor-2 lane updates, kept audit and fix.
  feed(4, {
    runId: "curr-run",
    timestamp: t0 + 100,
    type: "run-started",
    command: "audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    continues: ["try-demo-1"],
  })
  feed(5, {
    runId: "curr-run",
    timestamp: t0 + 105,
    type: "lane-updated",
    laneId: "chain-1",
    roundId: null,
    kind: "chain",
    index: 1,
    label: "Coder 1",
    assistant: "gemini",
    model: "gemini-4-neon",
    effort: "xhigh",
    worktreePath: "/tmp/copy-1",
    status: "auditing",
  })
  feed(6, {
    runId: "curr-run",
    timestamp: t0 + 110,
    type: "lane-updated",
    laneId: "auditor-1",
    roundId: "chain-1-round-2",
    kind: "auditor",
    index: 1,
    label: "Auditor 1",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    worktreePath: null,
    status: "in-progress",
  })
  feed(7, {
    runId: "curr-run",
    timestamp: t0 + 115,
    type: "round-started",
    laneId: "chain-1",
    roundId: "chain-1-round-2",
    name: "Audit round",
    title: "Round 2",
    label: "R2",
    target: "try-demo-1",
    spanLabel: "chain 1",
    openingNote: null,
    logPath: "/tmp/curr.log",
    markdownPath: null,
    phases: [],
    stopAfter: false,
  })
  feed(8, {
    runId: "curr-run",
    timestamp: t0 + 120,
    type: "slot-kept",
    laneId: "chain-1",
    roundId: "chain-1-round-2",
    slotKey: "audit 1",
    phase: "audit",
    auditor: 1,
    phaseGroupKey: "audit",
    assistant: "claude",
    selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
    reportPath: "/evidence/audit-1.abx.md",
    outcome: "3 findings: A1 B2",
  })
  feed(9, {
    runId: "curr-run",
    timestamp: t0 + 130,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-2",
    slotKey: "vet 1 gbx",
    phase: "vet",
    auditor: 1,
    phaseGroupKey: "vet",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: "/evidence/vet-1.gbx.md",
    clock: clock(0, 0, 0, "chain 1"),
  })
  feed(10, {
    runId: "curr-run",
    timestamp: t0 + 140,
    type: "slot-started",
    laneId: "chain-1",
    roundId: "chain-1-round-2",
    slotKey: "fix",
    phase: "fix",
    auditor: null,
    phaseGroupKey: "fix",
    assistant: "gemini",
    selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
    mode: "fresh",
    reportPath: null,
    clock: clock(0, 10, 10, "chain 1"),
  })
  feed(11, {
    runId: "curr-run",
    timestamp: t0 + 150,
    type: "slot-finished",
    laneId: "chain-1",
    roundId: "chain-1-round-2",
    slotKey: "fix",
    status: "finished",
    reason: null,
    outcome: null,
    tokens: [],
    clock: clock(10, 20, 20, "chain 1"),
  })
  feed(12, {
    runId: "curr-run",
    timestamp: t0 + 155,
    type: "slot-outcome",
    laneId: "chain-1",
    roundId: "chain-1-round-2",
    slotKey: "fix",
    outcome: "3 kept",
  })
  // slot-outcome for a non-existent slot is ignored without fabricating a slot.
  feed(13, {
    runId: "curr-run",
    timestamp: t0 + 160,
    type: "slot-outcome",
    laneId: "chain-1",
    roundId: "chain-1-round-2",
    slotKey: "missing",
    outcome: "1 kept",
  })

  const earlierFixId = makeSlotId("prev-run::chain-1-round-1", "fix")
  assert.equal(state.slotsById[earlierFixId]?.outcome, "2 kept, 1 dropped")

  const keptId = makeSlotId("chain-1-round-2", "audit 1")
  assert.equal(state.keptSlotsById[keptId]?.auditor, 1)
  assert.equal(state.keptSlotsById[keptId]?.outcome, "3 findings: A1 B2")

  const vetId = makeSlotId("chain-1-round-2", "vet 1 gbx")
  assert.equal(state.slotsById[vetId]?.auditor, 1)

  const currFixId = makeSlotId("chain-1-round-2", "fix")
  assert.equal(state.slotsById[currFixId]?.auditor, null)
  assert.equal(state.slotsById[currFixId]?.outcome, "3 kept")
  assert.equal(
    state.slotsById[makeSlotId("chain-1-round-2", "missing")],
    undefined,
  )

  // Chain auditor lane facts are stored under the chain round without opening a run-level pane.
  assert.equal(
    state.roundLaneFactsByRound["chain-1-round-2"]?.["auditor-1"]?.status,
    "in-progress",
  )
  assert.equal(state.runRoundPanes["chain-1-round-2"]?.["auditor-1"], undefined)
})
