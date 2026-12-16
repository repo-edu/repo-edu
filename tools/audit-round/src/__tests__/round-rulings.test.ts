import assert from "node:assert/strict"
import { test } from "node:test"
import { panelPhases } from "../phase-runs.js"
import type { RoundAccount } from "../round-data.js"
import type {
  ReportFinding,
  RoundFindingReview,
} from "../round-data-findings.js"
import type { RulingRequest } from "../round-dependencies.js"
import {
  openSeriousFindings,
  rulerFindings,
  seriousFindings,
} from "../round-rulings.js"
import type { RulingInput, RulingQuestion } from "../ruling-wait.js"
import { pinnedCoder, releases } from "./configured-runner.js"
import {
  arrange,
  controlledRound,
  dueDecision,
  files,
  landedRecords,
  openInCall,
  panelReports,
  panelSettings,
  panelSplit,
  phases,
  repoRoot,
  reportFinding,
  ruling,
  runRound,
  runRoundOn,
  runRoundWithAccount,
  secondReportFinding,
  vetReport,
  vetTag,
} from "./controlled-round.js"
import { testContext } from "./helpers.js"

test("a fix's own ruling waits for a reply then resumes the fix through normal completion and watch", async () => {
  const round = controlledRound()
  round.results.fix = { status: "needs-ruling", sessionId: "fix-session" }
  round.decide(dueDecision)
  const shown = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<RulingInput | null>()
  const requestRuling = async (request: RulingRequest) => {
    assert.equal(request.document, ruling)
    // The fix's ruling asks about no finding; its answer is the reply.
    assert.deepEqual(request.questions, [])
    shown.resolve()
    return reply.promise
  }
  const running = runRound(
    { ...files, plan: "example.md", scope: "1" },
    { ...round.dependencies, requestRuling },
  )
  await shown.promise
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    phases,
  )
  round.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
  }
  reply.resolve({ rulings: [], choices: [], reply: "Choose option 1." })
  assert.deepEqual(await running, {
    status: "finished",
    report: files.documents.report,
    cleanAudit: false,
    decision: null,
    watch: "green",
    deferralChain: "none",
    commits: landedRecords("repo-edu", round.evidence.subjects).map(
      ({ repository, sha }) => ({ repository, sha }),
    ),
  })
  const fixes = round.calls.filter((call) => call.phase === "fix")
  assert.equal(fixes.length, 2)
  assert.deepEqual(fixes[1], {
    ...fixes[0],
    sessionId: "fix-session",
    rulingReply: "Choose option 1.",
  })
  assert.equal(round.glances.length, 1)
  assert.deepEqual(
    round.calls.slice(-2).map((call) => call.phase),
    ["fix", "watch"],
  )
})
test("clarification can leave a decision open without creating a new fix session", async () => {
  const round = controlledRound()
  round.results.fix = { status: "needs-ruling", sessionId: "fix-session" }
  const replies = ["Explain option 2.", "Choose option 1."]
  const requested: RulingRequest[] = []
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      requestRuling: async (request) => {
        requested.push(request)
        const reply = replies.shift()
        assert.ok(reply)
        if (replies.length === 0)
          round.results.fix = {
            status: "finished",
            sessionId: "fix-session",
            settling: null,
          }
        return { rulings: [], choices: [], reply }
      },
    },
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(
    requested.map((request) => request.document),
    [ruling, ruling],
  )
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    [...phases, "fix", "fix"],
  )
  assert.deepEqual(
    round.calls
      .filter((call) => call.phase === "fix")
      .map((call) => call.sessionId),
    [null, "fix-session", "fix-session"],
  )
})
/** The release the test startup resolves Claude's `opus` alias to. */
const opusRelease = {
  assistant: "claude",
  model: "claude-opus-5",
  effort: "high",
} as const
for (const scenario of [
  { name: "auditor", side: "auditor" },
  {
    name: "vet",
    side: { vet: vetTag },
    fixer: { assistant: "claude", model: "opus", effort: "high" },
  },
  // The fixer names the release that the vetter's and the auditor's alias resolves to.
  { name: "aliased vet", side: { vet: vetTag }, fixer: opusRelease },
  {
    name: "aliased auditor and vet",
    side: { auditor: true, vet: vetTag },
    auditor: "claude",
    fixer: opusRelease,
  },
  {
    name: "neither",
    side: "neither",
    fixer: { assistant: "codex", model: "gpt-6-astra", effort: "high" },
  },
] as const) {
  test(`a contested B finding asks the user before the fix and names the ${scenario.name} fix model`, async () => {
    const round = controlledRound()
    round.evidence.rebuttalAnswer = "contest"
    const result = await runRound(
      {
        ...files,
        plan: "example.md",
        scope: "1",
        auditor: scenario.auditor ?? "codex",
        ...("fixer" in scenario
          ? { fixer: scenario.fixer, fixerSource: "test" }
          : {}),
      },
      round.dependencies,
    )
    assert.ok(result.status === "awaiting-ruling")
    // The question comes before any fix, so no fix session exists to resume.
    assert.equal(result.sessionId, null)
    assert.deepEqual(
      round.calls.map((call) => call.phase),
      ["audit", "vet", "rebut"],
    )
    assert.deepEqual(round.rulings, [
      {
        document: null,
        reports: [files.documents.report, vetReport, files.documents.rebut],
        fixerSide: scenario.side,
        questions: [{ finding: 1, needs: "winner" }],
        panel: [vetTag],
      },
    ])
  })
}
test("a panel of both assistants vets side by side, and every vet report reaches the rebuttal, the question and the fix", async () => {
  let running = 0
  let peak = 0
  const round = controlledRound(async (input) => {
    if (input.phase !== "vet") return
    running += 1
    peak = Math.max(peak, running)
    await new Promise((resolve) => setImmediate(resolve))
    running -= 1
  })
  const asked: RulingRequest[] = []
  const result = await runRoundOn(
    {
      ...files,
      documents: { ...files.documents, vets: panelReports },
      plan: "example.md",
      scope: "1",
      // The Claude vetter runs on the auditor's own model.
      auditor: "claude",
    },
    {
      ...round.dependencies,
      requestRuling: async (request) => {
        asked.push(request)
        return {
          rulings: [{ finding: 1, winner: ["obh"], reason: "The drop held." }],
          choices: [],
          reply: "",
        }
      },
      // Claude accepts the B finding and Codex drops it, so the panel splits.
      vetResult: async (vetReport) => ({
        reviews: [
          {
            number: 1,
            tier: "B",
            verdict: vetReport === panelReports[0] ? "accept" : "drop",
          },
        ],
      }),
      rebutResult: async () => [
        { number: 1, tier: "B", vet: "obh", answer: "agree" },
      ],
    },
    releases,
    panelSettings,
  )
  assert.equal(result.status, "finished")
  assert.equal(peak, 2)
  const vets = round.calls.filter((call) => call.phase === "vet")
  assert.deepEqual(
    vets.map(({ assistant, model, arguments: args }) => ({
      assistant,
      model,
      arguments: args,
    })),
    panelPhases("implementation", "claude", panelSettings).map(
      (run, index) => ({
        ...run,
        arguments: [files.documents.report, panelReports[index]],
      }),
    ),
  )
  const rebut = round.calls.find((call) => call.phase === "rebut")
  assert.deepEqual(rebut?.arguments, [
    files.documents.report,
    ...panelReports,
    files.documents.rebut,
  ])
  assert.deepEqual(asked, [
    {
      document: null,
      reports: [files.documents.report, ...panelReports, files.documents.rebut],
      fixerSide: { vet: "obh" },
      questions: [{ finding: 1, needs: "winner" }],
      panel: ["abh", "obh"],
    },
  ])
  const fix = round.calls.find((call) => call.phase === "fix")
  assert.deepEqual(fix?.arguments, [
    files.documents.report,
    ...panelReports,
    files.documents.rebut,
    {
      contests: [{ finding: 1, winner: ["obh"], reason: "The drop held." }],
    },
  ])
})
test("a split on a C finding goes to the ruler, whose winner reaches the fix without a ruling", async () => {
  const round = controlledRound()
  const result = await panelSplit(round, "C")
  assert.equal(result.status, "finished")
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["audit", "vet", "vet", "rebut", "rule", "fix"],
  )
  const rule = round.calls.find((call) => call.phase === "rule")
  assert.ok(rule?.phase === "rule")
  assert.deepEqual(rule.arguments, [
    files.documents.report,
    ...panelReports,
    files.documents.rebut,
    files.documents.ruler,
    { findings: [{ finding: 1, tier: "C" }] },
  ])
  assert.deepEqual(rule.panel, ["abh", "obh"])
  assert.equal(
    rule.assistant,
    panelSettings.implementationAudit.ruler.assistant,
  )
  // The fix reads the ruler report and receives the winner from its first call.
  const fix = round.calls.find((call) => call.phase === "fix")
  assert.deepEqual(fix?.arguments, [
    files.documents.report,
    ...panelReports,
    files.documents.rebut,
    files.documents.ruler,
    {
      contests: [
        { finding: 1, winner: "report", reason: "The finding stands." },
      ],
    },
  ])
  assert.deepEqual(round.rulings, [])
  assert.deepEqual(result.account.findings[0]?.ruling, {
    winner: "report",
    reason: "The finding stands.",
    namedBy: "ruler",
  })
})
test("a split on a B finding runs no ruler and goes to the user", async () => {
  const round = controlledRound()
  const result = await panelSplit(round, "B")
  assert.equal(result.status, "awaiting-ruling")
  assert.ok(!round.calls.some((call) => call.phase === "rule"))
  assert.deepEqual(
    round.rulings.map(({ questions }) => questions),
    [[{ finding: 1, needs: "winner" }]],
  )
})
test("a failed ruler fails the round before the fix starts", async () => {
  const round = controlledRound()
  round.results.rule = {
    status: "failed",
    sessionId: "rule-session",
    reason: "The ruler report names sources its session did not open: abc123",
  }
  const result = await panelSplit(round, "D")
  assert.equal(result.status, "failed")
  assert.ok(result.status === "failed")
  assert.equal(result.phase, "rule")
  assert.equal(result.sessionId, "rule-session")
  assert.ok(!round.calls.some((call) => call.phase === "fix"))
})
test("a contested C finding raised to B goes to the user", async () => {
  const round = controlledRound()
  round.evidence.findings = [secondReportFinding]
  round.evidence.revisedTier = "B"
  round.evidence.rebuttalAnswer = "contest"
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )
  assert.equal(result.status, "awaiting-ruling")
  assert.deepEqual(round.rulings[0]?.questions, [
    { finding: 2, needs: "winner" },
  ])
})
test("a contested C finding goes to the ruler, and the fix receives its winner", async () => {
  const round = controlledRound()
  round.evidence.findings = [secondReportFinding]
  round.evidence.rebuttalAnswer = "contest"
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(round.rulings, [])
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["audit", "vet", "rebut", "rule", "fix"],
  )
  const fix = round.calls.find((call) => call.phase === "fix")
  assert.ok(fix?.phase === "fix")
  assert.deepEqual(fix.arguments.at(-1), {
    contests: [
      {
        finding: secondReportFinding.number,
        winner: "report",
        reason: "The finding stands.",
      },
    ],
  })
})
test("a contested referral on a B finding asks the user for its winner", async () => {
  const round = controlledRound()
  round.evidence.vetVerdict = "needs-user-ruling"
  round.evidence.rebuttalAnswer = "contest"
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )
  assert.equal(result.status, "awaiting-ruling")
  assert.deepEqual(round.rulings[0]?.questions, [
    { finding: 1, needs: "winner" },
  ])
})
test("one wait before the fix asks every serious finding, and the fix's first call carries every winner", async () => {
  const round = controlledRound()
  round.evidence.findings = [
    reportFinding,
    { ...secondReportFinding, tier: "B" },
  ]
  round.evidence.rebuttalAnswer = "contest"
  const asked: (readonly RulingQuestion[])[] = []
  const result = await runRoundWithAccount(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      rebutResult: async () =>
        [1, 2].map((number) => ({
          number,
          tier: "B" as const,
          vet: vetTag,
          answer: "contest" as const,
        })),
      requestRuling: async (input) => {
        asked.push(input.questions)
        // The fixer starts only after every required decision arrived.
        assert.ok(!round.calls.some((call) => call.phase === "fix"))
        return {
          rulings: [
            {
              finding: 1,
              winner: [vetTag],
              reason: "The vet read the contract.",
            },
            { finding: 2, winner: "report", reason: "The finding stands." },
          ],
          choices: [],
          reply: "",
        }
      },
    },
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(asked, [
    [
      { finding: 1, needs: "winner" },
      { finding: 2, needs: "winner" },
    ],
  ])
  assert.deepEqual(
    result.account.findings.map((finding) => finding.ruling),
    [
      {
        winner: [vetTag],
        reason: "The vet read the contract.",
        namedBy: "user",
      },
      { winner: "report", reason: "The finding stands.", namedBy: "user" },
    ],
  )
  const fixes = round.calls.filter((call) => call.phase === "fix")
  assert.equal(fixes.length, 1)
  assert.deepEqual(fixes.map(openInCall), [[]])
  assert.deepEqual(fixes[0]?.arguments.at(-1), {
    contests: [
      { finding: 1, winner: [vetTag], reason: "The vet read the contract." },
      { finding: 2, winner: "report", reason: "The finding stands." },
    ],
  })
})
for (const { name, verdict, answer, asked } of [
  {
    name: "an agreed referral",
    verdict: "needs-user-ruling",
    answer: "agree",
    asked: true,
  },
  {
    name: "a referral the rebuttal keeps for the user",
    verdict: "needs-user-ruling",
    answer: "for-user-ruling",
    asked: true,
  },
  {
    name: "a revision the rebuttal sends to the user",
    verdict: "revise",
    answer: "for-user-ruling",
    asked: true,
  },
  {
    name: "an agreed revision",
    verdict: "revise",
    answer: "agree",
    asked: false,
  },
] as const) {
  test(`${name} ${asked ? "asks the user for a choice that reaches the fix unstored" : "asks the user nothing"}`, async () => {
    const round = controlledRound()
    round.evidence.vetVerdict = verdict
    round.evidence.rebuttalAnswer = answer
    const result = await runRoundWithAccount(
      { ...files, plan: "example.md", scope: "1" },
      {
        ...round.dependencies,
        requestRuling: async (request) => {
          round.rulings.push(request)
          return {
            rulings: [],
            choices: [{ finding: 1, choice: "Keep the field." }],
            reply: "",
          }
        },
      },
    )
    assert.equal(result.status, "finished")
    assert.deepEqual(
      round.rulings.map((request) => request.questions),
      asked ? [[{ finding: 1, needs: "choice" }]] : [],
    )
    // No dispute, so the fix receives no contest object, and a choice credits
    // no reviewer, so the finding stores no ruling.
    const fix = round.calls.find((call) => call.phase === "fix")
    assert.deepEqual(fix?.arguments, [
      files.documents.report,
      vetReport,
      files.documents.rebut,
      ...(asked
        ? [{ choices: [{ finding: 1, choice: "Keep the field." }] }]
        : []),
    ])
    assert.equal(result.account.findings[0]?.ruling, undefined)
  })
}
for (const choice of [null, "Whether to keep the field."] as const) {
  test(`an automatic ruling ${choice === null ? "without an open choice asks the user nothing" : "with an open choice asks the user for it and keeps the ruler's winner"}`, async () => {
    const round = controlledRound()
    round.evidence.findings = [secondReportFinding]
    round.evidence.rebuttalAnswer = "contest"
    round.ruler.choice = choice
    const result = await runRoundWithAccount(
      { ...files, plan: "example.md", scope: "1" },
      {
        ...round.dependencies,
        requestRuling: async (request) => {
          round.rulings.push(request)
          // The ruler ran before the user is asked.
          assert.deepEqual(
            round.calls.map((call) => call.phase),
            ["audit", "vet", "rebut", "rule"],
          )
          return {
            rulings: [],
            choices: [{ finding: 2, choice: "Keep the field." }],
            reply: "",
          }
        },
      },
    )
    assert.equal(result.status, "finished")
    assert.deepEqual(
      round.rulings.map((request) => request.questions),
      choice === null ? [] : [[{ finding: 2, needs: "choice" }]],
    )
    assert.deepEqual(result.account.findings[0]?.ruling, {
      winner: "report",
      reason: "The finding stands.",
      namedBy: "ruler",
      ...(choice === null ? {} : { withChoice: true }),
    })
    const fix = round.calls.find((call) => call.phase === "fix")
    assert.deepEqual(fix?.arguments.slice(4), [
      {
        contests: [
          { finding: 2, winner: "report", reason: "The finding stands." },
        ],
      },
      ...(choice === null
        ? []
        : [{ choices: [{ finding: 2, choice: "Keep the field." }] }]),
    ])
  })
}
test("a mixed round asks the user's winner, the ruler's open choice and an agreed referral in one wait", async () => {
  const round = controlledRound()
  const thirdFinding = {
    ...reportFinding,
    number: 3,
    title: "Third fixture finding",
    tier: "D",
  } as const
  round.evidence.findings = [reportFinding, secondReportFinding, thirdFinding]
  round.ruler.choice = "Whether to keep the field."
  const asked: RulingRequest[] = []
  const result = await runRoundWithAccount(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      vetResult: async () => ({
        reviews: round.evidence.findings.map((finding) => ({
          number: finding.number,
          tier: finding.tier,
          verdict: finding.number === 3 ? "needs-user-ruling" : "revise",
        })),
      }),
      rebutResult: async () =>
        round.evidence.findings.map((finding) => ({
          number: finding.number,
          tier: finding.tier,
          vet: vetTag,
          answer: finding.number === 3 ? "agree" : "contest",
        })),
      requestRuling: async (request) => {
        asked.push(request)
        return {
          rulings: [
            { finding: 1, winner: [vetTag], reason: "The vet was right." },
          ],
          choices: [
            { finding: 1, choice: "Take the smaller rule." },
            { finding: 2, choice: "Keep the field." },
            { finding: 3, choice: "Drop the test." },
          ],
          reply: "",
        }
      },
    },
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["audit", "vet", "rebut", "rule", "fix"],
  )
  assert.deepEqual(
    asked.map((request) => request.questions),
    [
      [
        { finding: 1, needs: "winner" },
        { finding: 2, needs: "choice" },
        { finding: 3, needs: "choice" },
      ],
    ],
  )
  assert.deepEqual(asked[0]?.reports, [
    files.documents.report,
    vetReport,
    files.documents.rebut,
    files.documents.ruler,
  ])
  assert.deepEqual(
    result.account.findings.map((finding) => finding.ruling?.namedBy),
    ["user", "ruler", undefined],
  )
  const fix = round.calls.find((call) => call.phase === "fix")
  assert.deepEqual(fix?.arguments.slice(4), [
    {
      contests: [
        { finding: 1, winner: [vetTag], reason: "The vet was right." },
        { finding: 2, winner: "report", reason: "The finding stands." },
      ],
    },
    {
      choices: [
        { finding: 1, choice: "Take the smaller rule." },
        { finding: 2, choice: "Keep the field." },
        { finding: 3, choice: "Drop the test." },
      ],
    },
  ])
})
test("a fix that starts with a serious contest still open is commit-blocked and cannot finish", async () => {
  const round = controlledRound()
  round.evidence.rebuttalAnswer = "contest"

  // The waiting run refuses an answer without the winner; a coordinator that
  // still received one starts the fix commit-blocked.
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      requestRuling: async () => ({ rulings: [], choices: [], reply: "" }),
    },
  )

  assert.equal(result.status, "failed")
  if (result.status !== "failed") return
  assert.equal(result.phase, "fix")
  assert.match(result.reason, /finished fix left serious contests.*finding 1/)
  assert.deepEqual(
    round.calls.filter((call) => call.phase === "fix").map(openInCall),
    [[1]],
  )
})
/** Round data whose one finding the panel reviewed as given. */
function reviewedAccount(
  tier: ReportFinding["tier"],
  ...reviews: readonly RoundFindingReview[]
): RoundAccount {
  return {
    settling: "",
    judgedRepos: ["repo-edu"],
    findings: [
      {
        ...reportFinding,
        tier,
        reviews: [...reviews],
        outcome: null,
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
  }
}
const panelReview = (
  vet: string,
  verdict: RoundFindingReview["verdict"],
  answer: RoundFindingReview["answer"] = verdict === "accept" ? null : "agree",
  revisedTier?: RoundFindingReview["revisedTier"],
): RoundFindingReview => ({
  vet,
  verdict,
  ...(revisedTier === undefined ? {} : { revisedTier }),
  answer,
})
test("each pair of different verdict words on a B finding is a split the user rules on", () => {
  const verdicts = ["accept", "revise", "drop", "needs-user-ruling"] as const
  for (const [index, first] of verdicts.entries())
    for (const second of verdicts.slice(index + 1)) {
      const account = reviewedAccount(
        "B",
        panelReview("abx", first),
        panelReview("obh", second),
      )
      assert.deepEqual(seriousFindings(account), [1], `${first} and ${second}`)
      assert.deepEqual(rulerFindings(account), [], `${first} and ${second}`)
    }
})
test("two vetters that both send a finding to the user do not split", () => {
  const account = reviewedAccount(
    "C",
    panelReview("abx", "needs-user-ruling", "for-user-ruling"),
    panelReview("obh", "needs-user-ruling", "for-user-ruling"),
  )
  assert.deepEqual(seriousFindings(account), [])
  assert.deepEqual(rulerFindings(account), [])
})
test("two revisions split only when the rebuttal does not agree with both", () => {
  assert.deepEqual(
    seriousFindings(
      reviewedAccount(
        "A",
        panelReview("abx", "revise"),
        panelReview("obh", "revise", "agree", "C"),
      ),
    ),
    [],
  )
  for (const answer of ["contest", "for-user-ruling"] as const)
    assert.deepEqual(
      seriousFindings(
        reviewedAccount(
          "B",
          panelReview("abx", "revise"),
          panelReview("obh", "revise", answer),
        ),
      ),
      [1],
      answer,
    )
})
test("the ruler judges every contest and split on a finding no side graded A or B", () => {
  const judges = (
    tier: ReportFinding["tier"],
    ...reviews: readonly RoundFindingReview[]
  ) => {
    const account = reviewedAccount(tier, ...reviews)
    return { user: seriousFindings(account), ruler: rulerFindings(account) }
  }
  for (const tier of ["C", "D"] as const) {
    assert.deepEqual(
      judges(tier, panelReview("abx", "accept"), panelReview("obh", "drop")),
      { user: [], ruler: [1] },
      `${tier} split`,
    )
    assert.deepEqual(
      judges(
        tier,
        panelReview("abx", "drop", "contest"),
        panelReview("obh", "drop"),
      ),
      { user: [], ruler: [1] },
      `${tier} contest`,
    )
  }
  // One side's higher grade keeps the finding with the user.
  assert.deepEqual(
    judges(
      "C",
      panelReview("abx", "accept"),
      panelReview("obh", "revise", "agree", "B"),
    ),
    { user: [1], ruler: [] },
  )
  // A finding without a contest or a split needs no judge.
  assert.deepEqual(
    judges("C", panelReview("abx", "revise"), panelReview("obh", "revise")),
    { user: [], ruler: [] },
  )
})
test("a contest on one of two agreeing vetters goes to the user", () => {
  const account = reviewedAccount(
    "B",
    panelReview("abx", "drop", "contest"),
    panelReview("obh", "drop"),
  )
  assert.deepEqual(seriousFindings(account), [1])
  const [finding] = account.findings
  assert.ok(finding)
  assert.deepEqual(
    openSeriousFindings({
      ...account,
      findings: [
        {
          ...finding,
          ruling: {
            winner: ["abx", "obh"],
            reason: "Both drops held.",
            namedBy: "user",
          },
        },
      ],
    }),
    [],
  )
})
test("a resumed fix failure retains the session and never deletes the reports", async () => {
  const round = controlledRound()
  round.results.fix = { status: "needs-ruling", sessionId: "fix-session" }
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      requestRuling: async () => {
        round.results.fix = {
          status: "failed",
          sessionId: "fix-session",
          reason: "Resume failed",
        }
        return { rulings: [], choices: [], reply: "Choose option 1." }
      },
    },
  )
  assert.equal(result.status, "failed")
  if (result.status === "failed") {
    assert.equal(result.phase, "fix")
    assert.equal(result.sessionId, "fix-session")
  }
  assert.equal(round.glances.length, 0)
})
for (const operation of ["requestRuling"] as const) {
  test(`a failed ${operation} retains the fix session without retrying`, async () => {
    const round = controlledRound()
    round.results.fix = {
      status: "needs-ruling",
      sessionId: "fix-session",
    }
    let attempts = 0
    const result = await runRound(
      { ...files, plan: "example.md", scope: "1" },
      {
        ...round.dependencies,
        async [operation]() {
          attempts += 1
          throw new Error("Ruling input unavailable")
        },
      },
    )

    assert.equal(attempts, 1)
    assert.deepEqual(round.rulings, [])
    assert.deepEqual(result, {
      status: "failed",
      phase: "ruling-input",
      assistant: "codex",
      model: pinnedCoder(),
      sessionId: "fix-session",
      ...testContext(repoRoot),
      reason: "Ruling input unavailable",
      commits: landedRecords("repo-edu", round.evidence.subjects).map(
        ({ repository, sha }) => ({ repository, sha }),
      ),
    })
  })
}
test("a failed question before the fix stops the round without a fix session", async () => {
  const round = controlledRound()
  round.evidence.rebuttalAnswer = "contest"
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      async requestRuling() {
        throw new Error("Ruling input unavailable")
      },
    },
  )
  assert.deepEqual(result, {
    status: "failed",
    phase: "ruling-input",
    assistant: "codex",
    model: pinnedCoder(),
    sessionId: null,
    ...testContext(repoRoot),
    reason: "Ruling input unavailable",
    commits: [],
  })
  assert.ok(!round.calls.some((call) => call.phase === "fix"))
})
test("a missing ruling fails the fix before user input", async () => {
  const round = controlledRound()
  arrange(round, "ruling")
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      async checkFile(file) {
        if (file === ruling) throw new Error("Missing ruling")
      },
    },
  )
  assert.deepEqual(result, {
    status: "failed",
    phase: "fix",
    sessionId: "fix-session",
    assistant: "codex",
    model: pinnedCoder(),
    ...testContext(repoRoot),
    reason: "Missing ruling",
    commits: landedRecords("repo-edu", round.evidence.subjects).map(
      ({ repository, sha }) => ({ repository, sha }),
    ),
  })
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["audit", "vet", "rebut", "fix"],
  )
  assert.deepEqual(round.rulings, [])
})
