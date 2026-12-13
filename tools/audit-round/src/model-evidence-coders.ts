import { readFile } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { readModelRecord, readStepModelRecord } from "./commit-msg.js"
import type { ExecutionContext } from "./context.js"
import type { LogCommit } from "./episode-log.js"
import { errorMessage } from "./feedback.js"
import { readImplementationLogs } from "./implementation-progress.js"
import {
  type CoderRoundRecord,
  type ModelFilter,
  type ModelIdentity,
  modelIncluded,
  modelKey,
  modelRoundComplete,
} from "./model-evidence-records.js"
import type { DisprovedEvidence } from "./model-evidence-rulings.js"
import { type PlanStep, readPlanSteps } from "./plan-steps.js"
import type { RoundPhaseEntry } from "./round-data.js"
import type { StoredImplementationRound } from "./round-data-files.js"
import { type TierRange, tierWithin } from "./round-data-findings.js"
import { type Assistant, assistantForLetter } from "./selection.js"
import { type Coder, parseCoderRecord } from "./settings.js"
import { planForm, readTag } from "./subject.js"

/** One admitted plan: its steps, its minutes per step and its kept findings per tier range. */
export type CoderSample = {
  readonly stem: string
  readonly steps: number
  readonly minutes: number
  readonly kept: Record<TierRange, number>
}

export type CoderRow = {
  readonly identity: ModelIdentity
  readonly samples: CoderSample[]
  readonly excluded: Map<string, string>
}

type HistoryCommit = LogCommit & {
  readonly repository: "repo-edu" | "plan"
  readonly order: number
}

type StepRecord = {
  readonly identity: ModelIdentity
  readonly minutes: number | null
  readonly commit: HistoryCommit
}

type StepShare = {
  readonly record: StepRecord | null
}

/** Why a closed plan's step list could not be read, worded as its exclusion reason. */
type StepListGap = "archived plan unavailable" | "archived step list unreadable"

type PlanEvidence = {
  readonly stem: string
  assignment: Coder | null
  readyCommit: HistoryCommit | null
  closed: boolean
  listedSteps: readonly PlanStep[] | StepListGap
  readonly stepShares: Map<string, StepShare>
  readonly rounds: CoderRoundRecord[]
}

function historyCommits(
  repository: "repo-edu" | "plan",
  commits: readonly LogCommit[],
): HistoryCommit[] {
  return commits.map((commit, order) => ({ ...commit, repository, order }))
}

function subjectAssistant(subject: string): Assistant | null {
  const vendor = readTag(subject.split(" ")[1])?.vendor
  return vendor === undefined ? null : assistantForLetter(vendor)
}

function stepRecord(commit: HistoryCommit): StepRecord | null {
  const assistant = subjectAssistant(commit.subject)
  if (assistant === null) return null
  let record: readonly string[]
  try {
    record = readModelRecord(commit.body)
  } catch {
    return null
  }
  const selection = /^(\S+) (low|medium|high|xhigh)$/.exec(record[0] ?? "")
  if (selection === null) return null
  let minutes: number | null = null
  try {
    minutes = readStepModelRecord(commit.body).minutes
  } catch {
    // Step records from before active timing still contribute through their commit span.
  }
  return {
    identity: { assistant, model: selection[1], effort: selection[2] },
    minutes,
    commit,
  }
}

function planEvidence(
  stem: string,
  plans: Map<string, PlanEvidence>,
): PlanEvidence {
  const found = plans.get(stem)
  if (found !== undefined) return found
  const created: PlanEvidence = {
    stem,
    assignment: null,
    readyCommit: null,
    closed: false,
    listedSteps: "archived plan unavailable",
    stepShares: new Map(),
    rounds: [],
  }
  plans.set(stem, created)
  return created
}

function fixIdentity(phase: RoundPhaseEntry): ModelIdentity {
  return {
    assistant: phase.assistant,
    model: phase.model,
    effort: phase.effort,
  }
}

/** A grouped implementation round supplies coder evidence only with settled effective findings. */
function coderRoundComplete(round: StoredImplementationRound): boolean {
  return (
    round.effectiveFindings !== null &&
    modelRoundComplete({
      status: round.status,
      commits: round.landedCommits,
      findings: round.effectiveFindings,
    })
  )
}

function historyKey(repository: HistoryCommit["repository"], sha: string) {
  return `${repository}:${sha.toLowerCase()}`
}

function stepShareKey(repository: HistoryCommit["repository"], step: number) {
  return `${repository}:${step}`
}

function expectedStepShareKeys(steps: readonly PlanStep[]): string[] {
  return steps.flatMap((step) =>
    step.repositories.map((repository) =>
      stepShareKey(repository, step.number),
    ),
  )
}

function listedStepRecords(plan: PlanEvidence): StepRecord[] | null {
  if (typeof plan.listedSteps === "string") return null
  const records: StepRecord[] = []
  for (const key of expectedStepShareKeys(plan.listedSteps)) {
    const share = plan.stepShares.get(key)
    if (share?.record === undefined || share.record === null) return null
    records.push(share.record)
  }
  return records
}

function stepRecords(plan: PlanEvidence, step: PlanStep): StepRecord[] | null {
  const records: StepRecord[] = []
  for (const repository of step.repositories) {
    const record = plan.stepShares.get(
      stepShareKey(repository, step.number),
    )?.record
    if (record === undefined || record === null) return null
    records.push(record)
  }
  return records
}

function laterCommit(records: readonly StepRecord[]): HistoryCommit {
  return records.reduce(
    (latest, record) =>
      Date.parse(record.commit.committedAt) > Date.parse(latest.committedAt)
        ? record.commit
        : latest,
    records[0].commit,
  )
}

function implementationMinutes(plan: PlanEvidence): number | null {
  if (typeof plan.listedSteps === "string") return null
  let previous = plan.readyCommit
  let total = 0
  for (const step of plan.listedSteps) {
    const records = stepRecords(plan, step)
    if (records === null) return null
    const latest = laterCommit(records)
    if (records.every((record) => record.minutes !== null))
      total += records.reduce(
        (minutes, record) => minutes + (record.minutes ?? 0),
        0,
      )
    else {
      if (previous === null) return null
      const span =
        Date.parse(latest.committedAt) - Date.parse(previous.committedAt)
      if (!Number.isFinite(span) || span < 0) return null
      total += span / 60000
    }
    previous = latest
  }
  return total
}

function hasWholePlanAudit(
  plan: PlanEvidence,
  history: ReadonlyMap<string, HistoryCommit>,
): boolean {
  if (typeof plan.listedSteps === "string") return false
  const finalStep = plan.listedSteps.length
  if (finalStep === 0) return false
  const records = listedStepRecords(plan)
  if (records === null) return false
  const scope = finalStep === 1 ? "1" : `1-${finalStep}`
  const newerThanStep = (audit: HistoryCommit, step: StepRecord) =>
    audit.repository === step.commit.repository
      ? audit.order < step.commit.order
      : Date.parse(audit.committedAt) > Date.parse(step.commit.committedAt)
  return plan.rounds.some(
    ({ round }) =>
      coderRoundComplete(round) &&
      round.lanes[0].scope === scope &&
      round.landedCommits.some((commit) => {
        const record = history.get(historyKey(commit.repository, commit.sha))
        const form = record === undefined ? null : planForm(record.subject)
        return (
          record !== undefined &&
          records.every((step) => newerThanStep(record, step)) &&
          form?.stem === plan.stem &&
          form.role === `impl-audit-${scope}`
        )
      }),
  )
}

async function readArchivedPlanSteps(
  context: ExecutionContext,
  plan: PlanEvidence,
): Promise<readonly PlanStep[] | StepListGap> {
  const archivedRound = plan.rounds.find(
    (round) => round.file.split(sep)[0] === "archive",
  )
  if (archivedRound === undefined) return "archived plan unavailable"
  const directory = dirname(join(context.planRoot, archivedRound.file))
  for (const path of [
    join(directory, `${plan.stem}.md`),
    join(directory, "plan.md"),
  ]) {
    let source: string
    try {
      source = await readFile(path, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw new Error(
        `Invalid archived plan ${relative(context.planRoot, path)}: ${errorMessage(error)}`,
        { cause: error },
      )
    }
    try {
      return readPlanSteps(source)
    } catch {
      return "archived step list unreadable"
    }
  }
  return "archived plan unavailable"
}

/**
 * The ready marker records the launched selection, which may be a family
 * alias such as `opus`, while every step record names the release the assistant
 * reported. The read-out performs no release lookup, so it matches the
 * assignment on assistant and effort and leaves the release to the records.
 */
function matchesAssignment(
  assignment: Coder,
  identity: ModelIdentity,
): boolean {
  return (
    identity.assistant === assignment.assistant &&
    identity.effort === assignment.effort
  )
}

function excludedPlanReason(
  plan: PlanEvidence,
  actual: ReadonlyMap<string, ModelIdentity>,
  history: ReadonlyMap<string, HistoryCommit>,
): string {
  if (!plan.closed) return "not closed"
  if (plan.rounds.length === 0) return "no implementation round data"
  if (typeof plan.listedSteps === "string") return plan.listedSteps
  const expectedShares = expectedStepShareKeys(plan.listedSteps)
  if (expectedShares.some((key) => !plan.stepShares.has(key)))
    return "implementation shares missing"
  if (expectedShares.some((key) => plan.stepShares.get(key)?.record === null))
    return "step model record unreadable"
  if (!hasWholePlanAudit(plan, history))
    return "no complete whole-plan audit after the final step"
  if (actual.size !== 1) return "mixed model records"
  const [identity] = actual.values()
  if (plan.assignment !== null && !matchesAssignment(plan.assignment, identity))
    return "coder differs from the ready assignment"
  return ""
}

/** An admitted plan's implementation minutes, or the reason the plan is excluded. */
function planAdmission(
  plan: PlanEvidence,
  actual: ReadonlyMap<string, ModelIdentity>,
  history: ReadonlyMap<string, HistoryCommit>,
): number | string {
  const reason = excludedPlanReason(plan, actual, history)
  if (reason.length > 0) return reason
  return implementationMinutes(plan) ?? "implementation time unreadable"
}

export async function coderRows(
  context: ExecutionContext,
  records: readonly CoderRoundRecord[],
  rulings: readonly DisprovedEvidence[],
  from: Date | undefined,
  filter: ModelFilter,
): Promise<Map<string, CoderRow>> {
  const logs = await readImplementationLogs(context)
  const repoEduHistory = historyCommits("repo-edu", logs["repo-edu"])
  const planHistory = historyCommits("plan", logs.plan)
  const history = new Map(
    [...repoEduHistory, ...planHistory].map((commit) => [
      historyKey(commit.repository, commit.sha),
      commit,
    ]),
  )
  const plans = new Map<string, PlanEvidence>()
  for (const record of records)
    planEvidence(record.stem, plans).rounds.push(record)
  for (const commit of [...repoEduHistory, ...planHistory]) {
    const form = planForm(commit.subject)
    if (form === null) continue
    const plan = planEvidence(form.stem, plans)
    if (form.role === "ready" && commit.repository === "plan") {
      if (plan.readyCommit === null) plan.readyCommit = commit
      if (plan.assignment === null)
        plan.assignment = parseCoderRecord(commit.body)
      continue
    }
    if (form.role === "closed" && commit.repository === "plan") {
      plan.closed = true
      continue
    }
    if (!form.role.startsWith("impl-") || form.role.startsWith("impl-audit-"))
      continue
    const scope = form.role.slice("impl-".length)
    if (!/^[1-9]\d*$/.test(scope)) continue
    const step = Number(scope)
    const key = stepShareKey(commit.repository, step)
    if (!plan.stepShares.has(key))
      plan.stepShares.set(key, { record: stepRecord(commit) })
  }
  // A coder sample covers the whole implementation, starting with its ready marker.
  // Keep all its step records and audits together on either side of the cutoff.
  const selectedPlans = [...plans.values()].filter(
    (plan) =>
      from === undefined ||
      (plan.readyCommit !== null &&
        Date.parse(plan.readyCommit.committedAt) >= from.getTime() &&
        plan.rounds.every(
          ({ round }) => Date.parse(round.started) >= from.getTime(),
        )),
  )
  await Promise.all(
    selectedPlans.map(async (plan) => {
      if (plan.closed)
        plan.listedSteps = await readArchivedPlanSteps(context, plan)
    }),
  )

  const rows = new Map<string, CoderRow>()
  const ensureRow = (identity: ModelIdentity) => {
    const key = modelKey(identity)
    const row = rows.get(key) ?? {
      identity,
      samples: [],
      excluded: new Map<string, string>(),
    }
    rows.set(key, row)
    return row
  }

  for (const plan of selectedPlans) {
    const actual = new Map<string, ModelIdentity>()
    const expectedShares =
      typeof plan.listedSteps === "string"
        ? new Set(plan.stepShares.keys())
        : new Set(expectedStepShareKeys(plan.listedSteps))
    for (const [key, share] of plan.stepShares)
      if (expectedShares.has(key) && share.record !== null)
        actual.set(modelKey(share.record.identity), share.record.identity)
    for (const { round } of plan.rounds)
      for (const phase of round.allPhases.filter(
        (candidate) => candidate.phase === "fix",
      )) {
        const identity = fixIdentity(phase)
        actual.set(modelKey(identity), identity)
      }
    if (actual.size === 0) continue
    const admission = planAdmission(plan, actual, history)
    if (
      ![...actual.values()].some((identity) => modelIncluded(identity, filter))
    )
      continue
    const stepCount =
      typeof plan.listedSteps === "string" ? 0 : plan.listedSteps.length
    for (const identity of actual.values()) {
      const row = ensureRow(identity)
      if (typeof admission === "string") {
        row.excluded.set(plan.stem, admission)
        continue
      }
      const complete = plan.rounds.filter(({ round }) =>
        coderRoundComplete(round),
      )
      const kept = (range: TierRange) =>
        complete.reduce(
          (total, record) => total + record.counts[range].kept,
          0,
        ) +
        rulings.filter(
          (entry) =>
            entry.kind === "implementation" &&
            entry.stem === plan.stem &&
            entry.coder.model === identity.model &&
            entry.coder.effort === identity.effort &&
            tierWithin(entry.tier, range),
        ).length
      const fixMinutes = plan.rounds
        .flatMap(({ round }) => round.allPhases)
        .filter((phase) => phase.phase === "fix")
        .reduce((total, phase) => total + phase.milliseconds / 60000, 0)
      row.samples.push({
        stem: plan.stem,
        steps: stepCount,
        kept: { "A/B": kept("A/B"), C: kept("C") },
        minutes: (admission + fixMinutes) / stepCount,
      })
    }
  }
  return rows
}
