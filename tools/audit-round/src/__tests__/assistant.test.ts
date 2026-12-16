import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { runAssistantPhase } from "../assistant.js"
import { decodeClaude } from "../claude.js"
import { auditScope, input } from "./assistant-fixture.js"
import {
  type Assistant,
  assistants,
  type PhaseInput,
  pinned,
} from "./configured-runner.js"
import {
  finishedFix,
  fixture,
  phaseStream,
  recorded,
  testContext,
} from "./helpers.js"

const auditResult = {
  status: "finished",
  reason: null,
  report: { opening: "Résumé complete", findings: [], settling: null },
}

test("a Codex child that prints a reconnect notice and then completes its turn finishes the phase", async (t) => {
  const f = await fixture(t)
  const notice =
    "Reconnecting... 2/5 (Selected model is at capacity. Please try a different model.)"
  const lines = (await phaseStream("codex", finishedFix)).trimEnd().split("\n")
  lines.splice(1, 0, JSON.stringify({ type: "error", message: notice }))
  await f.configure({
    stream: `${lines.join("\n")}\n`,
    usage: {
      path: join(f.root, "rollout-test-session.jsonl"),
      text: await recorded("codex-rollout.jsonl"),
    },
  })
  const result = await runAssistantPhase(
    input("codex", f.root),
    f.output,
    f.runtime,
  )
  assert.deepEqual(result, {
    status: "finished",
    settling: null,
    sessionId: "test-session",
  })
  assert.ok(
    f.feedback.some(
      (event) => event.type === "diagnostic" && event.text === notice,
    ),
  )
})

test("Claude compact boundaries become phase feedback", () => {
  assert.deepEqual(
    decodeClaude({ type: "system", subtype: "compact_boundary" }),
    [{ type: "compaction" }],
  )
})

test("Claude's empty closing result of no turns is not a turn", () => {
  assert.deepEqual(
    decodeClaude({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 0,
      result: "",
      modelUsage: {},
    }),
    [],
  )
})

test("a watch returns its document and grade", async (t) => {
  const f = await fixture(t)
  const final = {
    status: "finished",
    reason: null,
    result: {
      document: "# Example: trajectory watch\n\nGrounded evidence.",
      grade: "amber",
    },
  }
  await f.configure({ stream: await phaseStream("claude", final) })
  const result = await runAssistantPhase(
    {
      phase: "watch",
      assistant: "claude",
      model: pinned("claude"),
      ...testContext(f.root),
      arguments: [],
      evidence: "{}",
      sessionId: null,
    },
    f.output,
    f.runtime,
  )
  assert.deepEqual(result, {
    status: "finished",
    sessionId: "test-session",
    document: "# Example: trajectory watch\n\nGrounded evidence.",
    grade: "amber",
  })
})

test("Claude reports the last turn's text when a background wake-up adds turns", async (t) => {
  const f = await fixture(t)
  const report = join(f.root, "audit.md")
  const lines = (await phaseStream("claude", auditResult)).trim().split("\n")
  const last = lines.findLastIndex((line) => line.includes('"type":"result"'))
  const closing = JSON.parse(lines[last])
  const waiting = JSON.stringify({
    ...closing,
    num_turns: 1,
    structured_output: undefined,
    result: "Waiting for the probe sleep.",
  })
  const empty = JSON.stringify({ ...closing, num_turns: 0, result: "" })
  lines.splice(last, 1, waiting, lines[last], empty)
  await f.configure({ stream: `${lines.join("\n")}\n` })
  const result = await runAssistantPhase(
    {
      phase: "audit",
      reportScope: auditScope,
      assistant: "claude",
      model: pinned("claude"),
      ...testContext(f.root),
      arguments: [report, "example.md"],
      sessionId: null,
    },
    f.output,
    f.runtime,
  )
  assert.equal(result.status, "finished")
  assert.match(await readFile(report, "utf8"), /Résumé complete/)
})

const uncheckedDenials = [
  {
    tool_name: "Bash",
    tool_use_id: "toolu_two",
    tool_input: {
      command: "cd /repo && date > two.txt",
      description: "Write the date",
    },
    auto_mode_unchecked: "no_verdict",
  },
  {
    tool_name: "Bash",
    tool_use_id: "toolu_three",
    tool_input: {
      command: "date > three.txt; ls",
      description: "Write the date and list",
    },
    auto_mode_unchecked: "no_verdict",
  },
]

for (const { ending, exitCode, cleanTurnAfter, finished } of [
  {
    ending: "finishes when Claude exits with the code that turn named",
    exitCode: 1,
    cleanTurnAfter: false,
    finished: true,
  },
  {
    ending: "fails when Claude exits with another code",
    exitCode: 7,
    cleanTurnAfter: false,
    finished: false,
  },
  {
    ending: "fails on that exit code when a clean turn followed",
    exitCode: 1,
    cleanTurnAfter: true,
    finished: false,
  },
] as const) {
  test(`a Claude phase whose answering turn left calls unchecked by auto mode ${ending}`, async (t) => {
    const f = await fixture(t)
    const lines = (await phaseStream("claude", finishedFix))
      .trimEnd()
      .split("\n")
    const last = lines.findLastIndex((line) => line.includes('"type":"result"'))
    const clean = lines[last]
    const marked = JSON.stringify({
      ...JSON.parse(clean),
      is_error: true,
      errors: [
        "Auto mode could not check some actions Claude tried, so they did not run: Bash (2 calls). To run them, try again or use another permission mode. [auto_mode_unchecked]",
      ],
      permission_denials: uncheckedDenials,
    })
    lines.splice(last, 1, marked, ...(cleanTurnAfter ? [clean] : []))
    await f.configure({ stream: `${lines.join("\n")}\n`, exitCode })
    const result = await runAssistantPhase(
      input("claude", f.root),
      f.output,
      f.runtime,
    )
    assert.deepEqual(
      f.feedback.flatMap((event) =>
        event.type === "diagnostic" ? [event.text] : [],
      ),
      [
        "Auto mode could not check this call, so it did not run: Bash cd /repo && date > two.txt",
        "Auto mode could not check this call, so it did not run: Bash date > three.txt; ls",
      ],
    )
    if (finished) {
      assert.deepEqual(result, {
        status: "finished",
        settling: null,
        sessionId: "test-session",
      })
      return
    }
    assert.match(
      result.status === "failed" ? result.reason : "",
      new RegExp(`exit code ${exitCode}`),
    )
  })
}

async function recordedTokenUpdate(assistant: Assistant, recording: string) {
  if (assistant === "claude") {
    // Each turn's result carries the session total so far; the newest stands.
    const result = (await recorded(`${recording}.jsonl`))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((event) => event.type === "result" && event.num_turns > 0)
      .at(-1)
    assert.ok(result?.modelUsage)
    return {
      kind: "models" as const,
      models: Object.entries(result.modelUsage).map(([model, value]) => {
        const usage = value as {
          inputTokens: number
          cacheReadInputTokens: number
          cacheCreationInputTokens: number
          outputTokens: number
        }
        return {
          model,
          input:
            usage.inputTokens +
            usage.cacheReadInputTokens +
            usage.cacheCreationInputTokens,
          cached: usage.cacheReadInputTokens,
          output: usage.outputTokens,
        }
      }),
    }
  }
  if (assistant === "gemini") {
    const result = (await recorded(`${recording}.jsonl`))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line))
      .findLast((event) => event.event === "result")
    const usage = result?.result.usage
    assert.ok(usage)
    return {
      kind: "selected-model" as const,
      tokens: {
        input: usage.input_tokens + usage.cache_read_tokens,
        cached: usage.cache_read_tokens,
        output: usage.output_tokens,
      },
    }
  }
  const rollout = recording.endsWith("-resume")
    ? "codex-rollout-resume.jsonl"
    : "codex-rollout.jsonl"
  const total = (await recorded(rollout))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).payload?.info?.total_token_usage)
    .filter(Boolean)
    .at(-1)
  assert.ok(total)
  return {
    kind: "selected-model" as const,
    tokens: {
      input: total.input_tokens,
      cached: total.cached_input_tokens,
      output: total.output_tokens,
    },
  }
}

async function recordedCodexContexts(recording: string): Promise<number[]> {
  return (await recorded(recording))
    .trim()
    .split("\n")
    .map(
      (line) => JSON.parse(line).payload?.info?.last_token_usage?.input_tokens,
    )
    .filter((tokens): tokens is number => typeof tokens === "number")
}

async function recordedCodexModel(recording: string): Promise<string> {
  const selection = (await recorded(recording))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((event) => event.type === "turn_context")?.payload
  assert.equal(typeof selection?.model, "string")
  return selection.model
}

/**
 * The closing notes of the messages Codex recorded before its last one. A new
 * recording words them anew, so the test reads them instead of copying them.
 */
async function recordedCodexEarlyNotes(): Promise<string[]> {
  return (await recorded("codex.jsonl"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter(
      (event) =>
        event.type === "item.completed" && event.item.type === "agent_message",
    )
    .slice(0, -1)
    .map((event) => JSON.parse(event.item.text).closingNote)
}

for (const assistant of ["claude", "codex"] as const) {
  test(`${assistant} saves only completed final report text and retains write failures`, async (t) => {
    const f = await fixture(t)
    const report = join(f.root, "audit.md")
    await writeFile(
      join(f.root, "rollout-test-session.jsonl"),
      await recorded("codex-rollout.jsonl"),
    )
    const phase: PhaseInput<"audit"> = {
      phase: "audit",
      reportScope: auditScope,
      assistant,
      model: pinned(assistant),
      ...testContext(f.root),
      arguments: [report, "example.md"],
      sessionId: null,
    }
    await writeFile(report, "Old report")
    await f.configure({ stream: await phaseStream(assistant, auditResult) })
    const saved = await runAssistantPhase(phase, f.output, f.runtime)
    assert.equal(saved.status, "finished")
    assert.match(await readFile(report, "utf8"), /Résumé complete/)

    await f.configure({
      stream: await phaseStream(assistant, {
        status: "failed",
        reason: "Missing input",
        report: null,
      }),
    })
    const failed = await runAssistantPhase(phase, f.output, f.runtime)
    assert.equal(failed.status, "failed")
    assert.match(await readFile(report, "utf8"), /Résumé complete/)

    await f.configure({ stream: await phaseStream(assistant, auditResult) })
    const unwritable = await runAssistantPhase(
      { ...phase, arguments: [f.root, "example.md"] },
      f.output,
      f.runtime,
    )
    assert.equal(unwritable.status, "failed")
    assert.equal(unwritable.sessionId, "test-session")
    assert.equal(f.finishes.length, 2)
    assert.equal(f.releases(), 3)
  })

  test(`${assistant} rejects a missing structured result without retrying`, async (t) => {
    const f = await fixture(t, {
      stream: await phaseStream(assistant, "First report"),
    })
    const report = join(f.root, "audit.md")
    await writeFile(report, "Old report")
    const result = await runAssistantPhase(
      {
        phase: "audit",
        reportScope: auditScope,
        assistant,
        model: pinned(assistant),
        ...testContext(f.root),
        arguments: [report, "example.md"],
        sessionId: null,
      },
      f.output,
      f.runtime,
    )
    assert.equal(result.status, "failed")
    assert.equal((await f.calls()).length, 1)
    assert.equal(await readFile(report, "utf8"), "Old report")
  })

  test(`${assistant} accounts for recorded tool failures, split UTF-8 and final completion`, async (t) => {
    const f = await fixture(t)
    const usagePath = join(f.root, "rollout-test-session.jsonl")
    await f.configure({
      stream: await phaseStream(assistant, finishedFix),
      chunkSize: 73,
      stderr: "assistant diagnostic\n",
      usage: { path: usagePath, text: await recorded("codex-rollout.jsonl") },
    })
    const result = await runAssistantPhase(
      input(assistant, f.root),
      f.output,
      f.runtime,
    )
    assert.deepEqual(result, {
      status: "finished",
      settling: null,
      sessionId: "test-session",
    })
    assert.equal(f.releases(), 1)
    assert.deepEqual(f.finishes, [result])
    assert.ok(
      f.feedback.some(
        (event) =>
          event.type === "text" && event.text === finishedFix.closingNote,
      ),
    )
    assert.ok(
      f.feedback.some(
        (event) =>
          event.type === "tool" &&
          event.stage === "completed" &&
          JSON.stringify(event.detail).includes("audit-round-probe-error"),
      ),
    )
    assert.ok(f.feedback.some((event) => event.type === "model"))
    assert.deepEqual(
      f.feedback.filter((event) => event.type === "tokens").at(-1),
      {
        type: "tokens",
        update: await recordedTokenUpdate(assistant, assistant),
      },
    )
    assert.ok(
      f.feedback.some((event) => event.type === "context" && event.tokens > 0),
    )
    assert.ok(
      f.feedback.some(
        (event) =>
          event.type === "diagnostic" && event.text === "assistant diagnostic",
      ),
    )
    assert.ok(f.starts[0].prompt.includes("/peer plan/"))
    const logged = f.starts[0].prompt
    const supplied = (await f.prompts())[0].prompt
    const workflow = join(f.root, ".agents/skills/fix/references/workflow.md")
    assert.ok(supplied.includes(`Source file: ${workflow}\n\n`))
    assert.ok(supplied.includes("fix workflow\n"))
    assert.ok(
      logged.includes(`Source file: ${workflow} (contents omitted from log)`),
    )
    assert.doesNotMatch(logged, /fix workflow\n/)
    const [call] = await f.calls()
    if (assistant === "codex") {
      assert.deepEqual(
        f.feedback
          .filter(
            (event) =>
              event.type === "text" ||
              (event.type === "tool" && event.stage === "started"),
          )
          .map((event) => (event.type === "text" ? event.text : event.type)),
        [
          ...(await recordedCodexEarlyNotes()),
          "tool",
          "tool",
          finishedFix.closingNote,
        ],
      )
      assert.deepEqual(call.args, [
        "exec",
        "--approve-for-me",
        "-m",
        "gpt-5.6-sol",
        "-c",
        "model_reasoning_effort=high",
        "--json",
        "--output-schema",
        call.args.at(-1),
      ])
    } else {
      assert.equal(
        call.args[call.args.indexOf("--permission-mode") + 1],
        "auto",
      )
      assert.equal(call.args.includes("--resume"), false)
    }
  })
}

for (const assistant of assistants) {
  test(`${assistant} reads fresh and resumed session totals from the contract recordings`, async (t) => {
    const f = await fixture(t)
    const usagePath = join(f.root, "rollout-test-session.jsonl")
    await f.configure({
      stream: await phaseStream(assistant, finishedFix),
      ...(assistant === "codex"
        ? {
            usage: {
              path: usagePath,
              text: await recorded("codex-rollout.jsonl"),
            },
          }
        : {}),
    })
    const fresh = await runAssistantPhase(
      input(assistant, f.root),
      f.output,
      f.runtime,
    )
    assert.deepEqual(fresh, {
      status: "finished",
      sessionId: "test-session",
      settling: null,
    })
    const freshFeedbackEnd = f.feedback.length

    await f.configure({
      stream: await phaseStream(
        assistant,
        finishedFix,
        "test-session",
        `${assistant}-resume`,
      ),
      ...(assistant === "codex"
        ? {
            usage: {
              path: usagePath,
              text: await recorded("codex-rollout-resume.jsonl"),
            },
          }
        : {}),
    })
    const resumed = await runAssistantPhase(
      {
        ...input(assistant, f.root),
        sessionId: "test-session",
        rulingReply: "Resume the contract probe.",
      },
      f.output,
      f.runtime,
    )
    assert.deepEqual(resumed, {
      status: "finished",
      settling: null,
      sessionId: "test-session",
    })
    const freshTokens = f.feedback
      .slice(0, freshFeedbackEnd)
      .filter((event) => event.type === "tokens")
      .at(-1)
    const resumedTokens = f.feedback
      .slice(freshFeedbackEnd)
      .filter((event) => event.type === "tokens")
      .at(-1)
    assert.deepEqual(freshTokens, {
      type: "tokens",
      update: await recordedTokenUpdate(assistant, assistant),
    })
    assert.deepEqual(resumedTokens, {
      type: "tokens",
      update: await recordedTokenUpdate(assistant, `${assistant}-resume`),
    })
  })
}

test("Claude completes a phase when its settings response fails", async (t) => {
  const stream = (await phaseStream("claude", finishedFix))
    .trimEnd()
    .split("\n")
    .map((line) => {
      const record = JSON.parse(line)
      if (record.type === "control_response") {
        record.response = {
          request_id: "audit-round-settings",
          subtype: "error",
          error: "Settings unavailable",
        }
      }
      return JSON.stringify(record)
    })
    .join("\n")
  const f = await fixture(t, { stream })
  const result = await runAssistantPhase(
    input("claude", f.root),
    f.output,
    f.runtime,
  )
  assert.deepEqual(result, {
    status: "finished",
    settling: null,
    sessionId: "test-session",
  })
  assert.equal(
    f.feedback.some((event) => event.type === "model"),
    false,
  )
})

test("Codex fix excludes all pre-invocation usage and retains the new selection", async (t) => {
  const f = await fixture(t)
  const path = join(f.root, "rollout-test-session.jsonl")
  await writeFile(
    path,
    '{"type":"turn_context","payload":{"model":"old","effort":"low"}}\n' +
      '{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":999999},"model_context_window":1000000}}}\n',
  )
  await f.configure({
    stream: await phaseStream("codex", finishedFix),
    usage: { path, text: await recorded("codex-rollout.jsonl") },
  })
  const result = await runAssistantPhase(
    {
      ...input("codex", f.root),
      sessionId: "test-session",
      rulingReply: "Apply the corrections.",
    },
    f.output,
    f.runtime,
  )
  assert.deepEqual(result, {
    status: "finished",
    settling: null,
    sessionId: "test-session",
  })
  assert.deepEqual(
    f.feedback.filter((event) => event.type === "context"),
    (await recordedCodexContexts("codex-rollout.jsonl")).map((tokens) => ({
      type: "context",
      tokens,
      window: 258400,
    })),
  )
  assert.equal(f.feedback.filter((event) => event.type === "model").length, 1)
  const recordedModel = await recordedCodexModel("codex-rollout.jsonl")
  assert.ok(
    f.feedback.some(
      (event) =>
        event.type === "model" && event.selection.model === recordedModel,
    ),
  )
})

test("a ruler is sent back once to open what it named, and a second miss fails the phase", async (t) => {
  const f = await fixture(t)
  const ruler = join(f.root, "ruler.md")
  // The runner supplies the workflow whole, so naming it needs no tool call.
  const workflow = join(f.root, ".agents/skills/rule/references/workflow.md")
  const phase: PhaseInput<"rule"> = {
    phase: "rule",
    assistant: "claude",
    model: pinned("claude"),
    ...testContext(f.root),
    arguments: [
      join(f.root, "audit.md"),
      join(f.root, "vet.abh.md"),
      join(f.root, "rebut.md"),
      ruler,
      { findings: [{ finding: 1, tier: "C" }] },
    ],
    panel: ["abh"],
    findings: [
      {
        number: 1,
        tier: "C",
        title: "Keep the rule",
        reviews: [{ vet: "abh", verdict: "drop", answer: "contest" }],
      },
    ],
    sessionId: null,
  }
  const report = (source: string) =>
    phaseStream("claude", {
      status: "finished",
      reason: null,
      report: {
        headDrift: null,
        findings: {
          1: {
            points: [
              {
                question: "Does it hold?",
                sources: [{ source, place: null }],
                record: "The file settles it.",
              },
            ],
            winner: ["abh"],
            reason: "The drop held.",
            openChoice: null,
          },
        },
      },
    })
  await f.configure({
    phases: {
      rule: { streams: [await report("fedcba"), await report(workflow)] },
    },
  })
  const ruled = await runAssistantPhase(phase, f.output, f.runtime)
  assert.deepEqual(ruled, {
    status: "finished",
    sessionId: "test-session",
    reading: {
      winners: [
        {
          number: 1,
          tier: "C",
          winner: ["abh"],
          reason: "The drop held.",
          choice: null,
        },
      ],
      sources: [workflow],
    },
  })
  const rulerText = await readFile(ruler, "utf8")
  assert.match(rulerText, /^# Ruler report/m)
  assert.match(rulerText, /### 1\. C \(dropped\): Keep the rule/)
  assert.match(rulerText, /Winner: abh\. The drop held\./)
  assert.match(rulerText, /Review: abh drop \(contest\)/)
  assert.match(rulerText, /## Evidence/)
  assert.match(rulerText, /#### Point 1: Does it hold\?/)
  assert.match(rulerText, /Opened:/)
  assert.doesNotMatch(rulerText, /Full evidence:/)
  const emittedText = f.feedback
    .filter((event) => event.type === "text")
    .map((event) => event.text)
    .join("\n")
  assert.match(emittedText, /### 1\. C \(dropped\): Keep the rule/)
  assert.match(emittedText, /Winner: abh\. The drop held\./)
  assert.match(emittedText, /Review: abh drop \(contest\)/)
  assert.match(emittedText, /Full evidence: `ruler\.md`/)
  assert.doesNotMatch(emittedText, /## Evidence/)
  assert.doesNotMatch(emittedText, /#### Point 1:/)
  const prompts = await f.prompts()
  assert.equal(prompts.length, 2)
  assert.match(
    prompts[1].prompt,
    /names sources this session did not open: `fedcba`/,
  )

  await writeFile(join(f.root, "rule-count"), "0")
  await f.configure({
    phases: { rule: { streams: [await report("fedcba")] } },
  })
  assert.deepEqual(await runAssistantPhase(phase, f.output, f.runtime), {
    status: "failed",
    sessionId: "test-session",
    reason: "The ruler report names sources its session did not open: fedcba",
  })
})
