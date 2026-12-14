import { errorMessage } from "./feedback.js"
import type { FileTarget } from "./file-target.js"
import type { WatchGrade } from "./glance.js"
import { decideSeries } from "./judge.js"
import { type PhaseRun, type RoundPhases, watchPhase } from "./phase-runs.js"
import {
  type ComputedSeriesAnswer,
  type LandedCommit,
  type RoundAccount,
  roundDataIdentity,
} from "./round-data.js"
import type {
  DeferralChainOutcome,
  RoundDependencies,
} from "./round-dependencies.js"
import { transcriptNameStart } from "./round-paths.js"
import {
  type FailedRound,
  type MultiFileRoundState,
  phaseContext,
  type RoundFailure,
  type RoundResult,
  type WatchTarget,
} from "./round-setup.js"
import type { Auditor, RoundSettings } from "./settings.js"
import {
  type AuditTarget,
  planPhase,
  planStem,
  type RoundContext,
} from "./target.js"

/** Inputs shared by single- and multi-auditor round completion (`concludeClean` / `concludeFixed`). */
export type CompletionInput = RoundContext &
  AuditTarget & {
    readonly report: string
    readonly transcript: string
    readonly watch: WatchTarget | null
    readonly pool?: readonly Auditor[]
  }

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
  input: RoundContext & {
    readonly watch: WatchTarget | null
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
  input: Exclude<CompletionInput, FileTarget>,
  auditRun: PhaseRun,
  pool: readonly Auditor[],
  dependencies: Pick<RoundDependencies, "seriesEvidence">,
): Promise<RoundFailure | { readonly answer: ComputedSeriesAnswer }> {
  const context = phaseContext(input)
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
      ...auditRun,
      ...context,
      reason: errorMessage(error),
    }
  }
}

async function runDeferralChain(
  input: CompletionInput,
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
  input: CompletionInput,
  phases: Pick<RoundPhases, "audit">,
  commits: readonly LandedCommit[],
  account: RoundAccount,
  dependencies: RoundDependencies,
  _settings: RoundSettings,
  multiFile?: MultiFileRoundState,
): Promise<RoundResult> {
  const multi = multiFile === undefined ? {} : { multiFile }
  try {
    dependencies.writeSettledRound(commits, account, multiFile)
    const deferralChain = await runDeferralChain(input, dependencies)
    const decided =
      input.pool !== undefined &&
      !("source" in input) &&
      (deferralChain === "none" || deferralChain === "finished")
        ? await runSeriesDecision(input, phases.audit, input.pool, dependencies)
        : { answer: null }
    if ("status" in decided) return { ...decided, commits, account, ...multi }
    return {
      status: "finished",
      report: input.report,
      cleanAudit: true,
      decision: decided.answer,
      watch: null,
      deferralChain,
      commits,
      account,
      ...multi,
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
      ...multi,
    }
  }
}

/**
 * Finish a round once its fix ended: publish the settled account, run the
 * watch that follows a plan round, chain any planning round for open deferrals
 * and apply the series rules unless the fix changed the plan's phase.
 */
export async function concludeFixed(
  input: CompletionInput,
  phases: Pick<RoundPhases, "audit" | "fix">,
  commits: readonly LandedCommit[],
  account: RoundAccount,
  dependencies: RoundDependencies,
  settings: RoundSettings,
  multiFile?: MultiFileRoundState,
): Promise<RoundResult> {
  const context = phaseContext(input)
  const multi = multiFile === undefined ? {} : { multiFile }
  const failed = (error: unknown): FailedRound => ({
    status: "failed",
    sessionId: null,
    phase: "complete",
    ...phases.fix,
    ...context,
    reason: errorMessage(error),
    commits,
    account,
    ...multi,
  })
  try {
    dependencies.writeSettledRound(commits, account, multiFile)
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
  if ("status" in watched) return { ...watched, commits, account, ...multi }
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
      ? await runSeriesDecision(input, phases.audit, input.pool, dependencies)
      : { answer: null }
  if ("status" in decided) return { ...decided, commits, account, ...multi }
  return {
    status: "finished",
    report: input.report,
    cleanAudit: false,
    decision: decided.answer,
    watch: watched.grade,
    deferralChain,
    commits,
    account,
    ...multi,
  }
}
