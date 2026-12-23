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
import {
  readPlanRoundData,
  type StoredImplementationRound,
  type StoredPlanningRound,
} from "./round-data-files.js"
import { newestRound, targetLabel } from "./round-paths.js"
import {
  activePlan,
  parseStepScope,
  planningScope,
  planStem,
  resolvePlan,
  type ScopeRequest,
  type SeriesTarget,
  type TargetRequest,
} from "./target.js"

/** The targets one command line runs in order; a scope list gives several. */
export type AuditTargets = readonly [SeriesTarget, ...SeriesTarget[]]

type ImplementationTarget = Extract<SeriesTarget, { readonly scope: string }>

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
 * starting at the range whose newest round shows a stop that needs the user.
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
  const implementation = (scope: string): ImplementationTarget => ({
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
    const listed: readonly [ImplementationTarget, ...ImplementationTarget[]] =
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

function sameStepScope(first: string, second: string): boolean {
  const left = parseStepScope(first)
  const right = parseStepScope(second)
  return (
    left.ok &&
    right.ok &&
    left.first === right.first &&
    left.last === right.last
  )
}

/** Whether a grouped implementation round ran inside an automatic series. */
function isAutomaticRound(round: StoredImplementationRound): boolean {
  return (
    round.lanes.some((lane) => lane.pool !== undefined) ||
    (round.merge.kind !== "none" && round.merge.entry.pool !== undefined)
  )
}

/** Whether a range's newest implementation round shows a stop that restarts at this range. */
function implementationRoundStopped(round: StoredImplementationRound): boolean {
  return (
    stoppedEarly(round) ||
    (round.status === "finished" &&
      ((round.answer === null && isAutomaticRound(round)) ||
        round.requestedStop === "in-range"))
  )
}

/** Whether a range has any stored implementation or opening chained round started after `after`. */
function hasRoundStartedAfter(
  range: ImplementationTarget,
  after: number,
  implementation: readonly StoredImplementationRound[],
  planning: readonly StoredPlanningRound[],
): boolean {
  const target = targetLabel(range)
  return (
    implementation.some(
      (candidate) =>
        candidate.target === target && Date.parse(candidate.started) > after,
    ) ||
    planning.some(
      (candidate) =>
        candidate.openedSeriesScope !== undefined &&
        sameStepScope(candidate.openedSeriesScope, range.scope) &&
        Date.parse(candidate.started) > after,
    )
  )
}

/**
 * Where the range list a bare plan name resolves to starts: at the range whose
 * newest round shows a stop that needs the user, the one whose stopping round
 * started last when several ranges hold one, or at the first range when none
 * does. A range's newest round is its newest implementation round or the
 * newest chained planning round that opened its series, whichever started
 * later. A range holds a stop when that newest round stopped early, finished
 * in an automatic series with no series answer, is the chained round that
 * opened its series or finished with a `requestedStop` mark (`in-range` starts
 * at that range; `after-range` starts at the next range while that next range
 * has no round started after the marked round). A restart does not redo
 * finished work, so the ranges before it are not audited again; the full range
 * that ends the list still reads every step's current code. A killed
 * implementation round keeps a claim with no stored entry and leaves its range
 * with no stop.
 */
async function stoppedRange(
  roots: Pick<ExecutionContext, "roundRoot">,
  topic: string,
  ranges: readonly ImplementationTarget[],
): Promise<number> {
  const { implementation = [], planning = [] } = await readPlanRoundData(
    roots.roundRoot,
    topic,
  )
  let start = { index: 0, started: Number.NEGATIVE_INFINITY }
  for (const [index, range] of ranges.entries()) {
    const target = targetLabel(range)
    const round = await newestRound(roots, target)
    const storedImplementation =
      round === null
        ? undefined
        : implementation.find(
            (candidate) =>
              candidate.target === target && candidate.round === round,
          )
    if (round !== null && storedImplementation === undefined) continue
    let newestChainedStarted = Number.NEGATIVE_INFINITY
    for (const candidate of planning) {
      if (
        candidate.openedSeriesScope === undefined ||
        !sameStepScope(candidate.openedSeriesScope, range.scope)
      )
        continue
      const started = Date.parse(candidate.started)
      if (started > newestChainedStarted) newestChainedStarted = started
    }
    const implStarted =
      storedImplementation === undefined
        ? Number.NEGATIVE_INFINITY
        : Date.parse(storedImplementation.started)
    let stopping: { readonly index: number; readonly started: number } | null =
      null
    if (newestChainedStarted > implStarted) {
      stopping = { index, started: newestChainedStarted }
    } else if (storedImplementation !== undefined) {
      if (implementationRoundStopped(storedImplementation)) {
        stopping = { index, started: implStarted }
      } else if (
        storedImplementation.status === "finished" &&
        storedImplementation.requestedStop === "after-range" &&
        index + 1 < ranges.length &&
        !hasRoundStartedAfter(
          ranges[index + 1],
          implStarted,
          implementation,
          planning,
        )
      ) {
        stopping = { index: index + 1, started: implStarted }
      }
    }
    if (stopping !== null && stopping.started > start.started) start = stopping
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
