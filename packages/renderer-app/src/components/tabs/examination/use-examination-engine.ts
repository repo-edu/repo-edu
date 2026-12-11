import type { ExaminationPrepareSubmissionSourceInput } from "@repo-edu/application-contract"
import { getSpecByCode } from "@repo-edu/integrations-llm-catalog"
import { useCallback, useEffect, useMemo } from "react"
import { useRendererHost } from "../../../contexts/renderer-host.js"
import { useWorkflowClient } from "../../../contexts/workflow-client.js"
import { analysisSourceKeyFromSurface } from "../../../session/analysis-source-key.js"
import {
  selectActiveSurface,
  selectOperationIsAdmitted,
} from "../../../session/selectors.js"
import {
  useSessionController,
  useSessionControllerSelector,
} from "../../../session/session-controller-context.js"
import type { SessionOperationScope } from "../../../session/session-operations.js"
import {
  bindSessionStart,
  type SessionStart,
} from "../../../session/session-start.js"
import {
  type ExaminationPreferenceSnapshot,
  examinationPreferencePersistence,
  selectExaminationPreferenceSnapshot,
  useExaminationPreferenceSnapshot,
} from "../../../stores/examination-preferences.js"
import {
  selectExaminationSession,
  selectExaminationSourceSummary,
  useExaminationStore,
} from "../../../stores/examination-store.js"
import type { ExaminationPreferencePersistenceEffect } from "../../../stores/examination-store-types.js"
import { useSettingsViewStore } from "../../../stores/settings-view-store.js"
import { useToastStore } from "../../../stores/toast-store.js"
import { getErrorMessage } from "../../../utils/error-message.js"
import {
  type ExaminationDisplaySelection,
  selectExaminationDisplay,
} from "./display-selectors.js"
import {
  exportExaminationArchive,
  importExaminationArchive,
} from "./examination-archive-body.js"
import { generateExaminationQuestions } from "./examination-generation-body.js"
import {
  buildLookupInput,
  buildSummaryInput,
  prepareExaminationLookupContext,
  refreshExaminationLookup,
  refreshExaminationSummary,
} from "./examination-lookup-body.js"
import { resolveExaminationModelCode } from "./llm-models.js"
import { buildMarkdownTranscript } from "./markdown-transcript.js"
import type {
  ExaminationSource,
  SourceIdentity,
  SourceSubject,
} from "./source.js"
import {
  buildArchiveKeyIdentityKey,
  buildSourceIdentity,
  buildSourceSessionKey,
  buildSourceSummaryKey,
  getSourceSubject,
  sourceSubjects,
} from "./source.js"
import type { AvailableArchiveEntry } from "./types.js"
import { resolveExaminationBlockingReason } from "./view-state.js"

export type ExaminationEngineViewModel = {
  subjects: SourceSubject[]
  selectedSubject: SourceSubject | null
  generatedQuestionCountBySubjectId: ReadonlyMap<string, number>
  connections: ExaminationPreferenceSnapshot["connections"]
  activeConnection: ExaminationPreferenceSnapshot["activeConnection"]
  selectedModelCode: string | null
  archiveEntries: AvailableArchiveEntry[]
  showArchiveSelector: boolean
  display: ExaminationDisplaySelection
  questionCount: number
  showAnswers: boolean
  blocker: string | null
  isGenerating: boolean
  hasLoadedQuestions: boolean
  rosterWarning: string | null
  commands: {
    selectSubject: (subjectId: string) => void
    selectConnection: (id: string) => void
    selectModelCode: (code: string) => void
    openLlmSettings: () => void
    importArchive: () => void
    exportArchive: () => void
    changeQuestionCount: (count: number) => void
    changeShowAnswers: (show: boolean) => void
    selectArchiveEntry: (entry: AvailableArchiveEntry) => void
    loadQuestions: () => void
    generate: () => void
    stopGeneration: () => void
    regenerate: () => void
    copyMarkdown: () => void
  }
}

const EMPTY_COUNTS: ReadonlyMap<string, number> = new Map()

function resolveActiveConnection(
  preferences: ExaminationPreferenceSnapshot,
  preferredId: string | null,
) {
  return (
    preferences.connections.find(
      (connection) => connection.id === preferredId,
    ) ??
    preferences.activeConnection ??
    null
  )
}

export function useExaminationEngine({
  source,
  emptyBlocker,
  submissionInput = null,
}: {
  source: ExaminationSource | null
  submissionInput?: ExaminationPrepareSubmissionSourceInput | null
  emptyBlocker: string | null
}): ExaminationEngineViewModel {
  const workflowClient = useWorkflowClient()
  const controller = useSessionController()
  const rendererHost = useRendererHost()
  const addToast = useToastStore((state) => state.addToast)
  const openSettings = useSettingsViewStore((state) => state.openSettings)
  const preferenceSnapshot = useExaminationPreferenceSnapshot()
  const activeSurface = useSessionControllerSelector(selectActiveSurface)
  const analysisSourceKey = useMemo(
    () => analysisSourceKeyFromSurface(activeSurface),
    [activeSurface],
  )

  const sourceSummaryKey = useMemo(
    () =>
      source === null ? null : buildSourceSummaryKey(source, analysisSourceKey),
    [analysisSourceKey, source],
  )
  const sourceSummary = useExaminationStore(
    selectExaminationSourceSummary(sourceSummaryKey),
  )
  const sourceSubjectIds = useMemo(
    () =>
      source === null
        ? []
        : sourceSubjects(source).map((subject) => subject.id),
    [source],
  )
  const defaultSubjectId =
    source?.kind === "submission"
      ? source.subject.id
      : (source?.subjects[0]?.id ?? null)
  const selectedSubjectId =
    source?.kind === "submission"
      ? source.subject.id
      : (sourceSummary?.selectedSubjectId ?? defaultSubjectId)
  const selectedSubject = useMemo(
    () =>
      source === null ? null : getSourceSubject(source, selectedSubjectId),
    [source, selectedSubjectId],
  )
  useEffect(() => {
    if (defaultSubjectId === null || sourceSummaryKey === null) return
    useExaminationStore.getState().activateSourceSummary({
      sourceSummaryKey,
      subjectIds: sourceSubjectIds,
      selectedSubjectId: selectedSubjectId ?? defaultSubjectId,
    })
  }, [defaultSubjectId, selectedSubjectId, sourceSubjectIds, sourceSummaryKey])
  const defaultModelCode = useMemo(() => {
    const provider = preferenceSnapshot.activeConnection?.provider ?? null
    return provider === null
      ? null
      : resolveExaminationModelCode(
          provider,
          preferenceSnapshot.examinationModelsByProvider,
        )
  }, [
    preferenceSnapshot.activeConnection,
    preferenceSnapshot.examinationModelsByProvider,
  ])
  const defaultModelSpec =
    defaultModelCode === null ? null : (getSpecByCode(defaultModelCode) ?? null)
  const rootQuestionCount = useExaminationStore((state) => state.questionCount)

  const provisionalIdentity = useMemo<SourceIdentity | null>(() => {
    if (
      source === null ||
      selectedSubject === null ||
      defaultModelCode === null ||
      defaultModelSpec === null
    ) {
      return null
    }
    return buildSourceIdentity({
      source,
      subject: selectedSubject,
      questionCount: rootQuestionCount,
      model: defaultModelCode,
      effort: defaultModelSpec.effort,
    })
  }, [
    defaultModelCode,
    defaultModelSpec,
    rootQuestionCount,
    selectedSubject,
    source,
  ])
  const sourceSessionKey = useMemo(
    () =>
      provisionalIdentity === null
        ? null
        : buildSourceSessionKey(provisionalIdentity, analysisSourceKey),
    [analysisSourceKey, provisionalIdentity],
  )
  const session = useExaminationStore(
    selectExaminationSession(sourceSessionKey),
  )
  const activeConnection = resolveActiveConnection(
    preferenceSnapshot,
    session?.preferences.activeConnectionId ?? null,
  )
  const selectedModelCode = useMemo(() => {
    const provider = activeConnection?.provider ?? null
    if (provider === null) return null
    const sessionModel = session?.preferences.modelCode ?? null
    if (sessionModel !== null) {
      const spec = getSpecByCode(sessionModel)
      if (spec !== undefined && spec.provider === provider) return sessionModel
    }
    return resolveExaminationModelCode(
      provider,
      preferenceSnapshot.examinationModelsByProvider,
    )
  }, [
    activeConnection,
    preferenceSnapshot.examinationModelsByProvider,
    session?.preferences.modelCode,
  ])
  const selectedModelSpec =
    selectedModelCode === null
      ? null
      : (getSpecByCode(selectedModelCode) ?? null)
  const questionCount = session?.preferences.questionCount ?? rootQuestionCount
  const rootShowAnswers = useExaminationStore((state) => state.showAnswers)
  const showAnswers = session?.showAnswers ?? rootShowAnswers

  const sourceIdentity = useMemo<SourceIdentity | null>(() => {
    if (
      source === null ||
      selectedSubject === null ||
      selectedModelCode === null ||
      selectedModelSpec === null
    ) {
      return null
    }
    return buildSourceIdentity({
      source,
      subject: selectedSubject,
      questionCount,
      model: selectedModelCode,
      effort: selectedModelSpec.effort,
    })
  }, [
    questionCount,
    selectedModelCode,
    selectedModelSpec,
    selectedSubject,
    source,
  ])

  useEffect(() => {
    if (
      sourceSummaryKey === null ||
      sourceSessionKey === null ||
      sourceIdentity === null ||
      selectedSubject === null ||
      defaultSubjectId === null
    ) {
      return
    }
    useExaminationStore.getState().activateSource({
      sourceSummaryKey,
      sourceSessionKey,
      sourceIdentity,
      subjectIds: sourceSubjectIds,
      selectedSubjectId: selectedSubject.id,
      defaultPreferences: {
        questionCount,
        activeConnectionId: activeConnection?.id ?? null,
        modelCode: selectedModelCode,
        effort: selectedModelSpec?.effort ?? null,
      },
    })
  }, [
    activeConnection,
    defaultSubjectId,
    questionCount,
    selectedModelCode,
    selectedModelSpec,
    selectedSubject,
    sourceIdentity,
    sourceSessionKey,
    sourceSubjectIds,
    sourceSummaryKey,
  ])

  const readLlmSettings = useCallback(() => {
    const preferences = selectExaminationPreferenceSnapshot(
      controller.getSnapshot(),
    )
    const currentSession = selectExaminationSession(sourceSessionKey)(
      useExaminationStore.getState(),
    )
    const connection = resolveActiveConnection(
      preferences,
      currentSession?.preferences.activeConnectionId ?? null,
    )
    const provider = connection?.provider ?? null
    return {
      llmConnections: preferences.connections,
      activeLlmConnectionId: connection?.id ?? null,
      examinationModelsByProvider:
        provider !== null && selectedModelCode !== null
          ? {
              ...preferences.examinationModelsByProvider,
              [provider]: selectedModelCode,
            }
          : preferences.examinationModelsByProvider,
    }
  }, [controller, selectedModelCode, sourceSessionKey])

  const readLookupInput = useCallback(() => {
    if (source === null || selectedSubject === null || sourceIdentity === null)
      return null
    return buildLookupInput(
      source,
      selectedSubject,
      questionCount,
      readLlmSettings(),
    )
  }, [source, selectedSubject, sourceIdentity, questionCount, readLlmSettings])
  const summaryInput = useMemo(
    () => (source === null ? null : buildSummaryInput(source)),
    [source],
  )

  const prepareLookupContext = useCallback(
    (scope: SessionOperationScope) =>
      prepareExaminationLookupContext(scope, {
        source,
        submissionInput,
        selectedSubjectId,
        questionCount,
        activeConnectionId: activeConnection?.id ?? null,
        modelCode: selectedModelCode,
        effort: selectedModelSpec?.effort ?? null,
        analysisSourceKey,
        readLlmSettings,
      }),
    [
      submissionInput,
      source,
      selectedModelCode,
      selectedModelSpec,
      selectedSubjectId,
      questionCount,
      analysisSourceKey,
      activeConnection,
      readLlmSettings,
    ],
  )

  const blocker =
    source === null
      ? (emptyBlocker ??
        (activeConnection === null
          ? "Configure an LLM connection in Settings."
          : null))
      : selectedSubject === null
        ? emptyBlocker
        : resolveExaminationBlockingReason({
            selectedRepositoryPath:
              source.kind === "repository-analysis"
                ? source.selectedRepoPath
                : source.folderPath,
            commitOid:
              source.kind === "repository-analysis"
                ? source.commitOid
                : source.contentScopeId,
            hasActiveLlmConnection: activeConnection !== null,
          })

  const entriesByKey = useExaminationStore((state) => state.entriesByKey)
  const archiveEntries = session?.archiveEntries ?? []
  const display = selectExaminationDisplay({
    displayedState:
      session?.display.kind === "archived" &&
      session.display.source === "lookup" &&
      session.lookupMetadata?.archiveKeyIdentityKey !==
        buildArchiveKeyIdentityKey(sourceIdentity, analysisSourceKey)
        ? { kind: "idle" }
        : (session?.display ?? { kind: "idle" }),
    entriesByKey,
    archiveEntries,
    blocker,
    liveSelection: {
      modelCode: selectedModelCode,
      effort: selectedModelSpec?.effort ?? null,
      connections: preferenceSnapshot.connections,
    },
  })
  const showArchiveSelector =
    archiveEntries.length > 1 ||
    (archiveEntries.length === 1 &&
      archiveEntries[0]?.key !== display.archiveEntry?.key)

  const exportArchive = useMemo(
    () =>
      bindSessionStart("archiveExport", async (start: SessionStart) => {
        await workflowClient.execute(
          start,
          "examination.archive.export",
          (scope) => exportExaminationArchive(scope, rendererHost, addToast),
        )
      }),
    [addToast, rendererHost, workflowClient],
  )

  const importArchive = useMemo(
    () =>
      bindSessionStart("archiveImport", async (start: SessionStart) => {
        await workflowClient.execute(
          start,
          "examination.archive.import",
          (scope) =>
            importExaminationArchive(
              scope,
              rendererHost,
              {
                readLookupInput,
                summaryInput,
                sourceSessionKey,
                sourceIdentity,
                sourceSummaryKey,
                analysisSourceKey,
              },
              addToast,
            ),
        )
      }),
    [
      addToast,
      rendererHost,
      workflowClient,
      analysisSourceKey,
      sourceSessionKey,
      sourceIdentity,
      sourceSummaryKey,
      summaryInput,
      readLookupInput,
    ],
  )

  const changeQuestionCount = useCallback(
    (count: number) => {
      if (sourceSessionKey === null) {
        useExaminationStore.getState().setQuestionCount(count)
        return
      }
      useExaminationStore
        .getState()
        .setSessionQuestionCount(sourceSessionKey, count)
    },
    [sourceSessionKey],
  )

  const changeShowAnswers = useCallback(
    (show: boolean) => {
      if (sourceSessionKey === null) {
        useExaminationStore.getState().setShowAnswers(show)
        return
      }
      useExaminationStore
        .getState()
        .setSessionShowAnswers(sourceSessionKey, show)
    },
    [sourceSessionKey],
  )

  const selectConnection = useCallback(
    (id: string) => {
      const connection =
        preferenceSnapshot.connections.find(
          (candidate) => candidate.id === id,
        ) ?? null
      if (sourceSessionKey === null) {
        examinationPreferencePersistence.persistActiveConnection(id)
        return
      }
      const nextModelCode =
        connection === null
          ? null
          : selectedModelSpec?.provider === connection.provider
            ? selectedModelCode
            : resolveExaminationModelCode(
                connection.provider,
                preferenceSnapshot.examinationModelsByProvider,
              )
      const nextModelSpec =
        nextModelCode === null ? null : (getSpecByCode(nextModelCode) ?? null)
      runPreferenceEffects(
        useExaminationStore
          .getState()
          .setSessionConnection(
            sourceSessionKey,
            id,
            nextModelCode,
            nextModelSpec?.effort ?? null,
          ),
      )
    },
    [
      preferenceSnapshot.connections,
      preferenceSnapshot.examinationModelsByProvider,
      selectedModelCode,
      selectedModelSpec,
      sourceSessionKey,
    ],
  )

  const selectModelCode = useCallback(
    (code: string) => {
      const spec = getSpecByCode(code)
      if (spec === undefined) return
      if (sourceSessionKey === null) {
        examinationPreferencePersistence.persistModel(spec.provider, code)
        return
      }
      runPreferenceEffects(
        useExaminationStore
          .getState()
          .setSessionModel(sourceSessionKey, spec.provider, code, spec.effort),
      )
    },
    [sourceSessionKey],
  )

  const selectArchiveEntry = useCallback(
    (archiveEntry: AvailableArchiveEntry) => {
      if (sourceSessionKey === null || sourceIdentity === null) return
      const spec = getSpecByCode(archiveEntry.model)
      if (spec === undefined) return
      const matchingConnection =
        activeConnection?.provider === spec.provider
          ? activeConnection
          : (preferenceSnapshot.connections.find(
              (connection) => connection.provider === spec.provider,
            ) ?? null)
      const activeConnectionId = matchingConnection?.id ?? null
      runPreferenceEffects(
        useExaminationStore.getState().selectArchiveEntry(
          sourceSessionKey,
          {
            ...sourceIdentity,
            questionCount: archiveEntry.questionCount,
            model: archiveEntry.model,
            effort: archiveEntry.effort,
          },
          archiveEntry,
          activeConnectionId,
          spec.provider,
        ),
      )
    },
    [
      activeConnection,
      preferenceSnapshot.connections,
      sourceIdentity,
      sourceSessionKey,
    ],
  )

  const generateForSelected = useMemo(
    () =>
      bindSessionStart(
        "questionsGenerate",
        async (start: SessionStart, options?: { regenerate?: boolean }) => {
          if (selectedModelCode === null || selectedModelSpec === null) return
          if (blocker !== null) {
            addToast(blocker, { tone: "warning" })
            return
          }
          if (options?.regenerate && display.regenerateBlocker !== null) {
            addToast(display.regenerateBlocker, { tone: "warning" })
            return
          }
          await workflowClient.execute(
            start,
            "examination.generateQuestions",
            (scope) =>
              generateExaminationQuestions(
                scope,
                {
                  modelCode: selectedModelCode,
                  effort: selectedModelSpec.effort,
                  questionCount,
                  regenerate: options?.regenerate ?? false,
                  prepareLookupContext,
                  readLlmSettings,
                },
                addToast,
              ),
          )
        },
      ),
    [
      addToast,
      blocker,
      display.regenerateBlocker,
      readLlmSettings,
      prepareLookupContext,
      questionCount,
      selectedModelCode,
      selectedModelSpec,
      workflowClient,
    ],
  )

  const stopGeneration = useCallback(() => {
    workflowClient.stop("examination.generateQuestions")
  }, [workflowClient])

  const loadQuestions = useMemo(
    () =>
      bindSessionStart("questionsLoad", async (start: SessionStart) => {
        if (blocker !== null) return
        await workflowClient.execute(
          start,
          "examination.lookupQuestions",
          async (scope) => {
            try {
              const context = await prepareLookupContext(scope)
              if (context === null) return
              await refreshExaminationLookup(scope, context, addToast, false)
              await refreshExaminationSummary(scope, context)
            } catch (error) {
              if (!scope.signal.aborted)
                addToast(getErrorMessage(error), { tone: "error" })
            }
          },
        )
      }),
    [workflowClient, blocker, prepareLookupContext, addToast],
  )

  const copyMarkdown = useCallback(async () => {
    if (
      selectedSubject === null ||
      display.archiveEntry === null ||
      display.displayEntry === null
    ) {
      return
    }
    const markdown = buildMarkdownTranscript({
      authorName: selectedSubject.name,
      authorEmail: selectedSubject.email,
      questions: display.displayEntry.questions,
      sourceReferences: display.displayEntry.sourceReferences,
    })
    try {
      await navigator.clipboard.writeText(markdown)
      addToast("Copied question set to clipboard.", { tone: "success" })
    } catch (_error) {
      addToast("Clipboard copy failed.", { tone: "error" })
    }
  }, [addToast, display.archiveEntry, display.displayEntry, selectedSubject])

  return {
    subjects: source === null ? [] : sourceSubjects(source),
    selectedSubject,
    generatedQuestionCountBySubjectId:
      sourceSummary?.generatedQuestionCountBySubjectId ?? EMPTY_COUNTS,
    connections: preferenceSnapshot.connections,
    activeConnection,
    selectedModelCode,
    archiveEntries,
    showArchiveSelector,
    display,
    questionCount,
    showAnswers,
    blocker,
    isGenerating: useSessionControllerSelector((state) =>
      selectOperationIsAdmitted(state, "examination.generateQuestions"),
    ),
    hasLoadedQuestions:
      session?.lookupMetadata !== null && session?.lookupMetadata !== undefined,
    rosterWarning:
      source?.kind === "repository-analysis" && selectedSubject !== null
        ? (source.rosterWarningBySubjectId.get(selectedSubject.id) ?? null)
        : null,
    commands: {
      selectSubject: (subjectId) =>
        sourceSummaryKey !== null &&
        useExaminationStore
          .getState()
          .selectRepositoryAnalysisSubject(sourceSummaryKey, subjectId),
      selectConnection,
      selectModelCode,
      openLlmSettings: () => openSettings("llm-connections"),
      importArchive: () => void importArchive(),
      exportArchive: () => void exportArchive(),
      changeQuestionCount,
      changeShowAnswers,
      selectArchiveEntry,
      loadQuestions: () => void loadQuestions(),
      generate: () => void generateForSelected(),
      stopGeneration,
      regenerate: () => void generateForSelected({ regenerate: true }),
      copyMarkdown: () => void copyMarkdown(),
    },
  }
}

function runPreferenceEffects(
  effects: ExaminationPreferencePersistenceEffect[],
): void {
  for (const effect of effects) {
    if (effect.activeConnectionId !== undefined) {
      examinationPreferencePersistence.persistActiveConnection(
        effect.activeConnectionId,
      )
    }
    if (effect.providerModel !== undefined) {
      examinationPreferencePersistence.persistModel(
        effect.providerModel.provider,
        effect.providerModel.modelCode,
      )
    }
  }
}
