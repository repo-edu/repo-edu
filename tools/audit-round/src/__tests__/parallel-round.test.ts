import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import type { CommitGroup, CommitTarget } from "../commit-target.js"
import {
  type FileAuditMergeAnswer,
  fileAuditMergeReport,
} from "../file-audit-merge.js"
import {
  latestStoppedRoundKind,
  multiFileRoundRun,
  runMultiFileRound,
  settledMultiRound,
} from "../file-audit-round.js"
import { runChainGlance } from "../glance.js"
import { decideSeries } from "../judge.js"
import { RoundOutput } from "../output.js"
import { roundRun } from "../output-runs.js"
import { type PhaseInput, phaseWorkflow } from "../phase.js"
import { runRound } from "../round.js"
import type { CommitRoundData, ImplementationRoundData } from "../round-data.js"
import {
  type PlanRoundData,
  readPlanRoundData,
  readSeriesRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import type { ReportFinding } from "../round-data-findings.js"
import type { LandedRecord, RulingRequest } from "../round-dependencies.js"
import { targetLabel } from "../round-paths.js"
import { type RulingInput, waitingRulingText } from "../ruling-wait.js"
import { RunClock } from "../run-clock.js"
import { chainAssistantMilliseconds } from "../seed-try-report.js"
import { listedSeat } from "../selection.js"
import { roundCommitKey, type SeriesEvidence } from "../series-evidence.js"
import type { Auditor, RoundSettings } from "../settings.js"
import type { RoundContext } from "../target.js"
import { ViewerRunEmitter } from "../viewer-events.js"
import { type ViewerEvent, viewerEventSchema } from "../viewer-protocol.js"
import { releases, testSettings } from "./configured-runner.js"
import { controlledRound } from "./controlled-round.js"
import { fixtureRepository } from "./git-fixture.js"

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
      "example/impl-audit-1 abx growth-none !A1d1 redesign(tool-audit-round): fix shared owner bug",
    message: [
      "- [A] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Shared owner bug: fix both lanes' shared cause.",
      "- [D] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Unmatched cleanup: tidy wording while touching the file.",
    ].join("\n"),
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
  // Standard merge report names its target and joined findings and omits file-audit plan answers.
  const mergeReportText = await readFile(run.documents.merge, "utf8")
  assert.ok(
    mergeReportText.startsWith("# Round merge report\n\nTarget: example.md 1"),
  )
  assert.ok(!mergeReportText.includes("Needs a plan:"))
  assert.ok(!mergeReportText.includes("(needs plan:"))
  assert.ok(
    mergeReportText.includes(
      "Joined findings: auditor 1 (abh) finding 1, auditor 2 (gbh) finding 1",
    ),
  )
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
  // Lane 1 got relative finalTier "A" and finalReach "end-user" on finding 1 and dropped on finding 2.
  assert.equal(stored.lanes[0].findings[0]?.outcome, "kept")
  assert.equal(stored.lanes[0].findings[0]?.finalTier, "A")
  assert.equal(stored.lanes[0].findings[0]?.finalReach, "end-user")
  assert.equal(stored.lanes[0].findings[1]?.outcome, "dropped")
  assert.equal(stored.lanes[0].findings[1]?.finalTier, null)
  assert.equal(stored.lanes[1].findings[0]?.outcome, "kept")
  assert.equal(stored.lanes[1].findings[0]?.finalTier, null)
  assert.equal(stored.lanes[1].findings[0]?.finalReach, null)
  // Unmatched record bullets stay on the merge entry and never enter lane entries.
  assert.equal(stored.merge.entry.findings.length, 3)
  assert.equal(stored.merge.entry.findings[2]?.number, null)
  assert.equal(stored.merge.entry.findings[2]?.outcome, "unmatched")
  assert.equal(stored.lanes[0].findings.length, 2)
  assert.equal(stored.lanes[1].findings.length, 1)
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

test("a keep-and-drop choice or same-panel user winner hides a superseded lane ruler winner from fix", async (t) => {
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
    subject: "example/plan-audit abx growth-none b1c1: keep disputed rules",
    message: [
      "- C [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Disputed rule: keep per user choice.",
      "- B [finding:2] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Second disputed rule: keep per user winner.",
    ].join("\n"),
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
          rulings: [
            {
              finding: 2,
              winner: "report",
              reason: "User kept lane 2.",
            },
          ],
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
              findings:
                input.reportIndex === 1
                  ? [
                      makePlanFinding(1, "C", "Disputed rule"),
                      makePlanFinding(2, "C", "Second disputed rule"),
                    ]
                  : [
                      makePlanFinding(1, "C", "Disputed rule"),
                      makePlanFinding(2, "B", "Second disputed rule"),
                    ],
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
            reviews:
              input.reportIndex === 1
                ? [
                    { number: 1, tier: "C" as const, verdict: "drop" as const },
                    { number: 2, tier: "C" as const, verdict: "drop" as const },
                  ]
                : [
                    {
                      number: 1,
                      tier: "C" as const,
                      verdict: "accept" as const,
                    },
                    { number: 2, tier: "B" as const, verdict: "drop" as const },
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
            sessionId: `rebut-${input.reportIndex}`,
            answers:
              input.reportIndex === 1
                ? [
                    {
                      number: 1,
                      tier: "C" as const,
                      vet: "abh",
                      answer: "contest" as const,
                    },
                    {
                      number: 2,
                      tier: "C" as const,
                      vet: "abh",
                      answer: "contest" as const,
                    },
                  ]
                : [
                    {
                      number: 2,
                      tier: "B" as const,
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
                {
                  number: 2,
                  tier: "C" as const,
                  winner: ["abh"],
                  reason: "Lane 1 ruler drops the second C finding.",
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
                {
                  sources: [
                    { auditor: 1, finding: 2 },
                    { auditor: 2, finding: 2 },
                  ],
                  chosen: { auditor: 2, finding: 2 },
                  tier: "B",
                  reason: "Both reports name the same second gap in Decisions.",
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
  // Entry 1 asks for the keep-and-drop choice; entry 2 asks for a sourceless same-panel user winner.
  assert.equal(rulingRequests.length, 1)
  assert.deepEqual(rulingRequests[0]?.questions, [
    { finding: 1, needs: "choice" },
    { finding: 2, needs: "winner" },
  ])
  // Fix received entry 1's choice and entry 2's sourceless user winner, omitting both superseded lane 1 ruler winners.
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
        finding: 2,
        winner: "report",
        reason: "User kept lane 2.",
      },
    ],
  })
  assert.deepEqual(choiceArg, {
    choices: [{ finding: 1, choice: "Keep and apply the rule." }],
  })
})

test("a user winner on a different-panel merged fault keeps its source, omits the lane ruler winner and names real auditor position plus vetter tag on fixerSide", async (t) => {
  const roots = await createTempRoots(t)
  const settings = structuredClone(testSettings)
  settings.implementationSelfVetExclusions = ["claude", "codex", "gemini"]
  settings.coders = [
    { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
  ]
  settings.implementationAudit = {
    ...settings.implementationAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    vetters: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    ruler: { assistant: "claude", model: "opus", effort: "xhigh" },
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }
  const plan = join(roots.activeRoot, "example.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "implementation",
    cwd: roots.repoEduRoot,
  }
  const fixSha = "f".repeat(40)
  const fixRecord: LandedRecord = {
    repository: "repo-edu",
    sha: fixSha,
    subject:
      "example/impl-audit-1 abx growth-none b1 fix(tool-audit-round): keep lane 3 fault",
    message:
      "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Disputed rule: keep per user winner.",
  }
  let currentTime = Date.parse("2026-12-14T14:30:00.000Z")
  const run = await multiFileRoundRun(
    {
      ...context,
      roundKind: "implementation",
      plan,
      scope: "1",
      fixer: settings.coders[0],
      fixerSource: "ready assignment",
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
  const rulingRequests: RulingRequest[] = []
  let fixInput: PhaseInput<"fix"> | undefined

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
    },
    {
      ...base.dependencies,
      readHead: async () => "5".repeat(40),
      readSteps: async () => [{ number: 1, repositories: ["repo-edu"] }],
      resolvePlan: async () => plan,
      readRecords: async (root) =>
        root === roots.repoEduRoot ? [fixRecord] : [],
      setCommitCredit: (key) => output.setCommitCredit(key),
      writeSettledRound: (commits, account, multiFile) =>
        output.writeSettledRound(commits, account, multiFile),
      requestRuling: async (request): Promise<RulingInput> => {
        rulingRequests.push(request)
        return {
          rulings: [
            {
              finding: 1,
              source: { auditor: 3, finding: 1 },
              winner: "report",
              reason: "User kept lane 3.",
            },
          ],
          choices: [],
          reply: "",
        }
      },
      runPhase: {
        ...base.dependencies.runPhase,
        async audit(input) {
          const recorder = await output.phase.start(input, "audit prompt")
          currentTime += 30_000
          await writeFile(input.arguments[0], "# Audit\n")
          // Lane 2 is empty, so non-empty reports are auditor 1 (Claude) and auditor 3 (Gemini).
          const findings =
            input.reportIndex === 1
              ? [makeImplFinding(1, "C", "Disputed rule", "developer")]
              : input.reportIndex === 3
                ? [makeImplFinding(1, "B", "Disputed rule", "developer")]
                : []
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
          const recorder = await output.phase.start(input, "vet prompt")
          currentTime += 20_000
          await writeFile(input.arguments[1], "# Vet\n")
          const tier = input.reportIndex === 1 ? ("C" as const) : ("B" as const)
          const done = {
            status: "finished" as const,
            sessionId: `vet-${input.reportIndex}-${input.assistant}`,
            reviews: [{ number: 1, tier, verdict: "drop" as const }],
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
            sessionId: `rebut-${input.reportIndex}`,
            answers:
              input.reportIndex === 1
                ? [
                    {
                      number: 1,
                      tier: "C" as const,
                      vet: "obh",
                      answer: "contest" as const,
                    },
                    {
                      number: 1,
                      tier: "C" as const,
                      vet: "gbh",
                      answer: "contest" as const,
                    },
                  ]
                : [
                    {
                      number: 1,
                      tier: "B" as const,
                      vet: "abh",
                      answer: "contest" as const,
                    },
                    {
                      number: 1,
                      tier: "B" as const,
                      vet: "obh",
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
                  winner: ["obh", "gbh"],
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
                    { auditor: 3, finding: 1 },
                  ],
                  chosen: { auditor: 3, finding: 1 },
                  tier: "B",
                  reason: "Both reports name the same rule gap.",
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
  assert.equal(rulingRequests.length, 1)
  const request = rulingRequests[0]
  assert.ok(request !== undefined)
  // Fixer is Gemini: auditor 3 (real slot index, not nonEmpty index 2) and vetter gbh on lane 1.
  assert.deepEqual(request.fixerSide, { auditors: [3], vet: "gbh" })
  const notice = waitingRulingText({
    target: "example",
    title: "Implementation audit of example (round 1)",
    ruling: request.document,
    reports: request.reports,
    fixerSide: request.fixerSide,
    questions: request.questions,
    panel: request.panel,
  })
  assert.ok(
    notice.includes("The fix runs on auditor 3's and vetter gbh's model."),
  )
  // Disputed findings had different panels (["obh", "gbh"] vs ["abh", "obh"]), so the wait asks lane 3 with its source and panel.
  assert.deepEqual(request.questions, [
    {
      finding: 1,
      source: { auditor: 3, finding: 1 },
      needs: "winner",
      panel: ["abh", "obh"],
    },
  ])
  // Fix receives lane 3's sourced user winner and omits lane 1's superseded ruler winner.
  assert.ok(fixInput)
  const contestArg = fixInput.arguments.find(
    (arg) => typeof arg === "object" && "contests" in arg,
  )
  assert.deepEqual(contestArg, {
    contests: [
      {
        finding: 1,
        source: { auditor: 3, finding: 1 },
        winner: "report",
        reason: "User kept lane 3.",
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
    const events: ViewerEvent[] = []
    const viewer = new ViewerRunEmitter("parallel-resume", () => currentTime, {
      emit: (event) => events.push(viewerEventSchema.parse(event)),
    })
    const output = new RoundOutput(run, {
      clock: new RunClock(() => currentTime),
      terminal: { write() {}, status() {}, clear() {} },
      viewer,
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
    return { run, result, phasesRan, events }
  }

  // Attempt 1: lane 1 completes (audit -> vet -> rebut -> rule); lane 2 fails in audit.
  // Partial-audit stop does NOT continue; next run opens fresh round 2.
  const a1 = await runAttempt({ failLane2Audit: true })
  assert.equal(a1.result.status, "failed")
  assert.equal(
    a1.events.filter((event) => event.type === "slot-kept").length,
    0,
  )
  assert.equal(await latestStoppedRoundKind({ ...context, ...target }), "none")

  // Attempt 2: opens fresh round 2 (both audits run); lane 1 finishes review, lane 2 finishes audit then fails in vet.
  const a2 = await runAttempt({ failLane2Vet: true })
  assert.equal(a2.result.status, "failed")
  assert.equal(a2.run.continuedSummary, null)
  assert.equal(
    a2.events.filter((event) => event.type === "slot-kept").length,
    0,
  )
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
  const a3RoundIndex = a3.events.findIndex(
    (event) => event.type === "round-started",
  )
  assert.ok(a3RoundIndex >= 0)
  assert.deepEqual(
    a3.events
      .slice(a3RoundIndex + 1, a3RoundIndex + 3)
      .map((event) =>
        event.type === "slot-kept"
          ? [
              event.laneId,
              event.slotKey,
              event.auditor,
              event.phaseGroupKey,
              event.assistant,
              event.selection,
              event.reportPath,
              event.outcome,
            ]
          : null,
      ),
    [
      [
        "auditor-1",
        "audit 1",
        1,
        "audit 1",
        "claude",
        {
          model: pool[0].model,
          effort: pool[0].effort,
          tag: a3.run.slots[0].tag,
        },
        a3.run.slots[0].documents.report,
        "2 findings: B1 C1",
      ],
      [
        "auditor-2",
        "audit 2",
        2,
        "audit 2",
        "gemini",
        {
          model: pool[1].model,
          effort: pool[1].effort,
          tag: a3.run.slots[1].tag,
        },
        a3.run.slots[1].documents.report,
        "1 finding: A1",
      ],
    ],
  )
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

test("partial-audit stop on a planning round opens a fresh round passing the current plan head and plan path to every audit", async (t) => {
  const roots = await createTempRoots(t)
  const settings = parallelSettings()
  const plan = join(roots.activeRoot, "example.md")
  await writeFile(plan, "# Example\n")
  const context: RoundContext = {
    ...roots,
    roundKind: "planning",
    cwd: roots.planRoot,
  }
  const head1 = "1".repeat(40)
  const head2 = "2".repeat(40)
  let currentTime = Date.parse("2026-12-14T16:00:00.000Z")

  const runAttempt = async (options: {
    readonly head: string
    readonly failLane2?: boolean
  }) => {
    const seenCalls: Array<{
      readonly reportIndex: number | undefined
      readonly heads: readonly {
        readonly repository: string
        readonly head: string
      }[]
      readonly planPath: string
    }> = []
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
            seenCalls.push({
              reportIndex: input.reportIndex,
              heads: input.reportScope?.heads ?? [],
              planPath: input.arguments[1] as string,
            })
            const done = {
              status: "finished" as const,
              sessionId: `audit-${input.reportIndex}`,
              report: {
                settling: "",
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
    return { run, result, seenCalls }
  }

  // Attempt 1: lane 1 finishes cleanly on head1, lane 2 fails audit.
  const first = await runAttempt({ head: head1, failLane2: true })
  assert.equal(first.result.status, "failed")
  assert.equal(
    await latestStoppedRoundKind({ ...context, roundKind: "planning", plan }),
    "none",
  )

  // Attempt 2: partial-audit stop opens fresh round 2 passing head2 and plan to both lanes.
  const second = await runAttempt({ head: head2 })
  assert.equal(second.result.status, "finished")
  assert.equal(second.run.continuedSummary, null)
  assert.equal(second.run.multiFileData?.round, 2)
  assert.deepEqual(
    second.seenCalls.toSorted(
      (left, right) => (left.reportIndex ?? 0) - (right.reportIndex ?? 0),
    ),
    [
      {
        reportIndex: 1,
        heads: [{ repository: "plan", head: head2 }],
        planPath: plan,
      },
      {
        reportIndex: 2,
        heads: [{ repository: "plan", head: head2 }],
        planPath: plan,
      },
    ],
  )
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

test("resuming a settled seed-try chain round after a failed series decision carries its stored watch without running a second watch and counts time once", async (t) => {
  for (const mode of ["single", "sole", "merged"] as const) {
    const roots = await createTempRoots(t)
    await fixtureRepository(roots.repoEduRoot)
    await mkdir(join(roots.repoEduRoot, "packages/application/src"), {
      recursive: true,
    })
    await mkdir(join(roots.repoEduRoot, "tools/architecture-check/src"), {
      recursive: true,
    })
    await writeFile(
      join(roots.repoEduRoot, "tools/architecture-check/src/area-model.json"),
      JSON.stringify({
        schemaVersion: 1,
        areas: [
          {
            id: "pkg-application",
            name: "Application package",
            kind: "partition",
            members: [{ type: "pattern", path: "^packages/application/src/" }],
          },
        ],
      }),
    )
    const sourceFile = join(
      roots.repoEduRoot,
      "packages/application/src/create-handler.ts",
    )
    const commitFile = async (message: string): Promise<string> => {
      await execa("git", ["add", "--", "."], { cwd: roots.repoEduRoot })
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
          "commit",
          "-q",
          "-m",
          message,
        ],
        { cwd: roots.repoEduRoot },
      )
      return (
        await execa("git", ["rev-parse", "--verify", "HEAD"], {
          cwd: roots.repoEduRoot,
        })
      ).stdout.trim()
    }
    await writeFile(sourceFile, "export const v = 0\n")
    const buildSha = await commitFile(
      "gbh growth-none !B1 redesign(pkg-application): initial seed build",
    )
    const label = `commit-${buildSha.slice(0, 6)}`
    const fixShas: string[] = []
    for (const index of [1, 2, 3]) {
      await writeFile(sourceFile, `export const v = ${index}\n`)
      const sha = await commitFile(
        `${label}/commit-audit abh growth-none b1 fix(pkg-application): fix ${index}\n\n- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fix ${index}: apply fix ${index}.`,
      )
      fixShas.push(sha)
    }
    const tryFolder = join(
      roots.evidenceRoot,
      "file-audits",
      "tries",
      `recover-${mode}`,
    )
    await mkdir(tryFolder, { recursive: true })

    const initialSettings = parallelSettings()
    initialSettings.implementationSelfVetExclusions = []
    initialSettings.implementationAudit.watch = {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "high",
    }
    initialSettings.fileAudit.seedTry = {
      coders: [{ assistant: "gemini", model: "gemini-4-neon", effort: "high" }],
      auditors:
        mode === "single"
          ? [{ assistant: "claude", model: "opus", effort: "high" }]
          : [
              { assistant: "claude", model: "opus", effort: "high" },
              { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
            ],
      vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
    }
    const changedSettings = structuredClone(initialSettings)
    changedSettings.implementationAudit.watch = {
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "high",
    }

    const originalGroup: CommitGroup = {
      repository: "repo-edu",
      references: [buildSha],
      startingHead: buildSha.slice(0, 6),
      commits: [buildSha],
      shortReferences: [buildSha.slice(0, 6)],
    }
    const roundDataPath = join(tryFolder, `${label}-rounds.json`)
    for (const priorRound of [1, 2] as const) {
      const priorEntry: CommitRoundData = {
        target: label,
        round: priorRound,
        tag: "abh",
        started: `2026-12-20T17:0${priorRound}:00.000Z`,
        status: "finished",
        settings: {
          vetters: [
            { assistant: "claude", model: "claude-opus-5-5", effort: "high" },
          ],
          fix: { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        },
        auditor: {
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "high",
          chosenBy: "settings",
        },
        phases: [
          {
            phase: "audit",
            assistant: "claude",
            model: "claude-opus-5-5",
            effort: "high",
            milliseconds: 10_000,
            tokens: [],
            peakContext: null,
            compactions: 0,
          },
        ],
        reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
        commits: [{ repository: "repo-edu", sha: fixShas[priorRound - 1] }],
        findings: [],
        judge: {
          answer: [
            { assistant: "claude", model: "claude-opus-5-5", effort: "high" },
          ],
          reason: "Fix landed.",
        },
        originalGroups: [
          {
            repository: "repo-edu",
            commits: [buildSha],
            startingHead: buildSha.slice(0, 6),
          },
        ],
        groups: [
          {
            repository: "repo-edu",
            commits: [buildSha, ...fixShas.slice(0, priorRound - 1)],
            startingHead: (priorRound === 1
              ? buildSha
              : fixShas[priorRound - 2]
            ).slice(0, 6),
          },
        ],
        judgedRepos: ["repo-edu"],
      }
      writeRoundEntries(roundDataPath, [priorEntry])
      await writeFile(join(tryFolder, `${label}-0${priorRound}-0-claim.md`), "")
    }
    const target: CommitTarget = {
      roundKind: "implementation",
      originalGroups: [originalGroup],
      groups: [
        {
          ...originalGroup,
          commits: [buildSha, fixShas[0], fixShas[1]],
          startingHead: fixShas[1].slice(0, 6),
        },
      ],
      seedTry: {
        roundFolder: tryFolder,
        coder: initialSettings.fileAudit.seedTry.coders[0],
        seed: { name: `recover-${mode}`, scope: "create return shape" },
        build: 1,
      },
    }
    const context: RoundContext = {
      ...roots,
      roundKind: "implementation",
      cwd: roots.repoEduRoot,
    }
    const pool = resolvedPool(initialSettings.fileAudit.seedTry.auditors)
    const codeFinding = (number: number): ReportFinding => ({
      number,
      title: "Fix 3",
      tier: "B",
      reach: "developer",
      rarity: "ordinary",
      complexity: "none",
      growthPattern: "none",
      location: { kind: "repo-edu", area: "pkg-application", covers: [] },
    })
    const landedFixRecords: readonly LandedRecord[] = [
      {
        repository: "repo-edu",
        sha: fixShas[2],
        subject: `${label}/commit-audit abh growth-none b1 fix(pkg-application): fix 3`,
        message: `- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fix 3: apply fix 3.`,
      },
    ]

    let currentTime = Date.parse("2026-12-20T18:00:00.000Z")
    let watchStarts = 0
    const runAttempt = async (options: {
      readonly settings: RoundSettings
      readonly failSeriesDecision: boolean
    }) => {
      const base = controlledRound()
      const makeDeps = (output: RoundOutput) => ({
        ...base.dependencies,
        readHead: async () => fixShas[2],
        fileExists: async (file: string) => {
          try {
            return (await stat(file)).isFile()
          } catch {
            return false
          }
        },
        readRecords: async (root: string) =>
          root === roots.repoEduRoot ? landedFixRecords : [],
        setCommitCredit: (key: string) => output.setCommitCredit(key),
        writeSettledRound: (
          commits: Parameters<RoundOutput["writeSettledRound"]>[0],
          account: Parameters<RoundOutput["writeSettledRound"]>[1],
          multiFile: Parameters<RoundOutput["writeSettledRound"]>[2],
          storedWatch: Parameters<RoundOutput["writeSettledRound"]>[3],
        ) => output.writeSettledRound(commits, account, multiFile, storedWatch),
        chainGlance: (input: Parameters<typeof runChainGlance>[0]) =>
          runChainGlance(input),
        writeWatchDocument: async (file: string, document: string) => {
          await writeFile(file, `${document}\n`, "utf8")
        },
        seriesEvidence: async (): Promise<SeriesEvidence> => {
          if (options.failSeriesDecision)
            throw new Error("Transient series failure after watch")
          const rounds = await readSeriesRoundData(
            { roundRoot: tryFolder },
            label,
          )
          return {
            roundData: { file: `${label}-rounds.json`, rounds },
            roundCommits: new Set(fixShas),
            roundCommitTimes: new Map(
              fixShas.map((sha) => [
                roundCommitKey("repo-edu", sha),
                currentTime + 120_000,
              ]),
            ),
            commits: [],
          }
        },
        runPhase: {
          ...base.dependencies.runPhase,
          async audit(input: PhaseInput<"audit">) {
            const recorder = await output.phase.start(input, "audit prompt")
            currentTime += 30_000
            await writeFile(input.arguments[0], "# Audit\n")
            const findings =
              mode === "merged" || mode === "single" || input.reportIndex === 1
                ? [codeFinding(1)]
                : []
            const done = {
              status: "finished" as const,
              sessionId: `audit-${input.reportIndex ?? 1}`,
              report: {
                settling: "",
                judgedRepos: ["repo-edu" as const],
                findings,
              },
            }
            await recorder.finish(done)
            return done
          },
          async vet(input: PhaseInput<"vet">) {
            const recorder = await output.phase.start(input, "vet prompt")
            currentTime += 10_000
            await writeFile(input.arguments[1], "# Vet\n")
            const done = {
              status: "finished" as const,
              sessionId: `vet-${input.reportIndex ?? 1}`,
              reviews: input.findings.map(({ number, tier }) => ({
                number,
                tier,
                verdict: "accept" as const,
              })),
            }
            await recorder.finish(done)
            return done
          },
          async merge(input: PhaseInput<"merge">) {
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
                    tier: "B",
                    reason: "Both lanes report the same fix.",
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
          async fix(input: PhaseInput<"fix">) {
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
          async watch(input: PhaseInput<"watch">) {
            watchStarts += 1
            const recorder = await output.phase.start(input, "watch prompt")
            currentTime += 15_000
            const done = {
              status: "finished" as const,
              sessionId: `watch-${watchStarts}`,
              document: "# Watch\n\nGreen.",
              grade: "green" as const,
            }
            await recorder.finish(done)
            return done
          },
        },
      })

      if (mode === "single") {
        const seat = listedSeat(options.settings.fileAudit.seedTry.auditors[0])
        const run = await roundRun(
          {
            ...context,
            ...target,
            fixer: options.settings.fileAudit.seedTry.coders[0],
            fixerSource: "audit-round seed-try coders",
            auditor: seat.assistant,
            auditorSelectionSource: "settings",
            override: seat.override,
            pool,
          },
          currentTime,
          releases,
          options.settings,
          `pnpm audit-round file-audit build recover-${mode}`,
        )
        const output = new RoundOutput(run, {
          clock: new RunClock(() => currentTime),
          terminal: { write() {}, status() {}, clear() {} },
        })
        const result = await runRound(
          {
            ...run.setup,
            documents: run.documents,
            transcript: run.paths.markdown,
            watch:
              run.watch === null
                ? null
                : { file: run.watch, workflowRoot: roots.repoEduRoot },
            ...(run.stored === undefined ? {} : { stored: run.stored }),
          },
          makeDeps(output),
          releases,
          options.settings,
        )
        output.finish(result)
        output.close()
        return result
      }

      const run = await multiFileRoundRun(
        {
          ...context,
          ...target,
          fixer: options.settings.fileAudit.seedTry.coders[0],
          fixerSource: "audit-round seed-try coders",
          auditors: options.settings.fileAudit.seedTry.auditors,
          pool,
        },
        currentTime,
        releases,
        options.settings,
        `pnpm audit-round file-audit build recover-${mode}`,
      )
      const output = new RoundOutput(run, {
        clock: new RunClock(() => currentTime),
        terminal: { write() {}, status() {}, clear() {} },
      })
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
              : { file: run.watch, workflowRoot: roots.repoEduRoot },
          pool,
          ...(run.stored === undefined ? {} : { stored: run.stored }),
          ...(run.storedMerge === undefined
            ? {}
            : { storedMerge: run.storedMerge }),
        },
        makeDeps(output),
        releases,
        options.settings,
      )
      output.finish(result)
      output.close()
      return result
    }

    // Attempt 1: fix settles, watch finishes on codex and publishes, then series decision fails.
    const first = await runAttempt({
      settings: initialSettings,
      failSeriesDecision: true,
    })
    assert.equal(first.status, "failed")
    assert.equal(first.phase, "complete")
    assert.equal(watchStarts, 1)
    const afterFirst = (
      await readSeriesRoundData({ roundRoot: tryFolder }, label)
    )[2]
    assert.ok(afterFirst)
    assert.equal(afterFirst.status, "failed")
    assert.deepEqual(afterFirst.watch, {
      grade: "green",
      head: fixShas[2],
      document: `${label}-03-9-watch.obh.md`,
    })

    // Attempt 2: settings change watch to gemini; rerun sees the saved grade at the same head, skips a second watch and finishes.
    const second = await runAttempt({
      settings: changedSettings,
      failSeriesDecision: false,
    })
    assert.equal(second.status, "finished")
    assert.equal(watchStarts, 1)
    const rounds = await readSeriesRoundData({ roundRoot: tryFolder }, label)
    assert.equal(rounds.length, 3)
    const recovered = rounds[2]
    assert.equal(recovered.status, "finished")
    assert.deepEqual(recovered.watch, {
      grade: "green",
      head: fixShas[2],
      document: `${label}-03-9-watch.obh.md`,
    })
    const watchPhases = recovered.allPhases.filter(
      (phase) => phase.phase === "watch",
    )
    assert.equal(watchPhases.length, 1)
    assert.equal(watchPhases[0].assistant, "codex")
    assert.equal(watchPhases[0].milliseconds, 15_000)
    const expectedMs = rounds
      .flatMap((entry) => entry.allPhases)
      .reduce((sum, phase) => sum + phase.milliseconds, 0)
    assert.equal(chainAssistantMilliseconds(rounds), expectedMs)
  }
})

test("latestStoppedRoundKind and multiFileRoundRun continue a stopped parallel implementation round across equivalent single-step spellings", async (t) => {
  for (const [storedScope, rerunScope] of [
    ["3", "3-3"],
    ["3-3", "3"],
  ] as const) {
    const roots = await createTempRoots(t)
    const settings = parallelSettings()
    const plan = join(roots.activeRoot, "example.md")
    await writeFile(plan, "# Example\n")
    const context: RoundContext = {
      ...roots,
      roundKind: "implementation",
      cwd: roots.repoEduRoot,
    }
    const target = "example-impl-audit-03..03"
    const dataPath = join(roots.roundRoot, "example-impl-rounds.json")
    const baseLane = (
      auditorIndex: number,
      tag: string,
      auditor: ImplementationRoundData["auditor"],
    ): ImplementationRoundData => ({
      target,
      round: 1,
      auditorIndex,
      tag,
      started: "2026-12-23T12:00:00.000Z",
      status: "awaiting-ruling",
      settings: {
        vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
        fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      },
      auditor,
      phases: [],
      reports: { audit: true, vets: [], rebut: false, rule: false },
      commits: [],
      findings: [],
      judge: null,
      scope: storedScope,
      judgedRepos: ["repo-edu"],
    })
    writeRoundEntries(dataPath, [
      baseLane(1, "abh", {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        chosenBy: "settings",
      }),
      baseLane(2, "gbh", {
        assistant: "gemini",
        model: "gemini-4-neon",
        effort: "high",
        chosenBy: "settings",
      }),
    ])
    await writeFile(join(roots.roundRoot, `${target}-01-0-claim.md`), "")
    await writeFile(
      join(roots.roundRoot, `${target}-01-2-audit-1.abh.md`),
      "# Audit 1\n",
    )
    await writeFile(
      join(roots.roundRoot, `${target}-01-2-audit-2.gbh.md`),
      "# Audit 2\n",
    )

    assert.equal(
      await latestStoppedRoundKind({
        ...roots,
        roundKind: "implementation",
        plan,
        scope: rerunScope,
      }),
      "multi",
    )
    assert.equal(
      await latestStoppedRoundKind({
        ...roots,
        roundKind: "implementation",
        plan,
        scope: "2",
      }),
      "none",
    )

    const run = await multiFileRoundRun(
      {
        ...context,
        roundKind: "implementation",
        plan,
        scope: rerunScope,
        fixer: settings.coders[0],
        fixerSource: "ready assignment",
        auditors: [],
      },
      Date.parse("2026-12-23T12:05:00.000Z"),
      releases,
      settings,
      `pnpm audit-round round example ${rerunScope}`,
    )
    assert.equal(run.stored?.round, 1)
    assert.equal(run.continuedSummary?.round, 1)
    assert.equal(run.continuedSummary?.reports, 2)
    assert.equal(run.paths.claim, null)
    assert.equal(run.slots.length, 2)
  }
})
