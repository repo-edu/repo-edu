import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import type {
  AnalysisProgress,
  AnalysisRunInput,
  AppError,
} from "@repo-edu/application-contract"
import { isAppError } from "@repo-edu/application-contract"
import type {
  GitAuthorIdentity,
  PersonDbSnapshot,
} from "@repo-edu/domain/analysis"
import {
  buildPersonDbIdentityKey,
  createPersonDbFromLog,
} from "@repo-edu/domain/analysis"
import type { GitCommandPort } from "@repo-edu/host-runtime-contract"
import { createAnalysisWorkflowHandlers } from "../analysis-workflows/analysis-workflows.js"
import { COMMIT_DELIMITER } from "../analysis-workflows/log-parser.js"
import {
  assertValidationError,
  createMockCourse,
  createMockGitCommandPort,
  emptyPersonDb,
  encodeMockStdout,
  stubFileSystem,
  TOP_WORK_TREE_CHECK,
} from "./analysis-test-helpers.js"

const SNAPSHOT_COMMIT_OID = "a".repeat(40)
const BLOB_OID = "b".repeat(40)
const absoluteRepositoryPath = join(
  tmpdir(),
  "repo-edu-analysis-absolute-repository",
)
const testRepositoryPath = join(tmpdir(), "repo-edu-analysis-test-repository")

function fullOid(hexChar: string, suffix = ""): string {
  return `${hexChar.repeat(40 - suffix.length)}${suffix}`
}

function personDbFor(
  ...identities: readonly GitAuthorIdentity[]
): PersonDbSnapshot {
  const counts = new Map<string, number>()
  const unique: GitAuthorIdentity[] = []
  for (const identity of identities) {
    const key = buildPersonDbIdentityKey(identity.name, identity.email)
    if (!counts.has(key)) unique.push(identity)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return createPersonDbFromLog(unique, counts)
}

const alicePersonDb = personDbFor({
  name: "Alice",
  email: "alice@example.com",
})

function snapshotTree(files: Record<string, number>): string {
  return Object.entries(files)
    .map(([path, size]) => `100644 blob ${BLOB_OID} ${size}\t${path}\0`)
    .join("")
}

describe("analysis.run handler", () => {
  it("rejects malformed patterns before any Git operation", async () => {
    let gitCalled = false
    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run() {
        gitCalled = true
        return { exitCode: 0, stdout: "", stderr: "", signal: null }
      },
    }
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    await assert.rejects(
      handlers["analysis.run"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        config: { includeFiles: ["[z-a]"] },
        personDbBaseline: emptyPersonDb(),
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      }),
      (error: unknown) => {
        assert.ok(isAppError(error))
        assert.equal(error.type, "validation")
        const issue = error.issues[0]
        assert.ok(issue && "path" in issue)
        assert.equal(issue.path, "includeFiles.0")
        return true
      },
    )
    assert.equal(gitCalled, false)
  })

  it("validates config and rejects invalid input", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    const input: AnalysisRunInput = {
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {
        since: "invalid-date",
      },
      personDbBaseline: emptyPersonDb(),
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    }

    try {
      await handlers["analysis.run"](input)
      assert.fail("Should have thrown validation error")
    } catch (error) {
      assert.ok(isAppError(error))
      assert.equal((error as AppError).type, "validation")
    }
  })

  it("rejects missing repositoryCloneTargetDirectory", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    const input: AnalysisRunInput = {
      course: createMockCourse({
        repositoryCloneTargetDirectory: undefined,
      }),
      repositoryRelativePath: "test-repo",
      config: {},
      personDbBaseline: emptyPersonDb(),
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    }

    try {
      await handlers["analysis.run"](input)
      assert.fail("Should have thrown")
    } catch (error) {
      assert.ok(isAppError(error))
      assert.equal((error as AppError).type, "validation")
    }
  })

  it("returns empty result for repos with no matching files", async () => {
    const gitCommand = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      "ls-tree": { exitCode: 0, stdout: "", stderr: "" },
      log: { exitCode: 0, stdout: "", stderr: "" },
    })

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.run"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {},
      personDbBaseline: emptyPersonDb(),
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.authorStats.length, 0)
    assert.equal(result.fileStats.length, 0)
    assert.equal(result.authorDailyActivity.length, 0)
    assert.equal("resolvedAsOfOid" in result, false)
  })

  it("accepts a successful empty file history", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": {
          exitCode: 0,
          stdout: snapshotTree({ "main.ts": 10 }),
          stderr: "",
        },
        "--follow": { exitCode: 0, stdout: "", stderr: "" },
        log: { exitCode: 0, stdout: "", stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })
    const result = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: {},
      personDbBaseline: emptyPersonDb(),
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })
    assert.deepEqual(result.fileStats, [])
  })

  it("keeps both files when one commit adds one line to each", async () => {
    const log = (...paths: string[]) => ({
      exitCode: 0,
      stdout: [
        COMMIT_DELIMITER,
        fullOid("1"),
        "1700000000",
        "Alice",
        "alice@example.com",
        "Add two files",
        ...paths.map(
          (path, index) => `${index === 0 ? "\n" : ""}1\t0\t${path}`,
        ),
        "",
      ].join("\0"),
      stderr: "",
    })
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": {
          exitCode: 0,
          stdout: snapshotTree({ "a.ts": 10, "b.ts": 10 }),
          stderr: "",
        },
        "a.ts": log("a.ts"),
        "b.ts": log("b.ts"),
        log: log("a.ts", "b.ts"),
      }),
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: {},
      personDbBaseline: alicePersonDb,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.deepEqual(
      result.fileStats.map((file) => file.path),
      ["a.ts", "b.ts"],
    )
    const [alice] = result.authorStats
    assert.equal(alice.commits, 1)
    assert.equal(alice.insertions, 2)
    for (const file of result.fileStats) {
      assert.equal(file.commits, 1)
      assert.equal(file.authorBreakdown.get(alice.personId)?.insertions, 1)
    }
  })

  it("keeps an accented path in statistics and blame with no include patterns", async () => {
    const path = "src/café.ts"
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: {
        cancellation: "cooperative",
        async run({ args, stdoutEncoding }) {
          const ok = { exitCode: 0, stderr: "", signal: null }
          if (args.includes("rev-parse")) {
            return {
              ...ok,
              stdout: args.includes("--is-inside-work-tree")
                ? "true\n\n"
                : SNAPSHOT_COMMIT_OID,
            }
          }
          if (args.includes("ls-tree")) {
            const stdout = args.includes("-z")
              ? snapshotTree({ [path]: 10 })
              : `100644 blob ${BLOB_OID} 10\t"src/caf\\303\\251.ts"\n`
            return { ...ok, stdout: encodeMockStdout(stdout, stdoutEncoding) }
          }
          if (args.includes("log")) {
            const stdout = [
              COMMIT_DELIMITER,
              SNAPSHOT_COMMIT_OID,
              "1700000000",
              "Alice",
              "alice@example.com",
              "Add file",
              `\n1\t0\t${path}`,
              "",
            ].join("\0")
            return { ...ok, stdout: encodeMockStdout(stdout, stdoutEncoding) }
          }
          if (args.includes("blame") && args.at(-1) === path) {
            return {
              ...ok,
              stdout: [
                `${SNAPSHOT_COMMIT_OID} 1 1 1`,
                "author Alice",
                "author-mail <alice@example.com>",
                "author-time 1700000000",
                `filename ${path}`,
                "\tconst x = 1",
              ].join("\n"),
            }
          }
          throw new Error(`Unexpected Git request: ${args.join(" ")}`)
        },
      },
      fileSystem: stubFileSystem,
    })
    const input = {
      repositoryAbsolutePath: testRepositoryPath,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      personDbBaseline: alicePersonDb,
      config: { subfolder: "src", extensions: ["ts"], includeFiles: [] },
    }
    const analysis = await handlers["analysis.run"](input)
    const files = analysis.fileStats.map((file) => file.path)
    assert.deepEqual(files, ["café.ts"])
    assert.equal(analysis.authorStats[0].commits, 1)

    const blame = await handlers["analysis.blame"]({
      ...input,
      files,
      personDbBaseline: analysis.personDbBaseline,
    })
    assert.equal(blame.fileBlames[0].path, "café.ts")
    assert.equal(blame.authorSummaries[0].canonicalName, "Alice")
    assert.equal(blame.authorSummaries[0].lines, 1)
  })

  it("excludes full IDs and prefixes from file, author and daily totals", async () => {
    const excludedById = "b".repeat(40)
    const excludedByPrefix = "c".repeat(40)
    const log = (length: number) => ({
      exitCode: 0,
      stdout: [SNAPSHOT_COMMIT_OID, excludedById, excludedByPrefix]
        .map((id) =>
          [
            COMMIT_DELIMITER,
            id.slice(0, length),
            "1700000000",
            "Alice",
            "alice@example.com",
            "Edit file",
            "\n1\t0\tmain.ts",
            "",
          ].join("\0"),
        )
        .join("\0"),
      stderr: "",
    })
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": {
          exitCode: 0,
          stdout: snapshotTree({ "main.ts": 10 }),
          stderr: "",
        },
        "%H": log(40),
        "%h": log(7),
      }),
      fileSystem: stubFileSystem,
    })
    const result = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      personDbBaseline: alicePersonDb,
      config: {
        excludeRevisions: [excludedById, excludedByPrefix.slice(0, 7)],
      },
    })

    const kept = new Set([SNAPSHOT_COMMIT_OID])
    assert.deepEqual(result.fileStats[0].commitShas, kept)
    assert.deepEqual(result.authorStats[0].commitShas, kept)
    assert.equal(result.authorDailyActivity[0].commits, 1)
  })

  it("counts only Git changes for a literal path that looks like a rename", async () => {
    const path = "src/x => y.ts"
    const stdout = [
      COMMIT_DELIMITER,
      SNAPSHOT_COMMIT_OID,
      "1700000000",
      "Alice",
      "alice@example.com",
      `Summary\n\n8\t2\t${path}\n`,
      `\n1\t0\t${path}`,
      "",
    ].join("\0")
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": {
          exitCode: 0,
          stdout: snapshotTree({ [path]: 10 }),
          stderr: "",
        },
        log: { exitCode: 0, stdout, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: { subfolder: "src" },
      personDbBaseline: alicePersonDb,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.fileStats[0].path, "x => y.ts")
    for (const stats of [
      result.fileStats[0],
      result.authorStats[0],
      result.authorDailyActivity[0],
    ]) {
      assert.equal(stats.insertions, 1)
      assert.equal(stats.deletions, 0)
    }
  })

  it("counts earlier names under the current file only when the recorded paths match", async () => {
    const renameSha = fullOid("c", "3333")
    const bobEditSha = fullOid("b", "2222")
    const bobStartSha = fullOid("b", "1111")
    const templateSha = fullOid("a", "1111")
    const stdout = [
      COMMIT_DELIMITER,
      renameSha,
      "1700000200",
      "Alice",
      "alice@example.com",
      "Rename file",
      "\n0\t0\t",
      "src/old.ts",
      "src/new.ts",
      "",
      COMMIT_DELIMITER,
      bobEditSha,
      "1700000100",
      "Bob",
      "bob@example.com",
      "Edit file",
      "\n8\t2\tsrc/old.ts",
      "",
      COMMIT_DELIMITER,
      bobStartSha,
      "1700000050",
      "Bob",
      "bob@example.com",
      "Start editing",
      "\n7\t1\tsrc/old.ts",
      "",
      COMMIT_DELIMITER,
      templateSha,
      "1700000000",
      "Bob",
      "bob@example.com",
      "Import template",
      "\n50\t0\tsrc/old.ts",
      "",
    ].join("\0")
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": {
          exitCode: 0,
          stdout: snapshotTree({ "src/new.ts": 100 }),
          stderr: "",
        },
        log: { exitCode: 0, stdout, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })
    const personDbBaseline = personDbFor(
      { name: "Bob", email: "bob@example.com" },
      { name: "Alice", email: "alice@example.com" },
    )
    const run = (excludeFiles: string[]) =>
      handlers["analysis.run"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {
          subfolder: "src",
          excludeFiles,
          excludeRevisions: [templateSha.slice(0, 7)],
        },
        personDbBaseline,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      })

    const included = await run([])
    assert.equal(included.fileStats.length, 1)
    const [file] = included.fileStats
    assert.equal(file.path, "new.ts")
    assert.equal(file.commits, 3)
    assert.equal(file.insertions, 15)
    assert.equal(file.deletions, 3)
    assert.equal(file.authorBreakdown.size, 2)
    const bob = included.authorStats.find((a) => a.canonicalName === "Bob")
    assert.ok(bob)
    assert.deepEqual(
      file.authorBreakdown.get(bob.personId)?.commitShas,
      new Set([bobStartSha, bobEditSha]),
    )

    const excluded = await run(["old.ts"])
    assert.deepEqual(
      excluded.authorStats.map((a) => a.canonicalName),
      ["Alice"],
    )
    const [rename] = excluded.fileStats
    assert.equal(rename.path, "new.ts")
    assert.equal(rename.commits, 1)
    assert.equal(rename.insertions, 0)
    assert.equal(rename.deletions, 0)
  })

  it("names the failed file and waits for active reads without starting more", async () => {
    const git = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      "ls-tree": {
        exitCode: 0,
        stdout: snapshotTree({ "a.ts": 10, "b.ts": 10, "c.ts": 10 }),
        stderr: "",
      },
      "a.ts": { exitCode: 1, stdout: "", stderr: "read error" },
      "b.ts": { exitCode: 0, stdout: "", stderr: "" },
      log: { exitCode: 0, stdout: "", stderr: "" },
    })
    const started: string[] = []
    const second = Promise.withResolvers<void>()
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: {
        cancellation: "cooperative",
        async run(request) {
          if (request.args.includes("--follow")) {
            const path = request.args.at(-1)
            assert.ok(path)
            started.push(path)
            if (path === "b.ts") await second.promise
          }
          return git.run(request)
        },
      },
      fileSystem: stubFileSystem,
    })
    let ended = false
    const phases: string[] = []
    const run = handlers["analysis.run"](
      {
        repositoryAbsolutePath: testRepositoryPath,
        config: { maxConcurrency: 2 },
        personDbBaseline: emptyPersonDb(),
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      },
      { onProgress: (progress) => phases.push(progress.phase) },
    ).finally(() => {
      ended = true
    })
    const failure = assert.rejects(run, {
      type: "provider",
      provider: "git",
      operation: "log",
      retryable: false,
      message: /a\.ts.*read error/,
    })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(started, ["a.ts", "b.ts"])
    assert.equal(ended, false)
    second.resolve()
    await failure
    assert.deepEqual(started, ["a.ts", "b.ts"])
    assert.equal(phases.includes("done"), false)
  })

  it("uses subfolder-scoped blob sizes for displayed file stats", async () => {
    const gitCommand = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      "ls-tree": {
        exitCode: 0,
        stdout: snapshotTree({ "a/z.ts": 10, "z.ts": 999 }),
        stderr: "",
      },
      log: {
        exitCode: 0,
        stdout: [
          `${COMMIT_DELIMITER}`,
          `\0${SNAPSHOT_COMMIT_OID}\x001700000000\0Alice\0alice@example.com\0init`,
          "\0\n4\t0\ta/z.ts\0",
        ].join(""),
        stderr: "",
      },
    })

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.run"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: { subfolder: "a", includeFiles: ["*.ts"] },
      personDbBaseline: alicePersonDb,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.fileStats.length, 1)
    assert.equal(result.fileStats[0].path, "z.ts")
    assert.equal(result.fileStats[0].bytes, 10)
  })

  it("accepts absolute repository paths without course source data", async () => {
    const folders: string[] = []
    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run(request) {
        assert.equal(request.args[0], "-C")
        folders.push(request.args[1] ?? "")
        const args = request.args.join(" ")
        if (args.includes("rev-parse --is-inside-work-tree --show-prefix")) {
          return { exitCode: 0, stdout: "true\n\n", stderr: "", signal: null }
        }
        if (args.includes("rev-parse --verify")) {
          return {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
            signal: null,
          }
        }
        if (args.includes("ls-tree")) {
          return { exitCode: 0, stdout: "", stderr: "", signal: null }
        }
        if (args.includes("log")) {
          return { exitCode: 0, stdout: "", stderr: "", signal: null }
        }
        throw new Error(`Unexpected Git request: ${args}`)
      },
    }
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.run"]({
      repositoryAbsolutePath: absoluteRepositoryPath,
      config: {},
      personDbBaseline: emptyPersonDb(),
      analysisSource: { kind: "folder" },
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.authorStats.length, 0)
    assert.ok(folders.length > 0)
    assert.ok(folders.every((folder) => folder === absoluteRepositoryPath))
  })

  it("emits progress events through all phases", async () => {
    const gitCommand = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      "ls-tree": {
        exitCode: 0,
        stdout: snapshotTree({ "src/main.ts": 100 }),
        stderr: "",
      },
      log: {
        exitCode: 0,
        stdout: [
          `${COMMIT_DELIMITER}`,
          `\0${SNAPSHOT_COMMIT_OID}\x001700000000\0Alice\0alice@example.com\0init`,
          "\0\n10\t0\tsrc/main.ts\0",
        ].join(""),
        stderr: "",
      },
    })

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })
    const phases: string[] = []

    await handlers["analysis.run"](
      {
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        config: {},
        personDbBaseline: alicePersonDb,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      },
      {
        onProgress(event: AnalysisProgress) {
          phases.push(event.phase)
        },
      },
    )

    assert.ok(phases.includes("init"))
    assert.ok(phases.includes("log"))
    assert.ok(phases.includes("done"))
  })

  it("returns stable author recency independent of wall-clock time", async () => {
    const gitCommand = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      "ls-tree": {
        exitCode: 0,
        stdout: snapshotTree({ "src/main.ts": 100 }),
        stderr: "",
      },
      log: {
        exitCode: 0,
        stdout: [
          `${COMMIT_DELIMITER}`,
          `\0${SNAPSHOT_COMMIT_OID}\x001700000000\0Alice\0alice@example.com\0init`,
          "\0\n10\t0\tsrc/main.ts\0",
        ].join(""),
        stderr: "",
      },
    })

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })
    const originalNow = Date.now

    try {
      Date.now = () => 1_800_000_000_000
      const first = await handlers["analysis.run"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        config: {},
        personDbBaseline: alicePersonDb,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      })

      Date.now = () => 1_900_000_000_000
      const second = await handlers["analysis.run"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        config: {},
        personDbBaseline: alicePersonDb,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      })

      assert.equal(
        first.authorStats[0].weightedActivityTimestamp,
        second.authorStats[0].weightedActivityTimestamp,
      )
      assert.equal(first.authorStats[0].weightedActivityTimestamp, 1700000000)
    } finally {
      Date.now = originalNow
    }
  })

  it("uses commit time as recency for deletion-only authors", async () => {
    const gitCommand = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      "ls-tree": {
        exitCode: 0,
        stdout: snapshotTree({ "src/main.ts": 100 }),
        stderr: "",
      },
      log: {
        exitCode: 0,
        stdout: [
          `${COMMIT_DELIMITER}`,
          `\0${SNAPSHOT_COMMIT_OID}\x001700000123\0Alice\0alice@example.com\0delete`,
          "\0\n0\t7\tsrc/main.ts\0",
        ].join(""),
        stderr: "",
      },
    })

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.run"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {},
      personDbBaseline: alicePersonDb,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.authorStats[0].insertions, 0)
    assert.equal(result.authorStats[0].deletions, 7)
    assert.equal(result.authorStats[0].weightedActivityTimestamp, 1700000123)
  })

  it("respects AbortSignal for cooperative cancellation", async () => {
    const controller = new AbortController()
    controller.abort()

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    try {
      await handlers["analysis.run"](
        {
          course: createMockCourse(),
          repositoryRelativePath: "test-repo",
          config: {},
          personDbBaseline: emptyPersonDb(),
          snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        },
        { signal: controller.signal },
      )
      assert.fail("Should have thrown cancelled error")
    } catch (error) {
      assert.ok(isAppError(error))
      assert.equal((error as AppError).type, "cancelled")
    }
  })

  it("runs roster bridge when rosterContext is provided", async () => {
    const gitCommand = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      "ls-tree": {
        exitCode: 0,
        stdout: snapshotTree({ "src/main.ts": 100 }),
        stderr: "",
      },
      log: {
        exitCode: 0,
        stdout: [
          `${COMMIT_DELIMITER}`,
          `\0${SNAPSHOT_COMMIT_OID}\x001700000000\0Alice\0alice@example.com\0init`,
          "\0\n10\t0\tsrc/main.ts\0",
        ].join(""),
        stderr: "",
      },
    })

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.run"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {},
      personDbBaseline: alicePersonDb,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      analysisSource: {
        kind: "course",
        rosterContext: {
          members: [
            {
              id: "m1",
              name: "Alice",
              email: "alice@example.com",
              studentNumber: null,
              gitUsername: null,
              gitUsernameStatus: "unknown",
              status: "active",
              lmsStatus: null,
              lmsUserId: null,
              enrollmentType: "student",
              enrollmentDisplay: null,
              department: null,
              institution: null,
              source: "import",
            },
          ],
        },
      },
    })

    assert.ok(result.rosterMatches !== undefined)
    assert.ok(result.rosterMatches.matches.length > 0)
  })

  it("rejects repositoryRelativePath path traversal", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    try {
      await handlers["analysis.run"]({
        course: createMockCourse(),
        repositoryRelativePath: "../outside",
        config: {},
        personDbBaseline: emptyPersonDb(),
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      })
      assert.fail("Should have thrown validation error")
    } catch (error) {
      assert.ok(isAppError(error))
      assert.equal((error as AppError).type, "validation")
    }
  })

  it("rejects relative repository paths without course source data", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    await assertValidationError(() =>
      handlers["analysis.run"]({
        repositoryRelativePath: "test-repo",
        config: {},
        personDbBaseline: emptyPersonDb(),
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      } as unknown as AnalysisRunInput),
    )
  })

  it("rejects inputs that set both repository path variants", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    await assertValidationError(() =>
      handlers["analysis.run"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: emptyPersonDb(),
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      } as unknown as AnalysisRunInput),
    )
  })

  it("rejects legacy top-level roster context", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    await assertValidationError(() =>
      handlers["analysis.run"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: emptyPersonDb(),
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        rosterContext: { members: [] },
      } as unknown as AnalysisRunInput),
    )
  })

  it("rejects folder analysis source with roster context", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    await assertValidationError(() =>
      handlers["analysis.run"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: emptyPersonDb(),
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        analysisSource: {
          kind: "folder",
          rosterContext: { members: [] },
        },
      } as unknown as AnalysisRunInput),
    )
  })

  it("counts spelling variants together and keeps the first spelling of the leading identity", async () => {
    const names = [
      "Ada Smith",
      "Ada Smith",
      "Ada Smith",
      "ADA   SMITH",
      "A. Smith",
      "A. Smith",
    ]
    const authorLogStdout = names
      .flatMap((name, index) => [
        fullOid("0", String(index)),
        "1700000000",
        name,
        "ada@example.test",
      ])
      .join("\0")
    const stdout = names
      .map((name, index) =>
        [
          COMMIT_DELIMITER,
          fullOid("0", String(index)),
          "1700000000",
          name,
          "ada@example.test",
          "edit",
          "\n1\t0\tmain.ts",
          "",
        ].join("\0"),
      )
      .join("\0")
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": {
          exitCode: 0,
          stdout: snapshotTree({ "main.ts": 100 }),
          stderr: "",
        },
        "--branches": { exitCode: 0, stdout: authorLogStdout, stderr: "" },
        log: { exitCode: 0, stdout, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })

    const { personDbBaseline } = await handlers[
      "analysis.readRepositoryAuthors"
    ]({
      repositoryAbsolutePath: testRepositoryPath,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })
    const result = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: {},
      personDbBaseline,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.authorStats.length, 1)
    const [author] = result.authorStats
    assert.equal(author.canonicalName, "Ada Smith")
    assert.equal(author.commits, 6)
    assert.equal(result.personDbBaseline.persons[0].commitCount, 6)
    assert.equal(
      result.fileStats[0].authorBreakdown.get(author.personId)?.commits,
      6,
    )
    assert.equal(result.authorDailyActivity[0].commits, 6)
  })

  it("assigns person ids and applies author exclusions to file stats", async () => {
    const gitCommand = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      "ls-tree": {
        exitCode: 0,
        stdout: snapshotTree({ "src/main.ts": 100 }),
        stderr: "",
      },
      log: {
        exitCode: 0,
        stdout: [
          `${COMMIT_DELIMITER}`,
          `\0${fullOid("1")}\x001700000000\0Alice\0alice@school.example.com\0first`,
          "\0\n5\t0\tsrc/main.ts\0\0",
          `${COMMIT_DELIMITER}`,
          `\0${fullOid("2")}\x001700000100\0Alice\0alice@work.example.com\0second`,
          "\0\n4\t0\tsrc/main.ts\0\0",
          `${COMMIT_DELIMITER}`,
          `\0${fullOid("3")}\x001700000200\0Bob\0bob@example.com\0third`,
          "\0\n3\t0\tsrc/main.ts\0",
        ].join(""),
        stderr: "",
      },
    })

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })
    const result = await handlers["analysis.run"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: { excludeAuthors: ["alice"] },
      personDbBaseline: personDbFor(
        { name: "Alice", email: "alice@school.example.com" },
        { name: "Alice", email: "alice@work.example.com" },
        { name: "Bob", email: "bob@example.com" },
      ),
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.authorStats.length, 1)
    assert.equal(result.authorStats[0].canonicalName, "Bob")
    assert.ok(result.authorStats[0].personId.length > 0)

    assert.equal(result.fileStats.length, 1)
    assert.equal(result.fileStats[0].insertions, 3)
    assert.equal(result.fileStats[0].commits, 1)
    assert.equal(result.fileStats[0].lastModified, 1700000200)
    assert.equal(result.authorDailyActivity.length, 1)
    assert.equal(
      result.authorDailyActivity[0].personId,
      result.authorStats[0].personId,
    )
    assert.equal(result.authorDailyActivity[0].insertions, 3)
  })

  it("counts a wildcard filename literally while including smaller files in author stats", async () => {
    // Regression: when nFiles caps the per-file scan, author/commit/insertion
    // totals must still reflect the full repo. Here the snapshot has a large
    // and a small file; nFiles=1 keeps only the large one for per-file work,
    // but every commit must still feed authorStats and authorDailyActivity.
    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run(request) {
        const args = request.args.join(" ")
        if (args.includes("rev-parse --is-inside-work-tree --show-prefix")) {
          return { exitCode: 0, stdout: "true\n\n", stderr: "", signal: null }
        }
        if (args.includes("rev-parse --verify")) {
          return {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
            signal: null,
          }
        }
        if (args.includes("ls-tree")) {
          return {
            exitCode: 0,
            stdout: encodeMockStdout(
              snapshotTree({ "lab?.ts": 500, "lab1.ts": 100 }),
              request.stdoutEncoding,
            ),
            stderr: "",
            signal: null,
          }
        }
        if (
          args.includes("--literal-pathspecs") &&
          args.includes("log") &&
          args.endsWith("-- lab?.ts")
        ) {
          return {
            exitCode: 0,
            stdout: encodeMockStdout(
              [
                `${COMMIT_DELIMITER}`,
                `\0${fullOid("d")}\x001700000200\0Mira\0mira@example.com\0big`,
                "\0\n20\t0\tlab?.ts\0",
              ].join(""),
              request.stdoutEncoding,
            ),
            stderr: "",
            signal: null,
          }
        }
        if (args.includes("log")) {
          // Both the full log and a wildcard search for lab?.ts include lab1.ts.
          return {
            exitCode: 0,
            stdout: encodeMockStdout(
              [
                `${COMMIT_DELIMITER}`,
                `\0${fullOid("d")}\x001700000200\0Mira\0mira@example.com\0big`,
                "\0\n20\t0\tlab?.ts\0\0",
                `${COMMIT_DELIMITER}`,
                `\0${fullOid("e")}\x001700000100\0Theo\0theo@example.com\0small`,
                "\0\n7\t0\tlab1.ts\0",
              ].join(""),
              request.stdoutEncoding,
            ),
            stderr: "",
            signal: null,
          }
        }
        throw new Error(`Unexpected Git request: ${args}`)
      },
    }

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.run"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: { nFiles: 1 },
      personDbBaseline: personDbFor(
        { name: "Theo", email: "theo@example.com" },
        { name: "Mira", email: "mira@example.com" },
      ),
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    // fileStats is per-file scoped: only the top-1 file is present.
    assert.equal(result.fileStats.length, 1)
    assert.equal(result.fileStats[0].path, "lab?.ts")
    assert.equal(result.fileStats[0].commits, 1)
    assert.equal(result.fileStats[0].insertions, 20)

    // authorStats must include both authors despite the nFiles=1 cap.
    const names = result.authorStats.map((s) => s.canonicalName).sort()
    assert.deepEqual(names, ["Mira", "Theo"])
    const theo = result.authorStats.find((s) => s.canonicalName === "Theo")
    assert.ok(theo)
    assert.equal(theo.commits, 1)
    assert.equal(theo.insertions, 7)

    // authorDailyActivity must include Theo's commit too.
    const theoActivity = result.authorDailyActivity.filter(
      (row) => row.personId === theo.personId,
    )
    assert.equal(theoActivity.length, 1)
    assert.equal(theoActivity[0].insertions, 7)
  })

  it("keeps Alice and Bob as one person under date, exclusion and file filters that hide linking Student commits", async () => {
    const commits = [
      {
        sha: "1".repeat(40),
        timestamp: 1_768_046_400, // 2026-01-10
        name: "Alice",
        email: "alice@example.test",
        file: "src/main.ts",
        insertions: 5,
      },
      {
        sha: "2".repeat(40),
        timestamp: 1_768_132_800, // 2026-01-11
        name: "Bob",
        email: "bob@example.test",
        file: "src/main.ts",
        insertions: 4,
      },
      {
        sha: "3".repeat(40),
        timestamp: 1_768_910_400, // 2026-01-20
        name: "Student",
        email: "alice@example.test",
        file: "notes/draft.md",
        insertions: 3,
      },
      {
        sha: "4".repeat(40),
        timestamp: 1_768_996_800, // 2026-01-21
        name: "Student",
        email: "bob@example.test",
        file: "notes/draft.md",
        insertions: 2,
      },
    ]

    const encodeNumstatLog = (rows: typeof commits) =>
      rows
        .map((row) =>
          [
            COMMIT_DELIMITER,
            row.sha,
            String(row.timestamp),
            row.name,
            row.email,
            `Edit ${row.file}`,
            `\n${row.insertions}\t0\t${row.file}`,
            "",
          ].join("\0"),
        )
        .join("\0")

    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run({ args, stdoutEncoding }) {
        const ok = { exitCode: 0, stderr: "", signal: null }
        if (args.includes("rev-parse")) {
          return {
            ...ok,
            stdout: args.includes("--is-inside-work-tree")
              ? "true\n\n"
              : SNAPSHOT_COMMIT_OID,
          }
        }
        if (args.includes("ls-tree")) {
          return {
            ...ok,
            stdout: encodeMockStdout(
              snapshotTree({ "src/main.ts": 100, "notes/draft.md": 50 }),
              stdoutEncoding,
            ),
          }
        }
        if (args.includes("--branches")) {
          return {
            ...ok,
            stdout: commits
              .flatMap((row) => [
                row.sha,
                String(row.timestamp),
                row.name,
                row.email,
              ])
              .join("\0"),
          }
        }
        if (args.includes("log")) {
          const untilArg = args.find((arg) => arg.startsWith("--until="))
          let matching = commits
          if (untilArg === "--until=2026-01-15 23:59:59") {
            matching = matching.filter((row) => row.timestamp <= 1_768_521_599)
          }
          if (args.includes("--follow")) {
            const path = args.at(-1)
            matching = matching.filter((row) => row.file === path)
          }
          return {
            ...ok,
            stdout: encodeMockStdout(
              encodeNumstatLog(matching),
              stdoutEncoding,
            ),
          }
        }
        throw new Error(`Unexpected Git request: ${args.join(" ")}`)
      },
    }

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const { personDbBaseline } = await handlers[
      "analysis.readRepositoryAuthors"
    ]({
      repositoryAbsolutePath: testRepositoryPath,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    const unfiltered = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: {},
      personDbBaseline,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })
    const dateFiltered = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: { until: "2026-01-15" },
      personDbBaseline,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })
    const excludedCommits = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: { excludeRevisions: [commits[2].sha, commits[3].sha] },
      personDbBaseline,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })
    const fileFiltered = await handlers["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: { extensions: ["ts"] },
      personDbBaseline,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(unfiltered.authorStats.length, 1)
    assert.equal(unfiltered.authorStats[0].commits, 4)

    for (const filtered of [dateFiltered, excludedCommits, fileFiltered]) {
      assert.equal(filtered.authorStats.length, 1)
      assert.equal(filtered.authorStats[0].commits, 2)
      assert.equal(
        filtered.authorStats[0].personId,
        unfiltered.authorStats[0].personId,
      )
      assert.deepEqual(
        filtered.personDbBaseline.persons.map((person) => ({
          id: person.id,
          canonicalName: person.canonicalName,
          canonicalEmail: person.canonicalEmail,
          aliases: person.aliases,
        })),
        unfiltered.personDbBaseline.persons.map((person) => ({
          id: person.id,
          canonicalName: person.canonicalName,
          canonicalEmail: person.canonicalEmail,
          aliases: person.aliases,
        })),
      )
    }
  })

  it("fails with an error naming the author when commit history finds an author missing from the baseline", async () => {
    const cases = [
      {
        name: "Ada",
        email: "ada@example.test",
        expected: "Ada <ada@example.test>",
      },
      {
        name: "Ada",
        email: "",
        expected: "Ada",
      },
      {
        name: "",
        email: "ada@example.test",
        expected: "<ada@example.test>",
      },
      {
        name: "",
        email: "",
        expected: "(blank author)",
      },
    ]

    for (const missing of cases) {
      const stdout = [
        COMMIT_DELIMITER,
        SNAPSHOT_COMMIT_OID,
        "1700000000",
        missing.name,
        missing.email,
        "Edit file",
        "\n1\t0\tsrc/main.ts",
        "",
      ].join("\0")

      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
          },
          "ls-tree": {
            exitCode: 0,
            stdout: snapshotTree({ "src/main.ts": 100 }),
            stderr: "",
          },
          log: { exitCode: 0, stdout, stderr: "" },
        }),
        fileSystem: stubFileSystem,
      })

      await assert.rejects(
        handlers["analysis.run"]({
          repositoryAbsolutePath: testRepositoryPath,
          config: {},
          personDbBaseline: alicePersonDb,
          snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        }),
        (error: unknown) => {
          assert.ok(isAppError(error))
          assert.equal(error.type, "provider")
          assert.equal(
            error.message,
            `Commit history found author ${missing.expected}, who is missing from the repository author list. Run the analysis again.`,
          )
          return true
        },
      )
    }
  })

  it("accepts submodule entries in ls-tree and refuses records outside the file-list form", async () => {
    const submoduleTree = [
      `100644 blob ${BLOB_OID}      10\tsrc/main.ts\0`,
      `160000 commit ${SNAPSHOT_COMMIT_OID}       -\tvendor/sub\0`,
    ].join("")
    const validLog = [
      COMMIT_DELIMITER,
      SNAPSHOT_COMMIT_OID,
      "1700000000",
      "Alice",
      "alice@example.com",
      "Init",
      "\n1\t0\tsrc/main.ts",
      "",
    ].join("\0")

    const validResult = await createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": { exitCode: 0, stdout: submoduleTree, stderr: "" },
        log: { exitCode: 0, stdout: validLog, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })["analysis.run"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: {},
      personDbBaseline: alicePersonDb,
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })
    assert.deepEqual(
      validResult.fileStats.map((file) => file.path),
      ["src/main.ts"],
    )

    const malformedTrees: [string, string][] = [
      ["missing trailing NUL", `100644 blob ${BLOB_OID} 10\tsrc/main.ts`],
      ["missing tab", `100644 blob ${BLOB_OID} 10 src/main.ts\0`],
      ["abbreviated OID", "100644 blob abc123 10\tsrc/main.ts\0"],
      ["dash size on blob", `100644 blob ${BLOB_OID} -\tsrc/main.ts\0`],
      [
        "numeric size on commit",
        `160000 commit ${SNAPSHOT_COMMIT_OID} 10\tvendor/sub\0`,
      ],
      ["unknown object type", `100644 tag ${BLOB_OID} 10\tsrc/main.ts\0`],
      ["empty path", `100644 blob ${BLOB_OID} 10\t\0`],
    ]

    for (const [label, stdout] of malformedTrees) {
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
          },
          "ls-tree": { exitCode: 0, stdout, stderr: "" },
        }),
        fileSystem: stubFileSystem,
      })

      await assert.rejects(
        handlers["analysis.run"]({
          repositoryAbsolutePath: testRepositoryPath,
          config: {},
          personDbBaseline: alicePersonDb,
          snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        }),
        (error: unknown) =>
          isAppError(error) &&
          error.type === "provider" &&
          error.provider === "git" &&
          error.operation === "ls-tree" &&
          error.retryable === false,
        label,
      )
    }
  })

  it("refuses unreadable records in repo-wide and per-file history logs", async () => {
    const repoWideHandlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": {
          exitCode: 0,
          stdout: snapshotTree({ "src/main.ts": 10 }),
          stderr: "",
        },
        log: {
          exitCode: 0,
          stdout: `gpg: Signature made\n${COMMIT_DELIMITER}\0${SNAPSHOT_COMMIT_OID}\x001700000000\0Alice\0alice@example.com\0msg\0\n1\t0\tsrc/main.ts\0`,
          stderr: "",
        },
      }),
      fileSystem: stubFileSystem,
    })

    await assert.rejects(
      repoWideHandlers["analysis.run"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: alicePersonDb,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      }),
      (error: unknown) =>
        isAppError(error) &&
        error.type === "provider" &&
        error.provider === "git" &&
        error.operation === "log" &&
        error.retryable === false &&
        error.message.includes("Repo-wide git log"),
    )

    const validRepoWide = [
      COMMIT_DELIMITER,
      SNAPSHOT_COMMIT_OID,
      "1700000000",
      "Alice",
      "alice@example.com",
      "Init",
      "\n1\t0\tsrc/main.ts",
      "",
    ].join("\0")

    const perFileHandlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "ls-tree": {
          exitCode: 0,
          stdout: snapshotTree({ "src/main.ts": 10 }),
          stderr: "",
        },
        "--follow": {
          exitCode: 0,
          stdout: [
            COMMIT_DELIMITER,
            SNAPSHOT_COMMIT_OID,
            "1700000000",
            "Alice",
            "alice@example.com",
            "Init",
            "\nnot-a-numstat-record",
            "",
          ].join("\0"),
          stderr: "",
        },
        log: { exitCode: 0, stdout: validRepoWide, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })

    await assert.rejects(
      perFileHandlers["analysis.run"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: alicePersonDb,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      }),
      (error: unknown) =>
        isAppError(error) &&
        error.type === "provider" &&
        error.provider === "git" &&
        error.operation === "log" &&
        error.retryable === false &&
        error.message.includes("src/main.ts"),
    )
  })

  it("ends the run when a file name in ls-tree or either history log is not valid UTF-8", async () => {
    const badTreeBytes = Buffer.concat([
      Buffer.from(`100644 blob ${BLOB_OID} 10\tbad`),
      Buffer.from([0xe9]),
      Buffer.from(".ts\0"),
    ])

    await assert.rejects(
      createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
          },
          "ls-tree": { exitCode: 0, stdout: badTreeBytes, stderr: "" },
        }),
        fileSystem: stubFileSystem,
      })["analysis.run"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: alicePersonDb,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      }),
      (error: unknown) =>
        isAppError(error) &&
        error.type === "provider" &&
        error.provider === "git" &&
        error.operation === "ls-tree" &&
        error.message.includes("UTF-8"),
    )

    const badRepoWideLogBytes = Buffer.concat([
      Buffer.from(
        `${COMMIT_DELIMITER}\0${SNAPSHOT_COMMIT_OID}\x001700000000\0Alice\0alice@example.com\0msg\0\n1\t0\tbad`,
      ),
      Buffer.from([0xe9]),
      Buffer.from(".ts\0"),
    ])

    await assert.rejects(
      createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
          },
          "ls-tree": {
            exitCode: 0,
            stdout: snapshotTree({ "src/main.ts": 10 }),
            stderr: "",
          },
          log: { exitCode: 0, stdout: badRepoWideLogBytes, stderr: "" },
        }),
        fileSystem: stubFileSystem,
      })["analysis.run"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: alicePersonDb,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      }),
      (error: unknown) =>
        isAppError(error) &&
        error.type === "provider" &&
        error.provider === "git" &&
        error.operation === "log" &&
        error.message.includes("UTF-8"),
    )

    const validRepoWide = [
      COMMIT_DELIMITER,
      SNAPSHOT_COMMIT_OID,
      "1700000000",
      "Alice",
      "alice@example.com",
      "Rename",
      "\n1\t0\tsrc/main.ts",
      "",
    ].join("\0")
    const badPerFileRenameBytes = Buffer.concat([
      Buffer.from(
        `${COMMIT_DELIMITER}\0${SNAPSHOT_COMMIT_OID}\x001700000000\0Alice\0alice@example.com\0Rename\0\n0\t0\t\0src/old`,
      ),
      Buffer.from([0xe9]),
      Buffer.from(".ts\0src/main.ts\0"),
    ])

    await assert.rejects(
      createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
          },
          "ls-tree": {
            exitCode: 0,
            stdout: snapshotTree({ "src/main.ts": 10 }),
            stderr: "",
          },
          "--follow": {
            exitCode: 0,
            stdout: badPerFileRenameBytes,
            stderr: "",
          },
          log: { exitCode: 0, stdout: validRepoWide, stderr: "" },
        }),
        fileSystem: stubFileSystem,
      })["analysis.run"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: alicePersonDb,
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      }),
      (error: unknown) =>
        isAppError(error) &&
        error.type === "provider" &&
        error.provider === "git" &&
        error.operation === "log" &&
        error.message.includes("src/main.ts") &&
        error.message.includes("UTF-8"),
    )
  })
})
