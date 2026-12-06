import { createReadStream } from "node:fs"
import { appendFile, stat } from "node:fs/promises"
import { createInterface } from "node:readline"
import { z } from "zod"
import type { AssistantRuntime } from "./assistant.js"
import {
  codexSessionsRoot,
  decodeCodexUsage,
  findSessionFile,
} from "./codex-session.js"
import { eventSchema } from "./feedback.js"
import { geminiEvent, geminiStep } from "./gemini.js"
import { claudeSettingsRequest } from "./requests.js"
import type { Assistant } from "./selection.js"

/** Keep consumed events while excluding unrelated initialisation and configuration. */
export function selectRecord(
  assistant: Assistant,
  value: unknown,
): unknown | undefined {
  switch (assistant) {
    case "gemini": {
      const { event, conversation_id, init, step_update, result } =
        geminiEvent.parse(value)
      switch (event) {
        case "init":
          return {
            event,
            conversation_id,
            init: z.object({ model: z.string() }).parse(init),
          }
        case "step_update": {
          const step = geminiStep.parse(step_update)
          return step.step_type === "agent_response" ||
            step.step_type === "tool"
            ? { event, conversation_id, step_update: step }
            : undefined
        }
        case "result": {
          const { json_schema: _, ...kept } = z
            .record(z.string(), z.unknown())
            .parse(result)
          return { event, conversation_id, result: kept }
        }
        default:
          return undefined
      }
    }
    case "codex": {
      const event = eventSchema.parse(value)
      if (
        ["thread.started", "turn.completed", "turn.failed", "error"].includes(
          event.type,
        )
      )
        return event
      if (["item.started", "item.completed"].includes(event.type)) {
        const item = eventSchema.parse(event.item)
        if (
          [
            "agent_message",
            "command_execution",
            "mcp_tool_call",
            "web_search",
            "file_change",
          ].includes(item.type)
        )
          return event
      }
      return undefined
    }
    case "claude": {
      const event = eventSchema.parse(value)
      if (event.parent_tool_use_id != null) return undefined
      if (["assistant", "user", "result"].includes(event.type)) return event
      if (event.type === "system" && event.subtype === "init")
        return {
          type: event.type,
          subtype: event.subtype,
          session_id: event.session_id,
        }
      if (event.type === "control_response") {
        const { request_id } = z
          .object({ request_id: z.string() })
          .parse(event.response)
        if (request_id === claudeSettingsRequest.request_id) {
          const response = z
            .object({
              request_id: z.string(),
              subtype: z.string(),
              response: z.object({ applied: z.unknown() }),
            })
            .parse(event.response)
          return { type: event.type, response }
        }
      }
      return undefined
    }
  }
}

export async function recordUsage(
  runtime: AssistantRuntime,
  sessionId: string,
  destination: string,
  start = 0,
): Promise<number> {
  const path = await findSessionFile(codexSessionsRoot(runtime), sessionId)
  if (path === undefined) throw new Error("Contract session file is missing")
  const size = (await stat(path)).size
  const stream = createReadStream(path, { start })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const event = eventSchema.parse(JSON.parse(line))
      const feedback = decodeCodexUsage(event)
      const model = feedback.find((item) => item.type === "model")
      if (model?.type === "model")
        await appendFile(
          destination,
          `${JSON.stringify({ type: "turn_context", payload: model.selection })}\n`,
        )
      const context = feedback.find((item) => item.type === "context")
      const tokens = feedback.find((item) => item.type === "tokens")
      if (context?.type === "context")
        await appendFile(
          destination,
          `${JSON.stringify({
            type: "event_msg",
            payload: {
              type: "token_count",
              info: {
                last_token_usage: { input_tokens: context.tokens },
                model_context_window: context.window,
                ...(tokens?.type === "tokens" &&
                tokens.update.kind === "selected-model"
                  ? {
                      total_token_usage: {
                        input_tokens: tokens.update.tokens.input,
                        cached_input_tokens: tokens.update.tokens.cached,
                        output_tokens: tokens.update.tokens.output,
                      },
                    }
                  : {}),
              },
            },
          })}\n`,
        )
    }
  } finally {
    lines.close()
    stream.destroy()
  }
  return size
}
