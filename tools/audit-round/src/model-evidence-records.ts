import type { PlanRoundDataFile, RoundData } from "./round-data.js"
import type { RoundFinding, TierRange } from "./round-data-findings.js"
import type { Assistant } from "./selection.js"

export type WorkClass = "planning" | "implementation"

export type ModelIdentity = {
  readonly assistant: Assistant | null
  readonly model: string
  readonly effort: string | null
}

export type FindingCounts = {
  readonly kept: number
  readonly dropped: number
  readonly downgraded: number
  readonly disproved: number
}

export type RoundFileRecord = {
  readonly file: string
  readonly stem: string
  readonly workClass: WorkClass
  readonly data: PlanRoundDataFile
}

export type RoundRecord = {
  readonly file: string
  readonly stem: string
  readonly workClass: WorkClass
  readonly data: RoundData
  readonly counts: Record<TierRange, FindingCounts>
}

export function modelKey(identity: ModelIdentity): string {
  return JSON.stringify([identity.assistant, identity.model, identity.effort])
}

export function auditorKey(
  identity: Pick<ModelIdentity, "model" | "effort">,
): string {
  return JSON.stringify([identity.model, identity.effort])
}

export type ModelFilter = {
  readonly allModels: boolean
  readonly excludedModels: ReadonlySet<string>
}

export function modelIncluded(
  identity: Pick<ModelIdentity, "model" | "effort">,
  filter: ModelFilter,
): boolean {
  return (
    filter.allModels ||
    (identity.effort === "xhigh" && !filter.excludedModels.has(identity.model))
  )
}

export function modelText(identity: ModelIdentity): string {
  return `${identity.model} ${identity.effort ?? "effort unavailable"}`
}

export function selectionIdentity(
  assistant: Assistant,
  selection: { readonly model: string; readonly effort: string | null },
): ModelIdentity {
  return { assistant, model: selection.model, effort: selection.effort }
}

/** A runner round supplies settled evidence only after its commits and findings agree. */
export function modelRoundComplete(round: {
  readonly status: RoundData["status"]
  readonly commits: readonly RoundData["commits"][number][]
  readonly findings: readonly RoundFinding[]
}): boolean {
  return (
    ["finished", "failed", "interrupted"].includes(round.status) &&
    round.commits.length > 0 &&
    round.findings.every((finding) => finding.outcome !== null)
  )
}
