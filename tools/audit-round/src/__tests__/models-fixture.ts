import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { execa } from "execa"
import type { RoundData } from "../round-data.js"
import type { RoundFinding, TierRange } from "../round-data-findings.js"
import type { Assistant } from "../selection.js"
import { commitFixture } from "./git-fixture.js"
import { fixture } from "./helpers.js"

export const selection = (model: string, effort: string | null = "xhigh") => ({
  model,
  effort,
})
export const settings: RoundData["settings"] = {
  vetters: [{ assistant: "claude", ...selection("claude-vet") }],
  fix: { assistant: "codex", ...selection("coder-beta") },
}
/** Every fixture round has one vetter, so one tag names it; the panel test names two. */
export const fixtureVetTag = "aul"
export const phase = (
  phaseName: RoundData["phases"][number]["phase"],
  assistant: Assistant,
  model: string,
  milliseconds: number,
  effort = "xhigh",
  tag = fixtureVetTag,
): RoundData["phases"][number] => ({
  ...(phaseName === "vet" ? { phase: phaseName, tag } : { phase: phaseName }),
  assistant,
  model,
  effort,
  milliseconds,
  tokens: [{ model, input: 1000, cached: 500, output: 100 }],
  peakContext: null,
  compactions: 0,
})
export const finding = (
  title: string,
  outcome: "kept" | "unmatched" = "kept",
): RoundFinding => ({
  number: outcome === "kept" ? 1 : null,
  title,
  tier: "B",
  reach: "developer",
  rarity: "ordinary",
  complexity: "none",
  growthPattern: "none",
  location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
  reviews:
    outcome === "kept"
      ? [{ vet: fixtureVetTag, verdict: "accept", answer: null }]
      : [],
  outcome,
  finalTier: null,
  finalReach: null,
  finalRarity: null,
})
export const round = (
  target: string,
  roundNumber: number,
  started: string,
  auditor: RoundData["auditor"],
  roundSettings: RoundData["settings"],
  phases: RoundData["phases"],
  commits: RoundData["commits"],
  findings: RoundFinding[] = [finding(`${auditor.model} yield`)],
) => ({
  target,
  round: roundNumber,
  tag: auditor.assistant === "claude" ? "aul" : "oul",
  started,
  status: "finished" as const,
  settings: roundSettings,
  auditor,
  phases,
  commits,
  findings,
  judge: null,
})
export async function commit(
  cwd: string,
  subject: string,
  body: string,
  committedAt?: string,
): Promise<string> {
  await execa(
    "git",
    ["commit", "--allow-empty", "-q", "-m", subject, "-m", body],
    {
      cwd,
      env:
        committedAt === undefined
          ? undefined
          : {
              GIT_AUTHOR_DATE: committedAt,
              GIT_COMMITTER_DATE: committedAt,
            },
    },
  )
  return (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout
}
export async function modelFixture(t: TestContext) {
  const f = await fixture(t)
  await writeFile(join(f.root, "pnpm-workspace.yaml"), "packages: []\n")
  await commitFixture(f.root)
  const planRoot = join(f.root, "../plan")
  await commitFixture(planRoot)
  return { ...f, planRoot, roundRoot: f.runtime.roundRoot }
}
export type StepHost = "repo-edu" | "plan" | "both"
function archivedPlanSource(hosts: readonly StepHost[]): string {
  const sentence = (host: StepHost) =>
    host === "repo-edu"
      ? "Hosted in Repo Edu."
      : host === "plan"
        ? "Hosted in the plan repo."
        : "Hosted in both repos."
  return `# Fixture plan

## Implementation plan

${hosts
  .map(
    (host, index) =>
      `${index + 1}. **Fixture step ${index + 1}.** ${sentence(host)}`,
  )
  .join("\n")}
`
}
export async function archivePlan(
  planRoot: string,
  stem: string,
  hosts: readonly StepHost[],
  splitPeer = false,
): Promise<string> {
  const directory = join(planRoot, "archive", stem)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, splitPeer ? `${stem}.md` : "plan.md"),
    archivedPlanSource(hosts),
  )
  return directory
}
/** The body of one planning auditor section, named by its tier range. */
export const planningAuditors = (report: string, range: TierRange) =>
  report
    .split(`## Planning auditors, ${range} findings\n\n`)[1]
    .split(
      range === "A/B"
        ? "\n\n## Planning auditors, C findings"
        : "\n\n## Implementation auditors",
    )[0]
/** The body of one implementation auditor section, named by its tier range. */
export const implementationAuditors = (report: string, range: TierRange) =>
  report
    .split(`## Implementation auditors, ${range} findings\n\n`)[1]
    .split(
      range === "A/B"
        ? "\n\n## Implementation auditors, C findings"
        : "\n\nAuditor rows sort by",
    )[0]
/** The body of one planning paired auditor section, named by its tier range. */
export const planningPairedAuditors = (report: string, range: TierRange) =>
  report
    .split(`## Planning paired auditors, ${range} findings\n\n`)[1]
    .split(
      range === "A/B"
        ? "\n\n## Planning paired auditors, C findings"
        : "\n\n## Implementation paired auditors",
    )[0]
/** The body of one implementation paired auditor section, named by its tier range. */
export const implementationPairedAuditors = (
  report: string,
  range: TierRange,
) =>
  report
    .split(`## Implementation paired auditors, ${range} findings\n\n`)[1]
    .split(
      range === "A/B"
        ? "\n\n## Implementation paired auditors, C findings"
        : "\n\nPaired tables count only",
    )[0]
/** The body of one coder section, named by its tier range. */
export const coderSection = (report: string, range: TierRange) =>
  report
    .split(`## Coders, ${range} findings\n\n`)[1]
    .split(
      range === "A/B" ? "\n\n## Coders, C findings" : "\n\nRows sort by",
    )[0]
export function findings(count: number, label: string): RoundFinding[] {
  return Array.from({ length: count }, (_, index) => ({
    ...finding(`${label} ${index + 1}`),
    number: index + 1,
  }))
}
export type Review = RoundFinding["reviews"][number]
/** A vetter's review, with the rebuttal's agreement on any verdict it answers. */
export const review = (
  vet: string,
  verdict: Review["verdict"],
  extra: Partial<Review> = {},
): Review => ({
  vet,
  verdict,
  answer:
    verdict === "accept"
      ? null
      : verdict === "needs-user-ruling"
        ? "for-user-ruling"
        : "agree",
  ...extra,
})
export const panelVets = {
  alpha: phase("vet", "claude", "vet-alpha", 60000, "xhigh", "atl"),
  beta: phase("vet", "codex", "vet-beta", 60000, "xhigh", "obl"),
  gamma: phase("vet", "claude", "vet-gamma", 60000, "medium", "abm"),
}
export const panelSettings = (
  vets: readonly RoundData["phases"][number][],
): RoundData["settings"] => ({
  ...settings,
  vetters: vets.map((vet) => ({
    assistant: vet.assistant,
    model: vet.model,
    effort: vet.effort,
  })),
})
export const ruledFinding = (
  number: number,
  title: string,
  tier: RoundFinding["tier"],
  reviews: readonly Review[],
  ruling?: Omit<NonNullable<RoundFinding["ruling"]>, "namedBy">,
): RoundFinding => ({
  ...finding(title),
  number,
  tier,
  reviews: [...reviews],
  ...(ruling === undefined ? {} : { ruling: { ...ruling, namedBy: "user" } }),
})
