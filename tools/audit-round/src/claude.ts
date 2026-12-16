import { z } from "zod"
import {
  type ProcessRuntime,
  readProcessLines,
  withAssistantProcess,
} from "./assistant-process.js"
import {
  type AssistantEvent,
  eventSchema,
  type ModelSelection,
  selectionSchema,
  tokenSchema,
} from "./feedback.js"
import { toolInputText } from "./output-readings.js"
import {
  claudeArguments,
  claudeSettingsRequest,
  type ModelRequest,
} from "./requests.js"

const settingsResponse = z.object({
  response: z.object({
    subtype: z.literal("success"),
    request_id: z.literal(claudeSettingsRequest.request_id),
    response: z.object({ applied: selectionSchema }),
  }),
})
const contentSchema = z.array(eventSchema)
const assistantMessage = z.object({
  message: z.object({
    content: contentSchema,
    usage: z.object({
      input_tokens: tokenSchema,
      cache_read_input_tokens: tokenSchema,
      cache_creation_input_tokens: tokenSchema,
    }),
  }),
})
const modelUsage = z.record(
  z.string().min(1),
  z.object({
    inputTokens: tokenSchema,
    cacheReadInputTokens: tokenSchema,
    cacheCreationInputTokens: tokenSchema,
    outputTokens: tokenSchema,
  }),
)

/**
 * The fields of a result that say why Claude marked it as an error, each with
 * the words the failure prints. The result's text can be the session's own
 * answer, so the failure names these first.
 */
const causeFields = [
  ["subtype", "subtype"],
  ["stop_reason", "stop reason"],
  ["terminal_reason", "terminal reason"],
  ["api_error_status", "API error status"],
  ["api_error", "API error"],
] as const

function errorResult(
  record: Record<string, unknown>,
  text: string | undefined,
): string {
  const cause = causeFields.flatMap(([field, label]) => {
    const value = record[field]
    return typeof value === "string" || typeof value === "number"
      ? [`${label} ${value}`]
      : []
  })
  const opening = `Claude marked the turn's result as an error (${cause.join(", ")})`
  return text ? `${opening}: ${text}` : opening
}

/**
 * The code Claude's print mode exits with after a turn whose result it marked
 * as an error because auto mode could not check a call.
 */
const uncheckedExit = 1

/**
 * The calls auto mode refused without a verdict, so they did not run. Each is
 * a refusal the result lists with the `auto_mode_unchecked` mark.
 */
function uncheckedCalls(denials: readonly Record<string, unknown>[]): string[] {
  return denials
    .filter((denial) => denial.auto_mode_unchecked !== undefined)
    .map((denial) => {
      const call = z
        .object({
          tool_name: z.string().min(1),
          tool_input: z.record(z.string(), z.unknown()),
        })
        .parse(denial)
      return `${call.tool_name} ${toolInputText(call.tool_input)}`
    })
}

export function decodeClaude(record: unknown): AssistantEvent[] {
  const event = eventSchema.parse(record)
  // Subagent messages cannot supply the parent turn's completion or measurements.
  if (event.parent_tool_use_id != null) return []
  switch (event.type) {
    case "control_response": {
      const response = z
        .looseObject({ request_id: z.string() })
        .parse(event.response)
      if (
        response.request_id !== claudeSettingsRequest.request_id ||
        response.subtype !== "success"
      )
        return []
      return [
        {
          type: "model",
          selection: settingsResponse.parse(event).response.response.applied,
        },
      ]
    }
    case "system": {
      const { subtype } = z.object({ subtype: z.string() }).parse(event)
      if (subtype === "compact_boundary") return [{ type: "compaction" }]
      if (subtype !== "init") return []
      const { session_id } = z
        .object({ session_id: z.string().min(1) })
        .parse(event)
      return [{ type: "session", sessionId: session_id }]
    }
    case "assistant": {
      const { content, usage } = assistantMessage.parse(event).message
      const feedback: AssistantEvent[] = [
        {
          type: "context",
          tokens:
            usage.input_tokens +
            usage.cache_read_input_tokens +
            usage.cache_creation_input_tokens,
          window: null,
        },
      ]
      for (const block of content) {
        if (block.type === "text") {
          feedback.push({
            type: "text",
            text: z.object({ text: z.string() }).parse(block).text,
          })
        } else if (block.type === "tool_use") {
          const tool = z
            .object({
              name: z.string().min(1),
              input: z.record(z.string(), z.unknown()),
            })
            .parse(block)
          if (tool.name === "Bash")
            z.object({ command: z.string() }).parse(tool.input)
          if (tool.name === "StructuredOutput") continue
          feedback.push({
            type: "tool",
            invocation: `${tool.name} ${toolInputText(tool.input)}`,
            detail: tool.input,
            stage: "started",
          })
        }
      }
      return feedback
    }
    case "user": {
      const { message } = z
        .object({
          message: z.object({ content: z.union([z.string(), contentSchema]) }),
        })
        .parse(event)
      if (typeof message.content === "string") return []
      return message.content
        .filter((block) => block.type === "tool_result")
        .map((block) => {
          const result = z
            .object({
              tool_use_id: z.string().min(1),
              content: z.union([z.string(), z.array(z.unknown())]),
              is_error: z.boolean().optional(),
            })
            .parse(block)
          return {
            type: "tool",
            invocation: null,
            detail: result,
            stage: "completed",
          }
        })
    }
    case "result": {
      // Print mode emits one result per turn. A background task or subagent
      // wakes the session for a further turn, so a session yields several.
      // While a subagent is pending the assistant process defers the results
      // and flushes them at exit, closing with an empty result of no turns.
      const result = z
        .object({
          is_error: z.boolean(),
          num_turns: z.number().int().nonnegative(),
          result: z.string().optional(),
          structured_output: z.unknown().optional(),
          errors: z.array(z.string()).optional(),
          subtype: z.string(),
          modelUsage: modelUsage.optional(),
          permission_denials: z
            .array(z.record(z.string(), z.unknown()))
            .optional(),
        })
        .parse(event)
      // The session saw each unchecked call as a failed tool call and answered
      // after it, so the turn stands as it does after any other failed call.
      const unchecked =
        result.is_error &&
        result.subtype === "success" &&
        result.structured_output !== undefined
          ? uncheckedCalls(result.permission_denials ?? [])
          : []
      if (result.is_error && unchecked.length === 0)
        throw new Error(
          errorResult(event, result.result || result.errors?.join("; ")),
        )
      if (result.num_turns === 0) return []
      if (result.result === undefined && result.structured_output === undefined)
        throw new Error("Claude finished a turn without its text")
      if (result.modelUsage === undefined)
        throw new Error("Claude finished a turn without token usage")
      return [
        ...unchecked.map((call) => ({
          type: "diagnostic" as const,
          text: `Auto mode could not check this call, so it did not run: ${call}`,
        })),
        {
          type: "tokens",
          update: {
            kind: "models",
            models: Object.entries(result.modelUsage).map(([model, usage]) => ({
              model,
              input:
                usage.inputTokens +
                usage.cacheReadInputTokens +
                usage.cacheCreationInputTokens,
              cached: usage.cacheReadInputTokens,
              output: usage.outputTokens,
            })),
          },
        },
        {
          type: "final",
          text: result.result,
          structuredOutput: result.structured_output,
        },
        {
          type: "complete",
          ...(unchecked.length === 0 ? {} : { failingExit: uncheckedExit }),
        },
      ]
    }
    default:
      return []
  }
}

/**
 * The release Claude runs for a model name. A family alias such as `opus`
 * names whichever release is current, so only the assistant can answer. The lookup
 * names the model alone and starts no LLM turn.
 */
export async function resolveClaudeModel(
  runtime: ProcessRuntime,
  diagnostic: (text: string) => Promise<void>,
  model: string,
): Promise<string> {
  const request: ModelRequest = { model: { value: model }, effort: null }
  let selection: ModelSelection | undefined
  await withAssistantProcess(
    runtime,
    "claude",
    [...claudeArguments([], null, request), "--no-session-persistence"],
    `${JSON.stringify(claudeSettingsRequest)}\n`,
    async (child) => {
      await readProcessLines(child, "stdout", async (line) => {
        for (const event of decodeClaude(JSON.parse(line))) {
          if (event.type === "model") selection = event.selection
        }
      })
    },
    diagnostic,
  )
  if (selection === undefined)
    throw new Error(`Claude ended without resolving the model ${model}`)
  return selection.model
}
