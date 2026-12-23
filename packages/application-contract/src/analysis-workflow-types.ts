import type {
  AnalysisBlameConfig,
  AnalysisConfig,
  AnalysisRosterContext,
  PersonDbSnapshot,
} from "@repo-edu/domain/analysis"
import type { PersistedCourse } from "@repo-edu/domain/types"

export type AnalysisProgress = {
  phase: string
  label: string
  processedFiles: number
  totalFiles: number
  processedCommits?: number
  totalCommits?: number
  currentFile?: string
  // Running per-author line tally emitted during blame phase 2 so the
  // Authors view can show Lines of Code progressing live. Keyed by personId
  // resolved against the input person DB; identities not yet in the baseline
  // are omitted and only appear in the final result.
  partialAuthorLines?: ReadonlyArray<{ personId: string; lines: number }>
}

export type AnalysisCourseRepositorySource = Pick<
  PersistedCourse,
  "repositoryCloneTargetDirectory"
>

export type AnalysisRepositoryInput =
  | {
      repositoryRelativePath: string
      repositoryAbsolutePath?: undefined
      course: AnalysisCourseRepositorySource
    }
  | {
      repositoryAbsolutePath: string
      repositoryRelativePath?: undefined
      course?: undefined
    }

export type AnalysisDiscoverReposInput = {
  searchFolder: string
  maxDepth?: number
}

export type DiscoveredRepo = {
  name: string
  path: string
}

export type AnalysisDiscoverReposResult = {
  repos: DiscoveredRepo[]
}

export type DiscoverReposProgress = {
  currentFolder: string
}

export type AnalysisFolderFile = {
  relativePath: string
  size: number
}

export type AnalysisListFolderFilesInput = {
  folderPath: string
  extensions: string[]
}

export type AnalysisListFolderFilesResult = {
  files: AnalysisFolderFile[]
}

export type AnalysisRunSource =
  { kind: "course"; rosterContext?: AnalysisRosterContext } | { kind: "folder" }

export type AnalysisRunInput = AnalysisRepositoryInput & {
  config: AnalysisConfig
  personDbBaseline: PersonDbSnapshot
  analysisSource?: AnalysisRunSource
  snapshotCommitOid: string
}

export type AnalysisBlameInput = AnalysisRepositoryInput & {
  config: AnalysisBlameConfig
  personDbBaseline: PersonDbSnapshot
  files: string[]
  snapshotCommitOid: string
}

export type AnalysisResolveSnapshotHeadInput = AnalysisRepositoryInput & {
  asOfCommit?: string
  until?: string
}

export type AnalysisReadRepositoryAuthorsInput = AnalysisRepositoryInput & {
  snapshotCommitOid: string
}

export type AnalysisReadRepositoryAuthorsResult = {
  personDbBaseline: PersonDbSnapshot
  checksum: string
}
