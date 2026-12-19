import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { split } from "shellwords"
import { runAssistantPhase } from "../assistant.js"
import { observedOutput, type PhaseOutput } from "../feedback.js"
import { interactiveArguments, recoveryCommand } from "../requests.js"
import { input } from "./assistant-fixture.js"
import { pinned } from "./configured-runner.js"
import { finishedFix, fixture, phaseStream, testContext } from "./helpers.js"

for (const assistant of ["claude", "codex"] as const) {
  for (const problem of [
    "process",
    "malformed",
    "incomplete",
    "write",
    "assistant",
    "session",
  ] as const) {
    test(`${assistant} stops on ${problem} failure and releases its process and output`, async (t) => {
      const f = await fixture(t)
      let stream = await phaseStream(assistant, finishedFix)
      if (problem === "malformed") stream += "invalid JSON\n"
      if (problem === "incomplete")
        stream = stream
          .split("\n")
          .filter(
            (line) =>
              !line.includes('"type":"result"') &&
              !line.includes('"type":"turn.completed"'),
          )
          .join("\n")
      if (problem === "assistant")
        stream = stream
          .trimEnd()
          .split("\n")
          .map((line) => {
            const record = JSON.parse(line)
            if (record.type === "result") record.is_error = true
            if (record.type === "turn.completed") {
              record.type = "turn.failed"
              record.error = { message: "Assistant failed" }
            }
            return JSON.stringify(record)
          })
          .join("\n")
      if (problem === "session")
        stream = stream.replaceAll('"test-session"', '""')
      await f.configure({
        stream,
        exitCode: problem === "process" ? 7 : 0,
        wait: problem === "malformed" || problem === "write",
      })
      const output: PhaseOutput =
        problem === "write"
          ? {
              start: async (input, prompt) => ({
                ...(await f.output.start(input, prompt)),
                observe: async () => {
                  throw new Error("Required log write failed")
                },
              }),
            }
          : f.output
      const result = await runAssistantPhase(
        input(assistant, f.root),
        output,
        f.runtime,
      )
      assert.equal(result.status, "failed")
      assert.equal(f.releases(), 1)
      const [call] = await f.calls()
      assert.throws(() => process.kill(call.pid, 0), { code: "ESRCH" })
      assert.equal(f.finishes.length, 0)
    })
  }

  test(`${assistant} preserves a resumed identity when the assistant fails before reporting it`, async (t) => {
    const f = await fixture(t, { exitCode: 7 })
    await writeFile(join(f.root, "rollout-prior-session.jsonl"), "old data\n")
    const result = await runAssistantPhase(
      {
        ...input(assistant, f.root),
        sessionId: "prior-session",
        rulingReply: "Apply the corrections.",
      },
      f.output,
      f.runtime,
    )
    assert.equal(result.status, "failed")
    assert.equal(result.sessionId, "prior-session")
    const [call] = await f.calls()
    if (assistant === "codex")
      assert.deepEqual(call.args.slice(0, 9), [
        "exec",
        "--approve-for-me",
        "-m",
        "gpt-5.6-sol",
        "-c",
        "model_reasoning_effort=high",
        "resume",
        "--json",
        "--output-schema",
      ])
    else {
      assert.deepEqual(call.args.slice(0, 3), [
        "-p",
        "--resume",
        "prior-session",
      ])
      assert.equal(
        call.args[call.args.indexOf("--permission-mode") + 1],
        "auto",
      )
    }
    if (assistant === "codex")
      assert.deepEqual(call.args.slice(-2), ["prior-session", "-"])
  })

  test(`${assistant} quotes the manual recovery invocation`, async (t) => {
    const f = await fixture(t)
    const session = {
      assistant,
      model: pinned(assistant),
      sessionId: "fix-session",
      ...testContext(f.root),
    }
    const args = interactiveArguments(session)
    assert.deepEqual(split(recoveryCommand(session)), [
      "cd",
      f.root,
      "&&",
      assistant,
      ...args,
    ])
    if (assistant === "codex") {
      assert.deepEqual(args, [
        "-m",
        "gpt-5.6-sol",
        "-c",
        "model_reasoning_effort=high",
        "resume",
        "--approve-for-me",
        "fix-session",
      ])
    } else {
      assert.deepEqual(args.slice(0, 2), ["--resume", "fix-session"])
      assert.equal(args[args.indexOf("--permission-mode") + 1], "auto")
    }
  })
}

test("a rejected required final write fails after the child has ended", async (t) => {
  const f = await fixture(t, {
    stream: await phaseStream("claude", finishedFix),
  })
  const result = await runAssistantPhase(
    input("claude", f.root),
    {
      start: async (input, prompt) => ({
        ...(await f.output.start(input, prompt)),
        finish: async () => {
          throw new Error("Markdown write failed")
        },
      }),
    },
    f.runtime,
  )
  assert.deepEqual(result, {
    status: "failed",
    sessionId: "test-session",
    reason: "Markdown write failed",
  })
  assert.equal(f.releases(), 1)
})

for (const [assistant, start] of [
  ["claude", { type: "system", subtype: "init", session_id: "test-session" }],
  ["codex", { type: "thread.started", thread_id: "test-session" }],
] as const) {
  test(`Ctrl-C stops ${assistant} and reports only the interruption reason`, async (t) => {
    const f = await fixture(t, {
      stream: `${JSON.stringify(start)}\n`,
      wait: true,
    })
    const abort = new AbortController()
    const output = observedOutput(f.output, () =>
      abort.abort(new Error("Interrupted")),
    )
    const result = await runAssistantPhase(input(assistant, f.root), output, {
      ...f.runtime,
      signal: abort.signal,
    })
    assert.deepEqual(result, {
      status: "failed",
      sessionId: "test-session",
      reason: "Interrupted",
    })
    assert.equal(f.releases(), 1)
    const [call] = await f.calls()
    assert.throws(() => process.kill(call.pid, 0), { code: "ESRCH" })
    // Windows terminates the process without running its signal handler.
    if (process.platform !== "win32")
      assert.equal(await readFile(join(f.root, "stopped"), "utf8"), "SIGTERM")
  })
}
