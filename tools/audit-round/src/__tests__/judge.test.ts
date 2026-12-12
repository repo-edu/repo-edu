import assert from "node:assert/strict"
import { test } from "node:test"
import { decideSeries, openingAuditor } from "../judge.js"
import type {
  ImplementationRoundData,
  PlanningRoundData,
} from "../round-data.js"
import type {
  SeriesCommit,
  SeriesEvidence,
  SeriesRoundData,
} from "../series-evidence.js"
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
    readonly status?: SeriesRoundData["status"]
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

function evidence(
  rounds: readonly SeriesRoundData[],
  commits: readonly SeriesCommit[] = [],
  commitTimes: ReadonlyMap<string, number> = new Map(
    rounds.flatMap((round) =>
      round.commits.map(
        (entry) =>
          [
            `${entry.repository}@${entry.sha}`,
            Date.parse(round.started),
          ] as const,
      ),
    ),
  ),
): SeriesEvidence {
  return {
    roundData: { file: "example-plan-rounds.json", rounds },
    roundCommits: new Set(
      rounds.flatMap((round) => round.commits.map((entry) => entry.sha)),
    ),
    roundCommitTimes: commitTimes,
    commits,
  }
}

function current(entry: SeriesRoundData) {
  return { target: entry.target, round: entry.round }
}

test("a real bug stays on the bug-finder without making another current read stale", () => {
  const codexBug = planningRound(sol, 1, "2026-11-08T10:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(evidence([codexBug]), current(codexBug), pool),
    {
      answer: sol,
      reason:
        "Rule 3: codex gpt-5.6-sol xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
    },
  )

  const codexClean = planningRound(sol, 2, "2026-11-08T11:00:00Z")
  assert.deepEqual(
    decideSeries(evidence([codexBug, codexClean]), current(codexClean), pool),
    {
      answer: opus,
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
      answer: sol,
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

  // An auditor's own real bug makes its own earlier clean read stale.
  const claudeSecondBug = planningRound(opus, 2, "2026-11-08T11:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(
      evidence([claudeFirst, claudeSecondBug]),
      current(claudeSecondBug),
      pool,
    ),
    {
      answer: opus,
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh last read in round 2, before round 2's accepted B landed as 222222, so it reads again.",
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
      answer: opus,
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
    opus,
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
    opus,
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

test("two models of one assistant stay on a real bug and otherwise pick the least recent read", () => {
  const recent = planningRound(fable, 1, "2026-11-08T10:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(evidence([recent]), current(recent), [fable, opus]).answer,
    fable,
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
    fable,
  )

  const unlisted = planningRound(sol, 2, "2026-11-08T11:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(evidence([unlisted]), current(unlisted), [fable, opus]).answer,
    fable,
  )
})

test("a series opens on a listed bug-finder or a listed auditor without a current read", () => {
  const claude = implementationRound(opus, 1, "2026-11-08T10:00:00Z", "C")
  const failed: SeriesRoundData = {
    ...implementationRound(sol, 2, "2026-11-08T11:00:00Z", "C"),
    status: "failed",
    findings: [{ ...finding("C"), reviews: [], outcome: null }],
  }
  const target = claude.target
  assert.deepEqual(openingAuditor(evidence([claude, failed]), target, pool), {
    answer: sol,
    reason: "Rule 3: codex gpt-5.6-sol xhigh has no read of this scope yet.",
  })

  // A settled real-bug round keeps the opening on that bug-finder even before any other auditor reads.
  const claudeBug = implementationRound(opus, 1, "2026-11-08T10:00:00Z", "B")
  assert.deepEqual(openingAuditor(evidence([claudeBug]), target, pool), {
    answer: opus,
    reason:
      "Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
  })

  // No settled read, or one for every assistant, leaves the opener to the settings.
  assert.equal(openingAuditor(evidence([]), target, pool), null)
  assert.equal(openingAuditor(evidence([failed]), target, pool), null)
  const codex = implementationRound(sol, 3, "2026-11-08T12:00:00Z")
  assert.equal(openingAuditor(evidence([claude, codex]), target, pool), null)

  // A later shared event makes reads stale, so no auditor stays and the default opens.
  const step = commit({
    committed: "2026-11-08T10:30:00Z",
    repository: "repo-edu",
    sha: "c".repeat(40),
    subject: "example/impl-2 oth feat(audit-round): step",
    role: "impl-2",
    files: [],
    changesDocument: false,
  })
  assert.equal(openingAuditor(evidence([claude], [step]), target, pool), null)
  assert.equal(
    openingAuditor(evidence([claudeBug], [step]), target, pool),
    null,
  )

  // Another scope's read is not a read of this target.
  const otherScope: SeriesRoundData = {
    ...implementationRound(opus, 1, "2026-11-08T10:00:00Z"),
    target: "example-impl-audit-03..03",
  }
  assert.equal(openingAuditor(evidence([otherScope]), target, pool), null)
})
