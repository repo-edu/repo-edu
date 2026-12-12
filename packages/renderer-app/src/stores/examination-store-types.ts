import type {
  ExaminationQuestion,
  ExaminationSourceReference,
  ExaminationStreamProgress,
} from "@repo-edu/application-contract"
import type { LlmProviderKind } from "@repo-edu/domain/connection"
import type { LlmEffort } from "@repo-edu/integrations-llm-contract"
import type { SubmissionExaminationSource } from "../components/tabs/examination/source.js"

export type ExaminationEntryStatus = "loading" | "loaded" | "error"

export type ExaminationEntry = {
  status: ExaminationEntryStatus
  questions: ExaminationQuestion[]
  errorMessage: string | null
  generatedAt: string | null
  sourceReferences: ExaminationSourceReference[]
  partialQuestionCount: {
    requested: number
    accepted: number
  } | null
  generationProgressLabel: string | null
  streamedResponseCharacterCount: number
}

export type AvailableArchiveEntry = {
  key: string
  questionCount: number
  model: string
  effort: LlmEffort
  entry: ExaminationEntry
}

export type ExaminationDisplayedEntryState =
  | { kind: "idle" }
  | { kind: "loading"; entryKey: string }
  | {
      kind: "archived"
      entryKey: string
      source: "lookup" | "pinned" | "just-generated"
    }
  | { kind: "error"; entryKey: string }

export type ExaminationLookupMetadata = {
  archiveRevision: number
  archiveKeyIdentityKey: string
}

export type ExaminationLivePreferences = {
  questionCount: number
  activeConnectionId: string | null
  modelCode: string | null
  effort: LlmEffort | null
}

export type ExaminationSession = {
  sourceSessionKey: string
  subjectId: string
  preferences: ExaminationLivePreferences
  showAnswers: boolean
  display: ExaminationDisplayedEntryState
  archiveEntries: AvailableArchiveEntry[]
  lookupMetadata: ExaminationLookupMetadata | null
  pendingLookupRequestId: string | null
  pendingGenerationRequestId: string | null
}

export type ExaminationSourceSummary = {
  sourceSummaryKey: string
  subjectIds: string[]
  selectedSubjectId: string | null
  generatedQuestionCountBySubjectId: Map<string, number>
  pendingRequestId: string | null
}

export type ExaminationPreferencePersistenceEffect = {
  kind: "persist-preferences"
  activeConnectionId?: string | null
  providerModel?: {
    provider: LlmProviderKind
    modelCode: string
  }
}

export type ActivateSourceInput = {
  sourceSummaryKey: string
  sourceSessionKey: string
  subjectId: string
  subjectIds: string[]
  selectedSubjectId: string
  defaultPreferences: {
    questionCount: number
    activeConnectionId: string | null
    modelCode: string | null
    effort: LlmEffort | null
  }
}

export type ActivateSourceSummaryInput = {
  sourceSummaryKey: string
  subjectIds: string[]
  selectedSubjectId: string
}

export type LoadedArchiveResultPayload = {
  sourceSummaryKey: string
  sourceSessionKey: string
  requestId: string
  archiveEntry: AvailableArchiveEntry
}

export type ExaminationState = {
  questionCount: number
  showAnswers: boolean
  activeSourceSessionKey: string | null
  activeSourceSummaryKey: string | null
  sourceSessions: Map<string, ExaminationSession>
  sourceSummaries: Map<string, ExaminationSourceSummary>
  entriesByKey: Map<string, ExaminationEntry>
  archiveRevision: number
  submissionFileLists: Map<string, SubmissionFileList>
  preparedSubmissionSources: Map<string, SubmissionExaminationSource>
}

export type SubmissionFolderFile = {
  relativePath: string
  size: number
}

export type SubmissionFileList =
  | { status: "idle" | "loading"; files: []; error: null }
  | {
      status: "loaded"
      files: SubmissionFolderFile[]
      extensions: string[]
      error: null
    }
  | { status: "error"; files: []; error: string }

export type ExaminationActions = {
  setPreparedSubmissionSource: (
    key: string,
    source: SubmissionExaminationSource,
  ) => void
  discardPreparedSubmissionSources: (folderPath: string) => void
  setSubmissionFileList: (
    folderPath: string,
    listing: SubmissionFileList,
  ) => void
  activateSourceSummary: (input: ActivateSourceSummaryInput) => void
  activateSource: (input: ActivateSourceInput) => void
  activateSourceForRequest: (input: ActivateSourceInput) => void
  selectRepositoryAnalysisSubject: (
    sourceSummaryKey: string,
    subjectId: string,
  ) => void
  setQuestionCount: (count: number) => void
  setSessionQuestionCount: (sourceSessionKey: string, count: number) => void
  setSessionConnection: (
    sourceSessionKey: string,
    connectionId: string | null,
    modelCode: string | null,
    effort: LlmEffort | null,
  ) => ExaminationPreferencePersistenceEffect[]
  setSessionModel: (
    sourceSessionKey: string,
    provider: LlmProviderKind,
    code: string,
    effort: LlmEffort | null,
  ) => ExaminationPreferencePersistenceEffect[]
  setShowAnswers: (show: boolean) => void
  setSessionShowAnswers: (sourceSessionKey: string, show: boolean) => void
  selectArchiveEntry: (
    sourceSessionKey: string,
    archiveEntry: AvailableArchiveEntry,
    llmSelection: {
      activeConnectionId: string | null
      provider: LlmProviderKind
    } | null,
  ) => ExaminationPreferencePersistenceEffect[]
  startLookup: (sourceSessionKey: string) => {
    requestId: string
    archiveRevision: number
  } | null
  applyLookupResult: (payload: {
    sourceSessionKey: string
    requestId: string
    archiveRevision: number
    archiveKeyIdentityKey: string
    entryKey: string
    archiveEntries: AvailableArchiveEntry[]
  }) => void
  failLookup: (sourceSessionKey: string, requestId: string) => void
  startSourceSummaryLookup: (sourceSummaryKey: string) => {
    requestId: string
    archiveRevision: number
  } | null
  applySourceSummaryLookupResult: (payload: {
    sourceSummaryKey: string
    requestId: string
    archiveRevision: number
    counts: ReadonlyMap<string, number>
  }) => void
  failSourceSummaryLookup: (sourceSummaryKey: string, requestId: string) => void
  startGenerationSession: (payload: {
    sourceSessionKey: string
    seedQuestions: ExaminationQuestion[]
    sourceReferences: ExaminationSourceReference[]
    requestedQuestionCount: number
  }) => { requestId: string } | null
  applyLoadedArchiveResult: (payload: LoadedArchiveResultPayload) => void
  applyGenerationError: (
    sourceSessionKey: string,
    requestId: string,
    message: string,
  ) => void
  applyPartialQuestions: (
    sourceSessionKey: string,
    requestId: string,
    payload: {
      questions: ExaminationQuestion[]
      sourceReferences: ExaminationSourceReference[]
    },
  ) => void
  applyGenerationProgress: (
    sourceSessionKey: string,
    requestId: string,
    label: string,
  ) => void
  applyStreamProgress: (
    sourceSessionKey: string,
    requestId: string,
    progress: ExaminationStreamProgress,
  ) => void
  archiveCatalogChanged: () => number
  invalidateCourseAnalysisSources: (courseId: string) => void
  reset: () => void
}
