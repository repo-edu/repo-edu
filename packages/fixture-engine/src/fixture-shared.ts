import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { basename, relative, resolve } from "node:path"
import type { FixtureModelSpec } from "@repo-edu/integrations-llm-catalog"
import { LlmError, type LlmUsage } from "@repo-edu/integrations-llm-contract"
import { CoderRoundLlmError, type CoderRunOpts, runCoderLoop } from "./coder"
import { initRepo } from "./coder-git"
import {
  FIXTURES_DIR,
  LOG_BASENAME,
  TRACE_BASENAME,
  XTRACE_BASENAME,
} from "./constants"
import { FIXTURE_SETTINGS_FILE, HARDCODED_SETTINGS } from "./defaults"
import { formatSeconds, progress, setEmitState, withTicker } from "./log"
import { isCapErrorKind, writeCapMarkerForRepo } from "./markers"
import type { Plan } from "./plan-md"
import {
  existingDirs,
  generatePlan,
  generateProject,
  type PlanGenOpts,
  type ProjectGenOpts,
} from "./planner"
import type { Project } from "./project-md"
import { type ReviewSummaryOpts, writeReview } from "./review"
import { sampleKindSequence } from "./sampler"
import { writeSettings } from "./settings-render"
import { type CappedBucket, findCappedBucket } from "./sweep-buckets"

export function activeCapError(
  err: unknown,
): { error: LlmError; spec: FixtureModelSpec } | null {
  if (err instanceof CoderRoundLlmError && isCapErrorKind(err.error.kind)) {
    return { error: err.error, spec: err.activeSpec }
  }
  if (err instanceof LlmError && isCapErrorKind(err.kind)) {
    return null
  }
  return null
}

export function writeActiveCapMarker(repoDir: string, err: unknown): void {
  const active = activeCapError(err)
  if (active) writeCapMarkerForRepo(repoDir, active.error, active.spec)
}

export function findBlockingCap(
  buckets: readonly CappedBucket[],
  specs: readonly FixtureModelSpec[],
): CappedBucket | undefined {
  for (const spec of specs) {
    const bucket = findCappedBucket(buckets, spec.provider)
    if (bucket) return bucket
  }
  return undefined
}

export function scaffoldFixturesDir(): void {
  mkdirSync(FIXTURES_DIR(), { recursive: true })
  if (!existsSync(FIXTURE_SETTINGS_FILE())) {
    writeSettings(FIXTURES_DIR(), HARDCODED_SETTINGS)
    progress(`scaffolded ${FIXTURE_SETTINGS_FILE()}`)
  }
}

export function initLogs(verbosity: number, dir: string): void {
  mkdirSync(dir, { recursive: true })
  const logPath = resolve(dir, LOG_BASENAME)
  const tracePath = resolve(dir, TRACE_BASENAME)
  const xtracePath = resolve(dir, XTRACE_BASENAME)
  writeFileSync(logPath, "")
  writeFileSync(tracePath, "")
  writeFileSync(xtracePath, "")
  setEmitState(verbosity, logPath, tracePath, xtracePath)
}

export async function produceProject(
  opts: ProjectGenOpts,
  runStart: number,
): Promise<{ project: Project; usage: LlmUsage }> {
  const existing = existingDirs()
  const { project, usage } = await withTicker(
    "fixture: generating project…",
    () => generateProject(opts, existing),
  )
  progress(
    `project ready (${formatSeconds(usage.wallMs)}, cumulative ${formatSeconds(Date.now() - runStart)})`,
  )
  return { project, usage }
}

export async function producePlan(
  project: Project,
  opts: PlanGenOpts,
  runStart: number,
): Promise<{ plan: Plan; usage: LlmUsage }> {
  const kindSequence = sampleKindSequence(
    opts.rounds,
    opts.reviews,
    opts.refactors,
  )
  progress(
    `sampled kind sequence (${opts.rounds} builds + ${opts.reviews} reviews + ${opts.refactors} refactors)`,
  )
  const { plan, usage } = await withTicker("fixture: generating plan…", () =>
    generatePlan(project, opts, kindSequence),
  )
  progress(
    `plan ready (${formatSeconds(usage.wallMs)}, cumulative ${formatSeconds(Date.now() - runStart)})`,
  )
  return { plan, usage }
}

export async function runCoderStage(
  project: Project,
  plan: Plan,
  planMeta: {
    rounds: number
    students: number
    reviews: number
    refactors: number
  },
  coderOpts: CoderRunOpts & { plannerSpec: FixtureModelSpec },
  planDir: string,
  repoDir: string,
  runStart: number,
  plannerUsage: LlmUsage,
): Promise<void> {
  initRepo(repoDir)

  const state = await runCoderLoop(project, plan, coderOpts, repoDir, runStart)

  const reviewOpts: ReviewSummaryOpts = {
    rounds: planMeta.rounds,
    complexity: project.complexity,
    students: planMeta.students,
    reviews: planMeta.reviews,
    refactors: planMeta.refactors,
    plannerSpec: coderOpts.plannerSpec,
    coderSpec: coderOpts.coderSpec,
    reviewerSpec: coderOpts.reviewerSpec,
  }
  const displayDir = `${relative(FIXTURES_DIR(), planDir)}/${basename(repoDir)}`
  writeReview(
    project,
    state,
    reviewOpts,
    plannerUsage,
    Date.now() - runStart,
    repoDir,
    displayDir,
  )
}
