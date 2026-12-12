import assert from "node:assert/strict"
import { beforeEach, describe, it } from "node:test"
import {
  analysisSourceKeyScopeId,
  buildSourceSessionKey,
  type SourceIdentity,
} from "../components/tabs/examination/source.js"
import type { AnalysisSourceKey } from "../session/analysis-source-key.js"
import { useExaminationStore } from "../stores/examination-store.js"
import {
  identity,
  repositoryCommitOid,
  sourceSessionKey,
} from "./examination-store.test-support.js"

const submissionIdentity = {
  kind: "submission",
  folderPath: "/submission",
  contentScopeId: "submission-scope",
  subjectId: "submission",
  excerptScopeId: "submission-scope",
  localIdentityContextFingerprint: "identity-1",
  questionCount: 4,
  model: "22",
  effort: "medium",
} satisfies SourceIdentity

describe("examination store source invalidation", () => {
  beforeEach(() => {
    useExaminationStore.getState().reset()
  })

  it("aborts lookup and summary sidecars during repository invalidation", () => {
    const store = useExaminationStore.getState()
    const summaryKey = repositorySummaryKey("/repo")
    store.activateSource({
      sourceSummaryKey: summaryKey,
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
    const lookup = store.startLookup(sourceSessionKey)
    const summary = store.startSourceSummaryLookup(summaryKey)
    if (lookup === null) throw new Error("Lookup did not start.")
    if (summary === null) throw new Error("Summary lookup did not start.")

    store.invalidateRepositoryAnalysisSource("/repo")

    assert.equal(useExaminationStore.getState().sourceSessions.size, 0)
    assert.equal(useExaminationStore.getState().sourceSummaries.size, 0)
  })

  it("invalidates repository summaries by parsed repository path", () => {
    const store = useExaminationStore.getState()
    const repoASummaryKey = repositorySummaryKey("/repo-a")
    const repoBSummaryKey = repositorySummaryKey("/repo-b")
    store.activateSourceSummary({
      sourceSummaryKey: repoASummaryKey,
      subjectIds: ["p_1"],
      selectedSubjectId: "p_1",
    })
    store.activateSourceSummary({
      sourceSummaryKey: repoBSummaryKey,
      subjectIds: ["p_2"],
      selectedSubjectId: "p_2",
    })

    store.invalidateRepositoryAnalysisSource("/repo-a")

    const summaries = useExaminationStore.getState().sourceSummaries
    assert.equal(summaries.has(repoASummaryKey), false)
    assert.equal(summaries.has(repoBSummaryKey), true)
  })

  it("invalidates only repository sessions in the requested analysis source scope", () => {
    const store = useExaminationStore.getState()
    const courseAKey: AnalysisSourceKey = {
      kind: "course",
      courseId: "course-a",
    }
    const courseBKey: AnalysisSourceKey = {
      kind: "course",
      courseId: "course-b",
    }
    const sessionAKey = buildSourceSessionKey(identity, courseAKey)
    const sessionBKey = buildSourceSessionKey(identity, courseBKey)
    const summaryAKey = scopedRepositorySummaryKey("/repo", courseAKey)
    const summaryBKey = scopedRepositorySummaryKey("/repo", courseBKey)
    store.activateSource({
      sourceSummaryKey: summaryAKey,
      sourceSessionKey: sessionAKey,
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
    store.activateSource({
      sourceSummaryKey: summaryBKey,
      sourceSessionKey: sessionBKey,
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

    store.invalidateRepositoryAnalysisSource("/repo", courseAKey)

    const state = useExaminationStore.getState()
    assert.equal(state.sourceSessions.has(sessionAKey), false)
    assert.equal(state.sourceSummaries.has(summaryAKey), false)
    assert.equal(state.sourceSessions.has(sessionBKey), true)
    assert.equal(state.sourceSummaries.has(summaryBKey), true)
    assert.equal(state.activeSourceSessionKey, sessionBKey)
  })

  it("invalidates every examination key in the requested analysis source scope", () => {
    const store = useExaminationStore.getState()
    const courseAKey: AnalysisSourceKey = {
      kind: "course",
      courseId: "course-a",
    }
    const courseBKey: AnalysisSourceKey = {
      kind: "course",
      courseId: "course-b",
    }
    const repositoryASessionKey = buildSourceSessionKey(identity, courseAKey)
    const repositoryBSessionKey = buildSourceSessionKey(identity, courseBKey)
    const submissionASessionKey = buildSourceSessionKey(
      submissionIdentity,
      courseAKey,
    )
    const submissionBSessionKey = buildSourceSessionKey(
      submissionIdentity,
      courseBKey,
    )
    const repositoryASummaryKey = scopedRepositorySummaryKey(
      "/repo",
      courseAKey,
    )
    const repositoryBSummaryKey = scopedRepositorySummaryKey(
      "/repo",
      courseBKey,
    )
    const submissionASummaryKey = scopedSubmissionSummaryKey(
      "/submission",
      courseAKey,
    )
    const submissionBSummaryKey = scopedSubmissionSummaryKey(
      "/submission",
      courseBKey,
    )
    const activate = (
      sourceSummaryKey: string,
      sourceSessionKey: string,
      sourceIdentity: SourceIdentity,
    ) =>
      store.activateSource({
        sourceSummaryKey,
        sourceSessionKey,
        sourceIdentity,
        subjectIds: [sourceIdentity.subjectId],
        selectedSubjectId: sourceIdentity.subjectId,
        defaultPreferences: {
          questionCount: 4,
          activeConnectionId: "llm-1",
          modelCode: "22",
          effort: "medium",
        },
      })
    activate(repositoryASummaryKey, repositoryASessionKey, identity)
    activate(submissionASummaryKey, submissionASessionKey, submissionIdentity)
    activate(repositoryBSummaryKey, repositoryBSessionKey, identity)
    activate(submissionBSummaryKey, submissionBSessionKey, submissionIdentity)

    store.invalidateAnalysisSource(courseAKey)

    const state = useExaminationStore.getState()
    assert.equal(state.sourceSessions.has(repositoryASessionKey), false)
    assert.equal(state.sourceSessions.has(submissionASessionKey), false)
    assert.equal(state.sourceSummaries.has(repositoryASummaryKey), false)
    assert.equal(state.sourceSummaries.has(submissionASummaryKey), false)
    assert.equal(state.sourceSessions.has(repositoryBSessionKey), true)
    assert.equal(state.sourceSessions.has(submissionBSessionKey), true)
    assert.equal(state.sourceSummaries.has(repositoryBSummaryKey), true)
    assert.equal(state.sourceSummaries.has(submissionBSummaryKey), true)
    assert.equal(state.activeSourceSessionKey, submissionBSessionKey)
  })

  it("clears loading and error entries from entriesByKey for invalidated sources while keeping other sources", () => {
    const store = useExaminationStore.getState()
    const courseAKey: AnalysisSourceKey = {
      kind: "course",
      courseId: "course-a",
    }
    const courseBKey: AnalysisSourceKey = {
      kind: "course",
      courseId: "course-b",
    }
    const repositoryASessionKey = buildSourceSessionKey(identity, courseAKey)
    const repositoryBSessionKey = buildSourceSessionKey(identity, courseBKey)
    const submissionASessionKey = buildSourceSessionKey(
      submissionIdentity,
      courseAKey,
    )
    const submissionBSessionKey = buildSourceSessionKey(
      submissionIdentity,
      courseBKey,
    )
    const activate = (
      sourceSummaryKey: string,
      sourceSessionKey: string,
      sourceIdentity: SourceIdentity,
    ) =>
      store.activateSource({
        sourceSummaryKey,
        sourceSessionKey,
        sourceIdentity,
        subjectIds: [sourceIdentity.subjectId],
        selectedSubjectId: sourceIdentity.subjectId,
        defaultPreferences: {
          questionCount: 4,
          activeConnectionId: "llm-1",
          modelCode: "22",
          effort: "medium",
        },
      })
    activate(
      scopedRepositorySummaryKey("/repo", courseAKey),
      repositoryASessionKey,
      identity,
    )
    activate(
      scopedSubmissionSummaryKey("/submission", courseAKey),
      submissionASessionKey,
      submissionIdentity,
    )
    activate(
      scopedRepositorySummaryKey("/repo", courseBKey),
      repositoryBSessionKey,
      identity,
    )
    activate(
      scopedSubmissionSummaryKey("/submission", courseBKey),
      submissionBSessionKey,
      submissionIdentity,
    )

    const repoAGeneration = store.startGenerationSession({
      sourceSessionKey: repositoryASessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const submissionAGeneration = store.startGenerationSession({
      sourceSessionKey: submissionASessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const repoBGeneration = store.startGenerationSession({
      sourceSessionKey: repositoryBSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    const submissionBGeneration = store.startGenerationSession({
      sourceSessionKey: submissionBSessionKey,
      seedQuestions: [],
      sourceReferences: [],
      requestedQuestionCount: 4,
    })
    if (
      repoAGeneration === null ||
      submissionAGeneration === null ||
      repoBGeneration === null ||
      submissionBGeneration === null
    ) {
      throw new Error("Generation did not start.")
    }
    store.applyGenerationError(
      submissionASessionKey,
      submissionAGeneration.requestId,
      "Course A error",
    )
    store.applyGenerationError(
      submissionBSessionKey,
      submissionBGeneration.requestId,
      "Course B error",
    )

    store.invalidateAnalysisSource(courseAKey)

    const state = useExaminationStore.getState()
    assert.equal(state.entriesByKey.has(repositoryASessionKey), false)
    assert.equal(state.entriesByKey.has(submissionASessionKey), false)
    assert.equal(
      state.entriesByKey.get(repositoryBSessionKey)?.status,
      "loading",
    )
    assert.equal(state.entriesByKey.get(submissionBSessionKey)?.status, "error")
  })
})

function repositorySummaryKey(repoPath: string): string {
  return JSON.stringify([
    "repository-analysis-summary",
    repoPath,
    repositoryCommitOid,
    identity.localIdentityContextFingerprint,
    [[identity.subjectId, identity.excerptScopeId]],
  ])
}

function scopedRepositorySummaryKey(
  repoPath: string,
  sourceKey: AnalysisSourceKey,
): string {
  return JSON.stringify([
    "analysis-source",
    JSON.parse(analysisSourceKeyScopeId(sourceKey)) as unknown,
    JSON.parse(repositorySummaryKey(repoPath)) as unknown,
  ])
}

function submissionSummaryKey(folderPath: string): string {
  return JSON.stringify([
    "submission-summary",
    folderPath,
    submissionIdentity.contentScopeId,
    submissionIdentity.localIdentityContextFingerprint,
    [[submissionIdentity.subjectId, submissionIdentity.excerptScopeId]],
  ])
}

function scopedSubmissionSummaryKey(
  folderPath: string,
  sourceKey: AnalysisSourceKey,
): string {
  return JSON.stringify([
    "analysis-source",
    JSON.parse(analysisSourceKeyScopeId(sourceKey)) as unknown,
    JSON.parse(submissionSummaryKey(folderPath)) as unknown,
  ])
}
