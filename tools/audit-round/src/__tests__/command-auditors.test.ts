import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { openRunFiles } from "../run-files.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { recordedFixStamp, recordedTag } from "./helpers.js"
import { roundFixture, shortCommit } from "./round-fixture.js"

test("an unavailable writer still prints the known session to the emergency channel", async (t) => {
  const f = await roundFixture(t)
  let failed = false
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "o"],
      f.runtime,
      {
        ...f.options,
        openFiles(paths) {
          const files = openRunFiles(paths)
          return {
            ...files,
            log(text) {
              if (text.includes("printf audit-round-probe")) failed = true
              if (failed) throw new Error("Disk full")
              files.log(text)
            },
          }
        },
      },
    ),
    1,
  )
  const errors = f.errors.join("\n")
  assert.match(errors, /^Session: audit-session$/m)
  assert.match(
    errors,
    /^Rerun: pnpm audit-round round example\.md 1 --auditor o$/m,
  )
})

test("a terminal failure during startup stops before any round file is created", async (t) => {
  const f = await roundFixture(t)
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "o"],
      f.runtime,
      {
        ...f.options,
        terminal: {
          ...f.options.terminal,
          write(text) {
            if (text === "claude update output")
              throw new Error("Update presentation failed")
            f.options.terminal.write(text)
          },
        },
      },
    ),
    1,
  )
  assert.equal((await f.calls()).length, 1)
  assert.deepEqual(await f.roundFiles(), [])
  assert.match(f.errors.join("\n"), /Update presentation failed/)
})

test("startup writes only to the terminal before the models table opens the run log", async (t) => {
  const f = await roundFixture(t)
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "o"],
      f.runtime,
      {
        ...f.options,
        openFiles(paths) {
          assert.ok(f.visible.includes("Checking claude updates..."))
          assert.ok(f.visible.includes("claude update output"))
          return openRunFiles(paths)
        },
      },
    ),
    0,
    f.errors.join("\n"),
  )
  const { log } = await f.records()
  assert.match(log, /^\n═{72}\nImplementation audit of /)
  assert.doesNotMatch(
    log,
    /Checking .* updates|claude update output|Codex is up to date/,
  )
})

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

test("a commit target accepts two explicit auditors and advances their shared scope", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "c")
  assert.equal(
    await runCommand(
      ["round-commits", "HEAD", "--auditor", "codex,claude"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const prompts = await f.prompts()
  const audits = prompts.filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["codex", "claude"],
  )
  assert.equal(
    prompts.some((call) => call.prompt.startsWith("Run the judge phase ")),
    false,
  )
  const secondArguments = /^Phase arguments \(JSON array\): (.+)$/m.exec(
    audits[1].prompt,
  )
  assert.ok(secondArguments)
  const [, secondGroup] = JSON.parse(secondArguments[1]) as [
    string,
    { commits: string[] },
  ]
  assert.equal(secondGroup.commits.length, 2)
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

test("auditor lists keep each entry's model and effort independent", async (t) => {
  const f = await roundFixture(t, "claude")
  await f.steps(3)
  const settings = structuredClone(testSettings)
  settings.implementationAudit.auditors = [
    { assistant: "claude", model: "pinned-claude", effort: "low" },
    { assistant: "codex", model: "pinned-codex", effort: "high" },
  ]
  assert.equal(
    await runCommand(
      [
        "round",
        "example.md",
        "2-3",
        "--auditor",
        " atx, obm, claude, otl ",
        "--no-watch",
      ],
      f.runtime,
      { ...f.options, settings },
    ),
    0,
    f.errors.join("\n"),
  )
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

test("argument errors and help start no assistant processes", async (t) => {
  const f = await roundFixture(t)
  for (const argv of [
    ["round-commits", "HEAD-2..HEAD", "--auditor", "codex,claude"],
    ["round-commits", "23674f", "--auditor", "codex,claude"],
    ["round-commits"],
    ["round-commits", "--auditor", "codex"],
    ["round-commits", "example.md"],
    ["round-commits", "HEAD--1"],
    ["round-commits", "HEAD", "3"],
    ["round", "example.md", "HEAD"],
    ["round", "example.md", "3-1"],
    ["round", "example.md", "0"],
    ["round", "example.md", "1", "--auditor", "other"],
    ["round", "example.md", "1", "--auditor", ""],
    ["round", "example.md", "1", "--auditor", ","],
    ["round", "example.md", "1", "--auditor", " , "],
    ["round", "example.md", "1", "--auditor", "codex,other"],
    // --first names one round, and --auditor already names the first.
    ["round", "example.md", "1", "--first", "codex,claude"],
    ["round", "example.md", "1", "--first", "other"],
    ["round", "example.md", "1", "--first", "codex", "--auditor", "claude"],
    ["round", "example.md", "--chain"],
    // A tag names its fields by letter, in order, and never asks for `u`.
    ["round", "example.md", "1", "--auditor", "claudex"],
    ["round", "example.md", "1", "--auditor", "xa"],
    ["round", "example.md", "1", "--auditor", "aux"],
    ["round", "example.md", "1", "--auditor", "atxx"],
    ["round", "example.md", "--chain", "extra", "3"],
    ["round", "example.md", "--unknown"],
    ["settle", "example", "extra"],
    ["ready", "example", "extra"],
    ["implement", "example", "1", "extra"],
    ["close", "example", "extra"],
    ["close", "example", "--aborted"],
    ["close", "example", "--aborted", " "],
    ["run"],
    ["run", "example", "extra"],
    ["run", "example", "--auditor", "codex"],
    ["run", "example", "--first", "codex"],
    ["run", "example", "--no-watch"],
    ["-v", "round", "example"],
    ["-v", "run", "example"],
    ["split", "unknown"],
    ["split", "run"],
    ["split", "design"],
    ["split", "try"],
    ["split", "try", "packages/missing/src/missing.ts"],
    ["split", "try", "packages/missing/src/missing.ts", "0"],
    ["split", "try", "packages/missing/src/missing.ts", "1", "2"],
    ["split", "try", "next"],
    ["split", "apply"],
    ["split", "apply", "packages/missing/src/missing.ts"],
    ["split", "apply", "packages/missing/src/missing.ts", "0"],
    ["split", "apply", "packages/missing/src/missing.ts", "1", "2"],
    ["split", "apply", "next"],
    ["split", "run", "packages/missing/src/missing.ts", "2"],
    ["split", "run", "next", "1", "2"],
    ["split", "design", "next", "1"],
    ["split", "pick", "next"],
    ["split", "-v", "print", "next"],
    ["split", "print", "next", "-v"],
    ["split", "print"],
    ["split", "print", "blocked"],
    ["split", "run", "next-blocked", "1", "2"],
    ["split", "design", "next-blocked", "1"],
    ["split", "pick", "packages/missing/src/missing.ts"],
    ["split", "pick", "packages/missing/src/missing.ts", "0"],
    // --models names the designers of a design and --model one picker.
    ["split", "design", "packages/missing/src/missing.ts", "--models", "nope"],
    ["split", "design", "packages/missing/src/missing.ts", "--models", ","],
    ["split", "design", "next", "--model", "atx"],
    ["split", "pick", "packages/missing/src/missing.ts", "1", "--model", "a,g"],
    ["split", "pick", "packages/missing/src/missing.ts", "1", "--models", "a"],
    ["split", "run", "next", "--models", "atx"],
    ["split", "try", "packages/missing/src/missing.ts", "1", "--model", "a"],
    ["split", "apply", "packages/missing/src/missing.ts", "1", "--model", "a"],
    ["split", "../outside.ts"],
    ["split", "packages/missing/src/missing.ts"],
    ["split", "run", "../outside.ts"],
    ["split", "run", "packages/missing/src/missing.ts"],
  ])
    assert.equal(await runCommand(argv, f.runtime, f.options), 2)
  assert.match(f.errors.join("\n"), /Auditor entry 2 \(other\): expected/)
  assert.match(f.errors.join("\n"), /Designer entry 1 \(nope\): expected/)
  assert.match(f.errors.join("\n"), /Expected at least one designer\./)
  assert.match(f.errors.join("\n"), /Expected one picker\./)
  for (const argv of [
    ["example"],
    ["commit-round", "8838c7", "--auditor", "abx"],
  ]) {
    assert.equal(await runCommand(argv, f.runtime, f.options), 2)
    assert.ok(f.errors.at(-1)?.includes(`unknown command '${argv[0]}'`))
  }
  // A bare command line, -h and --help all reach the same help.
  for (const argv of [
    [],
    ["-h"],
    ["--help"],
    ["run", "--help"],
    ["settle", "--help"],
    ["ready", "--help"],
    ["implement", "--help"],
    ["close", "--help"],
    ["round", "--help"],
    ["round-commits", "--help"],
    ["models", "--help"],
    ["replay", "--help"],
    ["disprove", "--help"],
    ["split", "--help"],
    ["plan", "--help"],
  ])
    assert.equal(await runCommand(argv, f.runtime, f.options), 0)
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  const visible = f.visible.join("\n")
  const roundForms = [
    "audit-round round [options]",
    "audit-round round [options] <stem>",
    "audit-round round [options] <stem> plan",
    "audit-round round [options] <stem> <step-scope>...",
  ]
  const commitForms = [
    "audit-round round-commits [options] <commits>",
    "audit-round round-commits [options] [<commits>] plan@<commits>",
  ]
  const splitForms = [
    "audit-round split run [options] <source>",
    "audit-round split run [options] (next | next-blocked) [n]",
    "audit-round split design [options] (<source> | next | next-blocked)",
    "audit-round split pick [options] (<source> | next | next-blocked) <number>...",
    "audit-round split try [options] (<source> | next | next-blocked) <number>",
    "audit-round split apply [options] (<source> | next | next-blocked) <number>",
    "audit-round split print (next | next-blocked) [n]",
  ]
  const rootForms = [
    "audit-round run [options] <stem>",
    ...roundForms,
    ...commitForms,
    "audit-round models [options]",
    "audit-round replay",
    "audit-round disprove [options] <stem> <target> <round> <finding> <reason>",
    "audit-round settle [stem]",
    "audit-round ready [stem]",
    "audit-round implement [options] <stem> [scope]",
    "audit-round close [options] [stem]",
    ...splitForms,
    "audit-round plan",
  ]
  for (const forms of [rootForms, roundForms, commitForms, splitForms]) {
    assert.ok(visible.includes(`Usage: ${forms.join("\n       ")}\n\n`))
  }
  const helpFor = (command: string) =>
    visible.split(`Usage: audit-round ${command} `)[1].split("Usage:")[0]
  assert.match(helpFor("round"), /\n {2}<step-scope>\n/)
  assert.doesNotMatch(helpFor("round"), /<commits>|plan@/)
  assert.match(helpFor("round-commits"), /\n {2}<commits>\n/)
  assert.doesNotMatch(helpFor("round-commits"), /<step-scope>|<stem>/)
  for (const form of [
    "split run <source>",
    "split run (next | next-blocked) [n]",
    "split design (<source> | next | next-blocked)",
    "split pick (<source> | next | next-blocked) <number>...",
    "split try (<source> | next | next-blocked) <number>",
    "split apply (<source> | next | next-blocked) <number>",
    "split print (next | next-blocked) [n]",
  ])
    assert.ok(helpFor("split").includes(`  ${form}`))
  for (const name of ["<stem>", "<step-scope>", "<commits>"])
    assert.ok(visible.includes(`\n  ${name}\n`))
  assert.match(visible, /<stem> alone\n +Before any step has landed/)
  assert.match(
    visible,
    /With no positional arguments\n +Select the active plan/,
  )
  assert.match(visible, /<stem> plan\n +Audit the plan document/)
  // Chats and the reopen step call the hidden commands; help shows what a user runs.
  assert.doesNotMatch(visible, /^\s+(episode|mark|ruling|answer)\s/m)
  for (const name of [
    "run",
    "models",
    "replay",
    "disprove",
    "settle",
    "ready",
    "implement",
    "close",
    "round",
    "round-commits",
    "plan",
  ])
    assert.match(visible, new RegExp(`^\\s+${name}\\s`, "m"))
  assert.match(visible, /--aborted <reason>/)
  assert.match(
    helpFor("models"),
    /--winners\s+include the ruling and ruler winner tables/,
  )
  assert.match(helpFor("models"), /--all\s+include the winner tables/)
  assert.match(
    helpFor("disprove"),
    /--vet\s+record that the finding stood as written/,
  )
  assert.match(
    helpFor("disprove"),
    /--revision <tag>\s+credit this vetter's revision of the finding/,
  )
  assert.match(
    helpFor("disprove"),
    /--vetters <tags>\s+credit these vetters' verdicts on the finding/,
  )
  assert.match(visible, /HEAD-<n>/)
  assert.match(visible, /assistant set in settings\.json\s+fixes/)
  assert.match(visible, /--auditor <selections>\s+auditors in round order/)
  assert.doesNotMatch(visible, /--chain/)
  assert.match(visible, /<effort>\s+l = low, m = medium, h = high, x = xhigh/)
  assert.match(
    visible,
    /default auditor is a listed auditor of the target work class's auditor\s+list in settings\.json/,
  )
  assert.doesNotMatch(
    visible,
    /audit pair|alternate default|member of the pair/,
  )
  assert.match(visible, /Auditor selection \(--auditor <selections>\):/)
  assert.match(visible, /Each entry runs\s+one round, from left to right/)
  assert.match(visible, /<assistant>\[<tier>\]\[<effort>\]/)
  assert.match(visible, /--auditor atx,obm/)
  assert.match(visible, /Round sequence:/)
  assert.match(visible, /Scope list \(2,3-5,6-7\):/)
  assert.match(visible, /<target>-queue\.md at the\s+active folder/)
  assert.match(visible, /Examples \(from either checkout\):/)
  assert.ok(visible.split("\n").every((line) => line.length <= 88))
  // Each command carries its own help.
  assert.doesNotMatch(visible, /^\s+help\b/m)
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
