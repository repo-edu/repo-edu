import assert from "node:assert/strict"
import { test } from "node:test"
import {
  configuredAuditorsFor,
  decideSeries,
  openingAuditors,
} from "../judge.js"
import type {
  ImplementationRoundData,
  PlanningMergeRoundData,
  PlanningRoundData,
} from "../round-data.js"
import {
  groupRoundEntries,
  type StoredSeriesRound,
} from "../round-data-files.js"
import type { SeriesCommit, SeriesEvidence } from "../series-evidence.js"
import type { Auditor } from "../settings.js"

const selection = { model: "fixture-model", effort: "low" }
const fable: Auditor = {
  assistant: "claude",
  model: "claude-fable-5-1",
  effort: "high",
}
const opus: Auditor = {
  assistant: "claude",
  model: "claude-opus-5-5",
  effort: "xhigh",
}
const sol: Auditor = {
  assistant: "codex",
  model: "gpt-5.6-sol",
  effort: "xhigh",
}
const pool: readonly Auditor[] = [opus, sol]

function finding(tier: "A" | "B" | "C" | "D") {
  return {
    number: 1,
    title: `${tier} finding`,
    tier,
    reach: "developer" as const,
    rarity: "ordinary" as const,
    complexity: "none" as const,
    growthPattern: "none",
    location: {
      kind: "planning" as const,
      field: "missing" as const,
      section: "decisions",
    },
    reviews: [{ vet: "abh", verdict: "accept" as const, answer: null }],
    outcome: "kept" as const,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  }
}

function planningRound(
  auditor: Auditor,
  round: number,
  started: string,
  options: {
    readonly phase?: "widening" | "detailing"
    readonly tier?: "A" | "B" | "C" | "D"
    readonly settling?: string
    readonly status?: StoredSeriesRound["status"]
  } = {},
): PlanningRoundData {
  return {
    target: "example-plan-audit",
    round,
    tag: auditor.assistant === "claude" ? "abh" : "obh",
    started,
    status: options.status ?? "finished",
    settings: {
      vetters: [{ assistant: "claude", ...selection }],
      fix: { assistant: "codex", ...selection },
    },
    auditor: { ...auditor, chosenBy: "settings" },
    phases: [],
    commits: [{ repository: "plan", sha: round.toString(16).repeat(40) }],
    findings: options.tier === undefined ? [] : [finding(options.tier)],
    judge: null,
    phase: options.phase ?? "detailing",
    settling: options.settling ?? "",
  }
}

function implementationRound(
  auditor: Auditor,
  round: number,
  started: string,
  tier?: "A" | "B" | "C" | "D",
): ImplementationRoundData {
  const {
    phase: _phase,
    settling: _settling,
    ...common
  } = planningRound(auditor, round, started, { tier })
  return {
    ...common,
    target: "example-impl-audit-01..02",
    scope: "1-2",
    judgedRepos: ["repo-edu"],
  }
}

function commit(
  overrides: Partial<SeriesCommit> & Pick<SeriesCommit, "committed">,
): SeriesCommit {
  return {
    repository: "plan",
    sha: "a".repeat(40),
    subject: "example/plan-audit obh growth-none a1: fixture",
    role: "plan-audit",
    files: ["active/example.md"],
    renames: [],
    changesDocument: true,
    ownStem: true,
    ...overrides,
  }
}

function toStoredRound(
  entry: StoredSeriesRound | PlanningRoundData | ImplementationRoundData,
): StoredSeriesRound {
  if ("lanes" in entry) return entry
  if ("phase" in entry) return groupRoundEntries("planning", [entry])[0]
  return groupRoundEntries("implementation", [entry])[0]
}

function evidence(
  rawRounds: readonly (
    | StoredSeriesRound
    | PlanningRoundData
    | ImplementationRoundData
  )[],
  commits: readonly SeriesCommit[] = [],
  commitTimes?: ReadonlyMap<string, number>,
): SeriesEvidence {
  const rounds = rawRounds.map(toStoredRound)
  const times =
    commitTimes ??
    new Map(
      rounds.flatMap((round) =>
        round.landedCommits.map(
          (entry) =>
            [
              `${entry.repository}@${entry.sha}`,
              Date.parse(round.started),
            ] as const,
        ),
      ),
    )
  return {
    roundData: { file: "example-plan-rounds.json", rounds },
    roundCommits: new Set(
      rounds.flatMap((round) => round.landedCommits.map((entry) => entry.sha)),
    ),
    roundCommitTimes: times,
    commits,
  }
}

function current(entry: Pick<StoredSeriesRound, "target" | "round">) {
  return { target: entry.target, round: entry.round }
}

test("a real bug makes only its finder stale and Rule 3 sends every auditor without a current read", () => {
  const codexBug = planningRound(sol, 1, "2026-11-08T10:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(evidence([codexBug]), current(codexBug), pool),
    {
      answer: [opus, sol],
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh has no read of this scope yet; codex gpt-5.6-sol xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
    },
  )

  const codexClean = planningRound(sol, 2, "2026-11-08T11:00:00Z")
  assert.deepEqual(
    decideSeries(evidence([codexBug, codexClean]), current(codexClean), pool),
    {
      answer: [opus],
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh has no read of this scope yet.",
    },
  )

  // Once claude has read with no real bug, a real bug from codex leaves claude current.
  const claudeFirst = planningRound(opus, 1, "2026-11-08T10:00:00Z", {
    tier: "C",
  })
  const codexSecondBug = planningRound(sol, 2, "2026-11-08T11:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(
      evidence([claudeFirst, codexSecondBug]),
      current(codexSecondBug),
      pool,
    ),
    {
      answer: [sol],
      reason:
        "Rule 3: codex gpt-5.6-sol xhigh last read in round 2, before round 2's accepted B landed as 222222, so it reads again.",
    },
  )
  const codexThirdClean = planningRound(sol, 3, "2026-11-08T12:00:00Z")
  assert.deepEqual(
    decideSeries(
      evidence([claudeFirst, codexSecondBug, codexThirdClean]),
      current(codexThirdClean),
      pool,
    ),
    {
      answer: "ready",
      reason:
        "Rule 2: every listed auditor has a current read; the detailing plan is ready.",
    },
  )

  // An auditor's own real bug makes its own earlier clean read stale while leaving another current read intact.
  const claudeFourthBug = planningRound(opus, 4, "2026-11-08T13:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(
      evidence([claudeFirst, codexSecondBug, codexThirdClean, claudeFourthBug]),
      current(claudeFourthBug),
      pool,
    ),
    {
      answer: [opus],
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh last read in round 4, before round 4's accepted B landed as 444444, so it reads again.",
    },
  )
})

test("the rule 3 reason names the event that made the last read stale", () => {
  const claude = planningRound(opus, 1, "2026-11-08T10:00:00Z")
  const codex = planningRound(sol, 2, "2026-11-08T11:00:00Z")
  const committed = "2026-11-08T10:30:00Z"
  const events: readonly (readonly [SeriesCommit, string])[] = [
    [
      commit({ committed, role: "init", files: ["active/example-widen.md"] }),
      "the init aaaaaa landed",
    ],
    [commit({ committed, role: "settle" }), "the settle aaaaaa landed"],
    [
      commit({
        committed,
        renames: [{ from: "active/example.md", to: "active/example-widen.md" }],
      }),
      "the reopen aaaaaa landed",
    ],
    [
      commit({
        committed,
        repository: "repo-edu",
        role: "impl-2",
        files: [],
        changesDocument: false,
      }),
      "step 2 landed as aaaaaa",
    ],
    [
      commit({ committed, role: null, ownStem: false }),
      "the plan edit aaaaaa landed",
    ],
  ]
  for (const [event, text] of events)
    assert.equal(
      decideSeries(evidence([claude, codex], [event]), current(codex), pool)
        .reason,
      `Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before ${text}, so it reads again.`,
    )
})

test("every listed auditor needs a current read before detailing is ready", () => {
  const claude = planningRound(opus, 1, "2026-11-08T10:00:00Z")
  const codex = planningRound(sol, 2, "2026-11-08T11:00:00Z")
  assert.deepEqual(
    decideSeries(evidence([claude, codex]), current(codex), pool),
    {
      answer: "ready",
      reason:
        "Rule 2: every listed auditor has a current read; the detailing plan is ready.",
    },
  )

  const ready = commit({
    committed: "2026-11-08T09:00:00Z",
    subject: "example/ready: declare the plan ready",
    role: "ready",
    files: [],
  })
  assert.deepEqual(
    decideSeries(evidence([claude, codex], [ready]), current(codex), pool),
    {
      answer: "stop",
      reason:
        "Rule 2: every listed auditor has a current read; the series stops.",
    },
  )
})

test("widening ends from its retained settling line", () => {
  const claude = planningRound(opus, 1, "2026-11-08T10:00:00Z", {
    phase: "widening",
    settling: "settle. No concrete shape question remains.",
  })
  const settle = planningRound(sol, 2, "2026-11-08T11:00:00Z", {
    phase: "widening",
    settling: "settle. No concrete shape question remains.",
  })
  assert.equal(
    decideSeries(evidence([claude, settle]), current(settle), pool).answer,
    "settle",
  )

  const keepOpen = {
    ...settle,
    settling: "keep open. Decision 3 still needs implementation evidence.",
  }
  assert.deepEqual(
    decideSeries(evidence([claude, keepOpen]), current(keepOpen), pool),
    {
      answer: "stop",
      reason:
        "Rule 2: every listed auditor has a current read; keep open. Decision 3 still needs implementation evidence.",
    },
  )
})

test("implementation stops after both assistants have current reads", () => {
  const claude = implementationRound(opus, 1, "2026-11-08T10:00:00Z")
  const codex = implementationRound(sol, 2, "2026-11-08T11:00:00Z")
  assert.equal(
    decideSeries(evidence([claude, codex]), current(codex), pool).answer,
    "stop",
  )
})

test("hand-run audit commits do not invalidate existing reads", () => {
  const claude = planningRound(opus, 1, "2026-11-08T09:00:00Z")
  const codex = planningRound(sol, 2, "2026-11-08T11:00:00Z")
  const handRun = commit({
    committed: "2026-11-08T10:00:00Z",
    sha: "b".repeat(40),
  })
  assert.equal(
    decideSeries(evidence([claude, codex], [handRun]), current(codex), pool)
      .answer,
    "ready",
  )
})

test("real bugs on other retained targets do not invalidate reads on this target", () => {
  const claude = implementationRound(opus, 1, "2026-11-08T09:00:00Z")
  const codex = implementationRound(sol, 2, "2026-11-08T11:00:00Z")
  const planningBug = planningRound(sol, 3, "2026-11-08T10:00:00Z", {
    tier: "B",
  })
  const otherScopeBug = {
    ...implementationRound(sol, 3, "2026-11-08T10:00:00Z", "B"),
    target: "example-impl-audit-03..03",
    scope: "3",
  }

  for (const bug of [planningBug, otherScopeBug])
    assert.equal(
      decideSeries(evidence([claude, bug, codex]), current(codex), pool).answer,
      "stop",
    )
})

test("a real bug becomes an event when its latest record lands", () => {
  const bug = implementationRound(opus, 1, "2026-11-08T10:00:00Z", "B")
  const overlappingSelf = implementationRound(opus, 2, "2026-11-08T10:15:00Z")
  const overlappingOther = implementationRound(sol, 3, "2026-11-08T10:20:00Z")
  const latest = implementationRound(opus, 4, "2026-11-08T11:00:00Z")
  const commitTimes = new Map([
    [`plan@${"1".repeat(40)}`, Date.parse("2026-11-08T10:30:00Z")],
    [`plan@${"2".repeat(40)}`, Date.parse("2026-11-08T10:45:00Z")],
    [`plan@${"3".repeat(40)}`, Date.parse("2026-11-08T10:50:00Z")],
    [`plan@${"4".repeat(40)}`, Date.parse("2026-11-08T11:15:00Z")],
  ])

  assert.deepEqual(
    decideSeries(
      evidence([bug, overlappingSelf, overlappingOther], [], commitTimes),
      current(overlappingOther),
      pool,
    ),
    {
      answer: [opus],
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh last read in round 2, before round 1's accepted B landed as 111111, so it reads again.",
    },
  )

  assert.equal(
    decideSeries(
      evidence(
        [bug, overlappingSelf, overlappingOther, latest],
        [],
        commitTimes,
      ),
      current(latest),
      pool,
    ).answer,
    "stop",
  )
})

test("only the current stem's steps and audits invalidate its reads", () => {
  const claude = planningRound(opus, 1, "2026-11-08T10:00:00Z")
  const codex = planningRound(sol, 2, "2026-11-08T11:00:00Z")
  const foreignStep = commit({
    committed: "2026-11-08T10:30:00Z",
    role: "impl-2",
    ownStem: false,
    changesDocument: false,
  })
  const sharedDocument = commit({
    committed: "2026-11-08T10:45:00Z",
    role: null,
    ownStem: false,
    changesDocument: false,
  })
  assert.equal(
    decideSeries(
      evidence([claude, codex], [foreignStep, sharedDocument]),
      current(codex),
      pool,
    ).answer,
    "ready",
  )

  const outsidePlanEdit = {
    ...sharedDocument,
    changesDocument: true,
  }
  assert.deepEqual(
    decideSeries(
      evidence([claude, codex], [outsidePlanEdit]),
      current(codex),
      pool,
    ).answer,
    [opus],
  )
})

test("a one-assistant auditor list ends after that assistant's current read", () => {
  const codex = implementationRound(sol, 1, "2026-11-08T10:00:00Z")
  assert.equal(
    decideSeries(evidence([codex]), current(codex), [sol]).answer,
    "stop",
  )
})

test("each listed model of one assistant needs its own current read", () => {
  const first = planningRound(fable, 1, "2026-11-08T10:00:00Z", {
    tier: "C",
  })
  assert.deepEqual(
    decideSeries(evidence([first]), current(first), [fable, opus]).answer,
    [opus],
  )

  const second = planningRound(opus, 2, "2026-11-08T11:00:00Z", {
    tier: "C",
  })
  assert.equal(
    decideSeries(evidence([first, second]), current(second), [fable, opus])
      .answer,
    "ready",
  )
})

test("two models of one assistant both re-read when both lack current reads", () => {
  const recent = planningRound(fable, 1, "2026-11-08T10:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(evidence([recent]), current(recent), [fable, opus]).answer,
    [fable, opus],
  )

  const first = planningRound(fable, 1, "2026-11-08T10:00:00Z", {
    tier: "C",
  })
  const second = planningRound(opus, 2, "2026-11-08T11:00:00Z", {
    tier: "C",
  })
  const settle = commit({
    committed: "2026-11-08T11:30:00Z",
    role: "settle",
  })
  assert.deepEqual(
    decideSeries(evidence([first, second], [settle]), current(second), [
      fable,
      opus,
    ]).answer,
    [fable, opus],
  )

  const unlisted = planningRound(sol, 2, "2026-11-08T11:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(evidence([unlisted]), current(unlisted), [fable, opus]).answer,
    [fable, opus],
  )
})

test("a series opens with every listed auditor without a current read, or all listed auditors when all are current", () => {
  const claude = implementationRound(opus, 1, "2026-11-08T10:00:00Z", "C")
  const failed: ImplementationRoundData = {
    ...implementationRound(sol, 2, "2026-11-08T11:00:00Z", "C"),
    status: "failed",
    findings: [{ ...finding("C"), reviews: [], outcome: null }],
  }
  const target = claude.target
  assert.deepEqual(openingAuditors(evidence([claude, failed]), target, pool), {
    answer: [sol],
    reason: "Rule 3: codex gpt-5.6-sol xhigh has no read of this scope yet.",
  })

  // A settled real-bug round with another auditor still unread opens both in list order.
  const claudeBug = implementationRound(opus, 1, "2026-11-08T10:00:00Z", "B")
  assert.deepEqual(openingAuditors(evidence([claudeBug]), target, pool), {
    answer: [opus, sol],
    reason:
      "Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again; codex gpt-5.6-sol xhigh has no read of this scope yet.",
  })

  // When codex is current and only claude found a real bug, only claude opens.
  const codex = implementationRound(sol, 3, "2026-11-08T12:00:00Z")
  assert.deepEqual(
    openingAuditors(evidence([claudeBug, codex]), target, pool),
    {
      answer: [opus],
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
    },
  )

  // No settled read, or a current read for every listed auditor, opens every listed auditor with no Rule 3 reason.
  assert.deepEqual(openingAuditors(evidence([]), target, pool), {
    answer: [opus, sol],
    reason: null,
  })
  assert.deepEqual(openingAuditors(evidence([failed]), target, pool), {
    answer: [opus, sol],
    reason: null,
  })
  assert.deepEqual(openingAuditors(evidence([claude, codex]), target, pool), {
    answer: [opus, sol],
    reason: null,
  })

  // A later shared event makes reads stale, so every listed auditor opens with its reason.
  const step = commit({
    committed: "2026-11-08T10:30:00Z",
    repository: "repo-edu",
    sha: "c".repeat(40),
    subject: "example/impl-2 oth feat(audit-round): step",
    role: "impl-2",
    files: [],
    changesDocument: false,
  })
  assert.deepEqual(openingAuditors(evidence([claude], [step]), target, pool), {
    answer: [opus, sol],
    reason:
      "Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before step 2 landed as cccccc, so it reads again; codex gpt-5.6-sol xhigh has no read of this scope yet.",
  })

  // Another scope's read is not a read of this target.
  const otherScope: ImplementationRoundData = {
    ...implementationRound(opus, 1, "2026-11-08T10:00:00Z"),
    target: "example-impl-audit-03..03",
  }
  assert.deepEqual(openingAuditors(evidence([otherScope]), target, pool), {
    answer: [opus, sol],
    reason: null,
  })
})

test("multi-lane rounds settle each lane independently, read widening settlingLines and ignore failed merges", () => {
  const mergerSelection = { assistant: "claude" as const, ...selection }
  const makeMerge = (
    lane: PlanningRoundData,
    options: {
      readonly merged: boolean
      readonly settling?: string
      readonly findings?: PlanningMergeRoundData["findings"]
    },
  ): PlanningMergeRoundData => ({
    entryKind: "merge",
    target: lane.target,
    round: lane.round,
    tag: "abh",
    started: lane.started,
    status: lane.status,
    phase: lane.phase,
    settling: options.settling ?? "",
    settings: { merger: mergerSelection, fix: lane.settings.fix },
    merger: mergerSelection,
    phases: [],
    reports: { merge: options.merged },
    groups: options.merged
      ? [
          {
            number: 1,
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            reason: "Same fault.",
          },
        ]
      : [],
    findings: options.findings ?? (options.merged ? [finding("C")] : []),
    commits: lane.commits,
    judge: null,
  })

  // Both listed auditors reading in one two-lane detailing round with accepted C findings satisfies Rule 2,
  // including when a lane reported B that settled at C (`finalTier: "C"`).
  const lane1C: PlanningRoundData = {
    ...planningRound(opus, 1, "2026-11-08T10:00:00Z", { tier: "B" }),
    auditorIndex: 1,
    findings: [{ ...finding("B"), finalTier: "C" }],
  }
  const lane2C: PlanningRoundData = {
    ...planningRound(sol, 1, "2026-11-08T10:00:00Z", { tier: "C" }),
    auditorIndex: 2,
  }
  const mergedC = groupRoundEntries("planning", [
    lane1C,
    lane2C,
    makeMerge(lane1C, { merged: true }),
  ])[0]
  assert.equal(
    decideSeries(evidence([mergedC]), current(mergedC), pool).answer,
    "ready",
  )

  // Lane 1 clean + Lane 2 real bug B: lane 1 stays current, while unread fable and bug-finder sol both read next in list order.
  const lane1Clean: PlanningRoundData = {
    ...planningRound(opus, 1, "2026-11-08T10:00:00Z"),
    auditorIndex: 1,
  }
  const lane2Bug: PlanningRoundData = {
    ...planningRound(sol, 1, "2026-11-08T10:00:00Z", { tier: "B" }),
    auditorIndex: 2,
  }
  const singleBugTwoLane = groupRoundEntries("planning", [
    lane1Clean,
    lane2Bug,
  ])[0]
  assert.deepEqual(
    decideSeries(evidence([singleBugTwoLane]), current(singleBugTwoLane), [
      fable,
      opus,
      sol,
    ]),
    {
      answer: [fable, sol],
      reason:
        "Rule 3: claude claude-fable-5-1 high has no read of this scope yet; codex gpt-5.6-sol xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
    },
  )
  assert.deepEqual(
    openingAuditors(evidence([singleBugTwoLane]), singleBugTwoLane.target, [
      fable,
      opus,
      sol,
    ]),
    {
      answer: [fable, sol],
      reason:
        "Rule 3: claude claude-fable-5-1 high has no read of this scope yet; codex gpt-5.6-sol xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
    },
  )
  // With pool [opus, sol], only sol lacks a current read so it reads solo.
  assert.deepEqual(
    decideSeries(evidence([singleBugTwoLane]), current(singleBugTwoLane), pool),
    {
      answer: [sol],
      reason:
        "Rule 3: codex gpt-5.6-sol xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
    },
  )

  // A kept merged entry of real-bug tier marks every auditor joined in it stale, even when one reported C,
  // while leaving an unjoined clean auditor current.
  const lane1CleanThree: PlanningRoundData = {
    ...planningRound(fable, 1, "2026-11-08T10:00:00Z"),
    auditorIndex: 1,
  }
  const lane2MergedC: PlanningRoundData = {
    ...planningRound(opus, 1, "2026-11-08T10:00:00Z", { tier: "C" }),
    auditorIndex: 2,
    findings: [{ ...finding("C"), finalTier: "B" }],
  }
  const lane3MergedB: PlanningRoundData = {
    ...planningRound(sol, 1, "2026-11-08T10:00:00Z", { tier: "B" }),
    auditorIndex: 3,
  }
  const mergedRealBug = groupRoundEntries("planning", [
    lane1CleanThree,
    lane2MergedC,
    lane3MergedB,
    {
      ...makeMerge(lane2MergedC, {
        merged: true,
        findings: [finding("B")],
      }),
      groups: [
        {
          number: 1,
          sources: [
            { auditor: 2, finding: 1 },
            { auditor: 3, finding: 1 },
          ],
          chosen: { auditor: 3, finding: 1 },
          reason: "Same fault.",
        },
      ],
    },
  ])[0]
  assert.deepEqual(
    decideSeries(evidence([mergedRealBug]), current(mergedRealBug), [
      fable,
      opus,
      sol,
    ]),
    {
      answer: [opus, sol],
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again; codex gpt-5.6-sol xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
    },
  )

  // Widening: a kept merged B is not a real bug, whereas a kept merged A marks every joined auditor stale.
  const widenMergedB = groupRoundEntries("planning", [
    {
      ...planningRound(opus, 1, "2026-11-08T10:00:00Z", {
        phase: "widening",
        tier: "C",
        settling: "settle. Shape is fixed.",
      }),
      auditorIndex: 1,
      findings: [{ ...finding("C"), finalTier: "B" }],
    },
    {
      ...planningRound(sol, 1, "2026-11-08T10:00:00Z", {
        phase: "widening",
        tier: "B",
        settling: "settle. Shape is fixed.",
      }),
      auditorIndex: 2,
    },
    makeMerge(
      planningRound(opus, 1, "2026-11-08T10:00:00Z", { phase: "widening" }),
      {
        merged: true,
        settling: "settle. Shape is fixed.",
        findings: [finding("B")],
      },
    ),
  ])[0]
  assert.equal(
    decideSeries(evidence([widenMergedB]), current(widenMergedB), pool).answer,
    "settle",
  )
  const widenMergedA = groupRoundEntries("planning", [
    {
      ...planningRound(opus, 1, "2026-11-08T10:00:00Z", {
        phase: "widening",
        tier: "B",
        settling: "settle. Shape is fixed.",
      }),
      auditorIndex: 1,
      findings: [{ ...finding("B"), finalTier: "A" }],
    },
    {
      ...planningRound(sol, 1, "2026-11-08T10:00:00Z", {
        phase: "widening",
        tier: "A",
        settling: "settle. Shape is fixed.",
      }),
      auditorIndex: 2,
    },
    makeMerge(
      planningRound(opus, 1, "2026-11-08T10:00:00Z", { phase: "widening" }),
      {
        merged: true,
        settling: "settle. Shape is fixed.",
        findings: [finding("A")],
      },
    ),
  ])[0]
  assert.deepEqual(
    decideSeries(evidence([widenMergedA]), current(widenMergedA), pool).answer,
    [opus, sol],
  )

  // Widening: finished merge reads the merge entry's settling line.
  const widenLane1: PlanningRoundData = {
    ...planningRound(opus, 1, "2026-11-08T10:00:00Z", {
      phase: "widening",
      tier: "C",
      settling: "keep open. Superseded by merge fix.",
    }),
    auditorIndex: 1,
  }
  const widenLane2: PlanningRoundData = {
    ...planningRound(sol, 1, "2026-11-08T10:00:00Z", {
      phase: "widening",
      tier: "C",
      settling: "keep open. Superseded by merge fix.",
    }),
    auditorIndex: 2,
  }
  const widenMergedSettle = groupRoundEntries("planning", [
    widenLane1,
    widenLane2,
    makeMerge(widenLane1, {
      merged: true,
      settling: "settle. Shape is fixed.",
    }),
  ])[0]
  assert.equal(
    decideSeries(
      evidence([widenMergedSettle]),
      current(widenMergedSettle),
      pool,
    ).answer,
    "settle",
  )
  const widenMergedKeepOpen = groupRoundEntries("planning", [
    widenLane1,
    widenLane2,
    makeMerge(widenLane1, {
      merged: true,
      settling: "keep open. Decision 2 still needs evidence.",
    }),
  ])[0]
  assert.deepEqual(
    decideSeries(
      evidence([widenMergedKeepOpen]),
      current(widenMergedKeepOpen),
      pool,
    ),
    {
      answer: "stop",
      reason:
        "Rule 2: every listed auditor has a current read; keep open. Decision 2 still needs evidence.",
    },
  )

  // Widening: clean two-lane round reads every lane's settling line.
  const cleanWiden1: PlanningRoundData = {
    ...planningRound(opus, 1, "2026-11-08T10:00:00Z", {
      phase: "widening",
      settling: "settle. Shape is fixed.",
    }),
    auditorIndex: 1,
  }
  const cleanWiden2Settle: PlanningRoundData = {
    ...planningRound(sol, 1, "2026-11-08T10:00:00Z", {
      phase: "widening",
      settling: "settle. Shape is fixed.",
    }),
    auditorIndex: 2,
  }
  const cleanWiden2KeepOpen: PlanningRoundData = {
    ...cleanWiden2Settle,
    settling: "keep open. Decision 4 needs evidence.",
  }
  const cleanSettleRound = groupRoundEntries("planning", [
    cleanWiden1,
    cleanWiden2Settle,
  ])[0]
  assert.equal(
    decideSeries(evidence([cleanSettleRound]), current(cleanSettleRound), pool)
      .answer,
    "settle",
  )
  const cleanKeepOpenRound = groupRoundEntries("planning", [
    cleanWiden1,
    cleanWiden2KeepOpen,
  ])[0]
  assert.deepEqual(
    decideSeries(
      evidence([cleanKeepOpenRound]),
      current(cleanKeepOpenRound),
      pool,
    ),
    {
      answer: "stop",
      reason:
        "Rule 2: every listed auditor has a current read; keep open. Decision 4 needs evidence.",
    },
  )

  // A failed merge round never counts as a settled read or real-bug event.
  const opusClean = planningRound(opus, 1, "2026-11-08T10:00:00Z")
  const failedMergeLane1: PlanningRoundData = {
    ...planningRound(opus, 2, "2026-11-08T11:00:00Z", {
      status: "failed",
      tier: "B",
    }),
    auditorIndex: 1,
  }
  const failedMergeLane2: PlanningRoundData = {
    ...planningRound(sol, 2, "2026-11-08T11:00:00Z", {
      status: "failed",
      tier: "B",
    }),
    auditorIndex: 2,
  }
  const failedMergeRound = groupRoundEntries("planning", [
    failedMergeLane1,
    failedMergeLane2,
    makeMerge(failedMergeLane1, { merged: false, findings: [] }),
  ])[0]
  assert.deepEqual(
    openingAuditors(
      evidence([opusClean, failedMergeRound]),
      opusClean.target,
      pool,
    ),
    {
      answer: [sol],
      reason: "Rule 3: codex gpt-5.6-sol xhigh has no read of this scope yet.",
    },
  )
  const solClean = planningRound(sol, 3, "2026-11-08T12:00:00Z")
  assert.equal(
    decideSeries(
      evidence([opusClean, failedMergeRound, solClean]),
      current(solClean),
      pool,
    ).answer,
    "ready",
  )
})

test("an unmatched real-bug bullet in a single-report round leaves the auditor's read current", () => {
  const unmatchedB = {
    ...finding("B"),
    number: null,
    title: "Unnumbered B from another fix",
    reviews: [],
    outcome: "unmatched" as const,
  }
  const claudeRound: ImplementationRoundData = {
    ...implementationRound(opus, 1, "2026-11-08T10:00:00Z", "C"),
    findings: [finding("C"), unmatchedB],
  }
  assert.deepEqual(
    openingAuditors(evidence([claudeRound]), claudeRound.target, pool),
    {
      answer: [sol],
      reason: "Rule 3: codex gpt-5.6-sol xhigh has no read of this scope yet.",
    },
  )

  const codexClean = implementationRound(sol, 2, "2026-11-08T11:00:00Z")
  assert.deepEqual(
    decideSeries(
      evidence([claudeRound, codexClean]),
      current(codexClean),
      pool,
    ),
    {
      answer: "stop",
      reason:
        "Rule 2: every listed auditor has a current read; the series stops.",
    },
  )
})

test("configuredAuditorsFor maps resolved due auditors back to configured launch selections in order", () => {
  const configured: readonly Auditor[] = [
    { assistant: "claude", model: "opus", effort: "xhigh" },
    { assistant: "codex", model: "gpt-5.6-sol", effort: "xhigh" },
  ]
  assert.deepEqual(configuredAuditorsFor([sol, opus], pool, configured), [
    configured[1],
    configured[0],
  ])
  assert.throws(
    () =>
      configuredAuditorsFor(
        [fable],
        pool,
        configured,
        "fileAudit.seedTry.auditors",
      ),
    /The series rules chose claude claude-fable-5-1 high, which fileAudit\.seedTry\.auditors does not hold/,
  )
})
