import assert from "node:assert/strict"
import { test } from "node:test"
import { phaseResultContract } from "../phase-result-schema.js"
import { type AuditScope, auditReport, auditSchema } from "../report.js"
import {
  type RulerFinding,
  rulerReport,
  rulerSchema,
  unopenedSources,
} from "../ruler-report.js"
import { rebuttalReport, rebuttalSchema, vetReport, vetSchema } from "../vet.js"
import { pinned } from "./configured-runner.js"
import { testContext } from "./helpers.js"

const finding = {
  title: "Keep the record",
  tier: "C",
  growthPattern: "none",
  reach: "developer",
  rarity: "ordinary",
  harm: null,
  complexity: "none",
  evidence: "The source **holds**.",
} as const
const planning: AuditScope = {
  target: "example-widen.md",
  planPhase: "widening",
  heads: [{ repository: "plan", head: "abc12345" }],
}
const findings = [{ number: 2, tier: "C" as const }]

test("the audit writer numbers excess first and preserves evidence and settling", () => {
  const answer = auditSchema(planning).parse({
    opening: "Opening evidence.",
    findings: [
      {
        ...finding,
        location: { kind: "planning", field: "missing", section: "decisions" },
      },
      {
        ...finding,
        location: { kind: "planning", field: "excess", section: "decisions" },
      },
    ],
    settling: { recommendation: "settle", reason: "The shape holds." },
  })
  const { text, report } = auditReport(planning, answer)
  assert.match(
    text,
    /^# Planning round workflow\n\nTarget: example-widen\.md\nJudged repos: plan@abc123/m,
  )
  assert.match(
    text,
    /## Excess functionality\n\n### 1\. C: Keep the record\n\n\[field:excess\].*\n\nThe source \*\*holds\*\*\./,
  )
  assert.match(text, /## Missing functionality\n\n### 2\. C: Keep the record/)
  assert.match(text, /Settling: settle\. The shape holds\.$/)
  assert.deepEqual(
    report.findings.map(({ number }) => number),
    [1, 2],
  )
  assert.equal(
    auditSchema(planning).safeParse({
      ...answer,
      findings: [{ ...answer.findings[0], harm: "low" }],
    }).success,
    false,
  )
})

test("the implementation audit schema admits only locations allowed by the judged repos", () => {
  const plan = { repository: "plan", head: "abc12345" } as const
  const edu = { repository: "repo-edu", head: "def12345" } as const
  const locations = [
    { kind: "plan", section: "decisions" },
    { kind: "repo-edu", area: "tool-audit-round", covers: [] },
    {
      kind: "deferred",
      repository: "repo-edu",
      area: "tool-audit-round",
      covers: [],
    },
    { kind: "deferred", repository: "plan", plan: "example.md#decisions" },
  ]
  for (const [heads, expected] of [
    [[plan], [true, false, true, false]],
    [[edu], [false, true, false, true]],
    [
      [plan, edu],
      [true, true, false, false],
    ],
  ] as const) {
    const schema = auditSchema({
      target: "example.md 2",
      planPhase: null,
      heads,
    })
    assert.deepEqual(
      locations.map(
        (location) =>
          schema.safeParse({
            opening: "",
            findings: [{ ...finding, location }],
            settling: null,
          }).success,
      ),
      expected,
    )
  }
})

test("the exported audit contracts omit lookaheads and still check finding text", () => {
  const repoOnly: AuditScope = {
    target: "example.md 2",
    planPhase: null,
    heads: [{ repository: "repo-edu", head: "def12345" }],
  }
  const fileScope: AuditScope = {
    target: "packages/domain/src/roster.ts",
    planPhase: null,
    fileAudit: true,
    heads: [{ repository: "repo-edu", head: "def12345" }],
  }
  for (const reportScope of [planning, repoOnly, fileScope]) {
    const contract = phaseResultContract({
      ...testContext(
        "/repo-edu",
        reportScope.planPhase === null ? "implementation" : "planning",
      ),
      assistant: "codex",
      model: pinned("codex"),
      phase: "audit",
      arguments: ["audit.md", reportScope.target],
      reportScope,
      sessionId: null,
    })
    JSON.parse(contract.schema, (key, value: unknown) => {
      if (key === "pattern" && typeof value === "string")
        assert.doesNotMatch(value, /^\^\(\?[=!]/)
      return value
    })
  }

  // File-audit schema admits tier A/B and Repo Edu locations only, and enforces plan-question pairing.
  const fileAudit = auditSchema(fileScope)
  const validNoPlan = {
    ...finding,
    tier: "B",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
    needsPlan: false,
    planReason: "Single-function guard fix.",
    correction: "Add the missing guard.",
    seed: null,
  } as const
  const validSeed = {
    ...finding,
    tier: "A",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
    needsPlan: true,
    planReason: "Changes state ownership across files.",
    complexity: null,
    correction: null,
    seed: {
      name: "roster-ownership",
      scope: "roster validation ownership",
      files: ["packages/domain/src/roster.ts"],
    },
  } as const
  assert.equal(
    fileAudit.safeParse({
      opening: "",
      findings: [validNoPlan, validSeed],
      settling: null,
    }).success,
    true,
  )
  for (const bad of [
    { ...validNoPlan, tier: "C" },
    { ...validNoPlan, tier: "D" },
    {
      ...validNoPlan,
      location: { kind: "deferred", repository: "plan", plan: "example.md" },
    },
    { ...validNoPlan, correction: "   " },
    { ...validNoPlan, seed: validSeed.seed },
    { ...validSeed, complexity: "none" },
    { ...validSeed, correction: "Do not propose a fix." },
    { ...validSeed, seed: { ...validSeed.seed, name: "Not Kebab" } },
    { ...validSeed, seed: { ...validSeed.seed, name: "next" } },
    { ...validSeed, seed: { ...validSeed.seed, files: [] } },
    {
      ...validSeed,
      seed: { ...validSeed.seed, files: ["/abs/path.ts"] },
    },
    {
      ...validSeed,
      seed: { ...validSeed.seed, files: ["packages/../secret.ts"] },
    },
  ])
    assert.equal(
      fileAudit.safeParse({ opening: "", findings: [bad], settling: null })
        .success,
      false,
    )

  const schema = auditSchema(repoOnly)
  const accepts = (title: string, plan: string) =>
    schema.safeParse({
      opening: "",
      findings: [
        {
          ...finding,
          title,
          location: { kind: "deferred", repository: "plan", plan },
        },
      ],
      settling: null,
    }).success
  assert.ok(accepts("Review area: tool-audit-round", " example.md#decisions "))
  for (const plan of ["", " \t", "example].md", "example\n.md"])
    assert.ok(!accepts(finding.title, plan))
})

test("vet and rebuttal use the runner's finding identities and panel", () => {
  const vet = vetSchema(findings)
  const revised = {
    verdict: "revise",
    revisedTier: "B",
    explanation: "The reason.",
  }
  const { reviews, text } = vetReport(
    findings,
    vet.parse({ headDrift: null, verdicts: { 2: revised } }),
  )
  assert.equal(text, "### 2. [C] Revise to [B]\n\nThe reason.")
  assert.equal(
    vetReport(
      findings,
      vet.parse({
        headDrift: "Repo moved by one commit.",
        verdicts: { 2: revised },
      }),
    ).text,
    "Repo moved by one commit.\n\n### 2. [C] Revise to [B]\n\nThe reason.",
  )
  assert.throws(() =>
    vet.parse({
      headDrift: "",
      verdicts: { 2: { ...revised, revisedTier: "C" } },
    }),
  )
  assert.throws(() => vet.parse({ headDrift: "", verdicts: { 1: revised } }))
  const panel = [
    { vet: "obx", reviews },
    { vet: "abx", reviews: [{ number: 2, tier: "C", verdict: "accept" }] },
  ] as const
  const rebut = rebuttalSchema(findings, panel)
  const entry = { answer: "agree", explanation: "The change holds." }
  const reply = rebuttalReport(
    findings,
    panel,
    rebut.parse({ answers: { 2: { obx: entry } } }),
  )
  assert.equal(reply.text, "### 2. [C] [obx] Agree\n\nThe change holds.")
  assert.throws(() =>
    rebut.parse({ answers: { 2: { obx: entry, abx: entry } } }),
  )
  assert.throws(() => rebut.parse({ answers: {} }))
})

test("the ruler writes rulings before evidence, adds status and review lines, omits null drift and checks opened sources", () => {
  const rulerFindings: readonly RulerFinding[] = [
    {
      number: 2,
      tier: "C",
      title: "Drop redundant test guard",
      reviews: [
        { vet: "obx", verdict: "drop", answer: "contest" },
        { vet: "abx", verdict: "accept", answer: null },
      ],
    },
  ]
  const schema = rulerSchema(rulerFindings, ["obx", "abx"])
  const answer = {
    points: [
      {
        question: "Does it stand?",
        sources: [
          { source: "/repo/plan.md", place: "Decision 1" },
          { source: "abc123", place: null },
        ],
        record: "The decision covers the case.",
      },
      {
        question: "Did the case occur before?",
        sources: [],
        record: "Unchecked: the review names no earlier round.",
      },
    ],
    winner: ["obx"],
    reason: "The decision holds.",
    openChoice: "Which option applies?",
  }
  const { text, displayText, reading } = rulerReport(
    rulerFindings,
    schema.parse({ headDrift: null, findings: { 2: answer } }),
    "example-6-rule.obx.md",
  )
  assert.equal(
    text,
    [
      "# Ruler report",
      "## Rulings",
      "### 2. C (needs ruling): Drop redundant test guard",
      "Winner: obx. The decision holds.",
      "Open choice: Which option applies?",
      "Review: obx drop (contest), abx accept",
      "## Evidence",
      "### Finding 2",
      "#### Point 1: Does it stand?",
      "The decision covers the case.",
      "Opened:\n\n- `/repo/plan.md`, Decision 1\n- `abc123`",
      "#### Point 2: Did the case occur before?",
      "Unchecked: the review names no earlier round.",
    ].join("\n\n"),
  )
  assert.equal(
    displayText,
    [
      "### 2. C (needs ruling): Drop redundant test guard",
      "Winner: obx. The decision holds.",
      "Open choice: Which option applies?",
      "Review: obx drop (contest), abx accept",
      "Full evidence: `example-6-rule.obx.md`",
    ].join("\n\n"),
  )
  const dropped = rulerReport(
    rulerFindings,
    schema.parse({
      headDrift: "Repo Edu moved from abc123 to def456.",
      findings: { 2: { ...answer, openChoice: null } },
    }),
    "example-6-rule.obx.md",
  )
  assert.match(
    dropped.text,
    /^# Ruler report\n\nRepo Edu moved from abc123 to def456\.\n\n## Rulings\n\n### 2\. C \(dropped\): Drop redundant test guard/,
  )
  assert.match(
    dropped.displayText,
    /^Repo Edu moved from abc123 to def456\.\n\n### 2\. C \(dropped\): Drop redundant test guard/,
  )
  const keptAndMulti = rulerReport(
    [
      {
        number: 2,
        tier: "C",
        title: "Keep revised finding",
        reviews: [
          { vet: "obx", verdict: "revise", revisedTier: "D", answer: "agree" },
          { vet: "abx", verdict: "accept", answer: null },
        ],
      },
    ],
    schema.parse({
      headDrift: null,
      findings: {
        2: { ...answer, winner: ["obx", "abx"], openChoice: null },
      },
    }),
  )
  assert.match(
    keptAndMulti.text,
    /### 2\. C: Keep revised finding\n\nWinner: obx, abx\. The decision holds\.\n\nReview: obx revise to D \(agree\), abx accept/,
  )
  assert.doesNotMatch(keptAndMulti.displayText, /Full evidence:/)
  const reportWon = rulerReport(
    rulerFindings,
    schema.parse({
      headDrift: null,
      findings: { 2: { ...answer, winner: "report", openChoice: null } },
    }),
  )
  assert.match(
    reportWon.text,
    /### 2\. C: Drop redundant test guard\n\nWinner: report\./,
  )
  assert.deepEqual(
    unopenedSources(reading.sources, ["Read /repo/plan.md"], []),
    ["abc123"],
  )
  assert.deepEqual(
    unopenedSources(reading.sources, ["git show abc123"], ["/repo/plan.md"]),
    [],
  )
  assert.throws(() =>
    schema.parse({
      headDrift: null,
      findings: { 2: { ...answer, winner: ["gbx"] } },
    }),
  )
  const given: readonly RulerFinding[] = [
    ...rulerFindings,
    { number: 3, tier: "C", title: "Missing sources", reviews: [] },
  ]
  const incomplete = rulerSchema(given, ["obx", "abx"]).parse({
    headDrift: null,
    findings: { 2: answer, 3: { ...answer, points: answer.points.slice(1) } },
  })
  assert.throws(
    () => rulerReport(given, incomplete),
    /Ruler finding 3 names no opened source/,
  )
})
