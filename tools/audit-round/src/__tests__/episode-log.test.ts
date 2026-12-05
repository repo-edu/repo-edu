import assert from "node:assert/strict"
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { computeEpisode, readEpisode } from "../episode.js"
import { readLog } from "../episode-log.js"
import { areas, bullet, ratings } from "./episode-fixture.js"
import { commitFixture } from "./round-fixture.js"

test("Git supplies complete bodies, unusual touched paths and both sides of renames", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "episode-log-"))
  try {
    const first = await commitFixture(
      cwd,
      "example/init ath: start",
      "2026-10-30T00:20:39+01:00",
    )
    const name = 'odd\tname\n".md'
    // Git can store names that the host filesystem cannot create.
    const { stdout: blob } = await execa(
      "git",
      ["hash-object", "-w", "--stdin"],
      {
        cwd,
        input: "# Contents\n",
      },
    )
    const { stdout: tree } = await execa("git", ["mktree", "-z"], {
      cwd,
      input: `100644 blob ${blob}\t${name}\0`,
    })
    const { stdout: added } = await execa(
      "git",
      ["commit-tree", tree, "-p", "HEAD"],
      {
        cwd,
        input: `example/plan-audit ath growth-none C1: add\n\n- C [field:missing] [section:decisions] ${ratings} Correct: it.\n`,
      },
    )
    await execa("git", ["update-ref", "HEAD", added], { cwd })
    await writeFile(join(cwd, "example.md"), "# Contents\n")
    await execa("git", ["add", "-A"], { cwd })
    await commitFixture(cwd, "example/settle ath: name")
    await rename(join(cwd, "example.md"), join(cwd, "example-widen.md"))
    await execa("git", ["add", "-A"], { cwd })
    await commitFixture(cwd, "example/plan-audit ath clean: reopen")
    await commitFixture(cwd, "example/ready: empty")
    const log = await readLog(cwd)
    assert.equal(log.length, 5)
    assert.ok(log[4].sha.startsWith(first))
    assert.equal(log[4].committedAt, "2026-10-30T00:20:39+01:00")
    assert.deepEqual(log[0].files, [])
    assert.deepEqual(log[2].renames, [{ from: name, to: "example.md" }])
    assert.deepEqual(log[2].files, [name, "example.md"])
    assert.match(log[3].body, /\[section:decisions\]/)
    const data = computeEpisode(log, "plan", "example", areas)
    assert.equal(
      data.commits.find((commit) => commit.sha === log[1].sha)?.windowStart,
      "widening",
    )
    assert.deepEqual(data.tokens.sections, { decisions: 1 })

    // The running process must see model edits made by a fix before the next glance.
    await writeFile(join(cwd, "code.ts"), "content")
    await execa("git", ["add", "."], { cwd })
    await commitFixture(
      cwd,
      `example/impl-audit-1 oth growth-none c1 fix(x): code\n\n${bullet()}`,
    )
    const modelDirectory = join(cwd, "tools/architecture-check/src")
    await mkdir(modelDirectory, { recursive: true })
    const writeModel = (ids: readonly string[]) =>
      writeFile(
        join(modelDirectory, "area-model.json"),
        JSON.stringify({
          schemaVersion: 1,
          areas: ids.map((id) => ({
            id,
            kind: "partition",
            name: id,
            members: [{ type: "pattern", path: "^src/" }],
            ...(id === "area-a" ? {} : { splitFrom: "area-a" }),
          })),
        }),
      )
    await writeModel(["area-a"])
    const before = await readEpisode(cwd, "repo-edu", "example", cwd)
    assert.deepEqual(before.commits[0].findings[0].areas, ["area-a"])
    await writeModel(["child-a", "child-b"])
    const after = await readEpisode(cwd, "repo-edu", "example", cwd)
    assert.deepEqual(after.commits[0].findings[0].areas, ["child-a", "child-b"])
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
