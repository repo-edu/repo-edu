import { faker } from "@faker-js/faker"
import type { MemberStatus, UsernameTeam } from "@repo-edu/domain/types"

export function padNumber(value: number, width: number): string {
  return String(value).padStart(width, "0")
}

function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function generateGitUsername(firstSlug: string, lastSlug: string): string {
  const suffix2 = faker.number.int({ min: 10, max: 99 })
  return faker.helpers.weightedArrayElement([
    { value: `${firstSlug}${lastSlug}`, weight: 3 },
    { value: `${firstSlug}-${lastSlug}`, weight: 1 },
    { value: `${firstSlug[0]}${lastSlug}`, weight: 2 },
    { value: `${lastSlug}${firstSlug[0]}`, weight: 2 },
    { value: `${firstSlug}${suffix2}`, weight: 3 },
    { value: `${firstSlug}-${lastSlug}${suffix2}`, weight: 1 },
  ])
}

function rotate<T>(items: readonly T[], offset: number): T[] {
  if (items.length === 0) {
    return []
  }
  const normalizedOffset =
    ((offset % items.length) + items.length) % items.length
  return [...items.slice(normalizedOffset), ...items.slice(0, normalizedOffset)]
}

export function buildMixedTeamSizes(studentCount: number): number[] {
  const groupCount = Math.round(studentCount / 3.5)
  const groupCountOfFour = studentCount - groupCount * 3
  const groupCountOfThree = groupCount - groupCountOfFour

  const sizes: number[] = []
  let remainingFours = groupCountOfFour
  let remainingThrees = groupCountOfThree

  while (remainingFours > 0 || remainingThrees > 0) {
    if (remainingFours > 0) {
      sizes.push(4)
      remainingFours -= 1
    }
    if (remainingThrees > 0) {
      sizes.push(3)
      remainingThrees -= 1
    }
  }

  return sizes
}

function splitMembersBySizes(
  memberIds: readonly string[],
  sizes: readonly number[],
  offset: number,
): string[][] {
  const orderedIds = rotate(memberIds, offset)
  const groups: string[][] = []
  let cursor = 0

  for (const size of sizes) {
    groups.push(orderedIds.slice(cursor, cursor + size))
    cursor += size
  }

  return groups
}

export function createStudents(count: number, startMemberSeq: number) {
  return Array.from({ length: count }, (_, index) => {
    const ordinal = index + 1
    const memberSeq = startMemberSeq + index
    const firstName = faker.person.firstName()
    const lastName = faker.person.lastName()
    const firstSlug = slugify(firstName) || `student${ordinal}`
    const lastSlug = slugify(lastName) || "member"

    return {
      id: `m_${padNumber(memberSeq, 4)}`,
      name: `${lastName}, ${firstName}`,
      email: `${firstSlug}.${lastSlug}@example.edu`,
      studentNumber: `${100000 + ordinal}`,
      gitUsername: generateGitUsername(firstSlug, lastSlug),
      gitUsernameStatus: "unknown" as const,
      status: "active" as MemberStatus,
      lmsStatus: "active" as const,
      lmsUserId: `lms-s-${padNumber(ordinal, 4)}`,
      enrollmentType: "student" as const,
      enrollmentDisplay: "Student",
      department: null,
      institution: null,
      source: "seed",
    }
  })
}

export function createStaff(count: number, startMemberSeq: number) {
  return Array.from({ length: count }, (_, index) => {
    const ordinal = index + 1
    const memberSeq = startMemberSeq + index
    const firstName = faker.person.firstName()
    const lastName = faker.person.lastName()
    const firstSlug = slugify(firstName) || `staff${ordinal}`
    const lastSlug = slugify(lastName) || "member"

    return {
      id: `m_${padNumber(memberSeq, 4)}`,
      name: `${lastName}, ${firstName}`,
      email: `${firstSlug}.${lastSlug}@example.edu`,
      studentNumber: null,
      gitUsername: generateGitUsername(firstSlug, lastSlug),
      gitUsernameStatus: "unknown" as const,
      status: "active" as const,
      lmsStatus: "active" as const,
      lmsUserId: `lms-t-${padNumber(ordinal, 4)}`,
      enrollmentType: "teacher" as const,
      enrollmentDisplay: "Teacher",
      department: null,
      institution: null,
      source: "seed",
    }
  })
}

export function createSharedTeamsGroupModel(
  studentIds: readonly string[],
  sizes: readonly number[],
  startGroupSeq: number,
  startGroupSetSeq: number,
) {
  const groupedMembers = splitMembersBySizes(studentIds, sizes, 0)
  const groupSetId = `gs_${padNumber(startGroupSetSeq, 4)}`
  const groups = groupedMembers.map((memberIds, index) => {
    const groupSeq = startGroupSeq + index
    return {
      id: `g_${padNumber(groupSeq, 4)}`,
      name: `Team ${index + 1}`,
      memberIds,
      origin: "local" as const,
      lmsGroupId: null,
    }
  })

  return {
    groups,
    groupSets: [
      {
        id: groupSetId,
        nameMode: "named" as const,
        name: "Project Teams",
        groupIds: groups.map((group) => group.id),
        connection: null,
        repoNameTemplate: null,
        columnVisibility: {},
        columnSizing: {},
      },
    ],
    assignments: [
      {
        id: "a1",
        name: "lab01",
        groupSetId,
        repositories: {},
      },
      {
        id: "a2",
        name: "lab02",
        groupSetId,
        repositories: {},
      },
    ],
    nextGroupSeq: startGroupSeq + groups.length,
    nextGroupSetSeq: startGroupSetSeq + 1,
  }
}

export function createTaskGroupsGroupModel(
  studentIds: readonly string[],
  startGroupSeq: number,
  startGroupSetSeq: number,
) {
  const total = studentIds.length
  const task1StudentCount = Math.round(total * (2 / 3))
  const task1Sizes = buildMixedTeamSizes(task1StudentCount)
  const task2Sizes = buildMixedTeamSizes(total - task1StudentCount)

  let nextGroupSeq = startGroupSeq
  let nextGroupSetSeq = startGroupSetSeq

  const taskDefs = [
    {
      name: "Web API Teams",
      sizes: task1Sizes,
      students: studentIds.slice(0, task1StudentCount),
      assignments: [
        { id: "a1", name: "api-design" },
        { id: "a2", name: "api-implementation" },
      ],
    },
    {
      name: "Data Pipeline Teams",
      sizes: task2Sizes,
      students: studentIds.slice(task1StudentCount),
      assignments: [{ id: "a3", name: "data-pipeline" }],
    },
  ]

  const allGroups: Array<{
    id: string
    name: string
    memberIds: string[]
    origin: "local"
    lmsGroupId: null
  }> = []

  const groupSets: Array<{
    id: string
    nameMode: "named"
    name: string
    groupIds: string[]
    connection: null
    repoNameTemplate: null
    columnVisibility: Record<string, never>
    columnSizing: Record<string, never>
  }> = []

  const assignments: Array<{
    id: string
    name: string
    groupSetId: string
    repositories: Record<string, string>
  }> = []

  for (const def of taskDefs) {
    const groupedMembers = splitMembersBySizes(def.students, def.sizes, 0)

    const taskGroups = groupedMembers.map((memberIds, index) => {
      const groupSeq = nextGroupSeq + index
      return {
        id: `g_${padNumber(groupSeq, 4)}`,
        name: `Group ${index + 1}`,
        memberIds,
        origin: "local" as const,
        lmsGroupId: null,
      }
    })
    nextGroupSeq += taskGroups.length
    allGroups.push(...taskGroups)

    const groupSetId = `gs_${padNumber(nextGroupSetSeq, 4)}`
    nextGroupSetSeq += 1
    groupSets.push({
      id: groupSetId,
      nameMode: "named",
      name: def.name,
      groupIds: taskGroups.map((g) => g.id),
      connection: null,
      repoNameTemplate: null,
      columnVisibility: {},
      columnSizing: {},
    })

    for (const assignment of def.assignments) {
      assignments.push({
        id: assignment.id,
        name: assignment.name,
        groupSetId,
        repositories: {},
      })
    }
  }

  return {
    groups: allGroups,
    groupSets,
    assignments,
    nextGroupSeq,
    nextGroupSetSeq,
  }
}

function createRepobeeUsernames(count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const ordinal = index + 1
    const firstName = faker.person.firstName()
    const lastName = faker.person.lastName()
    const firstSlug = slugify(firstName) || `student${ordinal}`
    const lastSlug = slugify(lastName) || "user"
    return generateGitUsername(firstSlug, lastSlug)
  })
}

export function createRepobeeTeamsGroupModel(
  studentCount: number,
  sizes: readonly number[],
  startGroupSetSeq: number,
  startTeamSeq: number,
) {
  const gitUsernames = createRepobeeUsernames(studentCount)
  const groupedUsernames = splitMembersBySizes(gitUsernames, sizes, 0)
  const groupSetId = `gs_${padNumber(startGroupSetSeq, 4)}`

  const teams: UsernameTeam[] = groupedUsernames.map((usernames, index) => ({
    id: `ut_${padNumber(startTeamSeq + index, 4)}`,
    gitUsernames: usernames,
  }))

  return {
    teams,
    groupSets: [
      {
        id: groupSetId,
        nameMode: "unnamed" as const,
        name: "RepoBee Teams",
        teams,
        connection: null,
        repoNameTemplate: "{assignment}-{members}",
        columnVisibility: {},
        columnSizing: {},
      },
    ],
    assignments: [
      {
        id: "a1",
        name: "lab1",
        groupSetId,
        repositories: {},
      },
    ],
    nextGroupSetSeq: startGroupSetSeq + 1,
    nextTeamSeq: startTeamSeq + teams.length,
  }
}
