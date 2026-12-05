import {
  defaultAppCredentials,
  type PersistedAppCredentials,
} from "@repo-edu/domain/settings"
import { createNodeLlmPort, createNodeLlmTextClient } from "@repo-edu/host-node"
import type { ChildProcessLifetimeController } from "@repo-edu/host-node/child-process-lifetime"
import type { NodeCodexSdkHostCommand } from "@repo-edu/host-node/llm"
import type {
  LlmPort,
  LlmRunRequest,
  LlmRunResult,
  LlmStreamEvent,
} from "@repo-edu/host-runtime-contract"
import type {
  LlmRuntimeConfig,
  LlmTextClient,
} from "@repo-edu/integrations-llm-contract"
import { desktopLlmRuntimeConfigFromSettings } from "./llm-runtime-config"

type LlmConnectionDraft = {
  provider: "claude" | "codex"
  authMode: "subscription" | "api"
  apiKey: string
  maxTokens?: number
}

type DesktopLlmInputs = {
  readonly childProcessLifetimeController: ChildProcessLifetimeController
  readonly codexSdkHostCommand: NodeCodexSdkHostCommand
  readonly packagedCodexBinaryPath: string | undefined
}

export type DesktopLlm = ReturnType<typeof createDesktopLlm>

/**
 * Owns the active LLM adapter behind one stable port. The adapter is rebuilt
 * whenever the active LLM connection or its credentials change so a settings
 * save reaches the next workflow invocation without recreating the tRPC router.
 */
export function createDesktopLlm(inputs: DesktopLlmInputs) {
  const {
    childProcessLifetimeController,
    codexSdkHostCommand,
    packagedCodexBinaryPath,
  } = inputs
  let activePort: LlmPort = createNodeLlmPort(
    childProcessLifetimeController,
    undefined,
    { codexSdkHost: codexSdkHostCommand },
  )
  let activeCredentialsKey = llmCredentialsSubsetKey(defaultAppCredentials)

  const port: LlmPort = {
    run(request: LlmRunRequest): Promise<LlmRunResult> {
      return activePort.run(request)
    },
    stream(request: LlmRunRequest): AsyncIterable<LlmStreamEvent> {
      return activePort.stream(request)
    },
  }

  function rebuild(settings: PersistedAppCredentials | null): void {
    // The Codex binary path is a host constant the SDK needs in packaged builds,
    // so seed the port even when no credentials loaded: absent credentials
    // resolve to no active connection and contribute only the host carrier.
    const resolved = settings ?? defaultAppCredentials
    activeCredentialsKey = llmCredentialsSubsetKey(resolved)
    activePort = createNodeLlmPort(
      childProcessLifetimeController,
      desktopLlmRuntimeConfigFromSettings(resolved, {
        codexBinaryPath: packagedCodexBinaryPath,
      }),
      { codexSdkHost: codexSdkHostCommand },
    )
  }

  // Credential saves rebuild the port only when the LLM subset changes, so an
  // LMS or Git connection edit does not churn the provider SDK clients.
  function rebuildIfCredentialsChanged(
    credentials: PersistedAppCredentials,
  ): void {
    if (llmCredentialsSubsetKey(credentials) === activeCredentialsKey) {
      return
    }
    rebuild(credentials)
  }

  function createDraftTextClient(draft: LlmConnectionDraft): LlmTextClient {
    return createNodeLlmTextClient(
      childProcessLifetimeController,
      configForDraft(draft, packagedCodexBinaryPath),
      { codexSdkHost: codexSdkHostCommand },
    )
  }

  return { port, rebuild, rebuildIfCredentialsChanged, createDraftTextClient }
}

function configForDraft(
  draft: LlmConnectionDraft,
  packagedCodexBinaryPath: string | undefined,
): LlmRuntimeConfig {
  const providerConfig =
    draft.authMode === "subscription"
      ? { authMode: draft.authMode }
      : { authMode: draft.authMode, apiKey: draft.apiKey }
  if (draft.provider === "claude") {
    return {
      claude:
        draft.authMode === "api"
          ? {
              ...providerConfig,
              maxTokens: draft.maxTokens,
            }
          : providerConfig,
    }
  }
  return { codex: { ...providerConfig, binaryPath: packagedCodexBinaryPath } }
}

// Identifies the LLM-relevant credential subset (connection records and the
// active LLM id). The port always carries the host Codex binary carrier, so
// only a change to this subset can alter the resolved runtime config.
function llmCredentialsSubsetKey(credentials: PersistedAppCredentials): string {
  return JSON.stringify({
    activeLlmConnectionId: credentials.activeLlmConnectionId,
    llmConnections: credentials.llmConnections,
  })
}
