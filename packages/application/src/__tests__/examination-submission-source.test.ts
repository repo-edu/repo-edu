import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  type AppError,
  SUBMISSION_SELECTION_MAX_FILES,
} from "@repo-edu/application-contract"
import { bytes, handlers } from "./helpers/examination-workflow-harness.js"

async function assertValidationError(action: () => Promise<unknown>) {
  await assert.rejects(action, (error) => {
    assert.equal((error as AppError).type, "validation")
    return true
  })
}

describe("examination.prepareSubmissionSource", () => {
  it("builds a prepared submission source from selected files", async () => {
    const { handlers: workflowHandlers } = handlers({
      "src/main.ts": bytes("const answer = 42\n"),
    })

    const result = await workflowHandlers[
      "examination.prepareSubmissionSource"
    ]({
      folderPath: "/tmp/submission",
      selectedRelativePaths: ["src/main.ts"],
      configuredExtensions: ["ts"],
      attachedRosterIdentities: [
        {
          name: "Ada Lovelace",
          email: "ada@example.test",
          id: "student-abc",
          lmsUserId: null,
          studentNumber: null,
          gitUsername: "adal",
        },
      ],
    })

    assert.equal(result.personId, "submission")
    assert.equal(result.excerpts[0]?.filePath, "src/main.ts")
    assert.deepEqual(result.localIdentityContext.names, ["Ada Lovelace"])
    assert.equal(result.contentScopeId.length, 64)
    assert.equal("redactionPolicyVersion" in result, false)
  })

  it("rejects invalid UTF-8 and files over the line limit", async () => {
    const invalidUtf8 = handlers({ "src/main.ts": new Uint8Array([0xff]) })
    await assertValidationError(() =>
      invalidUtf8.handlers["examination.prepareSubmissionSource"]({
        folderPath: "/tmp/submission",
        selectedRelativePaths: ["src/main.ts"],
        configuredExtensions: ["ts"],
      }),
    )

    const longText = Array.from({ length: 20_001 }, (_, index) =>
      String(index),
    ).join("\n")
    const tooLong = handlers({ "src/main.ts": bytes(longText) })
    await assertValidationError(() =>
      tooLong.handlers["examination.prepareSubmissionSource"]({
        folderPath: "/tmp/submission",
        selectedRelativePaths: ["src/main.ts"],
        configuredExtensions: ["ts"],
      }),
    )
  })

  it("enforces selected-set limits and extension membership", async () => {
    const files = Object.fromEntries(
      Array.from({ length: SUBMISSION_SELECTION_MAX_FILES + 1 }, (_, index) => [
        `src/${index}.ts`,
        bytes("x\n"),
      ]),
    )
    const tooMany = handlers(files)
    await assertValidationError(() =>
      tooMany.handlers["examination.prepareSubmissionSource"]({
        folderPath: "/tmp/submission",
        selectedRelativePaths: Object.keys(files),
        configuredExtensions: ["ts"],
      }),
    )

    const wrongExtension = handlers({ "src/main.py": bytes("print(42)\n") })
    await assertValidationError(() =>
      wrongExtension.handlers["examination.prepareSubmissionSource"]({
        folderPath: "/tmp/submission",
        selectedRelativePaths: ["src/main.py"],
        configuredExtensions: ["ts"],
      }),
    )
  })

  it("maps selected-file admission failure to the examination field", async () => {
    const { handlers: workflowHandlers } = handlers({
      "src/main.ts": bytes("const answer = 42\n"),
    })

    await assert.rejects(
      () =>
        workflowHandlers["examination.prepareSubmissionSource"]({
          folderPath: "/tmp/submission",
          selectedRelativePaths: ["../main.ts"],
          configuredExtensions: ["ts"],
        }),
      (error) => {
        const appError = error as AppError
        assert.equal(appError.type, "validation")
        const issue = appError.issues?.[0]
        assert.ok(issue !== undefined && "path" in issue)
        assert.equal(issue.path, "selectedRelativePaths")
        return true
      },
    )
  })
})
