import type { PersistedCourse } from "@repo-edu/domain/types"
import type { FixturePreset } from "./fixture-defs.js"
import type { FixtureArtifact } from "./fixture-types.js"

function toCsvCell(value: string | null | undefined): string {
  const normalized = value ?? ""
  if (/[",\n]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`
  }
  return normalized
}

function toCsvLine(values: Array<string | null | undefined>): string {
  return values.map(toCsvCell).join(",")
}

export function createArtifacts(
  course: PersistedCourse,
  preset: FixturePreset,
): FixtureArtifact[] {
  const studentsCsv = [
    toCsvLine(["name", "email", "student_number", "git_username", "status"]),
    ...course.roster.students.map((student) =>
      toCsvLine([
        student.name,
        student.email,
        student.studentNumber,
        student.gitUsername,
        student.status,
      ]),
    ),
  ].join("\n")

  const memberById = new Map(
    course.roster.students
      .concat(course.roster.staff)
      .map((member) => [member.id, member] as const),
  )

  const unnamedGroupSet = course.roster.groupSets.find(
    (gs) => gs.nameMode === "unnamed" && gs.connection?.kind !== "system",
  )
  if (unnamedGroupSet?.nameMode === "unnamed") {
    const teamsTxt = unnamedGroupSet.teams
      .map((team) => team.gitUsernames.join(" "))
      .join("\n")

    return [
      {
        artifactId: "teams-txt",
        displayName: "teams.txt",
        mediaType: "text/plain",
        text: teamsTxt,
      },
    ]
  }

  const preferredGroupSetId =
    preset === "task-groups"
      ? (course.roster.assignments[0]?.groupSetId ?? null)
      : (course.roster.groupSets.find(
          (groupSet) => groupSet.name === "Project Teams",
        )?.id ?? null)
  const fallbackGroupSet = course.roster.groupSets.find(
    (groupSet) => groupSet.connection === null,
  )
  const selectedGroupSet =
    course.roster.groupSets.find(
      (groupSet) => groupSet.id === preferredGroupSetId,
    ) ?? fallbackGroupSet

  const selectedGroupIds =
    selectedGroupSet?.nameMode === "named" ? selectedGroupSet.groupIds : []
  const selectedGroups = selectedGroupIds
    .map((groupId) =>
      course.roster.groups.find((group) => group.id === groupId),
    )
    .filter((group): group is NonNullable<typeof group> => group !== undefined)

  const groupsCsvRows = selectedGroups.flatMap((group) => {
    if (group.memberIds.length === 0) {
      return [toCsvLine([group.name, "", ""])]
    }

    return group.memberIds.map((memberId) => {
      const member = memberById.get(memberId)
      return toCsvLine([group.name, member?.name ?? "", member?.email ?? ""])
    })
  })

  const groupsCsv = [
    toCsvLine(["group_name", "name", "email"]),
    ...groupsCsvRows,
  ].join("\n")

  const groupsJson = JSON.stringify(
    {
      groupSetId: selectedGroupSet?.id ?? null,
      groups: selectedGroups.map((group) => ({
        id: group.id,
        name: group.name,
        members: group.memberIds
          .map((memberId) => memberById.get(memberId)?.email ?? null)
          .filter((email): email is string => email !== null),
      })),
    },
    null,
    2,
  )

  return [
    {
      artifactId: "students-csv",
      displayName: "students.csv",
      mediaType: "text/csv",
      text: studentsCsv,
    },
    {
      artifactId: "groups-csv",
      displayName: "groups.csv",
      mediaType: "text/csv",
      text: groupsCsv,
    },
    {
      artifactId: "groups-json",
      displayName: "groups.json",
      mediaType: "application/json",
      text: groupsJson,
    },
  ]
}
