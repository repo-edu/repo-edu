import assert from "node:assert/strict"
import { access, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import type {
  ImplementationRoundData,
  PlanningRoundData,
} from "../round-data.js"
import {
  parseRoundDataFile,
  readAllCommitRoundData,
  readPlanRoundData,
  roundDataFilename,
  roundDataFiles,
  writeDisprovedFinding,
  writeRoundData,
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

  const file = parseRoundDataFile(path, await readFile(path, "utf8"))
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

  const file = parseRoundDataFile(path, await readFile(path, "utf8"))
  assert.ok("disproved" in file)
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
  const current: ImplementationRoundData = {
    ...entry("example-impl-audit-01..01", 2),
    findings: [...reviewedRoundFindings([reportFinding(1, "Current finding")])],
  }

  writeRoundData(path, current)

  assert.deepEqual(
    parseRoundDataFile(path, await readFile(path, "utf8")).rounds,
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
    parseRoundDataFile(path, await readFile(path, "utf8")).rounds.map(
      (round) => round.status,
    ),
    statuses,
  )
})

test("round data admits the series answer, resolved auditor list and model settings", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const parse = (round: unknown) =>
    parseRoundDataFile(path, JSON.stringify({ rounds: [round], disproved: [] }))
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

test("round data names each vet phase entry by its tag and no other entry", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const parse = (phases: unknown) =>
    parseRoundDataFile(
      path,
      JSON.stringify({
        rounds: [{ ...entry("example-impl-audit-01..01", 1), phases }],
        disproved: [],
      }),
    )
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
  const planning: PlanningRoundData = {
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
  const implementation: ImplementationRoundData = {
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
  assert.equal(evidence.planning?.[0]?.findings[0]?.outcome, "dropped")
  assert.equal(evidence.implementation?.[0]?.status, "failed")
  assert.equal(evidence.implementation?.[0]?.phases[0]?.compactions, 1)
})

test("planning round data rejects history without the required settling", async (t) => {
  const f = await fixture(t)
  const {
    scope: _scope,
    judgedRepos: _judgedRepos,
    ...common
  } = entry("example-plan-audit", 1)
  const path = join(f.runtime.roundRoot, "example-plan-rounds.json")

  assert.throws(() =>
    parseRoundDataFile(
      path,
      JSON.stringify({
        rounds: [{ ...common, phase: "widening" }],
        disproved: [],
      }),
    ),
  )
})

test("a plan's watch evidence omits a round kind whose file is absent", async (t) => {
  const f = await fixture(t)
  writeRoundData(
    join(f.runtime.roundRoot, "example-impl-rounds.json"),
    entry("example-impl-audit-01..01", 1),
  )

  assert.deepEqual(await readPlanRoundData(f.runtime.roundRoot, "example"), {
    implementation: [entry("example-impl-audit-01..01", 1)],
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
    implementation: [entry("example-impl-audit-01..01", 1)],
  })
  assert.deepEqual(await readPlanRoundData(archive, "example"), {
    implementation: [entry("example-impl-audit-01..01", 2)],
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
  const file = parseRoundDataFile(active, await readFile(active, "utf8"))
  assert.equal("disproved" in file, false)
  assert.throws(
    () => writeDisprovedFinding(active, {} as never),
    /no disproved findings/,
  )
})
