import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, isAbsolute, relative, resolve } from "node:path"
import { modelCode } from "@repo-edu/integrations-llm-catalog"
import { FIXTURES_DIR, PLAN_BASENAME } from "./constants"
import { resolveProjectFromPlan } from "./evaluate"
import { emit, fail, progress } from "./log"
import {
  nextAvailable,
  type PlanNameOpts,
  planPostfix,
  type RepoNameOpts,
  repoPostfix,
} from "./naming"
import {
  markdownToPlan,
  type Plan,
  type PlanMeta,
  planToMarkdown,
} from "./plan-md"
import { validatePlan } from "./planner"
import {
  markdownToProject,
  type Project,
  projectToMarkdown,
} from "./project-md"
import { writeState } from "./state"

function projectDir(project: Project): string {
  return resolve(FIXTURES_DIR(), `c${project.complexity}-${project.name}`)
}

export function resolveFrom(path: string): string {
  return isAbsolute(path) ? path : resolve(FIXTURES_DIR(), path)
}

export function isDir(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory()
}

export function latestVersion(
  dir: string,
  base: string,
  ext: string,
): string | null {
  let latest: string | null = null
  if (existsSync(resolve(dir, `${base}${ext}`))) {
    latest = resolve(dir, `${base}${ext}`)
  }
  let n = 2
  while (existsSync(resolve(dir, `${base}-v${n}${ext}`))) {
    latest = resolve(dir, `${base}-v${n}${ext}`)
    n++
  }
  return latest
}

export function resolveSinglePlan(dir: string): string {
  const direct = resolve(dir, PLAN_BASENAME)
  if (existsSync(direct)) return direct
  const planDirs = readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(resolve(dir, entry.name, PLAN_BASENAME)),
    )
    .map((entry) => entry.name)
  if (planDirs.length === 0) {
    fail(`no plan.md or plan subdirectory found in: ${dir}`)
  }
  if (planDirs.length > 1) {
    fail(
      `multiple plan subdirs in ${dir}; pass one explicitly:\n  ${planDirs.sort().join("\n  ")}`,
    )
  }
  return resolve(dir, planDirs[0], PLAN_BASENAME)
}

export function archiveProject(project: Project): string {
  const dir = projectDir(project)
  mkdirSync(dir, { recursive: true })
  const name = nextAvailable(dir, "project", ".md")
  const path = resolve(dir, name)
  writeFileSync(path, projectToMarkdown(project))
  progress(`archived project to ${path}`)
  writeState({ project: relative(FIXTURES_DIR(), path), plan: null })
  return name
}

export function reservePlanDir(project: Project, opts: PlanNameOpts): string {
  const parentDir = projectDir(project)
  mkdirSync(parentDir, { recursive: true })
  const planDirName = nextAvailable(parentDir, planPostfix(opts))
  const planDir = resolve(parentDir, planDirName)
  mkdirSync(planDir, { recursive: true })
  return planDir
}

export function reserveRepoDir(planDir: string, opts: RepoNameOpts): string {
  const dirName = nextAvailable(planDir, repoPostfix(opts))
  const dir = resolve(planDir, dirName)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function archivePlanIntoDir(
  project: Project,
  plan: Plan,
  opts: PlanNameOpts,
  projectPath: string,
  planDir: string,
): string {
  const planPath = resolve(planDir, PLAN_BASENAME)
  const meta: PlanMeta = {
    project: project.name,
    projectFile: relative(planDir, projectPath),
    planner: modelCode(opts.plannerSpec),
    rounds: opts.rounds,
    students: opts.students,
    reviews: opts.reviews,
    refactors: opts.refactors,
    coderInteraction: opts.coderInteraction,
    style: opts.style,
  }
  writeFileSync(planPath, planToMarkdown({ meta, plan }))
  progress(`archived plan to ${planPath}`)
  writeState({
    project: relative(FIXTURES_DIR(), projectPath),
    plan: relative(FIXTURES_DIR(), planPath),
  })
  return planPath
}

export function emitPlan(
  project: Project,
  plan: Plan,
  opts: PlanNameOpts,
  projectFile: string,
): void {
  emit(
    1,
    planToMarkdown({
      meta: {
        project: project.name,
        projectFile,
        planner: modelCode(opts.plannerSpec),
        rounds: opts.rounds,
        students: opts.students,
        reviews: opts.reviews,
        refactors: opts.refactors,
        coderInteraction: opts.coderInteraction,
        style: opts.style,
      },
      plan,
    }),
  )
}

export function loadProjectFrom(path: string): Project {
  if (!existsSync(path)) fail(`project file not found: ${path}`)
  return markdownToProject(readFileSync(path, "utf8"))
}

export function loadPlanFrom(path: string): {
  meta: PlanMeta
  plan: Plan
  project: Project
} {
  if (!existsSync(path)) fail(`plan file not found: ${path}`)
  const pf = markdownToPlan(readFileSync(path, "utf8"))
  const projectPath = resolveProjectFromPlan(dirname(path), pf.meta.projectFile)
  const project = loadProjectFrom(projectPath)
  validatePlan(pf.plan, pf.meta.students, pf.plan.commits.length)
  return { meta: pf.meta, plan: pf.plan, project }
}
