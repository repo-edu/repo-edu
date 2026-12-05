import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import { check } from "proper-lockfile"
import { runAssistantPhase } from "../assistant.js"
import { installationRoot } from "../context.js"
import { splitFolder } from "../round-paths.js"
import {
  runSplit,
  type SplitDependencies,
  type SplitRequest,
} from "../split.js"
import { attemptMoveList } from "../split-attempt.js"
import type { SessionResult } from "../split-design.js"
import { readSplitRecords } from "../split-records.js"
import {
  type DesignResult,
  type PickResult,
  pickSchema,
} from "../split-result-schema.js"
import { pinned } from "./configured-runner.js"
import {
  fixture as assistantFixture,
  phaseStream,
  testContext,
} from "./helpers.js"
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

const writer = { model: "claude-opus-5", effort: "xhigh", tag: "abx" } as const
const picker = { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" } as const

async function repository(root: string): Promise<void> {
  await mkdir(root, { recursive: true })
  await execa("git", ["init", "--quiet"], { cwd: root })
  for (const [key, value] of Object.entries({
    "user.name": "Test",
    "user.email": "test@example.test",
    "commit.gpgsign": "false",
    "core.hooksPath": "/dev/null",
  }))
    await execa("git", ["config", key, value], { cwd: root })
}

/** A Repo Edu checkout holding one source file, and an empty plan checkout. */
async function splitFixture(t: TestContext) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "audit-round-split-")),
  )
  t.after(() => rm(directory, { recursive: true, force: true }))
  const context = testContext(join(directory, "repo-edu"))
  await repository(context.repoEduRoot)
  await mkdir(join(context.repoEduRoot, "packages/demo/src"), {
    recursive: true,
  })
  await writeFile(
    join(context.repoEduRoot, source),
    "export const a = 1\nexport const b = 2\n",
  )
  await commitAll(context.repoEduRoot, "add the source")
  await repository(context.planRoot)
  await commitAll(context.planRoot, "open the plan checkout")
  await mkdir(context.roundRoot, { recursive: true })
  const hash = await git(context.repoEduRoot, "hash-object", "--", source)
  return { context, hash }
}

type Selection = {
  readonly model: string
  readonly effort: string
  readonly tag: string
}

function named({ tag, model, effort }: Selection): string {
  return `${tag} (${model} ${effort})`
}

/** The lines for the designs a picker judged and did not pick. */
function unpickedLines(numbers: readonly number[]): string[] {
  return numbers.map((number) => `Not picked: ${number} ${named(writer)}`)
}

function listText(
  hash: string,
  responsibility = "Holds b.",
  repair?: {
    readonly by: Selection
    readonly picked: readonly [number: number, writer: Selection]
    readonly notPicked?: readonly number[]
  },
): string {
  const opening = [
    "# Move list",
    "",
    `Source: \`${source}\``,
    `Hash: ${hash}`,
    "Area: pkg-demo",
    "Size: 2 lines",
    "Remaining: 1 lines",
    ...(repair === undefined
      ? [`Designer: ${named(writer)}`]
      : [
          `Picker: ${named(repair.by)}`,
          `Picked: ${repair.picked[0]} ${named(repair.picked[1])}`,
          ...unpickedLines(repair.notPicked ?? []),
        ]),
  ]
  return `${opening.join("\n")}

## Moves

### 1. \`${target}\`

Responsibility: ${responsibility}
Ranges: 2
Size: 1 lines
`
}

function noSplitText(
  hash: string,
  result: "fine" | "blocked",
  by: "designer" | "picker" = "designer",
  notPicked: readonly number[] = [],
): string {
  const author = by === "designer" ? writer : picker
  const labelName = by === "designer" ? "Designer" : "Picker"
  const writers = [
    `${labelName}: ${named(author)}`,
    ...unpickedLines(notPicked),
  ]
  return `# Move list

Source: \`${source}\`
Hash: ${hash}
Area: pkg-demo
Size: 2 lines
${writers.join("\n")}

## No split

Result: ${result === "blocked" ? "blocked (lift)" : result}. The file holds one responsibility.
`
}

test("the picker must choose a design, repair its moves or supply a no-split result", () => {
  const schema = pickSchema([{ number: 1, path: source }])
  const details = {
    reason: "The file decides the choice.",
    repairs: [],
    judgements: { 1: "The design fits." },
  }
  for (const [number, replacement, valid] of [
    [1, null, true],
    [1, moveDesign(), true],
    [null, noSplitDesign("fine"), true],
    [null, noSplitDesign("blocked", "plan"), true],
    [null, { ...noSplitDesign("fine"), result: "blocked" }, false],
    [null, null, false],
    [null, moveDesign(), false],
    [1, noSplitDesign("fine"), false],
  ] as const) {
    assert.equal(
      schema.safeParse({ ...details, number, replacement }).success,
      valid,
    )
  }
})

function sessions(designs: DesignResult[], pick: PickResult = picked(1)) {
  return {
    designers: designs.map((design) => ({
      density: "normal" as const,
      run: async (): Promise<SessionResult<"design">> => ({
        status: "finished",
        sessionId: "completed-session",
        writer,
        design,
      }),
    })),
    pick: async (): Promise<SessionResult<"pick">> => ({
      status: "finished",
      sessionId: "completed-session",
      writer: picker,
      pick,
    }),
  }
}

async function fixture(t: TestContext) {
  const { context, hash } = await splitFixture(t)
  const trials: string[] = []
  /** Each reported step as its name and its outcome's word. */
  const steps: string[] = []
  const messages: string[] = []
  const gitDir = await git(
    context.repoEduRoot,
    "rev-parse",
    "--absolute-git-dir",
  )
  const locked = () =>
    check(gitDir, {
      lockfilePath: join(gitDir, "audit-round-split.lock"),
      realpath: false,
    })
  const deps: SplitDependencies = {
    attempt: async (list) => {
      assert.equal(await locked(), true)
      trials.push(list.moves[0].responsibility)
      return clean
    },
    check: async () => {
      assert.equal(await locked(), false)
      return null
    },
    keep: async () => "/evidence/call-01-run.log",
    message: async (text) => {
      messages.push(text)
    },
    step: async (name, work, outcome) => {
      const value = await work()
      steps.push(`${name}: ${outcome(value)}`)
      return value
    },
  }
  const run = async (request: SplitRequest) => {
    const result = await runSplit(context, request, deps)
    if (result.status !== "result") assert.fail(JSON.stringify(result))
    return result.result
  }
  const design = async (designs: DesignResult[]) => {
    const result = await runSplit(
      context,
      { mode: "design", source, sessions: sessions(designs) },
      deps,
    )
    if (result.status !== "designs-saved") assert.fail(JSON.stringify(result))
    return result.designs.map(({ record }) => record.number)
  }
  const pick = (numbers: number[], choice?: PickResult) =>
    run({ mode: "pick", source, numbers, sessions: sessions([], choice) })
  const designAndPick = async (designs: DesignResult[], choice?: PickResult) =>
    pick(await design(designs), choice)
  const apply = (number: number) => run({ mode: "apply", source, number })
  const folder = splitFolder(context.evidenceRoot, source)
  const designFile = (n: string, tag = writer.tag as string) =>
    join(folder, `design-${n}.${tag}.md`)
  return {
    context,
    folder,
    hash,
    deps,
    trials,
    steps,
    messages,
    design,
    pick,
    designAndPick,
    run,
    apply,
    designFile,
  }
}

test("a pick with moves names the design file, leaves the plan checkout untouched and split apply names the design in the split commit", async (t) => {
  const f = await fixture(t)
  const planHead = await git(f.context.planRoot, "rev-parse", "HEAD")
  const first = await f.designAndPick(
    [moveDesign(), noSplitDesign("fine")],
    picked(1),
  )
  assert.equal(first.result, "designed")
  assert.equal(first.message, f.designFile("01"))
  assert.equal(await git(f.context.planRoot, "rev-parse", "HEAD"), planHead)
  assert.equal(await git(f.context.planRoot, "status", "--porcelain"), "")
  await assert.rejects(readdir(join(f.context.planRoot, "splits")), {
    code: "ENOENT",
  })
  const second = await f.designAndPick([moveDesign()], picked(3))
  assert.equal(second.result, "designed")
  assert.equal(second.message, f.designFile("03"))
  // A pick tries no design and reports no step of the runner's own.
  assert.deepEqual(f.trials, [])
  assert.deepEqual(f.steps, [])
  assert.deepEqual(f.messages, [
    `Pick: 1\nPick report: ${join(f.folder, "pick-01.otx.md")}`,
    `Pick: 3\nPick report: ${join(f.folder, "pick-02.otx.md")}`,
  ])
  // Earlier saved designs stay untouched in the evidence checkout.
  assert.equal(await readFile(f.designFile("01"), "utf8"), listText(f.hash))
  assert.equal(await git(f.context.planRoot, "rev-parse", "HEAD"), planHead)
  assert.equal((await f.apply(3)).result, "made")
  // The call that carries the design out tries it once and reports each step.
  assert.deepEqual(f.trials, ["Holds b."])
  assert.deepEqual(f.steps, [
    "try 3: clean",
    "pnpm check: passed",
    "pnpm test packages/demo: passed",
    `commit: ${await git(f.context.repoEduRoot, "log", "-1", "--format=%H: %s")}`,
  ])
  assert.equal(await git(f.context.planRoot, "rev-parse", "HEAD"), planHead)
  const commitBody = await git(
    f.context.repoEduRoot,
    "log",
    "-1",
    "--format=%B",
  )
  assert.match(commitBody, /\/split abx .*\n\nclaude-opus-5 xhigh/s)
  assert.match(
    commitBody,
    /- Carries out design 3 \(`design-03\.abx\.md`\) for `packages\/demo\/src\/source\.ts`\./,
  )
  // A number with no saved design is refused.
  await assert.rejects(f.apply(9), /No matching writer record for design 9/)
})

test("a repair is saved under a new number and split run tries only that design and writes its trial's files with no plan commit", async (t) => {
  const f = await fixture(t)
  const planHead = await git(f.context.planRoot, "rev-parse", "HEAD")
  assert.equal(
    (
      await f.run({
        mode: "run",
        source,
        sessions: sessions([moveDesign("Holds a.")], picked(1, moveDesign())),
      })
    ).result,
    "made",
  )
  assert.deepEqual(f.trials, ["Holds b."])
  assert.equal(
    await readFile(f.designFile("02", "otx"), "utf8"),
    listText(f.hash, "Holds b.", { by: picker, picked: [1, writer] }),
  )
  assert.equal(await git(f.context.planRoot, "rev-parse", "HEAD"), planHead)
  assert.equal(await git(f.context.planRoot, "status", "--porcelain"), "")
  const commitBody = await git(
    f.context.repoEduRoot,
    "log",
    "-1",
    "--format=%B",
  )
  assert.match(commitBody, /\/split otx .*\n\ngpt-6\.2-astra xhigh/s)
  assert.match(
    commitBody,
    /- Carries out design 2 \(`design-02\.otx\.md`\) for `packages\/demo\/src\/source\.ts`\./,
  )
})

test("a repair takes the next design number even when newer designs were not named and split apply carries out a picker's repaired design", async (t) => {
  const f = await fixture(t)
  const planHead = await git(f.context.planRoot, "rev-parse", "HEAD")
  await f.design([moveDesign("Holds a.")])
  await f.design([moveDesign("Later design.")])
  const result = await f.pick([1], picked(1, moveDesign()))
  assert.equal(result.result, "designed")
  assert.equal(result.message, f.designFile("03", "otx"))
  assert.deepEqual(f.trials, [])
  assert.deepEqual(f.messages, [
    `Pick: 1, repaired as design 3\nPick report: ${join(f.folder, "pick-01.otx.md")}`,
  ])
  assert.equal(
    await readFile(f.designFile("02"), "utf8"),
    listText(f.hash, "Later design."),
  )
  assert.equal(
    await readFile(f.designFile("03", "otx"), "utf8"),
    listText(f.hash, "Holds b.", { by: picker, picked: [1, writer] }),
  )
  assert.match(
    await readFile(join(f.folder, "pick-01.otx.md"), "utf8"),
    /### Design 1 \(picked\)\n\n.*\n\nPick: 1, repaired as design 3\n$/s,
  )
  const secondPicker = {
    model: "gemini-4-neon",
    effort: "xhigh",
    tag: "gbx",
  } as const
  const rePicked = await f.run({
    mode: "pick",
    source,
    numbers: [2, 3],
    sessions: {
      ...sessions([]),
      pick: async () => ({
        status: "finished",
        sessionId: "completed-session",
        writer: secondPicker,
        pick: picked(3, moveDesign("Holds repaired b.")),
      }),
    },
  })
  assert.equal(rePicked.result, "designed")
  assert.equal(rePicked.message, f.designFile("04", "gbx"))
  assert.equal(
    await readFile(f.designFile("04", "gbx"), "utf8"),
    listText(f.hash, "Holds repaired b.", {
      by: secondPicker,
      picked: [3, picker],
      notPicked: [2],
    }),
  )
  // Applying a design repaired by the picker makes the split with its writer and no plan commit.
  assert.equal((await f.apply(4)).result, "made")
  assert.equal(await git(f.context.planRoot, "rev-parse", "HEAD"), planHead)
  assert.equal(await git(f.context.planRoot, "status", "--porcelain"), "")
  const commitBody = await git(
    f.context.repoEduRoot,
    "log",
    "-1",
    "--format=%B",
  )
  assert.match(commitBody, /\/split gbx .*\n\ngemini-4-neon xhigh/s)
  assert.match(
    commitBody,
    /- Carries out design 4 \(`design-04\.gbx\.md`\) for `packages\/demo\/src\/source\.ts`\./,
  )
})

test("a pick of a no-split design names it and writes no record, unanimous no-split designs need no picker and applying a designer's design makes no plan commit", async (t) => {
  const f = await fixture(t)
  const records = () => readSplitRecords(f.context.evidenceRoot)
  // The picker's choice of a no-split design ends as a pick of moves does.
  assert.deepEqual(
    await f.designAndPick([moveDesign(), noSplitDesign("fine")], picked(2)),
    { result: "designed", message: f.designFile("02") },
  )
  const head = await git(f.context.planRoot, "rev-parse", "HEAD")
  const reports = async () =>
    (await readdir(f.folder)).filter((name) => name.startsWith("pick-"))
  assert.deepEqual(await reports(), ["pick-01.otx.md"])
  assert.deepEqual(await f.designAndPick([noSplitDesign("fine")]), {
    result: "designed",
    message: f.designFile("03"),
  })
  assert.deepEqual(await reports(), ["pick-01.otx.md"])
  // Blocked designs agree only when they name the same cure.
  assert.deepEqual(
    await f.designAndPick([noSplitDesign("blocked"), noSplitDesign("blocked")]),
    { result: "designed", message: f.designFile("04") },
  )
  assert.deepEqual(await reports(), ["pick-01.otx.md"])
  assert.deepEqual(
    await f.designAndPick(
      [noSplitDesign("blocked", "lift"), noSplitDesign("blocked", "plan")],
      picked(7),
    ),
    { result: "designed", message: f.designFile("07") },
  )
  assert.deepEqual(await reports(), ["pick-01.otx.md", "pick-02.otx.md"])
  // Only the call that acts on a design records the file's result.
  assert.deepEqual(await records(), {})
  assert.equal((await f.apply(2)).result, "fine")
  assert.equal((await records())[source]?.result, "fine")
  assert.equal(await git(f.context.planRoot, "rev-parse", "HEAD"), head)
  assert.equal((await f.apply(1)).result, "made")
  assert.deepEqual(f.trials, ["Holds b."])
  assert.equal(await git(f.context.planRoot, "rev-parse", "HEAD"), head)
  assert.equal(await git(f.context.planRoot, "status", "--porcelain"), "")
  assert.match(
    await git(f.context.repoEduRoot, "log", "-1", "--format=%B"),
    /- Carries out design 1 \(`design-01\.abx\.md`\) for `packages\/demo\/src\/source\.ts`\./,
  )
})

test("a pick tries no design, so a refused list shows only when it is carried out and then ends as blocked", async (t) => {
  const f = await fixture(t)
  f.deps.attempt = async (list) => {
    f.trials.push(list.moves[0].responsibility)
    return { outcome: "refused", message: "target spans an import" }
  }
  // Nothing tried the list, so the pick names it and writes no record.
  assert.equal(
    (await f.designAndPick([moveDesign(), noSplitDesign("fine")], picked(1)))
      .result,
    "designed",
  )
  assert.deepEqual(f.trials, [])
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {})
  // Carrying it out tries it once, writes no file and records the file as blocked.
  assert.deepEqual(await f.apply(1), {
    result: "blocked",
    cure: "tool",
    message: "target spans an import",
  })
  assert.deepEqual(f.trials, ["Holds b."])
  assert.deepEqual(f.steps, ["try 1: refused"])
  assert.equal(await git(f.context.repoEduRoot, "status", "--porcelain"), "")
  assert.equal(
    (await readSplitRecords(f.context.evidenceRoot))[source]?.result,
    "blocked",
  )
  // The picker's own no-split result ends split run without a trial.
  const selection = sessions([moveDesign(), noSplitDesign("fine")])
  const res = await f.run({
    mode: "run",
    source,
    sessions: {
      ...selection,
      pick: async (_, designs) => {
        assert.deepEqual(designs, [
          { number: 3, path: f.designFile("03") },
          { number: 4, path: f.designFile("04") },
        ])
        return {
          status: "finished",
          sessionId: "completed-session",
          writer: picker,
          pick: picked(null, noSplitDesign("blocked")),
        }
      },
    },
  })
  assert.equal(res.result, "blocked")
  assert.deepEqual(f.trials, ["Holds b."])
  assert.equal(
    await readFile(f.designFile("05", "otx"), "utf8"),
    noSplitText(f.hash, "blocked", "picker", [3, 4]),
  )
  assert.match(
    await readFile(join(f.folder, "pick-02.otx.md"), "utf8"),
    /\n\nPick: none, own no-split result saved as design 5\n$/,
  )
})

test("two picks of one source at the same time take separate numbers and keep both writers' records", async (t) => {
  const f = await fixture(t)
  await f.design([moveDesign("Holds a.")])
  // Both pickers answer only once both sessions run, so both picks reach
  // their save together.
  let waiting = 0
  let release = () => {}
  const both = new Promise<void>((resolve) => {
    release = resolve
  })
  const pickBy = (by: typeof picker) =>
    f.run({
      mode: "pick",
      source,
      numbers: [1],
      sessions: {
        ...sessions([]),
        pick: async () => {
          waiting += 1
          if (waiting === 2) release()
          await both
          return {
            status: "finished",
            sessionId: "completed-session",
            writer: by,
            pick: picked(1, moveDesign()),
          }
        },
      },
    })
  const results = await Promise.all([pickBy(picker), pickBy(picker)])
  assert.deepEqual(results.map(({ message }) => message).sort(), [
    f.designFile("02", "otx"),
    f.designFile("03", "otx"),
  ])
  const names = await readdir(f.folder)
  assert.deepEqual(names.filter((name) => name.startsWith("pick-")).sort(), [
    "pick-01.otx.md",
    "pick-02.otx.md",
  ])
  // Each repaired design keeps its writer's record, so both can be applied.
  assert.equal((await f.apply(2)).result, "made")
  await execa("git", ["reset", "--quiet", "--hard", "HEAD~1"], {
    cwd: f.context.repoEduRoot,
  })
  assert.equal((await f.apply(3)).result, "made")
})

test("a pick that repairs a design while designers of the same source run keeps its own design number", async (t) => {
  const f = await fixture(t)
  await f.design([moveDesign("Holds a.")])
  // The designer answers only after the pick has saved its repaired design.
  let entered = () => {}
  const running = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release = () => {}
  const pickSaved = new Promise<void>((resolve) => {
    release = resolve
  })
  const selections = sessions([moveDesign("Later design.")])
  const { run: answer } = selections.designers[0]
  selections.designers[0].run = async () => {
    entered()
    await pickSaved
    return answer()
  }
  const designing = runSplit(
    f.context,
    { mode: "design", source, sessions: selections },
    f.deps,
  )
  await running
  const repaired = await f.pick([1], picked(1, moveDesign()))
  assert.equal(repaired.message, f.designFile("02", "otx"))
  release()
  const designed = await designing
  if (designed.status !== "designs-saved") assert.fail(JSON.stringify(designed))
  assert.deepEqual(
    designed.designs.map(({ record }) => record.number),
    [3],
  )
  assert.equal(
    await readFile(f.designFile("03"), "utf8"),
    listText(f.hash, "Later design."),
  )
  const records = JSON.parse(
    await readFile(join(f.folder, "designs.json"), "utf8"),
  )
  assert.deepEqual(
    records.map((record: { number: number }) => record.number),
    [1, 2, 3],
  )
})

test("execution protects all affected source paths, including ignored files", async (t) => {
  const f = await fixture(t)
  const designed = await f.designAndPick([moveDesign()], picked(1))
  assert.equal(designed.result, "designed")
  assert.equal(designed.message, f.designFile("01"))
  await writeFile(join(f.context.repoEduRoot, target), "local target")
  assert.equal((await f.apply(1)).result, "skipped")
  assert.equal(
    await readFile(join(f.context.repoEduRoot, target), "utf8"),
    "local target",
  )
  await writeFile(
    join(f.context.repoEduRoot, ".git/info/exclude"),
    "target.ts\n",
  )
  assert.equal((await f.apply(1)).result, "skipped")
  assert.equal(
    await readFile(join(f.context.repoEduRoot, target), "utf8"),
    "local target",
  )
})

test("a split adds the file it creates to its source's row in the package's ownership table, as one more file it protects, restores and commits", async (t) => {
  const f = await fixture(t)
  const root = f.context.repoEduRoot
  const table = "packages/demo/references/ownership.md"
  const rows = (files: string) =>
    `# Ownership\n\n| Files | Own |\n| --- | --- |\n| ${files} | The demo values |\n`
  await mkdir(join(root, "packages/demo/references"), { recursive: true })
  await writeFile(join(root, table), rows("`source.ts`"))
  await commitAll(root, "add the ownership table")
  const [number] = await f.design([moveDesign()])

  await writeFile(join(root, table), `${rows("`source.ts`")}\nA local note.\n`)
  const skipped = await f.apply(number)
  assert.equal(skipped.result, "skipped")
  assert.equal(
    skipped.message,
    `Files the split would write have uncommitted changes: ${table}.`,
  )
  await git(root, "checkout", "--", table)

  f.deps.check = async () => "failed"
  assert.equal((await f.apply(number)).result, "checks-failed")
  assert.equal(await git(root, "status", "--porcelain"), "")

  f.deps.check = async () => null
  assert.equal((await f.apply(number)).result, "made")
  assert.equal(
    await readFile(join(root, table), "utf8"),
    rows("`source.ts`, `target.ts`"),
  )
  assert.equal(await git(root, "status", "--porcelain"), "")
  assert.deepEqual(
    (await git(root, "show", "--name-only", "--format=")).split("\n").sort(),
    [table, source, target].sort(),
  )
})

test("split try reports the move tool's word under the lock and changes no file, record or commit", async (t) => {
  const f = await fixture(t)
  await f.design([moveDesign(), noSplitDesign("fine")])
  const head = await git(f.context.repoEduRoot, "rev-parse", "HEAD")
  const attempt = (number: number) =>
    runSplit(f.context, { mode: "try", source, number }, f.deps)
  // The fixture's own attempt checks that the split lock is held.
  assert.deepEqual(await attempt(1), {
    status: "tried",
    design: 1,
    outcome: "clean",
    message: null,
  })
  for (const outcome of ["refused", "changed"] as const) {
    f.deps.attempt = async () => ({ outcome, message: "The tool's reason." })
    assert.deepEqual(await attempt(1), {
      status: "tried",
      design: 1,
      outcome,
      message: "The tool's reason.",
    })
  }
  assert.deepEqual(f.steps, [
    "try 1: clean",
    "try 1: refused",
    "try 1: changed",
  ])
  // A no-split design holds no moves, so the tool is never asked.
  f.deps.attempt = async () => assert.fail("A no-split design has no trial.")
  await assert.rejects(
    attempt(2),
    /Design 2 of packages\/demo\/src\/source\.ts is a no-split design and holds no moves to try\./,
  )
  assert.equal(await git(f.context.repoEduRoot, "rev-parse", "HEAD"), head)
  assert.equal(await git(f.context.repoEduRoot, "status", "--porcelain"), "")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {})
})

test("a stop during the move trial leaves both checkouts unchanged", async (t) => {
  const f = await fixture(t)
  await f.designAndPick([moveDesign(), noSplitDesign("fine")], picked(2))
  const planHead = await git(f.context.planRoot, "rev-parse", "HEAD")
  const repoHead = await git(f.context.repoEduRoot, "rev-parse", "HEAD")
  const stop = new AbortController()
  f.deps.attempt = (list) => {
    const result = attemptMoveList(installationRoot, list, stop.signal)
    stop.abort(new Error("Interrupted"))
    return result
  }
  await assert.rejects(f.apply(1), (error) => error === stop.signal.reason)
  assert.equal(await git(f.context.planRoot, "rev-parse", "HEAD"), planHead)
  assert.equal(await git(f.context.planRoot, "status", "--porcelain"), "")
  assert.equal(await git(f.context.repoEduRoot, "rev-parse", "HEAD"), repoHead)
  assert.equal(await git(f.context.repoEduRoot, "status", "--porcelain"), "")
})

test("a reader of the previous writer record keeps its complete version during the next save", async (t) => {
  const f = await fixture(t)
  const design = noSplitDesign("fine")
  await f.design([design])
  const path = join(f.folder, "designs.json")
  const before = await readFile(path, "utf8")
  const reader = await open(path)
  try {
    await f.design([design])
    assert.equal(await reader.readFile("utf8"), before)
  } finally {
    await reader.close()
  }
  assert.equal((await f.apply(1)).result, "fine")
  assert.equal((await f.apply(2)).result, "fine")
})

test("failed checks restore the files and a stale no-split design skips without a trial", async (t) => {
  const f = await fixture(t)
  f.deps.check = async () => "failed"
  assert.equal(
    (
      await f.run({
        mode: "run",
        source,
        sessions: sessions([moveDesign(), noSplitDesign("fine")], picked(1)),
      })
    ).result,
    "checks-failed",
  )
  // The first failed command ends the checks, so the tests never start.
  assert.deepEqual(f.steps, ["try 1: clean", "pnpm check: failed"])
  assert.equal(await git(f.context.repoEduRoot, "status", "--porcelain"), "")
  await writeFile(join(f.context.repoEduRoot, source), "changed")
  assert.deepEqual(await f.pick([1, 2]), {
    result: "skipped",
    message: `${source} changed since the move list was designed.`,
  })
  assert.equal((await f.apply(2)).result, "skipped")
  assert.equal(f.trials.length, 1)
})

test("a failed designer retains the other designs and a failed pick keeps the next design number", async (t) => {
  const f = await fixture(t)
  const selections = sessions([moveDesign(), moveDesign()])
  selections.designers[0].run = async () => ({
    status: "failed",
    reason: "blocked",
    sessionId: "designer",
  })
  assert.equal(
    (
      await runSplit(
        f.context,
        { mode: "design", source, sessions: selections },
        f.deps,
      )
    ).status,
    "failed",
  )
  assert.equal(await readFile(f.designFile("02"), "utf8"), listText(f.hash))
  assert.equal(
    (
      await runSplit(
        f.context,
        {
          mode: "run",
          source,
          sessions: {
            ...sessions([moveDesign()]),
            pick: async () => ({
              status: "failed",
              reason: "blocked",
              sessionId: "picker",
            }),
          },
        },
        f.deps,
      )
    ).status,
    "failed",
  )
  assert.equal(
    (await f.designAndPick([moveDesign()], picked(4))).result,
    "designed",
  )
})

test("a designer can send prose before its structured move list and split apply tries the saved moves", async (t) => {
  const f = await fixture(t)
  const cli = await assistantFixture(t)
  const prose = "I found one independent declaration to move."
  const stream = (await phaseStream("claude", completed(moveDesign())))
    .trimEnd()
    .split("\n")
    .map((line) => {
      const event = JSON.parse(line)
      if (event.type === "assistant")
        for (const block of event.message.content)
          if (block.type === "text") block.text = prose
      return JSON.stringify(event)
    })
    .join("\n")
  await cli.configure({ stream: `${stream}\n` })
  const attempt = f.deps.attempt
  f.deps.attempt = async (list) => {
    const saved = await readFile(f.designFile("01"), "utf8")
    assert.ok(saved.startsWith("# Move list\n"))
    return attempt(list)
  }
  const result = await runSplit(
    f.context,
    {
      mode: "design",
      source,
      sessions: {
        ...sessions([], picked(1)),
        designers: [
          {
            density: "normal",
            run: async (hash) => {
              const design = await runAssistantPhase<"design">(
                {
                  ...testContext(cli.root),
                  phase: "design",
                  assistant: "claude",
                  model: pinned("claude"),
                  number: 1,
                  arguments: [source, hash, "normal"],
                  sessionId: null,
                },
                cli.output,
                cli.runtime,
              )
              return design.status === "failed" ? design : { ...design, writer }
            },
          },
        ],
      },
    },
    f.deps,
  )
  assert.ok(
    cli.feedback.some((event) => event.type === "text" && event.text === prose),
  )
  assert.equal(result.status, "designs-saved")
  assert.deepEqual(f.trials, [])
  const saved = await readFile(f.designFile("01"), "utf8")
  assert.ok(saved.startsWith("# Move list\n"))
  assert.equal(saved, listText(f.hash))
  assert.equal((await f.pick([1])).result, "designed")
  assert.deepEqual(f.trials, [])
  assert.equal((await f.apply(1)).result, "made")
  assert.deepEqual(f.trials, ["Holds b."])
})
