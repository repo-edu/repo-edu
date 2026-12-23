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
  Check,
  ChevronDown,
  List,
  Monitor,
} from "@repo-edu/ui/components/icons"
import {
  type MouseEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { formatDurationMs, runRoutePath } from "./format.js"
import { StatusBadge, statusLabel } from "./StatusBadge.js"
import {
  computeSwitcherLayout,
  createFullSwitcherLayout,
  DEFAULT_MIN_CENTER_GAP_PX,
  DEFAULT_OVERFLOW_BUTTON_WIDTH_PX,
  DEFAULT_TAB_GAP_PX,
  estimateActiveTabMetric,
  layoutsEqual,
  type SwitcherLayout,
  TAB_MIN_WIDTH_PX,
} from "./switcher-layout.js"

function isActiveRun(run: ViewerRunEntry): boolean {
  return run.status === "running" || run.status === "awaiting-ruling"
}

function isAwaitingRuling(run: ViewerRunEntry): boolean {
  return run.waitingRulings.length > 0 || run.status === "awaiting-ruling"
}

function runGlobalElapsedMs(run: ViewerRunEntry, now: number): number {
  const end = isActiveRun(run) ? now : (run.endedAt ?? run.startedAt)
  return Math.max(0, end - run.startedAt)
}

function readMeasuredWidth(
  root: HTMLElement,
  key: string,
  fallback: number,
): number {
  const el = root.querySelector<HTMLElement>(`[data-switcher-measure="${key}"]`)
  if (el === null) return 0
  return Math.max(el.scrollWidth, el.offsetWidth) || fallback
}

function findTabLabelElement(
  root: HTMLElement,
  runId: string,
): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>("[data-tab-label]")) {
    if (el.getAttribute("data-tab-label") === runId) {
      return el
    }
  }
  return null
}

type CollapsibleSlotProps = {
  readonly visible: boolean
  readonly measureKey: string
  readonly className?: string
  readonly children: ReactNode
}

function CollapsibleSlot({
  visible,
  measureKey,
  className,
  children,
}: CollapsibleSlotProps) {
  return (
    <span
      aria-hidden={!visible || undefined}
      data-collapsed={visible ? undefined : "true"}
      data-switcher-slot={measureKey}
      className={cn(
        "inline-grid shrink-0 transition-[grid-template-columns,opacity] duration-150 ease-out motion-reduce:transition-none",
        visible
          ? "grid-cols-[1fr] opacity-100"
          : "pointer-events-none grid-cols-[0fr] opacity-0",
        className,
      )}
    >
      <span className="min-w-0 overflow-hidden">
        <span
          data-switcher-measure={measureKey}
          className="inline-flex items-center whitespace-nowrap"
        >
          {children}
        </span>
      </span>
    </span>
  )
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
  const [openMenu, setOpenMenu] = useState<"history" | "overflow" | null>(null)
  const activeRuns = runs.filter(isActiveRun)
  const finishedRuns = runs.filter((run) => !isActiveRun(run))
  const [layout, setLayout] = useState<SwitcherLayout>(() =>
    createFullSwitcherLayout(
      activeRuns.map((run) => run.runId),
      runs.length > 0,
      activeRuns.length > 0,
    ),
  )
  const headerRef = useRef<HTMLDivElement | null>(null)
  const isSelected = (run: ViewerRunEntry) => run.runId === selectedRunId
  const selectedFinishedIndex = finishedRuns.findIndex(isSelected)
  const selectedFinishedRun =
    selectedFinishedIndex >= 0 ? finishedRuns[selectedFinishedIndex] : null
  const connectionLabel = connected ? "Connected" : "Reconnecting…"

  useLayoutEffect(() => {
    const headerEl = headerRef.current
    if (headerEl === null) return

    const measure = () => {
      const currentActiveRuns = runs.filter(isActiveRun)
      const availableWidth = headerEl.clientWidth
      const hasRuns = runs.length > 0
      const hasFinishedRuns = currentActiveRuns.length < runs.length
      const hasSelectedFinishedRun = runs.some(
        (run) => !isActiveRun(run) && run.runId === selectedRunId,
      )
      const historyLabelWidth = hasFinishedRuns
        ? readMeasuredWidth(
            headerEl,
            "history-label",
            hasSelectedFinishedRun ? 104 : 78,
          ) + 18
        : 0
      const rightDividerWidth = hasFinishedRuns
        ? readMeasuredWidth(headerEl, "right-divider", 17)
        : 0
      const historyIconsWidth = hasFinishedRuns
        ? readMeasuredWidth(headerEl, "history-icon-left", 20) +
          readMeasuredWidth(headerEl, "history-icon-right", 20)
        : 0
      const connDotWidth = readMeasuredWidth(headerEl, "conn-dot", 8)
      const rightBaseWidth =
        historyLabelWidth + rightDividerWidth + connDotWidth
      const activeTabs = currentActiveRuns.map((run) => {
        const label = run.target || run.title
        const awaitingRuling = isAwaitingRuling(run)
        const labelEl = findTabLabelElement(headerEl, run.runId)
        const measuredLabelWidth =
          labelEl !== null
            ? Math.max(labelEl.scrollWidth, labelEl.offsetWidth)
            : undefined
        const badgeEl = labelEl?.parentElement?.querySelector("[data-status]")
        const measuredFullBadgeWidth =
          badgeEl && !badgeEl.hasAttribute("data-dot-only")
            ? Math.max(
                badgeEl.scrollWidth,
                (badgeEl as HTMLElement).offsetWidth,
              )
            : undefined
        return estimateActiveTabMetric(
          run.runId,
          label,
          awaitingRuling,
          measuredLabelWidth,
          measuredFullBadgeWidth,
        )
      })
      const overflowTriggerEl = headerEl.querySelector<HTMLElement>(
        '[data-active-overflow-trigger="true"]',
      )
      const overflowButtonWidth =
        overflowTriggerEl !== null
          ? Math.max(
              overflowTriggerEl.scrollWidth,
              overflowTriggerEl.offsetWidth,
            ) || DEFAULT_OVERFLOW_BUTTON_WIDTH_PX
          : DEFAULT_OVERFLOW_BUTTON_WIDTH_PX

      const measurements = {
        availableWidth,
        hasRuns,
        hasFinishedRuns,
        connected,
        urlWidth: readMeasuredWidth(headerEl, "url", 140),
        activeLabelWidth: readMeasuredWidth(headerEl, "active-label", 48),
        connectedLabelWidth: readMeasuredWidth(
          headerEl,
          "connected-label",
          connected ? 68 : 92,
        ),
        brandTitleWidth: readMeasuredWidth(headerEl, "brand-title", 134),
        brandIconWidth: readMeasuredWidth(headerEl, "brand-icon", 24),
        brandDividerWidth: readMeasuredWidth(headerEl, "brand-divider", 21),
        historyIconsWidth,
        rightBaseWidth,
        emptyLabelWidth: !hasRuns
          ? readMeasuredWidth(headerEl, "empty-label", 120)
          : 0,
        minCenterGap: DEFAULT_MIN_CENTER_GAP_PX,
        overflowButtonWidth,
        tabGap: DEFAULT_TAB_GAP_PX,
        activeTabs,
        selectedRunId,
      }

      setLayout((previous) => {
        const next = computeSwitcherLayout(measurements, previous)
        return layoutsEqual(previous, next) ? previous : next
      })
    }

    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(headerEl)
    return () => observer.disconnect()
  }, [runs, selectedRunId, connected])

  const overflowIdSet = new Set(layout.overflowRunIds)
  const visibleActiveRuns = activeRuns.filter(
    (run) => !overflowIdSet.has(run.runId),
  )
  const overflowActiveRuns = activeRuns.filter((run) =>
    overflowIdSet.has(run.runId),
  )
  const overflowHasWaitingRuling = overflowActiveRuns.some(isAwaitingRuling)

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
    setOpenMenu(null)
  }

  const renderRunTab = (run: ViewerRunEntry) => {
    const selected = isSelected(run)
    const awaitingRuling = isAwaitingRuling(run)
    const label = run.target || run.title
    const tabMinWidth =
      visibleActiveRuns.length > 1 && layout.stage >= 5
        ? Math.min(
            estimateActiveTabMetric(run.runId, label, awaitingRuling)
              .compactWidth,
            TAB_MIN_WIDTH_PX,
          )
        : undefined
    return (
      <a
        key={run.runId}
        href={runRoutePath(run.runId)}
        aria-current={selected ? "page" : undefined}
        data-run-id={run.runId}
        data-awaiting-ruling={awaitingRuling ? "true" : undefined}
        title={`${run.title}\nTarget: ${run.target}\nCommand: ${run.command}`}
        onClick={(event) => handleLinkClick(event, run.runId)}
        style={
          tabMinWidth !== undefined
            ? { minWidth: `${tabMinWidth}px` }
            : undefined
        }
        className={cn(
          "flex min-w-0 shrink items-center gap-1.5 rounded-md border px-2 py-1 text-xs whitespace-nowrap transition-colors",
          selected
            ? "border-primary bg-selection text-foreground shadow-xs"
            : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
          awaitingRuling &&
            "border-warning/70 ring-1 ring-warning/40 bg-warning-muted/60 text-foreground",
        )}
      >
        <StatusBadge
          status={run.status}
          compact
          dotOnly={layout.compactBadges}
        />
        <span
          data-tab-label={run.runId}
          className="min-w-0 max-w-52 truncate font-medium text-foreground"
        >
          {label}
        </span>
      </a>
    )
  }

  const renderMenuRunItem = (run: ViewerRunEntry, position?: number) => {
    const selected = isSelected(run)
    const awaitingRuling = isAwaitingRuling(run)
    const elapsed = formatDurationMs(runGlobalElapsedMs(run, now))
    return (
      <DropdownMenuItem
        key={run.runId}
        asChild
        className={cn(
          "flex w-full flex-col items-stretch gap-0.5 rounded-md border px-2.5 py-2 text-left",
          selected
            ? "border-primary/40 bg-selection text-foreground focus:bg-selection"
            : awaitingRuling
              ? "border-warning/60 bg-warning-muted/40 text-foreground"
              : "border-transparent text-muted-foreground",
        )}
      >
        <a
          href={runRoutePath(run.runId)}
          aria-current={selected ? "page" : undefined}
          data-run-id={run.runId}
          data-awaiting-ruling={awaitingRuling ? "true" : undefined}
          title={`${run.title}\nTarget: ${run.target}\nCommand: ${run.command}`}
          onClick={(event) => handleLinkClick(event, run.runId)}
          className="no-underline"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              {position !== undefined && (
                <span
                  data-history-index={position}
                  className={cn(
                    "mt-0.5 shrink-0 font-mono text-[11px] tabular-nums",
                    selected
                      ? "font-semibold text-primary"
                      : "text-muted-foreground",
                  )}
                >
                  #{position}
                </span>
              )}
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
    <header className="shrink-0 border-b bg-card px-3 py-1.5">
      <div ref={headerRef} className="flex w-full min-w-0 items-center">
        <div
          title={`Audit-round Viewer — ${VIEWER_URL}`}
          className="flex shrink-0 items-center"
        >
          <CollapsibleSlot
            visible={layout.showBrandIcon}
            measureKey="brand-icon"
          >
            <span className="inline-flex items-center pr-2">
              <Monitor className="size-4 text-primary" />
            </span>
          </CollapsibleSlot>
          <CollapsibleSlot
            visible={layout.showBrandTitle}
            measureKey="brand-title"
          >
            <span className="text-sm font-semibold tracking-tight text-foreground">
              Audit-round Viewer
            </span>
          </CollapsibleSlot>
          <CollapsibleSlot visible={layout.showUrl} measureKey="url">
            <span className="pl-2 font-mono text-[11px] text-muted-foreground">
              {VIEWER_URL}
            </span>
          </CollapsibleSlot>
          {(runs.length === 0 || activeRuns.length > 0) && (
            <CollapsibleSlot
              visible={layout.showBrandDivider}
              measureKey="brand-divider"
            >
              <span className="inline-flex items-center px-2.5">
                <Separator orientation="vertical" className="h-4" />
              </span>
            </CollapsibleSlot>
          )}
        </div>

        <nav
          aria-label="Watched runs"
          className="flex min-w-0 flex-1 items-center py-0.5 pr-2"
        >
          {runs.length === 0 ? (
            <span
              data-switcher-measure="empty-label"
              className="truncate text-xs text-muted-foreground"
            >
              No runs attached yet
            </span>
          ) : activeRuns.length > 0 ? (
            <>
              <CollapsibleSlot
                visible={layout.showActiveLabel}
                measureKey="active-label"
              >
                <span className="pr-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Active
                </span>
              </CollapsibleSlot>
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {visibleActiveRuns.map(renderRunTab)}
                {overflowActiveRuns.length > 0 && (
                  <DropdownMenu
                    modal={false}
                    open={
                      openMenu === "overflow" && overflowActiveRuns.length > 0
                    }
                    onOpenChange={(open) =>
                      setOpenMenu(open ? "overflow" : null)
                    }
                  >
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        data-active-overflow-trigger="true"
                        data-awaiting-ruling={
                          overflowHasWaitingRuling ? "true" : undefined
                        }
                        aria-label={`${overflowActiveRuns.length} more active ${overflowActiveRuns.length === 1 ? "run" : "runs"}`}
                        title={`${overflowActiveRuns.length} more active ${overflowActiveRuns.length === 1 ? "run" : "runs"}`}
                        className={cn(
                          "flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                          overflowHasWaitingRuling
                            ? "border-warning/70 ring-1 ring-warning/40 bg-warning-muted/60 text-foreground hover:bg-warning-muted"
                            : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground",
                        )}
                      >
                        {overflowHasWaitingRuling && (
                          <span
                            aria-hidden="true"
                            className="size-1.5 rounded-full bg-warning animate-pulse"
                          />
                        )}
                        <span>+{overflowActiveRuns.length}</span>
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      onEscapeKeyDown={(event) => event.stopPropagation()}
                      className="w-[24rem] max-w-[calc(100vw-1.5rem)] p-0"
                    >
                      <div className="flex items-center justify-between border-b px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        <span>More active runs</span>
                        <span className="font-mono font-normal">
                          {overflowActiveRuns.length}
                        </span>
                      </div>
                      <div className="max-h-[65vh] overflow-y-auto p-1">
                        {overflowActiveRuns.map((run) =>
                          renderMenuRunItem(run),
                        )}
                      </div>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </>
          ) : null}
        </nav>

        <div className="flex shrink-0 items-center">
          {finishedRuns.length > 0 && (
            <>
              <DropdownMenu
                modal={false}
                open={openMenu === "history" && finishedRuns.length > 0}
                onOpenChange={(open) => setOpenMenu(open ? "history" : null)}
              >
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    data-history-trigger="true"
                    data-history-selected-index={
                      selectedFinishedRun !== null
                        ? String(selectedFinishedIndex + 1)
                        : undefined
                    }
                    title={
                      selectedFinishedRun !== null
                        ? `Viewing History #${selectedFinishedIndex + 1} of ${finishedRuns.length}\nStatus: ${statusLabel(selectedFinishedRun.status)}\n${selectedFinishedRun.title}\nTarget: ${selectedFinishedRun.target}\nCommand: ${selectedFinishedRun.command}`
                        : `History (${finishedRuns.length})`
                    }
                    className={cn(
                      "flex shrink-0 items-center rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                      selectedFinishedRun !== null
                        ? "border-primary bg-selection text-foreground shadow-xs hover:bg-selection/85 data-[state=open]:bg-selection/85"
                        : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground",
                    )}
                  >
                    <CollapsibleSlot
                      visible={layout.showHistoryIcons}
                      measureKey="history-icon-left"
                    >
                      <span className="inline-flex items-center pr-1.5">
                        <List className="size-3.5 shrink-0" />
                      </span>
                    </CollapsibleSlot>
                    <span
                      data-switcher-measure="history-label"
                      className="inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {selectedFinishedRun !== null ? (
                        <>
                          <span>History</span>
                          <span
                            aria-hidden="true"
                            className="text-muted-foreground"
                          >
                            ·
                          </span>
                          <StatusBadge
                            status={selectedFinishedRun.status}
                            compact
                            dotOnly
                          />
                          <span className="font-mono text-[11px] tabular-nums">
                            #{selectedFinishedIndex + 1}/{finishedRuns.length}
                          </span>
                        </>
                      ) : (
                        <>History ({finishedRuns.length})</>
                      )}
                    </span>
                    <CollapsibleSlot
                      visible={layout.showHistoryIcons}
                      measureKey="history-icon-right"
                    >
                      <span className="inline-flex items-center pl-1.5">
                        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                      </span>
                    </CollapsibleSlot>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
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
                    {finishedRuns.map((run, index) =>
                      renderMenuRunItem(run, index + 1),
                    )}
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
              <span
                data-switcher-measure="right-divider"
                className="inline-flex shrink-0 items-center px-2"
              >
                <Separator orientation="vertical" className="h-4 shrink-0" />
              </span>
            </>
          )}

          <output
            title={connectionLabel}
            aria-label={connectionLabel}
            className="flex shrink-0 items-center text-[11px] text-muted-foreground"
          >
            <span
              data-switcher-measure="conn-dot"
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                connected ? "bg-success" : "bg-warning animate-pulse",
              )}
            />
            <CollapsibleSlot
              visible={layout.showConnectedLabel}
              measureKey="connected-label"
            >
              <span className="pl-1.5">{connectionLabel}</span>
            </CollapsibleSlot>
          </output>
        </div>
      </div>
    </header>
  )
}
