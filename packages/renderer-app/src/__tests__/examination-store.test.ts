import assert from "node:assert/strict"
import { beforeEach, describe, it } from "node:test"
import {
  EXAMINATION_QUESTION_COUNT_MAX,
  EXAMINATION_QUESTION_COUNT_MIN,
  serializeExaminationArchiveStorageKey,
} from "@repo-edu/application-contract"
import { buildArchiveKeyIdentityKey } from "../components/tabs/examination/source.js"
import { useExaminationStore } from "../stores/examination-store.js"
import { clampQuestionCount } from "../stores/examination-store-helpers.js"
import type {
  AvailableArchiveEntry,
  ExaminationEntry,
} from "../stores/examination-store-types.js"
import {
  identity,
  repositoryCommitOid,
  sourceSessionKey,
} from "./examination-store.test-support.js"

function entry(status: ExaminationEntry["status"]): ExaminationEntry {
  return {
    status,
    questions: [],
    usage: null,
    errorMessage: null,
    generatedAt: null,
    fromArchive: false,
    sourceReferences: [],
    archivedQuestionCount: status === "loaded" ? 1 : null,
    archivedModel: null,
    archivedEffort: null,
    partialQuestionCount:
      status === "loading" ? { requested: 2, accepted: 0 } : null,
    generationProgressLabel: null,
    streamedResponseCharacterCount: 0,
  }
}

function loadedEntry(
  questionCount: number,
  generatedAt: string,
): ExaminationEntry {
  return {
    ...entry("loaded"),
    questions: Array.from({ length: questionCount }, (_, index) => ({
      question: `Q${index + 1}?`,
      answer: `A${index + 1}.`,
      anchor: { sourceId: "E1", lineRange: { start: 1, end: 2 } },
    })),
    generatedAt,
    archivedQuestionCount: questionCount,
    archivedModel: identity.model,
    archivedEffort: identity.effort,
  }
}

function availableArchiveEntry(
  key: string,
  questionCount: number,
  generatedAt: string,
): AvailableArchiveEntry {
  return {
    key,
    questionCount,
    model: identity.model,
    effort: identity.effort,
    entry: loadedEntry(questionCount, generatedAt),
  }
}

function archiveStorageKey(
  questionCount: number,
  generationContextFingerprint = "c".repeat(64),
): string {
  return serializeExaminationArchiveStorageKey({
    personId: identity.subjectId,
    contentScopeId: repositoryCommitOid,
    questionCount,
    providerPayloadFingerprint: "b".repeat(64),
    generationContextFingerprint,
  })
}

describe("examination store", () => {
  beforeEach(() => {
    useExaminationStore.getState().reset()
  })

  it("clamps preferences to the shared question-count bounds", () => {
    assert.equal(
      clampQuestionCount(EXAMINATION_QUESTION_COUNT_MIN - 1),
      EXAMINATION_QUESTION_COUNT_MIN,
    )
    assert.equal(
      clampQuestionCount(EXAMINATION_QUESTION_COUNT_MAX + 1),
      EXAMINATION_QUESTION_COUNT_MAX,
    )
  })

  it("replaces partial questions and source references on loading entries", () => {
    const store = useExaminationStore.getState()
    store.setEntry("entry", entry("loading"))

    store.applyPartialQuestions("entry", {
      questions: [
        {
          question: "Q1?",
          answer: "A1.",
          anchor: { sourceId: "E1", lineRange: { start: 1, end: 2 } },
        },
      ],
      sourceReferences: [
        {
          sourceId: "E1",
          occurrences: [
            { filePath: "src/a.ts", lineRange: { start: 1, end: 2 } },
          ],
        },
      ],
    })

    const updated = useExaminationStore.getState().entriesByKey.get("entry")
    assert.equal(updated?.status, "loading")
    assert.equal(updated.questions.length, 1)
    assert.equal(
      updated.sourceReferences[0]?.occurrences[0]?.filePath,
      "src/a.ts",
    )
    assert.equal(updated.partialQuestionCount?.accepted, 1)
  })

  it("ignores partial question updates for loaded entries", () => {
    const store = useExaminationStore.getState()
    store.setEntry("entry", entry("loaded"))

    store.applyPartialQuestions("entry", {
      questions: [
        {
          question: "Q1?",
          answer: "A1.",
          anchor: { sourceId: null, lineRange: null },
        },
      ],
      sourceReferences: [],
    })

    const updated = useExaminationStore.getState().entriesByKey.get("entry")
    assert.equal(updated?.status, "loaded")
    assert.equal(updated.questions.length, 0)
  })

  it("keeps streamed response progress monotonic on loading entries", () => {
    const store = useExaminationStore.getState()
    store.setEntry("entry", entry("loading"))

    store.applyStreamProgress("entry", {
      streamedCharacterCount: 12,
      activityLabel: "Receiving model response.",
    })
    store.applyStreamProgress("entry", {
      streamedCharacterCount: 8,
      activityLabel: "Older activity.",
    })

    const updated = useExaminationStore.getState().entriesByKey.get("entry")
    assert.equal(updated?.streamedResponseCharacterCount, 12)
    assert.equal(updated?.generationProgressLabel, "Receiving model response.")
  })

  it("migrates any loading key to the result archive key on success", () => {
    const store = activateSession()
    const started = store.startGenerationSession({
      sourceSessionKey,
      entryKey: "session-1",
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    if (started === null) throw new Error("Generation did not start.")

    store.applyLoadedArchiveResult({
      sourceSessionKey,
      requestId: started.requestId,
      loadingKey: "session-1",
      resultKey: "archive-1",
      entry: entry("loaded"),
    })

    const state = useExaminationStore.getState()
    assert.equal(state.entriesByKey.has("session-1"), false)
    assert.equal(state.entriesByKey.get("archive-1")?.status, "loaded")
  })

  it("removes superseded archive chips after extending a generated set", () => {
    const store = activateSession()
    const fourQuestionKey = archiveStorageKey(4)
    const alternateContextKey = archiveStorageKey(4, "d".repeat(64))
    const eightQuestionKey = archiveStorageKey(8)
    const lookup = store.startLookup(sourceSessionKey)
    if (lookup === null) throw new Error("Lookup did not start.")

    store.applyLookupResult({
      sourceSessionKey,
      requestId: lookup.requestId,
      archiveRevision: lookup.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(identity),
      requestedIdentity: identity,
      resolvedIdentity: identity,
      entryKey: fourQuestionKey,
      exactEntry: loadedEntry(4, "2026-01-01T00:00:00.000Z"),
      archiveEntries: [
        availableArchiveEntry(fourQuestionKey, 4, "2026-01-01T00:00:00.000Z"),
        availableArchiveEntry(
          alternateContextKey,
          4,
          "2026-01-02T00:00:00.000Z",
        ),
      ],
    })

    const started = store.startGenerationSession({
      sourceSessionKey,
      entryKey: "session-1",
      seedQuestions: loadedEntry(4, "2026-01-01T00:00:00.000Z").questions,
      sourceReferences: [],
      requestedQuestionCount: 8,
    })
    if (started === null) throw new Error("Generation did not start.")

    store.applyLoadedArchiveResult({
      sourceSummaryKey: "summary-1",
      sourceSessionKey,
      requestId: started.requestId,
      loadingKey: "session-1",
      resultKey: eightQuestionKey,
      entry: loadedEntry(8, "2026-01-03T00:00:00.000Z"),
      archiveEntry: availableArchiveEntry(
        eightQuestionKey,
        8,
        "2026-01-03T00:00:00.000Z",
      ),
    })

    const state = useExaminationStore.getState()
    const session = state.sourceSessions.get(sourceSessionKey)
    assert.deepEqual(
      session?.archiveEntries.map((archiveEntry) => archiveEntry.key),
      [eightQuestionKey, alternateContextKey],
    )
    assert.equal(state.entriesByKey.has(fourQuestionKey), false)
    assert.equal(state.entriesByKey.get(eightQuestionKey)?.status, "loaded")
  })

  it("recomputes the author question count when a shorter replacement supersedes a longer set", () => {
    const store = activateSession()
    const sixQuestionKey = archiveStorageKey(6)
    const threeQuestionOtherContextKey = archiveStorageKey(3, "d".repeat(64))
    const oneQuestionKey = archiveStorageKey(1)

    const summaryLookup = store.startSourceSummaryLookup("summary-1")
    if (summaryLookup === null) throw new Error("Summary lookup did not start.")
    store.applySourceSummaryLookupResult({
      sourceSummaryKey: "summary-1",
      requestId: summaryLookup.requestId,
      archiveRevision: summaryLookup.archiveRevision,
      counts: new Map([["p_1", 6]]),
    })

    const lookup = store.startLookup(sourceSessionKey)
    if (lookup === null) throw new Error("Lookup did not start.")
    store.applyLookupResult({
      sourceSessionKey,
      requestId: lookup.requestId,
      archiveRevision: lookup.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(identity),
      requestedIdentity: identity,
      resolvedIdentity: identity,
      entryKey: sixQuestionKey,
      exactEntry: loadedEntry(6, "2026-01-01T00:00:00.000Z"),
      archiveEntries: [
        availableArchiveEntry(sixQuestionKey, 6, "2026-01-01T00:00:00.000Z"),
        availableArchiveEntry(
          threeQuestionOtherContextKey,
          3,
          "2026-01-02T00:00:00.000Z",
        ),
      ],
    })

    const started = store.startGenerationSession({
      sourceSessionKey,
      entryKey: "session-1",
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 6,
    })
    if (started === null) throw new Error("Generation did not start.")
    store.applyLoadedArchiveResult({
      sourceSummaryKey: "summary-1",
      sourceSessionKey,
      requestId: started.requestId,
      loadingKey: "session-1",
      resultKey: oneQuestionKey,
      entry: loadedEntry(1, "2026-01-03T00:00:00.000Z"),
      archiveEntry: availableArchiveEntry(
        oneQuestionKey,
        1,
        "2026-01-03T00:00:00.000Z",
      ),
    })

    assert.equal(
      useExaminationStore
        .getState()
        .sourceSummaries.get("summary-1")
        ?.generatedQuestionCountBySubjectId.get("p_1"),
      3,
    )

    const lookupSingle = store.startLookup(sourceSessionKey)
    if (lookupSingle === null) throw new Error("Lookup did not start.")
    store.applyLookupResult({
      sourceSessionKey,
      requestId: lookupSingle.requestId,
      archiveRevision: lookupSingle.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(identity),
      requestedIdentity: identity,
      resolvedIdentity: identity,
      entryKey: sixQuestionKey,
      exactEntry: loadedEntry(6, "2026-01-01T00:00:00.000Z"),
      archiveEntries: [
        availableArchiveEntry(sixQuestionKey, 6, "2026-01-01T00:00:00.000Z"),
      ],
    })
    const startedSingle = store.startGenerationSession({
      sourceSessionKey,
      entryKey: "session-2",
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 6,
    })
    if (startedSingle === null) throw new Error("Generation did not start.")
    store.applyLoadedArchiveResult({
      sourceSummaryKey: "summary-1",
      sourceSessionKey,
      requestId: startedSingle.requestId,
      loadingKey: "session-2",
      resultKey: oneQuestionKey,
      entry: loadedEntry(1, "2026-01-04T00:00:00.000Z"),
      archiveEntry: availableArchiveEntry(
        oneQuestionKey,
        1,
        "2026-01-04T00:00:00.000Z",
      ),
    })

    assert.equal(
      useExaminationStore
        .getState()
        .sourceSummaries.get("summary-1")
        ?.generatedQuestionCountBySubjectId.get("p_1"),
      1,
    )
  })

  it("updates the generation owner summary when another summary is active", () => {
    const store = activateSession()
    const started = store.startGenerationSession({
      sourceSessionKey,
      entryKey: "session-1",
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    if (started === null) throw new Error("Generation did not start.")
    store.activateSourceSummary({
      sourceSummaryKey: "summary-other",
      subjectIds: ["p_2"],
      selectedSubjectId: "p_2",
    })

    store.applyLoadedArchiveResult({
      sourceSummaryKey: "summary-1",
      sourceSessionKey,
      requestId: started.requestId,
      loadingKey: "session-1",
      resultKey: "archive-1",
      entry: entry("loaded"),
    })

    const summaries = useExaminationStore.getState().sourceSummaries
    assert.equal(
      summaries.get("summary-1")?.generatedQuestionCountBySubjectId.get("p_1"),
      1,
    )
    assert.equal(
      summaries
        .get("summary-other")
        ?.generatedQuestionCountBySubjectId.has("p_2"),
      false,
    )
  })

  it("adopts the provider-compatible model during connection changes", () => {
    const store = activateSession()

    store.setSessionConnection(sourceSessionKey, "llm-2", "c33", "high")

    const session = useExaminationStore
      .getState()
      .sourceSessions.get(sourceSessionKey)
    assert.equal(session?.preferences.activeConnectionId, "llm-2")
    assert.equal(session?.preferences.modelCode, "c33")
    assert.equal(session?.preferences.effort, "high")
  })

  it("rejects stale lookup and summary results", () => {
    const store = activateSession()
    const staleLookup = store.startLookup(sourceSessionKey)
    const currentLookup = store.startLookup(sourceSessionKey)
    const staleSummary = store.startSourceSummaryLookup("summary-1")
    const currentSummary = store.startSourceSummaryLookup("summary-1")
    if (staleLookup === null) throw new Error("Lookup did not start.")
    if (currentLookup === null) throw new Error("Lookup did not restart.")
    if (staleSummary === null) throw new Error("Summary lookup did not start.")
    if (currentSummary === null) {
      throw new Error("Summary lookup did not restart.")
    }

    store.applyLookupResult({
      sourceSessionKey,
      requestId: staleLookup.requestId,
      archiveRevision: staleLookup.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(identity),
      requestedIdentity: identity,
      resolvedIdentity: identity,
      entryKey: "archive-stale",
      exactEntry: entry("loaded"),
      archiveEntries: [],
    })
    store.applySourceSummaryLookupResult({
      sourceSummaryKey: "summary-1",
      requestId: staleSummary.requestId,
      archiveRevision: staleSummary.archiveRevision,
      counts: new Map([["p_1", 4]]),
    })

    const state = useExaminationStore.getState()
    const session = state.sourceSessions.get(sourceSessionKey)
    const summary = state.sourceSummaries.get("summary-1")
    assert.equal(session?.pendingLookupRequestId, currentLookup.requestId)
    assert.deepEqual(session?.display, { kind: "idle" })
    assert.equal(state.entriesByKey.has("archive-stale"), false)
    assert.equal(summary?.pendingRequestId, currentSummary.requestId)
    assert.equal(summary?.generatedQuestionCountBySubjectId.has("p_1"), false)
  })

  it("rejects stale generation results", () => {
    const store = activateSession()
    const stale = store.startGenerationSession({
      sourceSessionKey,
      entryKey: "session-1",
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const current = store.startGenerationSession({
      sourceSessionKey,
      entryKey: "session-2",
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    if (stale === null) throw new Error("Generation did not start.")
    if (current === null) throw new Error("Generation did not restart.")

    store.applyLoadedArchiveResult({
      sourceSummaryKey: "summary-1",
      sourceSessionKey,
      requestId: stale.requestId,
      loadingKey: "session-1",
      resultKey: "archive-stale",
      entry: entry("loaded"),
    })

    const state = useExaminationStore.getState()
    const session = state.sourceSessions.get(sourceSessionKey)
    assert.equal(state.entriesByKey.has("archive-stale"), false)
    assert.deepEqual(session?.display, {
      kind: "loading",
      entryKey: "session-2",
    })
    assert.equal(session?.pendingGenerationRequestId, current.requestId)
  })
})

function activateSession() {
  const store = useExaminationStore.getState()
  store.activateSource({
    sourceSummaryKey: "summary-1",
    sourceSessionKey,
    sourceIdentity: identity,
    subjectIds: ["p_1"],
    selectedSubjectId: "p_1",
    defaultPreferences: {
      questionCount: 4,
      activeConnectionId: "llm-1",
      modelCode: "22",
      effort: "medium",
    },
  })
  return store
}
