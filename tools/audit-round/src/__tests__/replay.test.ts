import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { formatReplay, replayRows } from "../replay.js"
import type {
  CommitRoundData,
  ImplementationRoundData,
  PlanningMergeRoundData,
  PlanningRoundData,
} from "../round-data.js"
import {
  type SingleRoundData,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import type { Auditor } from "../settings.js"
import { commitFixture } from "./git-fixture.js"
import { fixture } from "./helpers.js"

const claude: Auditor = {
  assistant: "claude",
  model: "claude-opus-5-5",
  effort: "high",
}
const codex: Auditor = {
  assistant: "codex",
  model: "gpt-5.6-sol",
  effort: "high",
}

function round(
  auditor: Auditor,
  number: number,
  started: string,
  commit: string,
  answer: PlanningRoundData["judge"],
): SingleRoundData<PlanningRoundData> {
  return {
    target: "example-plan-audit",
    round: number,
    tag: auditor.assistant === "claude" ? "abh" : "obh",
    started,
    status: "finished",
    settings: {
      vetters: [{ assistant: "claude", model: "fixture", effort: "high" }],
      fix: { assistant: "codex", model: "fixture", effort: "high" },
    },
    auditor: { ...auditor, chosenBy: "settings" },
    phases: [
      {
        phase: "audit",
        assistant: auditor.assistant,
        model: auditor.model,
        effort: auditor.effort,
        milliseconds: 1_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    commits: [{ repository: "plan", sha: commit }],
    findings: [],
    judge: answer,
    phase: "detailing",
    settling: "",
  }
}

function commitRound(
  auditor: Auditor,
  number: number,
  started: string,
  answer: CommitRoundData["judge"],
  options: {
    readonly target?: string
    readonly commit?: string
    readonly tier?: "A" | "B" | "C" | "D"
    readonly pool?: readonly Auditor[]
  } = {},
): SingleRoundData<CommitRoundData> {
  const {
    phase: _phase,
    settling: _settling,
    ...common
  } = round(auditor, number, started, "a".repeat(40), answer)
  const group = {
    repository: "repo-edu" as const,
    commits: ["a".repeat(40)],
    startingHead: "a".repeat(40),
  }
  return {
    ...common,
    target: options.target ?? "commit-abcdef",
    commits:
      options.commit === undefined
        ? []
        : [{ repository: "repo-edu", sha: options.commit }],
    findings: options.tier === undefined ? [] : [bugFinding(options.tier)],
    ...(options.pool === undefined ? {} : { pool: [...options.pool] }),
    originalGroups: [group],
    groups: [group],
    judgedRepos: ["repo-edu"],
  }
}

function implementationRound(
  auditor: Auditor,
  number: number,
  started: string,
  commit: string,
  answer: ImplementationRoundData["judge"],
): SingleRoundData<ImplementationRoundData> {
  const {
    phase: _phase,
    settling: _settling,
    ...common
  } = round(auditor, number, started, commit, answer)
  return {
    ...common,
    target: "example-impl-audit-01..02",
    scope: "1-2",
    judgedRepos: ["repo-edu"],
  }
}

function bugFinding(tier: "A" | "B" | "C" | "D" = "B") {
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

test("replay uses the fixed legacy auditor list and reports the next round's findings", async (t) => {
  const f = await fixture(t)
  const initial = await commitFixture(
    f.runtime.planRoot,
    "example/init abh: initialise fixture",
    "2026-11-08T09:00:00Z",
  )
  await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-08T09:00:00Z",
  )
  const sha = (
    await execa("git", ["rev-parse", initial], { cwd: f.runtime.planRoot })
  ).stdout
  const otherCodex = { ...codex, model: "gpt-5.6-terra" }
  const first = round(claude, 1, "2026-11-08T10:00:00Z", sha, {
    answer: otherCodex,
    reason: "Stored continuation",
  })
  const second = round(codex, 2, "2026-11-08T11:00:00Z", sha, {
    answer: "ready",
    reason: "Stored ending",
  })
  writeRoundData(join(f.runtime.roundRoot, "example-plan-rounds.json"), first)
  writeRoundData(join(f.runtime.roundRoot, "example-plan-rounds.json"), second)

  const rows = await replayRows(f.runtime)
  assert.deepEqual(
    rows.map((row) => ({
      round: row.round,
      computed: row.computed,
      matches: row.matches,
      nextFindings: row.nextFindings,
    })),
    [
      {
        round: 1,
        computed: [codex],
        matches: true,
        nextFindings: "none",
      },
      {
        round: 2,
        computed: "ready",
        matches: true,
        nextFindings: "no next round",
      },
    ],
  )
  assert.match(
    formatReplay(rows),
    /\| all \| 2 \| 2 \| 0 \|[\s\S]*Fixed corpus/,
  )
  assert.match(formatReplay(rows), /\| Phase \| Corpus \|/)
})

test("replay keeps reused stems in separate episode folders", async (t) => {
  const f = await fixture(t)
  const initial = await commitFixture(
    f.runtime.planRoot,
    "example/init abh: initialise fixture",
    "2026-11-08T09:00:00Z",
  )
  await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-08T09:00:00Z",
  )
  const sha = (
    await execa("git", ["rev-parse", initial], { cwd: f.runtime.planRoot })
  ).stdout
  const archive = join(f.runtime.planRoot, "archive", "example")
  await mkdir(archive, { recursive: true })
  writeRoundData(
    join(f.runtime.roundRoot, "example-plan-rounds.json"),
    round(claude, 1, "2026-11-08T10:00:00Z", sha, {
      answer: codex,
      reason: "Stored continuation",
    }),
  )
  writeRoundData(
    join(archive, "example-plan-rounds.json"),
    round(claude, 1, "2026-11-08T12:00:00Z", sha, {
      answer: codex,
      reason: "Stored continuation",
    }),
  )

  assert.deepEqual(
    (await replayRows(f.runtime)).map((row) => row.computed),
    [[codex], [codex]],
  )
})

test("replay includes active commit-series answers outside the fixed corpus", async (t) => {
  const f = await fixture(t)
  await commitFixture(
    f.runtime.planRoot,
    "example/init abh: initialise fixture",
    "2026-11-08T09:00:00Z",
  )
  await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-08T09:00:00Z",
  )
  const first = commitRound(claude, 1, "2026-11-09T10:00:00Z", {
    answer: codex,
    reason: "Stored continuation",
  })
  const second = commitRound(codex, 2, "2026-11-09T11:00:00Z", {
    answer: "stop",
    reason: "Stored ending",
  })
  const file = join(f.runtime.roundRoot, "commit-abcdef-rounds.json")
  writeRoundData(file, first)
  writeRoundData(file, second)

  const rows = await replayRows(f.runtime)
  assert.deepEqual(
    rows.map((row) => ({
      round: row.round,
      phase: row.phase,
      computed: row.computed,
      matches: row.matches,
    })),
    [
      { round: 1, phase: "commit", computed: [codex], matches: true },
      { round: 2, phase: "commit", computed: "stop", matches: true },
    ],
  )
  const report = formatReplay(rows)
  assert.match(report, /\| commit-abcdef \| 1 \| commit \| ordinary only \|/)
  assert.match(report, /\| commit \| 2 \| 2 \| 0 \|/)
  assert.doesNotMatch(
    report.slice(report.indexOf("## Fixed corpus")),
    /\| commit \|/,
  )
})

test("commit-series replay dates a real bug from its landed record", async (t) => {
  const f = await fixture(t)
  await commitFixture(
    f.runtime.planRoot,
    "example/init abh: initialise fixture",
    "2026-11-08T09:00:00Z",
  )
  await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-08T09:00:00Z",
  )
  const record = await commitFixture(
    f.runtime.repoEduRoot,
    "fixture record",
    "2026-11-09T10:30:00Z",
  )
  const recordSha = (
    await execa("git", ["rev-parse", record], { cwd: f.runtime.repoEduRoot })
  ).stdout
  const file = join(f.runtime.roundRoot, "commit-abcdef-rounds.json")
  writeRoundData(
    file,
    commitRound(codex, 1, "2026-11-09T09:30:00Z", {
      answer: claude,
      reason: "Stored continuation",
    }),
  )
  writeRoundData(
    file,
    commitRound(
      claude,
      2,
      "2026-11-09T10:00:00Z",
      { answer: claude, reason: "Stored continuation" },
      { commit: recordSha, tier: "B" },
    ),
  )
  writeRoundData(
    file,
    commitRound(claude, 3, "2026-11-09T10:15:00Z", {
      answer: claude,
      reason: "Stored continuation",
    }),
  )
  writeRoundData(
    file,
    commitRound(claude, 4, "2026-11-09T11:00:00Z", {
      answer: "stop",
      reason: "Stored ending",
    }),
  )

  assert.deepEqual(
    (await replayRows(f.runtime)).map((row) => row.computed),
    [[claude], [claude], [claude], "stop"],
  )
})

test("replay ignores real-bug events from other round kinds", async (t) => {
  const f = await fixture(t)
  const initial = await commitFixture(
    f.runtime.planRoot,
    "example/init abh: initialise fixture",
    "2026-11-08T09:00:00Z",
  )
  await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-08T09:00:00Z",
  )
  const sha = (
    await execa("git", ["rev-parse", initial], { cwd: f.runtime.planRoot })
  ).stdout
  const bugRecord = await commitFixture(
    f.runtime.planRoot,
    "example/plan-audit abh growth-none c1: fixture record",
    "2026-11-08T10:45:00Z",
  )
  const bugSha = (
    await execa("git", ["rev-parse", bugRecord], { cwd: f.runtime.planRoot })
  ).stdout
  const first = implementationRound(claude, 1, "2026-11-08T10:00:00Z", sha, {
    answer: codex,
    reason: "Stored continuation",
  })
  const planningBug = {
    ...round(codex, 1, "2026-11-08T10:30:00Z", bugSha, null),
    findings: [bugFinding()],
  }
  const second = implementationRound(codex, 2, "2026-11-08T11:00:00Z", sha, {
    answer: claude,
    reason: "Stored continuation",
  })
  writeRoundData(
    join(f.runtime.roundRoot, "example-plan-rounds.json"),
    planningBug,
  )
  writeRoundData(join(f.runtime.roundRoot, "example-impl-rounds.json"), first)
  writeRoundData(join(f.runtime.roundRoot, "example-impl-rounds.json"), second)

  const rows = await replayRows(f.runtime)
  assert.deepEqual(
    rows.map((row) => ({ round: row.round, computed: row.computed })),
    [
      { round: 1, computed: [codex] },
      { round: 2, computed: "stop" },
    ],
  )
})

test("replay keeps sibling lanes in historicalEvidence, counts merged faults once and prints unmerged for failed merges", async (t) => {
  const f = await fixture(t)
  const initial = await commitFixture(
    f.runtime.planRoot,
    "example/init abh: initialise fixture",
    "2026-11-08T09:00:00Z",
  )
  await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-08T09:00:00Z",
  )
  const initSha = (
    await execa("git", ["rev-parse", initial], { cwd: f.runtime.planRoot })
  ).stdout
  const fix1 = await commitFixture(
    f.runtime.planRoot,
    "example/plan-audit abh growth-none b1: merged fix",
    "2026-11-09T10:05:00Z",
  )
  const fix1Sha = (
    await execa("git", ["rev-parse", fix1], { cwd: f.runtime.planRoot })
  ).stdout
  const fix2 = await commitFixture(
    f.runtime.planRoot,
    "example/plan-audit abh growth-none c1: second merged fix",
    "2026-11-09T11:05:00Z",
  )
  const fix2Sha = (
    await execa("git", ["rev-parse", fix2], { cwd: f.runtime.planRoot })
  ).stdout

  const storedPool = [claude, codex]
  const mergerSelection = {
    assistant: "claude" as const,
    model: claude.model,
    effort: claude.effort,
  }
  const makeMerge = (
    roundNumber: number,
    started: string,
    status: PlanningMergeRoundData["status"],
    merged: boolean,
    commits: PlanningMergeRoundData["commits"],
    findings: PlanningMergeRoundData["findings"],
    judge: PlanningMergeRoundData["judge"],
  ): PlanningMergeRoundData => ({
    entryKind: "merge",
    target: "example-plan-audit",
    round: roundNumber,
    tag: "abh",
    started,
    status,
    phase: "detailing",
    settling: "",
    settings: {
      merger: mergerSelection,
      fix: { assistant: "codex", model: "fixture", effort: "high" },
    },
    merger: mergerSelection,
    phases: [
      {
        phase: "merge",
        assistant: "claude",
        model: claude.model,
        effort: claude.effort,
        milliseconds: 2_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    reports: { merge: merged },
    groups: merged
      ? [
          {
            number: 1,
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            reason: "Both lanes reported the same issue.",
          },
        ]
      : [],
    findings,
    commits,
    ...(judge === null ? {} : { pool: storedPool }),
    judge,
  })

  const planFile = join(f.runtime.roundRoot, "example-plan-rounds.json")

  // Round 1: two-lane single-bug round (lane 1 claude clean, lane 2 codex C, no merge).
  // Answer sits on lane 2 (ready); if historicalEvidence dropped sibling lane 1, replay would compute claude instead of ready.
  writeRoundEntries(planFile, [
    {
      ...round(claude, 1, "2026-11-09T09:00:00Z", initSha, null),
      auditorIndex: 1,
      findings: [],
    },
    {
      ...round(codex, 1, "2026-11-09T09:00:00Z", initSha, {
        answer: "ready",
        reason: "Both lanes read cleanly or with C only.",
      }),
      auditorIndex: 2,
      pool: storedPool,
      findings: [bugFinding("C")],
    },
  ])

  // Round 2: two-lane merged round where both lanes found the same B fault joined into ONE merged B fault.
  // Round 1's nextFindings must count that merged fault once ("B1", not "B2").
  writeRoundEntries(planFile, [
    {
      ...round(claude, 2, "2026-11-09T10:00:00Z", fix1Sha, null),
      auditorIndex: 1,
      findings: [bugFinding("B")],
    },
    {
      ...round(codex, 2, "2026-11-09T10:00:00Z", fix1Sha, null),
      auditorIndex: 2,
      findings: [bugFinding("B")],
    },
    makeMerge(
      2,
      "2026-11-09T10:00:00Z",
      "finished",
      true,
      [{ repository: "plan", sha: fix1Sha }],
      [bugFinding("B")],
      { answer: claude, reason: "Claude found B and stays." },
    ),
  ])

  // Round 3: two-lane merged C round followed by Round 4 failed merge -> Round 3 nextFindings must be "unmerged".
  writeRoundEntries(planFile, [
    {
      ...round(claude, 3, "2026-11-09T11:00:00Z", fix2Sha, null),
      auditorIndex: 1,
      findings: [bugFinding("C")],
    },
    {
      ...round(codex, 3, "2026-11-09T11:00:00Z", fix2Sha, null),
      auditorIndex: 2,
      findings: [bugFinding("C")],
    },
    makeMerge(
      3,
      "2026-11-09T11:00:00Z",
      "finished",
      true,
      [{ repository: "plan", sha: fix2Sha }],
      [bugFinding("C")],
      { answer: "ready", reason: "Both lanes are current." },
    ),
  ])

  // Round 4: failed merge (reports.merge === false, effectiveFindings === null, no judge).
  writeRoundEntries(planFile, [
    {
      ...round(claude, 4, "2026-11-09T12:00:00Z", fix2Sha, null),
      status: "failed",
      auditorIndex: 1,
      commits: [],
      findings: [{ ...bugFinding("B"), outcome: null }],
    },
    {
      ...round(codex, 4, "2026-11-09T12:00:00Z", fix2Sha, null),
      status: "failed",
      auditorIndex: 2,
      commits: [],
      findings: [{ ...bugFinding("B"), outcome: null }],
    },
    makeMerge(4, "2026-11-09T12:00:00Z", "failed", false, [], [], null),
  ])

  const rows = await replayRows(f.runtime)
  assert.deepEqual(
    rows.map((row) => ({
      round: row.round,
      computed: row.computed,
      matches: row.matches,
      nextFindings: row.nextFindings,
    })),
    [
      { round: 1, computed: "ready", matches: true, nextFindings: "B1" },
      {
        round: 2,
        computed: [claude, codex],
        matches: true,
        nextFindings: "C1",
      },
      { round: 3, computed: "ready", matches: true, nextFindings: "unmerged" },
    ],
  )
})

test("replay compares stored answers against computed sets for pooled and legacy rounds", async (t) => {
  const f = await fixture(t)
  const initial = await commitFixture(
    f.runtime.planRoot,
    "example/init abh: initialise parallel replay fixture",
    "2026-11-09T09:00:00Z",
  )
  const repoFixture = await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-09T09:00:00Z",
  )
  const repoFixSha = (
    await execa("git", ["rev-parse", repoFixture], {
      cwd: f.runtime.repoEduRoot,
    })
  ).stdout
  const fix1 = await commitFixture(
    f.runtime.planRoot,
    "example/plan-audit abh growth-none b1: merged B fix",
    "2026-11-09T10:05:00Z",
  )
  const fix1Sha = (
    await execa("git", ["rev-parse", fix1], { cwd: f.runtime.planRoot })
  ).stdout
  const fix2 = await commitFixture(
    f.runtime.planRoot,
    "example/plan-audit obh growth-none b1: solo B fix",
    "2026-11-09T11:05:00Z",
  )
  const fix2Sha = (
    await execa("git", ["rev-parse", fix2], { cwd: f.runtime.planRoot })
  ).stdout
  assert.ok(initial)
  const storedPool = [claude, codex]
  const otherCodex = { ...codex, model: "gpt-5.6-terra" }
  const planFile = join(f.runtime.roundRoot, "example-plan-rounds.json")
  const mergerSelection = {
    assistant: "claude" as const,
    model: claude.model,
    effort: claude.effort,
  }

  // Round 1: two-lane merged B -> computed [claude, codex] equals stored [claude, codex].
  writeRoundEntries(planFile, [
    {
      ...round(claude, 1, "2026-11-09T10:00:00Z", fix1Sha, null),
      auditorIndex: 1,
      findings: [{ ...bugFinding("C"), finalTier: "B" }],
    },
    {
      ...round(codex, 1, "2026-11-09T10:00:00Z", fix1Sha, null),
      auditorIndex: 2,
      findings: [bugFinding("B")],
    },
    {
      entryKind: "merge",
      target: "example-plan-audit",
      round: 1,
      tag: "abh",
      started: "2026-11-09T10:00:00Z",
      status: "finished",
      phase: "detailing",
      settling: "",
      settings: {
        merger: mergerSelection,
        fix: { assistant: "codex", model: "fixture", effort: "high" },
      },
      merger: mergerSelection,
      phases: [],
      reports: { merge: true },
      groups: [
        {
          number: 1,
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 2, finding: 1 },
          reason: "Both lanes reported the same B fault.",
        },
      ],
      findings: [bugFinding("B")],
      commits: [{ repository: "plan", sha: fix1Sha }],
      pool: storedPool,
      judge: {
        answer: [claude, codex],
        reason: "Both joined auditors re-read.",
      },
    },
  ])

  // Round 2: two-lane round where lane 1 is clean and lane 2 finds B -> computed [codex] equals stored [codex].
  writeRoundEntries(planFile, [
    {
      ...round(claude, 2, "2026-11-09T11:00:00Z", fix2Sha, null),
      auditorIndex: 1,
      findings: [],
    },
    {
      ...round(codex, 2, "2026-11-09T11:00:00Z", fix2Sha, {
        answer: [codex],
        reason: "Only codex found a real bug.",
      }),
      auditorIndex: 2,
      pool: storedPool,
      findings: [bugFinding("B")],
    },
  ])

  // Legacy round without a stored pool: different model of the same assistant matches by membership.
  writeRoundData(
    join(f.runtime.roundRoot, "commit-111111-rounds.json"),
    commitRound(
      claude,
      1,
      "2026-11-09T12:00:00Z",
      { answer: otherCodex, reason: "Legacy single-auditor continuation." },
      { target: "commit-111111", commit: repoFixSha, tier: "B" },
    ),
  )
  // Stored-pool rounds: different model of same assistant, reversed list, missing auditor and wrong auditor must not match.
  writeRoundData(
    join(f.runtime.roundRoot, "commit-222222-rounds.json"),
    commitRound(
      claude,
      1,
      "2026-11-09T12:01:00Z",
      { answer: otherCodex, reason: "Different model on stored pool." },
      {
        target: "commit-222222",
        commit: repoFixSha,
        tier: "B",
        pool: storedPool,
      },
    ),
  )
  writeRoundData(
    join(f.runtime.roundRoot, "commit-333333-rounds.json"),
    commitRound(
      claude,
      1,
      "2026-11-09T12:02:00Z",
      { answer: [codex, claude], reason: "Reversed auditor list." },
      {
        target: "commit-333333",
        commit: repoFixSha,
        tier: "B",
        pool: storedPool,
      },
    ),
  )
  writeRoundData(
    join(f.runtime.roundRoot, "commit-444444-rounds.json"),
    commitRound(
      claude,
      1,
      "2026-11-09T12:03:00Z",
      { answer: [codex], reason: "Missing auditor in stored list." },
      {
        target: "commit-444444",
        commit: repoFixSha,
        tier: "B",
        pool: storedPool,
      },
    ),
  )
  writeRoundData(
    join(f.runtime.roundRoot, "commit-555555-rounds.json"),
    commitRound(
      codex,
      1,
      "2026-11-09T12:04:00Z",
      { answer: codex, reason: "Wrong single auditor." },
      { target: "commit-555555", pool: storedPool },
    ),
  )

  const rows = await replayRows(f.runtime)
  assert.deepEqual(
    rows.map((row) => ({
      target: row.target,
      round: row.round,
      computed: row.computed,
      stored: row.stored,
      matches: row.matches,
    })),
    [
      {
        target: "example-plan-audit",
        round: 1,
        computed: [claude, codex],
        stored: [claude, codex],
        matches: true,
      },
      {
        target: "example-plan-audit",
        round: 2,
        computed: [codex],
        stored: [codex],
        matches: true,
      },
      {
        target: "commit-111111",
        round: 1,
        computed: [claude, codex],
        stored: otherCodex,
        matches: true,
      },
      {
        target: "commit-222222",
        round: 1,
        computed: [claude, codex],
        stored: otherCodex,
        matches: false,
      },
      {
        target: "commit-333333",
        round: 1,
        computed: [claude, codex],
        stored: [codex, claude],
        matches: false,
      },
      {
        target: "commit-444444",
        round: 1,
        computed: [claude, codex],
        stored: [codex],
        matches: false,
      },
      {
        target: "commit-555555",
        round: 1,
        computed: [claude],
        stored: codex,
        matches: false,
      },
    ],
  )
  const report = formatReplay(rows)
  assert.match(
    report,
    /claude claude-opus-5-5 high, codex gpt-5\.6-sol high \| claude claude-opus-5-5 high, codex gpt-5\.6-sol high \| B1 \| match/,
  )
  assert.match(
    report,
    /codex gpt-5\.6-sol high \| codex gpt-5\.6-sol high \| no next round \| match/,
  )
})

test("replay matches a two-lane widening round answering settle when the settle marker lands one second later", async (t) => {
  const f = await fixture(t)
  const initial = await commitFixture(
    f.runtime.planRoot,
    "example/init abh: initialise widening fixture",
    "2026-11-09T09:00:00Z",
  )
  await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-09T09:00:00Z",
  )
  const initSha = (
    await execa("git", ["rev-parse", initial], { cwd: f.runtime.planRoot })
  ).stdout
  const storedPool = [claude, codex]

  // Round 1: clean two-lane widening round started at 10:00:00Z.
  // Lane 1 (answer entry) took 60s; Lane 2 ran in parallel and took 50s.
  // The settle marker landed at 10:01:01Z (1 second after the answer).
  // Summing allPhases (110s) would reach 10:01:50Z and pull the settle marker in as a false difference.
  await commitFixture(
    f.runtime.planRoot,
    "example/settle: settle the plan's shape",
    "2026-11-09T10:01:01Z",
  )
  const cleanRecord = await commitFixture(
    f.runtime.planRoot,
    "example/plan-audit abh clean: record audit with no findings",
    "2026-11-09T10:01:00Z",
  )
  const cleanSha = (
    await execa("git", ["rev-parse", cleanRecord], { cwd: f.runtime.planRoot })
  ).stdout

  const lane1: PlanningRoundData = {
    ...round(claude, 1, "2026-11-09T10:00:00Z", cleanSha, {
      answer: "settle",
      reason: "Both lanes recommend settling.",
    }),
    auditorIndex: 1,
    phase: "widening",
    settling: "settle. Shape is clear.",
    pool: storedPool,
    phases: [
      {
        phase: "audit",
        assistant: "claude",
        model: claude.model,
        effort: claude.effort,
        milliseconds: 60_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
  }
  const lane2: PlanningRoundData = {
    ...round(codex, 1, "2026-11-09T10:00:00Z", cleanSha, null),
    auditorIndex: 2,
    phase: "widening",
    settling: "settle. Shape is clear.",
    phases: [
      {
        phase: "audit",
        assistant: "codex",
        model: codex.model,
        effort: codex.effort,
        milliseconds: 50_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
  }
  writeRoundEntries(join(f.runtime.roundRoot, "example-plan-rounds.json"), [
    lane1,
    lane2,
  ])

  // Also test a merged two-lane widening round on a second plan whose settle marker lands
  // 1 second after the parallel lanes + merge/fix completed (80s total wall time, 130s summed phases).
  const otherInit = await commitFixture(
    f.runtime.planRoot,
    "second/init abh: initialise second widening fixture",
    "2026-11-09T09:00:00Z",
  )
  assert.ok(otherInit)
  const mergedFix = await commitFixture(
    f.runtime.planRoot,
    "second/plan-audit abh growth-none c1: merged widening fix",
    "2026-11-09T10:01:20Z",
  )
  const mergedFixSha = (
    await execa("git", ["rev-parse", mergedFix], { cwd: f.runtime.planRoot })
  ).stdout
  await commitFixture(
    f.runtime.planRoot,
    "second/settle: settle the plan's shape",
    "2026-11-09T10:01:21Z",
  )
  const mergedLane1: PlanningRoundData = {
    ...round(claude, 1, "2026-11-09T10:00:00Z", mergedFixSha, null),
    target: "second-plan-audit",
    auditorIndex: 1,
    phase: "widening",
    settling: "keep open. Before fix.",
    findings: [bugFinding("C")],
    phases: [
      {
        phase: "audit",
        assistant: "claude",
        model: claude.model,
        effort: claude.effort,
        milliseconds: 60_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
  }
  const mergedLane2: PlanningRoundData = {
    ...round(codex, 1, "2026-11-09T10:00:00Z", mergedFixSha, null),
    target: "second-plan-audit",
    auditorIndex: 2,
    phase: "widening",
    settling: "keep open. Before fix.",
    findings: [bugFinding("C")],
    phases: [
      {
        phase: "audit",
        assistant: "codex",
        model: codex.model,
        effort: codex.effort,
        milliseconds: 50_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
  }
  const mergedEntry: PlanningMergeRoundData = {
    entryKind: "merge",
    target: "second-plan-audit",
    round: 1,
    tag: "abh",
    started: "2026-11-09T10:00:00Z",
    status: "finished",
    phase: "widening",
    settling: "settle. Shape is fixed after merge.",
    settings: {
      merger: {
        assistant: "claude",
        model: claude.model,
        effort: claude.effort,
      },
      fix: { assistant: "codex", model: "fixture", effort: "high" },
    },
    merger: {
      assistant: "claude",
      model: claude.model,
      effort: claude.effort,
    },
    phases: [
      {
        phase: "merge",
        assistant: "claude",
        model: claude.model,
        effort: claude.effort,
        milliseconds: 5_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
      {
        phase: "fix",
        assistant: "codex",
        model: "fixture",
        effort: "high",
        milliseconds: 15_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Same C issue.",
      },
    ],
    findings: [bugFinding("C")],
    commits: [{ repository: "plan", sha: mergedFixSha }],
    pool: storedPool,
    judge: { answer: "settle", reason: "Shape is fixed." },
  }
  writeRoundEntries(join(f.runtime.roundRoot, "second-plan-rounds.json"), [
    mergedLane1,
    mergedLane2,
    mergedEntry,
  ])
  assert.ok(initSha)

  const rows = await replayRows(f.runtime)
  assert.deepEqual(
    rows.map((row) => ({
      target: row.target,
      round: row.round,
      phase: row.phase,
      computed: row.computed,
      matches: row.matches,
    })),
    [
      {
        target: "example-plan-audit",
        round: 1,
        phase: "widening",
        computed: "settle",
        matches: true,
      },
      {
        target: "second-plan-audit",
        round: 1,
        phase: "widening",
        computed: "settle",
        matches: true,
      },
    ],
  )
})

test("replay counts parallel vet phases once at their longest duration on single- and multi-lane answering entries", async (t) => {
  const f = await fixture(t)
  await commitFixture(
    f.runtime.repoEduRoot,
    "fixture commit",
    "2026-11-21T09:00:00Z",
  )
  const storedPool = [claude, codex]
  const panelPhases: PlanningRoundData["phases"] = [
    {
      phase: "audit",
      assistant: "codex",
      model: codex.model,
      effort: codex.effort,
      milliseconds: 60_000,
      tokens: [],
      peakContext: null,
      compactions: 0,
    },
    {
      phase: "vet",
      tag: "abh",
      assistant: "claude",
      model: claude.model,
      effort: claude.effort,
      milliseconds: 50_000,
      tokens: [],
      peakContext: null,
      compactions: 0,
    },
    {
      phase: "vet",
      tag: "abx",
      assistant: "claude",
      model: claude.model,
      effort: "xhigh",
      milliseconds: 90_000,
      tokens: [],
      peakContext: null,
      compactions: 0,
    },
    {
      phase: "fix",
      assistant: "codex",
      model: "fixture",
      effort: "high",
      milliseconds: 30_000,
      tokens: [],
      peakContext: null,
      compactions: 0,
    },
  ]

  // Single-auditor widening panel round:
  // Round 1 (claude) clean at 09:30:00Z; Round 2 (codex) starts at 10:00:00Z.
  // Real elapsed time with parallel vets is 60s + max(50s, 90s) + 30s = 180s (10:03:00Z).
  // Summing both vets would reach 230s (10:03:50Z) and pull in the 10:03:01Z settle marker.
  await commitFixture(
    f.runtime.planRoot,
    "single/init abh: initialise single-lane panel fixture",
    "2026-11-21T09:00:00Z",
  )
  const singleClean = await commitFixture(
    f.runtime.planRoot,
    "single/plan-audit abh clean: round 1 clean",
    "2026-11-21T09:31:00Z",
  )
  const singleCleanSha = (
    await execa("git", ["rev-parse", singleClean], { cwd: f.runtime.planRoot })
  ).stdout
  const singleFix = await commitFixture(
    f.runtime.planRoot,
    "single/plan-audit obh growth-none c1: round 2 fix",
    "2026-11-21T10:03:00Z",
  )
  const singleFixSha = (
    await execa("git", ["rev-parse", singleFix], { cwd: f.runtime.planRoot })
  ).stdout
  await commitFixture(
    f.runtime.planRoot,
    "single/settle: settle the plan's shape",
    "2026-11-21T10:03:01Z",
  )
  const singleFile = join(f.runtime.roundRoot, "single-plan-rounds.json")
  writeRoundData(singleFile, {
    ...round(claude, 1, "2026-11-21T09:30:00Z", singleCleanSha, {
      answer: codex,
      reason: "Codex has no read yet.",
    }),
    target: "single-plan-audit",
    phase: "widening",
    settling: "settle. Shape is clear.",
    pool: storedPool,
  })
  writeRoundData(singleFile, {
    ...round(codex, 2, "2026-11-21T10:00:00Z", singleFixSha, {
      answer: "settle",
      reason: "Both listed auditors have current reads.",
    }),
    target: "single-plan-audit",
    phase: "widening",
    settling: "settle. Shape is fixed.",
    pool: storedPool,
    findings: [bugFinding("C")],
    phases: panelPhases,
  })

  // Two-lane widening round with one empty lane and one reviewed lane holding the answer:
  await commitFixture(
    f.runtime.planRoot,
    "pair/init abh: initialise two-lane panel fixture",
    "2026-11-21T09:00:00Z",
  )
  const pairFix = await commitFixture(
    f.runtime.planRoot,
    "pair/plan-audit obh growth-none c1: reviewed lane fix",
    "2026-11-21T10:03:00Z",
  )
  const pairFixSha = (
    await execa("git", ["rev-parse", pairFix], { cwd: f.runtime.planRoot })
  ).stdout
  await commitFixture(
    f.runtime.planRoot,
    "pair/settle: settle the plan's shape",
    "2026-11-21T10:03:01Z",
  )
  writeRoundEntries(join(f.runtime.roundRoot, "pair-plan-rounds.json"), [
    {
      ...round(claude, 1, "2026-11-21T10:00:00Z", pairFixSha, null),
      target: "pair-plan-audit",
      auditorIndex: 1,
      phase: "widening",
      settling: "settle. Shape is clear.",
      findings: [],
    },
    {
      ...round(codex, 1, "2026-11-21T10:00:00Z", pairFixSha, {
        answer: "settle",
        reason: "Both lanes have current reads.",
      }),
      target: "pair-plan-audit",
      auditorIndex: 2,
      phase: "widening",
      settling: "settle. Shape is fixed.",
      pool: storedPool,
      findings: [bugFinding("C")],
      phases: panelPhases,
    },
  ])

  const rows = await replayRows(f.runtime)
  assert.deepEqual(
    rows
      .filter((row) => row.stored === "settle")
      .map((row) => ({
        target: row.target,
        round: row.round,
        computed: row.computed,
        matches: row.matches,
      })),
    [
      {
        target: "pair-plan-audit",
        round: 1,
        computed: "settle",
        matches: true,
      },
      {
        target: "single-plan-audit",
        round: 2,
        computed: "settle",
        matches: true,
      },
    ],
  )
})
