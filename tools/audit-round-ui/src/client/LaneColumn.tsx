import { Button, cn } from "@repo-edu/ui"
import { RotateCcw } from "@repo-edu/ui/components/icons"
import { Fragment, type ReactNode } from "react"
import { navDotClass } from "./LaneBar.js"
import type {
  NavPhaseItem,
  NavPhaseRowUnit,
  NavRoundItem,
} from "./navigation.js"
import type { SelectedItem } from "./run-reducer.js"

export { roundPillLabel } from "./navigation.js"

function keepSelectedButtonVisible(button: HTMLButtonElement | null) {
  const row =
    button?.closest<HTMLElement>("[data-scroll-row]") ?? button?.parentElement
  if (!button || !row) return

  // Observe the scrolling row itself (not a parallel sibling outline wrapper)
  // and the selected button so selection or width changes reveal the button.
  const observer = new ResizeObserver(() => {
    button.scrollIntoView({ block: "nearest", inline: "nearest" })
  })
  observer.observe(row)
  observer.observe(button)
  return () => observer.disconnect()
}

type RoundPhaseStripProps = {
  readonly ariaLabel: string
  readonly runId: string
  readonly rounds: readonly NavRoundItem[]
  readonly phaseRowUnits: readonly NavPhaseRowUnit[]
  readonly showPhaseRow: boolean
  readonly onSelectRound: (roundId: string) => void
  readonly onSelectItem: (item: SelectedItem) => void
  readonly trailing?: ReactNode
}

function PhaseButton({
  item,
  onSelectItem,
}: {
  readonly item: NavPhaseItem
  readonly onSelectItem: (item: SelectedItem) => void
}) {
  const selectionTarget: SelectedItem =
    item.kind === "kept"
      ? { kind: "kept", slotId: item.slotId }
      : item.kind === "ruling"
        ? { kind: "ruling", rulingId: item.rulingId }
        : { kind: "slot", slotId: item.slotId }
  const phasePillId = item.kind === "ruling" ? item.rulingId : item.slotId
  return (
    <Button
      ref={item.selected ? keepSelectedButtonVisible : undefined}
      type="button"
      size="xs"
      variant={item.selected ? "selection" : "ghost"}
      aria-pressed={item.selected}
      data-phase-pill={phasePillId}
      data-ruling-pill={item.kind === "ruling" ? item.rulingId : undefined}
      data-kept-slot={item.kind === "kept" ? item.slotId : undefined}
      data-nav-state={item.state}
      data-awaiting-ruling={item.isWaitingRuling ? "true" : undefined}
      data-watch-grade={item.watchGrade ?? undefined}
      className={cn(
        "shrink-0",
        item.isWaitingRuling && "ring-1 ring-inset ring-warning/70",
      )}
      title={
        item.kind === "kept"
          ? `Kept from an earlier run (${item.reportPath})`
          : undefined
      }
      onClick={() => onSelectItem(selectionTarget)}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          navDotClass(item.state, item.watchGrade),
        )}
      />
      <span className="font-mono text-[11px]">{item.label}</span>
      {item.kind === "kept" && (
        <span
          data-kept-mark="true"
          className="rounded bg-secondary px-1 py-0 text-[9px] font-medium text-muted-foreground"
        >
          kept
        </span>
      )}
    </Button>
  )
}

export function RoundPhaseStrip({
  ariaLabel,
  runId,
  rounds,
  phaseRowUnits,
  showPhaseRow,
  onSelectRound,
  onSelectItem,
  trailing,
}: RoundPhaseStripProps) {
  const roundRow =
    rounds.length > 0 || trailing !== undefined ? (
      <div className="flex min-w-0 items-center justify-between gap-2 px-2.5 py-1">
        {rounds.length > 0 && (
          <fieldset
            aria-label="Rounds"
            data-scroll-row="rounds"
            className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto scrollbar-none"
          >
            {rounds.map((item, index) => {
              const isEarlier = item.sourceRunId !== runId
              const showRestartMark =
                index > 0 && rounds[index - 1].sourceRunId !== item.sourceRunId
              return (
                <Fragment key={item.roundId}>
                  {showRestartMark && (
                    <span
                      data-restart-mark="true"
                      title="Restarted run"
                      className="mx-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground select-none"
                    >
                      <RotateCcw aria-hidden="true" className="size-2.5" />
                      <span>restart</span>
                    </span>
                  )}
                  <Button
                    ref={item.selected ? keepSelectedButtonVisible : undefined}
                    type="button"
                    size="xs"
                    variant={item.selected ? "selection" : "ghost"}
                    aria-pressed={item.selected}
                    data-round-pill={item.roundId}
                    data-earlier-round={isEarlier ? "true" : undefined}
                    data-nav-state={item.state}
                    data-phase-pill={
                      item.folded !== null ? item.folded.slotId : undefined
                    }
                    data-awaiting-ruling={
                      item.isWaitingRuling ? "true" : undefined
                    }
                    data-watch-grade={item.watchGrade ?? undefined}
                    className={cn(
                      "shrink-0",
                      item.isWaitingRuling &&
                        "ring-1 ring-inset ring-warning/70",
                    )}
                    title={
                      item.watchGrade !== null
                        ? `${item.title} · watch ${item.watchGrade}`
                        : item.title
                    }
                    onClick={() => onSelectRound(item.roundId)}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        navDotClass(item.state, item.watchGrade),
                      )}
                    />
                    {item.folded !== null ? (
                      <span className="font-mono text-[11px]">
                        {item.folded.tag === null
                          ? item.label
                          : `${item.label} (${item.folded.tag})`}
                      </span>
                    ) : (
                      <span>{item.label}</span>
                    )}
                  </Button>
                </Fragment>
              )
            })}
          </fieldset>
        )}
        {trailing !== undefined && (
          <div className="flex shrink-0 items-center gap-1">{trailing}</div>
        )}
      </div>
    ) : null

  const phaseRow =
    showPhaseRow && phaseRowUnits.length > 0 ? (
      <fieldset
        aria-label="Phases"
        data-scroll-row="phases"
        className="flex min-w-0 items-center gap-1 overflow-x-auto px-2.5 py-1 scrollbar-none"
      >
        {phaseRowUnits.map((unit) =>
          unit.kind === "single" ? (
            <PhaseButton
              key={unit.item.id}
              item={unit.item}
              onSelectItem={onSelectItem}
            />
          ) : (
            <span
              key={`parallel:${unit.phase}:${unit.items[0].id}`}
              data-parallel-group={unit.phase}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/80 bg-muted/40 p-0.5"
            >
              {unit.items.map((sibling) => (
                <PhaseButton
                  key={sibling.id}
                  item={sibling}
                  onSelectItem={onSelectItem}
                />
              ))}
            </span>
          ),
        )}
      </fieldset>
    ) : null

  if (roundRow === null && phaseRow === null) return null

  return (
    <nav
      aria-label={ariaLabel}
      data-strip-scope="run"
      className="flex shrink-0 flex-col divide-y border-b bg-muted/30"
    >
      {roundRow}
      {phaseRow}
    </nav>
  )
}
