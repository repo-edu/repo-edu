import { dirname } from "node:path"
import type { ExecutionContext } from "./context.js"
import { readLog } from "./episode-log.js"
import { auditorText, decideSeries } from "./judge.js"
import type {
  CommitRoundData,
  ComputedSeriesDecision,
  ImplementationRoundData,
  PlanningRoundData,
  SeriesDecision,
} from "./round-data.js"
import {
  type RetainedPlanRoundData,
  readAllCommitRoundData,
  readAllPlanRoundData,
  type StoredSeriesRound,
} from "./round-data-files.js"
import { seriesArchiveRoot } from "./round-paths.js"
import {
  planSeriesEvidence,
  retainedRoundCommitTimes,
  type SeriesEvidence,
} from "./series-evidence.js"
import type { Auditor } from "./settings.js"

const baselineBefore = "2026-11-08T18:53:13Z"
const legacyPool: readonly Auditor[] = [
  {
    assistant: "claude",
    model: "claude-opus-5-5",
    effort: "high",
  },
  { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
]
const legacySettledRounds = new Set([
  "audit-range-series-plan/4",
  "open-deferrals-plan/1",
  "two-repo-commit-audits-plan/2",
  "watch-evidence-plan/2",
  "watch-evidence-plan/4",
  "watch-evidence-plan/5",
  "watch-evidence-plan/6",
  "watch-evidence-plan/7",
  "watch-evidence-plan/8",
  "watch-evidence-plan/9",
  "watch-evidence-plan/10",
  "watch-evidence-plan/12",
])

export type ReplayRow = {
  readonly stem: string
  readonly target: string
  readonly round: number
  readonly phase: "widening" | "detailing" | "implementation" | "commit"
  readonly started: string
  readonly computed: ComputedSeriesDecision
  readonly stored: SeriesDecision
  readonly nextFindings: string
  readonly matches: boolean
}

function retainedFile(
  files: readonly RetainedPlanRoundData[],
  kind: "planning",
): Extract<RetainedPlanRoundData, { readonly kind: "planning" }> | undefined
function retainedFile(
  files: readonly RetainedPlanRoundData[],
  kind: "implementation",
):
  | Extract<RetainedPlanRoundData, { readonly kind: "implementation" }>
  | undefined
function retainedFile(
  files: readonly RetainedPlanRoundData[],
  kind: RetainedPlanRoundData["kind"],
): RetainedPlanRoundData | undefined {
  const matches = files.filter((file) => file.kind === kind)
  if (matches.length > 1)
    throw new Error(
      `More than one ${kind} round data file exists in ${dirname(matches[0]?.file ?? "")}`,
    )
  return matches[0]
}

function planEpisodes(
  files: readonly RetainedPlanRoundData[],
): readonly (readonly RetainedPlanRoundData[])[] {
  const episodes = new Map<string, RetainedPlanRoundData[]>()
  for (const file of files) {
    const key = `${dirname(file.file)}\0${file.stem}`
    const episode = episodes.get(key)
    if (episode === undefined) episodes.set(key, [file])
    else episode.push(file)
  }
  return [...episodes.values()].toSorted(
    (first, second) => first[0]?.file.localeCompare(second[0]?.file ?? "") ?? 0,
  )
}

function timestamp(value: string): number {
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed))
    throw new Error(`Invalid replay timestamp: ${value}`)
  return parsed
}

/**
 * The answer's own entry phases before `judge` bound the decision time without
 * summing parallel lanes or parallel vetters side by side, so a settle or
 * ready marker landing right after the answer stays after the decision time.
 */
function decisionTime(
  round: StoredSeriesRound,
  answer: NonNullable<StoredSeriesRound["answer"]>,
): number {
  const { phases } = answer.entry
  const judgeAt = phases.findIndex((phase) => phase.phase === "judge")
  const earlier = judgeAt === -1 ? phases : phases.slice(0, judgeAt)
  let vetMax = 0
  let serial = 0
  for (const phase of earlier) {
    if (phase.phase === "vet") vetMax = Math.max(vetMax, phase.milliseconds)
    else serial += phase.milliseconds
  }
  return timestamp(round.started) + serial + vetMax
}

function markLanesInProgress<
  R extends PlanningRoundData | ImplementationRoundData | CommitRoundData,
>(lanes: readonly [R, ...R[]]): readonly [R, ...R[]] {
  return lanes.map((lane) => ({ ...lane, status: "in-progress" as const })) as [
    R,
    ...R[],
  ]
}

function markMergeInProgress<M extends StoredSeriesRound["merge"]>(
  merge: M,
): M {
  return merge.kind === "none"
    ? merge
    : ({
        ...merge,
        entry: { ...merge.entry, status: "in-progress" as const },
      } as M)
}

function replayCurrent(round: StoredSeriesRound): StoredSeriesRound {
  if (round.kind === "implementation")
    return {
      ...round,
      status: "in-progress",
      lanes: markLanesInProgress(round.lanes),
      merge: markMergeInProgress(round.merge),
    }
  if (round.kind === "commit")
    return {
      ...round,
      status: "in-progress",
      lanes: markLanesInProgress(round.lanes),
      merge: markMergeInProgress(round.merge),
    }
  const lanes = markLanesInProgress(round.lanes)
  const merge = markMergeInProgress(round.merge)
  if (round.lanes[0].phase !== "widening")
    return { ...round, status: "in-progress", lanes, merge }
  const lines =
    round.settlingLines.kind === "fix"
      ? [round.settlingLines.line]
      : round.settlingLines.lines
  if (lines.every((line) => /^(settle|keep open)\. \S.*$/.test(line)))
    return { ...round, status: "in-progress", lanes, merge }
  const key = `${round.target}/${round.round}`
  if (!legacySettledRounds.has(key))
    throw new Error(`No replay reading exists for legacy settling value ${key}`)
  const legacySettling =
    "settle. The completed legacy round left no shape question open."
  return {
    ...round,
    status: "in-progress",
    lanes: lanes.map((lane) => ({ ...lane, settling: legacySettling })) as [
      PlanningRoundData,
      ...PlanningRoundData[],
    ],
    merge:
      merge.kind === "none"
        ? merge
        : {
            ...merge,
            entry: { ...merge.entry, settling: legacySettling },
          },
    settlingLines:
      round.settlingLines.kind === "fix"
        ? { kind: "fix", line: legacySettling }
        : {
            kind: "lanes",
            lines: lanes.map(() => legacySettling) as [string, ...string[]],
          },
  }
}

function historicalEvidence(
  evidence: SeriesEvidence,
  round: StoredSeriesRound,
  answer: NonNullable<StoredSeriesRound["answer"]>,
): SeriesEvidence {
  const current = replayCurrent(round)
  const currentCommits = new Set(
    round.landedCommits.map((commit) => commit.sha),
  )
  const before = decisionTime(round, answer)
  return {
    roundData: {
      file: evidence.roundData.file,
      rounds: evidence.roundData.rounds
        .filter(
          (candidate) =>
            timestamp(candidate.started) <= timestamp(round.started),
        )
        .map((candidate) =>
          candidate.target === round.target && candidate.round === round.round
            ? current
            : candidate,
        ),
    },
    roundCommits: evidence.roundCommits,
    roundCommitTimes: evidence.roundCommitTimes,
    commits: evidence.commits.filter(
      (commit) =>
        timestamp(commit.committed) <= before || currentCommits.has(commit.sha),
    ),
  }
}

function legacyLanes<
  R extends PlanningRoundData | ImplementationRoundData | CommitRoundData,
>(lanes: readonly [R, ...R[]]): readonly [R, ...R[]] {
  return lanes.map((lane) => {
    const entry = legacyPool.find(
      (auditor) => auditor.assistant === lane.auditor.assistant,
    )
    return entry === undefined
      ? lane
      : {
          ...lane,
          auditor: {
            ...lane.auditor,
            seat: { model: entry.model, effort: entry.effort },
          },
        }
  }) as [R, ...R[]]
}

/**
 * An answer without a stored auditor list ran when its rules counted reads per
 * assistant and its auditors rotated across models, so each round reads as its
 * assistant's legacy listed auditor.
 */
function legacyReads(evidence: SeriesEvidence): SeriesEvidence {
  return {
    ...evidence,
    roundData: {
      ...evidence.roundData,
      rounds: evidence.roundData.rounds.map((round) => {
        if (round.kind === "planning")
          return { ...round, lanes: legacyLanes(round.lanes) }
        if (round.kind === "implementation")
          return { ...round, lanes: legacyLanes(round.lanes) }
        return { ...round, lanes: legacyLanes(round.lanes) }
      }),
    },
  }
}

function sameAuditor(
  first: Auditor,
  second: Auditor,
  hasStoredPool: boolean,
): boolean {
  return hasStoredPool
    ? first.assistant === second.assistant &&
        first.model === second.model &&
        first.effort === second.effort
    : first.assistant === second.assistant
}

function isAuditorList(
  value: ComputedSeriesDecision | SeriesDecision,
): value is readonly [Auditor, ...Auditor[]] | Auditor[] {
  return Array.isArray(value)
}

/**
 * Match a computed series decision against a stored one. Stop, settle and
 * ready match directly. A stored one-auditor answer from a sequential series
 * matches a computed set when the set holds that entry; a stored auditor set
 * matches when both sets hold the same auditors in list order.
 */
export function replayAnswersMatch(
  computed: ComputedSeriesDecision | SeriesDecision,
  stored: SeriesDecision,
  hasStoredPool: boolean,
): boolean {
  if (typeof computed === "string" || typeof stored === "string")
    return computed === stored
  const computedSet: readonly Auditor[] = isAuditorList(computed)
    ? computed
    : [computed]
  if (!isAuditorList(stored))
    return computedSet.some((entry) =>
      sameAuditor(entry, stored, hasStoredPool),
    )
  return (
    computedSet.length === stored.length &&
    computedSet.every((entry, index) =>
      sameAuditor(entry, stored[index], hasStoredPool),
    )
  )
}

function findings(round: StoredSeriesRound | undefined): string {
  if (round === undefined) return "no next round"
  if (round.effectiveFindings === null) return "unmerged"
  const counts = new Map<string, number>()
  for (const finding of round.effectiveFindings)
    if (finding.outcome === "kept" || finding.outcome === "unmatched") {
      const tier = finding.finalTier ?? finding.tier
      counts.set(tier, (counts.get(tier) ?? 0) + 1)
    }
  const text = ["A", "B", "C", "D"]
    .flatMap((tier) => {
      const count = counts.get(tier)
      return count === undefined ? [] : [`${tier}${count}`]
    })
    .join("")
  return text || "none"
}

function answerText(answer: ComputedSeriesDecision | SeriesDecision): string {
  if (typeof answer === "string") return answer
  return isAuditorList(answer)
    ? answer.map(auditorText).join(", ")
    : auditorText(answer)
}

function phase(round: StoredSeriesRound): ReplayRow["phase"] {
  if (round.kind === "commit") return "commit"
  if (round.kind === "planning") return round.lanes[0].phase
  return "implementation"
}

function appendRows(
  rows: ReplayRow[],
  stem: string,
  rounds: readonly StoredSeriesRound[],
  evidence: SeriesEvidence,
): void {
  for (const round of rounds) {
    const { answer } = round
    if (answer === null) continue
    const historical = historicalEvidence(evidence, round, answer)
    const computed = decideSeries(
      answer.pool === undefined ? legacyReads(historical) : historical,
      { target: round.target, round: round.round },
      answer.pool ?? legacyPool,
    ).answer
    const stored = answer.judge.answer
    const next = rounds
      .filter(
        (candidate) =>
          candidate.target === round.target &&
          timestamp(candidate.started) > timestamp(round.started),
      )
      .toSorted(
        (first, second) => timestamp(first.started) - timestamp(second.started),
      )[0]
    rows.push({
      stem,
      target: round.target,
      round: round.round,
      phase: phase(round),
      started: round.started,
      computed,
      stored,
      nextFindings: findings(next),
      matches: replayAnswersMatch(computed, stored, answer.pool !== undefined),
    })
  }
}

/** Replay every retained automatic-series answer against the current fixed rules. */
export async function replayRows(
  roots: ExecutionContext,
): Promise<readonly ReplayRow[]> {
  const [files, seriesFiles, plan, repoEdu] = await Promise.all([
    readAllPlanRoundData(roots),
    readAllCommitRoundData(roots, seriesArchiveRoot(roots.evidenceRoot)),
    readLog(roots.planRoot),
    readLog(roots.repoEduRoot),
  ])
  const rows: ReplayRow[] = []
  for (const episode of planEpisodes(files)) {
    const stem = episode[0]?.stem
    if (stem === undefined) continue
    const planning = retainedFile(episode, "planning")
    const implementation = retainedFile(episode, "implementation")
    const roundData = {
      ...(planning === undefined ? {} : { planning: planning.rounds }),
      ...(implementation === undefined
        ? {}
        : { implementation: implementation.rounds }),
    }
    for (const file of [planning, implementation]) {
      if (file === undefined) continue
      const evidence = planSeriesEvidence({
        stem,
        roundKind: file.kind,
        roundData,
        logs: { plan, "repo-edu": repoEdu },
      })
      appendRows(rows, stem, file.rounds, evidence)
    }
  }
  for (const file of seriesFiles) {
    appendRows(rows, file.label, file.rounds, {
      roundData: { file: file.file, rounds: file.rounds },
      roundCommits: new Set(),
      roundCommitTimes: retainedRoundCommitTimes(file.rounds, {
        plan,
        "repo-edu": repoEdu,
      }),
      commits: [],
    })
  }
  return rows.toSorted(
    (first, second) =>
      timestamp(first.started) - timestamp(second.started) ||
      first.target.localeCompare(second.target) ||
      first.round - second.round,
  )
}

function totals(rows: readonly ReplayRow[], includeSeries: boolean): string[] {
  const phases: readonly (ReplayRow["phase"] | "all")[] = [
    "widening",
    "detailing",
    "implementation",
    ...(includeSeries ? (["commit"] as const) : []),
    "all",
  ]
  return phases.map((phase) => {
    const selected =
      phase === "all" ? rows : rows.filter((row) => row.phase === phase)
    const matches = selected.filter((row) => row.matches).length
    return `| ${phase} | ${selected.length} | ${matches} | ${selected.length - matches} |`
  })
}

function inFixedCorpus(row: ReplayRow): boolean {
  return (
    row.phase !== "commit" && timestamp(row.started) < timestamp(baselineBefore)
  )
}

function cell(value: string): string {
  return value.replaceAll("|", "\\|")
}

/** Format the complete ordinary replay and the fixed published corpus. */
export function formatReplay(rows: readonly ReplayRow[]): string {
  const fixed = rows.filter(inFixedCorpus)
  return [
    "# Automatic-series replay",
    "",
    "| Target | Round | Phase | Corpus | Rules | Stored | Next findings | Result |",
    "| --- | ---: | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${cell(row.target)} | ${row.round} | ${row.phase} | ${inFixedCorpus(row) ? "fixed" : "ordinary only"} | ${cell(answerText(row.computed))} | ${cell(answerText(row.stored))} | ${row.nextFindings} | ${row.matches ? "match" : "difference"} |`,
    ),
    "",
    "## Ordinary totals",
    "",
    "| Phase | Answers | Matches | Differences |",
    "| --- | ---: | ---: | ---: |",
    ...totals(rows, true),
    "",
    `## Fixed corpus before ${baselineBefore}`,
    "",
    "| Phase | Answers | Matches | Differences |",
    "| --- | ---: | ---: | ---: |",
    ...totals(fixed, false),
  ].join("\n")
}

export async function replayReport(roots: ExecutionContext): Promise<string> {
  return formatReplay(await replayRows(roots))
}
