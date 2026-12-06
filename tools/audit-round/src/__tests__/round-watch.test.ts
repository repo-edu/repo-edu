import assert from "node:assert/strict"
import { test } from "node:test"
import { joinedEpisode } from "../episode.js"
import { formatWatchEvidence } from "../episode-watch-evidence.js"
import { glanceDecision } from "../glance.js"
import { testWatch } from "./configured-runner.js"
import {
  arrange,
  cacheRoot,
  controlledRound,
  dueDecision,
  files,
  landedRecords,
  phases,
  repoRoot,
  reportFinding,
  runRound,
  runRoundWithAccount,
  watch,
  watchEvidenceText,
  watchPhases,
} from "./controlled-round.js"
import {
  areas,
  bullet,
  commit,
  correction,
  episode,
  history,
} from "./episode-fixture.js"
import { testContext } from "./helpers.js"

for (const grade of ["green", "amber"] as const) {
  test(`a both-repo round with only a plan fix uses the audited topic's ${grade} record`, async () => {
    const repo = history(
      commit("other/impl-1 oth feat(x): other plan", "", ["src/other.ts"]),
      correction(),
      correction(),
    )
    const plan = history(
      commit("example/impl-1 oth docs(x): initial plan", "", ["example.md"]),
    )
    const records = {
      other: {
        heads: { "repo-edu": repo[0].sha, plan: plan[0].sha },
        grade: "red",
        written: "2026-09-23",
      },
      example: {
        heads: { "repo-edu": repo.at(-1)?.sha, plan: plan[0].sha },
        grade,
        written: "2026-09-23",
      },
    }
    const landed = {
      ...commit(
        "example/impl-audit-1 oth growth-none C1 docs(x): finished fix",
        bullet("section:decisions"),
        ["example.md"],
      ),
      sha: "finished-plan-fix",
    }
    const round = controlledRound(async (input) => {
      if (input.phase === "audit") assert.equal(round.watchEvidence.length, 0)
      if (input.phase === "fix") plan.unshift(landed)
    })
    let computations = 0
    const result = await runRound(
      { ...files, plan: "../plan/archive/example/plan.md", scope: "1" },
      {
        ...round.dependencies,
        auditResult: async () => ({
          settling: "",
          findings: [reportFinding],
          judgedRepos: ["plan", "repo-edu"],
        }),
        readRecords: async (root, _before, repository) =>
          root === files.planRoot
            ? landedRecords(repository, [landed.subject])
            : [],
        glance: async (input) => {
          assert.equal(input.stem, "example")
          const result = glanceDecision(
            episode(repo, "repo-edu", input.stem),
            records,
          )
          assert.match(result.text, /area:area-a 2/)
          assert.match(
            result.text,
            new RegExp(`episode example recorded ${grade}`),
          )
          return result
        },
        watchEvidence: async (input) => {
          computations++
          assert.equal(round.calls.at(-1)?.phase, "fix")
          assert.ok("stem" in input)
          assert.equal(input.stem, "example")
          return formatWatchEvidence(
            joinedEpisode({ plan, "repo-edu": repo }, input.stem, areas),
          )
        },
      },
    )
    assert.equal(result.status, "finished")
    assert.equal(computations, grade === "amber" ? 1 : 0)
    const watches = round.calls.filter((call) => call.phase === "watch")
    assert.equal(watches.length, grade === "amber" ? 1 : 0)
    if (watches.length === 1) {
      const [writer] = watches
      assert.equal(writer.phase, "watch")
      assert.match(writer.evidence, /finished fix/)
      assert.deepEqual(writer.arguments, [])
    }
  })
}
test("a due watch receives the current round's dropped findings from joined evidence", async () => {
  const round = controlledRound()
  round.decide(dueDecision)
  const result = await runRoundWithAccount(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      watchEvidence: async () => {
        assert.equal(round.settledWrites.length, 1)
        const settled = round.settledWrites[0]
        assert.ok(settled)
        assert.equal(settled.account.findings[0]?.outcome, "dropped")
        return {
          evidence: JSON.stringify({
            roundData: {
              implementation: [
                {
                  target: "example-impl-audit-01..01",
                  round: 1,
                  findings: settled.account.findings,
                },
              ],
            },
          }),
          heads: { "repo-edu": "def4567", plan: "abc1234" },
        }
      },
    },
  )

  assert.equal(result.status, "finished")
  assert.equal(result.account.findings[0]?.outcome, "dropped")
  const writer = round.calls.find((call) => call.phase === "watch")
  assert.equal(writer?.phase, "watch")
  if (writer?.phase !== "watch") return
  assert.equal(
    JSON.parse(writer.evidence).roundData.implementation[0].findings[0].outcome,
    "dropped",
  )
})
test("a failed watch document write stops the round", async () => {
  const round = controlledRound()
  arrange(round, "watch")
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      async writeWatchDocument(file) {
        throw new Error(`Missing output: ${file}`)
      },
    },
  )
  assert.equal(result.status, "failed")
  if (result.status !== "failed") return
  assert.equal(result.phase, "watch")
  assert.equal(result.sessionId, "watch-session")
  assert.deepEqual(
    round.calls.map(({ phase }) => phase),
    watchPhases,
  )
  assert.deepEqual(round.rulings, [])
})
test("a due glance completes the watch in one fresh session", async () => {
  const round = controlledRound()
  arrange(round, "watch")

  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )

  assert.deepEqual(result, {
    status: "finished",
    report: `${repoRoot}/AUDIT-example.md`,
    cleanAudit: false,
    decision: null,
    watch: "green",
    deferralChain: "none",
    commits: landedRecords("repo-edu", round.evidence.subjects).map(
      ({ repository, sha }) => ({ repository, sha }),
    ),
  })
  // The watch reads retained evidence, so it receives none of the round's session files.
  assert.equal(round.glances.length, 1)
  assert.deepEqual(round.watchDocuments, [
    { file: watch, document: "# Example: trajectory watch" },
  ])
  assert.deepEqual(round.watchRecords, [
    {
      cacheRoot,
      stem: "example",
      heads: { "repo-edu": "def4567", plan: "abc1234" },
      grade: "green",
    },
  ])
  assert.deepEqual(round.calls.slice(4), [
    {
      phase: "watch",
      evidence: watchEvidenceText,
      ...testWatch(),
      ...testContext(repoRoot),
      arguments: [],
      sessionId: null,
    },
  ])
  assert.deepEqual(round.rulings, [])
})
test("a red watch reaches the round result for the sequence to stop on", async () => {
  const round = controlledRound()
  arrange(round, "watch")
  round.grade("red")

  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )

  assert.equal(result.status === "finished" && result.watch, "red")
})
test("a watch document failure skips the cadence record", async () => {
  const round = controlledRound()
  arrange(round, "watch")
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      writeWatchDocument: async () => {
        throw new Error("Document write failed")
      },
    },
  )
  assert.equal(result.status, "failed")
  assert.equal(
    result.status === "failed" && result.reason,
    "Document write failed. The next watch must start fresh.",
  )
  assert.deepEqual(round.watchRecords, [])
})
test("a watch record failure keeps the admitted document", async () => {
  const round = controlledRound()
  arrange(round, "watch")
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      writeWatchRecord: async () => {
        throw new Error("Record write failed")
      },
    },
  )
  assert.equal(result.status, "failed")
  assert.equal(
    result.status === "failed" && result.reason,
    "Record write failed. The next watch must start fresh.",
  )
  assert.deepEqual(round.watchDocuments, [
    { file: watch, document: "# Example: trajectory watch" },
  ])
  assert.deepEqual(round.watchRecords, [])
})
test("a round that hands over runs no watch, because its work has not landed", async () => {
  const round = controlledRound()
  arrange(round, "ruling")
  round.decide(dueDecision)

  await runRound(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )

  assert.deepEqual(
    round.calls.map((call) => call.phase),
    phases,
  )
  assert.deepEqual(round.glances, [])
})
test("a planning round glances at the plan repository's record from its own root", async () => {
  const round = controlledRound()
  const planning = testContext(repoRoot, "planning")

  await runRound(
    { ...files, ...planning, plan: "example.md" },
    round.dependencies,
  )

  assert.deepEqual(round.glances, [
    {
      cwd: planning.planRoot,
      repoEduRoot: planning.repoEduRoot,
      repository: "plan",
      cacheRoot,
      stem: "example",
    },
  ])
})
test("a round asked for no watch consults no glance, whatever the record says", async () => {
  const round = controlledRound()
  round.decide(dueDecision)

  const result = await runRound(
    { ...files, watch: null, plan: "example.md", scope: "1" },
    round.dependencies,
  )

  assert.deepEqual(result, {
    status: "finished",
    report: `${repoRoot}/AUDIT-example.md`,
    cleanAudit: false,
    decision: null,
    watch: null,
    deferralChain: "none",
    commits: landedRecords("repo-edu", round.evidence.subjects).map(
      ({ repository, sha }) => ({ repository, sha }),
    ),
  })
  assert.deepEqual(round.glances, [])
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    phases,
  )
})
test("a glance that cannot read the record stops the round before any watch pass", async () => {
  const round = controlledRound()
  const failure = new Error("git log failed")

  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      async glance() {
        throw failure
      },
    },
  )
  assert.deepEqual(result, {
    status: "failed",
    sessionId: null,
    phase: "watch",
    ...testWatch(),
    ...testContext(repoRoot),
    reason: failure.message,
    commits: landedRecords("repo-edu", round.evidence.subjects).map(
      ({ repository, sha }) => ({ repository, sha }),
    ),
  })
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    phases,
  )
})
