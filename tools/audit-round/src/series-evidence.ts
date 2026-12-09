import type { ExecutionContext } from "./context.js"
import { episodeMembers } from "./episode.js"
import { type LogCommit, readCommitTimes, readLog } from "./episode-log.js"
import { activeFileAuditChain } from "./file-audit-records.js"
import { readFindings } from "./findings.js"
import type { FileAuditRoundData, RoundData } from "./round-data.js"
import {
  type PlanRoundData,
  readFileAuditRoundData,
  readPlanRoundData,
  readSeriesRoundData,
  roundDataFilename,
} from "./round-data-files.js"
import { targetLabel, targetRoundFolder } from "./round-paths.js"
import { planForm, type Repository } from "./subject.js"
import { type AuditTarget, planStem, type RoundKind } from "./target.js"

export function timestamp(value: string): number {
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed))
    throw new Error(`Invalid series timestamp: ${value}`)
  return parsed
}

export type SeriesCommit = {
  readonly repository: Repository
  readonly sha: string
  readonly committed: string
  readonly subject: string
  readonly role: string | null
  readonly files: readonly string[]
  readonly renames: readonly { readonly from: string; readonly to: string }[]
  readonly acceptedTiers: readonly ("A" | "B" | "C" | "D")[]
  /** Whether the commit changes the series' plan file. */
  readonly changesDocument: boolean
  /** Whether the commit's form names the series' plan stem. */
  readonly ownStem: boolean
}

export type SeriesEvidence = {
  readonly roundData: {
    readonly file: string
    readonly rounds: readonly RoundData[]
  }
  /** Commits recorded by every round kind, used to distinguish outside edits. */
  readonly roundCommits: ReadonlySet<string>
  /** Commit times for the bounded set of records landed by retained rounds. */
  readonly roundCommitTimes: ReadonlyMap<string, number>
  readonly commits: readonly SeriesCommit[]
}

export type SeriesEvidenceInput = ExecutionContext & {
  readonly target: AuditTarget
}

function acceptedTiers(
  body: string,
  repository: Repository,
  role: string | null,
): SeriesCommit["acceptedTiers"] {
  try {
    return readFindings(body, repository, role).map(
      (finding) => finding.tier.toUpperCase() as "A" | "B" | "C" | "D",
    )
  } catch {
    return []
  }
}

export function roundCommitKey(repository: Repository, sha: string): string {
  return `${repository}@${sha}`
}

/** Keep commit times only for records named by retained rounds. */
export function retainedRoundCommitTimes(
  rounds: readonly RoundData[],
  logs: Readonly<Record<Repository, readonly LogCommit[]>>,
): ReadonlyMap<string, number> {
  const retained = new Set(
    rounds.flatMap((round) =>
      round.commits.map((commit) =>
        roundCommitKey(commit.repository, commit.sha),
      ),
    ),
  )
  const times = new Map<string, number>()
  for (const [repository, log] of Object.entries(logs) as [
    Repository,
    readonly LogCommit[],
  ][]) {
    for (const commit of log) {
      const key = roundCommitKey(repository, commit.sha)
      if (retained.has(key)) times.set(key, timestamp(commit.committedAt))
    }
  }
  return times
}

async function readRetainedRoundCommitTimes(
  input: ExecutionContext,
  rounds: readonly RoundData[],
): Promise<ReadonlyMap<string, number>> {
  const repositories = ["plan", "repo-edu"] as const
  const entries = await Promise.all(
    repositories.map(async (repository) => {
      const commits = rounds.flatMap((round) =>
        round.commits
          .filter((commit) => commit.repository === repository)
          .map((commit) => commit.sha),
      )
      const root = repository === "plan" ? input.planRoot : input.repoEduRoot
      return [repository, await readCommitTimes(root, commits)] as const
    }),
  )
  return new Map(
    entries.flatMap(([repository, times]) =>
      [...times].map(
        ([sha, committedAt]) =>
          [roundCommitKey(repository, sha), timestamp(committedAt)] as const,
      ),
    ),
  )
}

/** Build one plan's evidence from already-read data and Git logs. */
export function planSeriesEvidence(input: {
  readonly stem: string
  readonly roundKind: RoundKind
  readonly roundData: PlanRoundData
  readonly logs: Readonly<Record<Repository, readonly LogCommit[]>>
}): SeriesEvidence {
  const { roundData } = input
  const allRounds = [
    ...(roundData.planning ?? []),
    ...(roundData.implementation ?? []),
  ]
  const commits = (
    [
      ["plan", input.logs.plan],
      ["repo-edu", input.logs["repo-edu"]],
    ] as const
  )
    .flatMap(([repository, log]) =>
      episodeMembers(log, repository, input.stem)
        .members.toReversed()
        .map((commit): SeriesCommit => {
          const form = planForm(commit.subject)
          const role = form?.role ?? null
          return {
            repository,
            sha: commit.sha,
            committed: new Date(commit.committedAt).toISOString(),
            subject: commit.subject,
            role,
            files: commit.files,
            renames: commit.renames,
            acceptedTiers: acceptedTiers(commit.body, repository, role),
            changesDocument:
              repository === "plan" &&
              commit.files.some(
                (file) =>
                  file === `active/${input.stem}.md` ||
                  file === `active/${input.stem}-widen.md`,
              ),
            ownStem: form?.stem === input.stem,
          }
        }),
    )
    .sort(
      (first, second) =>
        Date.parse(first.committed) - Date.parse(second.committed),
    )
  return {
    roundData: {
      file: roundDataFilename(input.stem, input.roundKind),
      rounds: allRounds,
    },
    roundCommits: new Set(
      allRounds.flatMap((round) => round.commits.map((commit) => commit.sha)),
    ),
    roundCommitTimes: retainedRoundCommitTimes(allRounds, input.logs),
    commits,
  }
}

async function readPlanSeriesEvidence(
  input: ExecutionContext,
  stem: string,
  roundKind: RoundKind,
): Promise<SeriesEvidence> {
  const [roundData, plan, repoEdu] = await Promise.all([
    readPlanRoundData(input.roundRoot, stem),
    readLog(input.planRoot),
    readLog(input.repoEduRoot),
  ])
  return planSeriesEvidence({
    stem,
    roundKind,
    roundData,
    logs: { plan, "repo-edu": repoEdu },
  })
}

async function readCommitSeriesEvidence(
  input: ExecutionContext,
  label: string,
  folder: string,
): Promise<SeriesEvidence> {
  // A series opening on a fresh commit target has no file yet.
  const rounds = await readSeriesRoundData({ roundRoot: folder }, label)
  return {
    roundData: {
      file: roundDataFilename(label, "series"),
      rounds,
    },
    roundCommits: new Set(),
    roundCommitTimes: await readRetainedRoundCommitTimes(input, rounds),
    commits: [],
  }
}

/** Build one file target's series evidence from its active chain's rounds and commit times. */
export function fileAuditSeriesEvidence(input: {
  readonly label: string
  readonly rounds: readonly FileAuditRoundData[]
  readonly roundCommitTimes: ReadonlyMap<string, number>
}): SeriesEvidence {
  return {
    roundData: {
      file: roundDataFilename(input.label, "file"),
      rounds: activeFileAuditChain(input.rounds).rounds,
    },
    roundCommits: new Set(),
    roundCommitTimes: input.roundCommitTimes,
    commits: [],
  }
}

async function readFileAuditSeriesEvidence(
  input: ExecutionContext,
  source: string,
  label: string,
): Promise<SeriesEvidence> {
  const allRounds = await readFileAuditRoundData(input.evidenceRoot, source)
  const rounds = activeFileAuditChain(allRounds).rounds
  return fileAuditSeriesEvidence({
    label,
    rounds,
    roundCommitTimes: await readRetainedRoundCommitTimes(input, rounds),
  })
}

/** Read the retained round data and bounded commit facts used by the series rules. */
export async function readSeriesEvidence(
  input: SeriesEvidenceInput,
): Promise<SeriesEvidence> {
  const { target } = input
  if ("groups" in target)
    return readCommitSeriesEvidence(
      input,
      targetLabel(target),
      targetRoundFolder({ ...input, ...target }),
    )
  if ("source" in target)
    return readFileAuditSeriesEvidence(
      input,
      target.source,
      targetLabel(target),
    )
  return readPlanSeriesEvidence(input, planStem(target.plan), target.roundKind)
}
