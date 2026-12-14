import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { groupRoundEntries } from "../round-data-files.js"
import { testSettings } from "./configured-runner.js"
import {
  arrange,
  commitTarget,
  controlledRound,
  dueDecision,
  files,
  fixPhaseStamp,
  implementationRead,
  landedRecords,
  repoRoot,
  reportFinding,
  runRound,
  runRoundWithAccount,
  vetTag,
} from "./controlled-round.js"
import { testContext } from "./helpers.js"

test("the round data retains review, rebuttal and settlement outcomes", async () => {
  const round = controlledRound()
  const result = await runRoundWithAccount(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(result.account, {
    settling: "",
    judgedRepos: ["repo-edu"],
    auditedHeads: [
      { repository: "repo-edu", head: `before-${files.repoEduRoot}` },
    ],
    planHash: createHash("sha256").update("example.md").digest("hex"),
    reports: { audit: true, vets: [vetTag], rebut: true, rule: false },
    findings: [
      {
        ...reportFinding,
        reviews: [{ vet: vetTag, verdict: "revise", answer: "agree" }],
        outcome: "dropped",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
  })
})
test("a widening fix's settling advice replaces the audit report's line in the retained account", async () => {
  const round = controlledRound()
  round.evidence.settling =
    "keep open. Finding 1 needs the user's ruling before the shape can close."
  round.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: "settle. Finding 1 landed and no shape question remains.",
  }

  const result = await runRound(
    {
      ...files,
      ...testContext(repoRoot, "planning"),
      plan: "example-widen.md",
    },
    round.dependencies,
  )

  assert.equal(result.status, "finished")
  assert.equal(
    round.settledWrites[0]?.account.settling,
    "settle. Finding 1 landed and no shape question remains.",
  )
})
test("a plan round records only the landed commits that carry its stem", async () => {
  const round = controlledRound()
  round.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: "settle. Finding 1 landed and no shape question remains.",
  }
  // Another plan's round landed in the same checkout while the fix ran, with
  // its own finding numbered from one.
  const foreign = {
    repository: "plan" as const,
    sha: "1".repeat(40),
    subject: "other/plan-audit obx growth-none B1: correct the other plan",
    message:
      "- B [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: Apply the correction.",
  }
  const own = {
    repository: "plan" as const,
    sha: "2".repeat(40),
    subject: "example/plan-audit ath growth-none B1: correct the plan",
    message:
      "- B [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: Apply the correction.",
  }

  const result = await runRound(
    {
      ...files,
      ...testContext(repoRoot, "planning"),
      plan: "example-widen.md",
    },
    {
      ...round.dependencies,
      readRecords: async (root) => (root === repoRoot ? [] : [foreign, own]),
    },
  )

  assert.equal(result.status, "finished")
  assert.deepEqual(round.settledWrites[0]?.commits, [
    { repository: "plan", sha: own.sha },
  ])
  assert.equal(round.settledWrites[0]?.account.findings[0]?.outcome, "kept")
})
test("a commit round records only the commits that open with its series label", async () => {
  const round = controlledRound()
  const finding =
    "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: Apply the correction."
  const landed = (sha: string, subject: string) => ({
    repository: "repo-edu" as const,
    sha: sha.repeat(40),
    subject,
    message: `${subject}\n\n${fixPhaseStamp}\n\n${finding}`,
  })
  const foreign = landed(
    "1",
    "other/impl-audit-1 obx growth-none b1 fix(audit-round): correct the other plan",
  )
  const own = landed(
    "2",
    "commit-aaaaaa/commit-audit obx growth-none b1 fix(audit-round): correct the commit audit",
  )
  const otherSeries = landed(
    "3",
    "commit-bbbbbb/commit-audit obx growth-none b1 fix(audit-round): correct another series",
  )
  // Hand-run work with the round's own model record stays out of the round.
  const manual = landed(
    "4",
    "obx growth-none b1 fix(audit-round): unrelated hand-run fix",
  )
  const group = {
    references: ["HEAD"] as const,
    repository: "repo-edu" as const,
    startingHead: "abc1234",
    commits: ["a".repeat(40)] as const,
    shortReferences: ["aaaaaa"] as const,
  }

  const result = await runRound(
    { ...files, ...commitTarget(group) },
    {
      ...round.dependencies,
      readRecords: async (root) =>
        root === repoRoot ? [foreign, own, otherSeries, manual] : [],
    },
  )

  assert.equal(result.status, "finished")
  assert.deepEqual(round.settledWrites[0]?.commits, [
    { repository: "repo-edu", sha: own.sha },
  ])
  assert.equal(round.settledWrites[0]?.account.findings[0]?.outcome, "kept")
})
for (const ending of ["failed", "awaiting-ruling"] as const) {
  test(`a commit round retains its labelled records when its fix ends ${ending}`, async () => {
    const round = controlledRound()
    round.results.fix =
      ending === "failed"
        ? {
            status: "failed",
            sessionId: "fix-session",
            reason: "The fix stopped after its commit.",
          }
        : { status: "needs-ruling", sessionId: "fix-session" }
    const subject =
      "commit-aaaaaa/commit-audit obx growth-none b1 fix(audit-round): retain the landed fix"
    const own = {
      repository: "repo-edu" as const,
      sha: "2".repeat(40),
      subject,
      message: `${subject}\n\n${fixPhaseStamp}\n`,
    }
    const group = {
      references: ["HEAD"] as const,
      repository: "repo-edu" as const,
      startingHead: "abc1234",
      commits: ["a".repeat(40)] as const,
      shortReferences: ["aaaaaa"] as const,
    }

    const result = await runRound(
      { ...files, ...commitTarget(group) },
      {
        ...round.dependencies,
        readRecords: async (root) => (root === repoRoot ? [own] : []),
      },
    )

    assert.equal(result.status, ending)
    assert.deepEqual(result.commits, [{ repository: "repo-edu", sha: own.sha }])
    assert.deepEqual(round.settledWrites, [])
  })
}
test("a clean widening audit retains the audit report's settling line as the settling recommendation", async () => {
  const round = controlledRound()
  round.evidence.settling = "settle. No concrete shape question remains."
  round.evidence.findings = []

  const result = await runRound(
    {
      ...files,
      ...testContext(repoRoot, "planning"),
      plan: "example-widen.md",
    },
    round.dependencies,
  )

  assert.equal(result.status, "finished")
  assert.equal(
    round.settledWrites[0]?.account.settling,
    round.evidence.settling,
  )
})
test("a widening fix without settling advice fails at the fix and keeps the reports", async () => {
  const round = controlledRound()

  const result = await runRound(
    {
      ...files,
      ...testContext(repoRoot, "planning"),
      plan: "example-widen.md",
    },
    round.dependencies,
  )

  assert.equal(result.status, "failed")
  if (result.status !== "failed") return
  assert.equal(result.phase, "fix")
  assert.equal(result.sessionId, "fix-session")
  assert.match(result.reason, /widening fix must return settling advice/)
  assert.deepEqual(round.settledWrites, [])
})
for (const [kind, input] of [
  ["detailing", { ...testContext(repoRoot, "planning"), plan: "example.md" }],
  ["implementation", { plan: "example.md", scope: "1" }],
] as const) {
  test(`a settling line from a ${kind} fix fails at the fix`, async () => {
    const round = controlledRound()
    round.results.fix = {
      status: "finished",
      sessionId: "fix-session",
      settling: "settle. Nothing remains.",
    }

    const result = await runRound({ ...files, ...input }, round.dependencies)

    assert.equal(result.status, "failed")
    if (result.status !== "failed") return
    assert.equal(result.phase, "fix")
    assert.match(result.reason, /Only a widening fix returns settling advice/)
  })
}
test("an automatic round publishes its settled entry before the series decision", async () => {
  const round = controlledRound()
  const answer = {
    answer: "stop",
    reason:
      "Rule 2: every listed auditor has a current read; the series stops.",
  } as const
  const result = await runRound(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      auditor: "codex",
      pool: testSettings.implementationAudit.auditors,
    },
    {
      ...round.dependencies,
      seriesEvidence: async () => {
        assert.equal(round.settledWrites.length, 1)
        return {
          roundData: {
            file: "example-impl-rounds.json",
            rounds: groupRoundEntries("implementation", [
              implementationRead("codex", 1, "in-progress"),
              implementationRead("claude", 2),
            ]),
          },
          roundCommits: new Set(),
          roundCommitTimes: new Map(),
          commits: [],
        }
      },
    },
  )

  assert.deepEqual(result, {
    status: "finished",
    report: files.documents.report,
    cleanAudit: false,
    decision: answer,
    watch: null,
    deferralChain: "none",
    commits: landedRecords("repo-edu", round.evidence.subjects).map(
      ({ repository, sha }) => ({ repository, sha }),
    ),
  })
})
test("a series evidence failure follows the first retained write", async () => {
  const round = controlledRound()
  const result = await runRound(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      auditor: "codex",
      pool: testSettings.implementationAudit.auditors,
    },
    {
      ...round.dependencies,
      seriesEvidence: async () => {
        assert.equal(round.settledWrites.length, 1)
        throw new Error("Cannot read the retained evidence")
      },
    },
  )

  assert.equal(result.status, "failed")
  if (result.status !== "failed") return
  assert.equal(result.sessionId, null)
  assert.equal(result.phase, "complete")
  assert.equal(result.reason, "Cannot read the retained evidence")
})
for (const auditor of ["claude", "codex"] as const) {
  test(`a clean ${auditor} audit completes without another assistant even when watch is due`, async () => {
    const report = files.documents.report
    const round = controlledRound()
    round.results.audit = {
      status: "finished",
      sessionId: "audit-session",
    }

    round.evidence.findings = []
    round.decide(dueDecision)
    const result = await runRound(
      { ...files, plan: "../plan/example.md", scope: "1", auditor },
      round.dependencies,
    )

    assert.deepEqual(result, {
      status: "finished",
      report,
      cleanAudit: true,
      decision: null,
      watch: null,
      deferralChain: "none",
      commits: [],
    })
    assert.deepEqual(
      round.calls.map((call) => call.phase),
      ["audit"],
    )
    assert.deepEqual(round.completions, [
      {
        ...files,
        plan: "../plan/example.md",
        auditor,
        report,
        scope: "1",
        judgedRepos: ["repo-edu"],
      },
    ])
    assert.deepEqual(round.glances, [])
    assert.deepEqual(round.rulings, [])
  })
}
test("failed clean bookkeeping stops the round without a fictitious fix session", async () => {
  const round = controlledRound()
  round.evidence.findings = []
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      completeClean: async () => {
        throw new Error("Commit refused")
      },
    },
  )
  assert.equal(result.status, "failed")
  if (result.status !== "failed") return
  assert.equal(result.phase, "complete")
  assert.equal(result.sessionId, null)
  assert.equal(result.reason, "Commit refused")
  assert.deepEqual(
    round.calls.map(({ phase }) => phase),
    ["audit"],
  )
  assert.deepEqual(round.glances, [])
})
test("a later clean-chain failure keeps the landed commit for final recording", async () => {
  const round = controlledRound()
  const landed = { repository: "repo-edu", sha: "a".repeat(40) } as const
  round.evidence.findings = []
  const result = await runRound(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      pool: testSettings.implementationAudit.auditors,
    },
    {
      ...round.dependencies,
      completeClean: async () => ({
        message: "Clean audit recorded",
        commits: [landed],
      }),
      chainDeferrals: async () => {
        throw new Error("Cannot read open deferrals")
      },
    },
  )

  assert.equal(result.status, "failed")
  if (result.status !== "failed") return
  assert.equal(result.phase, "complete")
  assert.equal(result.reason, "Cannot read open deferrals")
  assert.deepEqual(result.commits, [landed])
  assert.deepEqual(round.settledWrites[0]?.commits, [landed])
})
test("the round captures judged heads before the audit and both heads before the fix", async () => {
  const round = controlledRound()
  const reads: unknown[] = []
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      async readHead(root) {
        reads.push([root, round.calls.map((call) => call.phase)])
        return `head-${root}`
      },
      async readRecords(root, before, repository) {
        assert.equal(round.calls.at(-1)?.phase, "fix")
        assert.equal(before, `head-${root}`)
        return landedRecords(
          repository,
          root === files.repoEduRoot
            ? [
                "example/impl-audit-1 oth growth-none !C1a1 fix(audit-round): repair",
                "example/impl-2 oth feat(audit-round): deliver",
              ]
            : [
                "example/plan-audit ath growth-none B1: correct the plan",
                "example/ready: ready",
              ],
        )
      },
    },
  )
  assert.deepEqual(reads, [
    [files.repoEduRoot, []],
    [files.repoEduRoot, ["audit", "vet", "rebut"]],
    [files.planRoot, ["audit", "vet", "rebut"]],
  ])
  assert.deepEqual(result, {
    status: "finished",
    report: `${repoRoot}/AUDIT-example.md`,
    cleanAudit: false,
    decision: null,
    watch: null,
    deferralChain: "none",
    commits: [
      ...landedRecords("repo-edu", [
        "example/impl-audit-1 oth growth-none !C1a1 fix(audit-round): repair",
        "example/impl-2 oth feat(audit-round): deliver",
      ]),
      ...landedRecords("plan", [
        "example/plan-audit ath growth-none B1: correct the plan",
        "example/ready: ready",
      ]),
    ].map(({ repository, sha }) => ({ repository, sha })),
  })
})
test("landed plan corrections do not make an audit clean", async () => {
  const round = controlledRound()
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      readRecords: async (root, _before, repository) =>
        landedRecords(
          repository,
          root === repoRoot
            ? [
                "example/impl-audit-1 oth growth-none d1 fix(audit-round): polish",
              ]
            : ["example/plan-audit ath growth-none A1C2: correct the plan"],
        ),
    },
  )
  assert.equal(result.status === "finished" && result.cleanAudit, false)
})
test("a finished fix on a plan target requires a landed commit; clean audits use direct completion", async () => {
  for (const target of [
    { plan: "example.md", scope: "1" },
    commitTarget({
      references: ["HEAD"] as const,
      repository: "repo-edu" as const,
      startingHead: "abc1234",
      commits: ["a".repeat(40)] as const,
      shortReferences: ["abc123"] as const,
    }),
  ]) {
    for (const findings of [[], [reportFinding]]) {
      const round = controlledRound()
      round.evidence.findings = findings
      round.evidence.subjects = []
      const result = await runRound({ ...files, ...target }, round.dependencies)
      assert.equal(
        result.status,
        "plan" in target && findings.length > 0 ? "failed" : "finished",
      )
      assert.equal(round.completions.length, findings.length === 0 ? 1 : 0)
      if (result.status === "failed") {
        assert.equal(
          result.reason,
          "The finished fix landed no commit for a plan target",
        )
        assert.equal(result.phase, "fix")
        assert.equal(result.sessionId, "fix-session")
        assert.equal(round.calls.at(-1)?.phase, "fix")
        assert.deepEqual(round.glances, [])
      }
    }
  }
})
test("every landed subject must parse under its repository's grammar", async () => {
  const round = controlledRound()
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      readRecords: async (root, _before, repository) =>
        landedRecords(
          repository,
          root === repoRoot
            ? ["example/impl-audit-1 oth clean: done"]
            : [
                "example/plan-audit ath growth-none B1 docs(x): a kind on a planning record",
              ],
        ),
    },
  )
  assert.equal(result.status, "failed")
  if (result.status === "failed") {
    assert.equal(result.phase, "fix")
    assert.match(result.reason, /no conventional kind/)
  }
  assert.equal(round.calls.at(-1)?.phase, "fix")
})
test("a fix needing a ruling is not graded or required to have landed work", async () => {
  const round = controlledRound()
  arrange(round, "ruling")
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      readRecords: async () => [],
    },
  )
  assert.equal(result.status, "awaiting-ruling")
  assert.deepEqual(result.commits, [])
  assert.deepEqual(round.settledWrites, [])
})
