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
import { useEffect, useReducer, useState } from "react"
import {
  SSE_EVENT_EARLIER_RUN_END,
  SSE_EVENT_REPLAY_COMPLETE,
  SSE_EVENT_RUN_END,
  SSE_EVENT_VIEWER_EVENT,
  type ViewerRunEntry,
  viewerApiErrorSchema,
  viewerEarlierRunEndSchema,
  viewerEventSchema,
  viewerReplayCompleteSchema,
  viewerRunEndSchema,
  viewerRunEventsApiPath,
  viewerRunStopAfterRoundApiPath,
} from "../api-protocol.js"
import { formatDurationMs, formatElapsedMs } from "./format.js"
import { LaneBar } from "./LaneBar.js"
import { RoundPhaseStrip } from "./LaneColumn.js"
import { MarkdownContent } from "./MarkdownContent.js"
import { buildRunNavigation } from "./navigation.js"
import { RulingBanner } from "./RulingBanner.js"
import {
  type ActiveRuling,
  computeSlotElapsedMs,
  createInitialRunState,
  hasExpandedRulingDocument,
  isChainLaneId,
  isSlotAutoFollow,
  isTerminalRunStatus,
  isWaitingRulingOnSlot,
  resolveKeptAuditLinkedSlot,
  resolveLaneIdentityForRound,
  resolveRulingLaneLabel,
  resolveRulingReportLocator,
  resolveStopAfterControl,
  runViewReducer,
} from "./run-reducer.js"
import { KeptSlotPane, SlotPane } from "./SlotPane.js"
import { StatusBadge, WatchGradeBadge } from "./StatusBadge.js"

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

    const onEarlierRunEnd = (message: MessageEvent<string>) => {
      try {
        const parsed = viewerEarlierRunEndSchema.safeParse(
          JSON.parse(message.data),
        )
        if (parsed.success) {
          dispatch({
            type: "earlier-run-end",
            runId: parsed.data.runId,
            status: parsed.data.status,
          })
        }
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
      SSE_EVENT_EARLIER_RUN_END,
      onEarlierRunEnd as EventListener,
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

  const navigation = buildRunNavigation(state, now)
  const stopAfterControl = state.replayed
    ? resolveStopAfterControl(state)
    : null
  const { shownItem, shownRoundId } = navigation

  const handleStopAfterRound = async () => {
    if (stopAfterControl?.kind !== "available" || stopAfterControl.sending) {
      return
    }
    dispatch({ type: "stop-request-started" })
    try {
      const response = await fetch(viewerRunStopAfterRoundApiPath(runId), {
        method: "POST",
      })
      if (response.ok) {
        dispatch({ type: "stop-request-sent" })
        return
      }
      let message = `Stop request failed (${response.status}).`
      try {
        const parsed = viewerApiErrorSchema.safeParse(await response.json())
        if (parsed.success) {
          message = parsed.data.error
        }
      } catch {
        // Fall back to status text when the error response is not JSON.
      }
      dispatch({ type: "stop-request-failed", message })
    } catch {
      dispatch({
        type: "stop-request-failed",
        message: "Could not reach viewer server.",
      })
    }
  }

  const isSeedBuild = state.commandKind === "file-audit-build"
  const defaultLane = state.lanesById.default
  const defaultRoundFacts =
    shownRoundId !== null
      ? state.roundLaneFactsByRound[shownRoundId]?.default
      : undefined
  // The switcher identifies a batch by its first seed. Each run-wide section
  // names the seed that actually started, even if it stopped before a round.
  const runHeading = isSeedBuild
    ? (state.runNotices.findLast(
        (notice) =>
          notice.level === "section" &&
          notice.laneId === null &&
          notice.roundId === null,
      )?.text ?? state.title)
    : state.title
  const targetChipText =
    defaultRoundFacts?.label ??
    (defaultLane !== undefined && defaultLane.kind !== "chain"
      ? defaultLane.facts?.label
      : undefined) ??
    state.target
  const showTargetChip =
    !isSeedBuild &&
    targetChipText.length > 0 &&
    !runHeading.includes(targetChipText)
  const shownRoundHasWaitingRuling =
    shownRoundId !== null &&
    state.waitingRulings.some((entry) => entry.roundId === shownRoundId)

  const expandedRuling = hasExpandedRulingDocument(state)
  const hasWorkspace = shownItem !== null || navigation.showLaneBar

  const rulingLaneLabels: Record<string, string> = {}
  for (const entry of state.waitingRulings) {
    const label = resolveRulingLaneLabel(state, entry)
    if (label !== undefined) {
      rulingLaneLabels[entry.id] = label
    }
  }

  // Parallel auditors share a cumulative clock. Take the longest reading
  // across the shown run's rounds, including independent clocks in a seed try.
  const assistantElapsedMs = Object.values(state.slotsById).reduce(
    (longest, slot) => {
      if (slot.sourceRunId !== state.runId) return longest
      const liveMs = state.replayed
        ? computeSlotElapsedMs(state, slot, now) - slot.clock.slotMs
        : 0
      return Math.max(longest, slot.clock.runMs + liveMs)
    },
    0,
  )
  const globalElapsedMs =
    state.startedAt === null
      ? null
      : state.status === "running" || state.status === "awaiting-ruling"
        ? Math.max(0, now - state.startedAt)
        : Math.max(0, (state.endedAt ?? state.startedAt) - state.startedAt)

  const allRunNotices = state.runNotices
  const prominentNotices = allRunNotices.filter((notice) =>
    isProminentNotice(notice.text, notice.level),
  )
  const routineNoticeCount = allRunNotices.length - prominentNotices.length

  const resolveReportLink = (entry: ActiveRuling, reportPath: string) =>
    resolveRulingReportLocator(state, entry, reportPath)

  const renderReadingPane = () => {
    if (shownItem?.kind === "slot") {
      const slot = state.slotsById[shownItem.slotId]
      if (slot !== undefined) {
        return (
          <SlotPane
            key={slot.slotId}
            slot={slot}
            elapsedMs={computeSlotElapsedMs(state, slot, now)}
            showTools={state.showToolsBySlot[slot.slotId] ?? false}
            autoFollow={isSlotAutoFollow(state, slot)}
            isWaitingRuling={isWaitingRulingOnSlot(state, slot)}
            dispatch={dispatch}
          />
        )
      }
    }
    if (shownItem?.kind === "kept") {
      const kept = state.keptSlotsById[shownItem.slotId]
      if (kept !== undefined) {
        const linked = resolveKeptAuditLinkedSlot(state, kept)
        if (linked !== null) {
          return (
            <SlotPane
              key={linked.slotId}
              slot={linked}
              elapsedMs={computeSlotElapsedMs(state, linked, now)}
              showTools={state.showToolsBySlot[linked.slotId] ?? false}
              autoFollow={isSlotAutoFollow(state, linked)}
              isWaitingRuling={isWaitingRulingOnSlot(state, linked)}
              dispatch={dispatch}
            />
          )
        }
        return <KeptSlotPane key={kept.slotId} kept={kept} />
      }
    }
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        {state.streamError !== null
          ? "Select another run from the switcher above."
          : !state.replayed
            ? "Connecting to run stream…"
            : isTerminalRunStatus(state.status)
              ? "No phase panes were recorded for this run."
              : "Waiting for phase output…"}
      </div>
    )
  }

  const renderWorkspace = () => (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <LaneBar navigation={navigation} dispatch={dispatch} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {renderReadingPane()}
      </div>
    </div>
  )

  return (
    <main
      aria-label={`Run ${runHeading}`}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Compact run metadata bar */}
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-xs",
          isSeedBuild && "flex-wrap",
          shownRoundHasWaitingRuling ? "bg-warning-muted/40" : "bg-muted/30",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-2",
            isSeedBuild ? "flex-auto" : "flex-1",
          )}
        >
          <h1
            title={state.command.length > 0 ? state.command : undefined}
            className={cn(
              "min-w-0 font-semibold text-foreground",
              isSeedBuild ? "[overflow-wrap:anywhere]" : "truncate",
            )}
          >
            {runHeading}
          </h1>
          <StatusBadge
            status={state.status}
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
          {!state.replayed && state.streamError === null && (
            <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
              Replaying log…
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 whitespace-nowrap text-[11px] text-muted-foreground">
          {navigation.isHeld && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => dispatch({ type: "follow-latest" })}
            >
              Follow latest
            </Button>
          )}
          {stopAfterControl?.kind === "stopping" && (
            <span
              data-stop-after-status="stopping"
              className="inline-flex items-center rounded border border-warning/40 bg-warning-muted px-2 py-0.5 text-[11px] font-medium text-warning"
            >
              {stopAfterControl.roundLabel !== null
                ? `Stopping after ${stopAfterControl.roundLabel}`
                : "Stop requested"}
            </span>
          )}
          {stopAfterControl?.kind === "available" && (
            <span className="inline-flex items-center gap-1.5">
              {stopAfterControl.error !== null && (
                <span
                  role="alert"
                  data-stop-after-error="true"
                  className="text-[11px] font-medium text-destructive"
                >
                  {stopAfterControl.error}
                </span>
              )}
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={stopAfterControl.sending}
                onClick={() => void handleStopAfterRound()}
              >
                Stop after round
              </Button>
            </span>
          )}
          <span
            title="Assistant time"
            className="font-mono font-medium text-foreground"
          >
            ai {formatElapsedMs(assistantElapsedMs)}
          </span>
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

      {/* Round strip and phase row */}
      {(navigation.showRoundStrip || navigation.showPhaseRow) && (
        <RoundPhaseStrip
          ariaLabel={`Round history for ${state.title}`}
          runId={state.runId}
          rounds={navigation.rounds}
          phaseRowUnits={navigation.phaseRowUnits}
          showPhaseRow={navigation.showPhaseRow}
          onSelectRound={(id) =>
            dispatch({ type: "select-round", roundId: id })
          }
          onSelectItem={(item) => dispatch({ type: "select-item", item })}
          trailing={
            shownRoundId !== null && navigation.shownRoundClockMs !== null ? (
              <span
                data-round-clock={shownRoundId}
                title="Round assistant time"
                className="whitespace-nowrap font-mono text-[11px] font-medium text-foreground"
              >
                {navigation.shownRoundSpanLabel}{" "}
                {formatElapsedMs(navigation.shownRoundClockMs)}
              </span>
            ) : undefined
          }
        />
      )}

      {/* Run-level notices (warnings, red-watch stops, direct-fix notices, and Run log) */}
      {((showAllRunNotices && allRunNotices.length > 0) ||
        prominentNotices.length > 0) && (
        <section
          aria-label="Run notices"
          className="flex max-h-44 shrink-0 flex-col gap-1.5 overflow-y-auto border-b bg-muted/20 px-3 py-2 text-xs"
        >
          {(showAllRunNotices ? allRunNotices : prominentNotices).map(
            (notice) => {
              const isRedWatch =
                notice.text.includes("watch graded red") ||
                notice.text.includes("ended with red watch")
              const coderLabel =
                notice.laneId !== null && isChainLaneId(state, notice.laneId)
                  ? resolveLaneIdentityForRound(
                      state,
                      notice.laneId,
                      notice.roundId,
                    ).label
                  : null
              return (
                <div
                  key={notice.id}
                  data-red-watch-notice={isRedWatch ? "true" : undefined}
                  className={cn(
                    "flex items-start gap-2 rounded border px-2.5 py-1.5 font-mono text-[11px]",
                    isRedWatch
                      ? "border-destructive/45 bg-destructive/10 text-foreground"
                      : notice.level === "warning" ||
                          notice.text.includes("Direct fix landed:")
                        ? "border-warning/40 bg-warning-muted/50 text-foreground"
                        : "border-border bg-card text-foreground",
                  )}
                >
                  {notice.level === "warning" ? (
                    <AlertTriangle
                      className={cn(
                        "mt-0.5 size-3.5 shrink-0",
                        isRedWatch ? "text-destructive" : "text-warning",
                      )}
                    />
                  ) : (
                    <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  )}
                  {coderLabel !== null && (
                    <span
                      data-notice-coder={notice.laneId ?? undefined}
                      className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-sans text-[10px] font-medium text-muted-foreground"
                    >
                      {coderLabel}
                    </span>
                  )}
                  <span className="whitespace-pre-wrap">{notice.text}</span>
                </div>
              )
            },
          )}
        </section>
      )}

      {/* Standalone reports without a slot (fallback) */}
      {state.standaloneReports.length > 0 && (
        <section
          aria-label="Run reports"
          className="flex max-h-60 shrink-0 flex-col gap-2 overflow-y-auto border-b bg-card px-3 py-2"
        >
          {state.standaloneReports.map((report) => (
            <div key={report.id} className="flex flex-col gap-2">
              {report.reportKind === "watch" && report.grade !== null && (
                <div>
                  <WatchGradeBadge grade={report.grade} compact />
                </div>
              )}
              <MarkdownContent content={report.content} />
            </div>
          ))}
        </section>
      )}

      {/* Waiting rulings alert (above workspace until step 3) and single-pane workspace */}
      <div className="flex min-h-0 flex-1 flex-col">
        {state.waitingRulings.length > 0 && expandedRuling && hasWorkspace ? (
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
                resolveReportLink={resolveReportLink}
                slotsById={state.slotsById}
                rulingLaneLabels={rulingLaneLabels}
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
            resolveReportLink={resolveReportLink}
            slotsById={state.slotsById}
            rulingLaneLabels={rulingLaneLabels}
            fillHeight
            dispatch={dispatch}
          />
        ) : (
          <>
            <RulingBanner
              rulings={state.waitingRulings}
              resolveReportLink={resolveReportLink}
              slotsById={state.slotsById}
              rulingLaneLabels={rulingLaneLabels}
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
