import { faker } from "@faker-js/faker"
import {
  defaultAppSettings,
  type PersistedAppSettings,
} from "@repo-edu/domain/settings"
import {
  type PersistedCourse,
  persistedCourseKind,
} from "@repo-edu/domain/types"
import { createArtifacts } from "./fixture-artifacts.js"
import type { FixturePreset, FixtureTier } from "./fixture-defs.js"
import {
  buildMixedTeamSizes,
  createRepobeeTeamsGroupModel,
  createSharedTeamsGroupModel,
  createStaff,
  createStudents,
  createTaskGroupsGroupModel,
  padNumber,
} from "./fixture-roster.js"
import type { FixtureMatrix, FixtureRecord } from "./fixture-types.js"

export const fixtureTierCounts: Record<
  FixtureTier,
  { students: number; staff: number }
> = {
  small: { students: 24, staff: 2 },
  medium: { students: 67, staff: 3 },
  stress: { students: 180, staff: 8 },
}

const fixtureGeneratedAt = "2026-01-01T00:00:00.000Z"
const baseSeed = 20260310

function fixtureSeed(tier: FixtureTier, preset: FixturePreset): number {
  const tierIndex =
    tier === "small" ? 0 : tier === "medium" ? 1 : tier === "stress" ? 2 : 0
  const presetIndex =
    preset === "shared-teams"
      ? 0
      : preset === "task-groups"
        ? 3
        : preset === "repobee-teams"
          ? 2
          : 5
  return baseSeed + tierIndex * 1_000 + presetIndex * 100
}

function createFixtureRecord(
  tier: FixtureTier,
  preset: FixturePreset,
): FixtureRecord {
  faker.seed(fixtureSeed(tier, preset))

  const counts = fixtureTierCounts[tier]
  const isRepobeePreset = preset === "repobee-teams"

  if (isRepobeePreset) {
    const teamSizes = buildMixedTeamSizes(counts.students)
    const repobeeGroups = createRepobeeTeamsGroupModel(
      counts.students,
      teamSizes,
      1,
      1,
    )
    const courseId = `fixture-${tier}-${preset}`
    const roster = {
      connection: null,
      students: [] as ReturnType<typeof createStudents>,
      staff: [] as ReturnType<typeof createStaff>,
      groups: [] as PersistedCourse["roster"]["groups"],
      groupSets: [...repobeeGroups.groupSets],
      assignments: repobeeGroups.assignments,
    }
    const course: PersistedCourse = {
      kind: persistedCourseKind,
      backing: "repobee",
      revision: 0,
      id: courseId,
      displayName: `Fixture (${tier}, ${preset})`,
      lmsConnectionId: null,
      organization: "fixture-org",
      lmsCourseId: null,
      idSequences: {
        nextGroupSeq: 1,
        nextGroupSetSeq: repobeeGroups.nextGroupSetSeq,
        nextMemberSeq: 1,
        nextAssignmentSeq: roster.assignments.length + 1,
        nextTeamSeq: repobeeGroups.nextTeamSeq,
      },
      roster,
      repositoryTemplate: {
        kind: "remote",
        owner: "fixture-org",
        name: "starter-template",
        visibility: "private",
      },
      searchFolder: null,
      analysisInputs: {},
      updatedAt: fixtureGeneratedAt,
    }
    const settings: PersistedAppSettings = {
      ...defaultAppSettings,
      activeSurface: { kind: "course", courseId },
      lmsConnections: [],
      gitConnections: [
        {
          id: "github-demo",
          provider: "github",
          baseUrl: "https://github.com",
          token: "demo-token",
        },
      ],
      activeGitConnectionId: "github-demo",
      lastOpenedAt: fixtureGeneratedAt,
    }
    return {
      course,
      settings,
      artifacts: createArtifacts(course, preset),
    }
  }

  const students = createStudents(counts.students, 1)
  students[3].email = ""
  students[3].status = "incomplete"
  students[6].status = "dropped"
  const staff = createStaff(counts.staff, counts.students + 1)
  const studentIds = students.map((student) => student.id)
  const teamSizes = buildMixedTeamSizes(students.length)
  let nextGroupSeq = 1
  let nextGroupSetSeq = 1

  const userGroups =
    preset === "task-groups"
      ? createTaskGroupsGroupModel(studentIds, nextGroupSeq, nextGroupSetSeq)
      : createSharedTeamsGroupModel(
          studentIds,
          teamSizes,
          nextGroupSeq,
          nextGroupSetSeq,
        )
  nextGroupSeq = userGroups.nextGroupSeq
  nextGroupSetSeq = userGroups.nextGroupSetSeq

  const individualGroups = students.map((student) => ({
    id: `g_${padNumber(nextGroupSeq++, 4)}`,
    name: student.id,
    memberIds: [student.id],
    origin: "system" as const,
    lmsGroupId: null,
  }))

  const staffGroup = {
    id: `g_${padNumber(nextGroupSeq++, 4)}`,
    name: "staff",
    memberIds: staff.map((member) => member.id),
    origin: "system" as const,
    lmsGroupId: null,
  }

  const courseId = `fixture-${tier}-${preset}`
  const roster = {
    connection: null,
    students,
    staff,
    groups: [...individualGroups, staffGroup, ...userGroups.groups],
    groupSets: [
      {
        id: `gs_${padNumber(nextGroupSetSeq++, 4)}`,
        nameMode: "named" as const,
        name: "Individual Students",
        groupIds: individualGroups.map((group) => group.id),
        connection: {
          kind: "system" as const,
          systemType: "individual_students",
        },
        repoNameTemplate: null,
        columnVisibility: {},
        columnSizing: {},
      },
      {
        id: `gs_${padNumber(nextGroupSetSeq++, 4)}`,
        nameMode: "named" as const,
        name: "Staff",
        groupIds: [staffGroup.id],
        connection: {
          kind: "system" as const,
          systemType: "staff",
        },
        repoNameTemplate: null,
        columnVisibility: {},
        columnSizing: {},
      },
      ...userGroups.groupSets,
    ],
    assignments: userGroups.assignments,
  }

  const course: PersistedCourse = {
    kind: persistedCourseKind,
    backing: "lms",
    revision: 0,
    id: courseId,
    displayName: `Fixture (${tier}, ${preset})`,
    lmsConnectionId: "canvas-demo",
    organization: "fixture-org",
    lmsCourseId: courseId,
    idSequences: {
      nextGroupSeq,
      nextGroupSetSeq,
      nextMemberSeq: roster.students.length + roster.staff.length + 1,
      nextAssignmentSeq: roster.assignments.length + 1,
      nextTeamSeq: 1,
    },
    roster,
    repositoryTemplate: {
      kind: "remote",
      owner: "fixture-org",
      name: "starter-template",
      visibility: "private",
    },
    searchFolder: null,
    analysisInputs: {},
    updatedAt: fixtureGeneratedAt,
  }

  const settings: PersistedAppSettings = {
    ...defaultAppSettings,
    activeSurface: { kind: "course", courseId },
    lmsConnections: [
      {
        id: "canvas-demo",
        name: "Canvas Demo",
        provider: "canvas",
        baseUrl: "https://canvas.example.edu",
        token: "demo-token",
      },
    ],
    gitConnections: [
      {
        id: "github-demo",
        provider: "github",
        baseUrl: "https://github.com",
        token: "demo-token",
      },
    ],
    activeGitConnectionId: "github-demo",
    lastOpenedAt: fixtureGeneratedAt,
  }

  return {
    course,
    settings,
    artifacts: createArtifacts(course, preset),
  }
}

export function buildFixtureMatrix(): FixtureMatrix {
  return {
    small: {
      "shared-teams": createFixtureRecord("small", "shared-teams"),
      "task-groups": createFixtureRecord("small", "task-groups"),
      "repobee-teams": createFixtureRecord("small", "repobee-teams"),
    },
    medium: {
      "shared-teams": createFixtureRecord("medium", "shared-teams"),
      "task-groups": createFixtureRecord("medium", "task-groups"),
      "repobee-teams": createFixtureRecord("medium", "repobee-teams"),
    },
    stress: {
      "shared-teams": createFixtureRecord("stress", "shared-teams"),
      "task-groups": createFixtureRecord("stress", "task-groups"),
      "repobee-teams": createFixtureRecord("stress", "repobee-teams"),
    },
  }
}
