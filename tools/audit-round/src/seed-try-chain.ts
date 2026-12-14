import { execa } from "execa"
import { isInterruptedSignal } from "./assistant-process.js"
import {
  advanceCommitTarget,
  type CommitGroup,
  type CommitTarget,
  resolveCommitGroup,
} from "./commit-target.js"
import type { ExecutionContext } from "./context.js"
import { type MovedSeriesFiles, moveSeriesHandoffs } from "./evidence.js"
import type { ModelReleases } from "./feedback.js"
import { auditorText, openingAuditors } from "./judge.js"
import { type RoundFixer, roundFixer, targetAuditors } from "./phase-runs.js"
import { auditorSetting } from "./queue.js"
import type { LandedCommit } from "./round-data.js"
import {
  readSeriesRoundData,
  type StoredCommitRound,
} from "./round-data-files.js"
import { commitTargetLabel } from "./round-paths.js"
import type { RoundResult } from "./round-setup.js"
import type { SeedTryLineCounts, SeedTrySeries } from "./seed-try-records.js"
import {
  chainAssistantMilliseconds,
  countDiffLines,
  keptFindingsByRound,
} from "./seed-try-report.js"
import { type Assistant, listedSeat } from "./selection.js"
import {
  readSeriesEvidence,
  type SeriesEvidence,
  type SeriesEvidenceInput,
} from "./series-evidence.js"
import type { Auditor, Coder, RoundSettings } from "./settings.js"
import { parseSubject } from "./subject.js"

/** Everything a seed-try chain passes to its round executor for one commit round. */
export type SeedTryChainRoundCall = {
  readonly target: CommitTarget
  /** Configured listed auditors for this round, in list order (parallel when two or more). */
  readonly auditors: readonly [Auditor, ...Auditor[]]
  readonly pool: readonly Auditor[]
  readonly fixer: RoundFixer
  /** Rule 3 reason that selected this round's auditors, or null on a parallel opening round. */
  readonly decisionReason: string | null
  /** Zero-based count of rounds already completed in this invocation. */
  readonly completed: number
  readonly maximumAutomaticRounds: number
}

export type SeedTryChainInput = {
  readonly copyContext: ExecutionContext
  readonly tryFolder: string
  readonly startCommit: string
  readonly buildCommit: string
  readonly coder: Coder
  readonly settings: RoundSettings
  readonly releases: Record<Assistant, ModelReleases>
  readonly signal?: AbortSignal
}

export type SeedTryChainDependencies = {
  /** Resolve the build commit inside the chain's worktree copy. */
  readonly resolveBuildGroup?: (
    copyRoot: string,
    buildCommit: string,
  ) => Promise<CommitGroup>
  /** Read this chain's retained commit-series rounds from the try folder. */
  readonly readRounds?: (
    tryFolder: string,
    label: string,
  ) => Promise<readonly StoredCommitRound[]>
  /** Rebuild advancing commit groups from newly landed non-clean commits. */
  readonly advanceTarget?: (
    target: CommitTarget,
    landed: readonly LandedCommit[],
    copyContext: ExecutionContext,
  ) => Promise<CommitTarget>
  /** Read series evidence from the try folder and worktree copy for opening selection. */
  readonly seriesEvidence?: (
    input: SeriesEvidenceInput,
  ) => Promise<SeriesEvidence>
  /** Read unique ordered non-clean Repo Edu fix commits from retained rounds. */
  readonly fixCommitsFrom?: (
    copyRoot: string,
    rounds: readonly StoredCommitRound[],
  ) => Promise<readonly string[]>
  /** Count added source and test lines between `startCommit` and the chain's latest commit. */
  readonly countDiffLines?: (
    copyRoot: string,
    fromCommit: string,
    toCommit: string,
  ) => Promise<SeedTryLineCounts>
  /** Move finished chain handoffs from `active/` into the try folder. */
  readonly moveHandoffs?: (
    roundRoot: string,
    destination: string,
    label: string,
  ) => Promise<MovedSeriesFiles>
  /** Allocate and execute one commit round, writing its round data and series answer. */
  readonly runRound: (
    call: SeedTryChainRoundCall,
  ) => Promise<{ readonly round: RoundResult }>
  /** Persist intermediate and final series state into `try.json`. */
  readonly onProgress?: (series: SeedTrySeries) => Promise<void>
  /** Optional message sink for chain ending lines. */
  readonly message?: (text: string) => Promise<void>
}

async function readCommitSubject(cwd: string, sha: string): Promise<string> {
  return (await execa("git", ["show", "-s", "--format=%s", sha], { cwd }))
    .stdout
}

/**
 * Collect unique Repo Edu fix commits (`C1`) landed across retained rounds in
 * round and commit order, omitting empty clean records (`C2`).
 */
export async function seriesFixCommits(
  copyRoot: string,
  rounds: readonly StoredCommitRound[],
  readSubject: (
    cwd: string,
    sha: string,
  ) => Promise<string> = readCommitSubject,
): Promise<readonly string[]> {
  const ordered = rounds
    .toSorted((left, right) => left.round - right.round)
    .flatMap((round) =>
      round.landedCommits
        .filter((commit) => commit.repository === "repo-edu")
        .map((commit) => commit.sha),
    )
  const unique = [...new Set(ordered)]
  const fixes: string[] = []
  for (const sha of unique) {
    const subject = await readSubject(copyRoot, sha)
    if (parseSubject(subject, "repo-edu").class !== "C2") fixes.push(sha)
  }
  return fixes
}

/**
 * Run one build's automatic commit series in its worktree copy under
 * `STOP-CONDITIONS.md`. Uses `fileAudit.seedTry.auditors` and
 * `fileAudit.seedTry.vetters` through `auditRoles`,
 * `implementationAudit.ruler`, `implementationAudit.merger` (when two or more
 * parallel audit reports hold findings) and the chain's own coder as fixer
 * through `roundFixer`. Keeps runner-written round files and round data in
 * `tryFolder`, never in `active/` or `commits/`, moves any chain handoffs
 * from `active/` into `tryFolder` when the chain finishes and continues a
 * stopped chain on rerun without rebuilding.
 */
export async function runSeedTryChain(
  input: SeedTryChainInput,
  dependencies: SeedTryChainDependencies,
): Promise<SeedTrySeries> {
  const resolveBuildGroup =
    dependencies.resolveBuildGroup ??
    ((copyRoot: string, buildCommit: string) =>
      resolveCommitGroup(
        { repository: "repo-edu", references: [buildCommit] },
        copyRoot,
      ))
  const readRounds =
    dependencies.readRounds ??
    ((tryFolder: string, label: string) =>
      readSeriesRoundData({ roundRoot: tryFolder }, label))
  const advanceTarget =
    dependencies.advanceTarget ??
    ((
      target: CommitTarget,
      landed: readonly LandedCommit[],
      copyContext: ExecutionContext,
    ) => advanceCommitTarget(target, landed, copyContext))
  const seriesEvidence = dependencies.seriesEvidence ?? readSeriesEvidence
  const fixCommitsFrom = dependencies.fixCommitsFrom ?? seriesFixCommits
  const diffLines = dependencies.countDiffLines ?? countDiffLines
  const moveHandoffs = dependencies.moveHandoffs ?? moveSeriesHandoffs

  const buildGroup = await resolveBuildGroup(
    input.copyContext.repoEduRoot,
    input.buildCommit,
  )
  let target: CommitTarget = {
    roundKind: "implementation",
    originalGroups: [buildGroup],
    groups: [buildGroup],
    seedTry: {
      roundFolder: input.tryFolder,
      coder: input.coder,
    },
  }
  const label = commitTargetLabel(target)
  const classAuditors = targetAuditors(target, input.settings)
  if (classAuditors.length === 0)
    throw new Error("fileAudit.seedTry.auditors must list at least one auditor")
  const allAuditors: readonly [Auditor, ...Auditor[]] = [
    classAuditors[0],
    ...classAuditors.slice(1),
  ]
  const poolAuditors = classAuditors.map((auditor) =>
    auditorSetting(listedSeat(auditor), input.releases, input.settings),
  )
  const fixer = roundFixer(target, null, input.settings)
  const auditorFor = (chosen: Auditor): Auditor => {
    const index = poolAuditors.findIndex(
      (auditor) => auditorText(auditor) === auditorText(chosen),
    )
    if (index === -1)
      throw new Error(
        `The series rules chose ${auditorText(chosen)}, which fileAudit.seedTry.auditors does not hold`,
      )
    return classAuditors[index]
  }
  const auditorsFor = (
    chosen: readonly [Auditor, ...Auditor[]],
  ): readonly [Auditor, ...Auditor[]] =>
    chosen.map(auditorFor) as [Auditor, ...Auditor[]]

  const snapshot = async (
    rounds: readonly StoredCommitRound[],
    state: Pick<SeedTrySeries, "status" | "ending" | "reason">,
  ): Promise<SeedTrySeries> => {
    const commits = [
      ...(await fixCommitsFrom(input.copyContext.repoEduRoot, rounds)),
    ]
    const endCommit = commits.at(-1) ?? input.buildCommit
    const lines = await diffLines(
      input.copyContext.repoEduRoot,
      input.startCommit,
      endCommit,
    )
    return {
      ...state,
      label,
      commits,
      rounds: rounds.filter((round) => round.status === "finished").length,
      findingsByRound: [...keptFindingsByRound(rounds)],
      lines,
      milliseconds: chainAssistantMilliseconds(rounds),
    }
  }

  const finishSeries = async (
    rounds: readonly StoredCommitRound[],
    ending: "complete" | "limit",
    reason: string,
  ): Promise<SeedTrySeries> => {
    const finished = await snapshot(rounds, {
      status: "finished",
      ending,
      reason,
    })
    await moveHandoffs(input.copyContext.roundRoot, input.tryFolder, label)
    await dependencies.onProgress?.(finished)
    return finished
  }

  const initialRounds = await readRounds(input.tryFolder, label)
  const latestInitial = initialRounds
    .toSorted((left, right) => left.round - right.round)
    .at(-1)
  if (
    latestInitial?.status === "finished" &&
    latestInitial.answer?.judge.answer === "stop"
  ) {
    return finishSeries(
      initialRounds,
      "complete",
      latestInitial.answer.judge.reason,
    )
  }

  const retainedCommits = initialRounds.flatMap((round) => round.landedCommits)
  if (retainedCommits.length > 0)
    target = await advanceTarget(target, retainedCommits, input.copyContext)

  let decisionReason: string | null = null
  let auditors: readonly [Auditor, ...Auditor[]]
  if (initialRounds.length > 0) {
    const evidence = await seriesEvidence({
      ...input.copyContext,
      target,
    })
    const opening = openingAuditors(evidence, label, poolAuditors)
    decisionReason = opening.reason
    auditors = auditorsFor(opening.answer)
  } else {
    auditors = allAuditors
  }

  await dependencies.onProgress?.(
    await snapshot(initialRounds, {
      status: "in-progress",
      ending: null,
      reason: null,
    }),
  )

  let completed = 0
  for (;;) {
    if (input.signal?.aborted === true) {
      const latestRounds = await readRounds(input.tryFolder, label)
      const interrupted = await snapshot(latestRounds, {
        status: "interrupted",
        ending: null,
        reason: null,
      })
      await dependencies.onProgress?.(interrupted)
      return interrupted
    }

    const { round } = await dependencies.runRound({
      target,
      auditors,
      pool: poolAuditors,
      fixer,
      decisionReason,
      completed,
      maximumAutomaticRounds: input.settings.maximumAutomaticRounds,
    })
    completed += 1
    const latestRounds = await readRounds(input.tryFolder, label)

    if (round.status !== "finished") {
      const interrupted =
        round.status === "failed" && isInterruptedSignal(input.signal)
      const stopped = await snapshot(latestRounds, {
        status:
          round.status === "awaiting-ruling"
            ? "awaiting-ruling"
            : interrupted
              ? "interrupted"
              : "failed",
        ending: null,
        reason: round.status === "failed" && !interrupted ? round.reason : null,
      })
      await dependencies.onProgress?.(stopped)
      await dependencies.message?.(
        round.status === "awaiting-ruling"
          ? `Chain ${label}: stopped because this round required your ruling.`
          : interrupted
            ? `Chain ${label}: interrupted.`
            : `Chain ${label}: stopped because this round failed.`,
      )
      return stopped
    }

    const decision = round.decision
    if (decision === null)
      throw new Error(`Chain ${label} finished a round without a series answer`)
    if (decision.answer === "settle" || decision.answer === "ready")
      throw new Error(
        `Chain ${label} returned the plan-only ${decision.answer} answer`,
      )
    if (decision.answer === "stop") {
      const finished = await finishSeries(
        latestRounds,
        "complete",
        decision.reason,
      )
      await dependencies.message?.(
        `Chain ${label}: automatic auditor series stopped after ${completed} round${completed === 1 ? "" : "s"}. ${decision.reason}`,
      )
      return finished
    }
    if (completed >= input.settings.maximumAutomaticRounds) {
      const reason = `Automatic auditor series reached its maximum of ${input.settings.maximumAutomaticRounds} round${input.settings.maximumAutomaticRounds === 1 ? "" : "s"}.`
      const limited = await finishSeries(latestRounds, "limit", reason)
      await dependencies.message?.(`Chain ${label}: ${reason}`)
      return limited
    }

    await dependencies.onProgress?.(
      await snapshot(latestRounds, {
        status: "in-progress",
        ending: null,
        reason: null,
      }),
    )
    target = await advanceTarget(target, round.commits, input.copyContext)
    auditors = auditorsFor(decision.answer)
    decisionReason = decision.reason
  }
}
