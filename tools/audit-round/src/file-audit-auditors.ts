import { z } from "zod"
import type { FileAuditRoundData } from "./round-data.js"
import type { StoredFileAuditRound, StoredRound } from "./round-data-files.js"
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

/** Select the newest grouped round in `<file-label>-rounds.json`, or undefined when none exist. */
export function latestFileAuditRound(
  rounds: readonly StoredFileAuditRound[],
): StoredFileAuditRound | undefined {
  let latest: StoredFileAuditRound | undefined
  for (const round of rounds) {
    if (latest === undefined || round.round > latest.round) latest = round
  }
  return latest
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
} {
  const keptFix = mutableTierCounts()
  const keptSeed = mutableTierCounts()
  const dropped = mutableTierCounts()
  let reported = 0
  for (const finding of findings) {
    if (finding.number === null) continue
    reported += 1
    if (finding.outcome === "kept") {
      keptFix[finding.finalTier ?? finding.tier] += 1
    } else if (finding.outcome === "seed") {
      keptSeed[finding.finalTier ?? finding.tier] += 1
    } else if (finding.outcome === "dropped") {
      dropped[finding.tier] += 1
    } else {
      throw new Error(
        `Finished file-audit round left finding ${finding.number} without a settled outcome`,
      )
    }
  }
  return { reported, keptFix, keptSeed, dropped }
}

/** Paired catches and misses for one lane of a multi-auditor round. */
export type ParallelLaneComparison = {
  readonly auditorIndex: number
  readonly alone: number
  readonly shared: number
  readonly missed: number
}

/** One auditor's paired catch counts inside a single multi-auditor round. */
export type PairedRoundAuditorEntry = {
  readonly auditor: string
  readonly alone: number
  readonly shared: number
}

/** Lincoln-Petersen capture-recapture estimate over 2-auditor paired rounds for one pair. */
export type PairedMissedEstimate = {
  readonly first: string
  readonly second: string
  readonly sharedUnits: number
  readonly keptFirst: number
  readonly keptSecond: number
  readonly shared: number
  readonly found: number
  readonly estimatedTotal: number
  readonly estimatedMissedByBoth: number
}

type ResolvedMergedSource = {
  readonly auditorIndex: number
  readonly finding: RoundFinding
}

type ResolvedMergedGroup = {
  readonly settled: RoundFinding
  readonly sources: readonly ResolvedMergedSource[]
}

function resolveMergedGroups(
  round: Pick<StoredRound, "round" | "lanes"> & {
    readonly merge: Extract<StoredRound["merge"], { readonly kind: "finished" }>
  },
): readonly ResolvedMergedGroup[] {
  const roundNumber = round.round
  const reportFindingsByKey = new Map<string, RoundFinding>()
  for (const entry of round.lanes) {
    const auditorIndex = entry.auditorIndex ?? 1
    for (const finding of entry.findings) {
      if (finding.number === null) continue
      const key = `${auditorIndex}:${finding.number}`
      if (reportFindingsByKey.has(key)) {
        throw new Error(
          `Duplicate finding number ${finding.number} for auditor ${auditorIndex} in round ${roundNumber}`,
        )
      }
      reportFindingsByKey.set(key, finding)
    }
  }

  const mergedByNumber = new Map<number, RoundFinding>()
  for (const finding of round.merge.entry.findings) {
    if (finding.number === null) continue
    mergedByNumber.set(finding.number, finding)
  }

  const seenSourceKeys = new Set<string>()
  const resolved: ResolvedMergedGroup[] = []
  for (const group of round.merge.entry.groups) {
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
    const sources: ResolvedMergedSource[] = []
    for (const source of group.sources) {
      const key = `${source.auditor}:${source.finding}`
      if (seenSourceKeys.has(key)) {
        throw new Error(
          `Report finding ${key} appears in more than one merged group in round ${roundNumber}`,
        )
      }
      const original = reportFindingsByKey.get(key)
      if (original === undefined) {
        throw new Error(
          `Merged entry ${group.number} names unknown report finding ${key} in round ${roundNumber}`,
        )
      }
      seenSourceKeys.add(key)
      sources.push({ auditorIndex: source.auditor, finding: original })
    }
    resolved.push({ settled, sources })
  }

  if (seenSourceKeys.size !== reportFindingsByKey.size) {
    throw new Error(
      `Merged groups in round ${roundNumber} left report finding(s) unaccounted for`,
    )
  }

  return resolved
}

function countMergedComparison(
  activeLanes: readonly StoredRound["lanes"][number][],
  resolvedGroups: readonly ResolvedMergedGroup[],
  isKeptFault: (finding: RoundFinding) => boolean,
): readonly ParallelLaneComparison[] {
  const buckets = new Map<
    number,
    {
      readonly auditorIndex: number
      alone: number
      shared: number
      missed: number
    }
  >()
  for (const entry of activeLanes) {
    const auditorIndex = entry.auditorIndex ?? 1
    buckets.set(auditorIndex, {
      auditorIndex,
      alone: 0,
      shared: 0,
      missed: 0,
    })
  }

  for (const { settled, sources } of resolvedGroups) {
    if (!isKeptFault(settled)) continue
    const presentActive = new Set<number>()
    for (const source of sources) {
      if (buckets.has(source.auditorIndex))
        presentActive.add(source.auditorIndex)
    }
    if (presentActive.size === 0) continue
    for (const bucket of buckets.values()) {
      if (presentActive.has(bucket.auditorIndex)) {
        if (presentActive.size === 1) bucket.alone += 1
        else bucket.shared += 1
      } else {
        bucket.missed += 1
      }
    }
  }

  return activeLanes.map((entry) => {
    const auditorIndex = entry.auditorIndex ?? 1
    const bucket = buckets.get(auditorIndex)
    if (bucket === undefined) {
      throw new Error(`Missing comparison bucket for auditor ${auditorIndex}`)
    }
    return bucket
  })
}

function isFileAuditKeptFault(finding: RoundFinding): boolean {
  return finding.outcome === "kept" || finding.outcome === "seed"
}

/**
 * Count `alone`, `shared` and `missed` kept faults for each included lane of
 * one finished multi-auditor grouped round (file, planning or implementation).
 * Returns an empty list when fewer than two lanes are included. Throws on a
 * failed merge, multiple non-empty reports without a merge or inconsistent
 * merge groups.
 */
export function countParallelRoundComparison(
  round: Pick<StoredRound, "round" | "lanes" | "merge">,
  options: {
    readonly isKeptFault: (finding: RoundFinding) => boolean
    readonly includedAuditorIndices?: ReadonlySet<number>
  },
): readonly ParallelLaneComparison[] {
  const roundNumber = round.round
  if (round.merge.kind === "failed") {
    throw new Error(`Finished round ${roundNumber} has a failed merge entry`)
  }
  const activeLanes =
    options.includedAuditorIndices === undefined
      ? round.lanes
      : round.lanes.filter((lane) =>
          options.includedAuditorIndices?.has(lane.auditorIndex ?? 1),
        )
  if (activeLanes.length < 2) return []

  if (round.merge.kind === "none") {
    const nonEmpty = round.lanes.filter((entry) =>
      entry.findings.some((finding) => finding.number !== null),
    )
    if (nonEmpty.length > 1) {
      throw new Error(
        `Multi-auditor round ${roundNumber} has ${nonEmpty.length} non-empty reports without a merge entry`,
      )
    }
    if (nonEmpty.length === 0) {
      return activeLanes.map((entry) => ({
        auditorIndex: entry.auditorIndex ?? 1,
        alone: 0,
        shared: 0,
        missed: 0,
      }))
    }
    const [sole] = nonEmpty
    const soleIndex = sole.auditorIndex ?? 1
    const soleIncluded = activeLanes.some(
      (entry) => (entry.auditorIndex ?? 1) === soleIndex,
    )
    if (!soleIncluded) {
      return activeLanes.map((entry) => ({
        auditorIndex: entry.auditorIndex ?? 1,
        alone: 0,
        shared: 0,
        missed: 0,
      }))
    }
    let keptFaults = 0
    for (const finding of sole.findings) {
      if (finding.number === null) continue
      if (finding.outcome === null) {
        throw new Error(
          `Finished round ${roundNumber} left finding ${finding.number} without a settled outcome`,
        )
      }
      if (options.isKeptFault(finding)) keptFaults += 1
    }
    return activeLanes.map((entry) => {
      const auditorIndex = entry.auditorIndex ?? 1
      return auditorIndex === soleIndex
        ? { auditorIndex, alone: keptFaults, shared: 0, missed: 0 }
        : { auditorIndex, alone: 0, shared: 0, missed: keptFaults }
    })
  }

  // Merged multi-auditor round (`round.merge.kind === "finished"`).
  const resolvedGroups = resolveMergedGroups({
    round: round.round,
    lanes: round.lanes,
    merge: round.merge,
  })
  return countMergedComparison(activeLanes, resolvedGroups, options.isKeptFault)
}

/**
 * Count each auditor's results from one finished grouped file-audit round.
 * Single-auditor rounds omit `comparison`; multi-auditor rounds compute alone,
 * shared, missed and plan-answer disagreements (whether merged or settled from
 * a sole non-empty report or all-empty reports).
 */
export function countFileAuditAuditors(
  round: StoredFileAuditRound,
): readonly FileAuditAuditorCounts[] {
  const roundNumber = round.round
  if (round.merge.kind === "failed") {
    throw new Error(
      `Finished file-audit round ${roundNumber} has a failed merge entry`,
    )
  }

  const reportEntries = round.lanes

  if (reportEntries.length === 1) {
    if (round.merge.kind !== "none") {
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

  // No merge ran: either all reports were empty (sound) or exactly one report held findings.
  if (round.merge.kind === "none") {
    const comparisonByIndex = new Map(
      countParallelRoundComparison(round, {
        isKeptFault: isFileAuditKeptFault,
      }).map((entry) => [entry.auditorIndex, entry]),
    )
    const nonEmpty = reportEntries.filter((entry) =>
      entry.findings.some((finding) => finding.number !== null),
    )
    const sole = nonEmpty[0]
    const soleCounts =
      sole === undefined ? null : countSettledReportFindings(sole.findings)
    return reportEntries.map((entry) => {
      const auditorIndex = entry.auditorIndex ?? 1
      const comp = comparisonByIndex.get(auditorIndex)
      if (comp === undefined) {
        throw new Error(`Missing comparison counts for auditor ${auditorIndex}`)
      }
      if (entry === sole && soleCounts !== null) {
        return fileAuditAuditorCountsSchema.parse({
          assistant: entry.auditor.assistant,
          model: entry.auditor.model,
          effort: entry.auditor.effort,
          reported: soleCounts.reported,
          keptFix: soleCounts.keptFix,
          keptSeed: soleCounts.keptSeed,
          dropped: soleCounts.dropped,
          comparison: {
            alone: comp.alone,
            shared: comp.shared,
            missed: comp.missed,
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
          alone: comp.alone,
          shared: comp.shared,
          missed: comp.missed,
          planDisagreements: emptyPlanDisagreements(),
        },
        milliseconds: auditMilliseconds(entry),
      })
    })
  }

  // Merged multi-auditor round (`round.merge.kind === "finished"`).
  const resolvedGroups = resolveMergedGroups({
    round: round.round,
    lanes: round.lanes,
    merge: round.merge,
  })
  const comparisonByIndex = new Map(
    countMergedComparison(
      reportEntries,
      resolvedGroups,
      isFileAuditKeptFault,
    ).map((entry) => [entry.auditorIndex, entry]),
  )

  type MutableAuditorBucket = {
    readonly entry: FileAuditRoundData
    readonly auditorIndex: number
    reported: number
    readonly keptFix: { A: number; B: number; C: number; D: number }
    readonly keptSeed: { A: number; B: number; C: number; D: number }
    readonly dropped: { A: number; B: number; C: number; D: number }
    readonly planDisagreements: {
      planTakenSeed: number
      planTakenFix: number
      noPlanTakenFix: number
      noPlanTakenSeed: number
    }
  }

  const buckets = new Map<number, MutableAuditorBucket>()
  for (const entry of reportEntries) {
    const auditorIndex = entry.auditorIndex ?? 1
    buckets.set(auditorIndex, {
      entry,
      auditorIndex,
      reported: 0,
      keptFix: mutableTierCounts(),
      keptSeed: mutableTierCounts(),
      dropped: mutableTierCounts(),
      planDisagreements: mutablePlanDisagreements(),
    })
  }

  const requireBucket = (auditorIndex: number): MutableAuditorBucket => {
    const bucket = buckets.get(auditorIndex)
    if (bucket === undefined) {
      throw new Error(`Missing auditor bucket for auditor ${auditorIndex}`)
    }
    return bucket
  }

  for (const { settled, sources } of resolvedGroups) {
    const settledTier = settled.finalTier ?? settled.tier
    const answersByAuditor = new Map<number, Set<boolean>>()

    for (const { auditorIndex, finding: original } of sources) {
      const bucket = requireBucket(auditorIndex)
      bucket.reported += 1

      if (settled.outcome === "kept") {
        bucket.keptFix[settledTier] += 1
      } else if (settled.outcome === "seed") {
        bucket.keptSeed[settledTier] += 1
      } else {
        bucket.dropped[original.tier] += 1
      }

      const answers = answersByAuditor.get(auditorIndex) ?? new Set<boolean>()
      answers.add(original.seed !== undefined)
      answersByAuditor.set(auditorIndex, answers)
    }

    if (isFileAuditKeptFault(settled)) {
      for (const [auditorIndex, answers] of answersByAuditor) {
        const bucket = requireBucket(auditorIndex)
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

  return reportEntries.map((entry) => {
    const auditorIndex = entry.auditorIndex ?? 1
    const bucket = requireBucket(auditorIndex)
    const comp = comparisonByIndex.get(auditorIndex)
    if (comp === undefined) {
      throw new Error(`Missing comparison counts for auditor ${auditorIndex}`)
    }
    return fileAuditAuditorCountsSchema.parse({
      assistant: entry.auditor.assistant,
      model: entry.auditor.model,
      effort: entry.auditor.effort,
      reported: bucket.reported,
      keptFix: bucket.keptFix,
      keptSeed: bucket.keptSeed,
      dropped: bucket.dropped,
      comparison: {
        alone: comp.alone,
        shared: comp.shared,
        missed: comp.missed,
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
 * Compute the two-auditor Lincoln-Petersen capture-recapture estimate over
 * every pair of distinct auditors that read side by side in two-auditor rounds
 * and found at least one kept fault together.
 */
export function estimatePairedMissed(
  rounds: readonly (readonly PairedRoundAuditorEntry[])[],
): readonly PairedMissedEstimate[] {
  type PairTotals = {
    readonly first: string
    readonly second: string
    sharedUnits: number
    keptFirst: number
    keptSecond: number
    shared: number
  }
  const byPair = new Map<string, PairTotals>()

  for (const entries of rounds) {
    if (entries.length !== 2) continue
    const [rawFirst, rawSecond] = entries
    if (rawFirst.auditor === rawSecond.auditor) continue

    const [firstEntry, secondEntry] =
      rawFirst.auditor < rawSecond.auditor
        ? [rawFirst, rawSecond]
        : [rawSecond, rawFirst]
    const key = `${firstEntry.auditor}\0${secondEntry.auditor}`
    let pair = byPair.get(key)
    if (pair === undefined) {
      pair = {
        first: firstEntry.auditor,
        second: secondEntry.auditor,
        sharedUnits: 0,
        keptFirst: 0,
        keptSecond: 0,
        shared: 0,
      }
      byPair.set(key, pair)
    }
    pair.sharedUnits += 1
    pair.keptFirst += firstEntry.alone + firstEntry.shared
    pair.keptSecond += secondEntry.alone + secondEntry.shared
    pair.shared += firstEntry.shared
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
        sharedUnits: pair.sharedUnits,
        keptFirst: pair.keptFirst,
        keptSecond: pair.keptSecond,
        shared: pair.shared,
        found,
        estimatedTotal,
        estimatedMissedByBoth,
      }
    })
}

/** Format one Lincoln-Petersen missed-by-both estimate line. */
export function formatPairedMissedLine(
  estimate: PairedMissedEstimate,
  unitSingular: string,
  unitPlural: string,
): string {
  const unitsText = `${estimate.sharedUnits} shared ${estimate.sharedUnits === 1 ? unitSingular : unitPlural}`
  return `Estimated faults missed by both (${estimate.first} and ${estimate.second}, ${unitsText}): ${estimate.estimatedMissedByBoth.toFixed(1)} (${estimate.estimatedTotal.toFixed(1)} estimated total vs ${estimate.found} found: ${estimate.keptFirst} by ${estimate.first}, ${estimate.keptSecond} by ${estimate.second}, ${estimate.shared} by both). Assumes independent misses; a floor if both models share misses.`
}

/**
 * Compute the two-auditor capture-recapture estimate over every pair of
 * distinct auditors that audited files side by side in two-auditor rounds and
 * found at least one kept fault together.
 */
export function estimateTwoAuditorMissed(
  records: Readonly<Record<string, FileAuditRecordWithAuditors>>,
): readonly TwoAuditorMissedEstimate[] {
  const rounds: PairedRoundAuditorEntry[][] = []
  for (const record of Object.values(records)) {
    if (record.auditors.length !== 2) continue
    if (record.auditors.some((entry) => entry.comparison === undefined))
      continue
    rounds.push(
      record.auditors.map((entry) => ({
        auditor: auditorIdentityLabel(entry),
        alone: (entry.comparison as FileAuditAuditorComparison).alone,
        shared: (entry.comparison as FileAuditAuditorComparison).shared,
      })),
    )
  }
  return estimatePairedMissed(rounds).map(({ sharedUnits, ...rest }) => ({
    ...rest,
    sharedFiles: sharedUnits,
  }))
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
      lines.push(
        formatPairedMissedLine(
          { ...estimate, sharedUnits: estimate.sharedFiles },
          "file",
          "files",
        ),
      )
    }
  }

  return lines
}
