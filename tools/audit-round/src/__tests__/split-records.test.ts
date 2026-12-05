import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import { splitRecordsPath } from "../round-paths.js"
import {
  runSplit,
  type SplitDependencies,
  type SplitRequest,
} from "../split.js"
import type { AttemptReply } from "../split-attempt.js"
import type { SessionResult } from "../split-design.js"
import { withSplitLock } from "../split-lock.js"
import { readSplitRecords, writeSplitRecords } from "../split-records.js"
import type { Cure } from "../split-result.js"
import type { DesignResult, PickResult } from "../split-result-schema.js"
import { countLines } from "../split-source.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { evidencePending, phaseStream, testContext } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

const source = "packages/demo/src/source.ts"
const target = "packages/demo/src/target.ts"
const writer = { model: "claude-opus-5", effort: "xhigh", tag: "abx" } as const
const picker = { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" } as const
const keptPath = "/evidence/call-01-run.log"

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

function moveDesign(
  moves: {
    target: string
    responsibility: string
    ranges: { start: number; end: number }[]
  }[] = [
    { target, responsibility: "Holds b.", ranges: [{ start: 2, end: 2 }] },
  ],
) {
  return {
    area: "pkg-demo",
    kind: "moves" as const,
    moves,
  }
}

function noSplitDesign(
  result: "fine" | "blocked",
  reason = "The file holds one responsibility.",
  cure: Cure = "lift",
) {
  const stays = { area: "pkg-demo", kind: "no-split" as const, reason }
  return result === "fine"
    ? { ...stays, result: "fine" as const }
    : { ...stays, result: "blocked" as const, cure }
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

const cleanTwo: AttemptReply = {
  outcome: "clean",
  files: [
    { path: source, text: "export const a = 1\n", isNew: false },
    { path: target, text: "export const b = 2\n", isNew: true },
  ],
}

async function fixture(
  t: TestContext,
  initialFiles: Record<string, string> = {
    [source]: "export const a = 1\nexport const b = 2\nexport const c = 3\n",
  },
) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "audit-round-split-records-")),
  )
  t.after(() => rm(directory, { recursive: true, force: true }))
  const context = testContext(join(directory, "repo-edu"))
  await repository(context.repoEduRoot)
  for (const [path, text] of Object.entries(initialFiles)) {
    const full = join(context.repoEduRoot, path)
    await mkdir(join(full, ".."), { recursive: true })
    await writeFile(full, text)
  }
  await commitAll(context.repoEduRoot, "add initial sources")
  await repository(context.planRoot)
  await commitAll(context.planRoot, "open the plan checkout")
  await mkdir(context.roundRoot, { recursive: true })
  /** The name of each step a call reported. */
  const steps: string[] = []
  /** Each failed command's output, kept in place of a call's log. */
  const kept: string[] = []
  const deps: SplitDependencies = {
    attempt: async () => cleanTwo,
    check: async () => null,
    keep: async (text) => {
      kept.push(text)
      return keptPath
    },
    message: async () => {},
    step: async (name, work) => {
      steps.push(name)
      return work()
    },
  }
  const run = async (request: SplitRequest) => {
    const outcome = await runSplit(context, request, deps)
    if (outcome.status !== "result") assert.fail(JSON.stringify(outcome))
    return outcome.result
  }
  const design = async (file: string, designs: DesignResult[]) => {
    const outcome = await runSplit(
      context,
      { mode: "design", source: file, sessions: sessions(designs) },
      deps,
    )
    if (outcome.status !== "designs-saved") assert.fail(JSON.stringify(outcome))
    return outcome.designs.map(({ record }) => record.number)
  }
  const recordsFile = splitRecordsPath(context.evidenceRoot)
  return { context, deps, steps, kept, run, design, recordsFile }
}

test("countLines matches snapshot line counting and split records sort keys and replace atomically", async (t) => {
  assert.equal(countLines(""), 0)
  assert.equal(countLines("one"), 1)
  assert.equal(countLines("one\n"), 1)
  assert.equal(countLines("one\ntwo"), 2)
  assert.equal(countLines("one\ntwo\n"), 2)
  assert.equal(countLines("one\n\nthree\n"), 3)
  assert.equal(countLines("one\r\ntwo\r\n"), 2)

  const f = await fixture(t)
  assert.equal(
    f.recordsFile,
    join(f.context.evidenceRoot, "splits", "records.json"),
  )
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {})

  await writeSplitRecords(f.context.evidenceRoot, {
    "packages/demo/src/z.ts": {
      result: "fine",
      lines: 600,
      message: "Cohesive module.",
    },
  })
  const before = await readFile(f.recordsFile, "utf8")
  const reader = await open(f.recordsFile)
  try {
    await writeSplitRecords(f.context.evidenceRoot, {
      "packages/demo/src/a.ts": {
        result: "blocked",
        cure: "plan",
        lines: 700,
        message: "Needs a refactor plan.",
      },
    })
    assert.equal(await reader.readFile("utf8"), before)
  } finally {
    await reader.close()
  }

  const raw = await readFile(f.recordsFile, "utf8")
  assert.deepEqual(Object.keys(JSON.parse(raw)), [
    "packages/demo/src/a.ts",
    "packages/demo/src/z.ts",
  ])
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    "packages/demo/src/a.ts": {
      result: "blocked",
      cure: "plan",
      lines: 700,
      message: "Needs a refactor plan.",
    },
    "packages/demo/src/z.ts": {
      result: "fine",
      lines: 600,
      message: "Cohesive module.",
    },
  })

  for (const invalid of [
    { [source]: { result: "skipped", lines: 3, message: "Skipped." } },
    { [source]: { result: "fine", lines: -1, message: "Negative." } },
    { [source]: { result: "fine", lines: 1.5, message: "Fractional." } },
    { [source]: { result: "fine", lines: 3, message: "   " } },
    { [source]: { result: "fine", lines: 3, message: "Ok.", extra: true } },
  ]) {
    await assert.rejects(
      writeSplitRecords(
        f.context.evidenceRoot,
        invalid as unknown as Record<string, never>,
      ),
    )
  }
})

test("each of the four recorded results writes its record and checks-failed names the failed command and where its output is kept", async (t) => {
  const f = await fixture(t)

  const fine = await f.run({
    mode: "run",
    source,
    sessions: sessions([noSplitDesign("fine", "One responsibility.")]),
  })
  assert.equal(fine.result, "fine")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [source]: {
      result: "fine",
      lines: 3,
      message: "One responsibility.",
    },
  })

  const blocked = await f.run({
    mode: "run",
    source,
    sessions: sessions([noSplitDesign("blocked", "Seam crosses a helper.")]),
  })
  assert.equal(blocked.result, "blocked")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [source]: {
      result: "blocked",
      cure: "lift",
      lines: 3,
      message: "Seam crosses a helper.",
    },
  })

  f.deps.check = async (args) =>
    args[0] === "test"
      ? "FAIL packages/demo/src/source.test.ts\nAssertionError: boom"
      : null
  const failedChecks = await f.run({
    mode: "run",
    source,
    sessions: sessions([moveDesign()], picked(3)),
  })
  assert.equal(failedChecks.result, "checks-failed")
  assert.equal(
    failedChecks.message,
    `pnpm test packages/demo failed. Output: ${keptPath}`,
  )
  assert.deepEqual(f.kept, [
    "FAIL packages/demo/src/source.test.ts\nAssertionError: boom",
  ])
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [source]: {
      result: "checks-failed",
      lines: 3,
      message: failedChecks.message,
    },
  })

  f.deps.check = async () => null
  const made = await f.run({
    mode: "run",
    source,
    sessions: sessions([moveDesign()], picked(4)),
  })
  assert.equal(made.result, "made")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [source]: {
      result: "made",
      lines: 1,
      message: made.message,
    },
    [target]: {
      result: "made",
      lines: 1,
      message: made.message,
    },
  })
})

test("designs-saved, designed, skipped and failed sessions write no record", async (t) => {
  const f = await fixture(t)

  await f.design(source, [moveDesign()])
  await assert.rejects(readFile(f.recordsFile), { code: "ENOENT" })

  const designed = await f.run({
    mode: "pick",
    source,
    numbers: [1],
    sessions: sessions([], picked(1)),
  })
  assert.equal(designed.result, "designed")
  await assert.rejects(readFile(f.recordsFile), { code: "ENOENT" })

  // A failed designer session writes no record.
  const failingDesigner = sessions([moveDesign()])
  failingDesigner.designers[0].run = async () => ({
    status: "failed",
    reason: "designer failed",
    sessionId: "designer-session",
  })
  assert.equal(
    (
      await runSplit(
        f.context,
        { mode: "run", source, sessions: failingDesigner },
        f.deps,
      )
    ).status,
    "failed",
  )
  await assert.rejects(readFile(f.recordsFile), { code: "ENOENT" })

  // A failed picker session writes no record.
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
              reason: "picker failed",
              sessionId: "picker-session",
            }),
          },
        },
        f.deps,
      )
    ).status,
    "failed",
  )
  await assert.rejects(readFile(f.recordsFile), { code: "ENOENT" })

  // A skipped split (dirty target and stale hash) writes no record.
  await writeFile(join(f.context.repoEduRoot, target), "local target\n")
  const dirtySkip = await f.run({
    mode: "apply",
    source,
    number: 1,
  })
  assert.equal(dirtySkip.result, "skipped")
  await assert.rejects(readFile(f.recordsFile), { code: "ENOENT" })
  await rm(join(f.context.repoEduRoot, target))

  await writeFile(
    join(f.context.repoEduRoot, source),
    "export const changed = 1\n",
  )
  const staleSkip = await f.run({
    mode: "apply",
    source,
    number: 1,
  })
  assert.equal(staleSkip.result, "skipped")
  await assert.rejects(readFile(f.recordsFile), { code: "ENOENT" })

  // Once a record exists, none of those four outcomes alters it.
  await commitAll(f.context.repoEduRoot, "update source")
  await f.run({
    mode: "run",
    source,
    sessions: sessions([noSplitDesign("fine", "Stable record.")]),
  })
  const expected = await readSplitRecords(f.context.evidenceRoot)
  await f.design(source, [moveDesign()])
  const secondPick = await f.run({
    mode: "pick",
    source,
    numbers: [4],
    sessions: sessions([], picked(4)),
  })
  assert.equal(secondPick.result, "designed")
  await writeFile(join(f.context.repoEduRoot, target), "local target\n")
  const secondSkip = await f.run({
    mode: "apply",
    source,
    number: 4,
  })
  assert.equal(secondSkip.result, "skipped")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), expected)
})

test("made records post-check disk line counts for source and targets and omits repointed files", async (t) => {
  const targetA = "packages/demo/src/target-a.ts"
  const targetB = "packages/demo/src/target-b.ts"
  const consumer = "packages/demo/src/consumer.ts"
  const f = await fixture(t, {
    [source]:
      "export const a = 1\nexport const b = 2\nexport const c = 3\nexport const d = 4\n",
    [consumer]: 'import { b } from "./source.js"\nexport const useB = b\n',
  })

  f.deps.attempt = async () => ({
    outcome: "clean",
    files: [
      { path: source, text: "export const a = 1\n", isNew: false },
      { path: targetA, text: "export const b = 2\n", isNew: true },
      {
        path: targetB,
        text: "export const c = 3\nexport const d = 4\n",
        isNew: true,
      },
      {
        path: consumer,
        text: 'import { b } from "./target-a.js"\nexport const useB = b\n',
        isNew: false,
      },
    ],
  })
  f.deps.check = async () => {
    // Simulate Biome wrapping collapsed statements on disk after written.files was captured.
    await writeFile(
      join(f.context.repoEduRoot, source),
      "export const a =\n  1\n",
    )
    await writeFile(
      join(f.context.repoEduRoot, targetA),
      "export const b =\n  (\n    1 +\n    1\n  )\n",
    )
    return null
  }

  const made = await f.run({
    mode: "run",
    source,
    sessions: sessions(
      [
        moveDesign([
          {
            target: targetA,
            responsibility: "Holds b.",
            ranges: [{ start: 2, end: 2 }],
          },
          {
            target: targetB,
            responsibility: "Holds c and d.",
            ranges: [{ start: 3, end: 4 }],
          },
        ]),
      ],
      picked(1),
    ),
  })
  assert.equal(made.result, "made")
  const records = await readSplitRecords(f.context.evidenceRoot)
  assert.deepEqual(records, {
    [source]: { result: "made", lines: 2, message: made.message },
    [targetA]: { result: "made", lines: 5, message: made.message },
    [targetB]: { result: "made", lines: 2, message: made.message },
  })
  assert.equal(consumer in records, false)
  assert.equal(
    await git(f.context.repoEduRoot, "show", `HEAD:${targetA}`),
    "export const b =\n  (\n    1 +\n    1\n  )",
  )
})

test("a later result replaces its record, preserves peer sources sorted by path and waits for the split lock", async (t) => {
  const alpha = "packages/demo/src/alpha.ts"
  const zeta = "packages/demo/src/zeta.ts"
  const f = await fixture(t, {
    [alpha]: "export const alpha = 1\n",
    [zeta]: "export const z1 = 1\nexport const z2 = 2\n",
  })

  await f.run({
    mode: "run",
    source: zeta,
    sessions: sessions([noSplitDesign("fine", "Zeta stays whole.")]),
  })
  await f.run({
    mode: "run",
    source: alpha,
    sessions: sessions([
      noSplitDesign("blocked", "Alpha needs a plan.", "plan"),
    ]),
  })

  const beforeReplace = await readFile(f.recordsFile, "utf8")
  assert.deepEqual(Object.keys(JSON.parse(beforeReplace)), [alpha, zeta])

  // Grow zeta and record a new result while verifying the write respects the split lock.
  await writeFile(
    join(f.context.repoEduRoot, zeta),
    "export const z1 = 1\nexport const z2 = 2\nexport const z3 = 3\nexport const z4 = 4\n",
  )
  await commitAll(f.context.repoEduRoot, "grow zeta")

  let releaseLock!: () => void
  let lockHeld!: () => void
  const held = new Promise<void>((resolve) => {
    lockHeld = resolve
  })
  const waiter = withSplitLock(f.context.repoEduRoot, async () => {
    lockHeld()
    await new Promise<void>((resolve) => {
      releaseLock = resolve
    })
  })
  await held
  // No call has waited for the lock so far, so none reported a wait.
  assert.equal(f.steps.includes("lock wait"), false)

  const pending = f.run({
    mode: "run",
    source: zeta,
    sessions: sessions([noSplitDesign("blocked", "Zeta grew past a seam.")]),
  })
  // While the lock is held, the old record remains untouched.
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(
    (await readSplitRecords(f.context.evidenceRoot))[zeta]?.result,
    "fine",
  )
  releaseLock()
  await waiter
  const replaced = await pending
  assert.equal(replaced.result, "blocked")
  // The call that found the lock held reported its wait as a step.
  assert.deepEqual(f.steps.slice(-1), ["lock wait"])

  const raw = await readFile(f.recordsFile, "utf8")
  assert.deepEqual(Object.keys(JSON.parse(raw)), [alpha, zeta])
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [alpha]: {
      result: "blocked",
      cure: "plan",
      lines: 1,
      message: "Alpha needs a plan.",
    },
    [zeta]: {
      result: "blocked",
      cure: "lift",
      lines: 4,
      message: "Zeta grew past a seam.",
    },
  })
})

test("split pick writes no record and split apply writes records like split run", async (t) => {
  const f = await fixture(t)

  // split pick of a no-split design names it and writes no record.
  const fineNums = await f.design(source, [
    noSplitDesign("fine", "Picked fine."),
  ])
  const pickFine = await f.run({
    mode: "pick",
    source,
    numbers: fineNums,
    sessions: sessions([], picked(fineNums[0])),
  })
  assert.equal(pickFine.result, "designed")
  await assert.rejects(readFile(f.recordsFile), { code: "ENOENT" })

  // split pick tries no design, so a list the tool refuses is still named and writes no record.
  const moveNums = await f.design(source, [moveDesign()])
  f.deps.attempt = async () => ({
    outcome: "refused",
    message: "range splits a statement",
  })
  const pickRefused = await f.run({
    mode: "pick",
    source,
    numbers: moveNums,
    sessions: sessions([], picked(moveNums[0])),
  })
  assert.equal(pickRefused.result, "designed")
  await assert.rejects(readFile(f.recordsFile), { code: "ENOENT" })

  // split apply on a designer's no-split design writes its record.
  const applyFine = await f.run({
    mode: "apply",
    source,
    number: 1,
  })
  assert.equal(applyFine.result, "fine")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [source]: { result: "fine", lines: 3, message: "Picked fine." },
  })

  // split apply on a move list that the tool refuses at its trial writes blocked.
  const applyRefused = await f.run({
    mode: "apply",
    source,
    number: 2,
  })
  assert.equal(applyRefused.result, "blocked")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [source]: {
      result: "blocked",
      cure: "tool",
      lines: 3,
      message: "range splits a statement",
    },
  })

  // split apply on a saved design writes checks-failed, then made on success.
  f.deps.attempt = async () => cleanTwo
  const designed = await f.run({
    mode: "pick",
    source,
    numbers: moveNums,
    sessions: sessions([], picked(moveNums[0])),
  })
  assert.equal(designed.result, "designed")
  f.deps.check = async () => "type error\nextra line"
  const applyFailed = await f.run({
    mode: "apply",
    source,
    number: moveNums[0],
  })
  assert.equal(applyFailed.result, "checks-failed")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [source]: {
      result: "checks-failed",
      lines: 3,
      message: `pnpm check failed. Output: ${keptPath}`,
    },
  })

  f.deps.check = async () => null
  const applyMade = await f.run({
    mode: "apply",
    source,
    number: moveNums[0],
  })
  assert.equal(applyMade.result, "made")
  assert.deepEqual(await readSplitRecords(f.context.evidenceRoot), {
    [source]: { result: "made", lines: 1, message: applyMade.message },
    [target]: { result: "made", lines: 1, message: applyMade.message },
  })
})

test("split commands commit splits/records.json to the evidence checkout", async (t) => {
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
  await f.configure({
    phases: {
      ...f.phases,
      design: {
        stream: await phaseStream(
          "claude",
          {
            status: "finished",
            reason: null,
            result: noSplitDesign("fine", "Whole file is one unit."),
          },
          "design-fine",
        ),
      },
    },
  })
  const command = (...args: string[]) =>
    runCommand(["split", ...args], f.runtime, {
      ...f.options,
      settings: config,
    })

  assert.equal(await command("design", source), 0, f.errors.join("\n"))
  await assert.rejects(readFile(splitRecordsPath(f.evidenceRoot)), {
    code: "ENOENT",
  })

  // A pick only advises, so the apply is the call that writes the record.
  assert.equal(await command("pick", source, "1"), 0, f.errors.join("\n"))
  await assert.rejects(readFile(splitRecordsPath(f.evidenceRoot)), {
    code: "ENOENT",
  })

  assert.equal(await command("apply", source, "1"), 0, f.errors.join("\n"))
  assert.deepEqual(await readSplitRecords(f.evidenceRoot), {
    [source]: {
      result: "fine",
      lines: 2,
      message: "Whole file is one unit.",
    },
  })
  assert.deepEqual(await evidencePending(f.evidenceRoot), [])
  assert.match(
    await git(f.evidenceRoot, "ls-files", "splits/records.json"),
    /^splits\/records\.json$/,
  )
})
