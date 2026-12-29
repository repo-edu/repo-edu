import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { reviewDisposition } from "./file-audit-merge.js"
import {
  type FileAuditRecords,
  findStoredSeed,
  readFileAuditRecords,
  type StoredFileAuditSeed,
} from "./file-audit-records.js"
import {
  fileAuditFolder,
  fileAuditLabel,
  fileAuditRoot,
} from "./file-target.js"
import {
  findingLabelSchema,
  harmSchema,
  raritySchema,
} from "./finding-tokens.js"
import {
  type FileAuditRoundData,
  type MergedGroup,
  watchDocumentNameSchema,
} from "./round-data.js"
import { readFileAuditRoundData } from "./round-data-files.js"
import {
  capabilityTag,
  type RoundFinding,
  repoRelativeFilePathSchema,
} from "./round-data-findings.js"
import { phaseFilename } from "./round-paths.js"
import { assistants } from "./selection.js"
import { coderSchema } from "./settings.js"

const fullCommit = z.string().regex(/^[0-9a-f]{40}$/i)
const copyFolderName = z.string().regex(/^[A-Za-z0-9._-]+$/)
const oneLine = z.string().regex(/^\S[^\r\n]*$/)
const optionalOneLine = z.string().regex(/^[^\r\n]*$/)
const nonEmptyText = z.string().regex(/\S/)
const tier = z.enum(["A", "B", "C", "D"])

/** Added source and test lines measured from a try's start commit. */
export const seedTryLineCountsSchema = z.strictObject({
  source: z.number().int().nonnegative(),
  test: z.number().int().nonnegative(),
})
export type SeedTryLineCounts = z.infer<typeof seedTryLineCountsSchema>

/** Count of kept findings per implementation severity tier. */
export const seedTryTierCountsSchema = z.strictObject({
  A: z.number().int().nonnegative(),
  B: z.number().int().nonnegative(),
  C: z.number().int().nonnegative(),
  D: z.number().int().nonnegative(),
})
export type SeedTryTierCounts = z.infer<typeof seedTryTierCountsSchema>

/** Kept findings for one finished commit-series round in a try chain. */
export const seedTryRoundCountsSchema = z.strictObject({
  round: z.number().int().positive(),
  kept: seedTryTierCountsSchema,
})
export type SeedTryRoundCounts = z.infer<typeof seedTryRoundCountsSchema>

/** How the report session verified a statement about behaviour. */
export const evidenceBasisValues = ["read", "ran", "inferred"] as const
export const evidenceBasisSchema = z.enum(evidenceBasisValues)
export type EvidenceBasis = z.infer<typeof evidenceBasisSchema>

/** Resolution state of one shared part of the seed's fault in a build. */
export const partStateValues = ["fixed", "partly-fixed", "open"] as const
export const partStateSchema = z.enum(partStateValues)
export type PartState = z.infer<typeof partStateSchema>

/** Whether a kept tier A or B finding was left open from the seed or introduced by the build. */
export const findingOriginValues = ["left-open", "introduced"] as const
export const findingOriginSchema = z.enum(findingOriginValues)
export type FindingOrigin = z.infer<typeof findingOriginSchema>

/** The five fixed kinds the report session assigns to added or changed test cases. */
export const testCaseKindValues = [
  "behaviour",
  "guard",
  "literal",
  "fixture-update",
  "weak",
] as const
export const testCaseKindSchema = z.enum(testCaseKindValues)
export type TestCaseKind = z.infer<typeof testCaseKindSchema>

export const seedTrySeedStepsSchema = z.strictObject({
  wrongResultGone: z.boolean(),
  basis: evidenceBasisSchema,
  trace: nonEmptyText,
})
export type SeedTrySeedSteps = z.infer<typeof seedTrySeedStepsSchema>

export const storedSeriousFindingSchema = z.strictObject({
  id: oneLine,
  round: z.number().int().positive(),
  number: z.number().int().positive().nullable(),
  tier: z.enum(["A", "B"]),
  title: oneLine,
  origin: findingOriginSchema,
  basis: evidenceBasisSchema,
  explanation: oneLine,
})
export type StoredSeriousFinding = z.infer<typeof storedSeriousFindingSchema>

export const seedTryProductChoiceSchema = z.strictObject({
  choice: oneLine,
  basis: evidenceBasisSchema,
  location: oneLine,
})
export type SeedTryProductChoice = z.infer<typeof seedTryProductChoiceSchema>

export const seedTryBeyondScopeSchema = z.strictObject({
  change: oneLine,
  basis: evidenceBasisSchema,
  location: oneLine,
})
export type SeedTryBeyondScope = z.infer<typeof seedTryBeyondScopeSchema>

export const seedTryTestCaseSchema = z.strictObject({
  file: repoRelativeFilePathSchema,
  name: oneLine,
  kind: testCaseKindSchema,
  basis: evidenceBasisSchema,
  note: optionalOneLine,
})
export type SeedTryTestCase = z.infer<typeof seedTryTestCaseSchema>

export const seedTryChainReportSchema = z.strictObject({
  seedSteps: seedTrySeedStepsSchema,
  seriousFindings: z.array(storedSeriousFindingSchema),
  productChoices: z.array(seedTryProductChoiceSchema),
  beyondScope: z.array(seedTryBeyondScopeSchema),
  testCases: z.array(seedTryTestCaseSchema),
  untestedFixedParts: z.array(z.number().int().positive()),
})
export type SeedTryChainReport = z.infer<typeof seedTryChainReportSchema>

export const storedSeedTryPartStateSchema = z.strictObject({
  build: z.number().int().positive(),
  afterBuild: partStateSchema,
  atEnd: partStateSchema,
  basis: evidenceBasisSchema,
  note: optionalOneLine,
})
export type StoredSeedTryPartState = z.infer<
  typeof storedSeedTryPartStateSchema
>

export const storedSeedTryReportPartSchema = z.strictObject({
  description: oneLine,
  states: z.array(storedSeedTryPartStateSchema).min(1),
})
export type StoredSeedTryReportPart = z.infer<
  typeof storedSeedTryReportPartSchema
>

export const seedTryReportMetaSchema = z.strictObject({
  /** Filename of the rendered Markdown try report beside `try.json`. */
  file: oneLine,
  assistant: z.enum(assistants),
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  tag: capabilityTag,
  milliseconds: z.number().int().nonnegative(),
  parts: z.array(storedSeedTryReportPartSchema).min(1),
})
export type SeedTryReportMeta = z.infer<typeof seedTryReportMetaSchema>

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
    tier,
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
    status: z.enum([
      "in-progress",
      "built",
      "failed",
      "interrupted",
      "awaiting-ruling",
    ]),
    commit: fullCommit.nullable(),
    /** Added source and test lines between `startCommit` and `commit`. */
    lines: seedTryLineCountsSchema.nullable(),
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
    if (build.status === "built" && build.lines === null)
      context.addIssue({
        code: "custom",
        message: "A finished build must record its added line counts",
        path: ["lines"],
      })
    if (build.status !== "built" && build.lines !== null)
      context.addIssue({
        code: "custom",
        message: "Only a built chain carries build line counts",
        path: ["lines"],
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
      "red-watch",
    ]),
    /** Commit series label (`commit-<sha6>`) once the build landed. */
    label: z.string().min(1).nullable(),
    /** How a finished chain ended: Rule 2 stop (`complete`) or round cap (`limit`). */
    ending: z.enum(["complete", "limit"]).nullable(),
    /** Landed Repo Edu fix commits (`C1`) in order, excluding empty clean records (`C2`). */
    commits: z.array(fullCommit),
    /** Finished rounds recorded in `<label>-rounds.json`. */
    rounds: z.number().int().nonnegative(),
    /** Kept findings per tier for each finished round in round order. */
    findingsByRound: z.array(seedTryRoundCountsSchema),
    /** Added source and test lines between `startCommit` and the chain's latest commit. */
    lines: seedTryLineCountsSchema.nullable(),
    /** Total assistant milliseconds recorded across this chain's rounds. */
    milliseconds: z.number().int().nonnegative(),
    /** Failure reason when `status === "failed"`, or ending reason when finished. */
    reason: z.string().min(1).nullable(),
    /** Watch document filename inside the try folder when paused on `status === "red-watch"`. */
    watchFile: watchDocumentNameSchema.optional(),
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
    if (series.status === "red-watch" && series.watchFile === undefined)
      context.addIssue({
        code: "custom",
        message: "A red-watch chain series must record its watch document",
        path: ["watchFile"],
      })
    if (series.status !== "red-watch" && series.watchFile !== undefined)
      context.addIssue({
        code: "custom",
        message: "Only a red-watch chain series carries a watch document",
        path: ["watchFile"],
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
    if (series.status === "pending" && series.lines !== null)
      context.addIssue({
        code: "custom",
        message: "A pending chain series has no chain line counts yet",
        path: ["lines"],
      })
    if (series.status !== "pending" && series.lines === null)
      context.addIssue({
        code: "custom",
        message: "A started chain series must record its added line counts",
        path: ["lines"],
      })
  })

export type SeedTrySeries = z.infer<typeof seedTrySeriesSchema>

export const seedTryChainSchema = z.strictObject({
  /** One-based position in `fileAudit.seedTry.coders`, keeping duplicate coders distinct. */
  index: z.number().int().positive(),
  coder: coderSchema,
  release: z.string().min(1),
  tag: capabilityTag,
  /** Sibling worktree folder name beside `repo-edu`. */
  copy: copyFolderName,
  build: seedTryBuildSchema,
  series: seedTrySeriesSchema,
  report: seedTryChainReportSchema.nullable(),
  /** Landed main-checkout Repo Edu commit SHAs in order when the user kept this chain. */
  keptCommits: z.array(fullCommit).min(1).nullable(),
})

export type SeedTryChain = z.infer<typeof seedTryChainSchema>

export const seedTryRecordSchema = z
  .strictObject({
    started: z.string().min(1),
    status: z.enum(["in-progress", "stopped", "finished", "passed"]),
    startCommit: fullCommit,
    seed: seedTrySeedSchema,
    chains: z.array(seedTryChainSchema).min(1),
    report: seedTryReportMetaSchema.nullable(),
  })
  .superRefine((record, context) => {
    const chainIndices = new Set(record.chains.map((chain) => chain.index))
    if (record.report === null) {
      if (record.chains.some((chain) => chain.report !== null))
        context.addIssue({
          code: "custom",
          message: "Per-chain report results require the try's report metadata",
          path: ["report"],
        })
    } else {
      if (record.chains.some((chain) => chain.report === null))
        context.addIssue({
          code: "custom",
          message:
            "A try with report metadata requires report results on every chain",
          path: ["chains"],
        })
      const partCount = record.report.parts.length
      record.report.parts.forEach((part, partIndex) => {
        const seen = new Set<number>()
        for (const state of part.states) {
          if (!chainIndices.has(state.build) || seen.has(state.build))
            context.addIssue({
              code: "custom",
              message: `Part ${partIndex + 1} has an invalid or duplicate build index ${state.build}`,
              path: ["report", "parts", partIndex, "states"],
            })
          seen.add(state.build)
        }
        if (seen.size !== chainIndices.size)
          context.addIssue({
            code: "custom",
            message: `Part ${partIndex + 1} must record a state for every build in the try`,
            path: ["report", "parts", partIndex, "states"],
          })
      })
      record.chains.forEach((chain, chainIndex) => {
        for (const untested of chain.report?.untestedFixedParts ?? []) {
          if (untested > partCount)
            context.addIssue({
              code: "custom",
              message: `Untested fixed part ${untested} exceeds the ${partCount} recorded parts`,
              path: ["chains", chainIndex, "report", "untestedFixedParts"],
            })
        }
      })
    }
    if (
      (record.status === "finished" || record.status === "passed") &&
      (record.report === null ||
        record.chains.some(
          (chain) =>
            chain.build.status !== "built" ||
            chain.series.status !== "finished" ||
            chain.report === null,
        ))
    )
      context.addIssue({
        code: "custom",
        message:
          "A finished try requires every build to have landed, every chain to have finished and the try report to be recorded",
        path: ["status"],
      })
    const keptChains = record.chains.filter(
      (chain) => chain.keptCommits !== null,
    )
    if (record.status === "passed" && keptChains.length > 0)
      context.addIssue({
        code: "custom",
        message: "A passed try cannot also have a kept chain",
        path: ["status"],
      })
    if (keptChains.length > 1)
      context.addIssue({
        code: "custom",
        message: "At most one chain of a try may record kept commits",
        path: ["chains"],
      })
    record.chains.forEach((chain, chainIndex) => {
      if (chain.keptCommits === null) return
      if (chain.build.status !== "built") {
        context.addIssue({
          code: "custom",
          message: "Only a chain with a landed build may record kept commits",
          path: ["chains", chainIndex, "keptCommits"],
        })
        return
      }
      const expectedCount = 1 + chain.series.commits.length
      if (chain.keptCommits.length !== expectedCount)
        context.addIssue({
          code: "custom",
          message: `Kept commit count (${chain.keptCommits.length}) must match the chain's build plus fix commits (${expectedCount})`,
          path: ["chains", chainIndex, "keptCommits"],
        })
    })
  })

export type SeedTryRecord = z.infer<typeof seedTryRecordSchema>

/** The evidence folder inside `plan-evidence/file-audits/` holding per-seed try folders. */
export function seedTriesRoot(evidenceRoot: string): string {
  return join(fileAuditRoot(evidenceRoot), "tries")
}

/** One seed try's evidence folder, outside `active/` and `commits/`. */
export function seedTryFolder(
  evidenceRoot: string,
  seedName: string,
  number: number,
): string {
  return join(seedTriesRoot(evidenceRoot), seedName, `try-${number}`)
}

/** One seed try's checked record file inside its try folder. */
function seedTryRecordPath(tryFolder: string): string {
  return join(tryFolder, "try.json")
}

/** Filename of the rendered Markdown try report written beside `try.json`. */
export const seedTryReportFilename = "report.md"

/** Path of the rendered Markdown try report inside a try folder. */
export function seedTryReportPath(tryFolder: string): string {
  return join(tryFolder, seedTryReportFilename)
}

/** Path of the report session's run log inside a try folder. */
export function seedTryReportLogPath(tryFolder: string): string {
  return join(tryFolder, "report.log")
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

/** The chain whose commits were kept in Repo Edu, or null if none was kept. */
export function keptChainOf(record: SeedTryRecord): SeedTryChain | null {
  return record.chains.find((chain) => chain.keptCommits !== null) ?? null
}

/** Whether `file-audit build <seed>` should continue an existing try rather than start fresh. */
export function isContinuingSeedTry(record: SeedTryRecord | null): boolean {
  return (
    record !== null &&
    (record.status === "in-progress" || record.status === "stopped") &&
    keptChainOf(record) === null
  )
}

async function subfolders(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
}

/** A failed first write can leave a numbered folder without a record. */
export async function readSeedTryRecord(
  tryFolder: string,
): Promise<SeedTryRecord | null> {
  let text: string
  try {
    text = await readFile(seedTryRecordPath(tryFolder), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  return seedTryRecordSchema.parse(JSON.parse(text))
}

type StoredSeedTry = {
  readonly number: number
  readonly tryFolder: string
  readonly record: SeedTryRecord
}

/** Only the highest numbered folder with a record counts for this seed. */
export async function readCurrentSeedTry(
  evidenceRoot: string,
  seedName: string,
): Promise<StoredSeedTry | null> {
  const names = await subfolders(join(seedTriesRoot(evidenceRoot), seedName))
  const numbers = names
    .filter((name) => /^try-[1-9]\d*$/.test(name))
    .map((name) => Number(name.slice("try-".length)))
    .sort((a, b) => b - a)
  for (const number of numbers) {
    const tryFolder = seedTryFolder(evidenceRoot, seedName, number)
    const record = await readSeedTryRecord(tryFolder)
    if (record !== null) return { number, tryFolder, record }
  }
  return null
}

/** Select the folder once so all writes of a build go to the same try. */
export async function readSeedTryForBuild(
  evidenceRoot: string,
  seedName: string,
) {
  const current = await readCurrentSeedTry(evidenceRoot, seedName)
  const existing = current?.record ?? null
  const continuing = isContinuingSeedTry(existing)
  const tryFolder =
    current !== null && continuing
      ? current.tryFolder
      : seedTryFolder(evidenceRoot, seedName, (current?.number ?? 0) + 1)
  return { existing, continuing, tryFolder }
}

async function readCurrentSeedTries(
  evidenceRoot: string,
): Promise<StoredSeedTry[]> {
  const names = await subfolders(seedTriesRoot(evidenceRoot))
  const tries: StoredSeedTry[] = []
  for (const name of names.sort()) {
    const current = await readCurrentSeedTry(evidenceRoot, name)
    if (current !== null) tries.push(current)
  }
  return tries
}

/** Batch selection and reports count each seed once. */
export async function readCurrentSeedTryRecords(
  evidenceRoot: string,
): Promise<ReadonlyMap<string, SeedTryRecord>> {
  const tries = await readCurrentSeedTries(evidenceRoot)
  return new Map(tries.map(({ record }) => [record.seed.name, record]))
}

/** A named file re-read can remove a seed while its completed try still awaits a decision. */
function awaitsSeedDecision(
  record: SeedTryRecord,
  records: FileAuditRecords,
): boolean {
  const { source, name } = record.seed
  return (
    record.status === "finished" &&
    keptChainOf(record) === null &&
    !records[source]?.seeds.some(
      (seed) => seed.name === name && seed.fixedBy !== undefined,
    )
  )
}

export async function readPendingSeedTries(
  evidenceRoot: string,
): Promise<StoredSeedTry[]> {
  const [tries, records] = await Promise.all([
    readCurrentSeedTries(evidenceRoot),
    readFileAuditRecords(evidenceRoot),
  ])
  return tries
    .filter(({ record }) => awaitsSeedDecision(record, records))
    .sort((a, b) => a.record.started.localeCompare(b.record.started))
}

export async function passSeedTry(
  evidenceRoot: string,
  seedName: string,
): Promise<void> {
  const current = await readCurrentSeedTry(evidenceRoot, seedName)
  if (current === null) throw new Error(`No seed try recorded for ${seedName}.`)
  const { record, tryFolder } = current
  if (!awaitsSeedDecision(record, await readFileAuditRecords(evidenceRoot)))
    throw new Error(
      `No completed try of ${seedName} is awaiting a keep decision.`,
    )
  await writeSeedTryRecord(tryFolder, {
    ...record,
    status: "passed",
  })
}

/** Validate and atomically write one seed's try record inside its try folder. */
export async function writeSeedTryRecord(
  tryFolder: string,
  record: SeedTryRecord,
): Promise<void> {
  const validated = seedTryRecordSchema.parse(record)
  const path = seedTryRecordPath(tryFolder)
  await mkdir(tryFolder, { recursive: true })
  writeSequence += 1
  const temporary = `${path}.${process.pid}.${writeSequence}.tmp`
  await writeFile(temporary, `${JSON.stringify(validated, null, 2)}\n`, "utf8")
  await rename(temporary, path)
}

type FenceState = {
  readonly marker: "`" | "~"
  readonly length: number
}

function nextFenceState(
  line: string,
  fence: FenceState | null,
): FenceState | null {
  if (fence === null) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (match === null) return null
    const marker = match[1][0] as "`" | "~"
    if (marker === "`" && match[2].includes("`")) return null
    return { marker, length: match[1].length }
  }
  const close = new RegExp(`^ {0,3}${fence.marker}{${fence.length},}[ \\t]*$`)
  return close.test(line) ? null : fence
}

const tokenLinePattern = /^(?:\[[^\s[\]]+\])(?:\s+\[[^\s[\]]+\])*$/

/**
 * Strip the report's old plan answer, complexity token and proposed correction
 * or old seed block outside fenced code blocks so the seed brief carries only
 * the stored seed header, finding heading, rating tokens and fault evidence.
 */
function stripSeedBriefFields(section: string): string {
  const lines = section.split(/\r?\n/)
  if (lines.length === 0) return ""
  const kept: string[] = [lines[0]]
  let stage: "tokens" | "plan" | "body" = "tokens"
  let bodyStarted = false
  let fence: FenceState | null = null

  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmed = line.trim()
    if (stage === "tokens") {
      if (trimmed === "") continue
      if (tokenLinePattern.test(trimmed)) {
        const cleaned = trimmed
          .split(/\s+/)
          .filter((token) => !token.startsWith("[complexity:"))
          .join(" ")
        if (cleaned.length > 0) kept.push("", cleaned)
        stage = "plan"
        continue
      }
      stage = "plan"
    }
    if (stage === "plan") {
      if (trimmed === "") continue
      if (trimmed.startsWith("Needs a plan:")) {
        stage = "body"
        continue
      }
      stage = "body"
    }
    if (!bodyStarted) {
      if (trimmed === "") continue
      bodyStarted = true
      kept.push("")
    }
    const updatedFence = nextFenceState(line, fence)
    if (
      fence === null &&
      updatedFence === null &&
      (trimmed === "#### Correction" || trimmed === "#### Seed")
    ) {
      break
    }
    fence = updatedFence
    kept.push(line)
  }

  return kept.join("\n").trim()
}

function mergedSeedSourceCandidates(
  group: MergedGroup,
  reportsByAuditor: ReadonlyMap<number, FileAuditRoundData>,
  seedName: string,
): readonly {
  readonly report: FileAuditRoundData
  readonly finding: number
}[] {
  const seen = new Set<string>()
  const sources = [...group.sources, group.chosen].filter((source) => {
    const key = `${source.auditor}:${source.finding}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  return sources
    .flatMap((source, order) => {
      const report = reportsByAuditor.get(source.auditor)
      if (report === undefined) return []
      const stored: RoundFinding | undefined = report.findings.find(
        (candidate) => candidate.number === source.finding,
      )
      const hasSeed = stored?.seed !== undefined
      const dropped =
        stored !== undefined && reviewDisposition(stored) === "dropped"
      const matchesName = stored?.seed?.name === seedName
      const isChosen =
        source.auditor === group.chosen.auditor &&
        source.finding === group.chosen.finding
      const rank =
        hasSeed && !dropped
          ? matchesName
            ? isChosen
              ? 0
              : 1
            : isChosen
              ? 2
              : 3
          : isChosen
            ? 4
            : 5
      return [{ report, finding: source.finding, rank, order }]
    })
    .toSorted(
      (left, right) => left.rank - right.rank || left.order - right.order,
    )
    .map(({ report, finding }) => ({ report, finding }))
}

/**
 * Extract one finding section (`### <number>. ...`) from a file-audit report,
 * ignoring headings inside fenced code blocks.
 */
export function extractFindingSection(
  markdown: string,
  findingNumber: number,
): string | null {
  const lines = markdown.split(/\r?\n/)
  const targetPrefix = `### ${findingNumber}. `
  let fence: FenceState | null = null
  let start = -1
  let end = lines.length

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const updatedFence = nextFenceState(line, fence)
    if (fence !== null || updatedFence !== null) {
      fence = updatedFence
      continue
    }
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
    .filter((round) => round.status === "finished")
    .toSorted((left, right) => right.round - left.round)
  const folder = fileAuditFolder(evidenceRoot, source)
  for (const round of finished) {
    const nameStart = `${fileAuditLabel(source)}-${String(round.round).padStart(2, "0")}`
    if (round.merge.kind === "finished") {
      const mergeEntry = round.merge.entry
      const finding = mergeEntry.findings.find(
        (candidate) =>
          candidate.outcome === "seed" &&
          candidate.seed?.name === seedName &&
          candidate.number !== null,
      )
      if (finding === undefined || finding.number === null) continue
      const group = mergeEntry.groups.find(
        (candidate) => candidate.number === finding.number,
      )
      if (group !== undefined) {
        const reportsByAuditor = new Map<number, FileAuditRoundData>()
        for (const lane of round.lanes) {
          if (lane.auditorIndex !== undefined) {
            reportsByAuditor.set(lane.auditorIndex, lane)
          }
        }
        for (const candidate of mergedSeedSourceCandidates(
          group,
          reportsByAuditor,
          seedName,
        )) {
          const reportPath = join(
            folder,
            `${phaseFilename(nameStart, "audit", candidate.report.tag, candidate.report.auditorIndex)}.md`,
          )
          try {
            const report = await readFile(reportPath, "utf8")
            const section = extractFindingSection(report, candidate.finding)
            if (section !== null) return stripSeedBriefFields(section)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
          }
        }
      }
      const mergePath = join(
        folder,
        `${phaseFilename(nameStart, "merge", mergeEntry.tag)}.md`,
      )
      try {
        const report = await readFile(mergePath, "utf8")
        const section = extractFindingSection(report, finding.number)
        if (section !== null) return stripSeedBriefFields(section)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      }
      continue
    }
    if (round.merge.kind === "failed") continue
    for (const lane of round.lanes) {
      const finding = lane.findings.find(
        (candidate) =>
          candidate.outcome === "seed" &&
          candidate.seed?.name === seedName &&
          candidate.number !== null,
      )
      if (finding === undefined || finding.number === null) continue
      const reportPath = join(
        folder,
        `${phaseFilename(nameStart, "audit", lane.tag, lane.auditorIndex)}.md`,
      )
      let report: string
      try {
        report = await readFile(reportPath, "utf8")
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
        throw error
      }
      const section = extractFindingSection(report, finding.number)
      if (section !== null) return stripSeedBriefFields(section)
    }
  }
  return null
}

/**
 * Look up one stored seed by name across `plan-evidence/file-audits/records.json`
 * and build the self-contained seed brief from its record and file-audit report.
 * The try keeps the seed as the audit gave it, so a `file-audit fixed` mark
 * stays out of the snapshot and a fixed seed can still be tried.
 */
export async function lookupSeedForTry(
  evidenceRoot: string,
  seedName: string,
): Promise<SeedTrySeed> {
  const {
    source,
    seed: { fixedBy: _fixedBy, ...seed },
  } = findStoredSeed(
    await readFileAuditRecords(evidenceRoot),
    evidenceRoot,
    seedName,
  )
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
