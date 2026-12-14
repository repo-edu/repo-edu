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
  Layers,
} from "@repo-edu/ui/components/icons"
import { type Dispatch, Fragment, useState } from "react"
import { formatContext, formatElapsedMs, pathBasename } from "./format.js"
import {
  CONVERGING_CONTAINER_KEY,
  type ContainerState,
  computeActivePhaseLabel,
  computeLaneClockMs,
  computeSlotElapsedMs,
  isTerminalRunStatus,
  isWaitingRulingOnSlot,
  type LaneState,
  type PhaseGroup,
  phaseGroupLabel,
  type RoundViewState,
  type RunViewAction,
  type RunViewState,
  resolveVisibleSelection,
  type SlotState,
} from "./run-reducer.js"
import { SlotPane } from "./SlotPane.js"
import { type AnyViewerStatus, StatusBadge } from "./StatusBadge.js"

function roundPillLabel(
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
  if (slots.length > 0 && slots.every((slot) => slot.status === "finished")) {
    return "bg-success"
  }
  return "bg-muted-foreground"
}

function laneDisplayStatus(
  lane: LaneState,
  runStatus: RunViewState["status"],
): AnyViewerStatus {
  if (
    isTerminalRunStatus(runStatus) &&
    (lane.status === "in-progress" ||
      lane.status === "awaiting-ruling" ||
      lane.status === "built")
  ) {
    return runStatus === "disconnected" ? "disconnected" : "interrupted"
  }
  return lane.status
}

type FoldedSinglePhase = {
  readonly group: PhaseGroup
  readonly slot: SlotState
}

function resolveFoldedSinglePhase(
  state: RunViewState,
  container: ContainerState,
  roundId: string,
): FoldedSinglePhase | null {
  const round = state.roundsById[roundId]
  if (round === undefined || round.phases.length !== 1) return null
  const groups = container.phaseGroupsByRound[roundId]
  if (groups === undefined || groups.length !== 1) return null
  const group = groups[0]
  if (group.slotIds.length !== 1) return null
  const slot = state.slotsById[group.slotIds[0]]
  if (slot === undefined) return null
  return { group, slot }
}

type AuditorHeaderIdentity = {
  readonly assistant: string | null
  readonly model: string | null
  readonly effort: string | null
}

function selectedRoundAuditor(
  state: RunViewState,
  container: ContainerState,
  lane: LaneState,
  roundId: string | null,
): AuditorHeaderIdentity | null {
  if (lane.kind !== "auditor" || roundId === null) return null
  const groups = container.phaseGroupsByRound[roundId] ?? []
  for (const group of groups) {
    for (const slotId of group.slotIds) {
      const slot = state.slotsById[slotId]
      if (
        slot?.phase === "audit" &&
        (slot.assistant !== null || slot.selection !== null)
      ) {
        return {
          assistant: slot.assistant,
          model: slot.selection?.model ?? null,
          effort: slot.selection?.effort ?? null,
        }
      }
    }
  }
  const planned = state.roundsById[roundId]?.phases.find(
    (phase) =>
      phase.phase === "audit" && phase.slotKey === `audit ${lane.index}`,
  )
  if (planned !== undefined) {
    return {
      assistant: planned.assistant,
      model: planned.model,
      effort: planned.effort,
    }
  }
  return null
}

type LaneColumnProps = {
  readonly state: RunViewState
  readonly lane: LaneState | null
  readonly now: number
  readonly isMultiColumn: boolean
  readonly hideHeader?: boolean
  readonly dispatch: Dispatch<RunViewAction>
}

export function LaneColumn({
  state,
  lane,
  now,
  isMultiColumn,
  hideHeader = false,
  dispatch,
}: LaneColumnProps) {
  const [showNotices, setShowNotices] = useState(false)
  const container = lane !== null ? lane.container : state.converging
  const containerKey = lane !== null ? lane.laneId : CONVERGING_CONTAINER_KEY
  const laneId = lane?.laneId ?? null

  const visible = resolveVisibleSelection(state, container)
  const activePhase =
    !hideHeader && visible?.isPinned && visible.hasNewer
      ? computeActivePhaseLabel(state, container)
      : null
  const laneClockMs = !hideHeader
    ? computeLaneClockMs(state, container, laneId, now)
    : null
  const contextLabel = !hideHeader
    ? formatContext(container.latestContext)
    : null
  const laneHasWaitingRuling = state.waitingRulings.some(
    (entry) => entry.laneId === laneId,
  )

  const visibleRoundIds = container.roundIds.filter(
    (roundId) => (container.phaseGroupsByRound[roundId]?.length ?? 0) > 0,
  )
  const visibleRoundId = visible?.roundId ?? null
  const displayedAuditor =
    lane !== null
      ? selectedRoundAuditor(state, container, lane, visibleRoundId)
      : null
  const displayedAuditorMeta =
    displayedAuditor !== null
      ? [
          displayedAuditor.assistant,
          displayedAuditor.model,
          displayedAuditor.effort,
        ]
          .filter((part): part is string => part !== null)
          .join(" ")
      : ""
  const sameAuditorAsLane =
    lane !== null &&
    displayedAuditor !== null &&
    lane.assistant === displayedAuditor.assistant &&
    lane.model === displayedAuditor.model &&
    lane.effort === displayedAuditor.effort

  const headerTitle =
    lane === null
      ? "Converging phases"
      : displayedAuditor !== null &&
          !sameAuditorAsLane &&
          displayedAuditorMeta.length > 0
        ? `Auditor ${lane.index}: ${displayedAuditorMeta}`
        : lane.label
  const modelMeta =
    !hideHeader && lane !== null
      ? displayedAuditor !== null
        ? displayedAuditorMeta
        : [lane.assistant, lane.model, lane.effort]
            .filter((part): part is string => part !== null)
            .join(" ")
      : ""
  const visibleGroups =
    visibleRoundId !== null
      ? (container.phaseGroupsByRound[visibleRoundId] ?? [])
      : []
  const hasRoundStrip = visibleRoundIds.length > 1
  const selectedFolded =
    hasRoundStrip && visibleRoundId !== null
      ? resolveFoldedSinglePhase(state, container, visibleRoundId) !== null
      : false
  const visibleSlots =
    visible !== null
      ? visible.group.slotIds
          .map((id) => state.slotsById[id])
          .filter((slot) => slot !== undefined)
      : []

  const warningNotices = container.notices.filter(
    (notice) =>
      notice.level === "warning" || notice.text.includes("Direct fix landed:"),
  )

  const handleSelectRound = (roundId: string) => {
    dispatch({
      type: "select-round",
      containerKey,
      roundId,
    })
  }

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
      {/* Sticky lane / converging header */}
      {!hideHeader && (
        <div
          className={cn(
            "flex shrink-0 flex-col gap-1 border-b px-3 py-2",
            laneHasWaitingRuling ? "bg-warning-muted/40" : "bg-card",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {lane === null && (
                <Layers className="size-3.5 shrink-0 text-primary" />
              )}
              <h2
                title={headerTitle}
                className="truncate text-xs font-semibold text-foreground"
              >
                {headerTitle}
              </h2>
              {lane !== null && (
                <StatusBadge
                  status={
                    laneHasWaitingRuling
                      ? "awaiting-ruling"
                      : laneDisplayStatus(lane, state.status)
                  }
                  compact
                />
              )}
              {lane === null && laneHasWaitingRuling && (
                <StatusBadge status="awaiting-ruling" compact />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
              {activePhase !== null && (
                <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                  {activePhase}
                </span>
              )}
              {laneClockMs !== null && (
                <span
                  data-lane-clock={containerKey}
                  className="font-medium text-foreground"
                  title="Lane assistant clock"
                >
                  {formatElapsedMs(laneClockMs)}
                </span>
              )}
              {contextLabel !== null && <span>ctx {contextLabel}</span>}
            </div>
          </div>

          {(modelMeta.length > 0 ||
            (lane !== null && lane.worktreePath !== null)) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              {modelMeta.length > 0 && (
                <span className="font-mono">{modelMeta}</span>
              )}
              {lane?.worktreePath != null && (
                <span
                  title={lane.worktreePath}
                  className="inline-flex max-w-full items-center gap-1 truncate font-mono"
                >
                  <GitBranch className="size-3 shrink-0" />
                  <span className="truncate">
                    {pathBasename(lane.worktreePath)}
                  </span>
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Compact round & phase history strip */}
      {(visibleRoundIds.length > 0 || container.notices.length > 0) && (
        <nav
          aria-label={`Round and phase history for ${headerTitle}`}
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-2.5 py-1"
        >
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
            {hasRoundStrip && (
              <div
                className={cn(
                  "flex min-w-0 max-w-full items-center gap-1 overflow-x-auto",
                  !selectedFolded && "mr-1 border-r border-border pr-2",
                )}
              >
                {visibleRoundIds.map((roundId) => {
                  const round = state.roundsById[roundId]
                  const selected = roundId === visibleRoundId
                  const folded = resolveFoldedSinglePhase(
                    state,
                    container,
                    roundId,
                  )
                  const label = roundPillLabel(round, roundId)
                  const foldedTag = folded?.slot.selection?.tag ?? null
                  return (
                    <Button
                      key={roundId}
                      type="button"
                      size="xs"
                      variant={selected ? "selection" : "ghost"}
                      aria-pressed={selected}
                      data-phase-pill={
                        folded !== null
                          ? `${roundId}::${folded.group.groupKey}`
                          : undefined
                      }
                      title={round?.title ?? roundId}
                      onClick={() => handleSelectRound(roundId)}
                    >
                      {folded !== null ? (
                        <>
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-1.5 rounded-full",
                              phaseGroupDotClass(folded.group, state),
                            )}
                          />
                          <span className="font-mono text-[11px]">
                            {foldedTag === null
                              ? label
                              : `${label} (${foldedTag})`}
                          </span>
                        </>
                      ) : (
                        label
                      )}
                    </Button>
                  )
                })}
              </div>
            )}

            {visibleRoundId !== null &&
              !selectedFolded &&
              visibleGroups.map((group) => {
                const selected = visible?.group.groupKey === group.groupKey
                const label = phaseGroupLabel(group, state.slotsById)
                return (
                  <Button
                    key={group.groupKey}
                    type="button"
                    size="xs"
                    variant={selected ? "selection" : "ghost"}
                    aria-pressed={selected}
                    data-phase-pill={`${visibleRoundId}::${group.groupKey}`}
                    onClick={() =>
                      dispatch({
                        type: "select-phase",
                        containerKey,
                        roundId: visibleRoundId,
                        groupKey: group.groupKey,
                      })
                    }
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 rounded-full",
                        phaseGroupDotClass(group, state),
                      )}
                    />
                    <span className="font-mono text-[11px]">{label}</span>
                  </Button>
                )
              })}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {visible?.isPinned && visible.hasNewer && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() =>
                  dispatch({ type: "follow-latest", containerKey })
                }
              >
                Follow latest
              </Button>
            )}
            {container.notices.length > 0 && (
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
                <span>Notices ({container.notices.length})</span>
              </Button>
            )}
          </div>
        </nav>
      )}

      {/* Prominent lane warnings or expanded container notices */}
      {!showNotices && warningNotices.length > 0 && (
        <div className="flex shrink-0 flex-col gap-1 border-b border-warning/30 bg-warning-muted/40 px-2.5 py-1.5 text-xs">
          {warningNotices.map((notice) => (
            <div key={notice.id} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span className="whitespace-pre-wrap">{notice.text}</span>
            </div>
          ))}
        </div>
      )}

      {showNotices && container.notices.length > 0 && (
        <div className="flex max-h-36 shrink-0 flex-col gap-1 overflow-y-auto border-b bg-muted/20 px-2.5 py-1.5 text-xs">
          {container.notices.map((notice) => (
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
        {visibleSlots.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
            Waiting for phase output…
          </div>
        ) : visibleSlots.length === 1 ? (
          <SlotPane
            key={visibleSlots[0].slotId}
            slot={visibleSlots[0]}
            elapsedMs={computeSlotElapsedMs(state, visibleSlots[0], now)}
            showTools={state.showToolsBySlot[visibleSlots[0].slotId] ?? false}
            autoFollow={state.autoFollowBySlot[visibleSlots[0].slotId] ?? true}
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
                    autoFollow={state.autoFollowBySlot[slot.slotId] ?? true}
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
