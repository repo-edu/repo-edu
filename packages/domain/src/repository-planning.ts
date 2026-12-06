import type {
  Assignment,
  Group,
  GroupSet,
  NamedGroupSet,
  PersistedCourse,
  Roster,
  UsernameGroupSet,
} from "./course.js"
import { slugifyToken } from "./group-naming.js"
import { importValidationError } from "./group-set-import-export.js"
import { computeRepoName, defaultRepoTemplate } from "./repository-naming.js"
import {
  activeMemberIds,
  resolveGitUsernames,
} from "./roster-member-resolution.js"
import type {
  PlannedRepositoryGroup,
  RepoOperationMode,
  RepositoryOperationPlan,
  SkippedGroup,
  ValidationResult,
} from "./types.js"

function activeGroupGitUsernameToken(
  group: Group,
  memberById: ReadonlyMap<string, Roster["students"][number]>,
): string {
  const usernames = [
    ...new Set(
      group.memberIds
        .map((memberId) => memberById.get(memberId))
        .filter(
          (member): member is NonNullable<typeof member> =>
            member !== undefined && member.status === "active",
        )
        .map((member) => member.gitUsername?.trim().toLowerCase() ?? "")
        .filter((username) => username.length > 0),
    ),
  ]

  usernames.sort((left, right) => left.localeCompare(right))
  return usernames.map(slugifyToken).join("-")
}

function findAssignment(
  roster: Roster,
  assignmentId: string,
): Assignment | undefined {
  return roster.assignments.find((candidate) => candidate.id === assignmentId)
}

function resolveNamedGroupSetGroups(
  roster: Roster,
  groupSet: NamedGroupSet,
): Group[] {
  return groupSet.groupIds.flatMap((groupId) => {
    const group = roster.groups.find((candidate) => candidate.id === groupId)
    return group === undefined ? [] : [group]
  })
}

function normalizeGitUsernames(usernames: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of usernames) {
    const normalized = raw.trim().toLowerCase()
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized)
      result.push(normalized)
    }
  }
  result.sort((a, b) => a.localeCompare(b))
  return result
}

function planNamedGroups(
  roster: Roster,
  assignment: Assignment,
  groupSet: NamedGroupSet,
  template: string,
  mode: RepoOperationMode,
): { groups: PlannedRepositoryGroup[]; skippedGroups: SkippedGroup[] } {
  const groups: PlannedRepositoryGroup[] = []
  const skippedGroups: SkippedGroup[] = []
  const resolvedGroups = resolveNamedGroupSetGroups(roster, groupSet)
  const memberById = new Map(
    roster.students
      .concat(roster.staff)
      .map((member) => [member.id, member] as const),
  )

  for (const group of resolvedGroups) {
    const activeIds = activeMemberIds(roster, group)
    const recordedName = assignment.repositories[group.id]

    if (recordedName !== undefined) {
      const { resolved } = resolveGitUsernames(roster, activeIds)
      const gitUsernames = normalizeGitUsernames(
        resolved.map((entry) => entry.gitUsername),
      )
      groups.push({
        assignmentId: assignment.id,
        assignmentName: assignment.name,
        groupId: group.id,
        groupName: group.name,
        repoName: recordedName,
        activeMemberIds: activeIds,
        gitUsernames,
        isRecorded: true,
      })
      continue
    }

    if (activeIds.length === 0) {
      skippedGroups.push({
        assignmentId: assignment.id,
        groupId: group.id,
        groupName: group.name,
        reason: mode === "create" ? "empty_group" : "no_record_no_members",
        context: null,
      })
      continue
    }

    const { resolved } = resolveGitUsernames(roster, activeIds)
    const gitUsernames = normalizeGitUsernames(
      resolved.map((entry) => entry.gitUsername),
    )

    groups.push({
      assignmentId: assignment.id,
      assignmentName: assignment.name,
      groupId: group.id,
      groupName: group.name,
      repoName: computeRepoName(template, assignment, group, {
        members: activeGroupGitUsernameToken(group, memberById),
      }),
      activeMemberIds: activeIds,
      gitUsernames,
      isRecorded: false,
    })
  }

  return { groups, skippedGroups }
}

function planUnnamedTeams(
  assignment: Assignment,
  groupSet: UsernameGroupSet,
  template: string,
  mode: RepoOperationMode,
): { groups: PlannedRepositoryGroup[]; skippedGroups: SkippedGroup[] } {
  const groups: PlannedRepositoryGroup[] = []
  const skippedGroups: SkippedGroup[] = []

  for (const team of groupSet.teams) {
    const gitUsernames = normalizeGitUsernames(team.gitUsernames)
    const recordedName = assignment.repositories[team.id]

    if (recordedName !== undefined) {
      groups.push({
        assignmentId: assignment.id,
        assignmentName: assignment.name,
        groupId: team.id,
        groupName: "",
        repoName: recordedName,
        activeMemberIds: [],
        gitUsernames,
        isRecorded: true,
      })
      continue
    }

    if (gitUsernames.length === 0) {
      skippedGroups.push({
        assignmentId: assignment.id,
        groupId: team.id,
        groupName: "",
        reason: mode === "create" ? "empty_group" : "no_record_no_members",
        context: null,
      })
      continue
    }

    const templateGroup: Group = {
      id: team.id,
      name: "",
      memberIds: [],
      origin: "local",
      lmsGroupId: null,
    }

    groups.push({
      assignmentId: assignment.id,
      assignmentName: assignment.name,
      groupId: team.id,
      groupName: "",
      repoName: computeRepoName(template, assignment, templateGroup, {
        members: gitUsernames.map((u) => u.replaceAll("-", ".")).join("-"),
      }),
      activeMemberIds: [],
      gitUsernames,
      isRecorded: false,
    })
  }

  return { groups, skippedGroups }
}

function templateUsesGroupToken(template: string): boolean {
  return /\{group\}/.test(template)
}

function resolveGroupSet(
  roster: Roster,
  groupSetId: string,
): GroupSet | undefined {
  return roster.groupSets.find((candidate) => candidate.id === groupSetId)
}

export function planRepositoryOperation(
  course: PersistedCourse,
  assignmentId: string,
  mode: RepoOperationMode,
): ValidationResult<RepositoryOperationPlan> {
  const roster = course.roster
  const assignment = findAssignment(roster, assignmentId)
  if (assignment === undefined) {
    return importValidationError("assignmentId", "Assignment not found")
  }

  const groupSet = resolveGroupSet(roster, assignment.groupSetId)
  if (groupSet === undefined) {
    return importValidationError("groupSetId", "Group set not found")
  }

  const template = groupSet.repoNameTemplate ?? defaultRepoTemplate

  if (
    mode === "create" &&
    groupSet.nameMode === "unnamed" &&
    templateUsesGroupToken(template)
  ) {
    return importValidationError(
      "template",
      "The {group} token is not valid for unnamed group sets",
    )
  }

  const { groups, skippedGroups } =
    groupSet.nameMode === "named"
      ? planNamedGroups(roster, assignment, groupSet, template, mode)
      : planUnnamedTeams(assignment, groupSet, template, mode)

  return {
    ok: true,
    value: {
      assignment,
      template,
      groups,
      skippedGroups,
    },
  }
}

export {
  computeRepoName,
  defaultRepoTemplate,
  expandTemplate,
  slugify,
} from "./repository-naming.js"
export {
  preflightRepositoryOperation,
  skippedGroupsFromRepoCollisions,
} from "./repository-preflight.js"
