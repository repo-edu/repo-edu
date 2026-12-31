import type {
  ViewerLaneStatus,
  ViewerPhase,
  ViewerWatchGrade,
} from "@repo-edu/audit-round/viewer-protocol"
import { formatElapsedMs } from "./format.js"
import {
  type ChainLaneState,
  computeAuditLaneClockMs,
  computeCoderClockMs,
  computeRoundClockMs,
  getRoundRulings,
  getRoundSlots,
  getRunSections,
  getVisibleKeptSlotsForRound,
  hasRoundItems,
  isChainLane,
  isChainLaneId,
  isTerminalRunStatus,
  type LaneFacts,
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

type Chip = {
  readonly id: string
  readonly label: string
  readonly tooltip: string
  readonly selected: boolean
  readonly state: NavItemUrgency
  readonly watchGrade: ViewerWatchGrade | null
}

type Stage = Chip & {
  readonly kind: "stage"
  readonly earlier: boolean
  readonly openInCol2: boolean
  readonly foldedSlotId: string | null
}

type Phase = ViewerPhase | "ruling"
type PhaseChip = Chip & {
  readonly kind: "slot" | "kept" | "ruling"
  readonly phase: Phase
  readonly auditor: number | null
}

export type NavChip = Stage | PhaseChip

type Row = {
  readonly label: string | null
  readonly cells: readonly (readonly NavChip[])[]
}

export type NavConnector = {
  readonly kind: "fork" | "join"
  readonly width: number
  readonly centres: readonly number[]
  readonly stretch: boolean
}

export type NavRow = {
  readonly key: string
  readonly label: string | null
  readonly connector: NavConnector | null
  readonly cells: readonly {
    readonly key: string | undefined
    readonly items: readonly NavChip[]
    readonly stem: boolean
    readonly through: boolean
  }[]
}

export type NavStageColumn = {
  readonly coderCount: number
  readonly sections: readonly {
    readonly key: string
    readonly heading: string | null
    readonly restart: boolean
    readonly rows: readonly NavRow[]
  }[]
}

export type NavPhaseGraph = {
  readonly rows: readonly NavRow[]
  readonly trackWidths: readonly number[]
  readonly width: number
  readonly contentWidth: number
  readonly scroll: boolean
}

export type RunNavigation = {
  readonly shownItem: SelectedItem | null
  readonly shownRoundId: string | null
  readonly isHeld: boolean
  readonly stageColumn: NavStageColumn
  readonly phaseGraph: NavPhaseGraph | null
  readonly shownRoundClockMs: number | null
  readonly shownRoundSpanLabel: string
  readonly clockLabel: string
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

function laneDisplayStatus(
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

/** Map one slot to its urgency state (Decision 7 items 1 and 2). */
function slotUrgency(slot: SlotState): NavItemUrgency {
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
function rulingUrgency(entry: RulingEntry): NavItemUrgency {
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

const phaseLabels: Record<Phase, string> = {
  audit: "Audit",
  vet: "Vet",
  rebut: "Rebut",
  rule: "Rule",
  merge: "Merge",
  ruling: "Ruling",
  fix: "Fix",
  watch: "Watch",
  implement: "Impl",
  close: "Close",
  design: "Design",
  "plan-design": "Design",
  pick: "Pick",
  "plan-pick": "Pick",
  "try-report": "Report",
  step: "Step",
}

const rulingLabels: Record<RulingEntry["status"], string> = {
  waiting: "waiting",
  answered: "answered",
  "no-answer": "no answer",
  disconnected: "stopped",
}

function summary(...parts: (string | null | undefined)[]): string {
  return parts.filter(Boolean).join(" · ")
}

function laneSummary(
  name: string,
  facts: LaneFacts | undefined,
  status: RunViewState["status"],
  elapsed: number | null,
  waiting = false,
): string {
  return summary(
    facts?.label ?? name,
    facts &&
      [facts.assistant, facts.model, facts.effort].filter(Boolean).join(" "),
    waiting
      ? "awaiting ruling"
      : facts && statusLabel(laneDisplayStatus(facts.status, status)),
    facts?.worktreePath,
    elapsed === null ? null : formatElapsedMs(elapsed),
  )
}

function coderSummary(
  state: RunViewState,
  lane: ChainLaneState,
  section: number,
  now: number,
): string {
  const waiting = state.rulings.some(
    (entry) =>
      entry.status === "waiting" &&
      entry.laneId === lane.laneId &&
      state.roundsById[entry.roundId].sectionIndex === section,
  )
  return laneSummary(
    `Coder ${lane.index}`,
    lane.factsBySection[section],
    state.status,
    computeCoderClockMs(state, lane.laneId, section, now),
    waiting,
  )
}

function buildRoundItem(
  state: RunViewState,
  round: RoundViewState,
  selected: boolean,
  grid: boolean,
  coder: string | undefined,
  now: number,
) {
  const { roundId, label, title, spanLabel } = round
  const slots = getRoundSlots(state, roundId)
  const rulings = getRoundRulings(state, roundId)
  const folded =
    round.phases.length === 1 &&
    slots.length === 1 &&
    rulings.length === 0 &&
    getVisibleKeptSlotsForRound(state, roundId).length === 0
  const watchGrade = resolveRoundWatchGrade(state, roundId)
  const elapsed = computeRoundClockMs(state, roundId, now)
  let urgency: NavItemUrgency = "finished"
  for (const slot of slots) urgency = moreUrgent(urgency, slotUrgency(slot))
  for (const ruling of rulings)
    urgency = moreUrgent(urgency, rulingUrgency(ruling))
  const item: Stage = {
    kind: "stage",
    id: roundId,
    earlier: round.sourceRunId !== state.runId,
    selected,
    state: urgency,
    watchGrade,
    openInCol2: !grid || !folded,
    foldedSlotId: grid && folded ? slots[0].slotId : null,
    label: !grid ? label : folded ? (slots[0].selection?.tag ?? label) : "›",
    tooltip: summary(
      label,
      title,
      elapsed === null ? null : `${spanLabel} ${formatElapsedMs(elapsed)}`,
      watchGrade && `watch ${watchGrade}`,
      coder,
    ),
  }
  return { round, item, folded }
}

type RoundItem = ReturnType<typeof buildRoundItem>

function stageRows(
  stages: readonly RoundItem[],
  lanes: readonly ChainLaneState[],
): Row[] {
  if (lanes.length < 2) {
    return stages.map(({ item }) => ({ label: null, cells: [[item]] }))
  }
  // Round IDs count the whole run. Only the displayed round number orders
  // one coder's rounds against those of a faster or slower coder.
  const rows = new Map<string, Stage[][]>()
  const reports: Row[] = []
  for (const { round, item } of stages) {
    const index = lanes.findIndex((lane) => lane.laneId === round.laneId)
    if (index < 0) {
      reports.push({ label: round.label, cells: [[item]] })
      continue
    }
    const cells = rows.get(round.label) ?? lanes.map((): Stage[] => [])
    cells[index].push(item)
    rows.set(round.label, cells)
  }
  const position = (label: string) =>
    label === "Build" ? 0 : Number(label.slice("Round ".length))
  return [
    ...[...rows]
      .sort(([a], [b]) => position(a) - position(b))
      .map(([label, cells]) => ({ label, cells })),
    ...reports,
  ]
}

function buildStages(
  state: RunViewState,
  shownRoundId: string | null,
  now: number,
) {
  const lanes = state.laneOrder
    .map((id) => state.lanesById[id])
    .filter(isChainLane)
  const headings = getRunSections(state)
  const groups: RoundItem[][] = []
  let shown: RoundItem | undefined
  for (const id of state.roundOrder) {
    if (!hasRoundItems(state, id)) continue
    const round = state.roundsById[id]
    const lane =
      round.laneId === null ? undefined : state.lanesById[round.laneId]
    const coder =
      lane?.kind === "chain"
        ? coderSummary(state, lane, round.sectionIndex, now)
        : undefined
    const stage = buildRoundItem(
      state,
      round,
      id === shownRoundId,
      lanes.length >= 2,
      coder,
      now,
    )
    if (stage.item.selected) shown = stage
    const group = groups.at(-1)
    if (
      group &&
      group[0].round.sourceRunId === round.sourceRunId &&
      group[0].round.sectionIndex === round.sectionIndex
    )
      group.push(stage)
    else groups.push([stage])
  }

  const sections = groups.map((group, index) => {
    const previous = groups[index - 1]?.[0].round
    const { roundId, sourceRunId, sectionIndex } = group[0].round
    return {
      key: roundId,
      heading:
        previous?.sectionIndex === sectionIndex
          ? null
          : (headings[sectionIndex]?.text ?? null),
      restart: previous !== undefined && previous.sourceRunId !== sourceRunId,
      rows: connectRows(
        stageRows(group, lanes),
        lanes.map(() => 44),
      ),
    }
  })
  return { stageColumn: { coderCount: lanes.length, sections }, shown }
}

function phaseRows(
  state: RunViewState,
  stage: RoundItem,
  shown: SelectedItem,
  now: number,
): Row[] {
  const { roundId } = stage.round
  const slots = getRoundSlots(state, roundId)
  const auditors = [
    ...new Set(
      slots.flatMap((slot) => (slot.auditor === null ? [] : [slot.auditor])),
    ),
  ].sort((a, b) => a - b)
  const lane = (auditor: number | null) => {
    const facts =
      auditor === null
        ? undefined
        : state.roundLaneFactsByRound[roundId]?.[`auditor-${auditor}`]
    return laneSummary(
      auditor === null
        ? auditors.length
          ? "Shared phases"
          : ""
        : `Auditor ${auditor}`,
      facts,
      resolveRoundRunStatus(state, roundId),
      computeAuditLaneClockMs(state, roundId, auditor, now),
    )
  }
  const kept = getVisibleKeptSlotsForRound(state, roundId).map(
    (slot): PhaseChip => ({
      kind: "kept",
      id: slot.slotId,
      phase: "audit",
      auditor: slot.auditor,
      label: slot.selection.tag ?? "audit",
      tooltip: summary(
        "Audit",
        slot.selection.tag,
        `Kept from an earlier run (${slot.reportPath})`,
        lane(slot.auditor),
      ),
      selected: shown.kind === "kept" && shown.slotId === slot.slotId,
      state: "finished",
      watchGrade: null,
    }),
  )
  const live = slots.map((slot): PhaseChip & { seq: number } => {
    const { phase, selection, slotKey, auditor } = slot
    const tag = selection?.tag ?? phase
    const label =
      phase === "step"
        ? slotKey
        : phase === "design" || phase === "plan-design"
          ? `#${slotKey.slice(phase.length + 1)} ${tag}`
          : tag
    const watchGrade = resolveSlotWatchGrade(slot)
    return {
      seq: slot.startedSeq,
      kind: "slot",
      id: slot.slotId,
      phase,
      auditor,
      label,
      tooltip: summary(
        phaseLabels[phase],
        label,
        statusLabel(slot.status),
        watchGrade,
        lane(auditor),
      ),
      selected: shown.kind === "slot" && shown.slotId === slot.slotId,
      state: slotUrgency(slot),
      watchGrade,
    }
  })
  const rulings = getRoundRulings(state, roundId).map(
    (entry): PhaseChip & { seq: number } => ({
      seq: entry.seq,
      kind: "ruling",
      id: entry.id,
      phase: "ruling",
      auditor: null,
      label: rulingLabels[entry.status],
      tooltip: summary(
        "Ruling",
        rulingLabels[entry.status],
        entry.ruling.title,
        lane(null),
      ),
      selected: shown.kind === "ruling" && shown.rulingId === entry.id,
      state: rulingUrgency(entry),
      watchGrade: null,
    }),
  )

  // Parallel reviews can arrive out of order. Shared work, including
  // repeated rulings and runner steps, follows the order it first appeared.
  const items = [
    ...kept,
    ...[...live, ...rulings].sort((a, b) => a.seq - b.seq),
  ]
  const rows: Row[] = []
  for (const phase of ["audit", "vet", "rebut", "rule"] as const) {
    const cells = auditors.map((auditor) =>
      items.filter((item) => item.phase === phase && item.auditor === auditor),
    )
    if (cells.some((cell) => cell.length))
      rows.push({ label: stage.folded ? null : phaseLabels[phase], cells })
  }
  const siblings = new Map<Phase, PhaseChip[]>()
  for (const item of items) {
    if (item.auditor !== null) continue
    const group = siblings.get(item.phase)
    if (group) {
      group.push(item)
      continue
    }
    const cell = [item]
    if (
      item.phase === "vet" ||
      item.phase === "design" ||
      item.phase === "plan-design"
    ) {
      siblings.set(item.phase, cell)
    }
    rows.push({
      label: stage.folded ? null : phaseLabels[item.phase],
      cells: [cell],
    })
  }
  return rows
}

export const phaseLabelWidth = 56
export const trackGap = 6

export function siblingWidth(chips: readonly NavChip[]): number {
  const first = chips[0]
  return first.kind !== "stage" && first.phase === "vet" ? 40 : 56
}

function phaseGraph(rows: readonly Row[]): NavPhaseGraph {
  const count = Math.max(1, ...rows.map((row) => row.cells.length))
  const trackWidths = Array<number>(count).fill(58)
  for (const row of rows) {
    row.cells.forEach((items, i) => {
      if (items.length < 2) return
      const required =
        items.length * siblingWidth(items) + (items.length - 1) * 2 + 6
      trackWidths[i] = Math.max(trackWidths[i], required)
    })
  }
  // Each track takes half the gap on either side. The outer halves
  // overlap the label gap and end padding, leaving only internal gaps.
  const pitches = trackWidths.map((width) => width + trackGap)
  const required = phaseLabelWidth + 8 + pitches.reduce((a, b) => a + b, 0)
  return {
    rows: connectRows(rows, pitches),
    trackWidths,
    width: Math.min(400, Math.max(196, required)),
    contentWidth: required,
    scroll: required > 400,
  }
}

function bracket(
  kind: "join" | "fork",
  widths: readonly number[],
  active?: readonly boolean[],
): NavConnector {
  const centres: number[] = []
  let width = 0
  for (const [index, pitch] of widths.entries()) {
    if (!active || active[index]) centres.push(width + pitch / 2)
    width += pitch
  }
  return { kind, centres, width, stretch: active !== undefined }
}

function connectRows(
  rows: readonly Row[],
  pitches: readonly number[],
): NavRow[] {
  // A track ends at its last chip unless a later row joins the branches.
  // Empty cells above the first chip never acquire a stem.
  const first = pitches.map((_, i) =>
    rows.findIndex((row) => row.cells.length > 1 && row.cells[i].length > 0),
  )
  const last = pitches.map((_, i) =>
    rows.findLastIndex(
      (row) => row.cells.length === 1 || row.cells[i].length > 0,
    ),
  )
  return rows.map(({ label, cells }, index) => {
    const previous = rows[index - 1]
    let connector: NavConnector | null = null
    if (previous && cells.length === 1) {
      if (previous.cells.length > 1) {
        connector = bracket(
          "join",
          pitches,
          first.map((start) => start >= 0),
        )
      } else {
        const before = previous.cells[0]
        const after = cells[0]
        const group = before.length > 1 ? before : after
        if (group.length > 1) {
          connector = bracket(
            group === before ? "join" : "fork",
            group.map(() => siblingWidth(group) + 2),
          )
        }
      }
    }
    return {
      key: cells.flat()[0].id,
      label,
      connector,
      cells: cells.map((items, i) => {
        const stem =
          connector === null &&
          (cells.length === 1
            ? index > 0
            : first[i] >= 0 && first[i] < index && last[i] >= index)
        const key = items[0]?.id ?? rows[first[i]]?.cells[i][0].id
        return { key, items, stem, through: stem && items.length === 0 }
      }),
    }
  })
}

/** Both columns are views of the same selection, including during replay. */
export function buildRunNavigation(
  state: RunViewState,
  now: number,
): RunNavigation {
  const shownItem = resolveShownItem(state)
  const shownRoundId =
    shownItem?.kind === "slot"
      ? state.slotsById[shownItem.slotId].roundId
      : shownItem?.kind === "kept"
        ? state.keptSlotsById[shownItem.slotId].roundId
        : (state.rulings.find((entry) => entry.id === shownItem?.rulingId)
            ?.roundId ?? null)
  const { stageColumn, shown } = buildStages(state, shownRoundId, now)
  const spanLabel = shown?.round.spanLabel ?? "round"
  return {
    shownItem,
    shownRoundId,
    isHeld: state.selection.mode === "held",
    stageColumn,
    phaseGraph:
      shown && shownItem && shown.item.openInCol2
        ? phaseGraph(phaseRows(state, shown, shownItem, now))
        : null,
    shownRoundClockMs:
      shownRoundId === null
        ? null
        : computeRoundClockMs(state, shownRoundId, now),
    shownRoundSpanLabel: spanLabel,
    clockLabel:
      shown && isChainLaneId(state, shown.round.laneId)
        ? shown.round.label
        : spanLabel,
  }
}
