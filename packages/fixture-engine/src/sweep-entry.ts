import { relative } from "node:path"
import { parseShortCode } from "@repo-edu/integrations-llm-catalog"
import type { LlmUsage } from "@repo-edu/integrations-llm-contract"
import { FIXTURES_DIR } from "./constants"
import { readSettings, type Settings } from "./defaults"
import {
  archivePlanIntoDir,
  emitPlan,
  reservePlanDir,
  reserveRepoDir,
} from "./fixture-archive"
import {
  initLogs,
  producePlan,
  runCoderStage,
  writeActiveCapMarker,
} from "./fixture-shared"
import { emptyUsage } from "./llm-client"
import type { PlanNameOpts, RepoNameOpts } from "./naming"
import type { Plan } from "./plan-md"
import type { Project } from "./project-md"
import { writeSettings } from "./settings-render"
import type { SweepFromPlan } from "./sweep-from"

interface EntryPlan {
  plan: Plan
  planDir: string
  plannerUsage: LlmUsage
}

export async function archivePlanForEntry(
  project: Project,
  projectPath: string,
  entrySettings: Settings,
  verbosity: number,
  runStart: number,
): Promise<EntryPlan> {
  const plannerSpec = parseShortCode(entrySettings.mp, "mp")
  const planNameOpts: PlanNameOpts = {
    plannerSpec,
    complexity: project.complexity,
    students: entrySettings.students,
    rounds: entrySettings.rounds,
    reviews: entrySettings.reviews,
    refactors: entrySettings.refactors,
    coderInteraction: entrySettings.coderInteraction,
    style: entrySettings.style,
  }
  const planDir = reservePlanDir(project, planNameOpts)
  initLogs(verbosity, planDir)
  const planGenOpts = {
    plannerSpec,
    rounds: entrySettings.rounds,
    students: entrySettings.students,
    reviews: entrySettings.reviews,
    refactors: entrySettings.refactors,
    coderInteraction: entrySettings.coderInteraction,
    style: entrySettings.style,
  }
  const { plan, usage: plannerUsage } = await producePlan(
    project,
    planGenOpts,
    runStart,
  )
  archivePlanIntoDir(project, plan, planNameOpts, projectPath, planDir)
  emitPlan(project, plan, planNameOpts, relative(planDir, projectPath))
  writeSettings(planDir, entrySettings)
  writeSettings(FIXTURES_DIR(), entrySettings)
  return { plan, planDir, plannerUsage }
}

export async function runRepoForEntry(
  project: Project,
  plan: Plan,
  planDir: string,
  entrySettings: Settings,
  verbosity: number,
  runStart: number,
  plannerUsage: LlmUsage,
): Promise<void> {
  const plannerSpec = parseShortCode(entrySettings.mp, "mp")
  const coderSpec = parseShortCode(entrySettings.mc, "mc")
  const reviewerSpec = parseShortCode(entrySettings.mr, "mc")
  const repoNameOpts: RepoNameOpts = {
    coderSpec,
    reviewerSpec,
    comments: entrySettings.comments,
    reviews: entrySettings.reviews,
  }
  const repoDir = reserveRepoDir(planDir, repoNameOpts)
  initLogs(verbosity, repoDir)
  try {
    await runCoderStage(
      project,
      plan,
      {
        rounds: entrySettings.rounds,
        students: entrySettings.students,
        reviews: entrySettings.reviews,
        refactors: entrySettings.refactors,
      },
      {
        coderSpec,
        reviewerSpec,
        comments: entrySettings.comments,
        students: entrySettings.students,
        plannerSpec,
      },
      planDir,
      repoDir,
      runStart,
      plannerUsage,
    )
  } catch (err) {
    writeActiveCapMarker(repoDir, err)
    throw err
  }
  writeSettings(repoDir, entrySettings)
  writeSettings(FIXTURES_DIR(), entrySettings)
}

export async function runRepoForExistingPlan(
  from: SweepFromPlan,
  entrySettings: Settings,
  verbosity: number,
  runStart: number,
): Promise<void> {
  const coderSpec = parseShortCode(entrySettings.mc, "mc")
  const reviewerSpec = parseShortCode(entrySettings.mr, "mc")
  const plannerSpec = parseShortCode(from.meta.planner, "mp")
  const repoNameOpts: RepoNameOpts = {
    coderSpec,
    reviewerSpec,
    comments: entrySettings.comments,
    reviews: from.meta.reviews,
  }
  const repoDir = reserveRepoDir(from.planDir, repoNameOpts)
  initLogs(verbosity, repoDir)
  try {
    await runCoderStage(
      from.project,
      from.plan,
      {
        rounds: from.meta.rounds,
        students: from.meta.students,
        reviews: from.meta.reviews,
        refactors: from.meta.refactors,
      },
      {
        coderSpec,
        reviewerSpec,
        comments: entrySettings.comments,
        students: from.meta.students,
        plannerSpec,
      },
      from.planDir,
      repoDir,
      runStart,
      emptyUsage(),
    )
  } catch (err) {
    writeActiveCapMarker(repoDir, err)
    throw err
  }
  const prevPlanSettings = readSettings(from.planDir)
  const updated: Settings = {
    ...prevPlanSettings,
    mc: entrySettings.mc,
    mr: entrySettings.mr,
    comments: entrySettings.comments,
  }
  writeSettings(repoDir, updated)
  writeSettings(FIXTURES_DIR(), updated)
}
