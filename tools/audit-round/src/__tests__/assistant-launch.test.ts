import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { split } from "shellwords"
import { runAssistantPhase } from "../assistant.js"
import type { PhaseInput } from "../phase.js"
import { phaseRequest, recoveryCommand } from "../requests.js"
import type { Assistant } from "../selection.js"
import { defaultPhaseGroupKey } from "../viewer-protocol.js"
import { auditScope, input } from "./assistant-fixture.js"
import { pinned } from "./configured-runner.js"
import { finishedFix, fixture, phaseStream, testContext } from "./helpers.js"

test("a fix child receives its unresolved contest commit block", async (t) => {
  const f = await fixture(t)
  await f.configure({ stream: await phaseStream("codex", finishedFix) })
  await runAssistantPhase(
    {
      ...input("codex", f.root),
      arguments: [
        "/peer plan/AUDIT.md",
        {
          contests: [
            { finding: 1 },
            { finding: 2, winner: ["obx"], reason: "The verdict stands." },
            { finding: 3 },
          ],
        },
      ],
    },
    f.output,
    f.runtime,
  )
  assert.equal((await f.calls())[0]?.openContests, "1,3")

  await runAssistantPhase(input("codex", f.root), f.output, f.runtime)
  assert.equal((await f.calls())[1]?.openContests, "")
})

/** One launch of each phase on `assistant`, with what the runner supplies it. */
function cachePhases(assistant: Assistant, root: string): PhaseInput[] {
  const context = { assistant, model: pinned(assistant), ...testContext(root) }
  const report = join(root, "audit.md")
  return [
    {
      ...context,
      phase: "audit",
      reportScope: auditScope,
      arguments: [report, "example.md"],
      sessionId: null,
    },
    {
      ...context,
      phase: "vet",
      findings: [],
      arguments: [report, join(root, "vet.abh.md")],
      sessionId: null,
    },
    {
      ...context,
      phase: "rebut",
      findings: [],
      reviews: [],
      arguments: [report, join(root, "vet.abh.md"), join(root, "rebut.md")],
      sessionId: null,
    },
    {
      ...context,
      phase: "rule",
      arguments: [
        report,
        join(root, "vet.abh.md"),
        join(root, "rebut.md"),
        join(root, "ruler.md"),
        { findings: [{ finding: 1, tier: "C" }] },
      ],
      panel: ["abh"],
      findings: [
        { number: 1, tier: "C", title: "Check rule launch", reviews: [] },
      ],
      sessionId: null,
    },
    {
      ...context,
      phase: "watch",
      arguments: [],
      evidence: "{}",
      sessionId: null,
    },
    { ...input(assistant, root) },
    {
      ...context,
      phase: "implement",
      rulingFile: join(root, "RULING.md"),
      arguments: ["/plan/example.md", 1, ["repo-edu"], "claude-test", "high"],
      sessionId: null,
    },
    {
      ...context,
      cwd: context.planRoot,
      phase: "plan-design",
      number: 1,
      arguments: [
        "example",
        [join(context.roundRoot, "example.requirements.1.md")],
      ],
      sessionId: null,
    },
    {
      ...context,
      cwd: context.planRoot,
      phase: "plan-pick",
      arguments: [
        "example",
        "abh",
        "claude-opus-5 high",
        [join(context.roundRoot, "example.requirements.1.md")],
        [],
        [join(context.roundRoot, "example-design-01.abh.md")],
      ],
      sessionId: null,
    },
  ]
}

const fiveMinutePhases = ["audit", "vet", "rebut", "rule", "watch"]

test("a Claude child of the five reviewing phases keeps its cache for five minutes", async (t) => {
  const f = await fixture(t)
  await f.configure({
    stream: await phaseStream("claude", "No structured result"),
  })
  const runtime = {
    ...f.runtime,
    env: { CLAUDE_CODE_PROMPT_CACHE_TTL: "1h" },
  }
  for (const phase of cachePhases("claude", f.root)) {
    const before = (
      await readFile(join(f.root, "calls.jsonl"), "utf8").catch(() => "")
    ).length
    const result = await runAssistantPhase(phase, f.output, runtime)
    const calls = (await readFile(join(f.root, "calls.jsonl"), "utf8"))
      .slice(before)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    assert.equal(calls.length, 1, phase.phase)
    assert.equal(
      calls[0].cacheLifetime,
      fiveMinutePhases.includes(phase.phase) ? "5m" : "1h",
    )
    assert.deepEqual(result, {
      status: "failed",
      sessionId: "test-session",
      reason: "Assistant process ended without a structured phase result",
    })
  }
  assert.deepEqual(runtime.env, { CLAUDE_CODE_PROMPT_CACHE_TTL: "1h" })
})

test("a Codex child and a concurrent Claude session inherit the caller's cache lifetime", async (t) => {
  const f = await fixture(t)
  const vet = {
    status: "finished",
    reason: null,
    report: { headDrift: "None.", verdicts: {} },
  }
  await f.configure({
    phases: {
      vet: {
        assistants: {
          claude: { stream: await phaseStream("claude", vet) },
          codex: { stream: await phaseStream("codex", vet) },
        },
      },
      fix: { stream: await phaseStream("claude", finishedFix) },
    },
  })
  const runtime = {
    ...f.runtime,
    env: { CLAUDE_CODE_PROMPT_CACHE_TTL: "1h" },
  }
  const [claudeVet, claudeFix] = cachePhases("claude", f.root).filter(
    (phase) => phase.phase === "vet" || phase.phase === "fix",
  )
  const [codexVet] = cachePhases("codex", f.root).filter(
    (phase) => phase.phase === "vet",
  )
  await Promise.all(
    [claudeVet, claudeFix, codexVet].map((phase) =>
      runAssistantPhase(phase, f.output, runtime),
    ),
  )
  const calls = await f.calls()
  const lifetimes = (assistant: Assistant) =>
    calls
      .filter((call) => call.assistant === assistant)
      .map((call) => call.cacheLifetime)
      .sort()
  assert.deepEqual(lifetimes("claude"), ["1h", "5m"])
  assert.deepEqual(lifetimes("codex"), ["1h"])
})

test("Gemini sends the prompt on stdin and resumes interactively with normal permissions", () => {
  const context = input("gemini", "/workspace/repo edu")
  const prompt = "Read the plan.\nThen return the result."
  const schema = '{"type":"object"}'
  const pin = ["--model", "gemini-4-neon-high"]
  const directories = [
    "--add-dir",
    context.planRoot,
    "--add-dir",
    context.evidenceRoot,
  ]
  for (const sessionId of [null, "gemini-session"]) {
    const request = phaseRequest(context, sessionId, prompt, schema)
    assert.equal(
      request.input,
      `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
    )
    assert.deepEqual(request.args, [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      ...pin,
      "--dangerously-skip-permissions",
      "--disable-slash-commands",
      ...directories,
      ...(sessionId === null ? [] : ["--conversation", sessionId]),
      "--json-schema",
      schema,
      "-p",
      "",
    ])
  }
  assert.deepEqual(
    split(recoveryCommand({ ...context, sessionId: "gemini-session" })),
    [
      "cd",
      context.cwd,
      "&&",
      "agy",
      "--conversation",
      "gemini-session",
      ...pin,
      ...directories,
    ],
  )
})

test("fresh and resumed Codex fix requests carry the schema by path and large prompts on stdin", () => {
  const prompt = "Evidence: é\n".repeat(30000)
  const pin = ["-m", "gpt-5.6-sol", "-c", "model_reasoning_effort=high"]
  for (const sessionId of [null, "fix-session"]) {
    const request = phaseRequest(
      {
        ...input("codex", "/workspace/repo-edu"),
        ...(sessionId === null
          ? { sessionId }
          : { sessionId, rulingReply: "Apply the corrections." }),
      },
      sessionId,
      prompt,
      "/tmp/result schema.json",
    )
    assert.equal(request.input, prompt)
    assert.deepEqual(
      request.args,
      sessionId === null
        ? [
            "exec",
            "--approve-for-me",
            ...pin,
            "--json",
            "--output-schema",
            "/tmp/result schema.json",
          ]
        : [
            "exec",
            "--approve-for-me",
            ...pin,
            "resume",
            "--json",
            "--output-schema",
            "/tmp/result schema.json",
            sessionId,
            "-",
          ],
    )
  }
})

test("runAssistantPhase executes plan-design and plan-pick end to end and groups plan-design slots", async (t) => {
  const f = await fixture(t)
  const designPayload = {
    structure: "Single owner.",
    behaviour: "User sees the updated flow.",
    choices: "Lower upkeep than the rival.",
    feasibility: "Checked against Repo Edu.",
  }
  await f.configure({
    phases: {
      "plan-design": {
        stream: await phaseStream(
          "claude",
          { status: "finished", reason: null, result: designPayload },
          "design-session",
        ),
      },
      "plan-pick": {
        stream: await phaseStream(
          "claude",
          {
            status: "finished",
            reason: null,
            closingNote: "Committed active/example.md.",
          },
          "pick-session",
        ),
      },
    },
  })
  const { roundKind: _roundKind, ...context } = testContext(f.root, "planning")
  const designResult = await runAssistantPhase(
    {
      ...context,
      phase: "plan-design",
      number: 1,
      assistant: "claude",
      model: pinned("claude"),
      sessionId: null,
      arguments: [
        "example",
        [join(context.roundRoot, "example.requirements.1.md")],
      ],
    },
    f.output,
    f.runtime,
  )
  assert.deepEqual(designResult, {
    status: "finished",
    sessionId: "design-session",
    design: designPayload,
  })
  const pickResult = await runAssistantPhase(
    {
      ...context,
      phase: "plan-pick",
      assistant: "claude",
      model: pinned("claude"),
      sessionId: null,
      arguments: [
        "example",
        "abh",
        "claude-opus-5 high",
        [join(context.roundRoot, "example.requirements.1.md")],
        [],
        [join(context.roundRoot, "example-design-01.abh.md")],
      ],
    },
    f.output,
    f.runtime,
  )
  assert.deepEqual(pickResult, {
    status: "finished",
    sessionId: "pick-session",
  })
  assert.equal(
    defaultPhaseGroupKey("plan-design", "plan-design 1"),
    "plan-design",
  )
  assert.equal(defaultPhaseGroupKey("plan-pick", "plan-pick"), "plan-pick")
})
