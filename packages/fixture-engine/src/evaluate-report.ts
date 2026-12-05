import { basename } from "node:path"
import {
  type FixtureModelSpec,
  formatCostByMode,
  formatModelSpec,
  modelCode,
} from "@repo-edu/integrations-llm-catalog"
import type { LlmAuthMode, LlmUsage } from "@repo-edu/integrations-llm-contract"
import {
  AXIS_DESCRIPTIONS,
  AXIS_HEADINGS,
  RUBRIC_AXES,
  type Score,
} from "./evaluate-rubric"

export type RepoStatus =
  | "ok"
  | "incomplete: rate-limited"
  | "incomplete: quota-exhausted"

export interface RepoReport {
  repoDir: string
  dirName: string
  planDir: string
  styleName: string
  spec: FixtureModelSpec
  rounds: number
  totalUsage: LlmUsage
  estCost: number | undefined
  authMode: LlmAuthMode
  status: RepoStatus
  score: Score | null
  total: number | null
}

export function evaluateBasename(evaluatorSpec: FixtureModelSpec): string {
  return `_evaluate-${modelCode(evaluatorSpec)}.md`
}

function formatTokens(n: number, decimals = 1): string {
  return `${(n / 1000).toFixed(decimals)}k`
}

function formatWallSeconds(ms: number): string {
  return `${Math.round(ms / 1000)} s`
}

export function renderReport(
  evaluatorSpec: FixtureModelSpec,
  rootDir: string,
  reports: RepoReport[],
): string {
  const repoLabelOf = (r: RepoReport): string =>
    `${basename(r.planDir)}/${r.dirName}`
  const sorted = [...reports].sort((a, b) =>
    repoLabelOf(a).localeCompare(repoLabelOf(b)),
  )
  const scored = sorted.filter(
    (r): r is RepoReport & { score: Score; total: number } =>
      r.status === "ok" && r.score !== null,
  )
  const styles = [...new Set(sorted.map((r) => r.styleName))]
  const planDirs = [...new Set(sorted.map((r) => r.planDir))].sort()
  const titleStyle = styles.length === 1 ? styles[0] : `${styles.length} styles`
  const summaryHeader = [
    `| repo | status | wall | in | cached | out | cost |`,
    `| --- | --- | --- | --- | --- | --- | --- |`,
  ]
  const summaryRows = sorted.map((r) => {
    const wall = formatWallSeconds(r.totalUsage.wallMs)
    const inT = formatTokens(r.totalUsage.inputTokens)
    const cachedT = formatTokens(r.totalUsage.cachedInputTokens)
    const outT = formatTokens(r.totalUsage.outputTokens)
    const cost = formatCostByMode(r.authMode, r.estCost)
    return `| ${repoLabelOf(r)} | ${r.status} | ${wall} | ${inT} | ${cachedT} | ${outT} | ${cost} |`
  })
  const axisHeadings = RUBRIC_AXES.map((a) => AXIS_HEADINGS[a])
  const scoresHeader = [
    `| repo | ${axisHeadings.join(" | ")} | total |`,
    `| --- | ${RUBRIC_AXES.map(() => "---").join(" | ")} | --- |`,
  ]
  const scoresRows = scored.map((r) => {
    const axes = RUBRIC_AXES.map((a) => String(r.score[a] as number)).join(
      " | ",
    )
    return `| ${repoLabelOf(r)} | ${axes} | **${r.total}** |`
  })
  const rubricHeader = [`| column | meaning |`, `| --- | --- |`]
  const rubricRows = RUBRIC_AXES.map(
    (a) => `| ${AXIS_HEADINGS[a]} | ${AXIS_DESCRIPTIONS[a]} |`,
  )
  const notes = scored.map((r) => {
    const heading = `### ${basename(r.planDir)}/${r.dirName} — ${formatModelSpec(r.spec)} (${r.styleName})`
    const bullets = RUBRIC_AXES.map((axis) => {
      const note = r.score.notes[axis]?.trim() ?? ""
      const score = r.score[axis] as number
      return note
        ? `- **${axis}** (${score}): ${note}`
        : `- **${axis}** (${score}):`
    })
    return [heading, "", ...bullets].join("\n")
  })
  const incomplete = sorted.filter((r) => r.status !== "ok")
  const scoresHeading =
    incomplete.length > 0 ? "## Scores (scored-only)" : "## Scores"
  return [
    `# Repo evaluation — ${titleStyle}`,
    "",
    `Root: \`${rootDir}\``,
    `Plan dir(s):`,
    ...planDirs.map((p) => `- \`${p}\``),
    `Evaluator: ${formatModelSpec(evaluatorSpec)}`,
    "",
    "Costs use the pricing snapshot in `@repo-edu/integrations-llm-catalog/pricing.ts`.",
    "Subscription-mode rows are prefixed with `~` (API-equivalent cost); `usd: —` means the model has no rate card.",
    "Incomplete repos (rate-limited / quota-exhausted) appear in the Summary with their completed-round usage included in totals, but are excluded from the Scores table and rubric averages.",
    "",
    "## Summary",
    "",
    ...summaryHeader,
    ...summaryRows,
    "",
    scoresHeading,
    "",
    ...scoresHeader,
    ...scoresRows,
    "",
    "## Rubric",
    "",
    ...rubricHeader,
    ...rubricRows,
    "",
    "## Notes",
    "",
    ...notes,
    "",
  ].join("\n")
}
