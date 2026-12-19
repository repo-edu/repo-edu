import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import {
  countFileAuditAuditors,
  type FileAuditAuditorComparison,
  type FileAuditAuditorCounts,
  type FileAuditPlanDisagreements,
  type FileAuditTierCounts,
  fileAuditAuditorComparisonSchema,
  fileAuditAuditorCountsSchema,
  fileAuditPlanDisagreementsSchema,
  fileAuditTierCountsSchema,
  latestFileAuditRound,
  sumPlanDisagreements,
  sumTierCounts,
} from "./file-audit-auditors.js"
import { fileAuditRecordsPath } from "./file-target.js"
import {
  findingLabelSchema,
  harmSchema,
  raritySchema,
} from "./finding-tokens.js"
import { type LandedCommit, stoppedEarly } from "./round-data.js"
import type { StoredFileAuditRound } from "./round-data-files.js"
import {
  type KnownFileAuditSeed,
  knownFileAuditSeedSchema,
  type RoundFinding,
  repoRelativeFilePathSchema,
} from "./round-data-findings.js"

export {
  countFileAuditAuditors,
  type FileAuditAuditorComparison,
  type FileAuditAuditorCounts,
  type FileAuditPlanDisagreements,
  type FileAuditTierCounts,
  fileAuditAuditorComparisonSchema,
  fileAuditAuditorCountsSchema,
  fileAuditPlanDisagreementsSchema,
  fileAuditTierCountsSchema,
  type KnownFileAuditSeed,
  knownFileAuditSeedSchema,
  latestFileAuditRound,
}

/** Results kept per read source file in `plan-evidence/file-audits/records.json`. */
export const recordedFileAuditResults = ["sound", "findings"] as const

export type RecordedFileAuditResult = (typeof recordedFileAuditResults)[number]

const fullCommit = z.string().regex(/^[0-9a-f]{40}$/i)
const lines = z.int().nonnegative()
const fixedFindings = z.int().nonnegative()

/**
 * One seed stored in a file-audit record: Decision 7's three fields plus the
 * tier and rarity that `file-audit print` shows (and harm beside non-ordinary
 * rarity). `fixedBy` holds the Repo Edu commits that `file-audit fixed` named
 * as the seed's fix.
 */
export const storedFileAuditSeedSchema = z
  .strictObject({
    name: findingLabelSchema,
    scope: z.string().regex(/^\S[^\r\n]*$/),
    files: z.array(repoRelativeFilePathSchema).min(1),
    tier: z.enum(["A", "B", "C", "D"]),
    rarity: raritySchema,
    harm: harmSchema.optional(),
    fixedBy: z.array(fullCommit).min(1).optional(),
  })
  .superRefine((seed, context) => {
    if ((seed.harm === undefined) !== (seed.rarity === "ordinary"))
      context.addIssue({
        code: "custom",
        message: "A harm level stands exactly on a rarity other than ordinary",
        path: ["harm"],
      })
  })

export type StoredFileAuditSeed = z.infer<typeof storedFileAuditSeedSchema>

export const fileAuditRecordSchema = z
  .strictObject({
    result: z.enum(recordedFileAuditResults),
    head: fullCommit,
    lines,
    fixedFindings,
    commits: z.array(fullCommit),
    seeds: z.array(storedFileAuditSeedSchema),
    auditors: z.array(fileAuditAuditorCountsSchema).min(1),
  })
  .superRefine((record, context) => {
    const keptAny = record.fixedFindings > 0 || record.seeds.length > 0
    if (record.result === "sound" && (keptAny || record.commits.length > 0))
      context.addIssue({
        code: "custom",
        message:
          "A sound file-audit record has no fixed findings, commits or seeds",
        path: ["result"],
      })
    if (record.result === "findings" && !keptAny)
      context.addIssue({
        code: "custom",
        message:
          "A findings file-audit record needs at least one fixed finding or seed",
        path: ["result"],
      })
    if (record.commits.length > 0 && record.fixedFindings === 0)
      context.addIssue({
        code: "custom",
        message: "Landed fix commits require at least one fixed finding",
        path: ["commits"],
      })
    if (record.auditors.length === 1) {
      if (record.auditors[0].comparison !== undefined) {
        context.addIssue({
          code: "custom",
          message:
            "A single-auditor file-audit record omits cross-auditor comparison counts",
          path: ["auditors", 0, "comparison"],
        })
      }
    } else {
      let expectedKeptFaults: number | null = null
      record.auditors.forEach((auditor, index) => {
        if (auditor.comparison === undefined) {
          context.addIssue({
            code: "custom",
            message:
              "A multi-auditor file-audit record requires cross-auditor comparison counts for every auditor",
            path: ["auditors", index, "comparison"],
          })
          return
        }
        const totalFaults =
          auditor.comparison.alone +
          auditor.comparison.shared +
          auditor.comparison.missed
        if (expectedKeptFaults === null) expectedKeptFaults = totalFaults
        else if (totalFaults !== expectedKeptFaults) {
          context.addIssue({
            code: "custom",
            message: `Every auditor on a file must account for the same kept fault total (${expectedKeptFaults}, got ${totalFaults})`,
            path: ["auditors", index, "comparison"],
          })
        }
      })
      if (record.auditors.length === 2) {
        const first = record.auditors[0].comparison
        const second = record.auditors[1].comparison
        if (
          first !== undefined &&
          second !== undefined &&
          (first.shared !== second.shared ||
            first.alone !== second.missed ||
            second.alone !== first.missed)
        ) {
          context.addIssue({
            code: "custom",
            message:
              "Two auditors on one file must agree on shared faults and each other's missed faults",
            path: ["auditors"],
          })
        }
      }
    }
    if (record.result === "sound") {
      record.auditors.forEach((auditor, index) => {
        const hasKept =
          sumTierCounts(auditor.keptFix) > 0 ||
          sumTierCounts(auditor.keptSeed) > 0
        const hasComparisonKept =
          auditor.comparison !== undefined &&
          (auditor.comparison.alone > 0 ||
            auditor.comparison.shared > 0 ||
            auditor.comparison.missed > 0 ||
            sumPlanDisagreements(auditor.comparison.planDisagreements) > 0)
        if (hasKept || hasComparisonKept) {
          context.addIssue({
            code: "custom",
            message:
              "A sound file-audit record cannot record kept fixes, kept seeds or kept-fault comparisons for an auditor",
            path: ["auditors", index],
          })
        }
      })
    }
  })

export const fileAuditRecordsSchema = z.record(
  repoRelativeFilePathSchema,
  fileAuditRecordSchema,
)

export type FileAuditRecord = z.infer<typeof fileAuditRecordSchema>
export type FileAuditRecords = Record<string, FileAuditRecord>

/** Read the shared file-audit record file, or an empty object before the first record is written. */
export async function readFileAuditRecords(
  evidenceRoot: string,
): Promise<FileAuditRecords> {
  let text: string
  try {
    text = await readFile(fileAuditRecordsPath(evidenceRoot), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw error
  }
  return fileAuditRecordsSchema.parse(JSON.parse(text))
}

/**
 * Replace the record for one source path in `plan-evidence/file-audits/records.json`,
 * preserving other paths, sorting keys by path and publishing by rename.
 */
export async function writeFileAuditRecord(
  evidenceRoot: string,
  source: string,
  record: FileAuditRecord,
): Promise<void> {
  const validated = fileAuditRecordsSchema.parse({ [source]: record })
  const path = fileAuditRecordsPath(evidenceRoot)
  const existing = await readFileAuditRecords(evidenceRoot)
  const merged: FileAuditRecords = { ...existing, ...validated }
  const sorted = Object.fromEntries(
    Object.entries(merged).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  )
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(sorted, null, 2)}\n`, "utf8")
  await rename(temporary, path)
}

export type StoredSeedMatch = {
  readonly source: string
  readonly seed: StoredFileAuditSeed
}

/**
 * Find the one stored seed a command names. A name no record holds, or one
 * stored under several sources, is refused, because a seed command acts on
 * exactly one seed.
 */
export function findStoredSeed(
  records: FileAuditRecords,
  evidenceRoot: string,
  seedName: string,
): StoredSeedMatch {
  const matches: StoredSeedMatch[] = []
  const sources = Object.keys(records).sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  )
  for (const source of sources) {
    for (const seed of records[source].seeds) {
      if (seed.name === seedName) matches.push({ source, seed })
    }
  }
  if (matches.length === 0)
    throw new Error(
      `No stored seed named ${seedName} in ${fileAuditRecordsPath(evidenceRoot)}.`,
    )
  if (matches.length > 1)
    throw new Error(
      `Multiple stored seeds are named ${seedName}: ${matches.map((match) => match.source).join(", ")}.`,
    )
  return matches[0]
}

/**
 * Store the commits that fixed one stored seed, replacing any earlier list so a
 * rerun corrects a wrong mark. Returns the seed's source and the replaced list.
 */
export async function markStoredSeedFixed(
  evidenceRoot: string,
  seedName: string,
  commits: readonly string[],
): Promise<{ readonly source: string; readonly replaced: readonly string[] }> {
  const records = await readFileAuditRecords(evidenceRoot)
  const { source, seed } = findStoredSeed(records, evidenceRoot, seedName)
  const record = records[source]
  await writeFileAuditRecord(evidenceRoot, source, {
    ...record,
    seeds: record.seeds.map((stored) =>
      stored === seed ? { ...stored, fixedBy: [...commits] } : stored,
    ),
  })
  return { source, replaced: seed.fixedBy ?? [] }
}

/**
 * Whether a source file's newest file-audit round stopped early (failed,
 * interrupted or awaiting ruling) and waits to continue before unstarted due
 * files.
 */
export function hasStoppedFileAudit(
  rounds: readonly StoredFileAuditRound[],
): boolean {
  const latest = latestFileAuditRound(rounds)
  return latest !== undefined && stoppedEarly(latest)
}

/** Extract every seed kept by one finished file-audit round, in finding order. */
export function fileAuditRoundSeeds(
  findings: readonly RoundFinding[],
): readonly StoredFileAuditSeed[] {
  const seeds: StoredFileAuditSeed[] = []
  for (const finding of findings) {
    if (finding.outcome !== "seed" || finding.seed === undefined) continue
    const tier = finding.finalTier ?? finding.tier
    const rarity = finding.finalRarity ?? finding.rarity ?? "ordinary"
    const harm =
      rarity === "ordinary"
        ? undefined
        : (finding.harm ??
          (() => {
            throw new Error(
              `Stored seed ${finding.seed.name} with rarity ${rarity} lacks a harm rating`,
            )
          })())
    seeds.push(
      storedFileAuditSeedSchema.parse({
        name: finding.seed.name,
        scope: finding.seed.scope,
        files: [...new Set(finding.seed.files)],
        tier,
        rarity,
        ...(harm === undefined ? {} : { harm }),
      }),
    )
  }
  return seeds
}

/** Build the checked final record for one source file from its finished round. */
export function buildFileAuditRecord(input: {
  readonly head: string
  readonly lines: number
  readonly commits: readonly LandedCommit[]
  readonly findings: readonly RoundFinding[]
  readonly rounds: readonly StoredFileAuditRound[]
}): FileAuditRecord {
  const commits = [
    ...new Set(
      input.commits
        .filter((commit) => commit.repository === "repo-edu")
        .map((commit) => commit.sha),
    ),
  ]
  let fixedCount = 0
  for (const finding of input.findings) {
    if (finding.outcome === "kept" || finding.outcome === "unmatched")
      fixedCount += 1
  }
  const seeds = fileAuditRoundSeeds(input.findings)
  const latest = latestFileAuditRound(input.rounds)
  if (latest === undefined) {
    throw new Error("Finished file-audit round has no round-data entries")
  }
  const auditors = countFileAuditAuditors(latest)
  return fileAuditRecordSchema.parse({
    result: fixedCount > 0 || seeds.length > 0 ? "findings" : "sound",
    head: input.head,
    lines: input.lines,
    fixedFindings: fixedCount,
    commits,
    seeds: [...seeds],
    auditors: [...auditors],
  })
}

/**
 * Look up the stored seeds handed to a file round's audit and vet: every seed
 * in another file's record whose `files` field names `source`. `source`'s own
 * previous record is excluded so a named re-read starts fresh.
 */
export function lookupKnownSeeds(
  records: FileAuditRecords,
  source: string,
): readonly KnownFileAuditSeed[] {
  const seeds: KnownFileAuditSeed[] = []
  const recordedSources = Object.keys(records).sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  )
  for (const recordedSource of recordedSources) {
    if (recordedSource === source) continue
    for (const seed of records[recordedSource].seeds) {
      if (!seed.files.includes(source)) continue
      seeds.push({
        source: recordedSource,
        name: seed.name,
        scope: seed.scope,
        files: [...seed.files],
      })
    }
  }
  return seeds
}

/** Read `records.json` and return every stored seed handed to `source`'s file round. */
export async function readKnownSeeds(
  evidenceRoot: string,
  source: string,
): Promise<readonly KnownFileAuditSeed[]> {
  return lookupKnownSeeds(await readFileAuditRecords(evidenceRoot), source)
}
