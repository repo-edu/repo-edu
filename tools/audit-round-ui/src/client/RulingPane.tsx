import type {
  RulingQuestion,
  WaitingRuling,
} from "@repo-edu/audit-round/viewer-protocol"
import { Button, cn } from "@repo-edu/ui"
import {
  Check,
  Copy,
  FileText,
  Link as LinkIcon,
} from "@repo-edu/ui/components/icons"
import { type Dispatch, useEffect, useState } from "react"
import { pathBasename, rulingCommand } from "./format.js"
import { MarkdownContent } from "./MarkdownContent.js"
import {
  formatRulingOutcomeSummary,
  type ReportLinkTarget,
  type RulingEntry,
  type RunViewAction,
} from "./run-reducer.js"
import { type AnyViewerStatus, StatusBadge } from "./StatusBadge.js"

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

function rulingBadgeStatus(status: RulingEntry["status"]): AnyViewerStatus {
  switch (status) {
    case "waiting":
      return "awaiting-ruling"
    case "answered":
      return "finished"
    case "disconnected":
      return "disconnected"
    case "no-answer":
      return "interrupted"
  }
}

type RulingPaneProps = {
  readonly entry: RulingEntry
  readonly resolveReportLink: (
    entry: RulingEntry,
    reportPath: string,
  ) => ReportLinkTarget | null
  readonly dispatch: Dispatch<RunViewAction>
}

export function RulingPane({
  entry,
  resolveReportLink,
  dispatch,
}: RulingPaneProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  useEffect(() => {
    if (copiedKey === null) return
    const timer = setTimeout(() => setCopiedKey(null), 1800)
    return () => clearTimeout(timer)
  }, [copiedKey])

  const handleCopy = async (key: string, command: string) => {
    if (await copyText(command)) {
      setCopiedKey(key)
    }
  }

  const { ruling } = entry
  const isWaiting = entry.status === "waiting"
  const summary = formatRulingOutcomeSummary(entry)
  const fixerSide = formatFixerSide(ruling.fixerSide)
  const slashCommand = rulingCommand("/", ruling.target)
  const dollarCommand = rulingCommand("$", ruling.target)
  const slashKey = `${entry.id}:slash`
  const dollarKey = `${entry.id}:dollar`

  return (
    <section
      aria-label="Ruling"
      data-ruling-pane={entry.id}
      data-ruling-target={ruling.target}
      data-ruling-status={entry.status}
      data-awaiting-ruling={isWaiting ? "true" : undefined}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-card",
        isWaiting && "ring-2 ring-inset ring-warning",
      )}
    >
      <header
        className={cn(
          "flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b px-2.5 py-1.5",
          isWaiting ? "bg-warning-muted/50" : "bg-muted/40",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StatusBadge status={rulingBadgeStatus(entry.status)} compact />
          <span
            data-ruling-summary="true"
            className="font-mono text-[11px] font-medium text-foreground"
          >
            {summary}
          </span>
        </div>

        {isWaiting && (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="min-w-0 max-w-full shrink"
              onClick={() => void handleCopy(slashKey, slashCommand)}
              title={`Copy ${slashCommand} for Claude or Antigravity`}
            >
              {copiedKey === slashKey ? (
                <Check className="size-3 text-success" />
              ) : (
                <Copy className="size-3" />
              )}
              <span className="min-w-0 truncate font-mono">{slashCommand}</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="min-w-0 max-w-full shrink"
              onClick={() => void handleCopy(dollarKey, dollarCommand)}
              title={`Copy ${dollarCommand} for Codex`}
            >
              {copiedKey === dollarKey ? (
                <Check className="size-3 text-success" />
              ) : (
                <Copy className="size-3" />
              )}
              <span className="min-w-0 truncate font-mono">
                {dollarCommand}
              </span>
            </Button>
          </div>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5 text-xs">
        <div className="flex flex-col gap-3">
          {entry.status === "answered" && (
            <div
              data-ruling-answer="true"
              className="rounded border border-success/30 bg-success/10 px-2.5 py-2 text-xs text-foreground"
            >
              <div className="mb-1 text-[11px] font-semibold text-success">
                Answered
              </div>
              {entry.answerSummary !== null ? (
                <div className="whitespace-pre-wrap font-mono text-[11px]">
                  {entry.answerSummary}
                </div>
              ) : (
                <p className="text-muted-foreground">
                  The ruling was answered.
                </p>
              )}
            </div>
          )}

          {entry.status === "disconnected" && (
            <div
              data-ruling-ending="disconnected"
              className="rounded border border-border bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground"
            >
              The viewer disconnected without recording an answer.
            </div>
          )}

          {entry.status === "no-answer" && (
            <div
              data-ruling-ending="no-answer"
              className="rounded border border-border bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground"
            >
              The run stopped without an answer.
            </div>
          )}

          {(fixerSide !== null || ruling.panel.length > 0) && (
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
              {fixerSide !== null && (
                <span>
                  Fixer side:{" "}
                  <strong className="text-foreground">{fixerSide}</strong>
                </span>
              )}
              {ruling.panel.length > 0 && (
                <span>
                  Panel:{" "}
                  <span className="font-mono text-foreground">
                    {ruling.panel.join(", ")}
                  </span>
                </span>
              )}
            </div>
          )}

          {ruling.questions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-muted-foreground">
                {isWaiting ? "Open questions:" : "Questions:"}
              </span>
              {ruling.questions.map((question) => (
                <span
                  key={
                    question.source === undefined
                      ? `${question.finding}:${question.needs}`
                      : `${question.finding}:${question.source.auditor}:${question.source.finding}:${question.needs}`
                  }
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[11px]",
                    isWaiting
                      ? "border-warning/40 bg-warning-muted/60 text-foreground"
                      : "border-border bg-muted/40 text-muted-foreground",
                  )}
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
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-muted-foreground">
                Reports:
              </span>
              {ruling.reports.map((reportPath) => {
                const target = resolveReportLink(entry, reportPath)
                if (target !== null) {
                  return (
                    <button
                      key={reportPath}
                      type="button"
                      data-report-link={reportPath}
                      title={`Open ${target.slotKey} pane (${reportPath})`}
                      onClick={() =>
                        dispatch({
                          type: "select-item",
                          item: {
                            kind: target.kind,
                            slotId: target.slotId,
                          },
                        })
                      }
                      className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
                    >
                      <LinkIcon className="size-3" />
                      <span>{target.slotKey}</span>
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
            <div className="rounded border border-border bg-background/70">
              {ruling.ruling !== null && (
                <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                  <FileText className="size-3.5 shrink-0" />
                  <span
                    title={ruling.ruling}
                    className="truncate font-mono text-[10px]"
                  >
                    {pathBasename(ruling.ruling)}
                  </span>
                </div>
              )}
              <div className="px-3 py-2">
                <MarkdownContent content={entry.rulingText} />
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
