import assert from "node:assert/strict"
import { test } from "node:test"
import { computeEpisode, joinedEpisode } from "../episode.js"
import {
  areas,
  bullet,
  commit,
  correction,
  episode,
  history,
  ratings,
} from "./episode-fixture.js"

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
