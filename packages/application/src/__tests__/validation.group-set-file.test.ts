import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import { createGroupSetWorkflowHandlers } from "../group-set-workflows.js"
import { getCourseScenario } from "./helpers/fixture-scenarios.js"
import { createGroupSetHarness } from "./helpers/group-set-workflow-harness.js"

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
