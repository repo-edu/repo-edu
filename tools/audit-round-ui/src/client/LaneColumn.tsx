import type {
  ViewerLaneStatus,
  ViewerWatchGrade,
} from "@repo-edu/audit-round/viewer-protocol"
import {
  Button,
  cn,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@repo-edu/ui"
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  GitBranch,
  RotateCcw,
} from "@repo-edu/ui/components/icons"
import { type Dispatch, Fragment, type ReactNode, useState } from "react"
import { formatContext, formatElapsedMs, pathBasename } from "./format.js"
import {
  CONVERGING_CONTAINER_KEY,
  type ContainerState,
  computeLaneClockMs,
  computeRunPaneClockMs,
  computeSlotElapsedMs,
  getVisibleKeptSlotsForPane,
  hasChainWaitingRulingInRound,
  isChainLane,
  isSlotAutoFollow,
  isTerminalRunStatus,
  isWaitingRulingOnPane,
  isWaitingRulingOnSlot,
  type KeptSlotState,
  keptSlotLabel,
  type LaneState,
  type PhaseGroup,
  phaseGroupLabel,
  type RoundViewState,
  type RunViewAction,
  type RunViewState,
  resolveKeptAuditLinkedSlot,
  resolveLaneIdentityForRound,
  resolvePhaseGroupWatchGrade,
  resolveRoundRunStatus,
  resolveRoundWatchGrade,
  resolveVisibleRunPane,
  resolveVisibleSelection,
  type SlotState,
} from "./run-reducer.js"
import { KeptSlotPane, SlotPane } from "./SlotPane.js"
import {
  type AnyViewerStatus,
  StatusBadge,
  watchGradeStyles,
} from "./StatusBadge.js"

export function roundPillLabel(
  round: RoundViewState | undefined,
  roundId: string,
): string {
  return round?.label ?? roundId
}

function phaseGroupDotClass(group: PhaseGroup, state: RunViewState): string {
  const slots = group.slotIds
    .map((id) => state.slotsById[id])
    .filter((slot) => slot !== undefined)
  if (slots.some((slot) => isWaitingRulingOnSlot(state, slot))) {
    return "bg-warning animate-pulse"
  }
  if (slots.some((slot) => slot.status === "running")) {
    return "bg-primary animate-pulse"
  }
  if (slots.some((slot) => slot.status === "failed")) {
    return "bg-destructive"
  }
  if (slots.some((slot) => slot.status === "needs-ruling")) {
    return "bg-warning"
  }
  const watchGrade = resolvePhaseGroupWatchGrade(state, group)
  if (watchGrade !== null) {
    return watchGradeStyles(watchGrade).dot
  }
  if (slots.length > 0 && slots.every((slot) => slot.status === "finished")) {
    return "bg-success"
  }
  return "bg-muted-foreground"
}

function phaseTotalMs(
  state: RunViewState,
  groups: readonly PhaseGroup[],
  now: number,
): number {
  // The round clock also includes the parallel work above this row.
  let total = 0
  for (const group of groups) {
    for (const id of group.slotIds) {
      const slot = state.slotsById[id]
      total += state.replayed
        ? computeSlotElapsedMs(state, slot, now)
        : slot.clock.slotMs
    }
  }
  return total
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

export type FoldedSinglePhase = {
  readonly group: PhaseGroup
  readonly slot: SlotState
}

export function resolveChainFoldedSinglePhase(
  state: RunViewState,
  container: ContainerState,
  roundId: string,
  laneId: string,
): FoldedSinglePhase | null {
  const round = state.roundsById[roundId]
  if (round === undefined || round.phases.length !== 1) return null
  if (getVisibleKeptSlotsForPane(state, roundId, laneId).length > 0) {
    return null
  }
  const groups = container.phaseGroupsByRound[roundId]
  if (groups === undefined || groups.length !== 1) return null
  const group = groups[0]
  if (group.slotIds.length !== 1) return null
  const slot = state.slotsById[group.slotIds[0]]
  if (slot === undefined) return null
  return { group, slot }
}

export function resolveRunRoundFoldedSinglePhase(
  state: RunViewState,
  roundId: string,
): FoldedSinglePhase | null {
  const round = state.roundsById[roundId]
  if (round === undefined || round.phases.length !== 1) return null
  const panes = state.runRoundPanes[roundId]
  if (panes === undefined) return null
  let onlyGroup: PhaseGroup | null = null
  let onlyPaneKey: string | null = null
  for (const [paneKey, pane] of Object.entries(panes)) {
    for (const group of pane.phaseGroups) {
      if (onlyGroup !== null) return null
      onlyGroup = group
      onlyPaneKey = paneKey
    }
  }
  if (onlyGroup === null || onlyGroup.slotIds.length !== 1) return null
  const onlyLaneId =
    onlyPaneKey === null || onlyPaneKey === CONVERGING_CONTAINER_KEY
      ? null
      : onlyPaneKey
  if (getVisibleKeptSlotsForPane(state, roundId, onlyLaneId).length > 0) {
    return null
  }
  const slot = state.slotsById[onlyGroup.slotIds[0]]
  if (slot === undefined) return null
  return { group: onlyGroup, slot }
}

export type RoundStripItem = {
  readonly roundId: string
  readonly sourceRunId: string
  readonly label: string
  readonly title: string
  readonly selected: boolean
  readonly folded: FoldedSinglePhase | null
  readonly isWaitingRuling: boolean
  readonly watchGrade: ViewerWatchGrade | null
}

type RoundPhaseStripProps = {
  readonly ariaLabel: string
  readonly stripScope?: "run" | "lane"
  readonly state: RunViewState
  readonly rounds: readonly RoundStripItem[]
  readonly phaseRoundId: string | null
  readonly keptSlots?: readonly KeptSlotState[]
  readonly phaseGroups: readonly PhaseGroup[]
  readonly phaseElapsedMs?: number
  readonly selectedGroupKey: string | null
  readonly onSelectRound?: (roundId: string) => void
  readonly onSelectPhase?: (roundId: string, groupKey: string) => void
  readonly trailing?: ReactNode
}

function keepSelectedRoundVisible(button: HTMLButtonElement | null) {
  const rounds = button?.parentElement
  if (!button || !rounds) return

  // The first notification reveals the selection. Later ones cover changes
  // to the selected label or the width available for rounds.
  const observer = new ResizeObserver(() => {
    button.scrollIntoView({ block: "nearest", inline: "nearest" })
  })
  observer.observe(rounds)
  observer.observe(button)
  return () => observer.disconnect()
}

export function RoundPhaseStrip({
  ariaLabel,
  stripScope,
  state,
  rounds,
  phaseRoundId,
  keptSlots = [],
  phaseGroups,
  phaseElapsedMs,
  selectedGroupKey,
  onSelectRound,
  onSelectPhase,
  trailing,
}: RoundPhaseStripProps) {
  const isRunStrip = stripScope === "run"
  const showPhaseButtons = phaseRoundId !== null && phaseGroups.length > 0

  const phaseRow = showPhaseButtons ? (
    <fieldset
      aria-label="Phases"
      className={cn(
        "flex min-w-0 items-center gap-1 px-2.5 py-1",
        isRunStrip ? "overflow-x-auto scrollbar-none" : "flex-wrap",
      )}
    >
      {keptSlots.map((kept) => {
        const selected = selectedGroupKey === kept.slotKey
        const label = keptSlotLabel(kept)
        return (
          <Button
            key={`kept:${kept.slotId}`}
            type="button"
            size="xs"
            variant={selected ? "selection" : "ghost"}
            aria-pressed={selected}
            data-phase-pill={`${phaseRoundId}::${kept.slotKey}`}
            data-kept-slot={kept.slotId}
            title={`Kept from an earlier run (${kept.reportPath})`}
            onClick={() => onSelectPhase?.(phaseRoundId, kept.slotKey)}
          >
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-success"
            />
            <span className="font-mono text-[11px]">{label}</span>
          </Button>
        )
      })}

      {phaseGroups.map((group) => {
        const selected = selectedGroupKey === group.groupKey
        const label = phaseGroupLabel(group, state)
        const watchGrade = resolvePhaseGroupWatchGrade(state, group)
        const gradeStyle =
          watchGrade !== null ? watchGradeStyles(watchGrade) : null
        return (
          <Button
            key={group.groupKey}
            type="button"
            size="xs"
            variant={selected ? "selection" : "ghost"}
            aria-pressed={selected}
            data-phase-pill={`${phaseRoundId}::${group.groupKey}`}
            data-watch-grade={watchGrade ?? undefined}
            className={gradeStyle?.chipRing || undefined}
            onClick={() => onSelectPhase?.(phaseRoundId, group.groupKey)}
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                phaseGroupDotClass(group, state),
              )}
            />
            <span className="font-mono text-[11px]">
              {label}
              {watchGrade !== null && gradeStyle !== null && (
                <span className={cn("ml-1 font-semibold", gradeStyle.text)}>
                  · {watchGrade}
                </span>
              )}
            </span>
          </Button>
        )
      })}
      {phaseElapsedMs !== undefined && (
        <span
          data-phase-clock={phaseRoundId}
          title="Total assistant time for these phases"
          className="ml-auto shrink-0 whitespace-nowrap font-mono text-[11px] font-medium text-foreground"
        >
          total {formatElapsedMs(phaseElapsedMs)}
        </span>
      )}
    </fieldset>
  ) : null

  const roundRow =
    rounds.length > 0 || trailing !== undefined ? (
      <div
        className={cn(
          "flex min-w-0 items-center justify-between gap-2 px-2.5 py-1",
          !isRunStrip && "flex-wrap",
        )}
      >
        {rounds.length > 0 && (
          <fieldset
            aria-label="Rounds"
            className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto scrollbar-none"
          >
            {rounds.map((item, index) => {
              const foldedTag = item.folded?.slot.selection?.tag ?? null
              const isEarlier = item.sourceRunId !== state.runId
              const showRestartMark =
                index > 0 && rounds[index - 1].sourceRunId !== item.sourceRunId
              return (
                <Fragment key={item.roundId}>
                  {showRestartMark && (
                    <span
                      data-restart-mark="true"
                      title="Restarted run"
                      className="mx-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground select-none"
                    >
                      <RotateCcw aria-hidden="true" className="size-2.5" />
                      <span>restart</span>
                    </span>
                  )}
                  <Button
                    ref={item.selected ? keepSelectedRoundVisible : undefined}
                    type="button"
                    size="xs"
                    variant={item.selected ? "selection" : "ghost"}
                    aria-pressed={item.selected}
                    data-round-pill={item.roundId}
                    data-earlier-round={isEarlier ? "true" : undefined}
                    data-phase-pill={
                      item.folded !== null
                        ? `${item.roundId}::${item.folded.group.groupKey}`
                        : undefined
                    }
                    data-awaiting-ruling={
                      item.isWaitingRuling ? "true" : undefined
                    }
                    data-watch-grade={item.watchGrade ?? undefined}
                    className={
                      item.isWaitingRuling
                        ? "ring-1 ring-inset ring-warning/70"
                        : item.watchGrade === "red"
                          ? "ring-1 ring-inset ring-destructive/60"
                          : undefined
                    }
                    title={
                      item.watchGrade !== null
                        ? `${item.title} · watch ${item.watchGrade}`
                        : item.title
                    }
                    onClick={() => onSelectRound?.(item.roundId)}
                  >
                    {item.folded !== null ? (
                      <>
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 rounded-full",
                            item.isWaitingRuling
                              ? "bg-warning animate-pulse"
                              : phaseGroupDotClass(item.folded.group, state),
                          )}
                        />
                        <span className="font-mono text-[11px]">
                          {foldedTag === null
                            ? item.label
                            : `${item.label} (${foldedTag})`}
                        </span>
                      </>
                    ) : (
                      <>
                        {item.isWaitingRuling && (
                          <span
                            aria-hidden="true"
                            className="size-1.5 rounded-full bg-warning animate-pulse"
                          />
                        )}
                        {!item.isWaitingRuling && item.watchGrade !== null && (
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-1.5 rounded-full",
                              watchGradeStyles(item.watchGrade).dot,
                            )}
                          />
                        )}
                        {item.label}
                      </>
                    )}
                  </Button>
                </Fragment>
              )
            })}
          </fieldset>
        )}
        {trailing !== undefined && (
          <div className="flex shrink-0 items-center gap-1">{trailing}</div>
        )}
      </div>
    ) : null

  return (
    <nav
      aria-label={ariaLabel}
      data-strip-scope={stripScope}
      className="flex shrink-0 flex-col divide-y border-b bg-muted/30"
    >
      {roundRow}
      {phaseRow}
    </nav>
  )
}

type LaneColumnProps = {
  readonly state: RunViewState
  readonly lane: LaneState | null
  readonly roundId?: string | null
  readonly now: number
  readonly isMultiColumn: boolean
  readonly hideHeader?: boolean
  readonly hideStrip?: boolean
  readonly dispatch: Dispatch<RunViewAction>
}

export function LaneColumn({
  state,
  lane,
  roundId = null,
  now,
  isMultiColumn,
  hideHeader = false,
  hideStrip = false,
  dispatch,
}: LaneColumnProps) {
  const [showNotices, setShowNotices] = useState(false)
  const chainLane = lane !== null && isChainLane(lane) ? lane : null
  const runLane = lane !== null && !isChainLane(lane) ? lane : null
  const containerKey = lane !== null ? lane.laneId : CONVERGING_CONTAINER_KEY
  const laneId = lane?.laneId ?? null

  const chainVisible =
    chainLane !== null
      ? resolveVisibleSelection(state, chainLane.container, chainLane.laneId)
      : null
  const runVisible =
    chainLane === null && roundId !== null
      ? resolveVisibleRunPane(state, roundId, laneId)
      : null

  const visibleRoundId =
    chainLane !== null ? (chainVisible?.roundId ?? null) : roundId
  const visibleGroup =
    chainLane !== null
      ? (chainVisible?.group ?? null)
      : (runVisible?.group ?? null)
  const visibleKeptSlot =
    chainLane !== null
      ? (chainVisible?.keptSlot ?? null)
      : (runVisible?.keptSlot ?? null)
  const keptLinkedSlot =
    visibleKeptSlot !== null
      ? resolveKeptAuditLinkedSlot(state, visibleKeptSlot)
      : null

  const runPane =
    chainLane === null && roundId !== null
      ? state.runRoundPanes[roundId]?.[containerKey]
      : undefined
  const runRoundFacts =
    runLane !== null && roundId !== null
      ? state.roundLaneFactsByRound[roundId]?.[runLane.laneId]
      : undefined
  const roundRunStatus = resolveRoundRunStatus(state, roundId)

  const chainHasWaitingRuling =
    chainLane !== null &&
    state.waitingRulings.some((entry) => entry.laneId === chainLane.laneId)

  const laneHasWaitingRuling =
    chainLane !== null
      ? state.waitingRulings.some(
          (entry) =>
            entry.laneId === chainLane.laneId &&
            (visibleRoundId === null || entry.roundId === visibleRoundId),
        )
      : roundId !== null && isWaitingRulingOnPane(state, roundId, laneId)

  const headerStatus: AnyViewerStatus | null =
    chainLane !== null
      ? chainHasWaitingRuling
        ? "awaiting-ruling"
        : chainLane.status !== null
          ? laneDisplayStatus(chainLane.status, state.status)
          : null
      : laneHasWaitingRuling
        ? "awaiting-ruling"
        : runRoundFacts !== undefined
          ? laneDisplayStatus(runRoundFacts.status, roundRunStatus)
          : null

  const showHeader = !hideHeader && lane !== null

  // An audit lane spans several assistants. Each phase shows its own model and context.
  const headerDetails =
    runLane?.kind === "default"
      ? resolveLaneIdentityForRound(state, runLane.laneId, roundId)
      : chainLane
  const headerTitle =
    runLane?.kind === "auditor"
      ? `Audit lane ${runLane.index}`
      : (headerDetails?.label ?? "Converging phases")

  const modelMeta =
    showHeader && headerDetails !== null
      ? [headerDetails.assistant, headerDetails.model, headerDetails.effort]
          .filter((part): part is string => part !== null)
          .join(" ")
      : ""

  const worktreePath = headerDetails?.worktreePath ?? null

  const laneClockMs = showHeader
    ? chainLane !== null
      ? computeLaneClockMs(state, chainLane.container, chainLane.laneId, now)
      : roundId !== null
        ? computeRunPaneClockMs(state, roundId, laneId, now)
        : null
    : null

  const contextLabel =
    showHeader && headerDetails !== null
      ? formatContext(
          chainLane !== null
            ? chainLane.container.latestContext
            : (runPane?.latestContext ?? null),
        )
      : null

  const chainVisibleRoundIds =
    chainLane !== null
      ? chainLane.container.roundIds.filter(
          (id) => (chainLane.container.phaseGroupsByRound[id]?.length ?? 0) > 0,
        )
      : []
  const hasChainRoundStrip = chainVisibleRoundIds.length > 0
  const chainSelectedFolded =
    chainLane !== null && hasChainRoundStrip && visibleRoundId !== null
      ? resolveChainFoldedSinglePhase(
          state,
          chainLane.container,
          visibleRoundId,
          chainLane.laneId,
        ) !== null
      : false

  const chainRoundItems: readonly RoundStripItem[] =
    chainLane !== null && hasChainRoundStrip
      ? chainVisibleRoundIds.map((id) => {
          const round = state.roundsById[id]
          return {
            roundId: id,
            sourceRunId: round?.sourceRunId ?? state.runId,
            label: roundPillLabel(round, id),
            title: round?.title ?? id,
            selected: id === visibleRoundId,
            folded: resolveChainFoldedSinglePhase(
              state,
              chainLane.container,
              id,
              chainLane.laneId,
            ),
            isWaitingRuling: hasChainWaitingRulingInRound(
              state,
              chainLane.laneId,
              id,
            ),
            watchGrade: resolveRoundWatchGrade(state, id, chainLane.laneId),
          }
        })
      : []

  const visibleGroups =
    chainLane !== null
      ? visibleRoundId !== null
        ? (chainLane.container.phaseGroupsByRound[visibleRoundId] ?? [])
        : []
      : (runPane?.phaseGroups ?? [])

  const visibleKeptSlots =
    visibleRoundId !== null && visibleGroups.length > 0
      ? getVisibleKeptSlotsForPane(state, visibleRoundId, laneId)
      : []

  const visibleSlots =
    visibleKeptSlot === null && visibleGroup !== null
      ? visibleGroup.slotIds
          .map((id) => state.slotsById[id])
          .filter((slot) => slot !== undefined)
      : []

  const chainNotices = chainLane !== null ? chainLane.container.notices : []
  const warningNotices = chainNotices.filter(
    (notice) =>
      notice.level === "warning" || notice.text.includes("Direct fix landed:"),
  )

  const showStrip =
    !hideStrip &&
    (chainLane !== null
      ? chainVisibleRoundIds.length > 0 || chainNotices.length > 0
      : visibleRoundId !== null && visibleGroups.length > 0)

  const showChainFollowLatest =
    chainLane !== null &&
    Boolean(chainVisible?.isPinned && chainVisible.hasNewer)

  const stripTrailing =
    chainLane !== null && (showChainFollowLatest || chainNotices.length > 0) ? (
      <>
        {showChainFollowLatest && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() =>
              dispatch({
                type: "follow-latest",
                containerKey: chainLane.laneId,
              })
            }
          >
            Follow latest
          </Button>
        )}
        {chainNotices.length > 0 && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-expanded={showNotices}
            onClick={() => setShowNotices((current) => !current)}
          >
            {showNotices ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
            <span>Notices ({chainNotices.length})</span>
          </Button>
        )}
      </>
    ) : undefined

  const nestedOrientation = isMultiColumn ? "vertical" : "horizontal"
  const nestedMinSize =
    visibleSlots.length > 0
      ? `${Math.min(15, Math.floor(100 / visibleSlots.length))}%`
      : "15%"

  const maximizedSlotId =
    state.maximizedPane?.kind === "slot" ? state.maximizedPane.slotId : null

  return (
    <div
      data-lane-id={containerKey}
      data-awaiting-ruling={laneHasWaitingRuling ? "true" : undefined}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-background",
        laneHasWaitingRuling && "ring-1 ring-inset ring-warning/60",
      )}
    >
      {/* Sticky lane header */}
      {showHeader && (
        <div
          className={cn(
            "flex shrink-0 flex-col gap-1 border-b px-3 py-2",
            laneHasWaitingRuling ? "bg-warning-muted/40" : "bg-card",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <h2
                title={headerTitle}
                className="truncate text-xs font-semibold text-foreground"
              >
                {headerTitle}
              </h2>
              {headerStatus !== null && (
                <StatusBadge status={headerStatus} compact />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
              {laneClockMs !== null && (
                <span
                  data-lane-clock={containerKey}
                  className="font-medium text-foreground"
                  title={
                    chainLane !== null
                      ? "Chain assistant time"
                      : "Lane assistant time in this round"
                  }
                >
                  {formatElapsedMs(laneClockMs)}
                </span>
              )}
              {contextLabel !== null && (
                <span title="Latest phase context">ctx {contextLabel}</span>
              )}
            </div>
          </div>

          {(modelMeta.length > 0 || worktreePath !== null) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              {modelMeta.length > 0 && (
                <span className="font-mono">{modelMeta}</span>
              )}
              {worktreePath !== null && (
                <span
                  title={worktreePath}
                  className="inline-flex max-w-full items-center gap-1 truncate font-mono"
                >
                  <GitBranch className="size-3 shrink-0" />
                  <span className="truncate">{pathBasename(worktreePath)}</span>
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Compact round & phase history strip */}
      {showStrip && (
        <RoundPhaseStrip
          ariaLabel={
            chainLane !== null
              ? `Round and phase history for ${headerTitle}`
              : `Phase history for ${headerTitle}`
          }
          stripScope="lane"
          state={state}
          rounds={chainRoundItems}
          phaseRoundId={
            chainLane !== null && chainSelectedFolded ? null : visibleRoundId
          }
          keptSlots={
            chainLane !== null && chainSelectedFolded ? [] : visibleKeptSlots
          }
          phaseGroups={
            chainLane !== null && chainSelectedFolded ? [] : visibleGroups
          }
          phaseElapsedMs={
            lane === null ? phaseTotalMs(state, visibleGroups, now) : undefined
          }
          selectedGroupKey={visibleGroup?.groupKey ?? null}
          onSelectRound={
            chainLane !== null
              ? (selectedRoundId) =>
                  dispatch({
                    type: "select-round",
                    containerKey: chainLane.laneId,
                    roundId: selectedRoundId,
                  })
              : undefined
          }
          onSelectPhase={(selectedRoundId, groupKey) =>
            dispatch({
              type: "select-phase",
              containerKey,
              roundId: selectedRoundId,
              groupKey,
            })
          }
          trailing={stripTrailing}
        />
      )}

      {/* Prominent chain lane warnings or expanded chain notices */}
      {!showNotices &&
        warningNotices.length > 0 &&
        (() => {
          const allRedWatch = warningNotices.every((notice) =>
            notice.text.includes("watch graded red"),
          )
          return (
            <div
              className={cn(
                "flex shrink-0 flex-col gap-1 border-b px-2.5 py-1.5 text-xs",
                allRedWatch
                  ? "border-destructive/40 bg-destructive/10"
                  : "border-warning/30 bg-warning-muted/40",
              )}
            >
              {warningNotices.map((notice) => {
                const isRedWatch = notice.text.includes("watch graded red")
                return (
                  <div
                    key={notice.id}
                    data-red-watch-notice={isRedWatch ? "true" : undefined}
                    className={cn(
                      "flex items-start gap-1.5",
                      !allRedWatch &&
                        isRedWatch &&
                        "rounded border border-destructive/40 bg-destructive/10 px-2 py-1",
                    )}
                  >
                    <AlertTriangle
                      className={cn(
                        "mt-0.5 size-3.5 shrink-0",
                        isRedWatch ? "text-destructive" : "text-warning",
                      )}
                    />
                    <span className="whitespace-pre-wrap">{notice.text}</span>
                  </div>
                )
              })}
            </div>
          )
        })()}

      {showNotices && chainNotices.length > 0 && (
        <div className="flex max-h-36 shrink-0 flex-col gap-1 overflow-y-auto border-b bg-muted/20 px-2.5 py-1.5 text-xs">
          {chainNotices.map((notice) => (
            <div
              key={notice.id}
              className={cn(
                "whitespace-pre-wrap rounded px-2 py-1 font-mono text-[11px]",
                notice.level === "warning"
                  ? "bg-warning-muted/60 text-foreground"
                  : "bg-card text-muted-foreground",
              )}
            >
              {notice.text}
            </div>
          ))}
        </div>
      )}

      {/* Level-2 nested slot panes */}
      <div className="flex min-h-0 flex-1 flex-col">
        {visibleKeptSlot !== null ? (
          keptLinkedSlot !== null ? (
            <SlotPane
              key={keptLinkedSlot.slotId}
              slot={keptLinkedSlot}
              elapsedMs={computeSlotElapsedMs(state, keptLinkedSlot, now)}
              showTools={state.showToolsBySlot[keptLinkedSlot.slotId] ?? false}
              autoFollow={isSlotAutoFollow(state, keptLinkedSlot)}
              isMaximized={maximizedSlotId === keptLinkedSlot.slotId}
              isWaitingRuling={isWaitingRulingOnSlot(state, keptLinkedSlot)}
              isFocused={
                state.focusedSlotId === keptLinkedSlot.slotId ||
                state.focusedSlotId === visibleKeptSlot.slotId
              }
              hideTitle
              dispatch={dispatch}
            />
          ) : (
            <KeptSlotPane
              key={visibleKeptSlot.slotId}
              kept={visibleKeptSlot}
              isFocused={state.focusedSlotId === visibleKeptSlot.slotId}
            />
          )
        ) : visibleSlots.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
            Waiting for phase output…
          </div>
        ) : visibleSlots.length === 1 ? (
          <SlotPane
            key={visibleSlots[0].slotId}
            slot={visibleSlots[0]}
            elapsedMs={computeSlotElapsedMs(state, visibleSlots[0], now)}
            showTools={state.showToolsBySlot[visibleSlots[0].slotId] ?? false}
            autoFollow={isSlotAutoFollow(state, visibleSlots[0])}
            isMaximized={maximizedSlotId === visibleSlots[0].slotId}
            isWaitingRuling={isWaitingRulingOnSlot(state, visibleSlots[0])}
            isFocused={state.focusedSlotId === visibleSlots[0].slotId}
            hideTitle
            dispatch={dispatch}
          />
        ) : (
          <ResizablePanelGroup
            key={`${containerKey}:${visibleRoundId}:${visibleSlots.map((slot) => slot.slotId).join("|")}:${nestedOrientation}`}
            orientation={nestedOrientation}
            className="min-h-0 flex-1"
          >
            {visibleSlots.map((slot, index) => (
              <Fragment key={slot.slotId}>
                {index > 0 && <ResizableHandle />}
                <ResizablePanel
                  id={slot.slotId}
                  minSize={nestedMinSize}
                  className="min-h-0 min-w-0"
                >
                  <SlotPane
                    slot={slot}
                    elapsedMs={computeSlotElapsedMs(state, slot, now)}
                    showTools={state.showToolsBySlot[slot.slotId] ?? false}
                    autoFollow={isSlotAutoFollow(state, slot)}
                    isMaximized={maximizedSlotId === slot.slotId}
                    isWaitingRuling={isWaitingRulingOnSlot(state, slot)}
                    isFocused={state.focusedSlotId === slot.slotId}
                    dispatch={dispatch}
                  />
                </ResizablePanel>
              </Fragment>
            ))}
          </ResizablePanelGroup>
        )}
      </div>
    </div>
  )
}
