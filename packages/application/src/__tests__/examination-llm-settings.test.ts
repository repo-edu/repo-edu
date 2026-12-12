import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type {
  ExaminationGenerateQuestionsInput,
  ExaminationLlmSettings,
  ExaminationLookupQuestionsInput,
} from "@repo-edu/application-contract"
import {
  CommandOutcomeError,
  serializeExaminationArchiveStorageKey,
} from "@repo-edu/application-contract"
import type {
  FileSystemPort,
  LlmPort,
  LlmRunRequest,
  LlmRunResult,
  LlmStreamEvent,
  TokenizerPort,
} from "@repo-edu/host-runtime-contract"
import { createExaminationWorkflowHandlers } from "../examination-workflows/examination-workflows.js"
import { createInMemoryExaminationArchive } from "./helpers/in-memory-examination-archive.js"

function recordingLlm(reply: string) {
  const requests: LlmRunRequest[] = []
  const usage = {
    inputTokens: 10,
    cachedInputTokens: 0,
    outputTokens: 5,
    reasoningOutputTokens: 0,
    wallMs: 5,
    authMode: "subscription" as const,
  }
  const port: LlmPort = {
    async run(request: LlmRunRequest): Promise<LlmRunResult> {
      requests.push(request)
      return {
        reply,
        usage,
      }
    },
    async *stream(request: LlmRunRequest): AsyncIterable<LlmStreamEvent> {
      requests.push(request)
      yield { kind: "text-delta", text: reply }
      yield { kind: "done", usage }
    },
  }
  return { port, requests }
}

const sampleReply = JSON.stringify({
  questions: [
    {
      question: "Q1?",
      answer: "A1.",
      anchor: { sourceId: "E1", lineRange: null },
    },
  ],
})

const tokenizer: TokenizerPort = {
  async loadTokenizerLanguage() {
    throw new Error("Tokenizer not available in this test.")
  },
}

const stubFileSystem: FileSystemPort = {
  userHomeSystemDirectories: [],
  inspect: async () => [],
  stat: async () => ({ kind: "directory", size: null }),
  applyBatch: async () => ({ completed: [] }),
  createTempDirectory: async () => "/tmp/repo-edu-test",
  listDirectory: async () => [],
  listFiles: async () => [],
  readFileInsideRoot: async () => ({
    relativePath: "main.ts",
    bytes: new TextEncoder().encode("const answer = 42\n"),
  }),
}

function baseInput(
  llmSettings: ExaminationLlmSettings,
): ExaminationGenerateQuestionsInput {
  return {
    personId: "p_1",
    contentScopeId: "a".repeat(40),
    localIdentityContext: {
      names: [],
      emails: [],
      opaqueIdentifiers: [],
      gitUsernames: [],
    },
    excerpts: [{ filePath: "src/a.unknown", startLine: 1, lines: ["line"] }],
    excerptFileSources: { "src/a.unknown": "line" },
    questionCount: 1,
    llmSettings,
  }
}

function baseLookupInput(
  llmSettings: ExaminationLlmSettings,
): ExaminationLookupQuestionsInput {
  const input = baseInput(llmSettings)
  return {
    personId: input.personId,
    contentScopeId: input.contentScopeId,
    localIdentityContext: input.localIdentityContext,
    excerpts: input.excerpts,
    excerptFileSources: input.excerptFileSources,
    questionCount: input.questionCount,
    llmSettings: input.llmSettings,
  }
}

describe("examination workflow — LLM settings resolution", () => {
  it("rejects when no LLM connection is configured", async () => {
    const archive = createInMemoryExaminationArchive()
    const { port } = recordingLlm(sampleReply)
    const handlers = createExaminationWorkflowHandlers({
      llm: port,
      archive,
      tokenizer,
      fileSystem: stubFileSystem,
    })

    await assert.rejects(
      () =>
        handlers["examination.generateQuestions"](
          baseInput({
            llmConnections: [],
            activeLlmConnectionId: null,
            examinationModelsByProvider: {},
          }),
        ),
      (error: unknown) =>
        error instanceof CommandOutcomeError &&
        error.outcome.disposition === "refused" &&
        error.outcome.error.type === "validation",
    )
  })

  it("rejects malformed LLM settings before model resolution", async () => {
    const archive = createInMemoryExaminationArchive()
    const { port } = recordingLlm(sampleReply)
    const handlers = createExaminationWorkflowHandlers({
      llm: port,
      archive,
      tokenizer,
      fileSystem: stubFileSystem,
    })

    await assert.rejects(
      () =>
        handlers["examination.generateQuestions"](
          baseInput({} as ExaminationLlmSettings),
        ),
      (error: unknown) => {
        assert.ok(error instanceof CommandOutcomeError)
        assert.equal(error.outcome.disposition, "refused")
        if (error.outcome.disposition !== "refused") return false
        const appError = error.outcome.error
        assert.equal(appError.type, "validation")
        assert.ok(
          appError.type === "validation" &&
            appError.issues.some(
              (issue) =>
                "path" in issue && issue.path === "llmSettings.llmConnections",
            ),
        )
        return true
      },
    )
  })

  it("uses the per-provider default when settings entry is missing", async () => {
    const archive = createInMemoryExaminationArchive()
    const { port, requests } = recordingLlm(sampleReply)
    const handlers = createExaminationWorkflowHandlers({
      llm: port,
      archive,
      tokenizer,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["examination.generateQuestions"](
      baseInput({
        llmConnections: [
          {
            id: "claude-1",
            name: "Claude",
            provider: "claude",
            authMode: "subscription",
            apiKey: "",
          },
        ],
        activeLlmConnectionId: "claude-1",
        examinationModelsByProvider: {},
      }),
    )

    assert.equal(requests[0]?.spec.provider, "claude")
    // Claude examination default (sonnet, medium) → catalog code "22"
    assert.equal(result.archivedProvenance.model, "22")
  })

  it("passes the active connection auth config to the LLM port", async () => {
    const archive = createInMemoryExaminationArchive()
    const { port, requests } = recordingLlm(sampleReply)
    const handlers = createExaminationWorkflowHandlers({
      llm: port,
      archive,
      tokenizer,
      fileSystem: stubFileSystem,
    })

    await handlers["examination.generateQuestions"](
      baseInput({
        llmConnections: [
          {
            id: "claude-api",
            name: "Claude API",
            provider: "claude",
            authMode: "api",
            apiKey: "sk-ant-test",
            maxTokens: 1234,
          },
        ],
        activeLlmConnectionId: "claude-api",
        examinationModelsByProvider: {},
      }),
    )

    assert.deepStrictEqual(requests[0]?.runtimeConfig, {
      claude: {
        authMode: "api",
        apiKey: "sk-ant-test",
        maxTokens: 1234,
      },
    })
  })

  it("uses the explicit model code when set for the active provider", async () => {
    const archive = createInMemoryExaminationArchive()
    const { port, requests } = recordingLlm(sampleReply)
    const handlers = createExaminationWorkflowHandlers({
      llm: port,
      archive,
      tokenizer,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["examination.generateQuestions"](
      baseInput({
        llmConnections: [
          {
            id: "claude-1",
            name: "Claude",
            provider: "claude",
            authMode: "subscription",
            apiKey: "",
          },
        ],
        activeLlmConnectionId: "claude-1",
        examinationModelsByProvider: { claude: "33" },
      }),
    )

    assert.equal(requests[0]?.spec.modelId, "claude-opus-4-8")
    assert.equal(requests[0]?.spec.effort, "high")
    assert.equal(result.archivedProvenance.model, "33")
  })

  it("rejects when the explicit model code targets a different provider", async () => {
    const archive = createInMemoryExaminationArchive()
    const { port } = recordingLlm(sampleReply)
    const handlers = createExaminationWorkflowHandlers({
      llm: port,
      archive,
      tokenizer,
      fileSystem: stubFileSystem,
    })

    await assert.rejects(
      () =>
        handlers["examination.generateQuestions"](
          baseInput({
            llmConnections: [
              {
                id: "claude-1",
                name: "Claude",
                provider: "claude",
                authMode: "subscription",
                apiKey: "",
              },
            ],
            activeLlmConnectionId: "claude-1",
            examinationModelsByProvider: { claude: "c542" },
          }),
        ),
      (error: unknown) =>
        error instanceof CommandOutcomeError &&
        error.outcome.disposition === "refused" &&
        error.outcome.error.type === "validation" &&
        /does not match the active LLM connection/.test(
          (error as { message: string }).message,
        ),
    )
  })

  it("misses the archive when the active model code or effort differs", async () => {
    const archive = createInMemoryExaminationArchive()
    const { port } = recordingLlm(sampleReply)
    const handlers = createExaminationWorkflowHandlers({
      llm: port,
      archive,
      tokenizer,
      fileSystem: stubFileSystem,
    })

    const baseSettings: ExaminationLlmSettings = {
      llmConnections: [
        {
          id: "claude-1",
          name: "Claude",
          provider: "claude",
          authMode: "subscription",
          apiKey: "",
        },
      ],
      activeLlmConnectionId: "claude-1",
      examinationModelsByProvider: { claude: "22" },
    }

    await handlers["examination.generateQuestions"](baseInput(baseSettings))
    const second = await handlers["examination.generateQuestions"](
      baseInput({
        ...baseSettings,
        examinationModelsByProvider: { claude: "33" },
      }),
    )

    assert.equal(second.fromArchive, false)
  })

  it("lists archived sets for the same excerpts when the active model differs", async () => {
    const archive = createInMemoryExaminationArchive()
    const { port } = recordingLlm(sampleReply)
    const handlers = createExaminationWorkflowHandlers({
      llm: port,
      archive,
      tokenizer,
      fileSystem: stubFileSystem,
    })

    const baseSettings: ExaminationLlmSettings = {
      llmConnections: [
        {
          id: "claude-1",
          name: "Claude",
          provider: "claude",
          authMode: "subscription",
          apiKey: "",
        },
      ],
      activeLlmConnectionId: "claude-1",
      examinationModelsByProvider: { claude: "22" },
    }

    await handlers["examination.generateQuestions"](baseInput(baseSettings))
    const lookup = await handlers["examination.lookupQuestions"](
      baseLookupInput({
        ...baseSettings,
        examinationModelsByProvider: { claude: "33" },
      }),
    )

    const requestedKey = serializeExaminationArchiveStorageKey(
      lookup.requestedKey,
    )
    assert.equal(
      lookup.availableSets.some(
        (set) =>
          serializeExaminationArchiveStorageKey(set.key) === requestedKey,
      ),
      false,
    )
    assert.equal(lookup.availableSets.length, 1)
    assert.equal(lookup.availableSets[0]?.archivedProvenance.model, "22")
  })
})
