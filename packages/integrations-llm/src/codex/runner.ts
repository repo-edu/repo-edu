import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  Codex,
  type CodexOptions,
  type ThreadEvent,
  type ThreadItem,
  type ThreadOptions,
} from "@openai/codex-sdk"
import type {
  CodexLlmProviderRuntimeConfig,
  LlmEffort,
  LlmModelSpec,
  LlmResult,
  LlmStreamEvent,
} from "@repo-edu/integrations-llm-contract"
import { codexActivityLabel, shortActivityText } from "./activity-labels"
import { resolveCodexAuth } from "./auth"
import { toCodexError } from "./errors"
import {
  type CodexTraceRecorder,
  createCodexTraceRecorder,
  type TraceSink,
} from "./trace"
import { mapCodexUsage } from "./usage"

const PROMPT_REPLY_PREAMBLE = [
  "You are operating in strict prompt/reply mode. Do not inspect files,",
  "run commands, or perform web searches. Answer using only the information",
  "in the prompt below.",
  "",
  "---",
  "",
].join("\n")

export type CodexClientFactory = (options: CodexOptions) => Codex

export type CodexRunOptions = {
  spec: LlmModelSpec
  prompt: string
  signal?: AbortSignal
  trace?: TraceSink
  factory?: CodexClientFactory
}

type CodexTurnTerminalOutcome =
  | { readonly kind: "completed"; readonly usage: LlmResult["usage"] }
  | { readonly kind: "failed"; readonly message: string }

const SUPPORTED_EFFORTS: ReadonlySet<LlmEffort> = new Set([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
])

function effortOption(effort: LlmEffort): {
  modelReasoningEffort?: ThreadOptions["modelReasoningEffort"]
} {
  if (effort === "none") return {}
  if (!SUPPORTED_EFFORTS.has(effort)) return {}
  return {
    modelReasoningEffort: effort as ThreadOptions["modelReasoningEffort"],
  }
}

export function buildCodexThreadOptions(
  spec: LlmModelSpec,
  workingDirectory: string,
): ThreadOptions {
  return {
    model: spec.modelId,
    ...effortOption(spec.effort),
    workingDirectory,
    sandboxMode: "read-only",
    approvalPolicy: "never",
    skipGitRepoCheck: true,
    networkAccessEnabled: false,
    webSearchMode: "disabled",
  }
}

export async function runCodexQuery(
  options: CodexRunOptions,
  config: CodexLlmProviderRuntimeConfig | undefined,
): Promise<LlmResult> {
  return collectCodexStream(runCodexQueryStream(options, config))
}

export async function* runCodexQueryStream(
  options: CodexRunOptions,
  config: CodexLlmProviderRuntimeConfig | undefined,
): AsyncIterable<LlmStreamEvent> {
  const tempDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-prompt-reply-"),
  )
  let cleanupFailure: unknown
  let terminalEvent:
    | Extract<LlmStreamEvent, { readonly kind: "done" }>
    | undefined
  try {
    const threadOptions = buildCodexThreadOptions(options.spec, tempDir)
    const wrappedPrompt = `${PROMPT_REPLY_PREAMBLE}${options.prompt}`
    for await (const event of runCodexTurnStream(
      options,
      config,
      threadOptions,
      wrappedPrompt,
    )) {
      if (event.kind === "done") {
        terminalEvent = event
      } else {
        yield event
      }
    }
  } finally {
    try {
      await fs.rm(tempDir, { recursive: true, force: true })
    } catch (error) {
      cleanupFailure = error
    }
  }
  if (cleanupFailure !== undefined) {
    throw new Error(
      `Could not remove the Codex working folder "${tempDir}": ${errorMessage(cleanupFailure)}`,
      { cause: cleanupFailure },
    )
  }
  if (terminalEvent !== undefined) {
    yield terminalEvent
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function collectCodexStream(
  stream: AsyncIterable<LlmStreamEvent>,
): Promise<LlmResult> {
  let reply = ""
  let usage: LlmResult["usage"] | null = null
  for await (const event of stream) {
    if (event.kind === "text-delta") {
      reply += event.text
    } else if (event.kind === "done") {
      usage = event.usage
    }
  }
  if (usage === null) {
    throw new Error("Codex stream ended without a terminal usage event.")
  }
  return { reply, usage }
}

async function* runCodexTurnStream(
  options: CodexRunOptions,
  config: CodexLlmProviderRuntimeConfig | undefined,
  threadOptions: ThreadOptions,
  prompt: string,
): AsyncIterable<LlmStreamEvent> {
  const resolved = resolveCodexAuth(config)

  const start = Date.now()
  const recorder: CodexTraceRecorder = createCodexTraceRecorder(options.trace)

  try {
    yield { kind: "activity", label: "Contacting Codex." }
    if (options.signal?.aborted) {
      throw new Error("Operation cancelled.")
    }
    const codex = (options.factory ?? defaultCodexFactory)(
      resolved.clientOptions,
    )
    const thread = codex.startThread(threadOptions)
    const streamed = await thread.runStreamed(prompt, {
      signal: options.signal,
    })

    const emittedTextLengthsByItemId = new Map<string, number>()
    let terminalOutcome: CodexTurnTerminalOutcome | null = null
    for await (const event of streamed.events as AsyncIterable<ThreadEvent>) {
      if (options.signal?.aborted) {
        throw new Error("Operation cancelled.")
      }
      if (event.type === "item.started") {
        const label = codexActivityLabel(event.item, "started")
        if (label !== null) {
          yield { kind: "activity", label }
        }
        recorder.recordItemStarted(event.item)
        continue
      }
      if (event.type === "item.updated") {
        if (event.item.type === "agent_message") {
          const suffix = agentMessageTextSuffix(
            event.item,
            emittedTextLengthsByItemId,
          )
          if (suffix.length > 0) {
            yield { kind: "text-delta", text: suffix }
          }
        } else {
          const label = codexActivityLabel(event.item, "updated")
          if (label !== null) {
            yield { kind: "activity", label }
          }
        }
        recorder.recordItemUpdated(event.item)
        continue
      }
      if (event.type === "item.completed") {
        if (event.item.type === "agent_message") {
          const suffix = agentMessageTextSuffix(
            event.item,
            emittedTextLengthsByItemId,
          )
          if (suffix.length > 0) {
            yield { kind: "text-delta", text: suffix }
          }
          recorder.recordAgentMessage(event.item)
        } else {
          const label = codexActivityLabel(event.item, "completed")
          if (label !== null) {
            yield { kind: "activity", label }
          }
          if (event.item.type === "reasoning") {
            recorder.recordReasoning(event.item)
          } else if (event.item.type === "error") {
            recorder.recordError(event.item.message)
          } else {
            recorder.recordItemCompleted(event.item)
          }
        }
        continue
      }
      if (event.type === "turn.started") {
        yield { kind: "activity", label: "Codex started working." }
        continue
      }
      if (event.type === "turn.completed") {
        recorder.recordUsage(event.usage)
        terminalOutcome = {
          kind: "completed",
          usage: mapCodexUsage(
            event.usage,
            Date.now() - start,
            resolved.authMode,
          ),
        }
        continue
      }
      if (event.type === "turn.failed") {
        terminalOutcome = { kind: "failed", message: event.error.message }
        recorder.recordError(terminalOutcome.message)
        break
      }
      // Codex prints a top-level error event as a retry notice and keeps
      // running; a turn that really fails ends with turn.failed.
      if (event.type === "error") {
        recorder.recordError(event.message)
        yield { kind: "activity", label: shortActivityText(event.message) }
      }
    }
    if (options.signal?.aborted) {
      throw new Error("Operation cancelled.")
    }
    if (terminalOutcome === null) {
      throw new Error("Codex stream ended without a terminal usage event.")
    }
    if (terminalOutcome.kind === "failed") {
      throw new Error(terminalOutcome.message)
    }
    yield { kind: "done", usage: terminalOutcome.usage }
  } catch (cause) {
    throw toCodexError(cause, resolved.authMode, options.signal)
  }
}

function agentMessageTextSuffix(
  item: Extract<ThreadItem, { type: "agent_message" }>,
  emittedTextLengthsByItemId: Map<string, number>,
): string {
  const previousLength = emittedTextLengthsByItemId.get(item.id) ?? 0
  const nextLength = item.text.length
  emittedTextLengthsByItemId.set(item.id, Math.max(previousLength, nextLength))
  if (nextLength <= previousLength) return ""
  return item.text.slice(previousLength)
}

function defaultCodexFactory(options: CodexOptions): Codex {
  return new Codex(options)
}
