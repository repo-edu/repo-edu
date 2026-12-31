import { cn } from "@repo-edu/ui"
import { RotateCcw } from "@repo-edu/ui/components/icons"
import { type Dispatch, Fragment } from "react"
import type { NavStageColumn } from "./navigation.js"
import { GraphRows } from "./PhaseGraphColumn.js"
import type { RunViewAction } from "./run-reducer.js"

export function StageColumn({
  column,
  dispatch,
}: {
  readonly column: NavStageColumn
  readonly dispatch: Dispatch<RunViewAction>
}) {
  const { sections, coderCount } = column
  if (!sections.length) return null
  const grid = coderCount >= 2
  return (
    <nav
      aria-label="Stages"
      data-nav-column="stages"
      className={cn(
        "w-full max-h-44 min-h-0 shrink-0 overflow-y-auto bg-muted/30 py-2 sm:max-h-none",
        grid ? "sm:w-[196px]" : "sm:w-[96px]",
        coderCount > 3 && "overflow-x-auto",
      )}
    >
      <div style={{ minWidth: grid ? 62 + 44 * coderCount : undefined }}>
        {sections.map(({ key, heading, restart, rows }) => (
          <Fragment key={key}>
            {restart && (
              <span
                data-restart-mark="true"
                title="Restarted run"
                className="mx-auto my-1 flex w-fit items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
              >
                <RotateCcw aria-hidden="true" className="size-2.5" />
                restart
              </span>
            )}
            {heading && (
              <h2 className="px-1.5 py-1 text-[11px] font-medium wrap-anywhere text-muted-foreground">
                {heading}
              </h2>
            )}
            <GraphRows
              rows={rows}
              tracks={`repeat(${coderCount},minmax(44px,1fr))`}
              dispatch={dispatch}
            />
          </Fragment>
        ))}
      </div>
    </nav>
  )
}
