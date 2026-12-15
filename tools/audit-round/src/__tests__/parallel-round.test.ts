import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import type { CommitGroup, CommitTarget } from "../commit-target.js"
import {
  applyMergedWinners,
  type FileAuditMergeAnswer,
  fileAuditMergeReport,
  mergedContestScope,
  mergedRulingQuestions,
} from "../file-audit-merge.js"
import {
  latestStoppedRoundKind,
  multiFileRoundRun,
  runMultiFileRound,
  settledMultiRound,
} from "../file-audit-round.js"
import { decideSeries } from "../judge.js"
import { readModelEvidence } from "../model-evidence.js"
import { RoundOutput } from "../output.js"
import { type PhaseInput, phaseWorkflow } from "../phase.js"
import {
  type PlanRoundData,
  readPlanRoundData,
  readSeriesRoundData,
} from "../round-data-files.js"
import type { ReportFinding, RoundFinding } from "../round-data-findings.js"
import { settleMergedLaneFindings } from "../round-data-settlement.js"
import type { LandedRecord, RulingRequest } from "../round-dependencies.js"
import { targetLabel } from "../round-paths.js"
import type { RulingInput } from "../ruling-wait.js"
import { RunClock } from "../run-clock.js"
import { roundCommitKey, type SeriesEvidence } from "../series-evidence.js"
import type { Auditor, RoundSettings } from "../settings.js"
import type { RoundContext } from "../target.js"
import { releases, testSettings } from "./configured-runner.js"
import { controlledRound } from "./controlled-round.js"
import { modelFixture } from "./models-fixture.js"

function parallelSettings(): RoundSettings {
  const config = structuredClone(testSettings)
  config.planningAudit = {
    ...config.planningAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
    ruler: { assistant: "claude", model: "opus", effort: "xhigh" },
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }
  config.implementationAudit = {
    ...config.implementationAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    vetters: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    ],
    ruler: { assistant: "claude", model: "opus", effort: "xhigh" },
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }
  config.implementationSelfVetExclusions = ["claude"]
  return config
}

function makePlanFinding(
  number: number,
  tier: ReportFinding["tier"],
  title: string,
  section = "decisions",
): ReportFinding {
  return {
    number,
    title,
    tier,
    reach: "developer",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "planning", field: "missing", section },
  }
}

function makeImplFinding(
  number: number,
  tier: ReportFinding["tier"],
  title: string,
  reach: ReportFinding["reach"] = "end-user",
): ReportFinding {
  return {
    number,
    title,
    tier,
    reach,
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
  }
}

async function createTempRoots(t: TestContext): Promise<{
  readonly repoEduRoot: string
  readonly planRoot: string
  readonly activeRoot: string
  readonly evidenceRoot: string
  readonly roundRoot: string
  readonly cacheRoot: string
}> {
  const root = await mkdtemp(join(tmpdir(), "audit-round-parallel-"))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const repoEduRoot = join(root, "repo-edu")
  const planRoot = join(root, "plan")
  const activeRoot = join(planRoot, "active")
  const evidenceRoot = join(root, "plan-evidence")
  const roundRoot = join(evidenceRoot, "active")
  const cacheRoot = join(root, "cache")
  await Promise.all([
    mkdir(repoEduRoot, { recursive: true }),
    mkdir(activeRoot, { recursive: true }),
    mkdir(roundRoot, { recursive: true }),
    mkdir(cacheRoot, { recursive: true }),
  ])
  return {
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    cacheRoot,
  }
}

function resolvedPool(auditors: readonly Auditor[]): readonly Auditor[] {
  return auditors.map((auditor) => ({
    ...auditor,
    model:
      auditor.assistant === "claude"
        ? (releases.claude.get(auditor.model) ?? auditor.model)
        : auditor.model,
  }))
}

test("standard merge report omits file-audit plan answers and settleMergedLaneFindings encodes relative final ratings", () => {
  const lane1Findings: readonly RoundFinding[] = [
    {
      ...makeImplFinding(1, "B", "Missing guard", "developer"),
      reviews: [{ vet: "obh", verdict: "accept", answer: null }],
      outcome: null,
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
    {
      ...makeImplFinding(2, "C", "Weak check", "developer"),
      reviews: [{ vet: "obh", verdict: "drop", answer: "agree" }],
      outcome: null,
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
  ]
  const lane2Findings: readonly RoundFinding[] = [
    {
      ...makeImplFinding(1, "A", "Missing null guard", "end-user"),
      reviews: [{ vet: "abh", verdict: "accept", answer: null }],
      outcome: null,
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
  ]
  const rendered = fileAuditMergeReport(
    "example.md 1-2",
    [
      { auditor: 1, tag: "abh", findings: lane1Findings },
      { auditor: 2, tag: "gbh", findings: lane2Findings },
    ],
    {
      entries: [
        {
          sources: [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ],
          chosen: { auditor: 2, finding: 1 },
          tier: "A",
          reason:
            "Both reports read src/a.ts:12 and flag the same missing null guard.",
        },
        {
          sources: [{ auditor: 1, finding: 2 }],
          chosen: { auditor: 1, finding: 2 },
          tier: "C",
          reason: null,
        },
      ],
    },
    false,
  )
  assert.ok(
    rendered.text.startsWith("# Round merge report\n\nTarget: example.md 1-2"),
  )
  assert.ok(!rendered.text.includes("Needs a plan:"))
  assert.ok(!rendered.text.includes("(needs plan:"))
  assert.ok(
    rendered.text.includes(
      "Joined findings: auditor 1 (abh) finding 1, auditor 2 (gbh) finding 1",
    ),
  )

  const settledMerged: readonly RoundFinding[] = [
    {
      ...rendered.merge.findings[0],
      outcome: "kept",
      finalTier: null, // kept at merged tier A
      finalReach: null, // kept at merged reach end-user
      finalRarity: null,
    },
    {
      ...rendered.merge.findings[1],
      outcome: "dropped",
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
    {
      ...makeImplFinding(1, "D", "Unmatched cleanup", "developer"),
      number: null,
      reviews: [],
      outcome: "unmatched",
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
  ]
  const byLane = settleMergedLaneFindings(
    rendered.merge.groups,
    settledMerged,
    new Map([
      [1, lane1Findings],
      [2, lane2Findings],
    ]),
  )
  // Lane 1 reported B / developer on a fault kept at A / end-user -> relative finalTier A and finalReach end-user.
  assert.equal(byLane.get(1)?.[0]?.outcome, "kept")
  assert.equal(byLane.get(1)?.[0]?.finalTier, "A")
  assert.equal(byLane.get(1)?.[0]?.finalReach, "end-user")
  assert.equal(byLane.get(1)?.[1]?.outcome, "dropped")
  assert.equal(byLane.get(1)?.[1]?.finalTier, null)
  // Lane 2 reported A / end-user on the same fault -> null (unchanged relative to its own finding).
  assert.equal(byLane.get(2)?.[0]?.outcome, "kept")
  assert.equal(byLane.get(2)?.[0]?.finalTier, null)
  assert.equal(byLane.get(2)?.[0]?.finalReach, null)
  // Unmatched record bullets never enter lane entries.
  assert.equal(byLane.get(1)?.length, 2)
  assert.equal(byLane.get(2)?.length, 1)
})

test("parallel widening round with 0 non-empty lanes runs audits concurrently, stamps first auditor tag and preserves per-lane settling lines", async (t) => {
  const roots = await createTempRoots(t)
  const settings = parallelSettings()
  const plan = join(roots.activeRoot, "example-widen.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "planning",
    cwd: roots.planRoot,
  }
  const pool = resolvedPool(settings.planningAudit.auditors)
  const cleanSha = "a".repeat(40)
  let currentTime = Date.parse("2026-12-14T10:00:00.000Z")

  const runCleanWidening = async (lane2Settling: string) => {
    const run = await multiFileRoundRun(
      {
        ...context,
        roundKind: "planning",
        plan,
        fixer: settings.planningAudit.fixer,
        fixerSource: "audit-round planning fixer",
        auditors: settings.planningAudit.auditors,
        pool,
      },
      currentTime,
      releases,
      settings,
      "pnpm audit-round round example",
    )
    const output = new RoundOutput(run, {
      clock: new RunClock(() => currentTime),
      terminal: { write() {}, status() {}, clear() {} },
    })
    const base = controlledRound()
    const calls: PhaseInput[] = []
    let arrived = 0
    let releaseBoth!: () => void
    const bothArrived = new Promise<void>((resolve) => {
      releaseBoth = resolve
    })
    let parallelObserved = false
    let cleanStamps: ReturnType<typeof output.commitStamps>
    let cleanReports: readonly string[] | undefined
    const commitTime = new Date(currentTime + 180_000).toISOString()

    const result = await runMultiFileRound(
      {
        ...context,
        roundKind: "planning",
        plan,
        fixer: settings.planningAudit.fixer,
        fixerSource: "audit-round planning fixer",
        slots: run.slots,
        merger: run.merger,
        documents: run.documents,
        transcript: run.paths.markdown,
        watch: null,
        pool,
      },
      {
        ...base.dependencies,
        readHead: async () => "1".repeat(40),
        setCommitCredit: (key) => output.setCommitCredit(key),
        writeSettledRound: (commits, account, multiFile) =>
          output.writeSettledRound(commits, account, multiFile),
        completeClean: async (cleanInput) => {
          cleanStamps = output.commitStamps()
          cleanReports = cleanInput.reports
          return {
            message: "Clean audit recorded.",
            commits: [{ repository: "plan", sha: cleanSha }],
          }
        },
        seriesEvidence: async (): Promise<SeriesEvidence> => {
          const data: PlanRoundData = await readPlanRoundData(
            roots.roundRoot,
            "example",
          )
          return {
            roundData: {
              file: "example-plan-rounds.json",
              rounds: data.planning ?? [],
            },
            roundCommits: new Set([cleanSha]),
            roundCommitTimes: new Map([
              [roundCommitKey("plan", cleanSha), Date.parse(commitTime)],
            ]),
            commits: [],
          }
        },
        runPhase: {
          ...base.dependencies.runPhase,
          async audit(input) {
            calls.push(input)
            const recorder = await output.phase.start(input, "audit prompt")
            arrived += 1
            if (arrived === 2) {
              parallelObserved = true
              releaseBoth()
            } else {
              await bothArrived
            }
            currentTime += 60_000
            await writeFile(input.arguments[0], "# Audit\n")
            const done = {
              status: "finished" as const,
              sessionId: `audit-${input.reportIndex}`,
              report: {
                settling:
                  input.reportIndex === 1
                    ? "settle. Shape is clear."
                    : lane2Settling,
                judgedRepos: ["plan" as const],
                findings: [],
              },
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
    return { result, calls, parallelObserved, cleanStamps, cleanReports }
  }

  // Round 1: lane 1 says settle, lane 2 says keep open -> decision is stop.
  const round1 = await runCleanWidening("keep open. Need evidence on split.")
  assert.equal(round1.parallelObserved, true)
  assert.equal(round1.result.status, "finished")
  assert.equal(round1.result.cleanAudit, true)
  assert.deepEqual(
    round1.calls.map((call) => call.phase),
    ["audit", "audit"],
  )
  assert.equal(round1.cleanReports?.length, 2)
  assert.equal(round1.cleanStamps?.auditor, "abh")
  assert.ok(round1.cleanStamps?.phases.includes("audit: claude-opus-5 high"))
  assert.ok(round1.cleanStamps?.phases.includes("audit: gemini-4-neon high"))
  assert.equal(round1.result.decision?.answer, "stop")
  assert.ok(
    round1.result.decision?.reason.includes(
      "keep open. Need evidence on split.",
    ),
  )

  const stored1 = (await readPlanRoundData(roots.roundRoot, "example"))
    .planning?.[0]
  assert.ok(stored1)
  assert.equal(stored1.merge.kind, "none")
  assert.equal(stored1.lanes.length, 2)
  assert.deepEqual(stored1.lanes[0].commits, [
    { repository: "plan", sha: cleanSha },
  ])
  assert.deepEqual(stored1.lanes[1].commits, [
    { repository: "plan", sha: cleanSha },
  ])
  assert.equal(stored1.lanes[0].judge?.answer, "stop")
  assert.deepEqual(stored1.lanes[0].pool, pool)
  assert.equal(stored1.lanes[1].judge, null)
  assert.equal(stored1.lanes[1].pool, undefined)
  assert.deepEqual(stored1.settlingLines, {
    kind: "lanes",
    lines: ["settle. Shape is clear.", "keep open. Need evidence on split."],
  })

  // Round 2: both lanes say settle -> decision is settle.
  currentTime += 600_000
  const round2 = await runCleanWidening("settle. Shape is agreed.")
  assert.equal(round2.result.status, "finished")
  assert.equal(round2.result.decision?.answer, "settle")
})

test("parallel implementation round with 1 non-empty lane skips merge, credits sole auditor and settles empty sibling read", async (t) => {
  const roots = await createTempRoots(t)
  const settings = parallelSettings()
  const plan = join(roots.activeRoot, "example.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "implementation",
    cwd: roots.repoEduRoot,
  }
  const pool = resolvedPool(settings.implementationAudit.auditors)
  const fixSha = "b".repeat(40)
  const fixRecord: LandedRecord = {
    repository: "repo-edu",
    sha: fixSha,
    subject:
      "example/impl-audit-1 gbh growth-none c1 fix(tool-audit-round): tighten check",
    message:
      "- [C] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Tighten check: add missing branch.",
  }
  let currentTime = Date.parse("2026-12-14T11:00:00.000Z")
  const run = await multiFileRoundRun(
    {
      ...context,
      roundKind: "implementation",
      plan,
      scope: "1",
      fixer: settings.coders[0],
      fixerSource: "ready assignment",
      auditors: settings.implementationAudit.auditors,
      pool,
    },
    currentTime,
    releases,
    settings,
    "pnpm audit-round round example 1",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(() => currentTime),
    terminal: { write() {}, status() {}, clear() {} },
  })
  const base = controlledRound()
  const calls: PhaseInput[] = []
  let fixStamps: ReturnType<typeof output.commitStamps>
  const commitTime = new Date(currentTime + 240_000).toISOString()

  const result = await runMultiFileRound(
    {
      ...context,
      roundKind: "implementation",
      plan,
      scope: "1",
      fixer: settings.coders[0],
      fixerSource: "ready assignment",
      slots: run.slots,
      merger: run.merger,
      documents: run.documents,
      transcript: run.paths.markdown,
      watch: null,
      pool,
    },
    {
      ...base.dependencies,
      readHead: async () => "2".repeat(40),
      readSteps: async () => [{ number: 1, repositories: ["repo-edu"] }],
      resolvePlan: async () => plan,
      readRecords: async (root) =>
        root === roots.repoEduRoot ? [fixRecord] : [],
      setCommitCredit: (key) => output.setCommitCredit(key),
      writeSettledRound: (commits, account, multiFile) =>
        output.writeSettledRound(commits, account, multiFile),
      seriesEvidence: async (): Promise<SeriesEvidence> => {
        const data = await readPlanRoundData(roots.roundRoot, "example")
        return {
          roundData: {
            file: "example-impl-rounds.json",
            rounds: data.implementation ?? [],
          },
          roundCommits: new Set([fixSha]),
          roundCommitTimes: new Map([
            [roundCommitKey("repo-edu", fixSha), Date.parse(commitTime)],
          ]),
          commits: [],
        }
      },
      runPhase: {
        ...base.dependencies.runPhase,
        async audit(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "audit prompt")
          currentTime += 60_000
          await writeFile(input.arguments[0], "# Audit\n")
          const done = {
            status: "finished" as const,
            sessionId: `audit-${input.reportIndex}`,
            report: {
              settling: "",
              judgedRepos: ["repo-edu" as const],
              findings:
                input.reportIndex === 2
                  ? [makeImplFinding(1, "C", "Tighten check", "developer")]
                  : [],
            },
          }
          await recorder.finish(done)
          return done
        },
        async vet(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "vet prompt")
          currentTime += 30_000
          await writeFile(input.arguments[1], "# Vet\n")
          const done = {
            status: "finished" as const,
            sessionId: `vet-${input.reportIndex}`,
            reviews: input.findings.map(({ number, tier }) => ({
              number,
              tier,
              verdict: "accept" as const,
            })),
          }
          await recorder.finish(done)
          return done
        },
        async fix(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "fix prompt")
          fixStamps = output.commitStamps()
          currentTime += 60_000
          const done = {
            status: "finished" as const,
            sessionId: "fix-1",
            settling: null,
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

  assert.equal(result.status, "finished")
  assert.equal(result.cleanAudit, false)
  // No merge ran; fix ran directly from lane 2's report.
  assert.ok(!calls.some((call) => call.phase === "merge"))
  assert.equal(fixStamps?.auditor, "gbh")
  assert.ok(fixStamps?.phases.includes("audit, vet: claude-opus-5 high"))
  assert.ok(fixStamps?.phases.includes("audit: gemini-4-neon high"))
  // Both lanes count as current reads (empty lane 1 + C-only lane 2 -> stop).
  assert.equal(result.decision?.answer, "stop")

  const stored = (await readPlanRoundData(roots.roundRoot, "example"))
    .implementation?.[0]
  assert.ok(stored)
  assert.equal(stored.merge.kind, "none")
  assert.deepEqual(stored.lanes[0].commits, [
    { repository: "repo-edu", sha: fixSha },
  ])
  assert.deepEqual(stored.lanes[1].commits, [
    { repository: "repo-edu", sha: fixSha },
  ])
  assert.equal(stored.lanes[0].judge, null)
  assert.equal(stored.lanes[0].pool, undefined)
  assert.equal(stored.lanes[1].judge?.answer, "stop")
  assert.deepEqual(stored.lanes[1].pool, pool)
})

test("parallel implementation round with 2+ non-empty lanes runs per-lane ruler, routes merge to round-merge.md, records relative finalTier and runs watch", async (t) => {
  const roots = await createTempRoots(t)
  const settings = parallelSettings()
  const plan = join(roots.activeRoot, "example.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "implementation",
    cwd: roots.repoEduRoot,
  }
  const pool = resolvedPool(settings.implementationAudit.auditors)
  const fixSha = "c".repeat(40)
  const fixRecord: LandedRecord = {
    repository: "repo-edu",
    sha: fixSha,
    subject:
      "example/impl-audit-1 abx growth-none !A1 redesign(tool-audit-round): fix shared owner bug",
    message:
      "- [A] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Shared owner bug: fix both lanes' shared cause.",
  }
  let currentTime = Date.parse("2026-12-14T12:00:00.000Z")
  const run = await multiFileRoundRun(
    {
      ...context,
      roundKind: "implementation",
      plan,
      scope: "1",
      fixer: settings.coders[0],
      fixerSource: "ready assignment",
      auditors: settings.implementationAudit.auditors,
      pool,
    },
    currentTime,
    releases,
    settings,
    "pnpm audit-round round example 1",
  )
  assert.ok(run.watch)
  assert.ok(run.slots[0].documents.ruler?.endsWith("-6-rule-1.abx.md"))
  assert.ok(run.slots[1].documents.ruler?.endsWith("-6-rule-2.abx.md"))

  const output = new RoundOutput(run, {
    clock: new RunClock(() => currentTime),
    terminal: { write() {}, status() {}, clear() {} },
  })
  const base = controlledRound()
  const calls: PhaseInput[] = []
  let mergeCall: PhaseInput<"merge"> | undefined
  let fixStamps: ReturnType<typeof output.commitStamps>
  const commitTime = new Date(currentTime + 600_000).toISOString()

  const result = await runMultiFileRound(
    {
      ...context,
      roundKind: "implementation",
      plan,
      scope: "1",
      fixer: settings.coders[0],
      fixerSource: "ready assignment",
      slots: run.slots,
      merger: run.merger,
      documents: run.documents,
      transcript: run.paths.markdown,
      watch: { file: run.watch, cacheRoot: roots.cacheRoot },
      pool,
    },
    {
      ...base.dependencies,
      readHead: async () => "3".repeat(40),
      readSteps: async () => [{ number: 1, repositories: ["repo-edu"] }],
      resolvePlan: async () => plan,
      readRecords: async (root) =>
        root === roots.repoEduRoot ? [fixRecord] : [],
      setCommitCredit: (key) => output.setCommitCredit(key),
      writeSettledRound: (commits, account, multiFile) =>
        output.writeSettledRound(commits, account, multiFile),
      glance: async () => ({ due: true, text: "due" }),
      watchEvidence: async () => ({
        evidence: "{}",
        heads: { plan: "1".repeat(40), "repo-edu": fixSha },
      }),
      writeWatchDocument: async (file, document) => {
        await writeFile(file, document)
      },
      writeWatchRecord: async () => {},
      seriesEvidence: async (): Promise<SeriesEvidence> => {
        const data = await readPlanRoundData(roots.roundRoot, "example")
        return {
          roundData: {
            file: "example-impl-rounds.json",
            rounds: data.implementation ?? [],
          },
          roundCommits: new Set([fixSha]),
          roundCommitTimes: new Map([
            [roundCommitKey("repo-edu", fixSha), Date.parse(commitTime)],
          ]),
          commits: [],
        }
      },
      runPhase: {
        ...base.dependencies.runPhase,
        async audit(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "audit prompt")
          currentTime += 60_000
          await writeFile(input.arguments[0], "# Audit\n")
          const findings =
            input.reportIndex === 1
              ? [
                  makeImplFinding(1, "B", "Shared owner bug", "developer"),
                  makeImplFinding(2, "C", "Contested cleanup", "developer"),
                ]
              : [makeImplFinding(1, "A", "Shared owner bug", "end-user")]
          const done = {
            status: "finished" as const,
            sessionId: `audit-${input.reportIndex}`,
            report: {
              settling: "",
              judgedRepos: ["repo-edu" as const],
              findings,
            },
          }
          await recorder.finish(done)
          return done
        },
        async vet(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "vet prompt")
          currentTime += 30_000
          await writeFile(input.arguments[1], "# Vet\n")
          const done = {
            status: "finished" as const,
            sessionId: `vet-${input.reportIndex}`,
            reviews: input.findings.map(({ number, tier }) => ({
              number,
              tier,
              verdict:
                input.reportIndex === 1 && number === 2
                  ? ("drop" as const)
                  : ("accept" as const),
            })),
          }
          await recorder.finish(done)
          return done
        },
        async rebut(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "rebut prompt")
          currentTime += 20_000
          await writeFile(input.arguments.at(-1) as string, "# Rebut\n")
          const done = {
            status: "finished" as const,
            sessionId: `rebut-${input.reportIndex}`,
            answers: [
              {
                number: 2,
                tier: "C" as const,
                vet: "obh",
                answer: "contest" as const,
              },
            ],
          }
          await recorder.finish(done)
          return done
        },
        async rule(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "rule prompt")
          currentTime += 20_000
          await writeFile(input.arguments.at(-2) as string, "# Rule\n")
          const done = {
            status: "finished" as const,
            sessionId: `rule-${input.reportIndex}`,
            reading: {
              sources: [plan],
              winners: [
                {
                  number: 2,
                  tier: "C" as const,
                  winner: ["obh"],
                  reason: "Drop stands.",
                  choice: null,
                },
              ],
            },
          }
          await recorder.finish(done)
          return done
        },
        async merge(input) {
          calls.push(input)
          mergeCall = input
          const recorder = await output.phase.start(input, "merge prompt")
          currentTime += 30_000
          const answer: FileAuditMergeAnswer = {
            entries: [
              {
                sources: [
                  { auditor: 1, finding: 1 },
                  { auditor: 2, finding: 1 },
                ],
                chosen: { auditor: 2, finding: 1 },
                tier: "A",
                reason: "Both reports point to the same owner fault.",
              },
              {
                sources: [{ auditor: 1, finding: 2 }],
                chosen: { auditor: 1, finding: 2 },
                tier: "C",
                reason: null,
              },
            ],
          }
          const { text, merge } = fileAuditMergeReport(
            input.target,
            input.reports,
            answer,
            input.fileAudit === true,
          )
          await writeFile(input.arguments[2], `${text}\n`)
          const done = {
            status: "finished" as const,
            sessionId: "merge-1",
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
          const done = {
            status: "finished" as const,
            sessionId: "fix-1",
            settling: null,
          }
          await recorder.finish(done)
          return done
        },
        async watch(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "watch prompt")
          currentTime += 30_000
          const done = {
            status: "finished" as const,
            sessionId: "watch-1",
            document: "# Watch\n\nGreen.\n",
            grade: "green" as const,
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

  assert.equal(result.status, "finished")
  assert.equal(result.watch, "green")
  // Merge routed to round-merge.md and received lane 1's ruler report path.
  assert.ok(mergeCall)
  assert.equal(mergeCall.fileAudit, undefined)
  assert.ok(phaseWorkflow(mergeCall).endsWith("round-merge.md"))
  assert.equal(mergeCall.arguments[1][0]?.rule, run.slots[0].documents.ruler)
  assert.equal(mergeCall.arguments[1][1]?.rule, null)
  // Fix credited the merger tag (`abx`) and listed both audits.
  assert.equal(fixStamps?.auditor, "abx")
  assert.ok(fixStamps?.phases.includes("audit, vet, rebut: claude-opus-5 high"))
  assert.ok(fixStamps?.phases.includes("audit: gemini-4-neon high"))
  assert.ok(!fixStamps?.phases.includes("merge:"))
  assert.ok(!fixStamps?.phases.includes("rule:"))

  const stored = (await readPlanRoundData(roots.roundRoot, "example"))
    .implementation?.[0]
  assert.ok(stored)
  assert.equal(stored.merge.kind, "finished")
  assert.equal(stored.merge.entry.judge !== null, true)
  assert.deepEqual(stored.merge.entry.pool, pool)
  assert.equal(stored.lanes[0].judge, null)
  assert.equal(stored.lanes[1].judge, null)
  // Lane 1 got relative finalTier "A" on finding 1 and dropped on finding 2; watch phase sits on merge entry.
  assert.equal(stored.lanes[0].findings[0]?.outcome, "kept")
  assert.equal(stored.lanes[0].findings[0]?.finalTier, "A")
  assert.equal(stored.lanes[0].findings[1]?.outcome, "dropped")
  assert.equal(stored.lanes[0].findings[1]?.finalTier, null)
  assert.equal(stored.lanes[1].findings[0]?.outcome, "kept")
  assert.equal(stored.lanes[1].findings[0]?.finalTier, null)
  assert.ok(stored.lanes[0].phases.some((p) => p.phase === "rule"))
  assert.ok(stored.merge.entry.phases.some((p) => p.phase === "watch"))
  // Because the kept merged entry of tier A joins both lanes, decideSeries requires both to re-read.
  assert.deepEqual(result.decision?.answer, pool)
})

test("parallel detailing round whose reviews drop every finding still runs merge and fix and settles all findings dropped", async (t) => {
  const roots = await createTempRoots(t)
  const settings = parallelSettings()
  const plan = join(roots.activeRoot, "example.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "planning",
    cwd: roots.planRoot,
  }
  const pool = resolvedPool(settings.planningAudit.auditors)
  const cleanFixSha = "d".repeat(40)
  const cleanFixRecord: LandedRecord = {
    repository: "plan",
    sha: cleanFixSha,
    subject:
      "example/plan-audit abx clean: record audit after all findings dropped",
    message: "All findings were dropped by panel review.",
  }
  let currentTime = Date.parse("2026-12-14T13:00:00.000Z")
  const run = await multiFileRoundRun(
    {
      ...context,
      roundKind: "planning",
      plan,
      fixer: settings.planningAudit.fixer,
      fixerSource: "audit-round planning fixer",
      auditors: settings.planningAudit.auditors,
      pool,
    },
    currentTime,
    releases,
    settings,
    "pnpm audit-round round example",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(() => currentTime),
    terminal: { write() {}, status() {}, clear() {} },
  })
  const base = controlledRound()
  const calls: PhaseInput[] = []
  const commitTime = new Date(currentTime + 300_000).toISOString()

  const result = await runMultiFileRound(
    {
      ...context,
      roundKind: "planning",
      plan,
      fixer: settings.planningAudit.fixer,
      fixerSource: "audit-round planning fixer",
      slots: run.slots,
      merger: run.merger,
      documents: run.documents,
      transcript: run.paths.markdown,
      watch: null,
      pool,
    },
    {
      ...base.dependencies,
      readHead: async () => "4".repeat(40),
      resolvePlan: async () => plan,
      readRecords: async (root) =>
        root === roots.planRoot ? [cleanFixRecord] : [],
      setCommitCredit: (key) => output.setCommitCredit(key),
      writeSettledRound: (commits, account, multiFile) =>
        output.writeSettledRound(commits, account, multiFile),
      seriesEvidence: async (): Promise<SeriesEvidence> => {
        const data = await readPlanRoundData(roots.roundRoot, "example")
        return {
          roundData: {
            file: "example-plan-rounds.json",
            rounds: data.planning ?? [],
          },
          roundCommits: new Set([cleanFixSha]),
          roundCommitTimes: new Map([
            [roundCommitKey("plan", cleanFixSha), Date.parse(commitTime)],
          ]),
          commits: [],
        }
      },
      runPhase: {
        ...base.dependencies.runPhase,
        async audit(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "audit prompt")
          currentTime += 60_000
          await writeFile(input.arguments[0], "# Audit\n")
          const done = {
            status: "finished" as const,
            sessionId: `audit-${input.reportIndex}`,
            report: {
              settling: "",
              judgedRepos: ["plan" as const],
              findings: [makePlanFinding(1, "B", "False alarm")],
            },
          }
          await recorder.finish(done)
          return done
        },
        async vet(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "vet prompt")
          currentTime += 20_000
          await writeFile(input.arguments[1], "# Vet\n")
          const done = {
            status: "finished" as const,
            sessionId: `vet-${input.reportIndex}`,
            reviews: [
              { number: 1, tier: "B" as const, verdict: "drop" as const },
            ],
          }
          await recorder.finish(done)
          return done
        },
        async rebut(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "rebut prompt")
          currentTime += 20_000
          await writeFile(input.arguments.at(-1) as string, "# Rebut\n")
          const done = {
            status: "finished" as const,
            sessionId: `rebut-${input.reportIndex}`,
            answers: [
              {
                number: 1,
                tier: "B" as const,
                vet: "abh",
                answer: "agree" as const,
              },
            ],
          }
          await recorder.finish(done)
          return done
        },
        async merge(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "merge prompt")
          currentTime += 20_000
          const { text, merge } = fileAuditMergeReport(
            input.target,
            input.reports,
            {
              entries: [
                {
                  sources: [
                    { auditor: 1, finding: 1 },
                    { auditor: 2, finding: 1 },
                  ],
                  chosen: { auditor: 1, finding: 1 },
                  tier: "B",
                  reason: "Both reports raised the same dropped item.",
                },
              ],
            },
            false,
          )
          await writeFile(input.arguments[2], `${text}\n`)
          const done = {
            status: "finished" as const,
            sessionId: "merge-1",
            merge,
          }
          await recorder.finish(done)
          return done
        },
        async fix(input) {
          calls.push(input)
          const recorder = await output.phase.start(input, "fix prompt")
          currentTime += 30_000
          const done = {
            status: "finished" as const,
            sessionId: "fix-1",
            settling: null,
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

  assert.equal(result.status, "finished")
  assert.equal(result.cleanAudit, false)
  assert.ok(calls.some((call) => call.phase === "merge"))
  assert.ok(calls.some((call) => call.phase === "fix"))
  assert.equal(result.decision?.answer, "ready")

  const stored = (await readPlanRoundData(roots.roundRoot, "example"))
    .planning?.[0]
  assert.ok(stored)
  assert.equal(stored.merge.kind, "finished")
  assert.equal(stored.merge.entry.findings[0]?.outcome, "dropped")
  assert.equal(stored.lanes[0].findings[0]?.outcome, "dropped")
  assert.equal(stored.lanes[1].findings[0]?.outcome, "dropped")
})

test("a fault dropped by one lane's ruler and kept by another lane's review asks for a user choice and hides the superseded ruler winner from fix", async (t) => {
  const roots = await createTempRoots(t)
  const settings = parallelSettings()
  const plan = join(roots.activeRoot, "example.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "planning",
    cwd: roots.planRoot,
  }
  const fixSha = "e".repeat(40)
  const fixRecord: LandedRecord = {
    repository: "plan",
    sha: fixSha,
    subject: "example/plan-audit abx growth-none c1: keep disputed rule",
    message:
      "- C [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Disputed rule: keep per user choice.",
  }
  let currentTime = Date.parse("2026-12-14T14:00:00.000Z")
  const run = await multiFileRoundRun(
    {
      ...context,
      roundKind: "planning",
      plan,
      fixer: settings.planningAudit.fixer,
      fixerSource: "audit-round planning fixer",
      auditors: settings.planningAudit.auditors,
    },
    currentTime,
    releases,
    settings,
    "pnpm audit-round round example",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(() => currentTime),
    terminal: { write() {}, status() {}, clear() {} },
  })
  const base = controlledRound()
  const rulingRequests: RulingRequest[] = []
  let fixInput: PhaseInput<"fix"> | undefined

  const result = await runMultiFileRound(
    {
      ...context,
      roundKind: "planning",
      plan,
      fixer: settings.planningAudit.fixer,
      fixerSource: "audit-round planning fixer",
      slots: run.slots,
      merger: run.merger,
      documents: run.documents,
      transcript: run.paths.markdown,
      watch: null,
    },
    {
      ...base.dependencies,
      readHead: async () => "5".repeat(40),
      resolvePlan: async () => plan,
      readRecords: async (root) => (root === roots.planRoot ? [fixRecord] : []),
      setCommitCredit: (key) => output.setCommitCredit(key),
      writeSettledRound: (commits, account, multiFile) =>
        output.writeSettledRound(commits, account, multiFile),
      requestRuling: async (request): Promise<RulingInput> => {
        rulingRequests.push(request)
        return {
          rulings: [],
          choices: [{ finding: 1, choice: "Keep and apply the rule." }],
          reply: "",
        }
      },
      runPhase: {
        ...base.dependencies.runPhase,
        async audit(input) {
          const recorder = await output.phase.start(input, "audit prompt")
          currentTime += 30_000
          await writeFile(input.arguments[0], "# Audit\n")
          const done = {
            status: "finished" as const,
            sessionId: `audit-${input.reportIndex}`,
            report: {
              settling: "",
              judgedRepos: ["plan" as const],
              findings: [makePlanFinding(1, "C", "Disputed rule")],
            },
          }
          await recorder.finish(done)
          return done
        },
        async vet(input) {
          const recorder = await output.phase.start(input, "vet prompt")
          currentTime += 20_000
          await writeFile(input.arguments[1], "# Vet\n")
          const done = {
            status: "finished" as const,
            sessionId: `vet-${input.reportIndex}`,
            reviews: [
              {
                number: 1,
                tier: "C" as const,
                verdict:
                  input.reportIndex === 1
                    ? ("drop" as const)
                    : ("accept" as const),
              },
            ],
          }
          await recorder.finish(done)
          return done
        },
        async rebut(input) {
          const recorder = await output.phase.start(input, "rebut prompt")
          currentTime += 20_000
          await writeFile(input.arguments.at(-1) as string, "# Rebut\n")
          const done = {
            status: "finished" as const,
            sessionId: "rebut-1",
            answers: [
              {
                number: 1,
                tier: "C" as const,
                vet: "abh",
                answer: "contest" as const,
              },
            ],
          }
          await recorder.finish(done)
          return done
        },
        async rule(input) {
          const recorder = await output.phase.start(input, "rule prompt")
          currentTime += 20_000
          await writeFile(input.arguments.at(-2) as string, "# Rule\n")
          const done = {
            status: "finished" as const,
            sessionId: "rule-1",
            reading: {
              sources: [plan],
              winners: [
                {
                  number: 1,
                  tier: "C" as const,
                  winner: ["abh"],
                  reason: "Lane 1 ruler drops the C finding.",
                  choice: null,
                },
              ],
            },
          }
          await recorder.finish(done)
          return done
        },
        async merge(input) {
          const recorder = await output.phase.start(input, "merge prompt")
          currentTime += 20_000
          const { text, merge } = fileAuditMergeReport(
            input.target,
            input.reports,
            {
              entries: [
                {
                  sources: [
                    { auditor: 1, finding: 1 },
                    { auditor: 2, finding: 1 },
                  ],
                  chosen: { auditor: 2, finding: 1 },
                  tier: "C",
                  reason: "Both reports name the same rule gap in Decisions.",
                },
              ],
            },
            false,
          )
          await writeFile(input.arguments[2], `${text}\n`)
          const done = {
            status: "finished" as const,
            sessionId: "merge-1",
            merge,
          }
          await recorder.finish(done)
          return done
        },
        async fix(input) {
          fixInput = input
          const recorder = await output.phase.start(input, "fix prompt")
          currentTime += 30_000
          const done = {
            status: "finished" as const,
            sessionId: "fix-1",
            settling: null,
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

  assert.equal(result.status, "finished")
  // The wait asked for the keep-and-drop choice even though lane 1's ruler stored a winner.
  assert.equal(rulingRequests.length, 1)
  assert.deepEqual(rulingRequests[0]?.questions, [
    { finding: 1, needs: "choice" },
  ])
  // Fix received the user's choice and NO conflicting ruler winner in contests.
  assert.ok(fixInput)
  const contestArg = fixInput.arguments.find(
    (arg) => typeof arg === "object" && "contests" in arg,
  )
  const choiceArg = fixInput.arguments.find(
    (arg) => typeof arg === "object" && "choices" in arg,
  )
  assert.equal(contestArg, undefined)
  assert.deepEqual(choiceArg, {
    choices: [{ finding: 1, choice: "Keep and apply the rule." }],
  })

  // Also check unit level: a user winner on lane 2 overrides a lane 1 ruler winner in mergedContestScope.
  const groups = [
    {
      number: 1,
      sources: [
        { auditor: 1, finding: 1 },
        { auditor: 2, finding: 1 },
      ],
      chosen: { auditor: 2, finding: 1 },
      reason: "Same cause.",
    },
  ]
  const byReport = new Map<number, readonly RoundFinding[]>([
    [
      1,
      [
        {
          ...makePlanFinding(1, "C", "Disputed rule"),
          reviews: [{ vet: "abh", verdict: "drop", answer: "contest" }],
          ruling: {
            winner: ["abh"],
            reason: "Ruler dropped lane 1.",
            namedBy: "ruler",
          },
          outcome: null,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
    ],
    [
      2,
      [
        {
          ...makePlanFinding(1, "B", "Disputed rule"),
          reviews: [{ vet: "abh", verdict: "drop", answer: "contest" }],
          ruling: {
            winner: "report",
            reason: "User kept lane 2.",
            namedBy: "user",
          },
          outcome: null,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
    ],
  ])
  assert.deepEqual(mergedRulingQuestions(groups, byReport, ["abh"]), [])
  assert.deepEqual(mergedContestScope(groups, byReport), {
    contests: [
      {
        finding: 1,
        winner: "report",
        reason: "User kept lane 2.",
      },
    ],
  })

  // When the two disputed findings had different panels, the user's winner keeps its `source`
  // while lane 1's superseded ruler winner stays out.
  const twoPanelOpen = new Map<number, readonly RoundFinding[]>([
    [
      1,
      [
        {
          ...makeImplFinding(1, "C", "Disputed rule", "developer"),
          reviews: [{ vet: "obh", verdict: "drop", answer: "contest" }],
          ruling: {
            winner: ["obh"],
            reason: "Ruler dropped lane 1.",
            namedBy: "ruler",
          },
          outcome: null,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
    ],
    [
      2,
      [
        {
          ...makeImplFinding(1, "B", "Disputed rule", "developer"),
          reviews: [{ vet: "abh", verdict: "drop", answer: "contest" }],
          outcome: null,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
    ],
  ])
  assert.deepEqual(
    mergedRulingQuestions(groups, twoPanelOpen, ["obh", "abh"]),
    [
      {
        finding: 1,
        source: { auditor: 2, finding: 1 },
        needs: "winner",
        panel: ["abh"],
      },
    ],
  )
  const twoPanelResolved = applyMergedWinners(groups, twoPanelOpen, [
    {
      finding: 1,
      source: { auditor: 2, finding: 1 },
      winner: "report",
      reason: "User kept lane 2.",
    },
  ])
  assert.deepEqual(
    mergedRulingQuestions(groups, twoPanelResolved, ["obh", "abh"]),
    [],
  )
  assert.deepEqual(mergedContestScope(groups, twoPanelResolved), {
    contests: [
      {
        finding: 1,
        source: { auditor: 2, finding: 1 },
        winner: "report",
        reason: "User kept lane 2.",
      },
    ],
  })
})

test("a lane ruler's neither winner without an open choice counts as kept in merge and wait", async (t) => {
  const roots = await createTempRoots(t)
  const settings = parallelSettings()
  const plan = join(roots.activeRoot, "example.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "planning",
    cwd: roots.planRoot,
  }
  const fixSha = "9".repeat(40)
  const fixRecord: LandedRecord = {
    repository: "plan",
    sha: fixSha,
    subject:
      "example/plan-audit abx growth-none c1: apply third wording per ruler",
    message:
      "- C [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Disputed rule: apply third wording.",
  }
  let currentTime = Date.parse("2026-12-14T14:30:00.000Z")
  const run = await multiFileRoundRun(
    {
      ...context,
      roundKind: "planning",
      plan,
      fixer: settings.planningAudit.fixer,
      fixerSource: "audit-round planning fixer",
      auditors: settings.planningAudit.auditors,
    },
    currentTime,
    releases,
    settings,
    "pnpm audit-round round example",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(() => currentTime),
    terminal: { write() {}, status() {}, clear() {} },
  })
  const base = controlledRound()
  const rulingRequests: RulingRequest[] = []
  let fixInput: PhaseInput<"fix"> | undefined

  const result = await runMultiFileRound(
    {
      ...context,
      roundKind: "planning",
      plan,
      fixer: settings.planningAudit.fixer,
      fixerSource: "audit-round planning fixer",
      slots: run.slots,
      merger: run.merger,
      documents: run.documents,
      transcript: run.paths.markdown,
      watch: null,
    },
    {
      ...base.dependencies,
      readHead: async () => "6".repeat(40),
      resolvePlan: async () => plan,
      readRecords: async (root) => (root === roots.planRoot ? [fixRecord] : []),
      setCommitCredit: (key) => output.setCommitCredit(key),
      writeSettledRound: (commits, account, multiFile) =>
        output.writeSettledRound(commits, account, multiFile),
      requestRuling: async (request): Promise<RulingInput> => {
        rulingRequests.push(request)
        throw new Error("Unexpected ruling wait")
      },
      runPhase: {
        ...base.dependencies.runPhase,
        async audit(input) {
          const recorder = await output.phase.start(input, "audit prompt")
          currentTime += 30_000
          await writeFile(input.arguments[0], "# Audit\n")
          const done = {
            status: "finished" as const,
            sessionId: `audit-${input.reportIndex}`,
            report: {
              settling: "",
              judgedRepos: ["plan" as const],
              findings: [makePlanFinding(1, "C", "Disputed rule")],
            },
          }
          await recorder.finish(done)
          return done
        },
        async vet(input) {
          const recorder = await output.phase.start(input, "vet prompt")
          currentTime += 20_000
          await writeFile(input.arguments[1], "# Vet\n")
          const done = {
            status: "finished" as const,
            sessionId: `vet-${input.reportIndex}`,
            reviews: [
              {
                number: 1,
                tier: "C" as const,
                verdict:
                  input.reportIndex === 1
                    ? ("drop" as const)
                    : ("accept" as const),
              },
            ],
          }
          await recorder.finish(done)
          return done
        },
        async rebut(input) {
          const recorder = await output.phase.start(input, "rebut prompt")
          currentTime += 20_000
          await writeFile(input.arguments.at(-1) as string, "# Rebut\n")
          const done = {
            status: "finished" as const,
            sessionId: "rebut-1",
            answers: [
              {
                number: 1,
                tier: "C" as const,
                vet: "abh",
                answer: "contest" as const,
              },
            ],
          }
          await recorder.finish(done)
          return done
        },
        async rule(input) {
          const recorder = await output.phase.start(input, "rule prompt")
          currentTime += 20_000
          await writeFile(input.arguments.at(-2) as string, "# Rule\n")
          const done = {
            status: "finished" as const,
            sessionId: "rule-1",
            reading: {
              sources: [plan],
              winners: [
                {
                  number: 1,
                  tier: "C" as const,
                  winner: "neither" as const,
                  reason: "Keep the rule and apply the third wording.",
                  choice: null,
                },
              ],
            },
          }
          await recorder.finish(done)
          return done
        },
        async merge(input) {
          const recorder = await output.phase.start(input, "merge prompt")
          currentTime += 20_000
          const sharedSources = [
            { auditor: 1, finding: 1 },
            { auditor: 2, finding: 1 },
          ]
          // Merge accepts either the other kept lane or the ruler's `neither` finding as chosen source.
          fileAuditMergeReport(
            input.target,
            input.reports,
            {
              entries: [
                {
                  sources: sharedSources,
                  chosen: { auditor: 2, finding: 1 },
                  tier: "C",
                  reason: "Both reports name the same rule gap in Decisions.",
                },
              ],
            },
            false,
          )
          const { text, merge } = fileAuditMergeReport(
            input.target,
            input.reports,
            {
              entries: [
                {
                  sources: sharedSources,
                  chosen: { auditor: 1, finding: 1 },
                  tier: "C",
                  reason: "Both reports name the same rule gap in Decisions.",
                },
              ],
            },
            false,
          )
          await writeFile(input.arguments[2], `${text}\n`)
          const done = {
            status: "finished" as const,
            sessionId: "merge-1",
            merge,
          }
          await recorder.finish(done)
          return done
        },
        async fix(input) {
          fixInput = input
          const recorder = await output.phase.start(input, "fix prompt")
          currentTime += 30_000
          const done = {
            status: "finished" as const,
            sessionId: "fix-1",
            settling: null,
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

  assert.equal(result.status, "finished")
  assert.equal(rulingRequests.length, 0)
  assert.ok(fixInput)
  const contestArg = fixInput.arguments.find(
    (arg) => typeof arg === "object" && "contests" in arg,
  )
  const choiceArg = fixInput.arguments.find(
    (arg) => typeof arg === "object" && "choices" in arg,
  )
  assert.deepEqual(contestArg, {
    contests: [
      {
        finding: 1,
        winner: "neither",
        reason: "Keep the rule and apply the third wording.",
      },
    ],
  })
  assert.equal(choiceArg, undefined)

  const stored = (await readPlanRoundData(roots.roundRoot, "example"))
    .planning?.[0]
  assert.ok(stored)
  assert.equal(stored.merge.kind, "finished")
  assert.equal(stored.lanes[0].findings[0]?.outcome, "kept")
  assert.equal(stored.lanes[1].findings[0]?.outcome, "kept")
})

test("interrupted multi-lane resume recovers from lane failure, failed merge, landed commit fix failure and settled post-fix failure", async (t) => {
  const roots = await createTempRoots(t)
  const settings = parallelSettings()
  const context: RoundContext = {
    ...roots,
    roundKind: "implementation",
    cwd: roots.repoEduRoot,
  }
  const commitSha = "1".repeat(40)
  const group: CommitGroup = {
    repository: "repo-edu",
    references: [commitSha],
    startingHead: commitSha,
    commits: [commitSha],
    shortReferences: [commitSha.slice(0, 6)],
  }
  const target: CommitTarget = {
    roundKind: "implementation",
    originalGroups: [group],
    groups: [group],
  }
  const pool = resolvedPool(settings.implementationAudit.auditors)
  const label = targetLabel(target)
  const partialSha = "f".repeat(40)
  const partialRecord: LandedRecord = {
    repository: "repo-edu",
    sha: partialSha,
    subject: `${label}/commit-audit abx growth-none !A1 redesign(tool-audit-round): fix shared bug`,
    message:
      "- [A] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Fix shared bug: resolve root cause.",
  }
  let currentTime = Date.parse("2026-12-14T15:00:00.000Z")

  const runAttempt = async (options: {
    readonly failLane2Audit?: boolean
    readonly failLane2Vet?: boolean
    readonly failMerge?: boolean
    readonly failFixAfterCommit?: boolean
    readonly failSeriesDecision?: boolean
    readonly landedNow?: readonly LandedRecord[]
  }) => {
    const run = await multiFileRoundRun(
      {
        ...context,
        ...target,
        fixer: settings.coders[0],
        fixerSource: "audit-round coders",
        auditors: settings.implementationAudit.auditors,
        pool,
      },
      currentTime,
      releases,
      settings,
      `pnpm audit-round round-commits ${commitSha.slice(0, 6)}`,
    )
    const output = new RoundOutput(run, {
      clock: new RunClock(() => currentTime),
      terminal: { write() {}, status() {}, clear() {} },
    })
    const base = controlledRound()
    const phasesRan: string[] = []
    const commitTime = new Date(currentTime + 600_000).toISOString()

    const result = await runMultiFileRound(
      {
        ...context,
        ...run.setup,
        slots: run.slots,
        merger: run.merger,
        documents: run.documents,
        transcript: run.paths.markdown,
        watch: null,
        pool,
        ...(run.stored === undefined ? {} : { stored: run.stored }),
        ...(run.storedMerge === undefined
          ? {}
          : { storedMerge: run.storedMerge }),
      },
      {
        ...base.dependencies,
        readHead: async () => commitSha,
        fileExists: async (file) => {
          try {
            return (await stat(file)).isFile()
          } catch {
            return false
          }
        },
        readRecords: async (root) =>
          root === roots.repoEduRoot ? (options.landedNow ?? []) : [],
        readRecord: async (_root, sha) => {
          assert.equal(sha, partialSha)
          return partialRecord
        },
        setCommitCredit: (key) => output.setCommitCredit(key),
        writeSettledRound: (commits, account, multiFile) =>
          output.writeSettledRound(commits, account, multiFile),
        seriesEvidence: async (): Promise<SeriesEvidence> => {
          if (options.failSeriesDecision) {
            throw new Error("Transient Git read error")
          }
          const rounds = await readSeriesRoundData(roots, label)
          return {
            roundData: { file: `${label}-rounds.json`, rounds },
            roundCommits: new Set([partialSha]),
            roundCommitTimes: new Map([
              [roundCommitKey("repo-edu", partialSha), Date.parse(commitTime)],
            ]),
            commits: [],
          }
        },
        runPhase: {
          ...base.dependencies.runPhase,
          async audit(input) {
            phasesRan.push(`audit:${input.reportIndex}`)
            const recorder = await output.phase.start(input, "audit prompt")
            currentTime += 30_000
            if (options.failLane2Audit && input.reportIndex === 2) {
              const failed = {
                status: "failed" as const,
                sessionId: "audit-2",
                reason: "Lane 2 timed out",
              }
              await recorder.finish(failed)
              return failed
            }
            await writeFile(input.arguments[0], "# Audit\n")
            const findings =
              input.reportIndex === 1
                ? [
                    makeImplFinding(1, "B", "Shared bug"),
                    makeImplFinding(2, "C", "Contested C"),
                  ]
                : [makeImplFinding(1, "A", "Shared bug")]
            const done = {
              status: "finished" as const,
              sessionId: `audit-${input.reportIndex}`,
              report: {
                settling: "",
                judgedRepos: ["repo-edu" as const],
                findings,
              },
            }
            await recorder.finish(done)
            return done
          },
          async vet(input) {
            phasesRan.push(`vet:${input.reportIndex}`)
            const recorder = await output.phase.start(input, "vet prompt")
            currentTime += 20_000
            if (options.failLane2Vet && input.reportIndex === 2) {
              const failed = {
                status: "failed" as const,
                sessionId: "vet-2",
                reason: "Lane 2 vet timed out",
              }
              await recorder.finish(failed)
              return failed
            }
            await writeFile(input.arguments[1], "# Vet\n")
            const done = {
              status: "finished" as const,
              sessionId: `vet-${input.reportIndex}`,
              reviews: input.findings.map(({ number, tier }) => ({
                number,
                tier,
                verdict:
                  input.reportIndex === 1 && number === 2
                    ? ("drop" as const)
                    : ("accept" as const),
              })),
            }
            await recorder.finish(done)
            return done
          },
          async rebut(input) {
            phasesRan.push(`rebut:${input.reportIndex}`)
            const recorder = await output.phase.start(input, "rebut prompt")
            currentTime += 20_000
            await writeFile(input.arguments.at(-1) as string, "# Rebut\n")
            const done = {
              status: "finished" as const,
              sessionId: `rebut-${input.reportIndex}`,
              answers: [
                {
                  number: 2,
                  tier: "C" as const,
                  vet: "obh",
                  answer: "contest" as const,
                },
              ],
            }
            await recorder.finish(done)
            return done
          },
          async rule(input) {
            phasesRan.push(`rule:${input.reportIndex}`)
            const recorder = await output.phase.start(input, "rule prompt")
            currentTime += 20_000
            await writeFile(input.arguments.at(-2) as string, "# Rule\n")
            const done = {
              status: "finished" as const,
              sessionId: `rule-${input.reportIndex}`,
              reading: {
                sources: [join(roots.repoEduRoot, "src/index.ts")],
                winners: [
                  {
                    number: 2,
                    tier: "C" as const,
                    winner: ["obh"],
                    reason: "Drop stands.",
                    choice: null,
                  },
                ],
              },
            }
            await recorder.finish(done)
            return done
          },
          async merge(input) {
            phasesRan.push("merge")
            const recorder = await output.phase.start(input, "merge prompt")
            currentTime += 20_000
            if (options.failMerge) {
              const failed = {
                status: "failed" as const,
                sessionId: "merge-1",
                reason: "Merge crashed",
              }
              await recorder.finish(failed)
              return failed
            }
            const { text, merge } = fileAuditMergeReport(
              input.target,
              input.reports,
              {
                entries: [
                  {
                    sources: [
                      { auditor: 1, finding: 1 },
                      { auditor: 2, finding: 1 },
                    ],
                    chosen: { auditor: 2, finding: 1 },
                    tier: "A",
                    reason: "Same root cause in src/index.ts:10.",
                  },
                  {
                    sources: [{ auditor: 1, finding: 2 }],
                    chosen: { auditor: 1, finding: 2 },
                    tier: "C",
                    reason: null,
                  },
                ],
              },
              false,
            )
            await writeFile(input.arguments[2], `${text}\n`)
            const done = {
              status: "finished" as const,
              sessionId: "merge-1",
              merge,
            }
            await recorder.finish(done)
            return done
          },
          async fix(input) {
            phasesRan.push("fix")
            const recorder = await output.phase.start(input, "fix prompt")
            currentTime += 30_000
            if (options.failFixAfterCommit) {
              const failed = {
                status: "failed" as const,
                sessionId: "fix-1",
                reason: "Fix failed after landing commit",
              }
              await recorder.finish(failed)
              return failed
            }
            const done = {
              status: "finished" as const,
              sessionId: "fix-1",
              settling: null,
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
    return { run, result, phasesRan }
  }

  // Attempt 1: lane 1 completes (audit -> vet -> rebut -> rule); lane 2 fails in audit.
  // Partial-audit stop does NOT continue; next run opens fresh round 2.
  const a1 = await runAttempt({ failLane2Audit: true })
  assert.equal(a1.result.status, "failed")
  assert.equal(await latestStoppedRoundKind({ ...context, ...target }), "none")

  // Attempt 2: opens fresh round 2 (both audits run); lane 1 finishes review, lane 2 finishes audit then fails in vet.
  const a2 = await runAttempt({ failLane2Vet: true })
  assert.equal(a2.result.status, "failed")
  assert.equal(a2.run.continuedSummary, null)
  assert.equal(a2.run.multiFileData?.round, 2)
  assert.ok(a2.phasesRan.includes("audit:1"))
  assert.ok(a2.phasesRan.includes("audit:2"))
  assert.equal(await latestStoppedRoundKind({ ...context, ...target }), "multi")

  // Attempt 3: continues round 2 (both audits kept, lane 1 keeps vet/rebut/rule); lane 2 reruns vet; merge fails.
  const a3 = await runAttempt({ failMerge: true })
  assert.equal(a3.result.status, "failed")
  assert.deepEqual(a3.run.continuedSummary, {
    round: 2,
    status: "failed",
    reports: 2,
  })
  assert.ok(!a3.phasesRan.includes("audit:1"))
  assert.ok(!a3.phasesRan.includes("audit:2"))
  assert.ok(!a3.phasesRan.includes("rule:1"))
  assert.ok(a3.phasesRan.includes("vet:2"))
  assert.ok(a3.phasesRan.includes("merge"))
  const afterMergeFail = (await readSeriesRoundData(roots, label))[1]
  assert.equal(afterMergeFail.merge.kind, "failed")
  assert.equal(afterMergeFail.effectiveFindings, null)

  // Attempt 4: both lanes kept; merge reruns and succeeds; fix lands commit then fails.
  const a4 = await runAttempt({
    failFixAfterCommit: true,
    landedNow: [partialRecord],
  })
  assert.equal(a4.result.status, "failed")
  assert.deepEqual(a4.phasesRan, ["merge", "fix"])
  const afterFixFail = (await readSeriesRoundData(roots, label))[1]
  assert.equal(afterFixFail.merge.kind, "finished")
  assert.equal(settledMultiRound(afterFixFail), false)
  assert.deepEqual(afterFixFail.merge.entry.commits, [
    { repository: "repo-edu", sha: partialSha },
  ])

  // Verify missing ruler report refuses continuation while landed commit cites merged numbering.
  const rulerPath = a4.run.slots[0].documents.ruler as string
  await rm(rulerPath)
  await assert.rejects(
    () =>
      multiFileRoundRun(
        {
          ...context,
          ...target,
          fixer: settings.coders[0],
          fixerSource: "audit-round coders",
          auditors: settings.implementationAudit.auditors,
          pool,
        },
        currentTime,
        releases,
        settings,
        `pnpm audit-round round-commits ${commitSha.slice(0, 6)}`,
      ),
    /saved ruler report .* is missing/,
  )
  await writeFile(rulerPath, "# Rule\n")

  // Attempt 5: merge is reused, fresh fix sees landed commit and finishes, then seriesDecision fails!
  const a5 = await runAttempt({ failSeriesDecision: true })
  assert.equal(a5.result.status, "failed")
  assert.deepEqual(a5.phasesRan, ["fix"])
  const afterSettledFail = (await readSeriesRoundData(roots, label))[1]
  assert.equal(settledMultiRound(afterSettledFail), true)

  // Attempt 6: settled multi-lane round skips audit/vet/rebut/rule/merge/fix and finishes at decideSeries!
  const a6 = await runAttempt({})
  assert.equal(a6.result.status, "finished")
  assert.deepEqual(a6.phasesRan, [])
  assert.deepEqual(a6.result.decision?.answer, pool)
  const finalStored = (await readSeriesRoundData(roots, label))[1]
  assert.equal(finalStored.status, "finished")
  assert.equal(finalStored.merge.kind, "finished")
  assert.ok(finalStored.merge.entry.phases.some((p) => p.phase === "merge"))
  assert.ok(finalStored.merge.entry.phases.some((p) => p.phase === "fix"))
  assert.deepEqual(
    decideSeries(
      {
        roundData: { file: `${label}-rounds.json`, rounds: [finalStored] },
        roundCommits: new Set([partialSha]),
        roundCommitTimes: new Map([
          [
            roundCommitKey("repo-edu", partialSha),
            Date.parse("2026-12-14T15:30:00.000Z"),
          ],
        ]),
        commits: [],
      },
      { target: label, round: 2 },
      pool,
    ).answer,
    pool,
  )
})

test("partial-audit stop on a planning round opens a fresh round on the current plan head", async (t) => {
  const f = await modelFixture(t)
  const roots = f.runtime
  const settings = parallelSettings()
  settings.planningAudit.auditors = [
    { assistant: "claude", model: "opus", effort: "xhigh" },
    { assistant: "gemini", model: "gemini-4-neon", effort: "xhigh" },
  ]
  const plan = join(roots.activeRoot, "example.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "planning",
    cwd: roots.planRoot,
  }
  const head1 = "1".repeat(40)
  const head2 = "2".repeat(40)
  const fixSha = "a".repeat(40)
  const fixRecord: LandedRecord = {
    repository: "plan",
    sha: fixSha,
    subject: "example/plan-audit gbx growth-none c1: fix lane 2 issue",
    message:
      "- C [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Lane 2 issue: apply fix.",
  }
  let currentTime = Date.parse("2026-12-14T16:00:00.000Z")

  const runAttempt = async (options: {
    readonly head: string
    readonly failLane2?: boolean
  }) => {
    const run = await multiFileRoundRun(
      {
        ...context,
        roundKind: "planning",
        plan,
        fixer: settings.planningAudit.fixer,
        fixerSource: "audit-round planning fixer",
        auditors: settings.planningAudit.auditors,
      },
      currentTime,
      releases,
      settings,
      "pnpm audit-round round example",
    )
    const output = new RoundOutput(run, {
      clock: new RunClock(() => currentTime),
      terminal: { write() {}, status() {}, clear() {} },
    })
    const base = controlledRound()
    const result = await runMultiFileRound(
      {
        ...context,
        ...run.setup,
        slots: run.slots,
        merger: run.merger,
        documents: run.documents,
        transcript: run.paths.markdown,
        watch: null,
        ...(run.stored === undefined ? {} : { stored: run.stored }),
        ...(run.storedMerge === undefined
          ? {}
          : { storedMerge: run.storedMerge }),
      },
      {
        ...base.dependencies,
        readHead: async () => options.head,
        resolvePlan: async () => plan,
        fileExists: async (file) => {
          try {
            return (await stat(file)).isFile()
          } catch {
            return false
          }
        },
        readRecords: async (root) =>
          root === roots.planRoot ? [fixRecord] : [],
        setCommitCredit: (key) => output.setCommitCredit(key),
        writeSettledRound: (commits, account, multiFile) =>
          output.writeSettledRound(commits, account, multiFile),
        runPhase: {
          ...base.dependencies.runPhase,
          async audit(input) {
            const recorder = await output.phase.start(input, "audit prompt")
            currentTime += 30_000
            if (options.failLane2 && input.reportIndex === 2) {
              const failed = {
                status: "failed" as const,
                sessionId: "audit-2",
                reason: "Lane 2 failed",
              }
              await recorder.finish(failed)
              return failed
            }
            await writeFile(input.arguments[0], "# Audit\n")
            const done = {
              status: "finished" as const,
              sessionId: `audit-${input.reportIndex}`,
              report: {
                settling: "",
                judgedRepos: ["plan" as const],
                findings:
                  input.reportIndex === 2
                    ? [makePlanFinding(1, "C", "Lane 2 issue")]
                    : [],
              },
            }
            await recorder.finish(done)
            return done
          },
          async vet(input) {
            const recorder = await output.phase.start(input, "vet prompt")
            currentTime += 10_000
            await writeFile(input.arguments[1], "# Vet\n")
            const done = {
              status: "finished" as const,
              sessionId: `vet-${input.reportIndex}`,
              reviews: input.findings.map(({ number, tier }) => ({
                number,
                tier,
                verdict: "accept" as const,
              })),
            }
            await recorder.finish(done)
            return done
          },
          async fix(input) {
            const recorder = await output.phase.start(input, "fix prompt")
            currentTime += 20_000
            const done = {
              status: "finished" as const,
              sessionId: "fix-1",
              settling: null,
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
    return { run, result }
  }

  // Attempt 1: lane 1 audits head1 cleanly, lane 2 fails.
  const first = await runAttempt({ head: head1, failLane2: true })
  assert.equal(first.result.status, "failed")

  // Attempt 2: plan moved to head2 before rerun; partial-audit stop opens fresh round 2 so both lanes read head2.
  const second = await runAttempt({ head: head2 })
  assert.equal(second.result.status, "finished")
  assert.equal(second.run.continuedSummary, null)
  assert.equal(second.run.multiFileData?.round, 2)

  const planning = (await readPlanRoundData(roots.roundRoot, "example"))
    .planning
  assert.equal(planning?.length, 2)
  assert.equal(planning?.[0]?.status, "failed")
  const stored = planning?.[1]
  assert.ok(stored)
  assert.deepEqual(stored.lanes[0].auditedHeads, [
    { repository: "plan", head: head2 },
  ])
  assert.deepEqual(stored.lanes[1].auditedHeads, [
    { repository: "plan", head: head2 },
  ])
  assert.equal(
    stored.lanes[0].planHash,
    createHash("sha256").update(plan).digest("hex"),
  )
  assert.equal(stored.lanes[1].planHash, stored.lanes[0].planHash)

  const evidence = await readModelEvidence(roots)
  assert.equal(evidence.pairedAuditors.length, 1)
  assert.equal(evidence.auditors.size, 2)
})

test("partial-audit stop on a Repo Edu-only parallel implementation round opens a fresh round on the updated plan text", async (t) => {
  const f = await modelFixture(t)
  const roots = f.runtime
  const settings = parallelSettings()
  settings.implementationAudit.auditors = [
    { assistant: "claude", model: "opus", effort: "xhigh" },
    { assistant: "gemini", model: "gemini-4-neon", effort: "xhigh" },
  ]
  const plan = join(roots.activeRoot, "example.md")
  const planV1 = "# Example\nRequirement v1\n"
  const planV2 = "# Example\nRequirement v2\n"
  await writeFile(plan, planV1)
  const context: RoundContext = {
    ...roots,
    roundKind: "implementation",
    cwd: roots.repoEduRoot,
  }
  const repoHead = "3".repeat(40)
  const fixSha = "b".repeat(40)
  const fixRecord: LandedRecord = {
    repository: "repo-edu",
    sha: fixSha,
    subject:
      "example/impl-audit-1 gbx growth-none c1 fix(audit-round): fix lane 2 issue",
    message:
      "- [C] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Lane 2 issue: apply fix.",
  }
  let currentTime = Date.parse("2026-12-14T16:30:00.000Z")
  const hashFile = async (file: string) =>
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex")

  const runAttempt = async (options: { readonly failLane2?: boolean } = {}) => {
    const run = await multiFileRoundRun(
      {
        ...context,
        roundKind: "implementation",
        plan,
        scope: "1",
        fixer: settings.coders[0],
        fixerSource: "plan ready assignment",
        auditors: settings.implementationAudit.auditors,
      },
      currentTime,
      releases,
      settings,
      "pnpm audit-round round example 1",
    )
    const output = new RoundOutput(run, {
      clock: new RunClock(() => currentTime),
      terminal: { write() {}, status() {}, clear() {} },
    })
    const base = controlledRound()
    const result = await runMultiFileRound(
      {
        ...context,
        ...run.setup,
        slots: run.slots,
        merger: run.merger,
        documents: run.documents,
        transcript: run.paths.markdown,
        watch: null,
        ...(run.stored === undefined ? {} : { stored: run.stored }),
        ...(run.storedMerge === undefined
          ? {}
          : { storedMerge: run.storedMerge }),
      },
      {
        ...base.dependencies,
        readHead: async () => repoHead,
        readSteps: async () => [{ number: 1, repositories: ["repo-edu"] }],
        readPlanHash: hashFile,
        resolvePlan: async () => plan,
        fileExists: async (file) => {
          try {
            return (await stat(file)).isFile()
          } catch {
            return false
          }
        },
        readRecords: async (root) =>
          root === roots.repoEduRoot ? [fixRecord] : [],
        setCommitCredit: (key) => output.setCommitCredit(key),
        writeSettledRound: (commits, account, multiFile) =>
          output.writeSettledRound(commits, account, multiFile),
        runPhase: {
          ...base.dependencies.runPhase,
          async audit(input) {
            const recorder = await output.phase.start(input, "audit prompt")
            currentTime += 30_000
            if (options.failLane2 && input.reportIndex === 2) {
              const failed = {
                status: "failed" as const,
                sessionId: "audit-2",
                reason: "Lane 2 failed",
              }
              await recorder.finish(failed)
              return failed
            }
            await writeFile(input.arguments[0], "# Audit\n")
            const done = {
              status: "finished" as const,
              sessionId: `audit-${input.reportIndex}`,
              report: {
                settling: "",
                judgedRepos: ["repo-edu" as const],
                findings:
                  input.reportIndex === 2
                    ? [makeImplFinding(1, "C", "Lane 2 issue", "developer")]
                    : [],
              },
            }
            await recorder.finish(done)
            return done
          },
          async vet(input) {
            const recorder = await output.phase.start(input, "vet prompt")
            currentTime += 10_000
            await writeFile(input.arguments[1], "# Vet\n")
            const done = {
              status: "finished" as const,
              sessionId: `vet-${input.reportIndex}`,
              reviews: input.findings.map(({ number, tier }) => ({
                number,
                tier,
                verdict: "accept" as const,
              })),
            }
            await recorder.finish(done)
            return done
          },
          async fix(input) {
            const recorder = await output.phase.start(input, "fix prompt")
            currentTime += 20_000
            const done = {
              status: "finished" as const,
              sessionId: "fix-1",
              settling: null,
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
    return { run, result }
  }

  // Attempt 1: lane 1 audits planV1 cleanly on repoHead; lane 2 fails.
  const first = await runAttempt({ failLane2: true })
  assert.equal(first.result.status, "failed")

  // Edit the plan during the stop while repoHead stays unchanged.
  await writeFile(plan, planV2)

  // Attempt 2: partial-audit stop opens fresh round 2 so both lanes audit planV2 on repoHead.
  const second = await runAttempt()
  assert.equal(second.result.status, "finished")
  assert.equal(second.run.continuedSummary, null)
  assert.equal(second.run.multiFileData?.round, 2)

  const implementation = (await readPlanRoundData(roots.roundRoot, "example"))
    .implementation
  assert.equal(implementation?.length, 2)
  assert.equal(implementation?.[0]?.status, "failed")
  const stored = implementation?.[1]
  assert.ok(stored)
  assert.deepEqual(stored.lanes[0].auditedHeads, [
    { repository: "repo-edu", head: repoHead },
  ])
  assert.deepEqual(stored.lanes[1].auditedHeads, [
    { repository: "repo-edu", head: repoHead },
  ])
  assert.equal(
    stored.lanes[0].planHash,
    createHash("sha256").update(planV2).digest("hex"),
  )
  assert.equal(stored.lanes[1].planHash, stored.lanes[0].planHash)

  const evidence = await readModelEvidence(roots)
  assert.equal(evidence.pairedAuditors.length, 1)
  assert.equal(evidence.auditors.size, 2)
})

test("resuming a settled parallel round after fixer or watch settings change keeps the saved assistant on reused phases and records the new assistant when rerun", async (t) => {
  for (const mode of ["merged", "sole"] as const) {
    const roots = await createTempRoots(t)
    const initialSettings = parallelSettings()
    initialSettings.planningAudit.fixer = {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "high",
    }
    initialSettings.planningAudit.watch = {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "high",
    }
    const changedSettings = structuredClone(initialSettings)
    changedSettings.planningAudit.fixer = {
      assistant: "claude",
      model: "opus",
      effort: "high",
    }
    changedSettings.planningAudit.watch = {
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "high",
    }
    const plan = join(roots.activeRoot, `settled-${mode}.md`)
    await writeFile(plan, "# Settled\n")
    const context: RoundContext = {
      ...roots,
      roundKind: "planning",
      cwd: roots.planRoot,
    }
    const pool = resolvedPool(initialSettings.planningAudit.auditors)
    const fixSha = "e".repeat(40)
    const fixRecord: LandedRecord = {
      repository: "plan",
      sha: fixSha,
      subject: `settled-${mode}/plan-audit abx growth-none c1: settle finding`,
      message:
        "- C [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fix finding: apply change.",
    }
    let currentTime = Date.parse("2026-12-14T17:00:00.000Z")

    const runAttempt = async (options: {
      readonly settings: RoundSettings
      readonly glanceDue: boolean
      readonly failSeriesDecision?: boolean
    }) => {
      const run = await multiFileRoundRun(
        {
          ...context,
          roundKind: "planning",
          plan,
          fixer: options.settings.planningAudit.fixer,
          fixerSource: "audit-round planning fixer",
          auditors: options.settings.planningAudit.auditors,
          pool,
        },
        currentTime,
        releases,
        options.settings,
        `pnpm audit-round round settled-${mode}`,
      )
      const output = new RoundOutput(run, {
        clock: new RunClock(() => currentTime),
        terminal: { write() {}, status() {}, clear() {} },
      })
      const base = controlledRound()
      const result = await runMultiFileRound(
        {
          ...context,
          ...run.setup,
          slots: run.slots,
          merger: run.merger,
          documents: run.documents,
          transcript: run.paths.markdown,
          watch:
            run.watch === null
              ? null
              : { file: run.watch, cacheRoot: roots.cacheRoot },
          pool,
          ...(run.stored === undefined ? {} : { stored: run.stored }),
          ...(run.storedMerge === undefined
            ? {}
            : { storedMerge: run.storedMerge }),
        },
        {
          ...base.dependencies,
          readHead: async () => "7".repeat(40),
          resolvePlan: async () => plan,
          fileExists: async (file) => {
            try {
              return (await stat(file)).isFile()
            } catch {
              return false
            }
          },
          readRecords: async (root) =>
            root === roots.planRoot ? [fixRecord] : [],
          setCommitCredit: (key) => output.setCommitCredit(key),
          writeSettledRound: (commits, account, multiFile) =>
            output.writeSettledRound(commits, account, multiFile),
          glance: async () => ({
            due: options.glanceDue,
            text: options.glanceDue ? "due" : "not due",
          }),
          watchEvidence: async () => ({
            evidence: "{}",
            heads: { plan: fixSha, "repo-edu": "7".repeat(40) },
          }),
          writeWatchDocument: async (file, document) => {
            await writeFile(file, document)
          },
          writeWatchRecord: async () => {},
          seriesEvidence: async (): Promise<SeriesEvidence> => {
            if (options.failSeriesDecision) {
              throw new Error("Transient failure after watch")
            }
            const data = await readPlanRoundData(
              roots.roundRoot,
              `settled-${mode}`,
            )
            return {
              roundData: {
                file: `settled-${mode}-plan-rounds.json`,
                rounds: data.planning ?? [],
              },
              roundCommits: new Set([fixSha]),
              roundCommitTimes: new Map([
                [roundCommitKey("plan", fixSha), currentTime + 120_000],
              ]),
              commits: [],
            }
          },
          runPhase: {
            ...base.dependencies.runPhase,
            async audit(input) {
              const recorder = await output.phase.start(input, "audit prompt")
              currentTime += 30_000
              await writeFile(input.arguments[0], "# Audit\n")
              const findings =
                mode === "merged" || input.reportIndex === 1
                  ? [makePlanFinding(1, "C", "Fix finding")]
                  : []
              const done = {
                status: "finished" as const,
                sessionId: `audit-${input.reportIndex}`,
                report: {
                  settling: "",
                  judgedRepos: ["plan" as const],
                  findings,
                },
              }
              await recorder.finish(done)
              return done
            },
            async vet(input) {
              const recorder = await output.phase.start(input, "vet prompt")
              currentTime += 10_000
              await writeFile(input.arguments[1], "# Vet\n")
              const done = {
                status: "finished" as const,
                sessionId: `vet-${input.reportIndex}`,
                reviews: input.findings.map(({ number, tier }) => ({
                  number,
                  tier,
                  verdict: "accept" as const,
                })),
              }
              await recorder.finish(done)
              return done
            },
            async merge(input) {
              const recorder = await output.phase.start(input, "merge prompt")
              currentTime += 10_000
              const { text, merge } = fileAuditMergeReport(
                input.target,
                input.reports,
                {
                  entries: [
                    {
                      sources: [
                        { auditor: 1, finding: 1 },
                        { auditor: 2, finding: 1 },
                      ],
                      chosen: { auditor: 1, finding: 1 },
                      tier: "C",
                      reason: "Both lanes report the same gap.",
                    },
                  ],
                },
                false,
              )
              await writeFile(input.arguments[2], `${text}\n`)
              const done = {
                status: "finished" as const,
                sessionId: "merge-1",
                merge,
              }
              await recorder.finish(done)
              return done
            },
            async fix(input) {
              const recorder = await output.phase.start(input, "fix prompt")
              currentTime += 20_000
              const done = {
                status: "finished" as const,
                sessionId: "fix-1",
                settling: null,
              }
              await recorder.finish(done)
              return done
            },
            async watch(input) {
              const recorder = await output.phase.start(input, "watch prompt")
              currentTime += 15_000
              const done = {
                status: "finished" as const,
                sessionId: "watch-1",
                document: "# Watch\n",
                grade: "green" as const,
              }
              await recorder.finish(done)
              return done
            },
          },
        },
        releases,
        options.settings,
      )
      output.finish(result)
      output.close()
      return result
    }

    // Attempt 1: fix and watch both run on codex, then seriesDecision fails.
    const first = await runAttempt({
      settings: initialSettings,
      glanceDue: true,
      failSeriesDecision: true,
    })
    assert.equal(first.status, "failed")

    // Attempt 2: fixer changed to claude and watch changed to gemini; watch is no longer due -> both keep codex.
    const second = await runAttempt({
      settings: changedSettings,
      glanceDue: false,
      failSeriesDecision: true,
    })
    assert.equal(second.status, "failed")
    const afterReused = (
      await readPlanRoundData(roots.roundRoot, `settled-${mode}`)
    ).planning?.[0]
    assert.ok(afterReused)
    const reusedFix = afterReused.allPhases.find(
      (phase) => phase.phase === "fix",
    )
    const reusedWatch = afterReused.allPhases.find(
      (phase) => phase.phase === "watch",
    )
    assert.equal(reusedFix?.assistant, "codex")
    assert.equal(reusedFix?.model, "gpt-5.6-sol")
    assert.equal(reusedWatch?.assistant, "codex")
    assert.equal(reusedWatch?.model, "gpt-5.6-sol")

    // Attempt 3: watch is due again and runs on gemini; fix still keeps codex while watch records gemini.
    const third = await runAttempt({
      settings: changedSettings,
      glanceDue: true,
      failSeriesDecision: false,
    })
    assert.equal(third.status, "finished")
    const afterRerun = (
      await readPlanRoundData(roots.roundRoot, `settled-${mode}`)
    ).planning?.[0]
    assert.ok(afterRerun)
    const finalFix = afterRerun.allPhases.find((phase) => phase.phase === "fix")
    const finalWatch = afterRerun.allPhases.find(
      (phase) => phase.phase === "watch",
    )
    assert.equal(finalFix?.assistant, "codex")
    assert.equal(finalFix?.model, "gpt-5.6-sol")
    assert.equal(finalWatch?.assistant, "gemini")
    assert.equal(finalWatch?.model, "gemini-4-neon")
  }
})
