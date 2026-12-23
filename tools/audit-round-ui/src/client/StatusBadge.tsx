import type {
  ViewerLaneStatus,
  ViewerRunStatus,
} from "@repo-edu/audit-round/viewer-protocol"
import { cn } from "@repo-edu/ui"
import type { SlotRuntimeStatus } from "./run-reducer.js"

export type AnyViewerStatus =
  ViewerRunStatus | ViewerLaneStatus | SlotRuntimeStatus

function statusLabel(status: AnyViewerStatus): string {
  switch (status) {
    case "awaiting-ruling":
    case "needs-ruling":
      return "awaiting ruling"
    case "in-progress":
      return "running"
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
