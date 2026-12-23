import assert from "node:assert/strict"
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import { lifecycleStage } from "../lifecycle-stage.js"
import type {
  ImplementationMergeRoundData,
  ImplementationRoundData,
} from "../round-data.js"
import {
  readPlanRoundData,
  roundDataFilename,
  type SingleRoundData,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import {
  codexImplementerUsage,
  finishedPhase,
  phaseStream,
  recordedTag,
} from "./helpers.js"
import { auditFixture, fixtureFinding, roundFixture } from "./round-fixture.js"

type Fixture = Awaited<ReturnType<typeof roundFixture>>

/** A plan file the lifecycle commands preflight must be committed as it stands. */
async function commitPlan(f: Fixture, name: string) {
  await execa("git", ["add", join("active", name)], { cwd: f.planRoot })
  await commitFixture(f.planRoot, `example/init ath: add ${name}`)
}

/**
 * A random default opens each series on the entry the coin names, so each
 * series' auditor answers with its own audit report: the first entry is Codex and
 * the second Claude.
 */
function openers(...indexes: readonly number[]) {
  let call = 0
  return () => indexes[call++] ?? 0
}

async function configureRun(
  f: Fixture,
  documents: {
    readonly codex: object | readonly object[]
    readonly claude: object | readonly object[]
  },
) {
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        results: documents,
      },
    },
  })
}

/** The test implementer reports the ready assignment. */
const runSettings = {
  ...testSettings,
  defaultAuditor: "first" as const,
  planningAudit: {
    ...testSettings.planningAudit,
    auditors: [testSettings.planningAudit.auditors[0]],
  },
  coders: [
    {
      assistant: "codex" as const,
      model: "gpt-5.6-sol",
      effort: "xhigh" as const,
    },
  ],
  implementationAudit: {
    ...testSettings.implementationAudit,
    auditors: [testSettings.implementationAudit.auditors[0]],
  },
}

test("run marks a detailing plan ready, implements it, audits its ranges and closes it", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    false,
    "plan",
    true,
    false,
    false,
  )
  await rm(join(f.activeRoot, "example-widen.md"))
  await commitPlan(f, "example.md")
  const implementation = auditFixture()
  f.phases.implement = {
    commits: [
      {
        cwd: f.repoRoot,
        subject: "example/impl-1 obx feat(audit-round): implement fixture",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage: {
      path: `${f.root}/rollout-implementation-session.jsonl`,
      text: await codexImplementerUsage(),
    },
  }
  await configureRun(f, {
    codex: [auditFixture(), implementation],
    claude: [auditFixture(), implementation],
  })

  assert.equal(
    await runCommand(["run", "example"], f.runtime, {
      ...f.options,
      settings: runSettings,
      coin: openers(0, 1),
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const planSubjects = (
    await execa("git", ["log", "--format=%s"], { cwd: f.planRoot })
  ).stdout.split("\n")
  assert.ok(
    planSubjects.includes(
      "example/ready: declare the plan ready for implementation",
    ),
  )
  const repoEduSubjects = (
    await execa("git", ["log", "--format=%s"], { cwd: f.repoRoot })
  ).stdout.split("\n")
  assert.deepEqual(repoEduSubjects.slice(0, 3), [
    `example/impl-audit-1 ${recordedTag("codex")} clean: record audit with no findings`,
    "example/implemented obx: complete the Repo Edu share",
    "example/impl-1 obx feat(audit-round): implement fixture",
  ])
  const phases = (await f.prompts()).flatMap((call) => {
    const phase = /^Run the (\w+) phase/.exec(call.prompt)?.[1]
    return phase === undefined ? [] : [phase]
  })
  assert.deepEqual(phases, ["audit", "implement", "audit", "close"])
  await assert.rejects(access(join(f.activeRoot, "example.md")), {
    code: "ENOENT",
  })
  const visible = f.visible.join("\n")
  for (const stage of [
    "detailing series",
    "implementation",
    "audit range series",
    "close",
  ])
    assert.match(
      visible,
      new RegExp(`Run of example: starting the ${stage}\\.`),
    )
  assert.match(
    visible,
    /Committed [0-9a-f]+: example\/ready: declare the plan ready/,
  )
  assert.match(
    visible,
    /Run of example finished: the plan is closed\. Run time \d\d:\d\d\./,
  )
})

test("a fast plan run keeps its selections through widening, detailing, implementer recovery and the audit ranges", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    "c",
    false,
    "plan",
    true,
    true,
    false,
  )
  await execa("git", ["rm", "active/example.md"], { cwd: f.planRoot })
  await commitPlan(f, "example-widen.md")
  const settings = structuredClone(testSettings)
  settings.coders = runSettings.coders
  settings.planningAudit.auditors.reverse()
  settings.planningAudit.vetters = settings.implementationAudit.auditors
  settings.implementationAudit.vetters = settings.implementationAudit.auditors
  settings.implementationSelfVetExclusions = ["codex"]
  const options = { ...f.options, settings }
  const command = ["run", "example", "--fast"]
  const usage = {
    path: `${f.root}/rollout-implementation-session.jsonl`,
    text: await codexImplementerUsage(),
  }
  f.phases.implement = {
    stream: await phaseStream(
      "codex",
      {
        status: "failed",
        reason: "The stream disconnected.",
        closingNote: "Lost the stream.",
      },
      "implementation-session",
    ),
    usage,
  }
  const failedAudit = {
    status: "failed",
    reason: "Audit stopped",
    report: null,
  }
  await configureRun(f, {
    claude: [failedAudit, auditFixture()],
    codex: auditFixture(),
  })
  assert.equal(await runCommand(command, f.runtime, options), 1)
  assert.match(
    f.visible.join("\n"),
    /^Rerun: pnpm audit-round run example --fast$/m,
  )
  assert.equal(await runCommand(command, f.runtime, options), 1)
  assert.match(
    f.visible.join("\n"),
    /^Resume: pnpm audit-round run example --fast --resume 1:implementation-session$/m,
  )

  const implementation = auditFixture([
    {
      ...fixtureFinding,
      tier: "C",
      location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
    },
  ])
  f.phases.implement = {
    commits: [
      {
        cwd: f.repoRoot,
        subject: "example/impl-1 obx feat(audit-round): implement fixture",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage,
  }
  await configureRun(f, { codex: implementation, claude: implementation })
  assert.equal(
    await runCommand(
      [...command, "--resume", "1:implementation-session"],
      f.runtime,
      options,
    ),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const calls = (await f.prompts()).flatMap((call) => {
    const phase = /^Run the (\w+) phase/.exec(call.prompt)?.[1]
    return phase === undefined ? [] : [{ phase, call }]
  })
  assert.deepEqual(
    calls.map(({ phase, call }) => [phase, call.assistant]),
    [
      ["audit", "claude"],
      ["audit", "claude"],
      ["audit", "claude"],
      ["implement", "codex"],
      ["implement", "codex"],
      ["audit", "codex"],
      ["vet", "claude"],
      ["fix", "codex"],
      ["close", "codex"],
    ],
  )
  assert.ok(calls[4].call.args.includes("implementation-session"))
  const archived = await readPlanRoundData(
    join(f.planRoot, "archive/example"),
    "example",
  )
  assert.deepEqual(
    archived.planning?.map((round) => [
      round.lanes[0].phase,
      round.lanes[0].settings.vetters.map((vet) => vet.assistant),
    ]),
    [
      ["widening", ["codex"]],
      ["widening", ["codex"]],
      ["detailing", ["codex"]],
    ],
  )
  const repoEduSubjects = (
    await execa("git", ["log", "--format=%s"], { cwd: f.repoRoot })
  ).stdout.split("\n")
  assert.deepEqual(repoEduSubjects.slice(1, 3), [
    "example/implemented obx: complete the Repo Edu share",
    "example/impl-1 obx feat(audit-round): implement fixture",
  ])
  assert.match(repoEduSubjects[0], /^example\/impl-audit-1 /)
  assert.match(
    f.visible.join("\n"),
    /Run of example finished: the plan is closed\./,
  )
})

test("a recovery whose plan has left the implementation leaves the session unused", async (t) => {
  const f = await roundFixture(t)
  await commitFixture(
    f.planRoot,
    "example/ready: declare the plan ready for implementation\n\nCoder: codex gpt-5.6-sol xhigh",
  )
  await commitFixture(
    f.repoRoot,
    "example/implemented obx: complete the Repo Edu share",
  )
  await configureRun(f, { codex: auditFixture(), claude: auditFixture() })
  await runCommand(["run", "example", "--resume", "1:old-session"], f.runtime, {
    ...f.options,
    settings: runSettings,
  })
  assert.match(
    f.visible.join("\n"),
    /example starts in the audit range series, so session old-session stays unused\./,
  )
  const phases = (await f.prompts()).map(
    (call) => /^Run the (\w+) phase/.exec(call.prompt)?.[1],
  )
  assert.ok(!phases.includes("implement"))
})

test("run continues a plan reopened after ready from its state once it settles", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    false,
    "plan",
    true,
    false,
    false,
  )
  await rm(join(f.activeRoot, "example.md"))
  await commitPlan(f, "example-widen.md")
  // The marker stands through the reopen, and every hosted share has landed.
  await commitFixture(
    f.planRoot,
    "example/ready: declare the plan ready for implementation\n\nCoder: codex gpt-5.6-sol xhigh",
  )
  await commitFixture(
    f.repoRoot,
    "example/impl-1 obx feat(audit-round): implement fixture",
  )
  await commitFixture(
    f.repoRoot,
    "example/implemented obx: complete the Repo Edu share",
  )
  const implementation = auditFixture()
  await configureRun(f, {
    codex: [auditFixture(), implementation],
    claude: [auditFixture(), implementation],
  })

  assert.equal(
    await runCommand(["run", "example"], f.runtime, {
      ...f.options,
      settings: runSettings,
      coin: openers(0, 1),
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const phases = (await f.prompts()).flatMap((call) => {
    const phase = /^Run the (\w+) phase/.exec(call.prompt)?.[1]
    return phase === undefined ? [] : [phase]
  })
  assert.deepEqual(phases, ["audit", "audit", "close"])
  const visible = f.visible.join("\n")
  assert.match(visible, /Committed [0-9a-f]+: example\/settle: settle/)
  assert.doesNotMatch(visible, /starting the detailing series/)
  assert.match(visible, /Run of example: starting the audit range series\./)
  assert.match(
    visible,
    /Run of example finished: the plan is closed\. Run time \d\d:\d\d\./,
  )
})

test("run refuses missing requirements and archived plans with leftover inputs before startup", async (t) => {
  const f = await roundFixture(t)
  await writeFile(join(f.roundRoot, "missing.statements.1.md"), "Statement")
  // A trailing -v is the run's own option, so it reaches the plan lookup.
  for (const argv of [
    ["run", "missing"],
    ["run", "missing", "-v"],
  ])
    assert.equal(await runCommand(argv, f.runtime, f.options), 1)
  assert.match(
    f.errors.join("\n"),
    /No requirements files found for missing .*missing\.requirements\.<chat>\.md/,
  )
  const archive = join(f.planRoot, "archive", "closed")
  await mkdir(archive, { recursive: true })
  await writeFile(join(archive, "plan.md"), "# Closed plan")
  await writeFile(
    join(f.roundRoot, "closed.requirements.1.md"),
    "Previous request",
  )
  assert.equal(await runCommand(["run", "closed"], f.runtime, f.options), 1)
  assert.match(
    f.errors.join("\n"),
    /closed is archived.*audit-round close closed/,
  )
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

test("run refuses a plan no commit holds before any assistant starts", async (t) => {
  const f = await roundFixture(t)
  await writeFile(join(f.activeRoot, "draft-widen.md"), "# Draft plan\n")
  await writeFile(
    join(f.roundRoot, "draft.requirements.1.md"),
    "Earlier request",
  )
  assert.equal(await runCommand(["run", "draft"], f.runtime, f.options), 1)
  assert.match(
    f.errors.join("\n"),
    /draft-widen\.md has no commit, so a planning round cannot start\./,
  )
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

test("the plan's state names the stage a run starts at", async (t) => {
  const f = await roundFixture(t)
  const context = {
    repoEduRoot: f.repoRoot,
    planRoot: f.planRoot,
    activeRoot: f.activeRoot,
    evidenceRoot: f.evidenceRoot,
    roundRoot: f.roundRoot,
  }
  const settled = join(f.activeRoot, "example.md")
  assert.equal(
    await lifecycleStage(context, join(f.activeRoot, "example-widen.md")),
    "widening",
  )
  assert.equal(await lifecycleStage(context, settled), "detailing")
  await commitFixture(
    f.planRoot,
    "example/ready: declare the plan ready for implementation\n\nCoder: codex gpt-5.6-sol high",
  )
  // Step 1 has landed, but Repo Edu's implemented marker is still missing.
  assert.equal(await lifecycleStage(context, settled), "implement")
  await commitFixture(
    f.repoRoot,
    "example/implemented obh: complete the Repo Edu share",
  )
  assert.equal(await lifecycleStage(context, settled), "ranges")
})

/** One finished round on the fixture's full step range, as the runner retains it. */
function fullRangeRound(
  round: number,
  started: number,
  answer: NonNullable<ImplementationRoundData["judge"]>["answer"],
  commits: ImplementationRoundData["commits"] = [],
): SingleRoundData<ImplementationRoundData> {
  return {
    target: "example-impl-audit-01..01",
    round,
    tag: "obx",
    started: new Date(started).toISOString(),
    status: "finished",
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5", effort: "high" },
      ],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "xhigh",
      chosenBy: "settings",
    },
    phases: [],
    commits,
    findings: [],
    judge: { answer, reason: "The fixture's reads have converged." },
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
}

/** One file-changing commit at a fixed time, returned as its full commit ID. */
async function fileCommit(cwd: string, subject: string, at: number) {
  await writeFile(join(cwd, "change.md"), `${subject}\n`)
  await execa("git", ["add", "change.md"], { cwd })
  await commitFixture(cwd, subject, new Date(at).toISOString())
  return (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout
}

/** Ready and implemented, so the plan's state has left the implementation. */
async function implementedFixture(t: TestContext) {
  const f = await roundFixture(t)
  await commitFixture(
    f.planRoot,
    "example/ready: declare the plan ready for implementation\n\nCoder: codex gpt-5.6-sol xhigh",
  )
  await commitFixture(
    f.repoRoot,
    "example/implemented obx: complete the Repo Edu share",
  )
  return {
    ...f,
    roundData: join(
      f.roundRoot,
      roundDataFilename("example", "implementation"),
    ),
  }
}

test("a full range whose newest series stopped with no later plan change starts at the close", async (t) => {
  const f = await implementedFixture(t)
  const context = {
    repoEduRoot: f.repoRoot,
    planRoot: f.planRoot,
    activeRoot: f.activeRoot,
    evidenceRoot: f.evidenceRoot,
    roundRoot: f.roundRoot,
  }
  const plan = join(f.activeRoot, "example.md")
  const minute = 60_000
  const start = Date.now() + minute
  writeRoundData(
    f.roundData,
    fullRangeRound(1, start, {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
    }),
  )
  assert.equal(await lifecycleStage(context, plan), "ranges")
  // The stopping round's own fix lands after it starts and stays judged.
  const fix = await fileCommit(
    f.repoRoot,
    "example/impl-audit-1 abh growth-none c1 fix(audit-round): fixture",
    start + 11 * minute,
  )
  writeRoundData(
    f.roundData,
    fullRangeRound(2, start + 10 * minute, "stop", [
      { repository: "repo-edu", sha: fix },
    ]),
  )
  assert.equal(await lifecycleStage(context, plan), "close")
  // An empty clean record and a commit outside the plan change nothing it judged.
  await commitFixture(
    f.repoRoot,
    "example/impl-audit-1 abh clean: record audit with no findings",
    new Date(start + 20 * minute).toISOString(),
  )
  await fileCommit(
    f.repoRoot,
    "abh growth-none c1 fix(audit-round): unrelated",
    start + 21 * minute,
  )
  assert.equal(await lifecycleStage(context, plan), "close")
  await fileCommit(
    f.repoRoot,
    "example/impl-audit-1 abh growth-none c1 fix(audit-round): later",
    start + 30 * minute,
  )
  assert.equal(await lifecycleStage(context, plan), "ranges")
})

test("run closes a plan whose full range has settled without another audit", async (t) => {
  const f = await implementedFixture(t)
  writeRoundData(f.roundData, fullRangeRound(1, Date.now() + 60_000, "stop"))
  assert.equal(
    await runCommand(["run", "example"], f.runtime, {
      ...f.options,
      settings: runSettings,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const phases = (await f.prompts()).map(
    (call) => /^Run the (\w+) phase/.exec(call.prompt)?.[1],
  )
  assert.deepEqual(phases, ["close"])
  const visible = f.visible.join("\n")
  assert.match(visible, /Run of example: starting the close\./)
  assert.match(visible, /Run of example finished: the plan is closed\./)
})

test("fullRangeSettled reads multi-lane merge answers, landed commits and rejects failed merges", async (t) => {
  const f = await implementedFixture(t)
  const context = {
    repoEduRoot: f.repoRoot,
    planRoot: f.planRoot,
    activeRoot: f.activeRoot,
    evidenceRoot: f.evidenceRoot,
    roundRoot: f.roundRoot,
  }
  const plan = join(f.activeRoot, "example.md")
  const minute = 60_000
  const start = Date.now() + minute
  const finding = {
    number: 1,
    title: "Multi-lane finding",
    tier: "C" as const,
    reach: "developer" as const,
    rarity: "ordinary" as const,
    complexity: "none" as const,
    growthPattern: "none",
    location: {
      kind: "repo-edu" as const,
      area: "tool-audit-round",
      covers: [],
    },
    reviews: [],
    outcome: "kept" as const,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  }
  const baseLane = (
    round: number,
    at: number,
    status: ImplementationRoundData["status"],
    auditorIndex: number,
    commits: ImplementationRoundData["commits"],
    findings: ImplementationRoundData["findings"],
    judge: ImplementationRoundData["judge"],
  ): ImplementationRoundData => ({
    ...fullRangeRound(round, at, "stop", commits),
    status,
    auditorIndex,
    tag: auditorIndex === 1 ? "obx" : "abx",
    findings,
    judge,
  })
  const mergeEntry = (
    round: number,
    at: number,
    status: ImplementationMergeRoundData["status"],
    merged: boolean,
    commits: ImplementationMergeRoundData["commits"],
    judge: ImplementationMergeRoundData["judge"],
  ): ImplementationMergeRoundData => ({
    entryKind: "merge",
    target: "example-impl-audit-01..01",
    round,
    tag: "abx",
    started: new Date(at).toISOString(),
    status,
    scope: "1",
    judgedRepos: ["repo-edu"],
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
    phases: [],
    reports: { merge: merged },
    groups: merged
      ? [
          {
            number: 1,
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            reason: "Same finding.",
          },
        ]
      : [],
    findings: merged ? [finding] : [],
    commits,
    judge,
  })

  // Round 1: failed merge holds no series answer and stays in ranges.
  writeRoundEntries(f.roundData, [
    baseLane(1, start, "failed", 1, [], [{ ...finding, outcome: null }], null),
    baseLane(1, start, "failed", 2, [], [{ ...finding, outcome: null }], null),
    mergeEntry(1, start, "failed", false, [], null),
  ])
  assert.equal(await lifecycleStage(context, plan), "ranges")

  // Round 2: finished merge holds `stop` on the merge entry and excludes its own fix commit.
  const fix = await fileCommit(
    f.repoRoot,
    "example/impl-audit-1 abh growth-none c1 fix(audit-round): merged fix",
    start + 11 * minute,
  )
  const fixCommit = [{ repository: "repo-edu" as const, sha: fix }]
  writeRoundEntries(f.roundData, [
    baseLane(2, start + 10 * minute, "finished", 1, fixCommit, [finding], null),
    baseLane(2, start + 10 * minute, "finished", 2, fixCommit, [finding], null),
    mergeEntry(2, start + 10 * minute, "finished", true, fixCommit, {
      answer: "stop",
      reason: "Both lanes converged.",
    }),
  ])
  assert.equal(await lifecycleStage(context, plan), "close")

  // A later file-changing commit reopens ranges until a newer clean two-lane round stops.
  await fileCommit(
    f.repoRoot,
    "example/impl-audit-1 abh growth-none c1 fix(audit-round): later fix",
    start + 20 * minute,
  )
  assert.equal(await lifecycleStage(context, plan), "ranges")

  writeRoundEntries(f.roundData, [
    baseLane(3, start + 30 * minute, "finished", 1, [], [], {
      answer: "stop",
      reason: "Clean two-lane convergence.",
    }),
    baseLane(3, start + 30 * minute, "finished", 2, [], [], null),
  ])
  assert.equal(await lifecycleStage(context, plan), "close")
})
