import assert from "node:assert/strict"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import { splitFolder } from "../round-paths.js"
import type { SplitDependencies } from "../split.js"
import {
  formatSplitFiles,
  isDueForSplit,
  listDueSplitFiles,
  listRetrySplitFiles,
} from "../split-due.js"
import { readSplitRecords, writeSplitRecords } from "../split-records.js"
import type { DesignResult, PickResult } from "../split-result-schema.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { evidencePending, evidenceSubjects, phaseStream } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

function linesOf(count: number, prefix = "export const v"): string {
  return Array.from({ length: count }, (_, i) => `${prefix}${i} = ${i}\n`).join(
    "",
  )
}

function moveDesign(target: string, responsibility = "Holds moved lines.") {
  return {
    area: "pkg-demo",
    kind: "moves" as const,
    moves: [{ target, responsibility, ranges: [{ start: 2, end: 2 }] }],
  }
}

function noSplitDesign(
  result: "fine" | "blocked",
  reason = "The file holds one responsibility.",
) {
  return {
    area: "pkg-demo",
    kind: "no-split" as const,
    result,
    reason,
  }
}

function picked(number: number): PickResult {
  return {
    reason: "The choice follows the source.",
    repairs: [],
    judgements: { [number]: "The moves separate one group." },
    number,
    replacement: null,
  }
}

function completed(result: DesignResult | PickResult) {
  return { status: "finished", reason: null, result }
}

async function writeSources(
  repoRoot: string,
  files: Readonly<Record<string, string>>,
  message = "add sources",
): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    const full = join(repoRoot, path)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, text)
  }
  await execa("git", ["add", "--all"], { cwd: repoRoot })
  await execa("git", ["commit", "--quiet", "-m", message], { cwd: repoRoot })
}

async function splitNextFixture(
  t: TestContext,
  files: Readonly<Record<string, string>>,
  bounds = { lineFloor: 3, growthBound: 3 },
) {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  if (Object.keys(files).length > 0) await writeSources(f.repoRoot, files)
  const cli = testSettings.split.picker
  const config = {
    ...testSettings,
    split: {
      designers: [{ ...cli, density: "normal" as const }],
      picker: cli,
      lineFloor: bounds.lineFloor,
      growthBound: bounds.growthBound,
    },
  }
  const command = (
    args: readonly string[],
    split?: Partial<Pick<SplitDependencies, "attempt" | "check">>,
    settings = config,
  ) =>
    runCommand(["split", ...args], f.runtime, {
      ...f.options,
      settings,
      split,
    })
  return { f, config, command }
}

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
  assert.equal(f.visible.at(-1), `1. fine — ${first}\nFirst is fine.`)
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
    f.visible.at(-1),
    `1. fine — ${second}\nSecond is fine.\n\n2. fine — ${third}\nThird is fine.`,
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
            completed(noSplitDesign("blocked", "F4 needs a refactor plan.")),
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

  // One numbered entry per file, with a blank line between entries.
  const summary = (f.visible.at(-1) ?? "").split("\n\n")
  assert.equal(summary.length, 5)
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
    `4. blocked — ${planFile}\nF4 needs a refactor plan.`,
  )
  assert.equal(
    summary[4],
    `5. fine — ${lastFile}\nF5 holds one responsibility.`,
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
    f.visible.at(-1),
    `1. checks-failed — ${first}\npnpm check failed. Output: ${log}`,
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

test("split design next designs the biggest due file and leaves it due", async (t) => {
  const big = "packages/demo/src/big.ts"
  const small = "packages/demo/src/small.ts"
  const { f, config, command } = await splitNextFixture(
    t,
    {
      [big]: linesOf(10),
      [small]: linesOf(6),
    },
    { lineFloor: 3, growthBound: 3 },
  )

  // No due files starts no session.
  assert.equal(
    await command(["design", "next"], undefined, {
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

  // An extra argument on design next is refused.
  assert.equal(await command(["design", "next", "2"]), 2)

  await f.configure({
    phases: {
      ...f.phases,
      design: {
        stream: await phaseStream(
          "claude",
          completed(noSplitDesign("fine", "Keep whole.")),
          "design-next",
        ),
      },
    },
  })

  assert.equal(await command(["design", "next"]), 0, f.errors.join("\n"))
  assert.match(
    f.visible.at(-1) ?? "",
    /^Split result: designs-saved\npnpm audit-round split pick packages\/demo\/src\/big\.ts 1$/,
  )
  assert.deepEqual(await readSplitRecords(f.evidenceRoot), {})
  // A form that takes one file gives its title no file number.
  assert.ok(
    f.visible.some((text) => text.includes(`\nSplit of ${big}\nStarted `)),
    f.visible.join("\n"),
  )

  // big.ts is still the biggest due file, so a second split design next adds design 2 to it.
  assert.equal(await command(["print", "next"]), 0, f.errors.join("\n"))
  assert.match(
    f.visible.at(-1) ?? "",
    /^packages\/demo\/src\/big\.ts\s+10 lines$/,
  )

  assert.equal(await command(["design", "next"]), 0, f.errors.join("\n"))
  assert.match(
    f.visible.at(-1) ?? "",
    /^Split result: designs-saved\npnpm audit-round split pick packages\/demo\/src\/big\.ts 2$/,
  )
  const folder = splitFolder(f.evidenceRoot, big)
  const designFiles = (await readdir(folder))
    .filter((name) => name.startsWith("design-"))
    .sort()
  assert.equal(designFiles.length, 2)
})

test("split design --models and split pick --model run the named selections and a failed design next keeps its designers in the rerun", async (t) => {
  const big = "packages/demo/src/big.ts"
  const { f, command } = await splitNextFixture(t, { [big]: linesOf(10) })
  const configure = async (design: object, pick: object) =>
    f.configure({
      phases: {
        ...f.phases,
        design: { stream: await phaseStream("claude", design, "design") },
        pick: { stream: await phaseStream("claude", pick, "pick") },
      },
    })
  const fine = completed(noSplitDesign("fine", "Keep whole."))
  const pick = completed({
    ...picked(1),
    judgements: { 1: "Keep it whole.", 2: "Needs a plan." },
  })
  await configure(fine, pick)

  // The settings list one designer; the option's two entries replace it.
  assert.equal(
    await command(["design", big, "--models", "claude,a"]),
    0,
    f.errors.join("\n"),
  )
  assert.match(
    f.visible.at(-1) ?? "",
    /^Split result: designs-saved\npnpm audit-round split pick packages\/demo\/src\/big\.ts 1 2$/,
  )
  const folder = splitFolder(f.evidenceRoot, big)
  const saved = JSON.parse(await readFile(join(folder, "designs.json"), "utf8"))
  assert.deepEqual(
    saved.map((record: { density: string }) => record.density),
    ["normal", "normal"],
  )

  // The designs disagree, so the named picker runs and its pick is not recorded.
  await writeFile(
    join(folder, `design-02.${saved[1].tag}.md`),
    (
      await readFile(join(folder, `design-02.${saved[1].tag}.md`), "utf8")
    ).replace("Result: fine.", "Result: blocked."),
  )
  assert.equal(
    await command(["pick", big, "1", "2", "--model", "claude"]),
    0,
    f.errors.join("\n"),
  )
  assert.match(f.visible.at(-1) ?? "", /^Split result: designed\n/)
  assert.deepEqual(await readSplitRecords(f.evidenceRoot), {})
  assert.deepEqual(
    (await readdir(folder)).filter((name) => name.startsWith("pick-")).length,
    1,
  )

  // A failed designer of a next call reruns the file with the same designers.
  await configure(
    { status: "failed", reason: "Designer stopped.", result: null },
    pick,
  )
  assert.equal(await command(["design", "next", "--models", "claude,a"]), 1)
  assert.ok(
    f.visible.some((line) =>
      line.endsWith(
        `Rerun: pnpm audit-round split design ${big} --models claude,a`,
      ),
    ),
    f.visible.join("\n"),
  )
})

test("split pick next picks the biggest due file's saved designs and names the file in a failed rerun", async (t) => {
  const big = "packages/demo/src/big.ts"
  const small = "packages/demo/src/small.ts"
  const { f, config, command } = await splitNextFixture(t, {
    [big]: linesOf(10),
    [small]: linesOf(6),
  })
  const configure = async (design: object, pick: object) =>
    f.configure({
      phases: {
        ...f.phases,
        design: { stream: await phaseStream("claude", design, "design") },
        pick: { stream: await phaseStream("claude", pick, "pick") },
      },
    })

  // No due files starts no session.
  assert.equal(
    await command(["pick", "next", "1"], undefined, {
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

  // Two designs of the biggest due file that disagree, so a pick runs the picker.
  await configure(completed(noSplitDesign("fine", "Keep whole.")), {
    status: "failed",
    reason: "Picker stopped.",
    result: null,
  })
  assert.equal(
    await command(["design", "next", "--models", "claude,a"]),
    0,
    f.errors.join("\n"),
  )
  const folder = splitFolder(f.evidenceRoot, big)
  const saved = JSON.parse(await readFile(join(folder, "designs.json"), "utf8"))
  const second = join(folder, `design-02.${saved[1].tag}.md`)
  await writeFile(
    second,
    (await readFile(second, "utf8")).replace(
      "Result: fine.",
      "Result: blocked.",
    ),
  )

  // A failed picker of a next call reruns the file with the same numbers and picker.
  assert.equal(
    await command(["pick", "next", "1", "2", "--model", "claude"]),
    1,
  )
  assert.ok(
    f.visible.some((line) =>
      line.endsWith(
        `Rerun: pnpm audit-round split pick ${big} 1 2 --model claude`,
      ),
    ),
    f.visible.join("\n"),
  )

  // The design wrote no record, so the file is still due and next names it again.
  await configure(
    completed(noSplitDesign("fine", "Keep whole.")),
    completed({
      ...picked(1),
      judgements: { 1: "Keep it whole.", 2: "Needs a plan." },
    }),
  )
  assert.equal(
    await command(["pick", "next", "1", "2"]),
    0,
    f.errors.join("\n"),
  )
  assert.match(
    f.visible.at(-1) ?? "",
    /^Split result: designed\n.*packages\/demo\/src\/big\.ts\/design-01\./,
  )
  assert.deepEqual(await readSplitRecords(f.evidenceRoot), {})
})

test("split apply next carries out a saved design of the biggest due file, which then leaves the due list", async (t) => {
  const big = "packages/demo/src/big.ts"
  const small = "packages/demo/src/small.ts"
  const { f, config, command } = await splitNextFixture(t, {
    [big]: linesOf(10),
    [small]: linesOf(6),
  })

  // No due files reads no design.
  assert.equal(
    await command(["apply", "next", "1"], undefined, {
      ...config,
      split: { ...config.split, lineFloor: 50 },
    }),
    0,
    f.errors.join("\n"),
  )
  assert.equal(f.visible.at(-1), "No source files are due for a split.")

  await f.configure({
    phases: {
      ...f.phases,
      design: {
        stream: await phaseStream(
          "claude",
          completed(noSplitDesign("fine", "Keep whole.")),
          "design-next",
        ),
      },
    },
  })
  assert.equal(await command(["design", "next"]), 0, f.errors.join("\n"))
  const calls = (await f.calls()).length

  // A try of next names the same file and refuses its no-split design.
  assert.equal(await command(["try", "next", "1"]), 1)
  assert.match(
    f.errors.at(-1) ?? "",
    /Design 1 of packages\/demo\/src\/big\.ts is a no-split design/,
  )

  // The design wrote no record, so next names the same file and the apply
  // starts no assistant.
  assert.equal(await command(["apply", "next", "1"]), 0, f.errors.join("\n"))
  assert.match(f.visible.at(-1) ?? "", /^Split result: fine\n/)
  assert.equal((await f.calls()).length, calls)
  assert.deepEqual(await readSplitRecords(f.evidenceRoot), {
    [big]: { result: "fine", lines: 10, message: "Keep whole." },
  })

  // The record takes big.ts off the due list, so next names small.ts, which
  // has no saved design.
  assert.equal(await command(["apply", "next", "1"]), 1)
  assert.match(f.errors.at(-1) ?? "", /No matching writer record for design 1/)
})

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
    [small]: { result: "blocked", lines: 2, message: "The tool refused." },
    [fine]: { result: "fine", lines: 12, message: "One responsibility." },
    [gone]: { result: "blocked", lines: 30, message: "Since removed." },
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
      { path: small, lines: 2, result: "blocked" },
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
    /^packages\/demo\/src\/small-blocked\.ts\s+2 lines {2}blocked$/,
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
    f.visible.at(-1),
    `1. blocked — ${big}\nStill blocked.\n\n2. fine — ${small}\nSmall is fine.`,
  )
  const records = await readSplitRecords(f.evidenceRoot)
  assert.deepEqual(records[big], {
    result: "blocked",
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
  assert.equal(f.visible.at(-1), `1. fine — ${unrecorded}\nUnrecorded is fine.`)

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

test("split help and runner usage name all seven split forms and explain due rules and caveats", async (t) => {
  const { f, command } = await splitNextFixture(t, {})
  const forms = [
    "split run <source>",
    "split run (next | next-retry) [n]",
    "split design (<source> | next | next-retry)",
    "split pick (<source> | next | next-retry) <number>...",
    "split try (<source> | next | next-retry) <number>",
    "split apply (<source> | next | next-retry) <number>",
    "split print (next | next-retry) [n]",
  ]

  assert.equal(await command(["--help"]), 0, f.errors.join("\n"))
  const splitHelp = f.visible.at(-1) ?? ""
  for (const form of forms) assert.ok(splitHelp.includes(form), form)
  assert.ok(splitHelp.includes("split.lineFloor"), splitHelp)
  assert.ok(splitHelp.includes("split.growthBound"), splitHelp)
  assert.ok(splitHelp.includes("plan-evidence/splits/records.json"), splitHelp)
  assert.match(splitHelp, /two calls at once.*repeat each other's work/s)
  assert.match(splitHelp, /always make fresh designs/s)
  assert.match(splitHelp, /Each\s+source numbers its own designs from 1/)
  assert.match(splitHelp, /relative to the Repo Edu root/)
  assert.ok(splitHelp.includes("plan-evidence/splits/<source>/"), splitHelp)
  for (const result of [
    "designs-saved",
    "designed",
    "made",
    "fine",
    "blocked",
    "skipped",
    "checks-failed",
  ])
    assert.match(splitHelp, new RegExp(`\\n {2}${result} +\\S`), result)
  assert.doesNotMatch(splitHelp, /Run audit-round split -h/)
  assert.doesNotMatch(splitHelp, /Commands:/)

  // Each form's own help names only its forms and takes options after its name.
  // Commander writes the built-in help and the forms text separately.
  const helpFrom = async (args: readonly string[]) => {
    const before = f.visible.length
    assert.equal(await command(args), 0, f.errors.join("\n"))
    return f.visible.slice(before).join("\n")
  }
  const formHelp = (name: string) => helpFrom([name, "--help"])

  // A bare split is a correct call that prints the same help.
  assert.equal(await helpFrom([]), await helpFrom(["--help"]))
  assert.deepEqual(f.errors, [])

  const applyHelp = await formHelp("apply")
  assert.ok(
    applyHelp.startsWith(
      "Usage: audit-round split apply [options] (<source> | next | next-retry) <number>\n\n",
    ),
    applyHelp,
  )
  assert.match(applyHelp, /-v, --verbose/)
  assert.deepEqual(
    forms.filter((form) => applyHelp.includes(form)),
    ["split apply (<source> | next | next-retry) <number>"],
  )
  assert.doesNotMatch(applyHelp, /Due files and records/)
  // A form's own help leaves the shared sections to the overview and says so.
  assert.match(applyHelp, /Run audit-round split -h for saved files/)
  const runHelp = await formHelp("run")
  assert.ok(
    runHelp.startsWith(
      "Usage: audit-round split run [options] <source>\n       audit-round split run [options] (next | next-retry) [n]\n\n",
    ),
    runHelp,
  )
  assert.deepEqual(
    forms.filter((form) => runHelp.includes(form)),
    ["split run <source>", "split run (next | next-retry) [n]"],
  )
  const printHelp = await formHelp("print")
  assert.ok(
    printHelp.startsWith(
      "Usage: audit-round split print (next | next-retry) [n]\n\n",
    ),
    printHelp,
  )
  assert.doesNotMatch(printHelp, /--verbose/)
  // Only the forms that take a selection option explain its grammar.
  const designHelp = await formHelp("design")
  assert.match(designHelp, /--models <selections>/)
  assert.match(designHelp, /Selections \(--models <selections>/)
  const pickHelp = await formHelp("pick")
  assert.match(pickHelp, /--model <selection>/)
  assert.doesNotMatch(runHelp, /Selections \(--models/)
  // Only the forms that take a source say what one is and that next stands in for it.
  const tryHelp = await formHelp("try")
  assert.deepEqual(
    forms.filter((form) => tryHelp.includes(form)),
    ["split try (<source> | next | next-retry) <number>"],
  )
  for (const help of [runHelp, designHelp, pickHelp, tryHelp, applyHelp]) {
    assert.match(help, /<source> is a path relative to the Repo Edu root/)
    assert.match(help, /word next in its place takes the biggest\s+due file/)
    assert.match(
      help,
      /word next-retry takes the biggest file that waits for a\s+retry/,
    )
  }
  assert.doesNotMatch(printHelp, /<source> is a path/)
  // The pick help says where a design's number comes from.
  assert.ok(
    pickHelp.includes("plan-evidence/splits/<source>/design-<number>.<tag>.md"),
    pickHelp,
  )

  assert.equal(
    await runCommand(["--help"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )
  const rootHelp = f.visible.at(-1) ?? ""
  for (const form of [
    "split run [options] <source>",
    "split run [options] (next | next-retry) [n]",
    "split design [options] (<source> | next | next-retry)",
    "split pick [options] (<source> | next | next-retry) <number>...",
    "split try [options] (<source> | next | next-retry) <number>",
    "split apply [options] (<source> | next | next-retry) <number>",
    "split print (next | next-retry) [n]",
  ])
    assert.ok(rootHelp.includes(form), form)
})
