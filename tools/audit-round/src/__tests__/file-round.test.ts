import assert from "node:assert/strict"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { buildFileAuditRecord } from "../file-audit-records.js"
import {
  type FileTarget,
  fileAuditFolder,
  fileAuditLabel,
  requireCommittedFile,
  resolveFileTarget,
} from "../file-target.js"
import { phaseWorkflow } from "../phase.js"
import { phasePrompt } from "../phase-prompt.js"
import { auditReport, auditSchema } from "../report.js"
import { fileAuditRoundFileSchema } from "../round-data.js"
import {
  groupRoundEntries,
  readAllCommitRoundData,
  readFileAuditRoundData,
  roundDataFiles,
  writeDisprovedFinding,
} from "../round-data-files.js"
import {
  type FixSeedEntry,
  type ReportFinding,
  roundFindingSchema,
} from "../round-data-findings.js"
import { settleRoundFindings } from "../round-data-settlement.js"
import { targetLabel, targetRoundFolder } from "../round-paths.js"
import { RunClock } from "../run-clock.js"
import { parseSubject } from "../subject.js"
import { reportTarget } from "../target.js"
import {
  roundRun as allocateRound,
  noOverride,
  pinned,
  pinnedCoder,
  RoundOutput,
  roundFixer,
  roundPhases,
  targetAuditLevel,
  targetAuditors,
  targetWorkClass,
  testSettings,
} from "./configured-runner.js"
import {
  controlledRound,
  files,
  landedRecords,
  repoRoot,
  runRoundOn,
  vetTag,
  vetWins,
} from "./controlled-round.js"
import { commitFixture } from "./git-fixture.js"
import { fixture, releases, testContext, testSetup } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

const source = "packages/domain/src/roster.ts"
const fileTarget: FileTarget = { roundKind: "implementation", source }
const fileLabel = fileAuditLabel(source)
const seedValue = {
  name: "roster-import-ownership",
  scope: "who owns roster import normalisation and duplicate checks",
  files: [source, "packages/application/src/roster-workflows.ts"],
}

const noPlanFinding: ReportFinding = {
  number: 1,
  title: "Missing roster guard",
  tier: "B",
  reach: "end-user",
  rarity: "ordinary",
  complexity: "none",
  growthPattern: "none",
  location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
}

const seedFinding: ReportFinding = {
  number: 1,
  title: "Split roster import state",
  tier: "B",
  reach: "end-user",
  rarity: "rare",
  harm: "high",
  seed: seedValue,
  growthPattern: "none",
  location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
}

const fileVetterReport = `/distinct-twins/${fileLabel}-01-3-vet.${vetTag}.md`
const fileRoundInput = {
  ...files,
  ...fileTarget,
  auditor: "claude" as const,
  transcript: `${repoRoot}/${fileLabel}-01-1-round.abh.md`,
  watch: null,
  documents: {
    report: `${repoRoot}/${fileLabel}-01-2-audit.abh.md`,
    vets: [fileVetterReport],
    rebut: `/distinct-twins/${fileLabel}-01-4-rebut.abh.md`,
    ruler: null,
    ruling: `${repoRoot}/${fileLabel}-01-7-ruling.obh.md`,
  },
}

test("file target resolves committed workspace files, builds the file-audit label and refuses uncommitted changes", async (t) => {
  const { root } = await fixture(t)
  await commitFixture(root, "gbx growth-none d1 chore(repo): init")
  const filePath = join(root, source)
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, "export const roster = 1\n")

  // An untracked file is refused.
  await assert.rejects(
    resolveFileTarget(root, source),
    /is not committed as it stands \(untracked\)/,
  )

  await execa("git", ["add", source], { cwd: root })
  await assert.rejects(
    resolveFileTarget(root, source),
    /is not committed as it stands \(staged changes\)/,
  )

  await execa(
    "git",
    ["commit", "-q", "-m", "gbx growth-none d1 feat(pkg-domain): add roster"],
    { cwd: root },
  )

  // Dirty untouched files elsewhere do not block the committed target.
  await writeFile(join(root, "unrelated.ts"), "export const other = 2\n")
  const resolved = await resolveFileTarget(root, `./${source}`)
  assert.deepEqual(resolved, fileTarget)
  assert.equal(reportTarget(resolved), source)
  assert.equal(targetLabel(resolved), fileLabel)
  assert.match(fileLabel, /^file-roster\.ts-[0-9a-f]{5}$/)
  assert.equal(
    parseSubject(
      `${fileLabel}/file-audit abx growth-none !B1 fix(pkg-domain): fix roster`,
      "repo-edu",
    ).class,
    "F1",
  )

  // Unstaged edits to the target itself are refused.
  await writeFile(filePath, "export const roster = 2\n")
  await assert.rejects(
    requireCommittedFile(root, source),
    /is not committed as it stands \(unstaged changes\)/,
  )

  // Paths outside workspace packages are refused.
  await writeFile(join(root, "README.md"), "# Readme\n")
  await assert.rejects(
    resolveFileTarget(root, "README.md"),
    /outside the workspace packages/,
  )
})

test("file target stays in implementation work while using the fileAudit settings block with no ruler or watch", () => {
  const config = structuredClone(testSettings)
  config.implementationAudit.auditors = [
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ]
  config.implementationAudit.vetters = [
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ]
  config.fileAudit = {
    ...config.fileAudit,
    auditors: [{ assistant: "claude", model: "opus", effort: "xhigh" }],
    vetters: [{ assistant: "claude", model: "opus", effort: "xhigh" }],
    merger: { assistant: "claude", model: "opus", effort: "xhigh" },
  }

  assert.equal(targetWorkClass(fileTarget), "implementation")
  assert.equal(targetAuditLevel(fileTarget), "file-audit")
  assert.deepEqual(
    targetAuditors(fileTarget, config),
    config.fileAudit.auditors,
  )
  assert.deepEqual(roundFixer(fileTarget, null, config), {
    fixer: config.coders[0],
    fixerSource: "audit-round coders",
  })

  const phases = roundPhases(
    "claude",
    noOverride,
    config,
    roundFixer(fileTarget, null, config),
    targetAuditLevel(fileTarget),
  )
  assert.deepEqual(phases.vet, [
    {
      assistant: "claude",
      model: {
        model: { value: "opus", source: "audit-round file-audit vetters" },
        effort: { value: "xhigh", source: "audit-round file-audit vetters" },
      },
    },
  ])
  assert.equal(phases.rule, null)
  assert.equal(phases.watch, null)
})

test("a file audit loads file-audit.md and supplies its reads header while vet and fix keep their own workflows", async (t) => {
  const f = await fixture(t)
  const context = testContext(f.root, "implementation")
  const auditWorkflow = join(
    f.root,
    ".agents/skills/audit/references/file-audit.md",
  )
  const shared = join(f.root, "file-audit-shared.md")
  await writeFile(shared, "Shared file-audit reference\n")
  await writeFile(
    auditWorkflow,
    "---\nreads:\n  - ../../../../file-audit-shared.md\n---\n\n# File audit workflow\n",
  )

  const auditInput = {
    ...context,
    phase: "audit" as const,
    assistant: "claude" as const,
    model: pinned("claude"),
    reportScope: {
      target: source,
      planPhase: null,
      fileAudit: true as const,
      heads: [{ repository: "repo-edu" as const, head: "abc12345" }],
    },
    arguments: ["audit.md", source] as const,
    sessionId: null,
  }
  assert.equal(phaseWorkflow(auditInput), auditWorkflow)
  const { text, log, supplied } = phasePrompt(auditInput)
  assert.match(text, /unattended file-audit round in this fresh session/)
  assert.ok(text.includes(`Source file: ${auditWorkflow}`))
  assert.ok(
    text.includes(`Source file: ${shared}\n\nShared file-audit reference\n`),
  )
  assert.ok(log.includes(`Source file: ${shared} (contents omitted from log)`))
  assert.deepEqual(supplied, [auditWorkflow, shared])

  assert.equal(
    phaseWorkflow({ ...context, phase: "vet" }),
    join(f.root, ".agents/skills/vet/references/workflow.md"),
  )
  assert.equal(
    phaseWorkflow({ ...context, phase: "fix" }),
    join(f.root, ".agents/skills/fix/references/workflow.md"),
  )
})

test("file round allocates files and round data in plan-evidence/file-audits/<source>/ and continues from there", async (t) => {
  const f = await roundFixture(t)
  const setup = {
    ...testSetup(f.repoRoot),
    ...fileTarget,
    auditor: "claude" as const,
  }
  const folder = fileAuditFolder(f.evidenceRoot, source)
  assert.equal(targetRoundFolder(setup), folder)

  const run = await allocateRound(setup, 0, releases)
  assert.equal(run.watch, null)
  assert.equal(run.documents.ruler, null)
  assert.equal(run.target, fileLabel)
  assert.equal(run.series, fileLabel)
  assert.equal(run.title, `File audit of ${source} (round 1)`)
  assert.equal(dirname(run.documents.report), folder)
  assert.equal(dirname(run.documents.vets[0]), folder)
  assert.equal(dirname(run.documents.rebut), folder)
  assert.equal(dirname(run.documents.ruling), folder)
  assert.equal(dirname(run.paths.log), folder)
  assert.equal(dirname(run.paths.markdown), folder)
  assert.equal(dirname(run.paths.claim as string), folder)
  assert.equal(run.data?.path, join(folder, `${fileLabel}-rounds.json`))
  assert.deepEqual(
    run.phases.map((entry) => entry.phase),
    ["audit", "vet", "rebut", "fix"],
  )
  assert.equal("ruler" in (run.data?.settings ?? {}), false)

  // Opening and finishing writes inside file-audits/<source>/ and leaves active/ untouched.
  const output = new RoundOutput(run, {
    clock: new RunClock(() => 1000),
    terminal: { write() {}, status() {}, clear() {} },
  })
  const recorder = await output.phase.start(
    {
      ...setup,
      phase: "audit",
      assistant: "claude",
      model: pinned("claude"),
      reportScope: {
        target: source,
        planPhase: null,
        fileAudit: true,
        heads: [{ repository: "repo-edu", head: f.heads["repo-edu"] }],
      },
      arguments: [run.documents.report, source],
      sessionId: null,
    },
    "audit prompt",
  )
  await recorder.finish({ status: "finished", sessionId: "audit-session" })
  assert.equal(output.commitStamps()?.series, fileLabel)
  await writeFile(run.documents.report, "# File audit workflow\n")
  output.finish({
    status: "awaiting-ruling",
    report: run.documents.report,
    sessionId: null,
    commits: [],
    account: {
      settling: "",
      judgedRepos: ["repo-edu"],
      findings: [
        {
          ...seedFinding,
          reviews: [{ vet: vetTag, verdict: "drop", answer: "contest" }],
          outcome: null,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
      reports: { audit: true, vets: [vetTag], rebut: true, rule: false },
    },
  })
  output.close()

  assert.deepEqual(await readdir(f.roundRoot), [])
  const storedRounds = await readFileAuditRoundData(f.evidenceRoot, source)
  assert.equal(storedRounds.length, 1)
  assert.equal(storedRounds[0]?.lanes[0].source, source)
  assert.deepEqual(storedRounds[0]?.lanes[0].judgedRepos, ["repo-edu"])
  assert.deepEqual(storedRounds[0]?.effectiveFindings?.[0]?.seed, seedValue)
  assert.equal(storedRounds[0]?.effectiveFindings?.[0]?.complexity, undefined)

  // File-audit round data stays out of plan readers, commit readers and disprove.
  assert.deepEqual(await roundDataFiles(f.runtime), [])
  assert.deepEqual(
    await readAllCommitRoundData(f.runtime, join(f.evidenceRoot, "commits")),
    [],
  )
  const dataPath = run.data?.path as string
  const parsedFile = fileAuditRoundFileSchema.parse(
    JSON.parse(await readFile(dataPath, "utf8")),
  )
  assert.equal("disproved" in parsedFile, false)
  assert.throws(
    () => writeDisprovedFinding(dataPath, {} as never),
    /no disproved findings/,
  )

  // A rerun continues round 1 from file-audits/<source>/.
  const continued = await allocateRound(setup, 2000, releases)
  assert.equal(continued.stored?.round, 1)
  assert.equal(continued.paths.claim, null)
  assert.equal(continued.documents.report, run.documents.report)
})

test("controlled file round with no finding skips vet, rebut, fix and watch and lands no commit", async () => {
  const round = controlledRound()
  round.evidence.findings = []

  const result = await runRoundOn(
    {
      ...fileRoundInput,
      pool: [{ assistant: "claude", model: "opus", effort: "high" }],
    },
    {
      ...round.dependencies,
      seriesEvidence: async () => {
        throw new Error("File targets must not run series decisions")
      },
    },
  )

  assert.equal(result.status, "finished")
  if (result.status !== "finished") return
  assert.equal(result.cleanAudit, true)
  assert.equal(result.decision, null)
  assert.equal(result.watch, null)
  assert.deepEqual(result.commits, [])
  assert.deepEqual(result.account.findings, [])
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["audit"],
  )
  assert.deepEqual(round.calls[0].arguments, [
    fileRoundInput.documents.report,
    source,
  ])
  assert.equal(round.calls[0].phase, "audit")
  if (round.calls[0].phase === "audit") {
    assert.deepEqual(round.calls[0].reportScope, {
      target: source,
      planPhase: null,
      fileAudit: true,
      heads: [{ repository: "repo-edu", head: `before-${repoRoot}` }],
    })
    assert.equal(
      phaseWorkflow(round.calls[0]),
      join(repoRoot, ".agents/skills/audit/references/file-audit.md"),
    )
  }
  assert.equal(round.completions.length, 1)
  assert.deepEqual(round.glances, [])
})

test("controlled file round applies a finding that needs no plan and lands a file-audit commit", async () => {
  const round = controlledRound()
  round.evidence.findings = [noPlanFinding]
  round.evidence.accepted = true
  round.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [],
  }
  const subject = `${fileLabel}/file-audit abh growth-none !B1 fix(pkg-domain): guard roster`
  const message = `${subject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Missing roster guard: Check roster before validating.`
  const committed = {
    repository: "repo-edu" as const,
    sha: "1".repeat(40),
    subject,
    message,
  }
  const result = await runRoundOn(
    {
      ...fileRoundInput,
      pool: [{ assistant: "claude", model: "opus", effort: "high" }],
    },
    {
      ...round.dependencies,
      readRecords: async (root) => (root === repoRoot ? [committed] : []),
      seriesEvidence: async () => {
        throw new Error("File targets must not run series decisions")
      },
    },
  )

  assert.equal(result.status, "finished")
  if (result.status !== "finished") return
  assert.equal(result.cleanAudit, false)
  assert.equal(result.decision, null)
  assert.equal(result.watch, null)
  assert.deepEqual(result.commits, [
    { repository: "repo-edu", sha: committed.sha },
  ])
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["audit", "vet", "fix"],
  )
  assert.equal(round.calls[1].assistant, "claude")
  assert.equal(
    round.calls[1].model.model.source,
    "audit-round file-audit vetters",
  )
  assert.equal(round.calls[2].assistant, "codex")
  assert.deepEqual(round.calls[2].model, pinnedCoder())
  assert.equal(round.calls[2].phase === "fix" && round.calls[2].fileAudit, true)
  assert.equal(result.account.findings[0]?.outcome, "kept")
  assert.deepEqual(round.glances, [])
})

test("controlled file round settles seeds from the fix result and settles a cited seed finding as kept", async () => {
  const keptSeedEntry = (
    finding = 1,
    tier: "A" | "B" | "C" | "D" = "B",
    seed = seedValue,
  ): FixSeedEntry => ({
    finding,
    outcome: "seed",
    seed: { tier, ...seed },
  })

  const round = controlledRound()
  round.evidence.findings = [seedFinding]
  round.evidence.accepted = true
  round.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [keptSeedEntry()],
  }

  const result = await runRoundOn(fileRoundInput, {
    ...round.dependencies,
    readRecords: async () => [],
  })

  assert.equal(result.status, "finished")
  if (result.status !== "finished") return
  assert.deepEqual(result.commits, [])
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["audit", "vet", "fix"],
  )
  assert.equal(result.account.findings.length, 1)
  assert.equal(result.account.findings[0].outcome, "seed")
  assert.deepEqual(result.account.findings[0].seed, seedValue)
  assert.equal(result.account.findings[0].complexity, undefined)
  assert.equal(result.account.findings[0].finalTier, null)

  // A seed revised to tier C with updated seed fields stores the fix's revised fields and finalTier C.
  const revisedSeed = {
    name: "roster-import-and-merge-ownership",
    scope: "who owns roster import normalisation, merging and duplicate checks",
    files: [
      source,
      "packages/application/src/roster-workflows.ts",
      "packages/domain/src/validation.ts",
    ],
  }
  const revisedRound = controlledRound()
  revisedRound.evidence.findings = [seedFinding]
  revisedRound.evidence.accepted = false
  revisedRound.evidence.vetVerdict = "revise"
  revisedRound.evidence.revisedTier = "C"
  revisedRound.evidence.rebuttalAnswer = "agree"
  revisedRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [
      keptSeedEntry(1, "C", {
        ...revisedSeed,
        files: [...revisedSeed.files, source],
      }),
    ],
  }

  const revised = await runRoundOn(fileRoundInput, {
    ...revisedRound.dependencies,
    readRecords: async () => [],
  })
  assert.equal(revised.status, "finished")
  assert.equal(revised.account.findings[0]?.outcome, "seed")
  assert.equal(revised.account.findings[0]?.finalTier, "C")
  assert.deepEqual(revised.account.findings[0]?.seed, revisedSeed)

  // A dropped seed entry (including after a referral where the user chose drop) settles as dropped.
  const droppedRound = controlledRound()
  droppedRound.evidence.findings = [seedFinding]
  droppedRound.evidence.rebuttalAnswer = "for-user-ruling"
  droppedRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [{ finding: 1, outcome: "dropped", seed: null }],
  }
  const dropped = await runRoundOn(fileRoundInput, {
    ...droppedRound.dependencies,
    vetResult: async () => ({
      reviews: [{ number: 1, tier: "B", verdict: "drop" }],
    }),
    requestRuling: async (request) => {
      droppedRound.rulings.push(request)
      return {
        rulings: [],
        choices: [{ finding: 1, choice: "Drop the seed." }],
        reply: "",
      }
    },
    readRecords: async () => [],
  })
  assert.equal(dropped.status, "finished")
  assert.equal(dropped.account.findings[0]?.outcome, "dropped")
  assert.equal(dropped.account.findings[0]?.finalTier, null)

  // Mixed findings: finding 1 (no plan) settles kept from commit, finding 2 (needs plan) settles as seed.
  const mixed = controlledRound()
  mixed.evidence.findings = [noPlanFinding, { ...seedFinding, number: 2 }]
  mixed.evidence.accepted = true
  mixed.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [keptSeedEntry(2)],
  }
  const fixSubject = `${fileLabel}/file-audit abh growth-none !B1 fix(pkg-domain): guard roster`
  const mixedCommit = {
    repository: "repo-edu" as const,
    sha: "2".repeat(40),
    subject: fixSubject,
    message: `${fixSubject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Missing roster guard: Check roster.`,
  }
  const mixedResult = await runRoundOn(fileRoundInput, {
    ...mixed.dependencies,
    readRecords: async (root) => (root === repoRoot ? [mixedCommit] : []),
  })
  assert.equal(mixedResult.status, "finished")
  assert.deepEqual(
    mixedResult.account.findings.map(({ number, outcome }) => ({
      number,
      outcome,
    })),
    [
      { number: 1, outcome: "kept" },
      { number: 2, outcome: "seed" },
    ],
  )

  // A fix commit bullet citing a finding that asked for a plan settles as kept (no refusal) and stores no seed.
  const appliedSeedRound = controlledRound()
  appliedSeedRound.evidence.findings = [seedFinding]
  appliedSeedRound.evidence.accepted = true
  appliedSeedRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [],
  }
  const appliedSeedCommit = {
    repository: "repo-edu" as const,
    sha: "3".repeat(40),
    subject: `${fileLabel}/file-audit abh growth-none C1 fix(pkg-domain): unify roster import`,
    message: `${fileLabel}/file-audit abh growth-none C1 fix(pkg-domain): unify roster import\n\n- [C] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:high] [complexity:none] Split roster import state: Fix inline.`,
  }
  const appliedSeedResult = await runRoundOn(fileRoundInput, {
    ...appliedSeedRound.dependencies,
    readRecords: async (root) => (root === repoRoot ? [appliedSeedCommit] : []),
  })
  assert.equal(appliedSeedResult.status, "finished")
  assert.equal(appliedSeedResult.account.findings[0]?.outcome, "kept")
  assert.equal(appliedSeedResult.account.findings[0]?.finalTier, "C")
  const builtRecord = buildFileAuditRecord({
    head: appliedSeedCommit.sha,
    lines: 100,
    commits: [{ repository: "repo-edu", sha: appliedSeedCommit.sha }],
    findings: appliedSeedResult.account.findings,
    rounds: groupRoundEntries("file", [
      {
        target: fileLabel,
        round: 1,
        tag: "abh",
        started: "2026-12-09T10:00:00.000Z",
        status: "finished",
        settings: {
          vetters: [
            { assistant: "claude", model: "claude-opus-5", effort: "high" },
          ],
          fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
        },
        auditor: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "high",
          chosenBy: "settings",
        },
        phases: [],
        commits: [{ repository: "repo-edu", sha: appliedSeedCommit.sha }],
        findings: [...appliedSeedResult.account.findings],
        judge: null,
        source,
        judgedRepos: ["repo-edu"],
      },
    ]),
  })
  assert.equal(builtRecord.fixedFindings, 1)
  assert.deepEqual(builtRecord.seeds, [])

  // A finished fix whose seeds list leaves out an uncited seed finding fails the fix.
  const missingSeedRound = controlledRound()
  missingSeedRound.evidence.findings = [seedFinding]
  missingSeedRound.evidence.accepted = true
  missingSeedRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [],
  }
  const missingSeed = await runRoundOn(fileRoundInput, {
    ...missingSeedRound.dependencies,
    readRecords: async () => [],
  })
  assert.equal(missingSeed.status, "failed")
  if (missingSeed.status === "failed")
    assert.match(missingSeed.reason, /omitted finding\(s\) that need a plan: 1/)

  // A fix commit bullet citing a finding still fails if that finding is also listed in seeds.
  const citedNoPlanRound = controlledRound()
  citedNoPlanRound.evidence.findings = [noPlanFinding]
  citedNoPlanRound.evidence.accepted = true
  citedNoPlanRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [keptSeedEntry(1)],
  }
  const citedNoPlan = await runRoundOn(fileRoundInput, {
    ...citedNoPlanRound.dependencies,
    readRecords: async (root) => (root === repoRoot ? [mixedCommit] : []),
  })
  assert.equal(citedNoPlan.status, "failed")
  if (citedNoPlan.status === "failed")
    assert.match(citedNoPlan.reason, /fix commit bullet already cited/)

  // An uncited no-plan finding promoted by a user ruling settles as seed, drops complexity,
  // passes roundFindingSchema and is stored in the file-audit record.
  const promotedNoPlanRound = controlledRound()
  promotedNoPlanRound.evidence.findings = [noPlanFinding]
  promotedNoPlanRound.evidence.accepted = true
  promotedNoPlanRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [
      keptSeedEntry(1, "C", {
        ...seedValue,
        files: [...seedValue.files, source],
      }),
    ],
  }
  const promotedNoPlan = await runRoundOn(fileRoundInput, {
    ...promotedNoPlanRound.dependencies,
    readRecords: async () => [],
  })
  assert.equal(promotedNoPlan.status, "finished")
  if (promotedNoPlan.status !== "finished") return
  assert.deepEqual(promotedNoPlan.commits, [])
  const promotedFinding = promotedNoPlan.account.findings[0]
  assert.equal(promotedFinding?.outcome, "seed")
  assert.equal(promotedFinding?.complexity, undefined)
  assert.equal(promotedFinding?.finalTier, "C")
  assert.deepEqual(promotedFinding?.seed, seedValue)
  assert.deepEqual(roundFindingSchema.parse(promotedFinding), promotedFinding)
  const promotedRecord = buildFileAuditRecord({
    head: "4".repeat(40),
    lines: 100,
    commits: [],
    findings: promotedNoPlan.account.findings,
    rounds: groupRoundEntries("file", [
      {
        target: fileLabel,
        round: 1,
        tag: "abh",
        started: "2026-12-09T10:00:00.000Z",
        status: "finished",
        settings: {
          vetters: [
            { assistant: "claude", model: "claude-opus-5", effort: "high" },
          ],
          fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
        },
        auditor: {
          assistant: "claude",
          model: "claude-opus-5",
          effort: "high",
          chosenBy: "settings",
        },
        phases: [],
        commits: [],
        findings: [...promotedNoPlan.account.findings],
        judge: null,
        source,
        judgedRepos: ["repo-edu"],
      },
    ]),
  })
  assert.equal(promotedRecord.result, "findings")
  assert.equal(promotedRecord.fixedFindings, 0)
  assert.deepEqual(promotedRecord.seeds, [
    {
      ...seedValue,
      tier: "C",
      rarity: "ordinary",
    },
  ])
})

test("controlled file round sends a contest to the user without a ruler and settles by the winner and fix result", async () => {
  // Contest on a seed finding where the vetter dropped and the user picks report -> settles as seed.
  const reportRound = controlledRound()
  reportRound.evidence.findings = [seedFinding]
  reportRound.evidence.rebuttalAnswer = "contest"
  reportRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [{ finding: 1, outcome: "seed", seed: { tier: "B", ...seedValue } }],
  }
  const reportResult = await runRoundOn(fileRoundInput, {
    ...reportRound.dependencies,
    vetResult: async () => ({
      reviews: [{ number: 1, tier: "B", verdict: "drop" }],
    }),
    requestRuling: async (request) => {
      reportRound.rulings.push(request)
      return {
        rulings: [
          {
            finding: 1,
            winner: "report",
            reason: "The state ownership split is real.",
          },
        ],
        choices: [],
        reply: "",
      }
    },
    readRecords: async () => [],
  })

  assert.equal(reportResult.status, "finished")
  assert.deepEqual(
    reportRound.calls.map((call) => call.phase),
    ["audit", "vet", "rebut", "fix"],
  )
  assert.equal(reportRound.rulings.length, 1)
  assert.deepEqual(reportRound.rulings[0].questions, [
    { finding: 1, needs: "winner" },
  ])
  assert.deepEqual(reportRound.rulings[0].panel, [vetTag])
  assert.equal(reportResult.account.findings[0]?.outcome, "seed")
  assert.deepEqual(reportResult.account.findings[0]?.ruling, {
    winner: "report",
    reason: "The state ownership split is real.",
    namedBy: "user",
  })

  // Contest with winner=neither and a user choice to keep a revised seed -> settles as seed with the chosen fields.
  const neitherChoiceSeed = {
    name: "roster-import-owner",
    scope: "user-chosen narrower ownership scope",
    files: [source],
  }
  const neitherRound = controlledRound()
  neitherRound.evidence.findings = [seedFinding]
  neitherRound.evidence.rebuttalAnswer = "contest"
  neitherRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [
      {
        finding: 1,
        outcome: "seed",
        seed: { tier: "B", ...neitherChoiceSeed },
      },
    ],
  }
  const neitherResult = await runRoundOn(fileRoundInput, {
    ...neitherRound.dependencies,
    vetResult: async () => ({
      reviews: [{ number: 1, tier: "B", verdict: "drop" }],
    }),
    requestRuling: async (request) => {
      neitherRound.rulings.push(request)
      return {
        rulings: [
          {
            finding: 1,
            winner: "neither",
            reason: "Keep a narrower seed.",
          },
        ],
        choices: [
          { finding: 1, choice: "Keep roster-import-owner on roster.ts." },
        ],
        reply: "",
      }
    },
    readRecords: async () => [],
  })
  assert.equal(neitherResult.status, "finished")
  assert.equal(neitherResult.account.findings[0]?.outcome, "seed")
  assert.deepEqual(neitherResult.account.findings[0]?.seed, neitherChoiceSeed)

  // Same contest where the user picks the dropping vetter -> settles as dropped.
  const dropRound = controlledRound()
  dropRound.evidence.findings = [seedFinding]
  dropRound.evidence.rebuttalAnswer = "contest"
  dropRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [{ finding: 1, outcome: "dropped", seed: null }],
  }
  const dropResult = await runRoundOn(fileRoundInput, {
    ...dropRound.dependencies,
    vetResult: async () => ({
      reviews: [{ number: 1, tier: "B", verdict: "drop" }],
    }),
    requestRuling: async (request) => {
      dropRound.rulings.push(request)
      return vetWins
    },
    readRecords: async () => [],
  })
  assert.equal(dropResult.status, "finished")
  assert.equal(dropResult.account.findings[0]?.outcome, "dropped")

  // Contest on a finding that needs no plan where the user picks report -> fix lands it as kept.
  const fixRound = controlledRound()
  fixRound.evidence.findings = [noPlanFinding]
  fixRound.evidence.rebuttalAnswer = "contest"
  fixRound.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
    seeds: [],
  }
  const subject = `${fileLabel}/file-audit abh growth-none !B1 fix(pkg-domain): guard roster`
  const fixResult = await runRoundOn(fileRoundInput, {
    ...fixRound.dependencies,
    vetResult: async () => ({
      reviews: [{ number: 1, tier: "B", verdict: "drop" }],
    }),
    requestRuling: async (request) => {
      fixRound.rulings.push(request)
      return {
        rulings: [
          {
            finding: 1,
            winner: "report",
            reason: "The guard is missing.",
          },
        ],
        choices: [],
        reply: "",
      }
    },
    readRecords: async (root) =>
      root === repoRoot
        ? [
            {
              ...landedRecords("repo-edu", [subject])[0],
              message: `${subject}\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Missing roster guard: Add the guard.`,
            },
          ]
        : [],
  })
  assert.equal(fixResult.status, "finished")
  assert.equal(fixResult.account.findings[0]?.outcome, "kept")
})

test("controlled file round fails before starting the audit when the source file has uncommitted changes", async () => {
  const round = controlledRound()
  const result = await runRoundOn(fileRoundInput, {
    ...round.dependencies,
    requireCommittedFile: async (_root, file) => {
      throw new Error(
        `${file} is not committed as it stands (unstaged changes), so a file audit cannot start.`,
      )
    },
  })

  assert.equal(result.status, "failed")
  if (result.status !== "failed") return
  assert.equal(result.phase, "audit")
  assert.equal(result.sessionId, null)
  assert.match(result.reason, /not committed as it stands/)
  assert.deepEqual(round.calls, [])
})

test("file-audit report schema and settlement cover plan question, seed fields, correction and omitted seed complexity", () => {
  const scope = {
    target: source,
    planPhase: null,
    fileAudit: true as const,
    heads: [{ repository: "repo-edu" as const, head: "def12345" }],
  }
  const schema = auditSchema(scope)
  const parsed = schema.parse({
    opening: "Dropped:\n- Minor naming issue (tier D)",
    findings: [
      {
        title: "Missing roster guard",
        tier: "B",
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
        growthPattern: "none",
        reach: "end-user",
        rarity: "ordinary",
        harm: null,
        needsPlan: false,
        planReason: "The guard stays inside one function.",
        complexity: "low",
        correction: "Check `courseHasRoster` before validating.",
        seed: null,
        evidence: "Triggered when validating a course without a roster.",
      },
      {
        title: "Split roster import state",
        tier: "A",
        location: { kind: "repo-edu", area: "pkg-domain", covers: [] },
        growthPattern: "none",
        reach: "end-user",
        rarity: "rare",
        harm: "high",
        needsPlan: true,
        planReason: "Moves ownership across domain and application.",
        complexity: null,
        correction: null,
        seed: {
          ...seedValue,
          files: [...seedValue.files, source],
        },
        evidence: "Two places compute duplicate names differently.",
      },
    ],
    settling: null,
  })
  const { text, report } = auditReport(scope, parsed)
  assert.match(
    text,
    /^# File audit workflow\n\nTarget: packages\/domain\/src\/roster\.ts\nJudged repos: repo-edu@def123/m,
  )
  assert.match(
    text,
    /\[complexity:low\]\n\nNeeds a plan: no\. The guard stays inside one function\./,
  )
  assert.match(
    text,
    /#### Correction\n\nCheck `courseHasRoster` before validating\./,
  )
  assert.match(
    text,
    /\[harm:high\]\n\nNeeds a plan: yes\. Moves ownership across domain and application\./,
  )
  assert.doesNotMatch(text, /\[harm:high\] \[complexity:/)
  assert.match(
    text,
    /#### Seed\n\n- Name: `roster-import-ownership`\n- Scope: who owns roster import normalisation and duplicate checks\n- Files: `packages\/domain\/src\/roster\.ts`, `packages\/application\/src\/roster-workflows\.ts`/,
  )
  assert.equal(report.findings[0].complexity, "low")
  assert.equal(report.findings[0].seed, undefined)
  assert.equal(report.findings[1].complexity, undefined)
  assert.deepEqual(report.findings[1].seed, seedValue)

  // Verify settleRoundFindings settles dropped and kept seed entries and rejects omitted, duplicate or cited entries.
  const twoSeedFindings = [
    {
      ...seedFinding,
      reviews: [
        { vet: vetTag, verdict: "drop" as const, answer: "agree" as const },
      ],
      outcome: null,
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
    {
      ...seedFinding,
      number: 2,
      reviews: [
        {
          vet: vetTag,
          verdict: "revise" as const,
          revisedTier: "C" as const,
          answer: "agree" as const,
        },
      ],
      outcome: null,
      finalTier: null,
      finalReach: null,
      finalRarity: null,
    },
  ]
  const settledSeeds = settleRoundFindings(
    twoSeedFindings,
    [],
    [
      { finding: 1, outcome: "dropped", seed: null },
      {
        finding: 2,
        outcome: "seed",
        seed: {
          tier: "C",
          name: "revised-seed-name",
          scope: "revised scope",
          files: [source],
        },
      },
    ],
  )
  assert.deepEqual(
    settledSeeds.map(({ outcome, finalTier, seed }) => ({
      outcome,
      finalTier,
      seed,
    })),
    [
      { outcome: "dropped", finalTier: null, seed: seedValue },
      {
        outcome: "seed",
        finalTier: "C",
        seed: {
          name: "revised-seed-name",
          scope: "revised scope",
          files: [source],
        },
      },
    ],
  )
  assert.throws(
    () =>
      settleRoundFindings(
        twoSeedFindings,
        [],
        [{ finding: 1, outcome: "dropped", seed: null }],
      ),
    /omitted finding\(s\) that need a plan: 2/,
  )
  assert.throws(
    () =>
      settleRoundFindings(
        twoSeedFindings,
        [],
        [
          { finding: 1, outcome: "dropped", seed: null },
          { finding: 1, outcome: "dropped", seed: null },
        ],
      ),
    /names finding 1 more than once/,
  )
  assert.throws(
    () =>
      settleRoundFindings(
        twoSeedFindings,
        [],
        [
          { finding: 1, outcome: "dropped", seed: null },
          { finding: 2, outcome: "dropped", seed: null },
          { finding: 9, outcome: "dropped", seed: null },
        ],
      ),
    /names no audit report finding: 9/,
  )
  const citedSeedRecord = {
    repository: "repo-edu" as const,
    subject: `${fileLabel}/file-audit abh growth-none B1 fix(pkg-domain): apply finding 1`,
    message: `${fileLabel}/file-audit abh growth-none B1 fix(pkg-domain): apply finding 1\n\n- [B] [finding:1] [area:pkg-domain] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:high] [complexity:none] Split roster import state: Fix inline.`,
  }
  assert.throws(
    () =>
      settleRoundFindings(
        twoSeedFindings,
        [citedSeedRecord],
        [
          { finding: 1, outcome: "dropped", seed: null },
          { finding: 2, outcome: "dropped", seed: null },
        ],
      ),
    /fix commit bullet already cited/,
  )
  const citedAndUncited = settleRoundFindings(
    twoSeedFindings,
    [citedSeedRecord],
    [{ finding: 2, outcome: "dropped", seed: null }],
  )
  assert.deepEqual(
    citedAndUncited.map(({ outcome }) => outcome),
    ["kept", "dropped"],
  )
})
