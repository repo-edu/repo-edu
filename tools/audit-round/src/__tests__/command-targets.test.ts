import assert from "node:assert/strict"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { test } from "node:test"
import { runCommand } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { roundFixture } from "./round-fixture.js"

/** A completed plan whose bare name resolves to its two groups and full range. */
async function completeRangePlan(fixture: {
  readonly activeRoot: string
  readonly repoRoot: string
}) {
  await writeFile(
    join(fixture.activeRoot, "example.md"),
    `# Example plan

## Implementation plan

1. **First step.** Hosted in Repo Edu.
2. **Second step.** Hosted in Repo Edu.
3. **Third step.** Hosted in Repo Edu.

### Execution and audits

Audit ranges: 1-2, 3.
`,
  )
  await commitFixture(
    fixture.repoRoot,
    "example/impl-2 obx feat(audit-round): second step",
  )
  await commitFixture(
    fixture.repoRoot,
    "example/impl-3 obx feat(audit-round): third step",
  )
  await commitFixture(
    fixture.repoRoot,
    "example/implemented obx: complete the Repo Edu share",
  )
}

test("plan prints the newest active plan without claiming a round", async (t) => {
  const f = await roundFixture(t)
  const nextDay = Math.floor(Date.now() / 1000) + 86_400
  await commitFixture(
    f.planRoot,
    "archived/closed ath: newest but archived",
    `@${nextDay + 1} +0000`,
  )
  await commitFixture(
    f.planRoot,
    "example/settle ath: newest active",
    `@${nextDay} +0000`,
  )
  const before = await readdir(f.activeRoot)
  assert.equal(
    await runCommand(["plan"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )
  assert.deepEqual(f.visible, [join(f.activeRoot, "example.md")])
  assert.deepEqual(await readdir(f.activeRoot), before)
})

test("a plan named without its extension runs as its .md file", async (t) => {
  const f = await roundFixture(t)
  await f.steps(3)
  assert.equal(
    await runCommand(
      ["round", "example", "2-3", "--auditor", "o"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const { log } = await f.records()
  assert.ok(
    log.includes(
      `Phase arguments (JSON array): ${JSON.stringify([f.report, join(f.activeRoot, "example.md"), "2-3", { deferrals: [] }])}`,
    ),
  )
})

test("a completed bare range series is refused beside --auditor", async (t) => {
  const f = await roundFixture(t)
  await completeRangePlan(f)

  assert.equal(
    await runCommand(
      ["round", "example", "--auditor", "codex"],
      f.runtime,
      f.options,
    ),
    2,
  )
  assert.match(f.errors.join("\n"), /Use --auditor with one scope/)
  assert.deepEqual(await f.roundFiles(), [])
})

test("options without a target run the audit the newest plan's history calls for", async (t) => {
  // The fixture's Repo Edu history has landed step 1 without its marker.
  const f = await roundFixture(t)
  const nextDay = Math.floor(Date.now() / 1000) + 86_400
  const commit = (cwd: string, subject: string, offset: number) =>
    commitFixture(cwd, subject, `@${nextDay + offset} +0000`)
  const round = async () => {
    f.visible.length = 0
    f.errors.length = 0
    return runCommand(["round", "--auditor", "codex"], f.runtime, f.options)
  }
  assert.equal(await round(), 2)
  assert.match(f.errors[0], /implemented marker is missing in Repo Edu/)
  await commit(f.repoRoot, "example/impl-audit-2-3 ath clean: record", 0)
  assert.equal(await round(), 2)
  assert.match(f.errors[0], /implemented marker is missing in Repo Edu/)
  await commit(
    f.repoRoot,
    "example/impl-audit-2-3 ath growth-none c1 fix(x): correction",
    1,
  )
  assert.equal(await round(), 2)
  assert.match(f.errors[0], /implemented marker is missing in Repo Edu/)
  assert.deepEqual(await f.roundFiles(), [])
  // Audit records and a later plan round do not choose the target. The listed
  // steps and the current marker do.
  await commit(f.repoRoot, "example/implemented ath: marker", 2)
  await commit(f.planRoot, "example/plan-audit ath clean: plan round", 3)
  assert.equal(await round(), 0, f.errors.join("\n"))
  const { log, transcript } = await f.records()
  assert.ok(
    basename(transcript).startsWith("example-impl-audit-01..01-01-1-round."),
  )
  assert.ok(
    log.includes(
      `Phase arguments (JSON array): ${JSON.stringify([f.report, join(f.activeRoot, "example.md"), "1"]).slice(0, -1)}`,
    ),
  )
})

test("a missing plan file is refused before any assistant starts", async (t) => {
  const f = await roundFixture(t)
  for (const name of ["missing", "missing.md"]) {
    assert.equal(
      await runCommand(["round", name, "3"], f.runtime, f.options),
      1,
    )
    assert.match(f.errors.at(-1) as string, /No active plan named missing/)
  }
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

test("round selects the plan even when its bare stem resolves to a Git commit", async (t) => {
  const f = await roundFixture(t)
  const stem = f.heads["repo-edu"]
  await writeFile(join(f.activeRoot, `${stem}-widen.md`), "# Draft plan\n")
  assert.equal(await runCommand(["round", stem], f.runtime, f.options), 1)
  assert.ok(
    f.errors
      .at(-1)
      ?.includes(
        `${stem}-widen.md has no commit, so a planning round cannot start. Commit it first as ${stem}/init <tag>: <sentence>.`,
      ),
  )
  assert.deepEqual(await f.roundFiles(), [])
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

test("an archived plan is refused before any assistant starts", async (t) => {
  const f = await roundFixture(t)
  const archive = join(f.planRoot, "archive/old")
  await mkdir(archive, { recursive: true })
  await writeFile(join(archive, "plan.md"), "# Old plan\n")
  assert.equal(await runCommand(["round", "old", "1"], f.runtime, f.options), 1)
  assert.match(
    f.errors.at(-1) as string,
    /Archived plans are not audit targets/,
  )
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})
