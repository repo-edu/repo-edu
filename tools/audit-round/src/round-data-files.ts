import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { readdir, readFile, stat } from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import type { ExecutionContext, RoundDataRoots } from "./context.js"
import { errorMessage } from "./feedback.js"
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
  type RequestedStop,
  type RoundData,
  type RoundDataFile,
  type RoundEntry,
  type RoundPhaseEntry,
  type RoundStatus,
  roundDataSchema,
  type SeriesAnswer,
  type SeriesPoolEntry,
  type StoredWatchResult,
} from "./round-data.js"
import type { RoundFinding } from "./round-data-findings.js"
import { activePlan, archivedPlans, type RoundKind } from "./target.js"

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
  readonly openedSeriesScope?: string
}

export type StoredImplementationRound = StoredRoundBase<
  "implementation",
  ImplementationRoundData,
  ImplementationMergeRoundData,
  StoredRoundAnswer<ImplementationRoundEntry> | null
> & {
  /** Where a viewer stop-after-round request ended a range run after this round, or null when none. */
  readonly requestedStop: RequestedStop | null
}

export type StoredCommitRound = StoredRoundBase<
  "commit",
  CommitRoundData,
  CommitMergeRoundData,
  StoredRoundAnswer<CommitRoundEntry> | null
> & {
  /** Admitted watch result from the round's fix-owning entry, or null when none was admitted. */
  readonly watch: StoredWatchResult | null
}

export type StoredFileAuditRound = StoredRoundBase<
  "file",
  FileAuditRoundData,
  FileAuditMergeRoundData,
  null
>

export type StoredPlanRound = StoredPlanningRound | StoredImplementationRound

export type StoredSeriesRound =
  StoredPlanningRound | StoredImplementationRound | StoredCommitRound

export type StoredRound = StoredSeriesRound | StoredFileAuditRound

/** One report finding targeted by a finding number inside a grouped round. */
export type StoredFindingTarget<R extends RoundData = RoundData> = {
  readonly lane: R
  readonly finding: RoundFinding
}

/** Report findings and optional merged finding resolved from a round's finding number. */
export type ResolvedRoundFinding<R extends RoundData = RoundData> = {
  readonly targets: readonly StoredFindingTarget<R>[]
  readonly merged: RoundFinding | null
}

export type LaterRulingStatement =
  | { readonly side?: "finding" | "vet" }
  | { readonly revision: string }
  | { readonly vetters: readonly string[] }

/**
 * Resolve one finding number across a grouped round: the merged finding and
 * its joined report findings when `round.merge.kind === "finished"`, the
 * single lane's finding when `round.merge.kind === "none"` and at most one
 * lane holds findings, or null when no finding carries that number. Refuses
 * failed merges and unmerged multi-lane rounds with findings in two or more
 * lanes because neither has settled numbering.
 */
export function resolveStoredRoundFinding(
  round: StoredPlanRound,
  findingNumber: number,
): ResolvedRoundFinding<PlanningRoundData | ImplementationRoundData> | null
export function resolveStoredRoundFinding(
  round: StoredRound,
  findingNumber: number,
): ResolvedRoundFinding<RoundData> | null
export function resolveStoredRoundFinding(
  round: StoredRound,
  findingNumber: number,
): ResolvedRoundFinding<RoundData> | null {
  if (round.merge.kind === "failed")
    throw new Error(
      `Cannot resolve finding ${findingNumber} in ${round.target} round ${round.round}: merge failed without settled merged numbering.`,
    )
  if (round.merge.kind === "finished") {
    const merged = round.merge.entry.findings.find(
      (entry) => entry.number === findingNumber,
    )
    const group = round.merge.entry.groups.find(
      (entry) => entry.number === findingNumber,
    )
    if (merged === undefined && group === undefined) return null
    if (merged === undefined || group === undefined)
      throw new Error(
        `Merged finding ${findingNumber} in ${round.target} round ${round.round} is missing its merge group or finding record.`,
      )
    const targets = group.sources.map((source): StoredFindingTarget => {
      const lane = round.lanes.find(
        (candidate) => (candidate.auditorIndex ?? 1) === source.auditor,
      )
      if (lane === undefined)
        throw new Error(
          `Merge group ${findingNumber} in ${round.target} round ${round.round} references missing auditor ${source.auditor}.`,
        )
      const finding = lane.findings.find(
        (candidate) => candidate.number === source.finding,
      )
      if (finding === undefined)
        throw new Error(
          `Merge group ${findingNumber} in ${round.target} round ${round.round} references missing finding ${source.finding} on auditor ${source.auditor}.`,
        )
      return { lane, finding }
    })
    return { targets, merged }
  }
  const nonEmptyLanes = round.lanes.filter((lane) => lane.findings.length > 0)
  if (nonEmptyLanes.length >= 2)
    throw new Error(
      `Cannot resolve finding ${findingNumber} in ${round.target} round ${round.round}: multiple lanes hold findings without a finished merge.`,
    )
  const lane = nonEmptyLanes[0]
  if (lane === undefined) return null
  const finding = lane.findings.find(
    (candidate) => candidate.number === findingNumber,
  )
  return finding === undefined
    ? null
    : { targets: [{ lane, finding }], merged: null }
}

/**
 * Select the resolved report findings a later ruling applies to and check its
 * named vetters. Without `--revision` or `--vetters`, every joined finding is
 * targeted. With `--revision <tag>` or `--vetters <tags>`, only joined
 * findings holding a matching verdict are targeted; every named tag must match
 * at least one joined finding.
 */
export function selectLaterRulingTargets<R extends RoundData>(
  resolved: ResolvedRoundFinding<R>,
  findingNumber: number,
  statement: LaterRulingStatement,
): readonly StoredFindingTarget<R>[] {
  if ("revision" in statement) {
    const matched = resolved.targets.filter(({ finding }) =>
      finding.reviews.some(
        (review) =>
          review.vet === statement.revision && review.verdict === "revise",
      ),
    )
    if (matched.length === 0)
      throw new Error(
        `Vetter ${statement.revision} gave no revision on finding ${findingNumber}.`,
      )
    return matched
  }
  if ("vetters" in statement) {
    for (const tag of statement.vetters)
      if (
        !resolved.targets.some(({ finding }) =>
          finding.reviews.some((review) => review.vet === tag),
        )
      )
        throw new Error(
          `Vetter ${tag} gave no verdict on finding ${findingNumber}.`,
        )
    return resolved.targets.filter(({ finding }) =>
      finding.reviews.some((review) => statement.vetters.includes(review.vet)),
    )
  }
  return resolved.targets
}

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
  readonly openedSeriesScope?: string
  readonly requestedStop?: RequestedStop | null
  readonly watch?: StoredWatchResult | null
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
    const openedSeriesScope = planningLanes[0].openedSeriesScope
    return {
      ...base,
      settlingLines,
      ...(openedSeriesScope === undefined ? {} : { openedSeriesScope }),
    }
  }
  if (kind === "implementation") {
    const implEntries = orderedEntries as readonly ImplementationRoundEntry[]
    const marked = implEntries.filter(
      (entry) => entry.requestedStop !== undefined,
    )
    if (marked.length > 1)
      throw new Error(
        `Round ${target} ${round} has more than one entry with a requested stop`,
      )
    const markedEntry = marked[0]
    if (markedEntry !== undefined) {
      if (answerEntry === undefined)
        throw new Error(
          `Round ${target} ${round} stores a requested stop without a series answer`,
        )
      if (markedEntry !== (answerEntry as unknown as ImplementationRoundEntry))
        throw new Error(
          `Round ${target} ${round} stores a requested stop outside its answer-owning entry`,
        )
    }
    return {
      ...base,
      requestedStop: markedEntry?.requestedStop ?? null,
    }
  }
  if (kind === "commit") {
    const commitEntries = orderedEntries as readonly CommitRoundEntry[]
    const watched = commitEntries.filter((entry) => entry.watch !== undefined)
    if (watched.length > 1)
      throw new Error(
        `Round ${target} ${round} has more than one entry with a watch result`,
      )
    const fixOwner: CommitRoundEntry | null =
      merge.kind === "finished"
        ? (merge.entry as unknown as CommitRoundEntry)
        : merge.kind === "failed"
          ? null
          : lanes.length === 1
            ? (lanes[0] as unknown as CommitRoundEntry)
            : nonEmptyLanes.length === 1
              ? (nonEmptyLanes[0] as unknown as CommitRoundEntry)
              : null
    const watchedEntry = watched[0]
    if (watchedEntry !== undefined && watchedEntry !== fixOwner)
      throw new Error(
        `Round ${target} ${round} stores a watch result outside its fix-owning entry`,
      )
    return {
      ...base,
      watch: watchedEntry?.watch ?? null,
    }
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
  readonly planning?: readonly StoredPlanningRound[]
  readonly implementation?: readonly StoredImplementationRound[]
}
export type RetainedPlanRoundData =
  | {
      readonly file: string
      readonly stem: string
      readonly kind: "planning"
      readonly rounds: readonly StoredPlanningRound[]
      readonly disproved: readonly DisprovedFinding[]
    }
  | {
      readonly file: string
      readonly stem: string
      readonly kind: "implementation"
      readonly rounds: readonly StoredImplementationRound[]
      readonly disproved: readonly DisprovedFinding[]
    }
type RetainedCommitRoundData = {
  readonly file: string
  readonly label: string
  readonly rounds: readonly StoredCommitRound[]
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
      const display = relative(roots.planRoot, file)
      try {
        const name = basename(file)
        const match = /^(.+)-(plan|impl)-rounds\.json$/.exec(name)
        if (match === null)
          throw new Error(`Invalid plan round data path: ${file}`)
        const source = JSON.parse(await readFile(file, "utf8"))
        if (match[2] === "plan") {
          const parsed = planningRoundFileSchema.parse(source)
          return {
            file,
            stem: match[1],
            kind: "planning" as const,
            rounds: groupRoundEntries("planning", parsed.rounds),
            disproved: parsed.disproved,
          }
        }
        const parsed = implementationRoundFileSchema.parse(source)
        return {
          file,
          stem: match[1],
          kind: "implementation" as const,
          rounds: groupRoundEntries("implementation", parsed.rounds),
          disproved: parsed.disproved,
        }
      } catch (error) {
        throw new Error(
          `Invalid round data in ${display}: ${errorMessage(error)}`,
          { cause: error },
        )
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
        rounds: groupRoundEntries(
          "commit",
          commitRoundFileSchema.parse(source).rounds,
        ),
      }
    }),
  )
}

export type PlanRoundDataFolder = {
  readonly directory: string
  readonly archived: boolean
}

/**
 * Locate the folder holding one plan's round data: the round folder for an
 * active plan, the archived plan's folder when one archived plan has that
 * stem, or null when no active or archived plan has that stem. Refuses when
 * more than one archived plan shares the stem.
 */
export async function planRoundDataFolder(
  roots: Pick<ExecutionContext, "activeRoot" | "planRoot" | "roundRoot">,
  stem: string,
): Promise<PlanRoundDataFolder | null> {
  const active = await activePlan(roots.activeRoot, stem)
  if (active !== null) return { directory: roots.roundRoot, archived: false }
  const plans = await archivedPlans(roots.planRoot, stem)
  if (plans.length === 0) return null
  if (plans.length > 1)
    throw new Error(
      `More than one archived plan is named ${stem}: ${plans.map((plan) => relative(roots.planRoot, plan)).join(", ")}`,
    )
  return { directory: dirname(plans[0]), archived: true }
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
      return groupRoundEntries(
        "planning",
        planningRoundFileSchema.parse(JSON.parse(source)).rounds,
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
      return groupRoundEntries(
        "implementation",
        implementationRoundFileSchema.parse(JSON.parse(source)).rounds,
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
): Promise<readonly StoredCommitRound[]> {
  const path = join(roots.roundRoot, roundDataFilename(label, "series"))
  let source: string
  try {
    source = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
  return groupRoundEntries(
    "commit",
    commitRoundFileSchema.parse(JSON.parse(source)).rounds,
  )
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
 * The grouped stored round for one `(target, round)` in its round-data file,
 * or null when the file or the round does not exist, as for a round whose
 * runner was killed.
 */
export async function readStoredRound(
  file: string,
  target: string,
  round: number,
): Promise<StoredRound | null> {
  let source: string
  try {
    source = await readFile(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  return (
    fileDescriptor(file)
      .readGrouped(JSON.parse(source))
      .find((entry) => entry.target === target && entry.round === round) ?? null
  )
}

type SchemaParser<T> = {
  readonly parse: (value: unknown) => T
}

function makeFileDescriptor<
  E extends RoundEntry,
  F extends RoundDataFile & { readonly rounds: readonly E[] },
>(
  schema: SchemaParser<F>,
  entrySchema: SchemaParser<E>,
  withoutDisproved: boolean,
  group: (entries: readonly E[]) => readonly StoredRound[],
) {
  return {
    schema,
    withoutDisproved,
    readGrouped(raw: unknown): readonly StoredRound[] {
      return group(schema.parse(raw).rounds)
    },
    parseEntries(entries: readonly unknown[]): {
      readonly entries: readonly E[]
      readonly validateGroup: () => void
    } {
      const checked = entries.map((entry) => entrySchema.parse(entry))
      return {
        entries: checked,
        validateGroup: () => {
          group(checked)
        },
      }
    },
  }
}

function fileDescriptor(path: string) {
  if (path.endsWith("-plan-rounds.json"))
    return makeFileDescriptor(
      planningRoundFileSchema,
      planningRoundEntrySchema,
      false,
      (entries) => groupRoundEntries("planning", entries),
    )
  if (path.endsWith("-impl-rounds.json"))
    return makeFileDescriptor(
      implementationRoundFileSchema,
      implementationRoundEntrySchema,
      false,
      (entries) => groupRoundEntries("implementation", entries),
    )
  if (isCommitRoundFile(basename(path)))
    return makeFileDescriptor(
      commitRoundFileSchema,
      commitRoundEntrySchema,
      true,
      (entries) => groupRoundEntries("commit", entries),
    )
  if (isFileAuditRoundFile(basename(path)))
    return makeFileDescriptor(
      fileAuditRoundFileSchema,
      fileAuditRoundEntrySchema,
      true,
      (entries) => groupRoundEntries("file", entries),
    )
  throw new Error(`Invalid round data path: ${path}`)
}

function fileSchema(path: string) {
  return fileDescriptor(path).schema
}

/** Atomically publish one complete, checked round-data file. */
function writeRoundDataFile(path: string, value: unknown): void {
  const checked = fileSchema(path).parse(value)
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp`
  writeFileSync(temporary, `${JSON.stringify(checked, null, 2)}\n`)
  renameSync(temporary, path)
}

/** One unindexed report entry for a single-auditor round. Indexed entries use `writeRoundEntries`. */
export type SingleRoundData<R extends RoundData = RoundData> =
  R extends RoundData
    ? Omit<R, "auditorIndex"> & { readonly auditorIndex?: never }
    : never

/**
 * Replace or append one single-auditor round entry and atomically publish the
 * complete collection. Indexed multi-auditor entries must use
 * `writeRoundEntries`.
 */
export function writeRoundData(path: string, value: SingleRoundData): void {
  const data = roundDataSchema.parse(value)
  if (data.auditorIndex !== undefined)
    throw new Error(
      `Indexed round entry (auditorIndex ${data.auditorIndex}) must be written with writeRoundEntries`,
    )
  writeRoundEntries(path, [data])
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
  const { schema, withoutDisproved, parseEntries } = fileDescriptor(path)
  if (roundEntries.length === 0)
    throw new Error("A round must write at least one entry")
  const { entries: validated, validateGroup } = parseEntries(roundEntries)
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
  validateGroup()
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
