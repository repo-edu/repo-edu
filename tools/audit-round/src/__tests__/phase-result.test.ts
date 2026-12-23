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

test("only a file-audit fix schema carries a seeds list and leaves plan and commit fixes unchanged", () => {
  const fileFixInput = {
    ...testContext("/repo-edu", "implementation"),
    assistant: "codex" as const,
    model: pinned("codex"),
    sessionId: null,
    phase: "fix" as const,
    fileAudit: true as const,
    arguments: ["audit.md", "vet.md"] as const,
    rulingFile: "/repo-edu/ruling.md",
  }
  const fileContract = phaseResultContract(fileFixInput)
  const keptEntry = {
    finding: 1,
    outcome: "seed" as const,
    seed: {
      tier: "C" as const,
      name: "roster-import-ownership",
      scope: "who owns roster import normalisation",
      files: ["packages/domain/src/roster.ts"],
    },
  }
  const droppedEntry = {
    finding: 2,
    outcome: "dropped" as const,
    seed: null,
  }
  assert.deepEqual(
    fileContract.read("session", {
      ...finishedFix,
      seeds: [keptEntry, droppedEntry],
    }),
    {
      result: {
        status: "finished",
        sessionId: "session",
        settling: null,
        seeds: [keptEntry, droppedEntry],
      },
      text: "Résumé complete",
    },
  )
  assert.deepEqual(
    fileContract.read("session", {
      ...finishedFix,
      status: "needs-ruling",
      seeds: null,
    }).result,
    { status: "needs-ruling", sessionId: "session" },
  )
  assert.deepEqual(
    fileContract.read("session", {
      ...finishedFix,
      status: "failed",
      reason: "Blocked",
      seeds: null,
    }).result,
    { status: "failed", sessionId: "session", reason: "Blocked" },
  )
  assert.throws(
    () => fileContract.read("session", { ...finishedFix, seeds: null }),
    /needs its settled seeds list/,
  )
  assert.throws(
    () =>
      fileContract.read("session", {
        ...finishedFix,
        status: "needs-ruling",
        seeds: [],
      }),
    /Only a finished file-audit fix returns settled seeds/,
  )
  assert.throws(() =>
    fileContract.read("session", {
      ...finishedFix,
      settling: { recommendation: "settle", reason: "Not widening." },
      seeds: [],
    }),
  )
  assert.throws(() =>
    fileContract.read("session", {
      ...finishedFix,
      seeds: [{ ...keptEntry, seed: { ...keptEntry.seed, files: [] } }],
    }),
  )

  const ordinaryContract = phaseResultContract({
    ...fileFixInput,
    fileAudit: undefined,
  })
  assert.throws(() =>
    ordinaryContract.read("session", { ...finishedFix, seeds: [] }),
  )
})

test("implementers may request a ruling but close may not", () => {
  const result = { ...finishedPhase, status: "needs-ruling" }
  assert.deepEqual(
    structuredPhaseResult("implement", "implementer-session", result).result,
    {
      status: "needs-ruling",
      sessionId: "implementer-session",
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

test("fix schemas carry closingNote heading and Settling guidance while implement and close keep the plain description", () => {
  const base = {
    ...testContext("/repo-edu", "implementation"),
    assistant: "codex" as const,
    model: pinned("codex"),
    sessionId: null,
  }
  const closingDescription = (schemaText: string): string => {
    const parsed = JSON.parse(schemaText) as {
      properties: { closingNote: { description: string } }
    }
    return parsed.properties.closingNote.description
  }

  for (const fileAudit of [undefined, true] as const) {
    const contract = phaseResultContract({
      ...base,
      phase: "fix",
      ...(fileAudit ? { fileAudit } : {}),
      arguments: ["audit.md", "vet.md"],
      rulingFile: "/repo-edu/ruling.md",
    })
    const description = closingDescription(contract.schema)
    assert.ok(description.includes("### 1. [B] Accept — Title"))
    assert.ok(description.includes("Accept, Drop or Revise"))
    assert.ok(description.includes("### 5. [C] Revise from [B] — Title"))
    assert.match(description, /Settling/)
  }

  for (const contract of [
    phaseResultContract({
      ...base,
      phase: "implement",
      arguments: ["plan.md", 1, ["repo-edu"], "gpt-5.4", "high"],
      rulingFile: "/repo-edu/ruling.md",
    }),
    phaseResultContract({
      ...testContext("/repo-edu", "planning"),
      assistant: "codex" as const,
      model: pinned("codex"),
      sessionId: null,
      phase: "close",
      arguments: ["plan.md", "obx", "record.json", { deferrals: [] }],
    }),
    phaseResultContract({
      ...testContext("/repo-edu", "planning"),
      assistant: "codex" as const,
      model: pinned("codex"),
      sessionId: null,
      phase: "plan-pick",
      arguments: [
        "example",
        "obh",
        "gpt-5.6-sol high",
        ["/plan-evidence/active/example.requirements.claude.md"],
        [],
        ["/plan-evidence/active/example-design-01.abh.md"],
      ],
    }),
  ]) {
    assert.equal(
      closingDescription(contract.schema),
      "The phase's closing note in Markdown",
    )
  }
})

test("plan-design validates the four required answers and plan-pick accepts finished or failed without needs-ruling", () => {
  const { roundKind: _roundKind, ...context } = testContext(
    "/repo-edu",
    "planning",
  )
  const designContract = phaseResultContract({
    ...context,
    assistant: "claude",
    model: pinned("claude"),
    sessionId: null,
    phase: "plan-design",
    number: 1,
    arguments: [
      "example",
      ["/plan-evidence/active/example.requirements.claude.md"],
    ],
  })
  const answers = {
    structure: "  One owner owns the boundary.  ",
    behaviour: "The user sees the new result.",
    choices: "Fewer moving parts than the rival.",
    feasibility: "Verified against tools/audit-round/src/phase.ts.",
  }
  assert.deepEqual(
    designContract.read("design-session", {
      status: "finished",
      reason: null,
      result: answers,
    }),
    {
      result: {
        status: "finished",
        sessionId: "design-session",
        design: {
          ...answers,
          structure: "One owner owns the boundary.",
        },
      },
    },
  )
  assert.deepEqual(
    designContract.read("design-session", {
      status: "failed",
      reason: "Requirements file was empty.",
      result: null,
    }),
    {
      result: {
        status: "failed",
        sessionId: "design-session",
        reason: "Requirements file was empty.",
      },
    },
  )
  for (const bad of [
    { status: "finished", reason: null, result: null },
    {
      status: "finished",
      reason: null,
      result: { ...answers, structure: " " },
    },
    {
      status: "finished",
      reason: null,
      result: {
        structure: answers.structure,
        behaviour: answers.behaviour,
        choices: answers.choices,
      },
    },
    {
      status: "finished",
      reason: null,
      result: { ...answers, extra: "not allowed" },
    },
    { status: "failed", reason: " ", result: null },
    { status: "failed", reason: "Blocked", result: answers },
  ])
    assert.throws(() => designContract.read("design-session", bad))

  const pickContract = phaseResultContract({
    ...context,
    assistant: "claude",
    model: pinned("claude"),
    sessionId: null,
    phase: "plan-pick",
    arguments: [
      "example",
      "abh",
      "claude-opus-5 high",
      ["/plan-evidence/active/example.requirements.claude.md"],
      ["/plan-evidence/active/example.statements.claude.md"],
      ["/plan-evidence/active/example-design-01.abh.md"],
    ],
  })
  assert.deepEqual(pickContract.read("pick-session", finishedPhase), {
    result: { status: "finished", sessionId: "pick-session" },
    text: "Résumé complete",
  })
  assert.deepEqual(
    pickContract.read("pick-session", {
      status: "failed",
      reason: "Should retries reuse earlier designs?",
      closingNote: "Stopped before writing the plan.",
    }),
    {
      result: {
        status: "failed",
        sessionId: "pick-session",
        reason: "Should retries reuse earlier designs?",
      },
      text: "Stopped before writing the plan.",
    },
  )
  assert.throws(() =>
    pickContract.read("pick-session", {
      ...finishedPhase,
      status: "needs-ruling",
    }),
  )
  assert.throws(() =>
    pickContract.read("pick-session", {
      ...finishedPhase,
      status: "failed",
      reason: " ",
    }),
  )
})
