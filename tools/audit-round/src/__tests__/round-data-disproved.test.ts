import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import {
  implementationRoundFileSchema,
  planningRoundFileSchema,
} from "../round-data.js"
import { writeDisprovedFinding, writeRoundData } from "../round-data-files.js"
import { fixture } from "./helpers.js"
import { entry } from "./round-data-fixture.js"

test("round data stores attached and detached disproved findings beside rounds", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  writeRoundData(path, entry("example-impl-audit-01..01", 1))
  writeDisprovedFinding(path, {
    date: "2026-11-05",
    reason: "The retained evidence disproves the claim.",
    target: "example-impl-audit-01..01",
    round: 1,
    finding: 2,
  })
  writeDisprovedFinding(path, {
    date: "2026-11-05",
    reason: "The finding never reached retained round data.",
    auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
  })

  const file = implementationRoundFileSchema.parse(
    JSON.parse(await readFile(path, "utf8")),
  )
  assert.equal(file.rounds.length, 1)
  assert.deepEqual(file.disproved, [
    {
      date: "2026-11-05",
      reason: "The retained evidence disproves the claim.",
      target: "example-impl-audit-01..01",
      round: 1,
      finding: 2,
    },
    {
      date: "2026-11-05",
      reason: "The finding never reached retained round data.",
      auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
    },
  ])
})

test("implementation findings survive later round writes and belong only to implementation data", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const ruling = {
    date: "2026-11-26",
    reason: "The implementation caused a failed audit.",
    coder: { model: "gpt-6.2-sol", effort: "xhigh" as const },
    tier: "A" as const,
  }
  writeDisprovedFinding(path, ruling)
  writeRoundData(path, entry("example-impl-audit-01..04", 1))
  writeDisprovedFinding(path, {
    date: "2026-11-26",
    reason: "An independent audit claim was wrong.",
    auditor: { model: "gpt-6.2-sol", effort: "xhigh" },
  })
  const stored = implementationRoundFileSchema.parse(
    JSON.parse(await readFile(path, "utf8")),
  )
  assert.equal(stored.rounds.length, 1)
  assert.deepEqual(stored.disproved[0], ruling)
  assert.equal(stored.disproved.length, 2)
  assert.throws(() =>
    writeDisprovedFinding(
      join(f.runtime.roundRoot, "example-plan-rounds.json"),
      ruling,
    ),
  )
})

test("a later ruling replaces any earlier statement on the same finding while detached rulings append", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  writeRoundData(path, entry("example-impl-audit-01..01", 1))
  writeDisprovedFinding(path, {
    date: "2026-11-05",
    reason: "The first wording of the reason.",
    target: "example-impl-audit-01..01",
    round: 1,
    finding: 2,
  })
  writeDisprovedFinding(path, {
    date: "2026-11-05",
    reason: "The finding never reached retained round data.",
    auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
  })
  writeDisprovedFinding(path, {
    date: "2026-11-06",
    reason: "The vet verdict was wrong instead.",
    target: "example-impl-audit-01..01",
    round: 1,
    finding: 2,
    side: "vet",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-06",
    reason: "A second finding the retained data never held.",
    auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
  })
  const revision = {
    date: "2026-11-07",
    reason: "The vetter's revision was right.",
    target: "example-impl-audit-01..01",
    round: 1,
    finding: 2,
    revision: "abx",
  }
  writeDisprovedFinding(path, revision)
  assert.throws(() => writeDisprovedFinding(path, { ...revision, side: "vet" }))
  const vetters = {
    date: "2026-11-08",
    reason: "Both vetters were right.",
    target: "example-impl-audit-01..01",
    round: 1,
    finding: 2,
    vetters: ["abx", "obx"],
  }
  writeDisprovedFinding(path, vetters)
  assert.throws(() => writeDisprovedFinding(path, { ...vetters, vetters: [] }))
  assert.throws(() =>
    writeDisprovedFinding(path, { ...vetters, revision: "abx" }),
  )

  const file = implementationRoundFileSchema.parse(
    JSON.parse(await readFile(path, "utf8")),
  )
  assert.deepEqual(file.disproved, [
    {
      date: "2026-11-05",
      reason: "The finding never reached retained round data.",
      auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
    },
    {
      date: "2026-11-06",
      reason: "A second finding the retained data never held.",
      auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
    },
    vetters,
  ])
})

test("a disproved finding can create an empty round-data file", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-plan-rounds.json")
  writeDisprovedFinding(path, {
    date: "2026-11-05",
    reason: "The finding predates retained round data.",
    auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
  })

  assert.deepEqual(
    planningRoundFileSchema.parse(JSON.parse(await readFile(path, "utf8"))),
    {
      rounds: [],
      disproved: [
        {
          date: "2026-11-05",
          reason: "The finding predates retained round data.",
          auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
        },
      ],
    },
  )
})
