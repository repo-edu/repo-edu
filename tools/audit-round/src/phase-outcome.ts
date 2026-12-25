import type { MergeReading } from "./file-audit-merge.js"
import type { Phase, PhaseResult } from "./phase.js"
import type {
  FindingRebuttal,
  FindingReview,
  RoundFinding,
} from "./round-data-findings.js"
import type { RulerReading } from "./ruler-report.js"
import type { SeedTryReportResult } from "./seed-try-report.js"
import type { DesignResult, PickResult } from "./split-result-schema.js"

const tiers = ["A", "B", "C", "D"] as const

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? `${count} ${singular}` : `${count} ${pluralForm}`
}

function tierSummary(findings: readonly Pick<RoundFinding, "tier">[]): string {
  const counts: Record<RoundFinding["tier"], number> = {
    A: 0,
    B: 0,
    C: 0,
    D: 0,
  }
  for (const finding of findings) counts[finding.tier] += 1
  return tiers
    .filter((tier) => counts[tier] > 0)
    .map((tier) => `${tier}${counts[tier]}`)
    .join(" ")
}

/** Compact outcome line for an audit or kept audit (`4 findings: A1 B2 C1`, `0 findings`). */
export function auditOutcomeSummary(
  findings: readonly Pick<RoundFinding, "number" | "tier">[],
): string {
  const reported = findings.filter((finding) => finding.number !== null)
  if (reported.length === 0) return "0 findings"
  return `${plural(reported.length, "finding", "findings")}: ${tierSummary(reported)}`
}

/** Compact outcome line for a vet (`2 accept, 1 revise, 1 drop`, `all 4 accept`). */
export function vetOutcomeSummary(
  reviews: readonly FindingReview[],
): string | null {
  if (reviews.length === 0) return null
  let accept = 0
  let revise = 0
  let drop = 0
  let refer = 0
  for (const review of reviews) {
    switch (review.verdict) {
      case "accept":
        accept += 1
        break
      case "revise":
        revise += 1
        break
      case "drop":
        drop += 1
        break
      case "needs-user-ruling":
        refer += 1
        break
    }
  }
  // Use `all <n> accept` only when multiple verdicts all accept; a single accepted verdict reads `1 accept`.
  if (accept === reviews.length && accept > 1) return `all ${accept} accept`
  const parts: string[] = []
  if (accept > 0) parts.push(`${accept} accept`)
  if (revise > 0) parts.push(`${revise} revise`)
  if (drop > 0) parts.push(`${drop} drop`)
  if (refer > 0) parts.push(`${refer} refer`)
  return parts.join(", ")
}

/** Compact outcome line for a rebuttal (`1 contest, 1 refer`, `2 agree`). */
export function rebutOutcomeSummary(
  answers: readonly FindingRebuttal[],
): string | null {
  if (answers.length === 0) return null
  let agree = 0
  let contest = 0
  let refer = 0
  for (const answer of answers) {
    switch (answer.answer) {
      case "agree":
        agree += 1
        break
      case "contest":
        contest += 1
        break
      case "for-user-ruling":
        refer += 1
        break
    }
  }
  const parts: string[] = []
  if (agree > 0) parts.push(`${agree} agree`)
  if (contest > 0) parts.push(`${contest} contest`)
  if (refer > 0) parts.push(`${refer} refer`)
  return parts.join(", ")
}

/** Compact outcome line for a ruler (`1 ruled, 1 open choice`, `2 ruled`). */
export function ruleOutcomeSummary(reading: RulerReading): string | null {
  const ruled = reading.winners.length
  if (ruled === 0) return null
  const openChoices = reading.winners.filter(
    (winner) => winner.choice !== null,
  ).length
  const parts = [`${ruled} ruled`]
  if (openChoices > 0)
    parts.push(plural(openChoices, "open choice", "open choices"))
  return parts.join(", ")
}

/** Compact outcome line for a merge (`5 merged (from 6): A1 B2 C2`). */
export function mergeOutcomeSummary(merge: MergeReading): string | null {
  const mergedCount = merge.findings.length
  if (mergedCount === 0) return null
  const sourceCount = merge.groups.reduce(
    (total, group) => total + group.sources.length,
    0,
  )
  return `${mergedCount} merged (from ${sourceCount}): ${tierSummary(merge.findings)}`
}

/** Compact outcome line for a split design (`moves (3 targets)`, `fine`, `blocked (lift)`). */
export function designOutcomeSummary(design: DesignResult): string {
  if (design.kind === "moves")
    return `moves (${plural(design.moves.length, "target", "targets")})`
  if (design.result === "fine") return "fine"
  return `blocked (${design.cure})`
}

/** Compact outcome line for a split pick (`picked #2`, `picked #2 (repaired)`, `no-split`). */
export function pickOutcomeSummary(pick: PickResult): string {
  if (pick.number === null) return "no-split"
  return pick.replacement === null
    ? `picked #${pick.number}`
    : `picked #${pick.number} (repaired)`
}

/** Compact outcome line for a seed-try report (`2 builds, 3 fault parts`). */
export function tryReportOutcomeSummary(
  report: SeedTryReportResult,
): string | null {
  const builds = Object.keys(report.builds).length
  const parts = report.parts.length
  const items: string[] = []
  if (builds > 0) items.push(plural(builds, "build", "builds"))
  if (parts > 0) items.push(plural(parts, "fault part", "fault parts"))
  return items.length === 0 ? null : items.join(", ")
}

/**
 * Compact outcome line for a settled fix (`3 kept, 1 dropped`,
 * `2 seeds, 1 dropped`, `2 kept, 1 dropped, advise settle`).
 */
export function fixOutcomeSummary(
  findings: readonly Pick<RoundFinding, "outcome">[],
  settling: string | null,
): string | null {
  let kept = 0
  let seeds = 0
  let dropped = 0
  let unasked = 0
  for (const finding of findings) {
    switch (finding.outcome) {
      case "kept":
        kept += 1
        break
      case "seed":
        seeds += 1
        break
      case "dropped":
        dropped += 1
        break
      case "unmatched":
        unasked += 1
        break
      case null:
        break
    }
  }
  const parts: string[] = []
  if (kept > 0) parts.push(`${kept} kept`)
  if (seeds > 0) parts.push(plural(seeds, "seed", "seeds"))
  if (dropped > 0) parts.push(`${dropped} dropped`)
  if (unasked > 0) parts.push(`${unasked} unasked`)
  if (settling !== null) {
    const match = /^(settle|keep open)(?:\.|$)/.exec(settling.trim())
    if (match !== null) {
      parts.push(match[1] === "settle" ? "advise settle" : "keep open")
    }
  }
  return parts.length === 0 ? null : parts.join(", ")
}

/**
 * Outcome summary line sent on `slot-finished` for an assistant phase.
 * Returns null for failed phases, phases whose status carries no count
 * (`watch`, `implement`, `plan-design`, `plan-pick`, `close`) and a finished
 * `fix` (whose settled line travels later via `slot-outcome`).
 */
export function phaseOutcomeSummary<P extends Phase>(
  phase: P,
  result: PhaseResult<P>,
): string | null
export function phaseOutcomeSummary(
  phase: Phase,
  result: PhaseResult,
): string | null
export function phaseOutcomeSummary(
  phase: Phase,
  result: PhaseResult,
): string | null {
  if (result.status === "failed") return null
  if (phase === "fix") {
    return result.status === "needs-ruling" ? "needs ruling" : null
  }
  if (result.status !== "finished") return null
  switch (phase) {
    case "audit":
      return "report" in result && "findings" in result.report
        ? auditOutcomeSummary(result.report.findings)
        : null
    case "vet":
      return "reviews" in result ? vetOutcomeSummary(result.reviews) : null
    case "rebut":
      return "answers" in result ? rebutOutcomeSummary(result.answers) : null
    case "rule":
      return "reading" in result ? ruleOutcomeSummary(result.reading) : null
    case "merge":
      return "merge" in result ? mergeOutcomeSummary(result.merge) : null
    case "design":
      return "design" in result && "kind" in result.design
        ? designOutcomeSummary(result.design)
        : null
    case "pick":
      return "pick" in result ? pickOutcomeSummary(result.pick) : null
    case "try-report":
      return "report" in result && "parts" in result.report
        ? tryReportOutcomeSummary(result.report)
        : null
    case "watch":
    case "implement":
    case "plan-design":
    case "plan-pick":
    case "close":
      return null
  }
}
