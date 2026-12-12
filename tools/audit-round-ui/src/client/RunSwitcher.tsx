import {
  VIEWER_URL,
  type ViewerRunEntry,
} from "@repo-edu/audit-round/viewer-protocol"
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Separator,
} from "@repo-edu/ui"
import {
  AlertTriangle,
  Check,
  ChevronDown,
  List,
  Monitor,
} from "@repo-edu/ui/components/icons"
import { type MouseEvent, useState } from "react"
import { formatDurationMs, runRoutePath } from "./format.js"
import { StatusBadge } from "./StatusBadge.js"

function isActiveRun(run: ViewerRunEntry): boolean {
  return run.status === "running" || run.status === "awaiting-ruling"
}

function runGlobalElapsedMs(run: ViewerRunEntry, now: number): number {
  const end = isActiveRun(run) ? now : (run.endedAt ?? run.startedAt)
  return Math.max(0, end - run.startedAt)
}

type RunSwitcherProps = {
  readonly runs: readonly ViewerRunEntry[]
  readonly selectedRunId: string | null
  readonly connected: boolean
  readonly now: number
  readonly onSelectRun: (runId: string) => void
}

export function RunSwitcher({
  runs,
  selectedRunId,
  connected,
  now,
  onSelectRun,
}: RunSwitcherProps) {
  const [historyOpen, setHistoryOpen] = useState(false)
  const activeRuns = runs.filter(isActiveRun)
  const finishedRuns = runs.filter((run) => !isActiveRun(run))
  const selectedFinishedRun = finishedRuns.find(
    (run) => run.runId === selectedRunId,
  )

  const handleLinkClick = (
    event: MouseEvent<HTMLAnchorElement>,
    runId: string,
  ) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    event.preventDefault()
    onSelectRun(runId)
    setHistoryOpen(false)
  }

  const renderRunTab = (run: ViewerRunEntry) => {
    const selected = run.runId === selectedRunId
    const waitingCount = run.waitingRulings.length
    const awaitingRuling = waitingCount > 0 || run.status === "awaiting-ruling"
    const elapsed = formatDurationMs(runGlobalElapsedMs(run, now))
    return (
      <a
        key={run.runId}
        href={runRoutePath(run.runId)}
        aria-current={selected ? "page" : undefined}
        data-run-id={run.runId}
        data-awaiting-ruling={awaitingRuling ? "true" : undefined}
        title={`${run.title}\nTarget: ${run.target}\nCommand: ${run.command}`}
        onClick={(event) => handleLinkClick(event, run.runId)}
        className={cn(
          "flex shrink-0 items-center gap-2 rounded-md border px-2.5 py-1 text-xs transition-colors",
          selected
            ? "border-primary bg-selection text-foreground shadow-xs"
            : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
          awaitingRuling &&
            "border-warning/70 ring-1 ring-warning/40 bg-warning-muted/60 text-foreground",
        )}
      >
        <StatusBadge status={run.status} compact />
        <span className="max-w-52 truncate font-medium text-foreground">
          {run.target || run.title}
        </span>
        <span className="font-mono text-[11px] text-muted-foreground">
          {elapsed}
        </span>
        {awaitingRuling && (
          <span className="inline-flex items-center gap-1 rounded bg-warning px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-warning-foreground">
            <AlertTriangle className="size-3" />
            <span>
              {waitingCount > 1 ? `Rulings (${waitingCount})` : "Ruling"}
            </span>
          </span>
        )}
      </a>
    )
  }

  const renderHistoryItem = (run: ViewerRunEntry) => {
    const selected = run.runId === selectedRunId
    const elapsed = formatDurationMs(runGlobalElapsedMs(run, now))
    return (
      <DropdownMenuItem
        key={run.runId}
        asChild
        className={cn(
          "flex w-full flex-col items-stretch gap-0.5 rounded-md border px-2.5 py-2 text-left",
          selected
            ? "border-primary/40 bg-selection text-foreground focus:bg-selection"
            : "border-transparent text-muted-foreground",
        )}
      >
        <a
          href={runRoutePath(run.runId)}
          aria-current={selected ? "page" : undefined}
          data-run-id={run.runId}
          title={`${run.title}\nTarget: ${run.target}\nCommand: ${run.command}`}
          onClick={(event) => handleLinkClick(event, run.runId)}
          className="no-underline"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <StatusBadge status={run.status} compact className="mt-0.5" />
              <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] font-medium text-foreground">
                {run.target || run.title}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
              <span className="font-mono text-[11px] text-muted-foreground">
                {elapsed}
              </span>
              {selected && <Check className="size-3.5 text-primary" />}
            </div>
          </div>
          {run.command.length > 0 && (
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              {run.command}
            </span>
          )}
        </a>
      </DropdownMenuItem>
    )
  }

  return (
    <header className="flex shrink-0 flex-col border-b bg-card">
      <div className="flex items-center gap-3 px-3 py-1.5">
        <div className="flex shrink-0 items-center gap-2">
          <Monitor className="size-4 text-primary" />
          <span className="text-sm font-semibold tracking-tight text-foreground">
            Audit-round Viewer
          </span>
          <span className="hidden font-mono text-[11px] text-muted-foreground sm:inline">
            {VIEWER_URL}
          </span>
        </div>

        <Separator orientation="vertical" className="h-4" />

        <nav
          aria-label="Watched runs"
          className="flex min-w-0 flex-1 items-center gap-2 py-0.5"
        >
          {runs.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              No runs attached yet
            </span>
          ) : (
            <>
              {activeRuns.length > 0 && (
                <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
                  <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Active
                  </span>
                  {activeRuns.map(renderRunTab)}
                </div>
              )}
              {activeRuns.length > 0 && finishedRuns.length > 0 && (
                <Separator
                  orientation="vertical"
                  className="mx-1 h-4 shrink-0"
                />
              )}
              {finishedRuns.length > 0 && (
                <DropdownMenu
                  modal={false}
                  open={historyOpen && finishedRuns.length > 0}
                  onOpenChange={setHistoryOpen}
                >
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      data-history-trigger="true"
                      data-history-selected={
                        selectedFinishedRun !== undefined ? "true" : undefined
                      }
                      className={cn(
                        "flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                        selectedFinishedRun !== undefined
                          ? "border-primary bg-selection text-foreground shadow-xs"
                          : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <List className="size-3.5 shrink-0" />
                      <span>History ({finishedRuns.length})</span>
                      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    onEscapeKeyDown={(event) => event.stopPropagation()}
                    className="w-[28rem] max-w-[calc(100vw-1.5rem)] p-0"
                  >
                    <div className="flex items-center justify-between border-b px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <span>Recent runs</span>
                      <span className="font-mono font-normal">
                        {finishedRuns.length}
                      </span>
                    </div>
                    <div className="max-h-[65vh] overflow-y-auto p-1">
                      {finishedRuns.map(renderHistoryItem)}
                    </div>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          )}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full",
              connected ? "bg-success" : "bg-warning animate-pulse",
            )}
          />
          <span>{connected ? "Connected" : "Reconnecting…"}</span>
        </div>
      </div>
    </header>
  )
}
