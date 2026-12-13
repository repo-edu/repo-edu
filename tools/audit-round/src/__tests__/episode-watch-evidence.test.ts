import assert from "node:assert/strict"
import { test } from "node:test"
import { joinedEpisode } from "../episode.js"
import { formatWatchEvidence } from "../episode-watch-evidence.js"
import type {
  ImplementationMergeRoundData,
  ImplementationRoundData,
  PlanningMergeRoundData,
  PlanningRoundData,
} from "../round-data.js"
import { groupRoundEntries } from "../round-data-files.js"
import {
  areas,
  bullet,
  commit,
  correction,
  history,
  ratings,
  watchRoundDataFixture,
} from "./episode-fixture.js"

test("the watch view keeps only the reduced repository and commit evidence", () => {
  const recurring = ratings
    .replace("growth-pattern:none", "growth-pattern:recurrence")
    .replace("complexity:none", "complexity:low")
  const newestSubject =
    "example/impl-audit-1 oth growth-none c1 redesign(audit-round): newest"
  const earlierSubject =
    "example/impl-audit-1 oth growth-none c1 redesign(audit-round): earlier"
  const unreadableSubject =
    "example/impl-audit-1 oth growth-none c1 fix(audit-round): unreadable"
  const planSubject = "example/plan-audit oth growth-none c1: reopen the shape"
  const logs = {
    "repo-edu": [
      {
        ...commit(newestSubject, bullet("area:area-a", "C", recurring)),
        sha: "a".repeat(40),
        committedAt: "2026-10-30T00:20:39+01:00",
      },
      {
        ...commit(earlierSubject, bullet("area:area-a", "C", recurring)),
        sha: "b".repeat(40),
        committedAt: "2026-10-29T00:00:00+00:00",
      },
      {
        ...commit(unreadableSubject, "- [C] [area:area-a] Old finding form."),
        sha: "c".repeat(40),
        committedAt: "2026-10-28T00:00:00+00:00",
      },
    ],
    plan: [
      {
        ...commit(
          planSubject,
          `- C [field:missing] [section:decisions] ${recurring} Correct: the plan.`,
          ["example.md", "example-widen.md"],
          [{ from: "example.md", to: "example-widen.md" }],
        ),
        sha: "d".repeat(40),
        committedAt: "2026-10-27T00:00:00+00:00",
      },
    ],
  }
  const joined = joinedEpisode(logs, "example", areas)
  for (const commit of joined.repositories[1].commits) {
    assert.equal("loose" in commit, false)
    assert.equal("trajectory" in commit, false)
    assert.equal("tokens" in commit, false)
  }

  const formatted = formatWatchEvidence(joined)
  assert.match(formatted.evidence, /^\{\n {2}"repositories":/)
  assert.deepEqual(formatted.heads, {
    "repo-edu": "aaaaaa",
    plan: "dddddd",
  })
  const evidence = JSON.parse(formatted.evidence)
  assert.deepEqual(Object.keys(evidence), [
    "repositories",
    "tokens",
    "growthPatterns",
    "roundData",
  ])
  assert.deepEqual(evidence.tokens, {
    growthPattern: { recurrence: 3 },
    reach: { developer: 3 },
    rarity: { ordinary: 3 },
    harm: {},
    complexity: { low: 3 },
    sections: { decisions: 1 },
    areas: { "area-a": 2 },
    covers: {},
  })
  assert.deepEqual(evidence.growthPatterns, [
    {
      label: "recurrence",
      commits: ["repo-edu@bbbbbb", "repo-edu@aaaaaa", "plan@dddddd"],
    },
  ])
  assert.deepEqual(evidence.roundData, {})

  const plan = evidence.repositories[0]
  assert.deepEqual(Object.keys(plan), [
    "repository",
    "topic",
    "head",
    "anchor",
    "tokens",
    "runs",
    "commits",
  ])
  assert.deepEqual(
    {
      repository: plan.repository,
      topic: plan.topic,
      head: plan.head,
      anchor: plan.anchor,
      tokens: plan.tokens,
      runs: plan.runs,
    },
    {
      repository: "plan",
      topic: "example",
      head: "dddddd",
      anchor: "dddddd",
      tokens: {
        growthPattern: { recurrence: 1 },
        reach: { developer: 1 },
        rarity: { ordinary: 1 },
        harm: {},
        complexity: { low: 1 },
        sections: { decisions: 1 },
        areas: {},
        covers: {},
      },
      runs: { growthPatterns: [], complexity: [] },
    },
  )
  assert.deepEqual(plan.commits, [
    {
      sha: "dddddd",
      date: "2026-10-27",
      subject: planSubject,
      windowStart: "widening",
      findings: [`C [field:missing] [section:decisions] ${recurring} Correct`],
    },
  ])

  const repoEdu = evidence.repositories[1]
  assert.deepEqual(Object.keys(repoEdu), [
    "repository",
    "topic",
    "head",
    "anchor",
    "tokens",
    "runs",
    "commits",
  ])
  assert.deepEqual(
    {
      repository: repoEdu.repository,
      topic: repoEdu.topic,
      head: repoEdu.head,
      anchor: repoEdu.anchor,
      tokens: repoEdu.tokens,
      runs: repoEdu.runs,
    },
    {
      repository: "repo-edu",
      topic: "example",
      head: "aaaaaa",
      anchor: "cccccc",
      tokens: {
        growthPattern: { recurrence: 2 },
        reach: { developer: 2 },
        rarity: { ordinary: 2 },
        harm: {},
        complexity: { low: 2 },
        sections: {},
        areas: { "area-a": 2 },
        covers: {},
      },
      runs: {
        growthPatterns: [
          { label: "recurrence", commits: ["bbbbbb", "aaaaaa"] },
        ],
        complexity: [["bbbbbb", "aaaaaa"]],
      },
    },
  )
  assert.deepEqual(repoEdu.commits.slice(0, 2), [
    {
      sha: "aaaaaa",
      date: "2026-10-30",
      subject: newestSubject,
      windowStart: "redesign",
      findings: [`[C] [area:area-a] ${recurring} Correct`],
    },
    {
      sha: "bbbbbb",
      date: "2026-10-29",
      subject: earlierSubject,
      windowStart: "redesign",
      findings: [`[C] [area:area-a] ${recurring} Correct`],
    },
  ])
  assert.deepEqual(
    {
      sha: repoEdu.commits[2].sha,
      date: repoEdu.commits[2].date,
      subject: repoEdu.commits[2].subject,
      findings: repoEdu.commits[2].findings,
    },
    {
      sha: "cccccc",
      date: "2026-10-28",
      subject: unreadableSubject,
      findings: [],
    },
  )
  assert.match(repoEdu.commits[2].unreadable, /finding bullet/)
  for (const commit of [...plan.commits, ...repoEdu.commits]) {
    for (const field of [
      "committedAt",
      "body",
      "files",
      "renames",
      "parsed",
      "loose",
      "trajectory",
      "tokens",
    ])
      assert.equal(field in commit, false, field)
  }
})

test("the watch view keeps dropped findings from finished rounds and all unfinished findings", () => {
  const roundData = watchRoundDataFixture()
  const evidence = JSON.parse(
    formatWatchEvidence(
      joinedEpisode(
        {
          "repo-edu": history(correction()),
          plan: history(commit("other/init ath: other plan")),
        },
        "example",
        areas,
      ),
      roundData,
    ).evidence,
  )
  const planningSource = roundData.planning?.[0]
  const implementationSource = roundData.implementation?.[0]
  assert.ok(planningSource)
  assert.ok(implementationSource)
  assert.deepEqual(evidence.roundData.planning, [
    {
      target: "example-plan-audit",
      round: 3,
      commits: [{ repository: "repo-edu", sha: "aaaaaa" }],
      status: "finished",
      findings: [planningSource.effectiveFindings?.[0]],
      phases: [
        { phase: "audit", compactions: 1 },
        { phase: "fix", compactions: 0 },
      ],
    },
  ])
  assert.deepEqual(evidence.roundData.implementation, [
    {
      target: "example-impl-audit-01..01",
      round: 4,
      commits: [{ repository: "repo-edu", sha: "bbbbbb" }],
      status: "failed",
      findings: implementationSource.lanes[0].findings,
      phases: [
        { phase: "audit", compactions: 1 },
        { phase: "fix", compactions: 0 },
      ],
    },
  ])
})

test("the watch view emits one round per multi-lane round and surfaces report findings on failed merges", () => {
  const base = watchRoundDataFixture()
  const basePlan = base.planning?.[0]?.lanes[0]
  const baseImpl = base.implementation?.[0]?.lanes[0]
  assert.ok(basePlan)
  assert.ok(baseImpl)

  const planSha = "a".repeat(40)
  const implSha = "b".repeat(40)
  const cleanSha = "c".repeat(40)
  const phaseMeasurement = <P extends "audit" | "merge" | "fix">(
    phase: P,
    compactions: number,
  ) => ({
    phase,
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "high",
    milliseconds: 1_000,
    tokens: [],
    peakContext: null,
    compactions,
  })
  const planFinding = (
    number: number,
    title: string,
    outcome: "kept" | "dropped" | null,
  ) => ({
    ...basePlan.findings[0],
    number,
    title,
    outcome,
  })
  const implFinding = (
    number: number,
    title: string,
    outcome: "kept" | "dropped" | null,
  ) => ({
    ...baseImpl.findings[0],
    number,
    title,
    outcome,
  })

  // Round 1 (planning): finished two-lane merged round with 1 dropped and 1 kept merged fault.
  const planLane1: PlanningRoundData = {
    ...basePlan,
    round: 1,
    auditorIndex: 1,
    commits: [{ repository: "plan", sha: planSha }],
    findings: [planFinding(1, "Lane 1 dropped", "dropped")],
    phases: [phaseMeasurement("audit", 1)],
    judge: null,
  }
  const planLane2: PlanningRoundData = {
    ...basePlan,
    round: 1,
    tag: "abh",
    auditorIndex: 2,
    commits: [{ repository: "plan", sha: planSha }],
    findings: [
      planFinding(1, "Lane 2 duplicate of dropped", "dropped"),
      planFinding(2, "Lane 2 kept", "kept"),
    ],
    phases: [phaseMeasurement("audit", 2)],
    judge: null,
  }
  const mergedDropped = planFinding(1, "Merged dropped fault", "dropped")
  const mergedKept = planFinding(2, "Merged kept fault", "kept")
  const planMerge: PlanningMergeRoundData = {
    entryKind: "merge",
    target: basePlan.target,
    round: 1,
    tag: "abh",
    started: basePlan.started,
    status: "finished",
    phase: "detailing",
    settling: "",
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
      fix: basePlan.settings.fix,
    },
    merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
    phases: [phaseMeasurement("merge", 0), phaseMeasurement("fix", 3)],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Both lanes flagged the same dropped issue.",
      },
      {
        number: 2,
        sources: [{ auditor: 2, finding: 2 }],
        chosen: { auditor: 2, finding: 2 },
      },
    ],
    findings: [mergedDropped, mergedKept],
    commits: [{ repository: "plan", sha: planSha }],
    judge: { answer: "stop", reason: "Converged." },
  }

  // Round 2 (planning): clean two-lane finished round with no merge entry.
  const cleanLane1: PlanningRoundData = {
    ...basePlan,
    round: 2,
    auditorIndex: 1,
    commits: [{ repository: "plan", sha: cleanSha }],
    findings: [],
    phases: [phaseMeasurement("audit", 0)],
    judge: { answer: "ready", reason: "Clean." },
  }
  const cleanLane2: PlanningRoundData = {
    ...basePlan,
    round: 2,
    tag: "abh",
    auditorIndex: 2,
    commits: [{ repository: "plan", sha: cleanSha }],
    findings: [],
    phases: [phaseMeasurement("audit", 1)],
    judge: null,
  }

  // Round 3 (implementation): failed round after finished merge (surfaces merged findings).
  const impl3Lane1: ImplementationRoundData = {
    ...baseImpl,
    round: 3,
    status: "failed",
    auditorIndex: 1,
    commits: [{ repository: "repo-edu", sha: implSha }],
    findings: [implFinding(1, "Impl 3 lane 1", null)],
    phases: [phaseMeasurement("audit", 1)],
    judge: null,
  }
  const impl3Lane2: ImplementationRoundData = {
    ...baseImpl,
    round: 3,
    tag: "abh",
    status: "failed",
    auditorIndex: 2,
    commits: [],
    findings: [implFinding(1, "Impl 3 lane 2", null)],
    phases: [phaseMeasurement("audit", 0)],
    judge: null,
  }
  const impl3MergedFinding = implFinding(1, "Impl 3 merged fault", null)
  const impl3Merge: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: baseImpl.target,
    round: 3,
    tag: "abh",
    started: baseImpl.started,
    status: "failed",
    scope: baseImpl.scope,
    judgedRepos: baseImpl.judgedRepos,
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
      fix: baseImpl.settings.fix,
    },
    merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
    phases: [phaseMeasurement("merge", 1), phaseMeasurement("fix", 2)],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Same fault.",
      },
    ],
    findings: [impl3MergedFinding],
    commits: [{ repository: "repo-edu", sha: implSha }],
    judge: null,
  }

  // Round 4 (implementation): failed merge (reports.merge === false, empty merge findings) must surface all lane findings.
  const impl4Lane1Finding = implFinding(1, "Impl 4 lane 1 real finding", null)
  const impl4Lane2Finding = implFinding(1, "Impl 4 lane 2 real finding", null)
  const impl4Lane1: ImplementationRoundData = {
    ...baseImpl,
    round: 4,
    status: "failed",
    auditorIndex: 1,
    commits: [],
    findings: [impl4Lane1Finding],
    phases: [phaseMeasurement("audit", 0)],
    judge: null,
  }
  const impl4Lane2: ImplementationRoundData = {
    ...baseImpl,
    round: 4,
    tag: "abh",
    status: "failed",
    auditorIndex: 2,
    commits: [],
    findings: [impl4Lane2Finding],
    phases: [phaseMeasurement("audit", 1)],
    judge: null,
  }
  const impl4FailedMerge: ImplementationMergeRoundData = {
    ...impl3Merge,
    round: 4,
    phases: [phaseMeasurement("merge", 2)],
    reports: { merge: false },
    groups: [],
    findings: [],
    commits: [],
  }

  const evidence = JSON.parse(
    formatWatchEvidence(
      joinedEpisode(
        {
          "repo-edu": history(correction()),
          plan: history(commit("other/init ath: other plan")),
        },
        "example",
        areas,
      ),
      {
        planning: groupRoundEntries("planning", [
          planLane1,
          planLane2,
          planMerge,
          cleanLane1,
          cleanLane2,
        ]),
        implementation: groupRoundEntries("implementation", [
          impl3Lane1,
          impl3Lane2,
          impl3Merge,
          impl4Lane1,
          impl4Lane2,
          impl4FailedMerge,
        ]),
      },
    ).evidence,
  )

  assert.deepEqual(evidence.roundData.planning, [
    {
      target: basePlan.target,
      round: 1,
      commits: [{ repository: "plan", sha: "aaaaaa" }],
      status: "finished",
      findings: [mergedDropped],
      phases: [
        { phase: "audit", compactions: 1 },
        { phase: "audit", compactions: 2 },
        { phase: "merge", compactions: 0 },
        { phase: "fix", compactions: 3 },
      ],
    },
    {
      target: basePlan.target,
      round: 2,
      commits: [{ repository: "plan", sha: "cccccc" }],
      status: "finished",
      findings: [],
      phases: [
        { phase: "audit", compactions: 0 },
        { phase: "audit", compactions: 1 },
      ],
    },
  ])
  assert.deepEqual(evidence.roundData.implementation, [
    {
      target: baseImpl.target,
      round: 3,
      commits: [{ repository: "repo-edu", sha: "bbbbbb" }],
      status: "failed",
      findings: [impl3MergedFinding],
      phases: [
        { phase: "audit", compactions: 1 },
        { phase: "audit", compactions: 0 },
        { phase: "merge", compactions: 1 },
        { phase: "fix", compactions: 2 },
      ],
    },
    {
      target: baseImpl.target,
      round: 4,
      commits: [],
      status: "failed",
      findings: [impl4Lane1Finding, impl4Lane2Finding],
      phases: [
        { phase: "audit", compactions: 0 },
        { phase: "audit", compactions: 1 },
        { phase: "merge", compactions: 2 },
      ],
    },
  ])
})
