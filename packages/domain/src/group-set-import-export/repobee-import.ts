import type {
  Group,
  GroupSet,
  IdSequences,
  Roster,
  RosterMember,
  UsernameTeam,
} from "../course.js"
import { allocateGroupSetId, allocateTeamIds } from "../id-allocator.js"
import type {
  GroupSetImportPreview,
  GroupSetImportResult,
  GroupSetImportSource,
  ValidationResult,
} from "../types.js"
import { previewRepoBeeTeamDiff } from "./repobee-team-diff.js"
import {
  buildMemberById,
  createImportConnection,
  findRosterGroup,
  importValidationError,
  type RepoBeeApplyOptions,
  resolveImportedGroupSetName,
  resolveUnnamedTargetGroupSet,
} from "./shared.js"

const DEFAULT_REPOBEE_TEMPLATE = "{assignment}-{members}"

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase()
}

function normalizeTeamUsernames(usernames: readonly string[]): string[] {
  const normalized = usernames
    .map(normalizeUsername)
    .filter((username) => username.length > 0)
  return [...new Set(normalized)].sort((left, right) =>
    left.localeCompare(right),
  )
}

function usernamesForGroup(
  group: Group,
  memberById: ReadonlyMap<string, RosterMember>,
): string[] {
  const usernames = group.memberIds
    .map((memberId) => memberById.get(memberId))
    .filter((member): member is RosterMember => member !== undefined)
    .map((member) => member.gitUsername)
    .filter((value): value is string => value !== null)
  return normalizeTeamUsernames(usernames)
}

function extractGroupSetTeamUsernames(
  roster: Roster,
  groupSet: GroupSet,
): string[][] {
  if (groupSet.nameMode === "unnamed") {
    return groupSet.teams.map((team) =>
      normalizeTeamUsernames(team.gitUsernames),
    )
  }

  const memberById = buildMemberById(roster)
  return groupSet.groupIds
    .map((groupId) => findRosterGroup(roster, groupId))
    .filter((group): group is Group => group !== undefined)
    .map((group) => usernamesForGroup(group, memberById))
}

export function previewReplaceGroupSetFromRepoBee(
  roster: Roster,
  targetGroupSetId: string,
  nextTeams: readonly string[][],
): ValidationResult<GroupSetImportPreview> {
  const target = resolveUnnamedTargetGroupSet(roster, targetGroupSetId)
  if (!target.ok) {
    return target
  }
  if (target.value === null) {
    return importValidationError("targetGroupSetId", "Group set not found")
  }

  const normalizedNextTeams = nextTeams.map((team) =>
    normalizeTeamUsernames(team),
  )
  const previousTeams = extractGroupSetTeamUsernames(roster, target.value)
  const diff = previewRepoBeeTeamDiff(previousTeams, normalizedNextTeams)

  return {
    ok: true,
    value: {
      mode: "replace",
      ...diff,
    },
  }
}

export function replaceGroupSetFromRepoBee(
  roster: Roster,
  source: GroupSetImportSource,
  nextTeams: readonly string[][],
  sequences: IdSequences,
  options: RepoBeeApplyOptions = {},
): ValidationResult<GroupSetImportResult> {
  const target = resolveUnnamedTargetGroupSet(
    roster,
    options.targetGroupSetId ?? null,
  )
  if (!target.ok) {
    return target
  }

  let seq = sequences
  const normalizedTeams = nextTeams.map((team) => normalizeTeamUsernames(team))
  const teamAlloc = allocateTeamIds(seq, normalizedTeams.length)
  seq = teamAlloc.sequences

  const teams: UsernameTeam[] = normalizedTeams.map((usernames, index) => ({
    id: teamAlloc.ids[index] as string,
    gitUsernames: usernames,
  }))

  if (target.value === null) {
    const groupSetAlloc = allocateGroupSetId(seq)
    seq = groupSetAlloc.sequences

    return {
      ok: true,
      value: {
        mode: "replace",
        groupSet: {
          id: groupSetAlloc.id,
          nameMode: "unnamed",
          name: resolveImportedGroupSetName(source, options.groupSetName),
          teams,
          connection: createImportConnection(source),
          repoNameTemplate: DEFAULT_REPOBEE_TEMPLATE,
          columnVisibility: {},
          columnSizing: {},
        },
        groupsUpserted: [],
        deletedGroupIds: [],
        missingMembers: [],
        totalMissing: 0,
        idSequences: seq,
      },
    }
  }

  return {
    ok: true,
    value: {
      mode: "replace",
      groupSet: {
        ...target.value,
        teams,
        connection: createImportConnection(source),
      },
      groupsUpserted: [],
      deletedGroupIds: [],
      missingMembers: [],
      totalMissing: 0,
      idSequences: seq,
    },
  }
}
