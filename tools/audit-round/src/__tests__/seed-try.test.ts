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
import { dirname, join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import { executionContext } from "../context.js"
import { writeFileAuditRecord } from "../file-audit-records.js"
import { fileAuditFolder, fileAuditLabel } from "../file-target.js"
import type { PhaseResult, SeedBuildInput } from "../phase.js"
import {
  readSeriesRoundData,
  roundDataFilename,
  writeRoundData,
} from "../round-data-files.js"
import { phaseFilename } from "../round-paths.js"
import {
  type CopyMode,
  ensureWorktreeCopy,
  isCleanWorktree,
  type RunChainRequest,
  type RunReportRequest,
  removeWorktreeCopy,
  runSeedTry,
  type SeedTryReportRunResult,
  verifySeedBuildCommit,
} from "../seed-try.js"
import { keepSeedTry } from "../seed-try-keep.js"
import {
  seedTryBuildSummary,
  seedTryLaneStatus,
  seedTryRerunCommand,
} from "../seed-try-output.js"
import {
  isContinuingSeedTry,
  lookupSeedForTry,
  readPendingSeedTries,
  readSeedTryRecord,
  type SeedTrySeries,
  seedTryCopyPath,
  seedTryFolder,
  seedTryRecordSchema,
  seedTryReportPath,
  seedTrySeriesSchema,
  writeSeedTryRecord,
} from "../seed-try-records.js"
import {
  countDiffLines,
  type SeedTryReportBuildInput,
  type SeedTryReportResult,
} from "../seed-try-report.js"
import type { RoundSettings } from "../settings.js"
import { releases, testSettings } from "./configured-runner.js"
import { fixtureRepository } from "./git-fixture.js"
import { writePhaseInstructions } from "./helpers.js"

function fakeReportResult(
  builds: readonly SeedTryReportBuildInput[],
): SeedTryReportResult {
  return {
    parts: [
      {
        description: "A refused team is reported as failed",
        builds: Object.fromEntries(
          builds.map((build) => [
            String(build.build),
            {
              afterBuild: "fixed" as const,
              atEnd: "fixed" as const,
              basis: "read" as const,
              note: "",
            },
          ]),
        ),
      },
    ],
    builds: Object.fromEntries(
      builds.map((build) => [
        String(build.build),
        {
          seedSteps: {
            wrongResultGone: true,
            basis: "read" as const,
            trace: `Checked build ${build.build} at ${build.endCommit.slice(0, 6)}.`,
          },
          seriousFindings: Object.fromEntries(
            build.keptFindings
              .filter((finding) => finding.tier === "A" || finding.tier === "B")
              .map((finding) => [
                finding.id,
                {
                  origin: "left-open" as const,
                  basis: "read" as const,
                  explanation: "Left open by the initial build.",
                },
              ]),
          ),
          productChoices: [],
          beyondScope: [],
          testCases: [],
          untestedFixedParts: [1],
        },
      ]),
    ),
  }
}

function fakeReportRun(
  request: RunReportRequest,
): Promise<SeedTryReportRunResult> {
  return Promise.resolve({
    status: "finished",
    report: fakeReportResult(request.builds),
    writer: {
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "high",
      tag: "abh",
    },
    milliseconds: 12_000,
  })
}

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

async function seedTryFixture(t: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "audit-round-seed-try-")),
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

  await fixtureRepository(evidenceRoot)
  const context = await executionContext(repoRoot)

  // Seed `records.json` and the matching file-audit round + audit report.
  await writeFileAuditRecord(evidenceRoot, seedSource, {
    result: "findings",
    head: startCommit,
    lines: 1,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: seedName,
        scope: "what Create returns and what the groups tab shows for it",
        files: [seedSource],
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
        milliseconds: 60_000,
      },
    ],
  })
  const sourceFolder = fileAuditFolder(evidenceRoot, seedSource)
  await mkdir(sourceFolder, { recursive: true })
  const label = fileAuditLabel(seedSource)
  writeRoundData(join(sourceFolder, roundDataFilename(label, "file")), {
    target: label,
    round: 1,
    tag: "abh",
    started: "2026-12-09T09:00:00.000Z",
    status: "finished",
    settings: {
      vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      chosenBy: "settings",
    },
    source: seedSource,
    judgedRepos: ["repo-edu"],
    knownSeeds: [],
    phases: [],
    findings: [
      {
        number: 1,
        title: "Create reports success when part of its work failed",
        tier: "B",
        reach: "end-user",
        rarity: "rare",
        harm: "high",
        seed: {
          name: seedName,
          scope: "what Create returns and what the groups tab shows for it",
          files: [seedSource],
        },
        growthPattern: "none",
        location: { kind: "repo-edu", area: "pkg-application", covers: [] },
        reviews: [{ vet: "abh", verdict: "accept", answer: null }],
        outcome: "seed",
        finalTier: "B",
        finalReach: "end-user",
        finalRarity: "rare",
      },
    ],
    commits: [],
    judge: null,
  })
  const auditReportPath = join(
    sourceFolder,
    `${phaseFilename(`${label}-01`, "audit", "abh")}.md`,
  )
  await writeFile(
    auditReportPath,
    `# File audit workflow

Target: ${seedSource}
Judged repos: repo-edu@${startCommit.slice(0, 6)}

Nothing dropped.

## Findings

### 1. B: Create reports success when part of its work failed

[area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:high]

Needs a plan: yes. The result shape read by callers must change.

Steps:
1. Run Create when one team fails.
2. Observe that Create still reports success.

\`\`\`ts
// ### 2. Heading inside a fence must not truncate finding 1.
\`\`\`

#### Seed

- Name: \`${seedName}\`
- Scope: what Create returns and what the groups tab shows for it
- Files: \`${seedSource}\`
`,
  )

  const commitO1 = async (
    copyPath: string,
    fileContent: string,
    subject = "gbh growth-none B1 redesign(pkg-application): report partial create failures",
  ): Promise<string> => {
    await writeFile(join(copyPath, seedSource), fileContent)
    await git(copyPath, ["add", seedSource])
    await git(copyPath, ["commit", "-q", "-m", subject])
    return git(copyPath, ["rev-parse", "HEAD"])
  }

  return {
    root,
    repoRoot,
    planRoot,
    evidenceRoot,
    context,
    startCommit,
    commitO1,
  }
}

test("lookupSeedForTry extracts the seed brief from records and audit report and rejects missing or duplicate names", async (t) => {
  const f = await seedTryFixture(t)
  const seed = await lookupSeedForTry(f.evidenceRoot, seedName)
  assert.equal(seed.name, seedName)
  assert.equal(seed.source, seedSource)
  assert.equal(seed.tier, "B")
  assert.equal(seed.rarity, "rare")
  assert.equal(seed.harm, "high")
  assert.ok(seed.brief.includes("Name: create-result"))
  assert.ok(
    seed.brief.includes(
      "### 1. B: Create reports success when part of its work failed",
    ),
  )
  assert.ok(
    seed.brief.includes("Heading inside a fence must not truncate finding 1"),
  )
  assert.doesNotMatch(seed.brief, /Needs a plan:/)
  assert.doesNotMatch(seed.brief, /#### Seed/)

  await assert.rejects(
    lookupSeedForTry(f.evidenceRoot, "unknown-seed"),
    /No stored seed named unknown-seed/,
  )

  const otherSource = "packages/application/src/other.ts"
  await writeFileAuditRecord(f.evidenceRoot, otherSource, {
    result: "findings",
    head: f.startCommit,
    lines: 10,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: seedName,
        scope: "duplicate seed scope",
        files: [otherSource],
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
        milliseconds: 60_000,
      },
    ],
  })
  await assert.rejects(
    lookupSeedForTry(f.evidenceRoot, seedName),
    /Multiple stored seeds are named create-result/,
  )
})

test("two coders build and run their chains concurrently in sibling worktrees from the same start commit without touching main or active/", async (t) => {
  const f = await seedTryFixture(t)
  const installed: string[] = []
  const startedSlots: number[] = []
  let activeBuilds = 0
  let peakBuildConcurrency = 0
  let releaseBothBuilds!: () => void
  const buildBarrier = new Promise<void>((resolve) => {
    releaseBothBuilds = resolve
  })
  const startedChains: number[] = []
  let activeChains = 0
  let peakChainConcurrency = 0
  let releaseBothChains!: () => void
  const chainBarrier = new Promise<void>((resolve) => {
    releaseBothChains = resolve
  })
  const receivedInputs: SeedBuildInput[] = []
  const receivedChains: RunChainRequest[] = []
  const receivedReports: RunReportRequest[] = []
  let clockMs = Date.parse("2026-12-09T10:00:00.000Z")

  const result = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => {
        clockMs += 1_000
        return clockMs
      },
    },
    {
      readHead: (cwd) => git(cwd, ["rev-parse", "HEAD"]),
      lookupSeed: lookupSeedForTry,
      readTry: readSeedTryRecord,
      writeTry: writeSeedTryRecord,
      clearTryFolder: (folder) => rm(folder, { recursive: true, force: true }),
      ensureCopy: (copyPath, startCommit, mode) =>
        ensureWorktreeCopy(
          f.repoRoot,
          copyPath,
          startCommit,
          mode,
          async (path) => {
            installed.push(path)
          },
        ),
      removeCopy: (copyPath) => removeWorktreeCopy(f.repoRoot, copyPath),
      resolveCopyContext: executionContext,
      verifyCommit: verifySeedBuildCommit,
      isCleanWorktree,
      countDiffLines,
      readChainRounds: (tryFolder, label) =>
        readSeriesRoundData({ roundRoot: tryFolder }, label),
      writeReportFile: (reportPath, markdown) =>
        writeFile(reportPath, `${markdown}\n`, "utf8"),
      checkFile: async (file) => {
        if (!(await readFile(file, "utf8")).trim())
          throw new Error(`Empty: ${file}`)
      },
      message: async () => {},
      openBuild: async ({ chain, tryFolder }) => ({
        rulingFile: join(
          tryFolder,
          `build-0${chain.index}-ruling.${chain.tag}.md`,
        ),
        requestRuling: async () => null,
        message: async () => {},
        close: () => {},
        runWorker: async (input) => {
          receivedInputs.push(input)
          startedSlots.push(input.number)
          activeBuilds += 1
          peakBuildConcurrency = Math.max(peakBuildConcurrency, activeBuilds)
          if (startedSlots.length === 2) releaseBothBuilds()
          await buildBarrier
          await f.commitO1(
            input.cwd,
            `export const fix = ${input.number}\n`,
            `${chain.tag} growth-none B1 redesign(pkg-application): fix ${input.number}`,
          )
          activeBuilds -= 1
          return { status: "finished", sessionId: `build-${input.number}` }
        },
      }),
      runChain: async (request): Promise<SeedTrySeries> => {
        receivedChains.push(request)
        startedChains.push(request.chain.index)
        activeChains += 1
        peakChainConcurrency = Math.max(peakChainConcurrency, activeChains)
        if (startedChains.length === 2) releaseBothChains()
        await chainBarrier
        activeChains -= 1
        const label = `commit-${(request.chain.build.commit as string).slice(0, 6)}`
        return {
          status: "finished",
          label,
          ending: "complete",
          commits: [],
          rounds: 1,
          findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
          lines: request.chain.build.lines ?? { source: 0, test: 0 },
          milliseconds: 4_000,
          reason:
            "Rule 2: every listed auditor has a current read; the series stops.",
        }
      },
      runReport: async (request) => {
        receivedReports.push(request)
        return fakeReportRun(request)
      },
    },
  )

  assert.equal(result.status, "finished")
  assert.equal(result.outcome, "finished")
  assert.equal(result.continuing, false)
  assert.equal(peakBuildConcurrency, 2)
  assert.equal(peakChainConcurrency, 2)
  assert.equal(installed.length, 2)
  assert.equal(receivedChains.length, 2)
  assert.equal(receivedReports.length, 1)
  assert.equal(receivedReports[0].builds.length, 2)
  assert.ok(result.reportMarkdown?.includes("# Seed try report: create-result"))
  const writtenReport = await readFile(
    seedTryReportPath(seedTryFolder(f.evidenceRoot, seedName)),
    "utf8",
  )
  assert.ok(writtenReport.includes("# Seed try report: create-result"))

  // Both copies sit directly beside repo-edu in the parent folder and resolved via executionContext.
  for (const chain of result.record.chains) {
    const copyPath = seedTryCopyPath(f.repoRoot, chain.copy)
    assert.equal(dirname(copyPath), dirname(f.repoRoot))
    assert.ok((await stat(join(copyPath, ".git"))).isFile())
    assert.equal(chain.build.status, "built")
    assert.ok(chain.build.commit)
    assert.deepEqual(chain.build.lines, { source: 1, test: 0 })
    assert.equal(chain.series.status, "finished")
    assert.equal(chain.series.ending, "complete")
    assert.equal(chain.series.label, `commit-${chain.build.commit.slice(0, 6)}`)
    assert.ok(chain.report)
    assert.notEqual(chain.build.commit, f.startCommit)
    assert.equal(await git(copyPath, ["rev-parse", "HEAD^"]), f.startCommit)
    const workerInput = receivedInputs.find(
      (candidate) => candidate.number === chain.index,
    )
    assert.ok(workerInput)
    assert.equal(workerInput.cwd, await realpath(copyPath))
    assert.equal(workerInput.repoEduRoot, await realpath(copyPath))
    assert.equal(workerInput.planRoot, f.context.planRoot)
    assert.equal(workerInput.evidenceRoot, f.context.evidenceRoot)
    assert.equal(workerInput.seedBuild, true)
    assert.deepEqual(workerInput.arguments, [
      seedName,
      chain.release,
      chain.coder.effort,
    ])
  }

  // Main checkout HEAD is untouched; try record lives under file-audits/tries/<seed>/, never active/ or commits/.
  assert.equal(await git(f.repoRoot, ["rev-parse", "HEAD"]), f.startCommit)
  assert.deepEqual(await readdir(join(f.evidenceRoot, "active")), [])
  await assert.rejects(stat(join(f.evidenceRoot, "commits")), {
    code: "ENOENT",
  })
  const stored = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.deepEqual(stored, result.record)
  assert.equal(stored?.startCommit, f.startCommit)
})

test("a build waiting for a ruling does not block the sibling coder or its chain, and resumes on its own session with the reply", async (t) => {
  const f = await seedTryFixture(t)
  const timeline: string[] = []
  let releaseRuling!: (reply: string) => void
  const rulingReady = new Promise<string>((resolve) => {
    releaseRuling = resolve
  })
  const callsBySlot = new Map<number, SeedBuildInput[]>()
  let clockMs = Date.parse("2026-12-09T10:00:00.000Z")

  const result = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => {
        clockMs += 5_000
        return clockMs
      },
    },
    {
      readHead: (cwd) => git(cwd, ["rev-parse", "HEAD"]),
      lookupSeed: lookupSeedForTry,
      readTry: readSeedTryRecord,
      writeTry: writeSeedTryRecord,
      clearTryFolder: (folder) => rm(folder, { recursive: true, force: true }),
      ensureCopy: (copyPath, startCommit, mode) =>
        ensureWorktreeCopy(
          f.repoRoot,
          copyPath,
          startCommit,
          mode,
          async () => {},
        ),
      removeCopy: (copyPath) => removeWorktreeCopy(f.repoRoot, copyPath),
      resolveCopyContext: executionContext,
      verifyCommit: verifySeedBuildCommit,
      isCleanWorktree,
      countDiffLines,
      readChainRounds: (tryFolder, label) =>
        readSeriesRoundData({ roundRoot: tryFolder }, label),
      writeReportFile: (reportPath, markdown) =>
        writeFile(reportPath, `${markdown}\n`, "utf8"),
      checkFile: async (file) => {
        if (!(await readFile(file, "utf8")).trim())
          throw new Error(`Empty: ${file}`)
      },
      message: async () => {},
      openBuild: async ({ chain, tryFolder }) => {
        const rulingFile = join(
          tryFolder,
          `build-0${chain.index}-ruling.${chain.tag}.md`,
        )
        return {
          rulingFile,
          message: async () => {},
          close: () => {},
          requestRuling: async ({ document }) => {
            assert.equal(document, rulingFile)
            timeline.push(`wait-start-${chain.index}`)
            const storedDuringWait = await readSeedTryRecord(
              f.evidenceRoot,
              seedName,
            )
            assert.equal(
              storedDuringWait?.chains[chain.index - 1]?.build.status,
              "awaiting-ruling",
            )
            const reply = await rulingReady
            timeline.push(`wait-end-${chain.index}`)
            return reply
          },
          runWorker: async (input): Promise<PhaseResult<"implement">> => {
            const list = callsBySlot.get(input.number) ?? []
            list.push(input)
            callsBySlot.set(input.number, list)
            if (input.number === 1) {
              // Wait briefly so coder 2 enters its ruling wait first, then finish coder 1 while coder 2 waits.
              await new Promise((resolve) => setTimeout(resolve, 20))
              await f.commitO1(
                input.cwd,
                "export const c1 = true\n",
                `${chain.tag} growth-none B1 redesign(pkg-application): coder 1 fix`,
              )
              timeline.push("coder-1-built")
              return { status: "finished", sessionId: "session-1" }
            }
            if (list.length === 1) {
              await writeFile(rulingFile, "# Ruling\n\nPick warning text.\n")
              return { status: "needs-ruling", sessionId: "session-2" }
            }
            await f.commitO1(
              input.cwd,
              "export const c2 = true\n",
              `${chain.tag} growth-none B1 redesign(pkg-application): coder 2 fix`,
            )
            timeline.push("coder-2-built")
            return { status: "finished", sessionId: "session-2" }
          },
        }
      },
      runChain: async ({ chain }): Promise<SeedTrySeries> => {
        timeline.push(`chain-${chain.index}-done`)
        if (chain.index === 1)
          releaseRuling("Show the missing team name in a warning banner.")
        return {
          status: "finished",
          label: `commit-${(chain.build.commit as string).slice(0, 6)}`,
          ending: "complete",
          commits: [],
          rounds: 1,
          findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
          lines: chain.build.lines ?? { source: 0, test: 0 },
          milliseconds: 2_000,
          reason: "Rule 2: stop.",
        }
      },
      runReport: fakeReportRun,
    },
  )

  assert.equal(result.status, "finished")
  assert.equal(result.outcome, "finished")
  // Coder 1 built AND completed its chain while Coder 2 was waiting for its build ruling.
  assert.ok(
    timeline.indexOf("wait-start-2") < timeline.indexOf("coder-1-built"),
    timeline.join(", "),
  )
  assert.ok(
    timeline.indexOf("coder-1-built") < timeline.indexOf("chain-1-done"),
    timeline.join(", "),
  )
  assert.ok(
    timeline.indexOf("chain-1-done") < timeline.indexOf("coder-2-built"),
    timeline.join(", "),
  )
  const coder2Calls = callsBySlot.get(2) ?? []
  assert.equal(coder2Calls.length, 2)
  assert.equal(coder2Calls[0].sessionId, null)
  assert.equal(coder2Calls[1].sessionId, "session-2")
  assert.equal(
    coder2Calls[1].rulingReply,
    "Show the missing team name in a warning banner.",
  )
})

test("a failed build or stopped chain stops the try while the sibling finishes, and rerunning continues only the incomplete slot", async (t) => {
  const f = await seedTryFixture(t)
  const installed: string[] = []
  const copyModes: CopyMode[] = []
  const runCalls: SeedBuildInput[] = []
  const chainCalls: number[] = []
  let reportCalls = 0
  let failCoder2Build = true
  let failCoder2Chain = true
  let failReportOnce = true

  const makeDeps = () => ({
    readHead: (cwd: string) => git(cwd, ["rev-parse", "HEAD"]),
    lookupSeed: lookupSeedForTry,
    readTry: readSeedTryRecord,
    writeTry: writeSeedTryRecord,
    clearTryFolder: (folder: string) =>
      rm(folder, { recursive: true, force: true }),
    ensureCopy: (copyPath: string, startCommit: string, mode: CopyMode) => {
      copyModes.push(mode)
      return ensureWorktreeCopy(
        f.repoRoot,
        copyPath,
        startCommit,
        mode,
        async (path) => {
          installed.push(path)
        },
      )
    },
    removeCopy: (copyPath: string) => removeWorktreeCopy(f.repoRoot, copyPath),
    resolveCopyContext: executionContext,
    verifyCommit: verifySeedBuildCommit,
    isCleanWorktree,
    countDiffLines,
    readChainRounds: (tryFolder: string, label: string) =>
      readSeriesRoundData({ roundRoot: tryFolder }, label),
    writeReportFile: (reportPath: string, markdown: string) =>
      writeFile(reportPath, `${markdown}\n`, "utf8"),
    checkFile: async () => {},
    message: async () => {},
    openBuild: async ({
      chain,
      tryFolder,
    }: {
      chain: { index: number; tag: string }
      tryFolder: string
    }) => ({
      rulingFile: join(
        tryFolder,
        `build-0${chain.index}-ruling.${chain.tag}.md`,
      ),
      requestRuling: async () => null,
      message: async () => {},
      close: () => {},
      runWorker: async (
        input: SeedBuildInput,
      ): Promise<PhaseResult<"implement">> => {
        runCalls.push(input)
        if (input.number === 1) {
          await f.commitO1(
            input.cwd,
            "export const coder1 = 1\n",
            `${chain.tag} growth-none B1 redesign(pkg-application): coder 1 fix`,
          )
          return { status: "finished", sessionId: "session-1" }
        }
        if (failCoder2Build) {
          // Leave an uncommitted draft in copy 2 to verify continuation preserves worktree state.
          await writeFile(join(input.cwd, "draft.txt"), "work in progress\n")
          return {
            status: "failed",
            sessionId: "session-2",
            reason: "Stream disconnected mid-turn.",
          }
        }
        if (input.sessionId === "session-2") {
          assert.equal(
            await readFile(join(input.cwd, "draft.txt"), "utf8"),
            "work in progress\n",
          )
          await rm(join(input.cwd, "draft.txt"))
        }
        await f.commitO1(
          input.cwd,
          "export const coder2 = 2\n",
          `${chain.tag} growth-none B1 redesign(pkg-application): coder 2 fix`,
        )
        return { status: "finished", sessionId: "session-2" }
      },
    }),
    runChain: async ({ chain }: RunChainRequest): Promise<SeedTrySeries> => {
      chainCalls.push(chain.index)
      const label = `commit-${(chain.build.commit as string).slice(0, 6)}`
      if (chain.index === 2 && failCoder2Chain) {
        failCoder2Chain = false
        return {
          status: "failed",
          label,
          ending: null,
          commits: [],
          rounds: 0,
          findingsByRound: [],
          lines: chain.build.lines ?? { source: 0, test: 0 },
          milliseconds: 1_000,
          reason: "Chain round 1 failed in fix.",
        }
      }
      return {
        status: "finished",
        label,
        ending: "complete",
        commits: [],
        rounds: 1,
        findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
        lines: chain.build.lines ?? { source: 0, test: 0 },
        milliseconds: 3_000,
        reason: "Rule 2: stop.",
      }
    },
    runReport: async (
      request: RunReportRequest,
    ): Promise<SeedTryReportRunResult> => {
      reportCalls += 1
      if (failReportOnce) {
        failReportOnce = false
        return {
          status: "failed",
          reason: "Transient report stream drop.",
          sessionId: "report-fail-1",
        }
      }
      return fakeReportRun(request)
    },
  })

  // Run 1: Coder 1 finishes build + chain; Coder 2 fails during build.
  const first = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => Date.parse("2026-12-09T10:00:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(first.status, "stopped")
  assert.equal(first.outcome, "failed")
  assert.equal(first.record.chains[0].build.status, "built")
  assert.equal(first.record.chains[0].series.status, "finished")
  assert.equal(first.record.chains[1].build.status, "failed")
  assert.equal(first.record.chains[1].series.status, "pending")
  assert.equal(first.record.chains[1].build.sessionId, "session-2")
  assert.equal(installed.length, 2)
  assert.deepEqual(chainCalls, [1])

  // Run 2: Coder 2 resumes build (succeeds), then Coder 2's chain stops; Coder 1 is untouched.
  failCoder2Build = false
  const second = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => Date.parse("2026-12-09T10:05:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(second.status, "stopped")
  assert.equal(second.outcome, "failed")
  assert.equal(second.continuing, true)
  assert.equal(installed.length, 2)
  assert.equal(runCalls.length, 3)
  assert.equal(runCalls[2].number, 2)
  assert.equal(runCalls[2].sessionId, "session-2")
  assert.equal(runCalls[2].rulingReply, undefined)
  assert.equal(second.record.chains[1].build.status, "built")
  assert.equal(second.record.chains[1].series.status, "failed")
  assert.deepEqual(chainCalls, [1, 2])

  // Run 3: Coder 2 skips build and finishes its chain, then the report session fails.
  const third = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => Date.parse("2026-12-09T10:07:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(third.status, "stopped")
  assert.equal(third.outcome, "failed")
  assert.equal(third.continuing, true)
  assert.equal(third.reportReason, "Transient report stream drop.")
  assert.equal(third.record.report, null)
  assert.equal(installed.length, 2)
  assert.equal(runCalls.length, 3) // No build ran on Run 3.
  assert.equal(copyModes.at(-1), "require")
  assert.deepEqual(chainCalls, [1, 2, 2])
  assert.equal(reportCalls, 1)

  // Run 4: All chains are already finished, so rerun retries ONLY the report session.
  const resumedReport = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => Date.parse("2026-12-09T10:08:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(resumedReport.status, "finished")
  assert.equal(resumedReport.outcome, "finished")
  assert.equal(resumedReport.continuing, true)
  assert.equal(installed.length, 2)
  assert.equal(runCalls.length, 3)
  assert.deepEqual(chainCalls, [1, 2, 2])
  assert.equal(reportCalls, 2)
  assert.ok(resumedReport.record.report)
  assert.ok(resumedReport.reportMarkdown?.includes("# Seed try report"))
  assert.equal(
    resumedReport.record.chains[0].build.commit,
    first.record.chains[0].build.commit,
  )
  assert.equal(
    resumedReport.record.chains[1].build.commit,
    second.record.chains[1].build.commit,
  )

  // Starting a new try after finish removes old copies, clears the try folder and uses the new HEAD.
  const duplicateSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        ...testSettings.fileAudit.seedTry,
        coders: [
          testSettings.fileAudit.seedTry.coders[0],
          testSettings.fileAudit.seedTry.coders[0],
        ],
      },
    },
  }
  await writeFile(join(f.repoRoot, "marker.txt"), "new head\n")
  await git(f.repoRoot, ["add", "marker.txt"])
  await git(f.repoRoot, [
    "commit",
    "-q",
    "-m",
    "gbh growth-none d1 chore(repo): advance head",
  ])
  const newHead = await git(f.repoRoot, ["rev-parse", "HEAD"])
  await writeFile(
    join(seedTryFolder(f.evidenceRoot, seedName), "stale-file.txt"),
    "stale\n",
  )

  const fourth = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: duplicateSettings,
      releases,
      now: () => Date.parse("2026-12-09T10:10:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(fourth.status, "finished")
  assert.equal(fourth.continuing, false)
  assert.equal(fourth.record.startCommit, newHead)
  assert.equal(installed.length, 4)
  await assert.rejects(
    stat(join(seedTryFolder(f.evidenceRoot, seedName), "stale-file.txt")),
    { code: "ENOENT" },
  )
})

test("build commit verification refuses missing commits, multiple commits and non-O1 subjects", async (t) => {
  const f = await seedTryFixture(t)
  const copyPath = seedTryCopyPath(f.repoRoot, "repo-edu-try-verify-1")
  await ensureWorktreeCopy(
    f.repoRoot,
    copyPath,
    f.startCommit,
    "create",
    async () => {},
  )

  // Zero commits.
  const zero = await verifySeedBuildCommit(copyPath, f.startCommit)
  assert.equal(zero.ok, false)
  if (!zero.ok) assert.match(zero.reason, /without landing a commit/)

  // Plan-step commit (I1) instead of off-plan O1.
  await f.commitO1(
    copyPath,
    "export const step = 1\n",
    "example/impl-1 gbh feat(pkg-application): wrong class",
  )
  const planClass = await verifySeedBuildCommit(copyPath, f.startCommit)
  assert.equal(planClass.ok, false)
  if (!planClass.ok)
    assert.match(
      planClass.reason,
      /class I1.*expected off-plan Repo Edu class O1/,
    )

  // Two commits on top of startCommit.
  await f.commitO1(
    copyPath,
    "export const step = 2\n",
    "gbh growth-none B1 redesign(pkg-application): second commit",
  )
  const two = await verifySeedBuildCommit(copyPath, f.startCommit)
  assert.equal(two.ok, false)
  if (!two.ok) assert.match(two.reason, /landed 2 commits/)

  // Reset to startCommit and land one valid O1 commit.
  await git(copyPath, ["reset", "--hard", f.startCommit])
  const validSha = await f.commitO1(
    copyPath,
    "export const ok = true\n",
    "gbh growth-none !B1 redesign(pkg-application): fix create result",
  )
  const ok = await verifySeedBuildCommit(copyPath, f.startCommit)
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(ok.sha, validSha)
})

test("interrupting a running seed build records interrupted with null reason and outcome interrupted", async (t) => {
  const f = await seedTryFixture(t)
  const controller = new AbortController()
  const buildMessages: string[] = []
  const singleCoderSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        ...testSettings.fileAudit.seedTry,
        coders: [testSettings.fileAudit.seedTry.coders[0]],
      },
    },
  }
  let clockMs = Date.parse("2026-12-09T10:00:00.000Z")

  const result = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: singleCoderSettings,
      releases,
      now: () => {
        clockMs += 1_000
        return clockMs
      },
      signal: controller.signal,
    },
    {
      readHead: (cwd) => git(cwd, ["rev-parse", "HEAD"]),
      lookupSeed: lookupSeedForTry,
      readTry: readSeedTryRecord,
      writeTry: writeSeedTryRecord,
      clearTryFolder: (folder) => rm(folder, { recursive: true, force: true }),
      ensureCopy: (copyPath, startCommit, mode) =>
        ensureWorktreeCopy(
          f.repoRoot,
          copyPath,
          startCommit,
          mode,
          async () => {},
          controller.signal,
        ),
      removeCopy: (copyPath) => removeWorktreeCopy(f.repoRoot, copyPath),
      resolveCopyContext: executionContext,
      verifyCommit: verifySeedBuildCommit,
      isCleanWorktree,
      countDiffLines,
      readChainRounds: (tryFolder, label) =>
        readSeriesRoundData({ roundRoot: tryFolder }, label),
      writeReportFile: (reportPath, markdown) =>
        writeFile(reportPath, `${markdown}\n`, "utf8"),
      checkFile: async () => {},
      message: async () => {},
      openBuild: async ({ chain, tryFolder }) => ({
        rulingFile: join(
          tryFolder,
          `build-0${chain.index}-ruling.${chain.tag}.md`,
        ),
        requestRuling: async () => null,
        message: async (text) => {
          buildMessages.push(text)
        },
        close: () => {},
        runWorker: async () => {
          controller.abort(new Error("Interrupted"))
          return {
            status: "failed",
            sessionId: "interrupted-build-session",
            reason: "Command was canceled",
          }
        },
      }),
      runChain: async () => {
        throw new Error("Chain must not start for an interrupted build")
      },
      runReport: fakeReportRun,
    },
  )

  assert.equal(result.status, "stopped")
  assert.equal(result.outcome, "interrupted")
  assert.equal(result.record.chains[0].build.status, "interrupted")
  assert.equal(result.record.chains[0].build.reason, null)
  assert.equal(
    result.record.chains[0].build.sessionId,
    "interrupted-build-session",
  )
  assert.ok(result.record.chains[0].build.milliseconds > 0)
  assert.deepEqual(buildMessages, ["Build 1 interrupted."])
  const stored = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.deepEqual(stored, result.record)
})

test("a failed fresh-try copy setup over a finished try leaves the earlier try.json and report.md intact", async (t) => {
  const f = await seedTryFixture(t)
  let clockMs = Date.parse("2026-12-09T10:00:00.000Z")
  let failSecondCopy = false

  const makeDeps = () => ({
    readHead: (cwd: string) => git(cwd, ["rev-parse", "HEAD"]),
    lookupSeed: lookupSeedForTry,
    readTry: readSeedTryRecord,
    writeTry: writeSeedTryRecord,
    clearTryFolder: (folder: string) =>
      rm(folder, { recursive: true, force: true }),
    ensureCopy: (copyPath: string, startCommit: string, mode: CopyMode) =>
      ensureWorktreeCopy(f.repoRoot, copyPath, startCommit, mode, async () => {
        if (failSecondCopy && copyPath.endsWith("-2"))
          throw new Error("pnpm install failed")
      }),
    removeCopy: (copyPath: string) => removeWorktreeCopy(f.repoRoot, copyPath),
    resolveCopyContext: executionContext,
    verifyCommit: verifySeedBuildCommit,
    isCleanWorktree,
    countDiffLines,
    readChainRounds: (tryFolder: string, label: string) =>
      readSeriesRoundData({ roundRoot: tryFolder }, label),
    writeReportFile: (reportPath: string, markdown: string) =>
      writeFile(reportPath, `${markdown}\n`, "utf8"),
    checkFile: async () => {},
    message: async () => {},
    openBuild: async ({
      chain,
      tryFolder,
    }: {
      chain: { index: number; tag: string }
      tryFolder: string
    }) => ({
      rulingFile: join(
        tryFolder,
        `build-0${chain.index}-ruling.${chain.tag}.md`,
      ),
      requestRuling: async () => null,
      message: async () => {},
      close: () => {},
      runWorker: async (
        input: SeedBuildInput,
      ): Promise<PhaseResult<"implement">> => {
        await f.commitO1(
          input.cwd,
          `export const v = ${input.number}\n`,
          `${chain.tag} growth-none B1 redesign(pkg-application): fix ${input.number}`,
        )
        return { status: "finished", sessionId: `session-${input.number}` }
      },
    }),
    runChain: async ({ chain }: RunChainRequest): Promise<SeedTrySeries> => ({
      status: "finished",
      label: `commit-${(chain.build.commit as string).slice(0, 6)}`,
      ending: "complete",
      commits: [],
      rounds: 1,
      findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
      lines: chain.build.lines ?? { source: 0, test: 0 },
      milliseconds: 2_000,
      reason: "Rule 2: stop.",
    }),
    runReport: fakeReportRun,
  })

  const first = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => {
        clockMs += 1_000
        return clockMs
      },
    },
    makeDeps(),
  )
  assert.equal(first.status, "finished")

  const tryDir = seedTryFolder(f.evidenceRoot, seedName)
  const reportFile = seedTryReportPath(tryDir)
  const recordBefore = await readSeedTryRecord(f.evidenceRoot, seedName)
  const reportBefore = await readFile(reportFile, "utf8")

  failSecondCopy = true
  await assert.rejects(
    runSeedTry(
      {
        context: f.context,
        seedName,
        settings: testSettings,
        releases,
        now: () => {
          clockMs += 1_000
          return clockMs
        },
      },
      makeDeps(),
    ),
    /pnpm install failed/,
  )

  assert.deepEqual(
    await readSeedTryRecord(f.evidenceRoot, seedName),
    recordBefore,
  )
  assert.equal(await readFile(reportFile, "utf8"), reportBefore)
})

test("a stopped seed build refreshes its model release and tag when its alias resolves to a newer release on rerun", async (t) => {
  const f = await seedTryFixture(t)
  const settingsWithDistinctTags: RoundSettings = {
    ...testSettings,
    strengthModels: {
      ...testSettings.strengthModels,
      claude: {
        base: "claude-opus-5",
        top: "claude-opus-6",
      },
    },
  }
  const initialReleases = {
    claude: new Map([["opus", "claude-opus-5"]]),
    codex: new Map<string, string>(),
    gemini: new Map<string, string>(),
  }
  const updatedReleases = {
    claude: new Map([["opus", "claude-opus-6"]]),
    codex: new Map<string, string>(),
    gemini: new Map<string, string>(),
  }

  let failClaudeOnce = true
  let activeClaudeRelease = "claude-opus-5"
  const openedBuildMeta: {
    readonly index: number
    readonly release: string
    readonly tag: string
  }[] = []
  const workerArgs: {
    readonly index: number
    readonly release: string
    readonly effort: string
  }[] = []

  const makeDeps = () => ({
    readHead: (cwd: string) => git(cwd, ["rev-parse", "HEAD"]),
    lookupSeed: lookupSeedForTry,
    readTry: readSeedTryRecord,
    writeTry: writeSeedTryRecord,
    clearTryFolder: (folder: string) =>
      rm(folder, { recursive: true, force: true }),
    ensureCopy: (copyPath: string, startCommit: string, mode: CopyMode) =>
      ensureWorktreeCopy(
        f.repoRoot,
        copyPath,
        startCommit,
        mode,
        async () => {},
      ),
    removeCopy: (copyPath: string) => removeWorktreeCopy(f.repoRoot, copyPath),
    resolveCopyContext: executionContext,
    verifyCommit: verifySeedBuildCommit,
    isCleanWorktree,
    countDiffLines,
    readChainRounds: (tryFolder: string, label: string) =>
      readSeriesRoundData({ roundRoot: tryFolder }, label),
    writeReportFile: (reportPath: string, markdown: string) =>
      writeFile(reportPath, `${markdown}\n`, "utf8"),
    checkFile: async () => {},
    message: async () => {},
    openBuild: async ({
      chain,
      tryFolder,
    }: {
      chain: { index: number; release: string; tag: string }
      tryFolder: string
    }) => {
      openedBuildMeta.push({
        index: chain.index,
        release: chain.release,
        tag: chain.tag,
      })
      return {
        rulingFile: join(
          tryFolder,
          `build-0${chain.index}-ruling.${chain.tag}.md`,
        ),
        requestRuling: async () => null,
        message: async () => {},
        close: () => {},
        runWorker: async (
          input: SeedBuildInput,
        ): Promise<PhaseResult<"implement">> => {
          workerArgs.push({
            index: input.number,
            release: input.arguments[1],
            effort: input.arguments[2],
          })
          if (input.number === 1) {
            await f.commitO1(
              input.cwd,
              "export const coder1 = 1\n",
              `${chain.tag} growth-none B1 redesign(pkg-application): coder 1 fix`,
            )
            return { status: "finished", sessionId: "session-1" }
          }
          if (input.arguments[1] !== activeClaudeRelease) {
            throw new Error(
              `Seed build worker reported ${activeClaudeRelease} ${input.arguments[2]}; the runner launched claude on ${input.arguments[1]} ${input.arguments[2]}.`,
            )
          }
          if (failClaudeOnce) {
            failClaudeOnce = false
            return {
              status: "failed",
              sessionId: "session-2",
              reason: "Transient stream error.",
            }
          }
          await f.commitO1(
            input.cwd,
            "export const coder2 = 2\n",
            `${chain.tag} growth-none B1 redesign(pkg-application): coder 2 fix`,
          )
          return { status: "finished", sessionId: "session-2" }
        },
      }
    },
    runChain: async ({ chain }: RunChainRequest): Promise<SeedTrySeries> => ({
      status: "finished",
      label: `commit-${(chain.build.commit as string).slice(0, 6)}`,
      ending: "complete",
      commits: [],
      rounds: 1,
      findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
      lines: chain.build.lines ?? { source: 0, test: 0 },
      milliseconds: 2_000,
      reason: "Rule 2: stop.",
    }),
    runReport: fakeReportRun,
  })

  // Run 1: coder 1 lands on gemini-4-neon; coder 2 fails on opus -> claude-opus-5 (abh).
  const first = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: settingsWithDistinctTags,
      releases: initialReleases,
      now: () => Date.parse("2026-12-09T10:00:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(first.status, "stopped")
  assert.equal(first.record.chains[0].build.status, "built")
  assert.equal(first.record.chains[1].build.status, "failed")
  assert.equal(first.record.chains[1].release, "claude-opus-5")
  assert.equal(first.record.chains[1].tag, "abh")

  // Run 2: alias `opus` now points to `claude-opus-6` (ath). Coder 2 refreshes and lands.
  activeClaudeRelease = "claude-opus-6"
  const second = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: settingsWithDistinctTags,
      releases: updatedReleases,
      now: () => Date.parse("2026-12-09T10:10:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(second.status, "finished")
  assert.equal(second.continuing, true)
  assert.equal(second.record.chains[0].release, "gemini-4-neon")
  assert.equal(second.record.chains[0].tag, "gbh")
  assert.equal(second.record.chains[1].release, "claude-opus-6")
  assert.equal(second.record.chains[1].tag, "ath")
  assert.deepEqual(openedBuildMeta.at(-1), {
    index: 2,
    release: "claude-opus-6",
    tag: "ath",
  })
  assert.deepEqual(workerArgs.at(-1), {
    index: 2,
    release: "claude-opus-6",
    effort: "high",
  })
  assert.ok(second.reportMarkdown?.includes("claude claude-opus-6 high"))
  const stored = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(stored?.chains[1].release, "claude-opus-6")
  assert.equal(stored?.chains[1].tag, "ath")
})

test("a red watch pauses one chain while its sibling finishes, withholds report and pending keep list, formats summary and lane status and continues through the report on rerun", async (t) => {
  const f = await seedTryFixture(t)
  const copyModes: CopyMode[] = []
  const buildCalls: number[] = []
  const chainCalls: number[] = []
  let reportCalls = 0
  let pauseCoder2Red = true
  let watchDoc = ""
  const tryDir = seedTryFolder(f.evidenceRoot, seedName)

  const makeDeps = () => ({
    readHead: (cwd: string) => git(cwd, ["rev-parse", "HEAD"]),
    lookupSeed: lookupSeedForTry,
    readTry: readSeedTryRecord,
    writeTry: writeSeedTryRecord,
    clearTryFolder: (folder: string) =>
      rm(folder, { recursive: true, force: true }),
    ensureCopy: (copyPath: string, startCommit: string, mode: CopyMode) => {
      copyModes.push(mode)
      return ensureWorktreeCopy(
        f.repoRoot,
        copyPath,
        startCommit,
        mode,
        async () => {},
      )
    },
    removeCopy: (copyPath: string) => removeWorktreeCopy(f.repoRoot, copyPath),
    resolveCopyContext: executionContext,
    verifyCommit: verifySeedBuildCommit,
    isCleanWorktree,
    countDiffLines,
    readChainRounds: (tryFolder: string, label: string) =>
      readSeriesRoundData({ roundRoot: tryFolder }, label),
    writeReportFile: (reportPath: string, markdown: string) =>
      writeFile(reportPath, `${markdown}\n`, "utf8"),
    checkFile: async () => {},
    message: async () => {},
    openBuild: async ({
      chain,
      tryFolder,
    }: {
      chain: { index: number; tag: string }
      tryFolder: string
    }) => ({
      rulingFile: join(
        tryFolder,
        `build-0${chain.index}-ruling.${chain.tag}.md`,
      ),
      requestRuling: async () => null,
      message: async () => {},
      close: () => {},
      runWorker: async (
        input: SeedBuildInput,
      ): Promise<PhaseResult<"implement">> => {
        buildCalls.push(input.number)
        await f.commitO1(
          input.cwd,
          `export const coder = ${input.number}\n`,
          `${chain.tag} growth-none B1 redesign(pkg-application): coder ${input.number} fix`,
        )
        return { status: "finished", sessionId: `session-${input.number}` }
      },
    }),
    runChain: async ({ chain }: RunChainRequest): Promise<SeedTrySeries> => {
      chainCalls.push(chain.index)
      const label = `commit-${(chain.build.commit as string).slice(0, 6)}`
      if (chain.index === 2 && pauseCoder2Red) {
        pauseCoder2Red = false
        watchDoc = `${label}-03-9-watch.abx.md`
        return {
          status: "red-watch",
          label,
          ending: null,
          commits: [],
          rounds: 3,
          findingsByRound: [
            { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
            { round: 2, kept: { A: 0, B: 1, C: 0, D: 0 } },
            { round: 3, kept: { A: 0, B: 1, C: 0, D: 0 } },
          ],
          lines: chain.build.lines ?? { source: 1, test: 0 },
          milliseconds: 9_000,
          reason: null,
          watchFile: watchDoc,
        }
      }
      return {
        status: "finished",
        label,
        ending: "complete",
        commits: [],
        rounds: chain.index === 2 ? 4 : 1,
        findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
        lines: chain.build.lines ?? { source: 1, test: 0 },
        milliseconds: 4_000,
        reason: "Rule 2: stop.",
      }
    },
    runReport: async (request: RunReportRequest) => {
      reportCalls += 1
      return fakeReportRun(request)
    },
  })

  // Run 1: Coder 1 finishes; Coder 2 pauses on red watch.
  const first = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => Date.parse("2026-12-20T10:00:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(first.status, "stopped")
  assert.equal(first.outcome, "red-watch")
  assert.equal(first.reportMarkdown, null)
  assert.equal(first.reportReason, null)
  assert.equal(first.record.status, "stopped")
  assert.equal(first.record.report, null)
  assert.equal(first.record.chains[0].build.status, "built")
  assert.equal(first.record.chains[0].series.status, "finished")
  assert.equal(first.record.chains[1].build.status, "built")
  assert.equal(first.record.chains[1].series.status, "red-watch")
  assert.equal(first.record.chains[1].series.ending, null)
  assert.equal(first.record.chains[1].series.watchFile, watchDoc)
  assert.equal(reportCalls, 0)
  assert.deepEqual(await readPendingSeedTries(f.evidenceRoot), [])
  assert.equal(isContinuingSeedTry(first.record), true)

  // Viewer status uses existing interrupted status for the paused coder column.
  assert.equal(seedTryLaneStatus(first.record.chains[0]), "finished")
  assert.equal(seedTryLaneStatus(first.record.chains[1]), "interrupted")

  // Stopped-try summary shows seed, coder number, watch path and named build command.
  const rerun = seedTryRerunCommand(seedName)
  const summary = seedTryBuildSummary(
    first.record,
    rerun,
    first.reportReason,
    tryDir,
  )
  assert.ok(summary.includes(`Seed try of ${seedName}`), summary)
  assert.ok(summary.includes("1. finished:"), summary)
  assert.ok(summary.includes("2. red watch:"), summary)
  assert.ok(summary.includes(`Watch: ${join(tryDir, watchDoc)}`), summary)
  assert.ok(
    summary.includes(`Rerun: pnpm audit-round file-audit build ${seedName}`),
    summary,
  )

  // Run 2: Rerun continues only Coder 2 (without rebuilding) and runs the report once.
  const second = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => Date.parse("2026-12-20T10:15:00.000Z"),
    },
    makeDeps(),
  )
  assert.equal(second.status, "finished")
  assert.equal(second.outcome, "finished")
  assert.equal(second.continuing, true)
  assert.equal(second.record.status, "finished")
  assert.equal(second.record.chains[1].series.status, "finished")
  assert.equal(second.record.chains[1].series.watchFile, undefined)
  assert.equal(reportCalls, 1)
  assert.equal(buildCalls.length, 2)
  assert.deepEqual(
    chainCalls.slice(0, 2).toSorted((a, b) => a - b),
    [1, 2],
  )
  assert.deepEqual(chainCalls.slice(2), [2])
  assert.equal(copyModes.at(-1), "require")
  assert.ok(second.reportMarkdown?.includes(`# Seed try report: ${seedName}`))
  const pending = await readPendingSeedTries(f.evidenceRoot)
  assert.equal(pending.length, 1)
  assert.equal(pending[0].seed.name, seedName)
})

test("keeping a finished sibling works while another chain is paused on a red watch, and keeping the paused chain is refused", async (t) => {
  const f = await seedTryFixture(t)
  const activeDir = join(f.evidenceRoot, "active")
  const tryDir = seedTryFolder(f.evidenceRoot, seedName)
  let pausedHandoff = ""

  const first = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => Date.parse("2026-12-20T10:00:00.000Z"),
    },
    {
      readHead: (cwd) => git(cwd, ["rev-parse", "HEAD"]),
      lookupSeed: lookupSeedForTry,
      readTry: readSeedTryRecord,
      writeTry: writeSeedTryRecord,
      clearTryFolder: (folder) => rm(folder, { recursive: true, force: true }),
      ensureCopy: (copyPath, startCommit, mode) =>
        ensureWorktreeCopy(
          f.repoRoot,
          copyPath,
          startCommit,
          mode,
          async () => {},
        ),
      removeCopy: (copyPath) => removeWorktreeCopy(f.repoRoot, copyPath),
      resolveCopyContext: executionContext,
      verifyCommit: verifySeedBuildCommit,
      isCleanWorktree,
      countDiffLines,
      readChainRounds: (tryFolder, label) =>
        readSeriesRoundData({ roundRoot: tryFolder }, label),
      writeReportFile: (reportPath, markdown) =>
        writeFile(reportPath, `${markdown}\n`, "utf8"),
      checkFile: async () => {},
      message: async () => {},
      openBuild: async ({ chain, tryFolder }) => ({
        rulingFile: join(
          tryFolder,
          `build-0${chain.index}-ruling.${chain.tag}.md`,
        ),
        requestRuling: async () => null,
        message: async () => {},
        close: () => {},
        runWorker: async (input) => {
          await f.commitO1(
            input.cwd,
            `export const keptBuild = ${input.number}\n`,
            `${chain.tag} growth-none B1 redesign(pkg-application): coder ${input.number} fix`,
          )
          return { status: "finished", sessionId: `session-${input.number}` }
        },
      }),
      runChain: async ({ chain }): Promise<SeedTrySeries> => {
        const label = `commit-${(chain.build.commit as string).slice(0, 6)}`
        if (chain.index === 2) {
          pausedHandoff = `${label}-handoff.abcdef.md`
          await writeFile(
            join(activeDir, pausedHandoff),
            `${label}\nRetained while red-paused.\n`,
          )
          return {
            status: "red-watch",
            label,
            ending: null,
            commits: [],
            rounds: 3,
            findingsByRound: [],
            lines: chain.build.lines ?? { source: 1, test: 0 },
            milliseconds: 5_000,
            reason: null,
            watchFile: `${label}-03-9-watch.abx.md`,
          }
        }
        return {
          status: "finished",
          label,
          ending: "complete",
          commits: [],
          rounds: 1,
          findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
          lines: chain.build.lines ?? { source: 1, test: 0 },
          milliseconds: 3_000,
          reason: "Rule 2: stop.",
        }
      },
      runReport: fakeReportRun,
    },
  )

  assert.equal(first.status, "stopped")
  assert.equal(first.outcome, "red-watch")
  assert.deepEqual(await readdir(activeDir), [pausedHandoff])

  // Keeping the red-watch chain is refused.
  await assert.rejects(
    keepSeedTry({
      context: {
        repoEduRoot: f.repoRoot,
        evidenceRoot: f.evidenceRoot,
        roundRoot: activeDir,
      },
      seedName,
      coder: "2",
    }),
    /has not finished its audit chain \(status: red-watch\)/,
  )

  // Keeping the finished sibling succeeds, moves the paused chain's handoff and removes copies.
  const kept = await keepSeedTry({
    context: {
      repoEduRoot: f.repoRoot,
      evidenceRoot: f.evidenceRoot,
      roundRoot: activeDir,
    },
    seedName,
    coder: "1",
  })
  assert.equal(kept.status, "kept")
  if (kept.status !== "kept") return
  assert.equal(kept.chain.index, 1)
  assert.equal(kept.removedCopies, 2)
  assert.equal(
    await readFile(join(f.repoRoot, seedSource), "utf8"),
    "export const keptBuild = 1\n",
  )
  assert.deepEqual(await readdir(activeDir), [])
  assert.equal(
    await readFile(join(tryDir, pausedHandoff), "utf8"),
    `${first.record.chains[1].series.label}\nRetained while red-paused.\n`,
  )
  const stored = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(stored?.status, "stopped")
  assert.equal(stored?.chains[0].keptCommits?.length, 1)
  assert.equal(stored?.chains[1].series.status, "red-watch")
  assert.equal(isContinuingSeedTry(stored), false)
})

test("a failed sibling wins the stopped try outcome over a red-watch chain", async (t) => {
  const f = await seedTryFixture(t)
  let reportCalls = 0

  const result = await runSeedTry(
    {
      context: f.context,
      seedName,
      settings: testSettings,
      releases,
      now: () => Date.parse("2026-12-20T10:00:00.000Z"),
    },
    {
      readHead: (cwd) => git(cwd, ["rev-parse", "HEAD"]),
      lookupSeed: lookupSeedForTry,
      readTry: readSeedTryRecord,
      writeTry: writeSeedTryRecord,
      clearTryFolder: (folder) => rm(folder, { recursive: true, force: true }),
      ensureCopy: (copyPath, startCommit, mode) =>
        ensureWorktreeCopy(
          f.repoRoot,
          copyPath,
          startCommit,
          mode,
          async () => {},
        ),
      removeCopy: (copyPath) => removeWorktreeCopy(f.repoRoot, copyPath),
      resolveCopyContext: executionContext,
      verifyCommit: verifySeedBuildCommit,
      isCleanWorktree,
      countDiffLines,
      readChainRounds: (tryFolder, label) =>
        readSeriesRoundData({ roundRoot: tryFolder }, label),
      writeReportFile: (reportPath, markdown) =>
        writeFile(reportPath, `${markdown}\n`, "utf8"),
      checkFile: async () => {},
      message: async () => {},
      openBuild: async ({ chain, tryFolder }) => ({
        rulingFile: join(
          tryFolder,
          `build-0${chain.index}-ruling.${chain.tag}.md`,
        ),
        requestRuling: async () => null,
        message: async () => {},
        close: () => {},
        runWorker: async (input) => {
          await f.commitO1(
            input.cwd,
            `export const v = ${input.number}\n`,
            `${chain.tag} growth-none B1 redesign(pkg-application): coder ${input.number} fix`,
          )
          return { status: "finished", sessionId: `session-${input.number}` }
        },
      }),
      runChain: async ({ chain }): Promise<SeedTrySeries> => {
        const label = `commit-${(chain.build.commit as string).slice(0, 6)}`
        if (chain.index === 1) {
          return {
            status: "failed",
            label,
            ending: null,
            commits: [],
            rounds: 0,
            findingsByRound: [],
            lines: chain.build.lines ?? { source: 1, test: 0 },
            milliseconds: 1_000,
            reason: "Fix failed.",
          }
        }
        return {
          status: "red-watch",
          label,
          ending: null,
          commits: [],
          rounds: 3,
          findingsByRound: [],
          lines: chain.build.lines ?? { source: 1, test: 0 },
          milliseconds: 6_000,
          reason: null,
          watchFile: `${label}-03-9-watch.abx.md`,
        }
      },
      runReport: async (request) => {
        reportCalls += 1
        return fakeReportRun(request)
      },
    },
  )

  assert.equal(result.status, "stopped")
  assert.equal(result.outcome, "failed")
  assert.equal(result.record.chains[0].series.status, "failed")
  assert.equal(result.record.chains[1].series.status, "red-watch")
  assert.equal(reportCalls, 0)
})

test("seedTrySeriesSchema and seedTryRecordSchema enforce red-watch invariants", () => {
  const baseSeries = {
    label: "commit-111111",
    commits: [],
    rounds: 3,
    findingsByRound: [],
    lines: { source: 10, test: 5 },
    milliseconds: 15_000,
    reason: null,
  }

  const valid = seedTrySeriesSchema.parse({
    ...baseSeries,
    status: "red-watch",
    ending: null,
    watchFile: "commit-111111-03-9-watch.abx.md",
  })
  assert.equal(valid.status, "red-watch")
  assert.equal(valid.watchFile, "commit-111111-03-9-watch.abx.md")

  // Missing watchFile on red-watch is rejected.
  assert.throws(
    () =>
      seedTrySeriesSchema.parse({
        ...baseSeries,
        status: "red-watch",
        ending: null,
      }),
    /must record its watch document/,
  )

  // watchFile on a non-red-watch status is rejected.
  assert.throws(
    () =>
      seedTrySeriesSchema.parse({
        ...baseSeries,
        status: "finished",
        ending: "complete",
        watchFile: "commit-111111-03-9-watch.abx.md",
      }),
    /Only a red-watch chain series carries a watch document/,
  )

  // Non-null ending on red-watch is rejected.
  assert.throws(
    () =>
      seedTrySeriesSchema.parse({
        ...baseSeries,
        status: "red-watch",
        ending: "limit",
        watchFile: "commit-111111-03-9-watch.abx.md",
      }),
    /Only a finished chain series carries an ending/,
  )

  // Path separator inside watchFile is rejected.
  assert.throws(
    () =>
      seedTrySeriesSchema.parse({
        ...baseSeries,
        status: "red-watch",
        ending: null,
        watchFile: "nested/commit-111111-03-9-watch.abx.md",
      }),
    /Invalid string|Watch document must be a filename/,
  )

  // A try record with a red-watch chain cannot have status finished.
  const sha = "1".repeat(40)
  assert.throws(
    () =>
      seedTryRecordSchema.parse({
        started: "2026-12-20T10:00:00.000Z",
        status: "finished",
        startCommit: sha,
        seed: {
          source: seedSource,
          name: seedName,
          scope: "scope",
          files: [seedSource],
          tier: "B",
          rarity: "ordinary",
          brief: "Name: create-result",
        },
        chains: [
          {
            index: 1,
            coder: { assistant: "claude", model: "opus", effort: "high" },
            release: "claude-opus-5",
            tag: "abh",
            copy: "repo-edu-try-create-result-1",
            build: {
              status: "built",
              commit: sha,
              lines: { source: 1, test: 0 },
              sessionId: "b1",
              reason: null,
              rulingFile: null,
              milliseconds: 1_000,
            },
            series: valid,
            report: null,
            keptCommits: null,
          },
        ],
        report: null,
      }),
    /A finished try requires every build to have landed, every chain to have finished/,
  )
})
