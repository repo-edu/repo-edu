import type { ViewerWatchGrade } from "@repo-edu/audit-round/viewer-protocol"
import {
  Button,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@repo-edu/ui"
import type { Dispatch } from "react"
import {
  type NavChip,
  type NavConnector,
  type NavItemUrgency,
  type NavPhaseGraph,
  type NavRow,
  phaseLabelWidth,
  siblingWidth,
  trackGap,
} from "./navigation.js"
import type { RunViewAction } from "./run-reducer.js"

// Stacked columns leave at least half the workspace for the reading pane.
export const navColumnClass =
  "w-full min-h-0 max-h-[min(25%,--spacing(44))] overflow-y-auto py-2 sm:max-h-none sm:shrink-0"

function chipTone(state: NavItemUrgency, grade: ViewerWatchGrade | null) {
  switch (state) {
    case "awaiting-ruling":
      return "nav-tone-ruling nav-live-pulse"
    case "running":
      return "nav-tone-live nav-live-pulse"
    case "failed":
      return "nav-tone-failed"
    case "stopped":
      return "nav-tone-stopped"
    case "finished":
      return grade === "amber"
        ? "nav-tone-ruling"
        : grade === "red"
          ? "nav-tone-failed"
          : "nav-tone-done"
  }
}

function revealSelection(button: HTMLButtonElement | null) {
  const row = button?.closest("[data-nav-row]")
  const column = row?.closest("[data-nav-column]")
  if (!button || !row || !column) return
  const observer = new ResizeObserver(() => {
    button.scrollIntoView({ block: "nearest", inline: "nearest" })
  })
  observer.observe(column)
  // The row widens with the graph. Appending other rows leaves hand scrolling alone.
  observer.observe(row)
  return () => observer.disconnect()
}

type Actions = { readonly dispatch: Dispatch<RunViewAction> }

function ChipButton({
  item,
  fullWidth,
  sibling,
  dispatch,
}: Actions & {
  readonly item: NavChip
  readonly fullWidth: boolean
  readonly sibling: boolean
}) {
  const { kind, id, selected, state, watchGrade } = item
  const step = kind === "slot" && item.phase === "step"
  const designer =
    kind === "slot" && (item.phase === "design" || item.phase === "plan-design")
  const select = () => {
    if (kind === "stage") dispatch({ type: "select-round", roundId: id })
    else if (kind === "ruling")
      dispatch({ type: "select-item", item: { kind, rulingId: id } })
    else dispatch({ type: "select-item", item: { kind, slotId: id } })
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={selected ? revealSelection : undefined}
          type="button"
          size="xs"
          variant="ghost"
          aria-pressed={selected}
          aria-label={item.tooltip}
          data-round-pill={kind === "stage" ? id : undefined}
          data-earlier-round={
            kind === "stage" && item.earlier ? "true" : undefined
          }
          data-phase-pill={
            kind === "stage" ? (item.foldedSlotId ?? undefined) : id
          }
          data-ruling-pill={kind === "ruling" ? id : undefined}
          data-kept-slot={kind === "kept" ? id : undefined}
          data-nav-state={state}
          data-awaiting-ruling={
            state === "awaiting-ruling" ? "true" : undefined
          }
          data-watch-grade={watchGrade ?? undefined}
          className={cn(
            "nav-lifted-chip h-auto min-h-6 text-[11px] font-semibold text-foreground",
            chipTone(state, watchGrade),
            selected && "nav-selected",
            !fullWidth && "font-mono",
            fullWidth
              ? "w-full whitespace-normal wrap-anywhere px-0.5 text-center"
              : sibling
                ? "w-full px-1.5"
                : kind === "kept"
                  ? "w-auto min-w-[44px] flex-wrap gap-0.5 px-1.5 max-w-full"
                  : kind === "ruling" || step
                    ? "min-w-[44px] max-w-full px-2"
                    : "w-[44px] px-1",
            designer && "w-[56px] px-1.5",
            step && "whitespace-normal wrap-anywhere text-center",
            kind === "stage" &&
              !fullWidth &&
              item.openInCol2 &&
              "text-base leading-tight",
          )}
          onClick={select}
        >
          {item.label}
          {kind === "kept" && (
            <span
              data-kept-mark="true"
              className="rounded bg-secondary px-0.5 text-[9px] font-medium"
            >
              kept
            </span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right" className="wrap-anywhere">
        {item.tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

function Bracket({ connector }: { readonly connector: NavConnector }) {
  const { kind, width, centres, stretch } = connector
  const top = kind === "join" ? 0 : 12
  const middle = width / 2
  const left = Math.min(middle, ...centres)
  const right = Math.max(middle, ...centres)
  return (
    <svg
      aria-hidden="true"
      data-connector={kind}
      className="mx-auto block text-muted-foreground/60"
      width={stretch ? "100%" : width}
      height={12}
      viewBox={`0 0 ${width} 12`}
      preserveAspectRatio="none"
    >
      <path
        d={`M${middle} ${12 - top}V6 M${left} 6H${right} ${centres.map((x) => `M${x} ${top}V6`).join(" ")}`}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

function Cell({
  items,
  fullWidth,
  dispatch,
}: Actions & {
  readonly items: readonly NavChip[]
  readonly fullWidth: boolean
}) {
  const first = items[0]
  if (!first) return null
  const siblings = items.length > 1
  const buttons = items.map((item) => (
    <ChipButton
      key={item.id}
      item={item}
      fullWidth={fullWidth}
      sibling={siblings}
      dispatch={dispatch}
    />
  ))
  return siblings ? (
    <div
      data-parallel-group={first.kind === "stage" ? undefined : first.phase}
      className="grid gap-0.5 rounded-md border border-border bg-background p-0.5"
      style={{
        gridTemplateColumns: `repeat(${items.length}, ${siblingWidth(items)}px)`,
      }}
    >
      {buttons}
    </div>
  ) : (
    buttons
  )
}

const stemClass = "mx-auto block w-px bg-muted-foreground/60"

/** The stage grid and the phases use the same rules for gaps and joins. */
export function GraphRows({
  rows,
  tracks,
  phases,
  dispatch,
}: Actions & {
  readonly rows: readonly NavRow[]
  readonly tracks: string
  readonly phases?: NavPhaseGraph
}) {
  return rows.map(({ key, label, connector, cells }) => {
    const labelled = label !== null
    const columns = cells.length === 1 ? "minmax(0,1fr)" : tracks
    const stems = cells.some((cell) => cell.stem)
    return (
      <div key={key} data-nav-row="true" className="flex items-stretch">
        {labelled && (
          <span
            data-row-label={label}
            className={cn(
              "flex shrink-0 items-center text-[11px] font-medium text-muted-foreground",
              phases ? "pl-2" : "w-[62px] pl-1.5",
              phases?.scroll &&
                "sticky left-0 z-20 border-r border-border bg-card pr-1.5",
            )}
            style={{
              width: phases ? phaseLabelWidth : undefined,
              paddingTop: connector ? 12 : stems ? 6 : 0,
            }}
          >
            {label}
          </span>
        )}
        <div
          className={cn(
            "min-w-0 flex-1",
            phases && (labelled ? "ml-[3px] mr-[5px]" : "mx-[5px]"),
          )}
        >
          {connector && <Bracket connector={connector} />}
          {stems && (
            <div
              aria-hidden="true"
              className="grid h-[6px]"
              style={{ gridTemplateColumns: columns }}
            >
              {cells.map(
                (cell, i) =>
                  cell.stem && (
                    <span
                      key={cell.key}
                      className={stemClass}
                      style={{ gridColumn: i + 1 }}
                    />
                  ),
              )}
            </div>
          )}
          <div className="grid" style={{ gridTemplateColumns: columns }}>
            {cells.map(({ key, items, through }, i) =>
              through ? (
                <span
                  key={key}
                  aria-hidden="true"
                  data-pass-through={i + 1}
                  className={stemClass}
                  style={{ gridColumn: i + 1 }}
                />
              ) : (
                items.length > 0 && (
                  <div
                    key={key}
                    className={cn(
                      "flex min-w-0 justify-center",
                      phases && "px-[3px]",
                    )}
                    style={{ gridColumn: i + 1 }}
                  >
                    <Cell
                      items={items}
                      fullWidth={!phases && !labelled}
                      dispatch={dispatch}
                    />
                  </div>
                )
              ),
            )}
          </div>
        </div>
      </div>
    )
  })
}

export function PhaseGraphColumn({
  graph,
  dispatch,
}: Actions & { readonly graph: NavPhaseGraph }) {
  const tracks = graph.trackWidths
    .map((width) => `minmax(${width + trackGap}px, ${width + trackGap}fr)`)
    .join(" ")
  return (
    <nav
      aria-label="Phases"
      data-nav-column="phases"
      className={cn(
        navColumnClass,
        "bg-card sm:w-(--phase-width)",
        graph.scroll ? "overflow-x-auto" : "sm:scrollbar-none",
      )}
      style={
        {
          "--phase-width": `${graph.width}px`,
          scrollPaddingInlineStart: graph.scroll ? phaseLabelWidth : undefined,
        } as React.CSSProperties
      }
    >
      <div style={{ minWidth: graph.contentWidth }}>
        <GraphRows
          rows={graph.rows}
          tracks={tracks}
          phases={graph}
          dispatch={dispatch}
        />
      </div>
    </nav>
  )
}
