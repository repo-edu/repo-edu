import assert from "node:assert/strict"
import {
  access,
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
import { execa } from "execa"
import { claimPlanInitLog, runPlanInit } from "../plan-init.js"
import type { ViewerEvent } from "../viewer-protocol.js"
import { runCommand, testSettings } from "./configured-runner.js"
import {
  codexImplementerUsage,
  evidencePending,
  evidenceSubjects,
  finishedPhase,
  phaseStream,
  recorded,
  recordedSelections,
  recordedTag,
} from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

const designA = {
  status: "finished",
  reason: null,
  result: {
    structure: "Module A owns the state.",
    behaviour: "Returns sorted items on load.",
    choices: "Prefer a single owner over mirrored caches.",
    feasibility: "Uses existing Zod schemas in the workspace.",
  },
} as const

const designB = {
  status: "finished",
  reason: null,
  result: {
    structure: "Module B splits reader and writer.",
    behaviour: "Shows empty state before first write.",
    choices: "Keep reader pure to simplify tests.",
    feasibility: "Compatible with shipped layout decisions.",
  },
} as const

async function configureInitPhases(
  f: Awaited<ReturnType<typeof roundFixture>>,
  options: {
    readonly stem?: string
    readonly planFile?: string
    readonly pickerStatus?: "finished" | "failed"
    readonly pickerReason?: string | null
    readonly pickerNote?: string
    readonly pickerCommits?: readonly Record<string, unknown>[]
    readonly designerFailures?: Readonly<
      Partial<Record<"codex" | "claude", string>>
    >
  } = {},
) {
  const stem = options.stem ?? "fresh-topic"
  const planFile = options.planFile ?? `active/${stem}-widen.md`
  const codexTag = recordedTag("codex")
  const claudeTag = recordedTag("claude")
  const codexResult =
    options.designerFailures?.codex !== undefined
      ? {
          status: "failed",
          reason: options.designerFailures.codex,
          result: null,
        }
      : designA
  const claudeResult =
    options.designerFailures?.claude !== undefined
      ? {
          status: "failed",
          reason: options.designerFailures.claude,
          result: null,
        }
      : designB
  const pickerStatus = options.pickerStatus ?? "finished"
  const pickerFinal = {
    status: pickerStatus,
    reason:
      pickerStatus === "failed" ? (options.pickerReason ?? "Failed") : null,
    closingNote: options.pickerNote ?? "Picked and committed the initial plan.",
  }
  const defaultCommits =
    pickerStatus === "finished"
      ? [
          {
            cwd: f.planRoot,
            roundStamp: false,
            subject: `${stem}/init abh: add initial plan from requirements`,
            body: "opus high\n\n- Start in widening to settle one open shape question.",
            files: {
              [planFile]: `# Fresh topic\n\n## Decisions\n\nInitial design.\n`,
            },
          },
        ]
      : []
  const rollout = await recorded("codex-rollout.jsonl")
  f.phases["plan-design"] = {
    assistants: {
      codex: {
        stream: await phaseStream("codex", codexResult, "design-codex-session"),
        usage: {
          path: join(f.root, "rollout-design-codex-session.jsonl"),
          text: rollout,
        },
      },
      claude: {
        stream: await phaseStream(
          "claude",
          claudeResult,
          "design-claude-session",
        ),
      },
      gemini: {
        stream: await phaseStream("gemini", designB, "design-gemini-session"),
      },
    },
  }
  f.phases["plan-pick"] = {
    commits: options.pickerCommits ?? defaultCommits,
    assistants: {
      claude: {
        stream: await phaseStream("claude", pickerFinal, "pick-claude-session"),
      },
    },
  }
  await f.configure({ phases: f.phases })
  return { codexTag, claudeTag }
}

test("init runs designers independently from requirements, saves designs together, runs picker with statements and commits evidence", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const { codexTag, claudeTag } = await configureInitPhases(f)
  const reqB = join(f.roundRoot, "fresh-topic.requirements.codex.md")
  const reqA = join(f.roundRoot, "fresh-topic.requirements.claude.md")
  const stmtA = join(f.roundRoot, "fresh-topic.statements.claude.md")
  const otherReq = join(f.roundRoot, "fresh-topic-two.requirements.claude.md")
  await writeFile(reqB, "# Requirements B\n")
  await writeFile(reqA, "# Requirements A\n")
  await writeFile(stmtA, "# Original statement A\n")
  await writeFile(otherReq, "# Other topic\n")

  const events: ViewerEvent[] = []
  const runtime = {
    ...f.runtime,
    env: {
      ...f.runtime.env,
      COMMIT_AUDITOR: "stale",
      COMMIT_PHASES: "audit: stale high",
      COMMIT_FORM: "commit-abcdef/commit-audit",
    },
  }
  assert.equal(
    await runCommand(["init", "fresh-topic"], runtime, {
      ...f.options,
      viewer: { emit: (event) => events.push(event) },
      runId: () => "init-run-1",
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )

  const design1 = join(
    f.roundRoot,
    `fresh-topic-init-01-design-1.${codexTag}.md`,
  )
  const design2 = join(
    f.roundRoot,
    `fresh-topic-init-01-design-2.${claudeTag}.md`,
  )
  const log = await readFile(
    join(f.roundRoot, "fresh-topic-init-01.log"),
    "utf8",
  )
  for (const design of [designA, designB]) {
    for (const answer of Object.values(design.result))
      assert.ok(!log.includes(answer))
  }
  assert.ok(log.includes(`Designs saved:\n${design1}\n${design2}`))
  assert.ok(log.includes("Picked and committed the initial plan."))
  const design1Text = await readFile(design1, "utf8")
  const design2Text = await readFile(design2, "utf8")
  assert.match(design1Text, /^# Plan design 1 for fresh-topic/m)
  assert.match(
    design1Text,
    new RegExp(
      `- Designer: 1 \\(codex ${recordedSelections.codex.model} ${recordedSelections.codex.effort}, \`${codexTag}\`\\)`,
    ),
  )
  assert.match(
    design1Text,
    /- Requirements: fresh-topic\.requirements\.claude\.md, fresh-topic\.requirements\.codex\.md/,
  )
  assert.match(design1Text, /## 1\. Structure\n\nModule A owns the state\./)
  assert.match(design1Text, /## 4\. Feasibility\n\nUses existing Zod schemas/)
  assert.match(design2Text, /^# Plan design 2 for fresh-topic/m)
  assert.match(
    design2Text,
    /## 1\. Structure\n\nModule B splits reader and writer\./,
  )

  // Inspect phase prompts and environments: designers see only requirements;
  // picker sees requirements, statements and this call's designs; all clear
  // inherited commit-hook variables and run from planRoot.
  const prompts = await f.prompts()
  const designPrompts = prompts.filter((entry) =>
    entry.prompt.startsWith("Run the plan-design phase"),
  )
  const pickPrompts = prompts.filter((entry) =>
    entry.prompt.startsWith("Run the plan-pick phase"),
  )
  assert.equal(designPrompts.length, 2)
  assert.equal(pickPrompts.length, 1)
  for (const entry of designPrompts) {
    assert.equal(entry.auditor, "")
    assert.equal(entry.phases, "")
    assert.equal(entry.form, "")
    const parsed = JSON.parse(
      /^Phase arguments \(JSON array\): (.+)$/m.exec(entry.prompt)?.[1] ?? "[]",
    )
    assert.deepEqual(parsed, ["fresh-topic", [reqA, reqB]])
  }
  const pickArgs = JSON.parse(
    /^Phase arguments \(JSON array\): (.+)$/m.exec(
      pickPrompts[0].prompt,
    )?.[1] ?? "[]",
  )
  assert.deepEqual(pickArgs, [
    "fresh-topic",
    "abh",
    "opus high",
    [reqA, reqB],
    [stmtA],
    [design1, design2],
  ])
  assert.equal(pickPrompts[0].auditor, "")
  assert.equal(pickPrompts[0].phases, "")
  assert.equal(pickPrompts[0].form, "")

  const calls = (await f.calls()).filter(
    (call) =>
      call.args[0] === "exec" ||
      (call.args[0] === "-p" &&
        !call.args.includes("--no-session-persistence")),
  )
  assert.equal(calls.length, 3)
  for (const call of calls) assert.equal(call.cwd, f.planRoot)

  // Output summary and evidence commit.
  const visible = f.visible.join("\n")
  assert.ok(visible.includes(`Designs saved:\n${design1}\n${design2}`))
  assert.match(
    visible,
    /Committed [0-9a-f]{40}: fresh-topic\/init abh: add initial plan from requirements/,
  )
  assert.ok(
    visible.includes(`Plan: ${join(f.activeRoot, "fresh-topic-widen.md")}`),
  )
  assert.match(visible, /Plan init time \d+:\d{2}, run time \d+:\d{2}\./)
  assert.ok(visible.includes("Plan init finished."))
  assert.deepEqual(await evidencePending(f.evidenceRoot), [])
  assert.equal(
    (await evidenceSubjects(f.evidenceRoot))[0],
    "audit-round init fresh-topic",
  )

  // Viewer events include plan-design slots, design reports and plan-pick.
  assert.equal(events[0]?.type, "run-started")
  if (events[0]?.type === "run-started") {
    assert.equal(events[0].commandKind, "init")
    assert.equal(events[0].target, "fresh-topic")
    assert.deepEqual(events[0].continues, [])
  }
  const slotStarts = events.filter((event) => event.type === "slot-started")
  assert.deepEqual(
    slotStarts
      .map((event) => [event.slotKey, event.phase, event.auditor])
      .sort(),
    [
      ["plan-design 1", "plan-design", null],
      ["plan-design 2", "plan-design", null],
      ["plan-pick", "plan-pick", null],
    ],
  )
  const reportEvents = events.filter((event) => event.type === "report")
  assert.equal(reportEvents.length, 2)
  assert.deepEqual(
    reportEvents.map((event) => [
      event.kind,
      event.slotKey,
      event.path,
      event.content,
    ]),
    [
      ["design", "plan-design 1", design1, design1Text],
      ["design", "plan-design 2", design2, design2Text],
    ],
  )
  const finishedEvent = events.at(-1)
  assert.equal(finishedEvent?.type, "run-finished")
  if (finishedEvent?.type === "run-finished")
    assert.equal(finishedEvent.status, "finished")
})

test("run --fast keeps all designers and takes the picker's widening plan through close in one run", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    false,
    "plan",
    true,
  )
  const settings = structuredClone(testSettings)
  settings.planDesign.designers.push({
    assistant: "gemini",
    ...settings.defaults.gemini,
  })
  settings.coders[0].effort = "xhigh"
  const requirements = "fresh-topic.requirements.1.md"
  await writeFile(join(f.roundRoot, requirements), "# Requirements\n")
  f.phases.implement = {
    commits: [
      {
        cwd: f.repoRoot,
        subject: "fresh-topic/impl-1 obx feat(audit-round): implement fixture",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage: {
      path: join(f.root, "rollout-implementation-session.jsonl"),
      text: await codexImplementerUsage(),
    },
  }
  f.phases.close = {
    ...(f.phases.close as object),
    moves: [
      {
        from: join(f.activeRoot, "fresh-topic.md"),
        to: join(f.planRoot, "archive/fresh-topic/plan.md"),
        cwd: f.planRoot,
        subject: "fresh-topic/closed obh: archive the completed plan",
      },
    ],
  }
  await configureInitPhases(f, {
    pickerCommits: [
      {
        cwd: f.planRoot,
        roundStamp: false,
        subject: "fresh-topic/init abh: design the fixture",
        files: {
          "active/fresh-topic-widen.md": await readFile(
            join(f.activeRoot, "example.md"),
            "utf8",
          ),
        },
      },
    ],
  })

  const events: ViewerEvent[] = []
  assert.equal(
    await runCommand(["run", "fresh-topic.md", "--fast"], f.runtime, {
      ...f.options,
      settings,
      viewer: { emit: (event) => events.push(event) },
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.deepEqual(
    events
      .filter((event) => event.type === "run-started")
      .map((event) => [event.commandKind, event.target]),
    [["run", "fresh-topic"]],
  )
  assert.deepEqual(
    events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["init", "Widen 1", "Detail 1", "Step 1", "Audit S1", "Close"],
  )
  assert.equal(
    events.filter((event) => event.type === "run-finished").length,
    1,
  )
  const prompts = await f.prompts()
  assert.deepEqual(
    prompts
      .slice(0, 3)
      .map((call) => call.assistant)
      .sort(),
    ["claude", "codex", "gemini"],
  )
  assert.deepEqual(
    prompts.map((call) => /^Run the ([\w-]+) phase/.exec(call.prompt)?.[1]),
    [
      "plan-design",
      "plan-design",
      "plan-design",
      "plan-pick",
      "audit",
      "audit",
      "implement",
      "audit",
      "close",
    ],
  )
  const archive = join(f.evidenceRoot, "archive/fresh-topic")
  await access(join(archive, requirements))
  await access(join(archive, "fresh-topic-init-01.log"))
  assert.equal(
    (await readdir(archive)).filter((name) => name.includes("-init-01-design-"))
      .length,
    3,
  )
  assert.deepEqual(await evidencePending(f.evidenceRoot), [])
  assert.match(
    f.visible.join("\n"),
    /Run of fresh-topic finished: the plan is closed/,
  )
})

test("run retries a product question from requirements but continues from the plan after a committed pick", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const request = join(f.roundRoot, "fresh-topic.requirements.1.md")
  await writeFile(request, "# Requirements\n")
  const command = ["run", "fresh-topic", "--fast", "-v", "--plain"]
  await configureInitPhases(f, {
    pickerStatus: "failed",
    pickerReason: "Which action?",
  })
  assert.equal(await runCommand(command, f.runtime, f.options), 1)
  assert.match(f.visible.join("\n"), /Which action\?/)
  assert.ok(
    f.visible.join("\n").includes(`pnpm audit-round ${command.join(" ")}`),
  )
  assert.deepEqual(await evidencePending(f.evidenceRoot), [])

  await writeFile(request, "# Answered requirements\n")
  await configureInitPhases(f, {
    pickerStatus: "failed",
    pickerReason: "Lost the final response.",
    pickerCommits: [
      {
        cwd: f.planRoot,
        subject: "fresh-topic/init abh: start in detailing",
        files: { "active/fresh-topic.md": "# Settled plan\n" },
      },
    ],
  })
  assert.equal(await runCommand(command, f.runtime, f.options), 1)
  await access(join(f.roundRoot, "fresh-topic-init-02.log"))
  assert.deepEqual(await f.roundFiles(), [])
  f.phases.audit = {
    ...(f.phases.audit as object),
    result: {
      status: "failed",
      reason: "Stop at the first audit.",
      report: null,
    },
  }
  await f.configure({ phases: f.phases })
  assert.equal(await runCommand(command, f.runtime, f.options), 1)
  assert.match(f.visible.join("\n"), /starting the detailing series/)
  assert.deepEqual(
    (await f.prompts()).map(
      (call) => /^Run the ([\w-]+) phase/.exec(call.prompt)?.[1],
    ),
    [
      "plan-design",
      "plan-design",
      "plan-pick",
      "plan-design",
      "plan-design",
      "plan-pick",
      "audit",
    ],
  )
})

test("run stops before the first audit when the picker's commit is missing", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await writeFile(
    join(f.roundRoot, "fresh-topic.requirements.1.md"),
    "# Requirements\n",
  )
  await configureInitPhases(f, { pickerCommits: [] })
  assert.equal(
    await runCommand(["run", "fresh-topic"], f.runtime, f.options),
    1,
  )
  assert.match(f.visible.join("\n"), /left no active plan for fresh-topic/)
  assert.deepEqual(await f.roundFiles(), [])
})

test("init waits for every designer before saving, stops before picker on designer failure, and a second call passes only its own designs", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const req = join(f.roundRoot, "retry-topic.requirements.1.md")
  await writeFile(req, "# Requirements\n")

  // Call 1: designer 1 (codex) succeeds, designer 2 (claude) fails.
  const { codexTag, claudeTag } = await configureInitPhases(f, {
    stem: "retry-topic",
    designerFailures: { claude: "Usage limit hit" },
  })
  assert.equal(
    await runCommand(
      ["init", "retry-topic", "-v", "--plain"],
      f.runtime,
      f.options,
    ),
    1,
  )
  const call1Design1 = join(
    f.roundRoot,
    `retry-topic-init-01-design-1.${codexTag}.md`,
  )
  await access(call1Design1)
  const call1Log = await readFile(
    join(f.roundRoot, "retry-topic-init-01.log"),
    "utf8",
  )
  assert.match(call1Log, /^\[plan-design 1\] result: .*"status":"finished"/m)
  assert.match(
    call1Log,
    /^\[plan-design 2\] result: .*"reason":"Usage limit hit"/m,
  )
  assert.ok(call1Log.includes(`Designs saved:\n${call1Design1}`))
  const call1Prompts = await f.prompts()
  assert.equal(
    call1Prompts.filter((entry) =>
      entry.prompt.startsWith("Run the plan-pick phase"),
    ).length,
    0,
  )
  const call1Visible = f.visible.join("\n")
  assert.ok(call1Visible.includes(`Designs saved:\n${call1Design1}`))
  assert.ok(call1Visible.includes("[plan-design] failed: Usage limit hit"))
  assert.ok(call1Visible.includes("Session: design-claude-session"))
  assert.ok(
    call1Visible.includes(
      "Rerun: pnpm audit-round init retry-topic -v --plain",
    ),
  )
  assert.deepEqual(await evidencePending(f.evidenceRoot), [])

  // Call 2: both designers succeed; picker receives only call 02's designs while
  // call 01's design remains in the round folder as evidence.
  f.visible.length = 0
  await configureInitPhases(f, {
    stem: "retry-topic",
    planFile: "active/retry-topic.md",
  })
  assert.equal(
    await runCommand(["init", "retry-topic-widen.md"], f.runtime, f.options),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const call2Design1 = join(
    f.roundRoot,
    `retry-topic-init-02-design-1.${codexTag}.md`,
  )
  const call2Design2 = join(
    f.roundRoot,
    `retry-topic-init-02-design-2.${claudeTag}.md`,
  )
  await access(call1Design1)
  await access(call2Design1)
  await access(call2Design2)
  const allPrompts = await f.prompts()
  const pickPrompt = allPrompts.findLast((entry) =>
    entry.prompt.startsWith("Run the plan-pick phase"),
  )
  assert.ok(pickPrompt)
  const pickArgs = JSON.parse(
    /^Phase arguments \(JSON array\): (.+)$/m.exec(pickPrompt.prompt)?.[1] ??
      "[]",
  )
  assert.deepEqual(pickArgs, [
    "retry-topic",
    "abh",
    "opus high",
    [req],
    [],
    [call2Design1, call2Design2],
  ])
  assert.ok(f.visible.join("\n").includes("Plan init finished."))
})

test("init stops cleanly when picker returns an unresolved product choice", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await writeFile(
    join(f.roundRoot, "product-choice.requirements.claude.md"),
    "# Requirements\n",
  )
  await configureInitPhases(f, {
    stem: "product-choice",
    pickerStatus: "failed",
    pickerReason:
      "Should offline edits queue automatically or fail immediately?",
    pickerNote: "Option 1 queues offline edits; option 2 fails immediately.",
  })

  assert.equal(
    await runCommand(
      ["init", "product-choice", "-v", "--plain"],
      f.runtime,
      f.options,
    ),
    1,
  )
  const visible = f.visible.join("\n")
  assert.ok(
    visible.includes(
      "Option 1 queues offline edits; option 2 fails immediately.",
    ),
  )
  assert.ok(
    visible.includes(
      "[plan-pick] failed: Should offline edits queue automatically or fail immediately?",
    ),
  )
  assert.ok(visible.includes("Session: pick-claude-session"))
  assert.ok(
    visible.includes(
      "After standalone init, continue with: pnpm audit-round round product-choice",
    ),
  )
  assert.ok(
    visible.includes(
      "Otherwise resolve the blocker or answer the product question, then rerun: pnpm audit-round init product-choice -v --plain",
    ),
  )
  await assert.rejects(access(join(f.activeRoot, "product-choice.md")), {
    code: "ENOENT",
  })
  await assert.rejects(access(join(f.activeRoot, "product-choice-widen.md")), {
    code: "ENOENT",
  })
  assert.deepEqual(await evidencePending(f.evidenceRoot), [])
})

test("init fails when a finished picker leaves no committed init plan", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await writeFile(
    join(f.roundRoot, "missing-commit.requirements.1.md"),
    "# Requirements\n",
  )
  await configureInitPhases(f, {
    stem: "missing-commit",
    pickerStatus: "finished",
    pickerCommits: [],
  })

  assert.equal(
    await runCommand(["init", "missing-commit"], f.runtime, f.options),
    1,
  )
  assert.match(
    f.visible.join("\n"),
    /\[plan-pick\] failed: The finished plan-pick left no active plan for missing-commit/,
  )
})

test("init fails when a finished picker creates the plan without landing an init commit", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await writeFile(
    join(f.roundRoot, "wrong-commit.requirements.1.md"),
    "# Requirements\n",
  )
  await configureInitPhases(f, {
    stem: "wrong-commit",
    pickerStatus: "finished",
    pickerCommits: [
      {
        cwd: f.planRoot,
        roundStamp: false,
        subject: "wrong-commit/chat abh: wrong role",
        body: "opus high",
        files: { "active/wrong-commit.md": "# Wrong role\n" },
      },
    ],
  })

  assert.equal(
    await runCommand(["init", "wrong-commit"], f.runtime, f.options),
    1,
  )
  assert.match(
    f.visible.join("\n"),
    /\[plan-pick\] failed: The finished plan-pick landed no wrong-commit\/init commit/,
  )
})

test("init supports repeated designers without filename collisions", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await writeFile(
    join(f.roundRoot, "repeated.requirements.1.md"),
    "# Requirements\n",
  )
  const { claudeTag } = await configureInitPhases(f, { stem: "repeated" })
  const repeatedSettings = structuredClone(testSettings)
  repeatedSettings.planDesign = {
    designers: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "claude", model: "opus", effort: "high" },
    ],
    picker: { assistant: "claude", model: "opus", effort: "high" },
  }

  assert.equal(
    await runCommand(["init", "repeated"], f.runtime, {
      ...f.options,
      settings: repeatedSettings,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const files = (await readdir(f.roundRoot)).filter((name) =>
    name.startsWith("repeated-init-01-design-"),
  )
  assert.deepEqual(files.sort(), [
    `repeated-init-01-design-1.${claudeTag}.md`,
    `repeated-init-01-design-2.${claudeTag}.md`,
  ])
})

test("init refuses missing requirements, existing active plans and uncommitted target plan paths before starting assistants, while leaving unrelated staged work intact", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")

  // Other topics, statements and the old hyphenated name do not supply requirements.
  await writeFile(
    join(f.roundRoot, "lonely.statements.claude.md"),
    "# Statement\n",
  )
  await writeFile(
    join(f.roundRoot, "lonely-requirements.claude.md"),
    "# Old name\n",
  )
  await writeFile(
    join(f.roundRoot, "lonely-two.requirements.claude.md"),
    "# Other\n",
  )
  assert.equal(await runCommand(["init", "lonely"], f.runtime, f.options), 1)
  assert.match(
    f.errors.join("\n"),
    /No requirements files found for lonely .*expected lonely\.requirements\.<chat>\.md/,
  )

  // Existing active plan (`example` already exists in roundFixture).
  f.errors.length = 0
  await writeFile(
    join(f.roundRoot, "example.requirements.claude.md"),
    "# Requirements\n",
  )
  assert.equal(await runCommand(["init", "example"], f.runtime, f.options), 1)
  assert.match(f.errors.join("\n"), /An active plan already exists at/)

  // Staged deletion of a target plan path refuses before any assistant starts.
  f.errors.length = 0
  await writeFile(join(f.activeRoot, "deleted-topic.md"), "# Deleted topic\n")
  await execa("git", ["add", "active/deleted-topic.md"], { cwd: f.planRoot })
  await execa(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "deleted-topic/init abh: add plan",
    ],
    { cwd: f.planRoot },
  )
  await execa("git", ["rm", "-q", "active/deleted-topic.md"], {
    cwd: f.planRoot,
  })
  await writeFile(
    join(f.roundRoot, "deleted-topic.requirements.claude.md"),
    "# Requirements\n",
  )
  assert.equal(
    await runCommand(["init", "deleted-topic"], f.runtime, f.options),
    1,
  )
  assert.match(
    f.errors.join("\n"),
    /active\/deleted-topic\.md has staged changes/,
  )
  await execa("git", ["reset", "-q", "HEAD", "--", "active/deleted-topic.md"], {
    cwd: f.planRoot,
  })
  await execa("git", ["checkout", "--", "active/deleted-topic.md"], {
    cwd: f.planRoot,
  })

  // No assistant session or release check started for any preflight refusal.
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })

  // Unrelated staged changes in the plan checkout do NOT block init, do NOT
  // enter the init commit and stay staged afterwards.
  await writeFile(
    join(f.roundRoot, "staged-topic.requirements.claude.md"),
    "# Requirements\n",
  )
  await writeFile(join(f.planRoot, "unrelated.md"), "staged\n")
  await execa("git", ["add", "unrelated.md"], { cwd: f.planRoot })
  await configureInitPhases(f, { stem: "staged-topic" })
  assert.equal(
    await runCommand(["init", "staged-topic"], f.runtime, f.options),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const committedFiles = (
    await execa("git", ["show", "--name-only", "--format=", "HEAD"], {
      cwd: f.planRoot,
    })
  ).stdout
    .trim()
    .split("\n")
  assert.deepEqual(committedFiles, ["active/staged-topic-widen.md"])
  const stillStaged = (
    await execa("git", ["diff", "--cached", "--name-only"], {
      cwd: f.planRoot,
    })
  ).stdout
    .trim()
    .split("\n")
  assert.deepEqual(stillStaged, ["unrelated.md"])
})

test("runPlanInit saves all designs together only after the slowest designer finishes", async () => {
  const order: string[] = []
  let releaseFirst!: () => void
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  let markFirstStarted!: () => void
  const firstStarted = new Promise<void>((resolve) => {
    markFirstStarted = resolve
  })
  let markSecondDone!: () => void
  const secondDone = new Promise<void>((resolve) => {
    markSecondDone = resolve
  })
  const run = runPlanInit(
    {
      stem: "sync-check",
      requirements: ["/evidence/sync-check.requirements.1.md"],
      statements: [],
      call: 1,
      roundRoot: "/evidence",
    },
    {
      designers: [
        async () => {
          order.push("designer-1-started")
          markFirstStarted()
          await firstGate
          order.push("designer-1-done")
          return {
            status: "finished",
            sessionId: "d1",
            design: designA.result,
            writer: {
              assistant: "claude",
              model: "opus",
              effort: "high",
              tag: "abh",
            },
          }
        },
        async () => {
          order.push("designer-2-started")
          order.push("designer-2-done")
          markSecondDone()
          return {
            status: "finished",
            sessionId: "d2",
            design: designB.result,
            writer: {
              assistant: "gemini",
              model: "gemini-4-neon",
              effort: "xhigh",
              tag: "gbx",
            },
          }
        },
      ],
      writeDesign: async (path) => {
        order.push(`write:${path}`)
      },
      pick: async (paths) => {
        order.push(`pick:${paths.join(",")}`)
        return { status: "finished", sessionId: "p1" }
      },
      readPlanHead: async () => "abc123",
      verifyInit: async () => ({
        plan: "/plan/active/sync-check.md",
        commit: { sha: "def456", subject: "sync-check/init abh: init" },
      }),
    },
  )
  await Promise.all([firstStarted, secondDone])
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(order, [
    "designer-1-started",
    "designer-2-started",
    "designer-2-done",
  ])
  releaseFirst()
  const outcome = await run
  assert.equal(outcome.status, "finished")
  assert.deepEqual(order, [
    "designer-1-started",
    "designer-2-started",
    "designer-2-done",
    "designer-1-done",
    "write:/evidence/sync-check-init-01-design-1.abh.md",
    "write:/evidence/sync-check-init-01-design-2.gbx.md",
    "pick:/evidence/sync-check-init-01-design-1.abh.md,/evidence/sync-check-init-01-design-2.gbx.md",
  ])
})

test("init advances past an existing log that differs only in capitalisation", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await writeFile(join(f.roundRoot, "topic-init-01.log"), "prior call\n")
  await writeFile(
    join(f.roundRoot, "Topic.requirements.claude.md"),
    "# Requirements\n",
  )
  const { codexTag, claudeTag } = await configureInitPhases(f, {
    stem: "Topic",
  })
  const caseInsensitive = await access(join(f.roundRoot, "Topic-init-01.log"))
    .then(() => true)
    .catch(() => false)

  assert.equal(
    await runCommand(["init", "Topic"], f.runtime, f.options),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const expectedCall = caseInsensitive ? "02" : "01"
  await access(join(f.roundRoot, `Topic-init-${expectedCall}.log`))
  await access(
    join(f.roundRoot, `Topic-init-${expectedCall}-design-1.${codexTag}.md`),
  )
  await access(
    join(f.roundRoot, `Topic-init-${expectedCall}-design-2.${claudeTag}.md`),
  )
  assert.equal(
    await readFile(join(f.roundRoot, "topic-init-01.log"), "utf8"),
    "prior call\n",
  )
})

test("claimPlanInitLog advances past EEXIST when concurrent calls claim the same stem", async (t) => {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), "audit-round-init-log-")),
  )
  t.after(() => rm(folder, { recursive: true, force: true }))
  const claims = await Promise.all([
    claimPlanInitLog(folder, "topic"),
    claimPlanInitLog(folder, "topic"),
  ])
  assert.deepEqual(
    claims.map((claim) => claim.call).sort((a, b) => a - b),
    [1, 2],
  )
  assert.deepEqual(claims.map((claim) => claim.logPath).sort(), [
    join(folder, "topic-init-01.log"),
    join(folder, "topic-init-02.log"),
  ])
  const third = await claimPlanInitLog(folder, "topic")
  assert.equal(third.call, 3)
  assert.equal(third.logPath, join(folder, "topic-init-03.log"))
})
