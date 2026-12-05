import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import {
  formatSplitFiles,
  isDueForSplit,
  listDueSplitFiles,
} from "../split-due.js"
import { writeSplitRecords } from "../split-records.js"
import { evidencePending, evidenceSubjects } from "./helpers.js"
import { linesOf, splitNextFixture } from "./split-next-fixture.js"

test("due-file listing applies floor, growth bound, shrinkage and biggest-first ordering", async (t) => {
  // Unit boundary checks for the due rule.
  assert.equal(
    isDueForSplit(500, undefined, { lineFloor: 500, growthBound: 200 }),
    false,
  )
  assert.equal(
    isDueForSplit(501, undefined, { lineFloor: 500, growthBound: 200 }),
    true,
  )
  assert.equal(
    isDueForSplit(0, undefined, { lineFloor: 0, growthBound: 200 }),
    false,
  )
  assert.equal(
    isDueForSplit(1, undefined, { lineFloor: 0, growthBound: 200 }),
    true,
  )
  assert.equal(
    isDueForSplit(
      699,
      { result: "fine", lines: 500, message: "Fine." },
      { lineFloor: 500, growthBound: 200 },
    ),
    false,
  )
  assert.equal(
    isDueForSplit(
      700,
      { result: "fine", lines: 500, message: "Fine." },
      { lineFloor: 500, growthBound: 200 },
    ),
    true,
  )
  assert.equal(
    isDueForSplit(
      550,
      { result: "fine", lines: 800, message: "Shrank." },
      { lineFloor: 500, growthBound: 200 },
    ),
    false,
  )

  const underFloor = "packages/demo/src/under.ts"
  const atFloor = "packages/demo/src/at-floor.ts"
  const smallGrowth = "packages/demo/src/small-growth.ts"
  const shrank = "packages/demo/src/shrank.ts"
  const exactGrowth = "packages/demo/src/exact-growth.ts"
  const unrecordedBig = "packages/demo/src/unrecorded-big.ts"
  const tieA = "packages/demo/src/tie-a.ts"
  const tieB = "packages/demo/src/tie-b.ts"
  const nonInventory = "packages/demo/notes.ts"

  const { f } = await splitNextFixture(t, {
    [underFloor]: linesOf(4),
    [atFloor]: linesOf(5),
    [smallGrowth]: linesOf(9),
    [shrank]: linesOf(7),
    [exactGrowth]: linesOf(10),
    [unrecordedBig]: linesOf(12),
    [tieB]: linesOf(8),
    [tieA]: linesOf(8),
    [nonInventory]: linesOf(50),
  })

  await writeSplitRecords(f.evidenceRoot, {
    [smallGrowth]: { result: "fine", lines: 6, message: "Grew by 3 < 4." },
    [shrank]: { result: "fine", lines: 11, message: "Shrank from 11 to 7." },
    [exactGrowth]: {
      result: "blocked",
      cure: "lift",
      lines: 6,
      message: "Grew by 4 == 4.",
    },
  })

  const due = await listDueSplitFiles(
    { repoEduRoot: f.repoRoot, evidenceRoot: f.evidenceRoot },
    { lineFloor: 5, growthBound: 4 },
  )
  assert.deepEqual(due, [
    { path: unrecordedBig, lines: 12 },
    { path: exactGrowth, lines: 10 },
    { path: tieA, lines: 8 },
    { path: tieB, lines: 8 },
  ])
  assert.equal(
    formatSplitFiles([], "next"),
    "No source files are due for a split.",
  )
})

test("split print next prints due files without startup, assistant calls or evidence commits", async (t) => {
  const big = "packages/demo/src/big.ts"
  const mid = "packages/demo/src/mid.ts"
  const small = "packages/demo/src/small.ts"
  const { f, config, command } = await splitNextFixture(
    t,
    {
      [big]: linesOf(12),
      [mid]: linesOf(8),
      [small]: linesOf(2),
    },
    { lineFloor: 4, growthBound: 3 },
  )
  await writeFile(
    join(f.roundRoot, "example-yield-1-report.abx.md"),
    "Pending hand-run file\n",
  )

  // Default count prints the single biggest due file.
  assert.equal(await command(["print", "next"]), 0, f.errors.join("\n"))
  const single = (f.visible.at(-1) ?? "").split("\n")
  assert.equal(single.length, 1)
  assert.match(single[0], /^packages\/demo\/src\/big\.ts\s+12 lines$/)

  // Explicit count prints that many files in biggest-first order.
  assert.equal(await command(["print", "next", "2"]), 0, f.errors.join("\n"))
  const pair = (f.visible.at(-1) ?? "").split("\n")
  assert.equal(pair.length, 2)
  assert.match(pair[0], /^packages\/demo\/src\/big\.ts\s+12 lines$/)
  assert.match(pair[1], /^packages\/demo\/src\/mid\.ts\s+8 lines$/)

  // Reports when no file is due.
  assert.equal(
    await command(["print", "next"], undefined, {
      ...config,
      split: { ...config.split, lineFloor: 50 },
    }),
    0,
    f.errors.join("\n"),
  )
  assert.equal(f.visible.at(-1), "No source files are due for a split.")

  // A missing or unknown selector and invalid counts are refused with exit code 2.
  for (const args of [
    ["print"],
    ["print", "blocked"],
    ["print", big],
    ["print", "next", "0"],
    ["print", "next", "-1"],
    ["print", "next", "1.5"],
    ["print", "next", "two"],
    ["print", "next", "1", "2"],
  ]) {
    assert.equal(await command(args), 2)
  }

  // No assistant call, no release lookup, and pending evidence file stays uncommitted.
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  assert.equal(f.releaseLookup.mock.callCount(), 0)
  assert.deepEqual(await evidenceSubjects(f.evidenceRoot), [])
  assert.ok(
    (await evidencePending(f.evidenceRoot)).some((line) =>
      line.endsWith("example-yield-1-report.abx.md"),
    ),
  )
})
