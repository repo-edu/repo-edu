import type {
  ConnectionBase,
  GitProviderKind,
  LmsProviderKind,
} from "@repo-edu/domain/connection"
import type { PersistedAppCredentials } from "@repo-edu/domain/settings"
import type {
  ExportFormat,
  GroupSet,
  GroupSetImportFormat,
  IdSequences,
  PersistedCourse,
  RepositoryCloneDirectoryLayout,
  RepositoryTemplate,
  Roster,
} from "@repo-edu/domain/types"
import type {
  UserFileRef,
  UserSaveTargetRef,
} from "@repo-edu/host-runtime-contract"
import type {
  LlmAuthMode,
  LlmProvider,
} from "@repo-edu/integrations-llm-contract"
import type {
  LmsCourseSummary as LmsContractCourseSummary,
  LmsGroupSetSummary as LmsContractGroupSetSummary,
} from "@repo-edu/integrations-lms-contract"

export type VerifyLmsDraftInput = ConnectionBase & {
  provider: LmsProviderKind
}

export type ListLmsCoursesDraftInput = ConnectionBase & {
  provider: LmsProviderKind
}

export type VerifyGitDraftInput = ConnectionBase & {
  provider: GitProviderKind
}

export type VerifyLlmDraftInput =
  | {
      provider: Exclude<LlmProvider, "claude">
      authMode: LlmAuthMode
      apiKey: string
    }
  | {
      provider: "claude"
      authMode: "subscription"
      apiKey: string
    }
  | {
      provider: "claude"
      authMode: "api"
      apiKey: string
      maxTokens: number
    }

export type ConnectionVerificationResult = {
  verified: boolean
  checkedAt: string
}

export type LmsCourseSummary = LmsContractCourseSummary

export type RosterImportFromFileInput = {
  course: PersistedCourse
  file: UserFileRef
}

export type RosterImportFromFileResult = {
  roster: Roster
  idSequences: IdSequences
}

export type RosterExportMembersInput = {
  course: PersistedCourse
  target: UserSaveTargetRef
  format: ExportFormat
}

export type RosterImportFromLmsInput = {
  course: PersistedCourse
  credentials: PersistedAppCredentials
  lmsCourseId: string
}

export type GroupSetSyncFromLmsInput = {
  course: PersistedCourse
  credentials: PersistedAppCredentials
  groupSetId: string
}

export type GroupSetConnectFromLmsInput = {
  course: PersistedCourse
  credentials: PersistedAppCredentials
  remoteGroupSetId: string
}

export type GroupSetFetchAvailableFromLmsInput = {
  course: PersistedCourse
  credentials: PersistedAppCredentials
}

export type GroupSetLmsSummary = LmsContractGroupSetSummary

export type GroupSetLmsApplyResult = {
  roster: Roster
  idSequences: IdSequences
} & GroupSet

export type GroupSetPreviewImportFromFileInput = {
  course: PersistedCourse
  file: UserFileRef
  format: GroupSetImportFormat
  targetGroupSetId: string | null
}

export type GroupSetImportFromFileInput = {
  course: PersistedCourse
  file: UserFileRef
  format: GroupSetImportFormat
  targetGroupSetId: string | null
}

export type GroupSetExportInput = {
  course: PersistedCourse
  groupSetId: string
  target: UserSaveTargetRef
  format: "csv" | "txt"
}

export type GitUsernameImportInput = {
  course: PersistedCourse
  credentials: PersistedAppCredentials
  file: UserFileRef
}

export type AssignmentValidationInput = {
  course: PersistedCourse
  assignmentId: string
}

export type RosterValidationInput = {
  course: PersistedCourse
}

export type RepositoryBatchInput = {
  course: PersistedCourse
  credentials: PersistedAppCredentials
  assignmentId: string | null
  template: RepositoryTemplate | null
  targetDirectory?: string
  directoryLayout?: RepositoryCloneDirectoryLayout
}

export type RepositoryUpdateInput = {
  course: PersistedCourse
  credentials: PersistedAppCredentials
  assignmentId: string
  templateOverride?: RepositoryTemplate | null
}

export type RepositoryListNamespaceInput = {
  credentials: PersistedAppCredentials
  namespace: string
  filter?: string
  includeArchived?: boolean
}

export type RepositoryListNamespaceEntry = {
  /** Leaf repository name (final path segment), suitable for display and local folder names. */
  name: string
  /**
   * Path identifier relative to the requested namespace, used for clone URL
   * resolution. Equals `name` on providers without nested namespaces (GitHub,
   * Gitea). On GitLab, may include subgroup segments, e.g. `team-101/lab-1`.
   */
  identifier: string
  archived: boolean
}

export type RepositoryListNamespaceResult = {
  repositories: RepositoryListNamespaceEntry[]
}

export type RepositoryBulkCloneEntry = {
  /** Leaf repository name; becomes the local folder name. */
  name: string
  /** Namespace-relative path used to resolve the clone URL (see ListedRepository.identifier). */
  identifier: string
}

export type RepositoryBulkCloneInput = {
  credentials: PersistedAppCredentials
  namespace: string
  repositories: RepositoryBulkCloneEntry[]
  targetDirectory: string
}

export type RecordedRepositoriesByAssignment = Record<
  string /* assignmentId */,
  Record<string /* groupId */, string /* repoName */>
>

export type RepositoryCreateResult = {
  repositoriesPlanned: number
  repositoriesCreated: number
  repositoriesAdopted: number
  repositoriesFailed: number
  templateCommitShas: Record<string, string>
  recordedRepositories: RecordedRepositoriesByAssignment
  completedAt: string
}

export type RepositoryCloneResult = {
  repositoriesPlanned: number
  repositoriesCloned: number
  repositoriesFailed: number
  recordedRepositories: RecordedRepositoriesByAssignment
  completedAt: string
}

export type RepositoryUpdateResult = {
  repositoriesPlanned: number
  prsCreated: number
  prsSkipped: number
  prsFailed: number
  templateCommitSha: string | null
  recordedRepositories: RecordedRepositoriesByAssignment
  completedAt: string
}

export type UserFileInspectResult = {
  workflowId: "userFile.inspectSelection"
  displayName: string
  byteLength: number
  lineCount: number
  firstLine: string | null
}

export type UserFileExportPreviewResult = {
  workflowId: "userFile.exportPreview"
  displayName: string
  preview: string
  savedAt: string
}
