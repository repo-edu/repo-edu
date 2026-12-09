import assert from "node:assert/strict"
import { mkdtemp, open, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  activeFileAuditChain,
  buildFileAuditRecord,
  type FileAuditRecord,
  lookupKnownSeeds,
  readFileAuditRecords,
  readKnownSeeds,
  writeFileAuditRecord,
} from "../file-audit-records.js"
import { fileAuditLabel, fileAuditRecordsPath } from "../file-target.js"
import type { FileAuditRoundData } from "../round-data.js"

const sourceA = "packages/domain/src/alpha.ts"
const sourceB = "packages/domain/src/beta.ts"
const sourceC = "packages/domain/src/gamma.ts"
const head = "a".repeat(40)
const commit1 = "1".repeat(40)
const commit2 = "2".repeat(40)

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
    judge: { answer: "stop", reason: "Rule 2: stop." },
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
    },
    {
      result: "findings",
      head,
      lines: 10,
      fixedFindings: 0,
      commits: [commit1],
      seeds: replacedB.seeds,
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
  ]
  for (const invalid of invalidCases) {
    await assert.rejects(
      writeFileAuditRecord(root, sourceC, invalid as FileAuditRecord),
    )
  }
})

test("activeFileAuditChain separates ended chains from unfinished chains", () => {
  assert.deepEqual(activeFileAuditChain([]), {
    chainStart: 1,
    rounds: [],
    continuing: false,
  })

  // Ended chain with stop starts a fresh chain at the next round number.
  const chain1 = [
    sampleRound(sourceA, 1, {
      chainStart: 1,
      judge: {
        answer: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
        },
        reason: "Rule 3",
      },
    }),
    sampleRound(sourceA, 2, {
      chainStart: 1,
      judge: { answer: "stop", reason: "Rule 2" },
    }),
  ]
  assert.deepEqual(activeFileAuditChain(chain1), {
    chainStart: 3,
    rounds: [],
    continuing: false,
  })

  // Ended chain capped by maximumAutomaticRounds (chainEnded: true) also starts fresh.
  const capped = [
    sampleRound(sourceA, 1, {
      chainStart: 1,
      chainEnded: true,
      judge: {
        answer: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
        },
        reason: "Rule 3",
      },
    }),
  ]
  assert.deepEqual(activeFileAuditChain(capped), {
    chainStart: 2,
    rounds: [],
    continuing: false,
  })

  // In-flight second chain returns only its own rounds.
  const inFlight = [
    ...chain1,
    sampleRound(sourceA, 3, {
      chainStart: 3,
      judge: {
        answer: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
        },
        reason: "Rule 3",
      },
    }),
    sampleRound(sourceA, 4, {
      chainStart: 3,
      status: "awaiting-ruling",
      judge: null,
    }),
  ]
  const active = activeFileAuditChain(inFlight)
  assert.equal(active.chainStart, 3)
  assert.equal(active.continuing, true)
  assert.deepEqual(
    active.rounds.map((entry) => entry.round),
    [3, 4],
  )
})

test("buildFileAuditRecord aggregates fixed findings, commits and seeds across finished rounds only", () => {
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
    buildFileAuditRecord({ head, lines: 80, rounds: [allDropped] }),
    {
      result: "sound",
      head,
      lines: 80,
      fixedFindings: 0,
      commits: [],
      seeds: [],
    },
  )

  // Multiple fixed findings in one commit plus a revised seed yield findings.
  const round1 = sampleRound(sourceA, 1, {
    commits: [{ repository: "repo-edu", sha: commit1 }],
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
  const round2 = sampleRound(sourceA, 2, {
    commits: [{ repository: "repo-edu", sha: commit2 }],
    findings: [
      {
        number: 1,
        title: "Follow-up minor fix",
        tier: "B",
        reach: "end-user",
        rarity: "ordinary",
        complexity: "none",
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
        reviews: [
          { vet: "abx", verdict: "revise", revisedTier: "C", answer: "agree" },
        ],
        outcome: "kept",
        finalTier: "C",
        finalReach: null,
        finalRarity: null,
      },
    ],
  })
  const unfinished = sampleRound(sourceA, 3, {
    status: "failed",
    commits: [],
    findings: [],
  })

  assert.deepEqual(
    buildFileAuditRecord({
      head,
      lines: 95,
      rounds: [round1, round2, unfinished],
    }),
    {
      result: "findings",
      head,
      lines: 95,
      fixedFindings: 3,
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
    },
  )
})

test("lookupKnownSeeds matches other files' seeds by files field, excludes own prior record and includes current chain seeds", async (t) => {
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
        scope: "stale seed from beta's previous finished chain",
        files: [sourceB],
        tier: "B",
        rarity: "ordinary",
      },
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

  // Later round in sourceB's current chain also receives seeds kept by earlier finished rounds of this chain.
  const chainRounds: readonly FileAuditRoundData[] = [
    sampleRound(sourceB, 3, {
      chainStart: 3,
      findings: [
        {
          number: 1,
          title: "New intra-chain seed",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          seed: {
            name: "beta-new-seed",
            scope: "beta helper ownership",
            files: [sourceC],
          },
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          reviews: [{ vet: "abx", verdict: "accept", answer: null }],
          outcome: "seed",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
    }),
    // Stopped round in progress does not contribute seeds yet.
    sampleRound(sourceB, 4, {
      chainStart: 3,
      status: "awaiting-ruling",
      judge: null,
      findings: [
        {
          number: 1,
          title: "Unsettled seed",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          seed: {
            name: "unsettled-seed",
            scope: "not settled yet",
            files: [sourceB],
          },
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
          reviews: [],
          outcome: null,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
    }),
  ]
  const records = await readFileAuditRecords(root)
  assert.deepEqual(lookupKnownSeeds(records, sourceB, chainRounds), [
    {
      source: sourceA,
      name: "shared-ab-seed",
      scope: "shared ownership across alpha and beta",
      files: [sourceA, sourceB],
    },
    {
      source: sourceB,
      name: "beta-new-seed",
      scope: "beta helper ownership",
      files: [sourceC],
    },
  ])
})
