import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { splitFolder } from "../split-paths.js"
import { readSplitRecords } from "../split-records.js"
import { splitRunSummary } from "../split-result.js"
import { phaseStream } from "./helpers.js"
import {
  completed,
  linesOf,
  moveDesign,
  noSplitDesign,
  picked,
  splitNextFixture,
  withoutRunTime,
  writeSources,
} from "./split-next-fixture.js"

test("split run next takes the asked count, ends early when none remain and starts nothing when empty", async (t) => {
  const first = "packages/demo/src/first.ts"
  const second = "packages/demo/src/second.ts"
  const third = "packages/demo/src/third.ts"
  const { f, config, command } = await splitNextFixture(
    t,
    {
      [first]: linesOf(10),
      [second]: linesOf(8),
      [third]: linesOf(6),
    },
    { lineFloor: 3, growthBound: 3 },
  )

  // Empty due list starts no assistant or release lookup.
  assert.equal(
    await command(["run", "next"], undefined, {
      ...config,
      split: { ...config.split, lineFloor: 50 },
    }),
    0,
    f.errors.join("\n"),
  )
  assert.equal(f.visible.at(-1), "No source files are due for a split.")
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  assert.equal(f.releaseLookup.mock.callCount(), 0)

  await f.configure({
    phases: {
      ...f.phases,
      design: {
        streams: [
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "First is fine.")),
            "design-first",
          ),
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "Second is fine.")),
            "design-second",
          ),
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "Third is fine.")),
            "design-third",
          ),
        ],
      },
    },
  })

  // Omitted count takes one file and leaves the rest due.
  assert.equal(await command(["run", "next"]), 0, f.errors.join("\n"))
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    `1. fine — ${first}\nFirst is fine.\n\n1 file taken: 1 fine.`,
  )
  assert.deepEqual(Object.keys(await readSplitRecords(f.evidenceRoot)), [first])
  // Each split's title gives the file's number and how many the call can take.
  const titled = (title: string) =>
    assert.ok(
      f.visible.some((text) => text.includes(`\n${title}\nStarted `)),
      title,
    )
  titled(`Split of ${first} (file 1 of 1)`)

  // Asking for 5 with only 2 due takes those 2 and ends early.
  assert.equal(await command(["run", "next", "5"]), 0, f.errors.join("\n"))
  assert.equal(f.visible.at(-2), "No more source files are due.")
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    `1. fine — ${second}\nSecond is fine.\n\n2. fine — ${third}\nThird is fine.\n\n2 files taken: 2 fine.`,
  )
  // The total is the 2 files the list holds, not the 5 the call asked for.
  titled(`Split of ${second} (file 1 of 2)`)
  titled(`Split of ${third} (file 2 of 2)`)
  assert.deepEqual(Object.keys(await readSplitRecords(f.evidenceRoot)), [
    first,
    second,
    third,
  ])

  // Invalid counts and extra arguments are refused.
  for (const args of [
    ["run", "next", "0"],
    ["run", "next", "-2"],
    ["run", "next", "1", "2"],
  ]) {
    assert.equal(await command(args), 2)
  }
})

test("split run next continues after skipped, made, fine and blocked without repeating a skipped file", async (t) => {
  const skippedFile = "packages/demo/src/f1-skipped.ts"
  const skippedTarget = "packages/demo/src/f1-part.ts"
  const madeFile = "packages/demo/src/f2-made.ts"
  const madeTarget = "packages/demo/src/f2-part.ts"
  const fineFile = "packages/demo/src/f3-fine.ts"
  const planFile = "packages/demo/src/f4-plan.ts"
  const lastFile = "packages/demo/src/f5-last.ts"

  const { f, command } = await splitNextFixture(
    t,
    {
      [skippedFile]: linesOf(14),
      [madeFile]: linesOf(12),
      [fineFile]: linesOf(10),
      [planFile]: linesOf(8),
      [lastFile]: linesOf(6),
    },
    { lineFloor: 3, growthBound: 3 },
  )
  // Uncommitted local edit on skippedTarget causes f1-skipped.ts to end as skipped.
  await writeFile(join(f.repoRoot, skippedTarget), "// local edit\n")

  await f.configure({
    phases: {
      ...f.phases,
      design: {
        streams: [
          await phaseStream(
            "claude",
            completed(moveDesign(skippedTarget, "Moves part of f1.")),
            "design-f1",
          ),
          await phaseStream(
            "claude",
            completed(moveDesign(madeTarget, "Moves part of f2.")),
            "design-f2",
          ),
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "F3 holds one responsibility.")),
            "design-f3",
          ),
          await phaseStream(
            "claude",
            completed(
              noSplitDesign("blocked", "F4 needs a refactor plan.", "plan"),
            ),
            "design-f4",
          ),
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "F5 holds one responsibility.")),
            "design-f5",
          ),
        ],
      },
      pick: {
        streams: [
          await phaseStream("claude", completed(picked(1)), "pick-f1"),
          await phaseStream("claude", completed(picked(1)), "pick-f2"),
        ],
      },
    },
  })

  const exit = await command(["run", "next", "5"], {
    attempt: async (list) => {
      if (list.source === skippedFile)
        return {
          outcome: "clean",
          files: [
            { path: skippedFile, text: linesOf(8), isNew: false },
            { path: skippedTarget, text: linesOf(6), isNew: true },
          ],
        }
      return {
        outcome: "clean",
        files: [
          { path: madeFile, text: linesOf(7), isNew: false },
          { path: madeTarget, text: linesOf(5), isNew: true },
        ],
      }
    },
    check: async () => null,
  })
  assert.equal(exit, 0, f.errors.join("\n"))

  // One numbered entry per file and then the tally, with a blank line between.
  const summary = (f.visible.at(-1) ?? "").split("\n\n")
  assert.equal(summary.length, 6)
  assert.match(
    summary[0],
    /^1\. skipped — packages\/demo\/src\/f1-skipped\.ts\nFiles the split would write have uncommitted changes:/,
  )
  // A target beside the source reads by its file name.
  assert.match(
    summary[1],
    /^2\. made — packages\/demo\/src\/f2-made\.ts\npackages\/demo\/src\/f2-made\.ts was split into f2-part\.ts, in commit [0-9a-f]{6}\.$/,
  )
  assert.equal(
    summary[2],
    `3. fine — ${fineFile}\nF3 holds one responsibility.`,
  )
  assert.equal(
    summary[3],
    `4. blocked (plan) — ${planFile}\nF4 needs a refactor plan.`,
  )
  assert.equal(
    summary[4],
    `5. fine — ${lastFile}\nF5 holds one responsibility.`,
  )
  // The tally counts the results in the order of `split -h`, not as taken.
  assert.equal(
    withoutRunTime(summary[5]),
    "5 files taken: 1 made, 2 fine, 1 blocked, 1 skipped.",
  )

  // Every judged file (and made's target) is recorded; the skipped file is not.
  const records = await readSplitRecords(f.evidenceRoot)
  assert.equal(skippedFile in records, false)
  assert.equal(records[madeFile]?.result, "made")
  assert.equal(records[madeFile]?.lines, 7)
  assert.equal(records[madeTarget]?.result, "made")
  assert.equal(records[madeTarget]?.lines, 5)
  assert.equal(records[fineFile]?.result, "fine")
  assert.equal(records[planFile]?.result, "blocked")
  assert.equal(records[lastFile]?.result, "fine")

  // Because f1-skipped.ts was not recorded, a later call sees it as due again;
  // made's source and target (7 and 5 lines, both above floor 3) are not due.
  assert.equal(await command(["print", "next", "5"]), 0, f.errors.join("\n"))
  // The blocked file is not due either, so the print counts it as waiting.
  assert.deepEqual((f.visible.at(-1) ?? "").split("\n"), [
    `${skippedFile}  14 lines`,
    "1 source file waits for a retry: split print next-retry",
  ])
})

test("split run next stops after checks-failed and after a failed session", async (t) => {
  // Part 1: checks-failed stops before the second file and records the failure.
  const first = "packages/demo/src/first.ts"
  const firstTarget = "packages/demo/src/first-part.ts"
  const second = "packages/demo/src/second.ts"
  const { f, command } = await splitNextFixture(
    t,
    {
      [first]: linesOf(10),
      [second]: linesOf(8),
    },
    { lineFloor: 3, growthBound: 3 },
  )
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        streams: [
          await phaseStream(
            "claude",
            completed(moveDesign(firstTarget)),
            "design-first",
          ),
        ],
      },
      pick: {
        streams: [await phaseStream("claude", completed(picked(1)), "pick-1")],
      },
    },
  })

  const checksExit = await command(["run", "next", "2"], {
    attempt: async () => ({
      outcome: "clean",
      files: [
        { path: first, text: linesOf(6), isNew: false },
        { path: firstTarget, text: linesOf(4), isNew: true },
      ],
    }),
    check: async () => "type error\nmore details",
  })
  assert.equal(checksExit, 0, f.errors.join("\n"))
  assert.equal(f.visible.at(-2), `Stopped after checks failed on ${first}.`)
  // The failed command's output goes to the call's log alone, and the lines
  // the user sees name that log.
  const log = join(splitFolder(f.evidenceRoot, first), "call-01-run.log")
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    `1. checks-failed — ${first}\npnpm check failed. Output: ${log}\n\n1 file taken: 1 checks-failed.`,
  )
  assert.match(await readFile(log, "utf8"), /^type error\nmore details$/m)
  assert.equal(
    f.visible.some((line) => line.includes("more details")),
    false,
  )
  const records = await readSplitRecords(f.evidenceRoot)
  assert.equal(records[first]?.result, "checks-failed")
  assert.equal(second in records, false)
  // Only first was designed (1 design + 1 pick = 2 prompts).
  assert.equal((await f.prompts()).length, 2)

  // Part 2: failed session stops with exit code 1 and the split's own failure lines.
  const third = "packages/demo/src/third.ts"
  await writeSources(f.repoRoot, { [third]: linesOf(6) }, "add third")
  const promptsBeforeFailure = (await f.prompts()).length
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        stream: await phaseStream(
          "claude",
          { status: "failed", reason: "Designer stopped.", result: null },
          "failed-designer",
        ),
      },
    },
  })

  const failedExit = await command(["run", "next", "2"])
  assert.equal(failedExit, 1)
  // No file ended before the failure, so no entry or tally follows its lines.
  assert.equal(
    f.visible.at(-1),
    `Split session failed: Designer stopped.\nSession: failed-designer\nRerun: pnpm audit-round split run ${second}`,
  )
  // Stopped before third: only one design prompt ran.
  assert.equal((await f.prompts()).length - promptsBeforeFailure, 1)
  const afterFailure = await readSplitRecords(f.evidenceRoot)
  assert.equal(second in afterFailure, false)
  assert.equal(third in afterFailure, false)
})

test("split run next ends with the entries and tally of the files before a failed session", async (t) => {
  const first = "packages/demo/src/first.ts"
  const second = "packages/demo/src/second.ts"
  const third = "packages/demo/src/third.ts"
  const { f, command } = await splitNextFixture(
    t,
    {
      [first]: linesOf(10),
      [second]: linesOf(8),
      [third]: linesOf(6),
    },
    { lineFloor: 3, growthBound: 3 },
  )
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        streams: [
          await phaseStream(
            "claude",
            completed(noSplitDesign("fine", "First is fine.")),
            "design-first",
          ),
          await phaseStream(
            "claude",
            { status: "failed", reason: "Designer stopped.", result: null },
            "failed-designer",
          ),
        ],
      },
    },
  })

  assert.equal(await command(["run", "next", "3"]), 1)
  assert.equal(
    f.visible.at(-2),
    `Split session failed: Designer stopped.\nSession: failed-designer\nRerun: pnpm audit-round split run ${second}`,
  )
  // The failed file has no entry, and the tally counts it among the files taken.
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    `1. fine — ${first}\nFirst is fine.\n\n2 files taken: 1 fine, 1 session failed.`,
  )
  // The call stopped before third, and only the file that ended is recorded.
  assert.deepEqual(Object.keys(await readSplitRecords(f.evidenceRoot)), [first])
})

test("split run summary ends with a line giving the run time and its average over every file the tally counts", () => {
  const taken = [
    { source: "a.ts", result: "fine", message: "A is fine." },
  ] as const
  // The failed session's file has no entry and still shares the run time.
  assert.equal(
    splitRunSummary(taken, true, 125_000),
    "1. fine — a.ts\nA is fine.\n\n2 files taken: 1 fine, 1 session failed.\nRun time 2:05 min, average 1:02 min per file.",
  )
  // Each time takes the unit of its own leading field.
  assert.equal(
    splitRunSummary(taken, true, 3_725_000).split("\n").at(-1),
    "Run time 1:02 h, average 31:02 min per file.",
  )
  assert.equal(
    splitRunSummary(taken, true, 90_000).split("\n").at(-1),
    "Run time 1:30 min, average 45 s per file.",
  )
})
