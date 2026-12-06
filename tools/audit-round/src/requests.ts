import { join as shellJoin } from "shellwords"
import { assistantExecutables } from "./assistant-process.js"
import { additionalDirectories } from "./context.js"
import type { AssistantTurnInput, InteractiveSession } from "./phase.js"
import type { PinnedField } from "./phase-runs.js"

export const claudeSettingsRequest = {
  type: "control_request",
  request_id: "audit-round-settings",
  request: { subtype: "get_settings" },
} as const

/**
 * What an assistant is told to run on. What named each field stays with the round. A
 * phase names both fields; only a release lookup names the model alone.
 */
export type ModelRequest = {
  readonly model: Pick<PinnedField, "value">
  readonly effort: Pick<PinnedField, "value"> | null
}

/** How Claude names a phase's model and effort. */
function claudePin(model: ModelRequest): string[] {
  return [
    "--model",
    model.model.value,
    ...(model.effort === null ? [] : ["--effort", model.effort.value]),
  ]
}

/**
 * How Codex names them. A pin precedes any subcommand, where `codex exec` and
 * `codex resume` take their own options, so a resumed session keeps it.
 */
function codexPin(model: ModelRequest): string[] {
  return [
    "-m",
    model.model.value,
    ...(model.effort === null
      ? []
      : ["-c", `model_reasoning_effort=${model.effort.value}`]),
  ]
}

export function claudeArguments(
  directories: readonly string[],
  sessionId: string | null,
  model: ModelRequest,
): string[] {
  return [
    "-p",
    ...(sessionId === null ? [] : ["--resume", sessionId]),
    ...claudePin(model),
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "auto",
    ...(directories.length === 0 ? [] : ["--add-dir", ...directories]),
  ]
}

export function codexArguments(
  sessionId: string | null,
  model: ModelRequest,
  schemaPath?: string,
): string[] {
  const pin = codexPin(model)
  const options = [
    "--json",
    ...(schemaPath === undefined ? [] : ["--output-schema", schemaPath]),
  ]
  return sessionId === null
    ? ["exec", "--approve-for-me", ...pin, ...options]
    : ["exec", "--approve-for-me", ...pin, "resume", ...options, sessionId, "-"]
}

function geminiPin(model: ModelRequest): string[] {
  return [
    "--model",
    model.effort === null
      ? model.model.value
      : `${model.model.value}-${model.effort.value}`,
  ]
}

function geminiDirectories(directories: readonly string[]): string[] {
  return directories.flatMap((directory) => ["--add-dir", directory])
}

export function geminiArguments(
  directories: readonly string[],
  sessionId: string | null,
  model: ModelRequest,
  schemaArgument?: string,
): string[] {
  return [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    ...geminiPin(model),
    "--dangerously-skip-permissions",
    "--disable-slash-commands",
    ...geminiDirectories(directories),
    ...(sessionId === null ? [] : ["--conversation", sessionId]),
    ...(schemaArgument === undefined ? [] : ["--json-schema", schemaArgument]),
    "-p",
    "",
  ]
}

export function interactiveArguments(session: InteractiveSession): string[] {
  const { model } = session
  switch (session.assistant) {
    case "codex":
      return [
        ...codexPin(model),
        "resume",
        "--approve-for-me",
        session.sessionId,
      ]
    case "claude":
      return [
        "--resume",
        session.sessionId,
        ...claudePin(model),
        "--permission-mode",
        "auto",
        "--add-dir",
        ...additionalDirectories(session),
      ]
    case "gemini":
      return [
        "--conversation",
        session.sessionId,
        ...geminiPin(model),
        ...geminiDirectories(additionalDirectories(session)),
      ]
  }
}

export function recoveryCommand(session: InteractiveSession): string {
  return `${shellJoin(["cd", session.cwd])} && ${shellJoin([assistantExecutables[session.assistant], ...interactiveArguments(session)])}`
}

/**
 * The session is named apart from the input, because the invocation owner
 * can resume a session it started for the ruler's source check.
 */
export function phaseRequest(
  input: AssistantTurnInput,
  sessionId: string | null,
  prompt: string,
  schemaArgument?: string,
) {
  const { assistant, model } = input
  switch (assistant) {
    case "codex":
      return {
        args: codexArguments(sessionId, model, schemaArgument),
        input: prompt,
      }
    case "claude":
      return {
        args: [
          ...claudeArguments(additionalDirectories(input), sessionId, model),
          ...(schemaArgument === undefined
            ? []
            : ["--json-schema", schemaArgument]),
        ],
        input: `${JSON.stringify(claudeSettingsRequest)}\n${JSON.stringify({ type: "user", message: { role: "user", content: prompt } })}\n`,
      }
    case "gemini":
      return {
        args: geminiArguments(
          additionalDirectories(input),
          sessionId,
          model,
          schemaArgument,
        ),
        input: `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
      }
  }
}
