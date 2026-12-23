import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { readPlanRoundData } from "../round-data-files.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { commitFixture, shortCommit } from "./git-fixture.js"
import { recordedFixStamp, recordedTag } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

for (const { auditor, tag, model, pin } of [
  {
    auditor: "codex",
    tag: "otx",
    model: "gpt-6-astra",
    pin: ["-m", "gpt-6-astra", "-c", "model_reasoning_effort=xhigh"],
  },
  {
    auditor: "claude",
    tag: "atx",
    model: "claude-fable-5-1",
    pin: ["--model", "claude-fable-5-1", "--effort", "xhigh"],
  },
  {
    auditor: "gemini",
    tag: "gbx",
    model: "gemini-4-neon",
    pin: ["--model", "gemini-4-neon-xhigh"],
  },
] as const) {
  test(`a full --auditor tag reaches the ${auditor} audit and its rebuttal alone`, async (t) => {
    const f = await roundFixture(t, auditor)
    await f.steps(3)
    const settings = structuredClone(testSettings)
    settings.implementationAudit.auditors = [
      { assistant: auditor, model: "pinned-auditor", effort: "medium" },
    ]
    assert.equal(
      await runCommand(
        ["round", "example.md", "3", "--auditor", tag],
        f.runtime,
        { ...f.options, settings },
      ),
      0,
      f.errors.join("\n"),
    )
    const invocations = await f.prompts()
    assert.deepEqual(
      invocations.map((call) => call.assistant),
      [auditor, "claude", auditor, "codex"],
    )
    // The audit and its fresh rebuttal both carry the override.
    for (const index of [0, 2])
      assert.ok(
        pin.every((argument) => invocations[index].args.includes(argument)),
        invocations[index].args.join(" "),
      )
    assert.equal(invocations[2].args.includes("resume"), false)
    assert.equal(invocations[2].args.includes("--resume"), false)
    assert.equal(invocations[2].args.includes("--conversation"), false)
    // The vet and the fix keep their own selections.
    for (const index of [1, 3])
      for (const value of [model, "xhigh"])
        assert.equal(
          invocations[index].args.some((arg: string) => arg.includes(value)),
          false,
          invocations[index].args.join(" "),
        )
    const { log } = await f.records()
    assert.match(
      log,
      new RegExp(`audit +${auditor} +${model} +extra high +--auditor`),
    )
    assert.match(log, /fix +codex +gpt-5\.6-sol +high +audit-round coders/)
    // The requested model and effort stay in the arguments above.
    // The fix receives the release and effort reported by each phase instead.
    assert.deepEqual(
      { phases: invocations[3].phases, auditor: invocations[3].auditor },
      {
        phases: recordedFixStamp(auditor),
        auditor: recordedTag(auditor),
      },
    )
  })
}

test("--auditor runs one round and ends without a series decision or queue file", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "b")
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "codex", "--no-watch"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["codex"],
  )
  assert.equal((await f.roundFiles()).length, 2)
  const stored = await readPlanRoundData(f.roundRoot, "example")
  assert.equal(stored.implementation?.length, 1)
  assert.equal(stored.implementation?.[0].status, "finished")
  assert.equal(stored.implementation?.[0].answer, null)
  await assert.rejects(
    readFile(join(f.roundRoot, "example-impl-audit-01..01-queue.md")),
    { code: "ENOENT" },
  )
})

for (const auditor of ["codex", "claude"] as const) {
  test(`--auditor ${auditor} selects the defaults for audit and rebuttal despite listed auditors`, async (t) => {
    const f = await roundFixture(t, auditor)
    const settings = structuredClone(testSettings)
    settings.implementationAudit.auditors = [
      { assistant: auditor, model: "pinned-auditor", effort: "low" },
    ]
    settings.coders = [
      {
        assistant: "codex",
        model: "pinned-fix",
        effort: "medium",
      },
    ]
    assert.equal(
      await runCommand(
        ["round", "example.md", "1", "--auditor", auditor],
        f.runtime,
        {
          ...f.options,
          settings,
        },
      ),
      0,
      f.errors.join("\n"),
    )
    const prompts = await f.prompts()
    for (const phase of ["audit", "rebut"]) {
      const call = prompts.find((call) =>
        call.prompt.startsWith(`Run the ${phase} phase `),
      )
      assert.ok(call)
      assert.equal(call.assistant, auditor)
      for (const argument of auditor === "codex"
        ? ["-m", "gpt-5.6-sol", "-c", "model_reasoning_effort=high"]
        : ["--model", "opus", "--effort", "high"])
        assert.ok(call.args.includes(argument), call.args.join(" "))
      assert.equal(call.args.includes("pinned-auditor"), false)
    }
    const fix = prompts.find((call) =>
      call.prompt.startsWith("Run the fix phase "),
    )
    assert.ok(fix?.args.includes("pinned-fix"))
    assert.ok(fix?.args.includes("model_reasoning_effort=medium"))
    const { log, transcript } = await f.records()
    for (const phase of ["audit", "rebut"])
      assert.match(
        log,
        new RegExp(
          `${phase} +${auditor} +${auditor === "claude" ? "opus" : "gpt-5.6-sol"} +high +--auditor`,
        ),
      )
    assert.ok(
      transcript.endsWith(`-1-round.${auditor === "claude" ? "a" : "o"}bh.md`),
    )
  })
}

test("--auditor keeps each call's model and effort independent", async (t) => {
  const f = await roundFixture(t, "claude")
  await f.steps(3)
  const settings = structuredClone(testSettings)
  settings.implementationAudit.auditors = [
    { assistant: "claude", model: "pinned-claude", effort: "low" },
    { assistant: "codex", model: "pinned-codex", effort: "high" },
  ]
  for (const selection of ["atx", "obm", "claude", "otl"]) {
    assert.equal(
      await runCommand(
        ["round", "example.md", "2-3", "--auditor", selection, "--no-watch"],
        f.runtime,
        { ...f.options, settings },
      ),
      0,
      f.errors.join("\n"),
    )
  }
  const prompts = await f.prompts()
  const expected = [
    {
      assistant: "claude",
      pin: ["--model", "claude-fable-5-1", "--effort", "xhigh"],
    },
    {
      assistant: "codex",
      pin: ["-m", "gpt-5.6-sol", "-c", "model_reasoning_effort=medium"],
    },
    { assistant: "claude", pin: ["--model", "opus", "--effort", "high"] },
    {
      assistant: "codex",
      pin: ["-m", "gpt-6-astra", "-c", "model_reasoning_effort=low"],
    },
  ]
  for (const phase of ["audit", "rebut"]) {
    const calls = prompts.filter((call) =>
      call.prompt.startsWith(`Run the ${phase} phase `),
    )
    assert.deepEqual(
      calls.map((call) => call.assistant),
      expected.map((entry) => entry.assistant),
    )
    for (const [index, call] of calls.entries()) {
      for (const arg of expected[index].pin)
        assert.ok(call.args.includes(arg), call.args.join(" "))
      assert.equal(call.args.includes("pinned-claude"), false)
      assert.equal(call.args.includes("pinned-codex"), false)
    }
  }
  // The vet and the fix keep their own selections whatever the entry named.
  for (const phase of ["vet", "fix"]) {
    for (const call of prompts.filter((call) =>
      call.prompt.startsWith(`Run the ${phase} phase `),
    )) {
      for (const value of [
        "claude-fable-5-1",
        "gpt-6-astra",
        "xhigh",
        "medium",
        "low",
      ])
        assert.equal(
          call.args.some((arg: string) => arg.includes(value)),
          false,
          call.args.join(" "),
        )
    }
  }
  // The class's panel vets every round, whoever audited it.
  assert.deepEqual(
    prompts
      .filter((call) => call.prompt.startsWith("Run the vet phase "))
      .map((call) => call.assistant),
    ["claude", "claude", "claude", "claude"],
  )
  assert.equal((await f.roundFiles()).length, 8)
  assert.doesNotMatch(f.visible.join("\n"), /\[glance\]|\[watch\]/)
})

for (const auditor of ["codex", "claude"] as const) {
  test(`${auditor} commit audit preserves its target and finishes without a watch`, async (t) => {
    const f = await roundFixture(t, auditor, "repo-edu", false, "b", true)
    await execa("git", ["init", "--quiet"], { cwd: f.repoRoot })
    await execa(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "--allow-empty",
        "-m",
        "Fixture",
      ],
      { cwd: f.repoRoot },
    )
    const head = await shortCommit(f.repoRoot, "HEAD")
    const commits = auditor === "codex" ? ["HEAD-2..HEAD"] : ["HEAD-1", "HEAD"]
    const back = (n: number) => shortCommit(f.repoRoot, `HEAD~${n}`)
    const full = async (revision: string) =>
      (await execa("git", ["rev-parse", revision], { cwd: f.repoRoot })).stdout
    const group = {
      repository: "repo-edu",
      references: commits,
      startingHead: head,
      commits:
        auditor === "codex"
          ? await Promise.all(["HEAD~2", "HEAD~1", "HEAD"].map(full))
          : await Promise.all(["HEAD~1", "HEAD"].map(full)),
      shortReferences:
        auditor === "codex"
          ? [`${await back(2)}..${await back(0)}`]
          : [await back(1), await back(0)],
    }
    const auditGroup = { ...group, originalCommits: group.commits }
    assert.equal(
      await runCommand(
        [
          "round-commits",
          ...commits,
          "--auditor",
          auditor === "codex" ? "o" : "a",
        ],
        f.runtime,
        f.options,
      ),
      0,
      f.errors.join("\n"),
    )
    const { log, markdown, transcript } = await f.records()
    assert.ok(
      log.includes(
        `Phase arguments (JSON array): ${JSON.stringify([f.report, auditGroup])}`,
      ),
    )
    assert.ok(
      markdown.startsWith(`# Commit audit of ${commits.join(" ")} (round 1)\n`),
    )
    assert.ok(
      transcript.includes(
        `commit-${group.commits[0].slice(0, 6)}..${group.commits.at(-1)?.slice(0, 6)}`,
      ),
    )
    const vetTag = basename(f.vet).split(".").at(-2)
    for (const phase of ["audit", `vet ${vetTag}`, "rebut", "fix"])
      assert.ok(log.includes(`[${phase}] finished`))
    assert.doesNotMatch(log, /\[(?:glance|watch)\]|watch +codex|Chained round/)
    const invocations = (await f.calls()).filter(
      (call) =>
        call.args[0] === "exec" ||
        (call.args[0] === "-p" &&
          !call.args.includes("--no-session-persistence")),
    )
    assert.equal(invocations.length, 4)
  })
}

test("one supplied configuration controls auditor phase arguments and output tags", async (t) => {
  const f = await roundFixture(t, "claude", "repo-edu", false, null, true)
  await f.steps(3)
  const settings = structuredClone(testSettings)
  settings.defaults.claude = { model: "chosen-auditor", effort: "low" }
  settings.implementationAudit.watch = {
    assistant: "codex",
    model: "chosen-watch",
    effort: "medium",
  }
  settings.strengthModels.codex.top = "chosen-watch"
  assert.equal(
    await runCommand(
      ["round", "example.md", "3", "--auditor", "a"],
      f.runtime,
      {
        ...f.options,
        settings,
      },
    ),
    0,
  )
  const { log, transcript } = await f.records()
  assert.ok(transcript.endsWith("-1-round.aul.md"))
  assert.match(log, /audit +claude +chosen-auditor +low +audit-round defaults/)
  assert.match(
    log,
    /watch +codex +chosen-watch +medium +audit-round implementation watch/,
  )
  assert.doesNotMatch(log, /watch-edit/)
  const watchCall = (await f.prompts()).find(
    (call) =>
      call.assistant === "codex" && /^Run the watch phase /.test(call.prompt),
  )
  assert.ok(watchCall.args.includes("chosen-watch"))
  assert.ok(watchCall.args.includes("model_reasoning_effort=medium"))
  assert.ok(watchCall.prompt.includes("Phase arguments (JSON array): []"))
  assert.doesNotMatch(watchCall.prompt, /-9-watch\.otm\.md/)
})

for (const route of [
  "pre-ready plan",
  "post-ready plan",
  "implementation",
  "named commit",
] as const) {
  test(`${route} selects its fixer from the planning fixer, the ready assignment or the first coder`, async (t) => {
    const planning = route.endsWith("plan")
    const f = await roundFixture(
      t,
      "codex",
      planning ? "plan" : "repo-edu",
      false,
      null,
      false,
      planning ? "plan" : "repo-edu",
    )
    const settings = structuredClone(testSettings)
    settings.planningAudit.fixer = {
      assistant: "claude",
      model: "claude-planner",
      effort: "medium",
    }
    settings.coders = [
      { assistant: "claude", model: "claude-first", effort: "low" },
      { assistant: "codex", model: "codex-assigned", effort: "xhigh" },
    ]
    if (route === "post-ready plan" || route === "implementation")
      await commitFixture(
        f.planRoot,
        "example/ready: declare the plan ready for implementation\n\nCoder: codex codex-assigned xhigh",
      )
    const target = {
      "pre-ready plan": ["round", "example.md", "plan"],
      "post-ready plan": ["round", "example.md", "plan"],
      implementation: ["round", "example.md", "1"],
      "named commit": ["round-commits", "HEAD"],
    }[route]
    assert.equal(
      await runCommand([...target, "--auditor", "o", "--no-watch"], f.runtime, {
        ...f.options,
        settings,
      }),
      0,
      f.errors.join("\n"),
    )
    const fix = (await f.prompts()).find((call) =>
      call.prompt.startsWith("Run the fix phase"),
    )
    assert.ok(fix)
    // A planning round fixes on the planning fixer before and after ready.
    const expected = planning
      ? { assistant: "claude", model: "claude-planner", effort: "medium" }
      : route === "implementation"
        ? { assistant: "codex", model: "codex-assigned", effort: "xhigh" }
        : { assistant: "claude", model: "claude-first", effort: "low" }
    assert.equal(fix.assistant, expected.assistant)
    assert.ok(fix.args.includes(expected.model), fix.args.join(" "))
    assert.ok(
      fix.args.some((argument: string) => argument.includes(expected.effort)),
      fix.args.join(" "),
    )
  })
}
