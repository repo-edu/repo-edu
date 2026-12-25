import type {
  RoundPlannedPhase,
  SlotClock,
  ViewerAssistant,
  ViewerContext,
  ViewerEvent,
  ViewerLaneKind,
  ViewerLaneStatus,
  ViewerModelSelection,
  ViewerNoticeLevel,
  ViewerPhase,
  ViewerReportKind,
  ViewerRunEntry,
  ViewerRunStatus,
  ViewerSlotStatus,
  ViewerWatchGrade,
  WaitingRuling,
} from "@repo-edu/audit-round/viewer-protocol"
import type { ViewerEarlierRunStatus } from "../api-protocol.js"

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
      readonly grade: ViewerWatchGrade | null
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
  readonly sourceRunId: string
  readonly laneId: string | null
  readonly roundId: string
  readonly slotKey: string
  readonly auditor: number | null
  readonly phase: ViewerPhase
  readonly status: SlotRuntimeStatus
  readonly assistant: ViewerAssistant | null
  readonly selection: ViewerModelSelection | null
  readonly mode: "fresh" | "resumed" | null
  readonly sessionId: string | null
  readonly reportPath: string | null
  readonly watchGrade: ViewerWatchGrade | null
  readonly clock: SlotClock
  readonly lastClockAt: number
  readonly context: ViewerContext | null
  readonly peakContext: ViewerContext | null
  readonly compactionCount: number
  readonly reason: string | null
  readonly outcome: string | null
  readonly items: readonly SlotItem[]
  readonly toolCount: number
  /** Monotonic creation sequence defining item order inside a phase row. */
  readonly startedSeq: number
  /** Latest start/resume sequence defining "started last" ordering. */
  readonly lastStartedSeq: number
}

/** One finished audit kept from before a restart (`slot-kept`), keyed by round and slot key. */
export type KeptSlotState = {
  readonly slotId: string
  readonly laneId: string | null
  readonly roundId: string
  readonly slotKey: string
  readonly phase: "audit"
  readonly auditor: number | null
  readonly assistant: ViewerAssistant
  readonly selection: ViewerModelSelection
  readonly reportPath: string
  readonly outcome: string | null
}

export type RoundViewState = {
  readonly roundId: string
  readonly sourceRunId: string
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
  readonly stopAfter: boolean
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
  readonly grade: ViewerWatchGrade | null
  readonly timestamp: number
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

export type ChainLaneState = {
  readonly laneId: string
  readonly kind: "chain"
  readonly index: number
  readonly label: string
  readonly assistant: ViewerAssistant | null
  readonly model: string | null
  readonly effort: string | null
  readonly worktreePath: string | null
  readonly status: ViewerLaneStatus | null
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

export type SlotLocator = {
  readonly laneId: string | null
  readonly roundId: string
  readonly slotKey: string
  readonly slotId: string
}

export type ReportLinkTarget =
  | {
      readonly kind: "slot"
      readonly slotId: string
      readonly slotKey: string
    }
  | {
      readonly kind: "kept"
      readonly slotId: string
      readonly slotKey: string
    }

export type SelectedItem =
  | { readonly kind: "slot"; readonly slotId: string }
  | { readonly kind: "kept"; readonly slotId: string }

export type RunSelection =
  | { readonly mode: "follow"; readonly slotId: string | null }
  | { readonly mode: "held"; readonly item: SelectedItem }

export type StopRequestState =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "error"; readonly message: string }

export type StopAfterControl =
  | {
      readonly kind: "stopping"
      readonly roundLabel: string | null
    }
  | {
      readonly kind: "available"
      readonly sending: boolean
      readonly error: string | null
    }

export type RunViewState = {
  readonly runId: string
  readonly title: string
  readonly target: string
  readonly command: string
  readonly commandKind: string
  readonly status: ViewerRunStatus
  readonly stopRequested: boolean
  readonly stopRequest: StopRequestState
  readonly startedAt: number | null
  readonly endedAt: number | null
  readonly exitCode: number | null
  readonly elapsedMs: number | null
  readonly replayed: boolean
  readonly streamError: string | null
  readonly lastEventIndex: number
  readonly nextItemSeq: number
  readonly nextSlotSeq: number
  readonly roundsById: Readonly<Record<string, RoundViewState>>
  readonly roundOrder: readonly string[]
  readonly roundLaneFactsByRound: Readonly<
    Record<string, Readonly<Record<string, LaneFacts>>>
  >
  readonly lanesById: Readonly<Record<string, LaneState>>
  readonly laneOrder: readonly string[]
  readonly slotsById: Readonly<Record<string, SlotState>>
  readonly slotOrder: readonly string[]
  readonly slotIdsByRound: Readonly<Record<string, readonly string[]>>
  readonly keptSlotsById: Readonly<Record<string, KeptSlotState>>
  readonly keptSlotIdsByRound: Readonly<Record<string, readonly string[]>>
  readonly earlierRunStatusById: Readonly<
    Record<string, ViewerEarlierRunStatus>
  >
  readonly reportPathToSlot: Readonly<Record<string, SlotLocator>>
  readonly waitingRulings: readonly ActiveRuling[]
  readonly runNotices: readonly RunNoticeItem[]
  readonly standaloneReports: readonly StandaloneReportItem[]
  readonly selection: RunSelection
  readonly showToolsBySlot: Readonly<Record<string, boolean>>
  readonly autoFollowBySlot: Readonly<Record<string, boolean>>
}

export type RunViewAction =
  | {
      readonly type: "viewer-event"
      readonly event: ViewerEvent
      readonly eventIndex?: number
    }
  | {
      readonly type: "earlier-run-end"
      readonly runId: string
      readonly status: ViewerEarlierRunStatus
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
      readonly type: "stop-request-started"
    }
  | {
      readonly type: "stop-request-sent"
    }
  | {
      readonly type: "stop-request-failed"
      readonly message: string
    }
  | {
      readonly type: "select-item"
      readonly item: SelectedItem
    }
  | {
      readonly type: "select-round"
      readonly roundId: string
    }
  | {
      readonly type: "select-audit-lane"
      readonly roundId: string
      readonly auditor: number | null
    }
  | {
      readonly type: "select-coder"
      readonly chainLaneId: string | null
    }
  | {
      readonly type: "follow-latest"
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
      readonly type: "toggle-ruling-document"
      readonly rulingId: string
    }

export function isChainLane(lane: LaneState): lane is ChainLaneState {
  return lane.kind === "chain"
}

/** Prefix an earlier run's round ID with its run ID so repeated per-call IDs never collide. */
export function qualifyEarlierRoundId(runId: string, roundId: string): string {
  return `${runId}::${roundId}`
}

function roundIdForEvent(
  state: RunViewState,
  eventRunId: string,
  roundId: string,
): string {
  return eventRunId === state.runId
    ? roundId
    : qualifyEarlierRoundId(eventRunId, roundId)
}

export function makeSlotId(roundId: string, slotKey: string): string {
  return `${roundId}::${slotKey}`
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
    stopRequested: false,
    stopRequest: { kind: "idle" },
    startedAt: summary?.startedAt ?? null,
    endedAt: summary?.endedAt ?? null,
    exitCode: null,
    elapsedMs: null,
    replayed: false,
    streamError: null,
    lastEventIndex: -1,
    nextItemSeq: 1,
    nextSlotSeq: 1,
    roundsById: {},
    roundOrder: [],
    roundLaneFactsByRound: {},
    lanesById: {},
    laneOrder: [],
    slotsById: {},
    slotOrder: [],
    slotIdsByRound: {},
    keptSlotsById: {},
    keptSlotIdsByRound: {},
    earlierRunStatusById: {},
    reportPathToSlot: {},
    waitingRulings: [],
    runNotices: [],
    standaloneReports: [],
    selection: { mode: "follow", slotId: null },
    showToolsBySlot: {},
    autoFollowBySlot: {},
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

export function isChainLaneId(
  state: RunViewState,
  laneId: string | null,
): boolean {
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

function inferredChainLabel(laneId: string): string {
  const match = /^chain-(\d+)$/.exec(laneId)
  return match !== null ? `Coder ${match[1]}` : laneId
}

function ensureLane(
  state: RunViewState,
  laneId: string,
): {
  readonly lanesById: Readonly<Record<string, LaneState>>
  readonly laneOrder: readonly string[]
} {
  if (state.lanesById[laneId] !== undefined) {
    return { lanesById: state.lanesById, laneOrder: state.laneOrder }
  }
  const kind = inferredLaneKind(laneId)
  const created: LaneState =
    kind === "chain"
      ? {
          laneId,
          kind: "chain",
          index: inferredLaneIndex(laneId, state.laneOrder.length + 1),
          label: inferredChainLabel(laneId),
          assistant: null,
          model: null,
          effort: null,
          worktreePath: null,
          status: null,
        }
      : {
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
  sourceRunId: string,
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
    sourceRunId,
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
    stopAfter: false,
    startedAt: timestamp,
  }
  return {
    roundsById: { ...state.roundsById, [roundId]: synthetic },
    roundOrder: [...state.roundOrder, roundId],
  }
}

/**
 * Live slots in `roundId`, in initial start order.
 */
export function getRoundSlots(
  state: RunViewState,
  roundId: string,
): readonly SlotState[] {
  const ids = state.slotIdsByRound[roundId]
  if (ids === undefined || ids.length === 0) return []
  const result: SlotState[] = []
  for (const id of ids) {
    const slot = state.slotsById[id]
    if (slot !== undefined) result.push(slot)
  }
  return result
}

/**
 * Visible kept audits in `roundId`: a kept audit shows once its own lane
 * (`slot.auditor === kept.auditor`) has at least one live slot in `roundId`
 * and no live slot shares its `slotId`.
 */
export function getVisibleKeptSlotsForRound(
  state: RunViewState,
  roundId: string,
): readonly KeptSlotState[] {
  const keptIds = state.keptSlotIdsByRound[roundId]
  if (keptIds === undefined || keptIds.length === 0) return []
  const roundSlots = getRoundSlots(state, roundId)
  if (roundSlots.length === 0) return []
  const activeAuditors = new Set<number | null>()
  for (const slot of roundSlots) {
    activeAuditors.add(slot.auditor)
  }
  const result: KeptSlotState[] = []
  for (const id of keptIds) {
    const kept = state.keptSlotsById[id]
    if (
      kept !== undefined &&
      state.slotsById[kept.slotId] === undefined &&
      activeAuditors.has(kept.auditor)
    ) {
      result.push(kept)
    }
  }
  return result
}

/** Visible kept audits for one audit lane (`auditor: 1..n` or `null`) in `roundId`. */
export function getVisibleKeptSlotsForLane(
  state: RunViewState,
  roundId: string,
  auditor: number | null,
): readonly KeptSlotState[] {
  return getVisibleKeptSlotsForRound(state, roundId).filter(
    (kept) => kept.auditor === auditor,
  )
}

/** Whether a kept audit is currently visible in its round. */
function isKeptSlotVisible(state: RunViewState, kept: KeptSlotState): boolean {
  return getVisibleKeptSlotsForRound(state, kept.roundId).some(
    (entry) => entry.slotId === kept.slotId,
  )
}

/** Resolve a kept audit item to its loaded earlier audit slot by report path, or `null` when absent. */
export function resolveKeptAuditLinkedSlot(
  state: RunViewState,
  kept: KeptSlotState,
): SlotState | null {
  const locator = state.reportPathToSlot[kept.reportPath]
  if (locator === undefined) return null
  return state.slotsById[locator.slotId] ?? null
}

/** Find the live or latest slot for **Follow latest** and initial `replay-complete`. */
export function findFollowLatestSlotId(state: RunViewState): string | null {
  let latestCurrentRunning: SlotState | null = null
  let latestAnyRunning: SlotState | null = null
  let latestCurrent: SlotState | null = null
  let latestAny: SlotState | null = null

  for (const slotId of state.slotOrder) {
    const slot = state.slotsById[slotId]
    if (slot === undefined) continue
    const isCurrent = slot.sourceRunId === state.runId
    if (latestAny === null || slot.lastStartedSeq > latestAny.lastStartedSeq) {
      latestAny = slot
    }
    if (
      isCurrent &&
      (latestCurrent === null ||
        slot.lastStartedSeq > latestCurrent.lastStartedSeq)
    ) {
      latestCurrent = slot
    }
    if (slot.status === "running") {
      if (
        latestAnyRunning === null ||
        slot.lastStartedSeq > latestAnyRunning.lastStartedSeq
      ) {
        latestAnyRunning = slot
      }
      if (
        isCurrent &&
        (latestCurrentRunning === null ||
          slot.lastStartedSeq > latestCurrentRunning.lastStartedSeq)
      ) {
        latestCurrentRunning = slot
      }
    }
  }

  return (
    latestCurrentRunning?.slotId ??
    latestAnyRunning?.slotId ??
    latestCurrent?.slotId ??
    latestAny?.slotId ??
    null
  )
}

/**
 * Update a `follow` selection when `slotId` starts or resumes:
 * stay on the currently followed phase while it is still running; otherwise
 * take the newly started phase.
 */
function followOnSlotStarted(
  state: RunViewState,
  slotId: string,
): RunSelection {
  if (state.selection.mode === "held") return state.selection
  if (state.selection.slotId === null) {
    return { mode: "follow", slotId }
  }
  const current = state.slotsById[state.selection.slotId]
  if (current === undefined || current.status !== "running") {
    return { mode: "follow", slotId }
  }
  return state.selection
}

/**
 * Update a `follow` selection when `endedSlotId` ends:
 * if another slot is still running in the same lane (`roundId` + `auditor`),
 * the one that started last takes the pane; otherwise stay on the ended phase
 * until the next phase starts.
 */
function followOnSlotEnded(
  state: RunViewState,
  endedSlotId: string,
): RunSelection {
  if (state.selection.mode === "held") return state.selection
  if (state.selection.slotId !== endedSlotId) return state.selection
  const ended = state.slotsById[endedSlotId]
  if (ended === undefined || ended.status === "running") {
    return state.selection
  }
  let sameLaneLatest: SlotState | null = null
  for (const id of state.slotIdsByRound[ended.roundId] ?? []) {
    if (id === endedSlotId) continue
    const candidate = state.slotsById[id]
    if (
      candidate === undefined ||
      candidate.status !== "running" ||
      candidate.auditor !== ended.auditor
    ) {
      continue
    }
    if (
      sameLaneLatest === null ||
      candidate.lastStartedSeq > sameLaneLatest.lastStartedSeq
    ) {
      sameLaneLatest = candidate
    }
  }
  if (sameLaneLatest !== null) {
    return { mode: "follow", slotId: sameLaneLatest.slotId }
  }
  return state.selection
}

/** Resolve the single currently shown item (`slot` or `kept`), or `null` when empty. */
export function resolveShownItem(state: RunViewState): SelectedItem | null {
  if (state.selection.mode === "held") {
    const { item } = state.selection
    if (item.kind === "slot") {
      if (state.slotsById[item.slotId] !== undefined) return item
    } else {
      const kept = state.keptSlotsById[item.slotId]
      if (kept !== undefined && isKeptSlotVisible(state, kept)) return item
    }
    const fallback = findFollowLatestSlotId(state)
    return fallback !== null ? { kind: "slot", slotId: fallback } : null
  }
  if (
    state.selection.slotId !== null &&
    state.slotsById[state.selection.slotId] !== undefined
  ) {
    return { kind: "slot", slotId: state.selection.slotId }
  }
  const fallback = findFollowLatestSlotId(state)
  return fallback !== null ? { kind: "slot", slotId: fallback } : null
}

function ensureSlotForEvent(
  state: RunViewState,
  params: {
    readonly sourceRunId: string
    readonly laneId: string | null
    readonly roundId: string
    readonly slotKey: string
    readonly clock: SlotClock
    readonly timestamp: number
    readonly phase?: ViewerPhase
    readonly auditor?: number | null
  },
): { readonly state: RunViewState; readonly slot: SlotState } {
  const slotId = makeSlotId(params.roundId, params.slotKey)
  const existing = state.slotsById[slotId]
  if (existing !== undefined) {
    return { state, slot: existing }
  }
  const phase: ViewerPhase = params.phase ?? "step"
  const laneUpdate =
    params.laneId !== null
      ? ensureLane(state, params.laneId)
      : { lanesById: state.lanesById, laneOrder: state.laneOrder }
  const roundUpdate = ensureRound(
    state,
    params.roundId,
    params.sourceRunId,
    params.laneId,
    params.timestamp,
  )
  const seq = state.nextSlotSeq
  const created: SlotState = {
    slotId,
    sourceRunId: params.sourceRunId,
    laneId: params.laneId,
    roundId: params.roundId,
    slotKey: params.slotKey,
    auditor: params.auditor ?? null,
    phase,
    status: "running",
    assistant: null,
    selection: null,
    mode: null,
    sessionId: null,
    reportPath: null,
    watchGrade: null,
    clock: params.clock,
    lastClockAt: params.timestamp,
    context: null,
    peakContext: null,
    compactionCount: 0,
    reason: null,
    outcome: null,
    items: [],
    toolCount: 0,
    startedSeq: seq,
    lastStartedSeq: seq,
  }
  const roundSlotIds = state.slotIdsByRound[params.roundId] ?? []
  const nextState: RunViewState = {
    ...state,
    ...laneUpdate,
    ...roundUpdate,
    nextSlotSeq: seq + 1,
    slotsById: { ...state.slotsById, [slotId]: created },
    slotOrder: [...state.slotOrder, slotId],
    slotIdsByRound: {
      ...state.slotIdsByRound,
      [params.roundId]: [...roundSlotIds, slotId],
    },
  }
  return {
    state: {
      ...nextState,
      selection: followOnSlotStarted(nextState, slotId),
    },
    slot: created,
  }
}

type SlotClockEvent = {
  readonly runId: string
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
  },
): RunViewState {
  const qualifiedRoundId = roundIdForEvent(state, event.runId, event.roundId)
  const ensured = ensureSlotForEvent(state, {
    sourceRunId: event.runId,
    laneId: event.laneId,
    roundId: qualifiedRoundId,
    slotKey: event.slotKey,
    clock: event.clock,
    timestamp: event.timestamp,
  })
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
  return {
    ...ensured.state,
    ...(item !== null ? { nextItemSeq: ensured.state.nextItemSeq + 1 } : {}),
    slotsById: {
      ...ensured.state.slotsById,
      [updatedSlot.slotId]: updatedSlot,
    },
  }
}

export function isTerminalRunStatus(status: ViewerRunStatus): boolean {
  return (
    status === "finished" ||
    status === "red-watch" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "disconnected"
  )
}

function finalizeOpenSlots(
  slotsById: Readonly<Record<string, SlotState>>,
  runStatus: ViewerRunStatus,
  onlyRunId?: string,
): Readonly<Record<string, SlotState>> {
  const fallbackStatus: SlotRuntimeStatus =
    runStatus === "disconnected" ? "disconnected" : "interrupted"
  let changed = false
  const next: Record<string, SlotState> = {}
  for (const [slotId, slot] of Object.entries(slotsById)) {
    if (
      slot.status === "running" &&
      (onlyRunId === undefined || slot.sourceRunId === onlyRunId)
    ) {
      changed = true
      next[slotId] = { ...slot, status: fallbackStatus }
    } else {
      next[slotId] = slot
    }
  }
  return changed ? next : slotsById
}

type ContainerCandidate = {
  readonly item: SelectedItem
  readonly phase: ViewerPhase
  readonly auditor: number | null
  readonly tag: string | null
  readonly orderKey: number
}

function describeSelectedItem(
  state: RunViewState,
  item: SelectedItem | null,
): {
  readonly phase: ViewerPhase
  readonly auditor: number | null
  readonly tag: string | null
} | null {
  if (item === null) return null
  if (item.kind === "slot") {
    const slot = state.slotsById[item.slotId]
    if (slot === undefined) return null
    return {
      phase: slot.phase,
      auditor: slot.auditor,
      tag: slot.selection?.tag ?? null,
    }
  }
  const kept = state.keptSlotsById[item.slotId]
  if (kept === undefined) return null
  return {
    phase: kept.phase,
    auditor: kept.auditor,
    tag: kept.selection.tag,
  }
}

function buildRoundCandidates(
  state: RunViewState,
  roundId: string,
  auditorFilter?: { readonly auditor: number | null },
): readonly ContainerCandidate[] {
  const candidates: ContainerCandidate[] = []
  const keptSlots =
    auditorFilter === undefined
      ? getVisibleKeptSlotsForRound(state, roundId)
      : getVisibleKeptSlotsForLane(state, roundId, auditorFilter.auditor)
  for (let i = 0; i < keptSlots.length; i += 1) {
    const kept = keptSlots[i]
    candidates.push({
      item: { kind: "kept", slotId: kept.slotId },
      phase: kept.phase,
      auditor: kept.auditor,
      tag: kept.selection.tag,
      orderKey: -100_000 + i,
    })
  }
  const roundSlots = getRoundSlots(state, roundId)
  for (const slot of roundSlots) {
    if (auditorFilter !== undefined && slot.auditor !== auditorFilter.auditor) {
      continue
    }
    candidates.push({
      item: { kind: "slot", slotId: slot.slotId },
      phase: slot.phase,
      auditor: slot.auditor,
      tag: slot.selection?.tag ?? null,
      orderKey: slot.lastStartedSeq,
    })
  }
  return candidates
}

function latestCandidate(
  candidates: readonly ContainerCandidate[],
): ContainerCandidate {
  let best = candidates[0]
  for (let i = 1; i < candidates.length; i += 1) {
    if (candidates[i].orderKey > best.orderKey) {
      best = candidates[i]
    }
  }
  return best
}

/**
 * Container click selection (Decision 1 item 3):
 * match the shown item's phase where the target has one, narrowing ties by
 * (1) shown auditor position, (2) shown capability tag, (3) started last;
 * otherwise take the target's newest item.
 */
function pickContainerItem(
  state: RunViewState,
  candidates: readonly ContainerCandidate[],
): SelectedItem | null {
  if (candidates.length === 0) return null
  const shown = describeSelectedItem(state, resolveShownItem(state))
  if (shown !== null) {
    let matches = candidates.filter((c) => c.phase === shown.phase)
    if (matches.length > 0) {
      const byAuditor = matches.filter((c) => c.auditor === shown.auditor)
      if (byAuditor.length > 0) matches = byAuditor
      if (shown.tag !== null) {
        const byTag = matches.filter((c) => c.tag === shown.tag)
        if (byTag.length > 0) matches = byTag
      }
      return latestCandidate(matches).item
    }
  }
  return latestCandidate(candidates).item
}

function applyViewerEvent(
  state: RunViewState,
  event: ViewerEvent,
): RunViewState {
  const isEarlier = event.runId !== state.runId
  switch (event.type) {
    case "run-started":
      if (isEarlier) return state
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
      if (isEarlier && event.roundId === null) {
        return state
      }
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

      const qualifiedRoundId = roundIdForEvent(
        state,
        event.runId,
        event.roundId,
      )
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
                  label: inferredChainLabel(event.laneId),
                  assistant: null,
                  model: null,
                  effort: null,
                  worktreePath: null,
                  status: null,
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
        state.roundLaneFactsByRound[qualifiedRoundId] ?? {}
      return {
        ...state,
        lanesById: nextLanesById,
        laneOrder: nextLaneOrder,
        roundLaneFactsByRound: {
          ...state.roundLaneFactsByRound,
          [qualifiedRoundId]: {
            ...existingRoundFacts,
            [event.laneId]: facts,
          },
        },
      }
    }

    case "round-started": {
      const roundId = roundIdForEvent(state, event.runId, event.roundId)
      const round: RoundViewState = {
        roundId,
        sourceRunId: event.runId,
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
        stopAfter: event.stopAfter,
        startedAt: event.timestamp,
      }
      const laneUpdate =
        event.laneId !== null
          ? ensureLane(state, event.laneId)
          : { lanesById: state.lanesById, laneOrder: state.laneOrder }
      return {
        ...state,
        ...laneUpdate,
        roundsById: { ...state.roundsById, [roundId]: round },
        roundOrder: state.roundOrder.includes(roundId)
          ? state.roundOrder
          : [...state.roundOrder, roundId],
        stopRequest:
          !isEarlier && state.stopRequest.kind === "error"
            ? { kind: "idle" }
            : state.stopRequest,
      }
    }

    case "slot-kept": {
      const roundId = roundIdForEvent(state, event.runId, event.roundId)
      const slotId = makeSlotId(roundId, event.slotKey)
      const keptSlot: KeptSlotState = {
        slotId,
        laneId: event.laneId,
        roundId,
        slotKey: event.slotKey,
        phase: event.phase,
        auditor: event.auditor,
        assistant: event.assistant,
        selection: event.selection,
        reportPath: event.reportPath,
        outcome: event.outcome,
      }
      const existingIds = state.keptSlotIdsByRound[roundId] ?? []
      return {
        ...state,
        keptSlotsById: { ...state.keptSlotsById, [slotId]: keptSlot },
        keptSlotIdsByRound: {
          ...state.keptSlotIdsByRound,
          [roundId]: existingIds.includes(slotId)
            ? existingIds
            : [...existingIds, slotId],
        },
      }
    }

    case "slot-started": {
      const roundId = roundIdForEvent(state, event.runId, event.roundId)
      const slotId = makeSlotId(roundId, event.slotKey)
      const existing = state.slotsById[slotId]
      const laneUpdate =
        event.laneId !== null
          ? ensureLane(state, event.laneId)
          : { lanesById: state.lanesById, laneOrder: state.laneOrder }
      const roundUpdate = ensureRound(
        state,
        roundId,
        event.runId,
        event.laneId,
        event.timestamp,
      )
      const itemSeq = state.nextItemSeq
      const slotSeq = state.nextSlotSeq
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
        sourceRunId: event.runId,
        laneId: event.laneId,
        roundId,
        slotKey: event.slotKey,
        auditor: event.auditor,
        phase: event.phase,
        status: "running",
        assistant: event.assistant ?? existing?.assistant ?? null,
        selection: event.selection ?? existing?.selection ?? null,
        mode: event.mode,
        sessionId: existing?.sessionId ?? null,
        reportPath: event.reportPath ?? existing?.reportPath ?? null,
        watchGrade: existing?.watchGrade ?? null,
        clock: event.clock,
        lastClockAt: event.timestamp,
        context: existing?.context ?? null,
        peakContext: existing?.peakContext ?? null,
        compactionCount: existing?.compactionCount ?? 0,
        reason: null,
        outcome: null,
        items: resumedItems,
        toolCount: existing?.toolCount ?? 0,
        startedSeq: existing?.startedSeq ?? slotSeq,
        lastStartedSeq: slotSeq,
      }
      const reportPathToSlot =
        nextSlot.reportPath !== null
          ? {
              ...state.reportPathToSlot,
              [nextSlot.reportPath]: {
                laneId: nextSlot.laneId,
                roundId: nextSlot.roundId,
                slotKey: nextSlot.slotKey,
                slotId,
              },
            }
          : state.reportPathToSlot
      const existingRoundSlots = state.slotIdsByRound[roundId] ?? []
      const nextState: RunViewState = {
        ...state,
        ...laneUpdate,
        ...roundUpdate,
        nextItemSeq:
          existing !== undefined && existing.items.length > 0
            ? itemSeq + 1
            : itemSeq,
        nextSlotSeq: slotSeq + 1,
        slotsById: { ...state.slotsById, [slotId]: nextSlot },
        slotOrder:
          existing !== undefined
            ? state.slotOrder
            : [...state.slotOrder, slotId],
        slotIdsByRound:
          existing !== undefined
            ? state.slotIdsByRound
            : {
                ...state.slotIdsByRound,
                [roundId]: [...existingRoundSlots, slotId],
              },
        reportPathToSlot,
      }
      return {
        ...nextState,
        selection: followOnSlotStarted(nextState, slotId),
      }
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
      const grade = event.grade ?? null
      if (event.roundId !== null && event.slotKey !== null) {
        const roundId = roundIdForEvent(state, event.runId, event.roundId)
        const slotId = makeSlotId(roundId, event.slotKey)
        const existing = state.slotsById[slotId]
        const ensured =
          existing !== undefined
            ? { state, slot: existing }
            : ensureSlotForEvent(state, {
                sourceRunId: event.runId,
                laneId: event.laneId,
                roundId,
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
          watchGrade: grade ?? ensured.slot.watchGrade,
          items: [
            ...ensured.slot.items,
            {
              kind: "report",
              id: itemId,
              reportKind: event.kind,
              path: event.path,
              content: event.content,
              grade,
              timestamp: event.timestamp,
            },
          ],
        }
        const nextState: RunViewState = {
          ...ensured.state,
          nextItemSeq: ensured.state.nextItemSeq + 1,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        }
        return existing === undefined
          ? {
              ...nextState,
              selection: followOnSlotEnded(nextState, updatedSlot.slotId),
            }
          : nextState
      }
      if (isEarlier) return state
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
            grade,
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case "notice": {
      const itemId = `item-${state.nextItemSeq}`
      if (event.roundId !== null && event.slotKey !== null) {
        const roundId = roundIdForEvent(state, event.runId, event.roundId)
        const slotId = makeSlotId(roundId, event.slotKey)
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
      if (isEarlier) return state
      const noticeItem: RunNoticeItem = {
        id: itemId,
        laneId: event.laneId,
        roundId: event.roundId,
        level: event.level,
        text: event.text,
        timestamp: event.timestamp,
      }
      return {
        ...state,
        nextItemSeq: state.nextItemSeq + 1,
        runNotices: [...state.runNotices, noticeItem],
      }
    }

    case "ruling-requested": {
      if (isEarlier) return state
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
      return {
        ...state,
        status: "awaiting-ruling",
        waitingRulings: nextWaiting,
      }
    }

    case "ruling-answered": {
      if (isEarlier) return state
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
        nextState = {
          ...nextState,
          nextItemSeq: nextState.nextItemSeq + 1,
          runNotices: [...nextState.runNotices, noticeItem],
        }
      }
      return nextState
    }

    case "slot-finished": {
      const nextState = applySlotEvent(state, event, {
        patch: () => ({
          status: event.status,
          reason: event.reason,
          outcome: event.outcome,
        }),
      })
      const qualifiedRoundId = roundIdForEvent(
        state,
        event.runId,
        event.roundId,
      )
      const slotId = makeSlotId(qualifiedRoundId, event.slotKey)
      return {
        ...nextState,
        selection: followOnSlotEnded(nextState, slotId),
      }
    }

    case "slot-outcome": {
      const qualifiedRoundId = roundIdForEvent(
        state,
        event.runId,
        event.roundId,
      )
      const slotId = makeSlotId(qualifiedRoundId, event.slotKey)
      const existing = state.slotsById[slotId]
      if (existing === undefined) return state
      return {
        ...state,
        slotsById: {
          ...state.slotsById,
          [slotId]: {
            ...existing,
            outcome: event.outcome,
          },
        },
      }
    }

    case "stop-requested":
      if (isEarlier) return state
      return {
        ...state,
        stopRequested: true,
        stopRequest: { kind: "idle" },
      }

    case "run-finished": {
      if (isEarlier) return state
      const nextState: RunViewState = {
        ...state,
        status: event.status,
        stopRequest: { kind: "idle" },
        endedAt: event.timestamp,
        exitCode: event.exitCode,
        elapsedMs: event.elapsedMs,
        waitingRulings: [],
        slotsById: finalizeOpenSlots(
          state.slotsById,
          event.status,
          state.runId,
        ),
      }
      return nextState.selection.mode === "follow" &&
        nextState.selection.slotId !== null
        ? {
            ...nextState,
            selection: followOnSlotEnded(nextState, nextState.selection.slotId),
          }
        : nextState
    }
  }
}

export function runViewReducer(
  state: RunViewState,
  action: RunViewAction,
): RunViewState {
  switch (action.type) {
    case "viewer-event": {
      const isEarlier = action.event.runId !== state.runId
      if (
        !isEarlier &&
        action.eventIndex !== undefined &&
        action.eventIndex <= state.lastEventIndex
      ) {
        return state
      }
      const next = applyViewerEvent(state, action.event)
      return !isEarlier && action.eventIndex !== undefined
        ? { ...next, lastEventIndex: action.eventIndex }
        : next
    }

    case "earlier-run-end": {
      if (action.runId === state.runId) return state
      const nextState: RunViewState = {
        ...state,
        earlierRunStatusById: {
          ...state.earlierRunStatusById,
          [action.runId]: action.status,
        },
        slotsById: finalizeOpenSlots(
          state.slotsById,
          action.status,
          action.runId,
        ),
      }
      return nextState.selection.mode === "follow" &&
        nextState.selection.slotId !== null
        ? {
            ...nextState,
            selection: followOnSlotEnded(nextState, nextState.selection.slotId),
          }
        : nextState
    }

    case "replay-complete": {
      const { run } = action
      const terminal = isTerminalRunStatus(run.status)
      const nextState: RunViewState = {
        ...state,
        replayed: true,
        streamError: null,
        title: state.title === state.runId ? run.title : state.title,
        target: state.target || run.target,
        command: state.command || run.command,
        commandKind: state.commandKind || run.commandKind,
        startedAt: state.startedAt ?? run.startedAt,
        status: terminal ? run.status : state.status,
        stopRequest: terminal ? { kind: "idle" } : state.stopRequest,
        endedAt: terminal ? (run.endedAt ?? state.endedAt) : state.endedAt,
        waitingRulings: terminal ? [] : state.waitingRulings,
        slotsById: terminal
          ? finalizeOpenSlots(state.slotsById, run.status, state.runId)
          : state.slotsById,
      }
      if (nextState.selection.mode === "follow") {
        return {
          ...nextState,
          selection: {
            mode: "follow",
            slotId: findFollowLatestSlotId(nextState),
          },
        }
      }
      return nextState
    }

    case "run-end": {
      const { run } = action
      const nextState: RunViewState = {
        ...state,
        replayed: true,
        status: run.status,
        stopRequest: { kind: "idle" },
        endedAt: run.endedAt ?? state.endedAt,
        waitingRulings: [],
        slotsById: finalizeOpenSlots(state.slotsById, run.status, state.runId),
      }
      return nextState.selection.mode === "follow" &&
        nextState.selection.slotId !== null
        ? {
            ...nextState,
            selection: followOnSlotEnded(nextState, nextState.selection.slotId),
          }
        : nextState
    }

    case "stream-error":
      return {
        ...state,
        streamError: action.message,
      }

    case "stop-request-started":
      if (state.stopRequested || isTerminalRunStatus(state.status)) {
        return state
      }
      return {
        ...state,
        stopRequest: { kind: "sending" },
      }

    case "stop-request-sent":
      if (state.stopRequest.kind !== "sending") return state
      return {
        ...state,
        stopRequest: { kind: "idle" },
      }

    case "stop-request-failed":
      if (state.stopRequested || isTerminalRunStatus(state.status)) {
        return state
      }
      return {
        ...state,
        stopRequest: { kind: "error", message: action.message },
      }

    case "select-item": {
      const { item } = action
      if (item.kind === "slot") {
        if (state.slotsById[item.slotId] === undefined) return state
      } else {
        const kept = state.keptSlotsById[item.slotId]
        if (kept === undefined || !isKeptSlotVisible(state, kept)) return state
      }
      return {
        ...state,
        selection: { mode: "held", item },
      }
    }

    case "select-round": {
      const candidates = buildRoundCandidates(state, action.roundId)
      const picked = pickContainerItem(state, candidates)
      if (picked === null) return state
      return {
        ...state,
        selection: { mode: "held", item: picked },
      }
    }

    case "select-audit-lane": {
      const candidates = buildRoundCandidates(state, action.roundId, {
        auditor: action.auditor,
      })
      const picked = pickContainerItem(state, candidates)
      if (picked === null) return state
      return {
        ...state,
        selection: { mode: "held", item: picked },
      }
    }

    case "select-coder": {
      const targetRounds = state.roundOrder.filter((roundId) => {
        const round = state.roundsById[roundId]
        if (round === undefined) return false
        if ((state.slotIdsByRound[roundId]?.length ?? 0) === 0) return false
        if (action.chainLaneId === null) {
          return round.laneId === null || !isChainLaneId(state, round.laneId)
        }
        return round.laneId === action.chainLaneId
      })
      const newestRoundId = targetRounds.at(-1)
      if (newestRoundId === undefined) return state
      const candidates = buildRoundCandidates(state, newestRoundId)
      const picked = pickContainerItem(state, candidates)
      if (picked === null) return state
      return {
        ...state,
        selection: { mode: "held", item: picked },
      }
    }

    case "follow-latest":
      return {
        ...state,
        selection: {
          mode: "follow",
          slotId: findFollowLatestSlotId(state),
        },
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
      }
    }
  }
}

/** Newest round opened by the shown run itself, or `null` before one opens. */
export function resolveLiveRunRound(
  state: RunViewState,
): RoundViewState | null {
  for (let i = state.roundOrder.length - 1; i >= 0; i -= 1) {
    const round = state.roundsById[state.roundOrder[i]]
    if (round !== undefined && round.sourceRunId === state.runId) {
      return round
    }
  }
  return null
}

/**
 * Resolve the run bar's stop-after-round control for the live run:
 * - `"stopping"` once the runner confirmed `stop-requested` while still live (naming the live
 *   round only when it has `stopAfter: true`, else `roundLabel: null`);
 * - `"available"` while live and the newest round opened by this run has `stopAfter: true`;
 * - `null` otherwise (ended runs, earlier-only replay or rounds with `stopAfter: false`).
 */
export function resolveStopAfterControl(
  state: RunViewState,
): StopAfterControl | null {
  if (isTerminalRunStatus(state.status)) return null
  const liveRound = resolveLiveRunRound(state)
  if (state.stopRequested) {
    return {
      kind: "stopping",
      roundLabel: liveRound?.stopAfter ? liveRound.label : null,
    }
  }
  if (liveRound?.stopAfter) {
    return {
      kind: "available",
      sending: state.stopRequest.kind === "sending",
      error:
        state.stopRequest.kind === "error" ? state.stopRequest.message : null,
    }
  }
  return null
}

/**
 * Resolve the run status governing `roundId`'s lane tooltips: the shown run's
 * status for current rounds and the earlier run's ending status for earlier rounds.
 */
export function resolveRoundRunStatus(
  state: RunViewState,
  roundId: string | null,
): ViewerRunStatus {
  if (roundId === null) return state.status
  const round = state.roundsById[roundId]
  if (round === undefined || round.sourceRunId === state.runId) {
    return state.status
  }
  return state.earlierRunStatusById[round.sourceRunId] ?? "running"
}

/**
 * Resolve a waiting ruling's report link:
 * 1. A live slot of the shown run writing that report path.
 * 2. A kept audit of the ruling's round that is currently visible.
 * 3. A loaded slot from an earlier run writing that report path.
 * Returns `null` when none exists (the path stays plain text).
 */
export function resolveRulingReportLocator(
  state: RunViewState,
  entry: ActiveRuling,
  reportPath: string,
): ReportLinkTarget | null {
  const direct = state.reportPathToSlot[reportPath]
  const directSlot =
    direct !== undefined ? state.slotsById[direct.slotId] : undefined
  if (
    direct !== undefined &&
    directSlot !== undefined &&
    directSlot.sourceRunId === state.runId
  ) {
    return { kind: "slot", slotId: direct.slotId, slotKey: direct.slotKey }
  }
  const visibleKept = getVisibleKeptSlotsForRound(state, entry.roundId)
  for (const kept of visibleKept) {
    if (kept.reportPath === reportPath) {
      return { kind: "kept", slotId: kept.slotId, slotKey: kept.slotKey }
    }
  }
  if (direct !== undefined && directSlot !== undefined) {
    return { kind: "slot", slotId: direct.slotId, slotKey: direct.slotKey }
  }
  return null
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

/** Whether any waiting ruling currently has an expanded ruling document. */
export function hasExpandedRulingDocument(state: RunViewState): boolean {
  return state.waitingRulings.some(
    (entry) => entry.rulingText !== null && !entry.documentHidden,
  )
}

/** Whether any waiting ruling targets `roundId`. */
export function hasWaitingRulingInRound(
  state: RunViewState,
  roundId: string,
): boolean {
  return state.waitingRulings.some((item) => item.roundId === roundId)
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

/** Live slot elapsed reading (adds wall time only while running in the shown run and unpaused). */
export function computeSlotElapsedMs(
  state: RunViewState,
  slot: SlotState,
  now: number,
): number {
  if (
    slot.sourceRunId !== state.runId ||
    slot.status !== "running" ||
    isTerminalRunStatus(state.status) ||
    isRulingPausedForLane(state, slot.laneId)
  ) {
    return slot.clock.slotMs
  }
  return slot.clock.slotMs + Math.max(0, now - slot.lastClockAt)
}

/**
 * Live per-round clock reading for `roundId`: takes the longest `spanMs` across
 * the round's slots and adds live time only while running in the shown run.
 */
export function computeRoundClockMs(
  state: RunViewState,
  roundId: string,
  now: number,
): number | null {
  const slots = getRoundSlots(state, roundId)
  if (slots.length === 0) return null
  return slots.reduce((longest, slot) => {
    const liveMs = state.replayed
      ? computeSlotElapsedMs(state, slot, now) - slot.clock.slotMs
      : 0
    return Math.max(longest, slot.clock.spanMs + liveMs)
  }, 0)
}

/**
 * Live per-round clock reading for one audit lane (`auditor: 1..n` or `null`)
 * inside `roundId`, reading from that lane's slot clocks.
 */
export function computeAuditLaneClockMs(
  state: RunViewState,
  roundId: string,
  auditor: number | null,
  now: number,
): number | null {
  const laneSlots = getRoundSlots(state, roundId).filter(
    (slot) => slot.auditor === auditor,
  )
  if (laneSlots.length === 0) return null
  if (auditor === null) {
    // Shared phases (merge, fix, watch) sum their own slot times so the tooltip
    // reflects the shared work rather than repeating the full round span.
    return laneSlots.reduce(
      (total, slot) =>
        total +
        (state.replayed
          ? computeSlotElapsedMs(state, slot, now)
          : slot.clock.slotMs),
      0,
    )
  }
  let latest = laneSlots[0]
  for (let i = 1; i < laneSlots.length; i += 1) {
    const candidate = laneSlots[i]
    if (
      candidate.lastClockAt > latest.lastClockAt ||
      (candidate.lastClockAt === latest.lastClockAt &&
        candidate.clock.spanMs > latest.clock.spanMs)
    ) {
      latest = candidate
    }
  }
  const hasRunning = laneSlots.some(
    (slot) => slot.sourceRunId === state.runId && slot.status === "running",
  )
  if (
    !hasRunning ||
    !state.replayed ||
    isTerminalRunStatus(state.status) ||
    isRulingPausedForLane(state, latest.laneId)
  ) {
    return latest.clock.spanMs
  }
  return latest.clock.spanMs + Math.max(0, now - latest.lastClockAt)
}

/** Live chain-lane clock reading from the coder's newest current-run slot event. */
export function computeCoderClockMs(
  state: RunViewState,
  chainLaneId: string,
  now: number,
): number | null {
  let latest: SlotState | null = null
  let hasRunning = false
  for (const slotId of state.slotOrder) {
    const slot = state.slotsById[slotId]
    if (
      slot === undefined ||
      slot.laneId !== chainLaneId ||
      slot.sourceRunId !== state.runId
    ) {
      continue
    }
    if (slot.status === "running") hasRunning = true
    if (
      latest === null ||
      slot.lastClockAt > latest.lastClockAt ||
      (slot.lastClockAt === latest.lastClockAt &&
        slot.clock.runMs > latest.clock.runMs)
    ) {
      latest = slot
    }
  }
  if (latest === null) return null
  if (
    !hasRunning ||
    !state.replayed ||
    isTerminalRunStatus(state.status) ||
    isRulingPausedForLane(state, chainLaneId)
  ) {
    return latest.clock.runMs
  }
  return latest.clock.runMs + Math.max(0, now - latest.lastClockAt)
}

/**
 * Whether a slot pane pins scroll to the bottom on new output. Watch slots
 * publish one finished report at phase end and stay at the top by default
 * unless the user explicitly enables Follow.
 */
export function isSlotAutoFollow(
  state: RunViewState,
  slot: SlotState,
): boolean {
  return state.autoFollowBySlot[slot.slotId] ?? slot.phase !== "watch"
}

/** Admitted watch grade for a finished `watch` slot, or `null` otherwise. */
export function resolveSlotWatchGrade(
  slot: SlotState,
): ViewerWatchGrade | null {
  return slot.phase === "watch" && slot.status === "finished"
    ? slot.watchGrade
    : null
}

/** Admitted watch grade for `roundId` (from its newest finished watch slot). */
export function resolveRoundWatchGrade(
  state: RunViewState,
  roundId: string,
): ViewerWatchGrade | null {
  const slots = getRoundSlots(state, roundId)
  for (let i = slots.length - 1; i >= 0; i -= 1) {
    const grade = resolveSlotWatchGrade(slots[i])
    if (grade !== null) return grade
  }
  return null
}
