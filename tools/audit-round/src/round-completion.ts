import { errorMessage } from "./feedback.js"
import type { FileTarget } from "./file-target.js"
import type { WatchGrade } from "./glance.js"
import { decideSeries } from "./judge.js"
import {
  type RoundPhases,
  roundPhases,
  targetAuditLevel,
  watchPhase,
} from "./phase-runs.js"
import {
  type LandedCommit,
  type RoundAccount,
  roundDataIdentity,
  type SeriesAnswer,
} from "./round-data.js"
import type {
  DeferralChainOutcome,
  RoundDependencies,
} from "./round-dependencies.js"
import { transcriptNameStart } from "./round-paths.js"
import {
  type FailedRound,
  phaseContext,
  type RoundFailure,
  type RoundInput,
  type RoundResult,
} from "./round-setup.js"
import { noOverride } from "./selection.js"
import type { Auditor, RoundSettings } from "./settings.js"
import { planPhase, planStem, type RoundContext } from "./target.js"

/**
 * The watch that follows a round. It reads the Git record and retained round
 * data, never the round's reports or transcript. The glance decides from the
 * log and the watch's own history alone, and the watch grounds itself in the
 * code the log points at. The glance exists because the watch is expensive and
 * most rounds do not move the record far enough to change its reading;
 * `glance.ts` owns its rule.
 *
 * Only a round that finished runs it. A round awaiting a ruling has not proved
 * that its work landed, so the record it would grade may be missing its own
 * commit. Nothing is lost by waiting: the glance counts what the log has
 * gained in corrections since the last watch, not how many rounds have run. A user who asked
 * for no watch gets none, whatever the record says.
 *
 * Returns the failure that stops the round, or the admitted and published grade.
 * The grade is null when the watch was not due or was not asked for.
 */
async function runWatch(
  input: RoundContext &
    Pick<RoundInput, "watch"> & {
      readonly plan: string
    },
  dependencies: Pick<
    RoundDependencies,
    | "runPhase"
    | "glance"
    | "watchEvidence"
    | "writeWatchDocument"
    | "writeWatchRecord"
  >,
  settings: RoundSettings,
): Promise<RoundFailure | { readonly grade: WatchGrade | null }> {
  const target = input.watch
  if (target === null) return { grade: null }
  const phases = { watch: watchPhase(input.roundKind, settings) }
  const {
    cwd,
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    roundKind,
  } = input
  const context = {
    cwd,
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    roundKind,
  }
  const stem = planStem(input.plan)
  try {
    const glance = await dependencies.glance({
      cwd,
      repoEduRoot,
      repository: roundKind === "planning" ? "plan" : "repo-edu",
      cacheRoot: target.cacheRoot,
      stem,
    })
    if (!glance.due) return { grade: null }
    const { evidence, heads } = await dependencies.watchEvidence({
      ...context,
      stem,
    })

    const watch = await dependencies.runPhase.watch({
      phase: "watch",
      ...phases.watch,
      ...context,
      arguments: [],
      evidence,
      sessionId: null,
    })
    if (watch.status === "failed")
      return { ...watch, phase: "watch", ...phases.watch, ...context }
    try {
      await dependencies.writeWatchDocument(target.file, watch.document)
      await dependencies.writeWatchRecord({
        cacheRoot: target.cacheRoot,
        stem,
        heads,
        grade: watch.grade,
      })
      return { grade: watch.grade }
    } catch (error) {
      const reason = errorMessage(error)
      return {
        status: "failed",
        sessionId: watch.sessionId,
        phase: "watch",
        ...phases.watch,
        ...context,
        reason: `${reason}${/[.!?]$/.test(reason) ? "" : "."} The next watch must start fresh.`,
      }
    }
  } catch (error) {
    return {
      status: "failed",
      sessionId: null,
      phase: "watch",
      ...phases.watch,
      ...context,
      reason: errorMessage(error),
    }
  }
}

/** Apply the runner's deterministic rules after an automatic-series round. */
async function runSeriesDecision(
  input: Exclude<RoundInput, FileTarget>,
  pool: readonly Auditor[],
  dependencies: Pick<RoundDependencies, "seriesEvidence">,
  settings: RoundSettings,
): Promise<RoundFailure | { readonly answer: SeriesAnswer }> {
  const phases = roundPhases(
    input.auditor,
    input.override ?? noOverride,
    settings,
    input,
    targetAuditLevel(input),
    input.fast,
  )
  const {
    cwd,
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    roundKind,
  } = input
  const context = {
    cwd,
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    roundKind,
  }
  try {
    const currentRound = roundDataIdentity(
      transcriptNameStart(input.transcript),
    )
    const evidence = await dependencies.seriesEvidence({
      ...context,
      target: input,
    })
    return { answer: decideSeries(evidence, currentRound, pool) }
  } catch (error) {
    return {
      status: "failed",
      sessionId: null,
      phase: "complete",
      ...phases.audit,
      ...context,
      reason: errorMessage(error),
    }
  }
}

async function runDeferralChain(
  input: RoundInput,
  dependencies: Pick<RoundDependencies, "chainDeferrals">,
): Promise<DeferralChainOutcome> {
  if (
    input.pool === undefined ||
    input.roundKind !== "implementation" ||
    !("plan" in input)
  )
    return "none"
  return dependencies.chainDeferrals(input)
}

/**
 * Finish a round without findings once its clean record landed: publish the
 * settled account, chain any planning round for open deferrals and apply the
 * series rules.
 */
export async function concludeClean(
  input: RoundInput,
  phases: RoundPhases,
  commits: readonly LandedCommit[],
  account: RoundAccount,
  dependencies: RoundDependencies,
  settings: RoundSettings,
): Promise<RoundResult> {
  try {
    dependencies.writeSettledRound(commits, account)
    const deferralChain = await runDeferralChain(input, dependencies)
    const decided =
      input.pool !== undefined &&
      !("source" in input) &&
      (deferralChain === "none" || deferralChain === "finished")
        ? await runSeriesDecision(input, input.pool, dependencies, settings)
        : { answer: null }
    if ("status" in decided) return { ...decided, commits, account }
    return {
      status: "finished",
      report: input.documents.report,
      cleanAudit: true,
      decision: decided.answer,
      watch: null,
      deferralChain,
      commits,
      account,
    }
  } catch (error) {
    return {
      status: "failed",
      sessionId: null,
      phase: "complete",
      ...phases.audit,
      ...phaseContext(input),
      reason: errorMessage(error),
      commits,
      account,
    }
  }
}

/**
 * Finish a round once its fix ended: publish the settled account, run the
 * watch that follows a plan round, chain any planning round for open deferrals
 * and apply the series rules unless the fix changed the plan's phase.
 */
export async function concludeFixed(
  input: RoundInput,
  phases: RoundPhases,
  commits: readonly LandedCommit[],
  account: RoundAccount,
  dependencies: RoundDependencies,
  settings: RoundSettings,
): Promise<RoundResult> {
  const context = phaseContext(input)
  const failed = (error: unknown): FailedRound => ({
    status: "failed",
    sessionId: null,
    phase: "complete",
    ...phases.fix,
    ...context,
    reason: errorMessage(error),
    commits,
    account,
  })
  try {
    dependencies.writeSettledRound(commits, account)
  } catch (error) {
    return failed(error)
  }
  let currentPlan = "plan" in input ? input.plan : null
  if (input.pool !== undefined && currentPlan !== null) {
    try {
      currentPlan = await dependencies.resolvePlan(input, planStem(currentPlan))
    } catch (error) {
      return failed(error)
    }
  }
  const watched =
    "plan" in input
      ? await runWatch(input, dependencies, settings)
      : { grade: null }
  if ("status" in watched) return { ...watched, commits, account }
  const seriesMayContinue =
    "groups" in input ||
    ("plan" in input &&
      currentPlan !== null &&
      planPhase(currentPlan) === planPhase(input.plan) &&
      watched.grade !== "red")
  let deferralChain: DeferralChainOutcome = "none"
  if (seriesMayContinue) {
    try {
      deferralChain = await runDeferralChain(input, dependencies)
    } catch (error) {
      return failed(error)
    }
  }
  const decided =
    input.pool !== undefined &&
    !("source" in input) &&
    seriesMayContinue &&
    (deferralChain === "none" || deferralChain === "finished")
      ? await runSeriesDecision(input, input.pool, dependencies, settings)
      : { answer: null }
  if ("status" in decided) return { ...decided, commits, account }
  return {
    status: "finished",
    report: input.documents.report,
    cleanAudit: false,
    decision: decided.answer,
    watch: watched.grade,
    deferralChain,
    commits,
    account,
  }
}
