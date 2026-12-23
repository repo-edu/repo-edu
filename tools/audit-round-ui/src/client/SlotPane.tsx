import { Button, cn } from "@repo-edu/ui"
import {
  AlertTriangle,
  ArrowDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Eye,
  EyeOff,
  FileText,
  Info,
} from "@repo-edu/ui/components/icons"
import { type Dispatch, type ReactNode, useEffect, useRef } from "react"
import {
  formatContext,
  formatContextDelta,
  formatElapsedMs,
  pathBasename,
} from "./format.js"
import { MarkdownContent } from "./MarkdownContent.js"
import type {
  KeptSlotState,
  RunViewAction,
  SlotItem,
  SlotState,
} from "./run-reducer.js"
import {
  StatusBadge,
  WatchGradeBadge,
  watchGradeStyles,
} from "./StatusBadge.js"

function renderSlotItem(item: SlotItem): ReactNode {
  switch (item.kind) {
    case "text":
      return (
        <div key={item.id} data-item-kind="text">
          <MarkdownContent content={item.text} />
        </div>
      )

    case "report": {
      const grade = item.reportKind === "watch" ? item.grade : null
      const gradeStyle = grade !== null ? watchGradeStyles(grade) : null
      return (
        <article
          key={item.id}
          data-item-kind="report"
          data-report-kind={item.reportKind}
          data-watch-grade={grade ?? undefined}
          className={cn(
            "rounded-md border bg-background/60 p-2.5",
            gradeStyle !== null
              ? ["border-l-4", gradeStyle.cardBorder]
              : "border-border",
          )}
        >
          <div
            className={cn(
              "mb-2 flex flex-wrap items-center justify-between gap-2 border-b pb-1.5 text-[11px] text-muted-foreground",
              gradeStyle !== null
                ? ["rounded-t px-2 py-1.5", gradeStyle.cardHeader]
                : "border-border/70",
            )}
          >
            <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wide text-foreground">
              <FileText
                className={cn(
                  "size-3.5",
                  gradeStyle !== null ? gradeStyle.text : "text-primary",
                )}
              />
              <span>{item.reportKind} report</span>
              {grade !== null && <WatchGradeBadge grade={grade} compact />}
            </span>
            {item.path !== null && (
              <span
                title={item.path}
                className="truncate font-mono text-[10px]"
              >
                {pathBasename(item.path)}
              </span>
            )}
          </div>
          <MarkdownContent content={item.content} />
        </article>
      )
    }

    case "tool": {
      const ctx = formatContext(item.context)
      const delta = formatContextDelta(item.contextDelta)
      return (
        <div
          key={item.id}
          data-item-kind="tool"
          className="flex flex-wrap items-baseline gap-2 rounded border border-border/70 bg-muted/40 px-2 py-1 font-mono text-[11px] text-muted-foreground"
        >
          <span className="shrink-0 text-foreground/80">
            {formatElapsedMs(item.stepMs)}
          </span>
          {ctx !== null && (
            <span className="shrink-0 text-[10px]">
              {ctx}
              {delta !== null ? ` (${delta})` : ""}
            </span>
          )}
          <span className="min-w-0 flex-1 break-all text-foreground">
            {item.invocation}
          </span>
        </div>
      )
    }

    case "diagnostic":
      return (
        <div
          key={item.id}
          data-item-kind="diagnostic"
          className="rounded border border-border/60 bg-muted/30 px-2 py-1 font-mono text-[11px] text-muted-foreground"
        >
          {item.text}
        </div>
      )

    case "notice":
      return (
        <div
          key={item.id}
          data-item-kind="notice"
          className={cn(
            "flex items-start gap-2 rounded border px-2.5 py-1.5 text-xs",
            item.level === "warning"
              ? "border-warning/40 bg-warning-muted/60 text-foreground"
              : "border-border bg-muted/40 text-foreground",
          )}
        >
          {item.level === "warning" ? (
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
          ) : (
            <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
          )}
          <span className="whitespace-pre-wrap">{item.text}</span>
        </div>
      )

    case "resumed":
      return (
        <div
          key={item.id}
          data-item-kind="resumed"
          className="flex items-center gap-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
        >
          <span className="h-px flex-1 bg-border" />
          <span>Session resumed</span>
          <span className="h-px flex-1 bg-border" />
        </div>
      )
  }
}

type SlotPaneProps = {
  readonly slot: SlotState
  readonly elapsedMs: number
  readonly showTools: boolean
  readonly autoFollow: boolean
  readonly isMaximized: boolean
  readonly isWaitingRuling: boolean
  readonly isFocused: boolean
  readonly hideTitle?: boolean
  readonly dispatch: Dispatch<RunViewAction>
}

export function SlotPane({
  slot,
  elapsedMs,
  showTools,
  autoFollow,
  isMaximized,
  isWaitingRuling,
  isFocused,
  hideTitle = false,
  dispatch,
}: SlotPaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const visibleItems = showTools
    ? slot.items
    : slot.items.filter((item) => item.kind !== "tool")

  const visibleCount = visibleItems.length
  const closing =
    slot.reason ?? (slot.outcome === null ? null : `Outcome: ${slot.outcome}`)

  useEffect(() => {
    if (!autoFollow || (visibleCount === 0 && closing === null)) return
    const element = scrollRef.current
    if (element === null) return
    element.scrollTop = element.scrollHeight
  }, [autoFollow, visibleCount, closing])

  const handleScroll = () => {
    const element = scrollRef.current
    if (element === null || !autoFollow) return
    const distanceFromBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight
    if (distanceFromBottom > 32) {
      dispatch({
        type: "set-auto-follow",
        slotId: slot.slotId,
        enabled: false,
      })
    }
  }

  const contextLabel = formatContext(slot.context)
  const modelLabel =
    slot.assistant !== null || slot.selection !== null
      ? [slot.assistant, slot.selection?.model, slot.selection?.effort]
          .filter((part): part is string => part !== null && part !== undefined)
          .join(" ")
      : null

  const watchGrade =
    slot.phase === "watch" && slot.status === "finished"
      ? slot.watchGrade
      : null
  const watchGradeStyle =
    !isWaitingRuling && watchGrade !== null
      ? watchGradeStyles(watchGrade)
      : null

  return (
    <section
      aria-label={`Slot ${slot.slotKey}`}
      data-slot-id={slot.slotId}
      data-slot-key={slot.slotKey}
      data-watch-grade={watchGrade ?? undefined}
      data-awaiting-ruling={isWaitingRuling ? "true" : undefined}
      data-focused={isFocused ? "true" : undefined}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-card",
        isWaitingRuling && "ring-2 ring-inset ring-warning",
        !isWaitingRuling && isFocused && "ring-2 ring-inset ring-primary/70",
      )}
    >
      <header
        className={cn(
          "flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-2.5 py-1.5",
          isWaitingRuling
            ? "bg-warning-muted/50"
            : watchGradeStyle !== null
              ? watchGradeStyle.headerTint
              : "bg-muted/40",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {!hideTitle && (
            <span className="font-mono text-xs font-semibold text-foreground">
              {slot.slotKey}
            </span>
          )}
          {watchGrade !== null && !isWaitingRuling ? (
            <WatchGradeBadge grade={watchGrade} compact />
          ) : (
            <StatusBadge
              status={isWaitingRuling ? "needs-ruling" : slot.status}
              compact
            />
          )}
          {slot.mode === "resumed" && (
            <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              resumed
            </span>
          )}
          {modelLabel !== null && (
            <span
              title={modelLabel}
              className="max-w-56 truncate font-mono text-[11px] text-muted-foreground"
            >
              {modelLabel}
            </span>
          )}
          <span
            data-slot-clock={slot.slotId}
            className="font-mono text-[11px] font-medium text-foreground"
            title={`${slot.clock.spanLabel} ${formatElapsedMs(slot.clock.spanMs)} · run ${formatElapsedMs(slot.clock.runMs)}`}
          >
            {formatElapsedMs(elapsedMs)}
          </span>
          {contextLabel !== null && (
            <span
              className="font-mono text-[11px] text-muted-foreground"
              title="Latest context usage"
            >
              ctx {contextLabel}
            </span>
          )}
          {slot.compactionCount > 0 && (
            <span className="rounded bg-warning-muted px-1.5 py-0.5 text-[10px] font-semibold text-warning">
              compacted ×{slot.compactionCount}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="toggle"
            aria-pressed={showTools}
            aria-label={`Show tool calls for ${slot.slotKey}`}
            onClick={() =>
              dispatch({ type: "toggle-tools", slotId: slot.slotId })
            }
          >
            {showTools ? (
              <Eye className="size-3" />
            ) : (
              <EyeOff className="size-3" />
            )}
            <span>
              {slot.toolCount > 0 ? `Tools (${slot.toolCount})` : "Tools"}
            </span>
          </Button>

          <Button
            type="button"
            size="xs"
            variant="toggle"
            aria-pressed={autoFollow}
            aria-label={`Auto-follow ${slot.slotKey}`}
            onClick={() =>
              dispatch({
                type: "set-auto-follow",
                slotId: slot.slotId,
                enabled: !autoFollow,
              })
            }
          >
            <ArrowDown className="size-3" />
            <span>Follow</span>
          </Button>

          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-pressed={isMaximized}
            aria-label={
              isMaximized
                ? `Restore ${slot.slotKey} pane`
                : `Maximise ${slot.slotKey} pane`
            }
            onClick={() =>
              dispatch({ type: "toggle-maximize-slot", slotId: slot.slotId })
            }
          >
            {isMaximized ? (
              <>
                <ChevronsDownUp className="size-3" />
                <span>Restore</span>
              </>
            ) : (
              <>
                <ChevronsUpDown className="size-3" />
                <span>Maximise</span>
              </>
            )}
          </Button>
        </div>
      </header>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5"
      >
        <div className="flex flex-col gap-2.5">
          {visibleItems.map(renderSlotItem)}

          {visibleItems.length === 0 && (
            <p className="text-xs text-muted-foreground">
              {slot.toolCount > 0 && !showTools
                ? `${slot.toolCount} tool ${slot.toolCount === 1 ? "call" : "calls"} hidden — toggle Tools to inspect.`
                : slot.status === "running"
                  ? "Waiting for output…"
                  : slot.outcome !== null
                    ? `Outcome: ${slot.outcome}`
                    : "No prose output recorded."}
            </p>
          )}

          {closing !== null && visibleItems.length > 0 && (
            <div
              className={cn(
                "rounded border px-2.5 py-1.5 font-mono text-xs",
                slot.status === "failed"
                  ? "border-destructive/40 bg-destructive/10 text-destructive"
                  : "border-border bg-muted/40 text-muted-foreground",
              )}
            >
              {closing}
            </div>
          )}

          {slot.reason !== null && visibleItems.length === 0 && (
            <div className="rounded border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 font-mono text-xs text-destructive">
              {slot.reason}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

type KeptSlotPaneProps = {
  readonly kept: KeptSlotState
  readonly isFocused: boolean
}

export function KeptSlotPane({ kept, isFocused }: KeptSlotPaneProps) {
  const modelLabel = [
    kept.assistant,
    kept.selection.model,
    kept.selection.effort,
  ]
    .filter((part): part is string => part !== null)
    .join(" ")

  return (
    <section
      aria-label={`Kept slot ${kept.slotKey}`}
      data-kept-pane={kept.slotId}
      data-slot-key={kept.slotKey}
      data-focused={isFocused ? "true" : undefined}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-card",
        isFocused && "ring-2 ring-inset ring-primary/70",
      )}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-2.5 py-1.5">
        <span className="font-mono text-xs font-semibold text-foreground">
          {kept.slotKey}
        </span>
        <StatusBadge status="finished" compact />
        <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          kept
        </span>
        {modelLabel.length > 0 && (
          <span
            title={modelLabel}
            className="max-w-56 truncate font-mono text-[11px] text-muted-foreground"
          >
            {modelLabel}
          </span>
        )}
        {kept.selection.tag !== null && (
          <span className="font-mono text-[11px] text-muted-foreground">
            ({kept.selection.tag})
          </span>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5 text-xs">
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground">
            Kept from an earlier run. No earlier viewer log is loaded for this
            audit.
          </p>
          <div className="flex items-start gap-2 rounded border border-border bg-muted/30 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
            <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span data-kept-report-path={kept.reportPath} className="break-all">
              {kept.reportPath}
            </span>
          </div>
        </div>
      </div>
    </section>
  )
}
