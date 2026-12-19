import assert from "node:assert/strict"
import { beforeEach, describe, it } from "node:test"
import {
  type ExaminationGenerateQuestionsInput,
  type ExaminationGenerateQuestionsResult,
  type ExaminationLookupQuestionsResult,
  serializeExaminationArchiveStorageKey,
} from "@repo-edu/application-contract"
import type { PersistedLlmConnection } from "@repo-edu/domain/connection"
import type { LlmEffort } from "@repo-edu/integrations-llm-contract"
import type { RendererHost } from "@repo-edu/renderer-host-contract"
import { Window } from "happy-dom"
import React from "react"
import { jsx } from "react/jsx-runtime"
import { renderToStaticMarkup } from "react-dom/server"
import { ExaminationControlsCard } from "../components/tabs/examination/ExaminationControlsCard.js"
import { applyLookupPublication } from "../components/tabs/examination/examination-lookup-body.js"
import { SubjectList } from "../components/tabs/examination/SubjectList.js"
import {
  buildSourceIdentity,
  buildSourceSessionKey,
  buildSourceSummaryKey,
  type SubmissionExaminationSource,
} from "../components/tabs/examination/source.js"
import {
  type ExaminationEngineViewModel,
  useExaminationEngine,
} from "../components/tabs/examination/use-examination-engine.js"
import { RendererHostProvider } from "../contexts/renderer-host.js"
import { WorkflowClientProvider } from "../contexts/workflow-client.js"
import {
  clearSessionController,
  SessionControllerProvider,
  setSessionController,
} from "../session/session-controller-context.js"
import { useExaminationStore } from "../stores/examination-store.js"
import { useToastStore } from "../stores/toast-store.js"
import {
  deferred,
  makeSettings,
  resetStores,
  startController,
  testSessionStart,
  workflowClient,
} from "./session-controller.test-support.js"

const source: SubmissionExaminationSource = {
  kind: "submission",
  folderPath: "/submission",
  contentScopeId: "submission-scope",
  subject: {
    id: "student",
    name: "Student",
    email: "student@example.test",
    lines: 1,
    linesPercent: 100,
    excerpts: [{ filePath: "main.ts", startLine: 1, lines: ["return 1"] }],
    excerptFileSources: { "main.ts": "return 1" },
    excerptScopeId: "excerpt-scope",
  },
  localIdentityContext: {
    names: [],
    emails: [],
    opaqueIdentifiers: [],
    gitUsernames: [],
  },
}
const identity = buildSourceIdentity({
  source,
  subject: source.subject,
  questionCount: 4,
  model: "22",
  effort: "medium",
})
const sourceSessionKey = buildSourceSessionKey(identity, null)
const sourceSummaryKey = buildSourceSummaryKey(source, null)

function questionSet(
  count: number,
  options?: {
    model?: string
    effort?: LlmEffort
    generationContextFingerprint?: string
    createdAtMs?: number
    prefix?: string
  },
): ExaminationGenerateQuestionsResult {
  const model = options?.model ?? identity.model
  const effort = options?.effort ?? identity.effort
  const prefix = options?.prefix ?? "Question"
  return {
    key: {
      personId: source.subject.id,
      contentScopeId: source.contentScopeId,
      questionCount: count,
      providerPayloadFingerprint: "b".repeat(64),
      generationContextFingerprint:
        options?.generationContextFingerprint ?? "c".repeat(64),
    },
    questions: Array.from({ length: count }, (_, index) => ({
      question: `${prefix} ${index + 1}?`,
      answer: `Answer ${index + 1}.`,
      anchor: { sourceId: "E1", lineRange: { start: 1, end: 1 } },
    })),
    usage: null,
    fromArchive: true,
    requestedQuestionCount: count,
    archivedProvenance: {
      model,
      effort,
      questionCount: count,
      usage: null,
      createdAtMs: options?.createdAtMs ?? 0,
      redactionPolicyVersion: 1,
      promptTemplateVersion: 1,
    },
    sourceReferences: [
      {
        sourceId: "E1",
        occurrences: [{ filePath: "main.ts", lineRange: { start: 1, end: 1 } }],
      },
    ],
  }
}

function EngineProbe({
  onView,
}: {
  onView: (view: ExaminationEngineViewModel) => void
}) {
  onView(useExaminationEngine({ source, emptyBlocker: null }))
  return null
}

async function harness(
  run: Parameters<typeof workflowClient>[0],
  host: Pick<RendererHost, "pickUserFile" | "pickSaveTarget"> = {
    pickUserFile: async () => null,
    pickSaveTarget: async () => null,
  },
) {
  const controller = startController({
    workflowClient: workflowClient(async (id, input) => {
      if (id === "course.list") return []
      if (id === "settings.loadApp") {
        return makeSettings({
          activeSurface: { kind: "home" },
          llmConnections: [
            {
              id: "claude",
              name: "Claude",
              provider: "claude",
              authMode: "subscription",
              apiKey: "",
            },
          ],
          activeLlmConnectionId: "claude",
          examinationModelsByProvider: { claude: "22" },
        })
      }
      return run(id, input)
    }),
  })
  await controller.waitForIdle()
  useExaminationStore.getState().activateSource({
    sourceSessionKey,
    sourceSummaryKey,
    subjectId: identity.subjectId,
    subjectIds: [source.subject.id],
    selectedSubjectId: source.subject.id,
    defaultPreferences: {
      questionCount: 4,
      activeConnectionId: "claude",
      modelCode: "22",
      effort: "medium",
    },
  })
  let view: ExaminationEngineViewModel | undefined
  // Keep the commands from this render while a lookup publishes later.
  renderToStaticMarkup(
    jsx(SessionControllerProvider, {
      controller,
      children: jsx(WorkflowClientProvider, {
        value: controller.operations,
        children: jsx(RendererHostProvider, {
          value: host as RendererHost,
          children: jsx(EngineProbe, {
            onView: (next: ExaminationEngineViewModel) => {
              view = next
            },
          }),
        }),
      }),
    }),
  )
  assert.ok(view)
  return { controller, commands: view.commands }
}

async function mountEngine(
  t: { after: (fn: () => Promise<void> | void) => void },
  run: Parameters<typeof workflowClient>[0],
  llmConfig?: {
    llmConnections: PersistedLlmConnection[]
    activeLlmConnectionId: string | null
    examinationModelsByProvider: Partial<Record<"claude" | "codex", string>>
  },
) {
  const window = new Window()
  const globals = {
    window,
    document: window.document,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  }
  const { createRoot } = await import("react-dom/client")
  const connections: PersistedLlmConnection[] = llmConfig?.llmConnections ?? [
    {
      id: "claude",
      name: "Claude",
      provider: "claude",
      authMode: "subscription",
      apiKey: "",
    },
  ]
  const activeLlmConnectionId =
    llmConfig !== undefined ? llmConfig.activeLlmConnectionId : "claude"
  const examinationModelsByProvider =
    llmConfig?.examinationModelsByProvider ?? { claude: "22" }
  const savedSettingsCalls: string[] = []
  const controller = startController({
    workflowClient: workflowClient(async (id, input) => {
      if (id === "course.list") return []
      if (id === "settings.loadApp") {
        return makeSettings({
          activeSurface: { kind: "home" },
          llmConnections: connections,
          activeLlmConnectionId,
          examinationModelsByProvider,
        })
      }
      if (
        id === "settings.savePreferences" ||
        id === "settings.saveCredentials"
      ) {
        savedSettingsCalls.push(id)
        return undefined
      }
      return run(id, input)
    }),
  })
  await controller.waitForIdle()
  setSessionController(controller)
  const container = window.document.createElement("div")
  window.document.body.appendChild(container)
  const root = createRoot(container as unknown as HTMLElement)
  t.after(async () => {
    await React.act(async () => {
      await controller.waitForIdle()
      root.unmount()
    })
    controller.dispose()
    clearSessionController(controller)
    await window.happyDOM.close()
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key]
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  let view: ExaminationEngineViewModel | undefined
  await React.act(async () => {
    root.render(
      jsx(SessionControllerProvider, {
        controller,
        children: jsx(WorkflowClientProvider, {
          value: controller.operations,
          children: jsx(RendererHostProvider, {
            value: {
              pickUserFile: async () => null,
              pickSaveTarget: async () => null,
            } as unknown as RendererHost,
            children: jsx(EngineProbe, {
              onView: (next: ExaminationEngineViewModel) => {
                view = next
              },
            }),
          }),
        }),
      }),
    )
  })
  const getView = (): ExaminationEngineViewModel => {
    assert.ok(view)
    return view
  }
  const actCommand = async (
    action: (current: ExaminationEngineViewModel) => void,
  ) => {
    await React.act(async () => {
      action(getView())
    })
    await React.act(async () => {
      await controller.waitForIdle()
    })
  }
  return { controller, getView, actCommand, savedSettingsCalls }
}

beforeEach(() => {
  resetStores()
  useExaminationStore.getState().reset()
})

describe("examination engine", () => {
  for (const action of ["generate", "regenerate"] as const) {
    it(`builds the ${action} generation command after a paused archive publication`, async (t) => {
      const entered = deferred<void>()
      const lookup = deferred<ExaminationLookupQuestionsResult>()
      const archived = questionSet(4)
      const generated = questionSet(action === "generate" ? 8 : 4)
      const inputs: ExaminationGenerateQuestionsInput[] = []
      const { controller, commands } = await harness(async (id, input) => {
        if (id === "examination.lookupQuestions") {
          entered.resolve()
          return lookup.promise
        }
        assert.equal(id, "examination.generateQuestions")
        inputs.push(input as ExaminationGenerateQuestionsInput)
        return generated
      })
      t.after(() => controller.dispose())
      const publication = controller.operations.execute(
        testSessionStart("analysisRun"),
        "examination.lookupQuestions",
        async (scope) => {
          const started = useExaminationStore
            .getState()
            .startLookup(sourceSessionKey)
          assert.ok(started)
          const result = await scope.run("examination.lookupQuestions", {
            personId: source.subject.id,
            contentScopeId: source.contentScopeId,
            localIdentityContext: source.localIdentityContext,
            excerpts: source.subject.excerpts,
            excerptFileSources: source.subject.excerptFileSources,
            questionCount: 4,
            llmSettings: {
              llmConnections: [],
              activeLlmConnectionId: null,
              examinationModelsByProvider: {},
            },
          })
          scope.publish(() =>
            applyLookupPublication(
              result,
              sourceSessionKey,
              identity,
              null,
              started,
            ),
          )
        },
      )
      await entered.promise
      commands[action]()
      assert.equal(inputs.length, 0)
      lookup.resolve({
        requestedKey: archived.key,
        availableSets: [archived],
      })
      await publication
      await controller.waitForIdle()
      assert.equal(inputs.length, 1)
      assert.deepEqual(
        inputs[0]?.seedQuestions ?? [],
        action === "generate" ? archived.questions : [],
      )
      assert.equal(inputs[0]?.questionCount, generated.questions.length)
      assert.equal(
        inputs[0]?.regenerate,
        action === "regenerate" ? true : undefined,
      )
      const state = useExaminationStore.getState()
      const session = state.sourceSessions.get(sourceSessionKey)
      const generatedKey = serializeExaminationArchiveStorageKey(generated.key)
      assert.deepEqual(session?.display, {
        kind: "archived",
        entryKey: generatedKey,
        source: "just-generated",
      })
      assert.deepEqual(
        session?.archiveEntries.find(
          (candidate) => candidate.key === generatedKey,
        )?.entry.questions,
        generated.questions,
      )
      assert.equal(session?.pendingGenerationRequestId, null)
    })
  }

  for (const action of ["importArchive", "exportArchive"] as const) {
    for (const outcome of ["failure", "empty-error", "cancel"] as const) {
      it(`handles ${action} picker ${outcome} inside the command`, async (t) => {
        const pick = async () => {
          if (outcome === "failure") throw new Error("Picker unavailable")
          if (outcome === "empty-error") throw new Error("")
          return null
        }
        let calls = 0
        const { controller, commands } = await harness(
          async () => {
            calls++
          },
          { pickUserFile: pick, pickSaveTarget: pick },
        )
        t.after(() => controller.dispose())
        commands[action]()
        await controller.waitForIdle()
        assert.equal(calls, 0)
        const toasts = useToastStore.getState().toasts
        assert.deepEqual(
          toasts.map(({ message, tone }) => ({ message, tone })),
          outcome === "cancel"
            ? []
            : [
                {
                  message: `${action === "importArchive" ? "Import" : "Export"} failed: ${outcome === "empty-error" ? "An unexpected error occurred." : "Picker unavailable"}`,
                  tone: "error",
                },
              ],
        )
        assert.equal(controller.getSnapshot().transactions.admitted.size, 0)
      })
    }
  }

  it("gives generation failures with an empty message a readable reason", async (t) => {
    const { controller, commands } = await harness(async (id) => {
      if (id === "examination.lookupQuestions")
        return {
          requestedKey: questionSet(4).key,
          availableSets: [],
        } satisfies ExaminationLookupQuestionsResult
      assert.equal(id, "examination.generateQuestions")
      throw new Error("")
    })
    t.after(() => controller.dispose())

    commands.generate()
    await controller.waitForIdle()

    const state = useExaminationStore.getState()
    const session = state.sourceSessions.get(sourceSessionKey)
    assert.ok(session)
    assert.equal(session.pendingGenerationRequestId, null)
    assert.deepEqual(
      [...state.entriesByKey.values()].map((entry) => entry.errorMessage),
      ["An unexpected error occurred."],
    )
  })

  it("shows provider errors when regenerating an archived set and keeps the saved set selectable", async (t) => {
    const archived = questionSet(4)
    const archiveKey = serializeExaminationArchiveStorageKey(archived.key)
    const { getView, actCommand } = await mountEngine(t, async (id) => {
      if (id === "examination.lookupQuestions") {
        return {
          requestedKey: archived.key,
          availableSets: [archived],
        } satisfies ExaminationLookupQuestionsResult
      }
      if (id === "examination.lookupQuestionSummaries") return { summaries: [] }
      assert.equal(id, "examination.generateQuestions")
      throw new Error("Provider rate limit exceeded")
    })

    await actCommand((view) => view.commands.loadQuestions())
    assert.equal(getView().display.archiveEntry?.key, archiveKey)

    await actCommand((view) => view.commands.regenerate())

    const failedView = getView()
    assert.equal(failedView.display.entry?.status, "error")
    assert.equal(
      failedView.display.entry?.errorMessage,
      "Provider rate limit exceeded",
    )
    assert.equal(failedView.display.archiveEntry, null)
    assert.equal(failedView.display.displayEntry, null)
    assert.equal(failedView.display.hasDisplayResults, false)
    assert.equal(failedView.showArchiveSelector, true)
    assert.equal(failedView.archiveEntries.length, 1)
    assert.deepEqual(
      failedView.archiveEntries[0]?.entry.questions,
      archived.questions,
    )

    const savedEntry = failedView.archiveEntries[0]
    assert.ok(savedEntry)
    await actCommand((view) => view.commands.selectArchiveEntry(savedEntry))
    const restoredView = getView()
    assert.equal(restoredView.display.archiveEntry?.key, archiveKey)
    assert.deepEqual(
      restoredView.display.displayEntry?.questions,
      archived.questions,
    )
  })

  it("extends the sole matching saved set after changing New questions hides the lookup display", async (t) => {
    const saved = questionSet(4)
    const extended = questionSet(6)
    const inputs: ExaminationGenerateQuestionsInput[] = []
    const { getView, actCommand } = await mountEngine(t, async (id, input) => {
      if (id === "examination.lookupQuestions") {
        const requestedCount = (input as { questionCount: number })
          .questionCount
        return {
          requestedKey: { ...saved.key, questionCount: requestedCount },
          availableSets: [saved],
        } satisfies ExaminationLookupQuestionsResult
      }
      if (id === "examination.lookupQuestionSummaries") return { summaries: [] }
      assert.equal(id, "examination.generateQuestions")
      inputs.push(input as ExaminationGenerateQuestionsInput)
      return extended
    })

    await actCommand((view) => view.commands.loadQuestions())
    await actCommand((view) => view.commands.changeQuestionCount(2))
    assert.equal(getView().display.displayEntry, null)

    await actCommand((view) => view.commands.generate())

    assert.equal(inputs.length, 1)
    assert.deepEqual(inputs[0]?.seedQuestions, saved.questions)
    assert.equal(inputs[0]?.questionCount, 6)
  })

  it("extends the sole matching saved set when another model's set is pinned", async (t) => {
    const claudeSaved = questionSet(4, {
      model: "22",
      effort: "medium",
      generationContextFingerprint: "c".repeat(64),
      prefix: "Claude",
    })
    const codexSaved = questionSet(4, {
      model: "c542",
      effort: "medium",
      generationContextFingerprint: "d".repeat(64),
      prefix: "Codex",
    })
    const extended = questionSet(6, {
      model: "22",
      effort: "medium",
      generationContextFingerprint: "c".repeat(64),
      prefix: "Claude",
    })
    const inputs: ExaminationGenerateQuestionsInput[] = []
    const { getView, actCommand } = await mountEngine(
      t,
      async (id, input) => {
        if (id === "examination.lookupQuestions") {
          const requestedCount = (input as { questionCount: number })
            .questionCount
          return {
            requestedKey: {
              ...claudeSaved.key,
              questionCount: requestedCount,
            },
            availableSets: [codexSaved, claudeSaved],
          } satisfies ExaminationLookupQuestionsResult
        }
        if (id === "examination.lookupQuestionSummaries")
          return { summaries: [] }
        assert.equal(id, "examination.generateQuestions")
        inputs.push(input as ExaminationGenerateQuestionsInput)
        return extended
      },
      {
        llmConnections: [
          {
            id: "claude",
            name: "Claude",
            provider: "claude",
            authMode: "subscription",
            apiKey: "",
          },
          {
            id: "codex",
            name: "Codex",
            provider: "codex",
            authMode: "subscription",
            apiKey: "",
          },
        ],
        activeLlmConnectionId: "claude",
        examinationModelsByProvider: { claude: "22", codex: "c542" },
      },
    )

    await actCommand((view) => view.commands.loadQuestions())
    const codexChip = getView().archiveEntries.find(
      (entry) => entry.model === "c542",
    )
    assert.ok(codexChip)
    await actCommand((view) => view.commands.selectArchiveEntry(codexChip))
    await actCommand((view) => view.commands.selectConnection("claude"))
    await actCommand((view) => view.commands.changeQuestionCount(2))

    await actCommand((view) => view.commands.generate())

    assert.equal(inputs.length, 1)
    assert.deepEqual(inputs[0]?.seedQuestions, claudeSaved.questions)
    assert.equal(inputs[0]?.questionCount, 6)
  })

  it("asks the teacher to pick from Archived sets when several saved sets match the active model", async (t) => {
    const olderFour = questionSet(4, { createdAtMs: 1000, prefix: "Older" })
    const newerEight = questionSet(8, { createdAtMs: 2000, prefix: "Newer" })
    const extended = questionSet(6, { createdAtMs: 3000, prefix: "Older" })
    const inputs: ExaminationGenerateQuestionsInput[] = []
    const { getView, actCommand } = await mountEngine(t, async (id, input) => {
      if (id === "examination.lookupQuestions") {
        const requestedCount = (input as { questionCount: number })
          .questionCount
        return {
          requestedKey: { ...olderFour.key, questionCount: requestedCount },
          availableSets: [newerEight, olderFour],
        } satisfies ExaminationLookupQuestionsResult
      }
      if (id === "examination.lookupQuestionSummaries") return { summaries: [] }
      assert.equal(id, "examination.generateQuestions")
      inputs.push(input as ExaminationGenerateQuestionsInput)
      return extended
    })

    await actCommand((view) => view.commands.loadQuestions())
    await actCommand((view) => view.commands.changeQuestionCount(2))

    await actCommand((view) => view.commands.generate())

    assert.equal(inputs.length, 0)
    assert.equal(getView().showArchiveSelector, true)
    assert.match(
      useToastStore.getState().toasts.at(-1)?.message ?? "",
      /Archived sets/,
    )

    const fourChip = getView().archiveEntries.find(
      (entry) => entry.questionCount === 4,
    )
    assert.ok(fourChip)
    await actCommand((view) => view.commands.selectArchiveEntry(fourChip))
    await actCommand((view) => view.commands.changeQuestionCount(2))
    await actCommand((view) => view.commands.generate())

    assert.equal(inputs.length, 1)
    assert.deepEqual(inputs[0]?.seedQuestions, olderFour.questions)
    assert.equal(inputs[0]?.questionCount, 6)
  })

  it("blocks Regenerate when the displayed set belongs to an unconfigured provider or another model", async (t) => {
    const claudeSet = questionSet(4, {
      model: "22",
      effort: "medium",
      generationContextFingerprint: "c".repeat(64),
    })
    const codexSet = questionSet(4, {
      model: "c542",
      effort: "medium",
      generationContextFingerprint: "d".repeat(64),
    })
    let generateCalls = 0
    const { getView, actCommand } = await mountEngine(
      t,
      async (id) => {
        if (id === "examination.lookupQuestions") {
          return {
            requestedKey: codexSet.key,
            availableSets: [codexSet, claudeSet],
          } satisfies ExaminationLookupQuestionsResult
        }
        if (id === "examination.lookupQuestionSummaries")
          return { summaries: [] }
        generateCalls++
        return codexSet
      },
      {
        llmConnections: [
          {
            id: "codex",
            name: "Codex",
            provider: "codex",
            authMode: "subscription",
            apiKey: "",
          },
        ],
        activeLlmConnectionId: "codex",
        examinationModelsByProvider: { codex: "c542" },
      },
    )

    await actCommand((view) => view.commands.loadQuestions())
    const claudeChip = getView().archiveEntries.find(
      (entry) => entry.model === "22",
    )
    assert.ok(claudeChip)
    await actCommand((view) => view.commands.selectArchiveEntry(claudeChip))

    const pinnedView = getView()
    assert.equal(pinnedView.blocker, null)
    assert.equal(pinnedView.display.canCopyMarkdown, true)
    assert.equal(pinnedView.display.canRegenerate, false)
    assert.equal(
      pinnedView.display.regenerateBlocker,
      "Configure a Claude connection in Settings to regenerate this set.",
    )
    const controlsHtml = renderToStaticMarkup(
      jsx(ExaminationControlsCard, {
        questionCount: pinnedView.questionCount,
        showAnswers: pinnedView.showAnswers,
        blocker: pinnedView.blocker,
        hasLoadedQuestions: pinnedView.hasLoadedQuestions,
        onLoadQuestions: pinnedView.commands.loadQuestions,
        isGenerating: pinnedView.isGenerating,
        canRegenerate: pinnedView.display.canRegenerate,
        regenerateBlocker: pinnedView.display.regenerateBlocker,
        canToggleAnswers: pinnedView.display.canToggleAnswers,
        canCopyMarkdown: pinnedView.display.canCopyMarkdown,
        onQuestionCountChange: pinnedView.commands.changeQuestionCount,
        onShowAnswersChange: pinnedView.commands.changeShowAnswers,
        onGenerate: pinnedView.commands.generate,
        onStopGeneration: pinnedView.commands.stopGeneration,
        onRegenerate: pinnedView.commands.regenerate,
        onCopyMarkdown: pinnedView.commands.copyMarkdown,
      }),
    )
    assert.match(
      controlsHtml,
      /Configure a Claude connection in Settings to regenerate this set\./,
    )

    await actCommand((view) => view.commands.regenerate())
    assert.equal(generateCalls, 0)

    const codexChip = getView().archiveEntries.find(
      (entry) => entry.model === "c542",
    )
    assert.ok(codexChip)
    await actCommand((view) => view.commands.selectArchiveEntry(codexChip))
    assert.equal(getView().display.canRegenerate, true)
    await actCommand((view) => view.commands.selectModelCode("c543"))
    const switchedView = getView()
    assert.equal(switchedView.display.canRegenerate, false)
    assert.equal(
      switchedView.display.regenerateBlocker,
      "Select Codex gpt-5.4 (medium) to regenerate this set.",
    )
    await actCommand((view) => view.commands.regenerate())
    assert.equal(generateCalls, 0)
  })

  it("pins uncatalogued and effort-mismatched archived sets, adopts their count and leaves model settings unchanged", async (t) => {
    const liveSet = questionSet(4, {
      model: "22",
      effort: "medium",
      generationContextFingerprint: "c".repeat(64),
      prefix: "Live",
    })
    const uncataloguedSet = questionSet(8, {
      model: "retired-model",
      effort: "high",
      generationContextFingerprint: "d".repeat(64),
      prefix: "Retired",
    })
    const mismatchedEffortSet = questionSet(6, {
      model: "c542",
      effort: "high",
      generationContextFingerprint: "e".repeat(64),
      prefix: "Mismatched",
    })
    const uncataloguedKey = serializeExaminationArchiveStorageKey(
      uncataloguedSet.key,
    )
    const mismatchedKey = serializeExaminationArchiveStorageKey(
      mismatchedEffortSet.key,
    )
    let generateCalls = 0
    const { controller, getView, actCommand, savedSettingsCalls } =
      await mountEngine(
        t,
        async (id) => {
          if (id === "examination.lookupQuestions") {
            return {
              requestedKey: liveSet.key,
              availableSets: [liveSet, uncataloguedSet, mismatchedEffortSet],
            } satisfies ExaminationLookupQuestionsResult
          }
          if (id === "examination.lookupQuestionSummaries")
            return { summaries: [] }
          generateCalls++
          return liveSet
        },
        {
          llmConnections: [
            {
              id: "claude",
              name: "Claude",
              provider: "claude",
              authMode: "subscription",
              apiKey: "",
            },
            {
              id: "codex",
              name: "Codex",
              provider: "codex",
              authMode: "subscription",
              apiKey: "",
            },
          ],
          activeLlmConnectionId: "claude",
          examinationModelsByProvider: { claude: "22", codex: "c542" },
        },
      )

    await actCommand((view) => view.commands.loadQuestions())
    assert.equal(getView().questionCount, 4)

    const uncataloguedChip = getView().archiveEntries.find(
      (entry) => entry.key === uncataloguedKey,
    )
    assert.ok(uncataloguedChip)
    await actCommand((view) =>
      view.commands.selectArchiveEntry(uncataloguedChip),
    )

    const uncataloguedView = getView()
    assert.equal(uncataloguedView.display.archiveEntry?.key, uncataloguedKey)
    assert.deepEqual(
      uncataloguedView.display.displayEntry?.questions,
      uncataloguedSet.questions,
    )
    assert.equal(uncataloguedView.display.canToggleAnswers, true)
    assert.equal(uncataloguedView.display.canCopyMarkdown, true)
    assert.equal(uncataloguedView.display.canRegenerate, false)
    assert.equal(
      uncataloguedView.display.regenerateBlocker,
      "The selected model does not match this archived set.",
    )
    assert.equal(uncataloguedView.questionCount, 8)
    assert.equal(useExaminationStore.getState().questionCount, 8)
    assert.equal(
      useExaminationStore.getState().sourceSessions.get(sourceSessionKey)
        ?.preferences.questionCount,
      8,
    )
    assert.equal(uncataloguedView.activeConnection?.id, "claude")
    assert.equal(uncataloguedView.selectedModelCode, "22")
    assert.deepEqual(
      useExaminationStore.getState().sourceSessions.get(sourceSessionKey)
        ?.preferences,
      {
        questionCount: 8,
        activeConnectionId: "claude",
        modelCode: "22",
        effort: "medium",
      },
    )
    assert.equal(
      controller.getSnapshot().settings.credentials.activeLlmConnectionId,
      "claude",
    )
    assert.deepEqual(
      controller.getSnapshot().settings.preferences.examinationModelsByProvider,
      { claude: "22", codex: "c542" },
    )
    assert.deepEqual(savedSettingsCalls, [])

    await actCommand((view) => view.commands.regenerate())
    assert.equal(generateCalls, 0)

    const mismatchedChip = getView().archiveEntries.find(
      (entry) => entry.key === mismatchedKey,
    )
    assert.ok(mismatchedChip)
    await actCommand((view) => view.commands.selectArchiveEntry(mismatchedChip))

    const mismatchedView = getView()
    assert.equal(mismatchedView.display.archiveEntry?.key, mismatchedKey)
    assert.deepEqual(
      mismatchedView.display.displayEntry?.questions,
      mismatchedEffortSet.questions,
    )
    assert.equal(mismatchedView.display.canToggleAnswers, true)
    assert.equal(mismatchedView.display.canCopyMarkdown, true)
    assert.equal(mismatchedView.display.canRegenerate, false)
    assert.equal(
      mismatchedView.display.regenerateBlocker,
      "The selected model does not match this archived set.",
    )
    assert.equal(mismatchedView.questionCount, 6)
    assert.equal(useExaminationStore.getState().questionCount, 6)
    assert.equal(mismatchedView.activeConnection?.id, "claude")
    assert.equal(mismatchedView.selectedModelCode, "22")
    assert.deepEqual(
      useExaminationStore.getState().sourceSessions.get(sourceSessionKey)
        ?.preferences,
      {
        questionCount: 6,
        activeConnectionId: "claude",
        modelCode: "22",
        effort: "medium",
      },
    )
    assert.equal(
      controller.getSnapshot().settings.credentials.activeLlmConnectionId,
      "claude",
    )
    assert.deepEqual(
      controller.getSnapshot().settings.preferences.examinationModelsByProvider,
      { claude: "22", codex: "c542" },
    )
    assert.deepEqual(savedSettingsCalls, [])

    await actCommand((view) => view.commands.regenerate())
    assert.equal(generateCalls, 0)
  })

  for (const shown of ["looked-up", "pinned"] as const) {
    it(`keeps a ${shown} set readable after the last LLM connection is removed`, async (t) => {
      const lookedUpSet = questionSet(4, { prefix: "Looked up" })
      const otherSet = questionSet(8, {
        generationContextFingerprint: "d".repeat(64),
        prefix: "Other",
      })
      const { controller, getView, actCommand } = await mountEngine(
        t,
        async (id) => {
          if (id === "examination.lookupQuestions") {
            return {
              requestedKey: lookedUpSet.key,
              availableSets: [lookedUpSet, otherSet],
            } satisfies ExaminationLookupQuestionsResult
          }
          if (id === "examination.lookupQuestionSummaries")
            return { summaries: [] }
          throw new Error(`Unexpected workflow ${id}`)
        },
      )

      await actCommand((view) => view.commands.loadQuestions())
      let openSet = lookedUpSet
      if (shown === "pinned") {
        const otherKey = serializeExaminationArchiveStorageKey(otherSet.key)
        const otherChip = getView().archiveEntries.find(
          (entry) => entry.key === otherKey,
        )
        assert.ok(otherChip)
        await actCommand((view) => view.commands.selectArchiveEntry(otherChip))
        openSet = otherSet
      }
      assert.deepEqual(
        getView().display.displayEntry?.questions,
        openSet.questions,
      )

      await actCommand(() => controller.removeLlmConnection("claude"))

      const view = getView()
      assert.equal(view.activeConnection, null)
      assert.equal(view.selectedModelCode, null)
      assert.equal(
        view.blocker,
        "Add an LLM connection in Settings -> LLM Connections to generate questions.",
      )
      assert.deepEqual(view.display.displayEntry?.questions, openSet.questions)
      assert.equal(view.display.canToggleAnswers, true)
      assert.equal(view.display.canCopyMarkdown, true)
      assert.equal(view.display.canRegenerate, false)
    })
  }

  it("omits unchecked author question counts and shows explicit zero and positive counts", () => {
    const html = renderToStaticMarkup(
      jsx(SubjectList, {
        subjects: [
          {
            id: "unchecked",
            name: "Unchecked Author",
            email: "u@example.test",
            lines: 30,
            linesPercent: 50,
          },
          {
            id: "zero",
            name: "Zero Author",
            email: "z@example.test",
            lines: 20,
            linesPercent: 33.3,
          },
          {
            id: "counted",
            name: "Counted Author",
            email: "c@example.test",
            lines: 10,
            linesPercent: 16.7,
          },
        ],
        generatedQuestionCountBySubjectId: new Map([
          ["zero", 0],
          ["counted", 4],
        ]),
        selectedSubjectId: "unchecked",
        onSelect: () => {},
      }),
    )
    assert.match(html, /30 lines · 50\.0%<\/span>/)
    assert.match(html, /20 lines · 33\.3% · no questions yet<\/span>/)
    assert.match(html, /10 lines · 16\.7% · 4 questions<\/span>/)
  })
})
