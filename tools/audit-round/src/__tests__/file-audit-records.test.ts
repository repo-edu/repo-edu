import assert from "node:assert/strict"
import { mkdtemp, open, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  buildFileAuditRecord,
  type FileAuditAuditorCounts,
  type FileAuditRecord,
  hasStoppedFileAudit,
  lookupKnownSeeds,
  readFileAuditRecords,
  readKnownSeeds,
  writeFileAuditRecord,
} from "../file-audit-records.js"
import { fileAuditLabel, fileAuditRecordsPath } from "../file-target.js"
import type {
  FileAuditMergeRoundData,
  FileAuditRoundData,
} from "../round-data.js"
import { groupRoundEntries } from "../round-data-files.js"

const sourceA = "packages/domain/src/alpha.ts"
const sourceB = "packages/domain/src/beta.ts"
const sourceC = "packages/domain/src/gamma.ts"
const head = "a".repeat(40)
const commit1 = "1".repeat(40)
const commit2 = "2".repeat(40)

function singleAuditor(
  overrides: Partial<FileAuditAuditorCounts> = {},
): FileAuditAuditorCounts {
  return {
    assistant: "claude",
    model: "claude-opus-5",
    effort: "xhigh",
    reported: 0,
    keptFix: { A: 0, B: 0, C: 0, D: 0 },
    keptSeed: { A: 0, B: 0, C: 0, D: 0 },
    dropped: { A: 0, B: 0, C: 0, D: 0 },
    milliseconds: 0,
    ...overrides,
  }
}

function sampleRound(
  source: string,
  round: number,
  overrides: Partial<FileAuditRoundData> = {},
): FileAuditRoundData {
  return {
    target: fileAuditLabel(source),
    round,
    tag: "abx",
    started: `2026-12-09T0${round}:00:00.000Z`,
    status: "finished",
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      ],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      chosenBy: "settings",
    },
    phases: [],
    commits: [],
    findings: [],
    judge: null,
    source,
    judgedRepos: ["repo-edu"],
    ...overrides,
  }
}

test("file-audit records read empty before first write, sort keys, replace atomically and validate invariants", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-round-file-records-"))
  t.after(() => rm(root, { recursive: true, force: true }))

  const recordsPath = fileAuditRecordsPath(root)
  assert.equal(recordsPath, join(root, "file-audits", "records.json"))
  assert.deepEqual(await readFileAuditRecords(root), {})

  const recordB: FileAuditRecord = {
    result: "sound",
    head,
    lines: 120,
    fixedFindings: 0,
    commits: [],
    seeds: [],
    auditors: [singleAuditor()],
  }
  await writeFileAuditRecord(root, sourceB, recordB)

  const before = await readFile(recordsPath, "utf8")
  const reader = await open(recordsPath)
  const recordA: FileAuditRecord = {
    result: "findings",
    head,
    lines: 240,
    fixedFindings: 1,
    commits: [commit1],
    seeds: [
      {
        name: "shared-state-split",
        scope: "who owns shared state between alpha and beta",
        files: [sourceA, sourceB],
        tier: "B",
        rarity: "rare",
        harm: "high",
      },
    ],
    auditors: [
      singleAuditor({
        reported: 2,
        keptFix: { A: 0, B: 1, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        milliseconds: 60_000,
      }),
    ],
  }
  try {
    await writeFileAuditRecord(root, sourceA, recordA)
    // Atomic rename preserves the earlier file behind an open handle.
    assert.equal(await reader.readFile("utf8"), before)
  } finally {
    await reader.close()
  }

  const raw = await readFile(recordsPath, "utf8")
  assert.deepEqual(Object.keys(JSON.parse(raw)), [sourceA, sourceB])
  assert.deepEqual(await readFileAuditRecords(root), {
    [sourceA]: recordA,
    [sourceB]: recordB,
  })

  // Replacing sourceB leaves sourceA untouched.
  const replacedB: FileAuditRecord = {
    result: "findings",
    head,
    lines: 125,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "beta-validation-owner",
        scope: "who validates beta inputs",
        files: [sourceB],
        tier: "A",
        rarity: "ordinary",
      },
    ],
    auditors: [
      singleAuditor({
        reported: 1,
        keptSeed: { A: 1, B: 0, C: 0, D: 0 },
      }),
    ],
  }
  await writeFileAuditRecord(root, sourceB, replacedB)
  assert.deepEqual(await readFileAuditRecords(root), {
    [sourceA]: recordA,
    [sourceB]: replacedB,
  })

  // Invalid records and seeds are rejected.
  const invalidCases: readonly unknown[] = [
    { ...recordB, fixedFindings: 1 },
    { ...recordB, commits: [commit1] },
    { ...recordB, seeds: replacedB.seeds },
    {
      result: "findings",
      head,
      lines: 10,
      fixedFindings: 0,
      commits: [],
      seeds: [],
      auditors: [singleAuditor()],
    },
    {
      result: "findings",
      head,
      lines: 10,
      fixedFindings: 0,
      commits: [commit1],
      seeds: replacedB.seeds,
      auditors: replacedB.auditors,
    },
    {
      ...replacedB,
      seeds: [{ ...replacedB.seeds[0], rarity: "rare" }],
    },
    {
      ...replacedB,
      seeds: [{ ...replacedB.seeds[0], rarity: "ordinary", harm: "low" }],
    },
    { ...recordB, head: "short" },
    { ...recordB, extra: true },
    { ...recordB, auditors: [] },
    // Single auditor cannot include comparison counts.
    {
      ...recordB,
      auditors: [
        singleAuditor({
          comparison: {
            alone: 0,
            shared: 0,
            missed: 0,
            planDisagreements: {
              planTakenSeed: 0,
              planTakenFix: 0,
              noPlanTakenFix: 0,
              noPlanTakenSeed: 0,
            },
          },
        }),
      ],
    },
    // Multi-auditor record requires comparison counts on every auditor.
    {
      ...recordB,
      auditors: [
        singleAuditor(),
        singleAuditor({ assistant: "gemini", model: "gemini-4-neon" }),
      ],
    },
    // Sound record cannot have kept fixes for an auditor.
    {
      ...recordB,
      auditors: [
        singleAuditor({
          reported: 1,
          keptFix: { A: 0, B: 1, C: 0, D: 0 },
        }),
      ],
    },
    // Auditor reported total must equal keptFix + keptSeed + dropped.
    {
      ...recordB,
      auditors: [singleAuditor({ reported: 1 })],
    },
    // Two auditors on one file must agree on shared/missed symmetry.
    {
      ...replacedB,
      auditors: [
        singleAuditor({
          reported: 1,
          keptSeed: { A: 1, B: 0, C: 0, D: 0 },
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
        }),
        singleAuditor({
          assistant: "gemini",
          model: "gemini-4-neon",
          comparison: {
            alone: 0,
            shared: 1,
            missed: 0,
            planDisagreements: {
              planTakenSeed: 0,
              planTakenFix: 0,
              noPlanTakenFix: 0,
              noPlanTakenSeed: 0,
            },
          },
        }),
      ],
    },
  ]
  for (const invalid of invalidCases) {
    await assert.rejects(
      writeFileAuditRecord(root, sourceC, invalid as FileAuditRecord),
    )
  }
})

test("hasStoppedFileAudit detects only when the newest round stopped early", () => {
  assert.equal(hasStoppedFileAudit([]), false)
  assert.equal(
    hasStoppedFileAudit(groupRoundEntries("file", [sampleRound(sourceA, 1)])),
    false,
  )
  assert.equal(
    hasStoppedFileAudit(
      groupRoundEntries("file", [
        sampleRound(sourceA, 1, { status: "failed" }),
        sampleRound(sourceA, 2, { status: "finished" }),
      ]),
    ),
    false,
  )
  for (const status of ["failed", "interrupted", "awaiting-ruling"] as const) {
    assert.equal(
      hasStoppedFileAudit(
        groupRoundEntries("file", [
          sampleRound(sourceA, 1, { status: "finished" }),
          sampleRound(sourceA, 2, { status }),
        ]),
      ),
      true,
      status,
    )
  }

  // Multi-lane round whose merge failed (`reports.merge === false`) still counts as stopped.
  const failedMerge: FileAuditMergeRoundData = {
    entryKind: "merge",
    target: fileAuditLabel(sourceA),
    round: 2,
    tag: "abx",
    started: "2026-12-09T02:00:00.000Z",
    status: "failed",
    source: sourceA,
    judgedRepos: ["repo-edu"],
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    merger: { assistant: "claude", model: "claude-opus-5", effort: "xhigh" },
    phases: [],
    reports: { merge: false },
    groups: [],
    findings: [],
    commits: [],
    judge: null,
  }
  const failedMergeRounds = groupRoundEntries("file", [
    sampleRound(sourceA, 1, { status: "finished" }),
    sampleRound(sourceA, 2, { status: "failed", auditorIndex: 1 }),
    sampleRound(sourceA, 2, { status: "failed", auditorIndex: 2 }),
    failedMerge,
  ])
  assert.equal(failedMergeRounds[1]?.merge.kind, "failed")
  assert.equal(hasStoppedFileAudit(failedMergeRounds), true)
})

test("buildFileAuditRecord builds a file record from one finished round's commits and findings", () => {
  // All-dropped findings yield sound.
  const allDropped = sampleRound(sourceA, 1, {
    findings: [
      {
        number: 1,
        title: "False alarm",
        tier: "B",
        reach: "end-user",
        rarity: "ordinary",
        complexity: "none",
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
        reviews: [{ vet: "abx", verdict: "drop", answer: "agree" }],
        outcome: "dropped",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
  })
  assert.deepEqual(
    buildFileAuditRecord({
      head,
      lines: 80,
      commits: allDropped.commits,
      findings: allDropped.findings,
      rounds: groupRoundEntries("file", [allDropped]),
    }),
    {
      result: "sound",
      head,
      lines: 80,
      fixedFindings: 0,
      commits: [],
      seeds: [],
      auditors: [
        singleAuditor({
          reported: 1,
          dropped: { A: 0, B: 1, C: 0, D: 0 },
        }),
      ],
    },
  )

  // Multiple fixed findings across commits plus a revised seed yield findings.
  const mixed = sampleRound(sourceA, 1, {
    commits: [
      { repository: "repo-edu", sha: commit1 },
      { repository: "repo-edu", sha: commit2 },
      { repository: "repo-edu", sha: commit1 },
    ],
    findings: [
      {
        number: 1,
        title: "First fix",
        tier: "B",
        reach: "end-user",
        rarity: "ordinary",
        complexity: "low",
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
        reviews: [{ vet: "abx", verdict: "accept", answer: null }],
        outcome: "kept",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
      {
        number: null,
        title: "Unmatched companion fix",
        tier: "C",
        reach: "developer",
        rarity: "ordinary",
        complexity: "none",
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
        reviews: [],
        outcome: "unmatched",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
      {
        number: 2,
        title: "Redesign seed",
        tier: "B",
        reach: "end-user",
        rarity: "rare",
        harm: "medium",
        seed: {
          name: "alpha-ownership",
          scope: "who owns alpha cache state",
          files: [sourceA, sourceB],
        },
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
        reviews: [
          { vet: "abx", verdict: "revise", revisedTier: "C", answer: "agree" },
        ],
        outcome: "seed",
        finalTier: "C",
        finalReach: null,
        finalRarity: null,
      },
    ],
  })

  assert.deepEqual(
    buildFileAuditRecord({
      head,
      lines: 95,
      commits: mixed.commits,
      findings: mixed.findings,
      rounds: groupRoundEntries("file", [mixed]),
    }),
    {
      result: "findings",
      head,
      lines: 95,
      fixedFindings: 2,
      commits: [commit1, commit2],
      seeds: [
        {
          name: "alpha-ownership",
          scope: "who owns alpha cache state",
          files: [sourceA, sourceB],
          tier: "C",
          rarity: "rare",
          harm: "medium",
        },
      ],
      auditors: [
        singleAuditor({
          reported: 2,
          keptFix: { A: 0, B: 1, C: 0, D: 0 },
          keptSeed: { A: 0, B: 0, C: 1, D: 0 },
        }),
      ],
    },
  )
})

test("lookupKnownSeeds matches other files' seeds by files field and excludes own prior record", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-round-seed-lookup-"))
  t.after(() => rm(root, { recursive: true, force: true }))

  await writeFileAuditRecord(root, sourceA, {
    result: "findings",
    head,
    lines: 100,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "shared-ab-seed",
        scope: "shared ownership across alpha and beta",
        files: [sourceA, sourceB],
        tier: "B",
        rarity: "ordinary",
      },
      {
        name: "alpha-only-seed",
        scope: "alpha internals only",
        files: [sourceA],
        tier: "A",
        rarity: "ordinary",
      },
    ],
    auditors: [
      singleAuditor({
        reported: 2,
        keptSeed: { A: 1, B: 1, C: 0, D: 0 },
      }),
    ],
  })
  await writeFileAuditRecord(root, sourceB, {
    result: "findings",
    head,
    lines: 120,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "beta-old-seed",
        scope: "stale seed from beta's previous record",
        files: [sourceB],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      singleAuditor({
        reported: 1,
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
      }),
    ],
  })
  await writeFileAuditRecord(root, sourceC, {
    result: "findings",
    head,
    lines: 90,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "gamma-only-seed",
        scope: "gamma internals",
        files: [sourceC],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      singleAuditor({
        reported: 1,
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
      }),
    ],
  })

  // Named re-read of sourceB gets sourceA's shared seed, not sourceB's own old seed or unrelated seeds.
  const freshSeeds = await readKnownSeeds(root, sourceB)
  assert.deepEqual(freshSeeds, [
    {
      source: sourceA,
      name: "shared-ab-seed",
      scope: "shared ownership across alpha and beta",
      files: [sourceA, sourceB],
    },
  ])
  const records = await readFileAuditRecords(root)
  assert.deepEqual(lookupKnownSeeds(records, sourceB), freshSeeds)
})
