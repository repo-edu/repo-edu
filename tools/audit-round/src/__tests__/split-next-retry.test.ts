import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { listRetrySplitFiles } from "../split-due.js"
import { readSplitRecords, writeSplitRecords } from "../split-records.js"
import { phaseStream } from "./helpers.js"
import {
  completed,
  linesOf,
  noSplitDesign,
  splitNextFixture,
  withoutRunTime,
} from "./split-next-fixture.js"

test("next-retry takes the files whose record says blocked or checks-failed, biggest first, wherever next is accepted", async (t) => {
  const big = "packages/demo/src/big-failed.ts"
  const small = "packages/demo/src/small-blocked.ts"
  const fine = "packages/demo/src/fine.ts"
  const unrecorded = "packages/demo/src/unrecorded.ts"
  const gone = "packages/demo/src/gone.ts"
  const { f, config, command } = await splitNextFixture(
    t,
    {
      [big]: linesOf(9),
      // The record alone decides, so a file under the line floor still waits.
      [small]: linesOf(2),
      [fine]: linesOf(12),
      [unrecorded]: linesOf(20),
    },
    { lineFloor: 3, growthBound: 3 },
  )
  await writeSplitRecords(f.evidenceRoot, {
    [big]: { result: "checks-failed", lines: 9, message: "pnpm check failed." },
    [small]: {
      result: "blocked",
      cure: "tool",
      lines: 2,
      message: "The tool refused.",
    },
    [fine]: { result: "fine", lines: 12, message: "One responsibility." },
    [gone]: {
      result: "blocked",
      cure: "lift",
      lines: 30,
      message: "Since removed.",
    },
  })

  // The list holds the waiting files that still exist, at their current sizes
  // and with the result that put them there.
  assert.deepEqual(
    await listRetrySplitFiles({
      repoEduRoot: f.repoRoot,
      evidenceRoot: f.evidenceRoot,
    }),
    [
      { path: big, lines: 9, result: "checks-failed" },
      { path: small, lines: 2, result: "blocked", cure: "tool" },
    ],
  )

  // Print takes one file by default and a count of them when asked.
  assert.equal(await command(["print", "next-retry"]), 0, f.errors.join("\n"))
  assert.equal(f.visible.at(-1), `${big}  9 lines  checks-failed`)
  assert.equal(
    await command(["print", "next-retry", "5"]),
    0,
    f.errors.join("\n"),
  )
  const printed = (f.visible.at(-1) ?? "").split("\n")
  assert.equal(printed.length, 2)
  assert.match(
    printed[0],
    /^packages\/demo\/src\/big-failed\.ts\s+9 lines {2}checks-failed$/,
  )
  assert.match(
    printed[1],
    /^packages\/demo\/src\/small-blocked\.ts\s+2 lines {2}blocked \(tool\)$/,
  )

  // A report on the due list ends with the count of waiting files, whether it
  // lists due files or finds none.
  const notice = "2 source files wait for a retry: split print next-retry"
  assert.equal(await command(["print", "next"]), 0, f.errors.join("\n"))
  assert.equal(f.visible.at(-1), `${unrecorded}  20 lines\n${notice}`)
  const nothingDue = { ...config, split: { ...config.split, lineFloor: 50 } }
  for (const args of [
    ["print", "next"],
    ["run", "next"],
    ["design", "next"],
  ]) {
    assert.equal(
      await command(args, undefined, nothingDue),
      0,
      f.errors.join("\n"),
    )
    assert.equal(
      f.visible.at(-1),
      `No source files are due for a split.\n${notice}`,
    )
  }
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })

  // A run takes each waiting file once, although the first ends as blocked.
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        streams: [
          await phaseStream(
            "claude",
            completed(noSplitDesign("blocked", "Still blocked.")),
            "design-big",
          ),
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "Small is fine.")),
            "design-small",
          ),
        ],
      },
    },
  })
  assert.equal(
    await command(["run", "next-retry", "5"]),
    0,
    f.errors.join("\n"),
  )
  assert.equal(f.visible.at(-2), "No more source files wait for a retry.")
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    `1. blocked (lift) — ${big}\nStill blocked.\n\n2. fine — ${small}\nSmall is fine.\n\n2 files taken: 1 fine, 1 blocked.`,
  )
  const records = await readSplitRecords(f.evidenceRoot)
  assert.deepEqual(records[big], {
    result: "blocked",
    cure: "lift",
    lines: 9,
    message: "Still blocked.",
  })
  assert.equal(records[small]?.result, "fine")

  // A run that uses up the due list says how many files still wait.
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        stream: await phaseStream(
          "claude",
          completed(noSplitDesign("fine", "Unrecorded is fine.")),
          "design-unrecorded",
        ),
      },
    },
  })
  assert.equal(await command(["run", "next", "5"]), 0, f.errors.join("\n"))
  assert.equal(
    f.visible.at(-2),
    "No more source files are due.\n1 source file waits for a retry: split print next-retry",
  )
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    `1. fine — ${unrecorded}\nUnrecorded is fine.\n\n1 file taken: 1 fine.`,
  )

  // A design names the biggest waiting file and leaves it waiting. The run
  // saved its design 1, so this one is design 2.
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        stream: await phaseStream(
          "claude",
          completed(noSplitDesign("fine", "Keep whole.")),
          "design-blocked",
        ),
      },
    },
  })
  assert.equal(await command(["design", "next-retry"]), 0, f.errors.join("\n"))
  assert.match(
    f.visible.at(-1) ?? "",
    /^Split result: designs-saved\npnpm audit-round split pick packages\/demo\/src\/big-failed\.ts 2$/,
  )
  assert.equal((await readSplitRecords(f.evidenceRoot))[big]?.result, "blocked")

  // A try and an apply name the same file. The apply's record ends the wait.
  assert.equal(await command(["try", "next-retry", "2"]), 1)
  assert.match(
    f.errors.at(-1) ?? "",
    /Design 2 of packages\/demo\/src\/big-failed\.ts is a no-split design/,
  )
  assert.equal(
    await command(["apply", "next-retry", "2"]),
    0,
    f.errors.join("\n"),
  )
  assert.match(f.visible.at(-1) ?? "", /^Split result: fine\n/)

  // With no waiting file left, every form says so and starts no session.
  const calls = (await f.calls()).length
  for (const args of [
    ["print", "next-retry"],
    ["run", "next-retry"],
    ["design", "next-retry"],
    ["pick", "next-retry", "1"],
    ["try", "next-retry", "1"],
    ["apply", "next-retry", "1"],
  ]) {
    assert.equal(await command(args), 0, f.errors.join("\n"))
    assert.equal(f.visible.at(-1), "No source files wait for a retry.")
  }
  assert.equal((await f.calls()).length, calls)
})
