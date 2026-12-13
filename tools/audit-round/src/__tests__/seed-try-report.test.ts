import assert from "node:assert/strict"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { phaseResultContract } from "../phase-result-schema.js"
import type { CommitMergeRoundData, CommitRoundData } from "../round-data.js"
import { groupRoundEntries } from "../round-data-files.js"
import type { SeedTryRecord } from "../seed-try-records.js"
import {
  applySeedTryReport,
  chainAssistantMilliseconds,
  countDiffLines,
  formatSeedTryCoderTable,
  formatSeedTryPendingSummary,
  formatSeedTryReport,
  keptFindingsByRound,
  keptFindingsForReport,
  parseNumstatZ,
  type SeedTryReportBuildInput,
  type SeedTryReportResult,
  seedTryReportSchema,
  sumTierCounts,
} from "../seed-try-report.js"
import { pinned } from "./configured-runner.js"
import { fixtureRepository } from "./git-fixture.js"
import { testContext } from "./helpers.js"

const sha1 = "1".repeat(40)
const sha2 = "2".repeat(40)
const sha3 = "3".repeat(40)
const sha4 = "4".repeat(40)

async function git(cwd: string, args: readonly string[]): Promise<string> {
  return (
    await execa(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd },
    )
  ).stdout
}

test("parseNumstatZ and countDiffLines split added source and test lines under redesign-need Decision 10", async (t) => {
  // Unit parse: source, __tests__, .test.ts, .test.tsx, binary and renames.
  const raw = [
    "12\t3\tpackages/application/src/create.ts",
    "45\t0\tpackages/application/src/__tests__/create.test.ts",
    "10\t2\tpackages/application/src/__tests__/helpers.ts",
    "8\t1\ttools/release/src/license-gate.test.ts",
    "6\t0\tpackages/renderer-app/src/Tab.test.tsx",
    "-\t-\tapps/desktop/assets/icon.png",
    "5\t1\t",
    "packages/application/src/old-name.ts",
    "packages/application/src/new-name.ts",
    "4\t0\t",
    "packages/application/src/old.test.ts",
    "packages/application/src/renamed.test.ts",
    "",
  ].join("\0")
  assert.deepEqual(parseNumstatZ(raw), {
    source: 12 + 5,
    test: 45 + 10 + 8 + 6 + 4,
  })
  assert.deepEqual(parseNumstatZ(""), { source: 0, test: 0 })

  // Real Git repo diff counts.
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "audit-round-diff-lines-")),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  await fixtureRepository(root)
  await mkdir(join(root, "packages/app/src/__tests__"), { recursive: true })
  await writeFile(
    join(root, "packages/app/src/handler.ts"),
    "export const x = 1\n",
  )
  await git(root, ["add", "--all"])
  await git(root, ["commit", "-q", "-m", "init"])
  const start = await git(root, ["rev-parse", "HEAD"])

  await writeFile(
    join(root, "packages/app/src/handler.ts"),
    "export const x = 1\nexport const y = 2\nexport const z = 3\n",
  )
  await writeFile(
    join(root, "packages/app/src/__tests__/handler.test.ts"),
    "test('a', () => {})\ntest('b', () => {})\n",
  )
  await writeFile(
    join(root, "packages/app/src/unit.test.tsx"),
    "test('c', () => {})\n",
  )
  await git(root, ["add", "--all"])
  await git(root, ["commit", "-q", "-m", "build"])
  const end = await git(root, ["rev-parse", "HEAD"])

  assert.deepEqual(await countDiffLines(root, start, start), {
    source: 0,
    test: 0,
  })
  assert.deepEqual(await countDiffLines(root, start, end), {
    source: 2,
    test: 3,
  })
})

test("round extractors count kept findings per tier/round, list kept findings and sum chain assistant milliseconds", () => {
  const baseRound = {
    target: "commit-111111",
    tag: "abx",
    started: "2026-12-09T10:00:00.000Z",
    settings: {
      vetters: [
        { assistant: "claude" as const, model: "opus", effort: "xhigh" },
      ],
      fix: {
        assistant: "gemini" as const,
        model: "gemini-4-neon",
        effort: "xhigh",
      },
    },
    auditor: {
      assistant: "claude" as const,
      model: "claude-opus-5-5",
      effort: "xhigh",
      chosenBy: "settings" as const,
    },
    originalGroups: [
      {
        repository: "repo-edu" as const,
        commits: [sha1],
        startingHead: sha1,
      },
    ],
    groups: [
      {
        repository: "repo-edu" as const,
        commits: [sha1],
        startingHead: sha1,
      },
    ],
    judgedRepos: ["repo-edu" as const],
    commits: [],
    judge: null,
  }
  const rounds: CommitRoundData[] = [
    {
      ...baseRound,
      round: 1,
      status: "finished",
      phases: [
        {
          phase: "audit",
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "xhigh",
          milliseconds: 90_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
        {
          phase: "vet",
          tag: "abx",
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "xhigh",
          milliseconds: 40_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
        {
          phase: "fix",
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "xhigh",
          milliseconds: 50_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
      ],
      findings: [
        {
          number: 1,
          title: "Missing repository error",
          tier: "A",
          reach: "end-user",
          rarity: "rare",
          harm: "high",
          complexity: "low",
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-application", covers: [] },
          reviews: [],
          outcome: "kept",
          finalTier: "B",
          finalReach: null,
          finalRarity: null,
        },
        {
          number: 2,
          title: "Dropped false positive",
          tier: "B",
          reach: "developer",
          rarity: "ordinary",
          complexity: "none",
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-application", covers: [] },
          reviews: [],
          outcome: "dropped",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
        {
          number: null,
          title: "Unnumbered cleanup",
          tier: "C",
          reach: "developer",
          rarity: "ordinary",
          complexity: "none",
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-application", covers: [] },
          reviews: [],
          outcome: "unmatched",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
    },
    {
      ...baseRound,
      round: 2,
      status: "finished",
      phases: [
        {
          phase: "audit",
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "xhigh",
          milliseconds: 30_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
      ],
      findings: [],
    },
    {
      ...baseRound,
      round: 3,
      status: "failed",
      phases: [
        {
          phase: "audit",
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "xhigh",
          milliseconds: 10_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
      ],
      findings: [
        {
          number: 1,
          title: "Unfinished round finding must not count as kept",
          tier: "A",
          reach: "end-user",
          rarity: "ordinary",
          complexity: "none",
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-application", covers: [] },
          reviews: [],
          outcome: "kept",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
    },
  ]

  const grouped = groupRoundEntries("commit", rounds)
  const byRound = keptFindingsByRound(grouped)
  assert.deepEqual(byRound, [
    { round: 1, kept: { A: 0, B: 1, C: 1, D: 0 } },
    { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
  ])
  assert.deepEqual(sumTierCounts(byRound), { A: 0, B: 1, C: 1, D: 0 })
  assert.deepEqual(keptFindingsForReport(grouped), [
    {
      id: "r1-f1",
      round: 1,
      number: 1,
      tier: "B",
      title: "Missing repository error",
    },
    {
      id: "r1-u1",
      round: 1,
      number: null,
      tier: "C",
      title: "Unnumbered cleanup",
    },
  ])
  assert.equal(chainAssistantMilliseconds(grouped), 220_000)
})

test("round extractors count merged faults once with single r<round>-f<number> IDs, sum allPhases and ignore failed merges", () => {
  const baseRound = {
    target: "commit-111111",
    tag: "abx",
    started: "2026-12-09T10:00:00.000Z",
    settings: {
      vetters: [
        { assistant: "claude" as const, model: "opus", effort: "xhigh" },
      ],
      fix: {
        assistant: "gemini" as const,
        model: "gemini-4-neon",
        effort: "xhigh",
      },
    },
    auditor: {
      assistant: "claude" as const,
      model: "claude-opus-5-5",
      effort: "xhigh",
      chosenBy: "settings" as const,
    },
    originalGroups: [
      {
        repository: "repo-edu" as const,
        commits: [sha1],
        startingHead: sha1,
      },
    ],
    groups: [
      {
        repository: "repo-edu" as const,
        commits: [sha1],
        startingHead: sha1,
      },
    ],
    judgedRepos: ["repo-edu" as const],
    commits: [],
    judge: null,
  }
  const makeFinding = (
    number: number | null,
    title: string,
    tier: "A" | "B" | "C" | "D",
    outcome: "kept" | "dropped" | "unmatched" | null,
    finalTier: "A" | "B" | "C" | "D" | null = null,
  ) => ({
    number,
    title,
    tier,
    reach: "developer" as const,
    rarity: "ordinary" as const,
    complexity: "none" as const,
    growthPattern: "none",
    location: {
      kind: "repo-edu" as const,
      area: "pkg-application",
      covers: [],
    },
    reviews: [],
    outcome,
    finalTier,
    finalReach: null,
    finalRarity: null,
  })
  const phase = <P extends "audit" | "merge" | "fix">(
    kind: P,
    milliseconds: number,
  ) => ({
    phase: kind,
    assistant: "claude" as const,
    model: "claude-opus-5-5",
    effort: "xhigh",
    milliseconds,
    tokens: [],
    peakContext: null,
    compactions: 0,
  })

  const lane1: CommitRoundData = {
    ...baseRound,
    round: 1,
    auditorIndex: 1,
    status: "finished",
    phases: [phase("audit", 40_000)],
    findings: [makeFinding(1, "Lane 1 copy of shared bug", "A", "kept", "B")],
  }
  const lane2: CommitRoundData = {
    ...baseRound,
    round: 1,
    tag: "gbx",
    auditorIndex: 2,
    status: "finished",
    phases: [phase("audit", 60_000)],
    findings: [
      makeFinding(1, "Lane 2 copy of shared bug", "B", "kept"),
      makeFinding(2, "Lane 2 dropped bug", "C", "dropped"),
    ],
  }
  const merge1: CommitMergeRoundData = {
    entryKind: "merge",
    target: "commit-111111",
    round: 1,
    tag: "abx",
    started: baseRound.started,
    status: "finished",
    judgedRepos: ["repo-edu"],
    settings: {
      merger: {
        assistant: "claude",
        model: "claude-opus-5-5",
        effort: "xhigh",
      },
      fix: baseRound.settings.fix,
    },
    merger: { assistant: "claude", model: "claude-opus-5-5", effort: "xhigh" },
    phases: [phase("merge", 10_000), phase("fix", 30_000)],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Both lanes flagged the same defect.",
      },
      {
        number: 2,
        sources: [{ auditor: 2, finding: 2 }],
        chosen: { auditor: 2, finding: 2 },
      },
    ],
    findings: [
      makeFinding(1, "Merged shared bug", "A", "kept", "B"),
      makeFinding(2, "Merged dropped bug", "C", "dropped"),
      makeFinding(null, "Unnumbered fix cleanup", "C", "unmatched"),
    ],
    commits: [{ repository: "repo-edu", sha: sha2 }],
    judge: { answer: "stop", reason: "Converged." },
  }

  // Round 2: failed merge (reports.merge === false, status: "failed", effectiveFindings: null).
  const r2Lane1: CommitRoundData = {
    ...baseRound,
    round: 2,
    auditorIndex: 1,
    status: "failed",
    phases: [phase("audit", 15_000)],
    findings: [makeFinding(1, "Unmerged lane 1 finding", "A", null)],
  }
  const r2Lane2: CommitRoundData = {
    ...baseRound,
    round: 2,
    tag: "gbx",
    auditorIndex: 2,
    status: "failed",
    phases: [phase("audit", 20_000)],
    findings: [makeFinding(1, "Unmerged lane 2 finding", "B", null)],
  }
  const r2FailedMerge: CommitMergeRoundData = {
    ...merge1,
    round: 2,
    status: "failed",
    phases: [phase("merge", 5_000)],
    reports: { merge: false },
    groups: [],
    findings: [],
    commits: [],
    judge: null,
  }

  const grouped = groupRoundEntries("commit", [
    lane1,
    lane2,
    merge1,
    r2Lane1,
    r2Lane2,
    r2FailedMerge,
  ])

  assert.deepEqual(keptFindingsByRound(grouped), [
    { round: 1, kept: { A: 0, B: 1, C: 1, D: 0 } },
  ])
  assert.deepEqual(keptFindingsForReport(grouped), [
    {
      id: "r1-f1",
      round: 1,
      number: 1,
      tier: "B",
      title: "Merged shared bug",
    },
    {
      id: "r1-u1",
      round: 1,
      number: null,
      tier: "C",
      title: "Unnumbered fix cleanup",
    },
  ])
  assert.equal(chainAssistantMilliseconds(grouped), 180_000)
})

test("seedTryReportSchema and phaseResultContract validate exact build/finding coverage and untested fixed parts", () => {
  const builds: readonly SeedTryReportBuildInput[] = [
    {
      build: 1,
      copyPath: "/workspace/repo-edu-try-create-result-1",
      buildCommit: sha2,
      fixCommits: [],
      endCommit: sha2,
      keptFindings: [],
    },
    {
      build: 2,
      copyPath: "/workspace/repo-edu-try-create-result-2",
      buildCommit: sha3,
      fixCommits: [sha4],
      endCommit: sha4,
      keptFindings: [
        {
          id: "r1-f1",
          round: 1,
          number: 1,
          tier: "B",
          title: "Repository refusal is still unreported",
        },
        {
          id: "r1-f2",
          round: 1,
          number: 2,
          tier: "C",
          title: "Minor formatting in helper",
        },
      ],
    },
  ]

  const validReport: SeedTryReportResult = {
    parts: [
      {
        description: "A refused team is reported as failed",
        builds: {
          "1": { afterBuild: "fixed", atEnd: "fixed", basis: "ran", note: "" },
          "2": { afterBuild: "fixed", atEnd: "fixed", basis: "read", note: "" },
        },
      },
      {
        description: "A refused repository is named in the result",
        builds: {
          "1": { afterBuild: "fixed", atEnd: "fixed", basis: "ran", note: "" },
          "2": {
            afterBuild: "open",
            atEnd: "fixed",
            basis: "ran",
            note: "Fixed in round 1",
          },
        },
      },
      {
        description: "A missing template push reports failure",
        builds: {
          "1": { afterBuild: "fixed", atEnd: "fixed", basis: "read", note: "" },
          "2": { afterBuild: "open", atEnd: "open", basis: "read", note: "" },
        },
      },
    ],
    builds: {
      "1": {
        seedSteps: {
          wrongResultGone: true,
          basis: "ran",
          trace:
            "Ran create workflow with a rejected team; failure banner lists the team.",
        },
        seriousFindings: {},
        productChoices: [
          {
            choice: "Shows a warning banner listing failed team names",
            basis: "read",
            location: "packages/renderer-app/src/GroupsTab.tsx",
          },
        ],
        beyondScope: [],
        testCases: [
          {
            file: "packages/application/src/__tests__/create.test.ts",
            name: "reports failed team and repository",
            kind: "behaviour",
            basis: "ran",
            note: "",
          },
          {
            file: "packages/application/src/__tests__/create.test.ts",
            name: "keeps succeeding when all teams pass",
            kind: "guard",
            basis: "ran",
            note: "",
          },
        ],
        untestedFixedParts: [3],
      },
      "2": {
        seedSteps: {
          wrongResultGone: true,
          basis: "read",
          trace:
            "Traced handler return path; rejected teams now fail the summary.",
        },
        seriousFindings: {
          "r1-f1": {
            origin: "left-open",
            basis: "read",
            explanation:
              "The build left repository refusals unreported until round 1.",
          },
        },
        productChoices: [],
        beyondScope: [
          {
            change: "Renamed unrelated helper export",
            basis: "read",
            location: "packages/application/src/unrelated.ts",
          },
        ],
        testCases: [
          {
            file: "packages/application/src/__tests__/create.test.ts",
            name: "calls internal formatHelper with array",
            kind: "literal",
            basis: "read",
            note: "Asserts internal helper argument shape",
          },
        ],
        untestedFixedParts: [],
      },
    },
  }

  // Contract validates draft-7 JSON schema and admits finished / failed endings.
  const contract = phaseResultContract({
    ...testContext("/repo-edu"),
    phase: "try-report",
    assistant: "claude",
    model: pinned("claude"),
    sessionId: null,
    seed: "Name: create-result",
    extraDirectories: builds.map((build) => build.copyPath),
    arguments: ["create-result", sha1, builds],
  })
  assert.ok(JSON.parse(contract.schema).properties.result)
  assert.deepEqual(
    contract.read("report-session", {
      status: "finished",
      reason: null,
      result: validReport,
    }).result,
    { status: "finished", sessionId: "report-session", report: validReport },
  )
  assert.deepEqual(
    contract.read("report-session", {
      status: "failed",
      reason: "Could not read copy",
      result: null,
    }).result,
    {
      status: "failed",
      sessionId: "report-session",
      reason: "Could not read copy",
    },
  )

  const schema = seedTryReportSchema(builds)

  // Missing serious finding classification for build 2 is rejected.
  const missingSerious = structuredClone(validReport)
  delete (
    missingSerious.builds["2"].seriousFindings as Record<string, unknown>
  )["r1-f1"]
  assert.throws(() => schema.parse(missingSerious))

  // Marking an open part (part 3 in build 2) as untested fixed is rejected.
  const openUntested = {
    ...validReport,
    builds: {
      ...validReport.builds,
      "2": {
        ...validReport.builds["2"],
        untestedFixedParts: [3],
      },
    },
  }
  assert.throws(() => schema.parse(openUntested), /marked open at end/)

  // Out-of-range untested fixed part is rejected.
  const outOfRange = {
    ...validReport,
    builds: {
      ...validReport.builds,
      "1": {
        ...validReport.builds["1"],
        untestedFixedParts: [9],
      },
    },
  }
  assert.throws(() => schema.parse(outOfRange), /exceeds the 3 reported parts/)

  // Duplicate untested fixed part is rejected.
  const duplicateUntested = {
    ...validReport,
    builds: {
      ...validReport.builds,
      "1": {
        ...validReport.builds["1"],
        untestedFixedParts: [1, 1],
      },
    },
  }
  assert.throws(() => schema.parse(duplicateUntested), /Duplicate untested/)
})

test("applySeedTryReport and formatSeedTryReport join runner counts and report session output without recommending a winner", () => {
  const builds: readonly SeedTryReportBuildInput[] = [
    {
      build: 1,
      copyPath: "/workspace/repo-edu-try-create-result-1",
      buildCommit: sha2,
      fixCommits: [],
      endCommit: sha2,
      keptFindings: [],
    },
    {
      build: 2,
      copyPath: "/workspace/repo-edu-try-create-result-2",
      buildCommit: sha3,
      fixCommits: [sha4],
      endCommit: sha4,
      keptFindings: [
        {
          id: "r1-f1",
          round: 1,
          number: 1,
          tier: "B",
          title: "Repository refusal is still unreported",
        },
      ],
    },
  ]

  const baseRecord: SeedTryRecord = {
    started: "2026-12-09T10:00:00.000Z",
    status: "in-progress",
    startCommit: sha1,
    seed: {
      source: "packages/application/src/create-handler.ts",
      name: "create-result",
      scope: "what Create returns and what the groups tab shows for it",
      files: ["packages/application/src/create-handler.ts"],
      tier: "B",
      rarity: "rare",
      harm: "high",
      brief: "Name: create-result",
    },
    chains: [
      {
        index: 1,
        coder: { assistant: "gemini", model: "gemini-4-neon", effort: "xhigh" },
        release: "gemini-4-neon",
        tag: "gbx",
        copy: "repo-edu-try-create-result-1",
        build: {
          status: "built",
          commit: sha2,
          lines: { source: 135, test: 546 },
          sessionId: "b1",
          reason: null,
          rulingFile: null,
          milliseconds: 922_000,
        },
        series: {
          status: "finished",
          label: `commit-${sha2.slice(0, 6)}`,
          ending: "complete",
          commits: [],
          rounds: 1,
          findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
          lines: { source: 135, test: 546 },
          milliseconds: 190_000,
          reason: "Rule 2: stop.",
        },
        report: null,
        keptCommits: null,
      },
      {
        index: 2,
        coder: { assistant: "claude", model: "opus", effort: "xhigh" },
        release: "claude-opus-5-5",
        tag: "abx",
        copy: "repo-edu-try-create-result-2",
        build: {
          status: "built",
          commit: sha3,
          lines: { source: 105, test: 108 },
          sessionId: "b2",
          reason: null,
          rulingFile: null,
          milliseconds: 365_000,
        },
        series: {
          status: "finished",
          label: `commit-${sha3.slice(0, 6)}`,
          ending: "complete",
          commits: [sha4],
          rounds: 2,
          findingsByRound: [
            { round: 1, kept: { A: 0, B: 1, C: 1, D: 0 } },
            { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
          ],
          lines: { source: 140, test: 150 },
          milliseconds: 465_000,
          reason: "Rule 2: stop.",
        },
        report: null,
        keptCommits: null,
      },
    ],
    report: null,
  }

  const reportResult: SeedTryReportResult = {
    parts: [
      {
        description: "A refused team is reported",
        builds: {
          "1": { afterBuild: "fixed", atEnd: "fixed", basis: "ran", note: "" },
          "2": { afterBuild: "fixed", atEnd: "fixed", basis: "read", note: "" },
        },
      },
      {
        description: "A refused repository is named",
        builds: {
          "1": { afterBuild: "fixed", atEnd: "fixed", basis: "ran", note: "" },
          "2": {
            afterBuild: "partly-fixed",
            atEnd: "fixed",
            basis: "ran",
            note: "Named after round 1",
          },
        },
      },
    ],
    builds: {
      "1": {
        seedSteps: {
          wrongResultGone: true,
          basis: "ran",
          trace: "Ran groups create test; failure banner reports the team.",
        },
        seriousFindings: {},
        productChoices: [
          {
            choice: "Displays raw Git error text in the warning banner",
            basis: "read",
            location: "packages/renderer-app/src/GroupsTab.tsx",
          },
        ],
        beyondScope: [],
        testCases: [
          {
            file: "packages/application/src/__tests__/create.test.ts",
            name: "reports refused team and repository",
            kind: "behaviour",
            basis: "ran",
            note: "",
          },
          {
            file: "packages/application/src/__tests__/create.test.ts",
            name: "succeeds when all teams create cleanly",
            kind: "guard",
            basis: "ran",
            note: "",
          },
        ],
        untestedFixedParts: [],
      },
      "2": {
        seedSteps: {
          wrongResultGone: true,
          basis: "read",
          trace: "Traced handler and UI component; refused teams now fail.",
        },
        seriousFindings: {
          "r1-f1": {
            origin: "left-open",
            basis: "read",
            explanation: "Repository name was omitted until round 1.",
          },
        },
        productChoices: [],
        beyondScope: [
          {
            change: "Updated unrelated CLI help line",
            basis: "read",
            location: "apps/cli/src/main.ts",
          },
        ],
        testCases: [
          {
            file: "packages/application/src/__tests__/create.test.ts",
            name: "asserts internal result helper array",
            kind: "literal",
            basis: "read",
            note: "Pins helper structure",
          },
        ],
        untestedFixedParts: [2],
      },
    },
  }

  const applied = applySeedTryReport({
    chains: baseRecord.chains,
    builds,
    result: reportResult,
    writer: {
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "xhigh",
      tag: "abx",
    },
    milliseconds: 180_000,
  })
  const finished: SeedTryRecord = {
    ...baseRecord,
    status: "finished",
    report: applied.report,
    chains: [...applied.chains],
  }

  const markdown = formatSeedTryReport(finished)
  assert.ok(markdown.includes("# Seed try report: create-result"))
  assert.ok(markdown.includes("## Builds"))
  assert.ok(
    markdown.includes(
      "| 1 | gemini gemini-4-neon xhigh | built | 1 (complete) | 0/0/0/0 | 2/2 -> 2/2 | 1 | 0 | 1/1/0/0/0 | +135/+546 -> +135/+546 | 15:22 min / 3:10 min |",
    ),
    markdown,
  )
  assert.ok(
    markdown.includes(
      "| 2 | claude claude-opus-5-5 xhigh | built | 2 (complete) | 0/1/1/0 | 1 (+1 partly)/2 -> 2/2 | 0 | 1 | 0/0/1/0/0 | +105/+108 -> +140/+150 | 6:05 min / 7:45 min |",
    ),
    markdown,
  )
  assert.ok(markdown.includes("## Parts of the fault"))
  assert.ok(
    markdown.includes(
      "| 2 | A refused repository is named | fixed (ran) | partly fixed -> fixed (ran; Named after round 1) |",
    ),
    markdown,
  )
  assert.ok(
    markdown.includes(
      "Round 1, finding 1 ([B]): Repository refusal is still unreported — left open (read)",
    ),
  )
  assert.ok(
    markdown.includes("Displays raw Git error text in the warning banner"),
  )
  assert.ok(markdown.includes("Updated unrelated CLI help line"))
  assert.ok(
    markdown.includes(
      "Totals: Behaviour 1, Guard 1, Literal 0, Fixture update 0, Weak 0.",
    ),
  )
  assert.ok(
    markdown.includes(
      "[Literal] `packages/application/src/__tests__/create.test.ts`",
    ),
  )
  assert.ok(
    markdown.includes(
      "Untested fixed parts: 2. A refused repository is named.",
    ),
  )

  // Embedded try report shifts headings by headingOffset and shows kept metadata when kept.
  const keptTry: SeedTryRecord = {
    ...finished,
    chains: [
      { ...finished.chains[0], keptCommits: [sha2] },
      finished.chains[1],
    ],
  }
  const embedded = formatSeedTryReport(keptTry, { headingOffset: 2 })
  assert.ok(embedded.includes("### Seed try report: create-result"), embedded)
  assert.ok(embedded.includes("#### Builds"), embedded)
  assert.ok(embedded.includes("##### Seed's steps"), embedded)
  assert.ok(
    embedded.includes(
      `- Kept: chain 1 (gemini gemini-4-neon xhigh) — \`${sha2.slice(0, 6)}\``,
    ),
    embedded,
  )
  assert.ok(embedded.includes("| built (kept) |"), embedded)

  // Pending summary handles a try without report results yet.
  const pendingSummary = formatSeedTryPendingSummary(
    { ...baseRecord, status: "stopped" },
    { headingOffset: 2 },
  )
  assert.ok(
    pendingSummary.includes("### Seed try: create-result (stopped)"),
    pendingSummary,
  )
  assert.ok(
    pendingSummary.includes("Report session has not finished yet."),
    pendingSummary,
  )

  // Per-coder comparison table aggregates across tries with no recommendation.
  const secondTry: SeedTryRecord = {
    ...baseRecord,
    status: "stopped",
    seed: { ...baseRecord.seed, name: "prompt-check" },
    chains: [
      {
        ...baseRecord.chains[0],
        build: { ...baseRecord.chains[0].build, milliseconds: 278_000 },
        series: {
          ...baseRecord.chains[0].series,
          rounds: 2,
          findingsByRound: [
            { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
            { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
          ],
          milliseconds: 170_000,
        },
        report: null,
        keptCommits: null,
      },
      {
        ...baseRecord.chains[1],
        build: {
          status: "failed",
          commit: null,
          lines: null,
          sessionId: "b2-fail",
          reason: "Stream error",
          rulingFile: null,
          milliseconds: 60_000,
        },
        series: {
          status: "pending",
          label: null,
          ending: null,
          commits: [],
          rounds: 0,
          findingsByRound: [],
          lines: null,
          milliseconds: 0,
          reason: null,
        },
        report: null,
        keptCommits: null,
      },
    ],
    report: null,
  }
  const coderTable = formatSeedTryCoderTable([keptTry, secondTry])
  // Alphabetical order: claude before gemini.
  const claudeRow =
    "| claude claude-opus-5-5 xhigh | 2 | 1 | 0 | 2.0 | 0/1/1/0 | 1 (+1 partly)/2 -> 2/2 | 0 | 0/0/1/0/0 | 6.1 / 7.8 |"
  const geminiRow =
    "| gemini gemini-4-neon xhigh | 2 | 2 | 1 | 1.5 | 0/1/0/0 | 2/2 -> 2/2 | 1 | 1/1/0/0/0 | 10.0 / 3.0 |"
  assert.ok(coderTable.includes(claudeRow), coderTable)
  assert.ok(coderTable.includes(geminiRow), coderTable)
  assert.ok(coderTable.indexOf(claudeRow) < coderTable.indexOf(geminiRow))
  assert.ok(
    coderTable.includes(
      "Tests columns: Behaviour / Guard / Literal / Fixture update / Weak.",
    ),
  )
})
