import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type ProcessRuntime,
  readProcessLines,
  withAssistantProcess,
} from "./assistant-process.js"
import { decodeClaude } from "./claude.js"
import { decodeCodex, decodeCodexMessage } from "./codex.js"
import { CodexSessionReader, codexSessionsRoot } from "./codex-session.js"
import {
  type CompletedTurn,
  errorMessage,
  type Feedback,
  type PhaseOutput,
  type PhaseRecorder,
} from "./feedback.js"
import { decodeGemini } from "./gemini.js"
import type {
  AssistantTurnInput,
  ContestScope,
  Phase,
  PhaseInput,
  PhaseResult,
} from "./phase.js"
import { phaseOutcomeSummary } from "./phase-outcome.js"
import {
  type AssistantPrompt,
  phasePrompt,
  rulerSourceRequest,
} from "./phase-prompt.js"
import { phaseResultContract } from "./phase-result-schema.js"
import { phaseRequest } from "./requests.js"
import type { RoundDependencies } from "./round-dependencies.js"
import { unopenedSources } from "./ruler-report.js"
import type { Assistant } from "./selection.js"

export type AssistantRuntime = ProcessRuntime & {
  readonly sessionsRoot?: string
}

/**
 * The phases whose Claude sessions keep their prompt cache for five minutes
 * instead of an hour. The Cache lifetime section of `references/sessions.md`
 * gives the measured reason.
 */
const fiveMinuteCachePhases: ReadonlySet<Phase> = new Set([
  "audit",
  "vet",
  "rebut",
  "merge",
  "rule",
  "watch",
  "try-report",
])

function decoder(assistant: Assistant) {
  switch (assistant) {
    case "claude":
      return decodeClaude
    case "codex":
      return decodeCodex
    case "gemini":
      return decodeGemini
  }
}

/** The child's environment: the caller's, with the selected phases' cache lifetime. */
function childEnvironment(
  input: AssistantTurnInput,
  env: ProcessRuntime["env"],
): ProcessRuntime["env"] {
  return input.assistant === "claude" && fiveMinuteCachePhases.has(input.phase)
    ? { ...env, CLAUDE_CODE_PROMPT_CACHE_TTL: "5m" }
    : env
}

/** Derive the fix commit block from the contest arguments the runner already owns. */
function openContests(input: AssistantTurnInput): readonly number[] {
  if (input.phase !== "fix") return []
  const scope = input.arguments.find(
    (argument): argument is ContestScope =>
      typeof argument === "object" &&
      argument !== null &&
      "contests" in argument,
  )
  return [
    ...new Set(
      scope?.contests
        .filter((contest) => contest.winner === undefined)
        .map((contest) => contest.finding) ?? [],
    ),
  ]
}

export function runAssistantPhase<P extends Phase>(
  input: PhaseInput<P>,
  output: PhaseOutput,
  runtime: AssistantRuntime,
): Promise<PhaseResult<P>>
export function runAssistantPhase(
  input: PhaseInput,
  output: PhaseOutput,
  runtime: AssistantRuntime,
): Promise<PhaseResult> {
  return runAssistantInvocation(input, phasePrompt(input), output, runtime)
}

/** Also used by the contract recorder with a probe prompt and a raw-record sink. */
export function runAssistantInvocation<P extends Phase>(
  input: PhaseInput<P>,
  prompt: AssistantPrompt,
  output: PhaseOutput,
  runtime: AssistantRuntime,
  record?: (value: unknown) => Promise<void>,
): Promise<PhaseResult<P>>
export async function runAssistantInvocation(
  input: PhaseInput,
  prompt: AssistantPrompt,
  output: PhaseOutput,
  runtime: AssistantRuntime,
  record?: (value: unknown) => Promise<void>,
): Promise<PhaseResult> {
  let sessionId = input.sessionId
  let recorder: PhaseRecorder | undefined
  // The invocation's tool lines, as the round log keeps them, for the reading check.
  const toolLines: string[] = []
  const observe = async (feedback: Feedback): Promise<void> => {
    if (recorder === undefined)
      throw new Error("Phase feedback arrived before its phase started")
    if (feedback.type === "tool" && feedback.invocation !== null)
      toolLines.push(feedback.invocation)
    await recorder.observe(feedback)
  }
  const usage =
    input.assistant === "codex"
      ? new CodexSessionReader(codexSessionsRoot(runtime))
      : undefined
  const decode = decoder(input.assistant)
  const env = childEnvironment(input, runtime.env)
  const codex = input.assistant === "codex"
  let schemaDirectory: string | undefined
  /**
   * One assistant process on the session. The process runs one or more turns and
   * then exits; the response is the last finished turn's text.
   */
  const respond = async (
    text: string,
    schemaArgument: string,
    contract: ReturnType<typeof phaseResultContract>,
  ) => {
    let finalText: string | undefined
    let structuredOutput: unknown
    let lastTurn: CompletedTurn | undefined
    const request = phaseRequest(input, sessionId, text, schemaArgument)
    await withAssistantProcess(
      { ...runtime, cwd: input.cwd, env, openContests: openContests(input) },
      input.assistant,
      request.args,
      request.input,
      async (child) => {
        await readProcessLines(child, "stdout", async (line) => {
          if (sessionId !== null) await usage?.read(sessionId, observe)
          const value: unknown = JSON.parse(line)
          const events = decode(value)
          for (const event of events) {
            const nextMessage = event.type === "final"
            const toolStarted =
              event.type === "tool" && event.stage === "started"
            // A newer message or a tool start shows the held message was progress.
            if (
              codex &&
              finalText !== undefined &&
              (nextMessage || toolStarted)
            ) {
              const value = decodeCodexMessage(finalText)
              const result = contract.recognise(value)
              if (result === null) {
                await observe({ type: "text", text: finalText })
              } else {
                await observe({ type: "structured-result", value })
                if (result.note !== undefined)
                  await observe({ type: "text", text: result.note })
              }
              finalText = undefined
            }
            if (event.type === "session") {
              if (sessionId !== null && event.sessionId !== sessionId)
                throw new Error("Assistant reported a different session")
              sessionId = event.sessionId
            }
            if (event.type === "complete") {
              lastTurn = event
            } else if (event.type === "final") {
              finalText = event.text
              structuredOutput = event.structuredOutput
            } else if (!codex || event.type !== "text") {
              await observe(event)
            }
          }
          await record?.(value)
        })
      },
      (diagnostic) => observe({ type: "diagnostic", text: diagnostic }),
      () => lastTurn?.failingExit,
    )
    if (lastTurn === undefined || sessionId === null)
      throw new Error(
        "Assistant process ended without a completed turn or session identity",
      )
    await usage?.read(sessionId, observe, true)
    return {
      sessionId,
      structuredOutput:
        codex && finalText !== undefined
          ? decodeCodexMessage(finalText)
          : structuredOutput,
    }
  }
  let failureReason: string | undefined
  try {
    try {
      runtime.signal?.throwIfAborted()
      recorder = await output.start(input, prompt.log)
      if (sessionId !== null) await usage?.prepareResume(sessionId)
      const contract = phaseResultContract(input)
      let schemaArgument = contract.schema
      if (codex) {
        schemaDirectory = await mkdtemp(join(tmpdir(), "audit-round-schema-"))
        schemaArgument = join(schemaDirectory, "result.json")
        await writeFile(schemaArgument, contract.schema, "utf8")
      }
      const read = async (message: string) => {
        const ending = await respond(message, schemaArgument, contract)
        if (ending.structuredOutput === undefined)
          throw new Error(
            "Assistant process ended without a structured phase result",
          )
        await observe({
          type: "structured-result",
          value: ending.structuredOutput,
        })
        return contract.read(ending.sessionId, ending.structuredOutput)
      }
      const missed = (answer: Awaited<ReturnType<typeof read>>) =>
        "reading" in answer.result
          ? unopenedSources(
              answer.result.reading.sources,
              toolLines,
              prompt.supplied,
            )
          : []
      let answer = await read(prompt.text)
      const unopened = missed(answer)
      if (unopened.length > 0) {
        await observe({
          type: "diagnostic",
          text: "The ruler report names sources the session did not open. Sending the session back once to open them.",
        })
        answer = await read(rulerSourceRequest(input, unopened))
        const remaining = missed(answer)
        if (remaining.length > 0)
          throw new Error(
            `The ruler report names sources its session did not open: ${remaining.join(", ")}`,
          )
      }
      if (answer.text !== undefined) {
        if (contract.file !== undefined)
          await writeFile(contract.file, `${answer.text}\n`, "utf8")
        const shown = answer.displayText ?? answer.text
        if (shown) await observe({ type: "text", text: shown })
      }
      const { result } = answer
      await recorder.finish(result, phaseOutcomeSummary(input.phase, result))
      return result
    } finally {
      try {
        await usage?.close()
      } finally {
        if (schemaDirectory !== undefined)
          await rm(schemaDirectory, { recursive: true, force: true })
      }
    }
  } catch (error) {
    failureReason = errorMessage(error)
    return { status: "failed", sessionId, reason: failureReason }
  } finally {
    recorder?.release(failureReason)
  }
}

export function assistantDependencies(
  runtime: AssistantRuntime,
  output: PhaseOutput,
): Pick<RoundDependencies, "runPhase"> {
  return {
    runPhase: {
      audit: (input) => runAssistantPhase(input, output, runtime),
      vet: (input) => runAssistantPhase(input, output, runtime),
      rebut: (input) => runAssistantPhase(input, output, runtime),
      merge: (input) => runAssistantPhase(input, output, runtime),
      rule: (input) => runAssistantPhase(input, output, runtime),
      fix: (input) => runAssistantPhase(input, output, runtime),
      watch: (input) => runAssistantPhase(input, output, runtime),
      close: (input) => runAssistantPhase(input, output, runtime),
    },
  }
}
