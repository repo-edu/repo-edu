import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import {
  type ImplementationRoundData,
  implementationRoundFileSchema,
} from "../round-data.js"
import { type SingleRoundData, writeRoundData } from "../round-data-files.js"
import {
  findingSplit,
  type RoundFinding,
  type RoundFindingReview,
  reviewedRoundFindings,
  reviewsSplit,
} from "../round-data-findings.js"
import { fixture } from "./helpers.js"
import {
  entry,
  measured,
  reportFinding,
  settings,
} from "./round-data-fixture.js"

test("round data stores a revised tier that differs from the audit report tier", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const findings = reviewedRoundFindings(
    [reportFinding(1, "Retiered finding")],
    [
      {
        vet: "abh",
        reviews: [
          { number: 1, tier: "B", verdict: "revise", revisedTier: "C" },
        ],
      },
    ],
  )

  writeRoundData(path, {
    ...entry("example-impl-audit-01..01", 1),
    findings: [...findings],
  })

  const file = implementationRoundFileSchema.parse(
    JSON.parse(await readFile(path, "utf8")),
  )
  assert.deepEqual(file.rounds[0]?.findings[0]?.reviews, [
    { vet: "abh", verdict: "revise", revisedTier: "C", answer: null },
  ])
  const [finding] = findings
  assert.ok(finding)
  const review = finding.reviews[0]
  assert.ok(review)
  for (const changed of [
    { ...review, revisedTier: "B" as const },
    { ...review, verdict: "drop" as const },
  ])
    assert.throws(() =>
      writeRoundData(path, {
        ...entry("example-impl-audit-01..01", 1),
        findings: [{ ...finding, reviews: [changed] }],
      }),
    )
})

test("round data stores a contested verdict's user winner and reason together", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const [finding] = reviewedRoundFindings(
    [reportFinding(1, "Ruled contest")],
    [{ vet: "abh", reviews: [{ number: 1, tier: "B", verdict: "drop" }] }],
    [{ number: 1, tier: "B", vet: "abh", answer: "contest" }],
  )
  assert.ok(finding)
  const write = (ruled: RoundFinding) =>
    writeRoundData(path, {
      ...entry("example-impl-audit-01..01", 1),
      findings: [ruled],
    })
  const ruling = (winner: unknown, reason = "The vet applied the contract.") =>
    ({
      ...finding,
      ruling: { winner, reason, namedBy: "user" },
    }) as RoundFinding

  for (const winner of ["report", "neither", ["abh"], ["abh", "oth"]]) {
    write(ruling(winner))
    assert.deepEqual(
      implementationRoundFileSchema.parse(
        JSON.parse(await readFile(path, "utf8")),
      ).rounds[0]?.findings[0]?.ruling,
      { winner, reason: "The vet applied the contract.", namedBy: "user" },
    )
  }
  for (const winner of ["vet", "auditor", [], ["vet"]])
    assert.throws(() => write(ruling(winner)))
  assert.throws(() => write(ruling("report", "First line.\nSecond line.")))
  assert.throws(() =>
    write({
      ...ruling("report"),
      reviews: finding.reviews.map((review) => ({
        ...review,
        answer: "agree",
      })),
    }),
  )
})

test("round data stores a ruling on a split the rebuttal agreed with", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const [finding] = reviewedRoundFindings(
    [reportFinding(1, "Ruled split")],
    [
      { vet: "abx", reviews: [{ number: 1, tier: "B", verdict: "drop" }] },
      { vet: "obx", reviews: [{ number: 1, tier: "B", verdict: "accept" }] },
    ],
    [{ number: 1, tier: "B", vet: "abx", answer: "agree" }],
  )
  assert.ok(finding)
  const ruled: RoundFinding = {
    ...finding,
    ruling: {
      winner: ["obx"],
      reason: "The finding stands as written.",
      namedBy: "user",
    },
  }
  writeRoundData(path, {
    ...entry("example-impl-audit-01..01", 1),
    findings: [ruled],
  })
  assert.deepEqual(
    implementationRoundFileSchema.parse(
      JSON.parse(await readFile(path, "utf8")),
    ).rounds[0]?.findings[0]?.ruling,
    ruled.ruling,
  )
  // Two drops the rebuttal agreed with neither split nor contest.
  assert.throws(() =>
    writeRoundData(path, {
      ...entry("example-impl-audit-01..01", 1),
      findings: [
        {
          ...ruled,
          reviews: ruled.reviews.map((review) => ({
            ...review,
            verdict: "drop",
            answer: "agree",
          })),
        },
      ],
    }),
  )
})

const review = (
  vet: string,
  verdict: RoundFindingReview["verdict"],
  answer: RoundFindingReview["answer"] = verdict === "accept" ? null : "agree",
): RoundFindingReview => ({ vet, verdict, answer })

test("two vetters split on every pair of different verdict words", () => {
  const verdicts = ["accept", "revise", "drop", "needs-user-ruling"] as const
  for (const [index, first] of verdicts.entries())
    for (const second of verdicts.slice(index + 1)) {
      assert.equal(
        reviewsSplit(review("abx", first), review("obx", second)),
        true,
        `${first} and ${second}`,
      )
      assert.equal(
        findingSplit([review("abx", first), review("obx", second)]),
        true,
      )
    }
})

test("two vetters with the same verdict split only on revisions the rebuttal does not both agree with", () => {
  for (const verdict of ["accept", "drop", "needs-user-ruling"] as const)
    assert.equal(
      reviewsSplit(review("abx", verdict), review("obx", verdict)),
      false,
      verdict,
    )
  assert.equal(
    reviewsSplit(review("abx", "drop", "contest"), review("obx", "drop")),
    false,
  )
  assert.equal(
    reviewsSplit(review("abx", "revise"), review("obx", "revise")),
    false,
  )
  for (const answer of ["contest", "for-user-ruling"] as const)
    assert.equal(
      reviewsSplit(review("abx", "revise"), review("obx", "revise", answer)),
      true,
      answer,
    )
})

test("a panel of three splits when any pair of its vetters splits", () => {
  assert.equal(
    findingSplit([
      review("abx", "revise"),
      review("obx", "revise"),
      review("ath", "revise", "contest"),
    ]),
    true,
  )
  assert.equal(findingSplit([review("abx", "drop")]), false)
  assert.equal(findingSplit([]), false)
})

test("a single-vetter round rewritten to the panel form keeps every verdict, answer and winner", async (t) => {
  const f = await fixture(t)
  const path = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const reviewed = (
    number: number,
    review: Omit<RoundFinding["reviews"][number], "vet">,
    ruling?: Omit<NonNullable<RoundFinding["ruling"]>, "namedBy">,
  ): RoundFinding => ({
    ...reportFinding(number, `Rewritten finding ${number}`),
    reviews: [{ vet: "obx", ...review }],
    ...(ruling === undefined ? {} : { ruling: { ...ruling, namedBy: "user" } }),
    outcome: "kept",
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  })
  const findings = [
    reviewed(1, { verdict: "accept", answer: null }),
    reviewed(2, { verdict: "revise", revisedTier: "C", answer: "agree" }),
    reviewed(
      3,
      { verdict: "drop", answer: "contest" },
      {
        winner: ["obx"],
        reason: "The vet's drop held.",
      },
    ),
    reviewed(
      4,
      { verdict: "drop", answer: "contest" },
      {
        winner: "report",
        reason: "The finding stood as written.",
      },
    ),
    reviewed(
      5,
      { verdict: "revise", answer: "contest" },
      {
        winner: "neither",
        reason: "A third correction was right.",
      },
    ),
    reviewed(6, { verdict: "needs-user-ruling", answer: "for-user-ruling" }),
    {
      ...reportFinding(7, "Unreviewed finding"),
      reviews: [],
      outcome: "dropped",
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
  ] satisfies RoundFinding[]
  const round: SingleRoundData<ImplementationRoundData> = {
    ...entry("example-impl-audit-01..01", 1),
    settings: {
      ...settings,
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "xhigh" }],
    },
    phases: [
      {
        phase: "vet",
        tag: "obx",
        assistant: "codex",
        model: "gpt-5.6-sol",
        effort: "xhigh",
        ...measured,
      },
    ],
    findings,
  }

  writeRoundData(path, round)

  assert.deepEqual(
    implementationRoundFileSchema.parse(
      JSON.parse(await readFile(path, "utf8")),
    ).rounds[0],
    round,
  )
})

test("each vetter's review and its rebuttal answer stay attached to audit report finding identity", () => {
  assert.deepEqual(
    reviewedRoundFindings(
      [reportFinding(1, "Reviewed finding"), reportFinding(2, "Accepted")],
      [
        {
          vet: "abx",
          reviews: [
            { number: 1, tier: "B", verdict: "revise", revisedTier: "C" },
            { number: 2, tier: "B", verdict: "accept" },
          ],
        },
        {
          vet: "obx",
          reviews: [
            { number: 1, tier: "B", verdict: "accept" },
            { number: 2, tier: "B", verdict: "accept" },
          ],
        },
      ],
      [{ number: 1, tier: "B", vet: "abx", answer: "contest" }],
    ),
    [
      {
        ...reportFinding(1, "Reviewed finding"),
        reviews: [
          {
            vet: "abx",
            verdict: "revise",
            revisedTier: "C",
            answer: "contest",
          },
          { vet: "obx", verdict: "accept", answer: null },
        ],
        outcome: null,
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
      {
        ...reportFinding(2, "Accepted"),
        reviews: [
          { vet: "abx", verdict: "accept", answer: null },
          { vet: "obx", verdict: "accept", answer: null },
        ],
        outcome: null,
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
  )
})
