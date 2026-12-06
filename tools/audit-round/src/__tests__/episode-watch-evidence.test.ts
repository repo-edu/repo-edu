import assert from "node:assert/strict"
import { test } from "node:test"
import { joinedEpisode } from "../episode.js"
import { formatWatchEvidence } from "../episode-watch-evidence.js"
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
      findings: [planningSource.findings[0]],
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
      findings: implementationSource.findings,
      phases: [
        { phase: "audit", compactions: 1 },
        { phase: "fix", compactions: 0 },
      ],
    },
  ])
})
