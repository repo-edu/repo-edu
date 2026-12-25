import type {
  ViewerLaneStatus,
  ViewerPhase,
  ViewerWatchGrade,
} from "@repo-edu/audit-round/viewer-protocol"
import {
  type ChainLaneState,
  computeAuditLaneClockMs,
  computeCoderClockMs,
  computeRoundClockMs,
  computeSlotElapsedMs,
  getRoundRulings,
  getRoundSlots,
  getVisibleKeptSlotsForLane,
  getVisibleKeptSlotsForRound,
  getWaitingRulings,
  hasRoundItems,
  hasWaitingRulingInRound,
  isChainLane,
  isChainLaneId,
  isTerminalRunStatus,
  type KeptSlotState,
  type RoundViewState,
  type RulingEntry,
  type RunViewState,
  resolveRoundRunStatus,
  resolveRoundWatchGrade,
  resolveShownItem,
  resolveSlotWatchGrade,
  type SelectedItem,
  type SlotState,
} from "./run-reducer.js"
import { type AnyViewerStatus, statusLabel } from "./StatusBadge.js"

export type NavItemUrgency =
  "awaiting-ruling" | "running" | "failed" | "stopped" | "finished"

export type NavRoundItem = {
  readonly roundId: string
  readonly sourceRunId: string
  readonly label: string
  readonly title: string
  readonly selected: boolean
  readonly state: NavItemUrgency
  readonly watchGrade: ViewerWatchGrade | null
  readonly isWaitingRuling: boolean
  readonly folded: {
    readonly slotId: string
    readonly slotKey: string
    readonly tag: string | null
  } | null
}

export type NavPhaseItem =
  | {
      readonly kind: "slot"
      readonly id: string
      readonly slotId: string
      readonly slotKey: string
      readonly phase: ViewerPhase
      readonly auditor: number | null
      readonly label: string
      readonly selected: boolean
      readonly state: NavItemUrgency
      readonly watchGrade: ViewerWatchGrade | null
      readonly isWaitingRuling: boolean
    }
  | {
      readonly kind: "kept"
      readonly id: string
      readonly slotId: string
      readonly slotKey: string
      readonly phase: "audit"
      readonly auditor: number | null
      readonly label: string
      readonly reportPath: string
      readonly selected: boolean
      readonly state: "finished"
      readonly watchGrade: null
      readonly isWaitingRuling: false
    }
  | {
      readonly kind: "ruling"
      readonly id: string
      readonly rulingId: string
      readonly auditor: number | null
      readonly label: "ruling"
      readonly selected: boolean
      readonly state: NavItemUrgency
      readonly watchGrade: null
      readonly isWaitingRuling: boolean
    }

export type NavPhaseRowUnit =
  | { readonly kind: "single"; readonly item: NavPhaseItem }
  | {
      readonly kind: "parallel"
      readonly phase: "vet" | "design" | "plan-design"
      readonly items: readonly NavPhaseItem[]
    }

export type NavAuditLaneEntry = {
  readonly kind: "auditor" | "shared"
  readonly auditor: number | null
  readonly label: string
  readonly selected: boolean
  readonly state: NavItemUrgency
  readonly watchGrade: ViewerWatchGrade | null
  readonly isWaitingRuling: boolean
  readonly runningPhase: string | null
  readonly tooltip: {
    readonly name: string
    readonly modelLine: string | null
    readonly statusText: string | null
    readonly clockMs: number | null
  }
}

export type NavCoderEntry = {
  readonly kind: "coder" | "reports"
  readonly chainLaneId: string | null
  readonly label: string
  readonly selected: boolean
  readonly disabled: boolean
  readonly state: NavItemUrgency
  readonly watchGrade: ViewerWatchGrade | null
  readonly isWaitingRuling: boolean
  readonly statusText: string | null
  readonly runningPhase: string | null
  readonly tooltip: {
    readonly name: string
    readonly modelLine: string | null
    readonly worktreePath: string | null
    readonly clockMs: number | null
  }
  readonly auditLanes: readonly NavAuditLaneEntry[]
}

export type RunNavigation = {
  readonly shownItem: SelectedItem | null
  readonly shownRoundId: string | null
  readonly shownCoderLaneId: string | null
  readonly isHeld: boolean
  readonly isSeedTry: boolean
  readonly hasCoderBar: boolean
  readonly hasAuditLaneBar: boolean
  readonly showLaneBar: boolean
  readonly coders: readonly NavCoderEntry[]
  readonly auditLanes: readonly NavAuditLaneEntry[]
  readonly rounds: readonly NavRoundItem[]
  readonly showRoundStrip: boolean
  readonly showPhaseRow: boolean
  readonly phaseRowUnits: readonly NavPhaseRowUnit[]
  readonly shownRoundClockMs: number | null
  readonly shownRoundSpanLabel: string
}

const URGENCY_RANK: Record<NavItemUrgency, number> = {
  finished: 0,
  stopped: 1,
  failed: 2,
  running: 3,
  "awaiting-ruling": 4,
}

function moreUrgent(a: NavItemUrgency, b: NavItemUrgency): NavItemUrgency {
  return URGENCY_RANK[b] > URGENCY_RANK[a] ? b : a
}

export function laneDisplayStatus(
  status: ViewerLaneStatus,
  runStatus: RunViewState["status"],
): AnyViewerStatus {
  if (
    isTerminalRunStatus(runStatus) &&
    (status === "in-progress" ||
      status === "building" ||
      status === "auditing" ||
      status === "awaiting-ruling" ||
      status === "built")
  ) {
    return runStatus === "disconnected" ? "disconnected" : "interrupted"
  }
  return status
}

function laneStatusUrgency(
  status: AnyViewerStatus | null,
): NavItemUrgency | null {
  if (status === null) return null
  switch (status) {
    case "awaiting-ruling":
      return "awaiting-ruling"
    case "running":
    case "in-progress":
    case "building":
    case "auditing":
      return "running"
    case "failed":
    case "red-watch":
      return "failed"
    case "needs-ruling":
    case "interrupted":
    case "disconnected":
    case "pending":
      return "stopped"
    case "finished":
    case "built":
      return "finished"
  }
}

/** Map one slot to its urgency state (Decision 7 items 1 and 2). */
export function slotUrgency(slot: SlotState): NavItemUrgency {
  if (slot.status === "running") return "running"
  if (slot.status === "failed") return "failed"
  const watchGrade = resolveSlotWatchGrade(slot)
  if (watchGrade === "red") return "failed"
  if (
    slot.status === "interrupted" ||
    slot.status === "disconnected" ||
    slot.status === "needs-ruling"
  ) {
    return "stopped"
  }
  return "finished"
}

/** Map one ruling entry to its urgency state (Decision 7 items 1, 2 and 4; Decision 8 item 3). */
export function rulingUrgency(entry: RulingEntry): NavItemUrgency {
  switch (entry.status) {
    case "waiting":
      return "awaiting-ruling"
    case "answered":
      return "finished"
    case "no-answer":
    case "disconnected":
      return "stopped"
  }
}

/**
 * Lowercase phase button label (Decision 4 item 1):
 * - Runner steps (`step`) keep their plain slot key without a tag.
 * - Numbered sibling designers (`design`, `plan-design`) keep their slot key
 *   with the capability tag in brackets.
 * - Every other phase uses its lowercase phase name with its capability tag.
 */
export function formatSlotPhaseLabel(slot: SlotState): string {
  if (slot.phase === "step") return slot.slotKey
  const base =
    slot.phase === "design" || slot.phase === "plan-design"
      ? slot.slotKey
      : slot.phase
  const tag = slot.selection?.tag ?? null
  return tag === null ? base : `${base} (${tag})`
}

/** Lowercase button label for a kept audit (without the `kept` badge). */
export function formatKeptPhaseLabel(kept: KeptSlotState): string {
  const tag = kept.selection.tag
  return tag === null ? kept.phase : `${kept.phase} (${tag})`
}

export function roundPillLabel(
  round: RoundViewState | undefined,
  roundId: string,
): string {
  return round?.label ?? roundId
}

function isParallelSiblingPhase(
  phase: ViewerPhase,
): phase is "vet" | "design" | "plan-design" {
  return phase === "vet" || phase === "design" || phase === "plan-design"
}

function buildPhaseRowUnits(
  items: readonly NavPhaseItem[],
): readonly NavPhaseRowUnit[] {
  const units: NavPhaseRowUnit[] = []
  const consumed = new Set<number>()

  for (let i = 0; i < items.length; i += 1) {
    if (consumed.has(i)) continue
    const item = items[i]
    if (item.kind === "slot" && isParallelSiblingPhase(item.phase)) {
      const siblings: NavPhaseItem[] = [item]
      consumed.add(i)
      for (let j = i + 1; j < items.length; j += 1) {
        if (consumed.has(j)) continue
        const other = items[j]
        if (
          other.kind === "slot" &&
          other.phase === item.phase &&
          other.auditor === item.auditor
        ) {
          siblings.push(other)
          consumed.add(j)
        }
      }
      if (siblings.length > 1) {
        units.push({ kind: "parallel", phase: item.phase, items: siblings })
      } else {
        units.push({ kind: "single", item })
      }
    } else {
      consumed.add(i)
      units.push({ kind: "single", item })
    }
  }
  return units
}

function distinctRoundAuditors(
  slots: readonly SlotState[],
  rulings: readonly RulingEntry[],
): readonly number[] {
  const set = new Set<number>()
  for (const slot of slots) {
    if (slot.auditor !== null) set.add(slot.auditor)
  }
  for (const ruling of rulings) {
    if (ruling.auditor !== null) set.add(ruling.auditor)
  }
  return [...set].sort((a, b) => a - b)
}

function hasWaitingRulingOnAuditLane(
  state: RunViewState,
  roundId: string,
  auditor: number | null,
): boolean {
  for (const entry of getWaitingRulings(state)) {
    if (entry.roundId !== roundId) continue
    if (entry.auditor === auditor) return true
  }
  return false
}

function runningPhaseName(slots: readonly SlotState[]): string | null {
  let latest: SlotState | null = null
  for (const slot of slots) {
    if (slot.status !== "running") continue
    if (latest === null || slot.lastStartedSeq > latest.lastStartedSeq) {
      latest = slot
    }
  }
  if (latest === null) return null
  return latest.phase === "step" ? latest.slotKey : latest.phase
}

function itemsUrgency(
  slots: readonly SlotState[],
  rulings: readonly RulingEntry[],
  isWaitingRuling: boolean,
): NavItemUrgency {
  if (isWaitingRuling) return "awaiting-ruling"
  let best: NavItemUrgency = "finished"
  for (const slot of slots) {
    best = moreUrgent(best, slotUrgency(slot))
  }
  for (const ruling of rulings) {
    best = moreUrgent(best, rulingUrgency(ruling))
  }
  return best
}

function latestWatchGrade(
  slots: readonly SlotState[],
): ViewerWatchGrade | null {
  for (let i = slots.length - 1; i >= 0; i -= 1) {
    const grade = resolveSlotWatchGrade(slots[i])
    if (grade !== null) return grade
  }
  return null
}

function buildAuditLanesForRound(
  state: RunViewState,
  roundId: string,
  shownAuditor: number | null,
  now: number,
): readonly NavAuditLaneEntry[] {
  const roundSlots = getRoundSlots(state, roundId)
  const roundRulings = getRoundRulings(state, roundId)
  const auditors = distinctRoundAuditors(roundSlots, roundRulings)
  if (auditors.length < 2) return []

  const roundRunStatus = resolveRoundRunStatus(state, roundId)
  const entries: NavAuditLaneEntry[] = []

  for (const auditor of auditors) {
    const laneSlots = roundSlots.filter((slot) => slot.auditor === auditor)
    const laneRulings = roundRulings.filter(
      (ruling) => ruling.auditor === auditor,
    )
    const isWaitingRuling = hasWaitingRulingOnAuditLane(state, roundId, auditor)
    const urgency = itemsUrgency(laneSlots, laneRulings, isWaitingRuling)
    const facts = state.roundLaneFactsByRound[roundId]?.[`auditor-${auditor}`]
    const modelParts =
      facts !== undefined
        ? [facts.assistant, facts.model, facts.effort].filter(
            (part): part is string => part !== null,
          )
        : []
    const statusText =
      facts !== undefined
        ? statusLabel(laneDisplayStatus(facts.status, roundRunStatus))
        : null
    entries.push({
      kind: "auditor",
      auditor,
      label: `L${auditor}`,
      selected: shownAuditor === auditor,
      state: urgency,
      watchGrade: latestWatchGrade(laneSlots),
      isWaitingRuling,
      runningPhase: runningPhaseName(laneSlots),
      tooltip: {
        name: facts?.label ?? `Auditor ${auditor}`,
        modelLine: modelParts.length > 0 ? modelParts.join(" ") : null,
        statusText,
        clockMs: computeAuditLaneClockMs(state, roundId, auditor, now),
      },
    })
  }

  const sharedSlots = roundSlots.filter((slot) => slot.auditor === null)
  const sharedRulings = roundRulings.filter((ruling) => ruling.auditor === null)
  if (sharedSlots.length > 0 || sharedRulings.length > 0) {
    const isWaitingRuling = hasWaitingRulingOnAuditLane(state, roundId, null)
    const urgency = itemsUrgency(sharedSlots, sharedRulings, isWaitingRuling)
    entries.push({
      kind: "shared",
      auditor: null,
      label: "Σ",
      selected: shownAuditor === null,
      state: urgency,
      watchGrade: latestWatchGrade(sharedSlots),
      isWaitingRuling,
      runningPhase: runningPhaseName(sharedSlots),
      tooltip: {
        name: "Shared phases",
        modelLine: null,
        statusText: null,
        clockMs: computeAuditLaneClockMs(state, roundId, null, now),
      },
    })
  }

  return entries
}

function buildRoundItem(
  state: RunViewState,
  roundId: string,
  shownRoundId: string | null,
): NavRoundItem {
  const round = state.roundsById[roundId]
  const slots = getRoundSlots(state, roundId)
  const rulings = getRoundRulings(state, roundId)
  const visibleKept = getVisibleKeptSlotsForRound(state, roundId)
  const isWaitingRuling = hasWaitingRulingInRound(state, roundId)
  const watchGrade = resolveRoundWatchGrade(state, roundId)
  const urgency = itemsUrgency(slots, rulings, isWaitingRuling)
  const folded =
    round !== undefined &&
    round.phases.length === 1 &&
    visibleKept.length === 0 &&
    slots.length === 1 &&
    rulings.length === 0
      ? {
          slotId: slots[0].slotId,
          slotKey: slots[0].slotKey,
          tag: slots[0].selection?.tag ?? null,
        }
      : null

  return {
    roundId,
    sourceRunId: round?.sourceRunId ?? state.runId,
    label: roundPillLabel(round, roundId),
    title: round?.title ?? roundId,
    selected: roundId === shownRoundId,
    state: urgency,
    watchGrade,
    isWaitingRuling,
    folded,
  }
}

function buildPhaseItemsForShownRound(
  state: RunViewState,
  roundId: string,
  shownItem: SelectedItem,
  hasAuditLaneBar: boolean,
  shownAuditor: number | null,
): readonly NavPhaseItem[] {
  const roundSlots = getRoundSlots(state, roundId)
  const roundRulings = getRoundRulings(state, roundId)
  const toKeptNavItem = (kept: KeptSlotState): NavPhaseItem => ({
    kind: "kept",
    id: `kept:${kept.slotId}`,
    slotId: kept.slotId,
    slotKey: kept.slotKey,
    phase: "audit",
    auditor: kept.auditor,
    label: formatKeptPhaseLabel(kept),
    reportPath: kept.reportPath,
    selected: shownItem.kind === "kept" && shownItem.slotId === kept.slotId,
    state: "finished",
    watchGrade: null,
    isWaitingRuling: false,
  })
  const toSlotNavItem = (slot: SlotState): NavPhaseItem => ({
    kind: "slot",
    id: slot.slotId,
    slotId: slot.slotId,
    slotKey: slot.slotKey,
    phase: slot.phase,
    auditor: slot.auditor,
    label: formatSlotPhaseLabel(slot),
    selected: shownItem.kind === "slot" && shownItem.slotId === slot.slotId,
    state: slotUrgency(slot),
    watchGrade: resolveSlotWatchGrade(slot),
    isWaitingRuling: false,
  })
  const toRulingNavItem = (ruling: RulingEntry): NavPhaseItem => ({
    kind: "ruling",
    id: ruling.id,
    rulingId: ruling.id,
    auditor: ruling.auditor,
    label: "ruling",
    selected: shownItem.kind === "ruling" && shownItem.rulingId === ruling.id,
    state: rulingUrgency(ruling),
    watchGrade: null,
    isWaitingRuling: ruling.status === "waiting",
  })

  const interleave = (
    slots: readonly SlotState[],
    rulings: readonly RulingEntry[],
  ): readonly NavPhaseItem[] => {
    const tagged: Array<{
      readonly seq: number
      readonly item: NavPhaseItem
    }> = [
      ...slots.map((slot) => ({
        seq: slot.startedSeq,
        item: toSlotNavItem(slot),
      })),
      ...rulings.map((ruling) => ({
        seq: ruling.seq,
        item: toRulingNavItem(ruling),
      })),
    ]
    tagged.sort((a, b) => a.seq - b.seq)
    return tagged.map((entry) => entry.item)
  }

  if (hasAuditLaneBar) {
    const laneKept = getVisibleKeptSlotsForLane(state, roundId, shownAuditor)
    const laneSlots = roundSlots.filter((slot) => slot.auditor === shownAuditor)
    const laneRulings = roundRulings.filter(
      (ruling) => ruling.auditor === shownAuditor,
    )
    return [
      ...laneKept.map(toKeptNavItem),
      ...interleave(laneSlots, laneRulings),
    ]
  }

  // One lane or none (Decision 3 item 2): the lone auditor lane's kept and live
  // phases come first, followed by any shared phases and rulings in event order.
  const auditors = distinctRoundAuditors(roundSlots, roundRulings)
  if (auditors.length === 1) {
    const onlyAuditor = auditors[0]
    const laneKept = getVisibleKeptSlotsForLane(state, roundId, onlyAuditor)
    const laneSlots = roundSlots.filter((slot) => slot.auditor === onlyAuditor)
    const laneRulings = roundRulings.filter(
      (ruling) => ruling.auditor === onlyAuditor,
    )
    const sharedSlots = roundSlots.filter((slot) => slot.auditor === null)
    const sharedRulings = roundRulings.filter(
      (ruling) => ruling.auditor === null,
    )
    return [
      ...laneKept.map(toKeptNavItem),
      ...interleave(laneSlots, laneRulings),
      ...interleave(sharedSlots, sharedRulings),
    ]
  }

  const kept = getVisibleKeptSlotsForRound(state, roundId)
  return [...kept.map(toKeptNavItem), ...interleave(roundSlots, roundRulings)]
}

function buildCoderEntry(
  state: RunViewState,
  lane: ChainLaneState,
  shownCoderLaneId: string | null,
  shownRoundAuditLanes: readonly NavAuditLaneEntry[],
  now: number,
): NavCoderEntry {
  const coderRounds = state.roundOrder.filter((roundId) => {
    const round = state.roundsById[roundId]
    return (
      round !== undefined &&
      round.laneId === lane.laneId &&
      hasRoundItems(state, roundId)
    )
  })
  const allCoderSlots: SlotState[] = []
  const currentCoderSlots: SlotState[] = []
  const coderRulings: RulingEntry[] = []
  for (const roundId of coderRounds) {
    for (const slot of getRoundSlots(state, roundId)) {
      allCoderSlots.push(slot)
      if (slot.sourceRunId === state.runId) currentCoderSlots.push(slot)
    }
    coderRulings.push(...getRoundRulings(state, roundId))
  }
  const slotsForState =
    currentCoderSlots.length > 0 ? currentCoderSlots : allCoderSlots

  const isWaitingRuling = getWaitingRulings(state).some(
    (entry) => entry.laneId === lane.laneId,
  )
  const displayStatus: AnyViewerStatus | null = isWaitingRuling
    ? "awaiting-ruling"
    : lane.status !== null
      ? laneDisplayStatus(lane.status, state.status)
      : null
  const statusText = displayStatus !== null ? statusLabel(displayStatus) : null

  let urgency: NavItemUrgency
  if (slotsForState.length > 0 || coderRulings.length > 0) {
    urgency = itemsUrgency(slotsForState, coderRulings, isWaitingRuling)
    const laneOwnUrgency = laneStatusUrgency(displayStatus)
    if (laneOwnUrgency !== null) {
      urgency = moreUrgent(urgency, laneOwnUrgency)
    }
  } else {
    urgency = laneStatusUrgency(displayStatus) ?? "stopped"
  }

  const watchGrade =
    displayStatus === "red-watch" ? "red" : latestWatchGrade(slotsForState)

  const modelParts = [lane.assistant, lane.model, lane.effort].filter(
    (part): part is string => part !== null,
  )
  const selected = shownCoderLaneId === lane.laneId

  return {
    kind: "coder",
    chainLaneId: lane.laneId,
    label: `C${lane.index}`,
    selected,
    disabled: coderRounds.length === 0,
    state: urgency,
    watchGrade,
    isWaitingRuling,
    statusText,
    runningPhase: null,
    tooltip: {
      name: lane.label,
      modelLine: modelParts.length > 0 ? modelParts.join(" ") : null,
      worktreePath: lane.worktreePath,
      clockMs: computeCoderClockMs(state, lane.laneId, now),
    },
    auditLanes: selected ? shownRoundAuditLanes : [],
  }
}

/**
 * Pure navigation projection from events and the one selection: builds the
 * round strip, the two-level lane bar and the phase row without storing them.
 */
export function buildRunNavigation(
  state: RunViewState,
  now: number,
): RunNavigation {
  const shownItem = resolveShownItem(state)
  const shownSlot =
    shownItem?.kind === "slot"
      ? (state.slotsById[shownItem.slotId] ?? null)
      : null
  const shownKept =
    shownItem?.kind === "kept"
      ? (state.keptSlotsById[shownItem.slotId] ?? null)
      : null
  const shownRuling =
    shownItem?.kind === "ruling"
      ? (state.rulings.find((r) => r.id === shownItem.rulingId) ?? null)
      : null
  const shownRoundId =
    shownSlot?.roundId ?? shownKept?.roundId ?? shownRuling?.roundId ?? null
  const shownAuditor =
    shownSlot !== null
      ? shownSlot.auditor
      : shownKept !== null
        ? shownKept.auditor
        : shownRuling !== null
          ? shownRuling.auditor
          : null
  const shownRound =
    shownRoundId !== null ? (state.roundsById[shownRoundId] ?? null) : null

  const chainLanes = state.laneOrder
    .map((id) => state.lanesById[id])
    .filter(
      (lane): lane is ChainLaneState => lane !== undefined && isChainLane(lane),
    )
  const isSeedTry =
    state.commandKind === "file-audit-build" || chainLanes.length > 0
  const hasCoderBar = chainLanes.length >= 2

  const shownCoderLaneId =
    hasCoderBar &&
    shownRound !== null &&
    shownRound.laneId !== null &&
    isChainLaneId(state, shownRound.laneId)
      ? shownRound.laneId
      : null

  const shownRoundAuditLanes =
    shownRoundId !== null
      ? buildAuditLanesForRound(state, shownRoundId, shownAuditor, now)
      : []
  const hasAuditLaneBar = shownRoundAuditLanes.length >= 2

  // Non-chain rounds (try-report rounds in a seed try).
  const reportRoundIds = state.roundOrder.filter((roundId) => {
    const round = state.roundsById[roundId]
    if (round === undefined) return false
    if (!hasRoundItems(state, roundId)) return false
    return round.laneId === null || !isChainLaneId(state, round.laneId)
  })

  const coders: NavCoderEntry[] = []
  if (hasCoderBar) {
    for (const chainLane of chainLanes) {
      coders.push(
        buildCoderEntry(
          state,
          chainLane,
          shownCoderLaneId,
          shownRoundAuditLanes,
          now,
        ),
      )
    }
    if (reportRoundIds.length > 0) {
      const reportSlots: SlotState[] = []
      const reportRulings: RulingEntry[] = []
      for (const roundId of reportRoundIds) {
        reportSlots.push(...getRoundSlots(state, roundId))
        reportRulings.push(...getRoundRulings(state, roundId))
      }
      const reportSelected = shownRound !== null && shownCoderLaneId === null
      const reportWaiting = reportRoundIds.some((id) =>
        hasWaitingRulingInRound(state, id),
      )
      const reportClockMs = reportSlots.reduce(
        (total, slot) =>
          total +
          (state.replayed
            ? computeSlotElapsedMs(state, slot, now)
            : slot.clock.slotMs),
        0,
      )
      coders.push({
        kind: "reports",
        chainLaneId: null,
        label: "Σ",
        selected: reportSelected,
        disabled: false,
        state: itemsUrgency(reportSlots, reportRulings, reportWaiting),
        watchGrade: latestWatchGrade(reportSlots),
        isWaitingRuling: reportWaiting,
        statusText: null,
        runningPhase: runningPhaseName(reportSlots),
        tooltip: {
          name: reportRoundIds.length > 1 ? "Try reports" : "Try report",
          modelLine: null,
          worktreePath: null,
          clockMs: reportClockMs,
        },
        auditLanes: [],
      })
    }
  }

  // Visible rounds for the round strip.
  let visibleRoundIds: readonly string[]
  if (hasCoderBar) {
    if (shownCoderLaneId !== null) {
      visibleRoundIds = state.roundOrder.filter((roundId) => {
        const round = state.roundsById[roundId]
        return (
          round !== undefined &&
          round.laneId === shownCoderLaneId &&
          hasRoundItems(state, roundId)
        )
      })
    } else if (shownRound !== null) {
      visibleRoundIds = reportRoundIds
    } else {
      visibleRoundIds = []
    }
  } else {
    visibleRoundIds = state.roundOrder.filter((roundId) =>
      hasRoundItems(state, roundId),
    )
  }

  const rounds = visibleRoundIds.map((roundId) =>
    buildRoundItem(state, roundId, shownRoundId),
  )
  const selectedRoundItem =
    shownRoundId !== null
      ? (rounds.find((item) => item.roundId === shownRoundId) ?? null)
      : null
  const isSelectedRoundFolded =
    selectedRoundItem?.folded !== null &&
    selectedRoundItem?.folded !== undefined

  const phaseItems =
    shownRoundId !== null && shownItem !== null && !isSelectedRoundFolded
      ? buildPhaseItemsForShownRound(
          state,
          shownRoundId,
          shownItem,
          hasAuditLaneBar,
          shownAuditor,
        )
      : []
  const phaseRowUnits = buildPhaseRowUnits(phaseItems)

  const shownRoundClockMs =
    shownRoundId !== null ? computeRoundClockMs(state, shownRoundId, now) : null
  const shownRoundSpanLabel = shownRound?.spanLabel ?? "round"

  return {
    shownItem,
    shownRoundId,
    shownCoderLaneId,
    isHeld: state.selection.mode === "held",
    isSeedTry,
    hasCoderBar,
    hasAuditLaneBar,
    showLaneBar: hasCoderBar || hasAuditLaneBar,
    coders,
    auditLanes: hasCoderBar ? [] : shownRoundAuditLanes,
    rounds,
    showRoundStrip: rounds.length > 0,
    showPhaseRow: phaseRowUnits.length > 0,
    phaseRowUnits,
    shownRoundClockMs,
    shownRoundSpanLabel,
  }
}
