import assert from "node:assert/strict"
import { beforeEach, describe, it } from "node:test"
import { selectExaminationDisplay } from "../components/tabs/examination/display-selectors.js"
import {
  buildArchiveKeyIdentityKey,
  buildSourceSessionKey,
  type SourceIdentity,
} from "../components/tabs/examination/source.js"
import type { AvailableArchiveEntry } from "../components/tabs/examination/types.js"
import { useExaminationStore } from "../stores/examination-store.js"

const courseCommitOid = "a".repeat(40)

const courseIdentity: SourceIdentity = {
  kind: "repository-analysis",
  repoPath: "/repos/project",
  commitOid: courseCommitOid,
  subjectId: "p_1",
  excerptScopeId: "scope-a",
  localIdentityContextFingerprint: "identity-a",
  questionCount: 4,
  model: "22",
  effort: "medium",
}

const sourceSessionKey = buildSourceSessionKey(courseIdentity)
const sourceSummaryKey = "summary-1"

beforeEach(() => {
  useExaminationStore.getState().reset()
})

function archiveEntry(params: {
  key: string
  questionCount?: number
  model?: string
}): AvailableArchiveEntry {
  const questionCount = params.questionCount ?? courseIdentity.questionCount
  const model = params.model ?? courseIdentity.model
  return {
    key: params.key,
    questionCount,
    model,
    effort: "medium",
    entry: {
      status: "loaded",
      questions: [
        {
          question: `${params.key}?`,
          answer: `${params.key}.`,
          anchor: { sourceId: null, lineRange: null },
        },
      ],
      usage: null,
      errorMessage: null,
      generatedAt: "2026-05-27T00:00:00.000Z",
      fromArchive: true,
      sourceReferences: [],
      archivedQuestionCount: questionCount,
      archivedModel: model,
      archivedEffort: "medium",
      partialQuestionCount: null,
      generationProgressLabel: null,
      streamedResponseCharacterCount: 0,
    },
  }
}

describe("examination session display state", () => {
  it("keeps loading visible over lookup hits", () => {
    const store = activateSession()
    store.startGenerationSession({
      sourceSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const lookup = store.startLookup(sourceSessionKey)
    if (lookup === null) throw new Error("Lookup did not start.")

    store.applyLookupResult({
      sourceSessionKey,
      requestId: lookup.requestId,
      archiveRevision: lookup.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(courseIdentity),
      requestedIdentity: courseIdentity,
      resolvedIdentity: courseIdentity,
      entryKey: "archive-1",
      exactEntry: archiveEntry({ key: "archive-1" }).entry,
      archiveEntries: [archiveEntry({ key: "archive-1" })],
    })

    assert.deepEqual(
      useExaminationStore.getState().sourceSessions.get(sourceSessionKey)
        ?.display,
      {
        kind: "loading",
        entryKey: sourceSessionKey,
      },
    )
  })

  it("preserves pins across lookup misses for the same identity", () => {
    const store = activateSession()
    const selected = archiveEntry({ key: "archive-selected" })
    store.selectArchiveEntry(
      sourceSessionKey,
      courseIdentity,
      selected,
      "llm-1",
      "claude",
    )
    const lookup = store.startLookup(sourceSessionKey)
    if (lookup === null) throw new Error("Lookup did not start.")

    store.applyLookupResult({
      sourceSessionKey,
      requestId: lookup.requestId,
      archiveRevision: lookup.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(courseIdentity),
      requestedIdentity: courseIdentity,
      resolvedIdentity: courseIdentity,
      entryKey: "archive-requested",
      exactEntry: null,
      archiveEntries: [selected],
    })

    const session = useExaminationStore
      .getState()
      .sourceSessions.get(sourceSessionKey)
    assert.deepEqual(session?.display, {
      kind: "archived",
      entryKey: "archive-selected",
      source: "pinned",
    })
    assert.equal(session?.archiveEntries[0], selected)
  })

  it("clears pins when the source identity changes", () => {
    const store = activateSession()
    store.selectArchiveEntry(
      sourceSessionKey,
      courseIdentity,
      archiveEntry({ key: "archive-selected" }),
      "llm-1",
      "claude",
    )
    const changedIdentity = { ...courseIdentity, subjectId: "p_2" }
    const changedKey = buildSourceSessionKey(changedIdentity)
    store.activateSource({
      sourceSummaryKey,
      sourceSessionKey: changedKey,
      sourceIdentity: changedIdentity,
      subjectIds: ["p_1", "p_2"],
      selectedSubjectId: "p_2",
      defaultPreferences: {
        questionCount: 4,
        activeConnectionId: "llm-1",
        modelCode: "22",
        effort: "medium",
      },
    })

    const changed = useExaminationStore
      .getState()
      .sourceSessions.get(changedKey)
    assert.deepEqual(changed?.display, { kind: "idle" })
    assert.equal(changed?.pinnedEntryKey, null)
    assert.deepEqual(changed?.archiveEntries, [])
  })

  it("keeps the selected archive entry through control alignment", () => {
    const store = activateSession()
    const selected = archiveEntry({
      key: "archive-selected",
      questionCount: 6,
      model: "33",
    })
    const selectedIdentity = {
      ...courseIdentity,
      questionCount: 6,
      model: "33",
    } satisfies SourceIdentity
    store.selectArchiveEntry(
      sourceSessionKey,
      selectedIdentity,
      selected,
      "llm-1",
      "claude",
    )
    store.setSessionModel(
      sourceSessionKey,
      "claude",
      courseIdentity.model,
      "medium",
    )

    const session = useExaminationStore
      .getState()
      .sourceSessions.get(sourceSessionKey)
    if (session === undefined) throw new Error("Session was not activated.")
    const display = selectExaminationDisplay({
      displayedState: session.display,
      entriesByKey: new Map(),
      archiveEntries: session.archiveEntries,
      blocker: null,
      liveSelection: {
        modelCode: session.preferences.modelCode,
        effort: session.preferences.effort,
        connections: [{ provider: "claude" }],
      },
    })

    assert.equal(display.archiveEntry, selected)
    assert.equal(display.displayEntry, selected.entry)
  })

  it("lets just-generated entries outrank later lookup hits", () => {
    const store = activateSession()
    const generation = store.startGenerationSession({
      sourceSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    if (generation === null) throw new Error("Generation did not start.")
    const fresh = archiveEntry({ key: "archive-fresh" })
    store.applyLoadedArchiveResult({
      sourceSessionKey,
      requestId: generation.requestId,
      resultKey: "archive-fresh",
      entry: fresh.entry,
      archiveEntry: fresh,
    })
    const lookup = store.startLookup(sourceSessionKey)
    if (lookup === null) throw new Error("Lookup did not start.")

    store.applyLookupResult({
      sourceSessionKey,
      requestId: lookup.requestId,
      archiveRevision: lookup.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(courseIdentity),
      requestedIdentity: courseIdentity,
      resolvedIdentity: courseIdentity,
      entryKey: "archive-old",
      exactEntry: archiveEntry({ key: "archive-old" }).entry,
      archiveEntries: [fresh, archiveEntry({ key: "archive-old" })],
    })

    assert.deepEqual(
      useExaminationStore.getState().sourceSessions.get(sourceSessionKey)
        ?.display,
      {
        kind: "archived",
        entryKey: "archive-fresh",
        source: "just-generated",
      },
    )
  })

  it("replaces available sets on lookup and clears a removed pinned selection", () => {
    const store = activateSession()
    const removed = archiveEntry({ key: "archive-removed", questionCount: 4 })
    const replacement = archiveEntry({
      key: "archive-replacement",
      questionCount: 8,
    })
    store.setEntry(removed.key, removed.entry)
    store.selectArchiveEntry(
      sourceSessionKey,
      courseIdentity,
      removed,
      "llm-1",
      "claude",
    )
    const lookup = store.startLookup(sourceSessionKey)
    if (lookup === null) throw new Error("Lookup did not start.")

    store.applyLookupResult({
      sourceSessionKey,
      requestId: lookup.requestId,
      archiveRevision: lookup.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(courseIdentity),
      requestedIdentity: courseIdentity,
      resolvedIdentity: courseIdentity,
      entryKey: "archive-requested",
      exactEntry: null,
      archiveEntries: [replacement],
    })

    const state = useExaminationStore.getState()
    const session = state.sourceSessions.get(sourceSessionKey)
    assert.deepEqual(
      session?.archiveEntries.map((entry) => entry.key),
      [replacement.key],
    )
    assert.deepEqual(session?.display, { kind: "idle" })
    assert.equal(session?.pinnedEntryKey, null)
    assert.equal(state.entriesByKey.has(removed.key), false)
  })

  it("clears a removed pinned key on lookup without interrupting an active loading display", () => {
    const store = activateSession()
    const removed = archiveEntry({ key: "archive-removed", questionCount: 4 })
    store.selectArchiveEntry(
      sourceSessionKey,
      courseIdentity,
      removed,
      "llm-1",
      "claude",
    )
    store.startGenerationSession({
      sourceSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const lookup = store.startLookup(sourceSessionKey)
    if (lookup === null) throw new Error("Lookup did not start.")

    store.applyLookupResult({
      sourceSessionKey,
      requestId: lookup.requestId,
      archiveRevision: lookup.archiveRevision,
      archiveKeyIdentityKey: buildArchiveKeyIdentityKey(courseIdentity),
      requestedIdentity: courseIdentity,
      resolvedIdentity: courseIdentity,
      entryKey: "archive-requested",
      exactEntry: null,
      archiveEntries: [],
    })

    const session = useExaminationStore
      .getState()
      .sourceSessions.get(sourceSessionKey)
    assert.deepEqual(session?.display, {
      kind: "loading",
      entryKey: sourceSessionKey,
    })
    assert.equal(session?.pinnedEntryKey, null)
    assert.deepEqual(session?.archiveEntries, [])
  })
})

function activateSession() {
  const store = useExaminationStore.getState()
  store.activateSource({
    sourceSummaryKey,
    sourceSessionKey,
    sourceIdentity: courseIdentity,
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
