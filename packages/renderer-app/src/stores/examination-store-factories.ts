import type {
  ExaminationQuestion,
  ExaminationSourceReference,
} from "@repo-edu/application-contract"
import { clampQuestionCount } from "./examination-store-helpers.js"
import type {
  ActivateSourceInput,
  ActivateSourceSummaryInput,
  ExaminationEntry,
  ExaminationSession,
  ExaminationSourceSummary,
  ExaminationState,
} from "./examination-store-types.js"

export function createInitialState(): ExaminationState {
  return {
    questionCount: 4,
    showAnswers: true,
    activeSourceSessionKey: null,
    activeSourceSummaryKey: null,
    sourceSessions: new Map(),
    sourceSummaries: new Map(),
    entriesByKey: new Map(),
    archiveRevision: 0,
    submissionFileLists: new Map(),
    preparedSubmissionSources: new Map(),
  }
}

export function createSession(input: ActivateSourceInput): ExaminationSession {
  const preferences = {
    questionCount: clampQuestionCount(input.defaultPreferences.questionCount),
    activeConnectionId: input.defaultPreferences.activeConnectionId,
    modelCode: input.defaultPreferences.modelCode,
    effort: input.defaultPreferences.effort,
  }
  return {
    sourceSessionKey: input.sourceSessionKey,
    subjectId: input.subjectId,
    preferences,
    showAnswers: true,
    display: { kind: "idle" },
    archiveEntries: [],
    lookupMetadata: null,
    pendingLookupRequestId: null,
    pendingGenerationRequestId: null,
  }
}

export function createSummary(
  input: ActivateSourceSummaryInput,
): ExaminationSourceSummary {
  return {
    sourceSummaryKey: input.sourceSummaryKey,
    subjectIds: input.subjectIds,
    selectedSubjectId: input.selectedSubjectId,
    generatedQuestionCountBySubjectId: new Map(),
    pendingRequestId: null,
  }
}

export function createLoadingEntry(params: {
  seedQuestions: ExaminationQuestion[]
  sourceReferences: ExaminationSourceReference[]
  requestedQuestionCount: number
}): ExaminationEntry {
  return {
    status: "loading",
    questions: params.seedQuestions,
    errorMessage: null,
    generatedAt: null,
    sourceReferences: params.sourceReferences,
    partialQuestionCount: {
      requested: params.requestedQuestionCount,
      accepted: params.seedQuestions.length,
    },
    generationProgressLabel: "Preparing question generation.",
    streamedResponseCharacterCount: 0,
  }
}

export function createErrorEntry(message: string): ExaminationEntry {
  return {
    status: "error",
    questions: [],
    errorMessage: message,
    generatedAt: null,
    sourceReferences: [],
    partialQuestionCount: null,
    generationProgressLabel: null,
    streamedResponseCharacterCount: 0,
  }
}
