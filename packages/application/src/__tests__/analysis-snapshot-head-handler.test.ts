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

const OID_1 = "1".repeat(40)
const OID_2 = "2".repeat(40)
const OID_3 = "3".repeat(40)
const SHA256_OID = "a".repeat(64)

function withTimeZone<T>(
  timeZone: string,
  action: () => Promise<T>,
): Promise<T> {
  const previous = process.env.TZ
  process.env.TZ = timeZone
  return action().finally(() => {
    if (previous === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = previous
    }
  })
}

describe("analysis.resolveSnapshotHead handler", () => {
  it("resolves an explicit commit reference to a 40- or 64-character commit OID", async () => {
    for (const expectedOid of [OID_1, SHA256_OID]) {
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout: `${expectedOid}\n`,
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

      assert.equal(oid, expectedOid)
    }
  })

  it("refuses non-OID output from rev-parse --verify for explicit refs and HEAD fallback", async () => {
    const invalidOutputs: [string, string][] = [
      ["empty output", ""],
      ["newline only", "\n"],
      ["negated OID", `^${OID_1}\n`],
      ["literal filename", "HEAD\n"],
      ["non-hex text", "explicit-oid-resolved\n"],
      ["abbreviated OID", "abcdef1\n"],
      ["uppercase hex OID", `${"A".repeat(40)}\n`],
      ["extra trailing newline", `${OID_1}\n\n`],
      ["leading whitespace", ` ${OID_1}\n`],
    ]

    for (const [label, stdout] of invalidOutputs) {
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout,
            stderr: "",
          },
        }),
        fileSystem: stubFileSystem,
      })

      await assert.rejects(
        handlers["analysis.resolveSnapshotHead"]({
          course: createMockCourse(),
          repositoryRelativePath: "test-repo",
          asOfCommit: "^HEAD",
        }),
        (error: unknown) =>
          isAppError(error) &&
          error.type === "provider" &&
          error.provider === "git" &&
          error.operation === "rev-parse" &&
          error.retryable === false,
        `explicit ref: ${label}`,
      )

      await assert.rejects(
        handlers["analysis.resolveSnapshotHead"]({
          course: createMockCourse(),
          repositoryRelativePath: "test-repo",
        }),
        (error: unknown) =>
          isAppError(error) &&
          error.type === "provider" &&
          error.provider === "git" &&
          error.operation === "rev-parse" &&
          error.retryable === false,
        `HEAD lookup: ${label}`,
      )
    }
  })

  it("picks the first commit in Git rev-list order whose local day is on or before until", async () => {
    await withTimeZone("UTC", async () => {
      const jan16 = Date.UTC(2026, 0, 16, 12, 0, 0) / 1000
      const jan15 = Date.UTC(2026, 0, 15, 23, 59, 59) / 1000
      const jan14 = Date.UTC(2026, 0, 14, 12, 0, 0) / 1000
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-list --timestamp HEAD --": {
            exitCode: 0,
            stdout: `${jan16} ${OID_3}\n${jan15} ${OID_2}\n${jan14} ${OID_1}\n`,
            stderr: "",
          },
        }),
        fileSystem: stubFileSystem,
      })

      const oid = await handlers["analysis.resolveSnapshotHead"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        until: "2026-01-15",
      })

      assert.equal(oid, OID_2)
    })
  })

  it("orders commits in years after 9999 numerically and accepts 64-char OIDs", async () => {
    await withTimeZone("UTC", async () => {
      const year10000 = Math.floor(Date.UTC(10000, 0, 15, 12, 0, 0) / 1000)
      const year2026 = Math.floor(Date.UTC(2026, 0, 15, 12, 0, 0) / 1000)
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-list --timestamp HEAD --": {
            exitCode: 0,
            stdout: `${year10000} ${OID_2}\n${year2026} ${SHA256_OID}\n`,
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

      assert.equal(oid, SHA256_OID)
    })
  })

  it("falls back to HEAD when no commit lies on or before until", async () => {
    await withTimeZone("UTC", async () => {
      const jan16 = Date.UTC(2026, 0, 16, 12, 0, 0) / 1000
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-list --timestamp HEAD --": {
            exitCode: 0,
            stdout: `${jan16} ${OID_2}\n`,
            stderr: "",
          },
          "rev-parse --verify HEAD^{commit}": {
            exitCode: 0,
            stdout: OID_2,
            stderr: "",
          },
        }),
        fileSystem: stubFileSystem,
      })

      const oid = await handlers["analysis.resolveSnapshotHead"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        until: "2020-01-01",
      })

      assert.equal(oid, OID_2)
    })
  })

  it("fails instead of falling back to HEAD when the until lookup fails", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-list --timestamp HEAD --": {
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

  it("refuses rev-list --timestamp records outside the strict form", async () => {
    const malformedCases: [string, string][] = [
      ["blank line only", "\n"],
      ["double trailing newline", `1700000000 ${OID_1}\n\n`],
      ["tab separator", `1700000000\t${OID_1}\n`],
      ["double space", `1700000000  ${OID_1}\n`],
      ["abbreviated OID", "1700000000 abcdef1\n"],
      ["uppercase hex OID", `1700000000 ${"A".repeat(40)}\n`],
      ["negative timestamp", `-1 ${OID_1}\n`],
      ["non-numeric timestamp", `abc ${OID_1}\n`],
      ["extra trailing text", `1700000000 ${OID_1} extra\n`],
      ["missing timestamp", `${OID_1}\n`],
    ]

    for (const [label, stdout] of malformedCases) {
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-list --timestamp HEAD --": {
            exitCode: 0,
            stdout,
            stderr: "",
          },
        }),
        fileSystem: stubFileSystem,
      })

      await assert.rejects(
        handlers["analysis.resolveSnapshotHead"]({
          course: createMockCourse(),
          repositoryRelativePath: "test-repo",
          until: "2026-01-15",
        }),
        (error: unknown) =>
          isAppError(error) &&
          error.type === "provider" &&
          error.provider === "git" &&
          error.operation === "rev-list" &&
          error.retryable === false,
        label,
      )
    }
  })

  it("rejects an invalid until date before running any Git command", async () => {
    let gitCalled = false
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: {
        cancellation: "cooperative",
        async run() {
          gitCalled = true
          return { exitCode: 0, stdout: "", stderr: "", signal: null }
        },
      },
      fileSystem: stubFileSystem,
    })

    for (const invalidUntil of ["2026-02-30", "not-a-date", ""]) {
      await assert.rejects(
        handlers["analysis.resolveSnapshotHead"]({
          course: createMockCourse(),
          repositoryRelativePath: "test-repo",
          until: invalidUntil,
        }),
        (error: unknown) =>
          isAppError(error) &&
          error.type === "validation" &&
          error.issues.some(
            (issue) => "path" in issue && issue.path === "until",
          ),
        invalidUntil,
      )
    }
    assert.equal(gitCalled, false)
  })
})
