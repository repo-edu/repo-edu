import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { isAppError } from "@repo-edu/application-contract"
import { createAnalysisWorkflowHandlers } from "../analysis-workflows/analysis-workflows.js"
import {
  createMockCourse,
  createMockGitCommandPort,
  stubFileSystem,
  TOP_WORK_TREE_CHECK,
} from "./analysis-test-helpers.js"

describe("analysis.resolveSnapshotHead handler", () => {
  it("resolves an explicit commit reference", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: "explicit-oid-resolved",
          stderr: "",
        },
      }),
      fileSystem: stubFileSystem,
    })

    const oid = await handlers["analysis.resolveSnapshotHead"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      asOfCommit: "v1.0",
    })

    assert.equal(oid, "explicit-oid-resolved")
  })

  it("includes the last second of the selected day in the snapshot lookup", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-list -1 --until=2026-12-31 23:59:59 HEAD": {
          exitCode: 0,
          stdout: "until-oid",
          stderr: "",
        },
      }),
      fileSystem: stubFileSystem,
    })

    const oid = await handlers["analysis.resolveSnapshotHead"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      until: "2026-12-31",
    })

    assert.equal(oid, "until-oid")
  })

  it("falls back to HEAD when until finds no commit", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-list -1": { exitCode: 0, stdout: "", stderr: "" },
        "rev-parse HEAD": { exitCode: 0, stdout: "head-oid", stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })

    const oid = await handlers["analysis.resolveSnapshotHead"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      until: "2020-01-01",
    })

    assert.equal(oid, "head-oid")
  })

  it("fails instead of falling back to HEAD when the until lookup fails", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-list -1": {
          exitCode: 128,
          stdout: "",
          stderr: "fatal: bad object HEAD",
        },
      }),
      fileSystem: stubFileSystem,
    })

    await assert.rejects(
      handlers["analysis.resolveSnapshotHead"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        until: "2020-01-01",
      }),
      (error: unknown) =>
        isAppError(error) &&
        error.type === "provider" &&
        error.provider === "git" &&
        error.operation === "rev-list" &&
        error.message.includes("fatal: bad object HEAD"),
    )
  })
})
