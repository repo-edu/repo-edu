import assert from "node:assert/strict"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { planRepositoryPrefix } from "../commit-target.js"
import { writeRoundData } from "../round-data-files.js"
import { runCommand, singleAuditorSettings } from "./configured-runner.js"
import { watchRoundDataFixture } from "./episode-fixture.js"
import { commitFixture, shortCommit } from "./git-fixture.js"
import { roundFixture } from "./round-fixture.js"

for (const working of ["repo-edu", "plan"] as const) {
  test(`episode at ${working} prints shared evidence and resolves stems and explicit anchors without writes`, async (t) => {
    const f = await roundFixture(
      t,
      "codex",
      working,
      false,
      null,
      false,
      working,
    )
    const root = f.repoRoot
    const facade = await commitFixture(
      f.planRoot,
      "facade/init ath: commit-shaped plan stem",
    )
    const older = await commitFixture(
      root,
      "older/impl-1 oth docs(x): older topic",
    )
    await execa("git", ["tag", "facade.md", older], { cwd: root })
    await commitFixture(root, "oth docs(x): unstemmed anchor")
    const unstemmed = (await execa("git", ["rev-parse", "HEAD"], { cwd: root }))
      .stdout
    const nextDay = Math.floor(Date.now() / 1000) + 86_400
    const newest = await commitFixture(
      root,
      "newest/impl-1 oth docs(x): newest topic",
      `@${nextDay} +0000`,
    )
    const planNewest = await commitFixture(
      f.planRoot,
      "planning/plan-audit oth clean: newest planning topic",
      `@${nextDay + (working === "plan" ? -1 : 1)} +0000`,
    )
    await commitFixture(
      f.planRoot,
      "oth docs(x): unrelated",
      `@${nextDay + 2} +0000`,
    )
    const before = await Promise.all(
      [f.repoRoot, f.planRoot, f.options.cacheRoot].map((path) =>
        readdir(path, { recursive: true }),
      ),
    )
    const invokePage = async (
      target: string | undefined,
      first = 1,
      last = 100_000,
    ) => {
      f.visible.length = 0
      assert.equal(
        await runCommand(
          [
            "episode",
            ...(target === undefined ? [] : [target]),
            "--lines",
            `${first}-${last}`,
          ],
          f.runtime,
          f.options,
        ),
        0,
        f.errors.join("\n"),
      )
      const [heading, ...lines] = f.visible.join("\n").split("\n")
      const match = /^Evidence lines (none|\d+-\d+) of (\d+)\.$/.exec(heading)
      assert.ok(match, heading)
      return {
        returned: match[1],
        total: Number(match[2]),
        lines,
      }
    }
    const invoke = async (target?: string) => {
      const page = await invokePage(target)
      return JSON.parse(page.lines.join("\n"))
    }
    const topic = (evidence: {
      repositories: readonly { readonly topic: string | null }[]
    }) => evidence.repositories[0]?.topic
    assert.equal(
      topic(await invoke()),
      working === "plan" ? "newest" : "planning",
    )
    const planAnchor = await invoke(planNewest)
    assert.equal(topic(planAnchor), "planning")
    assert.ok(
      planAnchor.repositories
        .find((entry: { repository: string }) => entry.repository === "plan")
        .anchor.startsWith(planNewest),
    )
    const stem = await invoke("example")
    assert.equal(topic(stem), "example")
    assert.equal(stem.repositories.length, 2)
    for (const target of ["example.md", "example-widen", "example-widen.md"])
      assert.deepEqual(await invoke(target), stem)
    const named = await invoke("facade.md")
    assert.equal(topic(named), "facade")
    assert.ok(
      named.repositories
        .find((entry: { repository: string }) => entry.repository === "plan")
        .commits.some((commit: { sha: string }) =>
          commit.sha.startsWith(facade),
        ),
    )
    const anchored = await invoke(older)
    assert.equal(topic(anchored), "older")
    assert.ok(
      anchored.repositories
        .find(
          (entry: { repository: string }) => entry.repository === "repo-edu",
        )
        .anchor.startsWith(older),
    )
    const fallback = await invoke("HEAD-1")
    assert.equal(topic(fallback), "newest")
    assert.equal(
      fallback.repositories.find(
        (entry: { repository: string }) => entry.repository === "repo-edu",
      ).anchor,
      unstemmed.slice(0, 6),
    )
    const head = await invoke("HEAD")
    assert.ok(
      head.repositories
        .find(
          (entry: { repository: string }) => entry.repository === "repo-edu",
        )
        .head.startsWith(newest),
    )
    const exampleAnchor = await invoke(f.heads[working])
    for (const entry of exampleAnchor.repositories)
      assert.ok(
        entry.anchor.startsWith(
          f.heads[entry.repository as keyof typeof f.heads],
        ),
      )

    const whole = await invokePage("example")
    assert.equal(whole.returned, `1-${whole.total}`)
    const wholeLines = whole.lines
    const first = await invokePage("example", 1, 2)
    assert.equal(first.returned, "1-2")
    assert.deepEqual(first.lines, wholeLines.slice(0, 2))
    const middleStart = Math.floor(whole.total / 2)
    const middle = await invokePage("example", middleStart, middleStart + 1)
    assert.equal(middle.returned, `${middleStart}-${middleStart + 1}`)
    assert.deepEqual(
      middle.lines,
      wholeLines.slice(middleStart - 1, middleStart + 1),
    )
    const last = await invokePage("example", whole.total - 1, whole.total + 20)
    assert.equal(last.returned, `${whole.total - 1}-${whole.total}`)
    assert.deepEqual(last.lines, wholeLines.slice(-2))
    const outside = await invokePage(
      "example",
      whole.total + 1,
      whole.total + 20,
    )
    assert.equal(outside.returned, "none")
    assert.deepEqual(outside.lines, [])

    assert.deepEqual(
      await Promise.all(
        [f.repoRoot, f.planRoot, f.options.cacheRoot].map((path) =>
          readdir(path, { recursive: true }),
        ),
      ),
      before,
    )

    const stale = await invoke("example")
    const freshHead = await commitFixture(
      root,
      "example/impl-2 oth docs(audit-round): refresh evidence",
    )
    const afterCommit = await Promise.all(
      [f.repoRoot, f.planRoot, f.options.cacheRoot].map((path) =>
        readdir(path, { recursive: true }),
      ),
    )
    const fresh = await invoke("example")
    assert.notEqual(
      fresh.repositories.find(
        (entry: { repository: string }) => entry.repository === "repo-edu",
      ).head,
      stale.repositories.find(
        (entry: { repository: string }) => entry.repository === "repo-edu",
      ).head,
    )
    assert.equal(
      fresh.repositories.find(
        (entry: { repository: string }) => entry.repository === "repo-edu",
      ).head,
      freshHead.slice(0, 6),
    )
    for (const target of ["HEAD-999999999", "HEAD-nope", "f".repeat(40)]) {
      f.visible.length = 0
      f.errors.length = 0
      assert.equal(
        await runCommand(
          ["episode", target, "--lines", "1-200"],
          f.runtime,
          f.options,
        ),
        1,
      )
      assert.match(
        f.errors.join("\n"),
        new RegExp(`Cannot resolve episode commit reference: ${target}`),
      )
      assert.deepEqual(f.visible, [])
    }
    assert.deepEqual(
      await Promise.all(
        [f.repoRoot, f.planRoot, f.options.cacheRoot].map((path) =>
          readdir(path, { recursive: true }),
        ),
      ),
      afterCommit,
    )
    await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
      code: "ENOENT",
    })
  })
}

test("a plan-prefixed commit round keeps the typed prefix in its audit arguments", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  const reference = `${planRepositoryPrefix}HEAD-2..HEAD`
  let startingHead = f.heads.plan
  for (const n of [1, 2])
    startingHead = await commitFixture(f.planRoot, `Plan fixture ${n}`)
  const label = `${await shortCommit(f.planRoot, "HEAD~2")}..${await shortCommit(f.planRoot, "HEAD")}`
  const full = async (revision: string) =>
    (await execa("git", ["rev-parse", revision], { cwd: f.planRoot })).stdout
  const commits = await Promise.all(["HEAD~2", "HEAD~1", "HEAD"].map(full))

  assert.equal(
    await runCommand(["round-commits", reference], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )

  const { log, markdown, transcript } = await f.records()
  assert.ok(
    log.includes(
      `Phase arguments (JSON array): ${JSON.stringify([f.report, { repository: "plan", references: [reference], startingHead, commits, shortReferences: [label], originalCommits: commits }])}`,
    ),
  )
  assert.equal(
    markdown.split("\n")[0],
    `# Commit audit of ${reference} (round 1)`,
  )
  assert.ok(basename(transcript).startsWith(`commit-${label}-01-1-round.`))
})

test("a two-repo commit round passes parsed groups and joins their labels", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  const references = ["HEAD", `${planRepositoryPrefix}HEAD`] as const
  // Read before the run, because the round's clean record moves a head.
  const repoCommit = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout
  const planCommit = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })
  ).stdout

  assert.equal(
    await runCommand(["round-commits", ...references], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )

  const { log, markdown, transcript } = await f.records()
  const groups = [
    {
      repository: "repo-edu",
      references: ["HEAD"],
      startingHead: f.heads["repo-edu"],
      commits: [repoCommit],
      shortReferences: [f.heads["repo-edu"].slice(0, 6)],
      originalCommits: [repoCommit],
    },
    {
      repository: "plan",
      references: [`${planRepositoryPrefix}HEAD`],
      startingHead: f.heads.plan,
      commits: [planCommit],
      shortReferences: [f.heads.plan.slice(0, 6)],
      originalCommits: [planCommit],
    },
  ]
  assert.ok(
    log.includes(
      `Phase arguments (JSON array): ${JSON.stringify([f.report, ...groups])}`,
    ),
  )
  assert.equal(
    markdown.split("\n")[0],
    `# Commit audit of ${references.join(" ")} (round 1)`,
  )
  assert.ok(
    basename(transcript).startsWith(
      `commit-${f.heads["repo-edu"].slice(0, 6)}+${f.heads.plan.slice(0, 6)}-01-1-round.`,
    ),
  )
})

test("episode loads archived round data for closed plans and returns empty round data for non-plan topics", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    false,
    "repo-edu",
  )
  const closedCommit = await commitFixture(
    f.planRoot,
    "closed-topic/closed oth: archive closed-topic",
  )
  const archiveFolder = join(f.planRoot, "archive", "closed-topic")
  await mkdir(archiveFolder, { recursive: true })
  await writeFile(join(archiveFolder, "plan.md"), "# Closed topic\n")
  const basePlanRound = watchRoundDataFixture().planning?.[0]?.lanes[0]
  assert.ok(basePlanRound)
  const archivedRound = {
    ...basePlanRound,
    target: "closed-topic-plan-audit",
    round: 2,
    auditorIndex: undefined,
  }
  writeRoundData(
    join(archiveFolder, "closed-topic-plan-rounds.json"),
    archivedRound,
  )

  const readEpisode = async (target: string) => {
    f.visible.length = 0
    f.errors.length = 0
    assert.equal(
      await runCommand(
        ["episode", target, "--lines", "1-10000"],
        f.runtime,
        f.options,
      ),
      0,
      f.errors.join("\n"),
    )
    const [, ...lines] = f.visible.join("\n").split("\n")
    return JSON.parse(lines.join("\n"))
  }

  for (const target of ["closed-topic", closedCommit]) {
    const view = await readEpisode(target)
    assert.equal(view.roundData.planning?.length, 1)
    assert.equal(view.roundData.planning[0].target, "closed-topic-plan-audit")
    assert.equal(view.roundData.planning[0].round, 2)
    assert.deepEqual(
      view.roundData.planning[0].findings.map(
        (finding: { outcome: string; title: string }) => ({
          outcome: finding.outcome,
          title: finding.title,
        }),
      ),
      [{ outcome: "dropped", title: "Dropped finding" }],
    )
  }

  const nonPlan = await readEpisode("commit-abcdef")
  assert.deepEqual(nonPlan.roundData, {})
})
