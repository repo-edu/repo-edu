import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import type { AppError } from "@repo-edu/application-contract"
import { isAppError } from "@repo-edu/application-contract"
import { buildPersonDbIdentityKey } from "@repo-edu/domain/analysis"
import type { GitCommandPort } from "@repo-edu/host-runtime-contract"
import { createAnalysisWorkflowHandlers } from "../analysis-workflows/analysis-workflows.js"
import {
  createMockCourse,
  createMockGitCommandPort,
  stubFileSystem,
  TOP_WORK_TREE_CHECK,
} from "./analysis-test-helpers.js"

const SNAPSHOT_COMMIT_OID = "a".repeat(40)
const testRepositoryPath = join(tmpdir(), "repo-edu-analysis-authors-repo")

type AuthorCommitRow = {
  sha: string
  timestamp: number
  name: string
  email: string
}

function encodeAuthorLog(rows: readonly AuthorCommitRow[]): string {
  return rows
    .flatMap((row) => [row.sha, String(row.timestamp), row.name, row.email])
    .join("\0")
}

function createAuthorLogPort(
  rows: readonly AuthorCommitRow[],
  capturedLogArgs?: string[][],
): GitCommandPort {
  return {
    cancellation: "cooperative",
    async run(request) {
      if (request.signal?.aborted) {
        throw Object.assign(new DOMException("Aborted", "AbortError"))
      }
      if (request.args.includes("rev-parse")) {
        return {
          exitCode: 0,
          stdout: request.args.includes("--is-inside-work-tree")
            ? "true\n\n"
            : SNAPSHOT_COMMIT_OID,
          stderr: "",
          signal: null,
        }
      }
      if (request.args.includes("log")) {
        capturedLogArgs?.push([...request.args])
        return {
          exitCode: 0,
          stdout: encodeAuthorLog(rows),
          stderr: "",
          signal: null,
        }
      }
      throw new Error(`Unexpected Git request: ${request.args.join(" ")}`)
    },
  }
}

describe("analysis.readRepositoryAuthors handler", () => {
  it("reads every branch, tag, remote, HEAD and analysed commit without filters and includes merge commit authors", async () => {
    const capturedLogArgs: string[][] = []
    const rows: AuthorCommitRow[] = [
      {
        sha: "1".repeat(40),
        timestamp: 1_700_000_000,
        name: "Alice",
        email: "alice@example.test",
      },
      {
        sha: "2".repeat(40),
        timestamp: 1_700_000_100,
        name: "Merger",
        email: "merger@example.test",
      },
    ]
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createAuthorLogPort(rows, capturedLogArgs),
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.readRepositoryAuthors"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(capturedLogArgs.length, 1)
    const [logArgs] = capturedLogArgs
    assert.ok(logArgs.includes("--no-replace-objects"))
    assert.ok(logArgs.includes("log.showSignature=false"))
    assert.ok(logArgs.includes("log"))
    assert.ok(logArgs.includes("--encoding=UTF-8"))
    assert.ok(logArgs.includes("--branches"))
    assert.ok(logArgs.includes("--tags"))
    assert.ok(logArgs.includes("--remotes"))
    assert.ok(logArgs.includes("HEAD"))
    assert.ok(logArgs.includes(SNAPSHOT_COMMIT_OID))
    assert.ok(
      logArgs.every(
        (arg) =>
          !arg.startsWith("--since") &&
          !arg.startsWith("--until") &&
          arg !== "--numstat" &&
          arg !== "--no-merges",
      ),
    )
    const separatorIndex = logArgs.indexOf("--")
    if (separatorIndex !== -1) {
      assert.equal(separatorIndex, logArgs.length - 1)
    }
    const formatArg = logArgs.find((arg) => arg.startsWith("--pretty=format:"))
    assert.ok(formatArg)
    assert.ok(formatArg.includes("%H"))
    assert.ok(formatArg.includes("%ct"))
    assert.ok(formatArg.includes("%aN"))
    assert.ok(formatArg.includes("%aE"))

    assert.deepEqual(
      result.personDbBaseline.persons.map((person) => person.canonicalName),
      ["Alice", "Merger"],
    )
    assert.ok(
      result.personDbBaseline.identityIndex.has(
        buildPersonDbIdentityKey("Merger", "merger@example.test"),
      ),
    )
    assert.match(result.checksum, /^[0-9a-f]{64}$/)
  })

  it("returns the same author list and checksum regardless of commit order and changes checksum on a renamed author", async () => {
    const baseRows: AuthorCommitRow[] = [
      {
        sha: "1".repeat(40),
        timestamp: 1_700_000_000,
        name: "Alice",
        email: "alice@example.test",
      },
      {
        sha: "3".repeat(40),
        timestamp: 1_700_000_100,
        name: "Carol",
        email: "carol@example.test",
      },
      {
        sha: "2".repeat(40),
        timestamp: 1_700_000_100,
        name: "Bob",
        email: "bob@example.test",
      },
    ]
    const scrambledRows: AuthorCommitRow[] = [
      baseRows[1],
      baseRows[2],
      baseRows[0],
    ]
    const renamedRows: AuthorCommitRow[] = baseRows.map((row) =>
      row.sha === "2".repeat(40) ? { ...row, name: "Robert" } : row,
    )

    const runWith = (rows: readonly AuthorCommitRow[]) =>
      createAnalysisWorkflowHandlers({
        gitCommand: createAuthorLogPort(rows),
        fileSystem: stubFileSystem,
      })["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: testRepositoryPath,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      })

    const first = await runWith(baseRows)
    const second = await runWith(scrambledRows)
    const renamed = await runWith(renamedRows)

    assert.deepEqual(first, second)
    assert.deepEqual(
      first.personDbBaseline.persons.map((person) => [
        person.id,
        person.canonicalName,
      ]),
      [
        ["p_0000", "Alice"],
        ["p_0001", "Bob"],
        ["p_0002", "Carol"],
      ],
    )
    assert.notEqual(renamed.checksum, first.checksum)
  })

  it("keeps every person's ID when the first author adds a later commit under the same or a new address", async () => {
    const baseRows: AuthorCommitRow[] = [
      {
        sha: "1".repeat(40),
        timestamp: 1_700_000_000,
        name: "Alice",
        email: "alice@example.test",
      },
      {
        sha: "2".repeat(40),
        timestamp: 1_700_000_100,
        name: "Bob",
        email: "bob@example.test",
      },
      {
        sha: "3".repeat(40),
        timestamp: 1_700_000_200,
        name: "Carol",
        email: "carol@example.test",
      },
    ]

    const runWith = (rows: readonly AuthorCommitRow[]) =>
      createAnalysisWorkflowHandlers({
        gitCommand: createAuthorLogPort(rows),
        fileSystem: stubFileSystem,
      })["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: testRepositoryPath,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      })

    const base = await runWith(baseRows)
    const withSameAddress = await runWith([
      ...baseRows,
      {
        sha: "4".repeat(40),
        timestamp: 1_700_000_300,
        name: "Alice",
        email: "alice@example.test",
      },
    ])
    const withNewAddress = await runWith([
      ...baseRows,
      {
        sha: "5".repeat(40),
        timestamp: 1_700_000_300,
        name: "Alice",
        email: "alice.other@example.test",
      },
    ])

    const idsByName = (result: Awaited<ReturnType<typeof runWith>>) =>
      result.personDbBaseline.persons.map((person) => [
        person.id,
        person.canonicalName,
      ])

    assert.deepEqual(idsByName(base), [
      ["p_0000", "Alice"],
      ["p_0001", "Bob"],
      ["p_0002", "Carol"],
    ])
    assert.deepEqual(idsByName(withSameAddress), idsByName(base))
    assert.deepEqual(idsByName(withNewAddress), idsByName(base))
    assert.equal(withSameAddress.personDbBaseline.persons[0].commitCount, 2)
    assert.equal(withNewAddress.personDbBaseline.persons[0].commitCount, 2)
    assert.equal(withNewAddress.personDbBaseline.persons[0].aliases.length, 1)
    assert.equal(
      withNewAddress.personDbBaseline.identityIndex.get(
        buildPersonDbIdentityKey("Alice", "alice.other@example.test"),
      ),
      "p_0000",
    )
  })

  it("rejects non-canonical snapshot OIDs, non-git folders and cancelled signals", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
      }),
      fileSystem: stubFileSystem,
    })

    await assert.rejects(
      handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: testRepositoryPath,
        snapshotCommitOid: "HEAD",
      }),
      (error: unknown) =>
        isAppError(error) && (error as AppError).type === "validation",
    )

    const nonGitHandlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        "rev-parse --is-inside-work-tree --show-prefix": {
          exitCode: 128,
          stdout: "",
          stderr: "not a git repository",
        },
      }),
      fileSystem: stubFileSystem,
    })
    await assert.rejects(
      nonGitHandlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: testRepositoryPath,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      }),
      (error: unknown) =>
        isAppError(error) && (error as AppError).type === "provider",
    )

    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      handlers["analysis.readRepositoryAuthors"](
        {
          repositoryAbsolutePath: testRepositoryPath,
          snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        },
        { signal: controller.signal },
      ),
      (error: unknown) =>
        isAppError(error) && (error as AppError).type === "cancelled",
    )
  })

  it("refuses malformed author-list records", async () => {
    const validSha = "1".repeat(40)
    const malformedOutputs: [string, string][] = [
      ["incomplete group of four fields", `${validSha}\x001700000000\0Alice`],
      [
        "extra trailing NUL",
        `${validSha}\x001700000000\0Alice\0alice@example.test\0`,
      ],
      [
        "abbreviated commit OID",
        "abc1234\x001700000000\0Alice\0alice@example.test",
      ],
      [
        "signature text prepended to OID",
        `gpg: Signature made\n${validSha}\x001700000000\0Alice\0alice@example.test`,
      ],
      [
        "non-numeric timestamp",
        `${validSha}\0not-a-ts\0Alice\0alice@example.test`,
      ],
      ["negative timestamp", `${validSha}\0-10\0Alice\0alice@example.test`],
      ["whitespace-only output", "   "],
    ]

    for (const [label, stdout] of malformedOutputs) {
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
          },
          log: { exitCode: 0, stdout, stderr: "" },
        }),
        fileSystem: stubFileSystem,
      })

      await assert.rejects(
        handlers["analysis.readRepositoryAuthors"]({
          repositoryAbsolutePath: testRepositoryPath,
          snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        }),
        (error: unknown) =>
          isAppError(error) &&
          error.type === "provider" &&
          error.provider === "git" &&
          error.operation === "log" &&
          error.retryable === false,
        label,
      )
    }
  })
})
