import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { readdir, readFile, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { RoundDataRoots } from "./context.js"
import { fileAuditFolder, fileAuditLabel } from "./file-target.js"
import {
  type CommitMergeRoundData,
  type CommitRoundData,
  type CommitRoundEntry,
  commitRoundEntrySchema,
  commitRoundFileSchema,
  type DisprovedFinding,
  disprovedFindingSchema,
  type FileAuditMergeRoundData,
  type FileAuditRoundData,
  type FileAuditRoundEntry,
  fileAuditRoundEntrySchema,
  fileAuditRoundFileSchema,
  type ImplementationMergeRoundData,
  type ImplementationRoundData,
  type ImplementationRoundEntry,
  implementationRoundEntrySchema,
  implementationRoundFileSchema,
  type LandedCommit,
  type MergeRoundData,
  type PlanningMergeRoundData,
  type PlanningRoundData,
  type PlanningRoundEntry,
  type PlanRoundDataFile,
  planningRoundEntrySchema,
  planningRoundFileSchema,
  type RoundData,
  type RoundDataFile,
  type RoundEntry,
  type RoundPhaseEntry,
  type RoundStatus,
  roundDataSchema,
  type SeriesAnswer,
  type SeriesPoolEntry,
} from "./round-data.js"
import type { RoundFinding } from "./round-data-findings.js"
import type { RoundKind } from "./target.js"

export type StoredRoundKind = "planning" | "implementation" | "commit" | "file"

/** Merge state of a grouped round, separating failed merges from finished ones. */
export type StoredRoundMerge<M extends MergeRoundData> =
  | { readonly kind: "none" }
  | { readonly kind: "failed"; readonly entry: M }
  | { readonly kind: "finished"; readonly entry: M }

/** Series answer held by the one entry in a grouped round that carries a non-null `judge`. */
export type StoredRoundAnswer<E extends RoundEntry> = {
  readonly entry: E
  readonly pool: readonly SeriesPoolEntry[] | undefined
  readonly judge: SeriesAnswer
}

/** Settling advice of a grouped planning round: from the fix-owning entry or every clean lane. */
export type StoredSettlingLines =
  | { readonly kind: "fix"; readonly line: string }
  | { readonly kind: "lanes"; readonly lines: readonly [string, ...string[]] }

type StoredRoundBase<
  K extends StoredRoundKind,
  R extends RoundData,
  M extends MergeRoundData,
  A,
> = {
  readonly kind: K
  readonly target: string
  readonly round: number
  readonly started: string
  readonly status: RoundStatus
  readonly lanes: readonly [R, ...R[]]
  readonly merge: StoredRoundMerge<M>
  readonly effectiveFindings: readonly RoundFinding[] | null
  readonly answer: A
  readonly landedCommits: readonly LandedCommit[]
  readonly allPhases: readonly RoundPhaseEntry[]
}

export type StoredPlanningRound = StoredRoundBase<
  "planning",
  PlanningRoundData,
  PlanningMergeRoundData,
  StoredRoundAnswer<PlanningRoundEntry> | null
> & {
  readonly settlingLines: StoredSettlingLines
}

export type StoredImplementationRound = StoredRoundBase<
  "implementation",
  ImplementationRoundData,
  ImplementationMergeRoundData,
  StoredRoundAnswer<ImplementationRoundEntry> | null
>

export type StoredCommitRound = StoredRoundBase<
  "commit",
  CommitRoundData,
  CommitMergeRoundData,
  StoredRoundAnswer<CommitRoundEntry> | null
>

export type StoredFileAuditRound = StoredRoundBase<
  "file",
  FileAuditRoundData,
  FileAuditMergeRoundData,
  null
>

export type StoredSeriesRound =
  | StoredPlanningRound
  | StoredImplementationRound
  | StoredCommitRound

export type StoredRound = StoredSeriesRound | StoredFileAuditRound

function buildStoredRound<
  K extends StoredRoundKind,
  R extends RoundData,
  M extends MergeRoundData,
>(
  kind: K,
  target: string,
  round: number,
  entries: readonly (R | M)[],
): StoredRoundBase<K, R, M, StoredRoundAnswer<R | M> | null> & {
  readonly settlingLines?: StoredSettlingLines
} {
  const reportEntries: R[] = []
  const mergeEntries: M[] = []
  for (const entry of entries) {
    if ("entryKind" in entry) mergeEntries.push(entry as M)
    else reportEntries.push(entry as R)
  }
  if (reportEntries.length === 0)
    throw new Error(`Round ${target} ${round} has no report entries`)
  if (mergeEntries.length > 1)
    throw new Error(`Round ${target} ${round} has more than one merge entry`)
  if (reportEntries.length >= 2) {
    const seenIndices = new Set<number>()
    for (const entry of reportEntries) {
      if (entry.auditorIndex === undefined)
        throw new Error(
          `Multi-lane round ${target} ${round} report entry lacks auditorIndex`,
        )
      if (seenIndices.has(entry.auditorIndex))
        throw new Error(
          `Multi-lane round ${target} ${round} has duplicate auditorIndex ${entry.auditorIndex}`,
        )
      seenIndices.add(entry.auditorIndex)
    }
  }
  const lanes = reportEntries.toSorted(
    (left, right) => (left.auditorIndex ?? 1) - (right.auditorIndex ?? 1),
  ) as [R, ...R[]]
  const mergeEntry = mergeEntries[0]
  const merge: StoredRoundMerge<M> =
    mergeEntry === undefined
      ? { kind: "none" }
      : mergeEntry.reports.merge
        ? { kind: "finished", entry: mergeEntry }
        : { kind: "failed", entry: mergeEntry }
  const nonEmptyLanes = lanes.filter((lane) => lane.findings.length > 0)
  if (merge.kind === "finished" && nonEmptyLanes.length < 2)
    throw new Error(
      `Round ${target} ${round} has a finished merge entry with fewer than two lanes holding findings`,
    )
  const orderedEntries: readonly (R | M)[] =
    merge.kind === "none" ? lanes : [...lanes, merge.entry]
  const answered = orderedEntries.filter((entry) => entry.judge !== null)
  if (answered.length > 1)
    throw new Error(
      `Round ${target} ${round} has more than one entry with a series answer`,
    )
  if (kind === "file" && answered.length > 0)
    throw new Error(
      `File-audit round ${target} ${round} cannot carry a series answer`,
    )
  const answerEntry = answered[0]
  const answer: StoredRoundAnswer<R | M> | null =
    answerEntry === undefined
      ? null
      : {
          entry: answerEntry,
          pool: "pool" in answerEntry ? answerEntry.pool : undefined,
          judge: answerEntry.judge as SeriesAnswer,
        }
  const effectiveFindings: readonly RoundFinding[] | null =
    merge.kind === "finished"
      ? merge.entry.findings
      : merge.kind === "failed"
        ? null
        : nonEmptyLanes.length === 1
          ? nonEmptyLanes[0].findings
          : nonEmptyLanes.length === 0
            ? []
            : null
  const seenCommits = new Set<string>()
  const landedCommits: LandedCommit[] = []
  for (const entry of orderedEntries) {
    for (const commit of entry.commits) {
      const key = `${commit.repository}:${commit.sha}`
      if (seenCommits.has(key)) continue
      seenCommits.add(key)
      landedCommits.push(commit)
    }
  }
  const allPhases: RoundPhaseEntry[] = orderedEntries.flatMap(
    (entry) => entry.phases,
  )
  const base: StoredRoundBase<K, R, M, StoredRoundAnswer<R | M> | null> = {
    kind,
    target,
    round,
    started: lanes[0].started,
    status: lanes[0].status,
    lanes,
    merge,
    effectiveFindings,
    answer,
    landedCommits,
    allPhases,
  }
  if (kind === "planning") {
    const planningLanes = lanes as unknown as readonly [
      PlanningRoundData,
      ...PlanningRoundData[],
    ]
    const planningMerge =
      merge as unknown as StoredRoundMerge<PlanningMergeRoundData>
    const planningNonEmpty =
      nonEmptyLanes as unknown as readonly PlanningRoundData[]
    const settlingLines: StoredSettlingLines =
      planningMerge.kind === "finished"
        ? { kind: "fix", line: planningMerge.entry.settling }
        : planningMerge.kind === "none" && planningNonEmpty.length === 1
          ? { kind: "fix", line: planningNonEmpty[0].settling }
          : {
              kind: "lanes",
              lines: planningLanes.map((lane) => lane.settling) as [
                string,
                ...string[],
              ],
            }
    return { ...base, settlingLines }
  }
  return base
}

/**
 * Group raw round-data entries by `(target, round)` into typed `StoredRound`
 * objects with whole-round derived views and invariant checks.
 */
export function groupRoundEntries(
  kind: "planning",
  entries: readonly PlanningRoundEntry[],
): StoredPlanningRound[]
export function groupRoundEntries(
  kind: "implementation",
  entries: readonly ImplementationRoundEntry[],
): StoredImplementationRound[]
export function groupRoundEntries(
  kind: "commit",
  entries: readonly CommitRoundEntry[],
): StoredCommitRound[]
export function groupRoundEntries(
  kind: "file",
  entries: readonly FileAuditRoundEntry[],
): StoredFileAuditRound[]
export function groupRoundEntries(
  kind: StoredRoundKind,
  entries: readonly RoundEntry[],
): StoredRound[]
export function groupRoundEntries(
  kind: StoredRoundKind,
  entries: readonly RoundEntry[],
): StoredRound[] {
  const byRound = new Map<
    string,
    {
      readonly target: string
      readonly round: number
      readonly entries: RoundEntry[]
    }
  >()
  for (const entry of entries) {
    const key = `${entry.target}\0${entry.round}`
    let group = byRound.get(key)
    if (group === undefined) {
      group = { target: entry.target, round: entry.round, entries: [] }
      byRound.set(key, group)
    }
    group.entries.push(entry)
  }
  const grouped: StoredRound[] = []
  for (const { target, round, entries: groupEntries } of byRound.values()) {
    grouped.push(
      buildStoredRound(kind, target, round, groupEntries) as StoredRound,
    )
  }
  return grouped
}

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
          rounds: planningRoundFileSchema
            .parse(source)
            .rounds.filter(
              (entry): entry is PlanningRoundData => !("entryKind" in entry),
            ),
        }
      return {
        file,
        stem: match[1],
        kind: "implementation" as const,
        rounds: implementationRoundFileSchema
          .parse(source)
          .rounds.filter(
            (entry): entry is ImplementationRoundData =>
              !("entryKind" in entry),
          ),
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
      return {
        file,
        label,
        rounds: commitRoundFileSchema
          .parse(source)
          .rounds.filter(
            (entry): entry is CommitRoundData => !("entryKind" in entry),
          ),
      }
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
      return planningRoundFileSchema
        .parse(JSON.parse(source))
        .rounds.filter(
          (entry): entry is PlanningRoundData => !("entryKind" in entry),
        )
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
      return implementationRoundFileSchema
        .parse(JSON.parse(source))
        .rounds.filter(
          (entry): entry is ImplementationRoundData => !("entryKind" in entry),
        )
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
  return commitRoundFileSchema
    .parse(JSON.parse(source))
    .rounds.filter((entry): entry is CommitRoundData => !("entryKind" in entry))
}

/**
 * Read one source file's grouped file-audit round data from its evidence
 * folder, or no rounds before its first file round has written it.
 */
export async function readFileAuditRoundData(
  evidenceRoot: string,
  source: string,
): Promise<readonly StoredFileAuditRound[]> {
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
  return groupRoundEntries(
    "file",
    fileAuditRoundFileSchema.parse(JSON.parse(text)).rounds,
  )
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

function fileDescriptor(path: string) {
  if (path.endsWith("-plan-rounds.json"))
    return {
      kind: "planning" as const,
      schema: planningRoundFileSchema,
      entrySchema: planningRoundEntrySchema,
      withoutDisproved: false,
    }
  if (path.endsWith("-impl-rounds.json"))
    return {
      kind: "implementation" as const,
      schema: implementationRoundFileSchema,
      entrySchema: implementationRoundEntrySchema,
      withoutDisproved: false,
    }
  if (isCommitRoundFile(basename(path)))
    return {
      kind: "commit" as const,
      schema: commitRoundFileSchema,
      entrySchema: commitRoundEntrySchema,
      withoutDisproved: true,
    }
  if (isFileAuditRoundFile(basename(path)))
    return {
      kind: "file" as const,
      schema: fileAuditRoundFileSchema,
      entrySchema: fileAuditRoundEntrySchema,
      withoutDisproved: true,
    }
  throw new Error(`Invalid round data path: ${path}`)
}

function fileSchema(path: string) {
  return fileDescriptor(path).schema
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
  const entries: RoundEntry[] = [...file.rounds]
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
 * Replace or append every entry belonging to one round (one per auditor report
 * plus any merge entry) across planning, implementation, commit and file-audit
 * round files, preserving any `disproved` list on plan and implementation
 * files, and atomically publish the complete collection.
 */
export function writeRoundEntries(
  path: string,
  roundEntries: readonly RoundEntry[],
): void {
  const { kind, schema, entrySchema, withoutDisproved } = fileDescriptor(path)
  if (roundEntries.length === 0)
    throw new Error("A round must write at least one entry")
  const validated = roundEntries.map((entry) => entrySchema.parse(entry))
  const { target, round, status, started } = validated[0]
  if (
    validated.some((entry) => entry.target !== target || entry.round !== round)
  )
    throw new Error(
      `Round entries must share one target and round (${target} round ${round})`,
    )
  if (
    validated.some(
      (entry) => entry.status !== status || entry.started !== started,
    )
  )
    throw new Error(
      `Round entries for ${target} round ${round} must share one status and start time`,
    )
  groupRoundEntries(kind, validated)
  let existingFile: RoundDataFile = withoutDisproved
    ? { rounds: [] }
    : { rounds: [], disproved: [] }
  try {
    existingFile = schema.parse(JSON.parse(readFileSync(path, "utf8")))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const existing: readonly RoundEntry[] = existingFile.rounds
  const firstIndex = existing.findIndex(
    (entry) => entry.target === target && entry.round === round,
  )
  const kept = existing.filter(
    (entry) => entry.target !== target || entry.round !== round,
  )
  const next =
    firstIndex === -1
      ? [...kept, ...validated]
      : [...kept.slice(0, firstIndex), ...validated, ...kept.slice(firstIndex)]
  writeRoundDataFile(
    path,
    withoutDisproved
      ? { rounds: next }
      : {
          rounds: next,
          disproved: "disproved" in existingFile ? existingFile.disproved : [],
        },
  )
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
