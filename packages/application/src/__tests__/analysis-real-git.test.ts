import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { describe, it } from "node:test"
import { isAppError } from "@repo-edu/application-contract"
import {
  createRealAnalysisHandlers,
  createTestGitRepo,
} from "./analysis-real-git-helpers.js"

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
    const resolvedUntilFirst = await handlers["analysis.resolveSnapshotHead"]({
      repositoryAbsolutePath: repo.repoPath,
      until: "2026-01-10",
    })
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
})
