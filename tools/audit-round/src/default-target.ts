import { readFile } from "node:fs/promises"
import { InvalidArgumentError } from "commander"
import { type CommitGroup, resolveCommitGroup } from "./commit-target.js"
import type { ExecutionContext, PlanRoots } from "./context.js"
import { stemCommits } from "./episode.js"
import {
  hasLandedStep,
  type ImplementationLogs,
  implementationComplete,
  implementationProgress,
  readImplementationLogs,
} from "./implementation-progress.js"
import { requirePlanAtHead } from "./lifecycle.js"
import { readAuditRanges, readPlanSteps } from "./plan-steps.js"
import { stoppedEarly } from "./round-data.js"
import { readPlanRoundData } from "./round-data-files.js"
import { newestRound, targetLabel } from "./round-paths.js"
import {
  activePlan,
  planningScope,
  planStem,
  resolvePlan,
  type ScopeRequest,
  type SeriesTarget,
  type TargetRequest,
} from "./target.js"

/** The targets one command line runs in order; a scope list gives several. */
export type AuditTargets = readonly [SeriesTarget, ...SeriesTarget[]]

/** The plan an omitted stem names, for the plan brief and close as for an omitted target. */
export async function defaultPlan(context: ExecutionContext): Promise<string> {
  return (
    await newestPlan(await readImplementationLogs(context), context.activeRoot)
  ).path
}

/**
 * The audits a command line asks for, with no target meaning the newest plan.
 * A planning audit of a plan no commit holds is refused here, before any
 * assistant starts.
 */
export async function resolveTargets(
  context: ExecutionContext,
  request: TargetRequest | null,
): Promise<AuditTargets> {
  if (request !== null && "groups" in request) {
    const groups: CommitGroup[] = []
    for (const group of request.groups)
      groups.push(
        await resolveCommitGroup(
          group,
          group.repository === "plan" ? context.planRoot : context.repoEduRoot,
        ),
      )
    return [
      {
        ...request,
        originalGroups: groups as [CommitGroup, ...CommitGroup[]],
        groups: groups as [CommitGroup, ...CommitGroup[]],
      },
    ]
  }
  const targets = await selectTargets(
    await readImplementationLogs(context),
    context,
    request,
  )
  for (const target of targets)
    if (target.roundKind === "planning")
      await requirePlanAtHead(context.planRoot, target.plan)
  return targets
}

/**
 * A plan's own history decides what its name alone audits, so the shortest
 * command runs the audit the plan's state calls for. The planning word names
 * the planning round whatever has landed, because a bare name stops selecting
 * it once a step lands. Moving on to another scope is the user's call, so a
 * plan between its steps stops with its reason. Named step scopes each become
 * one target, in the order given, once any step has landed, and run as typed.
 * An implemented plan's name lists its audit ranges and then the full range,
 * starting at the range where a stopped run left off.
 */
export async function selectTargets(
  logs: ImplementationLogs,
  roots: PlanRoots & Pick<ExecutionContext, "roundRoot">,
  request: {
    readonly plan: string
    readonly scope: ScopeRequest | null
  } | null,
): Promise<AuditTargets> {
  const plan =
    request === null
      ? (await newestPlan(logs, roots.activeRoot)).path
      : await resolvePlan(roots, request.plan)
  const topic = planStem(plan)
  const implementation = (scope: string): SeriesTarget => ({
    roundKind: "implementation",
    plan,
    scope,
  })
  if (request?.scope === planningScope) return [{ roundKind: "planning", plan }]
  if (!hasLandedStep(logs, topic)) {
    if (request?.scope != null)
      throw new InvalidArgumentError(
        `No step of ${topic} has landed, so it has no implementation to audit. Name the plan alone for a planning round.`,
      )
    return [{ roundKind: "planning", plan }]
  }
  if (request?.scope != null) {
    const [first, ...more] = request.scope
    return [implementation(first), ...more.map(implementation)]
  }
  const source = await readFile(plan, "utf8")
  const listedSteps = readPlanSteps(source)
  const status = implementationProgress(logs, topic, listedSteps)
  if (implementationComplete(status)) {
    const last = listedSteps.length
    const fullRange = last === 1 ? "1" : `1-${last}`
    const ranges = readAuditRanges(source, last)
    const listed: AuditTargets =
      ranges.length === 1
        ? [implementation(fullRange)]
        : [
            implementation(ranges[0]),
            ...ranges.slice(1).map(implementation),
            implementation(fullRange),
          ]
    const start = await stoppedRange(roots, topic, listed)
    return [listed[start], ...listed.slice(start + 1)]
  }
  const pending = status.repositories.flatMap(({ name, pending }) =>
    pending.length === 0
      ? []
      : [`Pending steps in ${name}: ${pending.join(", ")}.`],
  )
  const markers = status.repositories.flatMap(({ name, marker }) =>
    marker === "current"
      ? []
      : [
          `The implemented marker is ${marker === "missing" ? "missing" : "stale"} in ${name}.`,
        ],
  )
  const example = status.landed.at(-1)
  const scopeHint =
    example === undefined
      ? "Name a step scope."
      : `Name a step scope, such as ${topic} ${example}.`
  throw new InvalidArgumentError(
    `${topic} is still being implemented. ${[...pending, ...markers].join(" ")} ${scopeHint}`,
  )
}

/**
 * Where the range list a bare plan name resolves to starts: at the range whose
 * newest round stopped early, the one that started last when several ranges
 * hold such a round, or at the first range when none does. A restart does not
 * redo finished work, so the ranges before it are not audited again; the full
 * range that ends the list still reads every step's current code. The newest
 * round is the one a rerun would continue, so a killed round, which keeps a
 * claim but no entry, leaves its range with no stopped round.
 */
async function stoppedRange(
  roots: Pick<ExecutionContext, "roundRoot">,
  topic: string,
  ranges: AuditTargets,
): Promise<number> {
  const { implementation = [] } = await readPlanRoundData(
    roots.roundRoot,
    topic,
  )
  let start = { index: 0, started: Number.NEGATIVE_INFINITY }
  for (const [index, range] of ranges.entries()) {
    const target = targetLabel(range)
    const round = await newestRound(roots, target)
    const stored = implementation.find(
      (candidate) => candidate.target === target && candidate.round === round,
    )
    if (stored === undefined || !stoppedEarly(stored)) continue
    const started = Date.parse(stored.started)
    if (started > start.started) start = { index, started }
  }
  return start.index
}

/** The active plan whose stem commit is newest in either history. */
async function newestPlan(logs: ImplementationLogs, activeRoot: string) {
  const inactive = new Set<string>()
  for (const { topic } of stemCommits(logs)) {
    if (inactive.has(topic)) continue
    const path = await activePlan(activeRoot, topic)
    if (path !== null) return { topic, path }
    inactive.add(topic)
  }
  throw new InvalidArgumentError(
    "No active plan in the active folder has a stem commit. Name one.",
  )
}
