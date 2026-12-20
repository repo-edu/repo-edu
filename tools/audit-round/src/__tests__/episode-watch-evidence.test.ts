import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { computeChainEpisode, joinedEpisode } from "../episode.js"
import type { LogCommit } from "../episode-log.js"
import {
  formatChainWatchEvidence,
  formatWatchEvidence,
  readChainWatchEvidence,
} from "../episode-watch-evidence.js"
import { runChainGlance } from "../glance.js"
import type {
  CommitMergeRoundData,
  CommitRoundData,
  ImplementationMergeRoundData,
  ImplementationRoundData,
  PlanningMergeRoundData,
  PlanningRoundData,
} from "../round-data.js"
import { groupRoundEntries, writeRoundData } from "../round-data-files.js"
import {
  areas,
  bullet,
  commit,
  correction,
  history,
  ratings,
  watchRoundDataFixture,
} from "./episode-fixture.js"
import { commitFixture } from "./git-fixture.js"
import { commitEntry, measured, settings } from "./round-data-fixture.js"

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

test("chain watch evidence projects the reduced chain view with the latest fix, earlier watches and no unrelated history", () => {
  const recurring = ratings
    .replace("growth-pattern:none", "growth-pattern:recurrence")
    .replace("complexity:none", "complexity:low")
  const buildSha = "cef6fc".padEnd(40, "0")
  const label = "commit-cef6fc"
  const fix1Sha = "7b2d18".padEnd(40, "1")
  const unrelatedSha = "999999".padEnd(40, "9")
  const cleanSha = "48b4f0".padEnd(40, "2")
  const latestFixSha = "464f3b".padEnd(40, "3")
  const preBuildSha = "000000".padEnd(40, "0")

  const log: LogCommit[] = [
    {
      ...commit(
        `${label}/commit-audit otx growth-low b1 redesign(application): latest fix`,
        bullet("area:area-a", "B", recurring),
      ),
      sha: latestFixSha,
      committedAt: "2026-12-20T12:00:00+00:00",
    },
    {
      ...commit(`${label}/commit-audit otx clean: clean check`, "", []),
      sha: cleanSha,
      committedAt: "2026-12-20T11:00:00+00:00",
    },
    {
      ...commit(
        "ath growth-none c1 fix(x): unrelated intervening change",
        bullet("area:area-b", "C", recurring),
      ),
      sha: unrelatedSha,
      committedAt: "2026-12-20T10:30:00+00:00",
    },
    {
      ...commit(
        `${label}/commit-audit otx growth-low b1 fix(application): first fix`,
        bullet("area:area-a", "B", recurring),
      ),
      sha: fix1Sha,
      committedAt: "2026-12-20T10:00:00+00:00",
    },
    {
      ...commit(
        "gbx growth-none b1 fix(application): initial seed build",
        bullet("area:area-a", "B"),
      ),
      sha: buildSha,
      committedAt: "2026-12-20T09:00:00+00:00",
    },
    {
      ...commit(
        "ath growth-none c1 fix(x): pre-build history",
        bullet("area:area-b", "C"),
      ),
      sha: preBuildSha,
      committedAt: "2026-12-19T09:00:00+00:00",
    },
  ]

  const baseFinding =
    watchRoundDataFixture().implementation?.[0]?.lanes[0]?.findings[0]
  assert.ok(baseFinding)
  const droppedFinding = {
    ...baseFinding,
    number: 1,
    title: "Dropped one",
    outcome: "dropped" as const,
  }
  const keptFinding = {
    ...baseFinding,
    number: 2,
    title: "Kept one",
    outcome: "kept" as const,
  }
  const mergedKept = {
    ...baseFinding,
    number: 1,
    title: "Latest merged kept",
    outcome: "kept" as const,
  }
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }

  // Round 1: finished single-lane round with an admitted amber watch.
  const round1: CommitRoundData = {
    ...commitEntry(label, 1, "finished"),
    commits: [{ repository: "repo-edu", sha: fix1Sha }],
    findings: [droppedFinding, keptFinding],
    phases: [
      {
        phase: "audit",
        assistant: "codex",
        model: "gpt-6.1-sol",
        effort: "high",
        ...measured,
        compactions: 1,
      },
      { phase: "watch", ...mergerSelection, ...measured, compactions: 0 },
    ],
    watch: {
      grade: "amber",
      head: fix1Sha,
      document: `${label}-01-9-watch.abx.md`,
    },
  }
  // Round 2: finished clean round with a bare failed watch phase measurement (no admitted watch).
  const round2: CommitRoundData = {
    ...commitEntry(label, 2, "finished"),
    commits: [{ repository: "repo-edu", sha: cleanSha }],
    findings: [],
    phases: [
      { phase: "watch", ...mergerSelection, ...measured, compactions: 0 },
    ],
  }
  // Round 3: current just-settled merged round still in-progress with the latest fix.
  const r3Lane1: CommitRoundData = {
    ...commitEntry(label, 3, "in-progress"),
    auditorIndex: 1,
    commits: [{ repository: "repo-edu", sha: latestFixSha }],
    findings: [keptFinding],
    phases: [
      {
        phase: "audit",
        assistant: "codex",
        model: "gpt-6.1-sol",
        effort: "high",
        ...measured,
        compactions: 0,
      },
    ],
  }
  const r3Lane2: CommitRoundData = {
    ...commitEntry(label, 3, "in-progress"),
    tag: "abh",
    auditorIndex: 2,
    commits: [{ repository: "repo-edu", sha: latestFixSha }],
    findings: [keptFinding],
    phases: [
      {
        phase: "audit",
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        ...measured,
        compactions: 2,
      },
    ],
  }
  const r3Merge: CommitMergeRoundData = {
    entryKind: "merge",
    target: label,
    round: 3,
    tag: "abx",
    started: r3Lane1.started,
    status: "in-progress",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [
      { phase: "merge", ...mergerSelection, ...measured, compactions: 0 },
    ],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 2 },
          { auditor: 2, finding: 2 },
        ],
        chosen: { auditor: 1, finding: 2 },
        reason: "Same fault.",
      },
    ],
    findings: [mergedKept],
    commits: [{ repository: "repo-edu", sha: latestFixSha }],
    judge: null,
  }
  // Other chain round must be excluded from the view.
  const otherChainRound: CommitRoundData = {
    ...commitEntry("commit-a07910", 1, "finished"),
    commits: [{ repository: "repo-edu", sha: unrelatedSha }],
    watch: {
      grade: "red",
      head: unrelatedSha,
      document: "commit-a07910-01-9-watch.abx.md",
    },
  }

  const rounds = groupRoundEntries("commit", [
    round2,
    r3Lane1,
    r3Lane2,
    r3Merge,
    round1,
    otherChainRound,
  ])
  const ep = computeChainEpisode(log, label, buildSha, rounds, areas)
  const formatted = formatChainWatchEvidence({
    episode: ep,
    rounds,
    seed: {
      name: "repository-examination-source-context",
      scope: "Keep source context aligned across examination steps.",
    },
    build: 2,
  })

  assert.equal(formatted.head, latestFixSha)
  const view = JSON.parse(formatted.evidence)
  assert.deepEqual(Object.keys(view), [
    "seed",
    "build",
    "label",
    "repository",
    "head",
    "anchor",
    "tokens",
    "runs",
    "commits",
    "rounds",
    "earlierWatches",
  ])
  assert.deepEqual(view.seed, {
    name: "repository-examination-source-context",
    scope: "Keep source context aligned across examination steps.",
  })
  assert.equal(view.build, 2)
  assert.equal(view.label, label)
  assert.equal(view.repository, "repo-edu")
  assert.equal(view.head, "464f3b")
  assert.equal(view.anchor, "cef6fc")
  assert.deepEqual(
    view.commits.map((c: { sha: string }) => c.sha),
    ["464f3b", "48b4f0", "7b2d18", "cef6fc"],
  )
  assert.equal(view.commits[0].windowStart, "redesign")
  for (const c of view.commits) {
    for (const forbidden of [
      "body",
      "files",
      "renames",
      "parsed",
      "committedAt",
    ]) {
      assert.equal(forbidden in c, false, forbidden)
    }
  }
  assert.deepEqual(view.runs, {
    growthPatterns: [{ label: "recurrence", commits: ["7b2d18", "464f3b"] }],
    complexity: [["7b2d18", "464f3b"]],
  })
  assert.deepEqual(view.rounds, [
    {
      target: label,
      round: 1,
      commits: [{ repository: "repo-edu", sha: "7b2d18" }],
      status: "finished",
      findings: [droppedFinding],
      phases: [
        { phase: "audit", compactions: 1 },
        { phase: "watch", compactions: 0 },
      ],
    },
    {
      target: label,
      round: 2,
      commits: [{ repository: "repo-edu", sha: "48b4f0" }],
      status: "finished",
      findings: [],
      phases: [{ phase: "watch", compactions: 0 }],
    },
    {
      target: label,
      round: 3,
      commits: [{ repository: "repo-edu", sha: "464f3b" }],
      status: "in-progress",
      findings: [mergedKept],
      phases: [
        { phase: "audit", compactions: 0 },
        { phase: "audit", compactions: 2 },
        { phase: "merge", compactions: 0 },
      ],
    },
  ])
  assert.deepEqual(view.earlierWatches, [
    {
      round: 1,
      grade: "amber",
      head: "7b2d18",
      document: `${label}-01-9-watch.abx.md`,
    },
  ])
})

test("readChainWatchEvidence shares the exact selected commits and graded copy head with runChainGlance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chain-watch-evidence-"))
  try {
    const copyRoot = join(dir, "copy")
    const tryFolder = join(dir, "try")
    await mkdir(copyRoot)
    await mkdir(tryFolder)
    const modelDir = join(copyRoot, "tools/architecture-check/src")
    await mkdir(modelDir, { recursive: true })
    await writeFile(
      join(modelDir, "area-model.json"),
      JSON.stringify({
        schemaVersion: 1,
        areas: [
          {
            id: "area-a",
            kind: "partition",
            name: "Area A",
            members: [{ type: "pattern", path: "^src/" }],
          },
        ],
      }),
    )

    await commitFixture(copyRoot, "ath growth-none c1 fix(x): base")
    await writeFile(join(copyRoot, "a.ts"), "build\n")
    await execa("git", ["add", "a.ts"], { cwd: copyRoot })
    await commitFixture(
      copyRoot,
      `gbx growth-none b1 fix(x): build\n\n${bullet("area:area-a", "B")}`,
    )
    const buildCommit = (
      await execa("git", ["rev-parse", "HEAD"], { cwd: copyRoot })
    ).stdout
    const label = `commit-${buildCommit.slice(0, 6)}`
    const roundPath = join(tryFolder, `${label}-rounds.json`)

    await writeFile(join(copyRoot, "noise.ts"), "noise\n")
    await execa("git", ["add", "noise.ts"], { cwd: copyRoot })
    await commitFixture(
      copyRoot,
      `ath growth-none c1 fix(x): unrelated\n\n${bullet("area:area-a", "C")}`,
    )

    let latest = buildCommit
    for (let i = 1; i <= 3; i++) {
      await writeFile(join(copyRoot, "a.ts"), `fix-${i}\n`)
      await execa("git", ["add", "a.ts"], { cwd: copyRoot })
      await commitFixture(
        copyRoot,
        `${label}/commit-audit otx growth-none b1 fix(x): fix ${i}\n\n${bullet("area:area-a", "B")}`,
      )
      latest = (await execa("git", ["rev-parse", "HEAD"], { cwd: copyRoot }))
        .stdout
      writeRoundData(roundPath, {
        ...commitEntry(label, i, i === 3 ? "in-progress" : "finished"),
        commits: [{ repository: "repo-edu", sha: latest }],
      })
    }

    const glance = await runChainGlance({
      copyRoot,
      tryFolder,
      label,
      buildCommit,
    })
    const watch = await readChainWatchEvidence({
      copyRoot,
      tryFolder,
      label,
      buildCommit,
      seed: { name: "sample-seed", scope: "Sample scope." },
      build: 1,
    })
    assert.equal(glance.due, true)
    assert.equal(watch.head, glance.episode.head)
    const parsed = JSON.parse(watch.evidence)
    assert.equal(parsed.commits.length, 4)
    assert.deepEqual(
      parsed.commits.map((c: { sha: string }) => c.sha),
      glance.episode.commits.map((c) => c.sha.slice(0, 6)),
    )
    assert.equal(parsed.rounds.at(-1)?.status, "in-progress")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
