import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { fileAuditRecordsPath } from "./file-target.js"
import {
  findingLabelSchema,
  harmSchema,
  raritySchema,
} from "./finding-tokens.js"
import type { FileAuditRoundData } from "./round-data.js"
import {
  type KnownFileAuditSeed,
  knownFileAuditSeedSchema,
  repoRelativeFilePathSchema,
} from "./round-data-findings.js"

export { type KnownFileAuditSeed, knownFileAuditSeedSchema }

/** Results kept per read source file in `plan-evidence/file-audits/records.json`. */
export const recordedFileAuditResults = ["sound", "findings"] as const

export type RecordedFileAuditResult = (typeof recordedFileAuditResults)[number]

const fullCommit = z.string().regex(/^[0-9a-f]{40}$/i)
const lines = z.int().nonnegative()
const fixedFindings = z.int().nonnegative()

/**
 * One seed stored in a file-audit record: Decision 7's three fields plus the
 * tier and rarity that `file-audit print` shows (and harm beside non-ordinary
 * rarity).
 */
export const storedFileAuditSeedSchema = z
  .strictObject({
    name: findingLabelSchema,
    scope: z.string().regex(/^\S[^\r\n]*$/),
    files: z.array(repoRelativeFilePathSchema).min(1),
    tier: z.enum(["A", "B", "C", "D"]),
    rarity: raritySchema,
    harm: harmSchema.optional(),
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

/**
 * Whether a stored file-audit round ended its chain: it finished with a `stop`
 * series answer or reached the automatic-round limit.
 */
export function roundEndedChain(entry: FileAuditRoundData): boolean {
  return (
    entry.status === "finished" &&
    (entry.judge?.answer === "stop" || entry.chainEnded === true)
  )
}

/**
 * Resolve the active chain from a source file's retained file-audit rounds.
 * When no rounds exist or the newest round ended its chain, a fresh chain
 * starts at the next round number with no carried rounds; otherwise the
 * newest chain is still in flight under its `chainStart`.
 */
export function activeFileAuditChain(rounds: readonly FileAuditRoundData[]): {
  readonly chainStart: number
  readonly rounds: readonly FileAuditRoundData[]
  readonly continuing: boolean
} {
  if (rounds.length === 0)
    return { chainStart: 1, rounds: [], continuing: false }
  const ordered = rounds.toSorted((left, right) => left.round - right.round)
  const latest = ordered.at(-1) as FileAuditRoundData
  if (roundEndedChain(latest))
    return {
      chainStart: latest.round + 1,
      rounds: [],
      continuing: false,
    }
  const chainStart = latest.chainStart ?? 1
  return {
    chainStart,
    rounds: ordered.filter((entry) => (entry.chainStart ?? 1) === chainStart),
    continuing: true,
  }
}

/** Extract every seed kept by finished rounds of a file-audit chain, in round order. */
export function fileAuditChainSeeds(
  rounds: readonly FileAuditRoundData[],
): readonly StoredFileAuditSeed[] {
  const ordered = rounds
    .filter((entry) => entry.status === "finished")
    .toSorted((left, right) => left.round - right.round)
  const seeds: StoredFileAuditSeed[] = []
  for (const entry of ordered) {
    for (const finding of entry.findings) {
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
  }
  return seeds
}

/** Build the checked final record for one source file from its finished chain rounds. */
export function buildFileAuditRecord(input: {
  readonly head: string
  readonly lines: number
  readonly rounds: readonly FileAuditRoundData[]
}): FileAuditRecord {
  const finished = input.rounds
    .filter((entry) => entry.status === "finished")
    .toSorted((left, right) => left.round - right.round)
  const commits = [
    ...new Set(
      finished.flatMap((entry) =>
        entry.commits
          .filter((commit) => commit.repository === "repo-edu")
          .map((commit) => commit.sha),
      ),
    ),
  ]
  let fixedCount = 0
  for (const entry of finished) {
    for (const finding of entry.findings) {
      if (finding.outcome === "kept" || finding.outcome === "unmatched")
        fixedCount += 1
    }
  }
  const seeds = fileAuditChainSeeds(finished)
  return fileAuditRecordSchema.parse({
    result: fixedCount > 0 || seeds.length > 0 ? "findings" : "sound",
    head: input.head,
    lines: input.lines,
    fixedFindings: fixedCount,
    commits,
    seeds: [...seeds],
  })
}

/**
 * Look up the stored seeds handed to a file round's audit and vet:
 * - Every seed in another file's record whose `files` field names `source`.
 *   `source`'s own previous record is excluded so a named re-read starts fresh.
 * - Every seed kept by earlier finished rounds of `source`'s current chain, so
 *   a later read inside the same chain does not report the redesign again.
 */
export function lookupKnownSeeds(
  records: FileAuditRecords,
  source: string,
  chainRounds: readonly FileAuditRoundData[] = [],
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
  for (const seed of fileAuditChainSeeds(chainRounds)) {
    seeds.push({
      source,
      name: seed.name,
      scope: seed.scope,
      files: [...seed.files],
    })
  }
  return seeds
}

/** Read `records.json` and return every stored seed handed to `source`'s next file round. */
export async function readKnownSeeds(
  evidenceRoot: string,
  source: string,
  chainRounds: readonly FileAuditRoundData[] = [],
): Promise<readonly KnownFileAuditSeed[]> {
  return lookupKnownSeeds(
    await readFileAuditRecords(evidenceRoot),
    source,
    chainRounds,
  )
}
