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
import {
  latestStoppedRoundKind,
  multiFileRoundRun,
  runMultiFileRound,
} from "../file-audit-round.js"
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
import { ensureWorktreeCopy } from "../seed-try.js"
import { runSeedTryChain, seriesFixCommits } from "../seed-try-chain.js"
import { seedTryCopyPath, seedTryFolder } from "../seed-try-records.js"
import { listedSeat } from "../selection.js"
import { readSeriesEvidence } from "../series-evidence.js"
import type { RoundSettings } from "../settings.js"
import { roundContext } from "../target.js"
import { releases, testSettings } from "./configured-runner.js"
import { fixtureRepository } from "./git-fixture.js"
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

async function chainFixture(t: TestContext) {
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

  const copyPath = seedTryCopyPath(repoRoot, `repo-edu-try-${seedName}-1`)
  await ensureWorktreeCopy(
    repoRoot,
    copyPath,
    startCommit,
    "create",
    async () => {},
  )
  const copyContext = await executionContext(copyPath)

  // Land one O1 build commit in the worktree copy.
  await writeFile(
    join(copyPath, seedSource),
    "export function createRepos() { return { created: 1, failed: [] } }\n",
  )
  await git(copyPath, ["add", seedSource])
  await git(copyPath, [
    "commit",
    "-q",
    "-m",
    "gbh growth-none !B1 redesign(pkg-application): report partial create failures",
  ])
  const buildCommit = await git(copyPath, ["rev-parse", "HEAD"])
  const tryFolder = seedTryFolder(evidenceRoot, seedName)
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
    const stoppedKind = await latestStoppedRoundKind({
      ...chainSession,
      ...roundCall.target,
    })
    const useMulti =
      stoppedKind === "multi" ||
      (stoppedKind === "none" && roundCall.auditors.length > 1)
    const buildDependencies = (
      active: RoundOutput,
      series: string | undefined,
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
          series: series ?? null,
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
      watchEvidence: async () => ({
        evidence: "",
        heads: { "repo-edu": "", plan: "" },
      }),
      seriesEvidence: readSeriesEvidence,
      chainDeferrals: async () => "none",
      writeSettledRound: (commits, account, multiFile) =>
        active.writeSettledRound(commits, account, multiFile),
      setCommitCredit: (key) => active.setCommitCredit(key),
      writeWatchDocument: async () => {},
      writeWatchRecord: async () => {},
      requestRuling: async () => null,
    })
    if (useMulti) {
      const run = await multiFileRoundRun(
        {
          ...chainSession,
          ...roundCall.target,
          ...roundCall.fixer,
          auditors: roundCall.auditors,
          pool: roundCall.pool,
        },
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
        const round = await runMultiFileRound(
          {
            ...chainSession,
            ...roundCall.target,
            ...roundCall.fixer,
            slots: run.slots,
            merger: run.merger,
            documents: run.documents,
            transcript: run.paths.markdown,
            pool: roundCall.pool,
            watch: null,
            ...(run.stored === undefined ? {} : { stored: run.stored }),
            ...(run.storedMerge === undefined
              ? {}
              : { storedMerge: run.storedMerge }),
          },
          buildDependencies(active, run.series),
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
        buildDependencies(active, run.series),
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
          `${label}/commit-audit abh growth-low B1 fix(pkg-application): preserve failed repository names`,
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

  // Stored round data records both rounds, including clean round 2's C2 commit.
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
  const label = `commit-${f.buildCommit.slice(0, 6)}`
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
          `${label}/commit-audit abh growth-none c1 fix(pkg-application): clarify helper error`,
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
              reason: "Fix worker lost connection.",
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
            `${label}/commit-audit abh growth-low !B1 fix(pkg-application): preserve failed team details`,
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
  assert.match(first.reason ?? "", /Fix worker lost connection/)
  assert.equal(auditCalls, 1)
  assert.equal(vetCalls, 1)
  assert.equal(fixCalls, 1)

  // Second run: continues Round 1 without re-running audit or vet, then runs clean Round 2.
  const second = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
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
  const label = `commit-${f.buildCommit.slice(0, 6)}`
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
          `${label}/commit-audit abh growth-none !B1 fix(pkg-application): fix real bug`,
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

  const series = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: cappedSettings,
      releases,
    },
    { runRound: runRoundFn },
  )

  assert.equal(series.status, "finished")
  assert.equal(series.ending, "limit")
  assert.equal(series.rounds, 1)
  assert.deepEqual(series.commits, [fixSha])
  assert.deepEqual(series.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
  ])
  assert.match(series.reason ?? "", /maximum of 1 round/)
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
          `${label}/commit-audit abh growth-none !B1 fix(pkg-application): preserve failure detail`,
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
            `${label2}/commit-audit abh growth-none !B1 fix(pkg-application): fix real bug`,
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

  // Land one fix commit (C1) and one clean record (C2) in the copy.
  await writeFile(
    join(f.copyPath, seedSource),
    "export function createRepos() { return { created: 1, failed: [], fixed: true } }\n",
  )
  await git(f.copyPath, ["add", seedSource])
  await git(f.copyPath, [
    "commit",
    "-q",
    "-m",
    `${label}/commit-audit abh growth-none !B1 fix(pkg-application): merged fix`,
  ])
  const fixSha = await git(f.copyPath, ["rev-parse", "HEAD"])
  await git(f.copyPath, [
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    `${label}/commit-audit abh clean: record audit with no findings`,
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
            cleanAudit: true,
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

test("a parallel seed-try chain runs fileAudit.seedTry.auditors side by side, borrows implementationAudit.merger and continues cleanly after a failed fix", async (t) => {
  const f = await chainFixture(t)
  const label = `commit-${f.buildCommit.slice(0, 6)}`
  const coder = f.settings.fileAudit.seedTry.coders[0] // gemini
  const parallelSettings: RoundSettings = {
    ...f.settings,
    implementationSelfVetExclusions: ["claude", "gemini"],
    implementationAudit: {
      ...f.settings.implementationAudit,
      merger: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      ruler: { assistant: "claude", model: "opus", effort: "high" },
    },
    fileAudit: {
      ...f.settings.fileAudit,
      // Distinct from implementationAudit.merger to prove seed-try chains borrow implementationAudit.merger.
      merger: { assistant: "claude", model: "opus", effort: "high" },
      seedTry: {
        ...f.settings.fileAudit.seedTry,
        auditors: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        vetters: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
      },
    },
  }

  const seen: {
    audits: PhaseInput<"audit">[]
    vets: PhaseInput<"vet">[]
    merges: PhaseInput<"merge">[]
    fixes: PhaseInput<"fix">[]
  } = { audits: [], vets: [], merges: [], fixes: [] }
  let failFixOnce = true
  let fixSha = ""
  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }

  const makeRunner = () =>
    controlledRoundRunner({
      copyContext: f.copyContext,
      settings: parallelSettings,
      now,
      runPhase: {
        audit: async (input): Promise<PhaseResult<"audit">> => {
          seen.audits.push(input)
          await writeFile(input.arguments[0], `# Audit ${input.assistant}\n`)
          if (seen.audits.length <= 2) {
            return {
              status: "finished",
              sessionId: `audit-${input.reportIndex}`,
              report: {
                settling: "",
                judgedRepos: ["repo-edu"],
                findings: [
                  {
                    number: 1,
                    title:
                      input.reportIndex === 1
                        ? "Create drops failed team details"
                        : "Failed repositories omitted from create result",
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
            sessionId: `audit-followup-${seen.audits.length}`,
            report: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
          }
        },
        vet: async (input): Promise<PhaseResult<"vet">> => {
          seen.vets.push(input)
          await writeFile(input.arguments[1], `# Vet ${input.assistant}\n`)
          return {
            status: "finished",
            sessionId: `vet-${seen.vets.length}`,
            reviews: [{ number: 1, tier: "B", verdict: "accept" }],
          }
        },
        rebut: async () => {
          throw new Error("Accepted findings should skip rebuttal")
        },
        rule: async () => {
          throw new Error("Uncontested findings should skip ruler")
        },
        merge: async (input): Promise<PhaseResult<"merge">> => {
          seen.merges.push(input)
          await writeFile(input.arguments[2], "# Merge\n")
          return {
            status: "finished",
            sessionId: "merge-1",
            merge: {
              groups: [
                {
                  number: 1,
                  sources: [
                    { auditor: 1, finding: 1 },
                    { auditor: 2, finding: 1 },
                  ],
                  chosen: { auditor: 1, finding: 1 },
                  reason:
                    "Both report the same missing failure list in createRepos.",
                },
              ],
              findings: [
                {
                  number: 1,
                  title: "Create drops failed team details",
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
                  outcome: null,
                  finalTier: null,
                  finalReach: null,
                  finalRarity: null,
                },
              ],
            },
          }
        },
        fix: async (input): Promise<PhaseResult<"fix">> => {
          seen.fixes.push(input)
          if (failFixOnce) {
            failFixOnce = false
            return {
              status: "failed",
              sessionId: "fix-failed",
              reason: "Transient fix failure after merge.",
            }
          }
          await writeFile(
            join(input.cwd, seedSource),
            "export function createRepos() { return { created: 1, failed: ['team-a'] } }\n",
          )
          await git(input.cwd, ["add", seedSource])
          await git(input.cwd, [
            "commit",
            "-q",
            "-m",
            `${label}/commit-audit obh growth-low !B1 fix(pkg-application): preserve failed team details`,
            "-m",
            [
              "audit, vet: claude-opus-5 high",
              "audit, vet: gemini-4-neon high",
              "fix: gemini-4-neon high",
              "Audit and vet took 0 min.",
              "",
              "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Create drops failed team details: keep failed team names.",
              "- Burden: adds one failure entry per rejected repository.",
            ].join("\n"),
          ])
          fixSha = await git(input.cwd, ["rev-parse", "HEAD"])
          return { status: "finished", sessionId: "fix-ok", settling: null }
        },
        watch: async () => {
          throw new Error("Commit series must not run watch")
        },
        close: async () => {
          throw new Error("Commit series must not run close")
        },
      },
    })

  // First invocation fails during fix after both audits, both excluded vet panels and the merge finished.
  const stopped = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: parallelSettings,
      releases,
    },
    { runRound: makeRunner() },
  )
  assert.equal(stopped.status, "failed")
  assert.equal(seen.audits.length, 2)
  assert.deepEqual(
    seen.audits.map((call) => [call.reportIndex, call.assistant]),
    [
      [1, "claude"],
      [2, "gemini"],
    ],
  )
  // Self-vet exclusion applied per lane: claude vetted by gemini, gemini vetted by claude.
  assert.deepEqual(
    seen.vets
      .map((call) => [call.reportIndex, call.assistant])
      .toSorted((left, right) => Number(left[0]) - Number(right[0])),
    [
      [1, "gemini"],
      [2, "claude"],
    ],
  )
  // Merge borrowed implementationAudit.merger (codex), not fileAudit.merger (claude).
  assert.equal(seen.merges.length, 1)
  assert.equal(seen.merges[0].assistant, "codex")
  assert.equal(
    seen.merges[0].model.model.source,
    "audit-round implementation merger",
  )
  assert.equal(seen.merges[0].fileAudit, undefined)
  assert.equal(seen.fixes.length, 1)

  // Second invocation reuses both kept audit reports and the merge report without re-running audit, vet or merge.
  const finished = await runSeedTryChain(
    {
      copyContext: f.copyContext,
      tryFolder: f.tryFolder,
      startCommit: f.startCommit,
      buildCommit: f.buildCommit,
      coder,
      settings: parallelSettings,
      releases,
    },
    { runRound: makeRunner() },
  )
  assert.equal(finished.status, "finished")
  assert.equal(finished.ending, "complete")
  assert.deepEqual(finished.commits, [fixSha])
  assert.equal(seen.merges.length, 1)
  assert.equal(seen.vets.length, 2)
  assert.equal(seen.fixes.length, 2)
  // Two initial parallel audits + two clean parallel follow-up reads for both joined bug-finders.
  assert.equal(seen.audits.length, 4)
  assert.equal(finished.rounds, 2)
  assert.deepEqual(finished.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
    { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
  ])

  const storedRounds = await readSeriesRoundData(
    { roundRoot: f.tryFolder },
    label,
  )
  assert.equal(storedRounds.length, 2)
  assert.equal(storedRounds[0].lanes.length, 2)
  assert.equal(storedRounds[0].merge.kind, "finished")
  assert.equal(storedRounds[0].merge.entry.merger.assistant, "codex")
  assert.deepEqual(storedRounds[0].answer?.judge.answer, [
    { assistant: "claude", model: "claude-opus-5", effort: "high" },
    { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
  ])
  assert.equal(storedRounds[1].lanes.length, 2)
  assert.equal(storedRounds[1].answer?.judge.answer, "stop")
  assert.deepEqual(await readdir(join(f.evidenceRoot, "active")), [])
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
              `${label}/commit-audit abh growth-none !B1 fix(pkg-application): fix auditor 1 bug`,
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
