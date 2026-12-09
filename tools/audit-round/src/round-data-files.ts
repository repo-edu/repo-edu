import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { readdir, readFile, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { RoundDataRoots } from "./context.js"
import { fileAuditFolder, fileAuditLabel } from "./file-target.js"
import {
  type CommitRoundData,
  commitRoundFileSchema,
  type DisprovedFinding,
  disprovedFindingSchema,
  type FileAuditRoundEntry,
  fileAuditRoundEntrySchema,
  fileAuditRoundFileSchema,
  type ImplementationRoundData,
  implementationRoundFileSchema,
  type PlanningRoundData,
  type PlanRoundDataFile,
  planningRoundFileSchema,
  type RoundData,
  type RoundDataFile,
  roundDataSchema,
} from "./round-data.js"
import type { RoundKind } from "./target.js"

const roundDataFilenamePattern = /-(?:plan|impl)-rounds\.json$/

/** A plan whose stem starts with commit- still owns its plan and implementation files. */
function isCommitRoundFile(name: string): boolean {
  return (
    !roundDataFilenamePattern.test(name) &&
    /^commit-.+-rounds\.json$/.test(name)
  )
}

/** File-audit round data sits in its source's folder under its file-audit label. */
function isFileAuditRoundFile(name: string): boolean {
  return (
    !roundDataFilenamePattern.test(name) && /^file-.+-rounds\.json$/.test(name)
  )
}

/**
 * The one file name shared by round-data writers and readers: a plan's
 * planning or implementation file under its stem, or a commit series' or file
 * audit's file under its label.
 */
export function roundDataFilename(
  name: string,
  kind: RoundKind | "series" | "file",
): string {
  return kind === "series" || kind === "file"
    ? `${name}-rounds.json`
    : `${name}-${kind === "planning" ? "plan" : "impl"}-rounds.json`
}
export type PlanRoundData = {
  readonly planning?: readonly PlanningRoundData[]
  readonly implementation?: readonly ImplementationRoundData[]
}
export type RetainedPlanRoundData =
  | {
      readonly file: string
      readonly stem: string
      readonly kind: "planning"
      readonly rounds: readonly PlanningRoundData[]
    }
  | {
      readonly file: string
      readonly stem: string
      readonly kind: "implementation"
      readonly rounds: readonly ImplementationRoundData[]
    }
type RetainedCommitRoundData = {
  readonly file: string
  readonly label: string
  readonly rounds: readonly CommitRoundData[]
}

/** Find retained round data in the round folder and inside closed-plan archives. */
export async function roundDataFiles(roots: RoundDataRoots): Promise<string[]> {
  const active = (await readdir(roots.roundRoot, { withFileTypes: true }))
    .filter(
      (entry) => entry.isFile() && roundDataFilenamePattern.test(entry.name),
    )
    .map((entry) => join(roots.roundRoot, entry.name))
  const archive = join(roots.planRoot, "archive")
  let closed: string[] = []
  try {
    closed = (await readdir(archive, { recursive: true, withFileTypes: true }))
      .filter(
        (entry) => entry.isFile() && roundDataFilenamePattern.test(entry.name),
      )
      .map((entry) => join(entry.parentPath, entry.name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  return [...active, ...closed].sort()
}

/** Read every active and archived plan round-data file under its checked schema. */
export async function readAllPlanRoundData(
  roots: RoundDataRoots,
): Promise<readonly RetainedPlanRoundData[]> {
  return Promise.all(
    (await roundDataFiles(roots)).map(async (file) => {
      const name = basename(file)
      const match = /^(.+)-(plan|impl)-rounds\.json$/.exec(name)
      if (match === null)
        throw new Error(`Invalid plan round data path: ${file}`)
      const source = JSON.parse(await readFile(file, "utf8"))
      if (match[2] === "plan")
        return {
          file,
          stem: match[1],
          kind: "planning" as const,
          rounds: planningRoundFileSchema.parse(source).rounds,
        }
      return {
        file,
        stem: match[1],
        kind: "implementation" as const,
        rounds: implementationRoundFileSchema.parse(source).rounds,
      }
    }),
  )
}

/**
 * Read live and archived commit series. Each archive folder holds its label's
 * file. Loose files in the archive root are recovered evidence and stay out.
 */
export async function readAllCommitRoundData(
  roots: Pick<RoundDataRoots, "roundRoot">,
  archiveRoot: string,
): Promise<readonly RetainedCommitRoundData[]> {
  const active = (await readdir(roots.roundRoot, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && isCommitRoundFile(entry.name))
    .map((entry) => join(roots.roundRoot, entry.name))
  let folders: string[] = []
  try {
    folders = (await readdir(archiveRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const archived = (
    await Promise.all(
      folders.map(async (label) => {
        const name = roundDataFilename(label, "series")
        if (!isCommitRoundFile(name)) return []
        const file = join(archiveRoot, label, name)
        try {
          return (await stat(file)).isFile() ? [file] : []
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
          throw error
        }
      }),
    )
  ).flat()
  const files = [...active, ...archived].sort(
    (first, second) =>
      basename(first).localeCompare(basename(second)) ||
      first.localeCompare(second),
  )
  return Promise.all(
    files.map(async (file) => {
      const name = basename(file)
      const label = name.slice(0, -"-rounds.json".length)
      const source = JSON.parse(await readFile(file, "utf8"))
      return { file, label, rounds: commitRoundFileSchema.parse(source).rounds }
    }),
  )
}

/** Read the two round-kind files for one plan from its selected episode folder. */
export async function readPlanRoundData(
  roundDataRoot: string,
  stem: string,
): Promise<PlanRoundData> {
  const readPlanning = async () => {
    try {
      const source = await readFile(
        join(roundDataRoot, roundDataFilename(stem, "planning")),
        "utf8",
      )
      return planningRoundFileSchema.parse(JSON.parse(source)).rounds
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw error
    }
  }
  const readImplementation = async () => {
    try {
      const source = await readFile(
        join(roundDataRoot, roundDataFilename(stem, "implementation")),
        "utf8",
      )
      return implementationRoundFileSchema.parse(JSON.parse(source)).rounds
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw error
    }
  }
  const [planning, implementation] = await Promise.all([
    readPlanning(),
    readImplementation(),
  ])
  return {
    ...(planning === undefined ? {} : { planning }),
    ...(implementation === undefined ? {} : { implementation }),
  }
}

/**
 * Read one active commit series' checked data file by its label,
 * or no rounds before the series' first round has written it.
 */
export async function readSeriesRoundData(
  roots: Pick<RoundDataRoots, "roundRoot">,
  label: string,
): Promise<readonly CommitRoundData[]> {
  const path = join(roots.roundRoot, roundDataFilename(label, "series"))
  let source: string
  try {
    source = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
  return commitRoundFileSchema.parse(JSON.parse(source)).rounds
}

/**
 * Read one source file's file-audit round data from its evidence folder,
 * or no rounds before its first file round has written it.
 */
export async function readFileAuditRoundData(
  evidenceRoot: string,
  source: string,
): Promise<readonly FileAuditRoundEntry[]> {
  const path = join(
    fileAuditFolder(evidenceRoot, source),
    roundDataFilename(fileAuditLabel(source), "file"),
  )
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
  return fileAuditRoundFileSchema.parse(JSON.parse(text)).rounds
}

/**
 * The stored entry of one single-entry round in its round data file, or null
 * when the file or the entry does not exist, as for a round whose runner was
 * killed. Multi-auditor file rounds store one entry per report plus an optional
 * merge entry and are read through `readFileAuditRoundData`.
 */
export async function readStoredRound(
  file: string,
  target: string,
  round: number,
): Promise<RoundData | null> {
  let source: string
  try {
    source = await readFile(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  return (
    parseRoundDataFile(file, source).rounds.find(
      (entry): entry is RoundData =>
        !("entryKind" in entry) &&
        (!("auditorIndex" in entry) || entry.auditorIndex === undefined) &&
        entry.target === target &&
        entry.round === round,
    ) ?? null
  )
}

function fileSchema(path: string) {
  if (path.endsWith("-plan-rounds.json")) return planningRoundFileSchema
  if (path.endsWith("-impl-rounds.json")) return implementationRoundFileSchema
  if (isCommitRoundFile(basename(path))) return commitRoundFileSchema
  if (isFileAuditRoundFile(basename(path))) return fileAuditRoundFileSchema
  throw new Error(`Invalid round data path: ${path}`)
}

/** Parse one round-kind file under the schema its name selects. */
export function parseRoundDataFile(
  path: string,
  source: string,
): RoundDataFile {
  return fileSchema(path).parse(JSON.parse(source))
}

/** Atomically publish one complete, checked round-data file. */
function writeRoundDataFile(path: string, value: unknown): void {
  const checked = fileSchema(path).parse(value)
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp`
  writeFileSync(temporary, `${JSON.stringify(checked, null, 2)}\n`)
  renameSync(temporary, path)
}

/** Replace or append one entry and atomically publish the complete collection. */
export function writeRoundData(path: string, value: RoundData): void {
  const schema = fileSchema(path)
  const data = roundDataSchema.parse(value)
  const name = basename(path)
  const withoutDisproved = isCommitRoundFile(name) || isFileAuditRoundFile(name)
  const matches = path.endsWith("-plan-rounds.json")
    ? "phase" in data
    : path.endsWith("-impl-rounds.json")
      ? "scope" in data
      : isCommitRoundFile(name)
        ? "originalGroups" in data
        : "source" in data
  if (!matches) throw new Error(`Round data kind does not match ${path}`)
  let file: RoundDataFile = withoutDisproved
    ? { rounds: [] }
    : { rounds: [], disproved: [] }
  try {
    file = schema.parse(JSON.parse(readFileSync(path, "utf8")))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const entries: (RoundData | FileAuditRoundEntry)[] = [...file.rounds]
  const index = entries.findIndex(
    (entry) =>
      !("entryKind" in entry) &&
      (!("auditorIndex" in entry) || entry.auditorIndex === undefined) &&
      entry.target === data.target &&
      entry.round === data.round,
  )
  if (index === -1) entries.push(data)
  else entries[index] = data
  writeRoundDataFile(
    path,
    withoutDisproved
      ? { rounds: entries }
      : {
          rounds: entries,
          disproved: "disproved" in file ? file.disproved : [],
        },
  )
}

/**
 * Replace or append every entry belonging to one multi-auditor file round
 * (one per auditor report plus any merge entry) and atomically publish the
 * complete file-audit round-data collection.
 */
export function writeFileAuditRoundEntries(
  path: string,
  roundEntries: readonly FileAuditRoundEntry[],
): void {
  if (!isFileAuditRoundFile(basename(path)))
    throw new Error(`Not a file-audit round data path: ${path}`)
  if (roundEntries.length === 0)
    throw new Error("A file-audit round must write at least one entry")
  const validated = roundEntries.map((entry) =>
    fileAuditRoundEntrySchema.parse(entry),
  )
  const { target, round } = validated[0]
  if (
    validated.some((entry) => entry.target !== target || entry.round !== round)
  )
    throw new Error(
      `File-audit round entries must share one target and round (${target} round ${round})`,
    )
  let existing: readonly FileAuditRoundEntry[] = []
  try {
    existing = fileAuditRoundFileSchema.parse(
      JSON.parse(readFileSync(path, "utf8")),
    ).rounds
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const kept = existing.filter(
    (entry) => entry.target !== target || entry.round !== round,
  )
  writeRoundDataFile(path, { rounds: [...kept, ...validated] })
}

/**
 * Whether two disproved entries rule on the same retained finding. One finding
 * holds one later ruling, so a second ruling replaces the first even when it
 * changes which side was wrong. A detached ruling or implementation finding
 * names a model and no retained finding, so separate entries never match.
 */
function sameDisprovedFinding(
  first: DisprovedFinding,
  second: DisprovedFinding,
): boolean {
  return (
    "target" in first &&
    "target" in second &&
    first.target === second.target &&
    first.round === second.round &&
    first.finding === second.finding
  )
}

/**
 * Replace or append one user ruling while preserving the rounds in the same
 * file.
 */
export function writeDisprovedFinding(
  path: string,
  value: DisprovedFinding,
): void {
  const name = basename(path)
  if (isCommitRoundFile(name) || isFileAuditRoundFile(name))
    throw new Error("Series or file-audit round data has no disproved findings")
  const schema = fileSchema(path)
  const disproved = disprovedFindingSchema.parse(value)
  let file: PlanRoundDataFile = { rounds: [], disproved: [] }
  try {
    const parsed = schema.parse(JSON.parse(readFileSync(path, "utf8")))
    if (!("disproved" in parsed))
      throw new Error(`Plan round data has no disproved list: ${path}`)
    file = parsed
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const kept = file.disproved.filter(
    (entry) => !sameDisprovedFinding(entry, disproved),
  )
  writeRoundDataFile(path, {
    rounds: file.rounds,
    disproved: [...kept, disproved],
  })
}
