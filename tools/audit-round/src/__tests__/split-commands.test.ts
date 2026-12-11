import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { SplitDependencies } from "../split.js"
import { claimCallLog } from "../split-output.js"
import { splitLabel } from "../split-paths.js"
import { readSplitRecords } from "../split-records.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { phaseStream, recorded } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"
import {
  clean,
  commitAll,
  completed,
  git,
  moveDesign,
  noSplitDesign,
  picked,
  source,
  target,
} from "./split-fixture.js"

test("split commands save numbered designs, retry only the picker and apply a saved design without startup", async (t) => {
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
  await mkdir(join(f.repoRoot, "packages/demo/src"), { recursive: true })
  await writeFile(join(f.repoRoot, source), "export const a = 1\n")
  await commitAll(f.repoRoot, "add source")
  const hash = await git(f.repoRoot, "hash-object", "--", source)
  const cli = testSettings.split.picker
  const config = {
    ...testSettings,
    split: {
      ...testSettings.split,
      designers: [
        { ...cli, density: "normal" as const },
        { ...cli, density: "coarse" as const },
        {
          assistant: "codex" as const,
          ...testSettings.defaults.codex,
          density: "normal" as const,
        },
      ],
      picker: cli,
    },
  }
  const design = {
    assistants: {
      claude: {
        stream: await phaseStream(
          "claude",
          completed(noSplitDesign("fine")),
          "design-claude",
        ),
      },
      codex: {
        stream: await phaseStream(
          "codex",
          completed(noSplitDesign("blocked")),
          "design-codex",
        ),
        usage: {
          path: join(f.root, "rollout-design-codex.jsonl"),
          text: await recorded("codex-rollout.jsonl"),
        },
      },
    },
  }
  const configurePick = async (result: object, sessionId: string) =>
    f.configure({
      phases: {
        ...f.phases,
        design,
        pick: { stream: await phaseStream("claude", result, sessionId) },
      },
    })
  await configurePick(
    { status: "failed", reason: "Picker stopped.", result: null },
    "failed-picker",
  )
  const command = (...args: string[]) =>
    runCommand(["split", ...args], f.runtime, {
      ...f.options,
      settings: config,
    })
  const prompts = async () =>
    (await f.prompts()).map(({ prompt }) => String(prompt))
  assert.equal(await command("design", source), 0, f.errors.join("\n"))
  assert.equal(
    f.visible.at(-1),
    `Split result: designs-saved\npnpm audit-round split pick ${source} 1 2 3`,
  )
  const designPrompts = await prompts()
  assert.equal(designPrompts.length, 3)
  assert.ok(
    designPrompts.every((prompt) => prompt.startsWith("Run the design phase")),
  )
  for (const density of ["normal", "coarse"])
    assert.ok(
      designPrompts.some((prompt) =>
        prompt.includes(
          "Phase arguments (JSON array): " +
            JSON.stringify([source, hash, density]),
        ),
      ),
    )
  const folder = join(f.evidenceRoot, "splits", source)
  const entries = await readdir(folder)
  assert.ok(entries.includes("designs.json"))
  assert.ok(entries.includes("call-01-design.log"))
  assert.equal(
    entries.some((name) => name.includes(splitLabel(source))),
    false,
  )
  const records = JSON.parse(
    await readFile(join(folder, "designs.json"), "utf8"),
  )
  assert.deepEqual(
    records.map((r: { number: number }) => r.number),
    [1, 2, 3],
  )
  const path = join(folder, `design-01.${records[0].tag}.md`)
  assert.ok(f.visible.some((line) => line.includes(path)))
  assert.deepEqual(await readdir(f.roundRoot), [])
  assert.ok(!entries.some((name) => name.startsWith("pick-")))
  assert.equal(await command("run", source), 1)
  assert.deepEqual(await readdir(f.roundRoot), [])
  const retry = f.visible.find((line) =>
    line.includes("Session: failed-picker"),
  )
  assert.equal(
    retry,
    `Split session failed: Picker stopped.\nSession: failed-picker\nRerun: pnpm audit-round split pick ${source} 4 5 6`,
  )
  const beforeRetry = (await prompts()).length
  await configurePick(
    completed({
      ...picked(4),
      judgements: { 4: "Keep it whole.", 5: "Agrees.", 6: "Needs a plan." },
    }),
    "retry-picker",
  )
  assert.equal(
    await command("pick", source, "4", "5", "6"),
    0,
    f.errors.join("\n"),
  )
  assert.deepEqual(await readdir(f.roundRoot), [])
  const retryPrompts = (await prompts()).slice(beforeRetry)
  assert.equal(retryPrompts.length, 1)
  assert.ok(retryPrompts[0].startsWith("Run the pick phase"))
  for (const number of ["04", "05", "06"])
    assert.ok(retryPrompts[0].includes(join(folder, `design-${number}.`)))
  // The pick of a no-split design names it for split apply and records nothing.
  const reports = async () =>
    (await readdir(folder)).filter((name) => name.startsWith("pick-")).sort()
  const [firstReport] = await reports()
  assert.ok(firstReport.startsWith("pick-01."))
  // It prints its choice and paths in place of the report and the design.
  assert.match(f.visible.at(-1) ?? "", /^Split result: designed\n/)
  assert.match(
    f.visible.at(-2) ?? "",
    /^Split time \d\d:\d\d, run time \d\d:\d\d\.$/,
  )
  assert.equal(
    f.visible.at(-3),
    `Apply: pnpm audit-round split apply ${source} 4`,
  )
  assert.equal(
    f.visible.at(-4),
    `Design: ${join(folder, `design-04.${records[0].tag}.md`)}`,
  )
  assert.equal(
    f.visible.at(-5),
    `Pick: 4\nPick report: ${join(folder, firstReport)}`,
  )
  assert.equal(
    f.visible.some((line) => line.includes("Keep it whole.")),
    false,
  )
  assert.deepEqual(await readSplitRecords(f.evidenceRoot), {})
  const firstText = await readFile(join(folder, firstReport), "utf8")
  assert.match(firstText, /^### Design 4 \(picked\)\n\nKeep it whole\./)
  assert.match(firstText, /### Design 6\n\nNeeds a plan\./)
  assert.match(firstText, /\n\nPick: 4\n$/)

  await configurePick(
    completed({
      ...picked(1),
      judgements: { 1: "Keep it whole.", 6: "Needs a plan." },
    }),
    "mixed-picker",
  )
  for (const reportNumber of ["02", "03"]) {
    const beforePick = (await prompts()).length
    assert.equal(
      await command("pick", source, "06", "01"),
      0,
      f.errors.join("\n"),
    )
    const [prompt, ...otherPrompts] = (await prompts()).slice(beforePick)
    assert.deepEqual(otherPrompts, [])
    const candidates = Array.from(
      prompt.matchAll(
        new RegExp(
          `${source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/design-(\\d+)\\.`,
          "g",
        ),
      ),
      (match) => match[1],
    )
    assert.deepEqual(candidates, ["01", "06"])
    const name = (await reports()).at(-1)
    assert.ok(name?.startsWith(`pick-${reportNumber}.`))
  }
  assert.deepEqual(
    (await reports()).map((name) => name.slice("pick-".length).split(".")[0]),
    ["01", "02", "03"],
  )
  assert.equal(await readFile(join(folder, firstReport), "utf8"), firstText)
  const calls = await f.calls()
  const lookups = f.releaseLookup.mock.callCount()
  assert.equal(
    await runCommand(["split", "apply", source, "01"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )
  assert.deepEqual(await f.calls(), calls)
  assert.equal(f.releaseLookup.mock.callCount(), lookups)
  assert.match(f.visible.at(-1) ?? "", /^Split result: fine\n/)
  assert.deepEqual(await readdir(f.roundRoot), [])
  assert.equal(
    f.visible.some((line) => line.startsWith("Moved ")),
    false,
  )
  // Every call kept its own log, the failed run included, numbered in call
  // order across the forms.
  assert.deepEqual(
    (await readdir(folder)).filter((name) => name.endsWith(".log")).sort(),
    [
      "call-01-design.log",
      "call-02-run.log",
      "call-03-pick.log",
      "call-04-pick.log",
      "call-05-pick.log",
      "call-06-apply.log",
    ],
  )
})

test("two calls of one form that start together each claim their own log and a later call takes the next number", async (t) => {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), "audit-round-call-log-")),
  )
  t.after(() => rm(folder, { recursive: true, force: true }))
  const together = await Promise.all([
    claimCallLog(folder, "pick"),
    claimCallLog(folder, "pick"),
  ])
  assert.deepEqual(together.sort(), [
    join(folder, "call-01-pick.log"),
    join(folder, "call-02-pick.log"),
  ])
  assert.equal(
    await claimCallLog(folder, "apply"),
    join(folder, "call-03-apply.log"),
  )
})

test("split run, split pick and split apply use the renamed forms and refuse unknown forms or a move list passed to split run", async (t) => {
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
  await mkdir(join(f.repoRoot, "packages/demo/src"), { recursive: true })
  await writeFile(
    join(f.repoRoot, source),
    "export const a = 1\nexport const b = 2\n",
  )
  await commitAll(f.repoRoot, "add source")
  const cli = testSettings.split.picker
  const config = {
    ...testSettings,
    split: {
      ...testSettings.split,
      designers: [{ ...cli, density: "normal" as const }],
      picker: cli,
    },
  }
  const configureMoves = async (
    designMoves: ReturnType<typeof moveDesign>,
    designSession: string,
    pickSession: string,
  ) =>
    f.configure({
      phases: {
        ...f.phases,
        design: {
          stream: await phaseStream(
            "claude",
            completed(designMoves),
            designSession,
          ),
        },
        pick: {
          stream: await phaseStream(
            "claude",
            completed({
              ...picked(1),
              judgements: { 1: "The moves separate the declaration." },
            }),
            pickSession,
          ),
        },
      },
    })
  await configureMoves(moveDesign(), "design-moves", "pick-moves")
  const command = (
    args: readonly string[],
    split?: Partial<Pick<SplitDependencies, "attempt" | "check">>,
  ) =>
    runCommand(["split", ...args], f.runtime, {
      ...f.options,
      settings: config,
      split,
    })

  // Bare source paths and unknown first words are refused and start no session.
  for (const args of [[source], ["unknown"], ["unknown", source]]) {
    assert.equal(await command(args), 2)
    assert.equal(f.errors.at(-1), `error: unknown command '${args[0]}'`)
  }
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  assert.equal(f.releaseLookup.mock.callCount(), 0)

  // A pick with moves names the design file, prints the split apply command and leaves the plan checkout untouched.
  const planHead = await git(f.planRoot, "rev-parse", "HEAD")
  const planStatus = await git(f.planRoot, "status", "--porcelain")
  assert.equal(await command(["design", source]), 0, f.errors.join("\n"))
  assert.equal(
    await command(["pick", source, "1"], {
      attempt: async () => assert.fail("A pick tries no design."),
    }),
    0,
    f.errors.join("\n"),
  )
  const sourceFolder = join(f.evidenceRoot, "splits", source)
  const designName = (await readdir(sourceFolder)).find((name) =>
    name.startsWith("design-01."),
  ) as string
  const designPath = join(sourceFolder, designName)
  assert.equal(
    f.visible.at(-3),
    `Apply: pnpm audit-round split apply ${source} 1`,
  )
  assert.equal(f.visible.at(-4), `Design: ${designPath}`)
  assert.equal(f.visible.at(-1), `Split result: designed\n${designPath}`)
  assert.equal(await git(f.planRoot, "rev-parse", "HEAD"), planHead)
  assert.equal(await git(f.planRoot, "status", "--porcelain"), planStatus)
  await assert.rejects(readdir(join(f.planRoot, "splits")), { code: "ENOENT" })

  // Passing a move list to split run is refused by the source check without starting sessions.
  const callsBeforeRefusal = (await f.calls()).length
  const lookupsBeforeRefusal = f.releaseLookup.mock.callCount()
  const planList = join(f.planRoot, "splits/packages/demo/src/source.01.mv.md")
  for (const listPath of [
    designPath,
    planList,
    "../plan/splits/packages/demo/src/source.01.mv.md",
    "splits/packages/demo/src/source.01.mv.md",
  ]) {
    assert.equal(await command(["run", listPath]), 2)
    assert.match(
      f.errors.at(-1) ?? "",
      /relative to the Repo Edu root|outside the workspace packages/,
    )
  }
  assert.equal((await f.calls()).length, callsBeforeRefusal)
  assert.equal(f.releaseLookup.mock.callCount(), lookupsBeforeRefusal)

  // split apply refuses a design path in place of the source and a number with no
  // saved design, without starting any assistant.
  assert.equal(await command(["apply", designPath, "1"]), 2)
  assert.match(f.errors.at(-1) ?? "", /relative to the Repo Edu root/)
  assert.equal(await command(["apply", source, "9"]), 1)
  assert.match(f.errors.at(-1) ?? "", /No matching writer record for design 9/)
  assert.equal((await f.calls()).length, callsBeforeRefusal)
  assert.equal(f.releaseLookup.mock.callCount(), lookupsBeforeRefusal)

  // split try prints the move tool's word and reason, starts no assistant and
  // writes no file, record or result line.
  assert.equal(
    await command(["try", source, "1"], {
      attempt: async () => ({ outcome: "refused", message: "Entry 1 fails." }),
      check: async () => assert.fail("A try runs no check."),
    }),
    0,
    f.errors.join("\n"),
  )
  const tried = f.visible.slice(-4)
  assert.equal(tried[0], "[try 1] starting")
  assert.match(tried[1] ?? "", /^\[try 1\] \d\d:\d\d {2}refused$/)
  assert.match(tried[2] ?? "", /^Split time \d\d:\d\d, run time \d\d:\d\d\.$/)
  assert.equal(tried[3], "Try 1: refused\nEntry 1 fails.")
  assert.equal(
    await command(["try", source, "1"], { attempt: async () => clean }),
    0,
    f.errors.join("\n"),
  )
  assert.equal(f.visible.at(-1), "Try 1: clean")
  assert.equal((await f.calls()).length, callsBeforeRefusal)
  assert.equal(f.releaseLookup.mock.callCount(), lookupsBeforeRefusal)
  assert.equal(
    await readFile(join(f.repoRoot, source), "utf8"),
    "export const a = 1\nexport const b = 2\n",
  )
  await assert.rejects(readFile(join(f.repoRoot, target)), { code: "ENOENT" })
  assert.deepEqual(await readSplitRecords(f.evidenceRoot), {})

  // split apply carries out the saved design without starting any assistant or committing in the plan repo.
  assert.equal(
    await command(["apply", source, "1"], {
      attempt: async () => clean,
      check: async () => null,
    }),
    0,
    f.errors.join("\n"),
  )
  // The call prints each step of its own work with its time and its total time.
  const applied = f.visible.slice(-10)
  for (const [index, line] of [
    /^\[try 1\] starting$/,
    /^\[try 1\] \d\d:\d\d {2}clean$/,
    /^\[pnpm check\] starting$/,
    /^\[pnpm check\] \d\d:\d\d {2}passed$/,
    /^\[pnpm test packages\/demo\] starting$/,
    /^\[pnpm test packages\/demo\] \d\d:\d\d {2}passed$/,
  ].entries())
    assert.match(applied[index] ?? "", line)
  assert.equal((await f.calls()).length, callsBeforeRefusal)
  assert.equal(f.releaseLookup.mock.callCount(), lookupsBeforeRefusal)
  assert.equal(await git(f.planRoot, "rev-parse", "HEAD"), planHead)
  assert.match(f.visible.at(-1) ?? "", /^Split result: made\n/)
  assert.equal(
    await readFile(join(f.repoRoot, source), "utf8"),
    "export const a = 1\n",
  )
  assert.equal(
    await readFile(join(f.repoRoot, target), "utf8"),
    "export const b = 2\n",
  )
  assert.match(
    await git(f.repoRoot, "log", "-1", "--format=%s"),
    /\/split \w+ refactor\(pkg-demo\): split source\.ts into target\.ts/,
  )
  assert.match(
    await git(f.repoRoot, "log", "-1", "--format=%B"),
    new RegExp(
      `- Carries out design 1 \\(\`${designName.replaceAll(".", "\\.")}\`\\) for \`packages/demo/src/source\\.ts\`\\.`,
    ),
  )

  // split run designs, picks and carries out a source file in one call with no plan commit.
  const second = "packages/demo/src/second.ts"
  const secondTarget = "packages/demo/src/second-target.ts"
  await writeFile(
    join(f.repoRoot, second),
    "export const c = 1\nexport const d = 2\n",
  )
  await commitAll(f.repoRoot, "add second source")
  await configureMoves(
    {
      area: "pkg-demo",
      kind: "moves",
      moves: [
        {
          target: secondTarget,
          responsibility: "Holds d.",
          ranges: [{ start: 2, end: 2 }],
        },
      ],
    },
    "design-second",
    "pick-second",
  )
  const promptsBeforeRun = (await f.prompts()).length
  assert.equal(
    await command(["run", second], {
      attempt: async () => ({
        outcome: "clean",
        files: [
          { path: second, text: "export const c = 1\n", isNew: false },
          { path: secondTarget, text: "export const d = 2\n", isNew: true },
        ],
      }),
      check: async () => null,
    }),
    0,
    f.errors.join("\n"),
  )
  const runPrompts = (await f.prompts())
    .slice(promptsBeforeRun)
    .map(({ prompt }) => String(prompt))
  assert.equal(runPrompts.length, 2)
  assert.ok(runPrompts[0].startsWith("Run the design phase"))
  assert.ok(runPrompts[1].startsWith("Run the pick phase"))
  assert.match(f.visible.at(-1) ?? "", /^Split result: made\n/)
  assert.equal(
    await readFile(join(f.repoRoot, second), "utf8"),
    "export const c = 1\n",
  )
  assert.equal(
    await readFile(join(f.repoRoot, secondTarget), "utf8"),
    "export const d = 2\n",
  )
  assert.equal(await git(f.planRoot, "rev-parse", "HEAD"), planHead)
  assert.equal(await git(f.planRoot, "status", "--porcelain"), planStatus)
  await assert.rejects(readdir(join(f.planRoot, "splits")), { code: "ENOENT" })
  assert.match(
    await git(f.repoRoot, "log", "-1", "--format=%s"),
    /\/split \w+ refactor\(pkg-demo\): split second\.ts into second-target\.ts/,
  )
  assert.match(
    await git(f.repoRoot, "log", "-1", "--format=%B"),
    /- Carries out design 1 \(`design-01\.\w+\.md`\) for `packages\/demo\/src\/second\.ts`\./,
  )
})

test("split designs use the source path folder with short names, separate same-named files and refuse a mismatched folder on apply", async (t) => {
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
  const firstSource = "packages/demo/src/shared.ts"
  const secondSource = "packages/other/src/shared.ts"
  for (const file of [firstSource, secondSource]) {
    await mkdir(join(f.repoRoot, file, ".."), { recursive: true })
    await writeFile(join(f.repoRoot, file), "export const value = 1\n")
  }
  await commitAll(f.repoRoot, "add two same-named sources")
  const cli = testSettings.split.picker
  const config = {
    ...testSettings,
    split: {
      ...testSettings.split,
      designers: [{ ...cli, density: "normal" as const }],
      picker: cli,
    },
  }
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        stream: await phaseStream(
          "claude",
          completed(noSplitDesign("fine")),
          "design-shared",
        ),
      },
    },
  })
  const command = (...args: string[]) =>
    runCommand(["split", ...args], f.runtime, {
      ...f.options,
      settings: config,
    })

  assert.equal(await command("design", firstSource), 0, f.errors.join("\n"))
  assert.equal(await command("design", secondSource), 0, f.errors.join("\n"))

  const firstFolder = join(f.evidenceRoot, "splits", firstSource)
  const secondFolder = join(f.evidenceRoot, "splits", secondSource)
  assert.notEqual(firstFolder, secondFolder)

  for (const [file, folder] of [
    [firstSource, firstFolder],
    [secondSource, secondFolder],
  ] as const) {
    const names = (await readdir(folder)).sort()
    const designFile = names.find((name) => name.startsWith("design-01."))
    assert.ok(designFile, names.join(", "))
    assert.deepEqual(names, ["call-01-design.log", designFile, "designs.json"])
    assert.equal(
      names.some((name) => name.includes(splitLabel(file))),
      false,
    )
    assert.match(
      await readFile(join(folder, designFile), "utf8"),
      new RegExp(`Source: \`${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\``),
    )
  }

  // split apply refuses a design file whose folder names another source than the design does.
  const designName = (await readdir(firstFolder)).find((name) =>
    name.startsWith("design-01."),
  ) as string
  await writeFile(
    join(secondFolder, designName),
    await readFile(join(firstFolder, designName), "utf8"),
  )
  const callsBeforeApply = (await f.calls()).length
  assert.equal(await command("apply", secondSource, "1"), 1)
  assert.match(f.errors.at(-1) ?? "", /folder and source disagree/)
  assert.equal((await f.calls()).length, callsBeforeApply)
})

test("split design, failed-picker split run and split pick preserve --plain in Pick, Rerun and Apply commands", async (t) => {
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
  await mkdir(join(f.repoRoot, "packages/demo/src"), { recursive: true })
  await writeFile(join(f.repoRoot, source), "export const a = 1\n")
  await commitAll(f.repoRoot, "add source")
  const cli = testSettings.split.picker
  const config = {
    ...testSettings,
    split: {
      ...testSettings.split,
      designers: [
        { ...cli, density: "normal" as const },
        {
          assistant: "codex" as const,
          ...testSettings.defaults.codex,
          density: "coarse" as const,
        },
      ],
      picker: cli,
    },
  }
  const design = {
    assistants: {
      claude: {
        stream: await phaseStream(
          "claude",
          completed(noSplitDesign("fine")),
          "design-plain-claude",
        ),
      },
      codex: {
        stream: await phaseStream(
          "codex",
          completed(noSplitDesign("blocked")),
          "design-plain-codex",
        ),
        usage: {
          path: join(f.root, "rollout-design-plain-codex.jsonl"),
          text: await recorded("codex-rollout.jsonl"),
        },
      },
    },
  }
  const configurePick = async (result: object, sessionId: string) =>
    f.configure({
      phases: {
        ...f.phases,
        design,
        pick: { stream: await phaseStream("claude", result, sessionId) },
      },
    })
  const command = (...args: string[]) =>
    runCommand(["split", ...args], f.runtime, {
      ...f.options,
      settings: config,
    })

  // split design --plain keeps --plain in Pick: and Split result.
  await configurePick(
    { status: "failed", reason: "Picker stopped.", result: null },
    "failed-plain-picker",
  )
  assert.equal(
    await command("design", source, "--plain"),
    0,
    f.errors.join("\n"),
  )
  assert.ok(
    f.visible.some((line) =>
      line.includes(`Pick: pnpm audit-round split pick ${source} 1 2 --plain`),
    ),
  )
  assert.equal(
    f.visible.at(-1),
    `Split result: designs-saved\npnpm audit-round split pick ${source} 1 2 --plain`,
  )

  // Failed picker in split run -v --plain preserves both --verbose and --plain in Rerun:.
  assert.equal(await command("run", source, "-v", "--plain"), 1)
  assert.equal(
    f.visible.find((line) => line.includes("Session: failed-plain-picker")),
    `Split session failed: Picker stopped.\nSession: failed-plain-picker\nRerun: pnpm audit-round split pick ${source} 3 4 --verbose --plain`,
  )

  // split pick -v --plain keeps --plain on Apply: and omits --verbose.
  await configurePick(
    completed({
      ...picked(3),
      judgements: { 3: "Keep it whole.", 4: "Agrees." },
    }),
    "retry-plain-picker",
  )
  assert.equal(
    await command("pick", source, "3", "4", "-v", "--plain"),
    0,
    f.errors.join("\n"),
  )
  assert.equal(
    f.visible.at(-3),
    `Apply: pnpm audit-round split apply ${source} 3 --plain`,
  )
})
