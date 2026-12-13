import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { selectTargets } from "../default-target.js"
import type {
  ImplementationMergeRoundData,
  ImplementationRoundData,
} from "../round-data.js"
import {
  roundDataFilename,
  type SingleRoundData,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import type { AuditTarget } from "../target.js"
import { implemented, named, planRoots } from "./default-target-fixture.js"

/** One retained round on a range of the example plan, as the runner keeps it. */
function rangeRound(
  scope: "1-2" | "3" | "1-3",
  round: number,
  started: number,
  status: ImplementationRoundData["status"],
): SingleRoundData<ImplementationRoundData> {
  const target = {
    "1-2": "example-impl-audit-01..02",
    "3": "example-impl-audit-03..03",
    "1-3": "example-impl-audit-01..03",
  }[scope]
  return {
    target,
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
      chosenBy: "settings",
    },
    phases: [],
    commits: [],
    findings: [],
    judge: null,
    scope,
    judgedRepos: ["repo-edu"],
  }
}

test("an implemented plan's name goes on at the range where its run stopped", async (t) => {
  const root = await planRoots(t)
  const data = join(
    root.roundRoot,
    roundDataFilename("example", "implementation"),
  )
  const claim = (target: string, round: number) =>
    writeFile(
      join(
        root.roundRoot,
        `${target}-${String(round).padStart(2, "0")}-0-claim.md`,
      ),
      "",
    )
  const keep = async (round: SingleRoundData<ImplementationRoundData>) => {
    await claim(round.target, round.round)
    writeRoundData(data, round)
  }
  const scopes = (targets: readonly AuditTarget[]) =>
    targets.map((target) =>
      "scope" in target ? target.scope : target.roundKind,
    )
  const resolved = async () =>
    scopes(await selectTargets(implemented, root, named))

  await keep(rangeRound("1-2", 1, 10, "finished"))
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
  // A stopped round on a later range skips the ranges before it.
  await keep(rangeRound("3", 1, 20, "failed"))
  assert.deepEqual(await resolved(), ["3", "1-3"])
  assert.deepEqual(scopes(await selectTargets(implemented, root, null)), [
    "3",
    "1-3",
  ])
  // A typed scope list runs as typed.
  assert.deepEqual(
    scopes(
      await selectTargets(implemented, root, {
        plan: "example",
        scope: ["1-2", "3"],
      }),
    ),
    ["1-2", "3"],
  )
  // Of several stopped ranges, the round that started last names the range.
  await keep(rangeRound("1-2", 2, 30, "interrupted"))
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
  await keep(rangeRound("1-3", 1, 40, "awaiting-ruling"))
  assert.deepEqual(await resolved(), ["1-3"])
  // A killed round keeps its claim but no entry, so its range holds no stopped round.
  await claim("example-impl-audit-01..03", 2)
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
  // Only a range's newest round counts.
  await keep(rangeRound("1-2", 3, 50, "finished"))
  assert.deepEqual(await resolved(), ["3", "1-3"])
})

test("stoppedRange handles two-lane rounds with shared stopped status and failed merges", async (t) => {
  const root = await planRoots(t)
  const data = join(
    root.roundRoot,
    roundDataFilename("example", "implementation"),
  )
  const claim = (target: string, round: number) =>
    writeFile(
      join(
        root.roundRoot,
        `${target}-${String(round).padStart(2, "0")}-0-claim.md`,
      ),
      "",
    )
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
    judge: null,
  })
  const twoLanes = (
    scope: "1-2" | "3" | "1-3",
    round: number,
    started: number,
    status: ImplementationRoundData["status"],
    withFindings: boolean,
  ): readonly [ImplementationRoundData, ImplementationRoundData] => {
    const base = rangeRound(scope, round, started, status)
    return [
      {
        ...base,
        auditorIndex: 1,
        findings: withFindings ? [finding(1)] : [],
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
        findings: withFindings ? [finding(1)] : [],
      },
    ]
  }
  const scopes = (targets: readonly AuditTarget[]) =>
    targets.map((target) =>
      "scope" in target ? target.scope : target.roundKind,
    )
  const resolved = async () =>
    scopes(await selectTargets(implemented, root, named))

  // A finished two-lane merged round leaves the start at the first range.
  const finishedRange = twoLanes("1-2", 1, 10, "finished", true)
  await claim(finishedRange[0].target, finishedRange[0].round)
  writeRoundEntries(data, [...finishedRange, mergeFor(finishedRange[0], true)])
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])

  // A two-lane round whose merge failed stores `failed` on every entry and selects that range.
  const failedMergeRange = twoLanes("3", 1, 20, "failed", true)
  await claim(failedMergeRange[0].target, failedMergeRange[0].round)
  writeRoundEntries(data, [
    ...failedMergeRange,
    mergeFor(failedMergeRange[0], false),
  ])
  assert.deepEqual(await resolved(), ["3", "1-3"])

  // A later awaiting-ruling two-lane merged round overrides the earlier failed merge.
  const awaitingRange = twoLanes("1-3", 1, 30, "awaiting-ruling", true)
  await claim(awaitingRange[0].target, awaitingRange[0].round)
  writeRoundEntries(data, [...awaitingRange, mergeFor(awaitingRange[0], true)])
  assert.deepEqual(await resolved(), ["1-3"])

  // A newer clean two-lane finished round on 1-3 clears it, falling back to range 3.
  const cleanFinished = twoLanes("1-3", 2, 40, "finished", false)
  await claim(cleanFinished[0].target, cleanFinished[0].round)
  writeRoundEntries(data, cleanFinished)
  assert.deepEqual(await resolved(), ["3", "1-3"])
})
