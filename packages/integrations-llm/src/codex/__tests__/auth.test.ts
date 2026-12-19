import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import { LlmError } from "@repo-edu/integrations-llm-contract"
import { resolveCodexAuth } from "../auth"

const CODEX = "CODEX_API_KEY"
const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")

function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  Object.defineProperty(process, "platform", {
    ...platformDescriptor,
    value: platform,
  })
  try {
    return run()
  } finally {
    if (platformDescriptor) {
      Object.defineProperty(process, "platform", platformDescriptor)
    }
  }
}

let saved: string | undefined
let savedParent: string | undefined
let savedRunAsNode: string | undefined

beforeEach(() => {
  saved = process.env[CODEX]
  savedParent = process.env.CODEX_TEST_PARENT
  savedRunAsNode = process.env.ELECTRON_RUN_AS_NODE
  delete process.env[CODEX]
  delete process.env.CODEX_TEST_PARENT
  delete process.env.ELECTRON_RUN_AS_NODE
})

afterEach(() => {
  if (saved === undefined) {
    delete process.env[CODEX]
  } else {
    process.env[CODEX] = saved
  }
  if (savedParent === undefined) {
    delete process.env.CODEX_TEST_PARENT
  } else {
    process.env.CODEX_TEST_PARENT = savedParent
  }
  if (savedRunAsNode === undefined) {
    delete process.env.ELECTRON_RUN_AS_NODE
  } else {
    process.env.ELECTRON_RUN_AS_NODE = savedRunAsNode
  }
})

describe("resolveCodexAuth", () => {
  it("infers subscription mode when no key is present", () => {
    const resolved = resolveCodexAuth(undefined)
    assert.equal(resolved.authMode, "subscription")
    assert.equal(resolved.clientOptions.apiKey, undefined)
    assert.equal(resolved.clientOptions.env?.[CODEX], undefined)
  })

  it("infers api mode when CODEX_API_KEY is in process.env", () => {
    process.env[CODEX] = "secret-from-shell"
    const resolved = resolveCodexAuth(undefined)
    assert.equal(resolved.authMode, "api")
    assert.equal(resolved.clientOptions.apiKey, "secret-from-shell")
    assert.equal(resolved.clientOptions.env?.[CODEX], "secret-from-shell")
  })

  it("explicit api with config.apiKey wins over env var", () => {
    process.env[CODEX] = "shell-key"
    const resolved = resolveCodexAuth({
      authMode: "api",
      apiKey: "config-key",
    })
    assert.equal(resolved.authMode, "api")
    assert.equal(resolved.clientOptions.apiKey, "config-key")
    assert.equal(resolved.clientOptions.env?.[CODEX], "config-key")
  })

  it("explicit subscription strips CODEX_API_KEY from env", () => {
    process.env[CODEX] = "shell-key"
    const resolved = resolveCodexAuth({ authMode: "subscription" })
    assert.equal(resolved.authMode, "subscription")
    assert.equal(resolved.clientOptions.apiKey, undefined)
    assert.equal(resolved.clientOptions.env?.[CODEX], undefined)
    assert.equal(process.env[CODEX], "shell-key")
  })

  it("explicit subscription strips a config.env override too", () => {
    const resolved = resolveCodexAuth({
      authMode: "subscription",
      env: { [CODEX]: "from-config" },
    })
    assert.equal(resolved.authMode, "subscription")
    assert.equal(resolved.clientOptions.env?.[CODEX], undefined)
  })

  it("explicit subscription strips differently capitalised CODEX_API_KEY on Windows", () => {
    process.env.Codex_Api_Key = "shell-key"
    try {
      const resolved = withPlatform("win32", () =>
        resolveCodexAuth({
          authMode: "subscription",
          env: {
            codex_api_key: "config-key",
            OPENAI_ORG: "org-1",
          },
        }),
      )
      assert.equal(resolved.authMode, "subscription")
      assert.equal(resolved.clientOptions.env?.[CODEX], undefined)
      assert.equal(resolved.clientOptions.env?.Codex_Api_Key, undefined)
      assert.equal(resolved.clientOptions.env?.codex_api_key, undefined)
      assert.equal(resolved.clientOptions.env?.OPENAI_ORG, "org-1")
      assert.equal(process.env.Codex_Api_Key, "shell-key")
    } finally {
      delete process.env.Codex_Api_Key
    }
  })

  it("explicit subscription preserves differently capitalised names on case-sensitive platforms", () => {
    const resolved = withPlatform("linux", () =>
      resolveCodexAuth({
        authMode: "subscription",
        env: {
          [CODEX]: "upper-key",
          Codex_Api_Key: "mixed-key",
          OPENAI_ORG: "org-1",
        },
      }),
    )
    assert.equal(resolved.authMode, "subscription")
    assert.equal(resolved.clientOptions.env?.[CODEX], undefined)
    assert.equal(resolved.clientOptions.env?.Codex_Api_Key, "mixed-key")
    assert.equal(resolved.clientOptions.env?.OPENAI_ORG, "org-1")
  })

  it("explicit api throws LlmError('auth', ...) when no key resolves", () => {
    assert.throws(
      () => resolveCodexAuth({ authMode: "api" }),
      (error: unknown) =>
        error instanceof LlmError &&
        error.kind === "auth" &&
        error.context.provider === "codex" &&
        error.context.authMode === "api" &&
        error.context.outcome === "refused",
    )
  })

  it("builds immutable SDK options with the complete child environment", () => {
    process.env.CODEX_TEST_PARENT = "parent"
    process.env.ELECTRON_RUN_AS_NODE = "1"
    const resolved = resolveCodexAuth({
      authMode: "api",
      apiKey: "k",
      baseUrl: "https://example.invalid",
      binaryPath: "/opt/codex",
      env: { OPENAI_ORG: "org-1", [CODEX]: "ignored" },
    })
    assert.equal(resolved.clientOptions.baseUrl, "https://example.invalid")
    assert.equal(resolved.clientOptions.codexPathOverride, "/opt/codex")
    assert.equal(resolved.clientOptions.env?.OPENAI_ORG, "org-1")
    assert.equal(resolved.clientOptions.env?.CODEX_TEST_PARENT, "parent")
    assert.equal(resolved.clientOptions.env?.ELECTRON_RUN_AS_NODE, undefined)
    assert.equal(resolved.clientOptions.env?.[CODEX], "k")
    assert.equal(Object.isFrozen(resolved), true)
    assert.equal(Object.isFrozen(resolved.clientOptions), true)
    assert.equal(Object.isFrozen(resolved.clientOptions.env), true)
  })
})
