import type {
  Assignment,
  Group,
  GroupSet,
  IdSequences,
  Roster,
} from "./course.js"

export type { AnalysisInputs } from "./analysis-input-types.js"

export const packageId = "@repo-edu/domain"

export const groupSetImportFormats = [
  "group-set-csv",
  "repobee-students",
] as const

export type GitIdentityMode = "email" | "username"

export const fileFormats = ["csv", "xlsx", "json", "txt"] as const
export type FileFormat = (typeof fileFormats)[number]
export type ExportFormat = Extract<FileFormat, "csv" | "xlsx">

export type LmsImportConflict = {
  matchKey: "lmsUserId" | "email" | "studentNumber"
  value: string
  matchedIds: string[]
}

export type RosterImportFromLmsSummary = {
  membersAdded: number
  membersUpdated: number
  membersUnchanged: number
  membersMissingEmail: number
}

export type RosterImportFromLmsResult = {
  roster: Roster
  idSequences: IdSequences
  summary: RosterImportFromLmsSummary
  conflicts: LmsImportConflict[]
  totalConflicts: number
}

export type ValidationIssue = {
  path: string
  message: string
}

export type ValidationResult<TValue> =
  | { ok: true; value: TValue }
  | { ok: false; issues: ValidationIssue[] }

export type SystemGroupSetEnsureResult = {
  groupSets: GroupSet[]
  groupsUpserted: Group[]
  deletedGroupIds: string[]
  idSequences: IdSequences
}

export type GroupSetImportRow = {
  group_name: string
  name?: string
  email?: string
  git_username?: string
}

export type GroupSetImportSource = {
  sourceFilename: string
  sourcePath?: string | null
  lastUpdated?: string
}

export type GroupSetImportPreviewGroup = {
  name: string
  memberCount: number
}

export type GroupSetImportMissingMember = {
  groupName: string
  missingCount: number
}

export type GroupSetRenamedGroup = {
  from: string
  to: string
}

export type GroupSetImportFormat = (typeof groupSetImportFormats)[number]

export type GroupSetImportMemberKey = "email" | "gitUsername"

export type RepoBeeTeamMembershipDiff = {
  previousUsernames: string[]
  nextUsernames: string[]
  addedUsernames: string[]
  removedUsernames: string[]
}

export type GroupSetImportPreview =
  | {
      mode: "import"
      groups: GroupSetImportPreviewGroup[]
      missingMembers: GroupSetImportMissingMember[]
      totalMissing: number
    }
  | {
      mode: "replace"
      addedTeams: string[][]
      removedTeams: string[][]
      changedTeams: RepoBeeTeamMembershipDiff[]
      unchangedTeams: string[][]
    }

export type GroupSetImportResult = {
  mode: "import" | "replace"
  groupSet: GroupSet
  groupsUpserted: Group[]
  deletedGroupIds: string[]
  missingMembers: GroupSetImportMissingMember[]
  totalMissing: number
  idSequences: IdSequences
}

export type GroupSetExportRow = {
  group_name: string
  name: string
  email: string
}

export type RepoOperationMode = "create" | "clone" | "update"

export type RepoCollisionKind = "already_exists" | "not_found"

export type RepoCollision = {
  groupId: string
  groupName: string
  repoName: string
  kind: RepoCollisionKind
}

export type RepoPreflightResult = {
  collisions: RepoCollision[]
  readyCount: number
}

export type SkippedGroupReason =
  | "empty_group"
  | "all_members_skipped"
  | "repo_exists"
  | "repo_not_found"
  | "no_record_no_members"

export type SkippedGroup = {
  assignmentId: string
  groupId: string
  groupName: string
  reason: SkippedGroupReason
  context: string | null
}

export type PlannedRepositoryGroup = {
  assignmentId: string
  assignmentName: string
  groupId: string
  groupName: string
  repoName: string
  activeMemberIds: string[]
  gitUsernames: string[]
  isRecorded: boolean
}

export type RepositoryOperationPlan = {
  assignment: Assignment
  template: string
  groups: PlannedRepositoryGroup[]
  skippedGroups: SkippedGroup[]
}

export const groupSetExportHeaders = ["group_name", "name", "email"] as const

export type RosterValidationKind =
  | "duplicate_student_id"
  | "missing_email"
  | "invalid_email"
  | "duplicate_email"
  | "duplicate_assignment_name"
  | "duplicate_group_id_in_assignment"
  | "duplicate_group_name_in_assignment"
  | "duplicate_repo_name_in_assignment"
  | "orphan_group_member"
  | "empty_group"
  | "system_group_sets_missing"
  | "invalid_enrollment_partition"
  | "invalid_group_origin"
  | "missing_git_username"
  | "invalid_git_username"
  | "unassigned_student"
  | "student_in_multiple_groups_in_assignment"

export type RosterValidationIssue = {
  kind: RosterValidationKind
  affectedIds: string[]
  context: string | null
}

export type RosterValidationResult = {
  issues: RosterValidationIssue[]
}

export type RosterMemberNormalizationInput = {
  id?: unknown
  studentNumber?: unknown
  nameCandidates?: unknown[]
  displayNameCandidates?: unknown[]
  emailCandidates?: unknown[]
  gitUsername?: unknown
  gitUsernameStatus?: unknown
  status?: unknown
  lmsStatus?: unknown
  lmsUserId?: unknown
  enrollmentType?: unknown
  enrollmentDisplay?: unknown
  department?: unknown
  institution?: unknown
  source?: unknown
}

export type ResolvedGitUsername = {
  memberId: string
  gitUsername: string
}

export type ResolveGitUsernamesResult = {
  resolved: ResolvedGitUsername[]
  missing: string[]
}
export type {
  Assignment,
  CourseBacking,
  EnrollmentType,
  GitUsernameStatus,
  Group,
  GroupOrigin,
  GroupSet,
  GroupSetCommon,
  GroupSetConnection,
  IdSequences,
  LocalRepositoryTemplate,
  MemberStatus,
  NamedGroupSet,
  RemoteRepositoryTemplate,
  RepositoryCloneDirectoryLayout,
  RepositoryTemplate,
  RepositoryTemplateVisibility,
  Roster,
  RosterConnection,
  RosterMember,
  UsernameGroupSet,
  UsernameTeam,
} from "./course.js"
export {
  type AnalysisCore,
  type BlankCourseFields,
  type CourseSummary,
  courseHasGroups,
  courseHasRoster,
  courseSupportsLms,
  courseSupportsRepoBeeGroups,
  createBlankCourse,
  enrollmentTypeKinds,
  gitUsernameStatusKinds,
  groupOriginKinds,
  initialIdSequences,
  memberStatusKinds,
  ORIGIN_LMS,
  ORIGIN_LOCAL,
  ORIGIN_SYSTEM,
  type PersistedCourse,
  persistedCourseKind,
  repositoryCloneDirectoryLayouts,
  resolveAnalysisConfig,
  STAFF_GROUP_NAME,
  SYSTEM_TYPE_INDIVIDUAL_STUDENTS,
  SYSTEM_TYPE_STAFF,
} from "./course.js"
