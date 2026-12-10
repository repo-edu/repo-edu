import { z } from "zod"
import type { ContestScope } from "./phase.js"
import { findingTier, placeTokens } from "./report.js"
import type { MergedFindingSource, MergedGroup } from "./round-data.js"
import type { RoundFinding, RulingWinner } from "./round-data-findings.js"
import { findingDisputed, findingReferred } from "./round-rulings.js"
import type { RulingQuestion } from "./ruling-wait.js"

/** One reviewed audit report handed to the merge phase via its phase arguments. */
export type MergeReportBundle = {
  /** One-based position of the auditor in `fileAudit.auditors`. */
  readonly auditor: number
  /** The auditor's capability tag. */
  readonly tag: string
  /** Path of the auditor's report (`2-audit-<i>.<tag>.md`). */
  readonly audit: string
  /** Paths of the report's vet reports (`3-vet-<i>.<vetTag>.md`), in panel order. */
  readonly vets: readonly string[]
  /** Path of the report's rebuttal report (`4-rebut-<i>.<tag>.md`), or null when skipped. */
  readonly rebut: string | null
}

/** One reviewed audit report with its structured findings, for schema validation and rendering. */
export type MergeReportInput = {
  readonly auditor: number
  readonly tag: string
  readonly findings: readonly RoundFinding[]
}

/** The admitted merge output: numbered groups and the merged findings list for fix and round data. */
export type MergeReading = {
  readonly groups: readonly MergedGroup[]
  readonly findings: readonly RoundFinding[]
}

const mergedSource = z.strictObject({
  auditor: z
    .int()
    .positive()
    .describe("One-based auditor position from the supplied reports"),
  finding: z
    .int()
    .positive()
    .describe("Finding number in that auditor's report"),
})

const mergedEntry = z.strictObject({
  sources: z
    .array(mergedSource)
    .min(1)
    .describe(
      "Every report finding joined into this fault, from the supplied reports",
    ),
  chosen: mergedSource.describe(
    "The joined report finding whose wording and correction or seed fields this entry takes; choose a finding not dropped by its review when any joined finding survived",
  ),
  tier: findingTier.describe(
    "Highest implementation tier (A highest, D lowest) left on the fault by a report's review",
  ),
  reason: z
    .string()
    .nullable()
    .describe(
      "One or two sentences naming the file:line places, what was read in the code and what was inferred when joining two or more findings; null for a single-finding entry",
    ),
})

/**
 * Schema for the file-audit merge phase's structured result. Holds no list of
 * user questions: the runner derives every question from the merge's groups
 * and each joined finding's stored reviews and plan answer.
 */
export function fileAuditMergeSchema() {
  return z.strictObject({
    entries: z
      .array(mergedEntry)
      .min(1)
      .describe(
        "Every fault across the supplied reports, in order, dropping no finding",
      ),
  })
}

export type FileAuditMergeAnswer = z.infer<
  ReturnType<typeof fileAuditMergeSchema>
>

function sourceKey({ auditor, finding }: MergedFindingSource): string {
  return `${auditor}:${finding}`
}

function findingTokens(finding: RoundFinding): readonly string[] {
  return [
    ...placeTokens(finding.location),
    `[growth-pattern:${finding.growthPattern}]`,
    `[reach:${finding.reach}]`,
    ...(finding.rarity === undefined ? [] : [`[rarity:${finding.rarity}]`]),
    ...(finding.harm === undefined ? [] : [`[harm:${finding.harm}]`]),
    ...(finding.complexity === undefined
      ? []
      : [`[complexity:${finding.complexity}]`]),
  ]
}

/**
 * Validate a merge phase result against the supplied reviewed reports, build
 * its numbered merged groups and findings list, and render `5-merge.<tag>.md`.
 */
export function fileAuditMergeReport(
  source: string,
  reports: readonly MergeReportInput[],
  answer: FileAuditMergeAnswer,
): { readonly text: string; readonly merge: MergeReading } {
  const bySource = new Map<
    string,
    {
      readonly auditor: number
      readonly tag: string
      readonly finding: RoundFinding
    }
  >()
  for (const report of reports) {
    for (const finding of report.findings) {
      if (finding.number === null) continue
      const key = sourceKey({
        auditor: report.auditor,
        finding: finding.number,
      })
      if (bySource.has(key))
        throw new Error(
          `Duplicate source finding in merge input: auditor ${report.auditor} finding ${finding.number}`,
        )
      bySource.set(key, {
        auditor: report.auditor,
        tag: report.tag,
        finding,
      })
    }
  }
  const seen = new Set<string>()
  const groups: MergedGroup[] = []
  const findings: RoundFinding[] = []
  const sections: string[] = []

  answer.entries.forEach((entry, index) => {
    const number = index + 1
    const joined: {
      readonly auditor: number
      readonly tag: string
      readonly finding: RoundFinding
    }[] = []
    for (const member of entry.sources) {
      const key = sourceKey(member)
      const record = bySource.get(key)
      if (record === undefined)
        throw new Error(
          `Merged entry ${number} names unknown source auditor ${member.auditor} finding ${member.finding}`,
        )
      if (seen.has(key))
        throw new Error(
          `Auditor ${member.auditor} finding ${member.finding} appears in more than one merged entry`,
        )
      seen.add(key)
      joined.push(record)
    }
    const chosenKey = sourceKey(entry.chosen)
    if (!entry.sources.some((member) => sourceKey(member) === chosenKey))
      throw new Error(
        `Merged entry ${number} chosen source auditor ${entry.chosen.auditor} finding ${entry.chosen.finding} is not in its joined sources`,
      )
    const chosen = bySource.get(chosenKey)
    if (chosen === undefined)
      throw new Error(
        `Merged entry ${number} names unknown chosen source auditor ${entry.chosen.auditor} finding ${entry.chosen.finding}`,
      )
    const trimmedReason = entry.reason?.trim() ?? null
    if (entry.sources.length >= 2) {
      if (trimmedReason === null || trimmedReason.length === 0)
        throw new Error(
          `Merged entry ${number} joins ${entry.sources.length} findings and requires a grouping reason`,
        )
    } else if (entry.reason !== null) {
      throw new Error(
        `Merged entry ${number} has one finding and must carry a null grouping reason`,
      )
    }
    const surviving = joined.filter(
      ({ finding }) => reviewDisposition(finding) !== "dropped",
    )
    if (surviving.length > 0 && reviewDisposition(chosen.finding) === "dropped")
      throw new Error(
        `Merged entry ${number} chose dropped source auditor ${entry.chosen.auditor} finding ${entry.chosen.finding} while another joined finding survived`,
      )
    const active = surviving.length > 0 ? surviving : joined
    const anyNeedsPlan = active.some(
      ({ finding }) => finding.seed !== undefined,
    )
    const anyNoPlan = active.some(({ finding }) => finding.seed === undefined)
    if (anyNeedsPlan && anyNoPlan && chosen.finding.seed !== undefined)
      throw new Error(
        `Merged entry ${number} joins ${surviving.length > 0 ? "surviving " : ""}findings with different plan answers and must choose a finding that needs no plan`,
      )

    groups.push({
      number,
      sources: entry.sources.map(({ auditor, finding }) => ({
        auditor,
        finding,
      })),
      chosen: { auditor: entry.chosen.auditor, finding: entry.chosen.finding },
      ...(trimmedReason === null ? {} : { reason: trimmedReason }),
    })

    const base = chosen.finding
    const mergedFinding: RoundFinding = {
      number,
      title: base.title,
      tier: entry.tier,
      reach: base.reach,
      ...(base.rarity === undefined ? {} : { rarity: base.rarity }),
      ...(base.harm === undefined ? {} : { harm: base.harm }),
      ...(base.complexity === undefined ? {} : { complexity: base.complexity }),
      ...(base.seed === undefined
        ? {}
        : {
            seed: {
              name: base.seed.name,
              scope: base.seed.scope,
              files: [...base.seed.files],
            },
          }),
      growthPattern: base.growthPattern,
      location: base.location,
      reviews: [],
      outcome: null,
      finalTier: null,
      finalReach: null,
      ...(base.rarity === undefined ? {} : { finalRarity: null }),
    }
    findings.push(mergedFinding)

    const planSummary =
      anyNeedsPlan && anyNoPlan
        ? "mixed (auditors disagreed; chosen correction needs no plan)"
        : anyNeedsPlan
          ? "yes"
          : "no"
    const joinedList = joined
      .map(
        ({ auditor, tag, finding }) =>
          `auditor ${auditor} (${tag}) finding ${finding.number} (needs plan: ${finding.seed !== undefined ? "yes" : "no"})`,
      )
      .join(", ")
    const seedBlock =
      mergedFinding.seed === undefined
        ? ""
        : [
            "#### Seed",
            `- Name: \`${mergedFinding.seed.name}\`\n- Scope: ${mergedFinding.seed.scope}\n- Files: ${mergedFinding.seed.files.map((file) => `\`${file}\``).join(", ")}`,
          ].join("\n\n")
    sections.push(
      [
        `### ${number}. ${mergedFinding.tier}: ${mergedFinding.title}`,
        findingTokens(mergedFinding).join(" "),
        `Needs a plan: ${planSummary}`,
        `Joined findings: ${joinedList}`,
        `Chosen source: auditor ${chosen.auditor} (${chosen.tag}) finding ${chosen.finding.number}`,
        trimmedReason === null ? "" : `Grouping reason: ${trimmedReason}`,
        seedBlock,
      ]
        .filter(Boolean)
        .join("\n\n"),
    )
  })

  if (seen.size !== bySource.size) {
    const missing = [...bySource.entries()]
      .filter(([key]) => !seen.has(key))
      .map(
        ([, { auditor, finding }]) =>
          `auditor ${auditor} finding ${finding.number}`,
      )
    throw new Error(`Merge dropped report finding(s): ${missing.join(", ")}`)
  }

  const text = [
    "# File-audit merge report",
    `Source: ${source}`,
    "## Merged findings",
    ...sections,
  ].join("\n\n")

  return { text, merge: { groups, findings } }
}

export type FindingDisposition = "kept" | "dropped" | "open"

/**
 * How one report finding's review (and any stored user winner) settled it:
 * kept, dropped or still open for the user.
 */
export function reviewDisposition(finding: RoundFinding): FindingDisposition {
  if (finding.reviews.length === 0) return "kept"
  if (finding.ruling !== undefined) {
    const { winner } = finding.ruling
    if (winner === "report") return "kept"
    if (winner === "neither") return "dropped"
    const winning = finding.reviews.filter((review) =>
      winner.includes(review.vet),
    )
    if (winning.length === 0) return "open"
    if (winning.every((review) => review.verdict === "drop")) return "dropped"
    if (
      winning.every(
        (review) => review.verdict === "accept" || review.verdict === "revise",
      )
    )
      return "kept"
    return "open"
  }
  if (findingDisputed(finding) || findingReferred(finding)) return "open"
  return finding.reviews.every((review) => review.verdict === "drop")
    ? "dropped"
    : "kept"
}

function resolveGroupFindings(
  group: MergedGroup,
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
): readonly RoundFinding[] {
  return group.sources.map(({ auditor, finding }) => {
    const found = reportsByIndex
      .get(auditor)
      ?.find((candidate) => candidate.number === finding)
    if (found === undefined)
      throw new Error(
        `Merged entry ${group.number} names missing auditor ${auditor} finding ${finding}`,
      )
    return found
  })
}

/**
 * Derive every question the user answers in one wait after the merge, at most
 * one per merged entry, in merged entry order:
 * 1. Open contest or split on any joined report finding -> needs `"winner"`, or
 *    `"winner-and-choice"` when the entry also has a referral or two plan
 *    answers among surviving joined findings.
 * 2. Referral, stored `withChoice`, two plan answers among surviving joined
 *    findings or one report's review keeping while another dropped -> needs
 *    `"choice"`.
 */
export function mergedRulingQuestions(
  groups: readonly MergedGroup[],
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
): readonly RulingQuestion[] {
  const questions: RulingQuestion[] = []
  for (const group of groups) {
    const joined = resolveGroupFindings(group, reportsByIndex)
    const dispositions = joined.map(reviewDisposition)
    const hasReferral = joined.some((finding) => findingReferred(finding))
    const surviving = joined.filter(
      (_, index) => dispositions[index] !== "dropped",
    )
    const hasMixedPlanAnswers =
      surviving.some((finding) => finding.seed !== undefined) &&
      surviving.some((finding) => finding.seed === undefined)
    if (
      joined.some(
        (finding) => findingDisputed(finding) && finding.ruling === undefined,
      )
    ) {
      questions.push({
        finding: group.number,
        needs:
          hasReferral || hasMixedPlanAnswers ? "winner-and-choice" : "winner",
      })
      continue
    }
    const hasWithChoice = joined.some(
      (finding) => finding.ruling?.withChoice === true,
    )
    const userSettledWithoutChoice = joined.some(
      (finding) =>
        finding.ruling !== undefined && finding.ruling.withChoice !== true,
    )
    const hasKeepAndDrop =
      !userSettledWithoutChoice &&
      dispositions.includes("kept") &&
      dispositions.includes("dropped")
    if (hasWithChoice || hasReferral || hasMixedPlanAnswers || hasKeepAndDrop) {
      questions.push({ finding: group.number, needs: "choice" })
    }
  }
  return questions
}

/**
 * Store each user winner named on a merged entry against every disputed joined
 * finding's own finding number in its report entry (Decision 12 item 4).
 */
export function applyMergedWinners(
  groups: readonly MergedGroup[],
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
  rulings: readonly {
    readonly finding: number
    readonly winner: RulingWinner
    readonly reason: string
  }[],
  chosen: ReadonlySet<number> = new Set(),
): ReadonlyMap<number, readonly RoundFinding[]> {
  if (rulings.length === 0) return reportsByIndex
  const byMergedNumber = new Map(
    rulings.map((ruling) => [ruling.finding, ruling]),
  )
  const updates = new Map<
    string,
    {
      readonly winner: RulingWinner
      readonly reason: string
      readonly namedBy: "user"
      readonly withChoice?: true
    }
  >()
  for (const group of groups) {
    const named = byMergedNumber.get(group.number)
    if (named === undefined) continue
    const joined = resolveGroupFindings(group, reportsByIndex)
    group.sources.forEach((source, index) => {
      if (!findingDisputed(joined[index])) return
      updates.set(sourceKey(source), {
        winner: named.winner,
        reason: named.reason,
        namedBy: "user",
        ...(chosen.has(group.number) ? { withChoice: true as const } : {}),
      })
    })
  }
  const next = new Map<number, readonly RoundFinding[]>()
  for (const [auditor, findings] of reportsByIndex) {
    next.set(
      auditor,
      findings.map((finding) => {
        if (finding.number === null) return finding
        const ruling = updates.get(
          sourceKey({ auditor, finding: finding.number }),
        )
        return ruling === undefined ? finding : { ...finding, ruling }
      }),
    )
  }
  return next
}

/**
 * Build the `ContestScope` handed to the fix phase, keyed by merged entry
 * numbers for every merged entry whose joined findings hold a contest or split.
 */
export function mergedContestScope(
  groups: readonly MergedGroup[],
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
): ContestScope | null {
  const contests: {
    readonly finding: number
    readonly winner?: RulingWinner
    readonly reason?: string
  }[] = []
  for (const group of groups) {
    const disputed = resolveGroupFindings(group, reportsByIndex).filter(
      (finding) => findingDisputed(finding),
    )
    if (disputed.length === 0) continue
    const settled = disputed.every((finding) => finding.ruling !== undefined)
    const first = disputed[0].ruling
    contests.push({
      finding: group.number,
      ...(settled && first !== undefined
        ? { winner: first.winner, reason: first.reason }
        : {}),
    })
  }
  return contests.length === 0 ? null : { contests }
}

/** Merged entry numbers that still have an unresolved contest or split. */
export function openMergedContests(
  groups: readonly MergedGroup[],
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
): readonly number[] {
  return groups.flatMap((group) =>
    resolveGroupFindings(group, reportsByIndex).some(
      (finding) => findingDisputed(finding) && finding.ruling === undefined,
    )
      ? [group.number]
      : [],
  )
}
