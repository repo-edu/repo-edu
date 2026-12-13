import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { runFileAudit } from "../file-audit.js"
import {
  directFixAuditCommand,
  directFixNotice,
  fileAuditResultLine,
  fileAuditRunSummary,
  seedNotice,
} from "../file-audit-output.js"
import {
  readFileAuditRecords,
  writeFileAuditRecord,
} from "../file-audit-records.js"
import { type FileTarget, fileAuditLabel } from "../file-target.js"
import { roundRun as roundRunCore } from "../output-runs.js"
import type { PhaseInput } from "../phase.js"
import { readFileAuditRoundData } from "../round-data-files.js"
import type { FixSeedEntry, ReportFinding } from "../round-data-findings.js"
import { RunClock } from "../run-clock.js"
import { listedSeat } from "../selection.js"
import type { RoundSettings } from "../settings.js"
import { RoundOutput, releases, testSettings } from "./configured-runner.js"
import { controlledRound, runRoundOn, vetTag } from "./controlled-round.js"
import { testContext } from "./helpers.js"

const source = "packages/domain/src/roster.ts"
const peerSource = "packages/application/src/roster-workflows.ts"
const unrelatedSource = "packages/domain/src/other.ts"
const fileTarget: FileTarget = { roundKind: "implementation", source }
const fileLabel = fileAuditLabel(source)
const baseHead = "a".repeat(40)

function fileAuditSettings(maximumAutomaticRounds = 10): RoundSettings {
  const config = structuredClone(testSettings)
  config.fileAudit = {
    ...config.fileAudit,
    auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
    vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
    merger: { assistant: "claude", model: "opus", effort: "high" },
  }
  config.maximumAutomaticRounds = maximumAutomaticRounds
  return config
}

function noPlanFinding(
  number = 1,
  tier: "A" | "B" = "B",
  title = "Missing roster guard",
): ReportFinding {
  return {
    number,
    title,
    tier,
    reach: "end-user",
    rarity: "ordinary",
    complexity: "low",
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }
}

function seedFinding(
  number = 1,
  name = "roster-import-ownership",
  files: readonly string[] = [source, peerSource],
): ReportFinding {
  return {
    number,
    title: "Split roster import state",
    tier: "B",
    reach: "end-user",
    rarity: "rare",
    harm: "high",
    seed: {
      name,
      scope: "who owns roster import normalisation and duplicate checks",
      files: [...files],
    },
    growthPattern: "none",
    location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
  }
}

type PlannedRound = {
  readonly findings: readonly ReportFinding[]
  readonly vetVerdict?: "accept" | "revise" | "drop"
  readonly revisedTier?: "A" | "B" | "C" | "D"
  readonly rebuttalAnswer?: "agree" | "contest"
  /** Commit bullets landed by fix; omit for zero-commit rounds. */
  readonly fixCommit?: {
    readonly sha: string
    readonly tier: "A" | "B" | "C" | "D"
    readonly findingNumber: number
    readonly title: string
  }
  /** When true, the fix stops awaiting a ruling on this invocation. */
  readonly awaitRuling?: boolean
  /** When true, the vet fails on this invocation so continuation re-runs vet with stored knownSeeds. */
  readonly failVet?: boolean
}

async function fileAuditFixture(t: TestContext, maximumAutomaticRounds = 10) {
  const root = await mkdtemp(join(tmpdir(), "audit-round-file-audit-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const context = testContext(join(root, "repo-edu"), "implementation")
  await mkdir(context.roundRoot, { recursive: true })
  const settings = fileAuditSettings(maximumAutomaticRounds)
  let currentTime = Date.parse("2026-12-09T10:00:00.000Z")
  let currentHead = baseHead
  const roundCalls: PhaseInput[][] = []

  const runOnce = async (
    planned: PlannedRound,
    runSettings: RoundSettings = settings,
  ) =>
    runFileAudit(
      {
        ...context,
        target: fileTarget,
        settings: runSettings,
      },
      {
        readRecords: readFileAuditRecords,
        readRounds: readFileAuditRoundData,
        writeRecord: writeFileAuditRecord,
        readHead: async () => currentHead,
        countLines: async () => 142,
        runRound: async (call) => {
          const started = currentTime
          currentTime += 60_000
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
            runSettings,
            `pnpm audit-round file-audit run ${source}`,
          )
          const output = new RoundOutput(run, {
            clock: new RunClock(() => currentTime),
            terminal: { write() {}, status() {}, clear() {} },
          })
          const round = controlledRound(async (phaseInput) => {
            const recorder = await output.phase.start(phaseInput, "prompt")
            await recorder.finish({
              status: "finished",
              sessionId: `${phaseInput.phase}-session`,
            })
            if (phaseInput.phase === "audit")
              await writeFile(
                phaseInput.arguments[0],
                "# File audit workflow\n",
              )
            if (phaseInput.phase === "vet" && !planned.failVet)
              await writeFile(phaseInput.arguments[1], "# Vet\n")
            if (phaseInput.phase === "rebut")
              await writeFile(
                phaseInput.arguments.at(-1) as string,
                "# Rebut\n",
              )
          })
          round.evidence.findings = [...planned.findings]
          const verdict = planned.vetVerdict ?? "accept"
          round.evidence.accepted = verdict === "accept"
          if (verdict !== "accept" && verdict !== "drop")
            round.evidence.vetVerdict = verdict
          round.evidence.revisedTier = planned.revisedTier
          round.evidence.rebuttalAnswer = planned.rebuttalAnswer ?? "agree"

          if (planned.awaitRuling) {
            round.results.fix = {
              status: "needs-ruling",
              sessionId: "fix-session",
            }
          } else {
            const seeds: FixSeedEntry[] = planned.findings.flatMap(
              (finding): FixSeedEntry[] => {
                if (
                  finding.seed === undefined ||
                  planned.fixCommit?.findingNumber === finding.number
                )
                  return []
                if (verdict === "drop")
                  return [
                    {
                      finding: finding.number,
                      outcome: "dropped",
                      seed: null,
                    },
                  ]
                return [
                  {
                    finding: finding.number,
                    outcome: "seed",
                    seed: {
                      tier: planned.revisedTier ?? finding.tier,
                      ...finding.seed,
                    },
                  },
                ]
              },
            )
            round.results.fix = {
              status: "finished",
              sessionId: "fix-session",
              settling: null,
              seeds,
            }
          }
          if (planned.failVet) {
            round.results.vet = {
              status: "failed",
              sessionId: "vet-session",
              reason: "Transient vet failure",
            }
          }

          let committed: {
            readonly repository: "repo-edu"
            readonly sha: string
            readonly subject: string
            readonly message: string
          } | null = null
          if (planned.fixCommit !== undefined) {
            const fix = planned.fixCommit
            const subject = `${fileLabel}/file-audit abh growth-none !${fix.tier}1 fix(pkg-domain): ${fix.title}`
            committed = {
              repository: "repo-edu",
              sha: fix.sha,
              subject,
              message: `${subject}\n\n- [${fix.tier}] [finding:${fix.findingNumber}] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] ${fix.title}: Apply fix.`,
            }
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
              vetResult:
                verdict === "drop"
                  ? async () => ({
                      reviews: planned.findings.map((finding) => ({
                        number: finding.number,
                        tier: finding.tier,
                        verdict: "drop" as const,
                      })),
                    })
                  : undefined,
              readRecords: async (repo) => {
                if (repo !== context.repoEduRoot || committed === null)
                  return []
                currentHead = committed.sha
                currentTime += 60_000
                return [committed]
              },
              writeSettledRound: (commits, account) => {
                output.writeSettledRound(commits, account)
              },
              seriesEvidence: async () => {
                throw new Error(
                  "A file audit must never call the automatic series decision",
                )
              },
            },
            releases,
            runSettings,
          )
          output.finish(result)
          output.close()
          roundCalls.push([...round.calls])
          currentTime += 60_000
          return { round: result }
        },
      },
    )

  return { context, roundCalls, runOnce }
}

test("sound file ends after one audit with no series decision, no commit and no direct-fix notice", async (t) => {
  const f = await fileAuditFixture(t)
  const outcome = await f.runOnce({ findings: [] })

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.deepEqual(outcome.appliedFindings, [])
  assert.deepEqual(outcome.record, {
    result: "sound",
    head: baseHead,
    lines: 142,
    fixedFindings: 0,
    commits: [],
    seeds: [],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 0,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 0, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 0,
      },
    ],
  })
  assert.deepEqual(
    f.roundCalls.map((calls) => calls.map((call) => call.phase)),
    [["audit"]],
  )
  assert.equal(
    directFixNotice(source, outcome.record.commits, outcome.appliedFindings),
    null,
  )
  assert.equal(
    fileAuditResultLine(source, outcome.record),
    `File audit result: sound — ${source}.`,
  )
  const storedRounds = await readFileAuditRoundData(
    f.context.evidenceRoot,
    source,
  )
  assert.equal(storedRounds.length, 1)
  const firstStored = storedRounds[0]
  assert.ok(firstStored !== undefined)
  assert.equal(firstStored.merge.kind, "none")
  assert.equal(firstStored.answer, null)
  assert.equal(firstStored.lanes[0].judge, null)
  assert.equal(firstStored.lanes[0].pool, undefined)
  assert.deepEqual(await readFileAuditRecords(f.context.evidenceRoot), {
    [source]: outcome.record,
  })
})

test("applied tier A or B fix ends the file audit at one round with no second read and returns direct-fix notice details", async (t) => {
  const f = await fileAuditFixture(t, 1)
  const fixSha = "1".repeat(40)
  const outcome = await f.runOnce({
    findings: [noPlanFinding(1, "B", "Missing roster guard")],
    fixCommit: {
      sha: fixSha,
      tier: "B",
      findingNumber: 1,
      title: "Missing roster guard",
    },
  })

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.deepEqual(outcome.record, {
    result: "findings",
    head: fixSha,
    lines: 142,
    fixedFindings: 1,
    commits: [fixSha],
    seeds: [],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 1, C: 0, D: 0 },
        keptSeed: { A: 0, B: 0, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 0,
      },
    ],
  })
  assert.deepEqual(outcome.appliedFindings, [
    { tier: "B", title: "Missing roster guard" },
  ])
  assert.deepEqual(
    f.roundCalls.map((calls) => calls.map((call) => call.phase)),
    [["audit", "vet", "fix"]],
  )
  const notice = directFixNotice(
    source,
    outcome.record.commits,
    outcome.appliedFindings,
  )
  assert.ok(notice !== null)
  assert.match(notice, /Direct fix landed: packages\/domain\/src\/roster\.ts/)
  assert.match(
    notice,
    /Code changed in Repo Edu with no plan, and no audit has read this commit\./,
  )
  assert.match(notice, /Commit: 111111/)
  assert.match(notice, /1\. \[B\] Missing roster guard/)
  assert.match(
    notice,
    /Audit this commit: pnpm audit-round round-commits 111111/,
  )
  assert.equal(
    fileAuditResultLine(source, outcome.record),
    `File audit result: findings — ${source} (1 finding fixed).`,
  )
})

test("seed-only file audit writes the seed with no commit and no direct-fix notice, and a named re-read replaces it", async (t) => {
  const f = await fileAuditFixture(t)
  const first = await f.runOnce({ findings: [seedFinding(1)] })
  assert.equal(first.status, "finished")
  if (first.status !== "finished") return
  assert.deepEqual(first.appliedFindings, [])
  assert.deepEqual(first.record, {
    result: "findings",
    head: baseHead,
    lines: 142,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "roster-import-ownership",
        scope: "who owns roster import normalisation and duplicate checks",
        files: [source, peerSource],
        tier: "B",
        rarity: "rare",
        harm: "high",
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
        milliseconds: 0,
      },
    ],
  })
  assert.equal(
    directFixNotice(source, first.record.commits, first.appliedFindings),
    null,
  )
  assert.equal(
    seedNotice(source, first.record.seeds),
    [
      `Seed stored: ${source}`,
      "This finding needs a plan, so no code changed for it.",
      "1. [B] roster-import-ownership (rare, high harm)",
      "   Try: pnpm audit-round file-audit build roster-import-ownership",
      "Scope and files: pnpm audit-round file-audit print",
      "Or open a plan from the seed in a chat in the plan checkout, or leave it stored.",
    ].join("\n"),
  )

  // A subsequent named re-read starts round 2 without source's own previous seed and replaces the record.
  const second = await f.runOnce({ findings: [] })
  assert.equal(second.status, "finished")
  if (second.status !== "finished") return
  assert.equal(second.record.result, "sound")
  const round2Audit = f.roundCalls[1]?.find((call) => call.phase === "audit")
  assert.equal(round2Audit?.arguments.length, 2)
  const stored = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(stored.length, 2)
  assert.equal(stored[1]?.round, 2)
})

test("stored seeds from peer records are handed to audit and vet while excluding own prior record and unrelated files", async (t) => {
  const f = await fileAuditFixture(t)
  await writeFileAuditRecord(f.context.evidenceRoot, peerSource, {
    result: "findings",
    head: baseHead,
    lines: 200,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "peer-shared-seed",
        scope: "shared roster workflow contract",
        files: [peerSource, source],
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
        milliseconds: 0,
      },
    ],
  })
  await writeFileAuditRecord(f.context.evidenceRoot, unrelatedSource, {
    result: "findings",
    head: baseHead,
    lines: 80,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "unrelated-seed",
        scope: "unrelated module",
        files: [unrelatedSource],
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
        milliseconds: 0,
      },
    ],
  })
  await writeFileAuditRecord(f.context.evidenceRoot, source, {
    result: "findings",
    head: baseHead,
    lines: 140,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "stale-own-seed",
        scope: "old seed replaced by this named read",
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
        milliseconds: 0,
      },
    ],
  })

  const fixSha = "5".repeat(40)
  const outcome = await f.runOnce({
    findings: [
      noPlanFinding(1, "B", "Missing guard"),
      seedFinding(2, "new-roster-seed", [source, peerSource]),
    ],
    vetVerdict: "revise",
    revisedTier: "C",
    rebuttalAnswer: "agree",
    fixCommit: {
      sha: fixSha,
      tier: "C",
      findingNumber: 1,
      title: "Missing guard",
    },
  })

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.deepEqual(outcome.appliedFindings, [
    { tier: "C", title: "Missing guard" },
  ])

  const expectedSeeds = {
    seeds: [
      {
        source: peerSource,
        name: "peer-shared-seed",
        scope: "shared roster workflow contract",
        files: [peerSource, source],
      },
    ],
  }
  const round1Audit = f.roundCalls[0]?.find((call) => call.phase === "audit")
  const round1Vet = f.roundCalls[0]?.find((call) => call.phase === "vet")
  assert.deepEqual(round1Audit?.arguments.at(-1), expectedSeeds)
  assert.deepEqual(round1Vet?.arguments.at(-1), expectedSeeds)

  const allRecords = await readFileAuditRecords(f.context.evidenceRoot)
  assert.deepEqual(Object.keys(allRecords), [
    peerSource,
    unrelatedSource,
    source,
  ])
  assert.equal(allRecords[source]?.fixedFindings, 1)
  assert.deepEqual(allRecords[source]?.commits, [fixSha])
  assert.equal(allRecords[source]?.seeds[0]?.name, "new-roster-seed")
  assert.equal(allRecords[source]?.seeds[0]?.tier, "C")
})

test("a stopped file audit writes no record and continues its stopped round with kept audit report and stored knownSeeds", async (t) => {
  const f = await fileAuditFixture(t)
  const stopped = await f.runOnce({
    findings: [noPlanFinding(1, "B")],
    awaitRuling: true,
  })
  assert.equal(stopped.status, "stopped")
  if (stopped.status !== "stopped") return
  assert.equal(stopped.outcome, "awaiting-ruling")
  assert.deepEqual(await readFileAuditRecords(f.context.evidenceRoot), {})

  // Another file adds a seed naming source while round 1 is paused.
  await writeFileAuditRecord(f.context.evidenceRoot, peerSource, {
    result: "findings",
    head: baseHead,
    lines: 50,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "added-while-paused",
        scope: "added after round 1 audit ran",
        files: [peerSource, source],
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
        milliseconds: 0,
      },
    ],
  })

  const fixSha = "6".repeat(40)
  const resumed = await f.runOnce({
    findings: [noPlanFinding(1, "B")],
    fixCommit: {
      sha: fixSha,
      tier: "B",
      findingNumber: 1,
      title: "Missing roster guard",
    },
  })

  assert.equal(resumed.status, "finished")
  if (resumed.status !== "finished") return
  assert.equal(resumed.record.fixedFindings, 1)
  assert.deepEqual(resumed.record.commits, [fixSha])
  assert.deepEqual(
    f.roundCalls[1]?.map((call) => call.phase),
    ["fix"],
  )
  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 1)
  const stored = rounds[0]
  assert.ok(stored !== undefined)
  assert.equal(stored.round, 1)
  assert.equal(stored.status, "finished")
  assert.equal(stored.merge.kind, "none")
  assert.deepEqual(stored.lanes[0].knownSeeds, [])
  assert.equal(stored.lanes[0].findings[0]?.reviews[0]?.vet, vetTag)
})

test("continuing a vet-failed file round hands vet the stored knownSeeds rather than seeds added later", async (t) => {
  const f = await fileAuditFixture(t)
  const stopped = await f.runOnce({
    findings: [seedFinding(1)],
    failVet: true,
  })
  assert.equal(stopped.status, "stopped")
  if (stopped.status !== "stopped") return
  assert.equal(stopped.outcome, "failed")

  await writeFileAuditRecord(f.context.evidenceRoot, peerSource, {
    result: "findings",
    head: baseHead,
    lines: 50,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "arrived-after-audit",
        scope: "stored after round 1 audit already ran",
        files: [peerSource, source],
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
        milliseconds: 0,
      },
    ],
  })

  const resumed = await f.runOnce({ findings: [seedFinding(1)] })
  assert.equal(resumed.status, "finished")
  assert.deepEqual(
    f.roundCalls[1]?.map((call) => call.phase),
    ["vet", "fix"],
  )
  const continuedVet = f.roundCalls[1]?.find((call) => call.phase === "vet")
  assert.equal(continuedVet?.arguments.length, 2)
})

test("directFixNotice, seedNotice and fileAuditRunSummary format fix commits and seeds and leave sound files plain", () => {
  const sha1 = "a1b2c3".padEnd(40, "0")
  const sha2 = "d4e5f6".padEnd(40, "0")
  assert.equal(
    directFixAuditCommand([sha1]),
    "pnpm audit-round round-commits a1b2c3",
  )
  assert.equal(
    directFixAuditCommand([sha1, sha2]),
    "pnpm audit-round round-commits a1b2c3 d4e5f6",
  )
  assert.equal(directFixNotice(source, [], []), null)
  assert.equal(seedNotice(source, []), null)
  assert.equal(
    seedNotice(source, [
      {
        name: "roster-owner",
        scope: "roster ownership",
        files: [source],
        tier: "A",
        rarity: "ordinary",
      },
      {
        name: "roster-import",
        scope: "roster import",
        files: [source],
        tier: "B",
        rarity: "rare",
        harm: "low",
      },
    ]),
    [
      `Seeds stored: ${source}`,
      "These findings need a plan, so no code changed for them.",
      "1. [A] roster-owner (ordinary)",
      "   Try: pnpm audit-round file-audit build roster-owner",
      "2. [B] roster-import (rare, low harm)",
      "   Try: pnpm audit-round file-audit build roster-import",
      "Scope and files: pnpm audit-round file-audit print",
      "Or open a plan from a seed in a chat in the plan checkout, or leave it stored.",
    ].join("\n"),
  )

  const multiNotice = directFixNotice(
    source,
    [sha1, sha2],
    [
      { tier: "A", title: "Data loss on save" },
      { tier: "B", title: "Missing guard" },
    ],
  )
  assert.ok(multiNotice !== null)
  assert.match(multiNotice, /no audit has read these commits\./)
  assert.match(multiNotice, /Commits: a1b2c3, d4e5f6/)
  assert.match(multiNotice, /1\. \[A\] Data loss on save/)
  assert.match(multiNotice, /2\. \[B\] Missing guard/)
  assert.match(
    multiNotice,
    /Audit these commits: pnpm audit-round round-commits a1b2c3 d4e5f6/,
  )

  const summary = fileAuditRunSummary(
    [
      {
        source: "packages/domain/src/types.ts",
        record: {
          result: "sound",
          head: baseHead,
          lines: 40,
          fixedFindings: 0,
          commits: [],
          seeds: [],
          auditors: [
            {
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
              reported: 0,
              keptFix: { A: 0, B: 0, C: 0, D: 0 },
              keptSeed: { A: 0, B: 0, C: 0, D: 0 },
              dropped: { A: 0, B: 0, C: 0, D: 0 },
              milliseconds: 0,
            },
          ],
        },
      },
      {
        source: "packages/domain/src/roster.ts",
        record: {
          result: "findings",
          head: sha1,
          lines: 120,
          fixedFindings: 1,
          commits: [sha1],
          seeds: [
            {
              name: "roster-owner",
              scope: "roster ownership",
              files: ["packages/domain/src/roster.ts"],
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
              keptFix: { A: 0, B: 1, C: 0, D: 0 },
              keptSeed: { A: 0, B: 1, C: 0, D: 0 },
              dropped: { A: 0, B: 0, C: 0, D: 0 },
              milliseconds: 0,
            },
          ],
        },
      },
      {
        source: "packages/domain/src/course.ts",
        record: {
          result: "findings",
          head: baseHead,
          lines: 90,
          fixedFindings: 0,
          commits: [],
          seeds: [
            {
              name: "course-owner",
              scope: "course ownership",
              files: ["packages/domain/src/course.ts"],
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
              milliseconds: 0,
            },
          ],
        },
      },
    ],
    null,
    180_000,
  )
  assert.equal(
    summary,
    [
      "1. sound — packages/domain/src/types.ts",
      "2. findings — packages/domain/src/roster.ts (1 finding fixed, 1 seed)",
      "   Direct fix commit: a1b2c3 (no plan, not audited)",
      "   Audit: pnpm audit-round round-commits a1b2c3",
      "   Seed: roster-owner",
      "3. findings — packages/domain/src/course.ts (1 seed)",
      "   Seed: course-owner",
      "",
      "3 files read: 1 sound, 2 with findings (1 finding fixed, 2 seeds).",
      "Run time 3:00 min, average 1:00 min per file.",
    ].join("\n"),
  )
})
