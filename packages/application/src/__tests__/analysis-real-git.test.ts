import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { describe, it } from "node:test"
import { isAppError } from "@repo-edu/application-contract"
import {
  createRealAnalysisHandlers,
  createTestGitRepo,
  type TestGitRepo,
} from "./analysis-real-git-helpers.js"

async function stageTextBlob(
  repo: TestGitRepo,
  path: string,
  content: string,
): Promise<void> {
  const blobOid = await repo.hashBlob(content)
  await repo.git(
    [
      "-c",
      "core.precomposeUnicode=false",
      "update-index",
      "-z",
      "--index-info",
    ],
    { stdinText: `100644 ${blobOid}\t${path}\0` },
  )
}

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

describe("analysis workflows with real Git", () => {
  it("reads the first commit and renames consistently with log.showRoot=false and diff.renames=false", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Initial files",
      files: {
        "src/original.ts": "const a = 1\nconst b = 2\nconst c = 3\n",
        "src/keep.ts": "export const x = 1\nexport const y = 2\n",
      },
    })
    await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Update original",
      files: {
        "src/original.ts":
          "const a = 1\nconst b = 20\nconst b2 = 21\nconst c = 3\n",
      },
    })
    await repo.git(["mv", "src/original.ts", "src/renamed.ts"])
    const headOid = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Rename file",
      skipStage: true,
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)

    const runAll = async () => {
      const resolved = await handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: repo.repoPath,
      })
      assert.equal(resolved, headOid)

      const authors = await handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolved,
      })
      const analysis = await handlers["analysis.run"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolved,
        personDbBaseline: authors.personDbBaseline,
        config: {},
      })
      const blame = await handlers["analysis.blame"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolved,
        personDbBaseline: authors.personDbBaseline,
        config: {},
        files: ["src/renamed.ts", "src/keep.ts"],
      })
      return { authors, analysis, blame }
    }

    const baseline = await runAll()

    const alice = baseline.analysis.authorStats.find(
      (a) => a.canonicalName === "Alice",
    )
    const bob = baseline.analysis.authorStats.find(
      (a) => a.canonicalName === "Bob",
    )
    assert.ok(alice)
    assert.ok(bob)
    assert.equal(alice.commits, 1)
    assert.equal(alice.insertions, 5)
    assert.equal(alice.deletions, 0)
    assert.equal(bob.commits, 2)
    assert.equal(bob.insertions, 2)
    assert.equal(bob.deletions, 1)

    const renamedFile = baseline.analysis.fileStats.find(
      (f) => f.path === "src/renamed.ts",
    )
    assert.ok(renamedFile)
    assert.equal(renamedFile.commits, 3)
    assert.equal(renamedFile.insertions, 5)
    assert.equal(renamedFile.deletions, 1)
    assert.equal(renamedFile.authorBreakdown.get(alice.personId)?.insertions, 3)
    assert.equal(renamedFile.authorBreakdown.get(bob.personId)?.insertions, 2)

    const blameByAuthor = new Map(
      baseline.blame.authorSummaries.map((s) => [s.canonicalName, s.lines]),
    )
    assert.equal(blameByAuthor.get("Alice"), 4)
    assert.equal(blameByAuthor.get("Bob"), 2)

    await repo.config("log.showRoot", "false")
    await repo.config("diff.renames", "false")

    const withSettings = await runAll()
    assert.equal(withSettings.authors.checksum, baseline.authors.checksum)
    assert.deepEqual(withSettings.analysis, baseline.analysis)
    assert.deepEqual(withSettings.blame, baseline.blame)
  })

  it("ignores log.showSignature and i18n.logOutputEncoding across authors, history and blame", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Add source",
      files: { "src/main.ts": "const a = 1\nconst b = 2\n" },
    })
    const unsignedHead = await repo.commit({
      authorName: "René",
      authorEmail: "rene@example.test",
      message: "Extend source",
      files: {
        "src/main.ts": "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\n",
      },
    })

    // Embed a gpgsig header on the second commit so log.showSignature=true
    // invokes gpg.program and would print signature lines before the commit.
    const rawCommit = await repo.git(["cat-file", "commit", unsignedHead])
    const signedCommit = rawCommit.replace(
      "\n\n",
      "\ngpgsig -----BEGIN PGP SIGNATURE-----\n fake\n -----END PGP SIGNATURE-----\n\n",
    )
    const signedHead = (
      await repo.git(["hash-object", "-t", "commit", "-w", "--stdin"], {
        stdinText: signedCommit,
      })
    ).trim()
    await repo.git(["update-ref", "refs/heads/main", signedHead])

    const handlers = createRealAnalysisHandlers(repo.gitPort)

    const runAll = async () => {
      const authors = await handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: signedHead,
      })
      const analysis = await handlers["analysis.run"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: signedHead,
        personDbBaseline: authors.personDbBaseline,
        config: {},
      })
      const blame = await handlers["analysis.blame"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: signedHead,
        personDbBaseline: authors.personDbBaseline,
        config: {},
        files: ["src/main.ts"],
      })
      return { authors, analysis, blame }
    }

    const baseline = await runAll()

    const fakeGpgPath = join(
      repo.repoPath,
      ".git",
      process.platform === "win32" ? "fake-gpg.cmd" : "fake-gpg.sh",
    )
    if (process.platform === "win32") {
      await writeFile(
        fakeGpgPath,
        "@echo gpg: Signature made 1>&2\r\n@exit /b 0\r\n",
      )
    } else {
      await writeFile(
        fakeGpgPath,
        '#!/bin/sh\necho "gpg: Signature made" >&2\nexit 0\n',
        { mode: 0o755 },
      )
    }
    await repo.config("gpg.program", fakeGpgPath.replace(/\\/g, "/"))
    await repo.config("log.showSignature", "true")
    await repo.config("i18n.logOutputEncoding", "utf-16")

    const withSettings = await runAll()

    assert.equal(withSettings.authors.checksum, baseline.authors.checksum)
    assert.deepEqual(
      withSettings.authors.personDbBaseline.persons.map((p) => p.canonicalName),
      ["Alice", "René"],
    )
    assert.deepEqual(withSettings.analysis, baseline.analysis)
    assert.deepEqual(withSettings.blame, baseline.blame)
  })

  it("reads committed blame lines despite textconv and blame.ignoreRevsFile", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Initial commit",
      files: {
        ".gitattributes": "*.ts diff=conv\n",
        "src/main.ts": "const a = 1\nconst b = 2\n",
      },
    })
    const bobCommit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Bob changes line 2",
      files: {
        "src/main.ts": "const a = 1\nconst b = 20\n",
      },
    })

    await repo.writeFile(".git-blame-ignore-revs", `${bobCommit}\n`)
    await repo.config("diff.conv.textconv", "echo converted")
    await repo.config("blame.ignoreRevsFile", ".git-blame-ignore-revs")

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: bobCommit,
    })
    const blame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: bobCommit,
      personDbBaseline: authors.personDbBaseline,
      config: {},
      files: ["src/main.ts"],
    })

    assert.equal(blame.fileBlames.length, 1)
    assert.deepEqual(
      blame.fileBlames[0].lines.map((line) => ({
        lineNumber: line.lineNumber,
        authorName: line.authorName,
        content: line.content,
      })),
      [
        { lineNumber: 1, authorName: "Alice", content: "const a = 1" },
        { lineNumber: 2, authorName: "Bob", content: "const b = 20" },
      ],
    )
  })

  it("refuses a subfolder inside another repository across all four workflows", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const headOid = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Add nested file",
      files: { "nested/main.ts": "export const x = 1\n" },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })
    const nestedPath = join(repo.repoPath, "nested")
    const isEnclosingRepoError = (error: unknown) =>
      isAppError(error) &&
      error.type === "provider" &&
      error.provider === "git" &&
      error.operation === "rev-parse" &&
      error.message.includes("nested/")

    await assert.rejects(
      handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: nestedPath,
      }),
      isEnclosingRepoError,
    )
    await assert.rejects(
      handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: nestedPath,
        snapshotCommitOid: headOid,
      }),
      isEnclosingRepoError,
    )
    await assert.rejects(
      handlers["analysis.run"]({
        repositoryAbsolutePath: nestedPath,
        snapshotCommitOid: headOid,
        personDbBaseline: authors.personDbBaseline,
        config: {},
      }),
      isEnclosingRepoError,
    )
    await assert.rejects(
      handlers["analysis.blame"]({
        repositoryAbsolutePath: nestedPath,
        snapshotCommitOid: headOid,
        personDbBaseline: authors.personDbBaseline,
        config: {},
        files: ["main.ts"],
      }),
      isEnclosingRepoError,
    )
  })

  it("reads tracked .gitattributes from the analysed commit rather than the checkout", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const olderCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Add source file",
      files: {
        "src/main.ts": "const a = 1\nconst b = 2\nconst c = 3\n",
      },
    })
    // Checked-out HEAD marks .ts files as binary.
    await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Mark ts as binary in newer commit",
      files: {
        ".gitattributes": "*.ts -diff\n",
      },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: olderCommit,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: olderCommit,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })

    assert.equal(analysis.authorStats.length, 1)
    assert.equal(analysis.authorStats[0].canonicalName, "Alice")
    assert.equal(analysis.authorStats[0].insertions, 3)
    assert.equal(analysis.fileStats.length, 1)
    assert.equal(analysis.fileStats[0].path, "src/main.ts")
    assert.equal(analysis.fileStats[0].insertions, 3)
  })

  it("matches tracked attribute patterns case-sensitively when core.ignoreCase=true", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const headOid = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Track uppercase binary rule and lowercase ts file",
      files: {
        ".gitattributes": "*.TS -diff\n",
        "src/main.ts": "const a = 1\nconst b = 2\nconst c = 3\n",
      },
    })
    await repo.config("core.ignoreCase", "true")

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: { extensions: ["ts"] },
    })

    assert.equal(analysis.authorStats.length, 1)
    assert.equal(analysis.authorStats[0].insertions, 3)
    assert.equal(analysis.fileStats.length, 1)
    assert.equal(analysis.fileStats[0].path, "src/main.ts")
    assert.equal(analysis.fileStats[0].insertions, 3)
  })

  it("reads history and blame for a file stored with a separate combining accent", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const nfdName = "cafe\u0301.ts"
    const blobOid = await repo.hashBlob(
      "export const coffee = 1\nexport const tea = 2\n",
    )
    await repo.git([
      "-c",
      "core.precomposeUnicode=false",
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${blobOid},${nfdName}`,
    ])
    const headOid = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Add NFD accented file",
      skipStage: true,
    })
    await repo.config("core.precomposeUnicode", "true")

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })
    const blame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
      files: [nfdName],
    })

    assert.equal(analysis.fileStats.length, 1)
    assert.equal(analysis.fileStats[0].path, nfdName)
    assert.equal(analysis.fileStats[0].commits, 1)
    assert.equal(analysis.fileStats[0].insertions, 2)
    assert.equal(blame.fileBlames.length, 1)
    assert.equal(blame.fileBlames[0].path, nfdName)
    assert.equal(blame.fileBlames[0].lines.length, 2)
    assert.equal(blame.authorSummaries[0].canonicalName, "Alice")
    assert.equal(blame.authorSummaries[0].lines, 2)
  })

  it("counts a submodule entry in author figures even with diff.ignoreSubmodules=all", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const firstCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Add app file",
      files: { "src/main.ts": "export const app = 1\nexport const v = 2\n" },
    })
    await repo.git([
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${firstCommit},vendor/lib.js`,
    ])
    const headOid = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Add submodule link",
      skipStage: true,
    })
    await repo.config("diff.ignoreSubmodules", "all")

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: { extensions: ["js", "ts"] },
    })

    const bob = analysis.authorStats.find((a) => a.canonicalName === "Bob")
    assert.ok(bob)
    assert.equal(bob.commits, 1)
    assert.equal(bob.insertions, 1)
    assert.equal(bob.deletions, 0)
  })

  it("reads the recorded history and authors when git replace cuts a commit's parents", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const firstCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-10T12:00:00+00:00",
      message: "First commit",
      files: { "src/a.ts": "export const a = 1\nexport const a2 = 2\n" },
    })
    const secondCommit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-12T12:00:00+00:00",
      message: "Second commit",
      files: {
        "src/b.ts":
          "export const b = 1\nexport const b2 = 2\nexport const b3 = 3\n",
      },
    })

    await repo.git(["replace", "--graft", secondCommit])

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const resolvedUntilFirst = await withTimeZone("UTC", () =>
      handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: repo.repoPath,
        until: "2026-01-10",
      }),
    )
    assert.equal(resolvedUntilFirst, firstCommit)

    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: secondCommit,
    })
    assert.deepEqual(
      authors.personDbBaseline.persons.map((p) => p.canonicalName),
      ["Alice", "Bob"],
    )

    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: secondCommit,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })
    const alice = analysis.authorStats.find((a) => a.canonicalName === "Alice")
    const bob = analysis.authorStats.find((a) => a.canonicalName === "Bob")
    assert.ok(alice)
    assert.ok(bob)
    assert.equal(alice.commits, 1)
    assert.equal(alice.insertions, 2)
    assert.equal(bob.commits, 1)
    assert.equal(bob.insertions, 3)
    assert.deepEqual(analysis.fileStats.map((f) => f.path).sort(), [
      "src/a.ts",
      "src/b.ts",
    ])

    const blame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: secondCommit,
      personDbBaseline: authors.personDbBaseline,
      config: {},
      files: ["src/a.ts", "src/b.ts"],
    })
    const blameByAuthor = new Map(
      blame.authorSummaries.map((s) => [s.canonicalName, s.lines]),
    )
    assert.equal(blameByAuthor.get("Alice"), 2)
    assert.equal(blameByAuthor.get("Bob"), 3)
  })

  it("handles file names with tabs, line breaks, non-ASCII letters and the replacement character", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())
    await repo.config("core.protectNTFS", "false")

    const tabPath = "src/tab\tname.ts"
    const newlinePath = "src/line\nbreak.ts"
    const nonAsciiPath = "src/café.ts"
    const replacementPath = "src/bad\ufffd.ts"

    await stageTextBlob(repo, tabPath, "const t1 = 1\nconst t2 = 2\n")
    await stageTextBlob(
      repo,
      newlinePath,
      "const n1 = 1\nconst n2 = 2\nconst n3 = 3\n",
    )
    await stageTextBlob(repo, nonAsciiPath, "const c1 = 1\nconst c2 = 2\n")
    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Add special filenames",
      skipStage: true,
    })

    await stageTextBlob(
      repo,
      tabPath,
      "const t1 = 1\nconst t2 = 2\nconst t3 = 3\n",
    )
    await stageTextBlob(
      repo,
      replacementPath,
      "const r1 = 1\nconst r2 = 2\nconst r3 = 3\nconst r4 = 4\n",
    )
    const headOid = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Edit tab file and add U+FFFD file",
      skipStage: true,
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })

    const fileByPath = new Map(analysis.fileStats.map((f) => [f.path, f]))
    assert.deepEqual(
      [...fileByPath.keys()].sort(),
      [newlinePath, replacementPath, nonAsciiPath, tabPath].sort(),
    )
    assert.equal(fileByPath.get(tabPath)?.commits, 2)
    assert.equal(fileByPath.get(tabPath)?.insertions, 3)
    assert.equal(fileByPath.get(newlinePath)?.commits, 1)
    assert.equal(fileByPath.get(newlinePath)?.insertions, 3)
    assert.equal(fileByPath.get(nonAsciiPath)?.commits, 1)
    assert.equal(fileByPath.get(nonAsciiPath)?.insertions, 2)
    assert.equal(fileByPath.get(replacementPath)?.commits, 1)
    assert.equal(fileByPath.get(replacementPath)?.insertions, 4)

    const blame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
      files: [tabPath, newlinePath, nonAsciiPath, replacementPath],
    })
    const blameByPath = new Map(blame.fileBlames.map((b) => [b.path, b]))
    assert.equal(blameByPath.get(tabPath)?.lines.length, 3)
    assert.equal(blameByPath.get(newlinePath)?.lines.length, 3)
    assert.equal(blameByPath.get(nonAsciiPath)?.lines.length, 2)
    assert.equal(blameByPath.get(replacementPath)?.lines.length, 4)

    const blameByAuthor = new Map(
      blame.authorSummaries.map((s) => [s.canonicalName, s.lines]),
    )
    assert.equal(blameByAuthor.get("Alice"), 7)
    assert.equal(blameByAuthor.get("Bob"), 5)
  })

  it("handles numstat-shaped messages, empty commits, binary files, renames and merges", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const binaryBytes = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe])
    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: [
        "Initial import",
        "",
        "9\t4\tsrc/old.ts",
        "50\t10\tassets/logo.bin",
        "---commit-boundary---",
      ].join("\n"),
      files: {
        "src/old.ts": "const a = 1\nconst b = 2\nconst c = 3\n",
        "assets/logo.bin": binaryBytes,
      },
    })
    await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Empty checkpoint",
      allowEmpty: true,
    })

    await repo.git(["checkout", "-b", "feature"])
    await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      message: "Add feature module",
      files: { "src/feature.ts": "export const f1 = 1\nexport const f2 = 2\n" },
    })

    await repo.git(["checkout", "main"])
    await repo.git(["mv", "src/old.ts", "src/renamed.ts"])
    await repo.writeFile(
      "src/renamed.ts",
      "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\n",
    )
    await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Rename and extend source",
    })

    await repo.git(["merge", "--no-ff", "feature", "-m", "Merge feature"], {
      env: {
        GIT_AUTHOR_NAME: "Dana",
        GIT_AUTHOR_EMAIL: "dana@example.test",
        GIT_COMMITTER_NAME: "Dana",
        GIT_COMMITTER_EMAIL: "dana@example.test",
        GIT_AUTHOR_DATE: "1768479000 +0000",
        GIT_COMMITTER_DATE: "1768479000 +0000",
      },
    })
    const headOid = (await repo.git(["rev-parse", "HEAD"])).trim()

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })
    assert.deepEqual(
      authors.personDbBaseline.persons.map((p) => p.canonicalName).sort(),
      ["Alice", "Bob", "Carol", "Dana"],
    )

    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })

    const authorByName = new Map(
      analysis.authorStats.map((a) => [a.canonicalName, a]),
    )
    assert.deepEqual([...authorByName.keys()].sort(), ["Alice", "Bob", "Carol"])
    assert.equal(authorByName.get("Alice")?.commits, 1)
    assert.equal(authorByName.get("Alice")?.insertions, 3)
    assert.equal(authorByName.get("Alice")?.deletions, 0)
    assert.equal(authorByName.get("Bob")?.commits, 1)
    assert.equal(authorByName.get("Bob")?.insertions, 1)
    assert.equal(authorByName.get("Bob")?.deletions, 0)
    assert.equal(authorByName.get("Carol")?.commits, 1)
    assert.equal(authorByName.get("Carol")?.insertions, 2)
    assert.equal(authorByName.get("Carol")?.deletions, 0)

    const fileByPath = new Map(analysis.fileStats.map((f) => [f.path, f]))
    assert.deepEqual([...fileByPath.keys()].sort(), [
      "assets/logo.bin",
      "src/feature.ts",
      "src/renamed.ts",
    ])
    assert.equal(fileByPath.get("assets/logo.bin")?.bytes, binaryBytes.length)
    assert.equal(fileByPath.get("assets/logo.bin")?.commits, 1)
    assert.equal(fileByPath.get("assets/logo.bin")?.insertions, 0)
    assert.equal(fileByPath.get("assets/logo.bin")?.deletions, 0)
    assert.equal(fileByPath.get("src/renamed.ts")?.commits, 2)
    assert.equal(fileByPath.get("src/renamed.ts")?.insertions, 4)
    assert.equal(fileByPath.get("src/renamed.ts")?.deletions, 0)
    assert.equal(fileByPath.get("src/feature.ts")?.commits, 1)
    assert.equal(fileByPath.get("src/feature.ts")?.insertions, 2)

    const blame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
      files: ["src/renamed.ts", "src/feature.ts"],
    })
    const blameByAuthor = new Map(
      blame.authorSummaries.map((s) => [s.canonicalName, s.lines]),
    )
    assert.equal(blameByAuthor.get("Alice"), 3)
    assert.equal(blameByAuthor.get("Bob"), 1)
    assert.equal(blameByAuthor.get("Carol"), 2)
  })

  it("handles indentation-only edits between substantive commits with whitespace ignored by default", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const firstCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Initial files",
      files: {
        "src/main.ts": "function run() {\nreturn 1\n}\n",
        "src/other.ts": "function other() {\nreturn 2\n}\n",
      },
    })
    const indentOnlyCommit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Indent main.ts only",
      files: {
        "src/main.ts": "function run() {\n  return 1\n}\n",
      },
    })
    const finalCommit = await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      message: "Extend main.ts and indent other.ts",
      files: {
        "src/main.ts":
          "function run() {\n  return 1\n}\nexport const ok = true\n",
        "src/other.ts": "function other() {\n  return 2\n}\n",
      },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: finalCommit,
    })

    const defaultAnalysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: finalCommit,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })

    const defaultAuthors = new Map(
      defaultAnalysis.authorStats.map((author) => [
        author.canonicalName,
        author,
      ]),
    )
    assert.deepEqual([...defaultAuthors.keys()].sort(), ["Alice", "Carol"])
    assert.equal(defaultAuthors.get("Alice")?.commits, 1)
    assert.equal(defaultAuthors.get("Alice")?.insertions, 6)
    assert.equal(defaultAuthors.get("Carol")?.commits, 1)
    assert.equal(defaultAuthors.get("Carol")?.insertions, 1)
    assert.equal(defaultAuthors.get("Carol")?.deletions, 0)

    const defaultFiles = new Map(
      defaultAnalysis.fileStats.map((file) => [file.path, file]),
    )
    assert.deepEqual(
      defaultFiles.get("src/main.ts")?.commitShas,
      new Set([firstCommit, finalCommit]),
    )
    assert.equal(defaultFiles.get("src/main.ts")?.insertions, 4)
    assert.equal(defaultFiles.get("src/main.ts")?.deletions, 0)
    assert.deepEqual(
      defaultFiles.get("src/other.ts")?.commitShas,
      new Set([firstCommit]),
    )
    assert.equal(defaultFiles.get("src/other.ts")?.insertions, 3)

    const withWhitespace = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: finalCommit,
      personDbBaseline: authors.personDbBaseline,
      config: { whitespace: true },
    })

    const whitespaceAuthors = new Map(
      withWhitespace.authorStats.map((author) => [
        author.canonicalName,
        author,
      ]),
    )
    assert.deepEqual([...whitespaceAuthors.keys()].sort(), [
      "Alice",
      "Bob",
      "Carol",
    ])
    assert.equal(whitespaceAuthors.get("Bob")?.commits, 1)
    assert.equal(whitespaceAuthors.get("Bob")?.insertions, 1)
    assert.equal(whitespaceAuthors.get("Bob")?.deletions, 1)

    const whitespaceFiles = new Map(
      withWhitespace.fileStats.map((file) => [file.path, file]),
    )
    assert.deepEqual(
      whitespaceFiles.get("src/main.ts")?.commitShas,
      new Set([firstCommit, indentOnlyCommit, finalCommit]),
    )
    assert.deepEqual(
      whitespaceFiles.get("src/other.ts")?.commitShas,
      new Set([firstCommit, finalCommit]),
    )
  })

  it("reads repositories with 64-character SHA-256 commit IDs", async (t) => {
    const repo = await createTestGitRepo({ objectFormat: "sha256" })
    t.after(() => repo.cleanup())

    const firstOid = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Initial SHA-256 commit",
      files: { "src/app.ts": "const a = 1\nconst b = 2\n" },
    })
    const headOid = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Second SHA-256 commit",
      files: {
        "src/app.ts": "const a = 1\nconst b = 2\nconst c = 3\n",
        "src/helper.ts": "export const h = 1\n",
      },
    })

    assert.match(firstOid, /^[0-9a-f]{64}$/)
    assert.match(headOid, /^[0-9a-f]{64}$/)

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const resolved = await handlers["analysis.resolveSnapshotHead"]({
      repositoryAbsolutePath: repo.repoPath,
    })
    assert.equal(resolved, headOid)

    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: resolved,
    })
    assert.deepEqual(
      authors.personDbBaseline.persons.map((p) => p.canonicalName),
      ["Alice", "Bob"],
    )

    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: resolved,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })
    const appFile = analysis.fileStats.find((f) => f.path === "src/app.ts")
    assert.ok(appFile)
    assert.deepEqual(appFile.commitShas, new Set([firstOid, headOid]))
    assert.equal(appFile.insertions, 3)

    const blame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: resolved,
      personDbBaseline: authors.personDbBaseline,
      config: {},
      files: ["src/app.ts", "src/helper.ts"],
    })
    const appBlame = blame.fileBlames.find((b) => b.path === "src/app.ts")
    assert.ok(appBlame)
    assert.deepEqual(
      appBlame.lines.map((line) => [
        line.lineNumber,
        line.sha,
        line.authorName,
      ]),
      [
        [1, firstOid, "Alice"],
        [2, firstOid, "Alice"],
        [3, headOid, "Bob"],
      ],
    )
  })

  it("keeps main.ts and U+FEFF-prefixed main.ts distinct with their own histories and blame", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const plainPath = "main.ts"
    const bomPath = "\ufeffmain.ts"

    await stageTextBlob(repo, plainPath, "const plain = 1\nconst plain2 = 2\n")
    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Add plain main.ts",
      skipStage: true,
    })

    await stageTextBlob(
      repo,
      bomPath,
      "const bom = 1\nconst bom2 = 2\nconst bom3 = 3\n",
    )
    await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Add BOM-prefixed main.ts",
      skipStage: true,
    })

    await stageTextBlob(
      repo,
      bomPath,
      "const bom = 1\nconst bom2 = 2\nconst bom3 = 3\nconst bom4 = 4\nconst bom5 = 5\n",
    )
    const headOid = await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      message: "Extend BOM-prefixed main.ts",
      skipStage: true,
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })

    const alice = analysis.authorStats.find((a) => a.canonicalName === "Alice")
    const bob = analysis.authorStats.find((a) => a.canonicalName === "Bob")
    const carol = analysis.authorStats.find((a) => a.canonicalName === "Carol")
    assert.ok(alice && bob && carol)

    const plainStats = analysis.fileStats.find((f) => f.path === plainPath)
    const bomStats = analysis.fileStats.find((f) => f.path === bomPath)
    assert.ok(plainStats && bomStats)

    assert.equal(plainStats.commits, 1)
    assert.equal(plainStats.insertions, 2)
    assert.equal(plainStats.authorBreakdown.size, 1)
    assert.equal(plainStats.authorBreakdown.get(alice.personId)?.insertions, 2)

    assert.equal(bomStats.commits, 2)
    assert.equal(bomStats.insertions, 5)
    assert.equal(bomStats.authorBreakdown.size, 2)
    assert.equal(bomStats.authorBreakdown.has(alice.personId), false)
    assert.equal(bomStats.authorBreakdown.get(bob.personId)?.insertions, 3)
    assert.equal(bomStats.authorBreakdown.get(carol.personId)?.insertions, 2)

    const blame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
      files: [plainPath, bomPath],
    })
    const plainBlame = blame.fileBlames.find((b) => b.path === plainPath)
    const bomBlame = blame.fileBlames.find((b) => b.path === bomPath)
    assert.ok(plainBlame && bomBlame)

    assert.deepEqual(
      plainBlame.lines.map((line) => [line.authorName, line.content]),
      [
        ["Alice", "const plain = 1"],
        ["Alice", "const plain2 = 2"],
      ],
    )
    assert.deepEqual(
      bomBlame.lines.map((line) => [line.authorName, line.content]),
      [
        ["Bob", "const bom = 1"],
        ["Bob", "const bom2 = 2"],
        ["Bob", "const bom3 = 3"],
        ["Carol", "const bom4 = 4"],
        ["Carol", "const bom5 = 5"],
      ],
    )
  })

  it("keeps the line endings of a source file in Blame as they are", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    await stageTextBlob(repo, "src/endings.ts", "const a = 1\r\nconst b = 2\n")
    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Commit mixed CRLF and LF lines",
      skipStage: true,
    })

    await stageTextBlob(
      repo,
      "src/endings.ts",
      "const a = 1\r\nconst b = 2\nconst c = 3\r\n",
    )
    const headOid = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      message: "Append CRLF line",
      skipStage: true,
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })
    const blame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: {},
      files: ["src/endings.ts"],
    })

    assert.equal(blame.fileBlames.length, 1)
    assert.deepEqual(
      blame.fileBlames[0].lines.map((line) => [
        line.lineNumber,
        line.authorName,
        line.content,
      ]),
      [
        [1, "Alice", "const a = 1\r"],
        [2, "Alice", "const b = 2"],
        [3, "Bob", "const c = 3\r"],
      ],
    )
  })

  it("resolves Until and reads repo-wide history when top-level files match HEAD or the commit ID", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const firstCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-10T12:00:00+00:00",
      message: "Add top-level HEAD file and source",
      files: {
        HEAD: "not a git ref\n",
        "src/app.ts": "const a = 1\nconst b = 2\n",
      },
    })
    const secondCommit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-12T12:00:00+00:00",
      message: "Extend source",
      files: {
        "src/app.ts": "const a = 1\nconst b = 2\nconst c = 3\n",
      },
    })
    await repo.writeFile(secondCommit, "matches the analysed commit oid\n")

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const resolvedUntilFirst = await withTimeZone("UTC", () =>
      handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: repo.repoPath,
        until: "2026-01-10",
      }),
    )
    assert.equal(resolvedUntilFirst, firstCommit)

    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: secondCommit,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: secondCommit,
      personDbBaseline: authors.personDbBaseline,
      config: {},
    })

    const alice = analysis.authorStats.find((a) => a.canonicalName === "Alice")
    const bob = analysis.authorStats.find((a) => a.canonicalName === "Bob")
    assert.ok(alice && bob)
    assert.equal(alice.commits, 1)
    assert.equal(alice.insertions, 3)
    assert.equal(bob.commits, 1)
    assert.equal(bob.insertions, 1)
    assert.deepEqual(analysis.fileStats.map((f) => f.path).sort(), [
      "HEAD",
      "src/app.ts",
    ])
  })

  it("drops inherited GIT_ configuration variables in the isolated test port", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const headOid = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      message: "Add source file",
      files: { "src/app.ts": "const a = 1\nconst b = 2\nconst c = 3\n" },
    })

    const injected: Record<string, string> = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.bigFileThreshold",
      GIT_CONFIG_VALUE_0: "1",
      Git_Config_Parameters: "'core.bigFileThreshold=1'",
    }
    const previous = new Map<string, string | undefined>()
    for (const [key, value] of Object.entries(injected)) {
      previous.set(key, process.env[key])
      process.env[key] = value
    }

    try {
      const handlers = createRealAnalysisHandlers(repo.gitPort)
      const authors = await handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: headOid,
      })
      const analysis = await handlers["analysis.run"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: headOid,
        personDbBaseline: authors.personDbBaseline,
        config: {},
      })

      assert.equal(analysis.authorStats.length, 1)
      assert.equal(analysis.authorStats[0].insertions, 3)
      assert.equal(analysis.fileStats.length, 1)
      assert.equal(analysis.fileStats[0].insertions, 3)
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})

describe("analysis workflows against real Git: local days and commit rules", () => {
  it("counts a commit just after local midnight under its local day in snapshot, stats and daily activity", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const day14Commit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-14T15:00:00+01:00",
      message: "Afternoon on 14 Jan",
      files: { "src/app.ts": "const a = 1\nconst b = 2\n" },
    })
    // 2026-01-15 00:30 CET is 2026-01-14 23:30 UTC (previous UTC day).
    const afterMidnightCommit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-15T00:30:00+01:00",
      message: "Just after local midnight",
      files: { "src/app.ts": "const a = 1\nconst b = 2\nconst c = 3\n" },
    })

    await withTimeZone("Europe/Amsterdam", async () => {
      const handlers = createRealAnalysisHandlers(repo.gitPort)

      const resolvedDay14 = await handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: repo.repoPath,
        until: "2026-01-14",
      })
      assert.equal(resolvedDay14, day14Commit)

      const resolvedDay15 = await handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: repo.repoPath,
        until: "2026-01-15",
      })
      assert.equal(resolvedDay15, afterMidnightCommit)

      const authors = await handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolvedDay15,
      })
      const analysisDay15 = await handlers["analysis.run"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolvedDay15,
        personDbBaseline: authors.personDbBaseline,
        config: { since: "2026-01-15", until: "2026-01-15" },
      })

      assert.deepEqual(
        analysisDay15.authorStats.map((a) => [
          a.canonicalName,
          a.commits,
          a.insertions,
        ]),
        [["Bob", 1, 1]],
      )
      assert.equal(analysisDay15.fileStats.length, 1)
      assert.deepEqual(
        analysisDay15.fileStats[0].commitShas,
        new Set([afterMidnightCommit]),
      )
      assert.deepEqual(
        analysisDay15.authorDailyActivity.map((row) => [
          row.date,
          row.commits,
          row.insertions,
        ]),
        [["2026-01-15", 1, 1]],
      )
    })
  })

  it("includes both commits made on the Until day", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const morningCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-15T09:00:00+01:00",
      message: "Morning work",
      files: { "src/main.ts": "const a = 1\nconst b = 2\n" },
    })
    const afternoonCommit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-15T17:30:00+01:00",
      message: "Afternoon work",
      files: {
        "src/main.ts": "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\n",
      },
    })
    await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      date: "2026-01-16T08:00:00+01:00",
      message: "Next day work",
      files: {
        "src/main.ts":
          "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\nconst e = 5\n",
      },
    })

    await withTimeZone("Europe/Amsterdam", async () => {
      const handlers = createRealAnalysisHandlers(repo.gitPort)
      const resolved = await handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: repo.repoPath,
        until: "2026-01-15",
      })
      assert.equal(resolved, afternoonCommit)

      const authors = await handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolved,
      })
      const analysis = await handlers["analysis.run"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolved,
        personDbBaseline: authors.personDbBaseline,
        config: { until: "2026-01-15" },
      })

      const byAuthor = new Map(
        analysis.authorStats.map((a) => [a.canonicalName, a]),
      )
      assert.equal(byAuthor.get("Alice")?.commits, 1)
      assert.equal(byAuthor.get("Alice")?.insertions, 2)
      assert.equal(byAuthor.get("Bob")?.commits, 1)
      assert.equal(byAuthor.get("Bob")?.insertions, 2)
      assert.equal(byAuthor.has("Carol"), false)

      assert.equal(analysis.fileStats.length, 1)
      assert.deepEqual(
        analysis.fileStats[0].commitShas,
        new Set([morningCommit, afternoonCommit]),
      )
      assert.equal(analysis.fileStats[0].insertions, 4)
      assert.deepEqual(
        analysis.authorDailyActivity.map((row) => row.date),
        ["2026-01-15", "2026-01-15"],
      )
    })
  })

  it("keeps newer work when an older-dated commit sits on top of it and Since is set", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const marchCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-03-10T12:00:00+00:00",
      message: "March work",
      files: { "src/work.ts": "const m1 = 1\nconst m2 = 2\nconst m3 = 3\n" },
    })
    // Skewed clock commit dated in January on top of the March commit.
    const skewedHead = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-05T12:00:00+00:00",
      message: "Skewed older date",
      files: {
        "src/work.ts":
          "const m1 = 1\nconst m2 = 2\nconst m3 = 3\nconst j = 4\n",
      },
    })

    await withTimeZone("UTC", async () => {
      const handlers = createRealAnalysisHandlers(repo.gitPort)
      const authors = await handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: skewedHead,
      })
      const analysis = await handlers["analysis.run"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: skewedHead,
        personDbBaseline: authors.personDbBaseline,
        config: { since: "2026-03-01" },
      })

      assert.deepEqual(
        analysis.authorStats.map((a) => [
          a.canonicalName,
          a.commits,
          a.insertions,
        ]),
        [["Alice", 1, 3]],
      )
      assert.equal(analysis.fileStats.length, 1)
      assert.equal(analysis.fileStats[0].path, "src/work.ts")
      assert.deepEqual(analysis.fileStats[0].commitShas, new Set([marchCommit]))
      assert.equal(analysis.fileStats[0].insertions, 3)
      assert.deepEqual(
        analysis.authorDailyActivity.map((row) => [
          row.date,
          row.commits,
          row.insertions,
        ]),
        [["2026-03-10", 1, 3]],
      )
    })
  })

  it("keeps edits inside the date range for a renamed file whose rename lies outside the range", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-10T12:00:00+00:00",
      message: "Create original file",
      files: {
        "src/old.ts": "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\n",
      },
    })
    const inRangeEdit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-12T12:00:00+00:00",
      message: "Edit before rename",
      files: {
        "src/old.ts":
          "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\nconst e = 5\nconst f = 6\n",
      },
    })
    const renameHead = await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      date: "2026-01-20T12:00:00+00:00",
      message: "Rename after Until",
      deletes: ["src/old.ts"],
      files: {
        "src/new.ts":
          "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\nconst e = 5\nconst f = 6\n",
      },
    })

    await withTimeZone("UTC", async () => {
      const handlers = createRealAnalysisHandlers(repo.gitPort)
      const authors = await handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: renameHead,
      })
      const analysis = await handlers["analysis.run"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: renameHead,
        personDbBaseline: authors.personDbBaseline,
        config: { since: "2026-01-11", until: "2026-01-15" },
      })

      assert.deepEqual(
        analysis.authorStats.map((a) => [
          a.canonicalName,
          a.commits,
          a.insertions,
        ]),
        [["Bob", 1, 2]],
      )
      assert.equal(analysis.fileStats.length, 1)
      assert.equal(analysis.fileStats[0].path, "src/new.ts")
      assert.deepEqual(analysis.fileStats[0].commitShas, new Set([inRangeEdit]))
      assert.equal(analysis.fileStats[0].insertions, 2)
      assert.deepEqual(
        analysis.authorDailyActivity.map((row) => [
          row.date,
          row.commits,
          row.insertions,
        ]),
        [["2026-01-12", 1, 2]],
      )
    })
  })

  it("matches excluded revisions typed in capitals", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const firstCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-10T12:00:00+00:00",
      message: "Keep commit",
      files: { "src/main.ts": "const a = 1\nconst b = 2\n" },
    })
    const excludedByPrefix = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-11T12:00:00+00:00",
      message: "Exclude by uppercase prefix",
      files: { "src/main.ts": "const a = 1\nconst b = 2\nconst c = 3\n" },
    })
    const excludedByFullId = await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      date: "2026-01-12T12:00:00+00:00",
      message: "Exclude by full uppercase ID",
      files: {
        "src/main.ts": "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\n",
      },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: excludedByFullId,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: excludedByFullId,
      personDbBaseline: authors.personDbBaseline,
      config: {
        excludeRevisions: [
          excludedByPrefix.slice(0, 10).toUpperCase(),
          excludedByFullId.toUpperCase(),
        ],
      },
    })

    assert.deepEqual(
      analysis.authorStats.map((a) => [
        a.canonicalName,
        a.commits,
        a.insertions,
      ]),
      [["Alice", 1, 2]],
    )
    assert.equal(analysis.fileStats.length, 1)
    assert.deepEqual(analysis.fileStats[0].commitShas, new Set([firstCommit]))
    assert.equal(analysis.authorDailyActivity.length, 1)
    assert.equal(analysis.authorDailyActivity[0].commits, 1)
  })

  it("falls back to the newest commit with empty dated figures when Until 1969-12-30 precedes second 0 and a far-future commit", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "@0 +0000",
      message: "Epoch zero",
      files: { "src/main.ts": "const zero = 0\n" },
    })
    const futureHead = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2099-06-15T12:00:00+00:00",
      message: "Far future commit",
      files: { "src/main.ts": "const zero = 0\nconst future = 1\n" },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const resolved = await handlers["analysis.resolveSnapshotHead"]({
      repositoryAbsolutePath: repo.repoPath,
      until: "1969-12-30",
    })
    assert.equal(resolved, futureHead)

    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: resolved,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: resolved,
      personDbBaseline: authors.personDbBaseline,
      config: { until: "1969-12-30" },
    })

    assert.deepEqual(analysis.authorStats, [])
    assert.deepEqual(analysis.fileStats, [])
    assert.deepEqual(analysis.authorDailyActivity, [])
  })

  it("analyses and counts the repeated-hour commit at 1289100382 in America/St_Johns for Until 2010-11-06", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const olderCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "@1289000000 +0000",
      message: "Earlier day",
      files: { "src/main.ts": "const a = 1\nconst b = 2\n" },
    })
    const repeatedHourCommit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "@1289100382 +0000",
      message: "Repeated hour on 6 November 2010",
      files: {
        "src/main.ts":
          "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\nconst e = 5\n",
      },
    })

    await withTimeZone("America/St_Johns", async () => {
      const handlers = createRealAnalysisHandlers(repo.gitPort)
      const resolved = await handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: repo.repoPath,
        until: "2010-11-06",
      })
      assert.equal(resolved, repeatedHourCommit)

      const authors = await handlers["analysis.readRepositoryAuthors"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolved,
      })
      const analysis = await handlers["analysis.run"]({
        repositoryAbsolutePath: repo.repoPath,
        snapshotCommitOid: resolved,
        personDbBaseline: authors.personDbBaseline,
        config: { until: "2010-11-06" },
      })

      const bob = analysis.authorStats.find((a) => a.canonicalName === "Bob")
      assert.ok(bob)
      assert.equal(bob.commits, 1)
      assert.equal(bob.insertions, 3)

      assert.equal(analysis.fileStats.length, 1)
      assert.deepEqual(
        analysis.fileStats[0].commitShas,
        new Set([olderCommit, repeatedHourCommit]),
      )
      assert.equal(analysis.fileStats[0].insertions, 5)

      const bobDaily = analysis.authorDailyActivity.filter(
        (row) => row.personId === bob.personId,
      )
      assert.deepEqual(
        bobDaily.map((row) => [row.date, row.commits, row.insertions]),
        [["2010-11-06", 1, 3]],
      )
    })
  })
})

describe("analysis workflows against real Git: file rules, Subfolder and excluded author Age", () => {
  it("keeps the file list, figures and Blame aligned for subfolder, extension, file pattern and dotfiles", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-10T12:00:00+00:00",
      message: "Add source file",
      files: { "src/app.ts": "const a = 1\nconst b = 2\nconst c = 3\n" },
    })
    await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-11T12:00:00+00:00",
      message: "Add dotfile with ts extension",
      files: { "src/.hidden.ts": "export const h1 = 1\nexport const h2 = 2\n" },
    })
    await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      date: "2026-01-12T12:00:00+00:00",
      message: "Add excluded pattern file",
      files: {
        "src/generated.ts": "const g1 = 1\nconst g2 = 2\nconst g3 = 3\n",
      },
    })
    await repo.commit({
      authorName: "Dana",
      authorEmail: "dana@example.test",
      date: "2026-01-13T12:00:00+00:00",
      message: "Add markdown file inside subfolder",
      files: { "src/notes.md": "# Notes\nLine 2\n" },
    })
    await repo.commit({
      authorName: "Eve",
      authorEmail: "eve@example.test",
      date: "2026-01-14T12:00:00+00:00",
      message: "Add env dotfile inside subfolder",
      files: { "src/.env": "KEY=1\nOTHER=2\n" },
    })
    const headOid = await repo.commit({
      authorName: "Frank",
      authorEmail: "frank@example.test",
      date: "2026-01-15T12:00:00+00:00",
      message: "Add file outside subfolder",
      files: { "other/outside.ts": "const out = 1\nconst out2 = 2\n" },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })

    const tsConfig = {
      subfolder: "src",
      extensions: ["ts"],
      includeFiles: ["*.ts"],
      excludeFiles: ["generated.ts"],
    }
    const tsAnalysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: tsConfig,
    })
    const tsBlame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: tsConfig,
      files: ["app.ts", ".hidden.ts", "generated.ts", "notes.md", ".env"],
    })

    assert.deepEqual(tsAnalysis.fileStats.map((file) => file.path).sort(), [
      ".hidden.ts",
      "app.ts",
    ])
    assert.deepEqual(tsBlame.fileBlames.map((file) => file.path).sort(), [
      ".hidden.ts",
      "app.ts",
    ])
    assert.deepEqual(tsBlame.fileSummaries.map((file) => file.path).sort(), [
      ".hidden.ts",
      "app.ts",
    ])
    assert.deepEqual(
      tsAnalysis.authorStats
        .map((author) => [
          author.canonicalName,
          author.commits,
          author.insertions,
        ])
        .sort(),
      [
        ["Alice", 1, 3],
        ["Bob", 1, 2],
      ],
    )
    assert.deepEqual(
      tsBlame.authorSummaries
        .map((author) => [author.canonicalName, author.lines])
        .sort(),
      [
        ["Alice", 3],
        ["Bob", 2],
      ],
    )

    // A dotfile whose name starts with a dot and has no second dot (.env)
    // matches identically across file list, figures and Blame too.
    const envConfig = {
      subfolder: "src",
      extensions: ["env"],
      includeFiles: ["*"],
    }
    const envAnalysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: envConfig,
    })
    const envBlame = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: envConfig,
      files: ["app.ts", ".hidden.ts", "generated.ts", "notes.md", ".env"],
    })

    assert.deepEqual(
      envAnalysis.fileStats.map((file) => file.path),
      [".env"],
    )
    assert.deepEqual(
      envBlame.fileBlames.map((file) => file.path),
      [".env"],
    )
    assert.deepEqual(
      envAnalysis.authorStats.map((author) => [
        author.canonicalName,
        author.insertions,
      ]),
      [["Eve", 2]],
    )
    assert.deepEqual(
      envBlame.authorSummaries.map((author) => [
        author.canonicalName,
        author.lines,
      ]),
      [["Eve", 2]],
    )
  })

  it("handles a subfolder typed as ./src across file list, figures and Blame", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-10T12:00:00+00:00",
      message: "Add source file",
      files: { "src/main.ts": "const a = 1\nconst b = 2\n" },
    })
    await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: "2026-01-11T12:00:00+00:00",
      message: "Extend source file",
      files: { "src/main.ts": "const a = 1\nconst b = 2\nconst c = 3\n" },
    })
    const headOid = await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      date: "2026-01-12T12:00:00+00:00",
      message: "Add outside file",
      files: { "docs/guide.ts": "const d = 1\nconst d2 = 2\n" },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
    })

    const withDotSlash = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: { subfolder: "./src" },
    })
    const withPlain = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: { subfolder: "src" },
    })

    assert.deepEqual(withDotSlash, withPlain)
    assert.deepEqual(
      withDotSlash.fileStats.map((file) => file.path),
      ["main.ts"],
    )
    assert.deepEqual(
      withDotSlash.authorStats
        .map((author) => [author.canonicalName, author.insertions])
        .sort(),
      [
        ["Alice", 2],
        ["Bob", 1],
      ],
    )

    const blameDotSlash = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: { subfolder: "./src" },
      files: ["main.ts"],
    })
    const blamePlain = await handlers["analysis.blame"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: headOid,
      personDbBaseline: authors.personDbBaseline,
      config: { subfolder: "src" },
      files: ["main.ts"],
    })

    assert.deepEqual(blameDotSlash, blamePlain)
    assert.deepEqual(
      blameDotSlash.fileBlames.map((file) => file.path),
      ["main.ts"],
    )
    assert.deepEqual(
      blameDotSlash.authorSummaries
        .map((author) => [author.canonicalName, author.lines])
        .sort(),
      [
        ["Alice", 2],
        ["Bob", 1],
      ],
    )
  })

  it("sets a file's Age to the newest remaining commit when an excluded author made the newest change", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const aliceTimestamp = 1_768_046_400 // 2026-01-10T12:00:00+00:00
    const bobTimestamp = 1_768_219_200 // 2026-01-12T12:00:00+00:00
    const carolTimestamp = 1_768_910_400 // 2026-01-20T12:00:00+00:00

    const aliceCommit = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: `@${aliceTimestamp} +0000`,
      message: "Alice starts main.ts",
      files: { "src/main.ts": "const a = 1\nconst b = 2\n" },
    })
    const bobCommit = await repo.commit({
      authorName: "Bob",
      authorEmail: "bob@example.test",
      date: `@${bobTimestamp} +0000`,
      message: "Bob extends main.ts",
      files: {
        "src/main.ts": "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\n",
      },
    })
    const carolCommit = await repo.commit({
      authorName: "Carol",
      authorEmail: "carol@example.test",
      date: `@${carolTimestamp} +0000`,
      message: "Excluded author makes newest edit",
      files: {
        "src/main.ts":
          "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\nconst e = 5\nconst f = 6\nconst g = 7\n",
        "src/carol-only.ts": "export const onlyCarol = true\n",
      },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const authors = await handlers["analysis.readRepositoryAuthors"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: carolCommit,
    })
    const analysis = await handlers["analysis.run"]({
      repositoryAbsolutePath: repo.repoPath,
      snapshotCommitOid: carolCommit,
      personDbBaseline: authors.personDbBaseline,
      config: { excludeAuthors: ["Carol"] },
    })

    assert.deepEqual(
      analysis.authorStats
        .map((author) => [
          author.canonicalName,
          author.commits,
          author.insertions,
        ])
        .sort(),
      [
        ["Alice", 1, 2],
        ["Bob", 1, 2],
      ],
    )
    assert.equal(analysis.fileStats.length, 1)
    const [mainFile] = analysis.fileStats
    assert.equal(mainFile.path, "src/main.ts")
    assert.equal(mainFile.commits, 2)
    assert.equal(mainFile.insertions, 4)
    assert.equal(mainFile.deletions, 0)
    assert.equal(mainFile.lastModified, bobTimestamp)
    assert.deepEqual(mainFile.commitShas, new Set([aliceCommit, bobCommit]))
    assert.equal(mainFile.authorBreakdown.size, 2)
  })

  it("refuses a negated commit reference such as ^HEAD during snapshot resolution", async (t) => {
    const repo = await createTestGitRepo()
    t.after(() => repo.cleanup())

    const headOid = await repo.commit({
      authorName: "Alice",
      authorEmail: "alice@example.test",
      date: "2026-01-10T12:00:00+00:00",
      message: "Initial commit",
      files: { "src/main.ts": "export const value = 1\n" },
    })

    const handlers = createRealAnalysisHandlers(repo.gitPort)
    const resolved = await handlers["analysis.resolveSnapshotHead"]({
      repositoryAbsolutePath: repo.repoPath,
      asOfCommit: "HEAD",
    })
    assert.equal(resolved, headOid)

    await assert.rejects(
      handlers["analysis.resolveSnapshotHead"]({
        repositoryAbsolutePath: repo.repoPath,
        asOfCommit: "^HEAD",
      }),
      (error: unknown) =>
        isAppError(error) &&
        error.type === "provider" &&
        error.provider === "git" &&
        error.operation === "rev-parse" &&
        error.retryable === false,
    )
  })
})
