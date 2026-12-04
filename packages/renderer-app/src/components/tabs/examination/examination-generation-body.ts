import {
  EXAMINATION_QUESTION_COUNT_MAX,
  type ExaminationGenerateOutput,
  type ExaminationGenerateQuestionsInput,
  type MilestoneProgress,
  serializeExaminationArchiveStorageKey,
} from "@repo-edu/application-contract"
import type { SessionOperationScope } from "../../../session/session-operations.js"
import { useExaminationStore } from "../../../stores/examination-store.js"
import { getErrorMessage } from "../../../utils/error-message.js"
import { toExaminationEntry } from "./archive-entries.js"
import { selectExaminationDisplay } from "./display-selectors.js"
import {
  type AddToast,
  type ExaminationLlmSettings,
  type ExaminationLookupContext,
  refreshExaminationLookup,
} from "./examination-lookup-body.js"
import { resolveExaminationGenerationPlan } from "./generation-plan.js"
import { buildArchiveKeyIdentityKey, type SourceIdentity } from "./source.js"

type ExaminationGenerationRequest = {
  modelCode: string
  effort: NonNullable<SourceIdentity["effort"]>
  questionCount: number
  regenerate: boolean
  prepareLookupContext: (
    scope: SessionOperationScope,
  ) => Promise<ExaminationLookupContext | null>
  readLlmSettings: () => ExaminationLlmSettings
}

/** The caller starts this body only when nothing blocks generation. */
export async function generateExaminationQuestions(
  scope: SessionOperationScope,
  request: ExaminationGenerationRequest,
  addToast: AddToast,
): Promise<void> {
  const { modelCode, effort, questionCount, regenerate } = request
  let context: ExaminationLookupContext | null
  try {
    context = await request.prepareLookupContext(scope)
    if (context === null) return
    await refreshExaminationLookup(scope, context, addToast, true)
  } catch (error) {
    if (!scope.signal.aborted)
      addToast(getErrorMessage(error), { tone: "error" })
    return
  }
  const {
    source,
    selectedSubject,
    sourceIdentity,
    sourceSessionKey,
    sourceSummaryKey,
    analysisSourceKey,
  } = context
  if (selectedSubject.excerpts.length === 0) {
    addToast("No code is attributed to this subject; nothing to generate.", {
      tone: "warning",
    })
    return
  }
  const state = useExaminationStore.getState()
  const currentSession = state.sourceSessions.get(sourceSessionKey)
  const display = selectExaminationDisplay({
    displayedState: currentSession?.display ?? { kind: "idle" },
    entriesByKey: state.entriesByKey,
    archiveEntries: currentSession?.archiveEntries ?? [],
    blocker: null,
  })
  const generationPlan = resolveExaminationGenerationPlan({
    display: {
      archiveEntry: display.archiveEntry,
      displayEntry: display.displayEntry,
    },
    modelCode,
    effort,
    questionCount,
    regenerate,
  })
  if (generationPlan.additionalQuestionCount < 1) {
    addToast(
      `This set already has the maximum ${EXAMINATION_QUESTION_COUNT_MAX} examination questions.`,
      { tone: "warning" },
    )
    return
  }
  if (generationPlan.capped) {
    addToast(
      `Generation is capped at ${EXAMINATION_QUESTION_COUNT_MAX} total questions, so only ${generationPlan.additionalQuestionCount} additional question${generationPlan.additionalQuestionCount === 1 ? "" : "s"} will be generated.`,
      { tone: "warning" },
    )
  }
  const metadata = currentSession?.lookupMetadata ?? null
  const loadingKey =
    metadata?.archiveKeyIdentityKey ===
      buildArchiveKeyIdentityKey(sourceIdentity, analysisSourceKey) &&
    generationPlan.targetQuestionCount === questionCount
      ? metadata.entryKey
      : `session-${createUuid()}`
  const workflowInput: ExaminationGenerateQuestionsInput = {
    personId: selectedSubject.id,
    contentScopeId:
      source.kind === "repository-analysis"
        ? source.commitOid
        : source.contentScopeId,
    localIdentityContext: source.localIdentityContext,
    excerpts: selectedSubject.excerpts,
    excerptFileSources: selectedSubject.excerptFileSources,
    questionCount: generationPlan.targetQuestionCount,
    llmSettings: request.readLlmSettings(),
    ...(generationPlan.seedQuestions.length > 0
      ? { seedQuestions: generationPlan.seedQuestions }
      : {}),
    ...(regenerate ? { regenerate: true } : {}),
  }
  const started = useExaminationStore.getState().startGenerationSession({
    sourceSessionKey,
    entryKey: loadingKey,
    seedQuestions: generationPlan.seedQuestions,
    sourceReferences: generationPlan.sourceReferences,
    requestedQuestionCount: generationPlan.targetQuestionCount,
  })
  if (started === null) return

  try {
    const result = await scope.run(
      "examination.generateQuestions",
      workflowInput,
      {
        onProgress: (progress: MilestoneProgress) => {
          useExaminationStore
            .getState()
            .applyGenerationProgress(
              loadingKey,
              progress.label,
              sourceSessionKey,
              started.requestId,
            )
        },
        onOutput: (output: ExaminationGenerateOutput) => {
          if (output.kind === "warn") {
            addToast(output.message, {
              tone: "warning",
              durationMs: 6000,
            })
            return
          }
          if (output.kind === "stream-progress") {
            useExaminationStore
              .getState()
              .applyStreamProgress(
                loadingKey,
                output,
                sourceSessionKey,
                started.requestId,
              )
            return
          }
          useExaminationStore.getState().applyPartialQuestions(
            loadingKey,
            {
              questions: output.questions,
              sourceReferences: output.sourceReferences,
            },
            sourceSessionKey,
            started.requestId,
          )
        },
      },
    )
    const archiveKey = serializeExaminationArchiveStorageKey(result.key)
    const loadedEntry = toExaminationEntry(result)
    useExaminationStore.getState().applyLoadedArchiveResult({
      sourceSummaryKey,
      sourceSessionKey,
      requestId: started.requestId,
      loadingKey,
      resultKey: archiveKey,
      entry: loadedEntry,
      archiveEntry: {
        key: archiveKey,
        questionCount: result.archivedProvenance.questionCount,
        model: result.archivedProvenance.model,
        effort: result.archivedProvenance.effort,
        entry: loadedEntry,
      },
    })
  } catch (error) {
    const message = getErrorMessage(error)
    useExaminationStore
      .getState()
      .applyGenerationError(
        loadingKey,
        message,
        sourceSessionKey,
        started.requestId,
      )
  }
}

function createUuid(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
  )
}
