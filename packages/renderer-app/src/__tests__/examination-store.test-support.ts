import {
  buildSourceSessionKey,
  type SourceIdentity,
} from "../components/tabs/examination/source.js"

export const repositoryCommitOid = "a".repeat(40)

export const identity: SourceIdentity = {
  kind: "repository-analysis",
  repoPath: "/repo",
  commitOid: repositoryCommitOid,
  subjectId: "p_1",
  excerptScopeId: "scope-1",
  localIdentityContextFingerprint: "identity-1",
  questionCount: 4,
  model: "22",
  effort: "medium",
}

export const sourceSessionKey = buildSourceSessionKey(identity)
