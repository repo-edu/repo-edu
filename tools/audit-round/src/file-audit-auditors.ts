import { z } from "zod"
import type {
  FileAuditMergeRoundData,
  FileAuditRoundData,
  FileAuditRoundEntry,
} from "./round-data.js"
import type { RoundFinding } from "./round-data-findings.js"
import { assistants } from "./selection.js"

const nonNegativeInt = z.int().nonnegative()

/** Per-tier counts for one auditor's finding outcomes in a file audit. */
export const fileAuditTierCountsSchema = z.strictObject({
  A: nonNegativeInt,
  B: nonNegativeInt,
  C: nonNegativeInt,
  D: nonNegativeInt,
})
export type FileAuditTierCounts = z.infer<typeof fileAuditTierCountsSchema>

/**
 * Plan-answer disagreements between this auditor and another auditor on the
 * same kept fault, split by this auditor's answer (`plan` or `noPlan`) and the
 * outcome taken by the user (read from the fix's checked result: `seed` or `fix`).
 */
export const fileAuditPlanDisagreementsSchema = z.strictObject({
  planTakenSeed: nonNegativeInt,
  planTakenFix: nonNegativeInt,
  noPlanTakenFix: nonNegativeInt,
  noPlanTakenSeed: nonNegativeInt,
})
export type FileAuditPlanDisagreements = z.infer<
  typeof fileAuditPlanDisagreementsSchema
>

/**
 * Cross-auditor comparison counts for one auditor on a multi-auditor file
 * round. Omitted on single-auditor file rounds where measuring is off.
 */
export const fileAuditAuditorComparisonSchema = z.strictObject({
  alone: nonNegativeInt,
  shared: nonNegativeInt,
  missed: nonNegativeInt,
  planDisagreements: fileAuditPlanDisagreementsSchema,
})
export type FileAuditAuditorComparison = z.infer<
  typeof fileAuditAuditorComparisonSchema
>

export function emptyTierCounts(): FileAuditTierCounts {
  return { A: 0, B: 0, C: 0, D: 0 }
}

export function sumTierCounts(counts: FileAuditTierCounts): number {
  return counts.A + counts.B + counts.C + counts.D
}

export function emptyPlanDisagreements(): FileAuditPlanDisagreements {
  return {
    planTakenSeed: 0,
    planTakenFix: 0,
    noPlanTakenFix: 0,
    noPlanTakenSeed: 0,
  }
}

export function sumPlanDisagreements(
  disagreements: FileAuditPlanDisagreements,
): number {
  return (
    disagreements.planTakenSeed +
    disagreements.planTakenFix +
    disagreements.noPlanTakenFix +
    disagreements.noPlanTakenSeed
  )
}

/** One auditor's counts for a single finished file audit, stored in `records.json`. */
export const fileAuditAuditorCountsSchema = z
  .strictObject({
    assistant: z.enum(assistants),
    model: z.string().min(1),
    effort: z.string().min(1).nullable(),
    reported: nonNegativeInt,
    keptFix: fileAuditTierCountsSchema,
    keptSeed: fileAuditTierCountsSchema,
    dropped: fileAuditTierCountsSchema,
    /** Present on multi-auditor rounds (2+ auditors); omitted on single-auditor rounds. */
    comparison: fileAuditAuditorComparisonSchema.optional(),
    /** Audit phase duration in milliseconds (summed and shown in minutes by `file-audit print`). */
    milliseconds: nonNegativeInt,
  })
  .superRefine((entry, context) => {
    const accounted =
      sumTierCounts(entry.keptFix) +
      sumTierCounts(entry.keptSeed) +
      sumTierCounts(entry.dropped)
    if (accounted !== entry.reported) {
      context.addIssue({
        code: "custom",
        message: `Auditor reported ${entry.reported} findings, which must equal kept fixes + kept seeds + dropped (${accounted})`,
        path: ["reported"],
      })
    }
  })

export type FileAuditAuditorCounts = z.infer<
  typeof fileAuditAuditorCountsSchema
>

/** Display label identifying one auditor row in `file-audit print`. */
export function auditorIdentityLabel(
  auditor: Pick<FileAuditAuditorCounts, "assistant" | "model" | "effort">,
): string {
  return `${auditor.assistant} ${auditor.model} ${auditor.effort ?? "effort unavailable"}`
}

/** Select the entries belonging to the newest round in `<file-label>-rounds.json`. */
export function latestFileAuditRoundEntries(
  entries: readonly FileAuditRoundEntry[],
): readonly FileAuditRoundEntry[] {
  if (entries.length === 0) return []
  const latestRound = Math.max(...entries.map((entry) => entry.round))
  return entries.filter((entry) => entry.round === latestRound)
}

function auditMilliseconds(entry: FileAuditRoundData): number {
  let total = 0
  for (const phase of entry.phases) {
    if (phase.phase === "audit") total += phase.milliseconds
  }
  return total
}

function mutableTierCounts(): { A: number; B: number; C: number; D: number } {
  return { A: 0, B: 0, C: 0, D: 0 }
}

function mutablePlanDisagreements(): {
  planTakenSeed: number
  planTakenFix: number
  noPlanTakenFix: number
  noPlanTakenSeed: number
} {
  return {
    planTakenSeed: 0,
    planTakenFix: 0,
    noPlanTakenFix: 0,
    noPlanTakenSeed: 0,
  }
}

function countSettledReportFindings(findings: readonly RoundFinding[]): {
  readonly reported: number
  readonly keptFix: FileAuditTierCounts
  readonly keptSeed: FileAuditTierCounts
  readonly dropped: FileAuditTierCounts
  readonly keptFaults: number
} {
  const keptFix = mutableTierCounts()
  const keptSeed = mutableTierCounts()
  const dropped = mutableTierCounts()
  let reported = 0
  let keptFaults = 0
  for (const finding of findings) {
    if (finding.number === null) continue
    reported += 1
    if (finding.outcome === "kept") {
      keptFix[finding.finalTier ?? finding.tier] += 1
      keptFaults += 1
    } else if (finding.outcome === "seed") {
      keptSeed[finding.finalTier ?? finding.tier] += 1
      keptFaults += 1
    } else if (finding.outcome === "dropped") {
      dropped[finding.tier] += 1
    } else {
      throw new Error(
        `Finished file-audit round left finding ${finding.number} without a settled outcome`,
      )
    }
  }
  return { reported, keptFix, keptSeed, dropped, keptFaults }
}

/**
 * Count each auditor's results from one finished file-audit round's entries.
 * Single-auditor rounds omit `comparison`; multi-auditor rounds compute alone,
 * shared, missed and plan-answer disagreements (whether merged or settled from
 * a sole non-empty report or all-empty reports).
 */
export function countFileAuditAuditors(
  roundEntries: readonly FileAuditRoundEntry[],
): readonly FileAuditAuditorCounts[] {
  if (roundEntries.length === 0) {
    throw new Error("Finished file-audit round has no round-data entries")
  }
  const roundNumber = roundEntries[0].round
  if (roundEntries.some((entry) => entry.round !== roundNumber)) {
    throw new Error(
      `Expected entries from one file-audit round (${roundNumber})`,
    )
  }

  const reportEntries: FileAuditRoundData[] = []
  let mergeEntry: FileAuditMergeRoundData | undefined
  for (const entry of roundEntries) {
    if ("entryKind" in entry) {
      if (mergeEntry !== undefined) {
        throw new Error(
          `File-audit round ${roundNumber} has more than one merge entry`,
        )
      }
      mergeEntry = entry
    } else {
      reportEntries.push(entry)
    }
  }

  if (reportEntries.length === 0) {
    throw new Error(`File-audit round ${roundNumber} has no report entries`)
  }
  reportEntries.sort(
    (left, right) => (left.auditorIndex ?? 1) - (right.auditorIndex ?? 1),
  )

  if (reportEntries.length === 1) {
    if (mergeEntry !== undefined) {
      throw new Error(
        `Single-auditor file-audit round ${roundNumber} cannot have a merge entry`,
      )
    }
    const [sole] = reportEntries
    const counts = countSettledReportFindings(sole.findings)
    return [
      fileAuditAuditorCountsSchema.parse({
        assistant: sole.auditor.assistant,
        model: sole.auditor.model,
        effort: sole.auditor.effort,
        reported: counts.reported,
        keptFix: counts.keptFix,
        keptSeed: counts.keptSeed,
        dropped: counts.dropped,
        milliseconds: auditMilliseconds(sole),
      }),
    ]
  }

  // Multi-auditor round: every report entry must carry a unique 1-based auditorIndex.
  const seenIndices = new Set<number>()
  for (const entry of reportEntries) {
    if (entry.auditorIndex === undefined) {
      throw new Error(
        `Multi-auditor file-audit round ${roundNumber} report entry lacks auditorIndex`,
      )
    }
    if (seenIndices.has(entry.auditorIndex)) {
      throw new Error(
        `Duplicate auditorIndex ${entry.auditorIndex} in file-audit round ${roundNumber}`,
      )
    }
    seenIndices.add(entry.auditorIndex)
  }

  // No merge ran: either all reports were empty (sound) or exactly one report held findings.
  if (mergeEntry === undefined) {
    const nonEmpty = reportEntries.filter((entry) =>
      entry.findings.some((finding) => finding.number !== null),
    )
    if (nonEmpty.length > 1) {
      throw new Error(
        `Multi-auditor file-audit round ${roundNumber} has ${nonEmpty.length} non-empty reports without a merge entry`,
      )
    }
    if (nonEmpty.length === 0) {
      return reportEntries.map((entry) =>
        fileAuditAuditorCountsSchema.parse({
          assistant: entry.auditor.assistant,
          model: entry.auditor.model,
          effort: entry.auditor.effort,
          reported: 0,
          keptFix: emptyTierCounts(),
          keptSeed: emptyTierCounts(),
          dropped: emptyTierCounts(),
          comparison: {
            alone: 0,
            shared: 0,
            missed: 0,
            planDisagreements: emptyPlanDisagreements(),
          },
          milliseconds: auditMilliseconds(entry),
        }),
      )
    }
    const [sole] = nonEmpty
    const soleCounts = countSettledReportFindings(sole.findings)
    return reportEntries.map((entry) => {
      if (entry === sole) {
        return fileAuditAuditorCountsSchema.parse({
          assistant: entry.auditor.assistant,
          model: entry.auditor.model,
          effort: entry.auditor.effort,
          reported: soleCounts.reported,
          keptFix: soleCounts.keptFix,
          keptSeed: soleCounts.keptSeed,
          dropped: soleCounts.dropped,
          comparison: {
            alone: soleCounts.keptFaults,
            shared: 0,
            missed: 0,
            planDisagreements: emptyPlanDisagreements(),
          },
          milliseconds: auditMilliseconds(entry),
        })
      }
      return fileAuditAuditorCountsSchema.parse({
        assistant: entry.auditor.assistant,
        model: entry.auditor.model,
        effort: entry.auditor.effort,
        reported: 0,
        keptFix: emptyTierCounts(),
        keptSeed: emptyTierCounts(),
        dropped: emptyTierCounts(),
        comparison: {
          alone: 0,
          shared: 0,
          missed: soleCounts.keptFaults,
          planDisagreements: emptyPlanDisagreements(),
        },
        milliseconds: auditMilliseconds(entry),
      })
    })
  }

  // Merged multi-auditor round.
  type MutableAuditorBucket = {
    readonly entry: FileAuditRoundData
    readonly auditorIndex: number
    reported: number
    readonly keptFix: { A: number; B: number; C: number; D: number }
    readonly keptSeed: { A: number; B: number; C: number; D: number }
    readonly dropped: { A: number; B: number; C: number; D: number }
    alone: number
    shared: number
    missed: number
    readonly planDisagreements: {
      planTakenSeed: number
      planTakenFix: number
      noPlanTakenFix: number
      noPlanTakenSeed: number
    }
  }

  const buckets = new Map<number, MutableAuditorBucket>()
  const reportFindingsByKey = new Map<string, RoundFinding>()

  for (const entry of reportEntries) {
    const auditorIndex = entry.auditorIndex as number
    let reported = 0
    for (const finding of entry.findings) {
      if (finding.number === null) continue
      reported += 1
      const key = `${auditorIndex}:${finding.number}`
      if (reportFindingsByKey.has(key)) {
        throw new Error(
          `Duplicate finding number ${finding.number} for auditor ${auditorIndex} in round ${roundNumber}`,
        )
      }
      reportFindingsByKey.set(key, finding)
    }
    buckets.set(auditorIndex, {
      entry,
      auditorIndex,
      reported,
      keptFix: mutableTierCounts(),
      keptSeed: mutableTierCounts(),
      dropped: mutableTierCounts(),
      alone: 0,
      shared: 0,
      missed: 0,
      planDisagreements: mutablePlanDisagreements(),
    })
  }

  const mergedByNumber = new Map<number, RoundFinding>()
  for (const finding of mergeEntry.findings) {
    if (finding.number === null) continue
    mergedByNumber.set(finding.number, finding)
  }

  const seenSourceKeys = new Set<string>()
  for (const group of mergeEntry.groups) {
    const settled = mergedByNumber.get(group.number)
    if (
      settled === undefined ||
      settled.outcome === null ||
      settled.outcome === "unmatched"
    ) {
      throw new Error(
        `Merged entry ${group.number} in round ${roundNumber} lacks a settled outcome`,
      )
    }
    const settledTier = settled.finalTier ?? settled.tier

    const answersByAuditor = new Map<number, Set<boolean>>()
    for (const source of group.sources) {
      const key = `${source.auditor}:${source.finding}`
      if (seenSourceKeys.has(key)) {
        throw new Error(
          `Report finding ${key} appears in more than one merged group in round ${roundNumber}`,
        )
      }
      const original = reportFindingsByKey.get(key)
      const bucket = buckets.get(source.auditor)
      if (original === undefined || bucket === undefined) {
        throw new Error(
          `Merged entry ${group.number} names unknown report finding ${key} in round ${roundNumber}`,
        )
      }
      seenSourceKeys.add(key)

      if (settled.outcome === "kept") {
        bucket.keptFix[settledTier] += 1
      } else if (settled.outcome === "seed") {
        bucket.keptSeed[settledTier] += 1
      } else {
        bucket.dropped[original.tier] += 1
      }

      const answers = answersByAuditor.get(source.auditor) ?? new Set<boolean>()
      answers.add(original.seed !== undefined)
      answersByAuditor.set(source.auditor, answers)
    }

    if (settled.outcome === "kept" || settled.outcome === "seed") {
      const presentCount = answersByAuditor.size
      for (const bucket of buckets.values()) {
        if (answersByAuditor.has(bucket.auditorIndex)) {
          if (presentCount === 1) bucket.alone += 1
          else bucket.shared += 1
        } else {
          bucket.missed += 1
        }
      }

      for (const [auditorIndex, answers] of answersByAuditor) {
        const bucket = buckets.get(auditorIndex) as MutableAuditorBucket
        for (const needsPlan of answers) {
          const otherDisagreed = [...answersByAuditor.entries()].some(
            ([otherIndex, otherAnswers]) =>
              otherIndex !== auditorIndex && otherAnswers.has(!needsPlan),
          )
          if (!otherDisagreed) continue
          if (needsPlan) {
            if (settled.outcome === "seed")
              bucket.planDisagreements.planTakenSeed += 1
            else bucket.planDisagreements.planTakenFix += 1
          } else if (settled.outcome === "kept") {
            bucket.planDisagreements.noPlanTakenFix += 1
          } else {
            bucket.planDisagreements.noPlanTakenSeed += 1
          }
        }
      }
    }
  }

  if (seenSourceKeys.size !== reportFindingsByKey.size) {
    throw new Error(
      `Merged groups in round ${roundNumber} left report finding(s) unaccounted for`,
    )
  }

  return reportEntries.map((entry) => {
    const bucket = buckets.get(
      entry.auditorIndex as number,
    ) as MutableAuditorBucket
    return fileAuditAuditorCountsSchema.parse({
      assistant: entry.auditor.assistant,
      model: entry.auditor.model,
      effort: entry.auditor.effort,
      reported: bucket.reported,
      keptFix: bucket.keptFix,
      keptSeed: bucket.keptSeed,
      dropped: bucket.dropped,
      comparison: {
        alone: bucket.alone,
        shared: bucket.shared,
        missed: bucket.missed,
        planDisagreements: bucket.planDisagreements,
      },
      milliseconds: auditMilliseconds(entry),
    })
  })
}

/** Totals summed across all recorded file audits for one auditor row. */
export type FileAuditAuditorAggregate = {
  readonly auditor: string
  readonly audits: number
  readonly comparedAudits: number
  readonly reported: number
  readonly keptFix: FileAuditTierCounts
  readonly keptSeed: FileAuditTierCounts
  readonly dropped: FileAuditTierCounts
  readonly alone: number
  readonly shared: number
  readonly missed: number
  readonly planDisagreements: FileAuditPlanDisagreements
  readonly milliseconds: number
}

/** Lincoln-Petersen capture-recapture estimate over all 2-auditor records for one pair. */
export type TwoAuditorMissedEstimate = {
  readonly first: string
  readonly second: string
  readonly sharedFiles: number
  readonly keptFirst: number
  readonly keptSecond: number
  readonly shared: number
  readonly found: number
  readonly estimatedTotal: number
  readonly estimatedMissedByBoth: number
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/** Any file-audit record shape carrying per-auditor counts. */
export type FileAuditRecordWithAuditors = {
  readonly auditors: readonly FileAuditAuditorCounts[]
}

/** Add up per-auditor counts across all file-audit records, one row per auditor. */
export function aggregateFileAuditAuditors(
  records: Readonly<Record<string, FileAuditRecordWithAuditors>>,
): readonly FileAuditAuditorAggregate[] {
  type MutableAggregate = {
    readonly auditor: string
    audits: number
    comparedAudits: number
    reported: number
    readonly keptFix: { A: number; B: number; C: number; D: number }
    readonly keptSeed: { A: number; B: number; C: number; D: number }
    readonly dropped: { A: number; B: number; C: number; D: number }
    alone: number
    shared: number
    missed: number
    readonly planDisagreements: {
      planTakenSeed: number
      planTakenFix: number
      noPlanTakenFix: number
      noPlanTakenSeed: number
    }
    milliseconds: number
  }

  const byAuditor = new Map<string, MutableAggregate>()
  const rowFor = (label: string): MutableAggregate => {
    let row = byAuditor.get(label)
    if (row === undefined) {
      row = {
        auditor: label,
        audits: 0,
        comparedAudits: 0,
        reported: 0,
        keptFix: mutableTierCounts(),
        keptSeed: mutableTierCounts(),
        dropped: mutableTierCounts(),
        alone: 0,
        shared: 0,
        missed: 0,
        planDisagreements: mutablePlanDisagreements(),
        milliseconds: 0,
      }
      byAuditor.set(label, row)
    }
    return row
  }

  const addTiers = (
    target: { A: number; B: number; C: number; D: number },
    source: FileAuditTierCounts,
  ): void => {
    target.A += source.A
    target.B += source.B
    target.C += source.C
    target.D += source.D
  }

  for (const record of Object.values(records)) {
    for (const entry of record.auditors) {
      const row = rowFor(auditorIdentityLabel(entry))
      row.audits += 1
      row.reported += entry.reported
      addTiers(row.keptFix, entry.keptFix)
      addTiers(row.keptSeed, entry.keptSeed)
      addTiers(row.dropped, entry.dropped)
      row.milliseconds += entry.milliseconds
      if (entry.comparison !== undefined) {
        row.comparedAudits += 1
        row.alone += entry.comparison.alone
        row.shared += entry.comparison.shared
        row.missed += entry.comparison.missed
        row.planDisagreements.planTakenSeed +=
          entry.comparison.planDisagreements.planTakenSeed
        row.planDisagreements.planTakenFix +=
          entry.comparison.planDisagreements.planTakenFix
        row.planDisagreements.noPlanTakenFix +=
          entry.comparison.planDisagreements.noPlanTakenFix
        row.planDisagreements.noPlanTakenSeed +=
          entry.comparison.planDisagreements.noPlanTakenSeed
      }
    }
  }

  return [...byAuditor.values()].sort((left, right) =>
    compareStrings(left.auditor, right.auditor),
  )
}

/**
 * Compute the two-auditor capture-recapture estimate over every pair of
 * distinct auditors that audited files side by side in two-auditor rounds and
 * found at least one kept fault together.
 */
export function estimateTwoAuditorMissed(
  records: Readonly<Record<string, FileAuditRecordWithAuditors>>,
): readonly TwoAuditorMissedEstimate[] {
  type PairTotals = {
    readonly first: string
    readonly second: string
    sharedFiles: number
    keptFirst: number
    keptSecond: number
    shared: number
  }
  const byPair = new Map<string, PairTotals>()

  for (const record of Object.values(records)) {
    if (record.auditors.length !== 2) continue
    const [rawFirst, rawSecond] = record.auditors
    if (
      rawFirst.comparison === undefined ||
      rawSecond.comparison === undefined
    ) {
      continue
    }
    const labelA = auditorIdentityLabel(rawFirst)
    const labelB = auditorIdentityLabel(rawSecond)
    if (labelA === labelB) continue

    const [firstLabel, firstEntry, secondLabel, secondEntry] =
      labelA < labelB
        ? [labelA, rawFirst, labelB, rawSecond]
        : [labelB, rawSecond, labelA, rawFirst]
    const key = `${firstLabel}\0${secondLabel}`
    let pair = byPair.get(key)
    if (pair === undefined) {
      pair = {
        first: firstLabel,
        second: secondLabel,
        sharedFiles: 0,
        keptFirst: 0,
        keptSecond: 0,
        shared: 0,
      }
      byPair.set(key, pair)
    }
    const firstComp = firstEntry.comparison as FileAuditAuditorComparison
    const secondComp = secondEntry.comparison as FileAuditAuditorComparison
    pair.sharedFiles += 1
    pair.keptFirst += firstComp.alone + firstComp.shared
    pair.keptSecond += secondComp.alone + secondComp.shared
    pair.shared += firstComp.shared
  }

  return [...byPair.values()]
    .filter((pair) => pair.shared >= 1)
    .sort(
      (left, right) =>
        compareStrings(left.first, right.first) ||
        compareStrings(left.second, right.second),
    )
    .map((pair) => {
      const found = pair.keptFirst + pair.keptSecond - pair.shared
      const estimatedTotal = (pair.keptFirst * pair.keptSecond) / pair.shared
      const estimatedMissedByBoth = Math.max(0, estimatedTotal - found)
      return {
        first: pair.first,
        second: pair.second,
        sharedFiles: pair.sharedFiles,
        keptFirst: pair.keptFirst,
        keptSecond: pair.keptSecond,
        shared: pair.shared,
        found,
        estimatedTotal,
        estimatedMissedByBoth,
      }
    })
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")
}

function formatTiers(counts: FileAuditTierCounts): string {
  return `${counts.A}/${counts.B}/${counts.C}/${counts.D}`
}

function formatPlanDisagreements(
  disagreements: FileAuditPlanDisagreements,
): string {
  return `${disagreements.planTakenSeed}/${disagreements.planTakenFix}/${disagreements.noPlanTakenFix}/${disagreements.noPlanTakenSeed}`
}

/**
 * Render the `## Per auditor` table and any two-auditor missed-faults estimate
 * appended to `file-audit print`, with no ranking or recommendation.
 */
export function formatFileAuditAuditorSection(
  records: Readonly<Record<string, FileAuditRecordWithAuditors>>,
): readonly string[] {
  const rows = aggregateFileAuditAuditors(records)
  if (rows.length === 0) return []

  const lines: string[] = [
    "",
    "## Per auditor",
    "",
    "| Auditor | Audits | Compared | Reported | Fixed (A/B/C/D) | Seeds (A/B/C/D) | Dropped (A/B/C/D) | Alone | Shared | Missed | Plan diff (P->S/P->F/N->F/N->S) | Minutes (total / avg) |",
    "| --- | ---: | ---: | ---: | --- | --- | --- | ---: | ---: | ---: | --- | --- |",
  ]

  for (const row of rows) {
    const compared = row.comparedAudits > 0
    const aloneText = compared ? String(row.alone) : "—"
    const sharedText = compared ? String(row.shared) : "—"
    const missedText = compared ? String(row.missed) : "—"
    const planDiffText = compared
      ? formatPlanDisagreements(row.planDisagreements)
      : "—"
    const totalMinutes = (row.milliseconds / 60_000).toFixed(1)
    const avgMinutes = (row.milliseconds / (row.audits * 60_000)).toFixed(1)
    lines.push(
      `| ${escapeCell(row.auditor)} | ${row.audits} | ${row.comparedAudits} | ${row.reported} | ${formatTiers(row.keptFix)} | ${formatTiers(row.keptSeed)} | ${formatTiers(row.dropped)} | ${aloneText} | ${sharedText} | ${missedText} | ${planDiffText} | ${totalMinutes} / ${avgMinutes} |`,
    )
  }

  lines.push(
    "",
    "Plan diff: plan->seed / plan->fix / no-plan->fix / no-plan->seed (auditor's answer -> outcome taken by the user).",
  )

  const estimates = estimateTwoAuditorMissed(records)
  if (estimates.length > 0) {
    lines.push("")
    for (const estimate of estimates) {
      const filesText = `${estimate.sharedFiles} shared ${estimate.sharedFiles === 1 ? "file" : "files"}`
      lines.push(
        `Estimated faults missed by both (${estimate.first} and ${estimate.second}, ${filesText}): ${estimate.estimatedMissedByBoth.toFixed(1)} (${estimate.estimatedTotal.toFixed(1)} estimated total vs ${estimate.found} found: ${estimate.keptFirst} by ${estimate.first}, ${estimate.keptSecond} by ${estimate.second}, ${estimate.shared} by both). Assumes independent misses; a floor if both models share misses.`,
      )
    }
  }

  return lines
}
