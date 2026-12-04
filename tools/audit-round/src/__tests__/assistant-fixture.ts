import type { PhaseInput } from "../phase.js"
import type { Assistant } from "../selection.js"
import { pinned } from "./configured-runner.js"
import { testContext } from "./helpers.js"

export const input = (
  assistant: Assistant,
  cwd: string,
): Extract<PhaseInput<"fix">, { sessionId: null }> => ({
  phase: "fix",
  rulingFile: "RULING.md",
  assistant,
  model: pinned(assistant),
  ...testContext(cwd),
  arguments: ["/peer plan/AUDIT.md"],
  sessionId: null,
})

export const auditScope = {
  target: "example.md",
  planPhase: null,
  heads: [{ repository: "repo-edu", head: "abc123" }],
} as const
