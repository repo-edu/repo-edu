import assert from "node:assert/strict"
import { access, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import {
  type CommitMergeRoundData,
  type CommitRoundData,
  commitMergeRoundDataSchema,
  commitRoundFileSchema,
  fileAuditMergeRoundDataSchema,
  fileAuditRoundDataSchema,
  type ImplementationMergeRoundData,
  type ImplementationRoundData,
  implementationRoundFileSchema,
  type PlanningMergeRoundData,
  type PlanningRoundData,
  planningRoundFileSchema,
  type RoundEntry,
  requestedStopSchema,
  stoppedEarly,
  storedWatchResultSchema,
} from "../round-data.js"
import {
  groupRoundEntries,
  readAllCommitRoundData,
  readAllPlanRoundData,
  readPlanRoundData,
  readSeriesRoundData,
  readStoredRound,
  resolveStoredRoundFinding,
  roundDataFilename,
  roundDataFiles,
  type SingleRoundData,
  type StoredRoundKind,
  selectLaterRulingTargets,
  writeDisprovedFinding,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import { reviewedRoundFindings } from "../round-data-findings.js"
import { fixture } from "./helpers.js"
import {
  commitEntry,
  entry,
  measured,
  reportFinding,
  settings,
} from "./round-data-fixture.js"

test("round data names both files from the round kind", () => {
  assert.equal(
    roundDataFilename("example", "planning"),
    "example-plan-rounds.json",
  )
  assert.equal(
    roundDataFilename("example", "implementation"),
    "example-impl-rounds.json",
  )
  assert.equal(
    roundDataFilename("commit-abc123", "series"),
    "commit-abc123-rounds.json",
  )
})

test("commit data replaces a target round in place and appends new identities", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "commit-abc123-rounds.json")
  writeRoundData(path, commitEntry("commit-abc123", 1, "in-progress"))
  writeRoundData(path, commitEntry("commit-abc123", 2))
  writeRoundData(path, commitEntry("commit-abc123", 1, "finished"))

  const file = commitRoundFileSchema.parse(
    JSON.parse(await readFile(path, "utf8")),
  )
  assert.deepEqual(
    file.rounds.map(({ round, status }) => ({ round, status })),
    [
      { round: 1, status: "finished" },
      { round: 2, status: "finished" },
    ],
  )
  assert.equal("disproved" in file, false)
  await assert.rejects(access(`${path}.tmp`), { code: "ENOENT" })
})

test("per-plan data replaces a target round in place and appends new identities", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  writeRoundData(path, entry("example-impl-audit-01..01", 1, "in-progress"))
  writeRoundData(path, entry("example-impl-audit-01..01", 2))
  writeRoundData(path, entry("example-impl-audit-01..01", 1, "failed"))

  const file = implementationRoundFileSchema.parse(
    JSON.parse(await readFile(path, "utf8")),
  )
  assert.deepEqual(
    file.rounds.map(({ round, status }) => ({ round, status })),
    [
      { round: 1, status: "failed" },
      { round: 2, status: "finished" },
    ],
  )
  assert.deepEqual(file.disproved, [])
  await assert.rejects(access(`${path}.tmp`), { code: "ENOENT" })
})

test("appending a round keeps an entry written before the rarity token", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  // Only the old form admits `rare` as a reach value; `developer` is valid in both.
  const old = {
    ...entry("example-impl-audit-01..01", 1),
    findings: [
      {
        number: 1,
        title: "Old finding",
        tier: "B",
        reach: "rare",
        complexity: "none",
        growthPattern: "none",
        location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
        reviews: [{ vet: "abh", verdict: "accept", answer: null }],
        outcome: "kept",
        finalTier: null,
        finalReach: null,
      },
    ],
  }
  await writeFile(path, JSON.stringify({ rounds: [old], disproved: [] }))
  const current: SingleRoundData<ImplementationRoundData> = {
    ...entry("example-impl-audit-01..01", 2),
    findings: [...reviewedRoundFindings([reportFinding(1, "Current finding")])],
  }

  writeRoundData(path, current)

  assert.deepEqual(
    implementationRoundFileSchema.parse(
      JSON.parse(await readFile(path, "utf8")),
    ).rounds,
    [old, current],
  )
})

test("round data admits every end state", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const statuses = [
    "in-progress",
    "finished",
    "failed",
    "interrupted",
    "awaiting-ruling",
  ] as const
  statuses.forEach((status, index) => {
    writeRoundData(path, entry(`example-impl-audit-${index + 1}`, 1, status))
  })
  assert.deepEqual(
    implementationRoundFileSchema
      .parse(JSON.parse(await readFile(path, "utf8")))
      .rounds.map((round) => round.status),
    statuses,
  )
})

test("round data admits the series answer, resolved auditor list and model settings", () => {
  const parse = (round: unknown) =>
    implementationRoundFileSchema.parse({ rounds: [round], disproved: [] })
  const judged = {
    ...entry("example-impl-audit-01..01", 1),
    pool: [
      { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      { assistant: "codex", model: "gpt-6.1-sol", effort: "high" },
    ],
    judge: {
      answer: { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      reason: "Opus has the higher expected yield.",
    },
  }

  const parsedJudged = parse(judged).rounds[0]
  assert.ok(parsedJudged && !("entryKind" in parsedJudged))
  assert.deepEqual(parsedJudged.judge, judged.judge)
  assert.deepEqual(parsedJudged.pool, judged.pool)
  const parsedNoPool = parse({ ...judged, pool: undefined }).rounds[0]
  assert.ok(parsedNoPool && !("entryKind" in parsedNoPool))
  assert.equal(parsedNoPool.pool, undefined)
  assert.throws(() =>
    parse({ ...judged, judge: { ...judged.judge, answer: "claude" } }),
  )
  assert.throws(() =>
    parse({
      ...judged,
      settings: {
        fix: settings.fix,
        vet: {
          claude: { model: "claude-opus-5", effort: "high" },
          codex: { model: "gpt-6.1-sol", effort: "high" },
        },
      },
    }),
  )
  assert.throws(() =>
    parse({ ...judged, settings: { ...settings, vetters: [] } }),
  )
})

test("round data names each vet phase entry by its tag and no other entry", () => {
  const parse = (phases: unknown) =>
    implementationRoundFileSchema.parse({
      rounds: [{ ...entry("example-impl-audit-01..01", 1), phases }],
      disproved: [],
    })
  const vet = {
    phase: "vet",
    tag: "abh",
    assistant: "claude",
    model: "claude-opus-5",
    effort: "high",
    ...measured,
  }
  const audit = {
    phase: "audit",
    assistant: "codex",
    model: "gpt-6.1-sol",
    effort: "high",
    ...measured,
  }

  assert.deepEqual(parse([audit, vet]).rounds[0]?.phases, [audit, vet])
  const { tag: _tag, ...untagged } = vet
  assert.throws(() => parse([untagged]))
  assert.throws(() => parse([{ ...audit, tag: "oth" }]))
  assert.throws(() => parse([{ ...vet, tag: "abc" }]))
})

test("a plan's watch evidence reads both round kinds and their trajectory fields", async (t) => {
  const f = await fixture(t)
  const {
    scope: _scope,
    judgedRepos: _judgedRepos,
    ...common
  } = entry("example-plan-audit", 1, "finished")
  const planning: SingleRoundData<PlanningRoundData> = {
    ...common,
    phase: "detailing",
    settling: "",
    findings: [
      {
        ...reportFinding(1, "Dropped plan finding"),
        location: {
          kind: "planning",
          field: "missing",
          section: "Decisions",
        },
        reviews: [{ vet: "abh", verdict: "drop", answer: "agree" }],
        outcome: "dropped",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
  }
  const implementation: SingleRoundData<ImplementationRoundData> = {
    ...entry("example-impl-audit-01..01", 2, "failed"),
    phases: [
      {
        phase: "audit",
        assistant: "codex",
        model: "gpt-6.1-sol",
        effort: "high",
        milliseconds: 1200,
        tokens: [],
        peakContext: { tokens: 90_000, window: 100_000 },
        compactions: 1,
      },
    ],
  }
  writeRoundData(
    join(f.runtime.roundRoot, "example-plan-rounds.json"),
    planning,
  )
  writeRoundData(
    join(f.runtime.roundRoot, "example-impl-rounds.json"),
    implementation,
  )

  const evidence = await readPlanRoundData(f.runtime.roundRoot, "example")
  assert.equal(
    evidence.planning?.[0]?.effectiveFindings?.[0]?.outcome,
    "dropped",
  )
  assert.equal(evidence.implementation?.[0]?.status, "failed")
  assert.equal(evidence.implementation?.[0]?.allPhases[0]?.compactions, 1)
})

test("planning round data rejects history without the required settling", () => {
  const {
    scope: _scope,
    judgedRepos: _judgedRepos,
    ...common
  } = entry("example-plan-audit", 1)

  assert.throws(() =>
    planningRoundFileSchema.parse({
      rounds: [{ ...common, phase: "widening" }],
      disproved: [],
    }),
  )
})

test("a plan's watch evidence omits a round kind whose file is absent", async (t) => {
  const f = await fixture(t)
  writeRoundData(
    join(f.runtime.roundRoot, "example-impl-rounds.json"),
    entry("example-impl-audit-01..01", 1),
  )

  assert.deepEqual(await readPlanRoundData(f.runtime.roundRoot, "example"), {
    implementation: groupRoundEntries("implementation", [
      entry("example-impl-audit-01..01", 1),
    ]),
  })
})

test("active and closed episodes read their own reused stem", async (t) => {
  const f = await fixture(t)
  const archive = join(f.runtime.planRoot, "archive", "example")
  await mkdir(archive, { recursive: true })
  writeRoundData(
    join(f.runtime.roundRoot, "example-impl-rounds.json"),
    entry("example-impl-audit-01..01", 1),
  )
  writeRoundData(
    join(archive, "example-impl-rounds.json"),
    entry("example-impl-audit-01..01", 2),
  )

  assert.deepEqual(await readPlanRoundData(f.runtime.roundRoot, "example"), {
    implementation: groupRoundEntries("implementation", [
      entry("example-impl-audit-01..01", 1),
    ]),
  })
  assert.deepEqual(await readPlanRoundData(archive, "example"), {
    implementation: groupRoundEntries("implementation", [
      entry("example-impl-audit-01..01", 2),
    ]),
  })
})

test("round data discovery ignores archive directories with data-file names", async (t) => {
  const f = await fixture(t)
  const archive = join(f.runtime.planRoot, "archive")
  const path = join(archive, "example", "example-impl-rounds.json")
  await mkdir(join(archive, "sample-plan-rounds.json"), { recursive: true })
  await mkdir(join(archive, "example"), { recursive: true })
  writeRoundData(path, entry("example-impl-audit-01..01", 1))

  assert.deepEqual(await roundDataFiles(f.runtime), [path])
})

test("plan round data discovery ignores commit round data", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "commit-abc123-rounds.json")
  writeRoundData(path, commitEntry("commit-abc123", 1))

  assert.deepEqual(await roundDataFiles(f.runtime), [])
  assert.deepEqual(
    await readPlanRoundData(f.runtime.roundRoot, "commit-abc123"),
    {},
  )
})

test("commit series discovery reads live and archived records and ignores old split rounds", async (t) => {
  const f = await fixture(t)
  const { evidenceRoot, roundRoot } = f.runtime
  const active = join(roundRoot, "commit-abc123-rounds.json")
  writeRoundData(active, commitEntry("commit-abc123", 1))
  const archive = join(evidenceRoot, "commits")
  const folder = join(archive, "commit-def456")
  await mkdir(folder, { recursive: true })
  writeRoundData(
    join(folder, "commit-def456-rounds.json"),
    commitEntry("commit-def456", 1),
  )
  await writeFile(join(roundRoot, "split-b.ts-868d9-rounds.json"), "ignored")
  assert.deepEqual(
    (await readAllCommitRoundData(f.runtime, archive)).map(
      ({ label }) => label,
    ),
    ["commit-abc123", "commit-def456"],
  )
  assert.deepEqual(await roundDataFiles(f.runtime), [])
  const file = commitRoundFileSchema.parse(
    JSON.parse(await readFile(active, "utf8")),
  )
  assert.equal("disproved" in file, false)
  assert.throws(
    () => writeDisprovedFinding(active, {} as never),
    /no disproved findings/,
  )
})

test("grouped readers return multi-lane rounds, failed merges and disproved lists across plan and commit files", async (t) => {
  const f = await fixture(t)
  const planPath = join(f.runtime.roundRoot, "example-plan-rounds.json")
  const commitPath = join(f.runtime.roundRoot, "commit-abc123-rounds.json")
  const {
    scope: _s,
    judgedRepos: _j,
    ...planCommon
  } = entry("example-plan-audit", 1)
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }
  const roundFinding = (number: number, tier: "B" | "C") => ({
    ...reportFinding(number, tier),
    reviews: [],
    outcome: "kept" as const,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  })
  const planLane1: PlanningRoundData = {
    ...planCommon,
    auditorIndex: 1,
    phase: "detailing",
    settling: "",
    findings: [roundFinding(1, "B")],
    judge: null,
  }
  const planLane2: PlanningRoundData = {
    ...planCommon,
    tag: "abx",
    auditorIndex: 2,
    phase: "detailing",
    settling: "",
    findings: [roundFinding(1, "C")],
    judge: null,
  }
  const planMerge: PlanningMergeRoundData = {
    entryKind: "merge",
    target: "example-plan-audit",
    round: 1,
    tag: "abx",
    started: planCommon.started,
    status: "finished",
    phase: "detailing",
    settling: "",
    settings: { merger: mergerSelection, fix: settings.fix },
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
        chosen: { auditor: 1, finding: 1 },
        reason: "Same cause.",
      },
    ],
    findings: [roundFinding(1, "B")],
    commits: [],
    judge: { answer: "ready", reason: "Converged." },
  }
  writeRoundEntries(planPath, [planLane2, planMerge, planLane1])
  writeDisprovedFinding(planPath, {
    date: "2026-12-13",
    reason: "User overturned finding 1.",
    target: "example-plan-audit",
    round: 1,
    finding: 1,
  })

  const planData = await readPlanRoundData(f.runtime.roundRoot, "example")
  assert.equal(planData.planning?.length, 1)
  assert.equal(planData.planning?.[0]?.merge.kind, "finished")
  assert.deepEqual(
    planData.planning?.[0]?.lanes.map((lane) => lane.auditorIndex),
    [1, 2],
  )
  assert.equal(planData.planning?.[0]?.answer?.judge.answer, "ready")

  const allPlans = await readAllPlanRoundData(f.runtime)
  assert.equal(allPlans.length, 1)
  assert.equal(allPlans[0]?.rounds.length, 1)
  assert.equal(allPlans[0]?.disproved.length, 1)

  const commitLane1: CommitRoundData = {
    ...commitEntry("commit-abc123", 1, "failed"),
    auditorIndex: 1,
    findings: [roundFinding(1, "B")],
  }
  const commitLane2: CommitRoundData = {
    ...commitEntry("commit-abc123", 1, "failed"),
    tag: "abx",
    auditorIndex: 2,
    findings: [roundFinding(1, "C")],
  }
  const commitFailedMerge: CommitMergeRoundData = {
    entryKind: "merge",
    target: "commit-abc123",
    round: 1,
    tag: "abx",
    started: commitLane1.started,
    status: "failed",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [],
    reports: { merge: false },
    groups: [],
    findings: [],
    commits: [],
    judge: null,
  }
  writeRoundEntries(commitPath, [commitLane1, commitLane2, commitFailedMerge])

  const series = await readSeriesRoundData(f.runtime, "commit-abc123")
  assert.equal(series.length, 1)
  assert.equal(series[0]?.merge.kind, "failed")
  assert.equal(series[0]?.effectiveFindings, null)

  const allCommits = await readAllCommitRoundData(
    f.runtime,
    join(f.runtime.evidenceRoot, "commits"),
  )
  assert.equal(allCommits.length, 1)
  assert.equal(allCommits[0]?.rounds.length, 1)
  assert.equal(allCommits[0]?.rounds[0]?.merge.kind, "failed")
})

test("multi-entry schemas admit planning, implementation (with watch phase) and commit merge entries and keep commit groups on report entries only", () => {
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }
  const mergeSettings = {
    merger: mergerSelection,
    fix: settings.fix,
  }
  const pool = [
    {
      assistant: "claude" as const,
      model: "claude-opus-5",
      effort: "xhigh" as const,
    },
    {
      assistant: "codex" as const,
      model: "gpt-6.1-sol",
      effort: "high" as const,
    },
  ]
  const stopAnswer = {
    answer: "stop" as const,
    reason:
      "Rule 2: every listed auditor has a current read; the series stops.",
  }
  const finding = {
    ...reviewedRoundFindings([reportFinding(1, "Shared defect")])[0],
    outcome: "kept" as const,
  }
  const groups = [
    {
      number: 1,
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 1, finding: 1 },
      reason: "Both lanes report the same defect.",
    },
  ]

  // Multi-entry implementation round whose merge entry holds merge, fix, watch and judge phases.
  const implLane1: ImplementationRoundData = {
    ...entry("example-impl-audit-01..02", 1, "finished"),
    auditorIndex: 1,
    findings: [finding],
  }
  const implLane2: ImplementationRoundData = {
    ...entry("example-impl-audit-01..02", 1, "finished"),
    tag: "abh",
    auditorIndex: 2,
    findings: [finding],
  }
  const implMerge: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: "example-impl-audit-01..02",
    round: 1,
    tag: "abx",
    started: implLane1.started,
    status: "finished",
    scope: "1-2",
    judgedRepos: ["repo-edu"],
    settings: mergeSettings,
    merger: mergerSelection,
    phases: [
      { phase: "merge", ...mergerSelection, ...measured },
      { phase: "fix", ...settings.fix, ...measured },
      { phase: "watch", ...mergerSelection, ...measured },
      { phase: "judge", ...mergerSelection, ...measured },
    ],
    reports: { merge: true },
    groups,
    findings: [finding],
    commits: [{ repository: "repo-edu", sha: "b".repeat(40) }],
    pool,
    judge: stopAnswer,
  }
  const parsedImpl = implementationRoundFileSchema.parse({
    rounds: [implLane1, implLane2, implMerge],
    disproved: [],
  })
  assert.equal(parsedImpl.rounds.length, 3)
  const parsedImplMerge = parsedImpl.rounds[2]
  assert.ok(parsedImplMerge && "entryKind" in parsedImplMerge)
  assert.deepEqual(
    parsedImplMerge.phases.map((phase) => phase.phase),
    ["merge", "fix", "watch", "judge"],
  )

  // Multi-entry planning round with widening phase, settling and watch phase on merge entry.
  const {
    scope: _scope,
    judgedRepos: _judgedRepos,
    ...planBase
  } = entry("example-plan-audit", 1, "finished")
  const planLane1: PlanningRoundData = {
    ...planBase,
    auditorIndex: 1,
    phase: "widening",
    settling: "keep open. Needs shape fix.",
    findings: [finding],
  }
  const planLane2: PlanningRoundData = {
    ...planBase,
    tag: "abh",
    auditorIndex: 2,
    phase: "widening",
    settling: "settle. Shape holds.",
    findings: [finding],
  }
  const planMerge: PlanningMergeRoundData = {
    entryKind: "merge",
    target: "example-plan-audit",
    round: 1,
    tag: "abx",
    started: planLane1.started,
    status: "finished",
    phase: "widening",
    settling: "settle. Merged fixes settled the shape.",
    settings: mergeSettings,
    merger: mergerSelection,
    phases: [
      { phase: "merge", ...mergerSelection, ...measured },
      { phase: "fix", ...settings.fix, ...measured },
      { phase: "watch", ...mergerSelection, ...measured },
      { phase: "judge", ...mergerSelection, ...measured },
    ],
    reports: { merge: true },
    groups,
    findings: [finding],
    commits: [{ repository: "plan", sha: "c".repeat(40) }],
    pool,
    judge: { answer: "settle", reason: "Rule 2: settle." },
  }
  const parsedPlan = planningRoundFileSchema.parse({
    rounds: [planLane1, planLane2, planMerge],
    disproved: [],
  })
  assert.equal(parsedPlan.rounds.length, 3)

  // Multi-entry commit round: merge keeps MergedGroup[] in groups, omits commit groups, admits watch phase and watch result.
  const commitLane1: CommitRoundData = {
    ...commitEntry("commit-abc123", 1, "finished"),
    auditorIndex: 1,
    findings: [finding],
  }
  const commitLane2: CommitRoundData = {
    ...commitEntry("commit-abc123", 1, "finished"),
    tag: "abh",
    auditorIndex: 2,
    findings: [finding],
  }
  const commitMerge: CommitMergeRoundData = {
    entryKind: "merge",
    target: "commit-abc123",
    round: 1,
    tag: "abx",
    started: commitLane1.started,
    status: "finished",
    judgedRepos: ["repo-edu"],
    settings: mergeSettings,
    merger: mergerSelection,
    phases: [
      { phase: "merge", ...mergerSelection, ...measured },
      { phase: "fix", ...settings.fix, ...measured },
      { phase: "watch", ...mergerSelection, ...measured },
      { phase: "judge", ...mergerSelection, ...measured },
    ],
    reports: { merge: true },
    groups,
    findings: [finding],
    commits: [{ repository: "repo-edu", sha: "d".repeat(40) }],
    watch: {
      grade: "amber",
      head: "d".repeat(40),
      document: "commit-abc123-01-9-watch.abx.md",
    },
    pool,
    judge: stopAnswer,
  }
  const parsedCommit = commitRoundFileSchema.parse({
    rounds: [commitLane1, commitLane2, commitMerge],
  })
  assert.equal(parsedCommit.rounds.length, 3)
  const parsedCommitMerge = parsedCommit.rounds[2]
  assert.ok(parsedCommitMerge && "entryKind" in parsedCommitMerge)
  assert.deepEqual(
    parsedCommitMerge.phases.map((phase) => phase.phase),
    ["merge", "fix", "watch", "judge"],
  )
  assert.deepEqual(parsedCommitMerge.watch, commitMerge.watch)
  assert.throws(() =>
    commitMergeRoundDataSchema.parse({
      ...commitMerge,
      originalGroups: commitLane1.originalGroups,
    }),
  )
  assert.throws(() =>
    commitMergeRoundDataSchema.parse({
      ...commitMerge,
      groups: commitLane1.groups,
    }),
  )
})

test("groupRoundEntries validates invariants and derives whole-round views without colliding field names", () => {
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }
  const mergeSettings = { merger: mergerSelection, fix: settings.fix }
  const pool = [
    {
      assistant: "claude" as const,
      model: "claude-opus-5",
      effort: "xhigh" as const,
    },
  ]
  const stopAnswer = {
    answer: "stop" as const,
    reason: "Rule 2: every listed auditor has a current read.",
  }
  const finding1 = {
    ...reviewedRoundFindings([reportFinding(1, "Lane 1 defect")])[0],
    outcome: "kept" as const,
  }
  const finding2 = {
    ...reviewedRoundFindings([reportFinding(1, "Lane 2 defect")])[0],
    outcome: "kept" as const,
  }
  const mergedFinding = {
    ...reviewedRoundFindings([reportFinding(1, "Merged defect")])[0],
    outcome: "kept" as const,
  }
  const {
    scope: _scope,
    judgedRepos: _judgedRepos,
    ...planBase
  } = entry("example-plan-audit", 1, "finished")
  const commitA = { repository: "plan" as const, sha: "1".repeat(40) }
  const commitB = { repository: "plan" as const, sha: "2".repeat(40) }
  const auditPhase = {
    phase: "audit" as const,
    assistant: "codex" as const,
    model: "gpt-6.1-sol",
    effort: "high",
    ...measured,
  }
  const mergePhase = {
    phase: "merge" as const,
    ...mergerSelection,
    ...measured,
  }

  // Finished merge: lanes sort by auditorIndex, views derive from merge/lanes, no colliding keys.
  const lane2: PlanningRoundData = {
    ...planBase,
    auditorIndex: 2,
    tag: "abh",
    phase: "widening",
    settling: "keep open. Lane 2.",
    commits: [commitA],
    phases: [auditPhase],
    findings: [finding2],
  }
  const lane1: PlanningRoundData = {
    ...planBase,
    auditorIndex: 1,
    tag: "oth",
    phase: "widening",
    settling: "keep open. Lane 1.",
    commits: [commitA, commitB],
    phases: [auditPhase],
    findings: [finding1],
  }
  const finishedMerge: PlanningMergeRoundData = {
    entryKind: "merge",
    target: "example-plan-audit",
    round: 1,
    tag: "abx",
    started: lane1.started,
    status: "finished",
    phase: "widening",
    settling: "settle. Fix settled.",
    settings: mergeSettings,
    merger: mergerSelection,
    phases: [mergePhase],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Same cause.",
      },
    ],
    findings: [mergedFinding],
    commits: [commitB],
    pool,
    judge: stopAnswer,
  }
  const [groupedMerged] = groupRoundEntries("planning", [
    lane2,
    finishedMerge,
    lane1,
  ])
  assert.ok(groupedMerged)
  assert.equal(groupedMerged.kind, "planning")
  assert.deepEqual(
    groupedMerged.lanes.map((lane) => lane.auditorIndex),
    [1, 2],
  )
  assert.equal(groupedMerged.merge.kind, "finished")
  assert.deepEqual(groupedMerged.effectiveFindings, [mergedFinding])
  assert.deepEqual(groupedMerged.answer, {
    entry: finishedMerge,
    pool,
    judge: stopAnswer,
  })
  assert.deepEqual(groupedMerged.landedCommits, [commitA, commitB])
  assert.equal(groupedMerged.allPhases.length, 3)
  assert.deepEqual(groupedMerged.settlingLines, {
    kind: "fix",
    line: "settle. Fix settled.",
  })
  assert.equal(stoppedEarly(groupedMerged), false)
  for (const forbidden of [
    "findings",
    "judge",
    "phases",
    "auditor",
    "settling",
    "commits",
  ]) {
    assert.equal(forbidden in groupedMerged, false, forbidden)
  }

  // Failed merge: effectiveFindings is null (never []), stoppedEarly reads status.
  const failedMerge: PlanningMergeRoundData = {
    ...finishedMerge,
    status: "failed",
    reports: { merge: false },
    groups: [],
    findings: [],
    commits: [],
    judge: null,
  }
  const [groupedFailed] = groupRoundEntries("planning", [
    { ...lane1, status: "failed" },
    { ...lane2, status: "failed" },
    failedMerge,
  ])
  assert.ok(groupedFailed)
  assert.equal(groupedFailed.merge.kind, "failed")
  assert.equal(groupedFailed.effectiveFindings, null)
  assert.equal(stoppedEarly(groupedFailed), true)

  // No merge: 1 non-empty lane -> that lane's findings and fix settling; 0 non-empty -> [] and lane lines; 2+ -> null.
  const [groupedOneNonEmpty] = groupRoundEntries("planning", [
    { ...lane1, findings: [], settling: "settle. Lane 1." },
    { ...lane2, findings: [finding2], settling: "settle. Sole fix." },
  ])
  assert.deepEqual(groupedOneNonEmpty?.effectiveFindings, [finding2])
  assert.deepEqual(groupedOneNonEmpty?.settlingLines, {
    kind: "fix",
    line: "settle. Sole fix.",
  })

  const [groupedClean] = groupRoundEntries("planning", [
    {
      ...lane1,
      findings: [],
      settling: "settle. Lane 1.",
      pool,
      judge: stopAnswer,
    },
    { ...lane2, findings: [], settling: "keep open. Lane 2." },
  ])
  assert.deepEqual(groupedClean?.effectiveFindings, [])
  assert.deepEqual(groupedClean?.settlingLines, {
    kind: "lanes",
    lines: ["settle. Lane 1.", "keep open. Lane 2."],
  })
  assert.equal(groupedClean?.answer?.entry, groupedClean?.lanes[0])

  const [groupedUnmerged] = groupRoundEntries("planning", [lane1, lane2])
  assert.equal(groupedUnmerged?.merge.kind, "none")
  assert.equal(groupedUnmerged?.effectiveFindings, null)
  assert.equal(groupedUnmerged?.openedSeriesScope, undefined)

  const [groupedOpened] = groupRoundEntries("planning", [
    { ...planBase, phase: "detailing", settling: "", openedSeriesScope: "3" },
  ])
  assert.equal(groupedOpened?.openedSeriesScope, "3")
  assert.equal(groupedOpened?.lanes[0]?.openedSeriesScope, "3")

  // Invariant failure checks under quick-failure.
  assert.throws(
    () => groupRoundEntries("planning", [finishedMerge]),
    /no report entries/,
  )
  assert.throws(
    () =>
      groupRoundEntries("planning", [lane1, lane2, finishedMerge, failedMerge]),
    /more than one merge entry/,
  )
  assert.throws(
    () =>
      groupRoundEntries("planning", [
        { ...lane1, auditorIndex: undefined },
        lane2,
      ]),
    /lacks auditorIndex/,
  )
  assert.throws(
    () => groupRoundEntries("planning", [lane1, { ...lane2, auditorIndex: 1 }]),
    /duplicate auditorIndex/,
  )
  assert.throws(
    () =>
      groupRoundEntries("planning", [
        { ...lane1, judge: stopAnswer },
        { ...lane2, judge: stopAnswer },
      ]),
    /more than one entry with a series answer/,
  )
  assert.throws(
    () =>
      groupRoundEntries("planning", [
        { ...lane1, findings: [] },
        lane2,
        finishedMerge,
      ]),
    /fewer than two lanes holding findings/,
  )
})

test("writeRoundEntries replaces one round's entries atomically across plan, impl and commit files while preserving disproved", async (t) => {
  const f = await fixture(t)
  const implPath = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const ruling = {
    date: "2026-12-13",
    reason: "Confirmed false positive.",
    target: "example-impl-audit-01..01",
    round: 1,
    finding: 1,
  }
  writeRoundData(implPath, entry("example-impl-audit-01..01", 1))
  writeRoundData(implPath, entry("example-impl-audit-01..01", 2))
  writeDisprovedFinding(implPath, ruling)

  const lane1: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 1, "failed"),
    auditorIndex: 1,
  }
  const lane2: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 1, "failed"),
    tag: "abh",
    auditorIndex: 2,
  }
  writeRoundEntries(implPath, [lane1, lane2])

  const parsed = implementationRoundFileSchema.parse(
    JSON.parse(await readFile(implPath, "utf8")),
  )
  assert.deepEqual(parsed.disproved, [ruling])
  const grouped = groupRoundEntries("implementation", parsed.rounds)
  assert.deepEqual(
    grouped.map(({ round, status, lanes }) => ({
      round,
      status,
      lanes: lanes.length,
    })),
    [
      { round: 1, status: "failed", lanes: 2 },
      { round: 2, status: "finished", lanes: 1 },
    ],
  )

  // Rejects mismatched status/started across entries of one round.
  assert.throws(
    () =>
      writeRoundEntries(implPath, [lane1, { ...lane2, status: "finished" }]),
    /must share one status and start time/,
  )
  await assert.rejects(access(`${implPath}.tmp`), { code: "ENOENT" })
})

test("readStoredRound returns grouped rounds and resolves merged finding numbers while refusing failed merges", async (t) => {
  const f = await fixture(t)
  const implPath = join(f.runtime.roundRoot, "example-impl-rounds.json")
  assert.equal(
    await readStoredRound(implPath, "example-impl-audit-01..01", 1),
    null,
  )
  const makeFinding = (
    number: number,
    reviews: ImplementationRoundData["findings"][number]["reviews"] = [],
  ) => ({
    ...reportFinding(number, `Finding ${number}`),
    reviews,
    outcome: "kept" as const,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  })
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }
  // Round 1: single-lane round.
  writeRoundData(implPath, {
    ...entry("example-impl-audit-01..01", 1),
    findings: [
      makeFinding(1, [{ vet: "abh", verdict: "revise", answer: "agree" }]),
    ],
  })
  // Round 2: finished merge joining lane 1 #1 and lane 2 #1 into merged #1, plus solo lane 2 #2 into merged #2.
  const lane1: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 2),
    auditorIndex: 1,
    findings: [
      makeFinding(1, [
        { vet: "abh", verdict: "revise", revisedTier: "C", answer: "agree" },
      ]),
    ],
  }
  const lane2: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 2),
    tag: "abh",
    auditorIndex: 2,
    findings: [
      makeFinding(1, [{ vet: "obx", verdict: "accept", answer: null }]),
      makeFinding(2, [{ vet: "obx", verdict: "drop", answer: "agree" }]),
    ],
  }
  const merge2: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: "example-impl-audit-01..01",
    round: 2,
    tag: "abh",
    started: lane1.started,
    status: "finished",
    scope: "1",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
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
        chosen: { auditor: 1, finding: 1 },
        reason: "Shared fault.",
      },
      {
        number: 2,
        sources: [{ auditor: 2, finding: 2 }],
        chosen: { auditor: 2, finding: 2 },
      },
    ],
    findings: [makeFinding(1), makeFinding(2)],
    commits: [],
    judge: null,
  }
  writeRoundEntries(implPath, [lane1, lane2, merge2])
  // Round 3: failed merge.
  const failedMerge: ImplementationMergeRoundData = {
    ...merge2,
    round: 3,
    status: "failed",
    reports: { merge: false },
    groups: [],
    findings: [],
  }
  writeRoundEntries(implPath, [
    { ...lane1, round: 3, status: "failed" },
    { ...lane2, round: 3, status: "failed" },
    failedMerge,
  ])

  const stored1 = await readStoredRound(
    implPath,
    "example-impl-audit-01..01",
    1,
  )
  assert.ok(stored1 && stored1.merge.kind === "none")
  const resolved1 = resolveStoredRoundFinding(stored1, 1)
  assert.ok(resolved1)
  assert.equal(resolved1.merged, null)
  assert.equal(resolved1.targets.length, 1)
  assert.equal(resolveStoredRoundFinding(stored1, 9), null)

  const stored2 = await readStoredRound(
    implPath,
    "example-impl-audit-01..01",
    2,
  )
  assert.ok(stored2 && stored2.merge.kind === "finished")
  const resolved2 = resolveStoredRoundFinding(stored2, 1)
  assert.ok(resolved2 && resolved2.merged !== null)
  assert.equal(resolved2.targets.length, 2)
  assert.equal(
    selectLaterRulingTargets(resolved2, 1, { side: "finding" }).length,
    2,
  )
  assert.equal(
    selectLaterRulingTargets(resolved2, 1, { revision: "abh" }).length,
    1,
  )
  assert.throws(
    () => selectLaterRulingTargets(resolved2, 1, { revision: "obx" }),
    /Vetter obx gave no revision on finding 1/,
  )
  assert.equal(
    selectLaterRulingTargets(resolved2, 1, { vetters: ["abh"] }).length,
    1,
  )
  assert.equal(
    selectLaterRulingTargets(resolved2, 1, { vetters: ["abh", "obx"] }).length,
    2,
  )
  assert.throws(
    () => selectLaterRulingTargets(resolved2, 1, { vetters: ["abh", "gbx"] }),
    /Vetter gbx gave no verdict on finding 1/,
  )

  const stored3 = await readStoredRound(
    implPath,
    "example-impl-audit-01..01",
    3,
  )
  assert.ok(stored3 && stored3.merge.kind === "failed")
  assert.throws(
    () => resolveStoredRoundFinding(stored3, 1),
    /merge failed without settled merged numbering/,
  )
  assert.equal(
    await readStoredRound(implPath, "example-impl-audit-01..01", 99),
    null,
  )
})

test("writeRoundData rejects indexed entries and groupRoundEntries rejects mismatched kinds", async (t) => {
  const f = await fixture(t)
  const implPath = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const indexedInProgress: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 1, "in-progress"),
    auditorIndex: 1,
  }
  const indexedFinished: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 1, "finished"),
    auditorIndex: 1,
  }

  assert.throws(
    () => writeRoundData(implPath, indexedInProgress as never),
    /Indexed round entry \(auditorIndex 1\) must be written with writeRoundEntries/,
  )

  writeRoundEntries(implPath, [indexedInProgress])
  writeRoundEntries(implPath, [indexedFinished])
  const stored = await readStoredRound(implPath, "example-impl-audit-01..01", 1)
  assert.ok(stored !== null)
  assert.equal(stored.status, "finished")
  assert.equal(stored.lanes.length, 1)
  assert.equal(stored.lanes[0]?.auditorIndex, 1)

  // Compile-time checks: writeRoundData refuses indexed entries and groupRoundEntries pairs kind with entries.
  void (() => {
    // @ts-expect-error Indexed report entries must use writeRoundEntries.
    writeRoundData(implPath, indexedInProgress)
    writeRoundData(implPath, {
      ...entry("example-impl-audit-01..01", 1),
      // @ts-expect-error Inline indexed report entries must use writeRoundEntries.
      auditorIndex: 1,
    })
    // @ts-expect-error groupRoundEntries requires entries matching the declared round kind.
    groupRoundEntries("planning", [commitEntry("commit-abc123", 1)])
    const kind: StoredRoundKind = "planning"
    const entries: readonly RoundEntry[] = []
    // @ts-expect-error groupRoundEntries has no broad unpaired overload.
    groupRoundEntries(kind, entries)
  })
})

test("commit rounds store an admitted watch result once on the fix-owning entry and ignore bare watch phase measurements", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "commit-abc123-rounds.json")
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }
  const watchPhaseMeasurement = {
    phase: "watch" as const,
    ...mergerSelection,
    ...measured,
  }
  const watchResult = {
    grade: "red" as const,
    head: "d".repeat(40),
    document: "commit-abc123-03-9-watch.abx.md",
  }
  const finding = {
    ...reviewedRoundFindings([reportFinding(1, "Repeated defect")])[0],
    outcome: "kept" as const,
  }

  // Schema checks for storedWatchResultSchema and exclusion from non-commit schemas.
  assert.deepEqual(storedWatchResultSchema.parse(watchResult), watchResult)
  assert.deepEqual(
    storedWatchResultSchema.parse({ ...watchResult, head: "abcdef" }),
    { ...watchResult, head: "abcdef" },
  )
  for (const invalid of [
    { ...watchResult, grade: "yellow" },
    { ...watchResult, head: "abc" },
    { ...watchResult, document: "" },
    { ...watchResult, document: "dir/file.md" },
    { ...watchResult, document: "dir\\file.md" },
    { ...watchResult, document: ".." },
    { ...watchResult, document: "." },
    { ...watchResult, document: " leading.md" },
    { ...watchResult, document: "trailing.md " },
  ]) {
    assert.throws(() => storedWatchResultSchema.parse(invalid))
  }
  assert.throws(() =>
    implementationRoundFileSchema.parse({
      rounds: [
        { ...entry("example-impl-audit-01..01", 1), watch: watchResult },
      ],
      disproved: [],
    }),
  )
  const { scope: _fileScope, ...fileAuditCommon } = entry("file-a.ts-12345", 1)
  const fileAuditBase = {
    ...fileAuditCommon,
    source: "packages/domain/src/a.ts",
  }
  assert.doesNotThrow(() => fileAuditRoundDataSchema.parse(fileAuditBase))
  assert.throws(() =>
    fileAuditRoundDataSchema.parse({
      ...fileAuditBase,
      watch: watchResult,
    }),
  )
  assert.throws(() =>
    fileAuditMergeRoundDataSchema.parse({
      entryKind: "merge",
      target: "file-a.ts-12345",
      round: 1,
      tag: "abx",
      started: "2026-10-01T10:00:00.000Z",
      status: "finished",
      source: "packages/domain/src/a.ts",
      judgedRepos: ["repo-edu"],
      settings: { merger: mergerSelection, fix: settings.fix },
      merger: mergerSelection,
      phases: [watchPhaseMeasurement],
      reports: { merge: true },
      groups: [],
      findings: [],
      commits: [],
      judge: null,
    }),
  )

  // Round 1: single report with a watch phase measurement alone proves no grade.
  writeRoundData(path, {
    ...commitEntry("commit-abc123", 1, "failed"),
    phases: [watchPhaseMeasurement],
    findings: [finding],
  })
  // Round 2: single report with an admitted watch result.
  writeRoundData(path, {
    ...commitEntry("commit-abc123", 2, "finished"),
    phases: [watchPhaseMeasurement],
    findings: [finding],
    watch: {
      ...watchResult,
      grade: "amber",
      document: "commit-abc123-02-9-watch.abx.md",
    },
  })
  // Round 3: multi-lane round where sole non-empty lane owns the fix and watch result.
  const lane1Empty: CommitRoundData = {
    ...commitEntry("commit-abc123", 3, "finished"),
    auditorIndex: 1,
    findings: [],
  }
  const lane2Fix: CommitRoundData = {
    ...commitEntry("commit-abc123", 3, "finished"),
    tag: "abh",
    auditorIndex: 2,
    phases: [watchPhaseMeasurement],
    findings: [finding],
    watch: watchResult,
  }
  writeRoundEntries(path, [lane1Empty, lane2Fix])
  // Round 4: multi-lane finished merge where the merge entry owns the watch result.
  const mergeLane1: CommitRoundData = {
    ...commitEntry("commit-abc123", 4, "finished"),
    auditorIndex: 1,
    findings: [finding],
  }
  const mergeLane2: CommitRoundData = {
    ...commitEntry("commit-abc123", 4, "finished"),
    tag: "abh",
    auditorIndex: 2,
    findings: [finding],
  }
  const mergeEntry: CommitMergeRoundData = {
    entryKind: "merge",
    target: "commit-abc123",
    round: 4,
    tag: "abx",
    started: mergeLane1.started,
    status: "finished",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [watchPhaseMeasurement],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Same cause.",
      },
    ],
    findings: [finding],
    commits: [{ repository: "repo-edu", sha: "d".repeat(40) }],
    watch: {
      grade: "green",
      head: "e".repeat(40),
      document: "commit-abc123-04-9-watch.abx.md",
    },
    judge: null,
  }
  writeRoundEntries(path, [mergeLane1, mergeLane2, mergeEntry])
  // Round 5: finished merge with a watch phase measurement alone proves no grade.
  writeRoundEntries(path, [
    { ...mergeLane1, round: 5, status: "failed" },
    { ...mergeLane2, round: 5, status: "failed" },
    {
      ...mergeEntry,
      round: 5,
      status: "failed",
      watch: undefined,
    },
  ])

  const grouped = await readSeriesRoundData(f.runtime, "commit-abc123")
  assert.deepEqual(
    grouped.map((round) => ({ round: round.round, watch: round.watch })),
    [
      { round: 1, watch: null },
      {
        round: 2,
        watch: {
          grade: "amber",
          head: "d".repeat(40),
          document: "commit-abc123-02-9-watch.abx.md",
        },
      },
      { round: 3, watch: watchResult },
      {
        round: 4,
        watch: {
          grade: "green",
          head: "e".repeat(40),
          document: "commit-abc123-04-9-watch.abx.md",
        },
      },
      { round: 5, watch: null },
    ],
  )

  // Rejects watch results placed on multiple entries or outside the fix-owning entry.
  assert.throws(
    () =>
      groupRoundEntries("commit", [
        { ...lane1Empty, watch: watchResult },
        lane2Fix,
      ]),
    /more than one entry with a watch result/,
  )
  assert.throws(
    () =>
      groupRoundEntries("commit", [
        { ...lane1Empty, watch: watchResult },
        { ...lane2Fix, watch: undefined },
      ]),
    /outside its fix-owning entry/,
  )
  assert.throws(
    () =>
      groupRoundEntries("commit", [
        { ...mergeLane1, watch: watchResult },
        mergeLane2,
        { ...mergeEntry, watch: undefined },
      ]),
    /outside its fix-owning entry/,
  )
  assert.throws(
    () =>
      groupRoundEntries("commit", [
        { ...mergeLane1, status: "failed" },
        { ...mergeLane2, status: "failed" },
        {
          ...mergeEntry,
          status: "failed",
          reports: { merge: false },
          groups: [],
          findings: [],
          watch: watchResult,
        },
      ]),
    /outside its fix-owning entry/,
  )
  assert.throws(
    () =>
      groupRoundEntries("commit", [
        { ...lane1Empty, watch: watchResult },
        { ...lane2Fix, findings: [], watch: undefined },
      ]),
    /outside its fix-owning entry/,
  )
  assert.throws(
    () =>
      groupRoundEntries("commit", [
        { ...mergeLane1, watch: watchResult },
        mergeLane2,
      ]),
    /outside its fix-owning entry/,
  )
})

test("implementation round data admits requestedStop on the answer-owning entry and rejects misplaced marks", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }
  const pool = [
    {
      assistant: "codex" as const,
      model: "gpt-6.1-sol",
      effort: "high" as const,
    },
    {
      assistant: "claude" as const,
      model: "claude-opus-5",
      effort: "xhigh" as const,
    },
  ]
  const stopAnswer = {
    answer: "stop" as const,
    reason: "Rule 2: every listed auditor has a current read.",
  }
  const continueAnswer = {
    answer: [pool[0]],
    reason: "Rule 3: listed auditor still needs a current read.",
  }
  const finding = {
    ...reviewedRoundFindings([reportFinding(1, "Shared defect")])[0],
    outcome: "kept" as const,
  }

  assert.equal(requestedStopSchema.parse("in-range"), "in-range")
  assert.equal(requestedStopSchema.parse("after-range"), "after-range")
  assert.throws(() => requestedStopSchema.parse("before-range"))
  assert.throws(() =>
    commitRoundFileSchema.parse({
      rounds: [
        {
          ...commitEntry("commit-abc123", 1),
          judge: stopAnswer,
          requestedStop: "in-range",
        },
      ],
    }),
  )

  // Round 1: single-lane round without requestedStop reads null.
  writeRoundData(path, {
    ...entry("example-impl-audit-01..01", 1, "finished"),
    pool,
    judge: stopAnswer,
  })
  // Round 2: single-lane round with in-range mark.
  writeRoundData(path, {
    ...entry("example-impl-audit-01..01", 2, "finished"),
    pool,
    judge: continueAnswer,
    requestedStop: "in-range",
  })
  // Round 3: two-lane sole-non-empty round with after-range on the answer-owning lane 2.
  const lane1Clean: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 3, "finished"),
    auditorIndex: 1,
    findings: [],
    judge: null,
  }
  const lane2Fix: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 3, "finished"),
    tag: "abx",
    auditorIndex: 2,
    findings: [finding],
    pool,
    judge: stopAnswer,
    requestedStop: "after-range",
  }
  writeRoundEntries(path, [lane1Clean, lane2Fix])
  // Round 4: two-lane finished merge with in-range on the merge entry.
  const mergeLane1: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 4, "finished"),
    auditorIndex: 1,
    findings: [finding],
    judge: null,
  }
  const mergeLane2: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 4, "finished"),
    tag: "abx",
    auditorIndex: 2,
    findings: [finding],
    judge: null,
  }
  const mergeEntry: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: "example-impl-audit-01..01",
    round: 4,
    tag: "abx",
    started: mergeLane1.started,
    status: "finished",
    scope: "1",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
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
        chosen: { auditor: 1, finding: 1 },
        reason: "Same defect.",
      },
    ],
    findings: [finding],
    commits: [],
    pool,
    judge: continueAnswer,
    requestedStop: "in-range",
  }
  writeRoundEntries(path, [mergeLane1, mergeLane2, mergeEntry])

  const { implementation = [] } = await readPlanRoundData(
    f.runtime.roundRoot,
    "example",
  )
  assert.deepEqual(
    implementation.map((round) => ({
      round: round.round,
      requestedStop: round.requestedStop,
    })),
    [
      { round: 1, requestedStop: null },
      { round: 2, requestedStop: "in-range" },
      { round: 3, requestedStop: "after-range" },
      { round: 4, requestedStop: "in-range" },
    ],
  )

  // Rejects requestedStop without a series answer, on multiple entries or outside the answer-owning entry.
  assert.throws(
    () =>
      groupRoundEntries("implementation", [
        {
          ...entry("example-impl-audit-01..01", 5, "finished"),
          judge: null,
          requestedStop: "in-range",
        },
      ]),
    /without a series answer/,
  )
  assert.throws(
    () =>
      groupRoundEntries("implementation", [
        { ...lane1Clean, requestedStop: "in-range" },
        lane2Fix,
      ]),
    /more than one entry with a requested stop/,
  )
  assert.throws(
    () =>
      groupRoundEntries("implementation", [
        { ...lane1Clean, requestedStop: "in-range" },
        { ...lane2Fix, requestedStop: undefined },
      ]),
    /outside its answer-owning entry/,
  )
  assert.throws(
    () =>
      groupRoundEntries("implementation", [
        { ...mergeLane1, requestedStop: "in-range" },
        mergeLane2,
        { ...mergeEntry, requestedStop: undefined },
      ]),
    /outside its answer-owning entry/,
  )
})
