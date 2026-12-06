import assert from "node:assert/strict"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { splitFolder } from "../split-paths.js"
import { readSplitRecords } from "../split-records.js"
import { phaseStream } from "./helpers.js"
import {
  completed,
  linesOf,
  noSplitDesign,
  picked,
  splitNextFixture,
} from "./split-next-fixture.js"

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
    ).replace("Result: fine.", "Result: blocked (lift)."),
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
      "Result: blocked (lift).",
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
