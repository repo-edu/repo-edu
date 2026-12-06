import type { AnalysisConfig } from "./analysis/config-types.js"
import type { AnalysisInputs } from "./analysis-input-types.js"

export const persistedCourseKind = "repo-edu.course.v1" as const

export const gitUsernameStatusKinds = ["unknown", "valid", "invalid"] as const
export const memberStatusKinds = ["active", "incomplete", "dropped"] as const
export const enrollmentTypeKinds = [
  "student",
  "teacher",
  "ta",
  "designer",
  "observer",
  "other",
] as const
export const groupOriginKinds = ["system", "lms", "local"] as const
export const repositoryCloneDirectoryLayouts = [
  "flat",
  "by-team",
  "by-task",
] as const

export type RepositoryCloneDirectoryLayout =
  (typeof repositoryCloneDirectoryLayouts)[number]

export type CourseBacking = "lms" | "repobee"
export type GitUsernameStatus = (typeof gitUsernameStatusKinds)[number]
export type MemberStatus = (typeof memberStatusKinds)[number]
export type EnrollmentType = (typeof enrollmentTypeKinds)[number]
export type GroupOrigin = (typeof groupOriginKinds)[number]

export type Group = {
  id: string
  name: string
  memberIds: string[]
  origin: GroupOrigin
  lmsGroupId: string | null
}

export type UsernameTeam = {
  id: string
  gitUsernames: string[]
}

export type GroupSetConnection =
  | {
      kind: "system"
      systemType: string
    }
  | {
      kind: "canvas"
      courseId: string
      groupSetId: string
      lastUpdated: string
    }
  | {
      kind: "moodle"
      courseId: string
      groupingId: string
      lastUpdated: string
    }
  | {
      kind: "import"
      sourceFilename: string
      sourcePath: string | null
      lastUpdated: string
    }

export type GroupSetCommon = {
  id: string
  name: string
  connection: GroupSetConnection | null
  repoNameTemplate: string | null
  columnVisibility: Record<string, boolean>
  columnSizing: Record<string, number>
}

export type NamedGroupSet = GroupSetCommon & {
  nameMode: "named"
  groupIds: string[]
}

export type UsernameGroupSet = GroupSetCommon & {
  nameMode: "unnamed"
  teams: UsernameTeam[]
}

export type GroupSet = NamedGroupSet | UsernameGroupSet

export type Assignment = {
  id: string
  name: string
  groupSetId: string
  repositoryTemplate?: RepositoryTemplate | null
  templateCommitSha?: string | null
  repositories: Record<string /* groupId */, string /* repoName */>
}

export type RepositoryTemplateVisibility = "private" | "internal" | "public"

export type RemoteRepositoryTemplate = {
  kind: "remote"
  owner: string
  name: string
  visibility: RepositoryTemplateVisibility
}

export type LocalRepositoryTemplate = {
  kind: "local"
  path: string
  visibility: RepositoryTemplateVisibility
}

export type RepositoryTemplate =
  | RemoteRepositoryTemplate
  | LocalRepositoryTemplate

export type IdSequences = {
  nextGroupSeq: number
  nextGroupSetSeq: number
  nextMemberSeq: number
  nextAssignmentSeq: number
  nextTeamSeq: number
}

export type RosterConnection =
  | {
      kind: "canvas"
      courseId: string
      lastUpdated: string
    }
  | {
      kind: "moodle"
      courseId: string
      lastUpdated: string
    }
  | {
      kind: "import"
      sourceFilename: string
      lastUpdated: string
    }

export type RosterMember = {
  id: string
  name: string
  email: string
  studentNumber: string | null
  gitUsername: string | null
  gitUsernameStatus: GitUsernameStatus
  status: MemberStatus
  lmsStatus: MemberStatus | null
  lmsUserId: string | null
  enrollmentType: EnrollmentType
  enrollmentDisplay: string | null
  department: string | null
  institution: string | null
  source: string
}

export type Roster = {
  connection: RosterConnection | null
  students: RosterMember[]
  staff: RosterMember[]
  groups: Group[]
  groupSets: GroupSet[]
  assignments: Assignment[]
}

export const SYSTEM_TYPE_INDIVIDUAL_STUDENTS = "individual_students" as const
export const SYSTEM_TYPE_STAFF = "staff" as const
export const STAFF_GROUP_NAME = "staff" as const
export const ORIGIN_SYSTEM: GroupOrigin = "system"
export const ORIGIN_LMS: GroupOrigin = "lms"
export const ORIGIN_LOCAL: GroupOrigin = "local"

export function initialIdSequences(): IdSequences {
  return {
    nextGroupSeq: 1,
    nextGroupSetSeq: 1,
    nextMemberSeq: 1,
    nextAssignmentSeq: 1,
    nextTeamSeq: 1,
  }
}

/**
 * Analysis configuration embedded in a course.
 * Functions that only need analysis configuration accept AnalysisCore directly.
 */
export type AnalysisCore = {
  searchFolder: string | null
  analysisInputs: AnalysisInputs
}

export type PersistedCourse = AnalysisCore & {
  kind: typeof persistedCourseKind
  backing: CourseBacking
  revision: number
  id: string
  displayName: string
  lmsConnectionId: string | null
  organization: string | null
  lmsCourseId: string | null
  idSequences: IdSequences
  roster: Roster
  repositoryTemplate: RepositoryTemplate | null
  repositoryCloneTargetDirectory?: string | null
  repositoryCloneDirectoryLayout?: RepositoryCloneDirectoryLayout | null
  updatedAt: string
}

export function courseHasRoster(course: PersistedCourse): boolean {
  return course.backing === "lms"
}

export function courseSupportsLms(course: PersistedCourse): boolean {
  return course.backing === "lms"
}

export function courseSupportsRepoBeeGroups(course: PersistedCourse): boolean {
  return course.backing === "repobee"
}

export function courseHasGroups(course: PersistedCourse): boolean {
  void course
  return true
}

export function resolveAnalysisConfig(
  core: AnalysisCore,
  defaultExtensions: string[],
  maxConcurrency: number,
): AnalysisConfig {
  const extensions = core.analysisInputs.extensions ?? defaultExtensions
  return { ...core.analysisInputs, extensions, maxConcurrency }
}

export type BlankCourseFields = {
  backing: CourseBacking
  displayName: string
  lmsConnectionId?: string | null
  organization?: string | null
  lmsCourseId?: string | null
  repositoryTemplate?: RepositoryTemplate | null
  repositoryCloneTargetDirectory?: string | null
  repositoryCloneDirectoryLayout?: RepositoryCloneDirectoryLayout | null
  searchFolder?: string | null
  analysisInputs?: AnalysisInputs
}

export function createBlankCourse(
  id: string,
  updatedAt: string,
  fields: BlankCourseFields,
): PersistedCourse {
  const backing = fields.backing
  const supportsLms = backing === "lms"

  return {
    kind: persistedCourseKind,
    backing,
    revision: 0,
    id,
    displayName: fields.displayName,
    lmsConnectionId: supportsLms ? (fields.lmsConnectionId ?? null) : null,
    organization: fields.organization ?? null,
    lmsCourseId: supportsLms ? (fields.lmsCourseId ?? null) : null,
    idSequences: initialIdSequences(),
    roster: {
      connection: null,
      students: [],
      staff: [],
      groups: [],
      groupSets: [],
      assignments: [],
    },
    repositoryTemplate: fields.repositoryTemplate ?? null,
    repositoryCloneTargetDirectory:
      fields.repositoryCloneTargetDirectory ?? null,
    repositoryCloneDirectoryLayout:
      fields.repositoryCloneDirectoryLayout ?? null,
    searchFolder: fields.searchFolder ?? null,
    analysisInputs: fields.analysisInputs ?? {},
    updatedAt,
  }
}

export type CourseSummary = Pick<
  PersistedCourse,
  "id" | "displayName" | "updatedAt" | "backing"
>
