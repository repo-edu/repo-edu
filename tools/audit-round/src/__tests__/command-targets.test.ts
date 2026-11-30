import assert from "node:assert/strict"
import {
  access,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { basename, join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { runCommand } from "./configured-runner.js"
import { commitFixture, roundFixture } from "./round-fixture.js"

/** A close without an abort reason needs the user's ready declaration behind it. */
async function declareReady(planRoot: string) {
  await commitFixture(
    planRoot,
    "example/ready: declare the plan ready for implementation",
  )
}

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

/** One open plan-bound deferral in Repo Edu history. */
async function deferPlanChoice(repoRoot: string) {
  await commitFixture(
    repoRoot,
    `example/impl-audit-1 obx c1: defer the plan choice

gpt-6.1-sol xhigh

- [C] [plan:../plan/example.md#decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Plan choice: The plan needs a decision.`,
  )
  const sha = (await execa("git", ["rev-parse", "HEAD"], { cwd: repoRoot }))
    .stdout
  return {
    deferringRepository: "repo-edu",
    sha,
    position: 1,
    tier: "c",
    destination: "../plan/example.md#decisions",
    title: "Plan choice",
  } as const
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

/** One file of every kind a plan keeps in the round folder until its close. */
const closedPlanFiles = [
  "example-plan-audit-01-0-claim.md",
  "example-plan-audit-01-1-round.obh.md",
  "example-plan-audit-01-1-round.obh.log",
  "example-plan-audit-01-2-audit.obh.md",
  "example-plan-audit-01-3-vet.abx.md",
  "example-plan-audit-01-4-rebut.obh.md",
  "example-plan-audit-01-7-ruling.abx.md",
  "example-plan-audit-01-9-watch.abh.md",
  "example-plan-audit-02-0-settle.md",
  "example-impl-audit-01..02-01-2-audit.obh.md",
  "example-handoff.abc123.md",
  "example-impl-01-implement.log",
  "example-impl-01-implement.md",
  "example-impl-01-implement-ruling.abh.md",
  "example-yield-1-report.abh.md",
]

/** Round files of a plan whose stem extends `example` and of a commit series. */
const otherRoundFiles = [
  "example-two-plan-audit-01-2-audit.obh.md",
  "example-two-handoff.abc123.md",
  "example-two-impl-01-implement.log",
  "example-two-impl-01-implement.md",
  "example-two-close.obh.log",
  "commit-abc123-01-2-audit.obh.md",
]

test("close supplies open deferrals to one close session from the plan checkout", async (t) => {
  const f = await roundFixture(t)
  const deferral = await deferPlanChoice(f.repoRoot)
  await declareReady(f.planRoot)
  const archive = join(f.planRoot, "archive/example")
  const dataFiles = ["example-plan-rounds.json", "example-impl-rounds.json"]
  for (const file of dataFiles)
    await writeFile(
      join(f.roundRoot, file),
      `${JSON.stringify({ rounds: [], disproved: [] }, null, 2)}\n`,
    )
  for (const file of [...closedPlanFiles, ...otherRoundFiles])
    await writeFile(join(f.roundRoot, file), `${file}\n`)
  assert.equal(
    await runCommand(["close", "example-widen.md"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )
  const invocations = (await f.calls()).filter(
    (call) =>
      call.args[0] === "exec" ||
      (call.args[0] === "-p" &&
        !call.args.includes("--no-session-persistence")),
  )
  assert.deepEqual(
    invocations.map((call) => [call.assistant, call.cwd]),
    [["codex", f.planRoot]],
  )
  // The runner moved every round file of the plan, the close log included,
  // into the plan's own folder under archive/, and left every other file in
  // the round folder.
  const folder = join(f.evidenceRoot, "archive/example")
  assert.deepEqual(
    (await readdir(folder)).sort(),
    [...closedPlanFiles, "example-close.obh.log"].sort(),
  )
  await assert.rejects(access(join(f.evidenceRoot, "example")), {
    code: "ENOENT",
  })
  assert.deepEqual((await readdir(f.roundRoot)).sort(), otherRoundFiles.sort())
  for (const file of closedPlanFiles)
    assert.equal(await readFile(join(folder, file), "utf8"), `${file}\n`)
  // The command's evidence commit took the move and the close log's last lines.
  assert.equal(
    (await execa("git", ["status", "--porcelain"], { cwd: f.evidenceRoot }))
      .stdout,
    "",
  )
  assert.ok(
    f.visible
      .join("\n")
      .includes(
        `Moved ${closedPlanFiles.length + 1} round files of example to ${folder}.`,
      ),
  )
  // The session moved the plan; the runner moved the round data and committed it.
  const [sha, subject, body] = (
    await execa("git", ["log", "-1", "--format=%H%n%s%n%b"], {
      cwd: f.planRoot,
    })
  ).stdout.split("\n")
  assert.equal(subject, "example/closed obh: archive the round data")
  assert.equal(body, "gpt-5.6-sol high")
  assert.deepEqual(
    (
      await execa("git", ["show", "--name-only", "--format=", sha], {
        cwd: f.planRoot,
      })
    ).stdout
      .split("\n")
      .sort(),
    dataFiles.map((file) => `archive/example/${file}`).sort(),
  )
  assert.match(
    f.visible.join("\n"),
    new RegExp(`Committed ${sha}: example/closed obh: archive the round data`),
  )
  const log = await readFile(
    join(f.evidenceRoot, "archive/example/example-close.obh.log"),
    "utf8",
  )
  assert.match(log, /Close of plan example\.md\n/)
  assert.match(log, /\[close\] starting codex \(fresh\)/)
  assert.ok(
    log.includes(
      "Run the close phase, the unattended loop-close of one plan, in this fresh session.",
    ),
  )
  const phaseArguments = /^Phase arguments \(JSON array\): (.+)$/m.exec(
    log,
  )?.[1]
  assert.ok(phaseArguments)
  assert.deepEqual(JSON.parse(phaseArguments), [
    join(f.activeRoot, "example.md"),
    "obh",
    "gpt-5.6-sol high",
    { deferrals: [deferral] },
  ])
  assert.ok(
    log.includes(
      `Workflow: ${join(f.planRoot, ".agents/skills/close/references/workflow.md")}`,
    ),
  )
  assert.doesNotMatch(log, /audit +codex|fix +codex/)
  assert.match(f.visible.join("\n"), /Close finished\./)
  for (const file of dataFiles) {
    assert.equal(
      await readFile(join(archive, file), "utf8"),
      `${JSON.stringify({ rounds: [], disproved: [] }, null, 2)}\n`,
    )
    await assert.rejects(access(join(f.roundRoot, file)), { code: "ENOENT" })
  }
})

test("a finished close that left its plan in the active folder fails with a resume command", async (t) => {
  const f = await roundFixture(t)
  await declareReady(f.planRoot)
  f.phases.close = { ...(f.phases.close as object), moves: [] }
  await f.configure({ phases: f.phases })
  assert.equal(await runCommand(["close"], f.runtime, f.options), 1)
  const log = await readFile(join(f.roundRoot, "example-close.obh.log"), "utf8")
  assert.match(
    log,
    /\[close\] failed: The finished close left .+example\.md in the active folder/,
  )
  assert.match(log, /Resume: .*codex .*resume .*close-session/)
})

for (const withRoundData of [false, true]) {
  test(`a finished close whose archive move has no commit fails with a resume command (${withRoundData ? "with" : "without"} round data)`, async (t) => {
    const f = await roundFixture(t)
    await declareReady(f.planRoot)
    const data = join(f.roundRoot, "example-plan-rounds.json")
    if (withRoundData)
      await writeFile(
        data,
        `${JSON.stringify({ rounds: [], disproved: [] })}\n`,
      )
    f.phases.close = {
      ...(f.phases.close as object),
      moves: [
        {
          from: join(f.activeRoot, "example.md"),
          to: join(f.planRoot, "archive/example/plan.md"),
          cwd: f.planRoot,
        },
      ],
    }
    await f.configure({ phases: f.phases })
    const head = (
      await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })
    ).stdout

    assert.equal(
      await runCommand(["close", "example"], f.runtime, f.options),
      1,
    )
    const log = await readFile(
      join(f.roundRoot, "example-close.obh.log"),
      "utf8",
    )
    assert.match(
      log,
      /\[close\] failed: The move of example to archive\/example\/plan\.md has no commit yet\. Let its close session finish, then run the close again\./,
    )
    assert.match(log, /Resume: .*codex .*resume .*close-session/)
    await assert.rejects(
      access(join(f.evidenceRoot, "archive/example/example-close.obh.log")),
      { code: "ENOENT" },
    )
    if (withRoundData) await access(data)
    assert.equal(
      (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })).stdout,
      head,
    )
  })
}

test("close without a stem takes the plan that plan prints and passes an abort reason", async (t) => {
  const f = await roundFixture(t)
  assert.equal(
    await runCommand(
      ["close", "--aborted", "The check cost more than it gave."],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const log = await readFile(
    join(f.evidenceRoot, "archive/example/example-close.obh.log"),
    "utf8",
  )
  assert.ok(
    log.includes(
      `Phase arguments (JSON array): ${JSON.stringify([join(f.activeRoot, "example.md"), "obh", "gpt-5.6-sol high", { deferrals: [] }, "The check cost more than it gave."])}`,
    ),
  )
})

test("close without an abort reason refuses a plan that never reached ready", async (t) => {
  const f = await roundFixture(t)
  const before = await readdir(f.activeRoot)
  for (const args of [["close"], ["close", "example"]]) {
    f.errors.length = 0
    assert.equal(await runCommand(args, f.runtime, f.options), 1)
    assert.match(
      f.errors.join("\n"),
      /example\.md has no ready marker\. Run pnpm audit-round ready first, or close it with --aborted <reason>\./,
    )
  }
  assert.deepEqual(await readdir(f.activeRoot), before)
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

test("close refuses paths and plans without an active artifact before any assistant starts", async (t) => {
  const f = await roundFixture(t)
  await mkdir(join(f.planRoot, "archive/old"), { recursive: true })
  await writeFile(join(f.planRoot, "archive/old/plan.md"), "# Old plan\n")
  assert.equal(
    await runCommand(["close", "../example"], f.runtime, f.options),
    2,
  )
  for (const stem of ["old", "missing"]) {
    f.errors.length = 0
    assert.equal(await runCommand(["close", stem], f.runtime, f.options), 1)
    assert.match(
      f.errors.join("\n"),
      new RegExp(`No active plan named ${stem} .+ already closed`),
    )
  }
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

/** A close session's move of the plan into its archive folder, staged as `git mv` leaves it. */
async function stageArchiveMove(planRoot: string, activeRoot: string) {
  await mkdir(join(planRoot, "archive/example"), { recursive: true })
  await execa("git", ["mv", "active/example.md", "archive/example/plan.md"], {
    cwd: planRoot,
  })
  await rm(join(activeRoot, "example-widen.md"))
}

test("close of a plan whose archive move has no commit refuses and moves nothing", async (t) => {
  const f = await roundFixture(t)
  await stageArchiveMove(f.planRoot, f.activeRoot)
  const data = join(f.roundRoot, "example-plan-rounds.json")
  await writeFile(data, `${JSON.stringify({ rounds: [], disproved: [] })}\n`)
  await writeFile(join(f.roundRoot, "example-close.obh.log"), "close\n")
  const head = (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot }))
    .stdout

  assert.equal(await runCommand(["close", "example"], f.runtime, f.options), 1)
  assert.match(
    f.errors.join("\n"),
    /The move of example to archive\/example\/plan\.md has no commit yet\. Let its close session finish, then run the close again\./,
  )
  // The round data and the round files wait for the session's commit.
  await access(data)
  await access(join(f.roundRoot, "example-close.obh.log"))
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })).stdout,
    head,
  )
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

test("close of an archived plan finishes its round-data and round-file moves without a session", async (t) => {
  const f = await roundFixture(t)
  await stageArchiveMove(f.planRoot, f.activeRoot)
  await commitFixture(
    f.planRoot,
    "example/closed obh: archive the completed plan",
  )
  const dataFiles = ["example-plan-rounds.json", "example-impl-rounds.json"]
  for (const file of dataFiles)
    await writeFile(
      join(f.roundRoot, file),
      `${JSON.stringify({ rounds: [], disproved: [] }, null, 2)}\n`,
    )
  // A resumed close session wrote its log without the runner there to move it.
  await writeFile(join(f.roundRoot, "example-close.obh.log"), "close\n")
  await writeFile(join(f.roundRoot, "example-two-close.obh.log"), "other\n")

  assert.equal(
    await runCommand(["close", "example"], f.runtime, f.options),
    0,
    [...f.errors, ...f.visible, ...f.status].join("\n"),
  )
  // Release resolution is the only assistant call; no close session starts.
  const sessions = (await f.calls()).filter(
    (call) =>
      call.args[0] === "exec" ||
      (call.args[0] === "-p" &&
        !call.args.includes("--no-session-persistence")),
  )
  assert.deepEqual(sessions, [])
  const [sha, subject, body] = (
    await execa("git", ["log", "-1", "--format=%H%n%s%n%b"], {
      cwd: f.planRoot,
    })
  ).stdout.split("\n")
  assert.equal(subject, "example/closed obh: archive the round data")
  assert.equal(body, "gpt-5.6-sol high")
  assert.deepEqual(
    (
      await execa("git", ["show", "--name-only", "--format=", sha], {
        cwd: f.planRoot,
      })
    ).stdout
      .split("\n")
      .sort(),
    dataFiles.map((file) => `archive/example/${file}`).sort(),
  )
  for (const file of dataFiles)
    await assert.rejects(access(join(f.roundRoot, file)), { code: "ENOENT" })
  assert.equal(
    f.visible.at(-1),
    `Committed ${sha}: example/closed obh: archive the round data\nMoved 1 round file of example to ${join(f.evidenceRoot, "archive/example")}.`,
  )
  await assert.rejects(access(join(f.roundRoot, "example-close.obh.log")), {
    code: "ENOENT",
  })
  assert.equal(
    await readFile(
      join(f.evidenceRoot, "archive/example/example-close.obh.log"),
      "utf8",
    ),
    "close\n",
  )
  assert.deepEqual((await readdir(f.roundRoot)).sort(), [
    "example-two-close.obh.log",
  ])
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
