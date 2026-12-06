// LlmPort wraps the prompt/reply LlmTextClient from
// @repo-edu/integrations-llm-contract. This package re-declares the relevant
// types instead of importing them so it stays free of inter-package coupling
// and continues to be browser-safe.

export type LlmProvider = "claude" | "codex"

export type LlmEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"

export type LlmAuthMode = "subscription" | "api"

export type LlmModelSpec = {
  provider: LlmProvider
  family: string
  modelId: string
  effort: LlmEffort
}

export type LlmProviderRuntimeConfig = {
  authMode?: LlmAuthMode
  env?: Record<string, string>
  apiKey?: string
  baseUrl?: string
}

export type ClaudeLlmProviderRuntimeConfig = LlmProviderRuntimeConfig & {
  maxTokens?: number
}

export type CodexLlmProviderRuntimeConfig = LlmProviderRuntimeConfig & {
  binaryPath?: string
}

export type LlmRuntimeConfig = {
  claude?: ClaudeLlmProviderRuntimeConfig
  codex?: CodexLlmProviderRuntimeConfig
}

export type LlmRunRequest = {
  spec: LlmModelSpec
  prompt: string
  runtimeConfig?: LlmRuntimeConfig
  signal?: AbortSignal
}

export type LlmUsage = {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  wallMs: number
  authMode: LlmAuthMode
}

export type LlmRunResult = {
  reply: string
  usage: LlmUsage
}

export type LlmStreamEvent =
  | { kind: "text-delta"; text: string }
  | { kind: "activity"; label: string }
  | { kind: "done"; usage: LlmUsage }

export type LlmPort = {
  run(request: LlmRunRequest): Promise<LlmRunResult>
  stream(request: LlmRunRequest): AsyncIterable<LlmStreamEvent>
}
