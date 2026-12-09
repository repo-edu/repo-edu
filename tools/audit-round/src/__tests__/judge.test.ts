import assert from "node:assert/strict"
import { test } from "node:test"
import { decideSeries, openingAuditor } from "../judge.js"
import type {
  FileAuditRoundData,
  ImplementationRoundData,
  PlanningRoundData,
  RoundData,
} from "../round-data.js"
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
    readonly status?: RoundData["status"]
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
    acceptedTiers: [],
    changesDocument: true,
    ownStem: true,
    ...overrides,
  }
}

function evidence(
  rounds: readonly RoundData[],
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

function current(entry: RoundData) {
  return { target: entry.target, round: entry.round }
}

test("a real bug makes every earlier read stale and switches assistants", () => {
  const codex = planningRound(sol, 1, "2026-11-08T10:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(decideSeries(evidence([codex]), current(codex), pool), {
    answer: opus,
    reason:
      "Rule 3: claude claude-opus-5-5 xhigh has no read of this scope yet.",
  })

  const claude = planningRound(opus, 2, "2026-11-08T11:00:00Z")
  assert.deepEqual(
    decideSeries(evidence([codex, claude]), current(claude), pool),
    {
      answer: sol,
      reason:
        "Rule 3: codex gpt-5.6-sol xhigh last read in round 1, before round 1's accepted B landed as 111111, so it reads again.",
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

test("a hand-run A audit in the commit list invalidates older reads", () => {
  const claude = planningRound(opus, 1, "2026-11-08T09:00:00Z")
  const codex = planningRound(sol, 2, "2026-11-08T11:00:00Z")
  const handRun = commit({
    committed: "2026-11-08T10:00:00Z",
    sha: "b".repeat(40),
    acceptedTiers: ["A"],
  })
  assert.deepEqual(
    decideSeries(evidence([claude, codex], [handRun]), current(codex), pool),
    {
      answer: opus,
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before the audit bbbbbb landed an accepted A, so it reads again.",
    },
  )
})

test("a bare init makes a hand-run B audit invalidate older reads", () => {
  const claude = planningRound(opus, 1, "2026-11-08T09:30:00Z")
  const codex = planningRound(sol, 2, "2026-11-08T11:00:00Z")
  const init = commit({
    committed: "2026-11-08T09:00:00Z",
    role: "init",
    files: ["example.md"],
    acceptedTiers: [],
  })
  const handRun = commit({
    committed: "2026-11-08T10:00:00Z",
    sha: "b".repeat(40),
    acceptedTiers: ["B"],
  })
  assert.deepEqual(
    decideSeries(
      evidence([claude, codex], [init, handRun]),
      current(codex),
      pool,
    ),
    {
      answer: opus,
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before the audit bbbbbb landed an accepted B, so it reads again.",
    },
  )
})

test("real bugs on every retained target invalidate older reads", () => {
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
    assert.deepEqual(
      decideSeries(evidence([claude, bug, codex]), current(codex), pool),
      {
        answer: opus,
        reason: `Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before ${bug.target} round 3's accepted B landed as 333333, so it reads again.`,
      },
    )
})

test("a real bug becomes an event when its latest record lands", () => {
  const bug = implementationRound(opus, 1, "2026-11-08T10:00:00Z", "B")
  const overlapping = implementationRound(sol, 2, "2026-11-08T10:15:00Z")
  const latest = implementationRound(opus, 3, "2026-11-08T11:00:00Z")
  const commitTimes = new Map([
    [`plan@${"1".repeat(40)}`, Date.parse("2026-11-08T10:30:00Z")],
    [`plan@${"2".repeat(40)}`, Date.parse("2026-11-08T10:45:00Z")],
    [`plan@${"3".repeat(40)}`, Date.parse("2026-11-08T11:15:00Z")],
  ])

  assert.deepEqual(
    decideSeries(
      evidence([bug, overlapping, latest], [], commitTimes),
      current(latest),
      pool,
    ),
    {
      answer: sol,
      reason:
        "Rule 3: codex gpt-5.6-sol xhigh last read in round 2, before round 1's accepted B landed as 111111, so it reads again.",
    },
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

test("two models of one assistant choose the least recently read entry", () => {
  const recent = planningRound(fable, 1, "2026-11-08T10:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(evidence([recent]), current(recent), [fable, opus]).answer,
    opus,
  )

  const neither = planningRound(sol, 2, "2026-11-08T11:00:00Z", {
    tier: "B",
  })
  assert.deepEqual(
    decideSeries(evidence([neither]), current(neither), [fable, opus]).answer,
    fable,
  )
})

test("a series opens on the listed auditor without a current read when another has one", () => {
  const claude = implementationRound(opus, 1, "2026-11-08T10:00:00Z", "C")
  const failed: RoundData = {
    ...implementationRound(sol, 2, "2026-11-08T11:00:00Z", "C"),
    status: "failed",
    findings: [{ ...finding("C"), reviews: [], outcome: null }],
  }
  const target = claude.target
  assert.deepEqual(openingAuditor(evidence([claude, failed]), target, pool), {
    answer: sol,
    reason: "Rule 3: codex gpt-5.6-sol xhigh has no read of this scope yet.",
  })

  // No settled read, or one for every assistant, leaves the opener to the settings.
  assert.equal(openingAuditor(evidence([]), target, pool), null)
  assert.equal(openingAuditor(evidence([failed]), target, pool), null)
  const codex = implementationRound(sol, 3, "2026-11-08T12:00:00Z")
  assert.equal(openingAuditor(evidence([claude, codex]), target, pool), null)

  // A later step makes the one read stale, so no assistant has one.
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

  // Another scope's read is not a read of this target.
  const otherScope: RoundData = {
    ...implementationRound(opus, 1, "2026-11-08T10:00:00Z"),
    target: "example-impl-audit-03..03",
  }
  assert.equal(openingAuditor(evidence([otherScope]), target, pool), null)
})

function fileRound(
  auditor: Auditor,
  round: number,
  started: string,
  options: {
    readonly status?: RoundData["status"]
    readonly commits?: FileAuditRoundData["commits"]
    readonly findings?: FileAuditRoundData["findings"]
  } = {},
): FileAuditRoundData {
  return {
    target: "file-roster.ts-58b58",
    round,
    tag: auditor.assistant === "claude" ? "abx" : "obx",
    started,
    status: options.status ?? "finished",
    settings: {
      vetters: [{ assistant: "claude", ...selection }],
      fix: { assistant: "codex", ...selection },
    },
    auditor: { ...auditor, chosenBy: "settings" },
    phases: [],
    commits: options.commits ?? [],
    findings: options.findings ?? [],
    judge: null,
    source: "packages/domain/src/roster.ts",
    judgedRepos: ["repo-edu"],
  }
}

test("file targets count zero-commit rounds from round data and treat only applied A or B fixes as real bugs", () => {
  const oneAuditor: readonly Auditor[] = [opus]

  // Case 1: clean zero-commit file round ends the chain.
  const clean = fileRound(opus, 1, "2026-11-08T10:00:00Z", {
    status: "in-progress",
  })
  assert.equal(
    decideSeries(evidence([clean]), current(clean), oneAuditor).answer,
    "stop",
  )

  // Case 3a: seed-only file round (tier B or A) changes no code and ends the chain.
  const seedOnly = fileRound(opus, 1, "2026-11-08T10:00:00Z", {
    status: "in-progress",
    findings: [
      {
        number: 1,
        title: "Split roster ownership",
        tier: "A",
        reach: "end-user",
        rarity: "ordinary",
        seed: {
          name: "roster-ownership",
          scope: "who owns roster normalisation",
          files: ["packages/domain/src/roster.ts"],
        },
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
        reviews: [{ vet: "abx", verdict: "accept", answer: null }],
        outcome: "seed",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
  })
  assert.equal(
    decideSeries(evidence([seedOnly]), current(seedOnly), oneAuditor).answer,
    "stop",
  )

  // Case 3b: fix revised down to C or D ends the chain.
  for (const revised of ["C", "D"] as const) {
    const minorFix = fileRound(opus, 1, "2026-11-08T10:00:00Z", {
      status: "in-progress",
      commits: [{ repository: "repo-edu", sha: "1".repeat(40) }],
      findings: [
        {
          ...finding("B"),
          location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          finalTier: revised,
        },
      ],
    })
    assert.equal(
      decideSeries(evidence([minorFix]), current(minorFix), oneAuditor).answer,
      "stop",
    )
  }

  // Case 2: applied tier B fix invalidates the read even on same-second git commit time.
  const fixedSha = "2".repeat(40)
  const fixedB = fileRound(opus, 1, "2026-11-08T10:00:00.500Z", {
    status: "in-progress",
    commits: [{ repository: "repo-edu", sha: fixedSha }],
    findings: [
      {
        ...finding("B"),
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
      },
    ],
  })
  const sameSecond = new Map([
    [`repo-edu@${fixedSha}`, Date.parse("2026-11-08T10:00:00Z")],
  ])
  assert.deepEqual(
    decideSeries(
      evidence([fixedB], [], sameSecond),
      current(fixedB),
      oneAuditor,
    ),
    {
      answer: opus,
      reason:
        "Rule 3: claude claude-opus-5-5 xhigh last read in round 1, before round 1's accepted B landed as 222222, so it reads again.",
    },
  )

  // A subsequent clean read started after the fix ends the chain.
  const reread = fileRound(opus, 2, "2026-11-08T10:01:00Z", {
    status: "in-progress",
  })
  assert.equal(
    decideSeries(
      evidence([{ ...fixedB, status: "finished" }, reread], [], sameSecond),
      current(reread),
      oneAuditor,
    ).answer,
    "stop",
  )

  // Unfinished zero-commit failed file round does not count as a settled read.
  const failedZero = fileRound(opus, 1, "2026-11-08T10:00:00Z", {
    status: "failed",
  })
  assert.equal(
    openingAuditor(evidence([failedZero]), failedZero.target, pool),
    null,
  )
})
