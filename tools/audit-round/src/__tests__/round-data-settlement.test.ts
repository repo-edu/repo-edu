import assert from "node:assert/strict"
import { test } from "node:test"
import {
  type RoundFinding,
  reviewedRoundFindings,
} from "../round-data-findings.js"
import { settleRoundFindings } from "../round-data-settlement.js"
import { reportFinding } from "./round-data-fixture.js"

test("one finding recorded in both repositories settles once from the first record", () => {
  const findings = reviewedRoundFindings([
    reportFinding(1, "Shared correction", "B", "end-user"),
  ])
  const settled = settleRoundFindings(findings, [
    {
      repository: "repo-edu",
      subject:
        "example/impl-audit-1 oth growth-none B1 fix(audit-round): settle findings",
      message:
        "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:rare] [harm:low] [complexity:none] Shared correction: Apply the code correction.",
    },
    {
      repository: "plan",
      subject:
        "example/impl-audit-1 oth growth-none c1 docs(audit): settle findings",
      message:
        "- C [finding:1] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Shared plan correction: Apply the plan correction.",
    },
  ])

  assert.deepEqual(settled, [
    {
      ...findings[0],
      outcome: "kept",
      finalTier: null,
      finalReach: "developer",
      finalRarity: "rare",
    },
  ])
})

test("one repository cannot record the same finding number or unnumbered title twice", () => {
  const record = {
    repository: "repo-edu" as const,
    subject:
      "example/impl-audit-1 oth growth-none B1 fix(audit-round): settle findings",
    message:
      "- [B] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Repeated correction: Apply the correction.",
  }
  assert.throws(
    () => settleRoundFindings([], [record, record]),
    /title appears more than once/,
  )
  const numbered = {
    ...record,
    message:
      "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Repeated correction: Apply the correction.",
  }
  assert.throws(
    () =>
      settleRoundFindings(
        reviewedRoundFindings([reportFinding(1, "Report finding")]),
        [numbered, numbered],
      ),
    /number appears more than once/,
  )
})

test("a record bullet cannot name a finding the audit report does not have", () => {
  assert.throws(
    () =>
      settleRoundFindings(reviewedRoundFindings([reportFinding(1, "Only")]), [
        {
          repository: "repo-edu",
          subject:
            "example/impl-audit-1 oth growth-none B1 fix(audit-round): settle findings",
          message:
            "- [B] [finding:2] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Only: Apply the correction.",
        },
      ]),
    /names no audit report finding: 2/,
  )
})

test("unmatched deferred bullets keep the other repository's location", () => {
  const settled = settleRoundFindings(
    [],
    [
      {
        repository: "repo-edu",
        subject: "example/impl-audit-1 oth c1: defer the plan correction",
        message:
          "- [C] [plan:../plan/example.md#decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Plan deferral: Record the plan correction.",
      },
      {
        repository: "plan",
        subject: "example/impl-audit-1 oth c1: defer the code correction",
        message:
          "- C [area:tool-audit-round] [cover:cover-x] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Code deferral: Record the code correction.",
      },
    ],
  )
  assert.deepEqual(
    settled.map((finding) => [
      finding.title,
      finding.outcome,
      finding.location,
    ]),
    [
      [
        "Plan deferral",
        "unmatched",
        {
          kind: "deferred",
          repository: "plan",
          plan: "../plan/example.md#decisions",
        },
      ],
      [
        "Code deferral",
        "unmatched",
        {
          kind: "deferred",
          repository: "repo-edu",
          area: "tool-audit-round",
          covers: ["cover-x"],
        },
      ],
    ],
  )
})

test("a planning record can defer an unmatched finding to Repo Edu", () => {
  const settled = settleRoundFindings(
    [],
    [
      {
        repository: "plan",
        subject:
          "example/plan-audit oth growth-none B1: defer the code correction",
        message:
          "- B [field:excess] [area:tool-audit-round] [cover:cover-x] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Code deferral: Record the code correction.",
      },
    ],
  )

  assert.deepEqual(settled, [
    {
      number: null,
      title: "Code deferral",
      tier: "B",
      reach: "developer",
      rarity: "ordinary",
      complexity: "none",
      growthPattern: "none",
      location: {
        kind: "deferred",
        repository: "repo-edu",
        area: "tool-audit-round",
        covers: ["cover-x"],
      },
      reviews: [],
      outcome: "unmatched",
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
  ])
})

test("record numbers settle kept, dropped, narrowed and unmatched findings", () => {
  const findings = reviewedRoundFindings([
    reportFinding(1, "Kept finding"),
    reportFinding(2, "Dropped finding", "C"),
    reportFinding(3, "Narrowed finding", "B", "end-user"),
  ])
  const records = [
    {
      repository: "repo-edu" as const,
      subject:
        "example/impl-audit-1 oth growth-none B1C1d1 fix(audit-round): settle findings",
      message: [
        "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Retitled kept finding: Retain the correction.",
        "- [C] [finding:3] [area:tool-audit-round] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Narrowed finding: Keep the narrower result.",
        "- [D] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Unmatched finding: Record work found during the fix.",
      ].join("\n"),
    },
  ]

  const settled = settleRoundFindings(findings, records)
  const summary = Object.fromEntries(
    settled.map((finding) => [
      finding.title,
      {
        number: finding.number,
        outcome: finding.outcome,
        finalTier: finding.finalTier,
        finalReach: finding.finalReach,
        finalRarity: finding.finalRarity,
      },
    ]),
  )
  assert.deepEqual(summary, {
    "Kept finding": {
      number: 1,
      outcome: "kept",
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
    "Dropped finding": {
      number: 2,
      outcome: "dropped",
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
    "Narrowed finding": {
      number: 3,
      outcome: "kept",
      finalTier: "C",
      finalReach: null,
      finalRarity: null,
    },
    "Unmatched finding": {
      number: null,
      outcome: "unmatched",
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
  } satisfies Record<
    string,
    Pick<
      RoundFinding,
      "number" | "outcome" | "finalTier" | "finalReach" | "finalRarity"
    >
  >)
})
