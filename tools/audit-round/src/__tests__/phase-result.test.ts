import assert from "node:assert/strict"
import { test } from "node:test"
import {
  phaseResultContract,
  structuredPhaseResult,
} from "../phase-result-schema.js"
import { pinned } from "./configured-runner.js"
import { finishedFix, finishedPhase, testContext } from "./helpers.js"

test("only a finished fix carries settling advice", () => {
  const settling = {
    recommendation: "keep open",
    reason: "Evidence is missing.",
  }
  assert.deepEqual(
    structuredPhaseResult("fix", "session", { ...finishedFix, settling }),
    {
      result: {
        status: "finished",
        sessionId: "session",
        settling: "keep open. Evidence is missing.",
      },
      text: "Résumé complete\n\nSettling: keep open. Evidence is missing.",
    },
  )
  assert.throws(
    () =>
      structuredPhaseResult("fix", "session", {
        ...finishedFix,
        status: "needs-ruling",
        settling,
      }),
    /Only a finished fix returns settling advice/,
  )
  assert.throws(() =>
    structuredPhaseResult("fix", "session", {
      ...finishedFix,
      settling: { ...settling, reason: "First line\nSecond line" },
    }),
  )
})

test("implementation workers may request a ruling but close may not", () => {
  const result = { ...finishedPhase, status: "needs-ruling" }
  assert.deepEqual(
    structuredPhaseResult("implement", "worker-session", result).result,
    {
      status: "needs-ruling",
      sessionId: "worker-session",
    },
  )
  assert.throws(() => structuredPhaseResult("close", "session", result))
})

test("structured phases validate status and reason", () => {
  for (const phase of ["implement", "close"] as const) {
    assert.deepEqual(
      structuredPhaseResult(phase, "session", {
        ...finishedPhase,
        status: "failed",
        reason: "Blocked",
      }).result,
      { status: "failed", sessionId: "session", reason: "Blocked" },
    )
    assert.deepEqual(
      structuredPhaseResult(phase, "session", { ...finishedPhase, reason: "" })
        .result,
      { status: "finished", sessionId: "session" },
    )
    for (const result of [
      { ...finishedPhase, status: "failed", reason: " " },
      { ...finishedPhase, reason: "Unexpected" },
      { status: "finished", reason: null },
    ])
      assert.throws(() => structuredPhaseResult(phase, "session", result))
  }
})

test("a document phase reads a blank reason as none", () => {
  const contract = phaseResultContract({
    ...testContext("/repo-edu", "planning"),
    assistant: "codex",
    model: pinned("codex"),
    sessionId: null,
    phase: "watch",
    arguments: [],
    evidence: "Joined episode facts",
  })
  const result = { document: "Watch document", grade: "green" }
  assert.deepEqual(
    contract.read("session", { status: "finished", reason: " ", result })
      .result,
    { status: "finished", sessionId: "session", ...result },
  )
  assert.throws(
    () => contract.read("session", { status: "failed", reason: " ", result }),
    /A failed phase needs a reason/,
  )
})
