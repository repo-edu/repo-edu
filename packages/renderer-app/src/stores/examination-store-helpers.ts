import {
  EXAMINATION_QUESTION_COUNT_MAX,
  EXAMINATION_QUESTION_COUNT_MIN,
} from "@repo-edu/application-contract"
import type { SourceIdentity } from "../components/tabs/examination/source.js"
import {
  mergeSupersedingAvailableArchiveEntries,
  supersededAvailableArchiveEntryKeys,
} from "./examination-archive-entries.js"
import type {
  ExaminationEntry,
  ExaminationLivePreferences,
  ExaminationSession,
  ExaminationSourceSummary,
  ExaminationState,
  LoadedArchiveResultPayload,
} from "./examination-store-types.js"

export function resolveSelectedSubjectId(params: {
  current: string | null
  fallback: string
  subjectIds: readonly string[]
}): string {
  if (params.current !== null && params.subjectIds.includes(params.current)) {
    return params.current
  }
  if (params.subjectIds.includes(params.fallback)) return params.fallback
  return params.subjectIds[0] ?? params.fallback
}

export function withPreferences(
  identity: SourceIdentity,
  preferences: ExaminationLivePreferences,
): SourceIdentity {
  return {
    ...identity,
    questionCount: preferences.questionCount,
    model: preferences.modelCode ?? identity.model,
    effort: preferences.effort ?? identity.effort,
  }
}

export function nextLookupDisplay(
  session: ExaminationSession,
  entryKey: string,
  exactEntry: ExaminationEntry | null,
  availableEntryKeys: ReadonlySet<string>,
): ExaminationSession {
  const pinnedEntryKey =
    session.pinnedEntryKey !== null &&
    availableEntryKeys.has(session.pinnedEntryKey)
      ? session.pinnedEntryKey
      : null
  if (session.display.kind === "loading") {
    return { ...session, pinnedEntryKey }
  }
  if (
    session.display.kind === "archived" &&
    (session.display.source === "pinned" ||
      session.display.source === "just-generated")
  ) {
    if (availableEntryKeys.has(session.display.entryKey)) {
      return { ...session, pinnedEntryKey }
    }
    return {
      ...session,
      pinnedEntryKey,
      display:
        exactEntry === null
          ? { kind: "idle" }
          : { kind: "archived", entryKey, source: "lookup" },
    }
  }
  if (exactEntry === null) {
    if (
      session.display.kind === "archived" &&
      session.display.source === "lookup"
    ) {
      return { ...session, pinnedEntryKey, display: { kind: "idle" } }
    }
    return { ...session, pinnedEntryKey }
  }
  return {
    ...session,
    pinnedEntryKey,
    display: { kind: "archived", entryKey, source: "lookup" },
  }
}

export function completeGenerationSession(
  session: ExaminationSession,
  payload: LoadedArchiveResultPayload,
): ExaminationSession {
  return {
    ...session,
    display: {
      kind: "archived",
      entryKey: payload.resultKey,
      source: "just-generated",
    },
    pinnedEntryKey: payload.resultKey,
    archiveEntries:
      payload.archiveEntry === undefined
        ? session.archiveEntries
        : mergeSupersedingAvailableArchiveEntries(session.archiveEntries, [
            payload.archiveEntry,
          ]),
    pendingGenerationRequestId: null,
    pendingGenerationEntryKey: null,
  }
}

export function updateSummaryForGeneration(
  summary: ExaminationSourceSummary,
  session: ExaminationSession,
  entry: ExaminationEntry,
): ExaminationSourceSummary {
  const counts = new Map(summary.generatedQuestionCountBySubjectId)
  const largestArchivedCount = session.archiveEntries.reduce(
    (max, archiveEntry) => Math.max(max, archiveEntry.questionCount),
    entry.archivedQuestionCount ?? 0,
  )
  counts.set(session.sourceIdentity.subjectId, largestArchivedCount)
  return {
    ...summary,
    generatedQuestionCountBySubjectId: counts,
  }
}

export function applyGenerationCompletionToCurrentState(
  state: ExaminationState,
  payload: LoadedArchiveResultPayload,
): Partial<ExaminationState> | ExaminationState {
  const entriesByKey = new Map(state.entriesByKey)
  const sourceSessions = new Map(state.sourceSessions)
  const sourceSummaries = new Map(state.sourceSummaries)
  if (payload.loadingKey !== null && payload.loadingKey !== payload.resultKey) {
    entriesByKey.delete(payload.loadingKey)
  }
  entriesByKey.set(payload.resultKey, payload.entry)

  if (
    payload.sourceSessionKey !== undefined &&
    payload.requestId !== undefined
  ) {
    const session = state.sourceSessions.get(payload.sourceSessionKey)
    if (
      session === undefined ||
      session.pendingGenerationRequestId !== payload.requestId
    ) {
      return state
    }
    const supersededKeys =
      payload.archiveEntry === undefined
        ? new Set<string>()
        : supersededAvailableArchiveEntryKeys(session.archiveEntries, [
            payload.archiveEntry,
          ])
    for (const key of supersededKeys) {
      if (key !== payload.loadingKey && key !== payload.resultKey) {
        entriesByKey.delete(key)
      }
    }
    const completedSession = completeGenerationSession(session, payload)
    sourceSessions.set(payload.sourceSessionKey, completedSession)
    const summary = sourceSummaries.get(payload.sourceSummaryKey ?? "")
    if (summary !== undefined) {
      sourceSummaries.set(
        summary.sourceSummaryKey,
        updateSummaryForGeneration(summary, completedSession, payload.entry),
      )
    }
  }
  return { entriesByKey, sourceSessions, sourceSummaries }
}

export function removeMatchingSourceState(
  state: ExaminationState,
  matchesSession: (key: string, session: ExaminationSession) => boolean,
  matchesSummary: (key: string, summary: ExaminationSourceSummary) => boolean,
): Pick<
  ExaminationState,
  | "sourceSessions"
  | "sourceSummaries"
  | "activeSourceSessionKey"
  | "activeSourceSummaryKey"
> {
  // Removing a source drops its state. Host work belongs to the reservation
  // that started it, which the owner stops when a new reservation enters.
  const sourceSessions = new Map(state.sourceSessions)
  for (const [key, session] of sourceSessions) {
    if (matchesSession(key, session)) sourceSessions.delete(key)
  }

  const sourceSummaries = new Map(state.sourceSummaries)
  for (const [key, summary] of sourceSummaries) {
    if (matchesSummary(key, summary)) sourceSummaries.delete(key)
  }

  return {
    sourceSessions,
    sourceSummaries,
    activeSourceSessionKey:
      state.activeSourceSessionKey !== null &&
      !sourceSessions.has(state.activeSourceSessionKey)
        ? null
        : state.activeSourceSessionKey,
    activeSourceSummaryKey:
      state.activeSourceSummaryKey !== null &&
      !sourceSummaries.has(state.activeSourceSummaryKey)
        ? null
        : state.activeSourceSummaryKey,
  }
}

export function acceptGenerationEvent(
  state: ExaminationState,
  sourceSessionKey: string,
  requestId: string,
): boolean {
  const session = state.sourceSessions.get(sourceSessionKey)
  return session?.pendingGenerationRequestId === requestId
}

export function clampQuestionCount(count: number): number {
  if (!Number.isFinite(count)) return 4
  const integer = Math.round(count)
  if (integer < EXAMINATION_QUESTION_COUNT_MIN) {
    return EXAMINATION_QUESTION_COUNT_MIN
  }
  if (integer > EXAMINATION_QUESTION_COUNT_MAX) {
    return EXAMINATION_QUESTION_COUNT_MAX
  }
  return integer
}

export function createRequestId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
  )
}
