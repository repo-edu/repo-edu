import { spawnSync } from "node:child_process"
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, resolve } from "node:path"
import {
  type FixtureModelSpec,
  formatModelSpec,
  parseRepoDirCode,
  tokenCostUsd,
} from "@repo-edu/integrations-llm-catalog"
import type { LlmAuthMode, LlmUsage } from "@repo-edu/integrations-llm-contract"
import {
  PLAN_BASENAME,
  QUOTA_EXHAUSTED_BASENAME,
  RATE_LIMITED_BASENAME,
  STATE_BASENAME,
} from "./constants"
import {
  evaluateBasename,
  type RepoReport,
  type RepoStatus,
  renderReport,
} from "./evaluate-report"
import { buildPrompt, parseScore, totalScore } from "./evaluate-rubric"
import { emptyUsage, generateText } from "./llm-client"
import { fail, formatSeconds } from "./log"
import { type CapMarker, hasCapMarker, readCapMarker } from "./markers"
import { markdownToPlan } from "./plan-md"
import { loadSection } from "./prompt-loader"

interface RoundUsage {
  kind?: "build" | "review" | "refactor"
  usage: LlmUsage
}

function statusFromMarker(marker: CapMarker): RepoStatus {
  return marker.kind === "rate_limit"
    ? "incomplete: rate-limited"
    : "incomplete: quota-exhausted"
}

function isDir(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory()
}

function findProjectMdInDir(dir: string): string | null {
  const direct = resolve(dir, "project.md")
  if (existsSync(direct)) return direct
  let latest: string | null = null
  let n = 2
  while (existsSync(resolve(dir, `project-v${n}.md`))) {
    latest = resolve(dir, `project-v${n}.md`)
    n++
  }
  return latest
}

export function resolveProjectFromPlan(
  planDir: string,
  recordedProjectFile: string,
): string {
  const recorded = resolve(planDir, recordedProjectFile)
  if (existsSync(recorded)) return recorded
  let dir = dirname(planDir)
  while (true) {
    const found = findProjectMdInDir(dir)
    if (found) return found
    const parent = dirname(dir)
    if (parent === dir) return recorded
    dir = parent
  }
}

export function findRepoDirs(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    if (!isDir(dir)) return
    if (
      existsSync(resolve(dir, STATE_BASENAME)) ||
      existsSync(resolve(dir, RATE_LIMITED_BASENAME)) ||
      existsSync(resolve(dir, QUOTA_EXHAUSTED_BASENAME))
    ) {
      out.push(dir)
      return
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith(".")) continue
      walk(resolve(dir, entry.name))
    }
  }
  walk(root)
  return out
}

function readState(repoDir: string): RoundUsage[] {
  const path = resolve(repoDir, STATE_BASENAME)
  if (!existsSync(path)) return []
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    rounds: RoundUsage[]
  }
  return raw.rounds
}

function estimateCost(
  rounds: RoundUsage[],
  coderSpec: FixtureModelSpec,
  reviewerSpec: FixtureModelSpec | undefined,
): number | undefined {
  let total = 0
  let anyPriced = false
  for (const r of rounds) {
    const spec = r.kind === "review" && reviewerSpec ? reviewerSpec : coderSpec
    const usd = tokenCostUsd(spec, r.usage)
    if (usd === undefined) continue
    anyPriced = true
    total += usd
  }
  return anyPriced ? total : undefined
}

function aggregateUsage(rounds: RoundUsage[]): LlmUsage {
  const acc = emptyUsage(rounds[0]?.usage.authMode ?? "api")
  for (const r of rounds) {
    acc.inputTokens += r.usage.inputTokens
    acc.cachedInputTokens += r.usage.cachedInputTokens
    acc.outputTokens += r.usage.outputTokens
    acc.reasoningOutputTokens += r.usage.reasoningOutputTokens
    acc.wallMs += r.usage.wallMs
  }
  return acc
}

function gitLs(repoDir: string): string[] {
  const r = spawnSync("git", ["-C", repoDir, "ls-files"], { encoding: "utf8" })
  if (r.status !== 0) fail(`git ls-files failed in ${repoDir}: ${r.stderr}`)
  return r.stdout.split("\n").filter(Boolean)
}

function gitLog(repoDir: string): string {
  const r = spawnSync(
    "git",
    [
      "-C",
      repoDir,
      "log",
      "--all",
      "--date=short",
      "--pretty=format:%h %an <%ae> %ad %s",
      "--stat",
    ],
    { encoding: "utf8" },
  )
  if (r.status !== 0) fail(`git log failed in ${repoDir}: ${r.stderr}`)
  return r.stdout
}

function readFiles(repoDir: string, paths: string[]): string {
  const blocks: string[] = []
  for (const p of paths) {
    const abs = resolve(repoDir, p)
    if (!existsSync(abs)) continue
    const text = readFileSync(abs, "utf8")
    blocks.push(`### ${p}\n\n\`\`\`\n${text}\n\`\`\``)
  }
  return blocks.join("\n\n")
}

interface PlanContext {
  planDir: string
  planText: string
  projectText: string
  styleName: string
  styleDescription: string
}

function loadPlanContext(
  cache: Map<string, PlanContext>,
  repoDir: string,
): PlanContext {
  const planDir = dirname(repoDir)
  const cached = cache.get(planDir)
  if (cached) return cached
  const planPath = resolve(planDir, PLAN_BASENAME)
  if (!existsSync(planPath)) {
    fail(
      `no plan.md in repo's parent dir: ${planDir} (expected at ${planPath})`,
    )
  }
  const planText = readFileSync(planPath, "utf8")
  const { meta } = markdownToPlan(planText)
  const projectPath = resolveProjectFromPlan(planDir, meta.projectFile)
  if (!existsSync(projectPath)) fail(`project file not found: ${projectPath}`)
  const projectText = readFileSync(projectPath, "utf8")
  const styleDescription = loadSection("planner/style", meta.style)
  const ctx: PlanContext = {
    planDir,
    planText,
    projectText,
    styleName: meta.style,
    styleDescription,
  }
  cache.set(planDir, ctx)
  return ctx
}

export interface EvaluateOpts {
  rootDir: string
  evaluatorSpec: FixtureModelSpec
  outPath: string | null
  runStart: number
}

export interface EvaluateResult {
  outPath: string
  reportCount: number
}

export async function runEvaluate(opts: EvaluateOpts): Promise<EvaluateResult> {
  if (!isDir(opts.rootDir)) fail(`not a directory: ${opts.rootDir}`)
  const repoDirs = findRepoDirs(opts.rootDir)
  if (repoDirs.length === 0) {
    fail(
      `no repo dirs under ${opts.rootDir} (looking for directories containing ${STATE_BASENAME}, ${RATE_LIMITED_BASENAME}, or ${QUOTA_EXHAUSTED_BASENAME})`,
    )
  }

  process.stdout.write(
    `evaluate: ${repoDirs.length} repo(s) under ${opts.rootDir}, evaluator=${formatModelSpec(opts.evaluatorSpec)}\n`,
  )

  const planCache = new Map<string, PlanContext>()
  const reports: RepoReport[] = []
  for (const repoDir of repoDirs) {
    const name = basename(repoDir)
    const ctx = loadPlanContext(planCache, repoDir)
    const parsed = parseRepoDirCode(name)
    if (!parsed) {
      process.stdout.write(
        `evaluate: skipping ${basename(ctx.planDir)}/${name} (unrecognised repo dir name)\n`,
      )
      continue
    }
    const rounds = readState(repoDir)
    const totalUsage = aggregateUsage(rounds)
    const estCost = estimateCost(rounds, parsed.spec, parsed.reviewerSpec)
    const marker = hasCapMarker(repoDir) ? readCapMarker(repoDir) : null

    if (marker) {
      const status = statusFromMarker(marker)
      const authMode: LlmAuthMode =
        rounds.length > 0
          ? totalUsage.authMode
          : (marker.authMode ?? totalUsage.authMode)
      process.stdout.write(
        `evaluate: ${basename(ctx.planDir)}/${name} ${status} (${rounds.length} completed round(s)) — skipping rubric\n`,
      )
      reports.push({
        repoDir,
        dirName: name,
        planDir: ctx.planDir,
        styleName: ctx.styleName,
        spec: parsed.spec,
        rounds: rounds.length,
        totalUsage,
        estCost,
        authMode,
        status,
        score: null,
        total: null,
      })
      continue
    }

    const tree = gitLs(repoDir)
    const files = readFiles(repoDir, tree)
    const logText = gitLog(repoDir)

    const prompt = buildPrompt({
      project: ctx.projectText,
      plan: ctx.planText,
      styleName: ctx.styleName,
      styleDescription: ctx.styleDescription,
      repoTree: tree,
      repoFiles: files,
      gitLogText: logText,
    })

    process.stdout.write(`evaluate: scoring ${basename(ctx.planDir)}/${name}`)
    const { reply, usage } = await generateText(opts.evaluatorSpec, prompt)
    const score = parseScore(reply)
    process.stdout.write(
      ` (${formatSeconds(usage.wallMs)}, cumulative ${formatSeconds(Date.now() - opts.runStart)})\n`,
    )
    reports.push({
      repoDir,
      dirName: name,
      planDir: ctx.planDir,
      styleName: ctx.styleName,
      spec: parsed.spec,
      rounds: rounds.length,
      totalUsage,
      estCost,
      authMode: totalUsage.authMode,
      status: "ok",
      score,
      total: totalScore(score),
    })
  }

  if (reports.length === 0) {
    fail(
      `no repos with recognised m<code>-o<digit> names under ${opts.rootDir}`,
    )
  }

  const out = renderReport(opts.evaluatorSpec, opts.rootDir, reports)
  const resolvedOutPath =
    opts.outPath ?? resolve(opts.rootDir, evaluateBasename(opts.evaluatorSpec))
  writeFileSync(resolvedOutPath, out)
  process.stdout.write(`evaluate: wrote ${resolvedOutPath}\n`)
  return { outPath: resolvedOutPath, reportCount: reports.length }
}
