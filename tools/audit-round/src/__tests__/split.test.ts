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
import { splitFolder, splitLabel } from "../round-paths.js"
import {
  runSplit,
  type SplitDependencies,
  type SplitRequest,
} from "../split.js"
import { type AttemptReply, attemptMoveList } from "../split-attempt.js"
import type { SessionResult } from "../split-design.js"
import { claimCallLog } from "../split-output.js"
import { readSplitRecords } from "../split-records.js"
import {
  type DesignResult,
  type PickResult,
  pickSchema,
} from "../split-result-schema.js"
import { pinned, runCommand, testSettings } from "./configured-runner.js"
import {
  fixture as assistantFixture,
  phaseStream,
  recorded,
  testContext,
} from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

const source = "packages/demo/src/source.ts"
const target = "packages/demo/src/target.ts"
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

async function commitAll(root: string, subject: string): Promise<void> {
  await execa("git", ["add", "--all"], { cwd: root })
  await execa("git", ["commit", "--quiet", "--allow-empty", "-m", subject], {
    cwd: root,
  })
}

const git = async (root: string, ...args: string[]) =>
  (await execa("git", args, { cwd: root })).stdout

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
  result: "fine" | "needs-plan",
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

Result: ${result}. The file holds one responsibility.
`
}

const clean: AttemptReply = {
  outcome: "clean",
  files: [
    { path: source, text: "export const a = 1\n", isNew: false },
    { path: target, text: "export const b = 2\n", isNew: true },
  ],
}

function moveDesign(responsibility = "Holds b.") {
  return {
    area: "pkg-demo",
    kind: "moves" as const,
    moves: [{ target, responsibility, ranges: [{ start: 2, end: 2 }] }],
  }
}

function noSplitDesign(result: "fine" | "needs-plan") {
  return {
    area: "pkg-demo",
    kind: "no-split" as const,
    result,
    reason: "The file holds one responsibility.",
  }
}

function picked(
  ...[number, replacement]:
    | [number: number, replacement?: ReturnType<typeof moveDesign>]
    | [number: null, replacement: ReturnType<typeof noSplitDesign>]
): PickResult {
  const details = {
    reason: "The choice follows the source.",
    repairs: replacement?.kind === "moves" ? ["The target holds b."] : [],
    judgements: {},
  }
  return number === null
    ? { ...details, number, replacement }
    : { ...details, number, replacement: replacement ?? null }
}

function completed(result: DesignResult | PickResult) {
  return { status: "finished", reason: null, result }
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
    { result: "designed", hash: f.hash, message: f.designFile("02") },
  )
  const head = await git(f.context.planRoot, "rev-parse", "HEAD")
  const reports = async () =>
    (await readdir(f.folder)).filter((name) => name.startsWith("pick-"))
  assert.deepEqual(await reports(), ["pick-01.otx.md"])
  assert.deepEqual(await f.designAndPick([noSplitDesign("fine")]), {
    result: "designed",
    hash: f.hash,
    message: f.designFile("03"),
  })
  assert.deepEqual(await reports(), ["pick-01.otx.md"])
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

test("a pick tries no design, so a refused list shows only when it is carried out and then needs a plan", async (t) => {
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
  // Carrying it out tries it once, writes no file and records that it needs a plan.
  assert.deepEqual(await f.apply(1), {
    result: "needs-plan",
    hash: f.hash,
    message: "target spans an import",
  })
  assert.deepEqual(f.trials, ["Holds b."])
  assert.deepEqual(f.steps, ["try 1: refused"])
  assert.equal(await git(f.context.repoEduRoot, "status", "--porcelain"), "")
  assert.equal(
    (await readSplitRecords(f.context.evidenceRoot))[source]?.result,
    "needs-plan",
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
          pick: picked(null, noSplitDesign("needs-plan")),
        }
      },
    },
  })
  assert.equal(res.result, "needs-plan")
  assert.deepEqual(f.trials, ["Holds b."])
  assert.equal(
    await readFile(f.designFile("05", "otx"), "utf8"),
    noSplitText(f.hash, "needs-plan", "picker", [3, 4]),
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
    hash: f.hash,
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
          completed(noSplitDesign("needs-plan")),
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
    `SPLIT RESULT: ${JSON.stringify({
      result: "designs-saved",
      hash,
      message: `pnpm audit-round split pick ${source} 1 2 3`,
    })}`,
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
  assert.match(f.visible.at(-1) ?? "", /"result":"designed"/)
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
  assert.match(f.visible.at(-1) ?? "", /"result":"fine"/)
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
  const hash = await git(f.repoRoot, "hash-object", "--", source)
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
  assert.equal(
    f.visible.at(-1),
    `SPLIT RESULT: ${JSON.stringify({
      result: "designed",
      hash,
      message: designPath,
    })}`,
  )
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
  assert.match(f.visible.at(-1) ?? "", /"result":"made"/)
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
  assert.match(f.visible.at(-1) ?? "", /"result":"made"/)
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
