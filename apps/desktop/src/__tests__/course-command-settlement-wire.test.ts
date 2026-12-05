import assert from "node:assert/strict"
import { it } from "node:test"
import { makeCourse } from "../../../../packages/renderer-app/src/__tests__/session-controller.test-support"
import { commandPayloadSchemas } from "../request-command-schemas"

it("refuses a partial course settlement on the wire", () => {
  assert.equal(
    commandPayloadSchemas("gitUsernames.import").settlement.safeParse({
      workflowId: "gitUsernames.import",
      outcome: {
        disposition: "completed",
        completion: {
          status: "succeeded",
          result: makeCourse("course").roster,
        },
      },
      authoritative: { course: { roster: makeCourse("course").roster } },
    }).success,
    false,
  )
})

it("refuses an explicit Create baseline removal on the wire", () => {
  const course = makeCourse("course")
  assert.equal(
    commandPayloadSchemas("repo.create").settlement.safeParse({
      workflowId: "repo.create",
      outcome: {
        disposition: "completed",
        completion: {
          status: "succeeded",
          result: {
            repositoriesPlanned: 1,
            repositoriesCreated: 1,
            repositoriesAdopted: 0,
            repositoriesFailed: 0,
            templateCommitShas: { assignment: null },
            recordedRepositories: {},
            completedAt: course.updatedAt,
          },
        },
      },
      authoritative: { course },
    }).success,
    false,
  )
})

it("allows authoritative course values only beside an official result on the wire", () => {
  const course = makeCourse("course")
  const result = course.roster
  const error = { type: "effect", message: "Known failure." }
  const schema = commandPayloadSchemas("gitUsernames.import").settlement
  const withoutResult = [
    { disposition: "refused", error },
    { disposition: "stopped", result: null },
    {
      disposition: "completed",
      completion: { status: "failed", error, result: null },
    },
    {
      disposition: "uncertain",
      reason: "confirmation-expired",
      message: "Unknown.",
    },
  ]
  const withResult = [
    { disposition: "stopped", result },
    { disposition: "completed", completion: { status: "succeeded", result } },
    {
      disposition: "completed",
      completion: { status: "failed", error, result },
    },
  ]
  for (const [outcomes, needsCourse] of [
    [withoutResult, false],
    [withResult, true],
  ] as const) {
    for (const outcome of outcomes) {
      for (const authoritative of [undefined, { course }]) {
        assert.equal(
          schema.safeParse({
            workflowId: "gitUsernames.import",
            outcome,
            authoritative,
          }).success,
          (authoritative !== undefined) === needsCourse,
        )
      }
    }
  }
})
