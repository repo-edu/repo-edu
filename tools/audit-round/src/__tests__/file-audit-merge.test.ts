import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import type { CleanInput } from "../clean.js"
import { commitStamps } from "../commit-stamps.js"
import { runFileAudit } from "../file-audit.js"
import {
  applyMergedWinners,
  fileAuditMergeReport,
  fileAuditMergeSchema,
  mergedContestScope,
  mergedRulingQuestions,
  openMergedContests,
} from "../file-audit-merge.js"
import {
  hasStoppedFileAudit,
  readFileAuditRecords,
  writeFileAuditRecord,
} from "../file-audit-records.js"
import {
  latestStoppedFileRoundKind,
  prepareParallelRound,
  runMultiFileRound,
} from "../file-audit-round.js"
import {
  type FileTarget,
  fileAuditFolder,
  fileAuditLabel,
} from "../file-target.js"
import { type RanPhase, type RunEntry, slotKey } from "../output-format.js"
import { roundRun as roundRunCore } from "../output-runs.js"
import type { PhaseInput } from "../phase.js"
import { phaseResultContract } from "../phase-result-schema.js"
import {
  readFileAuditRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import {
  type FixSeedEntry,
  type ReportFinding,
  type RoundFinding,
  roundFindingSchema,
} from "../round-data-findings.js"
import type { LandedRecord, RulingRequest } from "../round-dependencies.js"
import {
  documentTag,
  phaseFilename,
  planRoundFile,
  seriesFile,
  transcriptNameStart,
} from "../round-paths.js"
import {
  admitAnswer,
  answerFormText,
  type RulingInput,
  type WaitingRuling,
  waitingRulingText,
} from "../ruling-wait.js"
import { RunClock } from "../run-clock.js"
import { lookupSeedForTry } from "../seed-try-records.js"
import { listedSeat } from "../selection.js"
import type { RoundSettings } from "../settings.js"
import { RoundOutput, releases, testSettings } from "./configured-runner.js"
import { controlledRound, runRoundOn } from "./controlled-round.js"
import { testContext } from "./helpers.js"

const source = "packages/domain/src/roster.ts"
const peerSource = "packages/application/src/roster-workflows.ts"
const fileTarget: FileTarget = { roundKind: "implementation", source }
const fileLabel = fileAuditLabel(source)
const baseHead = "a".repeat(40)

function makeNoPlanFinding(
  number: number,
  title: string,
  tier: "A" | "B" = "B",
  reviews: RoundFinding["reviews"] = [
    { vet: "abh", verdict: "accept", answer: null },
  ],
): RoundFinding {
  return {
    number,
    title,
    tier,
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
    reviews,
    outcome: null,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  }
}

function makeSeedFinding(
  number: number,
  name: string,
  title: string,
  tier: "A" | "B" = "B",
  reviews: RoundFinding["reviews"] = [
    { vet: "abh", verdict: "accept", answer: null },
  ],
): RoundFinding {
  return {
    number,
    title,
    tier,
    reach: "end-user",
    rarity: "rare",
    harm: "high",
    seed: {
      name,
      scope: `ownership of ${name}`,
      files: [source, peerSource],
    },
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
    reviews,
    outcome: null,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  }
}

function multiAuditorSettings(): RoundSettings {
  const config = structuredClone(testSettings)
  config.fileAudit = {
    ...config.fileAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }
  return config
}

test("fileAuditMergeSchema carries no questions field and validates grouping invariants", () => {
  const contract = phaseResultContract({
    ...testContext("/tmp/repo-edu", "implementation"),
    phase: "merge",
    fileAudit: true,
    assistant: "claude",
    model: {
      model: { value: "opus", source: "audit-round file-audit merger" },
      effort: { value: "high", source: "audit-round file-audit merger" },
    },
    target: source,
    reports: [
      {
        auditor: 1,
        tag: "abh",
        findings: [makeNoPlanFinding(1, "Shared null bug")],
      },
      {
        auditor: 2,
        tag: "gbh",
        findings: [makeSeedFinding(1, "shared-owner", "Shared null bug")],
      },
    ],
    arguments: [
      source,
      [
        {
          auditor: 1,
          tag: "abh",
          audit: "/tmp/audit-1.md",
          vets: ["/tmp/vet-1.md"],
          rebut: null,
        },
        {
          auditor: 2,
          tag: "gbh",
          audit: "/tmp/audit-2.md",
          vets: ["/tmp/vet-2.md"],
          rebut: null,
        },
      ],
      "/tmp/merge.md",
    ],
    sessionId: null,
  })
  const parsedSchema = JSON.parse(contract.schema) as {
    properties: {
      report: {
        anyOf?: { properties?: Record<string, unknown> }[]
        properties?: Record<string, unknown>
      }
    }
  }
  const reportText = JSON.stringify(parsedSchema.properties.report)
  assert.equal(reportText.includes('"questions"'), false)

  const reports = [
    {
      auditor: 1,
      tag: "abh",
      findings: [
        makeNoPlanFinding(1, "Shared guard bug", "B"),
        makeSeedFinding(2, "roster-state-owner", "Split roster state", "A"),
      ],
    },
    {
      auditor: 2,
      tag: "gbh",
      findings: [makeSeedFinding(1, "guard-redesign", "Shared guard bug", "A")],
    },
  ]

  // Valid merge: mixed plan answers chooses the no-plan finding, carries reason for 2+ and null for solo.
  const valid = fileAuditMergeReport(
    source,
    reports,
    fileAuditMergeSchema().parse({
      entries: [
        {
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          tier: "A",
          reason:
            "Both findings name roster.ts:42 where missing validation lets empty input pass; read roster.ts:40-48.",
        },
        {
          sources: [{ auditor: 1, finding: 2 }],
          chosen: { auditor: 1, finding: 2 },
          tier: "A",
          reason: null,
        },
      ],
    }),
  )
  assert.equal(valid.merge.groups.length, 2)
  assert.equal(valid.merge.findings.length, 2)
  assert.equal(valid.merge.findings[0]?.tier, "A")
  assert.equal(valid.merge.findings[0]?.seed, undefined)
  assert.equal(valid.merge.findings[0]?.complexity, "low")
  assert.equal(valid.merge.findings[1]?.seed?.name, "roster-state-owner")
  assert.match(valid.text, /^# File-audit merge report/m)
  assert.doesNotMatch(valid.text, /## Merged findings/)
  assert.match(valid.text, /Needs a plan: mixed/)
  assert.match(valid.text, /Grouping reason: Both findings name roster\.ts:42/)
  assert.match(valid.text, /#### Seed/)
  const sharedSection =
    valid.text
      .split("## Shared findings\n\n")[1]
      ?.split("\n\n## Findings from auditor 1 (abh)")[0] ?? ""
  assert.ok(
    sharedSection.startsWith(
      "### 1. [A] Accept (needs ruling) — Shared guard bug\n",
    ),
  )
  assert.match(
    sharedSection,
    /Review: needs user choice\n\n- Auditor 1 \(abh\) finding 1 \(B\): kept; abh accept\n- Auditor 2 \(gbh\) finding 1 \(A\): kept; abh accept/,
  )
  assert.match(sharedSection, /Joined findings:/)
  assert.match(sharedSection, /Chosen source:/)
  assert.match(
    sharedSection,
    /Grouping reason: Both findings name roster\.ts:42/,
  )
  const auditor1Section =
    valid.text
      .split("## Findings from auditor 1 (abh)\n\n")[1]
      ?.split("\n\n## Findings from auditor 2 (gbh)")[0] ?? ""
  assert.ok(
    auditor1Section.startsWith("### 2. [A] Accept — Split roster state\n"),
  )
  assert.match(auditor1Section, /Review: kept; abh accept/)
  assert.match(auditor1Section, /Source finding: 2/)
  assert.doesNotMatch(auditor1Section, /Joined findings:/)
  assert.doesNotMatch(auditor1Section, /Chosen source:/)
  assert.match(
    valid.text,
    /## Findings from auditor 2 \(gbh\)\n\nNo findings from auditor 2 \(gbh\) alone\./,
  )

  // Rejects choosing the plan-needing finding on mixed plan answers.
  assert.throws(
    () =>
      fileAuditMergeReport(source, reports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 2, finding: 1 },
            tier: "A",
            reason: "Same cause at roster.ts:42.",
          },
          {
            sources: [{ auditor: 1, finding: 2 }],
            chosen: { auditor: 1, finding: 2 },
            tier: "A",
            reason: null,
          },
        ],
      }),
    /different plan answers and must choose a finding that needs no plan/,
  )

  // Rejects a dropped finding.
  assert.throws(
    () =>
      fileAuditMergeReport(source, reports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            tier: "A",
            reason: "Same cause at roster.ts:42.",
          },
        ],
      }),
    /Merge dropped report finding\(s\): auditor 1 finding 2/,
  )

  // Rejects duplicate source finding.
  assert.throws(
    () =>
      fileAuditMergeReport(source, reports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            tier: "A",
            reason: "Same cause.",
          },
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 1, finding: 2 },
            ],
            chosen: { auditor: 1, finding: 2 },
            tier: "A",
            reason: "Duplicate.",
          },
        ],
      }),
    /more than one merged entry/,
  )

  // Rejects missing reason on 2+ group and non-null reason on solo entry.
  assert.throws(
    () =>
      fileAuditMergeReport(source, reports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            tier: "A",
            reason: null,
          },
          {
            sources: [{ auditor: 1, finding: 2 }],
            chosen: { auditor: 1, finding: 2 },
            tier: "A",
            reason: null,
          },
        ],
      }),
    /requires a grouping reason/,
  )
  assert.throws(
    () =>
      fileAuditMergeReport(source, reports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            tier: "A",
            reason: "Same cause.",
          },
          {
            sources: [{ auditor: 1, finding: 2 }],
            chosen: { auditor: 1, finding: 2 },
            tier: "A",
            reason: "Should be null.",
          },
        ],
      }),
    /must carry a null grouping reason/,
  )

  // Rejects chosen outside sources.
  assert.throws(
    () =>
      fileAuditMergeReport(source, reports, {
        entries: [
          {
            sources: [{ auditor: 1, finding: 1 }],
            chosen: { auditor: 2, finding: 1 },
            tier: "B",
            reason: null,
          },
          {
            sources: [{ auditor: 2, finding: 1 }],
            chosen: { auditor: 2, finding: 1 },
            tier: "A",
            reason: null,
          },
          {
            sources: [{ auditor: 1, finding: 2 }],
            chosen: { auditor: 1, finding: 2 },
            tier: "A",
            reason: null,
          },
        ],
      }),
    /is not in its joined sources/,
  )
})

test("fileAuditMergeReport ignores dropped findings when checking mixed plan answers and rejects a dropped chosen source when another finding survived", () => {
  const acceptedSeedReports = [
    {
      auditor: 1,
      tag: "abh",
      findings: [makeSeedFinding(1, "roster-owner", "Split roster owner", "A")],
    },
    {
      auditor: 2,
      tag: "gbh",
      findings: [
        makeNoPlanFinding(1, "Split roster owner", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
      ],
    },
  ]

  // Accepted surviving seed + dropped no-plan: choosing the surviving seed keeps its seed and #### Seed block.
  const acceptedSeedMerge = fileAuditMergeReport(source, acceptedSeedReports, {
    entries: [
      {
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        tier: "A",
        reason: "Both findings point at roster.ts:42; read roster.ts:40-48.",
      },
    ],
  })
  assert.deepEqual(acceptedSeedMerge.merge.groups[0]?.chosen, {
    auditor: 1,
    finding: 1,
  })
  assert.deepEqual(acceptedSeedMerge.merge.findings[0]?.seed, {
    name: "roster-owner",
    scope: "ownership of roster-owner",
    files: [source, peerSource],
  })
  assert.match(acceptedSeedMerge.text, /Needs a plan: yes/)
  assert.doesNotMatch(acceptedSeedMerge.text, /Needs a plan: mixed/)
  assert.match(
    acceptedSeedMerge.text,
    /Chosen source: auditor 1 \(abh\) finding 1/,
  )
  assert.match(acceptedSeedMerge.text, /#### Seed\n\n- Name: `roster-owner`/)

  // Rejects choosing the dropped no-plan source while the seed survived.
  assert.throws(
    () =>
      fileAuditMergeReport(source, acceptedSeedReports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 2, finding: 1 },
            tier: "A",
            reason: "Both findings point at roster.ts:42.",
          },
        ],
      }),
    /chose dropped source auditor 2 finding 1 while another joined finding survived/,
  )

  // Contested surviving seed + dropped no-plan: choosing the contested seed keeps its seed and rejects the dropped source.
  const contestedSeedReports = [
    {
      auditor: 1,
      tag: "abh",
      findings: [
        makeSeedFinding(1, "contested-owner", "Contested roster owner", "B", [
          { vet: "abh", verdict: "drop", answer: "contest" },
        ]),
      ],
    },
    {
      auditor: 2,
      tag: "gbh",
      findings: [
        makeNoPlanFinding(1, "Contested roster owner", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
      ],
    },
  ]
  const contestedSeedMerge = fileAuditMergeReport(
    source,
    contestedSeedReports,
    {
      entries: [
        {
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          tier: "B",
          reason: "Both findings point at roster.ts:42; read roster.ts:40-48.",
        },
      ],
    },
  )
  assert.deepEqual(contestedSeedMerge.merge.groups[0]?.chosen, {
    auditor: 1,
    finding: 1,
  })
  assert.equal(
    contestedSeedMerge.merge.findings[0]?.seed?.name,
    "contested-owner",
  )
  assert.match(contestedSeedMerge.text, /Needs a plan: yes/)
  assert.ok(
    contestedSeedMerge.text.includes(
      "### 1. [B] Drop (needs ruling) — Contested roster owner\n",
    ),
  )
  assert.match(
    contestedSeedMerge.text,
    /#### Seed\n\n- Name: `contested-owner`/,
  )
  assert.throws(
    () =>
      fileAuditMergeReport(source, contestedSeedReports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 2, finding: 1 },
            tier: "B",
            reason: "Both findings point at roster.ts:42.",
          },
        ],
      }),
    /chose dropped source auditor 2 finding 1 while another joined finding survived/,
  )

  // Surviving no-plan + dropped seed: plan summary is "no" (not "mixed") and choosing the dropped seed throws.
  const survivingNoPlanReports = [
    {
      auditor: 1,
      tag: "abh",
      findings: [makeNoPlanFinding(1, "Local guard bug", "B")],
    },
    {
      auditor: 2,
      tag: "gbh",
      findings: [
        makeSeedFinding(1, "dropped-seed", "Local guard bug", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
      ],
    },
  ]
  const survivingNoPlanMerge = fileAuditMergeReport(
    source,
    survivingNoPlanReports,
    {
      entries: [
        {
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          tier: "B",
          reason: "Both findings point at roster.ts:42.",
        },
      ],
    },
  )
  assert.equal(survivingNoPlanMerge.merge.findings[0]?.seed, undefined)
  assert.match(survivingNoPlanMerge.text, /Needs a plan: no/)
  assert.throws(
    () =>
      fileAuditMergeReport(source, survivingNoPlanReports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 2, finding: 1 },
            tier: "B",
            reason: "Both findings point at roster.ts:42.",
          },
        ],
      }),
    /chose dropped source auditor 2 finding 1 while another joined finding survived/,
  )

  // All joined findings dropped with mixed plan answers: falls back to all joined findings and requires the no-plan source.
  const allDroppedReports = [
    {
      auditor: 1,
      tag: "abh",
      findings: [
        makeSeedFinding(1, "both-dropped-seed", "Dropped fault", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
      ],
    },
    {
      auditor: 2,
      tag: "gbh",
      findings: [
        makeNoPlanFinding(1, "Dropped fault", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
      ],
    },
  ]
  const allDroppedMerge = fileAuditMergeReport(source, allDroppedReports, {
    entries: [
      {
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 2, finding: 1 },
        tier: "B",
        reason: "Both dropped findings point at roster.ts:42.",
      },
    ],
  })
  assert.deepEqual(allDroppedMerge.merge.groups[0]?.chosen, {
    auditor: 2,
    finding: 1,
  })
  assert.equal(allDroppedMerge.merge.findings[0]?.seed, undefined)
  assert.match(allDroppedMerge.text, /Needs a plan: mixed/)
  assert.throws(
    () =>
      fileAuditMergeReport(source, allDroppedReports, {
        entries: [
          {
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            tier: "B",
            reason: "Both dropped findings point at roster.ts:42.",
          },
        ],
      }),
    /different plan answers and must choose a finding that needs no plan/,
  )
})

test("mergedRulingQuestions derives all three question kinds once per fault and applyMergedWinners stores only on disputed joined findings", () => {
  const reportsByIndex = new Map<number, readonly RoundFinding[]>([
    [
      1,
      [
        // Entry 1: mixed plan answers (both kept) -> choice
        makeNoPlanFinding(1, "Fault 1"),
        // Entry 2: one kept, one dropped -> choice
        makeNoPlanFinding(2, "Fault 2", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
        // Entry 3: open contest on report 1, accepted on report 2 -> winner
        makeNoPlanFinding(3, "Fault 3", "B", [
          { vet: "abh", verdict: "drop", answer: "contest" },
        ]),
        // Entry 4: both dropped (even with mixed plan answers) -> no question!
        makeNoPlanFinding(4, "Fault 4", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
        // Entry 5: referral -> choice
        makeNoPlanFinding(5, "Fault 5", "B", [
          {
            vet: "abh",
            verdict: "needs-user-ruling",
            answer: "for-user-ruling",
          },
        ]),
        // Entry 6: unanimously agreed keep -> no question!
        makeNoPlanFinding(6, "Fault 6"),
      ],
    ],
    [
      2,
      [
        makeSeedFinding(1, "fault-1-seed", "Fault 1"),
        makeNoPlanFinding(2, "Fault 2"),
        makeNoPlanFinding(3, "Fault 3"),
        makeSeedFinding(4, "fault-4-seed", "Fault 4", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
        makeNoPlanFinding(5, "Fault 6"),
      ],
    ],
  ])
  const groups = [
    {
      number: 1,
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 1, finding: 1 },
      reason: "Same cause 1.",
    },
    {
      number: 2,
      sources: [
        { auditor: 1, finding: 2 },
        { auditor: 2, finding: 2 },
      ],
      chosen: { auditor: 2, finding: 2 },
      reason: "Same cause 2.",
    },
    {
      number: 3,
      sources: [
        { auditor: 1, finding: 3 },
        { auditor: 2, finding: 3 },
      ],
      chosen: { auditor: 1, finding: 3 },
      reason: "Same cause 3.",
    },
    {
      number: 4,
      sources: [
        { auditor: 1, finding: 4 },
        { auditor: 2, finding: 4 },
      ],
      chosen: { auditor: 1, finding: 4 },
      reason: "Same cause 4.",
    },
    {
      number: 5,
      sources: [{ auditor: 1, finding: 5 }],
      chosen: { auditor: 1, finding: 5 },
    },
    {
      number: 6,
      sources: [
        { auditor: 1, finding: 6 },
        { auditor: 2, finding: 5 },
      ],
      chosen: { auditor: 1, finding: 6 },
      reason: "Same cause 6.",
    },
  ]

  assert.deepEqual(mergedRulingQuestions(groups, reportsByIndex, ["abh"]), [
    { finding: 1, needs: "choice" },
    { finding: 2, needs: "choice" },
    { finding: 3, needs: "winner" },
    { finding: 5, needs: "choice" },
  ])
  // Without an explicit round panel, a winner question keeps its own panel instead of scanning all reports.
  assert.deepEqual(mergedRulingQuestions(groups, reportsByIndex), [
    { finding: 1, needs: "choice" },
    { finding: 2, needs: "choice" },
    { finding: 3, needs: "winner", panel: ["abh"] },
    { finding: 5, needs: "choice" },
  ])
  assert.deepEqual(openMergedContests(groups, reportsByIndex), [3])
  assert.deepEqual(mergedContestScope(groups, reportsByIndex), {
    contests: [{ finding: 3 }],
  })

  const afterWinners = applyMergedWinners(
    groups,
    reportsByIndex,
    [{ finding: 3, winner: "report", reason: "The bug is real." }],
    new Set([1, 2, 5]),
  )
  // Report 1 finding 3 (disputed) carries the stored winner; Report 2 finding 3 (undisputed) carries none.
  const r1f3 = afterWinners.get(1)?.find((f) => f.number === 3)
  const r2f3 = afterWinners.get(2)?.find((f) => f.number === 3)
  assert.deepEqual(r1f3?.ruling, {
    winner: "report",
    reason: "The bug is real.",
    namedBy: "user",
  })
  assert.equal(r2f3?.ruling, undefined)
  for (const list of afterWinners.values()) {
    for (const finding of list) roundFindingSchema.parse(finding)
  }
  assert.deepEqual(openMergedContests(groups, afterWinners), [])
  assert.deepEqual(mergedContestScope(groups, afterWinners), {
    contests: [{ finding: 3, winner: "report", reason: "The bug is real." }],
  })

  // On continuation: stored winner on entry 3 is not re-asked, while unstored choices (1, 2, 5) still are.
  assert.deepEqual(mergedRulingQuestions(groups, afterWinners, ["abh"]), [
    { finding: 1, needs: "choice" },
    { finding: 2, needs: "choice" },
    { finding: 5, needs: "choice" },
  ])
})

test("mergedRulingQuestions asks for winner-and-choice when a contested entry also has two plan answers or a referral", () => {
  const reportsByIndex = new Map<number, readonly RoundFinding[]>([
    [
      1,
      [
        // Entry 1: open contest (no-plan) + accepted needs-plan on report 2 -> winner-and-choice
        makeNoPlanFinding(1, "Contested mixed plan fault", "B", [
          { vet: "abh", verdict: "drop", answer: "contest" },
        ]),
        // Entry 2: open contest (no-plan) + referral on report 2 -> winner-and-choice
        makeNoPlanFinding(2, "Contested referred fault", "B", [
          { vet: "abh", verdict: "drop", answer: "contest" },
        ]),
        // Entry 3: open contest (no-plan) + dropped needs-plan on report 2 -> winner alone
        makeNoPlanFinding(3, "Contested with dropped seed", "B", [
          { vet: "abh", verdict: "drop", answer: "contest" },
        ]),
      ],
    ],
    [
      2,
      [
        makeSeedFinding(
          1,
          "contested-mixed-seed",
          "Contested mixed plan fault",
        ),
        makeNoPlanFinding(2, "Contested referred fault", "B", [
          {
            vet: "abh",
            verdict: "needs-user-ruling",
            answer: "for-user-ruling",
          },
        ]),
        makeSeedFinding(3, "dropped-seed", "Contested with dropped seed", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
      ],
    ],
  ])
  const groups = [
    {
      number: 1,
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 1, finding: 1 },
      reason: "Same cause 1.",
    },
    {
      number: 2,
      sources: [
        { auditor: 1, finding: 2 },
        { auditor: 2, finding: 2 },
      ],
      chosen: { auditor: 1, finding: 2 },
      reason: "Same cause 2.",
    },
    {
      number: 3,
      sources: [
        { auditor: 1, finding: 3 },
        { auditor: 2, finding: 3 },
      ],
      chosen: { auditor: 1, finding: 3 },
      reason: "Same cause 3.",
    },
  ]

  assert.deepEqual(mergedRulingQuestions(groups, reportsByIndex, ["abh"]), [
    { finding: 1, needs: "winner-and-choice" },
    { finding: 2, needs: "winner-and-choice" },
    { finding: 3, needs: "winner" },
  ])

  const afterWinners = applyMergedWinners(
    groups,
    reportsByIndex,
    [
      { finding: 1, winner: "report", reason: "Entry 1 stands." },
      { finding: 2, winner: "report", reason: "Entry 2 stands." },
      { finding: 3, winner: "report", reason: "Entry 3 stands." },
    ],
    new Set([1, 2]),
  )
  assert.equal(
    afterWinners.get(1)?.find((f) => f.number === 1)?.ruling?.withChoice,
    true,
  )
  assert.equal(
    afterWinners.get(1)?.find((f) => f.number === 2)?.ruling?.withChoice,
    true,
  )
  assert.equal(
    afterWinners.get(1)?.find((f) => f.number === 3)?.ruling?.withChoice,
    undefined,
  )

  // On continuation: stored winners stay settled, entries 1 and 2 re-ask their unstored choices, entry 3 asks nothing.
  assert.deepEqual(mergedRulingQuestions(groups, afterWinners, ["abh"]), [
    { finding: 1, needs: "choice" },
    { finding: 2, needs: "choice" },
  ])
})

test("round paths, commit stamps and seed lookup support multi-auditor phase files and merger credit", async (t) => {
  const nameStart = `${fileLabel}-01`
  assert.equal(phaseFilename(nameStart, "round", null), `${nameStart}-1-round`)
  assert.equal(
    phaseFilename(nameStart, "audit", "abh", 1),
    `${nameStart}-2-audit-1.abh`,
  )
  assert.equal(
    phaseFilename(nameStart, "vet", "abh", 2),
    `${nameStart}-3-vet-2.abh`,
  )
  assert.equal(
    phaseFilename(nameStart, "rebut", "gbh", 2),
    `${nameStart}-4-rebut-2.gbh`,
  )
  assert.equal(
    phaseFilename(nameStart, "merge", "abx"),
    `${nameStart}-5-merge.abx`,
  )
  assert.equal(
    phaseFilename(nameStart, "rule", "abx", 1),
    `${nameStart}-6-rule-1.abx`,
  )
  assert.equal(documentTag(`${nameStart}-3-vet-2.abh.md`), "abh")
  assert.equal(documentTag(`${nameStart}-5-merge.abx.md`), "abx")
  assert.equal(documentTag(`${nameStart}-6-rule-1.abx.md`), "abx")
  assert.equal(transcriptNameStart(`${nameStart}-1-round.md`), nameStart)
  // Plan and series matchers match multi-lane indexed, tagless round and merge files.
  assert.equal(
    planRoundFile("example", "example-plan-audit-01-1-round.md"),
    true,
  )
  assert.equal(
    planRoundFile("example", "example-plan-audit-01-5-merge.abx.md"),
    true,
  )
  assert.equal(
    planRoundFile("example", "example-plan-audit-01-2-audit-1.abh.md"),
    true,
  )
  assert.equal(
    planRoundFile("example", "example-plan-audit-01-6-rule-1.abx.md"),
    true,
  )
  assert.equal(
    seriesFile("commit-aaaaaa", "commit-aaaaaa-01-5-merge.abx.md"),
    true,
  )
  assert.equal(
    seriesFile("commit-aaaaaa", "commit-aaaaaa-01-6-rule-2.abx.md"),
    true,
  )

  // Commit stamps credit merger tag after merge, list both audits without duplicates, and exclude merge from record and time.
  const config = multiAuditorSettings()
  const entries: readonly RunEntry[] = [
    {
      phase: "audit",
      tag: "1",
      assistant: "claude",
      model: {
        model: { value: "opus", source: "settings" },
        effort: { value: "high", source: "settings" },
      },
    },
    {
      phase: "vet",
      tag: "1 abh",
      assistant: "claude",
      model: {
        model: { value: "opus", source: "settings" },
        effort: { value: "high", source: "settings" },
      },
    },
    {
      phase: "audit",
      tag: "2",
      assistant: "gemini",
      model: {
        model: { value: "gemini-4-neon", source: "settings" },
        effort: { value: "high", source: "settings" },
      },
    },
    {
      phase: "vet",
      tag: "2 abh",
      assistant: "claude",
      model: {
        model: { value: "opus", source: "settings" },
        effort: { value: "high", source: "settings" },
      },
    },
    {
      phase: "merge",
      assistant: "claude",
      model: {
        model: { value: "opus", source: "settings" },
        effort: { value: "xhigh", source: "settings" },
      },
    },
    {
      phase: "fix",
      assistant: "codex",
      model: {
        model: { value: "gpt-5.6-sol", source: "settings" },
        effort: { value: "high", source: "settings" },
      },
    },
  ]
  const ran = new Map<string, RanPhase>([
    [
      slotKey("audit", "1"),
      {
        phase: "audit",
        tag: "1",
        launched: { model: "opus", effort: "high" },
        selection: { model: "claude-opus-5", effort: "high" },
        spent: 60_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    [
      slotKey("audit", "2"),
      {
        phase: "audit",
        tag: "2",
        launched: { model: "gemini-4-neon", effort: "high" },
        selection: { model: "gemini-4-neon", effort: "high" },
        spent: 120_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    [
      slotKey("vet", "1 abh"),
      {
        phase: "vet",
        tag: "1 abh",
        launched: { model: "opus", effort: "high" },
        selection: { model: "claude-opus-5", effort: "high" },
        spent: 60_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    [
      slotKey("vet", "2 abh"),
      {
        phase: "vet",
        tag: "2 abh",
        launched: { model: "opus", effort: "high" },
        selection: { model: "claude-opus-5", effort: "high" },
        spent: 60_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    [
      slotKey("merge"),
      {
        phase: "merge",
        launched: { model: "opus", effort: "xhigh" },
        selection: { model: "claude-opus-5", effort: "xhigh" },
        spent: 600_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    [
      slotKey("fix"),
      {
        phase: "fix",
        launched: { model: "gpt-5.6-sol", effort: "high" },
        selection: { model: "gpt-5.6-sol", effort: "high" },
        spent: null,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
  ])
  const afterMerge = commitStamps(
    entries,
    ran,
    config,
    `${fileLabel}/file-audit`,
    "merge",
  )
  assert.deepEqual(afterMerge, {
    auditor: "abx",
    form: `${fileLabel}/file-audit`,
    phases: [
      "audit, vet: claude-opus-5 high",
      "audit: gemini-4-neon high",
      "fix: gpt-5.6-sol high",
      "Audit and vet took 5 min.",
    ].join("\n"),
  })
  const soleAuditor2 = commitStamps(
    entries,
    ran,
    config,
    `${fileLabel}/file-audit`,
    "audit 2",
  )
  assert.equal(soleAuditor2?.auditor, "gbh")

  // Seed lookup prefers an undropped seed source on a mixed-plan merge even
  // though `chosen` must name the no-plan finding, and strips old plan/seed blocks.
  const root = await mkdtemp(join(tmpdir(), "audit-round-merge-seed-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const evidenceRoot = join(root, "plan-evidence")
  const folder = fileAuditFolder(evidenceRoot, source)
  await mkdir(folder, { recursive: true })
  await writeFile(
    join(folder, `${nameStart}-2-audit-1.abh.md`),
    [
      "# File audit workflow",
      "",
      "## Findings",
      "",
      "### 1. B: Split roster owner",
      "",
      "[area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low]",
      "",
      "Needs a plan: no. Local guard stays in roster.ts.",
      "",
      "Trigger from auditor 1.",
      "",
      "#### Correction",
      "",
      "Patch line 42 locally.",
      "",
    ].join("\n"),
  )
  await writeFile(
    join(folder, `${nameStart}-2-audit-2.gbh.md`),
    [
      "# File audit workflow",
      "",
      "## Findings",
      "",
      "### 1. B: Split roster owner",
      "",
      "[area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:high]",
      "",
      "Needs a plan: yes. State ownership crosses modules.",
      "",
      "Evidence from auditor 2.",
      "",
      "#### Seed",
      "",
      "- Name: `roster-owner`",
      "- Scope: old auditor scope",
      `- Files: \`${source}\``,
      "",
    ].join("\n"),
  )
  await writeFileAuditRecord(evidenceRoot, source, {
    result: "findings",
    head: baseHead,
    lines: 80,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "roster-owner",
        scope: "who owns roster state",
        files: [source],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 0,
          shared: 1,
          missed: 0,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 1,
          },
        },
        milliseconds: 60_000,
      },
      {
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 0,
          shared: 1,
          missed: 0,
          planDisagreements: {
            planTakenSeed: 1,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
        milliseconds: 60_000,
      },
    ],
  })
  const dataPath = join(folder, `${fileLabel}-rounds.json`)
  writeRoundEntries(dataPath, [
    {
      target: fileLabel,
      round: 1,
      tag: "abh",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      settings: {
        vetters: [
          { assistant: "claude", model: "claude-opus-5", effort: "high" },
        ],
        fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      },
      auditor: {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        chosenBy: "settings",
      },
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [makeNoPlanFinding(1, "Split roster owner")],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 1,
    },
    {
      target: fileLabel,
      round: 1,
      tag: "gbh",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      settings: {
        vetters: [
          { assistant: "claude", model: "claude-opus-5", effort: "high" },
        ],
        fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      },
      auditor: {
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "high",
        chosenBy: "settings",
      },
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [makeSeedFinding(1, "roster-owner", "Split roster owner")],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 2,
    },
    {
      entryKind: "merge",
      target: fileLabel,
      round: 1,
      tag: "abx",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      source,
      judgedRepos: ["repo-edu"],
      settings: {
        merger: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
        },
        fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      },
      merger: { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      phases: [],
      reports: { merge: true },
      groups: [
        {
          number: 1,
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          reason: "Same cause.",
        },
      ],
      findings: [
        {
          number: 1,
          title: "Split roster owner",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          seed: {
            name: "roster-owner",
            scope: "who owns roster state",
            files: [source],
          },
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          reviews: [],
          outcome: "seed",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
      commits: [],
      judge: null,
    },
  ])
  const lookedUp = await lookupSeedForTry(evidenceRoot, "roster-owner")
  assert.match(lookedUp.brief, /^Name: roster-owner\n/)
  assert.match(lookedUp.brief, /Scope: who owns roster state/)
  assert.match(lookedUp.brief, /Evidence from auditor 2\./)
  assert.doesNotMatch(lookedUp.brief, /Patch line 42 locally/)
  assert.doesNotMatch(lookedUp.brief, /Needs a plan:/)
  assert.doesNotMatch(lookedUp.brief, /\[complexity:/)
  assert.doesNotMatch(lookedUp.brief, /#### Correction/)
  assert.doesNotMatch(lookedUp.brief, /#### Seed/)
  assert.doesNotMatch(lookedUp.brief, /old auditor scope/)
})

test("lookupSeedForTry omits rejected plan answers, complexity and corrections across mixed-merge, promoted-merge and promoted-single seeds", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-round-seed-brief-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const evidenceRoot = join(root, "plan-evidence")
  const roundSettings = {
    vetters: [
      {
        assistant: "claude" as const,
        model: "claude-opus-5",
        effort: "high" as const,
      },
    ],
    fix: {
      assistant: "codex" as const,
      model: "gpt-5.6-sol",
      effort: "high" as const,
    },
  }
  const baseAuditor = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "high" as const,
    chosenBy: "settings" as const,
  }
  const emptyCounts = { A: 0, B: 0, C: 0, D: 0 }

  // 1. Mixed-plan merge with a dropped seed source (auditor 2) and an undropped
  //    seed source (auditor 3) selects auditor 3 over both auditor 2 and no-plan chosen auditor 1.
  const folder = fileAuditFolder(evidenceRoot, source)
  await mkdir(folder, { recursive: true })
  const nameStart = `${fileLabel}-01`
  await writeFile(
    join(folder, `${nameStart}-2-audit-1.abh.md`),
    [
      "# File audit workflow",
      "",
      "## Findings",
      "",
      "### 1. B: Split roster owner",
      "",
      "[area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low]",
      "",
      "Needs a plan: no. Single file check.",
      "",
      "1. Call save while load runs.",
      "2. Stale roster overwrites disk.",
      "",
      "#### Correction",
      "",
      "Add a local flag.",
      "",
      "### 2. B: Duplicate save queue",
      "",
      "[area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low]",
      "",
      "Needs a plan: no. Only queue.ts changes.",
      "",
      "1. Queue two saves back to back.",
      "2. Second save drops the first update.",
      "",
      "```md",
      "#### Correction",
      "Quoted inside a fence must stay in evidence.",
      "```",
      "",
      "#### Correction",
      "",
      "Merge the two queue items in place.",
      "",
      "#### Burden account",
      "",
      "Adds one local check.",
      "",
    ].join("\n"),
  )
  await writeFile(
    join(folder, `${nameStart}-2-audit-2.gbh.md`),
    [
      "# File audit workflow",
      "",
      "## Findings",
      "",
      "### 1. B: Split roster owner",
      "",
      "[area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:high]",
      "",
      "Needs a plan: yes. Dropped seed reasoning.",
      "",
      "Dropped auditor 2 evidence.",
      "",
      "#### Seed",
      "",
      "- Name: `roster-owner`",
      "- Scope: dropped scope",
      `- Files: \`${source}\``,
      "",
      "### 2. B: Duplicate save queue",
      "",
      "[area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low]",
      "",
      "Needs a plan: no. Local patch.",
      "",
      "Auditor 2 queue evidence.",
      "",
      "#### Correction",
      "",
      "Patch from auditor 2.",
      "",
    ].join("\n"),
  )
  await writeFile(
    join(folder, `${nameStart}-2-audit-3.oth.md`),
    [
      "# File audit workflow",
      "",
      "## Findings",
      "",
      "### 1. B: Split roster owner",
      "",
      "[area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:high]",
      "",
      "Needs a plan: yes. Ownership crosses domain and application.",
      "",
      "1. Load roster while edit saves.",
      "2. Auditor 3 concrete wrong outcome.",
      "",
      "#### Seed",
      "",
      "- Name: `roster-owner`",
      "- Scope: auditor 3 draft scope",
      `- Files: \`${source}\``,
      "",
    ].join("\n"),
  )
  await writeFileAuditRecord(evidenceRoot, source, {
    result: "findings",
    head: baseHead,
    lines: 80,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "roster-owner",
        scope: "final stored roster ownership scope",
        files: [source, peerSource],
        tier: "A",
        rarity: "ordinary",
      },
      {
        name: "save-queue-owner",
        scope: "final stored save queue scope",
        files: [source],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 2,
        keptFix: emptyCounts,
        keptSeed: { A: 1, B: 1, C: 0, D: 0 },
        dropped: emptyCounts,
        milliseconds: 60_000,
      },
    ],
  })
  writeRoundEntries(join(folder, `${fileLabel}-rounds.json`), [
    {
      target: fileLabel,
      round: 1,
      tag: "abh",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      settings: roundSettings,
      auditor: baseAuditor,
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [
        makeNoPlanFinding(1, "Split roster owner"),
        makeNoPlanFinding(2, "Duplicate save queue"),
      ],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 1,
    },
    {
      target: fileLabel,
      round: 1,
      tag: "gbh",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      settings: roundSettings,
      auditor: {
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "high",
        chosenBy: "settings",
      },
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: true, rule: false },
      commits: [],
      findings: [
        makeSeedFinding(1, "roster-owner", "Split roster owner", "B", [
          { vet: "abh", verdict: "drop", answer: "agree" },
        ]),
        makeNoPlanFinding(2, "Duplicate save queue"),
      ],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 2,
    },
    {
      target: fileLabel,
      round: 1,
      tag: "oth",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      settings: roundSettings,
      auditor: {
        assistant: "codex",
        model: "gpt-5.6-sol",
        effort: "high",
        chosenBy: "settings",
      },
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [makeSeedFinding(1, "roster-owner", "Split roster owner")],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 3,
    },
    {
      entryKind: "merge",
      target: fileLabel,
      round: 1,
      tag: "abx",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      source,
      judgedRepos: ["repo-edu"],
      settings: {
        merger: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
        },
        fix: roundSettings.fix,
      },
      merger: { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      phases: [],
      reports: { merge: true },
      groups: [
        {
          number: 1,
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
            { auditor: 3, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          reason: "Same cause.",
        },
        {
          number: 2,
          sources: [
            { auditor: 1, finding: 2 },
            { auditor: 2, finding: 2 },
          ],
          chosen: { auditor: 1, finding: 2 },
          reason: "Same cause.",
        },
      ],
      findings: [
        {
          number: 1,
          title: "Split roster owner",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          seed: {
            name: "roster-owner",
            scope: "final stored roster ownership scope",
            files: [source, peerSource],
          },
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          reviews: [],
          outcome: "seed",
          finalTier: "A",
          finalReach: null,
          finalRarity: null,
        },
        {
          number: 2,
          title: "Duplicate save queue",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          seed: {
            name: "save-queue-owner",
            scope: "final stored save queue scope",
            files: [source],
          },
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          reviews: [],
          outcome: "seed",
          finalTier: "B",
          finalReach: null,
          finalRarity: null,
        },
      ],
      commits: [],
      judge: null,
    },
  ])

  const mixedSeed = await lookupSeedForTry(evidenceRoot, "roster-owner")
  assert.match(mixedSeed.brief, /Tier: A/)
  assert.match(mixedSeed.brief, /Scope: final stored roster ownership scope/)
  assert.match(mixedSeed.brief, /Auditor 3 concrete wrong outcome\./)
  assert.doesNotMatch(mixedSeed.brief, /Dropped auditor 2 evidence/)
  assert.doesNotMatch(mixedSeed.brief, /Add a local flag/)
  assert.doesNotMatch(mixedSeed.brief, /Needs a plan:/)
  assert.doesNotMatch(mixedSeed.brief, /\[complexity:/)
  assert.doesNotMatch(mixedSeed.brief, /#### Seed/)
  assert.doesNotMatch(mixedSeed.brief, /auditor 3 draft scope/)

  // 2. All-no-plan merged entry turned into a seed by a fix ruling uses chosen's
  //    fault evidence (preserving fenced examples) while omitting plan answer,
  //    complexity and the trailing correction + burden account.
  const promotedMergeSeed = await lookupSeedForTry(
    evidenceRoot,
    "save-queue-owner",
  )
  assert.match(promotedMergeSeed.brief, /Scope: final stored save queue scope/)
  assert.match(promotedMergeSeed.brief, /1\. Queue two saves back to back\./)
  assert.match(
    promotedMergeSeed.brief,
    /2\. Second save drops the first update\./,
  )
  assert.match(
    promotedMergeSeed.brief,
    /Quoted inside a fence must stay in evidence\./,
  )
  assert.doesNotMatch(promotedMergeSeed.brief, /Needs a plan:/)
  assert.doesNotMatch(promotedMergeSeed.brief, /\[complexity:/)
  assert.doesNotMatch(
    promotedMergeSeed.brief,
    /Merge the two queue items in place/,
  )
  assert.doesNotMatch(promotedMergeSeed.brief, /#### Burden account/)

  // 3. Single-report no-plan finding turned into a seed by a fix ruling
  //    (settled entry carries `seed`, while the original audit report carries
  //    `[complexity:medium]`, `Needs a plan: no.` and `#### Correction`).
  const peerLabel = fileAuditLabel(peerSource)
  const peerFolder = fileAuditFolder(evidenceRoot, peerSource)
  await mkdir(peerFolder, { recursive: true })
  await writeFile(
    join(peerFolder, `${peerLabel}-01-2-audit.abh.md`),
    [
      "# File audit workflow",
      "",
      "## Findings",
      "",
      "### 1. B: Stale workflow cache",
      "",
      "[area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:medium]",
      "",
      "Needs a plan: no. Invalidate cache in one handler.",
      "",
      "1. Edit course settings.",
      "2. Next workflow reads stale settings from cache.",
      "",
      "#### Correction",
      "",
      "Clear the map key after save.",
      "",
    ].join("\n"),
  )
  await writeFileAuditRecord(evidenceRoot, peerSource, {
    result: "findings",
    head: baseHead,
    lines: 40,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "workflow-cache-owner",
        scope: "who invalidates cached workflow state",
        files: [peerSource],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 1,
        keptFix: emptyCounts,
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: emptyCounts,
        milliseconds: 30_000,
      },
    ],
  })
  writeRoundEntries(join(peerFolder, `${peerLabel}-rounds.json`), [
    {
      target: peerLabel,
      round: 1,
      tag: "abh",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      settings: roundSettings,
      auditor: baseAuditor,
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [
        {
          number: 1,
          title: "Stale workflow cache",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          seed: {
            name: "workflow-cache-owner",
            scope: "who invalidates cached workflow state",
            files: [peerSource],
          },
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-application", covers: [] },
          reviews: [{ vet: "abh", verdict: "accept", answer: null }],
          outcome: "seed",
          finalTier: "B",
          finalReach: null,
          finalRarity: null,
        },
      ],
      judge: null,
      source: peerSource,
      judgedRepos: ["repo-edu"],
    },
  ])

  const promotedSingleSeed = await lookupSeedForTry(
    evidenceRoot,
    "workflow-cache-owner",
  )
  assert.match(
    promotedSingleSeed.brief,
    /Scope: who invalidates cached workflow state/,
  )
  assert.match(promotedSingleSeed.brief, /### 1\. B: Stale workflow cache/)
  assert.match(
    promotedSingleSeed.brief,
    /\[area:pkg-application\] \[growth-pattern:none\] \[reach:end-user\] \[rarity:ordinary\]/,
  )
  assert.match(promotedSingleSeed.brief, /1\. Edit course settings\./)
  assert.match(
    promotedSingleSeed.brief,
    /2\. Next workflow reads stale settings from cache\./,
  )
  assert.doesNotMatch(promotedSingleSeed.brief, /Needs a plan:/)
  assert.doesNotMatch(promotedSingleSeed.brief, /\[complexity:/)
  assert.doesNotMatch(promotedSingleSeed.brief, /#### Correction/)
  assert.doesNotMatch(promotedSingleSeed.brief, /Clear the map key after save/)
})

type ControlledMultiScenario = {
  readonly settings?: RoundSettings
  readonly audits?: Readonly<
    Record<
      number,
      | { readonly status: "failed"; readonly reason: string }
      | { readonly findings: readonly ReportFinding[] }
    >
  >
  readonly vets?: Readonly<
    Record<
      number,
      readonly {
        readonly number: number
        readonly tier: "A" | "B" | "C" | "D"
        readonly verdict: "accept" | "revise" | "drop" | "needs-user-ruling"
      }[]
    >
  >
  readonly rebuts?: Readonly<
    Record<
      number,
      readonly {
        readonly number: number
        readonly tier: "A" | "B" | "C" | "D"
        readonly vet: string
        readonly answer: "agree" | "contest" | "for-user-ruling"
      }[]
    >
  >
  readonly mergeEntries?: ReturnType<
    typeof fileAuditMergeSchema
  >["_output"]["entries"]
  readonly rulingAnswer?: (request: RulingRequest) => RulingInput | null
  readonly fixCommits?: readonly LandedRecord[]
  readonly fixSeeds?: readonly FixSeedEntry[]
  readonly failVet?: Readonly<Record<number, string>>
  readonly failMerge?: string
  readonly failFix?: string
  readonly synchronizeAudits?: boolean
  readonly requireCommittedFile?: (
    repoEduRoot: string,
    file: string,
  ) => Promise<void>
}

async function multiFileFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "audit-round-multi-file-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const context = testContext(join(root, "repo-edu"), "implementation")
  await mkdir(context.roundRoot, { recursive: true })
  let currentTime = Date.parse("2026-12-09T11:00:00.000Z")
  let currentHead = baseHead
  const storedRecords = new Map<string, LandedRecord>()

  const runOnce = async (scenario: ControlledMultiScenario) => {
    const settings = scenario.settings ?? multiAuditorSettings()
    const calls: PhaseInput[] = []
    const completions: CleanInput[] = []
    const rulingRequests: RulingRequest[] = []
    let fixStamps: ReturnType<RoundOutput["commitStamps"]>
    let parallelAuditsObserved = false
    let auditsStarted = 0
    let releaseBarrier: (() => void) | undefined
    const auditBarrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve
    })

    const outcome = await runFileAudit(
      { ...context, target: fileTarget, settings },
      {
        readRecords: readFileAuditRecords,
        readRounds: readFileAuditRoundData,
        writeRecord: writeFileAuditRecord,
        readHead: async () => currentHead,
        countLines: async () => 120,
        runRound: async (call) => {
          const started = currentTime
          currentTime += 60_000
          const parallel = await prepareParallelRound(
            {
              ...context,
              ...call.target,
              ...call.fixer,
              auditors: call.auditors,
              knownSeeds: call.knownSeeds,
            },
            () => started,
            releases,
            settings,
            `pnpm audit-round file-audit run ${source}`,
          )

          if (parallel === null) {
            const seat = listedSeat(call.auditors[0])
            const run = await roundRunCore(
              {
                ...context,
                ...call.target,
                ...call.fixer,
                auditor: seat.assistant,
                auditorSelectionSource: "settings",
                override: seat.override,
                knownSeeds: call.knownSeeds,
              },
              started,
              releases,
              settings,
              `pnpm audit-round file-audit run ${source}`,
            )
            const output = new RoundOutput(run, {
              clock: new RunClock(() => currentTime),
              terminal: { write() {}, status() {}, clear() {} },
            })
            const round = controlledRound(async (phaseInput) => {
              calls.push(phaseInput)
              const recorder = await output.phase.start(phaseInput, "prompt")
              if (phaseInput.phase === "fix") fixStamps = output.commitStamps()
              currentTime += 60_000
              await recorder.finish({
                status: "finished",
                sessionId: `${phaseInput.phase}-session`,
              })
              if (phaseInput.phase === "audit")
                await writeFile(phaseInput.arguments[0], "# File audit\n")
              if (phaseInput.phase === "vet")
                await writeFile(phaseInput.arguments[1], "# Vet\n")
            })
            const a1 = scenario.audits?.[1]
            round.evidence.findings =
              a1 !== undefined && "findings" in a1 ? [...a1.findings] : []
            round.evidence.accepted = true
            round.results.fix = {
              status: "finished",
              sessionId: "fix-session",
              settling: null,
              seeds: scenario.fixSeeds ?? [],
            }
            const result = await runRoundOn(
              {
                ...run.setup,
                documents: run.documents,
                transcript: run.paths.markdown,
                watch: null,
                ...(run.stored === undefined ? {} : { stored: run.stored }),
              },
              {
                ...round.dependencies,
                fileExists: async (file) => {
                  try {
                    return (await stat(file)).isFile()
                  } catch {
                    return false
                  }
                },
                readHead: async () => currentHead,
                readRecords: async (repo) => {
                  if (repo !== context.repoEduRoot) return []
                  const records = scenario.fixCommits ?? []
                  for (const rec of records) {
                    storedRecords.set(rec.sha, rec)
                    currentHead = rec.sha
                  }
                  return records
                },
                readRecord: async (_repo, sha) => {
                  const rec = storedRecords.get(sha)
                  assert.ok(rec)
                  return rec
                },
              },
              releases,
              settings,
            )
            output.finish(result)
            output.close()
            return { round: result }
          }

          const output = new RoundOutput(parallel.run, {
            clock: new RunClock(() => currentTime),
            terminal: { write() {}, status() {}, clear() {} },
          })
          const base = controlledRound()
          const result = await runMultiFileRound(
            parallel.runInput,
            {
              ...base.dependencies,
              completeClean: async (cleanInput) => {
                completions.push(cleanInput)
                return base.dependencies.completeClean(cleanInput)
              },
              requireCommittedFile:
                scenario.requireCommittedFile ??
                base.dependencies.requireCommittedFile,
              setCommitCredit: (key) => output.setCommitCredit(key),
              fileExists: async (file) => {
                try {
                  return (await stat(file)).isFile()
                } catch {
                  return false
                }
              },
              readHead: async () => currentHead,
              readRecords: async (repo) => {
                if (repo !== context.repoEduRoot) return []
                const records = scenario.fixCommits ?? []
                for (const rec of records) {
                  storedRecords.set(rec.sha, rec)
                  currentHead = rec.sha
                }
                return records
              },
              readRecord: async (_repo, sha) => {
                const rec = storedRecords.get(sha)
                assert.ok(rec, `Missing stored record ${sha}`)
                return rec
              },
              requestRuling: async (request) => {
                rulingRequests.push(request)
                return scenario.rulingAnswer?.(request) ?? null
              },
              runPhase: {
                ...base.dependencies.runPhase,
                async audit(input) {
                  calls.push(input)
                  const index = input.reportIndex ?? 1
                  const recorder = await output.phase.start(
                    input,
                    "audit prompt",
                  )
                  if (scenario.synchronizeAudits) {
                    auditsStarted += 1
                    if (auditsStarted >= call.auditors.length) {
                      parallelAuditsObserved = true
                      releaseBarrier?.()
                    }
                    await auditBarrier
                  }
                  currentTime += 60_000
                  const plan = scenario.audits?.[index]
                  if (plan !== undefined && "status" in plan) {
                    const failed = {
                      status: "failed" as const,
                      sessionId: `audit-${index}`,
                      reason: plan.reason,
                    }
                    await recorder.finish(failed)
                    return failed
                  }
                  const findings = plan?.findings ?? []
                  await writeFile(
                    input.arguments[0],
                    `# File audit workflow\n\n## Findings\n\n${findings.map((f) => `### ${f.number}. ${f.tier}: ${f.title}\n`).join("\n")}`,
                  )
                  const done = {
                    status: "finished" as const,
                    sessionId: `audit-${index}`,
                    report: {
                      settling: "",
                      findings,
                      judgedRepos: ["repo-edu" as const],
                    },
                  }
                  await recorder.finish(done)
                  return done
                },
                async vet(input) {
                  calls.push(input)
                  const index = input.reportIndex ?? 1
                  const recorder = await output.phase.start(input, "vet prompt")
                  currentTime += 60_000
                  const failReason = scenario.failVet?.[index]
                  if (failReason !== undefined) {
                    const failed = {
                      status: "failed" as const,
                      sessionId: `vet-${index}`,
                      reason: failReason,
                    }
                    await recorder.finish(failed)
                    return failed
                  }
                  const reviews =
                    scenario.vets?.[index] ??
                    input.findings.map((f) => ({
                      number: f.number,
                      tier: f.tier,
                      verdict: "accept" as const,
                    }))
                  await writeFile(input.arguments[1], "# Vet\n")
                  const done = {
                    status: "finished" as const,
                    sessionId: `vet-${index}`,
                    reviews,
                  }
                  await recorder.finish(done)
                  return done
                },
                async rebut(input) {
                  calls.push(input)
                  const index = input.reportIndex ?? 1
                  const recorder = await output.phase.start(
                    input,
                    "rebut prompt",
                  )
                  currentTime += 60_000
                  const answers = scenario.rebuts?.[index] ?? []
                  await writeFile(input.arguments.at(-1) as string, "# Rebut\n")
                  const done = {
                    status: "finished" as const,
                    sessionId: `rebut-${index}`,
                    answers,
                  }
                  await recorder.finish(done)
                  return done
                },
                async merge(input) {
                  calls.push(input)
                  const recorder = await output.phase.start(
                    input,
                    "merge prompt",
                  )
                  currentTime += 60_000
                  if (scenario.failMerge !== undefined) {
                    const failed = {
                      status: "failed" as const,
                      sessionId: "merge-session",
                      reason: scenario.failMerge,
                    }
                    await recorder.finish(failed)
                    return failed
                  }
                  assert.ok(scenario.mergeEntries)
                  const { text, merge } = fileAuditMergeReport(
                    input.target,
                    input.reports,
                    { entries: scenario.mergeEntries },
                    input.fileAudit === true,
                  )
                  await writeFile(input.arguments[2], `${text}\n`)
                  const done = {
                    status: "finished" as const,
                    sessionId: "merge-session",
                    merge,
                  }
                  await recorder.finish(done)
                  return done
                },
                async fix(input) {
                  calls.push(input)
                  const recorder = await output.phase.start(input, "fix prompt")
                  fixStamps = output.commitStamps()
                  currentTime += 60_000
                  if (scenario.failFix !== undefined) {
                    const failed = {
                      status: "failed" as const,
                      sessionId: "fix-session",
                      reason: scenario.failFix,
                    }
                    await recorder.finish(failed)
                    return failed
                  }
                  const done = {
                    status: "finished" as const,
                    sessionId: "fix-session",
                    settling: null,
                    seeds: scenario.fixSeeds ?? [],
                  }
                  await recorder.finish(done)
                  return done
                },
              },
            },
            releases,
            settings,
          )
          output.finish(result)
          output.close()
          return { round: result }
        },
      },
    )
    return {
      outcome,
      calls,
      completions,
      rulingRequests,
      fixStamps,
      parallelAuditsObserved,
    }
  }

  return { context, runOnce }
}

test("two reports with one shared fault run side by side, merge, credit merger tag and name both audits in model record", async (t) => {
  const f = await multiFileFixture(t)
  const fixSha = "1".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): guard null roster`
  const { outcome, calls, fixStamps, parallelAuditsObserved } = await f.runOnce(
    {
      synchronizeAudits: true,
      audits: {
        1: {
          findings: [
            {
              number: 1,
              title: "Missing null guard",
              tier: "B",
              reach: "end-user",
              rarity: "ordinary",
              complexity: "low",
              growthPattern: "none",
              location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
            },
            {
              number: 2,
              title: "Split roster import state",
              tier: "A",
              reach: "end-user",
              rarity: "rare",
              harm: "high",
              seed: {
                name: "roster-import-owner",
                scope: "who owns roster import state",
                files: [source, peerSource],
              },
              growthPattern: "none",
              location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
            },
          ],
        },
        2: {
          findings: [
            {
              number: 1,
              title: "Unchecked empty roster",
              tier: "B",
              reach: "end-user",
              rarity: "ordinary",
              complexity: "low",
              growthPattern: "none",
              location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
            },
          ],
        },
      },
      mergeEntries: [
        {
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          tier: "B",
          reason:
            "Both findings name roster.ts:42 where null roster skips validation; read roster.ts:40-46.",
        },
        {
          sources: [{ auditor: 1, finding: 2 }],
          chosen: { auditor: 1, finding: 2 },
          tier: "A",
          reason: null,
        },
      ],
      fixCommits: [
        {
          repository: "repo-edu",
          sha: fixSha,
          subject: fixSubject,
          message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Missing null guard: Add guard.`,
        },
      ],
      fixSeeds: [
        {
          finding: 2,
          outcome: "seed",
          seed: {
            tier: "A",
            name: "roster-import-owner",
            scope: "who owns roster import state",
            files: [source, peerSource],
          },
        },
      ],
    },
  )

  assert.equal(parallelAuditsObserved, true)
  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(outcome.record.fixedFindings, 1)
  assert.deepEqual(outcome.record.commits, [fixSha])
  assert.equal(outcome.record.seeds.length, 1)
  assert.equal(outcome.record.seeds[0]?.name, "roster-import-owner")
  assert.equal(outcome.record.auditors.length, 2)
  assert.deepEqual(
    outcome.record.auditors.map(({ milliseconds: _ms, ...rest }) => rest),
    [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 2,
        keptFix: { A: 0, B: 1, C: 0, D: 0 },
        keptSeed: { A: 1, B: 0, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 1,
          shared: 1,
          missed: 0,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
      },
      {
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 1, C: 0, D: 0 },
        keptSeed: { A: 0, B: 0, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 0,
          shared: 1,
          missed: 1,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
      },
    ],
  )
  assert.ok(outcome.record.auditors.every((entry) => entry.milliseconds > 0))

  // Commit stamps credit the merger's tag (`abx`), include both audits, and exclude merge.
  assert.equal(fixStamps?.auditor, "abx")
  assert.equal(fixStamps?.form, `${fileLabel}/file-audit`)
  assert.match(fixStamps?.phases ?? "", /^audit, vet: claude-opus-5 high$/m)
  assert.match(fixStamps?.phases ?? "", /^audit: gemini-4-neon high$/m)
  assert.match(fixStamps?.phases ?? "", /^fix: gpt-5\.6-sol high$/m)
  assert.doesNotMatch(fixStamps?.phases ?? "", /merge/)

  // Fix receives the merge report first followed by both reports and their vet reports.
  const fixCall = calls.find((call) => call.phase === "fix")
  assert.ok(fixCall !== undefined && fixCall.phase === "fix")
  assert.match(fixCall.arguments[0], /-01-5-merge\.abx\.md$/)

  // Evidence folder holds Decision 12's phase files and round data holds 2 report entries + 1 merge entry.
  const folder = fileAuditFolder(f.context.evidenceRoot, source)
  const files = (await readdir(folder)).sort()
  assert.deepEqual(files, [
    `${fileLabel}-01-0-claim.md`,
    `${fileLabel}-01-1-round.log`,
    `${fileLabel}-01-1-round.md`,
    `${fileLabel}-01-2-audit-1.abh.md`,
    `${fileLabel}-01-2-audit-2.gbh.md`,
    `${fileLabel}-01-3-vet-1.abh.md`,
    `${fileLabel}-01-3-vet-2.abh.md`,
    `${fileLabel}-01-5-merge.abx.md`,
    `${fileLabel}-rounds.json`,
  ])
  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const storedRound = rounds[0]
  assert.ok(storedRound !== undefined)
  assert.equal(storedRound.lanes.length, 2)
  const [report1, report2] = storedRound.lanes
  assert.equal(report1.auditorIndex, 1)
  assert.equal(report2?.auditorIndex, 2)
  assert.equal(storedRound.merge.kind, "finished")
  if (storedRound.merge.kind !== "finished") return
  const mergeEntry = storedRound.merge.entry
  assert.equal(report1.findings[0]?.outcome, null)
  assert.equal(report2?.findings[0]?.outcome, null)
  assert.deepEqual(
    mergeEntry.findings.map(({ number, outcome }) => ({ number, outcome })),
    [
      { number: 1, outcome: "kept" },
      { number: 2, outcome: "seed" },
    ],
  )
  assert.deepEqual(storedRound.effectiveFindings, mergeEntry.findings)
  assert.deepEqual(storedRound.landedCommits, [
    { repository: "repo-edu", sha: fixSha },
  ])
})

test("two plan answers, keep-vs-drop and a contest ask once after merge, store winner on disputed report finding and settle choices", async (t) => {
  const f = await multiFileFixture(t)
  const fixSha = "2".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): fix fault 3`
  const { outcome, calls, rulingRequests } = await f.runOnce({
    audits: {
      1: {
        findings: [
          // Fault 1: no-plan (accepted)
          {
            number: 1,
            title: "Mixed plan fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
          // Fault 2: no-plan (dropped by vet, rebut agreed)
          {
            number: 2,
            title: "Keep vs drop fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
          // Fault 3: no-plan (dropped by vet, rebut contested!)
          {
            number: 3,
            title: "Contested fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
      2: {
        findings: [
          // Fault 1: needs-plan (accepted)
          {
            number: 1,
            title: "Mixed plan fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            seed: {
              name: "mixed-plan-owner",
              scope: "shared mixed plan fault ownership",
              files: [source],
            },
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
          // Fault 2: no-plan (accepted)
          {
            number: 2,
            title: "Keep vs drop fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
          // Fault 3: no-plan (accepted — undisputed!)
          {
            number: 3,
            title: "Contested fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
    },
    vets: {
      1: [
        { number: 1, tier: "B", verdict: "accept" },
        { number: 2, tier: "B", verdict: "drop" },
        { number: 3, tier: "B", verdict: "drop" },
      ],
      2: [
        { number: 1, tier: "B", verdict: "accept" },
        { number: 2, tier: "B", verdict: "accept" },
        { number: 3, tier: "B", verdict: "accept" },
      ],
    },
    rebuts: {
      1: [
        { number: 2, tier: "B", vet: "abh", answer: "agree" },
        { number: 3, tier: "B", vet: "abh", answer: "contest" },
      ],
    },
    mergeEntries: [
      {
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        tier: "B",
        reason: "Same cause at roster.ts:10.",
      },
      {
        sources: [
          { auditor: 1, finding: 2 },
          { auditor: 2, finding: 2 },
        ],
        chosen: { auditor: 2, finding: 2 },
        tier: "B",
        reason: "Same cause at roster.ts:20.",
      },
      {
        sources: [
          { auditor: 1, finding: 3 },
          { auditor: 2, finding: 3 },
        ],
        chosen: { auditor: 1, finding: 3 },
        tier: "B",
        reason: "Same cause at roster.ts:30.",
      },
    ],
    rulingAnswer: () => ({
      rulings: [
        {
          finding: 3,
          winner: "report",
          reason: "The fault in roster.ts:30 is real.",
        },
      ],
      choices: [
        { finding: 1, choice: "Store as a seed." },
        { finding: 2, choice: "Drop it." },
      ],
      reply: "",
    }),
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:3] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Contested fault: Apply fix.`,
      },
    ],
    fixSeeds: [
      {
        finding: 1,
        outcome: "seed",
        seed: {
          tier: "B",
          name: "mixed-plan-owner",
          scope: "shared mixed plan fault ownership",
          files: [source],
        },
      },
    ],
  })

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(rulingRequests.length, 1)
  assert.deepEqual(rulingRequests[0]?.questions, [
    { finding: 1, needs: "choice" },
    { finding: 2, needs: "choice" },
    { finding: 3, needs: "winner" },
  ])
  assert.match(rulingRequests[0]?.reports[0] ?? "", /-01-5-merge\.abx\.md$/)

  const fixCall = calls.find((call) => call.phase === "fix")
  assert.ok(fixCall !== undefined && fixCall.phase === "fix")
  assert.ok(
    fixCall.arguments.some(
      (arg) =>
        typeof arg === "object" &&
        "contests" in arg &&
        arg.contests[0]?.finding === 3 &&
        arg.contests[0]?.winner === "report",
    ),
  )
  assert.ok(
    fixCall.arguments.some(
      (arg) =>
        typeof arg === "object" && "choices" in arg && arg.choices.length === 2,
    ),
  )

  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const storedRound = rounds[0]
  assert.ok(storedRound !== undefined)
  const [r1, r2] = storedRound.lanes
  assert.ok(r2 !== undefined)
  assert.equal(storedRound.merge.kind, "finished")
  if (storedRound.merge.kind !== "finished") return
  const m = storedRound.merge.entry
  // Winner stored on report 1 finding 3 (disputed) and omitted on report 2 finding 3 (undisputed).
  assert.deepEqual(r1.findings[2]?.ruling, {
    winner: "report",
    reason: "The fault in roster.ts:30 is real.",
    namedBy: "user",
  })
  assert.equal(r2.findings[2]?.ruling, undefined)
  // Both auditors' original plan answers remain intact on their own report entries.
  assert.equal(r1.findings[0]?.seed, undefined)
  assert.equal(r2.findings[0]?.seed?.name, "mixed-plan-owner")
  assert.deepEqual(
    m.findings.map(({ number, outcome }) => ({ number, outcome })),
    [
      { number: 1, outcome: "seed" },
      { number: 2, outcome: "dropped" },
      { number: 3, outcome: "kept" },
    ],
  )
  assert.equal(outcome.record.fixedFindings, 1)
  assert.equal(outcome.record.seeds[0]?.name, "mixed-plan-owner")
  assert.deepEqual(
    outcome.record.auditors.map(({ milliseconds: _ms, ...rest }) => rest),
    [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 3,
        keptFix: { A: 0, B: 1, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 1, C: 0, D: 0 },
        comparison: {
          alone: 0,
          shared: 2,
          missed: 0,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 1,
          },
        },
      },
      {
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "high",
        reported: 3,
        keptFix: { A: 0, B: 1, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 1, C: 0, D: 0 },
        comparison: {
          alone: 0,
          shared: 2,
          missed: 0,
          planDisagreements: {
            planTakenSeed: 1,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
      },
    ],
  )
})

test("a contested merged entry with mixed plan answers or a referral requires both winner and choice in the wait and passes the choices to the fix", async (t) => {
  const f = await multiFileFixture(t)
  const fixSha = "4".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): fix referred fault`
  const waitChecks = {
    checked: false,
  }
  const { outcome, calls, rulingRequests } = await f.runOnce({
    audits: {
      1: {
        findings: [
          // Entry 1: no-plan (dropped by vet, rebut contested!) + needs-plan accepted on auditor 2
          {
            number: 1,
            title: "Contested mixed plan fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
          // Entry 2: no-plan (dropped by vet, rebut contested!) + referred on auditor 2
          {
            number: 2,
            title: "Contested referred fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
      2: {
        findings: [
          {
            number: 1,
            title: "Contested mixed plan fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            seed: {
              name: "contested-mixed-owner",
              scope: "shared contested mixed plan ownership",
              files: [source],
            },
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
          {
            number: 2,
            title: "Contested referred fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
    },
    vets: {
      1: [
        { number: 1, tier: "B", verdict: "drop" },
        { number: 2, tier: "B", verdict: "drop" },
      ],
      2: [
        { number: 1, tier: "B", verdict: "accept" },
        { number: 2, tier: "B", verdict: "needs-user-ruling" },
      ],
    },
    rebuts: {
      1: [
        { number: 1, tier: "B", vet: "abh", answer: "contest" },
        { number: 2, tier: "B", vet: "abh", answer: "contest" },
      ],
      2: [{ number: 2, tier: "B", vet: "abh", answer: "for-user-ruling" }],
    },
    mergeEntries: [
      {
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        tier: "B",
        reason: "Same cause at roster.ts:15.",
      },
      {
        sources: [
          { auditor: 1, finding: 2 },
          { auditor: 2, finding: 2 },
        ],
        chosen: { auditor: 1, finding: 2 },
        tier: "B",
        reason: "Same cause at roster.ts:25.",
      },
    ],
    rulingAnswer: (request) => {
      const waiting: WaitingRuling = {
        target: fileLabel,
        title: `File audit of ${source} (round 1)`,
        ruling: request.document,
        reports: request.reports,
        fixerSide: request.fixerSide,
        questions: request.questions,
        panel: request.panel,
      }
      // Notice text lists both entries under both winner and choice lines.
      const notice = waitingRulingText(waiting)
      assert.match(notice, /^Findings that need a winner: 1, 2$/m)
      assert.match(notice, /^Findings that need a choice: 1, 2$/m)

      // Answer form shows winner, reason and choice for both entries and passes admission.
      const form = answerFormText(waiting)
      assert.match(form, /add a choice when it also needs a choice/)
      assert.match(
        form,
        /Give each finding that needs only a choice the choice alone\./,
      )
      const exampleJson = form.split("\n").at(-1) ?? ""
      const parsedExample = JSON.parse(exampleJson) as {
        rulings: {
          finding: number
          winner?: string
          reason?: string
          choice?: string
        }[]
      }
      assert.deepEqual(
        parsedExample.rulings.map((entry) => ({
          finding: entry.finding,
          hasWinner: entry.winner !== undefined,
          hasReason: entry.reason !== undefined,
          hasChoice: entry.choice !== undefined,
        })),
        [
          { finding: 1, hasWinner: true, hasReason: true, hasChoice: true },
          { finding: 2, hasWinner: true, hasReason: true, hasChoice: true },
        ],
      )
      assert.ok("answer" in admitAnswer(waiting, exampleJson))

      // The wait refuses a winner with no choice for entry 1 (contest + mixed plan answers).
      assert.deepEqual(
        admitAnswer(
          waiting,
          JSON.stringify({
            rulings: [
              { finding: 1, winner: "report", reason: "Real mixed fault." },
              {
                finding: 2,
                winner: "report",
                reason: "Real referred fault.",
                choice: "Apply the direct fix.",
              },
            ],
            reply: "",
          }),
        ),
        { refusal: "Finding 1 also needs a choice." },
      )

      // The wait refuses a winner with no choice for entry 2 (contest + referral).
      assert.deepEqual(
        admitAnswer(
          waiting,
          JSON.stringify({
            rulings: [
              {
                finding: 1,
                winner: "report",
                reason: "Real mixed fault.",
                choice: "Store as a seed.",
              },
              { finding: 2, winner: "report", reason: "Real referred fault." },
            ],
            reply: "",
          }),
        ),
        { refusal: "Finding 2 also needs a choice." },
      )

      const admitted = admitAnswer(
        waiting,
        JSON.stringify({
          rulings: [
            {
              finding: 1,
              winner: "report",
              reason: "Real mixed fault.",
              choice: "Store as a seed.",
            },
            {
              finding: 2,
              winner: "report",
              reason: "Real referred fault.",
              choice: "Apply the direct fix.",
            },
          ],
          reply: "",
        }),
      )
      assert.ok("answer" in admitted)
      waitChecks.checked = true
      return admitted.answer
    },
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:2] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Contested referred fault: Apply direct fix.`,
      },
    ],
    fixSeeds: [
      {
        finding: 1,
        outcome: "seed",
        seed: {
          tier: "B",
          name: "contested-mixed-owner",
          scope: "shared contested mixed plan ownership",
          files: [source],
        },
      },
    ],
  })

  assert.equal(waitChecks.checked, true)
  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(rulingRequests.length, 1)
  assert.deepEqual(rulingRequests[0]?.questions, [
    { finding: 1, needs: "winner-and-choice" },
    { finding: 2, needs: "winner-and-choice" },
  ])

  const fixCall = calls.find((call) => call.phase === "fix")
  assert.ok(fixCall !== undefined && fixCall.phase === "fix")
  assert.ok(
    fixCall.arguments.some(
      (arg) =>
        typeof arg === "object" &&
        "contests" in arg &&
        arg.contests.length === 2 &&
        arg.contests[0]?.finding === 1 &&
        arg.contests[0]?.winner === "report" &&
        arg.contests[1]?.finding === 2 &&
        arg.contests[1]?.winner === "report",
    ),
  )
  assert.ok(
    fixCall.arguments.some(
      (arg) =>
        typeof arg === "object" &&
        "choices" in arg &&
        arg.choices.length === 2 &&
        arg.choices[0]?.finding === 1 &&
        arg.choices[0]?.choice === "Store as a seed." &&
        arg.choices[1]?.finding === 2 &&
        arg.choices[1]?.choice === "Apply the direct fix.",
    ),
  )

  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const storedRound = rounds[0]
  assert.ok(storedRound !== undefined)
  const [r1, r2] = storedRound.lanes
  assert.ok(r2 !== undefined)
  assert.deepEqual(r1.findings[0]?.ruling, {
    winner: "report",
    reason: "Real mixed fault.",
    namedBy: "user",
    withChoice: true,
  })
  assert.deepEqual(r1.findings[1]?.ruling, {
    winner: "report",
    reason: "Real referred fault.",
    namedBy: "user",
    withChoice: true,
  })
  assert.equal(r2.findings[0]?.ruling, undefined)
  assert.equal(r2.findings[1]?.ruling, undefined)
  assert.equal(outcome.record.fixedFindings, 1)
  assert.equal(outcome.record.seeds[0]?.name, "contested-mixed-owner")
})

test("one empty report skips merge, credits the sole non-empty auditor and lists both audits in the model record", async (t) => {
  const f = await multiFileFixture(t)
  const fixSha = "3".repeat(40)
  const fixSubject = `${fileLabel}/file-audit gbh growth-none !B1 fix(pkg-domain): fix auditor 2 bug`
  const { outcome, calls, fixStamps } = await f.runOnce({
    audits: {
      1: { findings: [] },
      2: {
        findings: [
          {
            number: 1,
            title: "Auditor 2 bug",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
    },
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Auditor 2 bug: Apply fix.`,
      },
    ],
  })

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(
    calls.some((call) => call.phase === "merge"),
    false,
  )
  assert.equal(fixStamps?.auditor, "gbh")
  assert.match(fixStamps?.phases ?? "", /^audit, vet: claude-opus-5 high$/m)
  assert.match(fixStamps?.phases ?? "", /^audit: gemini-4-neon high$/m)
  assert.match(fixStamps?.phases ?? "", /^fix: gpt-5\.6-sol high$/m)

  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const storedRound = rounds[0]
  assert.ok(storedRound !== undefined)
  assert.equal(storedRound.merge.kind, "none")
  assert.equal(storedRound.lanes.length, 2)
  const [r1, r2] = storedRound.lanes
  assert.equal(r1.auditorIndex, 1)
  assert.equal(r2?.auditorIndex, 2)
  assert.deepEqual(r1.findings, [])
  assert.equal(r2?.findings[0]?.outcome, "kept")
  assert.deepEqual(storedRound.effectiveFindings, r2?.findings)
  assert.deepEqual(storedRound.landedCommits, [
    { repository: "repo-edu", sha: fixSha },
  ])
  assert.ok(r2?.phases.some((phase) => phase.phase === "fix"))
  assert.deepEqual(
    outcome.record.auditors.map(({ milliseconds: _ms, ...rest }) => rest),
    [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 0,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 0, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 0,
          shared: 0,
          missed: 1,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
      },
      {
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 1, C: 0, D: 0 },
        keptSeed: { A: 0, B: 0, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 1,
          shared: 0,
          missed: 0,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
      },
    ],
  )
})

test("a list of one auditor keeps the single-entry round shape with no auditorIndex and no merge", async (t) => {
  const f = await multiFileFixture(t)
  const singleSettings = structuredClone(testSettings)
  singleSettings.fileAudit = {
    ...singleSettings.fileAudit,
    auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
    vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }
  const { outcome, calls } = await f.runOnce({
    settings: singleSettings,
    audits: {
      1: {
        findings: [
          {
            number: 1,
            title: "Solo seed",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            seed: {
              name: "solo-owner",
              scope: "single auditor ownership",
              files: [source],
            },
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
    },
    fixSeeds: [
      {
        finding: 1,
        outcome: "seed",
        seed: {
          tier: "B",
          name: "solo-owner",
          scope: "single auditor ownership",
          files: [source],
        },
      },
    ],
  })

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(outcome.record.auditors.length, 1)
  assert.equal(outcome.record.auditors[0]?.comparison, undefined)
  assert.deepEqual(outcome.record.auditors[0]?.keptSeed, {
    A: 0,
    B: 1,
    C: 0,
    D: 0,
  })
  assert.deepEqual(
    calls.map((call) => call.phase),
    ["audit", "vet", "fix"],
  )
  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const onlyRound = rounds[0]
  assert.ok(onlyRound !== undefined)
  assert.equal(onlyRound.lanes.length, 1)
  assert.equal(onlyRound.merge.kind, "none")
  assert.equal(onlyRound.lanes[0].auditorIndex, undefined)
  const folder = fileAuditFolder(f.context.evidenceRoot, source)
  const files = (await readdir(folder)).sort()
  assert.ok(files.includes(`${fileLabel}-01-1-round.abh.md`))
  assert.ok(files.includes(`${fileLabel}-01-2-audit.abh.md`))
})

test("a stopped multi-report file audit continues, preserving finished reports, kept merge, stored contest winners and landed commits", async (t) => {
  const f = await multiFileFixture(t)
  const finding1NoPlan: ReportFinding = {
    number: 1,
    title: "Mixed plan fault",
    tier: "B",
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }
  const finding1Seed: ReportFinding = {
    number: 1,
    title: "Mixed plan fault",
    tier: "B",
    reach: "end-user",
    rarity: "ordinary",
    seed: {
      name: "continued-seed",
      scope: "continued ownership",
      files: [source],
    },
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }
  const finding2Contested: ReportFinding = {
    number: 2,
    title: "Contested bug",
    tier: "B",
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }

  // Run 1: Both audits finish; lane 1 finishes vet/rebut while lane 2 fails during vet.
  const run1 = await f.runOnce({
    audits: {
      1: { findings: [finding1NoPlan, finding2Contested] },
      2: { findings: [finding1Seed] },
    },
    vets: {
      1: [
        { number: 1, tier: "B", verdict: "accept" },
        { number: 2, tier: "B", verdict: "drop" },
      ],
    },
    failVet: { 2: "Transient vet error" },
    rebuts: {
      1: [{ number: 2, tier: "B", vet: "abh", answer: "contest" }],
    },
  })
  assert.equal(run1.outcome.status, "stopped")
  assert.deepEqual(await readFileAuditRecords(f.context.evidenceRoot), {})
  assert.equal(
    hasStoppedFileAudit(
      await readFileAuditRoundData(f.context.evidenceRoot, source),
    ),
    true,
  )

  const mergeEntries = [
    {
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 1, finding: 1 },
      tier: "B" as const,
      reason: "Same cause at roster.ts:10.",
    },
    {
      sources: [{ auditor: 1, finding: 2 }],
      chosen: { auditor: 1, finding: 2 },
      tier: "B" as const,
      reason: null,
    },
  ]

  // Run 2: Continues round 1! Keeps both audits and slot 1's vet/rebut,
  // runs only slot 2's vet, merges, and stops unanswered at the post-merge ruling wait.
  const run2 = await f.runOnce({
    mergeEntries,
    rulingAnswer: () => null,
  })
  assert.equal(run2.outcome.status, "stopped")
  if (run2.outcome.status === "stopped")
    assert.equal(run2.outcome.outcome, "awaiting-ruling")
  assert.deepEqual(
    run2.calls.map((call) => [
      call.phase,
      "reportIndex" in call ? call.reportIndex : undefined,
    ]),
    [
      ["vet", 2],
      ["merge", undefined],
    ],
  )
  assert.deepEqual(run2.rulingRequests[0]?.questions, [
    { finding: 1, needs: "choice" },
    { finding: 2, needs: "winner" },
  ])

  // Run 3: Continues round 1 again! Reuses both reports AND the kept merge (0 audit/vet/rebut/merge calls),
  // stores contest winner on entry 2, lands a fix commit, then fails before returning seeds.
  const fixSha = "9".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): fix entry 2`
  const run3 = await f.runOnce({
    rulingAnswer: () => ({
      rulings: [{ finding: 2, winner: "report", reason: "Entry 2 stands." }],
      choices: [{ finding: 1, choice: "Store entry 1 as a seed." }],
      reply: "",
    }),
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:2] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Contested bug: Apply fix.`,
      },
    ],
    failFix: "Fix crashed after committing",
  })
  assert.equal(run3.outcome.status, "stopped")
  assert.deepEqual(
    run3.calls.map((call) => call.phase),
    ["fix"],
  )

  // Run 4: Continues round 1 to finish! Does NOT re-ask stored contest winner on entry 2,
  // DOES re-ask unstored Kind 2 choice on entry 1, restores landed commit, and finishes.
  const run4 = await f.runOnce({
    rulingAnswer: () => ({
      rulings: [],
      choices: [{ finding: 1, choice: "Store entry 1 as a seed." }],
      reply: "",
    }),
    fixCommits: [],
    fixSeeds: [
      {
        finding: 1,
        outcome: "seed",
        seed: {
          tier: "B",
          name: "continued-seed",
          scope: "continued ownership",
          files: [source],
        },
      },
    ],
  })
  assert.equal(run4.outcome.status, "finished")
  if (run4.outcome.status !== "finished") return
  assert.deepEqual(
    run4.calls.map((call) => call.phase),
    ["fix"],
  )
  assert.deepEqual(run4.rulingRequests[0]?.questions, [
    { finding: 1, needs: "choice" },
  ])
  assert.equal(run4.outcome.record.fixedFindings, 1)
  assert.deepEqual(run4.outcome.record.commits, [fixSha])
  assert.equal(run4.outcome.record.seeds[0]?.name, "continued-seed")
  assert.deepEqual(
    run4.outcome.record.auditors.map(({ milliseconds: _ms, ...rest }) => rest),
    [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 2,
        keptFix: { A: 0, B: 1, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 1,
          shared: 1,
          missed: 0,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 1,
          },
        },
      },
      {
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 0,
          shared: 1,
          missed: 1,
          planDisagreements: {
            planTakenSeed: 1,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
      },
    ],
  )
  assert.ok(
    run4.outcome.record.auditors.every((entry) => entry.milliseconds > 0),
  )
  assert.equal(
    hasStoppedFileAudit(
      await readFileAuditRoundData(f.context.evidenceRoot, source),
    ),
    false,
  )
})

test("all-empty multi-auditor file round calls completeClean with every report and writes a sound record", async (t) => {
  const f = await multiFileFixture(t)
  const { outcome, calls, completions } = await f.runOnce({
    audits: {
      1: { findings: [] },
      2: { findings: [] },
    },
  })
  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(outcome.record.result, "sound")
  assert.deepEqual(outcome.record.commits, [])
  assert.deepEqual(
    calls.map((call) => call.phase),
    ["audit", "audit"],
  )
  assert.equal(completions.length, 1)
  assert.equal(completions[0]?.reports?.length, 2)
  assert.match(completions[0]?.reports?.[0] ?? "", /-01-2-audit-1\.abh\.md$/)
  assert.match(completions[0]?.reports?.[1] ?? "", /-01-2-audit-2\.gbh\.md$/)
})

test("missing vet report on a continued multi-auditor file round reruns that vet and runs merge fresh on the current merger, and uncommitted check stops fresh audits", async (t) => {
  const dirtyFixture = await multiFileFixture(t)
  // Uncommitted source file stops fresh audits inside reviewRound before any session starts.
  const dirty = await dirtyFixture.runOnce({
    requireCommittedFile: async () => {
      throw new Error(`${source} is not committed as it stands`)
    },
  })
  assert.equal(dirty.outcome.status, "stopped")
  assert.deepEqual(dirty.calls, [])

  const f = await multiFileFixture(t)
  const sharedFinding: ReportFinding = {
    number: 1,
    title: "Missing guard",
    tier: "B",
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }
  const mergeEntries = [
    {
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 1, finding: 1 },
      tier: "B" as const,
      reason: "Same cause at roster.ts:10.",
    },
  ]

  // Run 1: both reports accepted, merge runs on claude, fix fails so the round stops with a kept merge.
  const run1 = await f.runOnce({
    audits: {
      1: { findings: [sharedFinding] },
      2: { findings: [sharedFinding] },
    },
    mergeEntries,
    failFix: "Fix crashed",
  })
  assert.equal(run1.outcome.status, "stopped")

  // Remove auditor 2's vet report so slot 2's review is no longer fully kept,
  // and switch fileAudit.merger to codex before continuing.
  const folder = fileAuditFolder(f.context.evidenceRoot, source)
  await unlink(join(folder, `${fileLabel}-01-3-vet-2.abh.md`))
  const updatedMergerSettings = multiAuditorSettings()
  updatedMergerSettings.fileAudit = {
    ...updatedMergerSettings.fileAudit,
    merger: { assistant: "codex", model: "gpt-5.6-sol", effort: "xhigh" },
  }

  // Run 2: slot 1 keeps its review, slot 2 reruns its vet, so the stored merge is unusable
  // and Merge runs fresh on the current merger (codex) rather than the stored claude merger.
  const fixSha = "8".repeat(40)
  const fixSubject = `${fileLabel}/file-audit obx growth-none !B1 fix(pkg-domain): guard roster`
  const run2 = await f.runOnce({
    settings: updatedMergerSettings,
    mergeEntries,
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Missing guard: Add guard.`,
      },
    ],
  })
  assert.equal(run2.outcome.status, "finished")
  assert.deepEqual(
    run2.calls.map((call) => [
      call.phase,
      "reportIndex" in call ? call.reportIndex : undefined,
    ]),
    [
      ["vet", 2],
      ["merge", undefined],
      ["fix", undefined],
    ],
  )
  const mergeCall = run2.calls.find((call) => call.phase === "merge")
  assert.equal(mergeCall?.assistant, "codex")
  assert.equal(mergeCall?.model.model.value, "gpt-5.6-sol")
  assert.equal(
    (await stat(join(folder, `${fileLabel}-01-5-merge.obx.md`))).isFile(),
    true,
  )
  assert.equal(run2.fixStamps?.auditor, "obx")
  const storedRounds = await readFileAuditRoundData(
    f.context.evidenceRoot,
    source,
  )
  assert.equal(storedRounds.length, 1)
  assert.equal(storedRounds[0]?.merge.kind, "finished")
  if (storedRounds[0]?.merge.kind === "finished") {
    assert.equal(storedRounds[0].merge.entry.merger.assistant, "codex")
    assert.equal(storedRounds[0].merge.entry.tag, "obx")
  }
})

test("multi-auditor file round filters each slot's panel independently, uses sole non-first slot tags in ruling wait and refuses an empty slot before claiming", async (t) => {
  const emptyFixture = await multiFileFixture(t)
  const emptySettings = structuredClone(multiAuditorSettings())
  emptySettings.implementationSelfVetExclusions = ["claude"]
  await assert.rejects(
    emptyFixture.runOnce({ settings: emptySettings }),
    /file-audit.*claude.*implementationSelfVetExclusions/,
  )
  const emptyFolder = fileAuditFolder(emptyFixture.context.evidenceRoot, source)
  await assert.rejects(readdir(emptyFolder), { code: "ENOENT" })

  const f = await multiFileFixture(t)
  const filteredSettings = structuredClone(testSettings)
  filteredSettings.coders = [
    { assistant: "claude", model: "opus", effort: "high" },
  ]
  filteredSettings.fileAudit = {
    ...filteredSettings.fileAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "xhigh" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    vetters: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }
  filteredSettings.implementationSelfVetExclusions = ["claude", "gemini"]

  const fixSha = "a".repeat(40)
  const fixSubject = `${fileLabel}/file-audit gbh growth-none !B1 fix(pkg-domain): fix sole non-first fault`
  let waitChecked = false
  const { outcome, calls, rulingRequests } = await f.runOnce({
    settings: filteredSettings,
    audits: {
      1: { findings: [] },
      2: {
        findings: [
          {
            number: 1,
            title: "Slot 2 contested bug",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
    },
    vets: {
      2: [{ number: 1, tier: "B", verdict: "revise" }],
    },
    rebuts: {
      2: [
        { number: 1, tier: "B", vet: "abh", answer: "contest" },
        { number: 1, tier: "B", vet: "obh", answer: "agree" },
      ],
    },
    rulingAnswer: (request) => {
      assert.deepEqual(request.panel, ["abh", "obh"])
      assert.deepEqual(request.fixerSide, { vet: "abh" })
      const waiting: WaitingRuling = {
        target: fileLabel,
        title: `File audit of ${source} (round 1)`,
        ruling: request.document,
        reports: request.reports,
        fixerSide: request.fixerSide,
        questions: request.questions,
        panel: request.panel,
      }
      const rejected = admitAnswer(
        waiting,
        JSON.stringify({
          rulings: [
            { finding: 1, winner: ["gbh"], reason: "Slot 1 vetter tag." },
          ],
          reply: "",
        }),
      )
      assert.ok("refusal" in rejected)
      const admitted = admitAnswer(
        waiting,
        JSON.stringify({
          rulings: [
            { finding: 1, winner: ["abh"], reason: "Slot 2 vetter tag." },
          ],
          reply: "",
        }),
      )
      assert.ok("answer" in admitted)
      waitChecked = true
      return admitted.answer
    },
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Slot 2 contested bug: Apply fix.`,
      },
    ],
  })

  assert.equal(waitChecked, true)
  assert.equal(outcome.status, "finished")
  assert.equal(rulingRequests.length, 1)
  assert.deepEqual(
    calls
      .filter((call) => call.phase === "vet")
      .map((call) => [call.reportIndex, call.assistant]),
    [
      [2, "claude"],
      [2, "codex"],
    ],
  )
  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const storedRound = rounds[0]
  assert.ok(storedRound !== undefined)
  assert.equal(storedRound.lanes.length, 2)
  const [slot1, slot2] = storedRound.lanes
  assert.ok(slot2 !== undefined)
  assert.deepEqual(
    slot1.settings.vetters.map((vetter) => vetter.assistant),
    ["codex", "gemini"],
  )
  assert.deepEqual(
    slot2.settings.vetters.map((vetter) => vetter.assistant),
    ["claude", "codex"],
  )
})

test("merged multi-auditor ruling wait carries the deduplicated union of non-empty slots' panels and accepts winner tags from every slot", async (t) => {
  const f = await multiFileFixture(t)
  const filteredSettings = structuredClone(testSettings)
  filteredSettings.coders = [
    { assistant: "claude", model: "opus", effort: "high" },
  ]
  filteredSettings.fileAudit = {
    ...filteredSettings.fileAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "xhigh" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    vetters: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }
  filteredSettings.implementationSelfVetExclusions = ["claude", "gemini"]

  const fixSha = "b".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B2 fix(pkg-domain): fix merged contested faults`
  let waitChecked = false
  const { outcome, calls, rulingRequests } = await f.runOnce({
    settings: filteredSettings,
    audits: {
      1: {
        findings: [
          {
            number: 1,
            title: "Slot 1 fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
      2: {
        findings: [
          {
            number: 1,
            title: "Slot 2 fault",
            tier: "B",
            reach: "end-user",
            rarity: "ordinary",
            complexity: "low",
            growthPattern: "none",
            location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          },
        ],
      },
    },
    vets: {
      1: [{ number: 1, tier: "B", verdict: "revise" }],
      2: [{ number: 1, tier: "B", verdict: "revise" }],
    },
    rebuts: {
      1: [
        { number: 1, tier: "B", vet: "obh", answer: "agree" },
        { number: 1, tier: "B", vet: "gbh", answer: "contest" },
      ],
      2: [
        { number: 1, tier: "B", vet: "abh", answer: "contest" },
        { number: 1, tier: "B", vet: "obh", answer: "agree" },
      ],
    },
    mergeEntries: [
      {
        sources: [{ auditor: 1, finding: 1 }],
        chosen: { auditor: 1, finding: 1 },
        tier: "B",
        reason: null,
      },
      {
        sources: [{ auditor: 2, finding: 1 }],
        chosen: { auditor: 2, finding: 1 },
        tier: "B",
        reason: null,
      },
    ],
    rulingAnswer: (request) => {
      assert.deepEqual(request.panel, ["obh", "gbh", "abh"])
      assert.deepEqual(request.fixerSide, { vet: "abh" })
      assert.deepEqual(request.questions, [
        { finding: 1, needs: "winner", panel: ["obh", "gbh"] },
        { finding: 2, needs: "winner", panel: ["abh", "obh"] },
      ])
      const waiting: WaitingRuling = {
        target: fileLabel,
        title: `File audit of ${source} (round 1)`,
        ruling: request.document,
        reports: request.reports,
        fixerSide: request.fixerSide,
        questions: request.questions,
        panel: request.panel,
      }
      // Cross-slot vetter tags are refused on each finding even though present in waiting.panel.
      const rejected = admitAnswer(
        waiting,
        JSON.stringify({
          rulings: [
            { finding: 1, winner: ["abh"], reason: "Slot 2 vetter on slot 1." },
            { finding: 2, winner: ["gbh"], reason: "Slot 1 vetter on slot 2." },
          ],
          reply: "",
        }),
      )
      assert.ok("refusal" in rejected)
      const admitted = admitAnswer(
        waiting,
        JSON.stringify({
          rulings: [
            {
              finding: 1,
              winner: ["gbh"],
              reason: "Slot 1 Gemini vetter caught it.",
            },
            {
              finding: 2,
              winner: ["abh"],
              reason: "Slot 2 Claude vetter caught it.",
            },
          ],
          reply: "",
        }),
      )
      assert.ok("answer" in admitted)
      waitChecked = true
      return admitted.answer
    },
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Slot 1 fault: Fix 1.\n- [B] [finding:2] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Slot 2 fault: Fix 2.`,
      },
    ],
  })

  assert.equal(waitChecked, true)
  assert.equal(outcome.status, "finished")
  assert.equal(rulingRequests.length, 1)
  const vetCalls = calls.filter((call) => call.phase === "vet")
  assert.deepEqual(
    vetCalls
      .filter((call) => call.reportIndex === 1)
      .map((call) => call.assistant),
    ["codex", "gemini"],
  )
  assert.deepEqual(
    vetCalls
      .filter((call) => call.reportIndex === 2)
      .map((call) => call.assistant),
    ["claude", "codex"],
  )
  assert.equal(vetCalls.length, 4)
  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const storedRound = rounds[0]
  assert.ok(storedRound !== undefined)
  assert.equal(storedRound.lanes.length, 2)
  assert.equal(storedRound.merge.kind, "finished")
  const [slot1, slot2] = storedRound.lanes
  assert.ok(slot2 !== undefined)
  assert.deepEqual(
    slot1.settings.vetters.map((vetter) => vetter.assistant),
    ["codex", "gemini"],
  )
  assert.deepEqual(
    slot2.settings.vetters.map((vetter) => vetter.assistant),
    ["claude", "codex"],
  )
})

test("file round asks per-finding winners with a separate choice and narrower single-panel questions, and re-asks only the unstored choice on continuation", async (t) => {
  const f = await multiFileFixture(t)
  const disjointSettings = structuredClone(testSettings)
  disjointSettings.coders = [
    { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
  ]
  disjointSettings.fileAudit = {
    ...disjointSettings.fileAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    ],
    vetters: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    ],
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }
  disjointSettings.implementationSelfVetExclusions = ["claude", "codex"]

  const fixSha = "c".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): fix disjoint-panel merged contest`
  const audits = {
    1: {
      findings: [
        // Entry 1: shared fault, both disputed with disjoint panels (["obh"] vs ["abh"]) and mixed plan answers.
        {
          number: 1,
          title: "Shared disjoint-panel fault (Claude)",
          tier: "B" as const,
          reach: "end-user" as const,
          rarity: "ordinary" as const,
          complexity: "low" as const,
          growthPattern: "none" as const,
          location: {
            kind: "repo-edu" as const,
            area: "pkg-domain",
            covers: [],
          },
        },
        // Entry 2: shared fault, only auditor 1 disputed (panel ["obh"] narrower than round union ["obh", "abh"]).
        {
          number: 2,
          title: "One-side disputed fault",
          tier: "B" as const,
          reach: "end-user" as const,
          rarity: "ordinary" as const,
          complexity: "low" as const,
          growthPattern: "none" as const,
          location: {
            kind: "repo-edu" as const,
            area: "pkg-domain",
            covers: [],
          },
        },
      ],
    },
    2: {
      findings: [
        {
          number: 1,
          title: "Shared disjoint-panel fault (Codex)",
          tier: "B" as const,
          reach: "end-user" as const,
          rarity: "ordinary" as const,
          growthPattern: "none" as const,
          location: {
            kind: "repo-edu" as const,
            area: "pkg-domain",
            covers: [],
          },
          seed: {
            name: "shared-disputed-seed",
            scope: "Redesign shared validation boundary.",
            files: [source],
          },
        },
        {
          number: 2,
          title: "One-side disputed fault",
          tier: "B" as const,
          reach: "end-user" as const,
          rarity: "ordinary" as const,
          complexity: "low" as const,
          growthPattern: "none" as const,
          location: {
            kind: "repo-edu" as const,
            area: "pkg-domain",
            covers: [],
          },
        },
      ],
    },
  }
  const vets = {
    1: [
      { number: 1, tier: "B" as const, verdict: "revise" as const },
      { number: 2, tier: "B" as const, verdict: "drop" as const },
    ],
    2: [
      { number: 1, tier: "B" as const, verdict: "revise" as const },
      { number: 2, tier: "B" as const, verdict: "accept" as const },
    ],
  }
  const rebuts = {
    1: [
      { number: 1, tier: "B" as const, vet: "obh", answer: "contest" as const },
      { number: 2, tier: "B" as const, vet: "obh", answer: "contest" as const },
    ],
    2: [
      { number: 1, tier: "B" as const, vet: "abh", answer: "contest" as const },
    ],
  }
  const mergeEntries = [
    {
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 1, finding: 1 },
      tier: "B" as const,
      reason: "Both reports name the same missing check at roster.ts:12.",
    },
    {
      sources: [
        { auditor: 1, finding: 2 },
        { auditor: 2, finding: 2 },
      ],
      chosen: { auditor: 1, finding: 2 },
      tier: "B" as const,
      reason: "Both reports name the same edge guard at roster.ts:30.",
    },
  ]

  // Run 1: answer all four questions, then stop with a failed fix so the winners persist with `withChoice: true`.
  let firstWaitChecked = false
  const firstRun = await f.runOnce({
    settings: disjointSettings,
    audits,
    vets,
    rebuts,
    mergeEntries,
    failFix: "transient fix failure",
    rulingAnswer: (request) => {
      assert.deepEqual(request.panel, ["obh", "abh"])
      assert.deepEqual(request.questions, [
        {
          finding: 1,
          source: { auditor: 1, finding: 1 },
          needs: "winner",
          panel: ["obh"],
        },
        {
          finding: 1,
          source: { auditor: 2, finding: 1 },
          needs: "winner",
          panel: ["abh"],
        },
        { finding: 1, needs: "choice" },
        { finding: 2, needs: "winner", panel: ["obh"] },
      ])
      const waiting: WaitingRuling = {
        target: fileLabel,
        title: `File audit of ${source} (round 1)`,
        ruling: request.document,
        reports: request.reports,
        fixerSide: request.fixerSide,
        questions: request.questions,
        panel: request.panel,
      }
      const admitted = admitAnswer(
        waiting,
        JSON.stringify({
          rulings: [
            {
              finding: 1,
              source: { auditor: 1, finding: 1 },
              winner: ["obh"],
              reason: "Slot 1 Codex vetter revision is right.",
            },
            {
              finding: 1,
              source: { auditor: 2, finding: 1 },
              winner: ["abh"],
              reason: "Slot 2 Claude vetter revision is right.",
            },
            { finding: 1, choice: "Apply the direct fix now." },
            {
              finding: 2,
              winner: ["obh"],
              reason: "Slot 1 Codex vetter drop stands.",
            },
          ],
          reply: "",
        }),
      )
      assert.ok("answer" in admitted)
      firstWaitChecked = true
      return admitted.answer
    },
  })

  assert.equal(firstWaitChecked, true)
  assert.equal(firstRun.outcome.status, "stopped")
  assert.equal(firstRun.rulingRequests.length, 1)

  // Stored winners carry `withChoice: true` on entry 1's per-finding rulings, and entry 2 stores only on auditor 1.
  const stoppedRounds = await readFileAuditRoundData(
    f.context.evidenceRoot,
    source,
  )
  assert.equal(stoppedRounds.length, 1)
  const [stoppedSlot1, stoppedSlot2] = stoppedRounds[0]?.lanes ?? []
  assert.ok(stoppedSlot1 !== undefined && stoppedSlot2 !== undefined)
  assert.deepEqual(stoppedSlot1.findings[0]?.ruling, {
    winner: ["obh"],
    reason: "Slot 1 Codex vetter revision is right.",
    namedBy: "user",
    withChoice: true,
  })
  assert.deepEqual(stoppedSlot2.findings[0]?.ruling, {
    winner: ["abh"],
    reason: "Slot 2 Claude vetter revision is right.",
    namedBy: "user",
    withChoice: true,
  })
  assert.deepEqual(stoppedSlot1.findings[1]?.ruling, {
    winner: ["obh"],
    reason: "Slot 1 Codex vetter drop stands.",
    namedBy: "user",
  })
  assert.equal(stoppedSlot2.findings[1]?.ruling, undefined)

  // Run 2 (continuation): stored per-finding and single-panel winners are not asked again; only entry 1's choice is.
  let continuedWaitChecked = false
  const { outcome, calls, rulingRequests } = await f.runOnce({
    settings: disjointSettings,
    rulingAnswer: (request) => {
      assert.deepEqual(request.questions, [{ finding: 1, needs: "choice" }])
      const waiting: WaitingRuling = {
        target: fileLabel,
        title: `File audit of ${source} (round 1)`,
        ruling: request.document,
        reports: request.reports,
        fixerSide: request.fixerSide,
        questions: request.questions,
        panel: request.panel,
      }
      const admitted = admitAnswer(
        waiting,
        JSON.stringify({
          rulings: [{ finding: 1, choice: "Apply the direct fix now." }],
          reply: "",
        }),
      )
      assert.ok("answer" in admitted)
      continuedWaitChecked = true
      return admitted.answer
    },
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Shared disjoint-panel fault: Apply revised fix.`,
      },
    ],
  })

  assert.equal(continuedWaitChecked, true)
  assert.equal(outcome.status, "finished")
  assert.equal(rulingRequests.length, 1)

  const fixCall = calls.find(
    (call): call is PhaseInput<"fix"> => call.phase === "fix",
  )
  assert.ok(fixCall !== undefined)
  const contestArg = fixCall.arguments.find(
    (arg) => typeof arg === "object" && arg !== null && "contests" in arg,
  )
  const choiceArg = fixCall.arguments.find(
    (arg) => typeof arg === "object" && arg !== null && "choices" in arg,
  )
  assert.deepEqual(contestArg, {
    contests: [
      {
        finding: 1,
        source: { auditor: 1, finding: 1 },
        winner: ["obh"],
        reason: "Slot 1 Codex vetter revision is right.",
      },
      {
        finding: 1,
        source: { auditor: 2, finding: 1 },
        winner: ["abh"],
        reason: "Slot 2 Claude vetter revision is right.",
      },
      {
        finding: 2,
        winner: ["obh"],
        reason: "Slot 1 Codex vetter drop stands.",
      },
    ],
  })
  assert.deepEqual(choiceArg, {
    choices: [{ finding: 1, choice: "Apply the direct fix now." }],
  })

  // Each lane entry stores only its own finding's panel winner — never the peer lane's vetter tag.
  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const storedRound = rounds[0]
  assert.ok(storedRound !== undefined)
  const [slot1, slot2] = storedRound.lanes
  assert.ok(slot1 !== undefined && slot2 !== undefined)
  assert.deepEqual(slot1.findings[0]?.ruling, {
    winner: ["obh"],
    reason: "Slot 1 Codex vetter revision is right.",
    namedBy: "user",
    withChoice: true,
  })
  assert.deepEqual(slot2.findings[0]?.ruling, {
    winner: ["abh"],
    reason: "Slot 2 Claude vetter revision is right.",
    namedBy: "user",
    withChoice: true,
  })
  assert.deepEqual(slot1.findings[1]?.ruling, {
    winner: ["obh"],
    reason: "Slot 1 Codex vetter drop stands.",
    namedBy: "user",
  })
  assert.equal(slot2.findings[1]?.ruling, undefined)
})

test("fileAuditMergeReport orders shared findings before per-auditor sections, numbers sequentially and formats solo entries", () => {
  const reports = [
    {
      auditor: 2,
      tag: "otx",
      findings: [
        makeNoPlanFinding(1, "Solo auditor 2 fault", "A"),
        makeNoPlanFinding(2, "Shared fault from 2", "B"),
      ],
    },
    {
      auditor: 1,
      tag: "gbx",
      findings: [
        makeNoPlanFinding(1, "Shared fault from 1", "B"),
        makeNoPlanFinding(2, "Solo auditor 1 fault", "A"),
      ],
    },
  ]

  const reordered = fileAuditMergeReport(source, reports, {
    entries: [
      {
        sources: [{ auditor: 2, finding: 1 }],
        chosen: { auditor: 2, finding: 1 },
        tier: "A",
        reason: null,
      },
      {
        sources: [{ auditor: 1, finding: 2 }],
        chosen: { auditor: 1, finding: 2 },
        tier: "A",
        reason: null,
      },
      {
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 2 },
        ],
        chosen: { auditor: 1, finding: 1 },
        tier: "B",
        reason: "Both name roster.ts:10; read roster.ts:8-15.",
      },
    ],
  })

  assert.deepEqual(
    reordered.merge.groups.map((group) => ({
      number: group.number,
      sources: group.sources,
    })),
    [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 2 },
        ],
      },
      { number: 2, sources: [{ auditor: 1, finding: 2 }] },
      { number: 3, sources: [{ auditor: 2, finding: 1 }] },
    ],
  )
  assert.deepEqual(
    reordered.merge.findings.map((finding) => ({
      number: finding.number,
      title: finding.title,
    })),
    [
      { number: 1, title: "Shared fault from 1" },
      { number: 2, title: "Solo auditor 1 fault" },
      { number: 3, title: "Solo auditor 2 fault" },
    ],
  )

  const sharedIndex = reordered.text.indexOf("## Shared findings")
  const auditor1Index = reordered.text.indexOf(
    "## Findings from auditor 1 (gbx)",
  )
  const auditor2Index = reordered.text.indexOf(
    "## Findings from auditor 2 (otx)",
  )
  assert.ok(sharedIndex !== -1 && sharedIndex < auditor1Index)
  assert.ok(auditor1Index < auditor2Index)

  const sharedBody = reordered.text.slice(sharedIndex, auditor1Index)
  const auditor1Body = reordered.text.slice(auditor1Index, auditor2Index)
  const auditor2Body = reordered.text.slice(auditor2Index)
  assert.ok(sharedBody.includes("### 1. [B] Accept — Shared fault from 1\n"))
  assert.match(sharedBody, /Joined findings:/)
  assert.match(sharedBody, /Chosen source: auditor 1 \(gbx\) finding 1/)
  assert.match(sharedBody, /Grouping reason: Both name roster\.ts:10/)
  assert.ok(auditor1Body.includes("### 2. [A] Accept — Solo auditor 1 fault\n"))
  assert.match(auditor1Body, /Source finding: 2/)
  assert.doesNotMatch(auditor1Body, /Joined findings:|Chosen source:/)
  assert.ok(auditor2Body.includes("### 3. [A] Accept — Solo auditor 2 fault\n"))
  assert.match(auditor2Body, /Source finding: 1/)
  assert.doesNotMatch(auditor2Body, /Joined findings:|Chosen source:/)

  const noSharedSameAuditorReports = [
    {
      auditor: 1,
      tag: "gbx",
      findings: [
        makeNoPlanFinding(1, "First form of solo fault", "B"),
        makeNoPlanFinding(2, "Second form of solo fault", "B"),
      ],
    },
    {
      auditor: 2,
      tag: "otx",
      findings: [makeNoPlanFinding(1, "Auditor 2 solo fault", "A")],
    },
  ]

  const noShared = fileAuditMergeReport(source, noSharedSameAuditorReports, {
    entries: [
      {
        sources: [{ auditor: 2, finding: 1 }],
        chosen: { auditor: 2, finding: 1 },
        tier: "A",
        reason: null,
      },
      {
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 1, finding: 2 },
        ],
        chosen: { auditor: 1, finding: 1 },
        tier: "B",
        reason: "Both name roster.ts:20; read roster.ts:18-24.",
      },
    ],
  })

  assert.match(
    noShared.text,
    /## Shared findings\n\nNo shared findings\.\n\n## Findings from auditor 1 \(gbx\)/,
  )
  const sameAuditorBody =
    noShared.text
      .split("## Findings from auditor 1 (gbx)\n\n")[1]
      ?.split("\n\n## Findings from auditor 2 (otx)")[0] ?? ""
  assert.ok(
    sameAuditorBody.startsWith(
      "### 1. [B] Accept — First form of solo fault\n",
    ),
  )
  assert.match(
    sameAuditorBody,
    /Joined findings: auditor 1 \(gbx\) finding 1 \(needs plan: no\), auditor 1 \(gbx\) finding 2 \(needs plan: no\)/,
  )
  assert.match(sameAuditorBody, /Chosen source: auditor 1 \(gbx\) finding 1/)
  assert.match(sameAuditorBody, /Grouping reason: Both name roster\.ts:20/)
  assert.doesNotMatch(sameAuditorBody, /Source finding:/)
  const otherAuditorBody =
    noShared.text.split("## Findings from auditor 2 (otx)\n\n")[1] ?? ""
  assert.ok(
    otherAuditorBody.startsWith("### 2. [A] Accept — Auditor 2 solo fault\n"),
  )
  assert.match(otherAuditorBody, /Source finding: 1/)
  assert.doesNotMatch(otherAuditorBody, /Joined findings:|Chosen source:/)
})

test("a failed merge is grouped as failed with null effectiveFindings, continues as multi-auditor and reruns merge", async (t) => {
  const f = await multiFileFixture(t)
  const fixSha = "c".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): fix shared fault`
  const finding1: ReportFinding = {
    number: 1,
    title: "Shared fault from auditor 1",
    tier: "B",
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }
  const finding2: ReportFinding = {
    number: 1,
    title: "Shared fault from auditor 2",
    tier: "B",
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }

  // Run 1: both reports finish audit and vet, then merge fails.
  const run1 = await f.runOnce({
    audits: {
      1: { findings: [finding1] },
      2: { findings: [finding2] },
    },
    failMerge: "Merge output failed validation",
  })
  assert.equal(run1.outcome.status, "stopped")
  assert.equal(
    await latestStoppedFileRoundKind({ ...f.context, ...fileTarget }),
    "multi",
  )

  const afterFailure = await readFileAuditRoundData(
    f.context.evidenceRoot,
    source,
  )
  assert.equal(afterFailure.length, 1)
  const failedRound = afterFailure[0]
  assert.ok(failedRound !== undefined)
  assert.equal(failedRound.status, "failed")
  assert.equal(failedRound.lanes.length, 2)
  assert.equal(failedRound.merge.kind, "failed")
  if (failedRound.merge.kind !== "failed") return
  assert.equal(failedRound.merge.entry.reports.merge, false)
  assert.equal(failedRound.effectiveFindings, null)
  assert.equal(hasStoppedFileAudit(afterFailure), true)

  // Run 2: rerun preserves finished reports and reruns merge instead of reusing the failed merge entry.
  const run2 = await f.runOnce({
    mergeEntries: [
      {
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        tier: "B",
        reason: "Same fault in roster.ts.",
      },
    ],
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Shared fault from auditor 1: Fix it.`,
      },
    ],
  })
  assert.equal(run2.outcome.status, "finished")
  assert.deepEqual(
    run2.calls.map((call) => call.phase),
    ["merge", "fix"],
  )
  const afterRecovery = await readFileAuditRoundData(
    f.context.evidenceRoot,
    source,
  )
  assert.equal(afterRecovery.length, 1)
  const finishedRound = afterRecovery[0]
  assert.ok(finishedRound !== undefined)
  assert.equal(finishedRound.status, "finished")
  assert.equal(finishedRound.merge.kind, "finished")
  assert.equal(finishedRound.effectiveFindings?.length, 1)
  assert.equal(finishedRound.effectiveFindings?.[0]?.outcome, "kept")
  assert.equal(hasStoppedFileAudit(afterRecovery), false)
})

test("lookupSeedForTry skips a newer failed-merge round and extracts the seed brief from the finished round", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-round-seed-failed-merge-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const evidenceRoot = join(root, "plan-evidence")
  const folder = fileAuditFolder(evidenceRoot, source)
  await mkdir(folder, { recursive: true })
  const emptyCounts = { A: 0, B: 0, C: 0, D: 0 }
  const roundSettings = {
    vetters: [
      { assistant: "claude" as const, model: "claude-opus-5", effort: "high" },
    ],
    fix: { assistant: "codex" as const, model: "gpt-5.6-sol", effort: "high" },
  }
  const claudeAuditor = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "high",
    chosenBy: "settings" as const,
  }
  const geminiAuditor = {
    assistant: "gemini" as const,
    model: "gemini-4-neon",
    effort: "high",
    chosenBy: "settings" as const,
  }

  await writeFile(
    join(folder, `${fileLabel}-01-2-audit-1.abh.md`),
    [
      "# File audit",
      "",
      "### 1. B: Split roster owner",
      "",
      "[area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary]",
      "",
      "Needs a plan: yes — two owners share roster state.",
      "",
      "Evidence from finished round 1.",
    ].join("\n"),
  )
  await writeFileAuditRecord(evidenceRoot, source, {
    result: "findings",
    head: baseHead,
    lines: 100,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "roster-owner",
        scope: "Roster ownership.",
        files: [source],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 1,
        keptFix: emptyCounts,
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: emptyCounts,
        milliseconds: 60_000,
      },
    ],
  })
  const dataPath = join(folder, `${fileLabel}-rounds.json`)
  writeRoundEntries(dataPath, [
    {
      target: fileLabel,
      round: 1,
      tag: "abh",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      settings: roundSettings,
      auditor: claudeAuditor,
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [
        {
          ...makeSeedFinding(1, "roster-owner", "Split roster owner"),
          outcome: "seed",
        },
      ],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 1,
    },
    {
      target: fileLabel,
      round: 1,
      tag: "gbh",
      started: "2026-12-09T10:00:00.000Z",
      status: "finished",
      settings: roundSettings,
      auditor: geminiAuditor,
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 2,
    },
  ])
  writeRoundEntries(dataPath, [
    {
      target: fileLabel,
      round: 2,
      tag: "abh",
      started: "2026-12-09T11:00:00.000Z",
      status: "finished",
      settings: roundSettings,
      auditor: claudeAuditor,
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [makeNoPlanFinding(1, "Unmerged fault")],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 1,
    },
    {
      target: fileLabel,
      round: 2,
      tag: "gbh",
      started: "2026-12-09T11:00:00.000Z",
      status: "finished",
      settings: roundSettings,
      auditor: geminiAuditor,
      phases: [],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [],
      findings: [makeNoPlanFinding(1, "Unmerged fault 2")],
      judge: null,
      source,
      judgedRepos: ["repo-edu"],
      auditorIndex: 2,
    },
    {
      entryKind: "merge",
      target: fileLabel,
      round: 2,
      tag: "abx",
      started: "2026-12-09T11:00:00.000Z",
      status: "finished",
      source,
      judgedRepos: ["repo-edu"],
      settings: {
        merger: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
        },
        fix: roundSettings.fix,
      },
      merger: { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      phases: [],
      reports: { merge: false },
      groups: [],
      findings: [],
      commits: [],
      judge: null,
    },
  ])

  const lookedUp = await lookupSeedForTry(evidenceRoot, "roster-owner")
  assert.match(lookedUp.brief, /Evidence from finished round 1\./)
})

test("continued multi-auditor file round refuses to replace saved commits when audit, merge or vet report is missing, while rerunning when no fix landed", async (t) => {
  const sharedFinding: ReportFinding = {
    number: 1,
    title: "Missing guard",
    tier: "B",
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }
  const mergeEntries = [
    {
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 1, finding: 1 },
      tier: "B" as const,
      reason: "Same cause at roster.ts:10.",
    },
  ]
  const fixSha = "d".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): guard roster`
  const fixCommit = {
    repository: "repo-edu" as const,
    sha: fixSha,
    subject: fixSubject,
    message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Missing guard: Add guard.`,
  }

  // Case 1: missing merge report after a fix commit landed refuses without overwriting saved round data.
  const f1 = await multiFileFixture(t)
  const run1 = await f1.runOnce({
    audits: {
      1: { findings: [sharedFinding] },
      2: { findings: [sharedFinding] },
    },
    mergeEntries,
    fixCommits: [fixCommit],
    failFix: "Fix stopped after committing",
  })
  assert.equal(run1.outcome.status, "stopped")
  const folder1 = fileAuditFolder(f1.context.evidenceRoot, source)
  await unlink(join(folder1, `${fileLabel}-01-5-merge.abx.md`))
  await assert.rejects(
    () => f1.runOnce({}),
    /saved merge report .*5-merge\.abx\.md is missing.*1 landed fix commit/,
  )
  const preserved1 = await readFileAuditRoundData(
    f1.context.evidenceRoot,
    source,
  )
  assert.equal(preserved1.length, 1)
  assert.equal(preserved1[0]?.merge.kind, "finished")
  assert.deepEqual(preserved1[0]?.landedCommits, [
    { repository: "repo-edu", sha: fixSha },
  ])

  // Case 2: missing vet report after a fix commit landed refuses without rerunning vet or merge.
  const f2 = await multiFileFixture(t)
  const run2 = await f2.runOnce({
    audits: {
      1: { findings: [sharedFinding] },
      2: { findings: [sharedFinding] },
    },
    mergeEntries,
    fixCommits: [fixCommit],
    failFix: "Fix stopped after committing",
  })
  assert.equal(run2.outcome.status, "stopped")
  const folder2 = fileAuditFolder(f2.context.evidenceRoot, source)
  await unlink(join(folder2, `${fileLabel}-01-3-vet-2.abh.md`))
  await assert.rejects(
    () => f2.runOnce({}),
    /saved vet report .*3-vet-2\.abh\.md is missing.*1 landed fix commit/,
  )
  const preserved2 = await readFileAuditRoundData(
    f2.context.evidenceRoot,
    source,
  )
  assert.equal(preserved2.length, 1)
  assert.equal(preserved2[0]?.merge.kind, "finished")
  assert.deepEqual(preserved2[0]?.landedCommits, [
    { repository: "repo-edu", sha: fixSha },
  ])

  // Case 3: missing merge report with no landed commits still reruns merge and finishes cleanly.
  const f3 = await multiFileFixture(t)
  const run3Start = await f3.runOnce({
    audits: {
      1: { findings: [sharedFinding] },
      2: { findings: [sharedFinding] },
    },
    mergeEntries,
    failFix: "Fix stopped before committing",
  })
  assert.equal(run3Start.outcome.status, "stopped")
  const folder3 = fileAuditFolder(f3.context.evidenceRoot, source)
  await unlink(join(folder3, `${fileLabel}-01-5-merge.abx.md`))
  const run3Finish = await f3.runOnce({
    mergeEntries,
    fixCommits: [fixCommit],
  })
  assert.equal(run3Finish.outcome.status, "finished")
  assert.deepEqual(
    run3Finish.calls.map((call) => call.phase),
    ["merge", "fix"],
  )

  // Case 4: missing audit report after a fix commit landed still routes as multi and refuses.
  const f4 = await multiFileFixture(t)
  const run4 = await f4.runOnce({
    audits: {
      1: { findings: [sharedFinding] },
      2: { findings: [sharedFinding] },
    },
    mergeEntries,
    fixCommits: [fixCommit],
    failFix: "Fix stopped after committing",
  })
  assert.equal(run4.outcome.status, "stopped")
  const folder4 = fileAuditFolder(f4.context.evidenceRoot, source)
  await unlink(join(folder4, `${fileLabel}-01-2-audit-2.gbh.md`))
  assert.equal(
    await latestStoppedFileRoundKind({ ...f4.context, ...fileTarget }),
    "multi",
  )
  await assert.rejects(
    () => f4.runOnce({}),
    /saved audit report .*2-audit-2\.gbh\.md is missing.*1 landed fix commit/,
  )
  const preserved4 = await readFileAuditRoundData(
    f4.context.evidenceRoot,
    source,
  )
  assert.equal(preserved4.length, 1)
  assert.equal(preserved4[0]?.merge.kind, "finished")
  assert.deepEqual(preserved4[0]?.landedCommits, [
    { repository: "repo-edu", sha: fixSha },
  ])
})

test("partial-audit stop on a file target opens a fresh round with current settings while keeping stopped-file priority", async (t) => {
  const f = await multiFileFixture(t)
  const brokenSettings = multiAuditorSettings()
  brokenSettings.fileAudit = {
    ...brokenSettings.fileAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "gemini", model: "gemini-unavailable", effort: "high" },
    ],
  }

  // Run 1: slot 1 finishes audit cleanly; slot 2 fails audit on an unavailable model.
  const run1 = await f.runOnce({
    settings: brokenSettings,
    audits: {
      1: { findings: [] },
      2: {
        status: "failed",
        reason: "Model gemini-unavailable is unavailable",
      },
    },
  })
  assert.equal(run1.outcome.status, "stopped")
  assert.equal(
    await latestStoppedFileRoundKind({ ...f.context, ...fileTarget }),
    "none",
  )
  assert.equal(
    hasStoppedFileAudit(
      await readFileAuditRoundData(f.context.evidenceRoot, source),
    ),
    true,
  )

  // Developer fixes slot 2's model and replaces slot 1 in settings:
  // rerun opens a fresh round 2 with all current auditors rather than continuing round 1.
  const updatedSettings = multiAuditorSettings()
  updatedSettings.fileAudit = {
    ...updatedSettings.fileAudit,
    auditors: [
      { assistant: "codex", model: "gpt-5.6-sol", effort: "xhigh" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
  }
  const prepared = await prepareParallelRound(
    {
      ...f.context,
      ...fileTarget,
      fixer: updatedSettings.coders[0],
      fixerSource: "audit-round coders",
      auditors: updatedSettings.fileAudit.auditors,
      knownSeeds: [],
    },
    () => Date.parse("2026-12-09T11:05:00.000Z"),
    releases,
    updatedSettings,
    `pnpm audit-round file-audit run ${source}`,
  )
  assert.ok(prepared !== null)
  assert.equal(prepared.run.continuedSummary, null)
  assert.equal(prepared.openingLine, null)
  assert.equal(prepared.run.multiFileData?.round, 2)
  assert.deepEqual(
    prepared.run.slots.map((slot) => [
      slot.auditorIndex,
      slot.audit.assistant,
      slot.stored,
    ]),
    [
      [1, "codex", undefined],
      [2, "gemini", undefined],
    ],
  )

  const run2 = await f.runOnce({
    settings: updatedSettings,
    audits: {
      1: { findings: [] },
      2: { findings: [] },
    },
  })
  assert.equal(run2.outcome.status, "finished")
  assert.deepEqual(
    run2.calls.map((call) => [
      call.phase,
      "reportIndex" in call ? call.reportIndex : undefined,
      call.assistant,
      call.model.model.value,
    ]),
    [
      ["audit", 1, "codex", "gpt-5.6-sol"],
      ["audit", 2, "gemini", "gemini-4-neon"],
    ],
  )

  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 2)
  assert.equal(rounds[0]?.status, "failed")
  assert.equal(rounds[1]?.status, "finished")
  assert.equal(rounds[1]?.lanes[0]?.auditor.assistant, "codex")
  assert.equal(rounds[1]?.lanes[1]?.auditor.assistant, "gemini")
  assert.equal(rounds[1]?.lanes[1]?.auditor.model, "gemini-4-neon")
  const records = await readFileAuditRecords(f.context.evidenceRoot)
  assert.equal(records[source]?.result, "sound")
  assert.equal(records[source]?.auditors[0]?.assistant, "codex")
  assert.equal(records[source]?.auditors[1]?.model, "gemini-4-neon")
})

test("post-audit stop on a file target continues with saved lanes and stored auditors even after settings change", async (t) => {
  const f = await multiFileFixture(t)
  const sharedFinding: ReportFinding = {
    number: 1,
    title: "Shared guard fault",
    tier: "B",
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }
  const mergeEntries = [
    {
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 1, finding: 1 },
      tier: "B" as const,
      reason: "Same cause at roster.ts:10.",
    },
  ]

  // Run 1: both audits finish (claude, gemini); lane 2 fails during vet.
  const run1 = await f.runOnce({
    audits: {
      1: { findings: [sharedFinding] },
      2: { findings: [sharedFinding] },
    },
    failVet: { 2: "Transient vet outage" },
  })
  assert.equal(run1.outcome.status, "stopped")
  assert.equal(
    await latestStoppedFileRoundKind({ ...f.context, ...fileTarget }),
    "multi",
  )

  // Settings' auditor list changes completely (and grows to 3 auditors) before rerun.
  const changedSettings = multiAuditorSettings()
  changedSettings.fileAudit = {
    ...changedSettings.fileAudit,
    auditors: [
      { assistant: "codex", model: "gpt-5.6-sol", effort: "xhigh" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "xhigh" },
      { assistant: "claude", model: "opus", effort: "xhigh" },
    ],
  }
  const prepared = await prepareParallelRound(
    {
      ...f.context,
      ...fileTarget,
      fixer: changedSettings.coders[0],
      fixerSource: "audit-round coders",
      auditors: changedSettings.fileAudit.auditors,
      knownSeeds: [],
    },
    () => Date.parse("2026-12-09T11:05:00.000Z"),
    releases,
    changedSettings,
    `pnpm audit-round file-audit run ${source}`,
  )
  assert.ok(prepared !== null)
  assert.deepEqual(prepared.run.continuedSummary, {
    round: 1,
    status: "failed",
    reports: 2,
  })
  assert.equal(
    prepared.openingLine,
    "Continuing round 1, which ended failed, with 2 kept audit reports.",
  )
  assert.equal(prepared.run.slots.length, 2)
  assert.equal(prepared.run.slots[0]?.audit.assistant, "claude")
  assert.equal(prepared.run.slots[1]?.audit.assistant, "gemini")
  assert.ok(prepared.run.slots[0]?.stored !== undefined)
  assert.ok(prepared.run.slots[1]?.stored !== undefined)

  // Run 2 continues round 1 with the exact 2 saved lanes and stored auditors; no audit runs.
  const fixSha = "c".repeat(40)
  const fixSubject = `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): guard roster`
  const run2 = await f.runOnce({
    settings: changedSettings,
    mergeEntries,
    fixCommits: [
      {
        repository: "repo-edu",
        sha: fixSha,
        subject: fixSubject,
        message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Shared guard fault: Add guard.`,
      },
    ],
  })
  assert.equal(run2.outcome.status, "finished")
  assert.deepEqual(
    run2.calls.map((call) => [
      call.phase,
      "reportIndex" in call ? call.reportIndex : undefined,
    ]),
    [
      ["vet", 2],
      ["merge", undefined],
      ["fix", undefined],
    ],
  )
  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  assert.equal(rounds[0]?.lanes.length, 2)
  assert.equal(rounds[0]?.lanes[0]?.auditor.assistant, "claude")
  assert.equal(rounds[0]?.lanes[1]?.auditor.assistant, "gemini")
  const records = await readFileAuditRecords(f.context.evidenceRoot)
  assert.equal(records[source]?.auditors.length, 2)
  assert.equal(records[source]?.auditors[0]?.assistant, "claude")
  assert.equal(records[source]?.auditors[1]?.assistant, "gemini")
})

test("a contested tier change shows the proposal before the title without changing the merged tier", () => {
  const finding = makeNoPlanFinding(1, "A backwards clock adjustment", "B", [
    { vet: "abx", verdict: "revise", revisedTier: "C", answer: "contest" },
  ])
  const chosen = { auditor: 1, finding: 1 }
  const { text, merge } = fileAuditMergeReport(
    source,
    [{ auditor: 1, tag: "otx", findings: [finding] }],
    { entries: [{ sources: [chosen], chosen, tier: "B", reason: null }] },
  )

  assert.ok(
    text.includes(
      "### 1. [B] Revise to [C] (needs ruling) — A backwards clock adjustment\n",
    ),
  )
  assert.equal(merge.findings[0]?.tier, "B")
})

test("fileAuditMergeReport renders heading statuses and review summaries for dropped, revised, contested and ruler-settled entries", () => {
  const implFinding = (
    number: number,
    title: string,
    tier: RoundFinding["tier"],
    reviews: RoundFinding["reviews"],
    ruling?: RoundFinding["ruling"],
  ): RoundFinding =>
    roundFindingSchema.parse({
      number,
      title,
      tier,
      reach: "developer",
      rarity: "ordinary",
      complexity: "none",
      growthPattern: "none",
      location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
      reviews,
      ...(ruling === undefined ? {} : { ruling }),
      outcome: null,
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    })

  const reports = [
    {
      auditor: 1,
      tag: "abx",
      findings: [
        implFinding(1, "Shared wording fix", "D", [
          { vet: "otx", verdict: "revise", answer: "agree" },
          { vet: "gbx", verdict: "revise", answer: "agree" },
        ]),
        implFinding(2, "Keep-and-drop fault", "B", [
          { vet: "otx", verdict: "accept", answer: null },
          { vet: "gbx", verdict: "accept", answer: null },
        ]),
        implFinding(3, "Contested and referred fault", "B", [
          { vet: "otx", verdict: "drop", answer: "contest" },
          { vet: "gbx", verdict: "accept", answer: null },
        ]),
      ],
    },
    {
      auditor: 2,
      tag: "otx",
      findings: [
        implFinding(1, "Shared wording fix", "D", [
          { vet: "abx", verdict: "accept", answer: null },
          { vet: "gbx", verdict: "accept", answer: null },
        ]),
        implFinding(2, "Keep-and-drop fault", "B", [
          { vet: "abx", verdict: "drop", answer: "agree" },
          { vet: "gbx", verdict: "drop", answer: "agree" },
        ]),
        implFinding(3, "Contested and referred fault", "B", [
          {
            vet: "abx",
            verdict: "needs-user-ruling",
            answer: "for-user-ruling",
          },
          {
            vet: "gbx",
            verdict: "needs-user-ruling",
            answer: "for-user-ruling",
          },
        ]),
        implFinding(4, "Dropped rare fault", "B", [
          { vet: "abx", verdict: "drop", answer: "agree" },
          { vet: "gbx", verdict: "drop", answer: "agree" },
        ]),
        implFinding(5, "Contested downgraded fault", "B", [
          { vet: "abx", verdict: "revise", revisedTier: "D", answer: "agree" },
          { vet: "gbx", verdict: "drop", answer: "contest" },
        ]),
        implFinding(
          6,
          "Ruler kept fault",
          "C",
          [
            { vet: "abx", verdict: "drop", answer: "contest" },
            { vet: "gbx", verdict: "accept", answer: null },
          ],
          { winner: "report", reason: "Fault stands.", namedBy: "ruler" },
        ),
        implFinding(
          7,
          "Ruler dropped fault",
          "C",
          [
            { vet: "abx", verdict: "drop", answer: "agree" },
            { vet: "gbx", verdict: "accept", answer: null },
          ],
          { winner: ["abx"], reason: "Not raised.", namedBy: "ruler" },
        ),
        implFinding(
          8,
          "Ruler open choice fault",
          "C",
          [
            {
              vet: "abx",
              verdict: "revise",
              revisedTier: "D",
              answer: "contest",
            },
            { vet: "gbx", verdict: "accept", answer: null },
          ],
          {
            winner: "neither",
            reason: "Pick wording.",
            namedBy: "ruler",
            withChoice: true,
          },
        ),
      ],
    },
  ]

  const merged = fileAuditMergeReport(
    "example.md 1-2",
    reports,
    {
      entries: [
        {
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          tier: "D",
          reason: "Both read rounds.md:23.",
        },
        {
          sources: [
            { auditor: 1, finding: 2 },
            { auditor: 2, finding: 2 },
          ],
          chosen: { auditor: 1, finding: 2 },
          tier: "B",
          reason: "Both read file-audit-round.ts:430.",
        },
        {
          sources: [
            { auditor: 1, finding: 3 },
            { auditor: 2, finding: 3 },
          ],
          chosen: { auditor: 1, finding: 3 },
          tier: "B",
          reason: "Both read round-review.md:120.",
        },
        {
          sources: [{ auditor: 2, finding: 4 }],
          chosen: { auditor: 2, finding: 4 },
          tier: "B",
          reason: null,
        },
        {
          sources: [{ auditor: 2, finding: 5 }],
          chosen: { auditor: 2, finding: 5 },
          tier: "D",
          reason: null,
        },
        {
          sources: [{ auditor: 2, finding: 6 }],
          chosen: { auditor: 2, finding: 6 },
          tier: "C",
          reason: null,
        },
        {
          sources: [{ auditor: 2, finding: 7 }],
          chosen: { auditor: 2, finding: 7 },
          tier: "C",
          reason: null,
        },
        {
          sources: [{ auditor: 2, finding: 8 }],
          chosen: { auditor: 2, finding: 8 },
          tier: "C",
          reason: null,
        },
      ],
    },
    false,
  )

  const summaries = merged.text
    .split("\n")
    .filter(
      (line) =>
        line.startsWith("### ") ||
        line.startsWith("Review: ") ||
        line.startsWith("- Auditor "),
    )
  assert.deepEqual(summaries, [
    "### 1. [D] Revise / Accept — Shared wording fix",
    "Review: kept",
    "- Auditor 1 (abx) finding 1 (D): kept; otx revise (agree), gbx revise (agree)",
    "- Auditor 2 (otx) finding 1 (D): kept; abx accept, gbx accept",
    "### 2. [B] Accept / Drop (needs ruling) — Keep-and-drop fault",
    "Review: needs user choice",
    "- Auditor 1 (abx) finding 2 (B): kept; otx accept, gbx accept",
    "- Auditor 2 (otx) finding 2 (B): dropped; abx drop (agree), gbx drop (agree)",
    "### 3. [B] Drop / Accept (needs ruling) — Contested and referred fault",
    "Review: needs user winner and choice",
    "- Auditor 1 (abx) finding 3 (B): open; otx drop (contest), gbx accept",
    "- Auditor 2 (otx) finding 3 (B): open; abx needs user's ruling (for user's ruling), gbx needs user's ruling (for user's ruling)",
    "### 4. [B] Drop — Dropped rare fault",
    "Review: dropped; abx drop (agree), gbx drop (agree)",
    "### 5. [D] Revise from [B] / Drop (needs ruling) — Contested downgraded fault",
    "Review: needs user winner; reported B; abx revise to D (agree), gbx drop (contest)",
    "### 6. [C] Accept — Ruler kept fault",
    "Review: kept; abx drop (contest), gbx accept; ruler winner: report",
    "### 7. [C] Drop — Ruler dropped fault",
    "Review: dropped; abx drop (agree), gbx accept; ruler winner: abx",
    "### 8. [C] Needs ruling — Ruler open choice fault",
    "Review: needs user choice; abx revise to D (contest), gbx accept; ruler winner: neither (open choice)",
  ])
})
