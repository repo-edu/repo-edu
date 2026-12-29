import assert from "node:assert/strict"
import { test } from "node:test"
import { computeChainEpisode, joinedEpisode } from "../episode.js"
import { formatWatchEvidence } from "../episode-watch-evidence.js"
import { glanceDecision } from "../glance.js"
import type { CommitRoundData, StoredWatchResult } from "../round-data.js"
import { groupRoundEntries } from "../round-data-files.js"
import { testSettings, testWatch } from "./configured-runner.js"
import {
  arrange,
  cacheRoot,
  commitTarget,
  controlledRound,
  dueDecision,
  files,
  landedRecords,
  phases,
  repoRoot,
  reportFinding,
  runRound,
  runRoundWithAccount,
  vetTag,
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
    { file: watch, document: "# Example: trajectory watch", grade: "green" },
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
  assert.deepEqual(round.watchDocuments, [
    { file: watch, document: "# Example: trajectory watch", grade: "red" },
  ])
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
    { file: watch, document: "# Example: trajectory watch", grade: "green" },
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

const chainBuildSha = "a".repeat(40)
const chainFixSha = "b".repeat(40)
const chainWatchDoc =
  "/evidence/file-audits/tries/create-result/try-1/commit-aaaaaa-03-9-watch.obh.md"
const chainInstallRoot = "/install/repo-edu"

function seedTryChainTarget() {
  const group = {
    references: [chainBuildSha] as const,
    repository: "repo-edu" as const,
    startingHead: "aaaaaa",
    commits: [chainBuildSha] as const,
    shortReferences: ["aaaaaa"] as const,
  }
  return {
    ...commitTarget(group),
    seedTry: {
      roundFolder: "/evidence/file-audits/tries/create-result/try-1",
      coder: testSettings.fileAudit.seedTry.coders[0],
      seed: {
        name: "create-result",
        scope: "what Create returns on refused repositories",
      },
      build: 2,
    },
  }
}

function dueChainGlance() {
  const chainLog = [
    {
      ...commit(
        "create-result/try-1-build-2-audit abh growth-none b1 fix(pkg-application): fix third issue",
        bullet("area:pkg-application", "B"),
        ["packages/application/src/create-handler.ts"],
      ),
      sha: chainFixSha,
    },
    {
      ...commit(
        "create-result/try-1-build-2 gbh growth-none !B1 redesign(pkg-application): initial build",
        bullet("area:pkg-application", "B"),
        ["packages/application/src/create-handler.ts"],
      ),
      sha: chainBuildSha,
    },
  ]
  const rounds = groupRoundEntries("commit", [chainInProgressRound()])
  const ep = computeChainEpisode(
    chainLog,
    "commit-aaaaaa",
    "create-result/try-1-build-2-audit",
    chainBuildSha,
    rounds,
    [...areas, { id: "pkg-application", kind: "partition" }],
  )
  return {
    due: true,
    text: "chain commit-aaaaaa has no watch record; it reads green from its build. A–C audit correction commits since: area:pkg-application 3. An area reached the green limit of 3.",
    episode: ep,
    rounds,
  }
}

function chainInProgressRound(
  watchResult?: StoredWatchResult,
): CommitRoundData {
  return {
    target: "commit-aaaaaa",
    round: 3,
    tag: "abh",
    started: "2026-12-20T12:00:00.000Z",
    status: "in-progress",
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5-5", effort: "high" },
      ],
      fix: { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "high",
      chosenBy: "settings",
    },
    phases: [],
    reports: { audit: true, vets: [vetTag], rebut: false, rule: false },
    commits: [{ repository: "repo-edu", sha: chainFixSha }],
    findings: [
      {
        ...reportFinding,
        reviews: [{ vet: vetTag, verdict: "accept", answer: null }],
        outcome: "kept",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
    judge: null,
    originalGroups: [
      {
        repository: "repo-edu",
        commits: [chainBuildSha],
        startingHead: "aaaaaa",
      },
    ],
    groups: [
      {
        repository: "repo-edu",
        commits: [chainBuildSha],
        startingHead: "aaaaaa",
      },
    ],
    judgedRepos: ["repo-edu"],
    ...(watchResult === undefined ? {} : { watch: watchResult }),
  }
}

test("a seed-try chain runs chainGlance, passes workflowRoot and chain evidence, writes the watch doc and publishes storedWatch without touching watch.json", async () => {
  const round = controlledRound()
  const glance = dueChainGlance()
  round.decideChain(glance)
  round.evidence.subjects = [
    "create-result/try-1-build-2-audit abh growth-none b1 fix(pkg-application): fix issue",
  ]
  const result = await runRound(
    {
      ...files,
      ...seedTryChainTarget(),
      transcript:
        "/evidence/file-audits/tries/create-result/try-1/commit-aaaaaa-03-1-round.abh.md",
      watch: { file: chainWatchDoc, workflowRoot: chainInstallRoot },
      pool: testSettings.fileAudit.seedTry.auditors,
    },
    {
      ...round.dependencies,
      seriesEvidence: async () => ({
        roundData: {
          file: "commit-aaaaaa-rounds.json",
          rounds: groupRoundEntries("commit", [chainInProgressRound()]),
        },
        roundCommits: new Set([chainFixSha]),
        roundCommitTimes: new Map([
          [`repo-edu:${chainFixSha}`, Date.parse("2026-12-20T18:05:00.000Z")],
        ]),
        commits: [],
      }),
    },
  )

  assert.equal(result.status, "finished")
  if (result.status !== "finished") return
  assert.equal(result.watch, "green")
  assert.deepEqual(result.storedWatch, {
    grade: "green",
    head: chainFixSha,
    document: "commit-aaaaaa-03-9-watch.obh.md",
  })
  assert.deepEqual(round.glances, [])
  assert.deepEqual(round.watchRecords, [])
  assert.deepEqual(round.chainGlances, [
    {
      copyRoot: repoRoot,
      tryFolder: "/evidence/file-audits/tries/create-result/try-1",
      label: "commit-aaaaaa",
      auditForm: "create-result/try-1-build-2-audit",
      buildCommit: chainBuildSha,
    },
  ])
  assert.deepEqual(round.watchDocuments, [
    {
      file: chainWatchDoc,
      document: "# Example: trajectory watch",
      grade: "green",
    },
  ])
  assert.equal(round.settledWrites.length, 2)
  assert.equal(round.settledWrites[0]?.watch, undefined)
  assert.deepEqual(round.settledWrites[1]?.watch, result.storedWatch)
  const watchCall = round.calls.find((call) => call.phase === "watch")
  assert.ok(watchCall && watchCall.phase === "watch")
  assert.equal(watchCall.workflowRoot, chainInstallRoot)
  assert.equal(watchCall.chain, true)
  const parsedEvidence = JSON.parse(watchCall.evidence)
  assert.deepEqual(parsedEvidence.seed, {
    name: "create-result",
    scope: "what Create returns on refused repositories",
  })
  assert.equal(parsedEvidence.build, 2)
  assert.equal(parsedEvidence.label, "commit-aaaaaa")
  assert.equal(parsedEvidence.head, chainFixSha.slice(0, 6))
  assert.equal(parsedEvidence.anchor, chainBuildSha.slice(0, 6))
  assert.deepEqual(
    parsedEvidence.commits.map((c: { sha: string }) => c.sha),
    glance.episode.commits.map((c) => c.sha.slice(0, 6)),
  )
  assert.equal(parsedEvidence.rounds.length, glance.rounds.length)
  assert.equal(parsedEvidence.rounds[0]?.status, "in-progress")
  assert.deepEqual(parsedEvidence.tokens.areas, { "pkg-application": 1 })
})

test("a red chain watch finishes with no series decision and carries storedWatch", async () => {
  const round = controlledRound()
  round.decideChain(dueChainGlance())
  round.grade("red")
  round.evidence.subjects = [
    "create-result/try-1-build-2-audit abh growth-none b1 fix(pkg-application): fix issue",
  ]
  let seriesCalled = false
  const result = await runRound(
    {
      ...files,
      ...seedTryChainTarget(),
      transcript:
        "/evidence/file-audits/tries/create-result/try-1/commit-aaaaaa-03-1-round.abh.md",
      watch: { file: chainWatchDoc, workflowRoot: chainInstallRoot },
      pool: testSettings.fileAudit.seedTry.auditors,
    },
    {
      ...round.dependencies,
      seriesEvidence: async () => {
        seriesCalled = true
        throw new Error("Series decision must not run after a red chain watch")
      },
    },
  )

  assert.equal(seriesCalled, false)
  assert.equal(result.status, "finished")
  if (result.status !== "finished") return
  assert.equal(result.watch, "red")
  assert.equal(result.decision, null)
  assert.deepEqual(result.storedWatch, {
    grade: "red",
    head: chainFixSha,
    document: "commit-aaaaaa-03-9-watch.obh.md",
  })
})

test("a chain watch document or publication failure stops without advancing storedWatch and preserves the landed fix", async () => {
  for (const failAt of ["document", "publish"] as const) {
    const round = controlledRound()
    round.decideChain(dueChainGlance())
    round.evidence.subjects = [
      "create-result/try-1-build-2-audit abh growth-none b1 fix(pkg-application): fix issue",
    ]
    let settledCalls = 0
    const result = await runRound(
      {
        ...files,
        ...seedTryChainTarget(),
        transcript:
          "/evidence/file-audits/tries/create-result/try-1/commit-aaaaaa-03-1-round.abh.md",
        watch: { file: chainWatchDoc, workflowRoot: chainInstallRoot },
      },
      {
        ...round.dependencies,
        writeWatchDocument: async (file, document, grade) => {
          if (failAt === "document") throw new Error("Disk full writing watch")
          await round.dependencies.writeWatchDocument(file, document, grade)
        },
        writeSettledRound: (commits, account, multiFile, storedWatch) => {
          settledCalls += 1
          if (failAt === "publish" && settledCalls === 2)
            throw new Error("Round data rename failed")
          round.dependencies.writeSettledRound(
            commits,
            account,
            multiFile,
            storedWatch,
          )
        },
      },
    )

    assert.equal(result.status, "failed")
    if (result.status !== "failed") return
    assert.equal(result.phase, "watch")
    assert.equal(result.sessionId, "watch-session")
    assert.match(result.reason, /The next watch must start fresh\.$/)
    assert.equal(result.storedWatch, undefined)
    assert.equal(result.commits.length, 1)
    assert.equal(round.watchDocuments.length, failAt === "document" ? 0 : 1)
  }
})

test("continuing a settled chain round after a failed series decision carries storedWatch and skips a second watch on the same head", async () => {
  const savedWatch: StoredWatchResult = {
    grade: "amber",
    head: chainFixSha,
    document: "commit-aaaaaa-03-9-watch.obh.md",
  }
  const stored: CommitRoundData = {
    target: "commit-aaaaaa",
    round: 3,
    tag: "abh",
    started: "2026-12-20T12:00:00.000Z",
    status: "failed",
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5-5", effort: "high" },
      ],
      fix: { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "high",
      chosenBy: "settings",
    },
    phases: [],
    reports: { audit: true, vets: [vetTag], rebut: false, rule: false },
    commits: [{ repository: "repo-edu", sha: chainFixSha }],
    findings: [
      {
        ...reportFinding,
        reviews: [{ vet: vetTag, verdict: "accept", answer: null }],
        outcome: "kept",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
    judge: null,
    originalGroups: [
      {
        repository: "repo-edu",
        commits: [chainBuildSha],
        startingHead: "aaaaaa",
      },
    ],
    groups: [
      {
        repository: "repo-edu",
        commits: [chainBuildSha],
        startingHead: "aaaaaa",
      },
    ],
    judgedRepos: ["repo-edu"],
    watch: savedWatch,
  }
  const round = controlledRound()
  const result = await runRound(
    {
      ...files,
      ...seedTryChainTarget(),
      transcript:
        "/evidence/file-audits/tries/create-result/try-1/commit-aaaaaa-03-1-round.abh.md",
      watch: { file: chainWatchDoc, workflowRoot: chainInstallRoot },
      pool: testSettings.fileAudit.seedTry.auditors,
      stored,
    },
    {
      ...round.dependencies,
      chainGlance: async (input) => {
        // The settled write before glance must preserve the saved watch grade.
        assert.deepEqual(round.settledWrites[0]?.watch, savedWatch)
        return round.dependencies.chainGlance(input)
      },
      seriesEvidence: async () => ({
        roundData: {
          file: "commit-aaaaaa-rounds.json",
          rounds: groupRoundEntries("commit", [
            chainInProgressRound(savedWatch),
          ]),
        },
        roundCommits: new Set([chainFixSha]),
        roundCommitTimes: new Map([
          [`repo-edu:${chainFixSha}`, Date.parse("2026-12-20T18:05:00.000Z")],
        ]),
        commits: [],
      }),
    },
  )

  assert.equal(result.status, "finished")
  if (result.status !== "finished") return
  assert.equal(result.watch, "amber")
  assert.deepEqual(result.storedWatch, savedWatch)
  assert.equal(round.calls.length, 0)
  assert.equal(round.chainGlances.length, 1)
})

test("ordinary commit targets and file targets skip both plan and chain glances", async () => {
  const ordinary = controlledRound()
  ordinary.decide(dueDecision)
  ordinary.decideChain(dueChainGlance())
  ordinary.evidence.subjects = [
    "commit-aaaaaa/commit-audit abh growth-none b1 fix(pkg-application): fix issue",
  ]
  const commitGroup = {
    references: [chainBuildSha] as const,
    repository: "repo-edu" as const,
    startingHead: "aaaaaa",
    commits: [chainBuildSha] as const,
    shortReferences: ["aaaaaa"] as const,
  }
  const commitResult = await runRound(
    {
      ...files,
      ...commitTarget(commitGroup),
      watch: { file: chainWatchDoc, cacheRoot },
    },
    ordinary.dependencies,
  )
  assert.equal(commitResult.status, "finished")
  assert.deepEqual(ordinary.glances, [])
  assert.deepEqual(ordinary.chainGlances, [])
  assert.equal(
    ordinary.calls.some((call) => call.phase === "watch"),
    false,
  )

  const fileRound = controlledRound()
  fileRound.decide(dueDecision)
  fileRound.decideChain(dueChainGlance())
  fileRound.evidence.subjects = []
  fileRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [{ finding: 1, outcome: "dropped", seed: null }],
  }
  const fileResult = await runRound(
    {
      ...files,
      source: "packages/application/src/create-handler.ts",
      watch: null,
    },
    fileRound.dependencies,
  )
  assert.equal(fileResult.status, "finished")
  assert.deepEqual(fileRound.glances, [])
  assert.deepEqual(fileRound.chainGlances, [])
  assert.equal(
    fileRound.calls.some((call) => call.phase === "watch"),
    false,
  )
})
