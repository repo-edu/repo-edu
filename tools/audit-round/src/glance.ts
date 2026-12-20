import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { format } from "date-fns"
import { z } from "zod"
import {
  type ChainEpisodeData,
  type ChainEpisodeInput,
  type Episode,
  type EpisodeCommit,
  readChainEpisode,
  readEpisode,
  sameHead,
} from "./episode.js"
import { shortSha } from "./episode-log.js"
import {
  type StoredWatchResult,
  type WatchGrade,
  watchGradeSchema,
} from "./round-data.js"
import type { StoredCommitRound } from "./round-data-files.js"
import { planForm, type Repository, seriesLabel } from "./subject.js"

export { type WatchGrade, watchGradeSchema }

/**
 * The glance that follows a finished plan round whose audit had findings.
 * Clean audits never call it. It answers one question from
 * the commit record and the watch's own history: has the record moved far
 * enough that the trajectory watch would read it differently than last time?
 * The watch reads the log and then the code behind it,
 * and most rounds do not move the record that far. The glance is the cheap
 * check that keeps the watch from running on every round. It reads recorded
 * areas and grades nothing. The runner writes an admitted watch's record.
 *
 * The user directed the glance on 2026-09-13. It ran as a Claude session until
 * 2026-09-20, when its rules moved here. The user then replaced severity and
 * growth triggers with repeated A–C corrections in the same area. On
 * 2026-10-04 the user lowered the green limit from four to three, so a cause
 * that keeps drawing corrections earns its watch one round sooner.
 */

const watchRecordSchema = z.strictObject({
  heads: z.strictObject({
    "repo-edu": z.string(),
    plan: z.string(),
  }),
  grade: watchGradeSchema,
  written: z.string(),
})

/** One episode's entry in `watch.json`, as the runner writes it. */
export type WatchRecord = z.infer<typeof watchRecordSchema>

/** Read one strict watch record and name either missing required head. */
export function parseWatchRecord(value: unknown): WatchRecord {
  if (typeof value === "object" && value !== null && "heads" in value) {
    const heads = value.heads
    if (typeof heads === "object" && heads !== null) {
      if (!("plan" in heads))
        throw new Error("Watch record is missing the plan head")
      if (!("repo-edu" in heads))
        throw new Error("Watch record is missing the repo-edu head")
    }
  }
  return watchRecordSchema.parse(value)
}

/** Parse the grammar's complete watch file and select one episode. */
export function readWatchRecord(source: string, stem: string): WatchRecord {
  const parsed: unknown = JSON.parse(source)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("Watch file must be an object keyed by episode stem")
  return parseWatchRecord((parsed as Record<string, unknown>)[stem])
}

export type GlanceInput = {
  readonly cwd: string
  readonly repoEduRoot: string
  readonly repository: Repository
  readonly cacheRoot: string
  readonly stem?: string
}

export type GlanceDecision = {
  readonly due: boolean
  /** The saved grade, correction counts and reason for the decision. */
  readonly text: string
}

/** Fixed correction-commit limits per area. The watch chooses only the grade. */
const correctionLimits = { green: 3, amber: 2, red: 2 } as const

type RecordedWatch = {
  readonly grade: WatchGrade
  readonly head: string
  readonly displayHead: string
}

/**
 * Shared glance rule for plan episodes and seed-try build chains. Counts each
 * eligible file-changing commit once per primary area (or plan section) with an
 * A–C non-deferred correction, strictly after the last graded head on history
 * or from the episode's anchor on green when no usable grade applies.
 */
function evaluateGlance(input: {
  readonly data: Episode
  readonly subjectLabel: string
  readonly anchorNoun: "anchor" | "build"
  readonly noRecordMessage: string
  readonly recorded: RecordedWatch | null
  readonly isEligibleCommit: (commit: EpisodeCommit) => boolean
}): GlanceDecision {
  const {
    data,
    subjectLabel,
    anchorNoun,
    noRecordMessage,
    recorded,
    isEligibleCommit,
  } = input
  const at =
    recorded === null
      ? -1
      : data.history.findIndex((sha) => sameHead(sha, recorded.head))
  const anchor =
    data.anchor === null ? 0 : data.history.indexOf(data.anchor) + 1
  const window =
    recorded === null
      ? {
          grade: "green" as const,
          end: anchor,
          held: noRecordMessage,
        }
      : at === -1
        ? {
            grade: "green" as const,
            end: anchor,
            held: `${subjectLabel} recorded ${recorded.grade} at ${recorded.displayHead}, which is not on HEAD's history; it reads green from its ${anchorNoun}.`,
          }
        : {
            grade: recorded.grade,
            end: at,
            held: `${subjectLabel} recorded ${recorded.grade} at ${recorded.displayHead}.`,
          }
  const { grade, held } = window
  const since = new Set(data.history.slice(0, window.end))
  const counts = new Map<string, number>()
  for (const commit of data.commits) {
    if (
      !since.has(commit.sha) ||
      commit.files.length === 0 ||
      commit.unreadable !== null ||
      !isEligibleCommit(commit)
    )
      continue
    const areas = new Set(
      commit.findings.flatMap((finding) => {
        if (finding.deferred || finding.tier === "d") return []
        return data.repository === "plan"
          ? [`section:${finding.location.value}`]
          : finding.areas.map((area) => `area:${area}`)
      }),
    )
    for (const area of areas) counts.set(area, (counts.get(area) ?? 0) + 1)
  }
  const limit = correctionLimits[grade]
  const entries = [...counts].sort(([a], [b]) => a.localeCompare(b))
  const summary =
    entries.length === 0
      ? "No A–C audit correction commits since."
      : `A–C audit correction commits since: ${entries.map(([area, count]) => `${area} ${count}`).join(", ")}.`
  const due = entries.some(([, count]) => count >= limit)
  return {
    due,
    text: `${held} ${summary} ${due ? `An area reached the ${grade} limit of ${limit}.` : `No area reached the ${grade} limit of ${limit}.`}`,
  }
}

/**
 * The rule. The episode owns membership and finding reads, and
 * `records` is the whole watch record keyed by episode stem, or null when it
 * cannot be read.
 *
 * Count file-changing audit corrections for this plan since this repository's
 * recorded head, across all step scopes. Off-plan work and other plans' audits
 * remain episode evidence but never advance the count.
 * Each commit counts once per area with an A–C finding, in either case.
 * Repo Edu uses each finding's area; planning uses its section. D-only work,
 * clean records, deferral-only records and planned steps do not count.
 * Severity, reach and growth never trigger a watch on their own.
 * A watch is due when one area reaches three audit correction commits on
 * green or two on amber or red. The watch then judges whether their causes
 * show drift. Red takes the amber limit rather than an early trigger: the
 * runner already stops the sequence on red, so the user has acted on the
 * flag before a next round can run, and re-reading the record on that round
 * would judge the same evidence again before any new correction lands.
 *
 * A record the glance cannot count from reads as green: none for this
 * episode in this repository, an old-format entry or a recorded head that is
 * not on HEAD's history. The count then runs from the episode's anchor, the
 * earliest commit carrying the stem. Unstemmed history has no eligible audits. So
 * an episode's first round never earns a watch by being first; only its
 * corrections can. The user directed this on 2026-09-21.
 */
export function glanceDecision(
  data: Episode,
  records: Readonly<Record<string, unknown>> | null,
): GlanceDecision {
  const { topic: stem, repository } = data
  const key = stem ?? "-"
  const episode = stem === null ? "the unstemmed history" : `episode ${stem}`
  let record: WatchRecord | null = null
  try {
    record = parseWatchRecord(records?.[key])
  } catch {
    // An unreadable or old-format entry is deliberately treated as no record.
  }
  const head = record?.heads[repository]
  return evaluateGlance({
    data,
    subjectLabel: episode,
    anchorNoun: "anchor",
    noRecordMessage: `${episode} has no watch record for ${repository}; it reads green from its anchor.`,
    recorded:
      record === null || head === undefined
        ? null
        : { grade: record.grade, head, displayHead: head },
    isEligibleCommit: (commit) =>
      commit.parsed !== null &&
      planForm(commit.subject)?.stem === stem &&
      (commit.parsed.class === "P2" || commit.parsed.class === "I2") &&
      commit.parsed.severity !== null &&
      commit.parsed.severity !== "clean",
  })
}

/**
 * Latest admitted watch result stored across a chain's grouped commit rounds,
 * ordered by round number. A watch phase measurement without an admitted watch
 * result contributes nothing.
 */
export function latestChainWatch(
  rounds: readonly StoredCommitRound[],
  label?: string,
): StoredWatchResult | null {
  const matching =
    label === undefined
      ? rounds
      : rounds.filter((round) => round.target === label)
  return (
    matching
      .filter((round) => round.watch !== null)
      .toSorted((left, right) => left.round - right.round)
      .at(-1)?.watch ?? null
  )
}

/**
 * Glance decision for one seed-try build chain. Counts each file-changing
 * `commit-audit` fix (`C1`) of this series once per primary area with an A–C
 * non-deferred correction, strictly after the chain's latest admitted watch
 * head or from the build commit on green when none applies.
 */
export function chainGlanceDecision(
  data: Episode,
  rounds: readonly StoredCommitRound[],
): GlanceDecision {
  const label = data.topic
  if (label === null)
    throw new Error("Chain episode is missing its series label")
  const recorded = latestChainWatch(rounds, label)
  const chain = `chain ${label}`
  return evaluateGlance({
    data,
    subjectLabel: chain,
    anchorNoun: "build",
    noRecordMessage: `${chain} has no watch record; it reads green from its build.`,
    recorded:
      recorded === null
        ? null
        : {
            grade: recorded.grade,
            head: recorded.head,
            displayHead: shortSha(recorded.head),
          },
    isEligibleCommit: (commit) =>
      commit.parsed !== null &&
      seriesLabel(commit.subject) === label &&
      commit.parsed.class === "C1" &&
      commit.parsed.severity !== null &&
      commit.parsed.severity !== "clean",
  })
}

/**
 * The watch's own history, or null when it is missing or unreadable. Both
 * mean the watch has never run on this episode here, so neither is an error.
 */
export async function readWatchRecords(
  cacheRoot: string,
): Promise<Readonly<Record<string, unknown>> | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(cacheRoot, "watch.json"), "utf8"),
    )
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** Atomically replace one episode entry while preserving every peer entry. */
export async function writeWatchRecord(input: {
  readonly cacheRoot: string
  readonly stem: string
  readonly heads: WatchRecord["heads"]
  readonly grade: WatchGrade
}): Promise<void> {
  const path = join(input.cacheRoot, "watch.json")
  let records: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"))
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("Watch file must be an object keyed by episode stem")
    records = parsed as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const record = watchRecordSchema.parse({
    heads: input.heads,
    grade: input.grade,
    written: format(new Date(), "yyyy-MM-dd"),
  })
  await mkdir(input.cacheRoot, { recursive: true })
  const temporary = `${path}.tmp`
  await writeFile(
    temporary,
    `${JSON.stringify({ ...records, [input.stem]: record }, null, 2)}\n`,
    "utf8",
  )
  await rename(temporary, path)
}

export async function runGlance(input: GlanceInput): Promise<GlanceDecision> {
  const [episode, records] = await Promise.all([
    readEpisode(input.cwd, input.repository, input.stem, input.repoEduRoot),
    readWatchRecords(input.cacheRoot),
  ])
  return glanceDecision(episode, records)
}

export type ChainGlanceResult = GlanceDecision & ChainEpisodeData

/**
 * Evaluate a seed-try chain's glance from its worktree copy and retained
 * rounds, returning the selected episode and rounds so a due watch reuses the
 * exact same selection and graded copy head.
 */
export async function runChainGlance(
  input: ChainEpisodeInput,
): Promise<ChainGlanceResult> {
  const { episode, rounds } = await readChainEpisode(input)
  return {
    ...chainGlanceDecision(episode, rounds),
    episode,
    rounds,
  }
}
