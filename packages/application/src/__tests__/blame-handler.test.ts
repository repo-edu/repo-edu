import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import type {
  AnalysisBlameInput,
  AppError,
} from "@repo-edu/application-contract"
import { isAppError } from "@repo-edu/application-contract"
import { createPersonDbFromLog } from "@repo-edu/domain/analysis"
import type { GitCommandPort } from "@repo-edu/host-runtime-contract"
import { createAnalysisWorkflowHandlers } from "../analysis-workflows/analysis-workflows.js"
import {
  assertValidationError,
  createMockCourse,
  createMockGitCommandPort,
  emptyPersonDb,
  stubFileSystem,
  TOP_WORK_TREE_CHECK,
} from "./analysis-test-helpers.js"

const SNAPSHOT_COMMIT_OID = "a".repeat(40)
const absoluteRepositoryPath = join(
  tmpdir(),
  "repo-edu-blame-absolute-repository",
)
const testRepositoryPath = join(tmpdir(), "repo-edu-blame-test-repository")

describe("analysis.blame handler", () => {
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
      handlers["analysis.blame"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        config: { excludeAuthors: ["[z-a]"] },
        personDbBaseline: emptyPersonDb(),
        files: ["src/main.ts"],
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      }),
      (error: unknown) => {
        assert.ok(isAppError(error))
        assert.equal(error.type, "validation")
        const issue = error.issues[0]
        assert.ok(issue && "path" in issue)
        assert.equal(issue.path, "excludeAuthors.0")
        return true
      },
    )
    assert.equal(gitCalled, false)
  })

  it("returns empty result for empty files list", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
      }),
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {},
      personDbBaseline: { persons: [], identityIndex: new Map() },
      files: [],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.fileBlames.length, 0)
    assert.equal(result.authorSummaries.length, 0)
    assert.equal(result.fileSummaries.length, 0)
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
        throw new Error(`Unexpected Git request: ${args}`)
      },
    }
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      repositoryAbsolutePath: absoluteRepositoryPath,
      config: {},
      personDbBaseline: emptyPersonDb(),
      files: [],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.fileBlames.length, 0)
    assert.ok(folders.length > 0)
    assert.ok(folders.every((folder) => folder === absoluteRepositoryPath))
  })

  it("respects AbortSignal", async () => {
    const controller = new AbortController()
    controller.abort()

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    try {
      await handlers["analysis.blame"](
        {
          course: createMockCourse(),
          repositoryRelativePath: "test-repo",
          config: {},
          personDbBaseline: { persons: [], identityIndex: new Map() },
          files: ["src/main.ts"],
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

  it("parses blame output and builds author summaries", async () => {
    const oid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const blameOutput = [
      `${oid} 1 1 2`,
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Alice",
      "committer-mail <alice@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary Init",
      "filename src/main.ts",
      "\tconst x = 1",
      `${oid} 2 2`,
      "filename src/main.ts",
      "\tconst y = 2",
    ].join("\n")

    const gitCommand = createMockGitCommandPort({
      ...TOP_WORK_TREE_CHECK,
      "rev-parse --verify": {
        exitCode: 0,
        stdout: SNAPSHOT_COMMIT_OID,
        stderr: "",
      },
      blame: { exitCode: 0, stdout: blameOutput, stderr: "" },
    })

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {},
      personDbBaseline: createPersonDbFromLog(
        [{ name: "Alice", email: "alice@example.com" }],
        new Map([["alice@example.com\0alice", 1]]),
      ),
      files: ["src/main.ts"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.fileBlames.length, 1)
    assert.equal(result.fileBlames[0].lines.length, 2)
    assert.equal(result.authorSummaries.length, 1)
    assert.equal(result.authorSummaries[0].canonicalName, "Alice")
    assert.equal(result.authorSummaries[0].lines, 2)
    assert.equal(result.authorSummaries[0].linesPercent, 100)
  })

  it("aggregates blame author summaries by merged PersonDB identity", async () => {
    const blameOutput = [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 1",
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Alice",
      "committer-mail <alice@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary Init",
      "filename src/main.ts",
      "\tconst a = 1",
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 2 2 1",
      "author Alice S.",
      "author-mail <alice@example.com>",
      "author-time 1700000001",
      "author-tz +0000",
      "committer Alice S.",
      "committer-mail <alice@example.com>",
      "committer-time 1700000001",
      "committer-tz +0000",
      "summary Alias",
      "filename src/main.ts",
      "\tconst b = 2",
      "cccccccccccccccccccccccccccccccccccccccc 3 3 1",
      "author Bob Jones",
      "author-mail <bob@example.com>",
      "author-time 1700000002",
      "author-tz +0000",
      "committer Bob Jones",
      "committer-mail <bob@example.com>",
      "committer-time 1700000002",
      "committer-tz +0000",
      "summary Other",
      "filename src/main.ts",
      "\tconst c = 3",
      "dddddddddddddddddddddddddddddddddddddddd 4 4 1",
      "author Bob   Jones",
      "author-mail <robert@example.com>",
      "author-time 1700000003",
      "author-tz +0000",
      "committer Bob   Jones",
      "committer-mail <robert@example.com>",
      "committer-time 1700000003",
      "committer-tz +0000",
      "summary Name alias",
      "filename src/main.ts",
      "\tconst d = 4",
    ].join("\n")

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        blame: { exitCode: 0, stdout: blameOutput, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {},
      personDbBaseline: createPersonDbFromLog(
        [
          { name: "Alice", email: "alice@example.com" },
          { name: "Alice S.", email: "alice@example.com" },
          { name: "Bob Jones", email: "bob@example.com" },
          { name: "Bob   Jones", email: "robert@example.com" },
        ],
        new Map([
          ["alice@example.com\0alice", 2],
          ["bob@example.com\0bob jones", 2],
        ]),
      ),
      files: ["src/main.ts"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.authorSummaries.length, 2)
    const byName = new Map(
      result.authorSummaries.map((summary) => [summary.canonicalName, summary]),
    )
    assert.equal(byName.get("Alice")?.lines, 2)
    assert.equal(byName.get("Bob Jones")?.lines, 2)
    assert.deepEqual(
      result.authorSummaries.map((summary) => summary.linesPercent).sort(),
      [50, 50],
    )
  })

  it("keeps excluded source positions without attributing those lines", async () => {
    const aliceOid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const bobOid = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    const blameOutput = [
      `${aliceOid} 1 1 1`,
      "author Alice   Smith",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Alice",
      "committer-mail <alice@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary Skeleton",
      "filename src/main.ts",
      "\tconst x = 1",
      `${bobOid} 2 2 1`,
      "author Bob",
      "author-mail <bob@example.com>",
      "author-time 1700000001",
      "author-tz +0000",
      "committer Bob",
      "committer-mail <bob@example.com>",
      "committer-time 1700000001",
      "committer-tz +0000",
      "summary Student work",
      "filename src/main.ts",
      "\tconst n = 1 // my extension was granted",
      "cccccccccccccccccccccccccccccccccccccccc 1 3 1",
      "author Carol",
      "author-mail <carol@example.com>",
      "author-time 1700000002",
      "summary Notes",
      "filename src/main.ts",
      "\t/* private",
      `${bobOid} 3 4 1`,
      "\tnotes */ const y = 2",
    ].join("\n")

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        blame: { exitCode: 0, stdout: blameOutput, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {
        excludeAuthors: ["Alice Smith"],
        excludeEmails: ["carol@example.com"],
      },
      personDbBaseline: createPersonDbFromLog(
        [
          { name: "Alice   Smith", email: "alice@example.com" },
          { name: "Bob", email: "bob@example.com" },
          { name: "Carol", email: "carol@example.com" },
        ],
        new Map(),
      ),
      files: ["src/main.ts"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.fileBlames.length, 1)
    const file = result.fileBlames[0]
    assert.deepEqual(
      file.lines.map((line) => [line.lineNumber, line.authorName]),
      [
        [2, "Bob"],
        [4, "Bob"],
      ],
    )
    assert.deepEqual(file.excludedLines, [
      { lineNumber: 1, content: "const x = 1" },
      { lineNumber: 3, content: "/* private" },
    ])
    assert.equal(result.fileSummaries[0].lines, 2)
    assert.equal(result.authorSummaries.length, 1)
    assert.equal(result.authorSummaries[0].canonicalName, "Bob")
    assert.equal(result.authorSummaries[0].lines, 2)
    assert.equal(result.authorSummaries[0].linesPercent, 100)
  })

  it("attributes lines for a baseline author without commits in filtered views and adds no person", async () => {
    const personDbBaseline = createPersonDbFromLog(
      [
        { name: "Alice", email: "alice@example.com" },
        { name: "Bob Jones", email: "bob@example.com" },
        { name: "B. Jones", email: "bob@example.com" },
      ],
      new Map([
        ["alice@example.com\0alice", 3],
        ["bob@example.com\0bob jones", 1],
      ]),
    )
    const bob = personDbBaseline.persons.find(
      (person) => person.canonicalName === "Bob Jones",
    )
    assert.ok(bob)
    const beforePersons = structuredClone(personDbBaseline.persons)

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        blame: {
          exitCode: 0,
          stdout: [
            `${"a".repeat(40)} 1 1 1`,
            "author B. Jones",
            "author-mail <bob@example.com>",
            "author-time 1700000000",
            "filename src/main.ts",
            "\tconst legacy = 1",
            `${"b".repeat(40)} 2 2 1`,
            "author Bob Jones",
            "author-mail <bob@example.com>",
            "author-time 1700000100",
            "filename src/main.ts",
            "\tconst kept = 2",
          ].join("\n"),
          stderr: "",
        },
      }),
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: {},
      personDbBaseline,
      files: ["src/main.ts"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.deepEqual(result.authorSummaries, [
      {
        personId: bob.id,
        canonicalName: "Bob Jones",
        canonicalEmail: "bob@example.com",
        lines: 2,
        linesPercent: 100,
      },
    ])
    assert.deepEqual(result.fileSummaries, [
      {
        path: "src/main.ts",
        lines: 2,
        authorLines: new Map([[bob.id, 2]]),
      },
    ])
    assert.deepEqual(personDbBaseline.persons, beforePersons)
    assert.deepEqual(Object.keys(result).sort(), [
      "authorSummaries",
      "fileBlames",
      "fileSummaries",
    ])
  })

  it("fails with an error naming the author when line history finds an author missing from the baseline", async () => {
    const personDbBaseline = createPersonDbFromLog(
      [{ name: "Alice", email: "alice@example.com" }],
      new Map([["alice@example.com\0alice", 1]]),
    )

    const cases = [
      {
        name: "Charlie",
        email: "charlie@example.com",
      },
      {
        name: "Alice",
        email: "alice-new@example.com",
      },
    ]

    for (const missing of cases) {
      const handlers = createAnalysisWorkflowHandlers({
        gitCommand: createMockGitCommandPort({
          ...TOP_WORK_TREE_CHECK,
          "rev-parse --verify": {
            exitCode: 0,
            stdout: SNAPSHOT_COMMIT_OID,
            stderr: "",
          },
          blame: {
            exitCode: 0,
            stdout: [
              `${"c".repeat(40)} 1 1 1`,
              `author ${missing.name}`,
              `author-mail <${missing.email}>`,
              "author-time 1700000000",
              "filename src/main.ts",
              "\tconst x = 1",
            ].join("\n"),
            stderr: "",
          },
        }),
        fileSystem: stubFileSystem,
      })

      await assert.rejects(
        handlers["analysis.blame"]({
          repositoryAbsolutePath: testRepositoryPath,
          config: {},
          personDbBaseline,
          files: ["src/main.ts"],
          snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        }),
        (error: unknown) => {
          assert.ok(isAppError(error))
          assert.equal(error.type, "provider")
          assert.ok(error.message.includes(missing.name))
          assert.ok(error.message.includes(missing.email))
          assert.match(error.message, /run the analysis again/i)
          return true
        },
      )
    }
  })

  it("excludes a merged author from progress and summaries but keeps the source", async () => {
    const personDbBaseline = createPersonDbFromLog(
      [
        { name: "Alice", email: "alice@work.test" },
        { name: "Alice", email: "alice@school.test" },
        { name: "Alice", email: "alice@home.test" },
        { name: "Bob", email: "bob@example.com" },
      ],
      new Map([["alice@work.test\0alice", 2]]),
    )
    const bob = personDbBaseline.persons.find(
      (person) => person.canonicalName === "Bob",
    )
    assert.ok(bob)
    const stdout = [
      `${"a".repeat(40)} 1 1 1`,
      "author Alice",
      "author-mail <alice@work.test>",
      "author-time 1700000000",
      "filename main.ts",
      "\t/* private",
      `${"b".repeat(40)} 2 2 1`,
      "author Bob",
      "author-mail <bob@example.com>",
      "author-time 1700000100",
      "filename main.ts",
      "\tnotes */ const b = 2",
      `${"c".repeat(40)} 3 3 1`,
      "author Alice",
      "author-mail <alice@home.test>",
      "author-time 1700000200",
      "filename main.ts",
      "\tconst c = 3",
    ].join("\n")
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        blame: { exitCode: 0, stdout, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })
    const partials: { personId: string; lines: number }[] = []
    const result = await handlers["analysis.blame"](
      {
        repositoryAbsolutePath: testRepositoryPath,
        config: { excludeEmails: ["alice@school.test"] },
        personDbBaseline,
        files: ["main.ts"],
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      },
      {
        onProgress(progress) {
          if (progress.partialAuthorLines)
            partials.push(...progress.partialAuthorLines)
        },
      },
    )

    assert.deepEqual(partials, [{ personId: bob.id, lines: 1 }])
    assert.deepEqual(
      result.fileBlames[0].lines.map((line) => line.lineNumber),
      [2],
    )
    assert.deepEqual(result.fileBlames[0].excludedLines, [
      { lineNumber: 1, content: "/* private" },
      { lineNumber: 3, content: "const c = 3" },
    ])
    assert.deepEqual(result.fileSummaries, [
      { path: "main.ts", lines: 1, authorLines: new Map([[bob.id, 1]]) },
    ])
    assert.deepEqual(result.authorSummaries, [
      {
        personId: bob.id,
        canonicalName: "Bob",
        canonicalEmail: "bob@example.com",
        lines: 1,
        linesPercent: 100,
      },
    ])
  })

  it("rejects invalid snapshotCommitOid", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 1,
          stdout: "",
          stderr: "unknown revision",
        },
      }),
      fileSystem: stubFileSystem,
    })

    try {
      await handlers["analysis.blame"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        config: {},
        personDbBaseline: { persons: [], identityIndex: new Map() },
        files: ["src/main.ts"],
        snapshotCommitOid: "missing-sha",
      })
      assert.fail("Should have thrown validation error")
    } catch (error) {
      assert.ok(isAppError(error))
      assert.equal((error as AppError).type, "validation")
    }
  })

  it("rejects repositoryRelativePath path traversal", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    try {
      await handlers["analysis.blame"]({
        course: createMockCourse(),
        repositoryRelativePath: "../outside",
        config: {},
        personDbBaseline: { persons: [], identityIndex: new Map() },
        files: ["src/main.ts"],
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
      handlers["analysis.blame"]({
        repositoryRelativePath: "test-repo",
        config: {},
        personDbBaseline: emptyPersonDb(),
        files: ["src/main.ts"],
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      } as unknown as AnalysisBlameInput),
    )
  })

  it("rejects inputs that set both repository path variants", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    await assertValidationError(() =>
      handlers["analysis.blame"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: emptyPersonDb(),
        files: ["src/main.ts"],
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      } as unknown as AnalysisBlameInput),
    )
  })

  it("rejects top-level roster context and analysis source enrichment", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({}),
      fileSystem: stubFileSystem,
    })

    await assertValidationError(() =>
      handlers["analysis.blame"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: emptyPersonDb(),
        files: ["src/main.ts"],
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        rosterContext: { members: [] },
      } as unknown as AnalysisBlameInput),
    )
    await assertValidationError(() =>
      handlers["analysis.blame"]({
        repositoryAbsolutePath: testRepositoryPath,
        config: {},
        personDbBaseline: emptyPersonDb(),
        files: ["src/main.ts"],
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        analysisSource: { kind: "folder" },
      } as unknown as AnalysisBlameInput),
    )
  })

  it("applies blame file filters from AnalysisBlameConfig", async () => {
    const oid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const blameOutput = [
      `${oid} 1 1 1`,
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "summary Init",
      "filename src/main.ts",
      "\tconst x = 1",
    ].join("\n")

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        "blame src/main.md": {
          exitCode: 1,
          stdout: "",
          stderr: "should not be called",
        },
        "blame src/main.ts": { exitCode: 0, stdout: blameOutput, stderr: "" },
      }),
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {
        subfolder: "src",
        extensions: ["ts"],
        includeFiles: ["*.ts"],
      },
      personDbBaseline: createPersonDbFromLog(
        [{ name: "Alice", email: "alice@example.com" }],
        new Map(),
      ),
      files: ["main.ts", "main.md"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.fileBlames.length, 1)
    assert.equal(result.fileBlames[0].path, "main.ts")
  })

  it("keeps distinct Git paths and reads each exact name once", async () => {
    const files = ["main.ts", " main.ts", "main.ts ", "a\\b.ts", "a/b.ts"]
    const requested: string[] = []
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: {
        cancellation: "cooperative",
        async run({ args }) {
          const ok = { exitCode: 0, stderr: "", signal: null }
          if (!args.includes("blame")) {
            return {
              ...ok,
              stdout: args.includes("--is-inside-work-tree")
                ? "true\n\n"
                : SNAPSHOT_COMMIT_OID,
            }
          }
          const path = args.at(-1)
          assert.ok(path)
          requested.push(path)
          return {
            ...ok,
            stdout: [
              `${SNAPSHOT_COMMIT_OID} 1 1 1`,
              "author Alice",
              "author-mail <alice@example.com>",
              "author-time 1700000000",
              `filename ${path}`,
              "\tline",
            ].join("\n"),
          }
        },
      },
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: { subfolder: "src" },
      personDbBaseline: createPersonDbFromLog(
        [{ name: "Alice", email: "alice@example.com" }],
        new Map(),
      ),
      files: [...files, "main.ts"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.deepEqual(
      requested.sort(),
      files.map((path) => `src/${path}`).sort(),
    )
    assert.deepEqual(
      result.fileBlames.map((file) => file.path).sort(),
      files.toSorted(),
    )
    assert.equal(result.authorSummaries[0].lines, files.length)
  })

  it("rejects empty, absolute and traversing blame paths", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
      }),
      fileSystem: stubFileSystem,
    })
    for (const path of [
      "",
      "/main.ts",
      "C:\\main.ts",
      "a/./b",
      "../b",
      "a\\..\\b",
    ]) {
      await assertValidationError(() =>
        handlers["analysis.blame"]({
          repositoryAbsolutePath: testRepositoryPath,
          config: {},
          personDbBaseline: emptyPersonDb(),
          files: [path],
          snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        }),
      )
    }
  })

  it("resolves subfolder display paths as paths inside that subfolder", async () => {
    const oid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const blameOutput = [
      `${oid} 1 1 1`,
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "summary Nested",
      "filename src/src/main.ts",
      "\tconst nested = true",
    ].join("\n")
    const blameArgs: string[][] = []
    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run(request) {
        if (request.args.includes("rev-parse")) {
          return request.args.includes("--is-inside-work-tree")
            ? { exitCode: 0, stdout: "true\n\n", stderr: "", signal: null }
            : {
                exitCode: 0,
                stdout: SNAPSHOT_COMMIT_OID,
                stderr: "",
                signal: null,
              }
        }
        if (request.args.includes("blame")) {
          blameArgs.push(request.args)
          return request.args.at(-1) === "src/src/main.ts"
            ? { exitCode: 0, stdout: blameOutput, stderr: "", signal: null }
            : {
                exitCode: 1,
                stdout: "",
                stderr: "unexpected path",
                signal: null,
              }
        }
        throw new Error(`Unexpected Git request: ${request.args.join(" ")}`)
      },
    }

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: { subfolder: "src" },
      personDbBaseline: createPersonDbFromLog(
        [{ name: "Alice", email: "alice@example.com" }],
        new Map(),
      ),
      files: ["src/main.ts"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.deepEqual(
      blameArgs.map((args) => args.at(-1)),
      ["src/src/main.ts"],
    )
    assert.equal(result.fileBlames.length, 1)
    assert.equal(result.fileBlames[0].path, "src/main.ts")
  })

  it("builds per-file summaries with per-author line counts resolved through personDb", async () => {
    const oid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const blameMain = [
      `${oid} 1 1 2`,
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Alice",
      "committer-mail <alice@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary Init",
      "filename src/main.ts",
      "\tconst x = 1",
      `${oid} 2 2`,
      "filename src/main.ts",
      "\tconst y = 2",
    ].join("\n")

    const bobOid = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    const blameUtil = [
      `${oid} 1 1 1`,
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Alice",
      "committer-mail <alice@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary Init",
      "filename src/util.ts",
      "\tconst a = 1",
      `${bobOid} 2 2 2`,
      "author Bob",
      "author-mail <bob@example.com>",
      "author-time 1700000100",
      "author-tz +0000",
      "committer Bob",
      "committer-mail <bob@example.com>",
      "committer-time 1700000100",
      "committer-tz +0000",
      "summary More",
      "filename src/util.ts",
      "\tconst b = 2",
      `${bobOid} 3 3`,
      "filename src/util.ts",
      "\tconst c = 3",
    ].join("\n")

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
        if (args.includes("src/main.ts")) {
          return { exitCode: 0, stdout: blameMain, stderr: "", signal: null }
        }
        if (args.includes("src/util.ts")) {
          return { exitCode: 0, stdout: blameUtil, stderr: "", signal: null }
        }
        throw new Error(`Unexpected Git request: ${args}`)
      },
    }

    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })

    const result = await handlers["analysis.blame"]({
      course: createMockCourse(),
      repositoryRelativePath: "test-repo",
      config: {},
      personDbBaseline: createPersonDbFromLog(
        [
          { name: "Alice", email: "alice@example.com" },
          { name: "Bob", email: "bob@example.com" },
        ],
        new Map(),
      ),
      files: ["src/main.ts", "src/util.ts"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    })

    assert.equal(result.fileSummaries.length, 2)

    const main = result.fileSummaries.find((f) => f.path === "src/main.ts")
    const util = result.fileSummaries.find((f) => f.path === "src/util.ts")
    assert.ok(main)
    assert.ok(util)
    assert.equal(main.lines, 2)
    assert.equal(util.lines, 3)

    const alice = result.authorSummaries.find(
      (s) => s.canonicalName === "Alice",
    )
    const bob = result.authorSummaries.find((s) => s.canonicalName === "Bob")
    assert.ok(alice && alice.personId.length > 0)
    assert.ok(bob && bob.personId.length > 0)

    assert.equal(main.authorLines.get(alice.personId), 2)
    assert.equal(main.authorLines.has(bob.personId), false)
    assert.equal(util.authorLines.get(alice.personId), 1)
    assert.equal(util.authorLines.get(bob.personId), 2)
  })

  it("waits for active blame work and starts no more files after failure", async () => {
    const started: string[] = []
    const second = Promise.withResolvers<void>()
    const gitCommand: GitCommandPort = {
      cancellation: "cooperative",
      async run({ args }) {
        const success = { exitCode: 0, stdout: "", stderr: "", signal: null }
        if (!args.includes("blame")) {
          return {
            ...success,
            stdout: args.includes("--is-inside-work-tree")
              ? "true\n\n"
              : SNAPSHOT_COMMIT_OID,
          }
        }
        const path = args.at(-1)
        assert.ok(path)
        started.push(path)
        if (path === "a.ts")
          return { ...success, exitCode: 1, stderr: "failed" }
        if (path === "b.ts") await second.promise
        return success
      },
    }
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand,
      fileSystem: stubFileSystem,
    })
    let ended = false
    const run = handlers["analysis.blame"]({
      repositoryAbsolutePath: testRepositoryPath,
      config: { maxConcurrency: 2 },
      personDbBaseline: emptyPersonDb(),
      files: ["a.ts", "b.ts", "c.ts"],
      snapshotCommitOid: SNAPSHOT_COMMIT_OID,
    }).finally(() => {
      ended = true
    })
    const failure = assert.rejects(
      run,
      (error) =>
        isAppError(error) &&
        error.type === "provider" &&
        error.message.includes("a.ts"),
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(started, ["a.ts", "b.ts"])
    assert.equal(ended, false)
    second.resolve()
    await failure
    assert.deepEqual(started, ["a.ts", "b.ts"])
  })

  it("fails instead of silently swallowing git blame command errors", async () => {
    const handlers = createAnalysisWorkflowHandlers({
      gitCommand: createMockGitCommandPort({
        ...TOP_WORK_TREE_CHECK,
        "rev-parse --verify": {
          exitCode: 0,
          stdout: SNAPSHOT_COMMIT_OID,
          stderr: "",
        },
        blame: { exitCode: 1, stdout: "", stderr: "fatal: failed" },
      }),
      fileSystem: stubFileSystem,
    })

    try {
      await handlers["analysis.blame"]({
        course: createMockCourse(),
        repositoryRelativePath: "test-repo",
        config: {},
        personDbBaseline: { persons: [], identityIndex: new Map() },
        files: ["src/main.ts"],
        snapshotCommitOid: SNAPSHOT_COMMIT_OID,
      })
      assert.fail("Should have thrown provider error")
    } catch (error) {
      assert.ok(isAppError(error))
      assert.equal((error as AppError).type, "provider")
    }
  })

  it("refuses malformed blame records with a Git provider error naming the file", async () => {
    const malformedOutputs: [string, string][] = [
      ["orphan code line", "\tconst x = 1\n"],
      [
        "line number gap",
        [
          `${SNAPSHOT_COMMIT_OID} 1 1 1`,
          "author Alice",
          "author-mail <alice@example.com>",
          "author-time 1700000000",
          "\tline one",
          `${SNAPSHOT_COMMIT_OID} 3 3 1`,
          "\tline three",
        ].join("\n"),
      ],
      [
        "missing author-time on first commit block",
        [
          `${SNAPSHOT_COMMIT_OID} 1 1 1`,
          "author Alice",
          "author-mail <alice@example.com>",
          "filename src/main.ts",
          "\tline one",
        ].join("\n"),
      ],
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
          blame: { exitCode: 0, stdout, stderr: "" },
        }),
        fileSystem: stubFileSystem,
      })

      await assert.rejects(
        handlers["analysis.blame"]({
          repositoryAbsolutePath: testRepositoryPath,
          config: {},
          personDbBaseline: createPersonDbFromLog(
            [{ name: "Alice", email: "alice@example.com" }],
            new Map([["alice@example.com\0alice", 1]]),
          ),
          files: ["src/main.ts"],
          snapshotCommitOid: SNAPSHOT_COMMIT_OID,
        }),
        (error: unknown) =>
          isAppError(error) &&
          error.type === "provider" &&
          error.provider === "git" &&
          error.operation === "blame" &&
          error.retryable === false &&
          error.message.includes("src/main.ts"),
        label,
      )
    }
  })
})
