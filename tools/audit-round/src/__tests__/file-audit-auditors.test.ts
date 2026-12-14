import assert from "node:assert/strict"
import { test } from "node:test"
import {
  aggregateFileAuditAuditors,
  countFileAuditAuditors,
  countParallelRoundComparison,
  emptyPlanDisagreements,
  emptyTierCounts,
  estimatePairedMissed,
  estimateTwoAuditorMissed,
  type FileAuditAuditorCounts,
  formatFileAuditAuditorSection,
  formatPairedMissedLine,
  latestFileAuditRound,
} from "../file-audit-auditors.js"
import { fileAuditLabel } from "../file-target.js"
import type {
  FileAuditMergeRoundData,
  FileAuditRoundData,
  FileAuditRoundEntry,
} from "../round-data.js"
import {
  groupRoundEntries,
  type StoredFileAuditRound,
} from "../round-data-files.js"
import type { RoundFinding } from "../round-data-findings.js"

const source = "packages/domain/src/roster.ts"
const label = fileAuditLabel(source)

function phaseTiming(phase: "audit" | "vet" | "rebut" | "fix", ms: number) {
  return phase === "vet"
    ? {
        phase: "vet" as const,
        tag: "abh",
        assistant: "claude" as const,
        model: "claude-opus-5",
        effort: "high",
        milliseconds: ms,
        tokens: [],
        peakContext: null,
        compactions: 0,
      }
    : {
        phase,
        assistant: "claude" as const,
        model: "claude-opus-5",
        effort: "high",
        milliseconds: ms,
        tokens: [],
        peakContext: null,
        compactions: 0,
      }
}

function makeFinding(
  number: number | null,
  options: {
    readonly tier?: "A" | "B" | "C" | "D"
    readonly finalTier?: "A" | "B" | "C" | "D" | null
    readonly outcome?: RoundFinding["outcome"]
    readonly seedName?: string
  } = {},
): RoundFinding {
  const tier = options.tier ?? "B"
  const outcome = options.outcome ?? null
  const seed =
    options.seedName === undefined
      ? undefined
      : {
          name: options.seedName,
          scope: `scope for ${options.seedName}`,
          files: [source],
        }
  return {
    number,
    title: `Finding ${number ?? "unmatched"}`,
    tier,
    reach: "end-user",
    rarity: "ordinary",
    ...(seed === undefined ? { complexity: "low" as const } : { seed }),
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
    reviews: [],
    outcome,
    finalTier: options.finalTier ?? null,
    finalReach: null,
    finalRarity: null,
  }
}

function makeReportEntry(overrides: {
  readonly round?: number
  readonly auditorIndex?: number
  readonly assistant?: "claude" | "gemini" | "codex"
  readonly model?: string
  readonly effort?: string | null
  readonly auditMs?: number
  readonly findings?: readonly RoundFinding[]
}): FileAuditRoundData {
  const assistant = overrides.assistant ?? "claude"
  const model =
    overrides.model ??
    (assistant === "gemini" ? "gemini-4-neon" : "claude-opus-5")
  const effort = overrides.effort === undefined ? "xhigh" : overrides.effort
  return {
    target: label,
    round: overrides.round ?? 1,
    tag: assistant === "gemini" ? "gbx" : "abx",
    started: "2026-12-09T10:00:00.000Z",
    status: "finished",
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      ],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant,
      model,
      effort,
      chosenBy: "settings",
    },
    phases: [
      {
        ...phaseTiming("audit", overrides.auditMs ?? 120_000),
        assistant,
        model,
        effort,
      },
      phaseTiming("vet", 60_000),
    ],
    commits: [],
    findings: [...(overrides.findings ?? [])],
    judge: null,
    source,
    judgedRepos: ["repo-edu"],
    ...(overrides.auditorIndex === undefined
      ? {}
      : { auditorIndex: overrides.auditorIndex }),
  }
}

function makeMergeEntry(overrides: {
  readonly round?: number
  readonly groups: FileAuditMergeRoundData["groups"]
  readonly findings: readonly RoundFinding[]
}): FileAuditMergeRoundData {
  return {
    entryKind: "merge",
    target: label,
    round: overrides.round ?? 1,
    tag: "abx",
    started: "2026-12-09T10:00:00.000Z",
    status: "finished",
    source,
    judgedRepos: ["repo-edu"],
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    merger: { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
    phases: [],
    reports: { merge: true },
    groups: overrides.groups,
    findings: [...overrides.findings],
    commits: [],
    judge: null,
  }
}

function groupedRound(
  ...entries: readonly FileAuditRoundEntry[]
): StoredFileAuditRound {
  const rounds = groupRoundEntries("file", entries)
  assert.equal(rounds.length, 1)
  return rounds[0] as StoredFileAuditRound
}

test("countFileAuditAuditors counts single-auditor rounds without comparison and excludes unmatched fix bullets", () => {
  const entry = makeReportEntry({
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    auditMs: 300_000,
    findings: [
      makeFinding(1, { tier: "A", outcome: "kept" }),
      makeFinding(2, {
        tier: "B",
        finalTier: "C",
        outcome: "seed",
        seedName: "roster-owner",
      }),
      makeFinding(3, { tier: "B", outcome: "dropped" }),
      makeFinding(null, { tier: "C", outcome: "unmatched" }),
    ],
  })

  const counts = countFileAuditAuditors(groupedRound(entry))
  assert.deepEqual(counts, [
    {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      reported: 3,
      keptFix: { A: 1, B: 0, C: 0, D: 0 },
      keptSeed: { A: 0, B: 0, C: 1, D: 0 },
      dropped: { A: 0, B: 1, C: 0, D: 0 },
      milliseconds: 300_000,
    },
  ])
  assert.equal(counts[0]?.comparison, undefined)
})

test("countFileAuditAuditors counts multi-auditor rounds with all empty reports and with one non-empty report", () => {
  // All empty (sound) with two auditors: both record zero comparison counts and their audit durations.
  const allEmpty = countFileAuditAuditors(
    groupedRound(
      makeReportEntry({
        auditorIndex: 1,
        assistant: "claude",
        auditMs: 180_000,
        findings: [],
      }),
      makeReportEntry({
        auditorIndex: 2,
        assistant: "gemini",
        auditMs: 120_000,
        findings: [],
      }),
    ),
  )
  assert.deepEqual(allEmpty, [
    {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      reported: 0,
      keptFix: emptyTierCounts(),
      keptSeed: emptyTierCounts(),
      dropped: emptyTierCounts(),
      comparison: {
        alone: 0,
        shared: 0,
        missed: 0,
        planDisagreements: emptyPlanDisagreements(),
      },
      milliseconds: 180_000,
    },
    {
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      reported: 0,
      keptFix: emptyTierCounts(),
      keptSeed: emptyTierCounts(),
      dropped: emptyTierCounts(),
      comparison: {
        alone: 0,
        shared: 0,
        missed: 0,
        planDisagreements: emptyPlanDisagreements(),
      },
      milliseconds: 120_000,
    },
  ])

  // One non-empty report (1 kept fix, 1 kept seed, 1 dropped, 1 unmatched):
  // sole gets alone = 2; the empty auditor gets missed = 2 (dropped and unmatched do not count as missed).
  const oneNonEmpty = countFileAuditAuditors(
    groupedRound(
      makeReportEntry({
        auditorIndex: 1,
        assistant: "claude",
        auditMs: 240_000,
        findings: [],
      }),
      makeReportEntry({
        auditorIndex: 2,
        assistant: "gemini",
        auditMs: 150_000,
        findings: [
          makeFinding(1, { tier: "B", outcome: "kept" }),
          makeFinding(2, {
            tier: "A",
            outcome: "seed",
            seedName: "only-gemini-seed",
          }),
          makeFinding(3, { tier: "B", outcome: "dropped" }),
          makeFinding(null, { tier: "C", outcome: "unmatched" }),
        ],
      }),
    ),
  )
  assert.deepEqual(oneNonEmpty[0]?.comparison, {
    alone: 0,
    shared: 0,
    missed: 2,
    planDisagreements: emptyPlanDisagreements(),
  })
  assert.deepEqual(oneNonEmpty[1]?.comparison, {
    alone: 2,
    shared: 0,
    missed: 0,
    planDisagreements: emptyPlanDisagreements(),
  })
  assert.deepEqual(oneNonEmpty[1]?.keptFix, { A: 0, B: 1, C: 0, D: 0 })
  assert.deepEqual(oneNonEmpty[1]?.keptSeed, { A: 1, B: 0, C: 0, D: 0 })
  assert.deepEqual(oneNonEmpty[1]?.dropped, { A: 0, B: 1, C: 0, D: 0 })
})

test("countFileAuditAuditors counts merged faults, alone/shared/missed, dropped tiers and all four plan-disagreement outcomes", () => {
  // Auditor 1 (Claude):
  //   f1: plan -> merged #1 (shared with Gemini f1 no-plan), user takes seed => planTakenSeed
  //   f2: plan -> merged #2 (shared with Gemini f2 no-plan), user takes fix  => planTakenFix
  //   f3: no-plan (tier A) -> merged #3 (alone), kept as fix
  //   f4: no-plan (tier A) -> merged #4 (shared with Gemini f3 tier B), dropped => dropped A for Claude, B for Gemini
  // Auditor 2 (Gemini):
  //   f1: no-plan -> merged #1, user takes seed => noPlanTakenSeed
  //   f2: no-plan -> merged #2, user takes fix  => noPlanTakenFix
  //   f3: no-plan (tier B) -> merged #4, dropped
  //   f4: plan (tier B, revised to C) -> merged #5 (alone), kept as seed at tier C
  // Auditor 3 (Codex):
  //   empty report -> misses all 4 kept faults (#1, #2, #3, #5)
  const report1 = makeReportEntry({
    auditorIndex: 1,
    assistant: "claude",
    auditMs: 420_000,
    findings: [
      makeFinding(1, { tier: "B", seedName: "seed-one" }),
      makeFinding(2, { tier: "B", seedName: "seed-two" }),
      makeFinding(3, { tier: "A" }),
      makeFinding(4, { tier: "A" }),
    ],
  })
  const report2 = makeReportEntry({
    auditorIndex: 2,
    assistant: "gemini",
    auditMs: 300_000,
    findings: [
      makeFinding(1, { tier: "B" }),
      makeFinding(2, { tier: "B" }),
      makeFinding(3, { tier: "B" }),
      makeFinding(4, { tier: "B", seedName: "gemini-only-seed" }),
    ],
  })
  const report3 = makeReportEntry({
    auditorIndex: 3,
    assistant: "codex",
    model: "gpt-5.6-sol",
    auditMs: 240_000,
    findings: [],
  })
  const merge = makeMergeEntry({
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 2, finding: 1 },
        reason: "Same cause at line 10.",
      },
      {
        number: 2,
        sources: [
          { auditor: 1, finding: 2 },
          { auditor: 2, finding: 2 },
        ],
        chosen: { auditor: 2, finding: 2 },
        reason: "Same cause at line 20.",
      },
      {
        number: 3,
        sources: [{ auditor: 1, finding: 3 }],
        chosen: { auditor: 1, finding: 3 },
      },
      {
        number: 4,
        sources: [
          { auditor: 1, finding: 4 },
          { auditor: 2, finding: 3 },
        ],
        chosen: { auditor: 1, finding: 4 },
        reason: "Same cause at line 40.",
      },
      {
        number: 5,
        sources: [{ auditor: 2, finding: 4 }],
        chosen: { auditor: 2, finding: 4 },
      },
    ],
    findings: [
      makeFinding(1, { tier: "B", outcome: "seed", seedName: "seed-one" }),
      makeFinding(2, { tier: "B", outcome: "kept" }),
      makeFinding(3, { tier: "A", outcome: "kept" }),
      makeFinding(4, { tier: "A", outcome: "dropped" }),
      makeFinding(5, {
        tier: "B",
        finalTier: "C",
        outcome: "seed",
        seedName: "gemini-only-seed",
      }),
      makeFinding(null, { tier: "D", outcome: "unmatched" }),
    ],
  })

  // Also check latestFileAuditRound ignores earlier rounds when choosing the latest round.
  const olderRound = makeReportEntry({ round: 1, findings: [] })
  const latest = latestFileAuditRound(
    groupRoundEntries("file", [
      olderRound,
      { ...report1, round: 2 },
      { ...report2, round: 2 },
      { ...report3, round: 2 },
      { ...merge, round: 2 },
    ]),
  )
  assert.ok(latest !== undefined)
  assert.equal(latest.round, 2)
  assert.equal(latest.lanes.length, 3)
  assert.equal(latest.merge.kind, "finished")

  const counts = countFileAuditAuditors(latest)
  assert.deepEqual(counts, [
    {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      reported: 4,
      keptFix: { A: 1, B: 1, C: 0, D: 0 },
      keptSeed: { A: 0, B: 1, C: 0, D: 0 },
      dropped: { A: 1, B: 0, C: 0, D: 0 },
      comparison: {
        alone: 1,
        shared: 2,
        missed: 1,
        planDisagreements: {
          planTakenSeed: 1,
          planTakenFix: 1,
          noPlanTakenFix: 0,
          noPlanTakenSeed: 0,
        },
      },
      milliseconds: 420_000,
    },
    {
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      reported: 4,
      keptFix: { A: 0, B: 1, C: 0, D: 0 },
      keptSeed: { A: 0, B: 1, C: 1, D: 0 },
      dropped: { A: 0, B: 1, C: 0, D: 0 },
      comparison: {
        alone: 1,
        shared: 2,
        missed: 1,
        planDisagreements: {
          planTakenSeed: 0,
          planTakenFix: 0,
          noPlanTakenFix: 1,
          noPlanTakenSeed: 1,
        },
      },
      milliseconds: 300_000,
    },
    {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "xhigh",
      reported: 0,
      keptFix: emptyTierCounts(),
      keptSeed: emptyTierCounts(),
      dropped: emptyTierCounts(),
      comparison: {
        alone: 0,
        shared: 0,
        missed: 4,
        planDisagreements: emptyPlanDisagreements(),
      },
      milliseconds: 240_000,
    },
  ])
})

test("aggregateFileAuditAuditors, estimateTwoAuditorMissed and formatFileAuditAuditorSection render single, mixed and paired totals", () => {
  const claudeSolo: FileAuditAuditorCounts = {
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    reported: 1,
    keptFix: { A: 1, B: 0, C: 0, D: 0 },
    keptSeed: emptyTierCounts(),
    dropped: emptyTierCounts(),
    milliseconds: 360_000,
  }

  // Single-auditor record only: comparison columns render `—` and no estimate is printed.
  const soloSection = formatFileAuditAuditorSection({
    "packages/domain/src/solo.ts": { auditors: [claudeSolo] },
  }).join("\n")
  assert.ok(soloSection.includes("## Per auditor"), soloSection)
  assert.ok(
    soloSection.includes(
      "| Auditor | Audits | Compared | Reported | Fixed (A/B/C/D) | Seeds (A/B/C/D) | Dropped (A/B/C/D) | Alone | Shared | Missed | Plan diff (P->S/P->F/N->F/N->S) | Minutes (total / avg) |",
    ),
    soloSection,
  )
  assert.ok(
    soloSection.includes(
      "| claude claude-opus-5 xhigh | 1 | 0 | 1 | 1/0/0/0 | 0/0/0/0 | 0/0/0/0 | — | — | — | — | 6.0 / 6.0 |",
    ),
    soloSection,
  )
  assert.ok(!soloSection.includes("Estimated faults missed by both"))

  // Two-auditor records with 0 shared faults: comparison columns show numbers, but estimate stays omitted.
  const zeroSharedRecords = {
    "packages/domain/src/disjoint.ts": {
      auditors: [
        {
          assistant: "claude" as const,
          model: "claude-opus-5",
          effort: "xhigh",
          reported: 1,
          keptFix: { A: 0, B: 1, C: 0, D: 0 },
          keptSeed: emptyTierCounts(),
          dropped: emptyTierCounts(),
          comparison: {
            alone: 1,
            shared: 0,
            missed: 1,
            planDisagreements: emptyPlanDisagreements(),
          },
          milliseconds: 120_000,
        },
        {
          assistant: "gemini" as const,
          model: "gemini-4-neon",
          effort: "xhigh",
          reported: 1,
          keptFix: emptyTierCounts(),
          keptSeed: { A: 0, B: 1, C: 0, D: 0 },
          dropped: emptyTierCounts(),
          comparison: {
            alone: 1,
            shared: 0,
            missed: 1,
            planDisagreements: emptyPlanDisagreements(),
          },
          milliseconds: 180_000,
        },
      ],
    },
  }
  assert.deepEqual(estimateTwoAuditorMissed(zeroSharedRecords), [])
  assert.ok(
    !formatFileAuditAuditorSection(zeroSharedRecords)
      .join("\n")
      .includes("Estimated faults missed by both"),
  )

  // Mix of 1 single-auditor record (10 kept fixes by Claude) + 2 paired records:
  // Paired totals: Claude kept 8 (2 alone, 6 shared), Gemini kept 9 (3 alone, 6 shared).
  // Capture-recapture uses only paired records: (8 * 9) / 6 = 12.0 total, 12.0 - 11 = 1.0 missed by both.
  const mixedRecords = {
    "packages/domain/src/solo.ts": {
      auditors: [
        {
          ...claudeSolo,
          reported: 10,
          keptFix: { A: 0, B: 10, C: 0, D: 0 },
          milliseconds: 600_000,
        },
      ],
    },
    "packages/domain/src/one.ts": {
      auditors: [
        {
          assistant: "claude" as const,
          model: "claude-opus-5",
          effort: "xhigh",
          reported: 6,
          keptFix: { A: 2, B: 3, C: 0, D: 0 },
          keptSeed: { A: 0, B: 1, C: 0, D: 0 },
          dropped: emptyTierCounts(),
          comparison: {
            alone: 2,
            shared: 4,
            missed: 1,
            planDisagreements: {
              planTakenSeed: 1,
              planTakenFix: 0,
              noPlanTakenFix: 0,
              noPlanTakenSeed: 0,
            },
          },
          milliseconds: 480_000,
        },
        {
          assistant: "gemini" as const,
          model: "gemini-4-neon",
          effort: "xhigh",
          reported: 7,
          keptFix: { A: 2, B: 2, C: 0, D: 0 },
          keptSeed: { A: 0, B: 1, C: 0, D: 0 },
          dropped: { A: 0, B: 2, C: 0, D: 0 },
          comparison: {
            alone: 1,
            shared: 4,
            missed: 2,
            planDisagreements: {
              planTakenSeed: 0,
              planTakenFix: 0,
              noPlanTakenFix: 0,
              noPlanTakenSeed: 1,
            },
          },
          milliseconds: 300_000,
        },
      ],
    },
    "packages/domain/src/two.ts": {
      auditors: [
        {
          assistant: "claude" as const,
          model: "claude-opus-5",
          effort: "xhigh",
          reported: 2,
          keptFix: { A: 0, B: 2, C: 0, D: 0 },
          keptSeed: emptyTierCounts(),
          dropped: emptyTierCounts(),
          comparison: {
            alone: 0,
            shared: 2,
            missed: 2,
            planDisagreements: emptyPlanDisagreements(),
          },
          milliseconds: 420_000,
        },
        {
          assistant: "gemini" as const,
          model: "gemini-4-neon",
          effort: "xhigh",
          reported: 4,
          keptFix: { A: 0, B: 2, C: 0, D: 0 },
          keptSeed: { A: 1, B: 1, C: 0, D: 0 },
          dropped: emptyTierCounts(),
          comparison: {
            alone: 2,
            shared: 2,
            missed: 0,
            planDisagreements: emptyPlanDisagreements(),
          },
          milliseconds: 420_000,
        },
      ],
    },
  }

  const aggregated = aggregateFileAuditAuditors(mixedRecords)
  assert.equal(aggregated.length, 2)
  assert.equal(aggregated[0]?.auditor, "claude claude-opus-5 xhigh")
  assert.equal(aggregated[0]?.audits, 3)
  assert.equal(aggregated[0]?.comparedAudits, 2)
  assert.equal(aggregated[0]?.reported, 18)
  assert.equal(aggregated[0]?.alone, 2)
  assert.equal(aggregated[0]?.shared, 6)
  assert.equal(aggregated[0]?.missed, 3)

  const estimates = estimateTwoAuditorMissed(mixedRecords)
  assert.deepEqual(estimates, [
    {
      first: "claude claude-opus-5 xhigh",
      second: "gemini gemini-4-neon xhigh",
      sharedUnits: 2,
      keptFirst: 8,
      keptSecond: 9,
      shared: 6,
      found: 11,
      estimatedTotal: 12,
      estimatedMissedByBoth: 1,
    },
  ])

  const rendered = formatFileAuditAuditorSection(mixedRecords).join("\n")
  assert.ok(
    rendered.includes(
      "| claude claude-opus-5 xhigh | 3 | 2 | 18 | 2/15/0/0 | 0/1/0/0 | 0/0/0/0 | 2 | 6 | 3 | 1/0/0/0 | 25.0 / 8.3 |",
    ),
    rendered,
  )
  assert.ok(
    rendered.includes(
      "| gemini gemini-4-neon xhigh | 2 | 2 | 11 | 2/4/0/0 | 1/2/0/0 | 0/2/0/0 | 3 | 6 | 2 | 0/0/0/1 | 12.0 / 6.0 |",
    ),
    rendered,
  )
  assert.ok(
    rendered.includes(
      "Estimated faults missed by both (claude claude-opus-5 xhigh and gemini gemini-4-neon xhigh, 2 shared files): 1.0 (12.0 estimated total vs 11 found: 8 by claude claude-opus-5 xhigh, 9 by gemini gemini-4-neon xhigh, 6 by both). Assumes independent misses; a floor if both models share misses.",
    ),
    rendered,
  )
})

test("countFileAuditAuditors throws on a round with a failed merge entry", () => {
  const failedMergeRound = groupedRound(
    makeReportEntry({
      auditorIndex: 1,
      assistant: "claude",
      findings: [makeFinding(1, { tier: "B" })],
    }),
    makeReportEntry({
      auditorIndex: 2,
      assistant: "gemini",
      findings: [makeFinding(1, { tier: "A" })],
    }),
    {
      ...makeMergeEntry({ groups: [], findings: [] }),
      reports: { merge: false },
    },
  )
  assert.equal(failedMergeRound.merge.kind, "failed")
  assert.equal(failedMergeRound.effectiveFindings, null)
  assert.throws(
    () => countFileAuditAuditors(failedMergeRound),
    /failed merge entry/,
  )
})

test("countParallelRoundComparison restricts paired catches and misses to included lanes and feeds estimatePairedMissed", () => {
  const merged = groupedRound(
    makeReportEntry({
      auditorIndex: 1,
      assistant: "claude",
      findings: [
        makeFinding(1, { tier: "B", outcome: "kept" }),
        makeFinding(2, { tier: "B", outcome: "kept" }),
      ],
    }),
    makeReportEntry({
      auditorIndex: 2,
      assistant: "gemini",
      findings: [
        makeFinding(1, { tier: "B", outcome: "kept" }),
        makeFinding(2, { tier: "B", outcome: "kept" }),
      ],
    }),
    makeReportEntry({
      auditorIndex: 3,
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "high",
      findings: [makeFinding(1, { tier: "B", outcome: "kept" })],
    }),
    makeMergeEntry({
      groups: [
        {
          number: 1,
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 1, finding: 1 },
          reason: "Shared between lanes 1 and 2.",
        },
        {
          number: 2,
          sources: [{ auditor: 1, finding: 2 }],
          chosen: { auditor: 1, finding: 2 },
        },
        {
          number: 3,
          sources: [{ auditor: 2, finding: 2 }],
          chosen: { auditor: 2, finding: 2 },
        },
        {
          number: 4,
          sources: [{ auditor: 3, finding: 1 }],
          chosen: { auditor: 3, finding: 1 },
        },
      ],
      findings: [
        makeFinding(1, { tier: "B", outcome: "kept" }),
        makeFinding(2, { tier: "B", outcome: "kept" }),
        makeFinding(3, { tier: "B", outcome: "kept" }),
        makeFinding(4, { tier: "B", outcome: "kept" }),
      ],
    }),
  )

  const restricted = countParallelRoundComparison(merged, {
    isKeptFault: (finding) => finding.outcome === "kept",
    includedAuditorIndices: new Set([1, 2]),
  })
  assert.deepEqual(restricted, [
    { auditorIndex: 1, alone: 1, shared: 1, missed: 1 },
    { auditorIndex: 2, alone: 1, shared: 1, missed: 1 },
  ])

  const estimates = estimatePairedMissed([
    [
      { auditor: "claude-opus-5 xhigh", alone: 1, shared: 1 },
      { auditor: "gemini-4-neon xhigh", alone: 1, shared: 1 },
    ],
  ])
  assert.equal(estimates.length, 1)
  assert.equal(
    formatPairedMissedLine(estimates[0], "round", "rounds"),
    "Estimated faults missed by both (claude-opus-5 xhigh and gemini-4-neon xhigh, 1 shared round): 1.0 (4.0 estimated total vs 3 found: 2 by claude-opus-5 xhigh, 2 by gemini-4-neon xhigh, 1 by both). Assumes independent misses; a floor if both models share misses.",
  )
})
