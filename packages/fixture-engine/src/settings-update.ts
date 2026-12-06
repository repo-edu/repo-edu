import {
  type FixtureModelSpec,
  modelCode,
} from "@repo-edu/integrations-llm-catalog"
import { SETTINGS, type Settings } from "./defaults"
import type { PlanGenOpts, ProjectGenOpts } from "./planner"

export function settingsForProject(
  prev: Settings,
  opts: ProjectGenOpts,
): Settings {
  return {
    ...prev,
    mp: modelCode(opts.plannerSpec),
    complexity: opts.complexity,
  }
}

export function settingsForPlan(prev: Settings, opts: PlanGenOpts): Settings {
  return {
    ...prev,
    mp: modelCode(opts.plannerSpec),
    students: opts.students,
    rounds: opts.rounds,
    coderInteraction: opts.coderInteraction,
    reviews: opts.reviews,
    refactors: opts.refactors,
    style: opts.style,
  }
}

export function settingsForRepo(
  prev: Settings,
  opts: {
    coderSpec: FixtureModelSpec
    reviewerSpec: FixtureModelSpec
    comments: number
  },
): Settings {
  return {
    ...prev,
    mc: modelCode(opts.coderSpec),
    mr: modelCode(opts.reviewerSpec),
    comments: opts.comments,
  }
}

export function settingsForEvaluate(
  prev: Settings,
  opts: { evaluatorSpec: FixtureModelSpec },
): Settings {
  return {
    ...prev,
    me: modelCode(opts.evaluatorSpec),
  }
}

export function currentSettings(): Settings {
  return SETTINGS()
}
