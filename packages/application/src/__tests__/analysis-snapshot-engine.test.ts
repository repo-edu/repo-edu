import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { AppError } from "@repo-edu/application-contract"
import { isAppError } from "@repo-edu/application-contract"
import type { GitCommandPort } from "@repo-edu/host-runtime-contract"
import { createAnalysisGitReader } from "../analysis-workflows/git-reader.js"
import { verifySnapshotCommitOid } from "../analysis-workflows/snapshot-engine.js"

const SNAPSHOT_COMMIT_OID = "a".repeat(40)
const DIFFERENT_COMMIT_OID = "b".repeat(40)

function isValidationError(error: unknown): boolean {
  return isAppError(error) && (error as AppError).type === "validation"
}

describe("snapshot-engine verifySnapshotCommitOid", () => {
  it("accepts a full lowercase commit OID that resolves exactly", async () => {
    const calls: string[][] = []
    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run(request) {
        calls.push(request.args)
        return {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
          signal: null,
        }
      },
    }

    const result = await verifySnapshotCommitOid(
      createAnalysisGitReader(gitCommand, "/repo"),
      SNAPSHOT_COMMIT_OID,
      undefined,
    )

    assert.equal(result, SNAPSHOT_COMMIT_OID)
    assert.deepEqual(calls, [
      [
        "-C",
        "/repo",
        "--no-replace-objects",
        "rev-parse",
        "--verify",
        `${SNAPSHOT_COMMIT_OID}^{commit}`,
      ],
    ])
  })

  it("rejects refs and abbreviated OIDs before Git resolution", async () => {
    let called = false
    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run() {
        called = true
        return {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
          signal: null,
        }
      },
    }
    const reader = createAnalysisGitReader(gitCommand, "/repo")

    await assert.rejects(
      verifySnapshotCommitOid(reader, "HEAD", undefined),
      isValidationError,
    )
    await assert.rejects(
      verifySnapshotCommitOid(reader, "abc123", undefined),
      isValidationError,
    )
    assert.equal(called, false)
  })

  it("rejects OIDs that peel to a different commit", async () => {
    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run() {
        return {
          exitCode: 0,
          stdout: DIFFERENT_COMMIT_OID,
          stderr: "",
          signal: null,
        }
      },
    }

    await assert.rejects(
      verifySnapshotCommitOid(
        createAnalysisGitReader(gitCommand, "/repo"),
        SNAPSHOT_COMMIT_OID,
        undefined,
      ),
      isValidationError,
    )
  })
})
