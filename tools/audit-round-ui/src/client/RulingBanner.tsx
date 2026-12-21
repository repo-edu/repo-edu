import type {
  RulingQuestion,
  WaitingRuling,
} from "@repo-edu/audit-round/viewer-protocol"
import { Alert, AlertDescription, AlertTitle, Button, cn } from "@repo-edu/ui"
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  FileText,
  Link as LinkIcon,
} from "@repo-edu/ui/components/icons"
import { type Dispatch, useEffect, useState } from "react"
import { pathBasename, rulingCommand } from "./format.js"
import { MarkdownContent } from "./MarkdownContent.js"
import {
  type ActiveRuling,
  makeSlotId,
  type RunViewAction,
  type SlotLocator,
  type SlotState,
} from "./run-reducer.js"

function formatQuestionNeed(need: RulingQuestion["needs"]): string {
  switch (need) {
    case "winner":
      return "needs winner"
    case "choice":
      return "needs choice"
    case "winner-and-choice":
      return "needs winner and choice"
  }
}

function formatFixerSide(fixerSide: WaitingRuling["fixerSide"]): string | null {
  if (fixerSide === null) return null
  if (typeof fixerSide === "string") return fixerSide
  const roles: string[] = []
  if ("auditor" in fixerSide) roles.push("auditor")
  else if ("auditors" in fixerSide)
    roles.push(...fixerSide.auditors.map((index) => `auditor ${index}`))
  if (fixerSide.vet !== undefined) roles.push(`vet ${fixerSide.vet}`)
  return roles.join(", ")
}

async function copyText(value: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard !== undefined &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      return false
    }
  }
  return false
}

type RulingBannerProps = {
  readonly rulings: readonly ActiveRuling[]
  readonly resolveReportLink: (
    entry: ActiveRuling,
    reportPath: string,
  ) => SlotLocator | null
  readonly slotsById: Readonly<Record<string, SlotState>>
  readonly rulingLaneLabels: Readonly<Record<string, string>>
  readonly maximizedRulingId: string | null
  readonly fillHeight: boolean
  readonly dispatch: Dispatch<RunViewAction>
}

export function RulingBanner({
  rulings,
  resolveReportLink,
  slotsById,
  rulingLaneLabels,
  maximizedRulingId,
  fillHeight,
  dispatch,
}: RulingBannerProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  useEffect(() => {
    if (copiedKey === null) return
    const timer = setTimeout(() => setCopiedKey(null), 1800)
    return () => clearTimeout(timer)
  }, [copiedKey])

  if (rulings.length === 0) return null

  const handleCopy = async (key: string, command: string) => {
    if (await copyText(command)) {
      setCopiedKey(key)
    }
  }

  const layoutMode =
    maximizedRulingId !== null ? "maximized" : fillHeight ? "split" : "compact"
  const singleFilled = fillHeight && rulings.length === 1

  return (
    <section
      aria-label="Waiting rulings"
      data-ruling-layout={layoutMode}
      className={cn(
        "flex flex-col gap-2 bg-warning-muted/40 px-3 py-2",
        singleFilled
          ? "h-full min-h-0 flex-1"
          : fillHeight
            ? "h-full min-h-0 flex-1 overflow-y-auto"
            : "shrink-0 border-b border-warning/40",
      )}
    >
      {rulings.map((entry) => {
        const { ruling } = entry
        const slashCommand = rulingCommand("/", ruling.target)
        const dollarCommand = rulingCommand("$", ruling.target)
        const slashKey = `${entry.id}:slash`
        const dollarKey = `${entry.id}:dollar`
        const fixerSide = formatFixerSide(ruling.fixerSide)
        const laneLabel = rulingLaneLabels[entry.id]
        const waitingSlot =
          entry.slotKey !== null
            ? slotsById[makeSlotId(entry.roundId, entry.slotKey)]
            : undefined
        const isEntryMaximized = maximizedRulingId === entry.id
        const collapsed = entry.documentHidden && !isEntryMaximized

        return (
          <Alert
            key={entry.id}
            variant="warning"
            data-ruling-target={ruling.target}
            className={cn(
              "border-warning/50 bg-card text-foreground shadow-xs",
              singleFilled && "flex min-h-0 flex-1 flex-col",
              fillHeight && !singleFilled && "shrink-0",
            )}
          >
            <AlertTriangle className="size-4 text-warning" />
            <div
              className={cn(
                "flex flex-col gap-2",
                singleFilled && "min-h-0 flex-1",
              )}
            >
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <AlertTitle className="mb-0 text-sm font-semibold text-foreground">
                    Waiting for ruling: {ruling.title}
                  </AlertTitle>
                  <span className="rounded bg-warning-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-warning">
                    {ruling.target}
                  </span>
                  {laneLabel !== undefined && (
                    <span
                      data-ruling-lane-label="true"
                      className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
                    >
                      {laneLabel}
                    </span>
                  )}
                  {fixerSide !== null && (
                    <span className="text-[11px] text-muted-foreground">
                      Fixer side: <strong>{fixerSide}</strong>
                    </span>
                  )}
                  {ruling.panel.length > 0 && (
                    <span className="text-[11px] text-muted-foreground">
                      Panel:{" "}
                      <span className="font-mono">
                        {ruling.panel.join(", ")}
                      </span>
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {waitingSlot !== undefined && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        dispatch({
                          type: "focus-slot",
                          locator: {
                            laneId: waitingSlot.laneId,
                            roundId: waitingSlot.roundId,
                            groupKey: waitingSlot.groupKey,
                            slotKey: waitingSlot.slotKey,
                            slotId: waitingSlot.slotId,
                          },
                        })
                      }
                    >
                      <LinkIcon className="size-3" />
                      <span>Open {waitingSlot.slotKey}</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void handleCopy(slashKey, slashCommand)}
                    title={`Copy ${slashCommand} for Claude or Antigravity`}
                  >
                    {copiedKey === slashKey ? (
                      <Check className="size-3 text-success" />
                    ) : (
                      <Copy className="size-3" />
                    )}
                    <span className="font-mono">{slashCommand}</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void handleCopy(dollarKey, dollarCommand)}
                    title={`Copy ${dollarCommand} for Codex`}
                  >
                    {copiedKey === dollarKey ? (
                      <Check className="size-3 text-success" />
                    ) : (
                      <Copy className="size-3" />
                    )}
                    <span className="font-mono">{dollarCommand}</span>
                  </Button>
                  {entry.rulingText !== null && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-pressed={isEntryMaximized}
                      aria-label={
                        isEntryMaximized
                          ? `Restore ruling ${ruling.target}`
                          : `Maximise ruling ${ruling.target}`
                      }
                      onClick={() =>
                        dispatch({
                          type: "toggle-maximize-ruling",
                          rulingId: entry.id,
                        })
                      }
                    >
                      {isEntryMaximized ? (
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
                  )}
                </div>
              </div>

              <AlertDescription
                className={cn(
                  "flex flex-col gap-2 text-xs text-foreground",
                  singleFilled && "min-h-0 flex-1",
                )}
              >
                {ruling.questions.length > 0 && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <span className="font-medium text-muted-foreground">
                      Open questions:
                    </span>
                    {ruling.questions.map((question) => (
                      <span
                        key={
                          question.source === undefined
                            ? `${question.finding}:${question.needs}`
                            : `${question.finding}:${question.source.auditor}:${question.source.finding}:${question.needs}`
                        }
                        className="rounded border border-warning/40 bg-warning-muted/60 px-1.5 py-0.5 font-mono text-[11px]"
                      >
                        #{question.finding}
                        {question.source === undefined
                          ? ""
                          : ` [auditor ${question.source.auditor} #${question.source.finding}]`}{" "}
                        ({formatQuestionNeed(question.needs)}
                        {question.panel === undefined
                          ? ""
                          : `; panel: ${question.panel.join(", ")}`}
                        )
                      </span>
                    ))}
                  </div>
                )}

                {ruling.reports.length > 0 && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <span className="font-medium text-muted-foreground">
                      Reports:
                    </span>
                    {ruling.reports.map((reportPath) => {
                      const locator = resolveReportLink(entry, reportPath)
                      if (locator !== null) {
                        return (
                          <button
                            key={reportPath}
                            type="button"
                            data-report-link={reportPath}
                            title={`Open ${locator.slotKey} pane (${reportPath})`}
                            onClick={() =>
                              dispatch({ type: "focus-slot", locator })
                            }
                            className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
                          >
                            <LinkIcon className="size-3" />
                            <span>{locator.slotKey}</span>
                            <span className="font-mono text-[10px] opacity-80">
                              ({pathBasename(reportPath)})
                            </span>
                          </button>
                        )
                      }
                      return (
                        <span
                          key={reportPath}
                          data-report-plain={reportPath}
                          title={reportPath}
                          className="inline-flex items-center gap-1 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                        >
                          <FileText className="size-3" />
                          <span>{reportPath}</span>
                        </span>
                      )
                    })}
                  </div>
                )}

                {entry.rulingText !== null && (
                  <div
                    className={cn(
                      "rounded border border-border bg-background/70",
                      singleFilled && "flex min-h-0 flex-1 flex-col",
                    )}
                  >
                    {isEntryMaximized ? (
                      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5 truncate">
                          <FileText className="size-3.5 shrink-0" />
                          <span>Ruling document</span>
                          {ruling.ruling !== null && (
                            <span
                              title={ruling.ruling}
                              className="truncate font-mono text-[10px] opacity-80"
                            >
                              {pathBasename(ruling.ruling)}
                            </span>
                          )}
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({
                            type: "toggle-ruling-document",
                            rulingId: entry.id,
                          })
                        }
                        className="flex w-full shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1 text-left text-[11px] font-medium text-muted-foreground hover:text-foreground"
                      >
                        <span className="inline-flex items-center gap-1.5 truncate">
                          {collapsed ? (
                            <ChevronRight className="size-3.5 shrink-0" />
                          ) : (
                            <ChevronDown className="size-3.5 shrink-0" />
                          )}
                          <span>Ruling document</span>
                          {ruling.ruling !== null && (
                            <span
                              title={ruling.ruling}
                              className="truncate font-mono text-[10px] opacity-80"
                            >
                              {pathBasename(ruling.ruling)}
                            </span>
                          )}
                        </span>
                        <span>{collapsed ? "Show" : "Hide"}</span>
                      </button>
                    )}
                    {!collapsed && (
                      <div
                        className={cn(
                          "px-3 py-2",
                          singleFilled && "min-h-0 flex-1 overflow-y-auto",
                        )}
                      >
                        <MarkdownContent content={entry.rulingText} />
                      </div>
                    )}
                  </div>
                )}
              </AlertDescription>
            </div>
          </Alert>
        )
      })}
    </section>
  )
}
