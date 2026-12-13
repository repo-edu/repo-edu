import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import type { ModelSelection } from "../feedback.js"
import {
  modelChangeNotice,
  previousRoundModels,
  readPreviousRoundModels,
} from "../model-change.js"
import type { RoundPhase } from "../phase.js"
import type {
  ImplementationMergeRoundData,
  ImplementationRoundData,
  RoundData,
} from "../round-data.js"
import {
  groupRoundEntries,
  roundDataFilename,
  type SingleRoundData,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import type { Assistant } from "../selection.js"
import { fixture } from "./helpers.js"

const alias = { model: "opus", effort: "high" } as const
const oldRelease = { model: "old-release", effort: "high" } as const
const newRelease = { model: "new-release", effort: "high" } as const
const pinnedRelease = { model: "pinned-release", effort: "xhigh" } as const

function phase(
  name: Exclude<RoundPhase, "close">,
  assistant: Assistant,
  launched: ModelSelection | undefined,
  reported: ModelSelection,
): RoundData["phases"][number] {
  return {
    ...(name === "vet"
      ? { phase: name, tag: assistant === "claude" ? "abh" : "obh" }
      : { phase: name }),
    assistant,
    ...reported,
    ...(launched === undefined ? {} : { launched }),
    milliseconds: 1,
    tokens: [],
    peakContext: null,
    compactions: 0,
  }
}

function round(
  started: string,
  phases: RoundData["phases"],
  target = "fixture-impl-audit-01..01",
  number = 1,
): SingleRoundData<ImplementationRoundData> {
  return {
    target,
    round: number,
    tag: "obx",
    started,
    status: "finished",
    settings: {
      vetters: [{ assistant: "claude", model: "claude-model", effort: "high" }],
      fix: { assistant: "codex", model: "codex-model", effort: "xhigh" },
    },
    auditor: {
      assistant: "codex",
      model: "codex-model",
      effort: "xhigh",
      chosenBy: "settings",
    },
    phases: [...phases],
    commits: [],
    findings: [],
    judge: null,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
}

function grouped(
  started: string,
  phases: RoundData["phases"],
  target = "fixture-impl-audit-01..01",
  number = 1,
) {
  return groupRoundEntries("implementation", [
    round(started, phases, target, number),
  ])[0]
}

test("the same launched selection reporting another release warns in every phase", () => {
  for (const name of [
    "audit",
    "vet",
    "rebut",
    "fix",
    "watch",
    "close",
  ] as const) {
    const references = previousRoundModels([
      grouped("2026-11-01T10:00:00.000Z", [
        phase("audit", "claude", alias, oldRelease),
      ]),
    ])
    assert.equal(
      modelChangeNotice(references, name, "claude", alias, newRelease),
      `Model change: ${name} reported new-release high; the newest earlier claude run launched on opus high reported old-release high.`,
    )
  }
})

test("a changed launched selection, a different assistant and an unchanged report are silent", () => {
  const references = previousRoundModels([
    grouped("2026-11-01T10:00:00.000Z", [
      phase("fix", "codex", oldRelease, oldRelease),
    ]),
  ])
  assert.equal(
    modelChangeNotice(references, "fix", "codex", newRelease, newRelease),
    null,
  )
  assert.equal(
    modelChangeNotice(references, "audit", "claude", oldRelease, newRelease),
    null,
  )
  assert.equal(
    modelChangeNotice(references, "audit", "codex", oldRelease, oldRelease),
    null,
  )
})

test("the newest report on a launched selection is the reference, whatever phase ran it", () => {
  const references = previousRoundModels([
    grouped("2026-11-02T10:00:00.000Z", [
      phase("vet", "claude", alias, newRelease),
    ]),
    grouped(
      "2026-11-01T10:00:00.000Z",
      [phase("audit", "claude", alias, oldRelease)],
      "another-plan-impl-audit-01..01",
      2,
    ),
  ])
  assert.equal(
    modelChangeNotice(references, "audit", "claude", alias, newRelease),
    null,
  )
})

test("a phase recorded without its launched selection is no reference", () => {
  const references = previousRoundModels([
    grouped("2026-11-01T10:00:00.000Z", [
      phase("audit", "claude", undefined, oldRelease),
    ]),
  ])
  assert.deepEqual(references, [])
})

test("round history joins active and archived plans before choosing the newest entry", async (t) => {
  const f = await fixture(t)
  const planRoot = join(f.root, "../plan")
  const { roundRoot } = f.runtime
  const archived = join(planRoot, "archive/closed-plan")
  await mkdir(archived, { recursive: true })
  writeRoundData(
    join(roundRoot, roundDataFilename("active-plan", "implementation")),
    round("2026-11-01T10:00:00.000Z", [
      phase("watch", "codex", pinnedRelease, oldRelease),
    ]),
  )
  const archivedRound = round(
    "2026-11-02T10:00:00.000Z",
    [phase("watch", "codex", pinnedRelease, newRelease)],
    "closed-plan-plan",
  )
  const {
    scope: _scope,
    judgedRepos: _judgedRepos,
    ...archivedRoundCommon
  } = archivedRound
  writeRoundData(join(archived, roundDataFilename("closed-plan", "planning")), {
    ...archivedRoundCommon,
    phase: "detailing",
    settling: "",
  })
  const references = await readPreviousRoundModels({ planRoot, roundRoot })
  assert.deepEqual(references, [
    { assistant: "codex", launched: pinnedRelease, reported: newRelease },
  ])
})

test("model-change history ignores commit round data", async (t) => {
  const f = await fixture(t)
  await writeFile(
    join(f.runtime.roundRoot, "commit-abc123-rounds.json"),
    "not plan round data\n",
  )

  assert.deepEqual(await readPreviousRoundModels(f.runtime), [])
})

test("multi-lane and merged rounds collect launched/reported pairs across lanes and merge entries by started time", async (t) => {
  const f = await fixture(t)
  const planRoot = join(f.root, "../plan")
  const { roundRoot } = f.runtime
  const implPath = join(
    roundRoot,
    roundDataFilename("multi-plan", "implementation"),
  )
  const lane1: ImplementationRoundData = {
    ...round(
      "2026-11-01T10:00:00.000Z",
      [phase("audit", "claude", alias, oldRelease)],
      "multi-plan-impl-audit-01..01",
      1,
    ),
    auditorIndex: 1,
    findings: [
      {
        number: 1,
        title: "Lane 1 fault",
        tier: "B",
        reach: "developer",
        rarity: "ordinary",
        complexity: "none",
        growthPattern: "none",
        location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
        reviews: [],
        outcome: "kept",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
  }
  const lane2: ImplementationRoundData = {
    ...round(
      "2026-11-01T10:00:00.000Z",
      [phase("audit", "codex", pinnedRelease, oldRelease)],
      "multi-plan-impl-audit-01..01",
      1,
    ),
    tag: "obx",
    auditorIndex: 2,
    findings: [
      {
        number: 1,
        title: "Lane 2 fault",
        tier: "B",
        reach: "developer",
        rarity: "ordinary",
        complexity: "none",
        growthPattern: "none",
        location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
        reviews: [],
        outcome: "kept",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
  }
  const mergeEntry: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: "multi-plan-impl-audit-01..01",
    round: 1,
    tag: "abh",
    started: "2026-11-01T10:00:00.000Z",
    status: "finished",
    scope: "1",
    judgedRepos: ["repo-edu"],
    settings: {
      merger: { assistant: "claude", ...oldRelease },
      fix: { assistant: "codex", ...newRelease },
    },
    merger: { assistant: "claude", ...oldRelease },
    phases: [
      {
        phase: "merge",
        assistant: "claude",
        ...newRelease,
        launched: alias,
        milliseconds: 1,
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
        reason: "Same fault.",
      },
    ],
    findings: lane1.findings,
    commits: [],
    judge: null,
  }
  writeRoundEntries(implPath, [lane1, lane2, mergeEntry])

  // A newer failed merge round updates the Codex reference via its merge entry.
  const failedLane1: ImplementationRoundData = {
    ...lane1,
    round: 2,
    started: "2026-11-02T10:00:00.000Z",
    status: "failed",
    phases: [],
  }
  const failedLane2: ImplementationRoundData = {
    ...lane2,
    round: 2,
    started: "2026-11-02T10:00:00.000Z",
    status: "failed",
    phases: [],
  }
  const failedMerge: ImplementationMergeRoundData = {
    ...mergeEntry,
    round: 2,
    started: "2026-11-02T10:00:00.000Z",
    status: "failed",
    reports: { merge: false },
    groups: [],
    findings: [],
    phases: [
      {
        phase: "merge",
        assistant: "codex",
        ...newRelease,
        launched: pinnedRelease,
        milliseconds: 1,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
  }
  writeRoundEntries(implPath, [failedLane1, failedLane2, failedMerge])

  const references = await readPreviousRoundModels({ planRoot, roundRoot })
  assert.deepEqual(references, [
    { assistant: "claude", launched: alias, reported: newRelease },
    { assistant: "codex", launched: pinnedRelease, reported: newRelease },
  ])
})
