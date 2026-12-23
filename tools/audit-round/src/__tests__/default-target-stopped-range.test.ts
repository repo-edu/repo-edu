import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { selectTargets } from "../default-target.js"
import type {
  ImplementationMergeRoundData,
  ImplementationRoundData,
  PlanningRoundData,
  RequestedStop,
  SeriesAnswer,
  SeriesPoolEntry,
} from "../round-data.js"
import {
  roundDataFilename,
  type SingleRoundData,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import type { AuditTarget } from "../target.js"
import { implemented, named, planRoots } from "./default-target-fixture.js"

const pool: readonly [SeriesPoolEntry, ...SeriesPoolEntry[]] = [
  { assistant: "codex", model: "gpt-5.6-sol", effort: "xhigh" },
  { assistant: "claude", model: "claude-opus-5", effort: "high" },
]

const stopAnswer: SeriesAnswer = {
  answer: "stop",
  reason: "Rule 2: every listed auditor has a current read.",
}

const continueAnswer: SeriesAnswer = {
  answer: [...pool],
  reason: "Rule 3: listed auditors still need a current read.",
}

const planDeferral = {
  deferringRepository: "repo-edu" as const,
  sha: "a".repeat(40),
  position: 1,
  tier: "c" as const,
  destination: "../plan/example.md#decisions",
  title: "Deferred plan decision",
}

type RangeScope = "1-2" | "3" | "1-3"

const rangeTarget: Record<RangeScope, string> = {
  "1-2": "example-impl-audit-01..02",
  "3": "example-impl-audit-03..03",
  "1-3": "example-impl-audit-01..03",
}

/** One retained implementation round on a range of the example plan. */
function rangeRound(
  scope: RangeScope,
  round: number,
  started: number,
  status: ImplementationRoundData["status"],
  options?: {
    readonly pool?: readonly SeriesPoolEntry[]
    readonly judge?: SeriesAnswer | null
    readonly chosenBy?: ImplementationRoundData["auditor"]["chosenBy"]
    readonly requestedStop?: RequestedStop
  },
): SingleRoundData<ImplementationRoundData> {
  return {
    target: rangeTarget[scope],
    round,
    tag: "obx",
    started: new Date(started * 1000).toISOString(),
    status,
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5", effort: "high" },
      ],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "xhigh",
      chosenBy: options?.chosenBy ?? "settings",
    },
    phases: [],
    commits: [],
    findings: [],
    ...(options?.pool === undefined ? {} : { pool: [...options.pool] }),
    judge: options?.judge ?? null,
    scope,
    judgedRepos: ["repo-edu"],
    ...(options?.requestedStop === undefined
      ? {}
      : { requestedStop: options.requestedStop }),
  }
}

/** One retained chained planning round for deferred plan corrections. */
function chainedPlanningRound(
  round: number,
  started: number,
  status: PlanningRoundData["status"],
  openedSeriesScope?: string,
): SingleRoundData<PlanningRoundData> {
  return {
    target: "example-plan-audit",
    round,
    tag: "abh",
    started: new Date(started * 1000).toISOString(),
    status,
    settings: {
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "xhigh" }],
      fix: { assistant: "claude", model: "claude-opus-5", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      chosenBy: "settings",
    },
    phases: [],
    commits: [],
    findings: [],
    judge: null,
    phase: "detailing",
    settling: "",
    deferrals: [planDeferral],
    ...(openedSeriesScope === undefined ? {} : { openedSeriesScope }),
  }
}

function scopes(targets: readonly AuditTarget[]): string[] {
  return targets.map((target) =>
    "scope" in target ? target.scope : target.roundKind,
  )
}

function makeHelpers(roundRoot: string) {
  const implData = join(
    roundRoot,
    roundDataFilename("example", "implementation"),
  )
  const planData = join(roundRoot, roundDataFilename("example", "planning"))
  const claim = (target: string, round: number) =>
    writeFile(
      join(roundRoot, `${target}-${String(round).padStart(2, "0")}-0-claim.md`),
      "",
    )
  const keepImpl = async (round: SingleRoundData<ImplementationRoundData>) => {
    await claim(round.target, round.round)
    writeRoundData(implData, round)
  }
  const keepPlan = async (round: SingleRoundData<PlanningRoundData>) => {
    await claim(round.target, round.round)
    writeRoundData(planData, round)
  }
  return { implData, planData, claim, keepImpl, keepPlan }
}

test("an implemented plan's name starts at each of the six stops that need the user", async (t) => {
  const root = await planRoots(t)
  const { keepImpl, keepPlan } = makeHelpers(root.roundRoot)
  const resolved = async () =>
    scopes(await selectTargets(implemented, root, named))

  // A normally finished range starts at the first range.
  await keepImpl(
    rangeRound("1-2", 1, 10, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // Ending 1 (failed) skips earlier ranges for both bare name and omitted target.
  await keepImpl(rangeRound("3", 1, 20, "failed", { pool }))
  assert.deepEqual(await resolved(), ["3", "1-3"])
  assert.deepEqual(scopes(await selectTargets(implemented, root, null)), [
    "3",
    "1-3",
  ])
  // A typed scope list still runs as typed.
  assert.deepEqual(
    scopes(
      await selectTargets(implemented, root, {
        plan: "example",
        scope: ["1-2", "3"],
      }),
    ),
    ["1-2", "3"],
  )

  // Ending 2 (interrupted) and Ending 3 (awaiting-ruling); latest start wins.
  await keepImpl(rangeRound("1-2", 2, 30, "interrupted", { pool }))
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
  await keepImpl(rangeRound("1-3", 1, 40, "awaiting-ruling", { pool }))
  assert.deepEqual(await resolved(), ["1-3"])

  // Clearing 1-3 falls back to 1-2; clearing 1-2 falls back to 3; clearing 3 returns to 1-2.
  await keepImpl(
    rangeRound("1-3", 2, 50, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
  await keepImpl(
    rangeRound("1-2", 3, 60, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["3", "1-3"])
  await keepImpl(
    rangeRound("3", 2, 70, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // Ending 4 (red watch): finished automatic round with no series answer.
  await keepImpl(rangeRound("3", 3, 80, "finished", { pool, judge: null }))
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // Ending 5 (fix changed plan phase): finished automatic round with no series answer.
  await keepImpl(rangeRound("1-3", 3, 90, "finished", { pool, judge: null }))
  assert.deepEqual(await resolved(), ["1-3"])

  // Ending 6 after a round: finished automatic round without answer beside a stopped nested chained round.
  await keepImpl(
    rangeRound("1-3", 4, 100, "finished", { pool, judge: stopAnswer }),
  )
  await keepImpl(rangeRound("3", 4, 110, "finished", { pool, judge: null }))
  await keepPlan(chainedPlanningRound(1, 115, "interrupted"))
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // Finishing range 3 clears it even though the nested chained round remains in planning history.
  await keepImpl(
    rangeRound("3", 5, 120, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // Ending 6 on a later pass: a newer opening chained round after an earlier finished impl round.
  await keepPlan(chainedPlanningRound(2, 130, "finished", "3"))
  assert.deepEqual(await resolved(), ["3", "1-3"])
})

test("a chained round that opens a range's series marks a stop before its first audit and clears once implementation advances", async (t) => {
  const root = await planRoots(t)
  const { keepImpl, keepPlan } = makeHelpers(root.roundRoot)
  const resolved = async () =>
    scopes(await selectTargets(implemented, root, named))

  await keepImpl(
    rangeRound("1-2", 1, 10, "finished", { pool, judge: stopAnswer }),
  )

  // A chained round opening an unlisted scope typed by hand does not mark any listed range.
  await keepPlan(chainedPlanningRound(1, 15, "awaiting-ruling", "2"))
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // Ending 6 before a range's first audit: no implementation claim exists on range 3 yet.
  await keepPlan(chainedPlanningRound(2, 20, "awaiting-ruling", "3"))
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // Cross-mark tie breaking: a later stopping round on 1-3 wins over the earlier opening chained round on 3.
  await keepImpl(rangeRound("1-3", 1, 22, "finished", { pool, judge: null }))
  assert.deepEqual(await resolved(), ["1-3"])

  // Step-range matching: "3-3" matches listed range "3", and finished chained endings (red watch/phase change) count too.
  await keepPlan(chainedPlanningRound(3, 25, "finished", "3-3"))
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // Clearing 1-3 leaves range 3 selected by its opening chained round.
  await keepImpl(
    rangeRound("1-3", 2, 40, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // Once range 3 runs an implementation round after the chained round and finishes normally, the stop clears.
  await keepImpl(
    rangeRound("3", 1, 50, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
})

test("normal passes and hand-run scopes without a stop start at the first range", async (t) => {
  // Case 1: ranges audited by hand before the first pass (--auditor without pool, normal stop or round limit).
  const handRoot = await planRoots(t)
  const hand = makeHelpers(handRoot.roundRoot)
  await hand.keepImpl(
    rangeRound("1-2", 1, 10, "finished", { pool, judge: stopAnswer }),
  )
  await hand.keepImpl(
    rangeRound("3", 1, 20, "finished", {
      chosenBy: "--auditor",
      judge: null,
    }),
  )
  await hand.keepImpl(
    rangeRound("1-3", 1, 30, "finished", { pool, judge: continueAnswer }),
  )
  assert.deepEqual(scopes(await selectTargets(implemented, handRoot, named)), [
    "1-2",
    "3",
    "1-3",
  ])

  // Case 2: a full pass in which every range ended with stop starts at the first range again.
  const fullPassRoot = await planRoots(t)
  const fullPass = makeHelpers(fullPassRoot.roundRoot)
  await fullPass.keepImpl(
    rangeRound("1-2", 1, 10, "finished", { pool, judge: stopAnswer }),
  )
  await fullPass.keepImpl(
    rangeRound("3", 1, 20, "finished", { pool, judge: stopAnswer }),
  )
  await fullPass.keepImpl(
    rangeRound("1-3", 1, 30, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(
    scopes(await selectTargets(implemented, fullPassRoot, named)),
    ["1-2", "3", "1-3"],
  )
})

test("a killed implementation round leaves its range with no stop", async (t) => {
  // Killed implementation round after an earlier stopped implementation round.
  const implRoot = await planRoots(t)
  const impl = makeHelpers(implRoot.roundRoot)
  await impl.keepImpl(rangeRound("1-2", 1, 10, "failed", { pool }))
  await impl.keepImpl(rangeRound("3", 1, 20, "awaiting-ruling", { pool }))
  assert.deepEqual(scopes(await selectTargets(implemented, implRoot, named)), [
    "3",
    "1-3",
  ])
  await impl.claim(rangeTarget["3"], 2)
  assert.deepEqual(scopes(await selectTargets(implemented, implRoot, named)), [
    "1-2",
    "3",
    "1-3",
  ])

  // Killed implementation round after an opening chained planning round.
  const chainedRoot = await planRoots(t)
  const chained = makeHelpers(chainedRoot.roundRoot)
  await chained.keepPlan(chainedPlanningRound(1, 20, "finished", "3"))
  assert.deepEqual(
    scopes(await selectTargets(implemented, chainedRoot, named)),
    ["3", "1-3"],
  )
  await chained.claim(rangeTarget["3"], 1)
  assert.deepEqual(
    scopes(await selectTargets(implemented, chainedRoot, named)),
    ["1-2", "3", "1-3"],
  )
})

test("stoppedRange handles two-lane rounds across stopped-early and missing-answer endings", async (t) => {
  const root = await planRoots(t)
  const { implData, claim } = makeHelpers(root.roundRoot)
  const finding = (number: number) => ({
    number,
    title: `Finding ${number}`,
    tier: "B" as const,
    reach: "developer" as const,
    rarity: "ordinary" as const,
    complexity: "none" as const,
    growthPattern: "none",
    location: {
      kind: "repo-edu" as const,
      area: "tool-audit-round",
      covers: [],
    },
    reviews: [],
    outcome: null,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  })
  const mergeFor = (
    lane: ImplementationRoundData,
    merged: boolean,
    options?: {
      readonly pool?: readonly SeriesPoolEntry[]
      readonly judge?: SeriesAnswer | null
    },
  ): ImplementationMergeRoundData => ({
    entryKind: "merge",
    target: lane.target,
    round: lane.round,
    tag: "abh",
    started: lane.started,
    status: lane.status,
    scope: lane.scope,
    judgedRepos: lane.judgedRepos,
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
      fix: lane.settings.fix,
    },
    merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
    phases: [],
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
            reason: "Same fault in both lanes.",
          },
        ]
      : [],
    findings: merged ? [finding(1)] : [],
    commits: [],
    ...(options?.pool === undefined ? {} : { pool: [...options.pool] }),
    judge: options?.judge ?? null,
  })
  const twoLanes = (
    scope: RangeScope,
    round: number,
    started: number,
    status: ImplementationRoundData["status"],
    laneFindings: readonly [boolean, boolean],
    options?: {
      readonly poolOnLane?: 1 | 2
      readonly judgeOnLane?: {
        readonly lane: 1 | 2
        readonly answer: SeriesAnswer
      }
    },
  ): readonly [ImplementationRoundData, ImplementationRoundData] => {
    const base = rangeRound(scope, round, started, status)
    return [
      {
        ...base,
        auditorIndex: 1,
        findings: laneFindings[0] ? [finding(1)] : [],
        ...(options?.poolOnLane === 1 ? { pool: [...pool] } : {}),
        judge:
          options?.judgeOnLane?.lane === 1 ? options.judgeOnLane.answer : null,
      },
      {
        ...base,
        tag: "abh",
        auditorIndex: 2,
        auditor: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "high",
          chosenBy: "settings",
        },
        findings: laneFindings[1] ? [finding(1)] : [],
        ...(options?.poolOnLane === 2 ? { pool: [...pool] } : {}),
        judge:
          options?.judgeOnLane?.lane === 2 ? options.judgeOnLane.answer : null,
      },
    ]
  }
  const resolved = async () =>
    scopes(await selectTargets(implemented, root, named))

  // A finished merged automatic round with a stop answer leaves the start at the first range.
  const finishedRange = twoLanes("1-2", 1, 10, "finished", [true, true])
  await claim(finishedRange[0].target, finishedRange[0].round)
  writeRoundEntries(implData, [
    ...finishedRange,
    mergeFor(finishedRange[0], true, { pool, judge: stopAnswer }),
  ])
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // A finished merged automatic round whose pool sits on the merge entry with no answer marks a stop.
  const mergedMissingAnswer = twoLanes("3", 1, 20, "finished", [true, true])
  await claim(mergedMissingAnswer[0].target, mergedMissingAnswer[0].round)
  writeRoundEntries(implData, [
    ...mergedMissingAnswer,
    mergeFor(mergedMissingAnswer[0], true, { pool, judge: null }),
  ])
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // A finished sole-non-empty two-lane round whose pool sits on lane 2 with no answer marks a stop.
  const soleLaneMissingAnswer = twoLanes(
    "1-3",
    1,
    30,
    "finished",
    [false, true],
    {
      poolOnLane: 2,
    },
  )
  await claim(soleLaneMissingAnswer[0].target, soleLaneMissingAnswer[0].round)
  writeRoundEntries(implData, soleLaneMissingAnswer)
  assert.deepEqual(await resolved(), ["1-3"])

  // A finished clean two-lane round whose pool sits on lane 1 with no answer marks a stop.
  const cleanMissingAnswer = twoLanes("3", 2, 40, "finished", [false, false], {
    poolOnLane: 1,
  })
  await claim(cleanMissingAnswer[0].target, cleanMissingAnswer[0].round)
  writeRoundEntries(implData, cleanMissingAnswer)
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // A failed merge stores `failed` on every entry and marks a stop.
  const failedMergeRange = twoLanes("1-3", 2, 50, "failed", [true, true])
  await claim(failedMergeRange[0].target, failedMergeRange[0].round)
  writeRoundEntries(implData, [
    ...failedMergeRange,
    mergeFor(failedMergeRange[0], false),
  ])
  assert.deepEqual(await resolved(), ["1-3"])

  // A newer clean two-lane finished round with a stop answer clears 1-3, falling back to range 3.
  const cleanFinished = twoLanes("1-3", 3, 60, "finished", [false, false], {
    poolOnLane: 1,
    judgeOnLane: { lane: 1, answer: stopAnswer },
  })
  await claim(cleanFinished[0].target, cleanFinished[0].round)
  writeRoundEntries(implData, cleanFinished)
  assert.deepEqual(await resolved(), ["3", "1-3"])
})

test("stoppedRange reads requestedStop in-range and after-range marks and drops outlived after-range marks", async (t) => {
  const root = await planRoots(t)
  const { keepImpl, keepPlan } = makeHelpers(root.roundRoot)
  const resolved = async () =>
    scopes(await selectTargets(implemented, root, named))

  // in-range on range 3 starts at range 3.
  await keepImpl(
    rangeRound("1-2", 1, 10, "finished", { pool, judge: stopAnswer }),
  )
  await keepImpl(
    rangeRound("3", 1, 20, "finished", {
      pool,
      judge: continueAnswer,
      requestedStop: "in-range",
    }),
  )
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // in-range on full range (e.g. round maximum before close) starts at 1-3.
  await keepImpl(
    rangeRound("3", 2, 30, "finished", { pool, judge: stopAnswer }),
  )
  await keepImpl(
    rangeRound("1-3", 1, 40, "finished", {
      pool,
      judge: continueAnswer,
      requestedStop: "in-range",
    }),
  )
  assert.deepEqual(await resolved(), ["1-3"])

  // Clearing 1-3 with normal stop returns to the first range.
  await keepImpl(
    rangeRound("1-3", 2, 50, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // after-range on 1-2 (at t=60) starts at range 3 even though range 3 has an older round from t=30.
  await keepImpl(
    rangeRound("1-2", 2, 60, "finished", {
      pool,
      judge: stopAnswer,
      requestedStop: "after-range",
    }),
  )
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // Once range 3 runs a later round (t=70 > 60) and finishes normally, the after-range mark on 1-2 is outlived.
  await keepImpl(
    rangeRound("3", 3, 70, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // after-range on range 3 (from round maximum, t=80) starts at 1-3.
  await keepImpl(
    rangeRound("3", 4, 80, "finished", {
      pool,
      judge: continueAnswer,
      requestedStop: "after-range",
    }),
  )
  assert.deepEqual(await resolved(), ["1-3"])

  // Latest stopping round started timestamp wins across marks: an earlier failed 1-2 does not beat t=80,
  // while a later failed 1-2 (t=90) does.
  await keepImpl(rangeRound("1-2", 3, 75, "failed", { pool }))
  assert.deepEqual(await resolved(), ["1-3"])
  await keepImpl(rangeRound("1-2", 4, 90, "failed", { pool }))
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // Clearing 1-2 falls back to range 3's after-range -> 1-3.
  await keepImpl(
    rangeRound("1-2", 5, 95, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-3"])

  // An opening chained planning round on 1-3 (t=100 > 80) outlives range 3's after-range and holds its own mark.
  await keepPlan(chainedPlanningRound(1, 100, "finished", "1-3"))
  assert.deepEqual(await resolved(), ["1-3"])
  await keepImpl(
    rangeRound("1-3", 3, 110, "finished", { pool, judge: stopAnswer }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // after-range on the last range (no next range) cannot overflow and starts at the first range.
  await keepImpl(
    rangeRound("1-3", 4, 120, "finished", {
      pool,
      judge: stopAnswer,
      requestedStop: "after-range",
    }),
  )
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
})

test("stoppedRange reads requestedStop from multi-lane merge and answer-owning lane entries", async (t) => {
  const root = await planRoots(t)
  const { implData, claim } = makeHelpers(root.roundRoot)
  const resolved = async () =>
    scopes(await selectTargets(implemented, root, named))
  const finding = {
    number: 1,
    title: "Finding 1",
    tier: "B" as const,
    reach: "developer" as const,
    rarity: "ordinary" as const,
    complexity: "none" as const,
    growthPattern: "none",
    location: {
      kind: "repo-edu" as const,
      area: "tool-audit-round",
      covers: [],
    },
    reviews: [],
    outcome: "kept" as const,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  }

  // Merged two-lane round on 1-2 with after-range on its merge entry -> starts at range 3.
  const base1 = rangeRound("1-2", 1, 10, "finished")
  await claim(base1.target, base1.round)
  const merge1: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: base1.target,
    round: base1.round,
    tag: "abh",
    started: base1.started,
    status: "finished",
    scope: base1.scope,
    judgedRepos: base1.judgedRepos,
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
      fix: base1.settings.fix,
    },
    merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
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
        reason: "Same fault.",
      },
    ],
    findings: [finding],
    commits: [],
    pool: [...pool],
    judge: stopAnswer,
    requestedStop: "after-range",
  }
  writeRoundEntries(implData, [
    { ...base1, auditorIndex: 1, findings: [finding] },
    { ...base1, tag: "abh", auditorIndex: 2, findings: [finding] },
    merge1,
  ])
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // Clean two-lane round on 3 with after-range on lane 1 -> starts at 1-3.
  const base2 = rangeRound("3", 1, 20, "finished")
  await claim(base2.target, base2.round)
  writeRoundEntries(implData, [
    {
      ...base2,
      auditorIndex: 1,
      pool: [...pool],
      judge: stopAnswer,
      requestedStop: "after-range",
    },
    { ...base2, tag: "abh", auditorIndex: 2 },
  ])
  assert.deepEqual(await resolved(), ["1-3"])
})
