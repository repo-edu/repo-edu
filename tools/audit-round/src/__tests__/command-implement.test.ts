import assert from "node:assert/strict"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { runCommand, testSettings } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { codexImplementerUsage, finishedPhase, phaseStream } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

test("the command launches the assigned implementer, verifies its share and writes the marker", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    false,
    false,
    false,
  )
  await commitFixture(
    f.planRoot,
    "example/ready: assign the coder\n\nCoder: codex gpt-5.6-sol xhigh",
  )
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
  await f.configure({ phases: f.phases })

  // Restarting a pending step without --resume starts both records afresh.
  const base = "example-impl-01-implement"
  const log = join(f.roundRoot, `${base}.log`)
  const transcript = join(f.roundRoot, `${base}.md`)
  await writeFile(log, "Abandoned attempt\n")
  await writeFile(transcript, "Abandoned attempt\n")
  assert.equal(
    await runCommand(["implement", "example"], f.runtime, f.options),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const implementer = (await f.prompts()).find((call) =>
    call.prompt.startsWith("Run the implement phase"),
  )
  assert.ok(implementer)
  assert.equal(implementer.assistant, "codex")
  assert.ok(implementer.args.includes("gpt-5.6-sol"))
  assert.ok(
    implementer.args.some((argument: string) => argument.includes("xhigh")),
  )
  assert.ok(
    implementer.prompt.includes(
      `Phase arguments (JSON array): ${JSON.stringify([
        join(f.activeRoot, "example.md"),
        1,
        ["repo-edu"],
        "gpt-5.6-sol",
        "xhigh",
      ])}`,
    ),
  )
  const subjects = (
    await execa("git", ["log", "-2", "--format=%s"], { cwd: f.repoRoot })
  ).stdout.split("\n")
  assert.deepEqual(subjects, [
    "example/implemented obx: complete the Repo Edu share",
    "example/impl-1 obx feat(audit-round): implement fixture",
  ])
  assert.equal(
    (
      await execa("git", ["show", "-s", "--format=%b", "HEAD"], {
        cwd: f.repoRoot,
      })
    ).stdout.trimEnd(),
    "gpt-5.6-sol xhigh",
  )
  const markdown = await readFile(transcript, "utf8")
  assert.match(markdown, /^# Implementation of example\.md, step 1/m)
  assert.match(markdown, /## implement \(codex, fresh\)/)
  assert.ok(markdown.includes(finishedPhase.closingNote))
  assert.doesNotMatch(markdown, /Abandoned attempt|\[implement\] prompt:/)
  assert.doesNotMatch(await readFile(log, "utf8"), /Abandoned attempt/)
  assert.deepEqual(
    (await readdir(f.activeRoot)).filter((name) => name.startsWith(base)),
    [],
  )
})

/** A two-step Repo Edu plan whose ready marker assigns the Codex coder. */
async function recoveryFixture(t: Parameters<typeof roundFixture>[0]) {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    false,
    false,
    false,
  )
  await writeFile(
    join(f.activeRoot, "example.md"),
    `# Example plan

## Implementation plan

1. **First step.** Hosted in Repo Edu.
2. **Second step.** Hosted in Repo Edu.

### Execution and audits

Audit ranges: 1-2.
`,
  )
  await commitFixture(
    f.planRoot,
    "example/ready: assign the coder\n\nCoder: codex gpt-5.6-sol xhigh",
  )
  const usage = {
    path: `${f.root}/rollout-implementation-session.jsonl`,
    text: await codexImplementerUsage(),
  }
  const failed = await phaseStream(
    "codex",
    {
      status: "failed",
      reason: "The stream disconnected.",
      closingNote: "Lost the stream.",
    },
    "implementation-session",
  )
  return { f, usage, failed }
}

test("a standalone recovery appends to both step files after a tag change and stops at its scope", async (t) => {
  const { f, usage, failed } = await recoveryFixture(t)
  f.phases.implement = { stream: failed, usage }
  await f.configure({ phases: f.phases })

  assert.equal(
    await runCommand(["implement", "example", "1"], f.runtime, f.options),
    1,
  )
  const printed = f.visible.join("\n")
  assert.match(printed, /Step 1 failed: The stream disconnected\./)
  assert.match(
    printed,
    /^Resume: pnpm audit-round implement example 1 --resume 1:implementation-session$/m,
  )
  assert.doesNotMatch(printed, /codex .*resume/)
  const log = join(f.roundRoot, "example-impl-01-implement.log")
  const failedLog = await readFile(log, "utf8")
  const transcript = join(f.roundRoot, "example-impl-01-implement.md")
  const failedTranscript = await readFile(transcript, "utf8")
  assert.match(failedTranscript, /Lost the stream\./)

  f.phases.implement = {
    commits: [
      {
        cwd: f.repoRoot,
        subject: "example/impl-1 obx feat(audit-round): first step",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage,
  }
  await f.configure({ phases: f.phases })
  f.visible.length = 0
  // Reclassifying the coder's release changes its capability tag, but the
  // recovery still appends to the files the failed turn wrote.
  const settings = structuredClone(testSettings)
  settings.strengthModels.codex.base = "another-base-model"
  assert.equal(
    await runCommand(
      ["implement", "example", "1", "--resume", "1:implementation-session"],
      f.runtime,
      { ...f.options, settings },
    ),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const implementers = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the implement phase"),
  )
  assert.equal(implementers.length, 2)
  const resumed = implementers[1]
  assert.match(resumed.prompt, /^Run the implement phase, .* resumed session\./)
  assert.doesNotMatch(resumed.prompt, /User reply/)
  // The ready marker's coder runs the resumed session, as it ran the fresh one.
  assert.ok(resumed.args.includes("gpt-5.6-sol"))
  assert.ok(resumed.args.some((argument: string) => argument.includes("xhigh")))
  assert.ok(resumed.args.includes("implementation-session"))
  assert.match(
    f.visible.join("\n"),
    /Implementation finished; no completion marker was due\./,
  )
  const subjects = (
    await execa("git", ["log", "--format=%s"], { cwd: f.repoRoot })
  ).stdout.split("\n")
  assert.equal(subjects[0], "example/impl-1 obx feat(audit-round): first step")
  const recovered = await readFile(log, "utf8")
  assert.ok(recovered.startsWith(failedLog))
  assert.match(
    recovered.slice(failedLog.length),
    /Implementation of example\.md, step 1, resuming session implementation-session/,
  )
  const recoveredTranscript = await readFile(transcript, "utf8")
  assert.ok(recoveredTranscript.startsWith(failedTranscript))
  const resumedText = recoveredTranscript.slice(failedTranscript.length)
  assert.match(resumedText, /resuming session implementation-session/)
  assert.match(resumedText, /## implement \(codex, resumed\)/)
  assert.ok(resumedText.includes(finishedPhase.closingNote))
})

test("a failure without a session prints no runner resume command", async (t) => {
  const { f } = await recoveryFixture(t)
  f.phases.implement = { stream: "", exitCode: 1 }
  await f.configure({ phases: f.phases })
  assert.equal(
    await runCommand(["implement", "example"], f.runtime, f.options),
    1,
  )
  const printed = f.visible.join("\n")
  assert.match(printed, /Step 1 failed:/)
  assert.doesNotMatch(printed, /Resume:/)
})

test("the resume option takes one step and session pair", async (t) => {
  const { f } = await recoveryFixture(t)
  for (const value of ["1", "0:session", "1:", "a:session", "1:two:parts"]) {
    f.errors.length = 0
    assert.equal(
      await runCommand(
        ["implement", "example", "--resume", value],
        f.runtime,
        f.options,
      ),
      2,
      value,
    )
    assert.match(f.errors.join("\n"), /Expected <step>:<session-id>/)
  }
})
