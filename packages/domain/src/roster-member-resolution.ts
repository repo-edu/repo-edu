import type { Group, Roster } from "./course.js"
import type { ResolvedGitUsername, ResolveGitUsernamesResult } from "./types.js"

export function activeMemberIds(roster: Roster, group: Group): string[] {
  const activeIds = new Set(
    roster.students
      .concat(roster.staff)
      .filter((member) => member.status === "active")
      .map((member) => member.id),
  )

  return group.memberIds.filter((memberId) => activeIds.has(memberId))
}

export function resolveGitUsernames(
  roster: Roster,
  memberIds: readonly string[],
): ResolveGitUsernamesResult {
  const memberById = new Map(
    roster.students.concat(roster.staff).map((member) => [member.id, member]),
  )
  const resolved: ResolvedGitUsername[] = []
  const missing: string[] = []
  const seen = new Set<string>()

  for (const memberId of memberIds) {
    if (seen.has(memberId)) {
      continue
    }
    seen.add(memberId)

    const member = memberById.get(memberId)
    if (member === undefined) {
      missing.push(memberId)
      continue
    }

    const gitUsername = (member.gitUsername ?? "").trim()
    if (gitUsername === "") {
      missing.push(memberId)
      continue
    }

    resolved.push({
      memberId,
      gitUsername,
    })
  }

  return {
    resolved,
    missing,
  }
}
