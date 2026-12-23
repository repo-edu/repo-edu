import type {
  ViewerLaneStatus,
  ViewerRunStatus,
  ViewerWatchGrade,
} from "@repo-edu/audit-round/viewer-protocol"
import { cn } from "@repo-edu/ui"
import type { SlotRuntimeStatus } from "./run-reducer.js"

export type AnyViewerStatus =
  ViewerRunStatus | ViewerLaneStatus | SlotRuntimeStatus

export function statusLabel(status: AnyViewerStatus): string {
  switch (status) {
    case "awaiting-ruling":
    case "needs-ruling":
      return "awaiting ruling"
    case "in-progress":
      return "running"
    case "red-watch":
      return "red watch"
    default:
      return status
  }
}

function statusClasses(status: AnyViewerStatus): {
  readonly pill: string
  readonly dot: string
} {
  switch (status) {
    case "running":
    case "in-progress":
    case "building":
    case "auditing":
      return {
        pill: "border-primary/30 bg-primary/10 text-primary",
        dot: "bg-primary animate-pulse",
      }
    case "awaiting-ruling":
    case "needs-ruling":
      return {
        pill: "border-warning/40 bg-warning-muted text-warning",
        dot: "bg-warning animate-pulse",
      }
    case "finished":
    case "built":
      return {
        pill: "border-success/30 bg-success/10 text-success",
        dot: "bg-success",
      }
    case "red-watch":
      return {
        pill: "border-destructive/45 bg-destructive/15 text-destructive",
        dot: "bg-destructive",
      }
    case "failed":
      return {
        pill: "border-destructive/35 bg-destructive/10 text-destructive",
        dot: "bg-destructive",
      }
    case "interrupted":
    case "disconnected":
    case "pending":
      return {
        pill: "border-border bg-muted text-muted-foreground",
        dot: "bg-muted-foreground",
      }
  }
}

type StatusBadgeProps = {
  readonly status: AnyViewerStatus
  readonly compact?: boolean
  readonly dotOnly?: boolean
  readonly className?: string
}

export function StatusBadge({
  status,
  compact = false,
  dotOnly = false,
  className,
}: StatusBadgeProps) {
  const styles = statusClasses(status)
  if (dotOnly) {
    return (
      <span
        data-status={status}
        data-dot-only="true"
        className={cn("inline-flex shrink-0 items-center", className)}
      >
        <span
          aria-hidden="true"
          className={cn("size-2 rounded-full", styles.dot)}
        />
        <span className="sr-only">{statusLabel(status)}</span>
      </span>
    )
  }
  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium uppercase tracking-wide",
        compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]",
        styles.pill,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", styles.dot)}
      />
      <span>{statusLabel(status)}</span>
    </span>
  )
}

export type WatchGradeStyle = {
  readonly label: ViewerWatchGrade
  readonly pill: string
  readonly dot: string
  readonly text: string
  readonly headerTint: string
  readonly chipRing: string
  readonly cardBorder: string
  readonly cardHeader: string
}

export function watchGradeStyles(grade: ViewerWatchGrade): WatchGradeStyle {
  switch (grade) {
    case "green":
      return {
        label: "green",
        pill: "border-success/35 bg-success/10 text-success",
        dot: "bg-success",
        text: "text-success",
        headerTint: "bg-success/10",
        chipRing: "",
        cardBorder: "border-success/40",
        cardHeader: "border-success/25 bg-success/10",
      }
    case "amber":
      return {
        label: "amber",
        pill: "border-warning/45 bg-warning-muted text-warning",
        dot: "bg-warning",
        text: "text-warning",
        headerTint: "bg-warning-muted/50",
        chipRing: "ring-1 ring-inset ring-warning/60",
        cardBorder: "border-warning/50",
        cardHeader: "border-warning/30 bg-warning-muted/50",
      }
    case "red":
      return {
        label: "red",
        pill: "border-destructive/45 bg-destructive/15 text-destructive",
        dot: "bg-destructive",
        text: "text-destructive",
        headerTint: "bg-destructive/15",
        chipRing: "ring-1 ring-inset ring-destructive/65",
        cardBorder: "border-destructive/55",
        cardHeader: "border-destructive/35 bg-destructive/15",
      }
  }
}

type WatchGradeBadgeProps = {
  readonly grade: ViewerWatchGrade
  readonly compact?: boolean
  readonly className?: string
}

export function WatchGradeBadge({
  grade,
  compact = false,
  className,
}: WatchGradeBadgeProps) {
  const styles = watchGradeStyles(grade)
  return (
    <span
      data-watch-grade={grade}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border font-semibold uppercase tracking-wide",
        compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]",
        styles.pill,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", styles.dot)}
      />
      <span>watch: {styles.label}</span>
    </span>
  )
}
