import { existsSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"
import type { SweepOpts } from "./cli"
import { PLAN_BASENAME } from "./constants"
import {
  isDir,
  latestVersion,
  loadPlanFrom,
  loadProjectFrom,
  resolveFrom,
  resolveSinglePlan,
} from "./fixture-archive"
import { fail } from "./log"
import type { Plan, PlanMeta } from "./plan-md"
import type { Project } from "./project-md"
import { readState } from "./state"
import type { SweepPhase } from "./sweep-file"

type SweepFromKind = "project" | "plan"

interface SweepFromProject {
  kind: "project"
  project: Project
  projectPath: string
}

export interface SweepFromPlan {
  kind: "plan"
  project: Project
  planPath: string
  planDir: string
  plan: Plan
  meta: PlanMeta
}

type SweepFrom = SweepFromProject | SweepFromPlan

function loadSweepFromAsProject(absPath: string): SweepFromProject {
  const projectPath = isDir(absPath)
    ? (latestVersion(absPath, "project", ".md") ??
      fail(`no project.md found in directory: ${absPath}`))
    : absPath
  const project = loadProjectFrom(projectPath)
  return { kind: "project", project, projectPath }
}

function loadSweepFromAsPlan(absPath: string): SweepFromPlan {
  const planPath = isDir(absPath) ? resolveSinglePlan(absPath) : absPath
  const planDir = dirname(planPath)
  const { meta, plan, project } = loadPlanFrom(planPath)
  return { kind: "plan", project, planPath, planDir, plan, meta }
}

function classifyFromPath(absPath: string): SweepFromKind {
  if (isDir(absPath)) {
    if (existsSync(resolve(absPath, PLAN_BASENAME))) return "plan"
    if (latestVersion(absPath, "project", ".md") !== null) return "project"
    fail(
      `--from=${absPath}: directory has no plan.md or project*.md; cannot classify as project or plan`,
    )
  }
  const base = basename(absPath)
  if (base === PLAN_BASENAME) return "plan"
  if (/^project(?:-v\d+)?\.md$/.test(base)) return "project"
  fail(
    `--from=${absPath}: filename must be plan.md or project[-vN].md, or a directory containing one`,
  )
}

export function resolveSweepFrom(
  opts: SweepOpts,
  phase: SweepPhase,
): SweepFrom {
  if (opts.fromPath) {
    const abs = resolveFrom(opts.fromPath)
    if (!existsSync(abs)) fail(`--from path not found: ${abs}`)
    const kind = classifyFromPath(abs)
    if (kind === "plan") {
      if (phase === "plan") {
        fail(
          "sweep on a plan-phase key cannot reuse an existing plan; pass --from=<project> or omit it",
        )
      }
      return loadSweepFromAsPlan(abs)
    }
    return loadSweepFromAsProject(abs)
  }
  const state = readState()
  if (phase === "repo" && state.plan) {
    return loadSweepFromAsPlan(resolveFrom(state.plan))
  }
  if (state.project) {
    return loadSweepFromAsProject(resolveFrom(state.project))
  }
  fail(
    phase === "plan"
      ? "sweep on a plan-phase key requires --from=<project> or a project in .fixture-state.json (run `fixture project` first)"
      : "sweep on a repo-phase key requires --from=<project|plan> or an entry in .fixture-state.json",
  )
}
