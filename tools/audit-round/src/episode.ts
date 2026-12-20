import { loadAreaModel } from "../../architecture-check/src/area-model.js"
import {
  checkFindingTotals,
  repeatedGrowthPatterns,
  runEvidence,
  tokenCounts,
} from "./episode-facts.js"
import { type LogCommit, readLog } from "./episode-log.js"
import { errorMessage } from "./feedback.js"
import { type Finding, readFindings } from "./findings.js"
import {
  readSeriesRoundData,
  type StoredCommitRound,
} from "./round-data-files.js"
import {
  looseRole,
  parseSubject,
  planForm,
  type Repository,
  type Subject,
  seriesLabel,
} from "./subject.js"

export type Area = {
  readonly id: string
  readonly kind: string
  readonly splitFrom?: string
}

export type EpisodeFinding = Finding & {
  readonly areas: readonly string[]
  readonly resolvedCovers: readonly string[]
}

export type EpisodeCommit = LogCommit & {
  readonly parsed: Subject | null
  readonly findings: readonly EpisodeFinding[]
  readonly unreadable: string | null
  /** Candidates only. The watch decides whether a redesign retires a shape. */
  readonly windowStart: "redesign" | "widening" | null
}

export type Episode = {
  readonly repository: Repository
  readonly topic: string | null
  readonly head: string | null
  readonly anchor: string | null
  readonly history: readonly string[]
  readonly commits: readonly EpisodeCommit[]
  readonly tokens: ReturnType<typeof tokenCounts>
  readonly runs: ReturnType<typeof runEvidence>
}

export function commitTopic(commit: LogCommit): string | null {
  return planForm(commit.subject)?.stem ?? null
}

export function historyTopic(log: readonly LogCommit[]): string | null {
  return log.map(commitTopic).find((topic) => topic !== null) ?? null
}

/** Every stem commit in both histories, newest commit date first. */
export function stemCommits(
  logs: Readonly<Record<Repository, readonly LogCommit[]>>,
): {
  readonly repository: Repository
  readonly commit: LogCommit
  readonly topic: string
}[] {
  return (["repo-edu", "plan"] as const)
    .flatMap((repository) =>
      logs[repository].flatMap((commit) => {
        const topic = commitTopic(commit)
        return topic === null ? [] : [{ repository, commit, topic }]
      }),
    )
    .sort(
      (first, second) =>
        Date.parse(second.commit.committedAt) -
        Date.parse(first.commit.committedAt),
    )
}

export function sameHead(sha: string, head: string): boolean {
  return sha.startsWith(head) || head.startsWith(sha)
}

function resolveArea(
  id: string,
  kind: string,
  areas: readonly Area[],
): string[] {
  if (areas.some((area) => area.id === id && area.kind === kind)) return [id]
  return [
    ...new Set(
      areas
        .filter((area) => area.kind === kind && area.splitFrom === id)
        .map((area) => area.id),
    ),
  ]
}

function resolveFinding(
  finding: Finding,
  areas: readonly Area[],
): EpisodeFinding {
  const primary =
    finding.location.key === "area" ? finding.location.value : null
  const resolved =
    primary === null ? [] : resolveArea(primary, "partition", areas)
  return {
    ...finding,
    areas: resolved,
    resolvedCovers: [
      ...new Set(
        finding.covers.flatMap((id) => resolveArea(id, "cover", areas)),
      ),
    ],
  }
}

function readCommit(
  commit: LogCommit,
  repository: Repository,
  areas: readonly Area[],
): EpisodeCommit {
  let parsed: Subject | null = null
  try {
    parsed = parseSubject(commit.subject, repository)
  } catch {
    /* Loose form still scopes older subjects. */
  }
  let findings: EpisodeFinding[] = []
  let unreadable: string | null = null
  try {
    findings = readFindings(
      commit.body,
      repository,
      parsed?.form?.role ?? looseRole(commit.subject),
    ).map((finding) => resolveFinding(finding, areas))
    checkFindingTotals(parsed, findings)
  } catch (error) {
    findings = []
    unreadable = errorMessage(error)
  }
  const windowStart =
    repository === "repo-edu" &&
    commit.files.length > 0 &&
    parsed?.kind?.conventional === "redesign"
      ? "redesign"
      : repository === "plan" &&
          commit.renames.some(
            ({ from, to }) =>
              from.endsWith(".md") && to === `${from.slice(0, -3)}-widen.md`,
          )
        ? "widening"
        : null
  return {
    ...commit,
    parsed,
    findings,
    unreadable,
    windowStart,
  }
}

function buildEpisode(input: {
  readonly repository: Repository
  readonly topic: string | null
  readonly head: string | null
  readonly anchor: string | null
  readonly history: readonly string[]
  readonly members: readonly LogCommit[]
  readonly areas: readonly Area[]
  readonly trendFilter?: (commit: EpisodeCommit) => boolean
}): Episode {
  const commits = input.members.map((commit) =>
    readCommit(commit, input.repository, input.areas),
  )
  const trendCommits =
    input.trendFilter === undefined
      ? commits
      : commits.filter(input.trendFilter)
  return {
    repository: input.repository,
    topic: input.topic,
    head: input.head,
    anchor: input.anchor,
    history: input.history,
    commits,
    tokens: tokenCounts(trendCommits.flatMap((commit) => commit.findings)),
    runs: runEvidence(trendCommits),
  }
}

/** One repository's membership and facts. It neither grades nor stores the episode. */
export function computeEpisode(
  log: readonly LogCommit[],
  repository: Repository,
  topic: string | null,
  areas: readonly Area[],
  explicitAnchor?: string,
): Episode {
  const { anchor, members } = episodeMembers(
    log,
    repository,
    topic,
    explicitAnchor,
  )
  return buildEpisode({
    repository,
    topic,
    head: log[0]?.sha ?? null,
    anchor: log[anchor]?.sha ?? null,
    history: log.map((commit) => commit.sha),
    members,
    areas,
  })
}

/**
 * Select one seed-try chain's history from its copy's Git log: the original
 * build commit and every distinct Repo Edu commit landed by this label's
 * grouped rounds on the copy's history at or after the build. Unrelated
 * intervening commits, other chains and commits before the build are excluded.
 */
export function chainMembers(
  log: readonly LogCommit[],
  label: string,
  buildCommit: string,
  rounds: readonly StoredCommitRound[],
): {
  readonly anchor: number
  readonly history: readonly string[]
  readonly members: readonly LogCommit[]
} {
  const anchor = log.findIndex((commit) => sameHead(commit.sha, buildCommit))
  if (anchor === -1)
    throw new Error(
      `Episode anchor ${buildCommit} is not on repo-edu's history.`,
    )
  const sinceAnchor = log.slice(0, anchor + 1)
  const landedShas = [
    ...new Set(
      rounds
        .filter((round) => round.target === label)
        .flatMap((round) =>
          round.landedCommits
            .filter((commit) => commit.repository === "repo-edu")
            .map((commit) => commit.sha),
        ),
    ),
  ]
  const members = sinceAnchor.filter(
    (commit) =>
      sameHead(commit.sha, buildCommit) ||
      landedShas.some((sha) => sameHead(commit.sha, sha)),
  )
  return {
    anchor,
    history: sinceAnchor.map((commit) => commit.sha),
    members,
  }
}

/**
 * Whether a chain member is an audit correction of `label`, excluding the
 * initial build anchor, clean records and foreign series commits.
 */
export function isChainCorrection(
  commit: EpisodeCommit,
  label: string,
  buildCommit: string | null,
): boolean {
  if (buildCommit !== null && sameHead(commit.sha, buildCommit)) return false
  if (seriesLabel(commit.subject) !== label) return false
  return commit.parsed === null || commit.parsed.class === "C1"
}

/**
 * Build one seed-try chain's episode from its copy's Git history, grouped
 * commit rounds and current area model, sharing finding reads and episode facts
 * with plan episodes. Keeps the build commit in `commits` as context while
 * deriving `tokens` and `runs` from this chain's audit corrections alone.
 */
export function computeChainEpisode(
  log: readonly LogCommit[],
  label: string,
  buildCommit: string,
  rounds: readonly StoredCommitRound[],
  areas: readonly Area[],
): Episode {
  const { anchor, history, members } = chainMembers(
    log,
    label,
    buildCommit,
    rounds,
  )
  return buildEpisode({
    repository: "repo-edu",
    topic: label,
    head: history[0] ?? null,
    anchor: log[anchor]?.sha ?? null,
    history,
    members,
    areas,
    trendFilter: (commit) => isChainCorrection(commit, label, buildCommit),
  })
}

/**
 * Select one episode's commits without deriving watch-only finding facts. The
 * series rules use the same membership as the watch with their smaller facts.
 */
export function episodeMembers(
  log: readonly LogCommit[],
  repository: Repository,
  topic: string | null,
  explicitAnchor?: string,
): {
  readonly anchor: number
  readonly members: readonly LogCommit[]
} {
  const named = log.filter(
    (commit) => topic !== null && commitTopic(commit) === topic,
  )
  const artifacts = new Set(named.flatMap((commit) => commit.files))
  const anchor =
    explicitAnchor === undefined
      ? topic === null
        ? log.length - 1
        : log.findLastIndex((commit) => commitTopic(commit) === topic)
      : log.findIndex((commit) => sameHead(commit.sha, explicitAnchor))
  if (explicitAnchor !== undefined && anchor === -1)
    throw new Error(
      `Episode anchor ${explicitAnchor} is not on ${repository}'s history.`,
    )
  return {
    anchor,
    members: log
      .slice(0, anchor + 1)
      .filter(
        (commit) =>
          topic === null ||
          commitTopic(commit) === topic ||
          commit.files.some((file) => artifacts.has(file)),
      ),
  }
}

/** Join by topic, preserving each repository's anchor and chronological order. */
export function joinedEpisode(
  logs: Readonly<Record<Repository, readonly LogCommit[]>>,
  topic: string | null,
  areas: readonly Area[],
  anchor?: { readonly repository: Repository; readonly sha: string },
) {
  const repositories = (["plan", "repo-edu"] as const).map((repository) =>
    computeEpisode(
      logs[repository],
      repository,
      topic,
      areas,
      anchor?.repository === repository ? anchor.sha : undefined,
    ),
  )
  const commits = repositories.flatMap((episode) =>
    episode.commits.map((commit) => ({
      sha: `${episode.repository}@${commit.sha}`,
      findings: commit.findings,
    })),
  )
  return {
    topic,
    repositories,
    tokens: tokenCounts(commits.flatMap((commit) => commit.findings)),
    growthPatterns: repeatedGrowthPatterns(commits),
  }
}

export async function readEpisode(
  cwd: string,
  repository: Repository,
  topic: string | undefined,
  repoEduRoot: string,
): Promise<Episode> {
  const log = await readLog(cwd)
  // A finished fix may have changed the model since this runner started.
  return computeEpisode(
    log,
    repository,
    topic ?? historyTopic(log),
    loadAreaModel(repoEduRoot).areas,
  )
}

export type ChainEpisodeInput = {
  /** The build's worktree copy of Repo Edu, supplying Git history and its area model. */
  readonly copyRoot: string
  /** The try folder holding `<label>-rounds.json`. */
  readonly tryFolder: string
  /** The original commit-series label identifying this chain. */
  readonly label: string
  /** The build commit anchoring this chain in the copy. */
  readonly buildCommit: string
}

export type ChainEpisodeData = {
  readonly episode: Episode
  readonly rounds: readonly StoredCommitRound[]
}

/**
 * Read one seed-try chain's episode and grouped rounds from its worktree copy
 * and try folder. Uses the copy's current area model and bounds Git history to
 * the build commit so glance and watch share one selection and head.
 */
export async function readChainEpisode(
  input: ChainEpisodeInput,
): Promise<ChainEpisodeData> {
  const [log, rounds] = await Promise.all([
    readLog(input.copyRoot, { from: input.buildCommit }),
    readSeriesRoundData({ roundRoot: input.tryFolder }, input.label),
  ])
  // A finished fix may have changed the copy's area model since this runner started.
  return {
    episode: computeChainEpisode(
      log,
      input.label,
      input.buildCommit,
      rounds,
      loadAreaModel(input.copyRoot).areas,
    ),
    rounds,
  }
}
