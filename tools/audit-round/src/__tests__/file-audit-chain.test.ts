import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import {
  markFileAuditChainEnded,
  runFileAuditChain,
} from "../file-audit-chain.js"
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
import { fileAuditSeriesEvidence, roundCommitKey } from "../series-evidence.js"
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
    auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
    vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
    coders: testSettings.fileAudit.coders,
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

async function chainFixture(t: TestContext, maximumAutomaticRounds = 10) {
  const root = await mkdtemp(join(tmpdir(), "audit-round-file-chain-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const context = testContext(join(root, "repo-edu"), "implementation")
  await mkdir(context.roundRoot, { recursive: true })
  const settings = fileAuditSettings(maximumAutomaticRounds)
  let currentTime = Date.parse("2026-12-09T10:00:00.000Z")
  let currentHead = baseHead
  const commitTimes = new Map<string, string>()
  const roundCalls: PhaseInput[][] = []
  const messages: string[] = []

  const runWithPlan = async (
    plan: readonly PlannedRound[],
    runSettings: RoundSettings = settings,
  ) => {
    let stepIndex = 0
    return runFileAuditChain(
      {
        ...context,
        target: fileTarget,
        settings: runSettings,
        releases,
      },
      {
        readRounds: readFileAuditRoundData,
        markChainEnded: markFileAuditChainEnded,
        readRecords: readFileAuditRecords,
        writeRecord: writeFileAuditRecord,
        readHead: async () => currentHead,
        countLines: async () => 142,
        readCommitTimes: async (_root, shas) =>
          new Map(
            shas.flatMap((sha) => {
              const time = commitTimes.get(sha)
              return time === undefined ? [] : [[sha, time] as const]
            }),
          ),
        message: async (text) => {
          messages.push(text)
        },
        runRound: async (call) => {
          const planned = plan[stepIndex++]
          assert.ok(planned, `Unexpected extra round ${stepIndex}`)
          const started = currentTime
          currentTime += 60_000
          const run = await roundRunCore(
            {
              ...context,
              ...call.target,
              ...call.fixer,
              auditor: call.seat.assistant,
              auditorSelectionSource: "settings",
              override: call.seat.override,
              pool: call.pool,
              knownSeeds: call.knownSeeds,
              chainStart: call.chainStart,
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
                // Advance time past started so the fix commit dates after audit start.
                currentTime += 60_000
                commitTimes.set(
                  committed.sha,
                  new Date(currentTime).toISOString(),
                )
                return [committed]
              },
              writeSettledRound: (commits, account) => {
                output.writeSettledRound(commits, account)
              },
              seriesEvidence: async () => {
                const rounds = await readFileAuditRoundData(
                  context.evidenceRoot,
                  source,
                )
                return fileAuditSeriesEvidence({
                  label: fileLabel,
                  rounds,
                  roundCommitTimes: new Map(
                    [...commitTimes].map(([sha, iso]) => [
                      roundCommitKey("repo-edu", sha),
                      Date.parse(iso),
                    ]),
                  ),
                })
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
  }

  return { context, roundCalls, messages, runWithPlan }
}

test("Decision 9 case 1: first read with no finding ends after one audit and records sound", async (t) => {
  const f = await chainFixture(t)
  const outcome = await f.runWithPlan([{ findings: [] }])

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(outcome.ending, "complete")
  assert.equal(outcome.rounds, 1)
  assert.deepEqual(outcome.record, {
    result: "sound",
    head: baseHead,
    lines: 142,
    fixedFindings: 0,
    commits: [],
    seeds: [],
  })
  assert.deepEqual(
    f.roundCalls.map((calls) => calls.map((call) => call.phase)),
    [["audit"]],
  )
  assert.deepEqual(await readFileAuditRecords(f.context.evidenceRoot), {
    [source]: outcome.record,
  })
})

test("Decision 9 case 2: fixing a tier A or B finding triggers a second read until a clean read ends the chain", async (t) => {
  const f = await chainFixture(t)
  const fixSha = "1".repeat(40)
  const outcome = await f.runWithPlan([
    {
      findings: [noPlanFinding(1, "B")],
      fixCommit: {
        sha: fixSha,
        tier: "B",
        findingNumber: 1,
        title: "Missing roster guard",
      },
    },
    { findings: [] },
  ])

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(outcome.ending, "complete")
  assert.equal(outcome.rounds, 2)
  assert.deepEqual(outcome.record, {
    result: "findings",
    head: fixSha,
    lines: 142,
    fixedFindings: 1,
    commits: [fixSha],
    seeds: [],
  })
  assert.deepEqual(
    f.roundCalls.map((calls) => calls.map((call) => call.phase)),
    [["audit", "vet", "fix"], ["audit"]],
  )
})

test("Decision 9 case 3: seeds-only and C-or-D-only fix rounds end the chain without a second read", async (t) => {
  // 3a: seed-only round ends the chain with no commit and stores the seed.
  const seedCase = await chainFixture(t)
  const seedOutcome = await seedCase.runWithPlan([
    { findings: [seedFinding(1)] },
  ])
  assert.equal(seedOutcome.status, "finished")
  if (seedOutcome.status !== "finished") return
  assert.equal(seedOutcome.ending, "complete")
  assert.equal(seedOutcome.rounds, 1)
  assert.deepEqual(seedOutcome.record, {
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
  })

  // 3b & 3c: findings revised down to C or D are fixed and end the chain.
  for (const revisedTier of ["C", "D"] as const) {
    const minorCase = await chainFixture(t)
    const sha = (revisedTier === "C" ? "3" : "4").repeat(40)
    const outcome = await minorCase.runWithPlan([
      {
        findings: [noPlanFinding(1, "B")],
        vetVerdict: "revise",
        revisedTier,
        rebuttalAnswer: "agree",
        fixCommit: {
          sha,
          tier: revisedTier,
          findingNumber: 1,
          title: "Minor roster guard",
        },
      },
    ])
    assert.equal(outcome.status, "finished")
    if (outcome.status !== "finished") return
    assert.equal(outcome.ending, "complete")
    assert.equal(outcome.rounds, 1)
    assert.deepEqual(outcome.record, {
      result: "findings",
      head: sha,
      lines: 142,
      fixedFindings: 1,
      commits: [sha],
      seeds: [],
    })
  }
})

test("Decision 9 case 4: reaching maximumAutomaticRounds ends the chain, writes the record and lets a named re-read start fresh", async (t) => {
  const f = await chainFixture(t, 2)
  const sha1 = "1".repeat(40)
  const sha2 = "2".repeat(40)
  const capped = await f.runWithPlan([
    {
      findings: [noPlanFinding(1, "B", "First bug")],
      fixCommit: { sha: sha1, tier: "B", findingNumber: 1, title: "First bug" },
    },
    {
      findings: [noPlanFinding(1, "A", "Second bug")],
      fixCommit: {
        sha: sha2,
        tier: "A",
        findingNumber: 1,
        title: "Second bug",
      },
    },
  ])

  assert.equal(capped.status, "finished")
  if (capped.status !== "finished") return
  assert.equal(capped.ending, "limit")
  assert.equal(capped.rounds, 2)
  assert.deepEqual(capped.record, {
    result: "findings",
    head: sha2,
    lines: 142,
    fixedFindings: 2,
    commits: [sha1, sha2],
    seeds: [],
  })
  const storedAfterCap = await readFileAuditRoundData(
    f.context.evidenceRoot,
    source,
  )
  assert.equal(storedAfterCap.length, 2)
  assert.equal(storedAfterCap[1].chainEnded, true)

  // A subsequent named read starts a fresh chain (round 3) and replaces the record.
  const fresh = await f.runWithPlan([{ findings: [] }])
  assert.equal(fresh.status, "finished")
  if (fresh.status !== "finished") return
  assert.equal(fresh.ending, "complete")
  assert.equal(fresh.rounds, 1)
  assert.deepEqual(fresh.record, {
    result: "sound",
    head: sha2,
    lines: 142,
    fixedFindings: 0,
    commits: [],
    seeds: [],
  })
  const storedAfterFresh = await readFileAuditRoundData(
    f.context.evidenceRoot,
    source,
  )
  assert.equal(storedAfterFresh.length, 3)
  assert.equal(storedAfterFresh[2].chainStart, 3)
})

test("stored seeds from peer records and earlier rounds of the chain are handed to both audit and vet, excluding own prior record", async (t) => {
  const f = await chainFixture(t)
  // Peer file holds a seed naming source; unrelated file does not; source holds an old record.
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
  })

  const fixSha = "5".repeat(40)
  const outcome = await f.runWithPlan([
    // Round 1: fixes tier B + keeps an intra-chain seed -> triggers Round 2.
    {
      findings: [
        noPlanFinding(1, "B", "Missing guard"),
        seedFinding(2, "intra-chain-seed", [source, peerSource]),
      ],
      fixCommit: {
        sha: fixSha,
        tier: "B",
        findingNumber: 1,
        title: "Missing guard",
      },
    },
    // Round 2: reports a finding that vet drops -> both audit and vet run, chain ends.
    {
      findings: [noPlanFinding(1, "B", "Already fixed")],
      vetVerdict: "drop",
      rebuttalAnswer: "agree",
    },
  ])

  assert.equal(outcome.status, "finished")
  if (outcome.status !== "finished") return
  assert.equal(outcome.rounds, 2)

  const expectedRound1Seeds = {
    seeds: [
      {
        source: peerSource,
        name: "peer-shared-seed",
        scope: "shared roster workflow contract",
        files: [peerSource, source],
      },
    ],
  }
  const expectedRound2Seeds = {
    seeds: [
      ...expectedRound1Seeds.seeds,
      {
        source,
        name: "intra-chain-seed",
        scope: "who owns roster import normalisation and duplicate checks",
        files: [source, peerSource],
      },
    ],
  }

  // Round 1 audit and vet both receive only the peer seed (not unrelated or stale own seed).
  const round1Audit = f.roundCalls[0].find((call) => call.phase === "audit")
  const round1Vet = f.roundCalls[0].find((call) => call.phase === "vet")
  assert.deepEqual(round1Audit?.arguments.at(-1), expectedRound1Seeds)
  assert.deepEqual(round1Vet?.arguments.at(-1), expectedRound1Seeds)

  // Round 2 audit and vet both receive the peer seed PLUS Round 1's intra-chain seed.
  const round2Audit = f.roundCalls[1].find((call) => call.phase === "audit")
  const round2Vet = f.roundCalls[1].find((call) => call.phase === "vet")
  assert.deepEqual(round2Audit?.arguments.at(-1), expectedRound2Seeds)
  assert.deepEqual(round2Vet?.arguments.at(-1), expectedRound2Seeds)

  // Final record replaces source's old record and preserves peer records.
  const allRecords = await readFileAuditRecords(f.context.evidenceRoot)
  assert.deepEqual(Object.keys(allRecords), [
    peerSource,
    unrelatedSource,
    source,
  ])
  assert.deepEqual(allRecords[source].seeds, [
    {
      name: "intra-chain-seed",
      scope: "who owns roster import normalisation and duplicate checks",
      files: [source, peerSource],
      tier: "B",
      rarity: "rare",
      harm: "high",
    },
  ])
})

test("a chain that stops midway writes no record and continues its stopped round with stored knownSeeds on rerun", async (t) => {
  const f = await chainFixture(t)
  const stopped = await f.runWithPlan([
    {
      findings: [noPlanFinding(1, "B")],
      awaitRuling: true,
    },
  ])

  assert.equal(stopped.status, "stopped")
  if (stopped.status !== "stopped") return
  assert.equal(stopped.outcome, "awaiting-ruling")
  assert.equal(stopped.rounds, 1)
  // No record is written while the chain is stopped midway.
  assert.deepEqual(await readFileAuditRecords(f.context.evidenceRoot), {})

  // Another file adds a seed naming source while source's round 1 is paused.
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
  })

  // Rerun continues round 1 (skipping audit and vet because both reports exist)
  // then runs round 2 with the newly stored peer seed.
  const fixSha = "6".repeat(40)
  const resumed = await f.runWithPlan([
    {
      findings: [noPlanFinding(1, "B")],
      fixCommit: {
        sha: fixSha,
        tier: "B",
        findingNumber: 1,
        title: "Missing roster guard",
      },
    },
    { findings: [] },
  ])

  assert.equal(resumed.status, "finished")
  if (resumed.status !== "finished") return
  assert.equal(resumed.ending, "complete")
  assert.equal(resumed.rounds, 2)
  assert.equal(resumed.record.fixedFindings, 1)
  assert.deepEqual(resumed.record.commits, [fixSha])

  // Round 1 continued directly into fix (audit and vet reused), keeping its original empty knownSeeds.
  assert.deepEqual(
    f.roundCalls[1].map((call) => call.phase),
    ["fix"],
  )
  // Round 2 fresh audit received the peer seed added while paused.
  const round2Audit = f.roundCalls[2].find((call) => call.phase === "audit")
  assert.deepEqual(round2Audit?.arguments.at(-1), {
    seeds: [
      {
        source: peerSource,
        name: "added-while-paused",
        scope: "added after round 1 audit ran",
        files: [peerSource, source],
      },
    ],
  })

  const rounds = await readFileAuditRoundData(f.context.evidenceRoot, source)
  assert.equal(rounds.length, 2)
  assert.equal(rounds[0].round, 1)
  assert.deepEqual(rounds[0].knownSeeds, [])
  assert.equal(rounds[0].findings[0].reviews[0].vet, vetTag)
  assert.equal(rounds[1].round, 2)
  assert.equal(rounds[1].knownSeeds?.length, 1)
})

test("continuing a vet-failed file round hands vet the stored knownSeeds rather than seeds added later", async (t) => {
  const f = await chainFixture(t)
  const stopped = await f.runWithPlan([
    { findings: [seedFinding(1)], failVet: true },
  ])
  assert.equal(stopped.status, "stopped")
  if (stopped.status !== "stopped") return
  assert.equal(stopped.outcome, "failed")

  // A peer seed arrives after audit finished and before vet resumes.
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
  })

  const resumed = await f.runWithPlan([{ findings: [seedFinding(1)] }])
  assert.equal(resumed.status, "finished")
  if (resumed.status !== "finished") return
  assert.equal(resumed.rounds, 1)
  assert.deepEqual(
    f.roundCalls[1].map((call) => call.phase),
    ["vet", "fix"],
  )
  // Vet receives no seed scope because round 1's audit ran with empty knownSeeds.
  const continuedVet = f.roundCalls[1].find((call) => call.phase === "vet")
  assert.equal(continuedVet?.arguments.length, 2)
})

test("a chain resumed after a finished round counts every finished round of the chain", async (t) => {
  const completeCase = await chainFixture(t)
  const fixSha = "7".repeat(40)
  const stoppedComplete = await completeCase.runWithPlan([
    {
      findings: [noPlanFinding(1, "B")],
      fixCommit: {
        sha: fixSha,
        tier: "B",
        findingNumber: 1,
        title: "Missing roster guard",
      },
    },
    {
      findings: [noPlanFinding(1, "B", "Already fixed")],
      failVet: true,
    },
  ])
  assert.equal(stoppedComplete.status, "stopped")
  if (stoppedComplete.status !== "stopped") return
  assert.equal(stoppedComplete.outcome, "failed")
  assert.equal(stoppedComplete.rounds, 2)
  assert.deepEqual(
    await readFileAuditRecords(completeCase.context.evidenceRoot),
    {},
  )

  const resumedComplete = await completeCase.runWithPlan([
    {
      findings: [noPlanFinding(1, "B", "Already fixed")],
      vetVerdict: "drop",
      rebuttalAnswer: "agree",
    },
  ])
  assert.equal(resumedComplete.status, "finished")
  if (resumedComplete.status !== "finished") return
  assert.equal(resumedComplete.ending, "complete")
  assert.equal(resumedComplete.rounds, 2)
  assert.deepEqual(resumedComplete.record, {
    result: "findings",
    head: fixSha,
    lines: 142,
    fixedFindings: 1,
    commits: [fixSha],
    seeds: [],
  })
  assert.match(
    completeCase.messages.at(-1) ?? "",
    /automatic auditor series stopped after 1 round\./,
  )

  const limitCase = await chainFixture(t, 2)
  const sha1 = "8".repeat(40)
  const sha2 = "9".repeat(40)
  const stoppedLimit = await limitCase.runWithPlan([
    {
      findings: [noPlanFinding(1, "B", "First bug")],
      fixCommit: {
        sha: sha1,
        tier: "B",
        findingNumber: 1,
        title: "First bug",
      },
    },
    {
      findings: [noPlanFinding(1, "B", "Second bug")],
      awaitRuling: true,
    },
  ])
  assert.equal(stoppedLimit.status, "stopped")
  if (stoppedLimit.status !== "stopped") return
  assert.equal(stoppedLimit.outcome, "awaiting-ruling")
  assert.equal(stoppedLimit.rounds, 2)

  const resumedLimit = await limitCase.runWithPlan(
    [
      {
        findings: [noPlanFinding(1, "B", "Second bug")],
        fixCommit: {
          sha: sha2,
          tier: "B",
          findingNumber: 1,
          title: "Second bug",
        },
      },
    ],
    fileAuditSettings(1),
  )
  assert.equal(resumedLimit.status, "finished")
  if (resumedLimit.status !== "finished") return
  assert.equal(resumedLimit.ending, "limit")
  assert.equal(resumedLimit.rounds, 2)
  assert.deepEqual(resumedLimit.record, {
    result: "findings",
    head: sha2,
    lines: 142,
    fixedFindings: 2,
    commits: [sha1, sha2],
    seeds: [],
  })
})
