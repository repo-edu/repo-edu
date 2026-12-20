import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createBlankCourse } from "@repo-edu/domain/types"
import {
  createValidationAppError,
  runValidateAssignmentForCourse,
  runValidateRosterForCourse,
} from "../core.js"
import { createValidationWorkflowHandlers } from "../validation-workflows.js"
import {
  makeCourseWithKnownValidationIssues,
  makeInvalidCourseWrongKind,
} from "./helpers/test-builders.js"

describe("application validation helpers", () => {
  it("validates roster issues from a persisted course", () => {
    const result = runValidateRosterForCourse(
      makeCourseWithKnownValidationIssues(),
    )

    assert.equal(
      result.issues.some((issue) => issue.kind === "system_group_sets_missing"),
      true,
    )
    assert.equal(
      result.issues.some((issue) => issue.kind === "missing_email"),
      true,
    )
  })

  it("skips roster validation for RepoBee courses while still validating assignments", async () => {
    const course = createBlankCourse("repobee-1", "2026-03-04T10:00:00Z", {
      backing: "repobee",
      displayName: "RepoBee Course",
    })
    course.roster.groupSets.push({
      id: "gs_0001",
      name: "Imported Teams",
      nameMode: "unnamed",
      teams: [
        { id: "ut_0001", gitUsernames: ["alice"] },
        { id: "ut_0002", gitUsernames: ["alice"] },
      ],
      connection: null,
      repoNameTemplate: "{assignment}-{members}",
      columnVisibility: {},
      columnSizing: {},
    })
    course.roster.assignments.push({
      id: "a_0001",
      name: "lab1",
      groupSetId: "gs_0001",
      repositories: {},
    })

    assert.deepStrictEqual(runValidateRosterForCourse(course), { issues: [] })

    const handlers = createValidationWorkflowHandlers()
    const rosterResult = await handlers["validation.roster"]({ course })
    const assignmentResult = await handlers["validation.assignment"]({
      course,
      assignmentId: "a_0001",
    })

    assert.deepStrictEqual(rosterResult, { issues: [] })
    assert.deepStrictEqual(assignmentResult.issues, [
      {
        kind: "duplicate_repo_name_in_assignment",
        affectedIds: ["ut_0001", "ut_0002"],
        context: "lab1-alice",
      },
    ])
  })

  it("validates assignment issues from a persisted course", () => {
    const result = runValidateAssignmentForCourse(
      makeCourseWithKnownValidationIssues(),
      "a1",
    )

    assert.equal(
      result.issues.some((issue) => issue.kind === "empty_group"),
      true,
    )
    assert.equal(
      result.issues.some((issue) => issue.kind === "missing_git_username"),
      true,
    )
  })

  it("normalizes validation issues into an AppError", () => {
    const issues = runValidateRosterForCourse(
      makeCourseWithKnownValidationIssues(),
    ).issues
    const error = createValidationAppError("Validation failed.", issues)

    assert.deepStrictEqual(error, {
      type: "validation",
      message: "Validation failed.",
      issues,
    })
  })

  it("validates using explicit course snapshots", async () => {
    const course = makeCourseWithKnownValidationIssues()
    const handlers = createValidationWorkflowHandlers()

    const rosterResult = await handlers["validation.roster"]({
      course,
    })
    const assignmentResult = await handlers["validation.assignment"]({
      course,
      assignmentId: "a1",
    })

    assert.equal(rosterResult.issues.length > 0, true)
    assert.equal(
      assignmentResult.issues.some((issue) => issue.kind === "empty_group"),
      true,
    )
  })

  it("returns validation error for invalid course snapshots", async () => {
    const handlers = createValidationWorkflowHandlers()

    await assert.rejects(
      handlers["validation.roster"]({
        course: makeInvalidCourseWrongKind(
          makeCourseWithKnownValidationIssues(),
        ),
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "type" in error &&
        error.type === "validation",
    )
  })
})
