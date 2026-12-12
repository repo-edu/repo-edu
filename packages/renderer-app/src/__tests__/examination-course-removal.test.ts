import assert from "node:assert/strict"
import { beforeEach, describe, it } from "node:test"
import {
  buildSourceIdentity,
  buildSourceSessionKey,
  buildSourceSummaryKey,
  type RepositoryAnalysisExaminationSource,
  type SubmissionExaminationSource,
} from "../components/tabs/examination/source.js"
import type { AnalysisSourceKey } from "../session/analysis-source-key.js"
import { publishCourseRemoval } from "../session/source-lifecycle-events.js"
import { useExaminationStore } from "../stores/examination-store.js"

const emptyLocalIdentity = {
  names: [],
  emails: [],
  opaqueIdentifiers: [],
  gitUsernames: [],
}

const repositorySubject = {
  id: "p_1",
  name: "Person 1",
  email: "p1@example.test",
  lines: 10,
  linesPercent: 100,
  excerpts: [{ filePath: "main.ts", startLine: 1, lines: ["return 1"] }],
  excerptFileSources: { "main.ts": "return 1" },
  excerptScopeId: "scope-1",
}

const repositorySource: RepositoryAnalysisExaminationSource = {
  kind: "repository-analysis",
  selectedRepoPath: "/repo",
  commitOid: "a".repeat(40),
  subjects: [repositorySubject],
  localIdentityContext: emptyLocalIdentity,
  rosterWarningBySubjectId: new Map(),
}

const submissionSource: SubmissionExaminationSource = {
  kind: "submission",
  folderPath: "/submission",
  contentScopeId: "submission-scope",
  subject: {
    id: "submission",
    name: "Submission",
    email: "submission@example.test",
    lines: 10,
    linesPercent: 100,
    excerpts: [{ filePath: "main.ts", startLine: 1, lines: ["return 1"] }],
    excerptFileSources: { "main.ts": "return 1" },
    excerptScopeId: "submission-scope",
  },
  localIdentityContext: emptyLocalIdentity,
}

const repositoryIdentity = buildSourceIdentity({
  source: repositorySource,
  subject: repositorySubject,
  questionCount: 4,
  model: "22",
  effort: "medium",
})

const submissionIdentity = buildSourceIdentity({
  source: submissionSource,
  subject: submissionSource.subject,
  questionCount: 4,
  model: "22",
  effort: "medium",
})

function scopedKeys(
  analysisSourceKey: AnalysisSourceKey,
  kind: "repo" | "sub",
) {
  if (kind === "repo") {
    return {
      sourceSessionKey: buildSourceSessionKey(
        repositoryIdentity,
        analysisSourceKey,
      ),
      sourceSummaryKey: buildSourceSummaryKey(
        repositorySource,
        analysisSourceKey,
      ),
      subjectId: repositoryIdentity.subjectId,
    }
  }
  return {
    sourceSessionKey: buildSourceSessionKey(
      submissionIdentity,
      analysisSourceKey,
    ),
    sourceSummaryKey: buildSourceSummaryKey(
      submissionSource,
      analysisSourceKey,
    ),
    subjectId: submissionIdentity.subjectId,
  }
}

function activateScoped(keys: ReturnType<typeof scopedKeys>) {
  useExaminationStore.getState().activateSource({
    sourceSummaryKey: keys.sourceSummaryKey,
    sourceSessionKey: keys.sourceSessionKey,
    subjectId: keys.subjectId,
    subjectIds: [keys.subjectId],
    selectedSubjectId: keys.subjectId,
    defaultPreferences: {
      questionCount: 4,
      activeConnectionId: "llm-1",
      modelCode: "22",
      effort: "medium",
    },
  })
}

beforeEach(() => {
  useExaminationStore.getState().reset()
})

describe("course removal lifecycle", () => {
  it("removes sessions, summaries and loading or error entries for the deleted course while keeping other courses and active kept keys", () => {
    const store = useExaminationStore.getState()
    const repoA = scopedKeys({ kind: "course", courseId: "course-a" }, "repo")
    const subA = scopedKeys(
      { kind: "submission", path: "/submission-a", courseId: "course-a" },
      "sub",
    )
    const repoB = scopedKeys({ kind: "course", courseId: "course-b" }, "repo")
    const subB = scopedKeys(
      { kind: "submission", path: "/submission-b", courseId: "course-b" },
      "sub",
    )

    activateScoped(repoA)
    activateScoped(subA)
    activateScoped(repoB)
    activateScoped(subB)

    const repoAGen = store.startGenerationSession({
      sourceSessionKey: repoA.sourceSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const subAGen = store.startGenerationSession({
      sourceSessionKey: subA.sourceSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const repoBGen = store.startGenerationSession({
      sourceSessionKey: repoB.sourceSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const subBGen = store.startGenerationSession({
      sourceSessionKey: subB.sourceSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    if (
      repoAGen === null ||
      subAGen === null ||
      repoBGen === null ||
      subBGen === null
    ) {
      throw new Error("Generation did not start.")
    }
    store.applyGenerationError(
      subA.sourceSessionKey,
      subAGen.requestId,
      "Course A error",
    )
    store.applyGenerationError(
      subB.sourceSessionKey,
      subBGen.requestId,
      "Course B error",
    )

    publishCourseRemoval("course-a")

    const state = useExaminationStore.getState()
    assert.equal(state.sourceSessions.has(repoA.sourceSessionKey), false)
    assert.equal(state.sourceSessions.has(subA.sourceSessionKey), false)
    assert.equal(state.sourceSessions.has(repoB.sourceSessionKey), true)
    assert.equal(state.sourceSessions.has(subB.sourceSessionKey), true)

    assert.equal(state.sourceSummaries.has(repoA.sourceSummaryKey), false)
    assert.equal(state.sourceSummaries.has(subA.sourceSummaryKey), false)
    assert.equal(state.sourceSummaries.has(repoB.sourceSummaryKey), true)
    assert.equal(state.sourceSummaries.has(subB.sourceSummaryKey), true)

    assert.equal(state.entriesByKey.has(repoA.sourceSessionKey), false)
    assert.equal(state.entriesByKey.has(subA.sourceSessionKey), false)
    assert.equal(
      state.entriesByKey.get(repoB.sourceSessionKey)?.status,
      "loading",
    )
    assert.equal(state.entriesByKey.get(subB.sourceSessionKey)?.status, "error")

    assert.equal(state.activeSourceSessionKey, subB.sourceSessionKey)
    assert.equal(state.activeSourceSummaryKey, subB.sourceSummaryKey)
  })

  it("clears activeSourceSessionKey and activeSourceSummaryKey when they point at the deleted course", () => {
    const repoA = scopedKeys({ kind: "course", courseId: "course-a" }, "repo")
    const repoB = scopedKeys({ kind: "course", courseId: "course-b" }, "repo")

    activateScoped(repoB)
    activateScoped(repoA)
    assert.equal(
      useExaminationStore.getState().activeSourceSessionKey,
      repoA.sourceSessionKey,
    )
    assert.equal(
      useExaminationStore.getState().activeSourceSummaryKey,
      repoA.sourceSummaryKey,
    )

    publishCourseRemoval("course-a")

    const state = useExaminationStore.getState()
    assert.equal(state.activeSourceSessionKey, null)
    assert.equal(state.activeSourceSummaryKey, null)
    assert.equal(state.sourceSessions.has(repoA.sourceSessionKey), false)
    assert.equal(state.sourceSummaries.has(repoA.sourceSummaryKey), false)
    assert.equal(state.sourceSessions.has(repoB.sourceSessionKey), true)
    assert.equal(state.sourceSummaries.has(repoB.sourceSummaryKey), true)
  })
})
