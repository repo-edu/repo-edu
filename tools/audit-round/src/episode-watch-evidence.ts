import { execa } from "execa"
import { loadAreaModel } from "../../architecture-check/src/area-model.js"
import { commitShaped } from "./commit-target.js"
import type { ExecutionContext } from "./context.js"
import {
  type ChainEpisodeData,
  type ChainEpisodeInput,
  commitTopic,
  type Episode,
  type EpisodeCommit,
  type EpisodeFinding,
  historyTopic,
  joinedEpisode,
  readChainEpisode,
  stemCommits,
} from "./episode.js"
import { readLog, shortSha } from "./episode-log.js"
import {
  type PlanRoundData,
  planRoundDataFolder,
  readPlanRoundData,
  type StoredSeriesRound,
} from "./round-data-files.js"
import type { RoundFinding } from "./round-data-findings.js"
import type { Repository } from "./subject.js"
import { planStem } from "./target.js"

/** A named topic bypasses reference resolution for the runner's audited plan. */
export type WatchEvidenceInput = ExecutionContext &
  ({ readonly stem: string } | { readonly target?: string })

export type WatchEvidence = {
  readonly evidence: string
  readonly heads: Readonly<Record<Repository, string>>
}

/** Resolve hand-run targets and join both histories only when evidence is requested. */
export async function readWatchEvidence(
  input: WatchEvidenceInput,
): Promise<WatchEvidence> {
  const [plan, repoEdu] = await Promise.all([
    readLog(input.planRoot),
    readLog(input.repoEduRoot),
  ])
  const logs = { plan, "repo-edu": repoEdu }
  let topic: string | null =
    "stem" in input ? input.stem : (stemCommits(logs)[0]?.topic ?? null)
  let anchor: { repository: Repository; sha: string } | undefined
  if ("target" in input && input.target !== undefined) {
    const reference = input.target.replace(/^HEAD-(\d+)$/, "HEAD~$1")
    const repositories: Repository[] = reference.endsWith(".md")
      ? []
      : reference.startsWith("HEAD")
        ? ["repo-edu"]
        : ["repo-edu", "plan"]
    for (const repository of repositories) {
      const result = await execa(
        "git",
        [
          "rev-parse",
          "--verify",
          "--quiet",
          "--end-of-options",
          `${reference}^{commit}`,
        ],
        {
          cwd: repository === "plan" ? input.planRoot : input.repoEduRoot,
          reject: false,
        },
      )
      if (result.exitCode === 0) {
        const log = logs[repository]
        const commit = log.find((commit) => commit.sha === result.stdout)
        if (commit === undefined)
          throw new Error(
            `Episode anchor ${input.target} is not on ${repository}'s history.`,
          )
        topic = commitTopic(commit) ?? historyTopic(log)
        anchor = { repository, sha: commit.sha }
        break
      }
    }
    if (anchor === undefined) {
      if (commitShaped(input.target))
        throw new Error(
          `Cannot resolve episode commit reference: ${input.target}`,
        )
      topic = planStem(input.target)
    }
  }
  const folder = topic === null ? null : await planRoundDataFolder(input, topic)
  const roundData =
    topic === null || folder === null
      ? {}
      : await readPlanRoundData(folder.directory, topic)
  return formatWatchEvidence(
    joinedEpisode(logs, topic, loadAreaModel(input.repoEduRoot).areas, anchor),
    roundData,
  )
}

function shortJoinedSha(sha: string): string {
  const separator = sha.indexOf("@")
  return separator === -1
    ? shortSha(sha)
    : `${sha.slice(0, separator + 1)}${shortSha(sha.slice(separator + 1))}`
}

function findingPrefix(finding: EpisodeFinding): string {
  return finding.text.slice(2, finding.text.indexOf(": "))
}

function watchRuns(runs: Episode["runs"]) {
  return {
    growthPatterns: runs.growthPatterns.map(({ label, commits }) => ({
      label,
      commits: commits.map(shortSha),
    })),
    complexity: runs.complexity.map((commits) => commits.map(shortSha)),
  }
}

function watchCommit(commit: EpisodeCommit) {
  return {
    sha: shortSha(commit.sha),
    date: commit.committedAt.slice(0, 10),
    subject: commit.subject,
    ...(commit.windowStart === null ? {} : { windowStart: commit.windowStart }),
    ...(commit.unreadable === null ? {} : { unreadable: commit.unreadable }),
    findings: commit.findings.map(findingPrefix),
  }
}

function watchRepository(episode: Episode) {
  return {
    repository: episode.repository,
    topic: episode.topic,
    head: episode.head === null ? null : shortSha(episode.head),
    anchor: episode.anchor === null ? null : shortSha(episode.anchor),
    tokens: episode.tokens,
    runs: watchRuns(episode.runs),
    commits: episode.commits.map(watchCommit),
  }
}

function watchRoundFindings(round: StoredSeriesRound): readonly RoundFinding[] {
  if (round.status === "finished")
    return (round.effectiveFindings ?? []).filter(
      (finding) => finding.outcome === "dropped",
    )
  if (round.merge.kind === "finished") return round.merge.entry.findings
  return round.lanes.flatMap((lane) => lane.findings)
}

function watchRound(round: StoredSeriesRound) {
  return {
    target: round.target,
    round: round.round,
    commits: round.landedCommits.map(({ repository, sha }) => ({
      repository,
      sha: shortSha(sha),
    })),
    status: round.status,
    findings: watchRoundFindings(round),
    phases: round.allPhases.map(({ phase, compactions }) => ({
      phase,
      compactions,
    })),
  }
}

function watchRoundData(roundData: PlanRoundData) {
  return {
    ...(roundData.planning === undefined
      ? {}
      : { planning: roundData.planning.map(watchRound) }),
    ...(roundData.implementation === undefined
      ? {}
      : { implementation: roundData.implementation.map(watchRound) }),
  }
}

function watchHeads(
  repositories: readonly ReturnType<typeof watchRepository>[],
): WatchEvidence["heads"] {
  const head = (repository: Repository) => {
    const entry = repositories.find(
      (candidate) => candidate.repository === repository,
    )
    if (entry?.head === null || entry?.head === undefined)
      throw new Error(`Watch evidence has no ${repository} head`)
    return entry.head
  }
  return { "repo-edu": head("repo-edu"), plan: head("plan") }
}

/** Project the one watch snapshot and serialise its evidence; no episode file. */
export function formatWatchEvidence(
  evidence: ReturnType<typeof joinedEpisode>,
  roundData: PlanRoundData = {},
): WatchEvidence {
  const repositories = evidence.repositories.map(watchRepository)
  return {
    evidence: JSON.stringify(
      {
        repositories,
        tokens: evidence.tokens,
        growthPatterns: evidence.growthPatterns.map(({ label, commits }) => ({
          label,
          commits: commits.map(shortJoinedSha),
        })),
        roundData: watchRoundData(roundData),
      },
      null,
      2,
    ),
    heads: watchHeads(repositories),
  }
}

export type ChainWatchContext = {
  readonly seed: {
    readonly name: string
    readonly scope: string
  }
  readonly build: number
}

export type ChainWatchEvidence = {
  readonly evidence: string
  /** Graded Repo Edu copy head matching the selected commits in `evidence`. */
  readonly head: string
}

/**
 * Project one seed-try chain's reduced watch evidence from its selected episode
 * and grouped commit rounds, sharing commit and round compaction rules with
 * plan watches.
 */
export function formatChainWatchEvidence(
  input: ChainEpisodeData & ChainWatchContext,
): ChainWatchEvidence {
  const { episode, rounds, seed, build } = input
  if (episode.topic === null)
    throw new Error("Chain watch evidence has no series label")
  if (episode.head === null)
    throw new Error("Watch evidence has no repo-edu head")
  if (episode.anchor === null)
    throw new Error("Watch evidence has no build anchor")
  const chainRounds = rounds
    .filter((round) => round.target === episode.topic)
    .toSorted((left, right) => left.round - right.round)
  const earlierWatches = chainRounds.flatMap((round) =>
    round.watch === null
      ? []
      : [
          {
            round: round.round,
            grade: round.watch.grade,
            head: shortSha(round.watch.head),
            document: round.watch.document,
          },
        ],
  )
  return {
    evidence: JSON.stringify(
      {
        seed: {
          name: seed.name,
          scope: seed.scope,
        },
        build,
        label: episode.topic,
        repository: episode.repository,
        head: shortSha(episode.head),
        anchor: shortSha(episode.anchor),
        tokens: episode.tokens,
        runs: watchRuns(episode.runs),
        commits: episode.commits.map(watchCommit),
        rounds: chainRounds.map(watchRound),
        earlierWatches,
      },
      null,
      2,
    ),
    head: episode.head,
  }
}

/** Read and project one seed-try chain's reduced watch evidence from disk. */
export async function readChainWatchEvidence(
  input: ChainEpisodeInput & ChainWatchContext,
): Promise<ChainWatchEvidence> {
  const data = await readChainEpisode(input)
  return formatChainWatchEvidence({
    ...data,
    seed: input.seed,
    build: input.build,
  })
}
