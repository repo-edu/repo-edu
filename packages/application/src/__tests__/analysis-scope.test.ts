import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import type { AnalysisConfig } from "@repo-edu/domain/analysis"
import { createPersonDbFromLog } from "@repo-edu/domain/analysis"
import { createCompiledAnalysisMatchers } from "../analysis-workflows/analysis-matchers.js"
import {
  createFilePathScopeMapper,
  filterCommitsByPathScope as filterCommitsByPathScopeWithMatchers,
  filterCountedCommits as filterCountedCommitsWithMatchers,
  filterExcludedAuthorCommits,
  filterFileCandidates as filterFileCandidatesWithMatchers,
  getExcludedPersonIds,
} from "../analysis-workflows/analysis-scope.js"
import {
  buildPerFileLogArgs,
  buildRepoWideLogArgs,
} from "../analysis-workflows/git-reader.js"
import {
  type AnalysisCommit,
  createMockGitCommandPort,
} from "./analysis-test-helpers.js"

function compileMatchers(config: AnalysisConfig) {
  const result = createCompiledAnalysisMatchers(config)
  assert.equal(result.ok, true)
  if (!result.ok) throw new Error("Expected analysis matchers to compile")
  return result.value
}

function filterFileCandidates(
  entries: Parameters<typeof filterFileCandidatesWithMatchers>[0],
  config: AnalysisConfig,
) {
  return filterFileCandidatesWithMatchers(
    entries,
    config,
    compileMatchers(config),
  )
}

function filterCommitsByPathScope(
  commits: Parameters<typeof filterCommitsByPathScopeWithMatchers>[0],
  config: AnalysisConfig,
) {
  return filterCommitsByPathScopeWithMatchers(
    commits,
    config,
    compileMatchers(config),
  )
}

function filterCountedCommits(
  commits: Parameters<typeof filterCountedCommitsWithMatchers>[0],
  config: AnalysisConfig,
) {
  return filterCountedCommitsWithMatchers(
    commits,
    config,
    compileMatchers(config),
  )
}

describe("snapshot-engine filterFileCandidates", () => {
  const entries = [
    { path: "src/main.ts", size: 500 },
    { path: "src/utils.ts", size: 300 },
    { path: "src/index.js", size: 200 },
    { path: "lib/helper.py", size: 400 },
    { path: "README.md", size: 100 },
    { path: "src/deep/nested.ts", size: 150 },
  ]

  it("filters by subfolder", () => {
    const result = filterFileCandidates(entries, {
      subfolder: "src",
    })
    assert.ok(result.every((entry) => entry.repoPath.startsWith("src/")))
    assert.ok(result.every((entry) => !entry.displayPath.startsWith("src/")))
    assert.ok(!result.some((entry) => entry.repoPath === "lib/helper.py"))
  })

  it("filters by extensions", () => {
    const result = filterFileCandidates(entries, {
      extensions: ["ts"],
    })
    assert.ok(result.every((entry) => entry.repoPath.endsWith(".ts")))
  })

  it("applies nFiles truncation by blob size", () => {
    const result = filterFileCandidates(entries, { nFiles: 3 })
    assert.equal(result.length, 3)
  })

  it("omitted nFiles returns all files", () => {
    const result = filterFileCandidates(entries, {})
    assert.equal(result.length, entries.length)
  })

  it("returns deterministic sorted order", () => {
    const result = filterFileCandidates(entries, {})
    const paths = result.map((entry) => entry.repoPath)
    const sorted = [...paths].sort()
    assert.deepEqual(paths, sorted)
  })

  it("excludeFiles removes matching paths", () => {
    const result = filterFileCandidates(entries, {
      excludeFiles: ["*.md"],
    })
    assert.ok(!result.some((entry) => entry.repoPath === "README.md"))
  })

  it("includeFiles selects only matching paths", () => {
    const result = filterFileCandidates(entries, {
      includeFiles: ["*.py"],
    })
    assert.deepEqual(
      result.map((entry) => entry.repoPath),
      ["lib/helper.py"],
    )
  })
})

describe("createFilePathScopeMapper", () => {
  it("maps repository paths to shown paths under one rule for subfolder, extensions, patterns and dotfiles", () => {
    const config: AnalysisConfig = {
      subfolder: "./src",
      extensions: ["ts"],
      includeFiles: ["*.ts"],
      excludeFiles: ["skip.ts"],
    }
    const mapPath = createFilePathScopeMapper(config, compileMatchers(config))

    assert.equal(mapPath("src/app.ts"), "app.ts")
    assert.equal(mapPath("src/.hidden.ts"), ".hidden.ts")
    assert.equal(mapPath("src/skip.ts"), undefined)
    assert.equal(mapPath("src/dir.ts/Makefile"), undefined)
    assert.equal(mapPath("src/.env"), undefined)
    assert.equal(mapPath("other/app.ts"), undefined)
  })
})

describe("filterExcludedAuthorCommits", () => {
  it("drops excluded authors and throws on commits missing from the repository author list", () => {
    const personDb = createPersonDbFromLog(
      [
        { name: "Alice", email: "alice@example.com" },
        { name: "Bob", email: "bob@example.com" },
      ],
      new Map(),
    )
    const excluded = getExcludedPersonIds(
      personDb,
      compileMatchers({ excludeAuthors: ["Bob"] }),
    )
    const kept = filterExcludedAuthorCommits(
      [
        {
          sha: "a".repeat(40),
          authorName: "Alice",
          authorEmail: "alice@example.com",
          timestamp: 100,
          message: "Keep",
          files: [{ path: "main.ts", insertions: 2, deletions: 0 }],
        },
        {
          sha: "b".repeat(40),
          authorName: "Bob",
          authorEmail: "bob@example.com",
          timestamp: 200,
          message: "Drop",
          files: [{ path: "main.ts", insertions: 3, deletions: 0 }],
        },
      ],
      personDb,
      excluded,
    )
    assert.equal(kept.length, 1)
    assert.equal(kept[0].commit.sha, "a".repeat(40))

    assert.throws(
      () =>
        filterExcludedAuthorCommits(
          [
            {
              sha: "c".repeat(40),
              authorName: "Ghost",
              authorEmail: "ghost@example.com",
              timestamp: 300,
              message: "Unknown",
              files: [{ path: "main.ts", insertions: 1, deletions: 0 }],
            },
          ],
          personDb,
          excluded,
        ),
      /Ghost <ghost@example\.com>/,
    )
  })
})

describe("snapshot-engine filterCountedCommits", () => {
  const commits: AnalysisCommit[] = [
    {
      sha: "abc123",
      authorName: "Alice",
      authorEmail: "alice@example.com",
      timestamp: Date.UTC(2026, 0, 10, 12, 0, 0) / 1000,
      message: "Fix bug",
      files: [],
    },
    {
      sha: "def456",
      authorName: "Bob",
      authorEmail: "bob@example.com",
      timestamp: Date.UTC(2026, 0, 15, 12, 0, 0) / 1000,
      message: "WIP: temp changes",
      files: [],
    },
    {
      sha: "ghi789",
      authorName: "Carol",
      authorEmail: "carol@example.com",
      timestamp: Date.UTC(2026, 0, 20, 12, 0, 0) / 1000,
      message: "Add feature",
      files: [],
    },
  ]

  it("excludes by SHA prefix regardless of letter case", () => {
    const result = filterCountedCommits(commits, {
      excludeRevisions: ["ABC"],
    })
    assert.equal(result.length, 2)
    assert.ok(!result.some((c) => c.sha === "abc123"))
  })

  it("excludes by message pattern", () => {
    const result = filterCountedCommits(commits, {
      excludeMessages: ["WIP*"],
    })
    assert.equal(result.length, 2)
    assert.ok(!result.some((c) => c.sha === "def456"))
  })

  it("filters by inclusive since and until local days including years after 9999", () => {
    const previousTz = process.env.TZ
    process.env.TZ = "UTC"
    try {
      const withYear10000: AnalysisCommit[] = [
        ...commits,
        {
          sha: "fff999",
          authorName: "Dana",
          authorEmail: "dana@example.com",
          timestamp: Date.UTC(10000, 0, 15, 12, 0, 0) / 1000,
          message: "Far future",
          files: [],
        },
      ]

      assert.deepEqual(
        filterCountedCommits(withYear10000, {
          since: "2026-01-15",
          until: "2026-01-20",
        }).map((c) => c.sha),
        ["def456", "ghi789"],
      )
      assert.deepEqual(
        filterCountedCommits(withYear10000, {
          since: "9999-12-31",
        }).map((c) => c.sha),
        ["fff999"],
      )
    } finally {
      if (previousTz === undefined) delete process.env.TZ
      else process.env.TZ = previousTz
    }
  })

  it("returns all commits when no filters or exclusions are configured", () => {
    const result = filterCountedCommits(commits, {})
    assert.equal(result.length, 3)
  })
})

describe("snapshot-engine buildRepoWideLogArgs", () => {
  it("emits log args without --follow or path scope", () => {
    const args = buildRepoWideLogArgs("abc123", { whitespace: false })
    assert.ok(args.includes("log"))
    assert.ok(args.includes("--numstat"))
    assert.ok(args.includes("abc123"))
    assert.equal(
      args.includes("--follow"),
      false,
      "repo-wide log must not use --follow",
    )
    assert.equal(
      args.indexOf("--"),
      args.length - 1,
      "repo-wide log must terminate revisions with -- and pass no pathspec",
    )
  })

  it("includes -w only when whitespace is not preserved", () => {
    assert.ok(buildRepoWideLogArgs("oid", {}).includes("-w"))
    assert.equal(
      buildRepoWideLogArgs("oid", { whitespace: true }).includes("-w"),
      false,
    )
  })

  it("passes no date bounds to Git in either history read", () => {
    for (const args of [
      buildRepoWideLogArgs("oid", {}),
      buildPerFileLogArgs("oid", "main.ts", {}),
    ]) {
      assert.equal(
        args.some(
          (arg) => arg.startsWith("--since") || arg.startsWith("--until"),
        ),
        false,
      )
    }
  })
})

describe("snapshot-engine filterCommitsByPathScope", () => {
  const baseCommit = {
    sha: "c1",
    authorName: "Alice",
    authorEmail: "alice@example.com",
    timestamp: 100,
    message: "msg",
  }

  it("drops commits whose files are outside the subfolder", () => {
    const commits: AnalysisCommit[] = [
      {
        ...baseCommit,
        files: [{ path: "doc/README.md", insertions: 1, deletions: 0 }],
      },
      {
        ...baseCommit,
        sha: "c2",
        files: [{ path: "src/a.ts", insertions: 5, deletions: 0 }],
      },
    ]
    const filtered = filterCommitsByPathScope(commits, { subfolder: "src" })
    assert.equal(filtered.length, 1)
    assert.equal(filtered[0].sha, "c2")
  })

  it("filters file entries by extension allowlist", () => {
    const commits: AnalysisCommit[] = [
      {
        ...baseCommit,
        files: [
          { path: "a.ts", insertions: 5, deletions: 0 },
          { path: "a.md", insertions: 9, deletions: 0 },
        ],
      },
    ]
    const filtered = filterCommitsByPathScope(commits, { extensions: ["ts"] })
    assert.equal(filtered.length, 1)
    assert.equal(filtered[0].files.length, 1)
    assert.equal(filtered[0].files[0].path, "a.ts")
  })

  it("does not apply the nFiles cap", () => {
    const commits: AnalysisCommit[] = [
      {
        ...baseCommit,
        files: [
          { path: "a.ts", insertions: 1, deletions: 0 },
          { path: "b.ts", insertions: 1, deletions: 0 },
          { path: "c.ts", insertions: 1, deletions: 0 },
        ],
      },
    ]
    // nFiles=1 would prune to top-N in filterFileCandidates, but the
    // repo-wide path scope must keep every matching numstat entry so the
    // author totals stay correct regardless of the cap.
    const filtered = filterCommitsByPathScope(commits, { nFiles: 1 })
    assert.equal(filtered[0].files.length, 3)
  })
})

describe("createMockGitCommandPort", () => {
  it("matches the Git command argument first and ignores folder names and global options", async () => {
    const blameFolder = join(tmpdir(), "repo-edu-blame-test-repository")
    const logFolder = join(tmpdir(), "repo-edu-log-test-repository")
    const plainFolder = join(tmpdir(), "repo-edu-plain-test-repository")
    const port = createMockGitCommandPort({
      blame: { exitCode: 0, stdout: "blame-output", stderr: "" },
      "log --follow": { exitCode: 0, stdout: "follow-output", stderr: "" },
      "log a.ts": { exitCode: 0, stdout: "a-output", stderr: "" },
      log: { exitCode: 0, stdout: "log-output", stderr: "" },
    })

    await assert.rejects(
      port.run({
        args: [
          "-C",
          blameFolder,
          "--no-replace-objects",
          "ls-tree",
          "-r",
          "HEAD",
        ],
      }),
      /Unexpected Git command/,
    )

    const blameRes = await port.run({
      args: [
        "-C",
        logFolder,
        "--no-replace-objects",
        "-c",
        "log.showSignature=false",
        "blame",
        "--follow",
        "HEAD",
        "--",
        "a.ts",
      ],
    })
    assert.equal(blameRes.stdout, "blame-output")

    const followPort = createMockGitCommandPort({
      "log --follow": { exitCode: 0, stdout: "follow-output", stderr: "" },
    })
    await assert.rejects(
      followPort.run({
        args: [
          "-C",
          plainFolder,
          "-c",
          "log.showSignature=false",
          "blame",
          "--follow",
          "HEAD",
          "--",
          "a.ts",
        ],
      }),
      /Unexpected Git command/,
    )

    const logFileRes = await port.run({
      args: [
        "-C",
        blameFolder,
        "-c",
        "log.showSignature=false",
        "log",
        "HEAD",
        "--",
        "a.ts",
      ],
    })
    assert.equal(logFileRes.stdout, "a-output")
  })

  it("refuses mock response keys that omit the Git command name", () => {
    for (const invalidKey of ["", "--follow", "src/main.ts", "%H"]) {
      assert.throws(
        () =>
          createMockGitCommandPort({
            [invalidKey]: { exitCode: 0, stdout: "", stderr: "" },
          }),
        /must start with a Git command name/,
        invalidKey,
      )
    }
  })
})
