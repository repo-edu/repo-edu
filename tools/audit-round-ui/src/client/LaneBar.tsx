import type { ViewerWatchGrade } from "@repo-edu/audit-round/viewer-protocol"
import {
  Button,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@repo-edu/ui"
import type { Dispatch } from "react"
import { formatElapsedMs, pathBasename } from "./format.js"
import type {
  NavAuditLaneEntry,
  NavCoderEntry,
  NavItemUrgency,
  RunNavigation,
} from "./navigation.js"
import type { RunViewAction } from "./run-reducer.js"
import { watchGradeStyles } from "./StatusBadge.js"

export function navDotClass(
  state: NavItemUrgency,
  watchGrade: ViewerWatchGrade | null,
): string {
  if (state === "awaiting-ruling") return "bg-warning animate-pulse"
  if (state === "running") return "bg-primary animate-pulse"
  if (state === "failed") return "bg-destructive"
  if (state === "stopped") return "bg-muted-foreground"
  if (watchGrade !== null) return watchGradeStyles(watchGrade).dot
  return "bg-success"
}

function auditLaneSummaryText(entry: NavAuditLaneEntry): string {
  const parts = [entry.tooltip.name]
  if (entry.tooltip.modelLine !== null) parts.push(entry.tooltip.modelLine)
  if (entry.tooltip.statusText !== null) parts.push(entry.tooltip.statusText)
  if (entry.tooltip.clockMs !== null) {
    parts.push(formatElapsedMs(entry.tooltip.clockMs))
  }
  return parts.join(" · ")
}

function coderSummaryText(entry: NavCoderEntry): string {
  const parts = [entry.tooltip.name]
  if (entry.tooltip.modelLine !== null) parts.push(entry.tooltip.modelLine)
  if (entry.statusText !== null) parts.push(entry.statusText)
  if (entry.tooltip.worktreePath !== null) {
    parts.push(pathBasename(entry.tooltip.worktreePath))
  }
  if (entry.tooltip.clockMs !== null) {
    parts.push(formatElapsedMs(entry.tooltip.clockMs))
  }
  return parts.join(" · ")
}

function AuditLaneButton({
  entry,
  roundId,
  indented,
  dispatch,
}: {
  readonly entry: NavAuditLaneEntry
  readonly roundId: string
  readonly indented: boolean
  readonly dispatch: Dispatch<RunViewAction>
}) {
  const summary = auditLaneSummaryText(entry)
  const entryKey =
    entry.auditor !== null ? `auditor-${entry.auditor}` : "shared"
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant={entry.selected ? "selection" : "ghost"}
          aria-pressed={entry.selected}
          aria-label={summary}
          data-audit-lane-entry={entryKey}
          data-nav-state={entry.state}
          data-awaiting-ruling={entry.isWaitingRuling ? "true" : undefined}
          data-watch-grade={entry.watchGrade ?? undefined}
          className={cn(
            "h-auto w-full flex-col gap-0.5 px-1 py-1",
            indented ? "min-h-6" : "min-h-7",
            entry.isWaitingRuling && "ring-1 ring-inset ring-warning/70",
          )}
          onClick={() =>
            dispatch({
              type: "select-audit-lane",
              roundId,
              auditor: entry.auditor,
            })
          }
        >
          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold leading-none">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                navDotClass(entry.state, entry.watchGrade),
              )}
            />
            <span>{entry.label}</span>
          </span>
          {entry.runningPhase !== null && (
            <span
              data-running-phase={entry.runningPhase}
              className="max-w-full truncate font-mono text-[9px] font-normal leading-tight text-muted-foreground"
            >
              {entry.runningPhase}
            </span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right" className="flex flex-col gap-0.5 font-sans">
        <div className="font-semibold">{entry.tooltip.name}</div>
        {entry.tooltip.modelLine !== null && (
          <div className="font-mono text-[11px] opacity-90">
            {entry.tooltip.modelLine}
          </div>
        )}
        <div className="flex items-center gap-2 text-[11px] opacity-90">
          {entry.tooltip.statusText !== null && (
            <span className="uppercase tracking-wide">
              {entry.tooltip.statusText}
            </span>
          )}
          {entry.tooltip.clockMs !== null && (
            <span className="font-mono">
              {formatElapsedMs(entry.tooltip.clockMs)}
            </span>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

type LaneBarProps = {
  readonly navigation: RunNavigation
  readonly dispatch: Dispatch<RunViewAction>
}

export function LaneBar({ navigation, dispatch }: LaneBarProps) {
  if (!navigation.showLaneBar) return null
  const { shownRoundId } = navigation

  return (
    <aside
      aria-label="Parallel lanes"
      data-lane-bar="true"
      className="flex w-[66px] shrink-0 flex-col gap-1 overflow-y-auto border-r bg-muted/25 px-1 py-1.5"
    >
      {navigation.hasCoderBar
        ? navigation.coders.map((coder) => {
            const summary = coderSummaryText(coder)
            const entryKey = coder.chainLaneId ?? "reports"
            return (
              <div key={entryKey} className="flex flex-col gap-0.5">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="xs"
                      variant={coder.selected ? "selection" : "ghost"}
                      aria-pressed={coder.selected}
                      aria-disabled={coder.disabled || undefined}
                      aria-label={summary}
                      data-coder-entry={entryKey}
                      data-nav-state={coder.state}
                      data-awaiting-ruling={
                        coder.isWaitingRuling ? "true" : undefined
                      }
                      data-watch-grade={coder.watchGrade ?? undefined}
                      className={cn(
                        "h-auto min-h-7 w-full flex-col gap-0.5 px-1 py-1",
                        coder.disabled && "opacity-60",
                        coder.isWaitingRuling &&
                          "ring-1 ring-inset ring-warning/70",
                      )}
                      onClick={() => {
                        if (coder.disabled) return
                        dispatch({
                          type: "select-coder",
                          chainLaneId: coder.chainLaneId,
                        })
                      }}
                    >
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold leading-none">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            navDotClass(coder.state, coder.watchGrade),
                          )}
                        />
                        <span>{coder.label}</span>
                      </span>
                      {coder.statusText !== null && (
                        <span
                          data-coder-status={coder.statusText}
                          className={cn(
                            "max-w-full truncate text-[9px] font-medium leading-tight",
                            coder.state === "failed"
                              ? "text-destructive"
                              : coder.state === "awaiting-ruling"
                                ? "text-warning"
                                : "text-muted-foreground",
                          )}
                        >
                          {coder.statusText}
                        </span>
                      )}
                      {coder.statusText === null &&
                        coder.runningPhase !== null && (
                          <span
                            data-running-phase={coder.runningPhase}
                            className="max-w-full truncate font-mono text-[9px] font-normal leading-tight text-muted-foreground"
                          >
                            {coder.runningPhase}
                          </span>
                        )}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="right"
                    className="flex flex-col gap-0.5 font-sans"
                  >
                    <div className="font-semibold">{coder.tooltip.name}</div>
                    {coder.tooltip.modelLine !== null && (
                      <div className="font-mono text-[11px] opacity-90">
                        {coder.tooltip.modelLine}
                      </div>
                    )}
                    {coder.tooltip.worktreePath !== null && (
                      <div className="font-mono text-[10px] opacity-80">
                        {coder.tooltip.worktreePath}
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-[11px] opacity-90">
                      {coder.statusText !== null && (
                        <span className="uppercase tracking-wide">
                          {coder.statusText}
                        </span>
                      )}
                      {coder.tooltip.clockMs !== null && (
                        <span className="font-mono">
                          {formatElapsedMs(coder.tooltip.clockMs)}
                        </span>
                      )}
                    </div>
                  </TooltipContent>
                </Tooltip>

                {coder.auditLanes.length > 0 && shownRoundId !== null && (
                  <div
                    data-coder-lanes={coder.chainLaneId ?? undefined}
                    className="ml-1.5 flex flex-col gap-0.5 border-l border-border/70 pl-1"
                  >
                    {coder.auditLanes.map((lane) => (
                      <AuditLaneButton
                        key={lane.auditor ?? "shared"}
                        entry={lane}
                        roundId={shownRoundId}
                        indented
                        dispatch={dispatch}
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })
        : shownRoundId !== null &&
          navigation.auditLanes.map((lane) => (
            <AuditLaneButton
              key={lane.auditor ?? "shared"}
              entry={lane}
              roundId={shownRoundId}
              indented={false}
              dispatch={dispatch}
            />
          ))}
    </aside>
  )
}
