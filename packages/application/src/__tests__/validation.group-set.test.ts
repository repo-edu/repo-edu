import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { splitAppSettings } from "@repo-edu/domain/settings"
import { getCourseAndSettingsScenario } from "./helpers/fixture-scenarios.js"
import { createGroupSetHarness } from "./helpers/group-set-workflow-harness.js"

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
