import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import { completeClean } from "../clean.js"
import { type ExecutionContext, executionContext } from "../context.js"
import { prepareParallelRound, runMultiFileRound } from "../file-audit-round.js"
import { RoundOutput } from "../output.js"
import { roundRun } from "../output-runs.js"
import type { PhaseInput, PhaseResult } from "../phase.js"
import { replayRows } from "../replay.js"
import { runRound } from "../round.js"
import type { CommitMergeRoundData, CommitRoundData } from "../round-data.js"
import {
  readSeriesRoundData,
  roundDataFilename,
  writeRoundEntries,
} from "../round-data-files.js"
import type { RoundDependencies } from "../round-dependencies.js"
import { RunClock } from "../run-clock.js"
import { runSeedTryChain, seriesFixCommits } from "../seed-try-chain.js"
import {
  seedTryCopyPath,
  seedTryFolder,
  seedTrySeriesSchema,
} from "../seed-try-records.js"
import { listedSeat } from "../selection.js"
import { readSeriesEvidence } from "../series-evidence.js"
import type { RoundSettings } from "../settings.js"
import { roundContext } from "../target.js"
import { releases, testSettings } from "./configured-runner.js"
import {
  fixtureBuildCopy,
  fixtureRepository,
  fixtureTries,
} from "./git-fixture.js"
import { writePhaseInstructions } from "./helpers.js"

const seedSource = "packages/application/src/create-handler.ts"
const seedName = "create-result"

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

async function chainFixture(t: TestContext, build = 1) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "audit-round-seed-try-chain-")),
  )
  t.after(() => rm(root, { recursive: true, force: true }))

  const repoRoot = join(root, "repo-edu")
  const planRoot = join(root, "plan")
  const evidenceRoot = join(root, "plan-evidence")
  await mkdir(repoRoot, { recursive: true })
  await mkdir(join(planRoot, "active"), { recursive: true })
  await mkdir(join(evidenceRoot, "active"), { recursive: true })
  await writePhaseInstructions(repoRoot, planRoot)
  await writeFile(join(repoRoot, "pnpm-workspace.yaml"), "packages: []\n")
  await mkdir(join(repoRoot, "packages/application/src"), { recursive: true })
  await writeFile(
    join(repoRoot, seedSource),
    "export function createRepos() { return { created: 1 } }\n",
  )

  await fixtureRepository(repoRoot)
  await git(repoRoot, ["add", "--all"])
  await git(repoRoot, [
    "commit",
    "-q",
    "-m",
    "gbx growth-none c1 chore(repo): initial fixture",
  ])
  const startCommit = await git(repoRoot, ["rev-parse", "HEAD"])

  await fixtureRepository(planRoot)
  await git(planRoot, ["add", "--all"])
  await git(planRoot, ["commit", "-q", "-m", "gbx docs(plan): init"])

  await fixtureRepository(evidenceRoot)
  const mainContext = await executionContext(repoRoot)

  const copyPath = seedTryCopyPath(
    repoRoot,
    `repo-edu-try-${seedName}-${build}`,
  )
  await fixtureTries(repoRoot)
  await fixtureBuildCopy(
    repoRoot,
    copyPath,
    startCommit,
    `${seedName}/try-1/build-${build}`,
  )
  const copyContext = await executionContext(copyPath)

  // Land one build commit in the worktree copy.
  await writeFile(
    join(copyPath, seedSource),
    "export function createRepos() { return { created: 1, failed: [] } }\n",
  )
  await git(copyPath, ["add", seedSource])
  await git(copyPath, [
    "commit",
    "-q",
    "-m",
    `${seedName}/try-1-build-${build} gbh growth-none !B1 redesign(pkg-application): report partial create failures`,
  ])
  const buildCommit = await git(copyPath, ["rev-parse", "HEAD"])
  const tryFolder = seedTryFolder(evidenceRoot, seedName, 1)
  await mkdir(tryFolder, { recursive: true })

  // Distinct selections for every role so assertions prove routing.
  const settings: RoundSettings = {
    ...testSettings,
    coders: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
    implementationAudit: {
      ...testSettings.implementationAudit,
      auditors: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      ruler: { assistant: "claude", model: "opus", effort: "high" },
    },
    fileAudit: {
      ...testSettings.fileAudit,
      auditors: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      merger: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
          { assistant: "claude", model: "opus", effort: "high" },
        ],
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }

  return {
    root,
    repoRoot,
    planRoot,
    evidenceRoot,
    mainContext,
    copyPath,
    copyContext,
    startCommit,
    buildCommit,
    tryFolder,
    settings,
  }
}

function silentTerminal() {
  return {
    write: () => {},
    status: () => {},
    clear: () => {},
  }
}

async function readLandedRecord(
  cwd: string,
  sha: string,
  repository: "repo-edu" | "plan",
) {
  const [subject, message] = await Promise.all([
    git(cwd, ["show", "-s", "--format=%s", sha]),
    git(cwd, ["show", "-s", "--format=%B", sha]),
  ])
  return { repository, sha, subject, message }
}

function controlledRoundRunner(input: {
  readonly copyContext: ExecutionContext
  readonly settings: RoundSettings
  readonly now: () => number
  readonly runPhase: Omit<RoundDependencies["runPhase"], "merge"> & {
    readonly merge?: RoundDependencies["runPhase"]["merge"]
  }
}) {
  const { copyContext, settings, now, runPhase } = input
  const chainSession = roundContext(copyContext, "implementation")
  return async (
    roundCall: Parameters<Parameters<typeof runSeedTryChain>[1]["runRound"]>[0],
  ) => {
    const buildDependencies = (
      active: RoundOutput,
      form: string | undefined,
    ): RoundDependencies => ({
      checkFile: async (file) => {
        if (!(await readFile(file, "utf8")).trim())
          throw new Error(`Empty: ${file}`)
      },
      completeClean: async (cleanInput) => {
        // Record the audit phase on active so commitStamps has its auditor record.
        const stamps = active.commitStamps() ?? {
          auditor: "abh",
          phases: "audit: claude-opus-5-5 high\nAudit took 0 min.",
          form: form ?? null,
        }
        return completeClean(cleanInput, stamps)
      },
      readHead: (cwd) => git(cwd, ["rev-parse", "HEAD"]),
      readSteps: async () => [],
      requireCommittedFile: async () => {},
      resolvePlan: async () => {
        throw new Error("Unexpected plan lookup in commit series")
      },
      fileExists: async (file) => {
        try {
          await stat(file)
          return true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
          throw error
        }
      },
      archiveRoundData: async () => null,
      moveRoundFiles: async () => ({ folder: "", names: [] }),
      readRecords: async (cwd, before, repository) => {
        const out = await git(cwd, ["rev-list", "--reverse", `${before}..HEAD`])
        const shas = out.length === 0 ? [] : out.split("\n")
        return Promise.all(
          shas.map((sha) => readLandedRecord(cwd, sha, repository)),
        )
      },
      readRecord: readLandedRecord,
      runPhase: {
        ...runPhase,
        merge:
          runPhase.merge ??
          (async () => {
            throw new Error("Unexpected merge phase in commit series")
          }),
      },
      glance: async () => ({ due: false, text: "not due" }),
      chainGlance: async () => {
        throw new Error("Unexpected chain glance when watch is disabled")
      },
      watchEvidence: async () => ({
        evidence: "",
        heads: { "repo-edu": "", plan: "" },
      }),
      seriesEvidence: readSeriesEvidence,
      chainDeferrals: async () => "none",
      writeSettledRound: (commits, account, multiFile, storedWatch) =>
        active.writeSettledRound(commits, account, multiFile, storedWatch),
      setCommitCredit: (key) => active.setCommitCredit(key),
      writeWatchDocument: async () => {},
      writeWatchRecord: async () => {},
      requestRuling: async () => null,
    })
    const parallel = await prepareParallelRound(
      {
        ...chainSession,
        ...roundCall.target,
        ...roundCall.fixer,
        auditors: roundCall.auditors,
        pool: roundCall.pool,
      },
      now,
      releases,
      settings,
      `pnpm audit-round file-audit build ${seedName}`,
    )
    if (parallel !== null) {
      const active = new RoundOutput(parallel.run, {
        terminal: silentTerminal(),
        clock: new RunClock(now),
      })
      try {
        const round = await runMultiFileRound(
          parallel.runInput,
          buildDependencies(active, parallel.run.form),
          releases,
          settings,
        )
        active.finish(round)
        return { round }
      } finally {
        active.close()
      }
    }
    const seat = listedSeat(roundCall.auditors[0])
    const setup = {
      ...chainSession,
      ...roundCall.target,
      ...roundCall.fixer,
      auditor: seat.assistant,
      auditorSelectionSource: "settings" as const,
      override: seat.override,
      pool: roundCall.pool,
    }
    const run = await roundRun(
      setup,
      now(),
      releases,
      settings,
      `pnpm audit-round file-audit build ${seedName}`,
    )
    const active = new RoundOutput(run, {
      terminal: silentTerminal(),
      clock: new RunClock(now),
    })
    try {
      const round = await runRound(
        {
          ...run.setup,
          documents: run.documents,
          transcript: run.paths.markdown,
          watch: null,
          ...(run.stored === undefined ? {} : { stored: run.stored }),
        },
        buildDependencies(active, run.form),
        releases,
        settings,
      )
      active.finish(round)
      return { round }
    } finally {
      active.close()
    }
  }
}

test("a try chain fixes a tier B finding in its copy using fileAudit.seedTry lists and the chain coder, keeps files in the try folder and stays out of replay", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0] // gemini
  const seen: {
    audits: PhaseInput<"audit">[]
    vets: PhaseInput<"vet">[]
    fixes: PhaseInput<"fix">[]
  } = { audits: [], vets: [], fixes: [] }
  let fixSha = ""
  // Advance synthetic clock beyond real Git commit second on every round start.
  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }

  const runRoundFn = controlledRoundRunner({
    copyContext: f.copyContext,
    settings: f.settings,
    now,
    runPhase: {
      audit: async (input): Promise<PhaseResult<"audit">> => {
        seen.audits.push(input)
        await writeFile(input.arguments[0], "# Audit\n")
        if (seen.audits.length === 1) {
          return {
            status: "finished",
            sessionId: "audit-1",
            report: {
              settling: "",
              judgedRepos: ["repo-edu"],
              findings: [
                {
                  number: 1,
                  title: "Create drops repository failure details",
                  tier: "B",
                  reach: "end-user",
                  rarity: "rare",
                  harm: "high",
                  complexity: "low",
                  growthPattern: "none",
                  location: {
                    kind: "repo-edu",
                    area: "pkg-application",
                    covers: [],
                  },
                },
              ],
            },
          }
        }
        return {
          status: "finished",
          sessionId: "audit-2",
          report: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
        }
      },
      vet: async (input): Promise<PhaseResult<"vet">> => {
        seen.vets.push(input)
        await writeFile(input.arguments[1], "# Vet\n")
        return {
          status: "finished",
          sessionId: "vet-1",
          reviews: [{ number: 1, tier: "B", verdict: "accept" }],
        }
      },
      rebut: async () => {
        throw new Error("Accepted finding should skip rebuttal")
      },
      rule: async () => {
        throw new Error("Uncontested finding should skip ruler")
      },
      fix: async (input): Promise<PhaseResult<"fix">> => {
        seen.fixes.push(input)
        await writeFile(
          join(input.cwd, seedSource),
          "export function createRepos() { return { created: 1, failed: ['repo-a'] } }\n",
        )
        await git(input.cwd, ["add", seedSource])
        await git(input.cwd, [
          "commit",
          "-q",
          "-m",
          `${seedName}/try-1-build-1-audit abh growth-low B1 fix(pkg-application): preserve failed repository names`,
          "-m",
          [
            "audit, vet: claude-opus-5-5 high",
            "fix: gemini-4-neon high",
            "Audit and vet took 0 min.",
            "",
            "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:high] [complexity:low] Repository failure names: keep failed repository details in the result.",
            "- Burden: adds one failure entry per rejected repository with no cross-module coordination.",
          ].join("\n"),
        ])
        fixSha = await git(input.cwd, ["rev-parse", "HEAD"])
        return { status: "finished", sessionId: "fix-1", settling: null }
      },
      watch: async () => {
        throw new Error("Commit series must not run watch")
      },
      close: async () => {
        throw new Error("Commit series must not run close")
      },
    },
  })

  const series = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    { runRound: runRoundFn },
  )

  assert.equal(series.status, "finished")
  assert.equal(series.ending, "complete")
  assert.equal(series.label, label)
  assert.equal(series.rounds, 2)
  assert.deepEqual(series.commits, [fixSha])
  assert.deepEqual(series.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
    { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
  ])
  assert.deepEqual(series.lines, { source: 1, test: 0 })
  assert.equal(typeof series.milliseconds, "number")
  assert.ok(series.milliseconds >= 0)

  // Routing: fileAudit.seedTry auditors & vetters, chain's own coder as fixer, copy cwd.
  assert.equal(seen.audits.length, 2)
  assert.equal(seen.vets.length, 1)
  assert.equal(seen.fixes.length, 1)
  assert.equal(seen.audits[0].assistant, "claude")
  assert.equal(seen.vets[0].assistant, "claude")
  assert.equal(seen.fixes[0].assistant, "gemini")
  assert.equal(seen.fixes[0].cwd, f.copyContext.repoEduRoot)

  // Round 1 audited buildCommit; Round 2 audited [buildCommit, fixSha] with originalCommits: [buildCommit].
  const round1Group = seen.audits[0].arguments[1]
  const round2Group = seen.audits[1].arguments[1]
  assert.ok(typeof round1Group === "object" && "commits" in round1Group)
  assert.ok(typeof round2Group === "object" && "commits" in round2Group)
  assert.deepEqual(round1Group.commits, [f.buildCommit])
  assert.deepEqual(round1Group.originalCommits, [f.buildCommit])
  assert.deepEqual(round2Group.commits, [f.buildCommit, fixSha])
  assert.deepEqual(round2Group.originalCommits, [f.buildCommit])
  assert.equal("seedTry" in round1Group, false)

  // Round files and round data stay in tryFolder; active/ and commits/ stay untouched.
  const tryEntries = await readdir(f.tryFolder)
  assert.ok(tryEntries.includes(`${label}-rounds.json`))
  assert.ok(tryEntries.some((name) => name.startsWith(`${label}-01-`)))
  assert.ok(tryEntries.some((name) => name.startsWith(`${label}-02-`)))
  assert.deepEqual(await readdir(join(f.evidenceRoot, "active")), [])
  await assert.rejects(stat(join(f.evidenceRoot, "commits")), {
    code: "ENOENT",
  })

  // Main repo HEAD is untouched; replay ignores try-folder series data.
  assert.equal(await git(f.repoRoot, ["rev-parse", "HEAD"]), f.startCommit)
  assert.deepEqual(await replayRows(f.mainContext), [])

  // Stored round data records both rounds, including clean round 2's T3 commit.
  const storedRounds = await readSeriesRoundData(
    { roundRoot: f.tryFolder },
    label,
  )
  assert.equal(storedRounds.length, 2)
  assert.equal(storedRounds[0].status, "finished")
  assert.equal(storedRounds[1].status, "finished")
  assert.equal(storedRounds[1].answer?.judge.answer, "stop")
})

test("a C-tier contest in a try chain uses implementationAudit.ruler", async (t) => {
  const f = await chainFixture(t)
  const coder = f.settings.fileAudit.seedTry.coders[0]
  const ruled: PhaseInput<"rule">[] = []
  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }

  const runRoundFn = controlledRoundRunner({
    copyContext: f.copyContext,
    settings: f.settings,
    now,
    runPhase: {
      audit: async (input) => {
        await writeFile(input.arguments[0], "# Audit\n")
        return {
          status: "finished",
          sessionId: "audit-1",
          report: {
            settling: "",
            judgedRepos: ["repo-edu"],
            findings: [
              {
                number: 1,
                title: "Narrow helper error text",
                tier: "C",
                reach: "developer",
                rarity: "ordinary",
                complexity: "none",
                growthPattern: "none",
                location: {
                  kind: "repo-edu",
                  area: "pkg-application",
                  covers: [],
                },
              },
            ],
          },
        }
      },
      vet: async (input) => {
        await writeFile(input.arguments[1], "# Vet\n")
        return {
          status: "finished",
          sessionId: "vet-1",
          reviews: [{ number: 1, tier: "C", verdict: "drop" }],
        }
      },
      rebut: async (input) => {
        await writeFile(input.arguments.at(-1) as string, "# Rebut\n")
        return {
          status: "finished",
          sessionId: "rebut-1",
          answers: [{ number: 1, tier: "C", vet: "abh", answer: "contest" }],
        }
      },
      rule: async (input) => {
        ruled.push(input)
        await writeFile(input.arguments.at(-2) as string, "# Ruler\n")
        return {
          status: "finished",
          sessionId: "rule-1",
          reading: {
            sources: [],
            winners: [
              {
                number: 1,
                tier: "C",
                winner: "report",
                reason: "The error text omits the failing team.",
                choice: null,
              },
            ],
          },
        }
      },
      fix: async (input) => {
        await writeFile(
          join(input.cwd, seedSource),
          "export function createRepos() { return { created: 1, failed: [], note: 'clear' } }\n",
        )
        await git(input.cwd, ["add", seedSource])
        await git(input.cwd, [
          "commit",
          "-q",
          "-m",
          `${seedName}/try-1-build-1-audit abh growth-none c1 fix(pkg-application): clarify helper error`,
          "-m",
          [
            "audit, vet, rebut: claude-opus-5-5 high",
            "fix: gemini-4-neon high",
            "Audit, vet and rebuttal took 0 min.",
            "",
            "- [C] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Narrow helper error text: include team name.",
            "- Burden: wording adjustment only.",
          ].join("\n"),
        ])
        return { status: "finished", sessionId: "fix-1", settling: null }
      },
      watch: async () => {
        throw new Error("No watch")
      },
      close: async () => {
        throw new Error("No close")
      },
    },
  })

  const series = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    { runRound: runRoundFn },
  )

  assert.equal(ruled.length, 1)
  assert.equal(
    ruled[0].assistant,
    f.settings.implementationAudit.ruler.assistant,
  )
  assert.equal(ruled[0].model.model.source, "audit-round implementation ruler")
  assert.equal(series.status, "finished")
  assert.equal(series.ending, "complete")
  assert.equal(series.rounds, 1)
  assert.equal(series.commits.length, 1)
  assert.deepEqual(series.findingsByRound, [
    { round: 1, kept: { A: 0, B: 0, C: 1, D: 0 } },
  ])
  assert.deepEqual(series.lines, { source: 1, test: 0 })
})

test("rerunning a stopped try chain continues its stopped round on the kept audit report without re-auditing", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0]
  let failFixOnce = true
  let auditCalls = 0
  let vetCalls = 0
  let fixCalls = 0
  let fixSha = ""
  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }

  const makeRunner = () =>
    controlledRoundRunner({
      copyContext: f.copyContext,
      settings: f.settings,
      now,
      runPhase: {
        audit: async (input) => {
          auditCalls += 1
          await writeFile(input.arguments[0], "# Audit\n")
          if (auditCalls === 1) {
            return {
              status: "finished",
              sessionId: "audit-1",
              report: {
                settling: "",
                judgedRepos: ["repo-edu"],
                findings: [
                  {
                    number: 1,
                    title: "Missing failure details",
                    tier: "B",
                    reach: "end-user",
                    rarity: "ordinary",
                    complexity: "low",
                    growthPattern: "none",
                    location: {
                      kind: "repo-edu",
                      area: "pkg-application",
                      covers: [],
                    },
                  },
                ],
              },
            }
          }
          return {
            status: "finished",
            sessionId: "audit-2",
            report: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
          }
        },
        vet: async (input) => {
          vetCalls += 1
          await writeFile(input.arguments[1], "# Vet\n")
          return {
            status: "finished",
            sessionId: "vet-1",
            reviews: [{ number: 1, tier: "B", verdict: "accept" }],
          }
        },
        rebut: async () => {
          throw new Error("No rebut")
        },
        rule: async () => {
          throw new Error("No rule")
        },
        fix: async (input) => {
          fixCalls += 1
          if (failFixOnce) {
            failFixOnce = false
            return {
              status: "failed",
              sessionId: "fix-failed",
              reason: "Fix session lost connection.",
            }
          }
          await writeFile(
            join(input.cwd, seedSource),
            "export function createRepos() { return { created: 1, failed: ['team-1'] } }\n",
          )
          await git(input.cwd, ["add", seedSource])
          await git(input.cwd, [
            "commit",
            "-q",
            "-m",
            `${seedName}/try-1-build-1-audit abh growth-low !B1 fix(pkg-application): preserve failed team details`,
            "-m",
            [
              "audit, vet: claude-opus-5-5 high",
              "fix: gemini-4-neon high",
              "Audit and vet took 0 min.",
              "",
              "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Missing failure details: keep failed team names.",
              "- Burden: adds one failure array.",
            ].join("\n"),
          ])
          fixSha = await git(input.cwd, ["rev-parse", "HEAD"])
          return { status: "finished", sessionId: "fix-2", settling: null }
        },
        watch: async () => {
          throw new Error("No watch")
        },
        close: async () => {
          throw new Error("No close")
        },
      },
    })

  // First run: Round 1 fails in fix after audit and vet succeeded.
  const first = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    { runRound: makeRunner() },
  )
  assert.equal(first.status, "failed")
  assert.equal(first.label, label)
  assert.equal(first.rounds, 0)
  assert.deepEqual(first.commits, [])
  assert.deepEqual(first.findingsByRound, [])
  assert.deepEqual(first.lines, { source: 1, test: 0 })
  assert.match(first.reason ?? "", /Fix session lost connection/)
  assert.equal(auditCalls, 1)
  assert.equal(vetCalls, 1)
  assert.equal(fixCalls, 1)

  // Second run: continues Round 1 without re-running audit or vet, then runs clean Round 2.
  const second = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    { runRound: makeRunner() },
  )
  assert.equal(second.status, "finished")
  assert.equal(second.ending, "complete")
  assert.equal(second.rounds, 2)
  assert.deepEqual(second.commits, [fixSha])
  assert.deepEqual(second.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
    { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
  ])
  assert.deepEqual(second.lines, { source: 1, test: 0 })
  // Round 1 audit and vet were reused; only Round 2 audited again.
  assert.equal(auditCalls, 2)
  assert.equal(vetCalls, 1)
  assert.equal(fixCalls, 2)

  const storedRounds = await readSeriesRoundData(
    { roundRoot: f.tryFolder },
    label,
  )
  assert.deepEqual(
    storedRounds.map((entry) => [entry.round, entry.status]),
    [
      [1, "finished"],
      [2, "finished"],
    ],
  )
})

test("a try chain ends with ending limit when maximumAutomaticRounds is reached", async (t) => {
  const f = await chainFixture(t)
  const coder = f.settings.fileAudit.seedTry.coders[0]
  const cappedSettings: RoundSettings = {
    ...f.settings,
    maximumAutomaticRounds: 1,
  }
  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }
  let fixSha = ""

  const runRoundFn = controlledRoundRunner({
    copyContext: f.copyContext,
    settings: cappedSettings,
    now,
    runPhase: {
      audit: async (input) => {
        await writeFile(input.arguments[0], "# Audit\n")
        return {
          status: "finished",
          sessionId: "audit-1",
          report: {
            settling: "",
            judgedRepos: ["repo-edu"],
            findings: [
              {
                number: 1,
                title: "Real bug requiring follow-up read",
                tier: "B",
                reach: "end-user",
                rarity: "ordinary",
                complexity: "none",
                growthPattern: "none",
                location: {
                  kind: "repo-edu",
                  area: "pkg-application",
                  covers: [],
                },
              },
            ],
          },
        }
      },
      vet: async (input) => {
        await writeFile(input.arguments[1], "# Vet\n")
        return {
          status: "finished",
          sessionId: "vet-1",
          reviews: [{ number: 1, tier: "B", verdict: "accept" }],
        }
      },
      rebut: async () => {
        throw new Error("No rebut")
      },
      rule: async () => {
        throw new Error("No rule")
      },
      fix: async (input) => {
        await writeFile(
          join(input.cwd, seedSource),
          "export function createRepos() { return { created: 1, failed: ['x'] } }\n",
        )
        await git(input.cwd, ["add", seedSource])
        await git(input.cwd, [
          "commit",
          "-q",
          "-m",
          `${seedName}/try-1-build-1-audit abh growth-none !B1 fix(pkg-application): fix real bug`,
          "-m",
          [
            "audit, vet: claude-opus-5-5 high",
            "fix: gemini-4-neon high",
            "Audit and vet took 0 min.",
            "",
            "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Real bug: fix it.",
            "- Burden: unchanged.",
          ].join("\n"),
        ])
        fixSha = await git(input.cwd, ["rev-parse", "HEAD"])
        return { status: "finished", sessionId: "fix-1", settling: null }
      },
      watch: async () => {
        throw new Error("No watch")
      },
      close: async () => {
        throw new Error("No close")
      },
    },
  })

  const messages: string[] = []
  const series = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: cappedSettings,
      releases,
    },
    {
      runRound: runRoundFn,
      message: async (text) => {
        messages.push(text)
      },
    },
  )

  assert.equal(series.status, "finished")
  assert.equal(series.ending, "limit")
  assert.equal(series.rounds, 1)
  assert.deepEqual(series.commits, [fixSha])
  assert.deepEqual(series.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
  ])
  const expectedLimit =
    /maximum of 1 round\. Rule 3: claude claude-opus-5 high last read in round 1, before round 1's accepted B landed as [0-9a-f]{6}, so it reads again\./
  assert.match(series.reason ?? "", expectedLimit)
  assert.match(messages.join("\n"), expectedLimit)
})

test("a try chain keeps its handoff in active/ while running or stopped and moves it to the try folder on every finished ending", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0]
  const activeDir = join(f.evidenceRoot, "active")
  const unrelatedHandoff = "commit-999999-handoff.aaaaaa.md"
  await writeFile(join(activeDir, unrelatedHandoff), "other chain\n")

  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }
  let auditCalls = 0
  let handoffName = ""
  let handoffPresentDuringRound2Audit = false

  // Case 1: fix writes a handoff in active/ in round 1; round 2 audit still sees it there;
  // when round 2 stops the chain, the handoff moves into tryFolder and leaves active/.
  const stopRunner = controlledRoundRunner({
    copyContext: f.copyContext,
    settings: f.settings,
    now,
    runPhase: {
      audit: async (input) => {
        auditCalls += 1
        await writeFile(input.arguments[0], "# Audit\n")
        if (auditCalls === 1) {
          return {
            status: "finished",
            sessionId: "audit-1",
            report: {
              settling: "",
              judgedRepos: ["repo-edu"],
              findings: [
                {
                  number: 1,
                  title: "Missing failure detail",
                  tier: "B",
                  reach: "end-user",
                  rarity: "ordinary",
                  complexity: "none",
                  growthPattern: "none",
                  location: {
                    kind: "repo-edu",
                    area: "pkg-application",
                    covers: [],
                  },
                },
              ],
            },
          }
        }
        handoffPresentDuringRound2Audit = (await readdir(activeDir)).includes(
          handoffName,
        )
        return {
          status: "finished",
          sessionId: "audit-2",
          report: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
        }
      },
      vet: async (input) => {
        await writeFile(input.arguments[1], "# Vet\n")
        return {
          status: "finished",
          sessionId: "vet-1",
          reviews: [{ number: 1, tier: "B", verdict: "accept" }],
        }
      },
      rebut: async () => {
        throw new Error("No rebut")
      },
      rule: async () => {
        throw new Error("No rule")
      },
      fix: async (input) => {
        await writeFile(
          join(input.cwd, seedSource),
          "export function createRepos() { return { created: 1, failed: ['repo-a'] } }\n",
        )
        await git(input.cwd, ["add", seedSource])
        await git(input.cwd, [
          "commit",
          "-q",
          "-m",
          `${seedName}/try-1-build-1-audit abh growth-none !B1 fix(pkg-application): preserve failure detail`,
          "-m",
          [
            "audit, vet: claude-opus-5-5 high",
            "fix: gemini-4-neon high",
            "Audit and vet took 0 min.",
            "",
            "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Missing failure detail: include repo name.",
            "- Burden: unchanged.",
          ].join("\n"),
        ])
        const fixSha = await git(input.cwd, ["rev-parse", "HEAD"])
        handoffName = `${label}-handoff.${fixSha.slice(0, 6)}.md`
        await writeFile(
          join(activeDir, handoffName),
          `${label}\nRound 1 handoff.\n`,
        )
        return { status: "finished", sessionId: "fix-1", settling: null }
      },
      watch: async () => {
        throw new Error("No watch")
      },
      close: async () => {
        throw new Error("No close")
      },
    },
  })

  const stoppedSeries = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    { runRound: stopRunner },
  )
  assert.equal(stoppedSeries.status, "finished")
  assert.equal(stoppedSeries.ending, "complete")
  assert.equal(handoffPresentDuringRound2Audit, true)
  assert.equal(
    await readFile(join(f.tryFolder, handoffName), "utf8"),
    `${label}\nRound 1 handoff.\n`,
  )
  assert.deepEqual(await readdir(activeDir), [unrelatedHandoff])

  // Case 2: rerun that finds the last round already stopped also moves a handoff left in active/.
  const leftoverHandoff = `${label}-handoff.bbbbbb.md`
  await writeFile(join(activeDir, leftoverHandoff), "leftover handoff\n")
  const rerunSeries = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    {
      runRound: async () => {
        throw new Error("Rerun of an already-stopped chain must not run rounds")
      },
    },
  )
  assert.equal(rerunSeries.status, "finished")
  assert.equal(rerunSeries.ending, "complete")
  assert.equal(
    await readFile(join(f.tryFolder, leftoverHandoff), "utf8"),
    "leftover handoff\n",
  )
  assert.deepEqual(await readdir(activeDir), [unrelatedHandoff])

  // Case 3: a stopped chain keeps its handoff in active/, and a limit ending moves it.
  const f2 = await chainFixture(t)
  const label2 = `commit-${f2.buildCommit.slice(0, 6)}`
  const activeDir2 = join(f2.evidenceRoot, "active")
  const round1Handoff = `${label2}-handoff.111111.md`
  await writeFile(join(activeDir2, round1Handoff), "in-flight handoff\n")
  let failFixOnce = true

  const makeCase3Runner = (caseSettings: RoundSettings) =>
    controlledRoundRunner({
      copyContext: f2.copyContext,
      settings: caseSettings,
      now,
      runPhase: {
        audit: async (input) => {
          await writeFile(input.arguments[0], "# Audit\n")
          return {
            status: "finished",
            sessionId: "audit-case3",
            report: {
              settling: "",
              judgedRepos: ["repo-edu"],
              findings: [
                {
                  number: 1,
                  title: "Real bug requiring follow-up read",
                  tier: "B",
                  reach: "end-user",
                  rarity: "ordinary",
                  complexity: "none",
                  growthPattern: "none",
                  location: {
                    kind: "repo-edu",
                    area: "pkg-application",
                    covers: [],
                  },
                },
              ],
            },
          }
        },
        vet: async (input) => {
          await writeFile(input.arguments[1], "# Vet\n")
          return {
            status: "finished",
            sessionId: "vet-case3",
            reviews: [{ number: 1, tier: "B", verdict: "accept" }],
          }
        },
        rebut: async () => {
          throw new Error("No rebut")
        },
        rule: async () => {
          throw new Error("No rule")
        },
        fix: async (input) => {
          if (failFixOnce) {
            failFixOnce = false
            return {
              status: "failed",
              sessionId: "fix-fail",
              reason: "Fix failed.",
            }
          }
          await writeFile(
            join(input.cwd, seedSource),
            "export function createRepos() { return { created: 1, failed: ['x'] } }\n",
          )
          await git(input.cwd, ["add", seedSource])
          await git(input.cwd, [
            "commit",
            "-q",
            "-m",
            `${seedName}/try-1-build-1-audit abh growth-none !B1 fix(pkg-application): fix real bug`,
            "-m",
            [
              "audit, vet: claude-opus-5-5 high",
              "fix: gemini-4-neon high",
              "Audit and vet took 0 min.",
              "",
              "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Real bug: fix it.",
              "- Burden: unchanged.",
            ].join("\n"),
          ])
          return { status: "finished", sessionId: "fix-ok", settling: null }
        },
        watch: async () => {
          throw new Error("No watch")
        },
        close: async () => {
          throw new Error("No close")
        },
      },
    })

  const failedChain = await runSeedTryChain(
    {
      copyContext: f2.copyContext,
      tryFolder: f2.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f2.startCommit,
      buildCommit: f2.buildCommit,
      coder,
      settings: f2.settings,
      releases,
    },
    { runRound: makeCase3Runner(f2.settings) },
  )
  assert.equal(failedChain.status, "failed")
  assert.deepEqual(await readdir(activeDir2), [round1Handoff])

  const cappedSettings: RoundSettings = {
    ...f2.settings,
    maximumAutomaticRounds: 1,
  }
  const limitChain = await runSeedTryChain(
    {
      copyContext: f2.copyContext,
      tryFolder: f2.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f2.startCommit,
      buildCommit: f2.buildCommit,
      coder,
      settings: cappedSettings,
      releases,
    },
    { runRound: makeCase3Runner(cappedSettings) },
  )
  assert.equal(limitChain.status, "finished")
  assert.equal(limitChain.ending, "limit")
  assert.equal(
    await readFile(join(f2.tryFolder, round1Handoff), "utf8"),
    "in-flight handoff\n",
  )
  assert.deepEqual(await readdir(activeDir2), [])
})

test("seed-try chain counts grouped multi-lane rounds, deduplicates landedCommits and continues after failed merges", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0]
  const dataPath = join(f.tryFolder, roundDataFilename(label, "series"))

  // Land one fix commit (T2) and one clean record (T3) in the copy.
  await writeFile(
    join(f.copyPath, seedSource),
    "export function createRepos() { return { created: 1, failed: [], fixed: true } }\n",
  )
  await git(f.copyPath, ["add", seedSource])
  await git(f.copyPath, [
    "commit",
    "-q",
    "-m",
    `${seedName}/try-1-build-1-audit abh growth-none !B1 fix(pkg-application): merged fix`,
  ])
  const fixSha = await git(f.copyPath, ["rev-parse", "HEAD"])
  await git(f.copyPath, [
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    `${seedName}/try-1-build-1-audit abh clean: record audit with no findings`,
  ])
  const cleanSha = await git(f.copyPath, ["rev-parse", "HEAD"])

  const commitGroup = {
    repository: "repo-edu" as const,
    commits: [f.buildCommit],
    startingHead: f.buildCommit,
  }
  const finding = (number: number, outcome: "kept" | null) => ({
    number,
    title: `Merged fault ${number}`,
    tier: "B" as const,
    reach: "end-user" as const,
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
    finalTier: null,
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
    effort: "high",
    milliseconds,
    tokens: [],
    peakContext: null,
    compactions: 0,
  })
  const lane = (
    round: number,
    auditorIndex: number,
    status: CommitRoundData["status"],
    commits: CommitRoundData["commits"],
    outcome: "kept" | null,
    milliseconds: number,
  ): CommitRoundData => ({
    target: label,
    round,
    tag: auditorIndex === 1 ? "abh" : "gbh",
    started: `2026-12-13T10:0${round}:00.000Z`,
    status,
    auditorIndex,
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5-5", effort: "high" },
      ],
      fix: { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    },
    auditor: {
      assistant: auditorIndex === 1 ? "claude" : "gemini",
      model: auditorIndex === 1 ? "claude-opus-5-5" : "gemini-4-neon",
      effort: "high",
      chosenBy: "settings",
    },
    phases: [phase("audit", milliseconds)],
    commits,
    findings: [finding(1, outcome)],
    judge: null,
    originalGroups: [commitGroup],
    groups: [commitGroup],
    judgedRepos: ["repo-edu"],
  })
  const merge = (
    round: number,
    status: CommitMergeRoundData["status"],
    merged: boolean,
    commits: CommitMergeRoundData["commits"],
    judge: CommitMergeRoundData["judge"],
  ): CommitMergeRoundData => ({
    entryKind: "merge",
    target: label,
    round,
    tag: "abh",
    started: `2026-12-13T10:0${round}:00.000Z`,
    status,
    judgedRepos: ["repo-edu"],
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5-5", effort: "high" },
      fix: { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    },
    merger: { assistant: "claude", model: "claude-opus-5-5", effort: "high" },
    phases: merged
      ? [phase("merge", 5_000), phase("fix", 15_000)]
      : [phase("merge", 4_000)],
    reports: { merge: merged },
    groups: merged
      ? [
          {
            number: 1,
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 1 },
            ],
            chosen: { auditor: 1, finding: 1 },
            reason: "Same bug.",
          },
        ]
      : [],
    findings: merged ? [finding(1, "kept")] : [],
    commits,
    judge,
  })

  // Case 1: Pre-existing finished two-lane merged round whose stop answer sits on the merge entry.
  const fixCommits = [
    { repository: "repo-edu" as const, sha: fixSha },
    { repository: "repo-edu" as const, sha: cleanSha },
  ]
  writeRoundEntries(dataPath, [
    lane(1, 1, "finished", fixCommits, "kept", 20_000),
    lane(1, 2, "finished", fixCommits, "kept", 30_000),
    merge(1, "finished", true, fixCommits, {
      answer: "stop",
      reason: "Multi-lane reads converged.",
    }),
  ])

  const stored = await readSeriesRoundData({ roundRoot: f.tryFolder }, label)
  assert.deepEqual(await seriesFixCommits(f.copyPath, stored), [fixSha])

  const alreadyStopped = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    {
      runRound: async () => {
        throw new Error("A finished multi-lane stop must not run another round")
      },
    },
  )
  assert.equal(alreadyStopped.status, "finished")
  assert.equal(alreadyStopped.ending, "complete")
  assert.equal(alreadyStopped.reason, "Multi-lane reads converged.")
  assert.equal(alreadyStopped.rounds, 1)
  assert.deepEqual(alreadyStopped.commits, [fixSha])
  assert.deepEqual(alreadyStopped.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
  ])
  assert.equal(alreadyStopped.milliseconds, 70_000)

  // Case 2: Pre-existing failed-merge two-lane round is not finished and continues into round 2.
  writeRoundEntries(dataPath, [
    lane(1, 1, "failed", [], null, 10_000),
    lane(1, 2, "failed", [], null, 12_000),
    merge(1, "failed", false, [], null),
  ])
  let roundCalls = 0
  const continued = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    {
      runRound: async () => {
        roundCalls += 1
        writeRoundEntries(dataPath, [
          {
            ...lane(2, 1, "finished", [], null, 8_000),
            auditorIndex: undefined,
            findings: [],
            judge: { answer: "stop", reason: "Clean after retry." },
          },
        ])
        return {
          round: {
            status: "finished",
            report: join(f.tryFolder, "audit.md"),
            decision: { answer: "stop", reason: "Clean after retry." },
            watch: null,
            deferralChain: "none",
            commits: [],
            account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
          },
        }
      },
    },
  )
  assert.equal(roundCalls, 1)
  assert.equal(continued.status, "finished")
  assert.equal(continued.rounds, 1)
  assert.deepEqual(continued.findingsByRound, [
    { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
  ])
  assert.equal(continued.milliseconds, 10_000 + 12_000 + 4_000 + 8_000)
})

test("a parallel seed-try chain skips merge when only one auditor reports findings and re-reads only the bug finder", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0]
  const parallelSettings: RoundSettings = {
    ...f.settings,
    fileAudit: {
      ...f.settings.fileAudit,
      seedTry: {
        ...f.settings.fileAudit.seedTry,
        auditors: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const seenAudits: PhaseInput<"audit">[] = []
  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }

  const series = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: parallelSettings,
      releases,
    },
    {
      runRound: controlledRoundRunner({
        copyContext: f.copyContext,
        settings: parallelSettings,
        now,
        runPhase: {
          audit: async (input) => {
            seenAudits.push(input)
            await writeFile(input.arguments[0], "# Audit\n")
            if (input.reportIndex === 1) {
              return {
                status: "finished",
                sessionId: "audit-1",
                report: {
                  settling: "",
                  judgedRepos: ["repo-edu"],
                  findings: [
                    {
                      number: 1,
                      title: "Only auditor 1 found this bug",
                      tier: "B",
                      reach: "end-user",
                      rarity: "ordinary",
                      complexity: "none",
                      growthPattern: "none",
                      location: {
                        kind: "repo-edu",
                        area: "pkg-application",
                        covers: [],
                      },
                    },
                  ],
                },
              }
            }
            return {
              status: "finished",
              sessionId: `audit-clean-${seenAudits.length}`,
              report: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
            }
          },
          vet: async (input) => {
            await writeFile(input.arguments[1], "# Vet\n")
            return {
              status: "finished",
              sessionId: "vet-1",
              reviews: [{ number: 1, tier: "B", verdict: "accept" }],
            }
          },
          rebut: async () => {
            throw new Error("No rebut")
          },
          rule: async () => {
            throw new Error("No rule")
          },
          fix: async (input) => {
            await writeFile(
              join(input.cwd, seedSource),
              "export function createRepos() { return { created: 1, failed: ['only-1'] } }\n",
            )
            await git(input.cwd, ["add", seedSource])
            await git(input.cwd, [
              "commit",
              "-q",
              "-m",
              `${seedName}/try-1-build-1-audit abh growth-none !B1 fix(pkg-application): fix auditor 1 bug`,
              "-m",
              [
                "audit, vet: claude-opus-5 high",
                "fix: gemini-4-neon high",
                "Audit and vet took 0 min.",
                "",
                "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Only auditor 1 found this bug: fix it.",
                "- Burden: unchanged.",
              ].join("\n"),
            ])
            return { status: "finished", sessionId: "fix-1", settling: null }
          },
          watch: async () => {
            throw new Error("No watch")
          },
          close: async () => {
            throw new Error("No close")
          },
        },
      }),
    },
  )

  assert.equal(series.status, "finished")
  assert.equal(series.ending, "complete")
  assert.equal(series.rounds, 2)
  // Round 1 ran [claude, gemini]; gemini was clean so Round 2 ran only claude.
  assert.deepEqual(
    seenAudits.map((call) => [call.reportIndex ?? null, call.assistant]),
    [
      [1, "claude"],
      [2, "gemini"],
      [null, "claude"],
    ],
  )
  const stored = await readSeriesRoundData({ roundRoot: f.tryFolder }, label)
  assert.equal(stored.length, 2)
  assert.equal(stored[0].lanes.length, 2)
  assert.equal(stored[0].merge.kind, "none")
  assert.equal(stored[1].lanes.length, 1)
})

test("partial-audit stop on a parallel seed-try chain opens a fresh round with all current due auditors", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0]
  const brokenSettings: RoundSettings = {
    ...f.settings,
    fileAudit: {
      ...f.settings.fileAudit,
      seedTry: {
        ...f.settings.fileAudit.seedTry,
        auditors: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-unavailable", effort: "high" },
        ],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const fixedAndGrownSettings: RoundSettings = {
    ...brokenSettings,
    fileAudit: {
      ...brokenSettings.fileAudit,
      seedTry: {
        ...brokenSettings.fileAudit.seedTry,
        auditors: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
          { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
        ],
      },
    },
  }
  const seenAudits: {
    readonly reportIndex: number | undefined
    readonly assistant: string
    readonly model: string
  }[] = []
  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }
  const makeRunRound = (settings: RoundSettings) =>
    controlledRoundRunner({
      copyContext: f.copyContext,
      settings,
      now,
      runPhase: {
        audit: async (input) => {
          seenAudits.push({
            reportIndex: input.reportIndex,
            assistant: input.assistant,
            model: input.model.model.value,
          })
          if (input.model.model.value === "gemini-unavailable") {
            return {
              status: "failed",
              sessionId: "audit-g-fail",
              reason: "Model gemini-unavailable is unavailable",
            }
          }
          await writeFile(input.arguments[0], "# Audit\n")
          return {
            status: "finished",
            sessionId: `audit-${seenAudits.length}`,
            report: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
          }
        },
        vet: async () => {
          throw new Error("Clean audits skip vet")
        },
        rebut: async () => {
          throw new Error("Clean audits skip rebut")
        },
        rule: async () => {
          throw new Error("Clean audits skip rule")
        },
        fix: async () => {
          throw new Error("Clean audits skip fix")
        },
        watch: async () => {
          throw new Error("No watch")
        },
        close: async () => {
          throw new Error("No close")
        },
      },
    })

  // Run 1: lane 1 (claude) finishes cleanly; lane 2 fails on gemini-unavailable.
  const first = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: brokenSettings,
      releases,
    },
    { runRound: makeRunRound(brokenSettings) },
  )
  assert.equal(first.status, "failed")
  assert.match(first.reason ?? "", /gemini-unavailable/)

  // Run 2: developer corrects gemini's model AND adds codex to settings.
  // Because round 1 stopped during audit, rerun opens fresh round 2 with all three current auditors.
  const second = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: fixedAndGrownSettings,
      releases,
    },
    { runRound: makeRunRound(fixedAndGrownSettings) },
  )
  assert.equal(second.status, "finished")
  assert.equal(second.ending, "complete")
  assert.equal(second.rounds, 1)
  assert.deepEqual(seenAudits, [
    { reportIndex: 1, assistant: "claude", model: "opus" },
    { reportIndex: 2, assistant: "gemini", model: "gemini-unavailable" },
    { reportIndex: 1, assistant: "claude", model: "opus" },
    { reportIndex: 2, assistant: "gemini", model: "gemini-4-neon" },
    { reportIndex: 3, assistant: "codex", model: "gpt-5.6-sol" },
  ])
  const stored = await readSeriesRoundData({ roundRoot: f.tryFolder }, label)
  assert.equal(stored.length, 2)
  assert.equal(stored[0].status, "failed")
  assert.equal(stored[0].lanes.length, 2)
  assert.equal(stored[1].status, "finished")
  assert.equal(stored[1].lanes.length, 3)
  assert.equal(stored[1].lanes[0]?.auditor.assistant, "claude")
  assert.equal(stored[1].lanes[1]?.auditor.model, "gemini-4-neon")
  assert.equal(stored[1].lanes[2]?.auditor.assistant, "codex")
})

test("a red watch pauses a chain at the automatic round limit, retains its handoff, emits the stop notice and continues on rerun", async (t) => {
  const f = await chainFixture(t, 2)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[1]
  const dataPath = join(f.tryFolder, roundDataFilename(label, "series"))
  const activeDir = join(f.evidenceRoot, "active")
  const watchDoc = `${label}-01-9-watch.abx.md`
  const cappedSettings: RoundSettings = {
    ...f.settings,
    maximumAutomaticRounds: 1,
  }

  let fixSha = ""
  let handoffName = ""
  const messages: {
    readonly text: string
    readonly level: "info" | "warning" | undefined
  }[] = []
  const progressStatuses: string[] = []

  const paused = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 2,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: cappedSettings,
      releases,
    },
    {
      onProgress: async (series) => {
        progressStatuses.push(series.status)
      },
      message: async (text, level) => {
        messages.push({ text, level })
      },
      runRound: async () => {
        await writeFile(
          join(f.copyPath, seedSource),
          "export function createRepos() { return { created: 1, failed: ['team-a'] } }\n",
        )
        await git(f.copyPath, ["add", seedSource])
        await git(f.copyPath, [
          "commit",
          "-q",
          "-m",
          `${seedName}/try-1-build-2-audit abh growth-low !B1 fix(pkg-application): preserve refused teams`,
        ])
        fixSha = await git(f.copyPath, ["rev-parse", "HEAD"])
        handoffName = `${label}-handoff.${fixSha.slice(0, 6)}.md`
        await writeFile(join(activeDir, handoffName), `${label}\nHandoff 1.\n`)
        await writeFile(join(f.tryFolder, watchDoc), "# Watch\n\nGrade: red\n")

        const entry: CommitRoundData = {
          target: label,
          round: 1,
          tag: "abh",
          started: new Date(Date.now() - 60_000).toISOString(),
          status: "finished",
          settings: {
            vetters: [
              { assistant: "claude", model: "claude-opus-5", effort: "high" },
            ],
            fix: {
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
            },
          },
          auditor: {
            assistant: "claude",
            model: "claude-opus-5",
            effort: "high",
            chosenBy: "settings",
            seat: { model: "claude-opus-5", effort: "high" },
          },
          phases: [
            {
              phase: "audit",
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
              milliseconds: 12_000,
              tokens: [],
              peakContext: null,
              compactions: 0,
            },
            {
              phase: "watch",
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
              milliseconds: 8_000,
              tokens: [],
              peakContext: null,
              compactions: 0,
            },
          ],
          commits: [{ repository: "repo-edu", sha: fixSha }],
          findings: [
            {
              number: 1,
              title: "Refused team dropped",
              tier: "B",
              reach: "end-user",
              rarity: "ordinary",
              complexity: "low",
              growthPattern: "none",
              location: {
                kind: "repo-edu",
                area: "pkg-application",
                covers: [],
              },
              reviews: [],
              outcome: "kept",
              finalTier: null,
              finalReach: null,
              finalRarity: null,
            },
          ],
          judge: null,
          originalGroups: [
            {
              repository: "repo-edu",
              commits: [f.buildCommit],
              startingHead: f.buildCommit,
            },
          ],
          groups: [
            {
              repository: "repo-edu",
              commits: [f.buildCommit],
              startingHead: f.buildCommit,
            },
          ],
          judgedRepos: ["repo-edu"],
          watch: {
            grade: "red",
            head: fixSha,
            document: watchDoc,
          },
        }
        writeRoundEntries(dataPath, [entry])
        return {
          round: {
            status: "finished",
            report: join(f.tryFolder, `${label}-01-2-audit.abh.md`),
            decision: null,
            watch: "red",
            deferralChain: "none",
            commits: [{ repository: "repo-edu", sha: fixSha }],
            account: {
              settling: "",
              judgedRepos: ["repo-edu"],
              findings: entry.findings,
            },
          },
        }
      },
    },
  )

  // Red wins over maximumAutomaticRounds=1 and missing series answer.
  assert.equal(paused.status, "red-watch")
  assert.equal(paused.ending, null)
  assert.equal(paused.reason, null)
  assert.equal(paused.watchFile, watchDoc)
  assert.equal(paused.rounds, 1)
  assert.deepEqual(paused.commits, [fixSha])
  assert.deepEqual(paused.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
  ])
  assert.equal(paused.milliseconds, 20_000)
  assert.deepEqual(progressStatuses, ["in-progress", "red-watch"])
  assert.deepEqual(seedTrySeriesSchema.parse(paused), paused)

  // Handoff stays in active/ and copy remains intact while paused.
  assert.deepEqual(await readdir(activeDir), [handoffName])
  assert.ok((await stat(f.copyPath)).isDirectory())

  // Stop notice names seed, coder number, watch path and named build command at warning level.
  assert.equal(messages.length, 1)
  assert.equal(messages[0].level, "warning")
  assert.ok(messages[0].text.includes(seedName), messages[0].text)
  assert.ok(messages[0].text.includes("coder 2"), messages[0].text)
  assert.ok(
    messages[0].text.includes(join(f.tryFolder, watchDoc)),
    messages[0].text,
  )
  assert.ok(
    messages[0].text.includes(`pnpm audit-round file-audit build ${seedName}`),
    messages[0].text,
  )

  // Rerun uses normal opener with retained fixes, neither repeats round 1 nor stops on the old red grade.
  const seenCalls: Parameters<
    Parameters<typeof runSeedTryChain>[1]["runRound"]
  >[0][] = []
  const resumed = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 2,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    {
      runRound: async (call) => {
        seenCalls.push(call)
        const cleanEntry: CommitRoundData = {
          target: label,
          round: 2,
          tag: "abh",
          started: new Date(Date.now() + 60_000).toISOString(),
          status: "finished",
          settings: {
            vetters: [
              { assistant: "claude", model: "claude-opus-5", effort: "high" },
            ],
            fix: {
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
            },
          },
          auditor: {
            assistant: "claude",
            model: "claude-opus-5",
            effort: "high",
            chosenBy: "settings",
            seat: { model: "claude-opus-5", effort: "high" },
          },
          phases: [
            {
              phase: "audit",
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
              milliseconds: 5_000,
              tokens: [],
              peakContext: null,
              compactions: 0,
            },
          ],
          commits: [],
          findings: [],
          judge: {
            answer: "stop",
            reason:
              "Rule 2: every listed auditor has a current read; the series stops.",
          },
          originalGroups: [
            {
              repository: "repo-edu",
              commits: [f.buildCommit],
              startingHead: f.buildCommit,
            },
          ],
          groups: [
            {
              repository: "repo-edu",
              commits: [f.buildCommit, fixSha],
              startingHead: fixSha,
            },
          ],
          judgedRepos: ["repo-edu"],
        }
        writeRoundEntries(dataPath, [cleanEntry])
        return {
          round: {
            status: "finished",
            report: join(f.tryFolder, `${label}-02-2-audit.abh.md`),
            decision: {
              answer: "stop",
              reason:
                "Rule 2: every listed auditor has a current read; the series stops.",
            },
            watch: null,
            deferralChain: "none",
            commits: [],
            account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
          },
        }
      },
    },
  )

  assert.equal(seenCalls.length, 1)
  assert.deepEqual(seenCalls[0].target.groups[0].commits, [
    f.buildCommit,
    fixSha,
  ])
  assert.match(
    seenCalls[0].decisionReason ?? "",
    /Rule 3: claude claude-opus-5 high last read in round 1/,
  )
  assert.equal(resumed.status, "finished")
  assert.equal(resumed.ending, "complete")
  assert.equal(resumed.watchFile, undefined)
  assert.equal(resumed.rounds, 2)
  assert.deepEqual(resumed.commits, [fixSha])
  assert.equal(resumed.milliseconds, 25_000)
  // Handoff moved out of active/ into tryFolder once the chain finished.
  assert.deepEqual(await readdir(activeDir), [])
  assert.equal(
    await readFile(join(f.tryFolder, handoffName), "utf8"),
    `${label}\nHandoff 1.\n`,
  )
})

test("a merged round pausing on a red watch takes its grade and document from the merge entry", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0]
  const dataPath = join(f.tryFolder, roundDataFilename(label, "series"))
  const watchDoc = `${label}-01-9-watch.abx.md`
  const messages: {
    readonly text: string
    readonly level: "info" | "warning" | undefined
  }[] = []

  const paused = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      seedName,
      seedScope: "create handler return shape",
      coderIndex: 1,
      rerunCommand: `pnpm audit-round file-audit build ${seedName} -v`,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: f.settings,
      releases,
    },
    {
      message: async (text, level) => {
        messages.push({ text, level })
      },
      runRound: async () => {
        const finding = {
          number: 1,
          title: "Shared fault",
          tier: "B" as const,
          reach: "end-user" as const,
          rarity: "ordinary" as const,
          complexity: "none" as const,
          growthPattern: "none",
          location: {
            kind: "repo-edu" as const,
            area: "pkg-application",
            covers: [],
          },
          reviews: [],
          outcome: "kept" as const,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        }
        const commitGroup = {
          repository: "repo-edu" as const,
          commits: [f.buildCommit],
          startingHead: f.buildCommit,
        }
        const lane = (auditorIndex: number): CommitRoundData => ({
          target: label,
          round: 1,
          tag: auditorIndex === 1 ? "abh" : "gbh",
          started: "2026-12-20T10:00:00.000Z",
          status: "finished",
          auditorIndex,
          settings: {
            vetters: [
              { assistant: "claude", model: "claude-opus-5", effort: "high" },
            ],
            fix: {
              assistant: "gemini",
              model: "gemini-4-neon",
              effort: "high",
            },
          },
          auditor: {
            assistant: auditorIndex === 1 ? "claude" : "gemini",
            model: auditorIndex === 1 ? "claude-opus-5" : "gemini-4-neon",
            effort: "high",
            chosenBy: "settings",
          },
          phases: [],
          commits: [],
          findings: [finding],
          judge: null,
          originalGroups: [commitGroup],
          groups: [commitGroup],
          judgedRepos: ["repo-edu"],
        })
        const mergeEntry: CommitMergeRoundData = {
          entryKind: "merge",
          target: label,
          round: 1,
          tag: "abh",
          started: "2026-12-20T10:00:00.000Z",
          status: "finished",
          judgedRepos: ["repo-edu"],
          settings: {
            merger: {
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
            },
            fix: {
              assistant: "gemini",
              model: "gemini-4-neon",
              effort: "high",
            },
          },
          merger: {
            assistant: "claude",
            model: "claude-opus-5",
            effort: "high",
          },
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
          findings: [finding],
          commits: [],
          judge: null,
          watch: {
            grade: "red",
            head: f.buildCommit,
            document: watchDoc,
          },
        }
        writeRoundEntries(dataPath, [lane(1), lane(2), mergeEntry])
        return {
          round: {
            status: "finished",
            report: join(f.tryFolder, `${label}-01-5-merge.abh.md`),
            decision: null,
            watch: "red",
            deferralChain: "none",
            commits: [],
            account: {
              settling: "",
              judgedRepos: ["repo-edu"],
              findings: [finding],
            },
          },
        }
      },
    },
  )

  assert.equal(paused.status, "red-watch")
  assert.equal(paused.ending, null)
  assert.equal(paused.watchFile, watchDoc)
  assert.equal(messages[0]?.level, "warning")
  assert.ok(
    messages[0]?.text.includes(
      `pnpm audit-round file-audit build ${seedName} -v`,
    ),
    messages[0]?.text,
  )
})

test("a finished chain round with neither an admitted red watch nor a series answer still fails", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0]
  const dataPath = join(f.tryFolder, roundDataFilename(label, "series"))

  const makeEntry = (
    round: number,
    options: {
      readonly watch?: CommitRoundData["watch"]
      readonly watchPhase?: boolean
    },
  ): CommitRoundData => ({
    target: label,
    round,
    tag: "abh",
    started: `2026-12-20T10:0${round}:00.000Z`,
    status: "finished",
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5", effort: "high" },
      ],
      fix: { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      chosenBy: "settings",
      seat: { model: "claude-opus-5", effort: "high" },
    },
    phases: options.watchPhase
      ? [
          {
            phase: "watch",
            assistant: "claude",
            model: "claude-opus-5",
            effort: "high",
            milliseconds: 3_000,
            tokens: [],
            peakContext: null,
            compactions: 0,
          },
        ]
      : [],
    commits: [],
    findings: [],
    judge: null,
    originalGroups: [
      {
        repository: "repo-edu",
        commits: [f.buildCommit],
        startingHead: f.buildCommit,
      },
    ],
    groups: [
      {
        repository: "repo-edu",
        commits: [f.buildCommit],
        startingHead: f.buildCommit,
      },
    ],
    judgedRepos: ["repo-edu"],
    ...(options.watch === undefined ? {} : { watch: options.watch }),
  })

  const runMissingDecision = (
    entry: CommitRoundData,
    roundWatch: "green" | "amber" | "red" | null,
  ) =>
    runSeedTryChain(
      {
        copyContext: f.copyContext,
        tryFolder: f.tryFolder,
        seedName,
        seedScope: "create handler return shape",
        coderIndex: 1,
        startCommit: f.startCommit,
        buildCommit: f.buildCommit,
        coder,
        settings: f.settings,
        releases,
      },
      {
        runRound: async () => {
          writeRoundEntries(dataPath, [entry])
          return {
            round: {
              status: "finished",
              report: join(f.tryFolder, "audit.md"),
              decision: null,
              watch: roundWatch,
              deferralChain: "none",
              commits: [],
              account: {
                settling: "",
                judgedRepos: ["repo-edu"],
                findings: [],
              },
            },
          }
        },
      },
    )

  // Case 1: bare watch phase measurement without an admitted watch object proves no grade.
  await assert.rejects(
    runMissingDecision(makeEntry(1, { watchPhase: true }), "red"),
    /finished a round without a series answer/,
  )

  // Case 2: non-red stored watch grade (amber) without a series answer still fails.
  await assert.rejects(
    runMissingDecision(
      makeEntry(1, {
        watch: {
          grade: "amber",
          head: f.buildCommit,
          document: `${label}-01-9-watch.abx.md`,
        },
      }),
      "amber",
    ),
    /finished a round without a series answer/,
  )

  // Case 3: an earlier finished red round does not excuse a later round finishing without an answer.
  writeRoundEntries(dataPath, [
    makeEntry(1, {
      watch: {
        grade: "red",
        head: f.buildCommit,
        document: `${label}-01-9-watch.abx.md`,
      },
    }),
  ])
  await assert.rejects(
    runMissingDecision(makeEntry(2, {}), null),
    /finished a round without a series answer/,
  )
})
