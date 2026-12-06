import { readFile } from "node:fs/promises"
import type { ExecutionContext } from "./context.js"
import {
  type ImplementationLogs,
  implementationComplete,
  implementationProgress,
  readImplementationLogs,
} from "./implementation-progress.js"
import { readPlanSteps } from "./plan-steps.js"
import type { ImplementationRoundData } from "./round-data.js"
import { readPlanRoundData } from "./round-data-files.js"
import { planForm } from "./subject.js"
import { parseStepScope, planPhase, planStem } from "./target.js"

/**
 * The lifecycle stage an active plan's state calls for, which the run starts
 * at. The filename names widening, a settled plan without a ready record is
 * detailing, and the ready plan's per-repo progress separates implementation
 * from the audit range series. An implemented plan whose full range has
 * settled goes on to the close. No run file keeps a second copy of this state.
 */
export type LifecycleStage =
  | "widening"
  | "detailing"
  | "implement"
  | "ranges"
  | "close"

export async function lifecycleStage(
  context: ExecutionContext,
  plan: string,
): Promise<LifecycleStage> {
  if (planPhase(plan) === "widening") return "widening"
  const topic = planStem(plan)
  const logs = await readImplementationLogs(context)
  const ready = logs.plan.some((commit) => {
    const form = planForm(commit.subject)
    return form?.stem === topic && form.role === "ready"
  })
  if (!ready) return "detailing"
  const steps = readPlanSteps(await readFile(plan, "utf8"))
  if (!implementationComplete(implementationProgress(logs, topic, steps)))
    return "implement"
  const { implementation = [] } = await readPlanRoundData(
    context.roundRoot,
    topic,
  )
  return fullRangeSettled(logs, topic, steps.length, implementation)
    ? "close"
    : "ranges"
}

/**
 * Whether the newest round on the full step range ended its series on a runner
 * stop and no file-changing commit of the plan has landed since that round
 * started, other than the round's own. That stop covered the current code of
 * every step, so the audit range series has nothing left to read. Empty
 * commits such as clean records change no code and leave it settled.
 */
function fullRangeSettled(
  logs: ImplementationLogs,
  topic: string,
  stepCount: number,
  rounds: readonly ImplementationRoundData[],
): boolean {
  const newest = rounds
    .filter((entry) => {
      const scope = parseStepScope(entry.scope)
      return scope.ok && scope.first === 1 && scope.last === stepCount
    })
    .reduce<ImplementationRoundData | undefined>(
      (latest, entry) =>
        latest === undefined || entry.round > latest.round ? entry : latest,
      undefined,
    )
  if (newest?.judge?.answer !== "stop") return false
  const started = Date.parse(newest.started)
  const own = new Set(newest.commits.map((commit) => commit.sha))
  return Object.values(logs).every((commits) =>
    commits.every(
      (commit) =>
        planForm(commit.subject)?.stem !== topic ||
        commit.files.length === 0 ||
        own.has(commit.sha) ||
        Date.parse(commit.committedAt) < started,
    ),
  )
}
