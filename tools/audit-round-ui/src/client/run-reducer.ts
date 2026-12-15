import {
  defaultPhaseGroupKey,
  type RoundPlannedPhase,
  type SlotClock,
  type ViewerAssistant,
  type ViewerContext,
  type ViewerEvent,
  type ViewerLaneKind,
  type ViewerLaneStatus,
  type ViewerModelSelection,
  type ViewerNoticeLevel,
  type ViewerPhase,
  type ViewerReportKind,
  type ViewerRunEntry,
  type ViewerRunStatus,
  type ViewerSlotStatus,
  type WaitingRuling,
} from "@repo-edu/audit-round/viewer-protocol"

/** Sentinel container key for full-width converging phases (`laneId === null`). */
export const CONVERGING_CONTAINER_KEY = "__converging__"

export type SlotItem =
  | {
      readonly kind: "text"
      readonly id: string
      readonly text: string
      readonly timestamp: number
      readonly clock: SlotClock
    }
  | {
      readonly kind: "tool"
      readonly id: string
      readonly invocation: string
      readonly stepMs: number
      readonly context: ViewerContext | null
      readonly contextDelta: number | null
      readonly timestamp: number
      readonly clock: SlotClock
    }
  | {
      readonly kind: "diagnostic"
      readonly id: string
      readonly text: string
      readonly timestamp: number
      readonly clock: SlotClock
    }
  | {
      readonly kind: "notice"
      readonly id: string
      readonly level: ViewerNoticeLevel
      readonly text: string
      readonly timestamp: number
    }
  | {
      readonly kind: "report"
      readonly id: string
      readonly reportKind: ViewerReportKind
      readonly path: string | null
      readonly content: string
      readonly timestamp: number
    }
  | {
      readonly kind: "resumed"
      readonly id: string
      readonly timestamp: number
    }

export type SlotRuntimeStatus = "running" | ViewerSlotStatus | "disconnected"

export type SlotState = {
  readonly slotId: string
  readonly laneId: string | null
  readonly roundId: string
  readonly slotKey: string
  readonly groupKey: string
  readonly phase: ViewerPhase
  readonly status: SlotRuntimeStatus
  readonly assistant: ViewerAssistant | null
  readonly selection: ViewerModelSelection | null
  readonly mode: "fresh" | "resumed" | null
  readonly sessionId: string | null
  readonly reportPath: string | null
  readonly clock: SlotClock
  readonly lastClockAt: number
  readonly context: ViewerContext | null
  readonly peakContext: ViewerContext | null
  readonly compactionCount: number
  readonly reason: string | null
  readonly outcome: string | null
  readonly items: readonly SlotItem[]
  readonly toolCount: number
}

export type PhaseGroup = {
  readonly groupKey: string
  readonly phase: ViewerPhase
  readonly slotIds: readonly string[]
}

export type RoundViewState = {
  readonly roundId: string
  readonly laneId: string | null
  readonly name: string
  readonly title: string
  readonly label: string
  readonly target: string
  readonly spanLabel: string
  readonly openingNote: string | null
  readonly logPath: string | null
  readonly markdownPath: string | null
  readonly phases: readonly RoundPlannedPhase[]
  readonly startedAt: number
}

export type RunNoticeItem = {
  readonly id: string
  readonly laneId: string | null
  readonly roundId: string | null
  readonly level: ViewerNoticeLevel
  readonly text: string
  readonly timestamp: number
}

export type StandaloneReportItem = {
  readonly id: string
  readonly laneId: string | null
  readonly roundId: string | null
  readonly reportKind: ViewerReportKind
  readonly path: string | null
  readonly content: string
  readonly timestamp: number
}

export type ContainerClockReading = {
  readonly runMs: number
  readonly spanLabel: string
  readonly spanMs: number
  readonly atTimestamp: number
}

export type ContainerSelection = {
  readonly roundId: string | null
  readonly preferredGroupKey: string | null
}

/** Container state owned by each seed-try chain lane across the whole run. */
export type ContainerState = {
  readonly roundIds: readonly string[]
  readonly phaseGroupsByRound: Readonly<Record<string, readonly PhaseGroup[]>>
  readonly notices: readonly RunNoticeItem[]
  readonly lastClock: ContainerClockReading | null
  readonly latestContext: ViewerContext | null
  readonly selection: ContainerSelection
}

/** Lane identity and status snapshot delivered by a `lane-updated` event. */
export type LaneFacts = {
  readonly label: string
  readonly assistant: ViewerAssistant | null
  readonly model: string | null
  readonly effort: string | null
  readonly worktreePath: string | null
  readonly status: ViewerLaneStatus
}

/** Per-round, per-pane phase groups and live readings for a round of the run. */
export type PaneReadingState = {
  readonly phaseGroups: readonly PhaseGroup[]
  readonly lastClock: ContainerClockReading | null
  readonly latestContext: ViewerContext | null
}

/** Navigation choice owned by the run for its own rounds. */
export type RunSelection = {
  readonly roundId: string | null
  readonly preferredGroupKeyByPane: Readonly<Record<string, string>>
}

export type ChainLaneState = {
  readonly laneId: string
  readonly kind: "chain"
  readonly index: number
  readonly label: string
  readonly assistant: ViewerAssistant | null
  readonly model: string | null
  readonly effort: string | null
  readonly worktreePath: string | null
  readonly status: ViewerLaneStatus
  readonly container: ContainerState
}

export type RunLaneState = {
  readonly laneId: string
  readonly kind: "auditor" | "default"
  readonly index: number
  /** Run-wide lane facts from `lane-updated` with `roundId: null`, if any. */
  readonly facts: LaneFacts | null
}

export type LaneState = ChainLaneState | RunLaneState

export type ResolvedLaneIdentity = {
  readonly label: string
  readonly assistant: ViewerAssistant | null
  readonly model: string | null
  readonly effort: string | null
  readonly worktreePath: string | null
}

export type ActiveRuling = {
  readonly id: string
  readonly laneId: string | null
  readonly roundId: string
  readonly slotKey: string | null
  readonly ruling: WaitingRuling
  readonly rulingText: string | null
  readonly documentHidden: boolean
  readonly requestedAt: number
}

export type MaximizedPane =
  | { readonly kind: "slot"; readonly slotId: string }
  | { readonly kind: "ruling"; readonly rulingId: string }

export type SlotLocator = {
  readonly laneId: string | null
  readonly roundId: string
  readonly groupKey: string
  readonly slotKey: string
  readonly slotId: string
}

export type RunViewState = {
  readonly runId: string
  readonly title: string
  readonly target: string
  readonly command: string
  readonly commandKind: string
  readonly status: ViewerRunStatus
  readonly startedAt: number | null
  readonly endedAt: number | null
  readonly exitCode: number | null
  readonly elapsedMs: number | null
  readonly replayed: boolean
  readonly streamError: string | null
  readonly lastEventIndex: number
  readonly nextItemSeq: number
  readonly roundsById: Readonly<Record<string, RoundViewState>>
  readonly roundOrder: readonly string[]
  readonly runRoundIds: readonly string[]
  readonly runRoundPanes: Readonly<
    Record<string, Readonly<Record<string, PaneReadingState>>>
  >
  readonly roundLaneFactsByRound: Readonly<
    Record<string, Readonly<Record<string, LaneFacts>>>
  >
  readonly runSelection: RunSelection
  readonly lanesById: Readonly<Record<string, LaneState>>
  readonly laneOrder: readonly string[]
  readonly slotsById: Readonly<Record<string, SlotState>>
  readonly reportPathToSlot: Readonly<Record<string, SlotLocator>>
  readonly waitingRulings: readonly ActiveRuling[]
  readonly runNotices: readonly RunNoticeItem[]
  readonly standaloneReports: readonly StandaloneReportItem[]
  readonly showToolsBySlot: Readonly<Record<string, boolean>>
  readonly autoFollowBySlot: Readonly<Record<string, boolean>>
  readonly maximizedPane: MaximizedPane | null
  readonly focusedSlotId: string | null
}

export type RunViewAction =
  | {
      readonly type: "viewer-event"
      readonly event: ViewerEvent
      readonly eventIndex?: number
    }
  | {
      readonly type: "replay-complete"
      readonly run: ViewerRunEntry
    }
  | {
      readonly type: "run-end"
      readonly run: ViewerRunEntry
    }
  | {
      readonly type: "stream-error"
      readonly message: string
    }
  | {
      readonly type: "select-run-round"
      readonly roundId: string
    }
  | {
      readonly type: "follow-latest-run"
    }
  | {
      readonly type: "select-round"
      readonly containerKey: string
      readonly roundId: string
    }
  | {
      readonly type: "select-phase"
      readonly containerKey: string
      readonly roundId: string
      readonly groupKey: string
    }
  | {
      readonly type: "follow-latest"
      readonly containerKey: string
    }
  | {
      readonly type: "toggle-tools"
      readonly slotId: string
    }
  | {
      readonly type: "set-auto-follow"
      readonly slotId: string
      readonly enabled: boolean
    }
  | {
      readonly type: "toggle-maximize-slot"
      readonly slotId: string
    }
  | {
      readonly type: "toggle-maximize-ruling"
      readonly rulingId: string
    }
  | {
      readonly type: "toggle-ruling-document"
      readonly rulingId: string
    }
  | {
      readonly type: "clear-maximize"
    }
  | {
      readonly type: "focus-slot"
      readonly locator: SlotLocator
    }

export type VisiblePhaseSelection = {
  readonly roundId: string
  readonly group: PhaseGroup
  readonly isPinned: boolean
  readonly hasNewer: boolean
}

export type ResolvedRunView = {
  /** Underlying selected round of the run (before maximised slot override). */
  readonly selectedRoundId: string | null
  /** Effective shown round (a maximised slot of the run overrides `selectedRoundId`). */
  readonly shownRoundId: string | null
  /** Newest run round with output, or null when none exists yet. */
  readonly latestRoundId: string | null
  /** Whether the run bar should show the run-level Follow latest control. */
  readonly isHeld: boolean
}

export type VisibleRunPaneSelection = {
  readonly roundId: string
  readonly group: PhaseGroup
  readonly latestGroup: PhaseGroup
  readonly isShowingEarlierPhase: boolean
}

export function isChainLane(lane: LaneState): lane is ChainLaneState {
  return lane.kind === "chain"
}

export function paneKeyForLaneId(laneId: string | null): string {
  return laneId ?? CONVERGING_CONTAINER_KEY
}

export function makeSlotId(roundId: string, slotKey: string): string {
  return `${roundId}::${slotKey}`
}

export function phaseGroupKey(
  phase: ViewerPhase,
  slotKey: string,
  explicitGroupKey?: string,
): string {
  return explicitGroupKey ?? defaultPhaseGroupKey(phase, slotKey)
}

export function phaseGroupLabel(
  group: PhaseGroup,
  slotsById: Readonly<Record<string, SlotState>>,
): string {
  if (group.groupKey === group.phase || group.slotIds.length > 1) {
    const tags = group.slotIds
      .map((id) => slotsById[id]?.selection?.tag ?? null)
      .filter((tag): tag is string => tag !== null)
    if (tags.length === group.slotIds.length && tags.length > 0) {
      return `${group.phase} (${tags.join(" ")})`
    }
    if (group.slotIds.length > 1)
      return `${group.phase} (${group.slotIds.length})`
    const only = slotsById[group.slotIds[0]]
    return only?.slotKey ?? group.phase
  }
  const first = slotsById[group.slotIds[0]]
  const base = first?.slotKey ?? group.groupKey
  const tag = first?.selection?.tag ?? null
  return tag === null ? base : `${base} (${tag})`
}

function emptyContainer(): ContainerState {
  return {
    roundIds: [],
    phaseGroupsByRound: {},
    notices: [],
    lastClock: null,
    latestContext: null,
    selection: { roundId: null, preferredGroupKey: null },
  }
}

function emptyPaneReading(): PaneReadingState {
  return {
    phaseGroups: [],
    lastClock: null,
    latestContext: null,
  }
}

export function createInitialRunState(
  runId: string,
  summary: ViewerRunEntry | null = null,
): RunViewState {
  return {
    runId,
    title: summary?.title ?? runId,
    target: summary?.target ?? "",
    command: summary?.command ?? "",
    commandKind: summary?.commandKind ?? "",
    status: summary?.status ?? "running",
    startedAt: summary?.startedAt ?? null,
    endedAt: summary?.endedAt ?? null,
    exitCode: null,
    elapsedMs: null,
    replayed: false,
    streamError: null,
    lastEventIndex: -1,
    nextItemSeq: 1,
    roundsById: {},
    roundOrder: [],
    runRoundIds: [],
    runRoundPanes: {},
    roundLaneFactsByRound: {},
    runSelection: { roundId: null, preferredGroupKeyByPane: {} },
    lanesById: {},
    laneOrder: [],
    slotsById: {},
    reportPathToSlot: {},
    waitingRulings: [],
    runNotices: [],
    standaloneReports: [],
    showToolsBySlot: {},
    autoFollowBySlot: {},
    maximizedPane: null,
    focusedSlotId: null,
  }
}

function fullerContext(
  current: ViewerContext | null,
  next: ViewerContext,
): ViewerContext {
  if (current === null) return next
  return next.tokens >= current.tokens ? next : current
}

function phaseFromReportKind(kind: ViewerReportKind): ViewerPhase {
  switch (kind) {
    case "watch":
      return "watch"
    case "design":
      return "design"
    case "pick":
      return "pick"
    case "try-report":
      return "try-report"
  }
}

const laneKindOrder: Record<ViewerLaneKind, number> = {
  auditor: 0,
  chain: 1,
  default: 2,
}

function inferredLaneKind(laneId: string): ViewerLaneKind {
  if (laneId === "default") return "default"
  if (laneId.startsWith("auditor-")) return "auditor"
  return "chain"
}

function inferredLaneIndex(laneId: string, fallback: number): number {
  const match = /^(?:auditor|chain)-(\d+)$/.exec(laneId)
  if (match === null) return fallback
  const parsed = Number.parseInt(match[1], 10)
  return parsed > 0 ? parsed : fallback
}

function isChainLaneId(state: RunViewState, laneId: string | null): boolean {
  if (laneId === null) return false
  const existing = state.lanesById[laneId]
  if (existing !== undefined) return existing.kind === "chain"
  return inferredLaneKind(laneId) === "chain"
}

function sortLaneOrder(
  lanesById: Readonly<Record<string, LaneState>>,
  laneOrder: readonly string[],
): readonly string[] {
  return [...laneOrder].sort((a, b) => {
    const laneA = lanesById[a]
    const laneB = lanesById[b]
    if (laneA === undefined || laneB === undefined) return 0
    const kindDiff = laneKindOrder[laneA.kind] - laneKindOrder[laneB.kind]
    if (kindDiff !== 0) return kindDiff
    if (laneA.index !== laneB.index) return laneA.index - laneB.index
    return laneA.laneId.localeCompare(laneB.laneId)
  })
}

function ensureChainLane(
  state: RunViewState,
  laneId: string,
): {
  readonly lanesById: Readonly<Record<string, LaneState>>
  readonly laneOrder: readonly string[]
  readonly lane: ChainLaneState
} {
  const existing = state.lanesById[laneId]
  if (existing !== undefined && existing.kind === "chain") {
    return {
      lanesById: state.lanesById,
      laneOrder: state.laneOrder,
      lane: existing,
    }
  }
  const created: ChainLaneState = {
    laneId,
    kind: "chain",
    index:
      existing?.index ?? inferredLaneIndex(laneId, state.laneOrder.length + 1),
    label: laneId,
    assistant: null,
    model: null,
    effort: null,
    worktreePath: null,
    status: "in-progress",
    container: emptyContainer(),
  }
  const nextLanesById = { ...state.lanesById, [laneId]: created }
  const rawOrder =
    existing !== undefined ? state.laneOrder : [...state.laneOrder, laneId]
  return {
    lanesById: nextLanesById,
    laneOrder: sortLaneOrder(nextLanesById, rawOrder),
    lane: created,
  }
}

function ensureRunLane(
  state: RunViewState,
  laneId: string,
): {
  readonly lanesById: Readonly<Record<string, LaneState>>
  readonly laneOrder: readonly string[]
} {
  if (state.lanesById[laneId] !== undefined) {
    return {
      lanesById: state.lanesById,
      laneOrder: state.laneOrder,
    }
  }
  const inferred = inferredLaneKind(laneId)
  const kind: "auditor" | "default" =
    inferred === "default" ? "default" : "auditor"
  const created: RunLaneState = {
    laneId,
    kind,
    index: inferredLaneIndex(laneId, state.laneOrder.length + 1),
    facts: null,
  }
  const nextLanesById = { ...state.lanesById, [laneId]: created }
  return {
    lanesById: nextLanesById,
    laneOrder: sortLaneOrder(nextLanesById, [...state.laneOrder, laneId]),
  }
}

function ensureRound(
  state: RunViewState,
  roundId: string,
  laneId: string | null,
  timestamp: number,
): {
  readonly roundsById: Readonly<Record<string, RoundViewState>>
  readonly roundOrder: readonly string[]
} {
  if (state.roundsById[roundId] !== undefined) {
    return { roundsById: state.roundsById, roundOrder: state.roundOrder }
  }
  const synthetic: RoundViewState = {
    roundId,
    laneId,
    name: roundId,
    title: roundId,
    label: roundId,
    target: state.target,
    spanLabel: "round",
    openingNote: null,
    logPath: null,
    markdownPath: null,
    phases: [],
    startedAt: timestamp,
  }
  return {
    roundsById: { ...state.roundsById, [roundId]: synthetic },
    roundOrder: [...state.roundOrder, roundId],
  }
}

function addRoundToContainer(
  container: ContainerState,
  roundId: string,
): ContainerState {
  if (container.roundIds.includes(roundId)) return container
  return {
    ...container,
    roundIds: [...container.roundIds, roundId],
  }
}

function addSlotToContainer(
  container: ContainerState,
  roundId: string,
  groupKey: string,
  phase: ViewerPhase,
  slotId: string,
): ContainerState {
  const withRound = addRoundToContainer(container, roundId)
  const existingGroups = withRound.phaseGroupsByRound[roundId] ?? []
  const groupIndex = existingGroups.findIndex(
    (group) => group.groupKey === groupKey,
  )
  let nextGroups: readonly PhaseGroup[]
  let nextSelection = withRound.selection
  if (groupIndex === -1) {
    nextGroups = [...existingGroups, { groupKey, phase, slotIds: [slotId] }]
    if (
      withRound.selection.roundId === null &&
      withRound.selection.preferredGroupKey !== null
    ) {
      nextSelection = { roundId: null, preferredGroupKey: null }
    }
  } else {
    const group = existingGroups[groupIndex]
    if (group.slotIds.includes(slotId)) {
      nextGroups = existingGroups
    } else {
      nextGroups = existingGroups.map((item, index) =>
        index === groupIndex
          ? { ...item, slotIds: [...item.slotIds, slotId] }
          : item,
      )
    }
  }
  return {
    ...withRound,
    phaseGroupsByRound: {
      ...withRound.phaseGroupsByRound,
      [roundId]: nextGroups,
    },
    selection: nextSelection,
  }
}

function updateChainContainer(
  state: RunViewState,
  laneId: string,
  updater: (container: ContainerState) => ContainerState,
): RunViewState {
  const { lanesById, laneOrder, lane } = ensureChainLane(state, laneId)
  const nextLane: ChainLaneState = {
    ...lane,
    container: updater(lane.container),
  }
  return {
    ...state,
    lanesById: { ...lanesById, [laneId]: nextLane },
    laneOrder,
  }
}

function updateContainerClock(
  container: ContainerState,
  clock: SlotClock,
  timestamp: number,
  context?: ViewerContext | null,
): ContainerState {
  return {
    ...container,
    lastClock: {
      runMs: clock.runMs,
      spanLabel: clock.spanLabel,
      spanMs: clock.spanMs,
      atTimestamp: timestamp,
    },
    ...(context !== undefined && context !== null
      ? { latestContext: context }
      : {}),
  }
}

function hasRunRoundOutput(state: RunViewState, roundId: string): boolean {
  const panes = state.runRoundPanes[roundId]
  if (panes === undefined) return false
  return Object.values(panes).some((pane) => pane.phaseGroups.length > 0)
}

function findLatestPhaseGroup(
  state: RunViewState,
  groups: readonly PhaseGroup[],
): PhaseGroup | null {
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const group = groups[i]
    if (group.slotIds.some((id) => state.slotsById[id]?.status === "running")) {
      return group
    }
  }
  return groups.length > 0 ? groups[groups.length - 1] : null
}

function resolvePaneGroup(
  state: RunViewState,
  groups: readonly PhaseGroup[],
  preferredGroupKey: string | null,
): PhaseGroup | null {
  if (groups.length === 0) return null
  if (preferredGroupKey !== null) {
    const preferred = groups.find(
      (group) => group.groupKey === preferredGroupKey,
    )
    if (preferred !== undefined) return preferred
  }
  return findLatestPhaseGroup(state, groups)
}

function findLatestRunRound(state: RunViewState): string | null {
  for (let i = state.runRoundIds.length - 1; i >= 0; i -= 1) {
    const roundId = state.runRoundIds[i]
    const panes = state.runRoundPanes[roundId]
    if (panes === undefined) continue
    for (const pane of Object.values(panes)) {
      if (
        pane.phaseGroups.some((group) =>
          group.slotIds.some((id) => state.slotsById[id]?.status === "running"),
        )
      ) {
        return roundId
      }
    }
  }
  for (let i = state.runRoundIds.length - 1; i >= 0; i -= 1) {
    const roundId = state.runRoundIds[i]
    if (hasRunRoundOutput(state, roundId)) {
      return roundId
    }
  }
  return null
}

function resolveSelectedRunRoundId(state: RunViewState): string | null {
  if (
    state.runSelection.roundId !== null &&
    hasRunRoundOutput(state, state.runSelection.roundId)
  ) {
    return state.runSelection.roundId
  }
  return findLatestRunRound(state)
}

function isPaneShowingEarlierPhase(
  state: RunViewState,
  roundId: string,
  paneKey: string,
  preferredGroupKeyByPane: Readonly<Record<string, string>>,
): boolean {
  const preferred = preferredGroupKeyByPane[paneKey]
  if (preferred === undefined) return false
  const groups = state.runRoundPanes[roundId]?.[paneKey]?.phaseGroups ?? []
  if (groups.length === 0) return false
  const latest = findLatestPhaseGroup(state, groups)
  const displayed = resolvePaneGroup(state, groups, preferred)
  if (latest === null || displayed === null) return false
  return displayed.groupKey !== latest.groupKey
}

function isAnyPaneShowingEarlierPhase(
  state: RunViewState,
  roundId: string,
  preferredGroupKeyByPane: Readonly<Record<string, string>>,
): boolean {
  const panes = state.runRoundPanes[roundId]
  if (panes === undefined) return false
  for (const paneKey of Object.keys(panes)) {
    if (
      isPaneShowingEarlierPhase(
        state,
        roundId,
        paneKey,
        preferredGroupKeyByPane,
      )
    ) {
      return true
    }
  }
  return false
}

function addSlotToRunRound(
  state: RunViewState,
  roundId: string,
  laneId: string | null,
  groupKey: string,
  phase: ViewerPhase,
  slotId: string,
  clock: SlotClock,
  timestamp: number,
): RunViewState {
  const paneKey = paneKeyForLaneId(laneId)
  const laneUpdate =
    laneId !== null
      ? ensureRunLane(state, laneId)
      : { lanesById: state.lanesById, laneOrder: state.laneOrder }
  const runRoundIds = state.runRoundIds.includes(roundId)
    ? state.runRoundIds
    : [...state.runRoundIds, roundId]
  const roundPanes = state.runRoundPanes[roundId] ?? {}
  const existingPane = roundPanes[paneKey] ?? emptyPaneReading()
  const existingGroups = existingPane.phaseGroups
  const groupIndex = existingGroups.findIndex(
    (group) => group.groupKey === groupKey,
  )

  let nextSelection = state.runSelection
  if (
    groupIndex === -1 &&
    state.runSelection.preferredGroupKeyByPane[paneKey] !== undefined
  ) {
    const shouldDropPreference =
      state.runSelection.roundId === null ||
      (resolveSelectedRunRoundId(state) === roundId &&
        !isPaneShowingEarlierPhase(
          state,
          roundId,
          paneKey,
          state.runSelection.preferredGroupKeyByPane,
        ))
    if (shouldDropPreference) {
      const { [paneKey]: _dropped, ...rest } =
        state.runSelection.preferredGroupKeyByPane
      nextSelection = {
        ...state.runSelection,
        preferredGroupKeyByPane: rest,
      }
    }
  }

  let nextGroups: readonly PhaseGroup[]
  if (groupIndex === -1) {
    nextGroups = [...existingGroups, { groupKey, phase, slotIds: [slotId] }]
  } else {
    const group = existingGroups[groupIndex]
    if (group.slotIds.includes(slotId)) {
      nextGroups = existingGroups
    } else {
      nextGroups = existingGroups.map((item, index) =>
        index === groupIndex
          ? { ...item, slotIds: [...item.slotIds, slotId] }
          : item,
      )
    }
  }

  const nextPane: PaneReadingState = {
    ...existingPane,
    phaseGroups: nextGroups,
    lastClock: {
      runMs: clock.runMs,
      spanLabel: clock.spanLabel,
      spanMs: clock.spanMs,
      atTimestamp: timestamp,
    },
  }
  return {
    ...state,
    ...laneUpdate,
    runRoundIds,
    runRoundPanes: {
      ...state.runRoundPanes,
      [roundId]: {
        ...roundPanes,
        [paneKey]: nextPane,
      },
    },
    runSelection: nextSelection,
  }
}

function updateRunPaneClock(
  state: RunViewState,
  roundId: string,
  laneId: string | null,
  clock: SlotClock,
  timestamp: number,
  context?: ViewerContext | null,
): RunViewState {
  const paneKey = paneKeyForLaneId(laneId)
  const roundPanes = state.runRoundPanes[roundId] ?? {}
  const existingPane = roundPanes[paneKey] ?? emptyPaneReading()
  const nextPane: PaneReadingState = {
    ...existingPane,
    lastClock: {
      runMs: clock.runMs,
      spanLabel: clock.spanLabel,
      spanMs: clock.spanMs,
      atTimestamp: timestamp,
    },
    ...(context !== undefined && context !== null
      ? { latestContext: context }
      : {}),
  }
  return {
    ...state,
    runRoundPanes: {
      ...state.runRoundPanes,
      [roundId]: {
        ...roundPanes,
        [paneKey]: nextPane,
      },
    },
  }
}

function ensureSlotForEvent(
  state: RunViewState,
  params: {
    readonly laneId: string | null
    readonly roundId: string
    readonly slotKey: string
    readonly clock: SlotClock
    readonly timestamp: number
    readonly phase?: ViewerPhase
  },
): { readonly state: RunViewState; readonly slot: SlotState } {
  const slotId = makeSlotId(params.roundId, params.slotKey)
  const existing = state.slotsById[slotId]
  if (existing !== undefined) {
    return { state, slot: existing }
  }
  const phase: ViewerPhase = params.phase ?? "step"
  const groupKey = phaseGroupKey(phase, params.slotKey)
  const roundUpdate = ensureRound(
    state,
    params.roundId,
    params.laneId,
    params.timestamp,
  )
  const created: SlotState = {
    slotId,
    laneId: params.laneId,
    roundId: params.roundId,
    slotKey: params.slotKey,
    groupKey,
    phase,
    status: "running",
    assistant: null,
    selection: null,
    mode: null,
    sessionId: null,
    reportPath: null,
    clock: params.clock,
    lastClockAt: params.timestamp,
    context: null,
    peakContext: null,
    compactionCount: 0,
    reason: null,
    outcome: null,
    items: [],
    toolCount: 0,
  }
  let nextState: RunViewState = {
    ...state,
    ...roundUpdate,
    slotsById: { ...state.slotsById, [slotId]: created },
  }
  if (params.laneId !== null && isChainLaneId(nextState, params.laneId)) {
    nextState = updateChainContainer(nextState, params.laneId, (container) =>
      updateContainerClock(
        addSlotToContainer(container, params.roundId, groupKey, phase, slotId),
        params.clock,
        params.timestamp,
      ),
    )
  } else {
    nextState = addSlotToRunRound(
      nextState,
      params.roundId,
      params.laneId,
      groupKey,
      phase,
      slotId,
      params.clock,
      params.timestamp,
    )
  }
  return { state: nextState, slot: created }
}

type SlotClockEvent = {
  readonly laneId: string | null
  readonly roundId: string
  readonly slotKey: string
  readonly clock: SlotClock
  readonly timestamp: number
}

function applySlotEvent(
  state: RunViewState,
  event: SlotClockEvent,
  options: {
    readonly patch?: (slot: SlotState) => Partial<SlotState>
    readonly item?: (id: string) => SlotItem
    readonly containerContext?: ViewerContext | null
  },
): RunViewState {
  const ensured = ensureSlotForEvent(state, event)
  const item =
    options.item !== undefined
      ? options.item(`item-${ensured.state.nextItemSeq}`)
      : null
  const updatedSlot: SlotState = {
    ...ensured.slot,
    ...options.patch?.(ensured.slot),
    ...(item !== null ? { items: [...ensured.slot.items, item] } : {}),
    clock: event.clock,
    lastClockAt: event.timestamp,
  }
  const nextState: RunViewState = {
    ...ensured.state,
    ...(item !== null ? { nextItemSeq: ensured.state.nextItemSeq + 1 } : {}),
    slotsById: {
      ...ensured.state.slotsById,
      [updatedSlot.slotId]: updatedSlot,
    },
  }
  if (
    updatedSlot.laneId !== null &&
    isChainLaneId(nextState, updatedSlot.laneId)
  ) {
    return updateChainContainer(nextState, updatedSlot.laneId, (container) =>
      updateContainerClock(
        container,
        event.clock,
        event.timestamp,
        options.containerContext,
      ),
    )
  }
  return updateRunPaneClock(
    nextState,
    updatedSlot.roundId,
    updatedSlot.laneId,
    event.clock,
    event.timestamp,
    options.containerContext,
  )
}

export function isTerminalRunStatus(status: ViewerRunStatus): boolean {
  return (
    status === "finished" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "disconnected"
  )
}

function reconcileMaximizedPane(
  maximizedPane: MaximizedPane | null,
  waitingRulings: readonly ActiveRuling[],
): MaximizedPane | null {
  if (maximizedPane?.kind !== "ruling") return maximizedPane
  const stillVisible = waitingRulings.some(
    (entry) => entry.id === maximizedPane.rulingId && entry.rulingText !== null,
  )
  return stillVisible ? maximizedPane : null
}

function finalizeOpenSlots(
  slotsById: Readonly<Record<string, SlotState>>,
  runStatus: ViewerRunStatus,
): Readonly<Record<string, SlotState>> {
  const fallbackStatus: SlotRuntimeStatus =
    runStatus === "disconnected" ? "disconnected" : "interrupted"
  let changed = false
  const next: Record<string, SlotState> = {}
  for (const [slotId, slot] of Object.entries(slotsById)) {
    if (slot.status === "running") {
      changed = true
      next[slotId] = { ...slot, status: fallbackStatus }
    } else {
      next[slotId] = slot
    }
  }
  return changed ? next : slotsById
}

function applyViewerEvent(
  state: RunViewState,
  event: ViewerEvent,
): RunViewState {
  switch (event.type) {
    case "run-started":
      return {
        ...state,
        runId: event.runId,
        title: event.title,
        target: event.target,
        command: event.command,
        commandKind: event.commandKind,
        status: "running",
        startedAt: event.timestamp,
      }

    case "lane-updated": {
      const facts: LaneFacts = {
        label: event.label,
        assistant: event.assistant,
        model: event.model,
        effort: event.effort,
        worktreePath: event.worktreePath,
        status: event.status,
      }
      const existing = state.lanesById[event.laneId]
      const rawOrder =
        existing !== undefined
          ? state.laneOrder
          : [...state.laneOrder, event.laneId]

      if (event.roundId === null) {
        const updatedLane: LaneState =
          event.kind === "chain"
            ? {
                laneId: event.laneId,
                kind: "chain",
                index: event.index,
                label: event.label,
                assistant: event.assistant,
                model: event.model,
                effort: event.effort,
                worktreePath: event.worktreePath,
                status: event.status,
                container:
                  existing?.kind === "chain"
                    ? existing.container
                    : emptyContainer(),
              }
            : {
                laneId: event.laneId,
                kind: event.kind,
                index: event.index,
                facts,
              }
        const nextLanesById = {
          ...state.lanesById,
          [event.laneId]: updatedLane,
        }
        return {
          ...state,
          lanesById: nextLanesById,
          laneOrder: sortLaneOrder(nextLanesById, rawOrder),
        }
      }

      let nextLanesById = state.lanesById
      let nextLaneOrder = state.laneOrder
      if (
        existing === undefined ||
        existing.kind !== event.kind ||
        existing.index !== event.index
      ) {
        const registeredLane: LaneState =
          event.kind === "chain"
            ? existing?.kind === "chain"
              ? { ...existing, index: event.index }
              : {
                  laneId: event.laneId,
                  kind: "chain",
                  index: event.index,
                  label: event.laneId,
                  assistant: null,
                  model: null,
                  effort: null,
                  worktreePath: null,
                  status: "in-progress",
                  container: emptyContainer(),
                }
            : {
                laneId: event.laneId,
                kind: event.kind,
                index: event.index,
                facts:
                  existing !== undefined && existing.kind !== "chain"
                    ? existing.facts
                    : null,
              }
        nextLanesById = { ...state.lanesById, [event.laneId]: registeredLane }
        nextLaneOrder = sortLaneOrder(nextLanesById, rawOrder)
      }

      const existingRoundFacts =
        state.roundLaneFactsByRound[event.roundId] ?? {}
      return {
        ...state,
        lanesById: nextLanesById,
        laneOrder: nextLaneOrder,
        roundLaneFactsByRound: {
          ...state.roundLaneFactsByRound,
          [event.roundId]: {
            ...existingRoundFacts,
            [event.laneId]: facts,
          },
        },
      }
    }

    case "round-started": {
      const round: RoundViewState = {
        roundId: event.roundId,
        laneId: event.laneId,
        name: event.name,
        title: event.title,
        label: event.label,
        target: event.target,
        spanLabel: event.spanLabel,
        openingNote: event.openingNote,
        logPath: event.logPath,
        markdownPath: event.markdownPath,
        phases: event.phases,
        startedAt: event.timestamp,
      }
      const nextState: RunViewState = {
        ...state,
        roundsById: { ...state.roundsById, [event.roundId]: round },
        roundOrder: state.roundOrder.includes(event.roundId)
          ? state.roundOrder
          : [...state.roundOrder, event.roundId],
      }
      if (event.laneId !== null && isChainLaneId(nextState, event.laneId)) {
        return updateChainContainer(nextState, event.laneId, (container) =>
          addRoundToContainer(container, event.roundId),
        )
      }
      return {
        ...nextState,
        runRoundIds: nextState.runRoundIds.includes(event.roundId)
          ? nextState.runRoundIds
          : [...nextState.runRoundIds, event.roundId],
      }
    }

    case "slot-started": {
      const slotId = makeSlotId(event.roundId, event.slotKey)
      const groupKey = phaseGroupKey(
        event.phase,
        event.slotKey,
        event.phaseGroupKey,
      )
      const existing = state.slotsById[slotId]
      const roundUpdate = ensureRound(
        state,
        event.roundId,
        event.laneId,
        event.timestamp,
      )
      const itemSeq = state.nextItemSeq
      const resumedItems: readonly SlotItem[] =
        existing !== undefined && existing.items.length > 0
          ? [
              ...existing.items,
              {
                kind: "resumed",
                id: `item-${itemSeq}`,
                timestamp: event.timestamp,
              },
            ]
          : (existing?.items ?? [])
      const nextSlot: SlotState = {
        slotId,
        laneId: event.laneId,
        roundId: event.roundId,
        slotKey: event.slotKey,
        groupKey,
        phase: event.phase,
        status: "running",
        assistant: event.assistant ?? existing?.assistant ?? null,
        selection: event.selection ?? existing?.selection ?? null,
        mode: event.mode,
        sessionId: existing?.sessionId ?? null,
        reportPath: event.reportPath ?? existing?.reportPath ?? null,
        clock: event.clock,
        lastClockAt: event.timestamp,
        context: existing?.context ?? null,
        peakContext: existing?.peakContext ?? null,
        compactionCount: existing?.compactionCount ?? 0,
        reason: null,
        outcome: null,
        items: resumedItems,
        toolCount: existing?.toolCount ?? 0,
      }
      const reportPathToSlot =
        nextSlot.reportPath !== null
          ? {
              ...state.reportPathToSlot,
              [nextSlot.reportPath]: {
                laneId: nextSlot.laneId,
                roundId: nextSlot.roundId,
                groupKey,
                slotKey: nextSlot.slotKey,
                slotId,
              },
            }
          : state.reportPathToSlot
      const nextState: RunViewState = {
        ...state,
        ...roundUpdate,
        nextItemSeq:
          existing !== undefined && existing.items.length > 0
            ? itemSeq + 1
            : itemSeq,
        slotsById: { ...state.slotsById, [slotId]: nextSlot },
        reportPathToSlot,
      }
      if (event.laneId !== null && isChainLaneId(nextState, event.laneId)) {
        return updateChainContainer(nextState, event.laneId, (container) =>
          updateContainerClock(
            addSlotToContainer(
              container,
              event.roundId,
              groupKey,
              event.phase,
              slotId,
            ),
            event.clock,
            event.timestamp,
          ),
        )
      }
      return addSlotToRunRound(
        nextState,
        event.roundId,
        event.laneId,
        groupKey,
        event.phase,
        slotId,
        event.clock,
        event.timestamp,
      )
    }

    case "session":
      return applySlotEvent(state, event, {
        patch: () => ({ sessionId: event.sessionId }),
      })

    case "model":
      return applySlotEvent(state, event, {
        patch: (slot) => ({
          assistant: event.assistant,
          selection: {
            ...event.selection,
            tag: event.selection.tag ?? slot.selection?.tag ?? null,
          },
        }),
      })

    case "context":
      return applySlotEvent(state, event, {
        patch: (slot) => ({
          context: event.context,
          peakContext: fullerContext(slot.peakContext, event.context),
        }),
        containerContext: event.context,
      })

    case "tokens":
      return applySlotEvent(state, event, {})

    case "compaction":
      return applySlotEvent(state, event, {
        patch: () => ({ compactionCount: event.count }),
      })

    case "text":
      return applySlotEvent(state, event, {
        item: (id) => ({
          kind: "text",
          id,
          text: event.text,
          timestamp: event.timestamp,
          clock: event.clock,
        }),
      })

    case "tool":
      return applySlotEvent(state, event, {
        patch: (slot) => ({
          context: event.context ?? slot.context,
          peakContext:
            event.context !== null
              ? fullerContext(slot.peakContext, event.context)
              : slot.peakContext,
          toolCount: slot.toolCount + 1,
        }),
        item: (id) => ({
          kind: "tool",
          id,
          invocation: event.invocation,
          stepMs: event.stepMs,
          context: event.context,
          contextDelta: event.contextDelta,
          timestamp: event.timestamp,
          clock: event.clock,
        }),
        containerContext: event.context,
      })

    case "diagnostic":
      return applySlotEvent(state, event, {
        item: (id) => ({
          kind: "diagnostic",
          id,
          text: event.text,
          timestamp: event.timestamp,
          clock: event.clock,
        }),
      })

    case "report": {
      const itemId = `item-${state.nextItemSeq}`
      if (event.roundId !== null && event.slotKey !== null) {
        const slotId = makeSlotId(event.roundId, event.slotKey)
        const existing = state.slotsById[slotId]
        const ensured =
          existing !== undefined
            ? { state, slot: existing }
            : ensureSlotForEvent(state, {
                laneId: event.laneId,
                roundId: event.roundId,
                slotKey: event.slotKey,
                phase: phaseFromReportKind(event.kind),
                timestamp: event.timestamp,
                clock: {
                  slotMs: 0,
                  spanLabel: "report",
                  spanMs: 0,
                  runMs: 0,
                },
              })
        const updatedSlot: SlotState = {
          ...ensured.slot,
          status: existing === undefined ? "finished" : ensured.slot.status,
          items: [
            ...ensured.slot.items,
            {
              kind: "report",
              id: itemId,
              reportKind: event.kind,
              path: event.path,
              content: event.content,
              timestamp: event.timestamp,
            },
          ],
        }
        return {
          ...ensured.state,
          nextItemSeq: ensured.state.nextItemSeq + 1,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        }
      }
      return {
        ...state,
        nextItemSeq: state.nextItemSeq + 1,
        standaloneReports: [
          ...state.standaloneReports,
          {
            id: itemId,
            laneId: event.laneId,
            roundId: event.roundId,
            reportKind: event.kind,
            path: event.path,
            content: event.content,
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case "notice": {
      const itemId = `item-${state.nextItemSeq}`
      if (event.roundId !== null && event.slotKey !== null) {
        const slotId = makeSlotId(event.roundId, event.slotKey)
        const existing = state.slotsById[slotId]
        if (existing !== undefined) {
          const updatedSlot: SlotState = {
            ...existing,
            items: [
              ...existing.items,
              {
                kind: "notice",
                id: itemId,
                level: event.level,
                text: event.text,
                timestamp: event.timestamp,
              },
            ],
          }
          return {
            ...state,
            nextItemSeq: state.nextItemSeq + 1,
            slotsById: {
              ...state.slotsById,
              [slotId]: updatedSlot,
            },
          }
        }
      }
      const noticeItem: RunNoticeItem = {
        id: itemId,
        laneId: event.laneId,
        roundId: event.roundId,
        level: event.level,
        text: event.text,
        timestamp: event.timestamp,
      }
      if (event.laneId !== null && isChainLaneId(state, event.laneId)) {
        return updateChainContainer(
          { ...state, nextItemSeq: state.nextItemSeq + 1 },
          event.laneId,
          (container) => ({
            ...container,
            notices: [...container.notices, noticeItem],
          }),
        )
      }
      return {
        ...state,
        nextItemSeq: state.nextItemSeq + 1,
        runNotices: [...state.runNotices, noticeItem],
      }
    }

    case "ruling-requested": {
      const entry: ActiveRuling = {
        id: `${event.ruling.target}::${event.roundId}`,
        laneId: event.laneId,
        roundId: event.roundId,
        slotKey: event.slotKey,
        ruling: event.ruling,
        rulingText: event.rulingText,
        documentHidden: false,
        requestedAt: event.timestamp,
      }
      const nextWaiting = [
        ...state.waitingRulings.filter(
          (item) =>
            !(
              item.ruling.target === entry.ruling.target &&
              item.roundId === entry.roundId
            ),
        ),
        entry,
      ]
      let nextLanesById = state.lanesById
      if (event.laneId !== null) {
        const lane = state.lanesById[event.laneId]
        if (
          lane !== undefined &&
          lane.kind === "chain" &&
          (lane.status === "in-progress" || lane.status === "built")
        ) {
          nextLanesById = {
            ...state.lanesById,
            [event.laneId]: { ...lane, status: "awaiting-ruling" },
          }
        }
      }
      return {
        ...state,
        status: "awaiting-ruling",
        waitingRulings: nextWaiting,
        lanesById: nextLanesById,
        maximizedPane: reconcileMaximizedPane(state.maximizedPane, nextWaiting),
      }
    }

    case "ruling-answered": {
      const byRound = state.waitingRulings.filter(
        (item) =>
          !(
            item.ruling.target === event.target &&
            item.roundId === event.roundId
          ),
      )
      const nextWaiting =
        byRound.length < state.waitingRulings.length
          ? byRound
          : state.waitingRulings.filter(
              (item) => item.ruling.target !== event.target,
            )
      const nextStatus: ViewerRunStatus =
        nextWaiting.length === 0 && state.status === "awaiting-ruling"
          ? "running"
          : state.status
      let nextState: RunViewState = {
        ...state,
        status: nextStatus,
        waitingRulings: nextWaiting,
        maximizedPane: reconcileMaximizedPane(state.maximizedPane, nextWaiting),
      }
      if (event.laneId !== null) {
        const lane = nextState.lanesById[event.laneId]
        if (
          lane !== undefined &&
          lane.kind === "chain" &&
          lane.status === "awaiting-ruling" &&
          !nextWaiting.some((item) => item.laneId === event.laneId)
        ) {
          nextState = {
            ...nextState,
            lanesById: {
              ...nextState.lanesById,
              [event.laneId]: { ...lane, status: "in-progress" },
            },
          }
        }
      }
      if (event.summary !== null && event.summary.trim().length > 0) {
        const noticeItem: RunNoticeItem = {
          id: `item-${nextState.nextItemSeq}`,
          laneId: event.laneId,
          roundId: event.roundId,
          level: "info",
          text: `Ruling answered (${event.target}): ${event.summary}`,
          timestamp: event.timestamp,
        }
        nextState = { ...nextState, nextItemSeq: nextState.nextItemSeq + 1 }
        if (event.laneId !== null && isChainLaneId(nextState, event.laneId)) {
          nextState = updateChainContainer(
            nextState,
            event.laneId,
            (container) => ({
              ...container,
              notices: [...container.notices, noticeItem],
            }),
          )
        } else {
          nextState = {
            ...nextState,
            runNotices: [...nextState.runNotices, noticeItem],
          }
        }
      }
      return nextState
    }

    case "slot-finished":
      return applySlotEvent(state, event, {
        patch: () => ({
          status: event.status,
          reason: event.reason,
          outcome: event.outcome,
        }),
      })

    case "run-finished":
      return {
        ...state,
        status: event.status,
        endedAt: event.timestamp,
        exitCode: event.exitCode,
        elapsedMs: event.elapsedMs,
        waitingRulings: [],
        maximizedPane: reconcileMaximizedPane(state.maximizedPane, []),
        slotsById: finalizeOpenSlots(state.slotsById, event.status),
      }
  }
}

function resolveRoundGroup(
  groups: readonly PhaseGroup[],
  preferredGroupKey: string | null,
): PhaseGroup | undefined {
  if (groups.length === 0) return undefined
  if (preferredGroupKey !== null) {
    const preferred = groups.find(
      (group) => group.groupKey === preferredGroupKey,
    )
    if (preferred !== undefined) return preferred
  }
  return groups[groups.length - 1]
}

function selectChainPhase(
  state: RunViewState,
  laneId: string,
  roundId: string,
  groupKey: string,
): RunViewState {
  return updateChainContainer(state, laneId, (container) => {
    const latest = findLatestSelection(state, container)
    const isLatest =
      latest !== null &&
      latest.roundId === roundId &&
      latest.group.groupKey === groupKey
    return {
      ...container,
      selection: {
        roundId: isLatest ? null : roundId,
        preferredGroupKey: groupKey,
      },
    }
  })
}

function selectChainRound(
  state: RunViewState,
  laneId: string,
  roundId: string,
): RunViewState {
  return updateChainContainer(state, laneId, (container) => {
    const groups = container.phaseGroupsByRound[roundId] ?? []
    const targetGroup = resolveRoundGroup(
      groups,
      container.selection.preferredGroupKey,
    )
    if (targetGroup === undefined) return container
    const latest = findLatestSelection(state, container)
    const isLatest =
      latest !== null &&
      latest.roundId === roundId &&
      latest.group.groupKey === targetGroup.groupKey
    return {
      ...container,
      selection: {
        roundId: isLatest ? null : roundId,
        preferredGroupKey: container.selection.preferredGroupKey,
      },
    }
  })
}

function selectRunPhase(
  state: RunViewState,
  roundId: string,
  paneKey: string,
  groupKey: string,
): RunViewState {
  const groups = state.runRoundPanes[roundId]?.[paneKey]?.phaseGroups ?? []
  if (!groups.some((group) => group.groupKey === groupKey)) {
    return state
  }
  const nextPreferred: Readonly<Record<string, string>> = {
    ...state.runSelection.preferredGroupKeyByPane,
    [paneKey]: groupKey,
  }
  const latestRoundId = findLatestRunRound(state)
  const shouldFollow =
    latestRoundId === roundId &&
    !isAnyPaneShowingEarlierPhase(state, roundId, nextPreferred)
  return {
    ...state,
    runSelection: {
      roundId: shouldFollow ? null : roundId,
      preferredGroupKeyByPane: nextPreferred,
    },
  }
}

function selectRunRound(state: RunViewState, roundId: string): RunViewState {
  if (!hasRunRoundOutput(state, roundId)) return state
  const latestRoundId = findLatestRunRound(state)
  const shouldFollow =
    latestRoundId === roundId &&
    !isAnyPaneShowingEarlierPhase(
      state,
      roundId,
      state.runSelection.preferredGroupKeyByPane,
    )
  return {
    ...state,
    runSelection: {
      roundId: shouldFollow ? null : roundId,
      preferredGroupKeyByPane: state.runSelection.preferredGroupKeyByPane,
    },
  }
}

export function runViewReducer(
  state: RunViewState,
  action: RunViewAction,
): RunViewState {
  switch (action.type) {
    case "viewer-event": {
      if (
        action.eventIndex !== undefined &&
        action.eventIndex <= state.lastEventIndex
      ) {
        return state
      }
      const next = applyViewerEvent(state, action.event)
      return action.eventIndex !== undefined
        ? { ...next, lastEventIndex: action.eventIndex }
        : next
    }

    case "replay-complete": {
      const { run } = action
      const terminal = isTerminalRunStatus(run.status)
      return {
        ...state,
        replayed: true,
        streamError: null,
        title: state.title === state.runId ? run.title : state.title,
        target: state.target || run.target,
        command: state.command || run.command,
        commandKind: state.commandKind || run.commandKind,
        startedAt: state.startedAt ?? run.startedAt,
        status: terminal ? run.status : state.status,
        endedAt: terminal ? (run.endedAt ?? state.endedAt) : state.endedAt,
        waitingRulings: terminal ? [] : state.waitingRulings,
        maximizedPane: terminal
          ? reconcileMaximizedPane(state.maximizedPane, [])
          : state.maximizedPane,
        slotsById: terminal
          ? finalizeOpenSlots(state.slotsById, run.status)
          : state.slotsById,
      }
    }

    case "run-end": {
      const { run } = action
      return {
        ...state,
        replayed: true,
        status: run.status,
        endedAt: run.endedAt ?? state.endedAt,
        waitingRulings: [],
        maximizedPane: reconcileMaximizedPane(state.maximizedPane, []),
        slotsById: finalizeOpenSlots(state.slotsById, run.status),
      }
    }

    case "stream-error":
      return {
        ...state,
        streamError: action.message,
      }

    case "select-run-round":
      return selectRunRound(state, action.roundId)

    case "follow-latest-run":
      return {
        ...state,
        runSelection: { roundId: null, preferredGroupKeyByPane: {} },
        maximizedPane: null,
      }

    case "select-round": {
      if (
        action.containerKey !== CONVERGING_CONTAINER_KEY &&
        isChainLaneId(state, action.containerKey)
      ) {
        return selectChainRound(state, action.containerKey, action.roundId)
      }
      return selectRunRound(state, action.roundId)
    }

    case "select-phase": {
      if (
        action.containerKey !== CONVERGING_CONTAINER_KEY &&
        isChainLaneId(state, action.containerKey)
      ) {
        return selectChainPhase(
          state,
          action.containerKey,
          action.roundId,
          action.groupKey,
        )
      }
      return selectRunPhase(
        state,
        action.roundId,
        action.containerKey,
        action.groupKey,
      )
    }

    case "follow-latest": {
      if (
        action.containerKey !== CONVERGING_CONTAINER_KEY &&
        isChainLaneId(state, action.containerKey)
      ) {
        return updateChainContainer(
          state,
          action.containerKey,
          (container) => ({
            ...container,
            selection: { roundId: null, preferredGroupKey: null },
          }),
        )
      }
      return {
        ...state,
        runSelection: { roundId: null, preferredGroupKeyByPane: {} },
        maximizedPane: null,
      }
    }

    case "toggle-tools": {
      const current = state.showToolsBySlot[action.slotId] ?? false
      return {
        ...state,
        showToolsBySlot: {
          ...state.showToolsBySlot,
          [action.slotId]: !current,
        },
      }
    }

    case "set-auto-follow":
      return {
        ...state,
        autoFollowBySlot: {
          ...state.autoFollowBySlot,
          [action.slotId]: action.enabled,
        },
      }

    case "toggle-maximize-slot":
      return {
        ...state,
        maximizedPane:
          state.maximizedPane?.kind === "slot" &&
          state.maximizedPane.slotId === action.slotId
            ? null
            : { kind: "slot", slotId: action.slotId },
      }

    case "toggle-maximize-ruling": {
      if (
        state.maximizedPane?.kind === "ruling" &&
        state.maximizedPane.rulingId === action.rulingId
      ) {
        return { ...state, maximizedPane: null }
      }
      const target = state.waitingRulings.find(
        (entry) => entry.id === action.rulingId,
      )
      if (target === undefined || target.rulingText === null) return state
      return {
        ...state,
        waitingRulings: target.documentHidden
          ? state.waitingRulings.map((entry) =>
              entry.id === action.rulingId
                ? { ...entry, documentHidden: false }
                : entry,
            )
          : state.waitingRulings,
        maximizedPane: { kind: "ruling", rulingId: action.rulingId },
      }
    }

    case "toggle-ruling-document": {
      const target = state.waitingRulings.find(
        (entry) => entry.id === action.rulingId,
      )
      if (target === undefined || target.rulingText === null) return state
      const nextHidden = !target.documentHidden
      return {
        ...state,
        waitingRulings: state.waitingRulings.map((entry) =>
          entry.id === action.rulingId
            ? { ...entry, documentHidden: nextHidden }
            : entry,
        ),
        maximizedPane:
          nextHidden &&
          state.maximizedPane?.kind === "ruling" &&
          state.maximizedPane.rulingId === action.rulingId
            ? null
            : state.maximizedPane,
      }
    }

    case "clear-maximize":
      return state.maximizedPane === null
        ? state
        : { ...state, maximizedPane: null }

    case "focus-slot": {
      const { locator } = action
      const next =
        locator.laneId !== null && isChainLaneId(state, locator.laneId)
          ? selectChainPhase(
              state,
              locator.laneId,
              locator.roundId,
              locator.groupKey,
            )
          : selectRunPhase(
              state,
              locator.roundId,
              paneKeyForLaneId(locator.laneId),
              locator.groupKey,
            )
      return {
        ...next,
        focusedSlotId: locator.slotId,
        maximizedPane:
          next.maximizedPane?.kind === "slot" &&
          next.maximizedPane.slotId === locator.slotId
            ? next.maximizedPane
            : null,
      }
    }
  }
}

/** Run rounds that have at least one phase group across their panes, in start order. */
export function getVisibleRunRoundIds(state: RunViewState): readonly string[] {
  return state.runRoundIds.filter((roundId) =>
    hasRunRoundOutput(state, roundId),
  )
}

/** Resolve the run's shown round and held state across workspace and maximised views. */
export function resolveRunView(state: RunViewState): ResolvedRunView {
  const latestRoundId = findLatestRunRound(state)
  const selectedRoundId =
    state.runSelection.roundId !== null &&
    hasRunRoundOutput(state, state.runSelection.roundId)
      ? state.runSelection.roundId
      : latestRoundId

  const maximizedSlot =
    state.maximizedPane?.kind === "slot"
      ? state.slotsById[state.maximizedPane.slotId]
      : undefined
  const maximizedRunSlot =
    maximizedSlot !== undefined && !isChainLaneId(state, maximizedSlot.laneId)
      ? maximizedSlot
      : undefined

  const shownRoundId =
    maximizedRunSlot !== undefined ? maximizedRunSlot.roundId : selectedRoundId

  let isHeld = false
  if (latestRoundId !== null) {
    if (maximizedRunSlot !== undefined) {
      if (maximizedRunSlot.roundId !== latestRoundId) {
        isHeld = true
      } else {
        const paneKey = paneKeyForLaneId(maximizedRunSlot.laneId)
        const groups =
          state.runRoundPanes[latestRoundId]?.[paneKey]?.phaseGroups ?? []
        const latestGroup = findLatestPhaseGroup(state, groups)
        isHeld =
          latestGroup !== null &&
          maximizedRunSlot.groupKey !== latestGroup.groupKey
      }
    } else if (selectedRoundId !== null) {
      isHeld =
        selectedRoundId !== latestRoundId ||
        isAnyPaneShowingEarlierPhase(
          state,
          selectedRoundId,
          state.runSelection.preferredGroupKeyByPane,
        )
    }
  }

  return {
    selectedRoundId,
    shownRoundId,
    latestRoundId,
    isHeld,
  }
}

/** Resolve which phase group a run pane (auditor, default or converging) shows in `roundId`. */
export function resolveVisibleRunPane(
  state: RunViewState,
  roundId: string,
  laneId: string | null,
): VisibleRunPaneSelection | null {
  const paneKey = paneKeyForLaneId(laneId)
  const groups = state.runRoundPanes[roundId]?.[paneKey]?.phaseGroups ?? []
  if (groups.length === 0) return null
  const latestGroup = findLatestPhaseGroup(state, groups)
  if (latestGroup === null) return null
  const preferred = state.runSelection.preferredGroupKeyByPane[paneKey] ?? null
  const group = resolvePaneGroup(state, groups, preferred) ?? latestGroup
  return {
    roundId,
    group,
    latestGroup,
    isShowingEarlierPhase: group.groupKey !== latestGroup.groupKey,
  }
}

/**
 * Resolve a lane's display identity for `roundId`: reads round-level lane facts
 * first, falling back to run-wide lane facts and finally to the bare lane ID.
 */
export function resolveLaneIdentityForRound(
  state: RunViewState,
  laneId: string,
  roundId: string | null,
): ResolvedLaneIdentity {
  const roundFacts =
    roundId !== null
      ? state.roundLaneFactsByRound[roundId]?.[laneId]
      : undefined
  if (roundFacts !== undefined) {
    return {
      label: roundFacts.label,
      assistant: roundFacts.assistant,
      model: roundFacts.model,
      effort: roundFacts.effort,
      worktreePath: roundFacts.worktreePath,
    }
  }
  const lane = state.lanesById[laneId]
  if (lane !== undefined) {
    if (lane.kind === "chain") {
      return {
        label: lane.label,
        assistant: lane.assistant,
        model: lane.model,
        effort: lane.effort,
        worktreePath: lane.worktreePath,
      }
    }
    if (lane.facts !== null) {
      return {
        label: lane.facts.label,
        assistant: lane.facts.assistant,
        model: lane.facts.model,
        effort: lane.facts.effort,
        worktreePath: lane.facts.worktreePath,
      }
    }
  }
  return {
    label: laneId,
    assistant: null,
    model: null,
    effort: null,
    worktreePath: null,
  }
}

/**
 * Resolve the lane chip label for a waiting ruling: reads the waiting round's
 * lane facts first, falling back to the lane's run-wide facts (including chains).
 * Converging waits (`laneId === null`) carry no chip.
 */
export function resolveRulingLaneLabel(
  state: RunViewState,
  entry: ActiveRuling,
): string | undefined {
  if (entry.laneId === null) return undefined
  const roundFacts = state.roundLaneFactsByRound[entry.roundId]?.[entry.laneId]
  if (roundFacts !== undefined) return roundFacts.label
  const lane = state.lanesById[entry.laneId]
  if (lane === undefined) return undefined
  if (lane.kind === "chain") return lane.label
  return lane.facts?.label
}

function findLatestSelection(
  state: RunViewState,
  container: ContainerState,
): { readonly roundId: string; readonly group: PhaseGroup } | null {
  for (let i = container.roundIds.length - 1; i >= 0; i -= 1) {
    const roundId = container.roundIds[i]
    const groups = container.phaseGroupsByRound[roundId] ?? []
    for (let j = groups.length - 1; j >= 0; j -= 1) {
      const group = groups[j]
      if (
        group.slotIds.some((id) => state.slotsById[id]?.status === "running")
      ) {
        return { roundId, group }
      }
    }
  }
  for (let i = container.roundIds.length - 1; i >= 0; i -= 1) {
    const roundId = container.roundIds[i]
    const groups = container.phaseGroupsByRound[roundId] ?? []
    if (groups.length > 0) {
      return { roundId, group: groups[groups.length - 1] }
    }
  }
  return null
}

/** Resolve which round and phase group a chain lane container currently displays. */
export function resolveVisibleSelection(
  state: RunViewState,
  container: ContainerState,
): VisiblePhaseSelection | null {
  const latest = findLatestSelection(state, container)
  const { roundId, preferredGroupKey } = container.selection
  if (roundId !== null) {
    const groups = container.phaseGroupsByRound[roundId] ?? []
    const matched = resolveRoundGroup(groups, preferredGroupKey)
    if (matched !== undefined) {
      const hasNewer =
        latest !== null &&
        (latest.roundId !== roundId ||
          latest.group.groupKey !== matched.groupKey)
      return {
        roundId,
        group: matched,
        isPinned: true,
        hasNewer,
      }
    }
  }
  if (latest === null) return null
  return {
    roundId: latest.roundId,
    group: latest.group,
    isPinned: false,
    hasNewer: false,
  }
}

/** Whether any waiting ruling currently has an expanded ruling document. */
export function hasExpandedRulingDocument(state: RunViewState): boolean {
  return state.waitingRulings.some(
    (entry) => entry.rulingText !== null && !entry.documentHidden,
  )
}

/** Whether any waiting ruling targets a round of the run. */
export function hasWaitingRulingInRound(
  state: RunViewState,
  roundId: string,
): boolean {
  return state.waitingRulings.some(
    (item) => item.roundId === roundId && !isChainLaneId(state, item.laneId),
  )
}

/** Whether a waiting ruling targets `roundId` inside `chainLaneId`. */
export function hasChainWaitingRulingInRound(
  state: RunViewState,
  chainLaneId: string,
  roundId: string,
): boolean {
  return state.waitingRulings.some(
    (item) => item.laneId === chainLaneId && item.roundId === roundId,
  )
}

/** Whether a waiting ruling specifically marks `laneId` (or converging `null`) in `roundId`. */
export function isWaitingRulingOnPane(
  state: RunViewState,
  roundId: string,
  laneId: string | null,
): boolean {
  return state.waitingRulings.some(
    (item) => item.roundId === roundId && item.laneId === laneId,
  )
}

/** Whether a waiting ruling currently pauses the clock for `laneId`. */
export function isRulingPausedForLane(
  state: RunViewState,
  laneId: string | null,
): boolean {
  return state.waitingRulings.some(
    (item) => item.laneId === null || item.laneId === laneId,
  )
}

/** Whether a waiting ruling directly targets `slot`. */
export function isWaitingRulingOnSlot(
  state: RunViewState,
  slot: SlotState,
): boolean {
  return state.waitingRulings.some(
    (item) =>
      item.roundId === slot.roundId &&
      item.laneId === slot.laneId &&
      item.slotKey !== null &&
      item.slotKey === slot.slotKey,
  )
}

/** Live slot elapsed reading (adds wall time only while running and unpaused). */
export function computeSlotElapsedMs(
  state: RunViewState,
  slot: SlotState,
  now: number,
): number {
  if (
    slot.status !== "running" ||
    isTerminalRunStatus(state.status) ||
    isRulingPausedForLane(state, slot.laneId)
  ) {
    return slot.clock.slotMs
  }
  return slot.clock.slotMs + Math.max(0, now - slot.lastClockAt)
}

/**
 * Live clock reading for a run pane in `roundId`: reads that round's pane clock
 * and adds live time only while that round has a running slot in that pane, the
 * run is live and no ruling pauses it.
 */
export function computeRunPaneClockMs(
  state: RunViewState,
  roundId: string,
  laneId: string | null,
  now: number,
): number | null {
  const pane = state.runRoundPanes[roundId]?.[paneKeyForLaneId(laneId)]
  if (pane === undefined || pane.lastClock === null) return null
  const paneHasRunning = pane.phaseGroups.some((group) =>
    group.slotIds.some((id) => state.slotsById[id]?.status === "running"),
  )
  if (
    !paneHasRunning ||
    isTerminalRunStatus(state.status) ||
    isRulingPausedForLane(state, laneId)
  ) {
    return pane.lastClock.runMs
  }
  return pane.lastClock.runMs + Math.max(0, now - pane.lastClock.atTimestamp)
}

/** Live chain-lane clock reading from the chain container's newest slot event. */
export function computeLaneClockMs(
  state: RunViewState,
  container: ContainerState,
  laneId: string | null,
  now: number,
): number | null {
  const { lastClock } = container
  if (lastClock === null) return null
  const containerHasRunning = container.roundIds.some((roundId) =>
    (container.phaseGroupsByRound[roundId] ?? []).some((group) =>
      group.slotIds.some((id) => state.slotsById[id]?.status === "running"),
    ),
  )
  if (
    !containerHasRunning ||
    isTerminalRunStatus(state.status) ||
    isRulingPausedForLane(state, laneId)
  ) {
    return lastClock.runMs
  }
  return lastClock.runMs + Math.max(0, now - lastClock.atTimestamp)
}

/** Current active phase label for a chain container header. */
export function computeActivePhaseLabel(
  state: RunViewState,
  container: ContainerState,
): string | null {
  const latest = findLatestSelection(state, container)
  if (latest === null) return null
  return phaseGroupLabel(latest.group, state.slotsById)
}
