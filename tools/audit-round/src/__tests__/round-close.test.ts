import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { phaseWorkflow } from "../phase.js"
import { pinned, runClose } from "./configured-runner.js"
import { closedFiles, controlledRound, repoRoot } from "./controlled-round.js"
import { testContext } from "./helpers.js"

const openDeferral = {
  deferringRepository: "repo-edu",
  sha: `abcdef0${"0".repeat(33)}`,
  position: 1,
  tier: "c",
  destination: "../plan/example.md#decisions",
  title: "Plan choice",
} as const
for (const reason of [null, "The check cost more than it gave."]) {
  test(`a close${reason === null ? "" : " with an abort reason"} runs only the close phase from the plan checkout`, async () => {
    const round = controlledRound()
    const context = testContext(repoRoot, "planning")
    const plan = join(context.activeRoot, "example.md")
    const deferrals = reason === null ? [openDeferral] : []

    const result = await runClose(
      {
        ...context,
        plan,
        tag: "obh",
        record: "gpt-6-astra high",
        reason,
        deferrals,
      },
      round.dependencies,
    )

    assert.deepEqual(result, {
      status: "finished",
      archived: null,
      moved: closedFiles("example"),
    })
    assert.deepEqual(round.archived, [
      { stem: "example", tag: "obh", record: "gpt-6-astra high" },
    ])
    assert.deepEqual(round.moved, ["example"])
    assert.deepEqual(round.calls, [
      {
        phase: "close",
        assistant: "codex",
        model: pinned("codex"),
        ...context,
        arguments:
          reason === null
            ? [plan, "obh", "gpt-6-astra high", { deferrals: [openDeferral] }]
            : [plan, "obh", "gpt-6-astra high", { deferrals: [] }, reason],
        sessionId: null,
      },
    ])
    assert.equal(
      phaseWorkflow(round.calls[0]),
      join(context.planRoot, ".agents/skills/close/references/workflow.md"),
    )
  })
}
test("a failed close keeps its session for recovery", async () => {
  const round = controlledRound()
  round.results.close = {
    status: "failed",
    sessionId: "close-session",
    reason: "No shared folder for the peer plan",
  }
  const context = testContext(repoRoot, "planning")

  const result = await runClose(
    {
      ...context,
      plan: join(context.planRoot, "example.md"),
      tag: "obh",
      record: "gpt-6-astra high",
      reason: null,
      deferrals: [],
    },
    round.dependencies,
  )

  assert.deepEqual(result, {
    status: "failed",
    sessionId: "close-session",
    reason: "No shared folder for the peer plan",
    phase: "close",
    assistant: "codex",
    model: pinned("codex"),
    ...context,
  })
})
test("a finished close that left its plan in the active folder fails with its session", async () => {
  const round = controlledRound()
  round.leavePlan()
  const context = testContext(repoRoot, "planning")
  const plan = join(context.activeRoot, "example.md")

  const result = await runClose(
    {
      ...context,
      plan,
      tag: "obh",
      record: "gpt-6-astra high",
      reason: null,
      deferrals: [],
    },
    round.dependencies,
  )

  assert.deepEqual(result, {
    status: "failed",
    sessionId: "close-session",
    phase: "close",
    assistant: "codex",
    model: pinned("codex"),
    ...context,
    reason: `The finished close left ${plan} in the active folder`,
  })
  assert.deepEqual(round.archived, [])
  assert.deepEqual(round.moved, [])
})
test("a finished close returns the runner's commit of the archived round data", async () => {
  const round = controlledRound()
  const commit = {
    sha: "abc1234",
    subject: "example/closed obh: archive the round data",
  }
  round.holdRoundData(commit)
  const context = testContext(repoRoot, "planning")

  const result = await runClose(
    {
      ...context,
      plan: join(context.activeRoot, "example.md"),
      tag: "obh",
      record: "gpt-6-astra high",
      reason: null,
      deferrals: [],
    },
    round.dependencies,
  )

  assert.deepEqual(result, {
    status: "finished",
    archived: commit,
    moved: closedFiles("example"),
  })
})
test("a finished close whose round data cannot be archived fails with its session", async () => {
  const round = controlledRound()
  round.dependencies = {
    ...round.dependencies,
    archiveRoundData: async () => {
      throw new Error("No archived plan named example to hold its round data.")
    },
  }
  const context = testContext(repoRoot, "planning")

  const result = await runClose(
    {
      ...context,
      plan: join(context.activeRoot, "example.md"),
      tag: "obh",
      record: "gpt-6-astra high",
      reason: null,
      deferrals: [],
    },
    round.dependencies,
  )

  assert.deepEqual(result, {
    status: "failed",
    sessionId: "close-session",
    phase: "close",
    assistant: "codex",
    model: pinned("codex"),
    ...context,
    reason: "No archived plan named example to hold its round data.",
  })
  assert.deepEqual(round.moved, [])
})
