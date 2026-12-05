import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import { splitAppSettings } from "@repo-edu/domain/settings"
import type { GroupSetWorkflowPorts } from "../group-set-workflows.js"
import { createGroupSetWorkflowHandlers } from "../group-set-workflows.js"
import {
  getCourseAndSettingsScenario,
  getCourseScenario,
} from "./helpers/fixture-scenarios.js"

function createGroupSetHarness(options: {
  lms?: Partial<GroupSetWorkflowPorts["lms"]>
  userFile?: {
    readText?: GroupSetWorkflowPorts["userFile"]["readText"]
  }
}) {
  return createGroupSetWorkflowHandlers({
    lms: {
      listGroupSets:
        options.lms?.listGroupSets ??
        (async () => {
          throw new Error("not used")
        }),
      fetchGroupSet:
        options.lms?.fetchGroupSet ??
        (async () => {
          throw new Error("not used")
        }),
    },
    userFile: {
      readText:
        options.userFile?.readText ??
        (async () => {
          throw new Error("not used")
        }),
      writeText: async (reference) => ({
        displayName: reference.displayName,
        mediaType: "text/csv",
        byteLength: 0,
        savedAt: "2026-03-04T10:00:00.000Z",
      }),
    },
  })
}

function createLmsScenario(provider: "canvas" | "moodle" = "canvas") {
  return getCourseAndSettingsScenario(
    { tier: "small", preset: "shared-teams" },
    ({ course, settings }) => {
      course.lmsConnectionId = "main-lms"
      course.lmsCourseId = "course-42"
      settings.activeSurface = { kind: "course", courseId: course.id }
      settings.lmsConnections = [
        {
          id: "main-lms",
          name: "Main LMS",
          provider,
          baseUrl: "https://canvas.example.edu",
          token: "token-1",
        },
      ]
    },
  )
}

describe("application group-set LMS workflow helpers", () => {
  for (const provider of ["canvas", "moodle"] as const) {
    it(`stamps ${provider} connect and re-sync previews at fetch completion without changing the input`, async (context) => {
      const { course, settings } = createLmsScenario(provider)
      const before = structuredClone(course)
      const firstFetch = Date.parse("2026-09-08T12:00:00.000Z")
      context.mock.timers.enable({ apis: ["Date"], now: firstFetch - 1000 })
      let fetchTime = firstFetch
      const handlers = createGroupSetHarness({
        lms: {
          fetchGroupSet: async () => {
            context.mock.timers.setTime(fetchTime)
            return { groupSet: { id: "remote", name: "Fetched" }, groups: [] }
          },
        },
      })
      const credentials = splitAppSettings(settings).credentials
      const connected = await handlers["groupSet.connectFromLms"]({
        course,
        credentials,
        remoteGroupSetId: "remote",
      })
      assert.ok(connected.connection?.kind === provider)
      assert.equal(
        connected.connection.lastUpdated,
        new Date(firstFetch).toISOString(),
      )
      assert.deepEqual(course, before)
      const connectedCourse = {
        ...course,
        roster: connected.roster,
        idSequences: connected.idSequences,
      }
      fetchTime += 1000
      const synced = await handlers["groupSet.syncFromLms"]({
        course: connectedCourse,
        credentials,
        groupSetId: connected.id,
      })
      assert.ok(synced.connection?.kind === provider)
      assert.equal(
        synced.connection.lastUpdated,
        new Date(fetchTime).toISOString(),
      )
      assert.equal(
        connected.connection.lastUpdated,
        new Date(firstFetch).toISOString(),
      )
      assert.equal(connectedCourse.updatedAt, course.updatedAt)
    })
  }

  it("discovers available LMS group sets for the course course", async () => {
    const { course, settings } = createLmsScenario()
    let receivedCourseId = ""

    const handlers = createGroupSetHarness({
      lms: {
        listGroupSets: async (_draft, courseId) => {
          receivedCourseId = courseId
          return [
            { id: "set-1", name: "Lab Teams", groupCount: 8 },
            { id: "set-2", name: "Project Teams", groupCount: 6 },
          ]
        },
      },
    })

    const result = await handlers["groupSet.fetchAvailableFromLms"]({
      course,
      credentials: splitAppSettings(settings).credentials,
    })

    assert.equal(receivedCourseId, "course-42")
    assert.deepStrictEqual(result, [
      { id: "set-1", name: "Lab Teams", groupCount: 8 },
      { id: "set-2", name: "Project Teams", groupCount: 6 },
    ])
  })

  it("rejects LMS group-set discovery for RepoBee courses", async () => {
    const { course, settings } = getCourseAndSettingsScenario({
      tier: "small",
      preset: "repobee-teams",
    })
    const handlers = createGroupSetHarness({
      lms: {
        listGroupSets: async () => {
          throw new Error("not used")
        },
      },
    })

    await assert.rejects(
      handlers["groupSet.fetchAvailableFromLms"]({
        course,
        credentials: splitAppSettings(settings).credentials,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "type" in error &&
        error.type === "validation",
    )
  })

  it("connects an LMS group set using a local id and persists remote linkage", async () => {
    const { course, settings } = createLmsScenario()
    course.roster.students = [
      {
        ...course.roster.students[0],
        id: "m_0001",
        lmsUserId: "u-1",
      },
    ]
    course.roster.groups = []
    course.roster.groupSets = []

    let fetchDraft: unknown = null
    let fetchCourseId = ""
    let fetchGroupSetId = ""

    const handlers = createGroupSetHarness({
      lms: {
        fetchGroupSet: async (draft, courseId, groupSetId) => {
          fetchDraft = draft
          fetchCourseId = courseId
          fetchGroupSetId = groupSetId
          return {
            groupSet: {
              id: "remote-set-1",
              name: "Project Groups",
            },
            groups: [
              {
                id: "10",
                name: "Team 10",
                memberLmsUserIds: ["u-1"],
              },
            ],
          }
        },
      },
    })

    const connected = await handlers["groupSet.connectFromLms"]({
      course,
      credentials: splitAppSettings(settings).credentials,
      remoteGroupSetId: "remote-set-1",
    })

    assert.deepStrictEqual(fetchDraft, {
      provider: "canvas",
      baseUrl: "https://canvas.example.edu",
      token: "token-1",
      userAgent: undefined,
    })
    assert.equal(fetchCourseId, "course-42")
    assert.equal(fetchGroupSetId, "remote-set-1")
    assert.equal(connected.id.startsWith("gs_"), true)
    assert.notEqual(connected.id, "remote-set-1")
    assert.equal(connected.name, "Project Groups")
    assert.equal(connected.connection?.kind, "canvas")
    if (connected.connection?.kind === "canvas") {
      assert.equal(connected.connection.groupSetId, "remote-set-1")
    }

    assert.equal(connected.roster.groupSets.length, 1)
    assert.equal(connected.roster.groups.length, 1)
    assert.equal(connected.roster.groups[0]?.name, "Team 10")
    assert.deepStrictEqual(connected.roster.groups[0]?.memberIds, ["m_0001"])
    assert.equal(connected.roster.groups[0]?.lmsGroupId, "10")
  })

  it("rejects connecting an LMS group set that is already connected", async () => {
    const { course, settings } = createLmsScenario()
    course.roster.groupSets = [
      {
        id: "gs_0001",
        name: "Existing LMS Set",
        groupIds: [],
        connection: {
          kind: "canvas",
          courseId: "course-42",
          groupSetId: "remote-set-1",
          lastUpdated: "2026-03-04T10:00:00.000Z",
        },
        nameMode: "named",
        repoNameTemplate: null,
        columnVisibility: {},
        columnSizing: {},
      },
    ]

    const handlers = createGroupSetHarness({ lms: {} })

    await assert.rejects(
      handlers["groupSet.connectFromLms"]({
        course,
        credentials: splitAppSettings(settings).credentials,
        remoteGroupSetId: "remote-set-1",
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "type" in error &&
        error.type === "validation",
    )
  })

  it("syncs an LMS-connected group set into the course roster", async () => {
    const { course, settings } = createLmsScenario()
    course.roster.students = [
      {
        ...course.roster.students[0],
        id: "m_0001",
        lmsUserId: "u-1",
      },
    ]
    course.roster.groups = [
      {
        id: "g_0001",
        name: "Old Name",
        memberIds: ["m_0001"],
        origin: "lms",
        lmsGroupId: "10",
      },
      {
        id: "g_0002",
        name: "Will Remove",
        memberIds: [],
        origin: "lms",
        lmsGroupId: "20",
      },
    ]
    course.roster.groupSets = [
      {
        id: "gs_0002",
        name: "Imported LMS Set",
        groupIds: ["g_0001", "g_0002"],
        connection: {
          kind: "canvas",
          courseId: "course-42",
          groupSetId: "remote-set-1",
          lastUpdated: "2026-03-01T00:00:00.000Z",
        },
        nameMode: "named",
        repoNameTemplate: null,
        columnVisibility: {},
        columnSizing: {},
      },
    ]

    const handlers = createGroupSetHarness({
      lms: {
        fetchGroupSet: async () => ({
          groupSet: {
            id: "remote-set-1",
            name: "Synced LMS Set",
          },
          groups: [
            {
              id: "10",
              name: "Group 10",
              memberLmsUserIds: ["u-1"],
            },
            {
              id: "30",
              name: "Group 30",
              memberLmsUserIds: ["missing-user", "u-1"],
            },
          ],
        }),
      },
    })

    const synced = await handlers["groupSet.syncFromLms"]({
      course,
      credentials: splitAppSettings(settings).credentials,
      groupSetId: "gs_0002",
    })

    if (synced.nameMode !== "named") {
      return assert.fail("Expected LMS-synced group set to be named.")
    }
    assert.equal(synced.groupIds.includes("g_0001"), true)
    assert.equal(synced.groupIds.length, 2)
    assert.equal(synced.name, "Synced LMS Set")
    assert.ok(synced.connection?.kind === "canvas")
    assert.notEqual(synced.connection.lastUpdated, "2026-03-01T00:00:00.000Z")
    const originalConnection = course.roster.groupSets[0]?.connection
    assert.ok(originalConnection?.kind === "canvas")
    assert.equal(originalConnection.lastUpdated, "2026-03-01T00:00:00.000Z")
    assert.deepEqual(
      synced.roster.groupSets.find((set) => set.id === synced.id)?.connection,
      synced.connection,
    )

    const syncedGroups = synced.roster.groups.filter(
      (group) => group.lmsGroupId === "10" || group.lmsGroupId === "30",
    )
    assert.equal(syncedGroups.length, 2)
    assert.equal(
      syncedGroups.some((group) => group.id === "g_0001"),
      true,
    )
  })
})

describe("application group-set file workflow helpers", () => {
  it("previews group-set import and reimport from csv", async () => {
    const course = getCourseScenario({ tier: "small", preset: "shared-teams" })
    course.roster.students = [
      { ...course.roster.students[0], email: "s1@example.com" },
    ]
    const editableGroupSet = course.roster.groupSets.find(
      (groupSet) => groupSet.connection === null,
    )
    assert.ok(editableGroupSet)
    if (editableGroupSet.nameMode !== "named") {
      return assert.fail("Expected editable local group set to be named.")
    }
    const editableGroup = course.roster.groups.find(
      (group) => group.id === editableGroupSet.groupIds[0],
    )
    assert.ok(editableGroup)
    const renamedGroupName = `Renamed ${editableGroup.name}`

    const handlers = createGroupSetHarness({
      lms: {},
      userFile: {
        readText: async (file) => {
          if (file.referenceId === "import-file") {
            return {
              displayName: "group-import.csv",
              mediaType: "text/csv",
              byteLength: 0,
              text: ["group_name,email", "Team A,s1@example.com"].join("\n"),
            }
          }

          return {
            displayName: "group-reimport.csv",
            mediaType: "text/csv",
            byteLength: 0,
            text: [
              "group_name,email",
              `${renamedGroupName},s1@example.com`,
            ].join("\n"),
          }
        },
      },
    })

    const importPreview = await handlers["groupSet.previewImportFromFile"]({
      course,
      file: {
        kind: "user-file-ref",
        referenceId: "import-file",
        displayName: "group-import.csv",
        mediaType: "text/csv",
        byteLength: null,
      },
      format: "group-set-csv",
      targetGroupSetId: null,
    })
    assert.equal(importPreview.mode, "import")
    assert.deepStrictEqual(importPreview.groups, [
      { name: "Team A", memberCount: 1 },
    ])

    const reimportPreview = await handlers["groupSet.previewImportFromFile"]({
      course,
      file: {
        kind: "user-file-ref",
        referenceId: "reimport-file",
        displayName: "group-reimport.csv",
        mediaType: "text/csv",
        byteLength: null,
      },
      format: "group-set-csv",
      targetGroupSetId: editableGroupSet.id,
    })
    assert.equal(reimportPreview.mode, "import")
    if (reimportPreview.mode !== "import") {
      return
    }
    assert.equal(reimportPreview.groups.length > 0, true)
  })

  it("imports RepoBee teams without mutating roster members", async () => {
    const course = getCourseScenario({ tier: "small", preset: "shared-teams" })
    const initialStudentCount = course.roster.students.length
    const initialNextMemberSeq = course.idSequences.nextMemberSeq
    const studentsText = ["newuser1 newuser2", "newuser3"].join("\n")

    const handlers = createGroupSetHarness({
      lms: {},
      userFile: {
        readText: async () => ({
          displayName: "students.txt",
          mediaType: "text/plain",
          byteLength: studentsText.length,
          text: studentsText,
        }),
      },
    })

    const nextCourse = await handlers["groupSet.importFromFile"]({
      course,
      file: {
        kind: "user-file-ref",
        referenceId: "repobee-file",
        displayName: "students.txt",
        mediaType: "text/plain",
        byteLength: null,
      },
      format: "repobee-students",
      targetGroupSetId: null,
    })

    assert.equal(nextCourse.roster.students.length, initialStudentCount)
    assert.equal(nextCourse.idSequences.nextMemberSeq, initialNextMemberSeq)
    const importedSet = [...nextCourse.roster.groupSets]
      .reverse()
      .find((groupSet) => groupSet.connection?.kind === "import")
    assert.ok(importedSet)
    assert.equal(importedSet?.nameMode, "unnamed")
    if (importedSet?.nameMode !== "unnamed") {
      return
    }
    assert.deepStrictEqual(
      importedSet.teams.map((team) => team.gitUsernames),
      [["newuser1", "newuser2"], ["newuser3"]],
    )
  })

  it("rejects RepoBee import when teams include invalid usernames", async () => {
    const course = getCourseScenario({ tier: "small", preset: "shared-teams" })
    const studentsText = ["valid-user invalid.user"].join("\n")

    const handlers = createGroupSetHarness({
      lms: {},
      userFile: {
        readText: async () => ({
          displayName: "students.txt",
          mediaType: "text/plain",
          byteLength: studentsText.length,
          text: studentsText,
        }),
      },
    })

    await assert.rejects(
      handlers["groupSet.importFromFile"]({
        course,
        file: {
          kind: "user-file-ref",
          referenceId: "repobee-file-invalid",
          displayName: "students.txt",
          mediaType: "text/plain",
          byteLength: null,
        },
        format: "repobee-students",
        targetGroupSetId: null,
      }),
      (error: unknown) =>
        error instanceof CommandOutcomeError &&
        error.outcome.disposition === "refused" &&
        typeof error.outcome.error === "object" &&
        error.outcome.error !== null &&
        "type" in error.outcome.error &&
        error.outcome.error.type === "validation" &&
        "issues" in error.outcome.error &&
        Array.isArray(error.outcome.error.issues) &&
        error.outcome.error.issues.some(
          (issue) =>
            typeof issue === "object" &&
            issue !== null &&
            "message" in issue &&
            typeof issue.message === "string" &&
            issue.message.includes("Invalid username 'invalid.user'"),
        ),
    )
  })

  it("exports group sets to csv", async () => {
    const course = getCourseScenario({ tier: "small", preset: "shared-teams" })
    const exportGroupSet = course.roster.groupSets.find(
      (groupSet) => groupSet.connection === null,
    )
    assert.ok(exportGroupSet)
    let lastWritten = ""

    const handlers = createGroupSetWorkflowHandlers({
      lms: {
        listGroupSets: async () => {
          throw new Error("not used")
        },
        fetchGroupSet: async () => {
          throw new Error("not used")
        },
      },
      userFile: {
        readText: async () => {
          throw new Error("not used")
        },
        writeText: async (reference, text) => {
          lastWritten = text
          return {
            displayName: reference.displayName,
            mediaType: "text/csv",
            byteLength: text.length,
            savedAt: "2026-03-04T10:00:00.000Z",
          }
        },
      },
    })

    const csvTarget = {
      kind: "user-save-target-ref" as const,
      referenceId: "save-group-csv",
      displayName: "groups.csv",
      suggestedFormat: "csv" as const,
    }
    const csvResult = await handlers["groupSet.export"]({
      course,
      groupSetId: exportGroupSet.id,
      target: csvTarget,
      format: "csv",
    })
    assert.deepStrictEqual(csvResult, { file: csvTarget })
    assert.equal(lastWritten.startsWith("group_name,name,email"), true)
  })
})
