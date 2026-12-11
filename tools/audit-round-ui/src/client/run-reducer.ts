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
  ViewerTokenUsage,
  WaitingRuling,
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
  readonly tokens: readonly ViewerTokenUsage[]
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
  readonly pinned: {
    readonly roundId: string
    readonly groupKey: string
  } | null
}

export type ContainerState = {
  readonly roundIds: readonly string[]
  readonly phaseGroupsByRound: Readonly<Record<string, readonly PhaseGroup[]>>
  readonly notices: readonly RunNoticeItem[]
  readonly lastClock: ContainerClockReading | null
  readonly latestContext: ViewerContext | null
  readonly selection: ContainerSelection
}

export type LaneState = {
  readonly laneId: string
  readonly kind: ViewerLaneKind
  readonly index: number
  readonly label: string
  readonly assistant: ViewerAssistant | null
  readonly model: string | null
  readonly effort: string | null
  readonly worktreePath: string | null
  readonly status: ViewerLaneStatus
  readonly container: ContainerState
}

export type ActiveRuling = {
  readonly id: string
  readonly laneId: string | null
  readonly roundId: string
  readonly slotKey: string | null
  readonly ruling: WaitingRuling
  readonly rulingText: string | null
  readonly requestedAt: number
}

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
  readonly lanesById: Readonly<Record<string, LaneState>>
  readonly laneOrder: readonly string[]
  readonly converging: ContainerState
  readonly slotsById: Readonly<Record<string, SlotState>>
  readonly reportPathToSlot: Readonly<Record<string, SlotLocator>>
  readonly waitingRulings: readonly ActiveRuling[]
  readonly runNotices: readonly RunNoticeItem[]
  readonly standaloneReports: readonly StandaloneReportItem[]
  readonly showToolsBySlot: Readonly<Record<string, boolean>>
  readonly autoFollowBySlot: Readonly<Record<string, boolean>>
  readonly maximizedSlotId: string | null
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
      readonly type: "toggle-maximize"
      readonly slotId: string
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

export function makeSlotId(roundId: string, slotKey: string): string {
  return `${roundId}::${slotKey}`
}

export function phaseGroupKey(phase: ViewerPhase, slotKey: string): string {
  if (phase === "vet") return "vet"
  if (phase === "design") return "design"
  if (phase === "step") return `step:${slotKey}`
  return slotKey
}

export function phaseGroupLabel(
  group: PhaseGroup,
  slotsById: Readonly<Record<string, SlotState>>,
): string {
  if (group.phase === "vet") {
    if (group.slotIds.length > 1) return `vet (${group.slotIds.length})`
    const only = slotsById[group.slotIds[0]]
    return only?.slotKey ?? "vet"
  }
  if (group.phase === "design") {
    if (group.slotIds.length > 1) return `design (${group.slotIds.length})`
    const only = slotsById[group.slotIds[0]]
    return only?.slotKey ?? "design"
  }
  const first = slotsById[group.slotIds[0]]
  return first?.slotKey ?? group.groupKey
}

function emptyContainer(): ContainerState {
  return {
    roundIds: [],
    phaseGroupsByRound: {},
    notices: [],
    lastClock: null,
    latestContext: null,
    selection: { pinned: null },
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
    lanesById: {},
    laneOrder: [],
    converging: emptyContainer(),
    slotsById: {},
    reportPathToSlot: {},
    waitingRulings: [],
    runNotices: [],
    standaloneReports: [],
    showToolsBySlot: {},
    autoFollowBySlot: {},
    maximizedSlotId: null,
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

function ensureLane(
  state: RunViewState,
  laneId: string,
): {
  readonly lanesById: Readonly<Record<string, LaneState>>
  readonly laneOrder: readonly string[]
  readonly lane: LaneState
} {
  const existing = state.lanesById[laneId]
  if (existing !== undefined) {
    return {
      lanesById: state.lanesById,
      laneOrder: state.laneOrder,
      lane: existing,
    }
  }
  const index = state.laneOrder.length + 1
  const created: LaneState = {
    laneId,
    kind: laneId === "default" ? "default" : "chain",
    index,
    label: laneId,
    assistant: null,
    model: null,
    effort: null,
    worktreePath: null,
    status: "in-progress",
    container: emptyContainer(),
  }
  return {
    lanesById: { ...state.lanesById, [laneId]: created },
    laneOrder: [...state.laneOrder, laneId],
    lane: created,
  }
}

function sortLaneOrder(
  lanesById: Readonly<Record<string, LaneState>>,
  laneOrder: readonly string[],
): readonly string[] {
  return [...laneOrder].sort((a, b) => {
    const laneA = lanesById[a]
    const laneB = lanesById[b]
    if (laneA === undefined || laneB === undefined) return 0
    if (laneA.index !== laneB.index) return laneA.index - laneB.index
    return laneA.laneId.localeCompare(laneB.laneId)
  })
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
  return {
    ...withRound,
    phaseGroupsByRound: {
      ...withRound.phaseGroupsByRound,
      [roundId]: nextGroups,
    },
  }
}

function updateContainer(
  state: RunViewState,
  laneId: string | null,
  updater: (container: ContainerState) => ContainerState,
): RunViewState {
  if (laneId === null) {
    return {
      ...state,
      converging: updater(state.converging),
    }
  }
  const { lanesById, laneOrder, lane } = ensureLane(state, laneId)
  const nextLane: LaneState = {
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
    tokens: [],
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
  nextState = updateContainer(nextState, params.laneId, (container) =>
    updateContainerClock(
      addSlotToContainer(container, params.roundId, groupKey, phase, slotId),
      params.clock,
      params.timestamp,
    ),
  )
  return { state: nextState, slot: created }
}

export function isTerminalRunStatus(status: ViewerRunStatus): boolean {
  return (
    status === "finished" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "disconnected"
  )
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
      const existing = state.lanesById[event.laneId]
      const updatedLane: LaneState = {
        laneId: event.laneId,
        kind: event.kind,
        index: event.index,
        label: event.label,
        assistant: event.assistant ?? existing?.assistant ?? null,
        model: event.model ?? existing?.model ?? null,
        effort: event.effort ?? existing?.effort ?? null,
        worktreePath: event.worktreePath ?? existing?.worktreePath ?? null,
        status: event.status,
        container: existing?.container ?? emptyContainer(),
      }
      const nextLanesById = { ...state.lanesById, [event.laneId]: updatedLane }
      const rawOrder =
        existing !== undefined
          ? state.laneOrder
          : [...state.laneOrder, event.laneId]
      return {
        ...state,
        lanesById: nextLanesById,
        laneOrder: sortLaneOrder(nextLanesById, rawOrder),
      }
    }

    case "round-started": {
      const round: RoundViewState = {
        roundId: event.roundId,
        laneId: event.laneId,
        name: event.name,
        title: event.title,
        target: event.target,
        spanLabel: event.spanLabel,
        openingNote: event.openingNote,
        logPath: event.logPath,
        markdownPath: event.markdownPath,
        phases: event.phases,
        startedAt: event.timestamp,
      }
      let nextState: RunViewState = {
        ...state,
        roundsById: { ...state.roundsById, [event.roundId]: round },
        roundOrder: state.roundOrder.includes(event.roundId)
          ? state.roundOrder
          : [...state.roundOrder, event.roundId],
      }
      if (event.laneId !== null) {
        nextState = updateContainer(nextState, event.laneId, (container) =>
          addRoundToContainer(container, event.roundId),
        )
      }
      return nextState
    }

    case "slot-started": {
      const slotId = makeSlotId(event.roundId, event.slotKey)
      const groupKey = phaseGroupKey(event.phase, event.slotKey)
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
        tokens: existing?.tokens ?? [],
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
      let nextState: RunViewState = {
        ...state,
        ...roundUpdate,
        nextItemSeq:
          existing !== undefined && existing.items.length > 0
            ? itemSeq + 1
            : itemSeq,
        slotsById: { ...state.slotsById, [slotId]: nextSlot },
        reportPathToSlot,
      }
      nextState = updateContainer(nextState, event.laneId, (container) =>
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
      return nextState
    }

    case "session": {
      const ensured = ensureSlotForEvent(state, event)
      const updatedSlot: SlotState = {
        ...ensured.slot,
        sessionId: event.sessionId,
        clock: event.clock,
        lastClockAt: event.timestamp,
      }
      return updateContainer(
        {
          ...ensured.state,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(container, event.clock, event.timestamp),
      )
    }

    case "model": {
      const ensured = ensureSlotForEvent(state, event)
      const updatedSlot: SlotState = {
        ...ensured.slot,
        assistant: event.assistant,
        selection: event.selection,
        clock: event.clock,
        lastClockAt: event.timestamp,
      }
      return updateContainer(
        {
          ...ensured.state,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(container, event.clock, event.timestamp),
      )
    }

    case "context": {
      const ensured = ensureSlotForEvent(state, event)
      const updatedSlot: SlotState = {
        ...ensured.slot,
        context: event.context,
        peakContext: fullerContext(ensured.slot.peakContext, event.context),
        clock: event.clock,
        lastClockAt: event.timestamp,
      }
      return updateContainer(
        {
          ...ensured.state,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(
            container,
            event.clock,
            event.timestamp,
            event.context,
          ),
      )
    }

    case "tokens": {
      const ensured = ensureSlotForEvent(state, event)
      const updatedSlot: SlotState = {
        ...ensured.slot,
        tokens: event.models,
        clock: event.clock,
        lastClockAt: event.timestamp,
      }
      return updateContainer(
        {
          ...ensured.state,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(container, event.clock, event.timestamp),
      )
    }

    case "compaction": {
      const ensured = ensureSlotForEvent(state, event)
      const updatedSlot: SlotState = {
        ...ensured.slot,
        compactionCount: event.count,
        clock: event.clock,
        lastClockAt: event.timestamp,
      }
      return updateContainer(
        {
          ...ensured.state,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(container, event.clock, event.timestamp),
      )
    }

    case "text": {
      const ensured = ensureSlotForEvent(state, event)
      const itemId = `item-${ensured.state.nextItemSeq}`
      const updatedSlot: SlotState = {
        ...ensured.slot,
        clock: event.clock,
        lastClockAt: event.timestamp,
        items: [
          ...ensured.slot.items,
          {
            kind: "text",
            id: itemId,
            text: event.text,
            timestamp: event.timestamp,
            clock: event.clock,
          },
        ],
      }
      return updateContainer(
        {
          ...ensured.state,
          nextItemSeq: ensured.state.nextItemSeq + 1,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(container, event.clock, event.timestamp),
      )
    }

    case "tool": {
      const ensured = ensureSlotForEvent(state, event)
      const itemId = `item-${ensured.state.nextItemSeq}`
      const nextContext = event.context ?? ensured.slot.context
      const updatedSlot: SlotState = {
        ...ensured.slot,
        context: nextContext,
        peakContext:
          event.context !== null
            ? fullerContext(ensured.slot.peakContext, event.context)
            : ensured.slot.peakContext,
        clock: event.clock,
        lastClockAt: event.timestamp,
        toolCount: ensured.slot.toolCount + 1,
        items: [
          ...ensured.slot.items,
          {
            kind: "tool",
            id: itemId,
            invocation: event.invocation,
            stepMs: event.stepMs,
            context: event.context,
            contextDelta: event.contextDelta,
            timestamp: event.timestamp,
            clock: event.clock,
          },
        ],
      }
      return updateContainer(
        {
          ...ensured.state,
          nextItemSeq: ensured.state.nextItemSeq + 1,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(
            container,
            event.clock,
            event.timestamp,
            event.context,
          ),
      )
    }

    case "diagnostic": {
      const ensured = ensureSlotForEvent(state, event)
      const itemId = `item-${ensured.state.nextItemSeq}`
      const updatedSlot: SlotState = {
        ...ensured.slot,
        clock: event.clock,
        lastClockAt: event.timestamp,
        items: [
          ...ensured.slot.items,
          {
            kind: "diagnostic",
            id: itemId,
            text: event.text,
            timestamp: event.timestamp,
            clock: event.clock,
          },
        ],
      }
      return updateContainer(
        {
          ...ensured.state,
          nextItemSeq: ensured.state.nextItemSeq + 1,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(container, event.clock, event.timestamp),
      )
    }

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
      if (event.laneId !== null) {
        return updateContainer(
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
      if (
        event.laneId !== null &&
        state.lanesById[event.laneId] !== undefined
      ) {
        const lane = state.lanesById[event.laneId]
        if (lane.status === "in-progress" || lane.status === "built") {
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
      }
      if (
        event.laneId !== null &&
        nextState.lanesById[event.laneId]?.status === "awaiting-ruling" &&
        !nextWaiting.some((item) => item.laneId === event.laneId)
      ) {
        const lane = nextState.lanesById[event.laneId]
        nextState = {
          ...nextState,
          lanesById: {
            ...nextState.lanesById,
            [event.laneId]: { ...lane, status: "in-progress" },
          },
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
        if (event.laneId !== null) {
          nextState = updateContainer(nextState, event.laneId, (container) => ({
            ...container,
            notices: [...container.notices, noticeItem],
          }))
        } else {
          nextState = {
            ...nextState,
            runNotices: [...nextState.runNotices, noticeItem],
          }
        }
      }
      return nextState
    }

    case "slot-finished": {
      const ensured = ensureSlotForEvent(state, event)
      const updatedSlot: SlotState = {
        ...ensured.slot,
        status: event.status,
        reason: event.reason,
        outcome: event.outcome,
        tokens: event.tokens.length > 0 ? event.tokens : ensured.slot.tokens,
        clock: event.clock,
        lastClockAt: event.timestamp,
      }
      return updateContainer(
        {
          ...ensured.state,
          slotsById: {
            ...ensured.state.slotsById,
            [updatedSlot.slotId]: updatedSlot,
          },
        },
        updatedSlot.laneId,
        (container) =>
          updateContainerClock(container, event.clock, event.timestamp),
      )
    }

    case "run-finished":
      return {
        ...state,
        status: event.status,
        endedAt: event.timestamp,
        exitCode: event.exitCode,
        elapsedMs: event.elapsedMs,
        waitingRulings: [],
        slotsById: finalizeOpenSlots(state.slotsById, event.status),
      }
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
        slotsById: finalizeOpenSlots(state.slotsById, run.status),
      }
    }

    case "stream-error":
      return {
        ...state,
        streamError: action.message,
      }

    case "select-phase": {
      const laneId =
        action.containerKey === CONVERGING_CONTAINER_KEY
          ? null
          : action.containerKey
      return updateContainer(state, laneId, (container) => {
        const latest = findLatestSelection(state, container)
        const isLatest =
          latest !== null &&
          latest.roundId === action.roundId &&
          latest.group.groupKey === action.groupKey
        return {
          ...container,
          selection: {
            pinned: isLatest
              ? null
              : { roundId: action.roundId, groupKey: action.groupKey },
          },
        }
      })
    }

    case "follow-latest": {
      const laneId =
        action.containerKey === CONVERGING_CONTAINER_KEY
          ? null
          : action.containerKey
      return updateContainer(state, laneId, (container) => ({
        ...container,
        selection: { pinned: null },
      }))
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

    case "toggle-maximize":
      return {
        ...state,
        maximizedSlotId:
          state.maximizedSlotId === action.slotId ? null : action.slotId,
      }

    case "clear-maximize":
      return state.maximizedSlotId === null
        ? state
        : { ...state, maximizedSlotId: null }

    case "focus-slot": {
      const { locator } = action
      const next = updateContainer(state, locator.laneId, (container) => ({
        ...container,
        selection: {
          pinned: { roundId: locator.roundId, groupKey: locator.groupKey },
        },
      }))
      return {
        ...next,
        focusedSlotId: locator.slotId,
        maximizedSlotId:
          next.maximizedSlotId !== null &&
          next.maximizedSlotId !== locator.slotId
            ? null
            : next.maximizedSlotId,
      }
    }
  }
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

/** Resolve which round and phase group a lane or converging container currently displays. */
export function resolveVisibleSelection(
  state: RunViewState,
  container: ContainerState,
): VisiblePhaseSelection | null {
  const latest = findLatestSelection(state, container)
  const { pinned } = container.selection
  if (pinned !== null) {
    const groups = container.phaseGroupsByRound[pinned.roundId] ?? []
    const matched = groups.find((group) => group.groupKey === pinned.groupKey)
    if (matched !== undefined) {
      const hasNewer =
        latest !== null &&
        (latest.roundId !== pinned.roundId ||
          latest.group.groupKey !== pinned.groupKey)
      return {
        roundId: pinned.roundId,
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
      (item.slotKey === null || item.slotKey === slot.slotKey),
  )
}

/** Whether any slot in `state` is actively running (to drive the 1 s live clock tick). */
export function hasRunningSlots(state: RunViewState): boolean {
  if (isTerminalRunStatus(state.status)) return false
  return Object.values(state.slotsById).some(
    (slot) => slot.status === "running",
  )
}

/** Live slot elapsed reading (Decision 1.2: adds wall time only while running and unpaused). */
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

/** Live lane clock reading from the lane's newest slot event (Decision 1.2). */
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

/** Sum the latest per-model token totals across every distinct slot in a lane or converging container. */
export function computeContainerTokenTotals(
  state: RunViewState,
  laneId: string | null,
): readonly ViewerTokenUsage[] {
  const totalsByModel = new Map<
    string,
    { input: number; cached: number; output: number }
  >()
  for (const slot of Object.values(state.slotsById)) {
    if (slot.laneId !== laneId) continue
    for (const usage of slot.tokens) {
      const current = totalsByModel.get(usage.model)
      if (current === undefined) {
        totalsByModel.set(usage.model, {
          input: usage.input,
          cached: usage.cached,
          output: usage.output,
        })
      } else {
        current.input += usage.input
        current.cached += usage.cached
        current.output += usage.output
      }
    }
  }
  return [...totalsByModel.entries()].map(([model, counts]) => ({
    model,
    ...counts,
  }))
}

/** Current active phase label for a lane or converging container header. */
export function computeActivePhaseLabel(
  state: RunViewState,
  container: ContainerState,
): string | null {
  const latest = findLatestSelection(state, container)
  if (latest === null) return null
  return phaseGroupLabel(latest.group, state.slotsById)
}
