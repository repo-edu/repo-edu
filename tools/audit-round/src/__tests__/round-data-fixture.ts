import type { CommitRoundData, ImplementationRoundData } from "../round-data.js"
import type { SingleRoundData } from "../round-data-files.js"
import type { ReportFinding } from "../round-data-findings.js"

export const settings: ImplementationRoundData["settings"] = {
  vetters: [{ assistant: "claude", model: "claude-opus-5", effort: "high" }],
  fix: { assistant: "codex", model: "gpt-6.1-sol", effort: "high" },
}

export const measured = {
  milliseconds: 1200,
  tokens: [],
  peakContext: null,
  compactions: 0,
}

export const reportFinding = (
  number: number,
  title: string,
  tier: ReportFinding["tier"] = "B",
  reach: ReportFinding["reach"] = "developer",
  rarity: ReportFinding["rarity"] = "ordinary",
): ReportFinding => ({
  number,
  title,
  tier,
  reach,
  rarity,
  ...(rarity === "ordinary" ? {} : { harm: "low" as const }),
  complexity: "none",
  growthPattern: "none",
  location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
})

export const entry = (
  target: string,
  round: number,
  status: ImplementationRoundData["status"] = "finished",
): SingleRoundData<ImplementationRoundData> => ({
  target,
  round,
  tag: "oth",
  started: `2026-10-${String(round).padStart(2, "0")}T10:00:00.000Z`,
  status,
  settings,
  auditor: {
    assistant: "codex",
    model: "gpt-6.1-sol",
    effort: "high",
    chosenBy: "settings",
  },
  phases: [],
  commits: [],
  findings: [],
  judge: null,
  scope: "1",
  judgedRepos: ["repo-edu"],
})

export const commitEntry = (
  target: string,
  round: number,
  status: CommitRoundData["status"] = "finished",
): SingleRoundData<CommitRoundData> => {
  const { scope: _scope, ...common } = entry(target, round, status)
  const group = {
    repository: "repo-edu" as const,
    commits: ["a".repeat(40)],
    startingHead: "b".repeat(40),
  }
  return {
    ...common,
    originalGroups: [group],
    groups: [group],
  }
}
