import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import {
  computeChainEpisode,
  computeEpisode,
  joinedEpisode,
  readChainEpisode,
} from "../episode.js"
import type { LogCommit } from "../episode-log.js"
import type { CommitRoundData } from "../round-data.js"
import { groupRoundEntries, writeRoundData } from "../round-data-files.js"
import {
  areas,
  bullet,
  commit,
  correction,
  episode,
  history,
  ratings,
} from "./episode-fixture.js"
import { commitFixture } from "./git-fixture.js"
import { commitEntry } from "./round-data-fixture.js"

test("membership admits only touched-file rework after the anchor", () => {
  const log = history(
    commit("oth growth-none c1 fix(x): rework", bullet()),
    commit("oth growth-none c1 fix(x): unrelated", bullet(), ["other.ts"]),
    commit("example/impl-audit-all old C1: older subject", bullet()),
    commit("example/impl-1 ath feat(x): earlier step", "", ["src/b.ts"]),
  )
  const before = {
    ...correction(),
    sha: "before",
    subject: "oth growth-none c1 fix(x): before the anchor",
  }
  const data = episode([...log, before])
  assert.deepEqual(
    data.commits.map((c) => c.sha),
    ["c00005", "c00003", "c00002", "c00001"],
  )
  assert.deepEqual(data.commits[2].files, ["src/b.ts"])
  assert.equal(data.commits[1].parsed, null)
  assert.equal(data.tokens.reach.developer, 2)
})

test("joined evidence keeps both heads and applies an explicit anchor only in its own repository", () => {
  const logs = {
    "repo-edu": history(correction(), correction()),
    plan: history(
      commit(
        "example/plan-audit ath growth-none C1: change",
        `- C [field:missing] [section:decisions] ${ratings} Correct: it.`,
        ["example.md"],
      ),
    ),
  }
  const data = joinedEpisode(logs, "example", areas, {
    repository: "repo-edu",
    sha: "c00002",
  })
  const [plan, code] = data.repositories
  assert.equal(data.topic, "example")
  assert.equal(plan.head, "c00002")
  assert.equal(plan.anchor, "c00001")
  assert.equal(code.head, "c00003")
  assert.equal(code.anchor, "c00002")
  assert.equal(code.commits.length, 2)
  assert.equal(plan.tokens.sections.decisions, 1)
  assert.throws(
    () => computeEpisode(logs.plan, "plan", "example", areas, "missing"),
    /anchor.*not on/,
  )
  const absent = computeEpisode(logs.plan, "plan", "other", areas)
  assert.equal(absent.anchor, null)
  assert.deepEqual(absent.commits, [])
})

test("subject totals still validate findings without per-commit duplicate facts", () => {
  const mixed = commit(
    "oth pruning-high !B1C1a1d1 redesign(x): reshape",
    [
      bullet("area:area-a", "A"),
      bullet("area:area-a", "B", ratings.replace("developer", "end-user")),
      bullet(
        "area:area-b",
        "C",
        ratings.replace(
          "[reach:developer] [rarity:ordinary]",
          "[reach:end-user] [rarity:rare] [harm:low]",
        ),
      ),
      bullet("area:area-b", "D"),
    ].join("\n"),
  )
  const data = episode(history(mixed))
  assert.equal(data.commits[0].unreadable, null)
  assert.equal("loose" in data.commits[0], false)
  assert.equal("trajectory" in data.commits[0], false)
  assert.equal("tokens" in data.commits[0], false)
  assert.equal(data.commits[0].windowStart, "redesign")
  for (const field of ["artifacts", "unreadable", "windowStarts"])
    assert.equal(field in data, false, field)
  const broken = episode(history({ ...mixed, body: "- [A] Missing tokens." }))
  assert.match(broken.commits[0].unreadable ?? "", /finding bullet/)
  assert.deepEqual(broken.commits[0].findings, [])
  assert.deepEqual(broken.tokens.areas, {})
})

test("joined totals and repeated growth include findings from both repositories", () => {
  const tokens = ratings.replace(
    "growth-pattern:none",
    "growth-pattern:recurrence",
  )
  const data = joinedEpisode(
    {
      "repo-edu": history(
        commit(
          "oth growth-none c1 fix(x): code",
          bullet("area:area-a", "C", tokens),
        ),
      ),
      plan: history(
        commit(
          "example/plan-audit ath growth-none C1: plan",
          `- C [field:missing] [section:decisions] ${tokens} Correct: it.`,
        ),
      ),
    },
    "example",
    areas,
  )
  assert.equal(data.tokens.growthPattern.recurrence, 2)
  assert.deepEqual(data.growthPatterns, [
    { label: "recurrence", commits: ["repo-edu@c00002", "plan@c00002"] },
  ])
})

test("each finding resolves current, split and unknown areas while all other tokens still count", () => {
  const body = [
    bullet(
      "area:area-a",
      "C",
      "[cover:cover-x] [growth-pattern:recurrence,ownership] [reach:end-user] [rarity:rare] [harm:low] [complexity:low]",
    ),
    bullet("area:retired", "C"),
    bullet("area:missing", "D"),
  ].join("\n")
  const data = episode(
    history(commit("oth growth-none C1c1d1 fix(x): findings", body)),
  )
  const findings = data.commits[0].findings
  assert.deepEqual(
    findings.map((f) => f.areas),
    [["area-a"], ["child-a", "child-b"], []],
  )
  assert.deepEqual(
    findings.map((f) => f.location.value),
    ["area-a", "retired", "missing"],
  )
  assert.equal("unresolved" in findings[2], false)
  assert.deepEqual(data.tokens, {
    growthPattern: { recurrence: 1, ownership: 1, none: 2 },
    reach: { "end-user": 1, developer: 2 },
    rarity: { rare: 1, ordinary: 2 },
    harm: { low: 1 },
    complexity: { low: 1, none: 2 },
    sections: {},
    areas: { "area-a": 1, "child-a": 1, "child-b": 1 },
    covers: { "cover-x": 1 },
  })
  assert.match(findings[2].text, /Missing|Correct/)
  const currentWins = computeEpisode(
    history(correction("retired")),
    "repo-edu",
    "example",
    [...areas, { id: "retired", kind: "partition" }],
  )
  assert.deepEqual(currentWins.commits[0].findings[0].areas, ["retired"])
})

test("run evidence counts distinct graded commits including off-plan and D-only work", () => {
  const tokens =
    "[growth-pattern:recurrence] [reach:developer] [rarity:ordinary] [complexity:medium]"
  const repeated = commit(
    "oth growth-none d2 docs(x): wording",
    [
      bullet("area:area-a", "D", tokens),
      bullet("area:area-a", "D", tokens),
    ].join("\n"),
  )
  const data = episode(history(repeated, repeated))
  assert.deepEqual(data.runs.growthPatterns, [
    { label: "recurrence", commits: ["c00002", "c00003"] },
  ])
  assert.deepEqual(data.runs.complexity, [["c00002", "c00003"]])
  assert.equal(data.tokens.growthPattern.recurrence, 4)
  assert.deepEqual(episode(history(repeated)).runs.growthPatterns, [])
})

test("complexity runs include every rating but an end-user harm with ordinary rarity, and positive levels only", () => {
  for (const rating of [
    "[reach:developer] [rarity:ordinary]",
    "[reach:developer] [rarity:extremely-rare] [harm:high]",
    "[reach:end-user] [rarity:rare] [harm:low]",
    "[reach:end-user] [rarity:very-rare] [harm:medium]",
    "[reach:end-user] [rarity:ordinary]",
  ]) {
    for (const complexity of [
      "low",
      "medium",
      "high",
      "none",
      "minus-low",
      "minus-medium",
      "minus-high",
    ]) {
      const c = commit(
        "oth growth-none C1 fix(x): trade",
        bullet(
          "area:area-a",
          "C",
          `[growth-pattern:none] ${rating} [complexity:${complexity}]`,
        ),
      )
      const data = episode(history(c, c))
      const eligible =
        rating !== "[reach:end-user] [rarity:ordinary]" &&
        ["low", "medium", "high"].includes(complexity)
      assert.equal(
        data.runs.complexity.length,
        eligible ? 1 : 0,
        `${rating}/${complexity}`,
      )
      assert.deepEqual(data.runs.growthPatterns, [])
    }
  }
  const c = commit(
    "oth growth-none c1 fix(x): trade",
    bullet(
      "area:area-a",
      "C",
      ratings.replace("complexity:none", "complexity:high"),
    ),
  )
  assert.deepEqual(episode(history(c, correction(), c)).runs.complexity, [])
  const broken = commit(
    "oth growth-none c1 fix(x): unreadable",
    "- [C] [area:area-a] Old tokens.",
  )
  assert.deepEqual(episode(history(c, broken, c)).runs.complexity, [])
  // Different bullets cannot supply the rating and complexity halves of a pair.
  const unpaired = commit(
    "oth growth-none C1c1 fix(x): separate trades",
    [
      bullet(
        "area:area-a",
        "C",
        ratings
          .replace("developer", "end-user")
          .replace("complexity:none", "complexity:high"),
      ),
      bullet(),
    ].join("\n"),
  )
  assert.deepEqual(episode(history(unpaired, unpaired)).runs.complexity, [])
})

test("a missing or malformed bullet makes the whole commit unreadable, D included", () => {
  for (const body of ["", `${bullet()}\n- [D] [area:area-a] Old.`, bullet()]) {
    const data = episode(
      history(commit("oth growth-none c1d1 fix(x): two findings", body)),
    )
    assert.notEqual(data.commits[0].unreadable, null)
    assert.equal(data.commits[0].findings.length, 0)
  }
})

test("widening candidates require an actual rename back to the widening artifact", () => {
  const widened = commit(
    "example/plan-audit ath clean: reopen",
    "",
    ["example.md", "example-widen.md"],
    [{ from: "example.md", to: "example-widen.md" }],
  )
  const data = episode(history(widened, { ...widened, renames: [] }), "plan")
  assert.equal(
    data.commits.find((commit) => commit.sha === "c00003")?.windowStart,
    "widening",
  )
})

test("chain episodes keep the build and distinct landed Repo Edu records while excluding unrelated history", () => {
  const buildSha = "1".repeat(40)
  const fix1Sha = "2".repeat(40)
  const unrelatedSha = "3".repeat(40)
  const cleanSha = "4".repeat(40)
  const fix2Sha = "5".repeat(40)
  const preBuildSha = "0".repeat(40)
  const otherChainSha = "6".repeat(40)
  const label = `commit-${buildSha.slice(0, 6)}`
  const auditForm = "create-result/try-1-build-1-audit"
  const recurring = ratings
    .replace("growth-pattern:none", "growth-pattern:recurrence")
    .replace("complexity:none", "complexity:low")
  const log: LogCommit[] = [
    {
      ...commit(
        `${auditForm} otx growth-none b1 fix(application): fix two`,
        bullet("area:area-a", "B"),
      ),
      sha: fix2Sha,
    },
    {
      ...commit(`${auditForm} otx clean: round two clean`, "", []),
      sha: cleanSha,
    },
    {
      ...commit(
        "ath growth-none c1 fix(x): unrelated intervening commit",
        bullet("area:area-a", "C"),
      ),
      sha: unrelatedSha,
    },
    {
      ...commit(
        `${auditForm} otx growth-low b1 fix(application): fix one`,
        bullet("area:area-a", "B", recurring),
      ),
      sha: fix1Sha,
    },
    {
      ...commit(
        "create-result/try-1-build-1 gbx growth-low !A1b1 redesign(application): initial seed build",
        [
          bullet(
            "area:area-b",
            "A",
            recurring.replace("developer", "end-user"),
          ),
          bullet("area:area-b", "B", recurring),
        ].join("\n"),
      ),
      sha: buildSha,
    },
    {
      ...commit(
        "ath growth-none c1 fix(x): before the build",
        bullet("area:area-a", "C"),
      ),
      sha: preBuildSha,
    },
  ]
  const lane1: CommitRoundData = {
    ...commitEntry(label, 1, "finished"),
    auditorIndex: 1,
    commits: [
      { repository: "repo-edu", sha: fix1Sha },
      { repository: "plan", sha: "9".repeat(40) },
    ],
  }
  const lane2: CommitRoundData = {
    ...commitEntry(label, 1, "finished"),
    tag: "abh",
    auditorIndex: 2,
    commits: [{ repository: "repo-edu", sha: fix1Sha }],
  }
  const round2: CommitRoundData = {
    ...commitEntry(label, 2, "finished"),
    commits: [{ repository: "repo-edu", sha: cleanSha }],
  }
  const round3: CommitRoundData = {
    ...commitEntry(label, 3, "in-progress"),
    commits: [{ repository: "repo-edu", sha: fix2Sha }],
  }
  const otherRound: CommitRoundData = {
    ...commitEntry("commit-999999", 1, "finished"),
    commits: [{ repository: "repo-edu", sha: otherChainSha }],
  }
  const rounds = groupRoundEntries("commit", [
    lane1,
    lane2,
    round2,
    round3,
    otherRound,
  ])

  const data = computeChainEpisode(
    log,
    label,
    auditForm,
    buildSha,
    rounds,
    areas,
  )
  assert.equal(data.repository, "repo-edu")
  assert.equal(data.topic, label)
  assert.equal(data.head, fix2Sha)
  assert.equal(data.anchor, buildSha)
  assert.deepEqual(data.history, [
    fix2Sha,
    cleanSha,
    unrelatedSha,
    fix1Sha,
    buildSha,
  ])
  assert.deepEqual(
    data.commits.map((c) => c.sha),
    [fix2Sha, cleanSha, fix1Sha, buildSha],
  )
  assert.equal(data.commits[1]?.parsed?.class, "T3")
  assert.equal(data.commits[3]?.parsed?.class, "T1")
  assert.equal(data.commits[3]?.findings.length, 2)
  // Trend totals and runs count only this chain's corrections, excluding the build anchor.
  assert.deepEqual(data.tokens, {
    growthPattern: { none: 1, recurrence: 1 },
    reach: { developer: 2 },
    rarity: { ordinary: 2 },
    harm: {},
    complexity: { none: 1, low: 1 },
    sections: {},
    areas: { "area-a": 2 },
    covers: {},
  })
  assert.deepEqual(data.runs, { growthPatterns: [], complexity: [] })
  assert.throws(
    () =>
      computeChainEpisode(log, label, auditForm, "f".repeat(40), rounds, areas),
    /Episode anchor.*not on repo-edu's history/,
  )
})

test("readChainEpisode reads the copy's bounded history, try rounds and current copy area model", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chain-episode-"))
  try {
    const copyRoot = join(dir, "copy")
    const tryFolder = join(dir, "try")
    await mkdir(copyRoot)
    await mkdir(tryFolder)

    const writeModel = async (ids: readonly string[]) => {
      const modelDir = join(copyRoot, "tools/architecture-check/src")
      await mkdir(modelDir, { recursive: true })
      await writeFile(
        join(modelDir, "area-model.json"),
        JSON.stringify({
          schemaVersion: 1,
          areas: ids.map((id) => ({
            id,
            kind: "partition",
            name: id,
            members: [{ type: "pattern", path: "^src/" }],
            ...(id === "pkg-application"
              ? {}
              : { splitFrom: "pkg-application" }),
          })),
        }),
      )
    }
    await writeModel(["pkg-application"])

    await commitFixture(copyRoot, "ath growth-none c1 fix(x): pre-build")
    await writeFile(join(copyRoot, "app.ts"), "build\n")
    await execa("git", ["add", "app.ts"], { cwd: copyRoot })
    await commitFixture(
      copyRoot,
      `create-result/try-1-build-1 gbx growth-none b1 fix(application): initial build\n\n${bullet("area:pkg-application", "B")}`,
    )
    const buildFull = (
      await execa("git", ["rev-parse", "HEAD"], { cwd: copyRoot })
    ).stdout
    const label = `commit-${buildFull.slice(0, 6)}`
    const auditForm = "create-result/try-1-build-1-audit"

    await writeFile(join(copyRoot, "unrelated.ts"), "noise\n")
    await execa("git", ["add", "unrelated.ts"], { cwd: copyRoot })
    await commitFixture(
      copyRoot,
      `ath growth-none c1 fix(x): unrelated noise\n\n${bullet("area:pkg-application", "C")}`,
    )

    await writeFile(join(copyRoot, "app.ts"), "fix1\n")
    await execa("git", ["add", "app.ts"], { cwd: copyRoot })
    await commitFixture(
      copyRoot,
      `${auditForm} otx growth-none b1 fix(application): fix one\n\n${bullet("area:pkg-application", "B")}`,
    )
    const fix1Full = (
      await execa("git", ["rev-parse", "HEAD"], { cwd: copyRoot })
    ).stdout

    writeRoundData(join(tryFolder, `${label}-rounds.json`), {
      ...commitEntry(label, 1, "in-progress"),
      commits: [{ repository: "repo-edu", sha: fix1Full }],
    })

    const before = await readChainEpisode({
      copyRoot,
      tryFolder,
      label,
      auditForm,
      buildCommit: buildFull,
    })
    assert.deepEqual(
      before.episode.commits.map((c) => c.sha),
      [fix1Full, buildFull],
    )
    assert.deepEqual(before.episode.commits[0]?.findings[0]?.areas, [
      "pkg-application",
    ])

    await writeModel(["pkg-app-a", "pkg-app-b"])
    const after = await readChainEpisode({
      copyRoot,
      tryFolder,
      label,
      auditForm,
      buildCommit: buildFull,
    })
    assert.deepEqual(after.episode.commits[0]?.findings[0]?.areas, [
      "pkg-app-a",
      "pkg-app-b",
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
