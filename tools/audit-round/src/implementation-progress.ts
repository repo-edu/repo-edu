import type { ExecutionContext } from "./context.js"
import { type LogCommit, readLog } from "./episode-log.js"
import type { PlanStep } from "./plan-steps.js"
import { planForm, type Repository } from "./subject.js"

export type ImplementationLogs = Readonly<
  Record<Repository, readonly LogCommit[]>
>

/** Both histories at their current heads, which every plan target reads. */
export async function readImplementationLogs(
  context: ExecutionContext,
): Promise<ImplementationLogs> {
  const [plan, repoEdu] = await Promise.all([
    readLog(context.planRoot),
    readLog(context.repoEduRoot),
  ])
  return { plan, "repo-edu": repoEdu }
}

/** Every hosted share has landed and each repo's marker follows its newest step. */
export function implementationComplete(
  status: ImplementationProgress,
): boolean {
  return status.repositories.every(
    ({ pending, marker }) => pending.length === 0 && marker === "current",
  )
}

/** Whether either repository holds an implementation step for this plan. */
export function hasLandedStep(
  logs: ImplementationLogs,
  topic: string,
): boolean {
  return Object.values(logs).some((commits) =>
    commits.some((commit) => {
      const form = planForm(commit.subject)
      return form?.stem === topic && /^impl-[1-9]\d*$/.test(form.role)
    }),
  )
}

export type MarkerStatus = "current" | "missing" | "stale"

export type RepositoryProgress = {
  readonly repository: Repository
  readonly name: string
  readonly pending: readonly number[]
  readonly marker: MarkerStatus
}

export type ImplementationProgress = {
  readonly landed: readonly number[]
  readonly repositories: readonly RepositoryProgress[]
}

/** Listed-step completion and marker freshness in each hosting repository. */
export function implementationProgress(
  logs: ImplementationLogs,
  topic: string,
  listedSteps: readonly PlanStep[],
): ImplementationProgress {
  const repositoryOrder = ["repo-edu", "plan"] as const
  const expected = new Map<Repository, Set<number>>()
  for (const step of listedSteps)
    for (const repository of step.repositories) {
      const steps = expected.get(repository) ?? new Set<number>()
      steps.add(step.number)
      expected.set(repository, steps)
    }
  const landed = new Set<number>()
  const repositories = repositoryOrder.flatMap((repository) => {
    const hosted = expected.get(repository)
    if (hosted === undefined) return []
    const completed = new Set<number>()
    let stepIndex: number | undefined
    let markerIndex: number | undefined
    logs[repository]
      .flatMap((commit) => {
        const form = planForm(commit.subject)
        return form?.stem === topic ? [form.role] : []
      })
      .forEach((role, index) => {
        const step = /^impl-([1-9]\d*)$/.exec(role)
        const number = step === null ? null : Number(step[1])
        if (number !== null && hosted.has(number)) {
          completed.add(number)
          landed.add(number)
          if (stepIndex === undefined) stepIndex = index
        }
        if (role === "implemented" && markerIndex === undefined)
          markerIndex = index
      })
    const marker: MarkerStatus =
      markerIndex === undefined
        ? "missing"
        : stepIndex !== undefined && markerIndex > stepIndex
          ? "stale"
          : "current"
    return [
      {
        repository,
        name: repository === "repo-edu" ? "Repo Edu" : "the plan repo",
        pending: [...hosted].filter((step) => !completed.has(step)),
        marker,
      },
    ]
  })
  return {
    landed: [...landed].sort((first, second) => first - second),
    repositories,
  }
}
