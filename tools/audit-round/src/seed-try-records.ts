import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import {
  readFileAuditRecords,
  type StoredFileAuditSeed,
} from "./file-audit-records.js"
import {
  fileAuditFolder,
  fileAuditLabel,
  fileAuditRecordsPath,
  fileAuditRoot,
} from "./file-target.js"
import {
  findingLabelSchema,
  harmSchema,
  raritySchema,
} from "./finding-tokens.js"
import { readFileAuditRoundData } from "./round-data-files.js"
import {
  capabilityTag,
  repoRelativeFilePathSchema,
} from "./round-data-findings.js"
import { phaseFilename } from "./round-paths.js"
import { coderSchema } from "./settings.js"

const fullCommit = z.string().regex(/^[0-9a-f]{40}$/i)
const copyFolderName = z.string().regex(/^[A-Za-z0-9._-]+$/)

/**
 * The seed snapshot stored in a try record: Decision 7's fields from
 * `records.json`, the source file that recorded it and the self-contained
 * Markdown brief handed to every build coder.
 */
export const seedTrySeedSchema = z
  .strictObject({
    source: repoRelativeFilePathSchema,
    name: findingLabelSchema,
    scope: z.string().regex(/^\S[^\r\n]*$/),
    files: z.array(repoRelativeFilePathSchema).min(1),
    tier: z.enum(["A", "B", "C", "D"]),
    rarity: raritySchema,
    harm: harmSchema.optional(),
    brief: z.string().min(1),
  })
  .superRefine((seed, context) => {
    if ((seed.harm === undefined) !== (seed.rarity === "ordinary"))
      context.addIssue({
        code: "custom",
        message: "A harm level stands exactly on a rarity other than ordinary",
        path: ["harm"],
      })
  })

export type SeedTrySeed = z.infer<typeof seedTrySeedSchema>

export const seedTryBuildSchema = z
  .strictObject({
    status: z.enum(["in-progress", "built", "failed", "awaiting-ruling"]),
    commit: fullCommit.nullable(),
    sessionId: z.string().min(1).nullable(),
    reason: z.string().min(1).nullable(),
    rulingFile: z.string().min(1).nullable(),
    milliseconds: z.number().int().nonnegative(),
  })
  .superRefine((build, context) => {
    if (build.status === "built" && build.commit === null)
      context.addIssue({
        code: "custom",
        message: "A finished build must record its landed commit SHA",
        path: ["commit"],
      })
    if (build.status !== "built" && build.commit !== null)
      context.addIssue({
        code: "custom",
        message: "Only a built chain carries a landed build commit",
        path: ["commit"],
      })
    if (build.status === "failed" && build.reason === null)
      context.addIssue({
        code: "custom",
        message: "A failed build must record its failure reason",
        path: ["reason"],
      })
    if (build.status !== "failed" && build.reason !== null)
      context.addIssue({
        code: "custom",
        message: "Only a failed build carries a failure reason",
        path: ["reason"],
      })
    if (build.status !== "awaiting-ruling" && build.rulingFile !== null)
      context.addIssue({
        code: "custom",
        message: "Only an awaiting-ruling build carries a pending ruling file",
        path: ["rulingFile"],
      })
  })

export type SeedTryBuild = z.infer<typeof seedTryBuildSchema>

export const seedTrySeriesSchema = z
  .strictObject({
    status: z.enum([
      "pending",
      "in-progress",
      "finished",
      "failed",
      "interrupted",
      "awaiting-ruling",
    ]),
    /** Commit series label (`commit-<sha6>`) once the build landed. */
    label: z.string().min(1).nullable(),
    /** How a finished chain ended: Rule 2 stop (`complete`) or round cap (`limit`). */
    ending: z.enum(["complete", "limit"]).nullable(),
    /** Landed Repo Edu fix commits (`C1`) in order, excluding empty clean records (`C2`). */
    commits: z.array(fullCommit),
    /** Finished rounds recorded in `<label>-rounds.json`. */
    rounds: z.number().int().nonnegative(),
    /** Failure reason when `status === "failed"`, or ending reason when finished. */
    reason: z.string().min(1).nullable(),
  })
  .superRefine((series, context) => {
    if (series.status === "finished" && series.ending === null)
      context.addIssue({
        code: "custom",
        message: "A finished chain series must record its ending",
        path: ["ending"],
      })
    if (series.status !== "finished" && series.ending !== null)
      context.addIssue({
        code: "custom",
        message: "Only a finished chain series carries an ending",
        path: ["ending"],
      })
    if (series.status === "failed" && series.reason === null)
      context.addIssue({
        code: "custom",
        message: "A failed chain series must record its failure reason",
        path: ["reason"],
      })
    if (series.status === "pending" && series.label !== null)
      context.addIssue({
        code: "custom",
        message: "A pending chain series has no series label yet",
        path: ["label"],
      })
    if (series.status !== "pending" && series.label === null)
      context.addIssue({
        code: "custom",
        message: "A started chain series must record its series label",
        path: ["label"],
      })
  })

export type SeedTrySeries = z.infer<typeof seedTrySeriesSchema>

export const seedTryChainSchema = z.strictObject({
  /** One-based position in `fileAudit.coders`, keeping duplicate coders distinct. */
  index: z.number().int().positive(),
  coder: coderSchema,
  release: z.string().min(1),
  tag: capabilityTag,
  /** Sibling worktree folder name beside `repo-edu`. */
  copy: copyFolderName,
  build: seedTryBuildSchema,
  series: seedTrySeriesSchema,
})

export type SeedTryChain = z.infer<typeof seedTryChainSchema>

export const seedTryRecordSchema = z
  .strictObject({
    started: z.string().min(1),
    status: z.enum(["in-progress", "stopped", "finished"]),
    startCommit: fullCommit,
    seed: seedTrySeedSchema,
    chains: z.array(seedTryChainSchema).min(1),
  })
  .superRefine((record, context) => {
    if (
      record.status === "finished" &&
      record.chains.some(
        (chain) =>
          chain.build.status !== "built" || chain.series.status !== "finished",
      )
    )
      context.addIssue({
        code: "custom",
        message:
          "A finished try requires every build to have landed and every chain to have finished",
        path: ["status"],
      })
  })

export type SeedTryRecord = z.infer<typeof seedTryRecordSchema>

/** The evidence folder inside `plan-evidence/file-audits/` holding per-seed try folders. */
export function seedTriesRoot(evidenceRoot: string): string {
  return join(fileAuditRoot(evidenceRoot), "tries")
}

/** One seed try's evidence folder, outside `active/` and `commits/`. */
export function seedTryFolder(evidenceRoot: string, seedName: string): string {
  return join(seedTriesRoot(evidenceRoot), seedName)
}

/** One seed try's checked record file inside its try folder. */
export function seedTryRecordPath(
  evidenceRoot: string,
  seedName: string,
): string {
  return join(seedTryFolder(evidenceRoot, seedName), "try.json")
}

/** Tagless base path for one build's log and transcript inside the try folder. */
export function seedTryBuildOutputBase(folder: string, index: number): string {
  return join(folder, `build-${String(index).padStart(2, "0")}`)
}

/** Filename for one build's ruling document inside the try folder. */
export function seedTryBuildRulingFilename(index: number, tag: string): string {
  return `build-${String(index).padStart(2, "0")}-ruling.${tag}.md`
}

/** Sibling worktree folder name beside `repo-edu` for one coder slot in a try. */
export function seedTryCopyName(seedName: string, index: number): string {
  return `repo-edu-try-${seedName}-${index}`
}

/** Absolute path of a try's sibling worktree copy beside `repo-edu`. */
export function seedTryCopyPath(repoEduRoot: string, copyName: string): string {
  return join(dirname(repoEduRoot), copyName)
}

/** Single-token ruling target identifying one waiting build on the ruling socket. */
export function seedTryRulingTarget(seedName: string, index: number): string {
  return `try-${seedName}-${index}`
}

let writeSequence = 0

/** Read one seed's try record, or null before any try has been written. */
export async function readSeedTryRecord(
  evidenceRoot: string,
  seedName: string,
): Promise<SeedTryRecord | null> {
  let text: string
  try {
    text = await readFile(seedTryRecordPath(evidenceRoot, seedName), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  return seedTryRecordSchema.parse(JSON.parse(text))
}

/** Validate and atomically write one seed's try record inside its try folder. */
export async function writeSeedTryRecord(
  evidenceRoot: string,
  seedName: string,
  record: SeedTryRecord,
): Promise<void> {
  const validated = seedTryRecordSchema.parse(record)
  const path = seedTryRecordPath(evidenceRoot, seedName)
  await mkdir(dirname(path), { recursive: true })
  writeSequence += 1
  const temporary = `${path}.${process.pid}.${writeSequence}.tmp`
  await writeFile(temporary, `${JSON.stringify(validated, null, 2)}\n`, "utf8")
  await rename(temporary, path)
}

/**
 * Extract one finding section (`### <number>. ...`) from a file-audit report,
 * ignoring headings inside fenced code blocks.
 */
export function extractFindingSection(
  markdown: string,
  findingNumber: number,
): string | null {
  const lines = markdown.split("\n")
  const targetPrefix = `### ${findingNumber}. `
  let fence: string | null = null
  let start = -1
  let end = lines.length

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const fenceMatch = /^(`{3,}|~{3,})/.exec(line)
    if (fenceMatch !== null) {
      const marker = fenceMatch[1][0]
      if (fence === null) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence !== null) continue
    if (start === -1) {
      if (line.startsWith(targetPrefix)) start = index
      continue
    }
    if (line.startsWith("## ") || line.startsWith("### ")) {
      end = index
      break
    }
  }

  if (start === -1) return null
  return lines.slice(start, end).join("\n").trim()
}

function formatSeedBrief(input: {
  readonly source: string
  readonly seed: StoredFileAuditSeed
  readonly findingMarkdown: string | null
}): string {
  const { source, seed, findingMarkdown } = input
  const rating =
    seed.harm === undefined
      ? `${seed.rarity}`
      : `${seed.rarity} (${seed.harm} harm)`
  const header = [
    `Name: ${seed.name}`,
    `Source: ${source}`,
    `Tier: ${seed.tier}`,
    `Rarity: ${rating}`,
    `Scope: ${seed.scope}`,
    "Files:",
    ...seed.files.map((file) => `- ${file}`),
  ].join("\n")
  return findingMarkdown === null ? header : `${header}\n\n${findingMarkdown}`
}

async function readSeedFindingMarkdown(
  evidenceRoot: string,
  source: string,
  seedName: string,
): Promise<string | null> {
  const rounds = await readFileAuditRoundData(evidenceRoot, source)
  const finished = rounds
    .filter((entry) => entry.status === "finished")
    .toSorted((left, right) => right.round - left.round)
  for (const entry of finished) {
    const finding = entry.findings.find(
      (candidate) =>
        candidate.outcome === "seed" &&
        candidate.seed?.name === seedName &&
        candidate.number !== null,
    )
    if (finding === undefined || finding.number === null) continue
    const nameStart = `${fileAuditLabel(source)}-${String(entry.round).padStart(2, "0")}`
    const reportPath = join(
      fileAuditFolder(evidenceRoot, source),
      `${phaseFilename(nameStart, "audit", entry.tag)}.md`,
    )
    let report: string
    try {
      report = await readFile(reportPath, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw error
    }
    const section = extractFindingSection(report, finding.number)
    if (section !== null) return section
  }
  return null
}

/**
 * Look up one stored seed by name across `plan-evidence/file-audits/records.json`
 * and build the self-contained seed brief from its record and file-audit report.
 */
export async function lookupSeedForTry(
  evidenceRoot: string,
  seedName: string,
): Promise<SeedTrySeed> {
  const records = await readFileAuditRecords(evidenceRoot)
  const matches: {
    readonly source: string
    readonly seed: StoredFileAuditSeed
  }[] = []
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
  const [{ source, seed }] = matches
  const findingMarkdown = await readSeedFindingMarkdown(
    evidenceRoot,
    source,
    seedName,
  )
  return seedTrySeedSchema.parse({
    ...seed,
    source,
    brief: formatSeedBrief({ source, seed, findingMarkdown }),
  })
}
