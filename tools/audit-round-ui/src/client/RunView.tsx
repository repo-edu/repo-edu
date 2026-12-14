import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  cn,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@repo-edu/ui"
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Info,
} from "@repo-edu/ui/components/icons"
import { Fragment, useEffect, useReducer, useState } from "react"
import {
  SSE_EVENT_REPLAY_COMPLETE,
  SSE_EVENT_RUN_END,
  SSE_EVENT_VIEWER_EVENT,
  type ViewerRunEntry,
  viewerEventSchema,
  viewerReplayCompleteSchema,
  viewerRunEndSchema,
  viewerRunEventsApiPath,
} from "../api-protocol.js"
import { formatDurationMs, formatElapsedMs } from "./format.js"
import { LaneColumn } from "./LaneColumn.js"
import { MarkdownContent } from "./MarkdownContent.js"
import { RulingBanner } from "./RulingBanner.js"
import {
  computeLaneClockMs,
  computeSlotElapsedMs,
  createInitialRunState,
  hasExpandedRulingDocument,
  isRulingPausedForLane,
  isWaitingRulingOnSlot,
  runViewReducer,
} from "./run-reducer.js"
import { SlotPane } from "./SlotPane.js"
import { StatusBadge } from "./StatusBadge.js"

function isProminentNotice(text: string, level: string): boolean {
  return (
    level === "warning" ||
    text.includes("Direct fix landed:") ||
    text.startsWith("Seed try of ") ||
    text.startsWith("Report: ")
  )
}

type RunViewProps = {
  readonly runId: string
  readonly initialSummary: ViewerRunEntry | null
  readonly now: number
}

export function RunView({ runId, initialSummary, now }: RunViewProps) {
  const [state, dispatch] = useReducer(
    runViewReducer,
    { runId, summary: initialSummary },
    ({ runId: id, summary }) => createInitialRunState(id, summary),
  )
  const [showAllRunNotices, setShowAllRunNotices] = useState(false)

  useEffect(() => {
    const source = new EventSource(viewerRunEventsApiPath(runId))
    let closedByEnd = false

    const onViewerEvent = (message: MessageEvent<string>) => {
      try {
        const parsed = viewerEventSchema.safeParse(JSON.parse(message.data))
        if (!parsed.success) return
        const parsedId =
          typeof message.lastEventId === "string" &&
          /^\d+$/.test(message.lastEventId)
            ? Number.parseInt(message.lastEventId, 10)
            : undefined
        dispatch({
          type: "viewer-event",
          event: parsed.data,
          eventIndex: parsedId,
        })
      } catch {
        // Ignore malformed payloads on the stream.
      }
    }

    const onReplayComplete = (message: MessageEvent<string>) => {
      try {
        const parsed = viewerReplayCompleteSchema.safeParse(
          JSON.parse(message.data),
        )
        if (parsed.success) {
          dispatch({ type: "replay-complete", run: parsed.data.run })
        }
      } catch {
        // Ignore malformed payloads on the stream.
      }
    }

    const onRunEnd = (message: MessageEvent<string>) => {
      try {
        const parsed = viewerRunEndSchema.safeParse(JSON.parse(message.data))
        if (parsed.success) {
          closedByEnd = true
          dispatch({ type: "run-end", run: parsed.data.run })
          source.close()
        }
      } catch {
        // Ignore malformed payloads on the stream.
      }
    }

    const onError = () => {
      if (closedByEnd) return
      if (source.readyState === EventSource.CLOSED) {
        dispatch({
          type: "stream-error",
          message: "Run stream closed or run not found.",
        })
      }
    }

    source.addEventListener(
      SSE_EVENT_VIEWER_EVENT,
      onViewerEvent as EventListener,
    )
    source.addEventListener(
      SSE_EVENT_REPLAY_COMPLETE,
      onReplayComplete as EventListener,
    )
    source.addEventListener(SSE_EVENT_RUN_END, onRunEnd as EventListener)
    source.addEventListener("error", onError)

    return () => {
      source.close()
    }
  }, [runId])

  const isMaximized = state.maximizedPane !== null
  useEffect(() => {
    if (!isMaximized) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        dispatch({ type: "clear-maximize" })
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isMaximized])

  const allLanes = state.laneOrder
    .map((id) => state.lanesById[id])
    .filter((lane) => lane !== undefined)
  const hasNonDefaultLanes = allLanes.some((lane) => lane.kind !== "default")
  const hiddenDefaultLanes = hasNonDefaultLanes
    ? allLanes.filter(
        (lane) =>
          lane.kind === "default" &&
          lane.container.roundIds.length === 0 &&
          !state.waitingRulings.some((entry) => entry.laneId === lane.laneId),
      )
    : []
  const hiddenDefaultIds = new Set(
    hiddenDefaultLanes.map((lane) => lane.laneId),
  )
  const lanes =
    hiddenDefaultIds.size === 0
      ? allLanes
      : allLanes.filter((lane) => !hiddenDefaultIds.has(lane.laneId))
  const hasConverging = state.converging.roundIds.length > 0
  const hasWorkspace = lanes.length > 0 || hasConverging
  const singleDefaultLane =
    !hasConverging && lanes.length === 1 && lanes[0].kind === "default"
      ? lanes[0]
      : null
  const targetChipText = singleDefaultLane?.label ?? state.target
  const showTargetChip =
    targetChipText.length > 0 && !state.title.includes(targetChipText)
  const singleLaneHasWaitingRuling =
    singleDefaultLane !== null &&
    isRulingPausedForLane(state, singleDefaultLane.laneId)
  const singleLaneModelMeta =
    singleDefaultLane !== null
      ? [
          singleDefaultLane.assistant,
          singleDefaultLane.model,
          singleDefaultLane.effort,
        ]
          .filter((part): part is string => part !== null)
          .join(" ")
      : ""
  const singleLaneClockMs =
    singleDefaultLane !== null
      ? computeLaneClockMs(
          state,
          singleDefaultLane.container,
          singleDefaultLane.laneId,
          now,
        )
      : null
  const runBarStatus = singleLaneHasWaitingRuling
    ? "awaiting-ruling"
    : state.status
  const expandedRuling = hasExpandedRulingDocument(state)
  const { maximizedPane } = state
  const maximizedSlot =
    maximizedPane?.kind === "slot"
      ? state.slotsById[maximizedPane.slotId]
      : undefined
  const maximizedRuling =
    maximizedPane?.kind === "ruling"
      ? state.waitingRulings.find(
          (entry) =>
            entry.id === maximizedPane.rulingId && entry.rulingText !== null,
        )
      : undefined
  const hasMaximizedView =
    maximizedSlot !== undefined || maximizedRuling !== undefined

  const laneLabels: Record<string, string> = {}
  for (const lane of lanes) {
    laneLabels[lane.laneId] = lane.label
  }

  const globalElapsedMs =
    state.startedAt === null
      ? null
      : state.status === "running" || state.status === "awaiting-ruling"
        ? Math.max(0, now - state.startedAt)
        : Math.max(0, (state.endedAt ?? state.startedAt) - state.startedAt)

  const allRunNotices =
    hiddenDefaultLanes.length === 0
      ? state.runNotices
      : [
          ...state.runNotices,
          ...hiddenDefaultLanes.flatMap((lane) => lane.container.notices),
        ].toSorted((left, right) => left.timestamp - right.timestamp)
  const prominentNotices = allRunNotices.filter((notice) =>
    isProminentNotice(notice.text, notice.level),
  )
  const routineNoticeCount = allRunNotices.length - prominentNotices.length

  const laneMinSize =
    lanes.length > 0
      ? `${Math.min(18, Math.floor(100 / lanes.length))}%`
      : "18%"

  const renderLanes = () => {
    if (lanes.length === 1) {
      return (
        <LaneColumn
          state={state}
          lane={lanes[0]}
          now={now}
          isMultiColumn={false}
          hideHeader={singleDefaultLane !== null}
          dispatch={dispatch}
        />
      )
    }
    return (
      <ResizablePanelGroup
        key={`lanes:${lanes.map((lane) => lane.laneId).join("|")}`}
        orientation="horizontal"
        className="min-h-0 flex-1"
      >
        {lanes.map((lane, index) => (
          <Fragment key={lane.laneId}>
            {index > 0 && <ResizableHandle />}
            <ResizablePanel
              id={lane.laneId}
              minSize={laneMinSize}
              className="min-h-0 min-w-0"
            >
              <LaneColumn
                state={state}
                lane={lane}
                now={now}
                isMultiColumn
                dispatch={dispatch}
              />
            </ResizablePanel>
          </Fragment>
        ))}
      </ResizablePanelGroup>
    )
  }

  const renderWorkspace = () => {
    if (lanes.length > 0 && hasConverging) {
      return (
        <ResizablePanelGroup
          key="lanes-and-converging"
          orientation="vertical"
          className="min-h-0 flex-1"
        >
          <ResizablePanel
            id="level-1-lanes"
            defaultSize="58%"
            minSize="22%"
            className="min-h-0 min-w-0"
          >
            {renderLanes()}
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel
            id="converging-phases"
            defaultSize="42%"
            minSize="20%"
            className="min-h-0 min-w-0"
          >
            <LaneColumn
              state={state}
              lane={null}
              now={now}
              isMultiColumn={false}
              dispatch={dispatch}
            />
          </ResizablePanel>
        </ResizablePanelGroup>
      )
    }
    if (lanes.length > 0) {
      return renderLanes()
    }
    if (hasConverging) {
      return (
        <LaneColumn
          state={state}
          lane={null}
          now={now}
          isMultiColumn={false}
          dispatch={dispatch}
        />
      )
    }
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        {state.streamError !== null
          ? "Select another run from the switcher above."
          : state.replayed
            ? "No phase panes were recorded for this run."
            : "Connecting to run stream…"}
      </div>
    )
  }

  return (
    <main
      aria-label={`Run ${state.title}`}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Compact run metadata bar */}
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-xs",
          singleLaneHasWaitingRuling ? "bg-warning-muted/40" : "bg-muted/30",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h1
            title={state.command.length > 0 ? state.command : undefined}
            className="min-w-0 truncate font-semibold text-foreground"
          >
            {state.title}
          </h1>
          <StatusBadge
            status={runBarStatus}
            compact
            className="whitespace-nowrap"
          />
          {showTargetChip && (
            <span
              title={targetChipText}
              className="min-w-0 truncate rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
            >
              {targetChipText}
            </span>
          )}
          {singleLaneModelMeta.length > 0 && (
            <span
              title={singleLaneModelMeta}
              className="min-w-0 truncate font-mono text-[11px] text-muted-foreground"
            >
              {singleLaneModelMeta}
            </span>
          )}
          {!state.replayed && state.streamError === null && (
            <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
              Replaying log…
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 whitespace-nowrap text-[11px] text-muted-foreground">
          {singleDefaultLane !== null && singleLaneClockMs !== null && (
            <span
              data-lane-clock={singleDefaultLane.laneId}
              title="Assistant time"
              className="font-mono font-medium text-foreground"
            >
              ai {formatElapsedMs(singleLaneClockMs)}
            </span>
          )}
          {globalElapsedMs !== null && (
            <span
              title="Wall-clock duration"
              className="font-mono font-medium text-foreground"
            >
              {formatDurationMs(globalElapsedMs)}
            </span>
          )}
          {routineNoticeCount > 0 && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={showAllRunNotices}
              onClick={() => setShowAllRunNotices((current) => !current)}
            >
              {showAllRunNotices ? (
                <ChevronDown className="size-3" />
              ) : (
                <ChevronRight className="size-3" />
              )}
              <span>Run log ({allRunNotices.length})</span>
            </Button>
          )}
        </div>
      </div>

      {/* Stream error notice */}
      {state.streamError !== null && (
        <div className="shrink-0 border-b px-3 py-2">
          <Alert variant="destructive">
            <AlertCircle className="size-4" />
            <AlertTitle>Unable to load run</AlertTitle>
            <AlertDescription>{state.streamError}</AlertDescription>
          </Alert>
        </div>
      )}

      {/* Run-level notices (warnings, direct-fix notices, closing summaries) */}
      {!hasMaximizedView &&
        (prominentNotices.length > 0 || showAllRunNotices) && (
          <section
            aria-label="Run notices"
            className="flex max-h-44 shrink-0 flex-col gap-1.5 overflow-y-auto border-b bg-muted/20 px-3 py-2 text-xs"
          >
            {(showAllRunNotices ? allRunNotices : prominentNotices).map(
              (notice) => (
                <div
                  key={notice.id}
                  className={cn(
                    "flex items-start gap-2 rounded border px-2.5 py-1.5 font-mono text-[11px]",
                    notice.level === "warning" ||
                      notice.text.includes("Direct fix landed:")
                      ? "border-warning/40 bg-warning-muted/50 text-foreground"
                      : "border-border bg-card text-foreground",
                  )}
                >
                  {notice.level === "warning" ? (
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
                  ) : (
                    <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  )}
                  <span className="whitespace-pre-wrap">{notice.text}</span>
                </div>
              ),
            )}
          </section>
        )}

      {/* Standalone reports without a slot (fallback) */}
      {!hasMaximizedView && state.standaloneReports.length > 0 && (
        <section
          aria-label="Run reports"
          className="flex max-h-60 shrink-0 flex-col gap-2 overflow-y-auto border-b bg-card px-3 py-2"
        >
          {state.standaloneReports.map((report) => (
            <div key={report.id}>
              <MarkdownContent content={report.content} />
            </div>
          ))}
        </section>
      )}

      {/* Waiting rulings and two-level resizable pane workspace or maximised pane */}
      <div className="flex min-h-0 flex-1 flex-col">
        {maximizedRuling !== undefined ? (
          <RulingBanner
            rulings={[maximizedRuling]}
            reportPathToSlot={state.reportPathToSlot}
            slotsById={state.slotsById}
            laneLabels={laneLabels}
            maximizedRulingId={maximizedRuling.id}
            fillHeight
            dispatch={dispatch}
          />
        ) : maximizedSlot !== undefined ? (
          <SlotPane
            slot={maximizedSlot}
            elapsedMs={computeSlotElapsedMs(state, maximizedSlot, now)}
            showTools={state.showToolsBySlot[maximizedSlot.slotId] ?? false}
            autoFollow={state.autoFollowBySlot[maximizedSlot.slotId] ?? true}
            isMaximized
            isWaitingRuling={isWaitingRulingOnSlot(state, maximizedSlot)}
            isFocused={state.focusedSlotId === maximizedSlot.slotId}
            dispatch={dispatch}
          />
        ) : state.waitingRulings.length > 0 &&
          expandedRuling &&
          hasWorkspace ? (
          <ResizablePanelGroup
            key="rulings-and-workspace"
            orientation="vertical"
            className="min-h-0 flex-1"
          >
            <ResizablePanel
              id="waiting-rulings"
              defaultSize="65%"
              minSize="18%"
              className="flex min-h-0 min-w-0 flex-col"
            >
              <RulingBanner
                rulings={state.waitingRulings}
                reportPathToSlot={state.reportPathToSlot}
                slotsById={state.slotsById}
                laneLabels={laneLabels}
                maximizedRulingId={null}
                fillHeight
                dispatch={dispatch}
              />
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel
              id="run-workspace"
              defaultSize="35%"
              minSize="15%"
              className="flex min-h-0 min-w-0 flex-col"
            >
              {renderWorkspace()}
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : state.waitingRulings.length > 0 && expandedRuling ? (
          <RulingBanner
            rulings={state.waitingRulings}
            reportPathToSlot={state.reportPathToSlot}
            slotsById={state.slotsById}
            laneLabels={laneLabels}
            maximizedRulingId={null}
            fillHeight
            dispatch={dispatch}
          />
        ) : (
          <>
            <RulingBanner
              rulings={state.waitingRulings}
              reportPathToSlot={state.reportPathToSlot}
              slotsById={state.slotsById}
              laneLabels={laneLabels}
              maximizedRulingId={null}
              fillHeight={false}
              dispatch={dispatch}
            />
            {renderWorkspace()}
          </>
        )}
      </div>
    </main>
  )
}
