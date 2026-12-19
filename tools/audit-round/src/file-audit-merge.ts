import { z } from "zod"
import type { ContestScope } from "./phase.js"
import { findingTier, placeTokens } from "./report.js"
import type { MergedFindingSource, MergedGroup } from "./round-data.js"
import type {
  RoundFinding,
  RoundFindingReview,
  RulingWinner,
} from "./round-data-findings.js"
import { findingDisputed, findingReferred } from "./round-rulings.js"
import type { RulingQuestion } from "./ruling-wait.js"

/** One reviewed audit report handed to the merge phase via its phase arguments. */
export type MergeReportBundle = {
  /** One-based position of the auditor in the round's auditor list. */
  readonly auditor: number
  /** The auditor's capability tag. */
  readonly tag: string
  /** Path of the auditor's report (`2-audit-<i>.<tag>.md`). */
  readonly audit: string
  /** Paths of the report's vet reports (`3-vet-<i>.<vetTag>.md`), in panel order. */
  readonly vets: readonly string[]
  /** Path of the report's rebuttal report (`4-rebut-<i>.<tag>.md`), or null when skipped. */
  readonly rebut: string | null
  /** Path of the report's ruler report (`6-rule-<i>.<tag>.md`), or null when skipped; omitted on file rounds. */
  readonly rule?: string | null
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

function mergedEntrySchema(fileAudit: boolean) {
  return z.strictObject({
    sources: z
      .array(mergedSource)
      .min(1)
      .describe(
        "Every report finding joined into this fault, from the supplied reports",
      ),
    chosen: mergedSource.describe(
      fileAudit
        ? "The joined report finding whose wording and correction or seed fields this entry takes; choose a finding not dropped by its review when any joined finding survived"
        : "The joined report finding whose wording and correction this entry takes; choose a finding not dropped by its review or ruler when any joined finding survived",
    ),
    tier: findingTier.describe(
      fileAudit
        ? "Highest implementation tier (A highest, D lowest) left on the fault by a report's review"
        : "Highest tier on the round's own scale (A highest, D lowest) left on the fault by a report's review or ruler",
    ),
    reason: z
      .string()
      .nullable()
      .describe(
        fileAudit
          ? "One or two sentences naming the file:line places, what was read in the code and what was inferred when joining two or more findings; null for a single-finding entry"
          : "One or two sentences naming the places each joined finding gives, what was read in the audited material and what was inferred when joining two or more findings; null for a single-finding entry",
      ),
  })
}

/**
 * Schema for the merge phase's structured result. Holds no list of user
 * questions: the runner derives every question from the merge's groups and
 * each joined finding's stored reviews, ruler outcomes and (on file rounds)
 * plan answer.
 */
export function fileAuditMergeSchema(fileAudit = true) {
  return z.strictObject({
    entries: z
      .array(mergedEntrySchema(fileAudit))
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

type SourceFindingRecord = {
  readonly auditor: number
  readonly tag: string
  readonly finding: RoundFinding
}

type ValidatedMergeEntry = {
  readonly entry: FileAuditMergeAnswer["entries"][number]
  readonly joined: readonly SourceFindingRecord[]
  readonly chosen: SourceFindingRecord
  readonly trimmedReason: string | null
  readonly anyNeedsPlan: boolean
  readonly anyNoPlan: boolean
  readonly soloAuditor: number | null
}

function buildMergedFinding(
  number: number,
  tier: RoundFinding["tier"],
  base: RoundFinding,
): RoundFinding {
  return {
    number,
    title: base.title,
    tier,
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
}

const verdictLabels: Record<
  Exclude<RoundFindingReview["verdict"], "revise">,
  string
> = {
  accept: "accept",
  drop: "drop",
  "needs-user-ruling": "needs user's ruling",
}

const answerLabels: Record<
  NonNullable<RoundFindingReview["answer"]>,
  string
> = {
  agree: "agree",
  contest: "contest",
  "for-user-ruling": "for user's ruling",
}

export function formatReview(review: RoundFindingReview): string {
  const verdictText =
    review.verdict === "revise"
      ? review.revisedTier === undefined
        ? "revise"
        : `revise to ${review.revisedTier}`
      : verdictLabels[review.verdict]
  const answerText = review.answer === null ? null : answerLabels[review.answer]
  return answerText === null
    ? `${review.vet} ${verdictText}`
    : `${review.vet} ${verdictText} (${answerText})`
}

function formatRuling(ruling: NonNullable<RoundFinding["ruling"]>): string {
  const winnerText =
    typeof ruling.winner === "string" ? ruling.winner : ruling.winner.join(", ")
  return `${ruling.namedBy} winner: ${winnerText}${ruling.withChoice === true ? " (open choice)" : ""}`
}

function formatFindingReviews(finding: RoundFinding): string {
  return [
    finding.reviews.length > 0
      ? finding.reviews.map(formatReview).join(", ")
      : "",
    finding.ruling === undefined ? "" : formatRuling(finding.ruling),
  ]
    .filter(Boolean)
    .join("; ")
}

type EntryReviewState = {
  readonly headingTag: string
  readonly label: string
}

function headingVerdicts(
  finding: RoundFinding,
  mergedTier: RoundFinding["tier"],
): string[] {
  const winner = finding.ruling?.winner
  if (winner === "report" || finding.reviews.length === 0) return ["Accept"]
  if (winner === "neither") return finding.ruling?.withChoice ? [] : ["Revise"]

  return finding.reviews.flatMap(({ vet, verdict, revisedTier }) => {
    if (winner && !winner.includes(vet)) return []
    // A referral is shown once by the entry's ruling notice.
    if (verdict === "needs-user-ruling") return []
    if (verdict === "accept") return "Accept"
    if (verdict === "drop") return "Drop"
    if (revisedTier === undefined) return "Revise"
    return revisedTier === mergedTier
      ? `Revise from [${finding.tier}]`
      : `Revise to [${revisedTier}]`
  })
}

function entryReviewState(
  group: MergedGroup,
  { joined, entry }: ValidatedMergeEntry,
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
): EntryReviewState {
  const questions = mergedRulingQuestions([group], reportsByIndex)
  const verdicts = new Set(
    joined.flatMap(({ finding }) => headingVerdicts(finding, entry.tier)),
  )
  const headingTag = [...verdicts].join(" / ")
  if (questions.length > 0) {
    const requests = ["winner", "choice"].filter((kind) =>
      questions.some(
        ({ needs }) => needs === kind || needs === "winner-and-choice",
      ),
    )
    return {
      headingTag: headingTag ? `${headingTag} (needs ruling)` : "Needs ruling",
      label: `needs user ${requests.join(" and ")}`,
    }
  }
  return {
    headingTag,
    label: joined.every(
      ({ finding }) => reviewDisposition(finding) === "dropped",
    )
      ? "dropped"
      : "kept",
  }
}

function renderReviewBlock(
  mergedFinding: RoundFinding,
  item: ValidatedMergeEntry,
  state: EntryReviewState,
): string {
  if (item.joined.length === 1) {
    const source = item.joined[0].finding
    const reportedPart =
      source.tier !== mergedFinding.tier ? `reported ${source.tier}` : ""
    const details = formatFindingReviews(source)
    return `Review: ${[state.label, reportedPart, details].filter(Boolean).join("; ")}`
  }
  const bullets = item.joined.map(({ auditor, tag, finding }) => {
    const disposition = reviewDisposition(finding)
    const details = formatFindingReviews(finding)
    const summary =
      details.length > 0 ? `${disposition}; ${details}` : disposition
    return `- Auditor ${auditor} (${tag}) finding ${finding.number} (${finding.tier}): ${summary}`
  })
  return `Review: ${state.label}\n\n${bullets.join("\n")}`
}

function renderMergedEntry(
  number: number,
  mergedFinding: RoundFinding,
  item: ValidatedMergeEntry,
  fileAudit: boolean,
  reviewState: EntryReviewState,
): string {
  const planSummary =
    item.anyNeedsPlan && item.anyNoPlan
      ? "mixed (auditors disagreed; chosen correction needs no plan)"
      : item.anyNeedsPlan
        ? "yes"
        : "no"
  const attributionLines =
    item.joined.length >= 2
      ? [
          `Joined findings: ${item.joined
            .map(({ auditor, tag, finding }) =>
              fileAudit
                ? `auditor ${auditor} (${tag}) finding ${finding.number} (needs plan: ${finding.seed !== undefined ? "yes" : "no"})`
                : `auditor ${auditor} (${tag}) finding ${finding.number}`,
            )
            .join(", ")}`,
          `Chosen source: auditor ${item.chosen.auditor} (${item.chosen.tag}) finding ${item.chosen.finding.number}`,
          item.trimmedReason === null
            ? ""
            : `Grouping reason: ${item.trimmedReason}`,
        ]
      : [`Source finding: ${item.chosen.finding.number}`]
  const seedBlock =
    !fileAudit || mergedFinding.seed === undefined
      ? ""
      : [
          "#### Seed",
          `- Name: \`${mergedFinding.seed.name}\`\n- Scope: ${mergedFinding.seed.scope}\n- Files: ${mergedFinding.seed.files.map((file) => `\`${file}\``).join(", ")}`,
        ].join("\n\n")
  return [
    `### ${number}. [${mergedFinding.tier}] ${reviewState.headingTag} — ${mergedFinding.title}`,
    findingTokens(mergedFinding).join(" "),
    fileAudit ? `Needs a plan: ${planSummary}` : "",
    renderReviewBlock(mergedFinding, item, reviewState),
    ...attributionLines,
    seedBlock,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/**
 * Validate a merge phase result against the supplied reviewed reports, build
 * its numbered merged groups and findings list, and render `5-merge.<tag>.md`.
 */
export function fileAuditMergeReport(
  target: string,
  reports: readonly MergeReportInput[],
  answer: FileAuditMergeAnswer,
  fileAudit = true,
): { readonly text: string; readonly merge: MergeReading } {
  const bySource = new Map<string, SourceFindingRecord>()
  const reportsByIndex = new Map<number, RoundFinding[]>()
  const reportsByAuditor = new Map<
    number,
    { readonly auditor: number; readonly tag: string }
  >()
  for (const report of reports) {
    const existingList = reportsByIndex.get(report.auditor)
    if (existingList === undefined) {
      reportsByIndex.set(report.auditor, [...report.findings])
    } else {
      existingList.push(...report.findings)
    }
    if (!reportsByAuditor.has(report.auditor)) {
      reportsByAuditor.set(report.auditor, {
        auditor: report.auditor,
        tag: report.tag,
      })
    }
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
  const validated: ValidatedMergeEntry[] = []

  answer.entries.forEach((entry, index) => {
    const inputNumber = index + 1
    const joined: SourceFindingRecord[] = []
    for (const member of entry.sources) {
      const key = sourceKey(member)
      const record = bySource.get(key)
      if (record === undefined)
        throw new Error(
          `Merged entry ${inputNumber} names unknown source auditor ${member.auditor} finding ${member.finding}`,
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
        `Merged entry ${inputNumber} chosen source auditor ${entry.chosen.auditor} finding ${entry.chosen.finding} is not in its joined sources`,
      )
    const chosen = bySource.get(chosenKey)
    if (chosen === undefined)
      throw new Error(
        `Merged entry ${inputNumber} names unknown chosen source auditor ${entry.chosen.auditor} finding ${entry.chosen.finding}`,
      )
    const trimmedReason = entry.reason?.trim() ?? null
    if (entry.sources.length >= 2) {
      if (trimmedReason === null || trimmedReason.length === 0)
        throw new Error(
          `Merged entry ${inputNumber} joins ${entry.sources.length} findings and requires a grouping reason`,
        )
    } else if (entry.reason !== null) {
      throw new Error(
        `Merged entry ${inputNumber} has one finding and must carry a null grouping reason`,
      )
    }
    const surviving = joined.filter(
      ({ finding }) => reviewDisposition(finding) !== "dropped",
    )
    if (surviving.length > 0 && reviewDisposition(chosen.finding) === "dropped")
      throw new Error(
        `Merged entry ${inputNumber} chose dropped source auditor ${entry.chosen.auditor} finding ${entry.chosen.finding} while another joined finding survived`,
      )
    const active = surviving.length > 0 ? surviving : joined
    const anyNeedsPlan = active.some(
      ({ finding }) => finding.seed !== undefined,
    )
    const anyNoPlan = active.some(({ finding }) => finding.seed === undefined)
    if (
      fileAudit &&
      anyNeedsPlan &&
      anyNoPlan &&
      chosen.finding.seed !== undefined
    )
      throw new Error(
        `Merged entry ${inputNumber} joins ${surviving.length > 0 ? "surviving " : ""}findings with different plan answers and must choose a finding that needs no plan`,
      )

    const distinctAuditors = new Set(joined.map(({ auditor }) => auditor))
    const soloAuditor = distinctAuditors.size === 1 ? joined[0].auditor : null
    validated.push({
      entry,
      joined,
      chosen,
      trimmedReason,
      anyNeedsPlan,
      anyNoPlan,
      soloAuditor,
    })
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

  const orderedReports = [...reportsByAuditor.values()].toSorted(
    (left, right) => left.auditor - right.auditor,
  )
  const sharedValidated = validated.filter((item) => item.soloAuditor === null)

  const groups: MergedGroup[] = []
  const findings: RoundFinding[] = []
  const renderedSections: string[] = []
  let nextNumber = 1

  const emitSection = (
    heading: string,
    emptyText: string,
    items: readonly ValidatedMergeEntry[],
  ) => {
    renderedSections.push(heading)
    if (items.length === 0) {
      renderedSections.push(emptyText)
      return
    }
    for (const item of items) {
      const number = nextNumber++
      const group: MergedGroup = {
        number,
        sources: item.entry.sources.map(({ auditor, finding }) => ({
          auditor,
          finding,
        })),
        chosen: {
          auditor: item.entry.chosen.auditor,
          finding: item.entry.chosen.finding,
        },
        ...(item.trimmedReason === null ? {} : { reason: item.trimmedReason }),
      }
      groups.push(group)
      const mergedFinding = buildMergedFinding(
        number,
        item.entry.tier,
        item.chosen.finding,
      )
      findings.push(mergedFinding)
      const reviewState = entryReviewState(group, item, reportsByIndex)
      renderedSections.push(
        renderMergedEntry(number, mergedFinding, item, fileAudit, reviewState),
      )
    }
  }

  emitSection("## Shared findings", "No shared findings.", sharedValidated)
  for (const report of orderedReports) {
    emitSection(
      `## Findings from auditor ${report.auditor} (${report.tag})`,
      `No findings from auditor ${report.auditor} (${report.tag}) alone.`,
      validated.filter((item) => item.soloAuditor === report.auditor),
    )
  }

  const text = [
    fileAudit ? "# File-audit merge report" : "# Round merge report",
    fileAudit ? `Source: ${target}` : `Target: ${target}`,
    ...renderedSections,
  ].join("\n\n")

  return { text, merge: { groups, findings } }
}

export type FindingDisposition = "kept" | "dropped" | "open"

/**
 * How one report finding's review (and any stored winner) settled it:
 * kept, dropped or still open for the user.
 */
export function reviewDisposition(finding: {
  readonly reviews: readonly RoundFindingReview[]
  readonly ruling?: RoundFinding["ruling"]
}): FindingDisposition {
  if (finding.reviews.length === 0) return "kept"
  if (finding.ruling !== undefined) {
    const { winner, withChoice } = finding.ruling
    if (winner === "report") return "kept"
    if (winner === "neither") return withChoice === true ? "open" : "kept"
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

function findingPanel(finding: RoundFinding): readonly string[] {
  return finding.reviews.map((review) => review.vet)
}

function samePanel(
  first: readonly string[],
  second: readonly string[],
): boolean {
  const secondSet = new Set(second)
  return (
    new Set(first).size === secondSet.size &&
    first.every((tag) => secondSet.has(tag))
  )
}

type GroupSourceFinding = {
  readonly source: MergedFindingSource
  readonly finding: RoundFinding
}

type MergedGroupReview = {
  readonly pairs: readonly GroupSourceFinding[]
  readonly dispositions: readonly FindingDisposition[]
  readonly hasKeepAndDrop: boolean
  readonly disputed: readonly GroupSourceFinding[]
  readonly differentPanels: boolean
}

function mergedGroupReview(
  group: MergedGroup,
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
): MergedGroupReview {
  const joined = resolveGroupFindings(group, reportsByIndex)
  const pairs = group.sources.map((source, index) => ({
    source,
    finding: joined[index],
  }))
  const dispositions = joined.map(reviewDisposition)
  const userSettledWithoutChoice = joined.some(
    (finding) =>
      finding.ruling?.namedBy === "user" && finding.ruling.withChoice !== true,
  )
  const hasKeepAndDrop =
    !userSettledWithoutChoice &&
    dispositions.includes("kept") &&
    dispositions.includes("dropped")
  const disputed = pairs.filter(({ finding }) => findingDisputed(finding))
  const firstPanel =
    disputed.length > 0 ? findingPanel(disputed[0].finding) : []
  const differentPanels = disputed.some(
    ({ finding }) => !samePanel(findingPanel(finding), firstPanel),
  )
  return {
    pairs,
    dispositions,
    hasKeepAndDrop,
    disputed,
    differentPanels,
  }
}

function sameRuling(
  first: RoundFinding["ruling"],
  second: RoundFinding["ruling"],
): boolean {
  if (first === undefined || second === undefined) return first === second
  if (
    first.reason !== second.reason ||
    first.namedBy !== second.namedBy ||
    first.withChoice !== second.withChoice
  )
    return false
  if (typeof first.winner === "string" || typeof second.winner === "string")
    return first.winner === second.winner
  return (
    first.winner.length === second.winner.length &&
    first.winner.every((tag, index) => tag === second.winner[index])
  )
}

/**
 * Derive every question the user answers in one wait after the merge, in
 * merged entry order:
 * 1. Open contest or split on joined report findings:
 *    - When the entry's disputed findings had different vet panels, ask one
 *      `winner` question per open disputed finding with its `source` and own
 *      `panel`, plus a separate `choice` question on the merged entry if it
 *      also has a referral, two plan answers among surviving joined findings,
 *      a stored `withChoice` or a keep-and-drop disagreement not settled by
 *      the user.
 *    - When every disputed finding of the entry had the same vet panel, ask
 *      one `winner` (or `winner-and-choice`) question for the entry, carrying
 *      its own `panel` whenever `roundPanel` is omitted or differs from it.
 * 2. Referral, stored `withChoice`, two plan answers among surviving joined
 *    findings or one report's review keeping while another dropped (settled
 *    only by a user-named winner, never a lane ruler's winner) -> needs
 *    `"choice"`.
 */
export function mergedRulingQuestions(
  groups: readonly MergedGroup[],
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
  roundPanel?: readonly string[],
): readonly RulingQuestion[] {
  const questions: RulingQuestion[] = []
  for (const group of groups) {
    const { pairs, dispositions, hasKeepAndDrop, disputed, differentPanels } =
      mergedGroupReview(group, reportsByIndex)
    const hasReferral = pairs.some(({ finding }) => findingReferred(finding))
    const surviving = pairs.filter(
      (_, index) => dispositions[index] !== "dropped",
    )
    const hasMixedPlanAnswers =
      surviving.some(({ finding }) => finding.seed !== undefined) &&
      surviving.some(({ finding }) => finding.seed === undefined)
    const hasWithChoice = pairs.some(
      ({ finding }) => finding.ruling?.withChoice === true,
    )
    const needsChoice =
      hasWithChoice || hasReferral || hasMixedPlanAnswers || hasKeepAndDrop
    const openDisputed = disputed.filter(
      ({ finding }) => finding.ruling === undefined,
    )
    if (openDisputed.length > 0) {
      if (differentPanels) {
        for (const { source, finding } of openDisputed) {
          const panel = findingPanel(finding)
          questions.push({
            finding: group.number,
            source,
            needs: "winner",
            ...(panel.length > 0 ? { panel } : {}),
          })
        }
        if (needsChoice) {
          questions.push({ finding: group.number, needs: "choice" })
        }
      } else {
        const firstPanel = findingPanel(disputed[0].finding)
        questions.push({
          finding: group.number,
          needs: needsChoice ? "winner-and-choice" : "winner",
          ...(firstPanel.length > 0 &&
          (roundPanel === undefined || !samePanel(firstPanel, roundPanel))
            ? { panel: firstPanel }
            : {}),
        })
      }
      continue
    }
    if (needsChoice) {
      questions.push({ finding: group.number, needs: "choice" })
    }
  }
  return questions
}

/**
 * Store each admitted user winner directly: on its own finding when `source`
 * is present, or on every open disputed finding of the merged entry when
 * `source` is absent.
 */
export function applyMergedWinners(
  groups: readonly MergedGroup[],
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
  rulings: readonly {
    readonly finding: number
    readonly source?: MergedFindingSource
    readonly winner: RulingWinner
    readonly reason: string
  }[],
  chosen: ReadonlySet<number> = new Set(),
): ReadonlyMap<number, readonly RoundFinding[]> {
  if (rulings.length === 0) return reportsByIndex
  const byMergedNumber = new Map<
    number,
    {
      readonly finding: number
      readonly source?: MergedFindingSource
      readonly winner: RulingWinner
      readonly reason: string
    }[]
  >()
  for (const ruling of rulings) {
    const list = byMergedNumber.get(ruling.finding)
    if (list === undefined) byMergedNumber.set(ruling.finding, [ruling])
    else list.push(ruling)
  }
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
    const namedList = byMergedNumber.get(group.number)
    if (namedList === undefined) continue
    let pairs:
      | readonly {
          readonly source: MergedFindingSource
          readonly finding: RoundFinding
        }[]
      | null = null
    for (const named of namedList) {
      const ruling = {
        winner: named.winner,
        reason: named.reason,
        namedBy: "user" as const,
        ...(chosen.has(group.number) ? { withChoice: true as const } : {}),
      }
      if (named.source !== undefined) {
        updates.set(sourceKey(named.source), ruling)
        continue
      }
      if (pairs === null) {
        const joined = resolveGroupFindings(group, reportsByIndex)
        pairs = group.sources.map((source, index) => ({
          source,
          finding: joined[index],
        }))
      }
      for (const { source, finding } of pairs) {
        if (findingDisputed(finding) && finding.ruling === undefined) {
          updates.set(sourceKey(source), ruling)
        }
      }
    }
  }
  const next = new Map<number, readonly RoundFinding[]>()
  for (const [auditor, findings] of reportsByIndex) {
    next.set(
      auditor,
      findings.map((finding) => {
        if (finding.number === null || finding.ruling !== undefined)
          return finding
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
 * When a merged entry's disputed findings had different panels (or carry
 * different stored rulings), emit one entry per disputed source finding with
 * its `source` so the fix receives every winner and reason. When the user's
 * keep-and-drop choice or user-named winner settles the entry, omit any lane
 * ruler's winner so the user's decision governs the fix.
 */
export function mergedContestScope(
  groups: readonly MergedGroup[],
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
): ContestScope | null {
  const contests: {
    readonly finding: number
    readonly source?: MergedFindingSource
    readonly winner?: RulingWinner
    readonly reason?: string
  }[] = []
  for (const group of groups) {
    const {
      pairs,
      hasKeepAndDrop,
      disputed: allDisputed,
      differentPanels,
    } = mergedGroupReview(group, reportsByIndex)
    const hasUserWinner = pairs.some(
      ({ finding }) => finding.ruling?.namedBy === "user",
    )
    const disputed = allDisputed.filter(
      ({ finding }) =>
        !(
          (hasKeepAndDrop || hasUserWinner) &&
          finding.ruling?.namedBy === "ruler"
        ),
    )
    if (disputed.length === 0) continue
    const firstRuling = disputed[0].finding.ruling
    const singleEntry =
      !differentPanels &&
      disputed.every(({ finding }) => sameRuling(finding.ruling, firstRuling))
    if (singleEntry) {
      contests.push({
        finding: group.number,
        ...(firstRuling !== undefined
          ? { winner: firstRuling.winner, reason: firstRuling.reason }
          : {}),
      })
    } else {
      for (const { source, finding } of disputed) {
        contests.push({
          finding: group.number,
          source,
          ...(finding.ruling !== undefined
            ? { winner: finding.ruling.winner, reason: finding.ruling.reason }
            : {}),
        })
      }
    }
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
