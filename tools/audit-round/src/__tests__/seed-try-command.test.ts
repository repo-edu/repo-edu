import assert from "node:assert/strict"
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import { executionContext } from "../context.js"
import {
  readFileAuditRecords,
  writeFileAuditRecord,
} from "../file-audit-records.js"
import { replayRows } from "../replay.js"
import { readSeriesRoundData } from "../round-data-files.js"
import {
  readSeedTryRecord,
  seedTryBuildOutputBase,
  seedTryCopyPath,
  seedTryFolder,
  seedTryReportLogPath,
  seedTryReportPath,
} from "../seed-try-records.js"
import type { RoundSettings } from "../settings.js"
import type { ViewerEvent } from "../viewer-protocol.js"
import { runCommand, testSettings } from "./configured-runner.js"
import {
  evidenceSubjects,
  finishedPhase,
  phaseStream,
  recorded,
  reply,
} from "./helpers.js"
import {
  auditFixture,
  fixtureFinding,
  roundFixture,
  vetFixture,
} from "./round-fixture.js"

const seedSource = "packages/application/src/create-handler.ts"
const seedName = "create-result"

function tryReportFixture(
  buildNumbers: readonly number[],
  seriousByBuild: Record<number, readonly string[]> = {},
) {
  return {
    status: "finished",
    reason: null,
    result: {
      parts: [
        {
          description: "A refused team is reported as failed",
          builds: Object.fromEntries(
            buildNumbers.map((number) => [
              String(number),
              {
                afterBuild: "fixed",
                atEnd: "fixed",
                basis: "read",
                note: "",
              },
            ]),
          ),
        },
      ],
      builds: Object.fromEntries(
        buildNumbers.map((number) => [
          String(number),
          {
            seedSteps: {
              wrongResultGone: true,
              basis: "read",
              trace: `Traced seed steps for build ${number}.`,
            },
            seriousFindings: Object.fromEntries(
              (seriousByBuild[number] ?? []).map((id) => [
                id,
                {
                  origin: "left-open",
                  basis: "read",
                  explanation: "Left open in the build and fixed in round 1.",
                },
              ]),
            ),
            productChoices: [
              {
                choice: `Banner wording in build ${number}`,
                basis: "read",
                location: seedSource,
              },
            ],
            beyondScope: [],
            testCases: [
              {
                file: "packages/application/src/__tests__/create.test.ts",
                name: `reports failure in build ${number}`,
                kind: "behaviour",
                basis: "ran",
                note: "",
              },
            ],
            untestedFixedParts: [],
          },
        ]),
      ),
    },
  }
}

async function commitAll(cwd: string, subject: string): Promise<string> {
  await execa("git", ["add", "--all"], { cwd })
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
      subject,
    ],
    { cwd },
  )
  return (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout
}

async function seedTryCliFixture(t: TestContext) {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
    true,
  )
  // Track `.agents/` and `pnpm-workspace.yaml` in Git so detached worktrees pass `executionContext`.
  await mkdir(join(f.repoRoot, "packages/application/src"), { recursive: true })
  await mkdir(join(f.repoRoot, "tools/architecture-check/src"), {
    recursive: true,
  })
  await writeFile(
    join(f.repoRoot, "tools/architecture-check/src/area-model.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        areas: [
          {
            id: "pkg-application",
            name: "Application package",
            kind: "partition",
            members: [{ type: "pattern", path: "^packages/application/src/" }],
          },
        ],
      },
      null,
      2,
    ),
  )
  await writeFile(
    join(f.repoRoot, seedSource),
    "export const create = () => true\n",
  )
  const startCommit = await commitAll(
    f.repoRoot,
    "gbh growth-none c1 chore(repo): track workspace files",
  )

  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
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
        model: "claude-opus-5-5",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })

  // Fixture recordings report claude-opus-5-5 high and gemini-4-neon high.
  const installed: string[] = []
  const runBuild = (
    args: readonly string[],
    overrides: Partial<Parameters<typeof runCommand>[2]> = {},
  ) =>
    runCommand(["file-audit", "build", ...args], f.runtime, {
      ...f.options,
      settings: testSettings,
      seedTry: {
        installCopy: async (copyPath) => {
          installed.push(copyPath)
        },
      },
      ...overrides,
    })

  return { f, startCommit, installed, runBuild }
}

test("file-audit build refuses an unknown seed before startup checks or worktree creation", async (t) => {
  const { f, installed, runBuild } = await seedTryCliFixture(t)
  assert.equal(await runBuild(["missing-seed"]), 1)
  assert.match(f.errors.at(-1) ?? "", /No stored seed named missing-seed/)
  assert.equal(installed.length, 0)
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  assert.equal(f.releaseLookup.mock.callCount(), 0)
})

test("seed batches share one viewer run and remind about older decisions until keep, pass or fixed", async (t) => {
  const { f, startCommit, installed, runBuild } = await seedTryCliFixture(t)
  const invoke = (...args: string[]) =>
    runCommand(["file-audit", ...args], f.runtime, f.options)
  const record = (await readFileAuditRecords(f.evidenceRoot))[seedSource]
  const seed = record.seeds[0]
  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    ...record,
    seeds: [
      { ...seed, name: "already-fixed", tier: "A", fixedBy: [startCommit] },
      { ...seed, name: "becomes-fixed" },
      { ...seed, name: "seed" },
      seed,
      { ...seed, name: "z-priority", tier: "A" },
    ],
  })
  const settings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        ...testSettings.fileAudit.seedTry,
        coders: [testSettings.fileAudit.seedTry.coders[0]],
      },
    },
  }
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                files: {
                  [seedSource]: "export const create = () => 'fixed'\n",
                },
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): fix create result",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "g-build"),
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1]),
              "report",
            ),
          },
        },
      },
    },
  })
  const events: ViewerEvent[] = []
  assert.equal(
    await runBuild(["next", "2"], {
      settings,
      viewer: { emit: (event) => events.push(event) },
      seedTry: {
        installCopy: async (path) => {
          installed.push(path)
          // The second seed in the original order is fixed during the first try.
          if (installed.length === 1)
            assert.equal(await invoke("fixed", "becomes-fixed", "HEAD"), 0)
        },
      },
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(installed.length, 2)
  const seedNotices = ["Seed 1 of 2: z-priority", "Seed 2 of 2: create-result"]
  assert.deepEqual(
    f.visible.filter((text) => /^Seed \d+ of /.test(text)),
    seedNotices,
  )
  for (const text of seedNotices) {
    assert.ok(
      events.some(
        (event) =>
          event.type === "notice" &&
          event.laneId === null &&
          event.text === text,
      ),
    )
  }
  const starts = events.filter((event) => event.type === "run-started")
  assert.equal(starts.length, 1)
  assert.equal(starts[0].target, "Build · z-priority (up to 2 seeds)")
  assert.equal(starts[0].command, "audit-round file-audit build next 2")
  const rounds = events.filter((event) => event.type === "round-started")
  assert.deepEqual(
    rounds.map((event) => event.label),
    [
      "seed 1 build 1",
      "seed 1 R1",
      "seed 1 report",
      "seed 2 build 1",
      "seed 2 R1",
      "seed 2 report",
    ],
  )
  const reminder = f.visible.at(-1) ?? ""
  assert.match(reminder, /1\. z-priority[\s\S]*2\. create-result/)
  assert.match(reminder, /pnpm audit-round file-audit keep z-priority 1/)
  assert.match(reminder, /pnpm audit-round file-audit pass create-result/)
  assert.ok(
    reminder.includes(
      seedTryReportPath(seedTryFolder(f.evidenceRoot, seedName)),
    ),
  )
  assert.ok(
    events.some((event) => event.type === "notice" && event.text === reminder),
  )
  assert.equal(await invoke("print", "pending"), 0)
  assert.equal(f.visible.at(-1), reminder)

  assert.equal(await invoke("pass", "z-priority"), 0)
  assert.equal(
    (await readSeedTryRecord(f.evidenceRoot, "z-priority"))?.status,
    "passed",
  )
  assert.equal(await invoke("print", "seeds"), 0)
  assert.match(f.visible.at(-1) ?? "", /State: passed/)
  assert.equal(await runBuild(["next", "--plain"], { settings }), 0)
  assert.equal(installed.length, 3)
  assert.doesNotMatch(f.visible.at(-1) ?? "", /z-priority|already-fixed/)
  assert.match(f.visible.at(-1) ?? "", /1\. create-result[\s\S]*2\. seed/)
  assert.equal(await invoke("keep", seedName, "1"), 0, f.errors.join("\n"))
  assert.match(f.visible.at(-1) ?? "", /file-audit keep seed 1/)
  assert.doesNotMatch(f.visible.at(-1) ?? "", /create-result/)
  assert.equal(await invoke("pass", seedName), 1)
  assert.equal(await invoke("fixed", "seed", "HEAD"), 0)
  assert.equal(await invoke("print", "pending"), 0)
  assert.equal(f.visible.at(-1), "No pending keep decisions.")
  const lookups = f.releaseLookup.mock.callCount()
  assert.equal(await runBuild(["next", "5"], { settings }), 0)
  assert.equal(f.releaseLookup.mock.callCount(), lookups)
  assert.equal(installed.length, 3)
  assert.match(f.visible.at(-2) ?? "", /No unfinished or untried open seeds/)
  assert.equal(f.visible.at(-1), "No pending keep decisions.")

  // A named rebuild replaces the passed try, even after the seed left the pending list.
  assert.equal(
    await runBuild(["z-priority"], { settings }),
    0,
    f.errors.join("\n"),
  )
  assert.match(f.visible.at(-1) ?? "", /file-audit keep z-priority 1/)
  await writeFileAuditRecord(f.evidenceRoot, seedSource, record)
  assert.equal(await invoke("print", "pending"), 0)
  assert.match(f.visible.at(-1) ?? "", /file-audit keep z-priority 1/)
})

test("file-audit build runs two coders side by side, handles a ruling wait and commits evidence outside active/", async (t) => {
  const { f, startCommit, installed, runBuild } = await seedTryCliFixture(t)
  const geminiDone = await phaseStream(
    "gemini",
    finishedPhase,
    "gemini-build-1",
  )
  const claudeRuling = await phaseStream(
    "claude",
    {
      status: "needs-ruling",
      reason: null,
      closingNote: "Waiting for product ruling.",
    },
    "claude-build-2",
  )
  const claudeDone = await phaseStream(
    "claude",
    finishedPhase,
    "claude-build-2",
  )

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): fix create result in gemini copy",
              },
            ],
            stream: geminiDone,
          },
          claude: {
            turns: [
              {
                document: { text: "# Ruling\n\nChoose warning banner copy.\n" },
                stream: claudeRuling,
              },
              {
                commits: [
                  {
                    roundStamp: false,
                    subject:
                      "abh growth-none !B1 redesign(pkg-application): fix create result in claude copy",
                  },
                ],
                stream: claudeDone,
              },
            ],
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1, 2]),
              "report-session-1",
            ),
          },
        },
      },
    },
  })

  const rulingsAsked: string[] = []
  const exit = await runBuild([seedName], {
    awaitAnswer: async (waiting) => {
      rulingsAsked.push(waiting.target)
      return reply("Name each failed team in the summary banner.")
    },
  })

  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))
  assert.deepEqual(rulingsAsked, [`try-${seedName}-2`])
  assert.equal(installed.length, 2)

  const record = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.ok(record)
  assert.equal(record.status, "finished")
  assert.equal(record.startCommit, startCommit)
  assert.equal(record.chains.length, 2)
  assert.equal(record.chains[0].build.status, "built")
  assert.equal(record.chains[1].build.status, "built")
  assert.equal(record.chains[0].series.status, "finished")
  assert.equal(record.chains[1].series.status, "finished")
  assert.equal(record.chains[0].series.ending, "complete")
  assert.equal(record.chains[1].series.ending, "complete")
  assert.equal(record.chains[0].series.rounds, 1)
  assert.equal(record.chains[1].series.rounds, 1)
  assert.ok(record.chains[0].build.commit)
  assert.ok(record.chains[1].build.commit)
  assert.equal(
    record.chains[0].series.label,
    `commit-${record.chains[0].build.commit.slice(0, 6)}`,
  )
  assert.equal(
    record.chains[1].series.label,
    `commit-${record.chains[1].build.commit.slice(0, 6)}`,
  )
  assert.ok(record.report)
  assert.equal(record.report.file, "report.md")
  assert.equal(record.report.assistant, "claude")
  assert.equal(record.report.parts.length, 1)
  assert.match(f.visible.at(-1) ?? "", /file-audit keep create-result 1/)
  assert.match(f.visible.at(-1) ?? "", /file-audit keep create-result 2/)
  assert.ok(record.chains[0].report)
  assert.ok(record.chains[1].report)

  // Report session ran once on fileAudit.seedTry.auditors[0], with both worktree copies in --add-dir.
  const allPrompts = await f.prompts()
  const reportPrompts = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the try-report phase"),
  )
  assert.equal(reportPrompts.length, 1)
  assert.equal(reportPrompts[0].assistant, "claude")
  assert.ok(reportPrompts[0].prompt.includes("seed-try-report.md"))
  assert.ok(
    reportPrompts[0].prompt.includes("Seed (as given):\nName: create-result"),
  )
  const copy1 = await realpath(
    seedTryCopyPath(f.repoRoot, record.chains[0].copy),
  )
  const copy2 = await realpath(
    seedTryCopyPath(f.repoRoot, record.chains[1].copy),
  )
  assert.ok(reportPrompts[0].args.includes(copy1))
  assert.ok(reportPrompts[0].args.includes(copy2))

  // Report file and log live beside try.json and the report was printed to the terminal.
  const tryDir = seedTryFolder(f.evidenceRoot, seedName)
  const reportMarkdown = await readFile(seedTryReportPath(tryDir), "utf8")
  assert.ok(reportMarkdown.includes("# Seed try report: create-result"))
  assert.ok(reportMarkdown.includes("## Builds"))
  assert.ok(reportMarkdown.includes("## Parts of the fault"))
  assert.ok((await stat(seedTryReportLogPath(tryDir))).isFile())
  assert.ok(
    f.visible.some((text) => text.includes("# Seed try report: create-result")),
  )

  // Prompts ran inside each coder's sibling worktree copy with the seed-build workflow.
  const prompts = allPrompts.filter((call) =>
    call.prompt.startsWith(
      "Run the implement phase, one unattended seed-build worker",
    ),
  )
  assert.equal(prompts.length, 3)
  const geminiPrompt = prompts.find((call) => call.assistant === "gemini")
  assert.ok(geminiPrompt)
  assert.ok(geminiPrompt.prompt.includes(`Working directory: ${copy1}`))
  assert.ok(geminiPrompt.prompt.includes("seed-build.md"))
  assert.ok(
    geminiPrompt.prompt.includes("Seed (as given):\nName: create-result"),
  )

  // Resumed Claude prompt received the user reply and kept its transcript.
  const claudePrompts = prompts.filter((call) => call.assistant === "claude")
  assert.equal(claudePrompts.length, 2)
  assert.ok(
    claudePrompts[1].prompt.includes(
      "Name each failed team in the summary banner.",
    ),
  )
  const transcript2 = await readFile(
    `${seedTryBuildOutputBase(tryDir, 2)}.md`,
    "utf8",
  )
  assert.ok(
    transcript2.includes("Name each failed team in the summary banner."),
  )

  // Main checkout untouched, active/ and commits/ untouched, plan-evidence committed.
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })).stdout,
    startCommit,
  )
  assert.deepEqual(await readdir(f.roundRoot), [])
  await assert.rejects(stat(join(f.evidenceRoot, "commits")), {
    code: "ENOENT",
  })
  assert.ok((await evidenceSubjects(f.evidenceRoot)).length > 0)
})

test("file-audit build stops on a failed build and continues only the failed session on rerun", async (t) => {
  const { f, installed, runBuild } = await seedTryCliFixture(t)
  const geminiDone = await phaseStream(
    "gemini",
    finishedPhase,
    "gemini-build-1",
  )
  const claudeFailed = await phaseStream(
    "claude",
    {
      status: "failed",
      reason: "Transient stream error.",
      closingNote: "Stream lost.",
    },
    "claude-build-2",
  )
  const claudeRecovered = await phaseStream(
    "claude",
    finishedPhase,
    "claude-build-2",
  )

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): fix create result in gemini copy",
              },
            ],
            stream: geminiDone,
          },
          claude: {
            turns: [
              { stream: claudeFailed },
              {
                commits: [
                  {
                    roundStamp: false,
                    subject:
                      "abh growth-none !B1 redesign(pkg-application): fix create result after resume",
                  },
                ],
                stream: claudeRecovered,
              },
            ],
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1, 2]),
              "report-session-2",
            ),
          },
        },
      },
    },
  })

  const audit = (await readFileAuditRecords(f.evidenceRoot))[seedSource]
  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    ...audit,
    seeds: [...audit.seeds, { ...audit.seeds[0], name: "later" }],
  })
  assert.equal(await runBuild(["next", "2"]), 1)
  assert.equal(await readSeedTryRecord(f.evidenceRoot, "later"), null)
  assert.equal(f.visible.at(-1), "No pending keep decisions.")
  assert.equal(
    await runCommand(["file-audit", "pass", seedName], f.runtime, f.options),
    1,
  )
  const firstPrinted = f.visible.join("\n")
  assert.ok(
    firstPrinted.includes(
      `Rerun: pnpm audit-round file-audit build ${seedName}`,
    ),
    firstPrinted,
  )
  const stoppedRecord = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(stoppedRecord?.status, "stopped")
  assert.equal(stoppedRecord?.chains[0].build.status, "built")
  assert.equal(stoppedRecord?.chains[0].series.status, "finished")
  assert.equal(stoppedRecord?.chains[1].build.status, "failed")
  assert.equal(stoppedRecord?.chains[1].series.status, "pending")
  assert.equal(stoppedRecord?.chains[1].build.sessionId, "claude-build-2")
  assert.equal(installed.length, 2)

  // Rerun resumes only Claude on claude-build-2 without reinstalling copies or rerunning chain 1.
  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    ...audit,
    seeds: [...audit.seeds, { ...audit.seeds[0], name: "higher", tier: "A" }],
  })
  const events: ViewerEvent[] = []
  assert.equal(
    await runBuild(["next"], {
      viewer: { emit: (event) => events.push(event) },
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(events[0].type, "run-started")
  assert.equal(events[0].target, `Build · ${seedName}`)
  assert.equal(events[0].title, `Build · ${seedName}`)
  assert.equal(installed.length, 2)
  const finalRecord = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(finalRecord?.status, "finished")
  assert.equal(finalRecord?.chains[0].build.status, "built")
  assert.equal(finalRecord?.chains[0].series.status, "finished")
  assert.equal(finalRecord?.chains[1].build.status, "built")
  assert.equal(finalRecord?.chains[1].series.status, "finished")

  const prompts = (await f.prompts()).filter((call) =>
    call.prompt.startsWith(
      "Run the implement phase, one unattended seed-build worker",
    ),
  )
  assert.equal(prompts.length, 3)
  assert.equal(prompts.filter((call) => call.assistant === "gemini").length, 1)
  const claudeResumed = prompts.filter((call) => call.assistant === "claude")[1]
  assert.ok(claudeResumed.args.includes("--resume"))
  assert.ok(claudeResumed.args.includes("claude-build-2"))
  assert.match(claudeResumed.prompt, /in this resumed session\./)
  assert.doesNotMatch(claudeResumed.prompt, /User reply:/)
})

test("file-audit build runs a commit series that fixes a B finding with fileAudit.seedTry lists and the chain coder, keeping files in the try folder", async (t) => {
  const { f, startCommit, runBuild } = await seedTryCliFixture(t)
  const singleCoderSettings: RoundSettings = {
    ...testSettings,
    coders: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
    implementationAudit: {
      ...testSettings.implementationAudit,
      auditors: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
    },
    fileAudit: {
      ...testSettings.fileAudit,
      auditors: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      merger: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const geminiBuildDone = await phaseStream(
    "gemini",
    finishedPhase,
    "gemini-build-1",
  )
  const geminiFixDone = await phaseStream(
    "gemini",
    { status: "finished", reason: null, settling: null, closingNote: "Fixed." },
    "gemini-fix-1",
  )
  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix the bug.",
    "- Burden: unchanged.",
  ].join("\n")

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): build fix for create-result",
              },
            ],
            stream: geminiBuildDone,
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "audit-1"),
          },
        },
        results: {
          claude: [auditFixture([bFinding]), auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "vet-1"),
          },
        },
        result: vetFixture("accept"),
      },
      fix: {
        assistants: {
          gemini: {
            commits: [
              {
                subject:
                  "abh growth-none b1 fix(pkg-application): fix audit finding in copy",
                body: fixBody,
              },
            ],
            stream: geminiFixDone,
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1], { 1: ["r1-f1"] }),
              "report-session-3",
            ),
          },
        },
      },
    },
  })

  // Advance clock past git commit timestamps so round 2 starts after round 1's fix commit.
  let offsetMs = 10_000
  const exit = await runBuild([seedName], {
    settings: singleCoderSettings,
    now: () => {
      offsetMs += 5_000
      return Date.now() + offsetMs
    },
  })

  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))

  const record = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.ok(record)
  assert.equal(record.status, "finished")
  assert.equal(record.chains.length, 1)
  const [chain] = record.chains
  assert.equal(chain.build.status, "built")
  assert.ok(chain.build.commit)
  const label = `commit-${chain.build.commit.slice(0, 6)}`
  assert.equal(chain.series.status, "finished")
  assert.equal(chain.series.ending, "complete")
  assert.equal(chain.series.label, label)
  assert.equal(chain.series.rounds, 2)
  assert.equal(chain.series.commits.length, 1)
  assert.deepEqual(chain.series.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
    { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
  ])
  assert.equal(chain.report?.seriousFindings.length, 1)
  assert.equal(chain.report?.seriousFindings[0]?.id, "r1-f1")
  assert.equal(chain.report?.seriousFindings[0]?.origin, "left-open")
  const [fixSha] = chain.series.commits

  // Verify audit and vet used fileAudit.seedTry (claude), fix used the chain's coder (gemini), all inside the copy.
  const allPrompts = await f.prompts()
  const audits = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  const vets = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the vet phase "),
  )
  const fixes = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the fix phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["claude", "claude"],
  )
  assert.deepEqual(
    vets.map((call) => call.assistant),
    ["claude"],
  )
  assert.deepEqual(
    fixes.map((call) => call.assistant),
    ["gemini"],
  )
  assert.equal(fixes[0].series, label)

  // Round 2 audited [buildCommit, fixSha] with originalCommits: [buildCommit].
  const round2Args = /^Phase arguments \(JSON array\): (.+)$/m.exec(
    audits[1].prompt,
  )
  assert.ok(round2Args)
  const [, round2Group] = JSON.parse(round2Args[1]) as [
    string,
    { commits: string[]; originalCommits: string[] },
  ]
  assert.deepEqual(round2Group.commits, [chain.build.commit, fixSha])
  assert.deepEqual(round2Group.originalCommits, [chain.build.commit])

  // Round files and round data live in tryFolder, never active/ or commits/.
  const tryDir = seedTryFolder(f.evidenceRoot, seedName)
  const rounds = await readSeriesRoundData({ roundRoot: tryDir }, label)
  assert.equal(rounds.length, 2)
  assert.deepEqual(await readdir(f.roundRoot), [])
  await assert.rejects(stat(join(f.evidenceRoot, "commits")), {
    code: "ENOENT",
  })

  // Main checkout untouched, copy holds build + fix + clean, replay ignores try data.
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })).stdout,
    startCommit,
  )
  const copyPath = seedTryCopyPath(f.repoRoot, chain.copy)
  const copySubjects = (
    await execa(
      "git",
      ["log", "--reverse", "--format=%s", `${startCommit}..HEAD`],
      { cwd: copyPath },
    )
  ).stdout.split("\n")
  assert.equal(copySubjects.length, 3)
  assert.match(copySubjects[1], new RegExp(`^${label}/commit-audit `))
  assert.match(copySubjects[2], new RegExp(`^${label}/commit-audit .* clean:`))
  const mainContext = await executionContext(f.repoRoot)
  assert.deepEqual(await replayRows(mainContext), [])
})

test("file-audit build continues a stopped chain on rerun without rebuilding or re-auditing its kept round", async (t) => {
  const { f, installed, runBuild } = await seedTryCliFixture(t)
  const singleCoderSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const geminiBuildDone = await phaseStream(
    "gemini",
    finishedPhase,
    "gemini-build-1",
  )
  const geminiFixFailed = await phaseStream(
    "gemini",
    {
      status: "failed",
      reason: "Transient fix disconnect.",
      settling: null,
      closingNote: "Lost stream.",
    },
    "gemini-fix-1",
  )
  const geminiFixRecovered = await phaseStream(
    "gemini",
    { status: "finished", reason: null, settling: null, closingNote: "Fixed." },
    "gemini-fix-2",
  )
  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix the bug.",
    "- Burden: unchanged.",
  ].join("\n")

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): build fix for create-result",
              },
            ],
            stream: geminiBuildDone,
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "audit-1"),
          },
        },
        results: {
          claude: [auditFixture([bFinding]), auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "vet-1"),
          },
        },
        result: vetFixture("accept"),
      },
      fix: {
        assistants: {
          gemini: {
            turns: [
              { stream: geminiFixFailed },
              {
                commits: [
                  {
                    subject:
                      "abh growth-none b1 fix(pkg-application): fix audit finding on retry",
                    body: fixBody,
                  },
                ],
                stream: geminiFixRecovered,
              },
            ],
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            turns: [
              {
                stream: await phaseStream(
                  "claude",
                  {
                    status: "failed",
                    reason: "Report session interrupted.",
                    result: null,
                  },
                  "report-fail-4",
                ),
              },
              {
                stream: await phaseStream(
                  "claude",
                  tryReportFixture([1], { 1: ["r1-f1"] }),
                  "report-ok-4",
                ),
              },
            ],
          },
        },
      },
    },
  })

  let offsetMs = 10_000
  const advancingNow = () => {
    offsetMs += 5_000
    return Date.now() + offsetMs
  }

  // Run 1: build succeeds, round 1 audit & vet succeed, fix fails.
  assert.equal(
    await runBuild([seedName], {
      settings: singleCoderSettings,
      now: advancingNow,
    }),
    1,
  )
  const stopped = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(stopped?.status, "stopped")
  assert.equal(stopped?.chains[0].build.status, "built")
  assert.equal(stopped?.chains[0].series.status, "failed")
  assert.match(
    stopped?.chains[0].series.reason ?? "",
    /Transient fix disconnect/,
  )
  assert.ok(
    f.visible
      .join("\n")
      .includes(`Rerun: pnpm audit-round file-audit build ${seedName}`),
  )
  assert.equal(installed.length, 1)

  // Run 2: skips build, continues round 1, finishes clean round 2, then report session fails once.
  assert.equal(
    await runBuild([seedName], {
      settings: singleCoderSettings,
      now: advancingNow,
    }),
    1,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(installed.length, 1)
  const reportStopped = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(reportStopped?.status, "stopped")
  assert.equal(reportStopped?.chains[0].series.status, "finished")
  assert.equal(reportStopped?.report, null)
  assert.ok(
    f.visible.join("\n").includes("Report failed: Report session interrupted."),
  )

  // Run 3: retries ONLY the report session without rerunning builds or rounds.
  assert.equal(
    await runBuild([seedName], {
      settings: singleCoderSettings,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(installed.length, 1)

  const finished = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(finished?.status, "finished")
  assert.ok(finished?.report)
  assert.equal(
    finished?.chains[0].build.commit,
    stopped?.chains[0].build.commit,
  )
  assert.equal(finished?.chains[0].series.status, "finished")
  assert.equal(finished?.chains[0].series.ending, "complete")
  assert.equal(finished?.chains[0].series.rounds, 2)
  assert.equal(finished?.chains[0].series.commits.length, 1)

  const allPrompts = await f.prompts()
  const builds = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the implement phase"),
  )
  const audits = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  const vets = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the vet phase "),
  )
  const fixes = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the fix phase "),
  )
  const reports = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the try-report phase"),
  )
  assert.equal(builds.length, 1)
  assert.equal(audits.length, 2) // Round 1 in Run 1 + Round 2 in Run 2 (no duplicate Round 1 audit).
  assert.equal(vets.length, 1) // Round 1 vet reused on rerun.
  assert.equal(fixes.length, 2) // Round 1 failed fix + Round 1 continued fix.
  assert.equal(reports.length, 2) // Failed report in Run 2 + retried report in Run 3.
})

test("file-audit keep covers a kept multi-commit chain, dirty touched files, conflicting HEAD and file-audit print", async (t) => {
  const { f, startCommit, runBuild } = await seedTryCliFixture(t)
  const fixFile = "packages/application/src/create-errors.ts"
  await writeFile(
    join(f.repoRoot, fixFile),
    "export const formatError = () => 'ok'\n",
  )
  const headWithFixFile = await commitAll(
    f.repoRoot,
    "gbh growth-none c1 chore(repo): add create-errors file",
  )
  assert.notEqual(headWithFixFile, startCommit)

  const singleCoderSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const buildBody = [
    "gemini-4-neon high",
    "",
    "- [B] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Create result: return failed teams.",
    "- Burden: adds failure result.",
    "",
    `Seed: ${seedName}`,
  ].join("\n")
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: report repository name.",
    "- Burden: unchanged.",
  ].join("\n")
  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }

  const runKeep = (args: readonly string[]) =>
    runCommand(["file-audit", "keep", ...args], f.runtime, {
      ...f.options,
      settings: singleCoderSettings,
    })
  const runPrint = () =>
    runCommand(["file-audit", "print"], f.runtime, {
      ...f.options,
      settings: singleCoderSettings,
    })

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                files: {
                  [seedSource]:
                    "export const create = () => ({ ok: false, failedTeams: ['t1'] })\n",
                },
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): fix create result in gemini build",
                body: buildBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              finishedPhase,
              "gemini-keep-build",
            ),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "audit-keep"),
          },
        },
        results: {
          claude: [auditFixture([bFinding]), auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              vetFixture("accept"),
              "vet-keep",
            ),
          },
        },
        result: vetFixture("accept"),
      },
      fix: {
        assistants: {
          gemini: {
            commits: [
              {
                files: {
                  [fixFile]:
                    'export const formatError = (repo: string) => "failed:" + repo\n',
                },
                subject:
                  "abh growth-none b1 fix(pkg-application): include refused repository name",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fixed.",
              },
              "gemini-keep-fix",
            ),
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1], { 1: ["r1-f1"] }),
              "report-keep",
            ),
          },
        },
      },
    },
  })

  let offsetMs = 10_000
  const advancingNow = () => {
    offsetMs += 5_000
    return Date.now() + offsetMs
  }
  assert.equal(
    await runBuild([seedName], {
      settings: singleCoderSettings,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )

  const builtRecord = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.ok(builtRecord)
  assert.equal(builtRecord.status, "finished")
  const [chain] = builtRecord.chains
  assert.equal(chain.series.commits.length, 1)
  const copyPath = seedTryCopyPath(f.repoRoot, chain.copy)
  assert.ok((await stat(copyPath)).isDirectory())

  // `file-audit print` before keep shows "tried with no chain kept", the try report and the per-coder table.
  assert.equal(await runPrint(), 0, f.errors.join("\n"))
  const beforeKeepPrint = f.visible.at(-1) ?? ""
  assert.ok(
    beforeKeepPrint.includes("- State: tried with no chain kept"),
    beforeKeepPrint,
  )
  assert.ok(
    beforeKeepPrint.includes("1 seed (1 open, 0 fixed)."),
    beforeKeepPrint,
  )
  assert.ok(beforeKeepPrint.includes("## Tries"), beforeKeepPrint)
  assert.ok(
    beforeKeepPrint.includes("### Seed try report: create-result"),
    beforeKeepPrint,
  )
  assert.ok(beforeKeepPrint.includes("## Per coder"), beforeKeepPrint)

  // 1) File with uncommitted changes touched by the second commit: nothing lands, local change stays, copy remains.
  const callsBeforeKeep = (await f.calls()).length
  const releasesBeforeKeep = f.releaseLookup.mock.callCount()
  await writeFile(
    join(f.repoRoot, fixFile),
    "export const formatError = () => 'local-edit'\n",
  )
  assert.equal(await runKeep([seedName, "gemini"]), 1)
  assert.match(f.errors.at(-1) ?? "", /nothing landed and local changes remain/)
  assert.match(f.errors.at(-1) ?? "", /local changes.*overwritten/i)
  assert.match(f.visible.at(-1) ?? "", /file-audit keep create-result 1/)
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })).stdout,
    headWithFixFile,
  )
  assert.equal(
    await readFile(join(f.repoRoot, fixFile), "utf8"),
    "export const formatError = () => 'local-edit'\n",
  )
  assert.equal(
    await readFile(join(f.repoRoot, seedSource), "utf8"),
    "export const create = () => true\n",
  )
  assert.ok((await stat(copyPath)).isDirectory())
  assert.equal(
    (await readSeedTryRecord(f.evidenceRoot, seedName))?.chains[0].keptCommits,
    null,
  )

  // 2) Commits that no longer apply after HEAD moved on: nothing lands, Git's message printed, copy remains.
  await writeFile(
    join(f.repoRoot, fixFile),
    "export const formatError = () => 'conflicting-main-change'\n",
  )
  const conflictingHead = await commitAll(
    f.repoRoot,
    "gbh growth-none c1 fix(pkg-application): move main HEAD with conflict",
  )
  assert.equal(await runKeep([seedName, "gemini"]), 1)
  assert.match(f.errors.at(-1) ?? "", /nothing landed and local changes remain/)
  assert.match(f.errors.at(-1) ?? "", /could not apply/i)
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })).stdout,
    conflictingHead,
  )
  assert.equal(
    await readFile(join(f.repoRoot, seedSource), "utf8"),
    "export const create = () => true\n",
  )
  assert.ok((await stat(copyPath)).isDirectory())

  // A pass leaves the copy available if the user later chooses this chain.
  assert.equal(
    await runCommand(["file-audit", "pass", seedName], f.runtime, f.options),
    0,
  )
  assert.ok((await stat(copyPath)).isDirectory())

  // 3) Reset main HEAD back to headWithFixFile and keep the chain cleanly!
  await execa("git", ["reset", "--hard", headWithFixFile], { cwd: f.repoRoot })
  assert.equal(
    await runKeep([seedName, "gemini"]),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  // keep starts no assistant and looks up no releases.
  assert.equal(f.visible.at(-1), "No pending keep decisions.")
  assert.equal((await f.calls()).length, callsBeforeKeep)
  assert.equal(f.releaseLookup.mock.callCount(), releasesBeforeKeep)

  const landedShas = (
    await execa("git", ["rev-list", "--reverse", `${headWithFixFile}..HEAD`], {
      cwd: f.repoRoot,
    })
  ).stdout.split("\n")
  assert.equal(landedShas.length, 2)

  // Both build and fix commits kept their messages and applied in order.
  const subjects = (
    await execa(
      "git",
      ["log", "--reverse", "--format=%s", `${headWithFixFile}..HEAD`],
      { cwd: f.repoRoot },
    )
  ).stdout.split("\n")
  assert.equal(
    subjects[0],
    "gbh growth-none !B1 redesign(pkg-application): fix create result in gemini build",
  )
  assert.match(subjects[1], new RegExp(`^${chain.series.label}/commit-audit `))
  const buildBodyLanded = (
    await execa("git", ["show", "-s", "--format=%b", landedShas[0]], {
      cwd: f.repoRoot,
    })
  ).stdout
  assert.ok(buildBodyLanded.includes(`Seed: ${seedName}`), buildBodyLanded)

  // Copy is removed and try.json records the landed main-checkout SHAs (committed in plan-evidence).
  await assert.rejects(stat(copyPath), { code: "ENOENT" })
  const keptRecord = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.deepEqual(keptRecord?.chains[0].keptCommits, landedShas)
  assert.ok(
    (await evidenceSubjects(f.evidenceRoot)).some((subject) =>
      subject.includes(`file-audit keep ${seedName} gemini`),
    ),
  )

  // `file-audit print` after keep shows "fixed by a kept build", updated closing counts and Chains kept = 1.
  assert.equal(await runPrint(), 0, f.errors.join("\n"))
  const afterKeepPrint = f.visible.at(-1) ?? ""
  assert.ok(
    afterKeepPrint.includes("- State: fixed by a kept build"),
    afterKeepPrint,
  )
  assert.ok(
    afterKeepPrint.includes("1 seed (0 open, 1 fixed)."),
    afterKeepPrint,
  )
  assert.ok(afterKeepPrint.includes("| built (kept) |"), afterKeepPrint)
  assert.ok(
    afterKeepPrint.includes("| gemini gemini-4-neon high | 1 | 1 | 1 | 2.0 |"),
    afterKeepPrint,
  )

  // Commits named with `file-audit fixed` win over the kept build's state.
  assert.equal(
    await runCommand(
      ["file-audit", "fixed", seedName, landedShas[0]],
      f.runtime,
      { ...f.options, settings: singleCoderSettings },
    ),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(await runPrint(), 0, f.errors.join("\n"))
  const afterFixedPrint = f.visible.at(-1) ?? ""
  assert.ok(
    afterFixedPrint.includes(
      `- State: fixed by commit ${landedShas[0].slice(0, 6)}`,
    ),
    afterFixedPrint,
  )
  assert.ok(
    !afterFixedPrint.includes("- State: fixed by a kept build"),
    afterFixedPrint,
  )
  assert.ok(
    afterFixedPrint.includes("1 seed (0 open, 1 fixed)."),
    afterFixedPrint,
  )
})

test("file-audit keep and a new file-audit build remove all sibling worktree copies of the earlier try", async (t) => {
  const { f, runBuild } = await seedTryCliFixture(t)
  const twoCoderSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        coders: testSettings.fileAudit.seedTry.coders,
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const oneCoderSettings: RoundSettings = {
    ...twoCoderSettings,
    fileAudit: {
      ...twoCoderSettings.fileAudit,
      seedTry: {
        ...twoCoderSettings.fileAudit.seedTry,
        coders: [testSettings.fileAudit.seedTry.coders[0]],
      },
    },
  }

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                files: {
                  [seedSource]: "export const create = () => 'gemini'\n",
                },
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): gemini build",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "g-two-1"),
          },
          claude: {
            commits: [
              {
                roundStamp: false,
                files: {
                  [seedSource]: "export const create = () => 'claude'\n",
                },
                subject:
                  "abh growth-none !B1 redesign(pkg-application): claude build",
              },
            ],
            stream: await phaseStream("claude", finishedPhase, "c-two-2"),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "a-two"),
          },
        },
        result: auditFixture([]),
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1, 2]),
              "r-two",
            ),
          },
        },
      },
    },
  })

  // First try creates two sibling worktree copies.
  assert.equal(
    await runBuild([seedName], { settings: twoCoderSettings }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const firstTry = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.ok(firstTry)
  assert.equal(firstTry.chains.length, 2)
  const copy1 = seedTryCopyPath(f.repoRoot, firstTry.chains[0].copy)
  const copy2 = seedTryCopyPath(f.repoRoot, firstTry.chains[1].copy)
  assert.ok((await stat(copy1)).isDirectory())
  assert.ok((await stat(copy2)).isDirectory())

  // A seed marked fixed can still be tried: the mark stays out of the try's seed snapshot.
  assert.equal(
    await runCommand(["file-audit", "fixed", seedName, "HEAD"], f.runtime, {
      ...f.options,
      settings: twoCoderSettings,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )

  // Starting a new try with 1 coder removes BOTH old copies (including copy2 which has no new slot).
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                files: {
                  [seedSource]: "export const create = () => 'gemini-v2'\n",
                },
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): gemini second try",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "g-one-1"),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "a-one"),
          },
        },
        result: auditFixture([]),
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream("claude", tryReportFixture([1]), "r-one"),
          },
        },
      },
    },
  })
  assert.equal(
    await runBuild([seedName], { settings: oneCoderSettings }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  await assert.rejects(stat(copy2), { code: "ENOENT" })
  assert.ok((await stat(copy1)).isDirectory())

  // Keeping chain 1 removes its remaining copy too.
  assert.equal(
    await runCommand(["file-audit", "keep", seedName, "1"], f.runtime, {
      ...f.options,
      settings: oneCoderSettings,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  await assert.rejects(stat(copy1), { code: "ENOENT" })
  assert.equal(
    await readFile(join(f.repoRoot, seedSource), "utf8"),
    "export const create = () => 'gemini-v2'\n",
  )
})

test("file-audit build records an interrupted build with exit code 0 and continues it on rerun", async (t) => {
  const { f, installed, runBuild } = await seedTryCliFixture(t)
  const singleCoderSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const interruptedInit = `${JSON.stringify({
    event: "init",
    conversation_id: "gemini-interrupted-1",
    init: { model: "gemini-4-neon-high" },
  })}\n`
  const geminiResumed = await phaseStream(
    "gemini",
    finishedPhase,
    "gemini-interrupted-1",
  )

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            turns: [
              { stream: interruptedInit, wait: true },
              {
                commits: [
                  {
                    roundStamp: false,
                    subject:
                      "gbh growth-none !B1 redesign(pkg-application): fix create result after interrupt",
                  },
                ],
                stream: geminiResumed,
              },
            ],
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "audit-int"),
          },
        },
        result: auditFixture([]),
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1]),
              "report-int",
            ),
          },
        },
      },
    },
  })

  const audit = (await readFileAuditRecords(f.evidenceRoot))[seedSource]
  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    ...audit,
    seeds: [...audit.seeds, { ...audit.seeds[0], name: "later" }],
  })
  const controller = new AbortController()
  const interruptedExit = await runCommand(
    ["file-audit", "build", "next", "2"],
    { ...f.runtime, signal: controller.signal },
    {
      ...f.options,
      terminal: {
        ...f.options.terminal,
        write: (text) => {
          f.options.terminal.write(text)
          if (
            text.includes("gemini-interrupted-1") &&
            !controller.signal.aborted
          )
            controller.abort(new Error("Interrupted"))
        },
      },
      settings: singleCoderSettings,
      seedTry: {
        installCopy: async (copyPath) => {
          installed.push(copyPath)
        },
      },
    },
  )

  assert.equal(interruptedExit, 0, [...f.errors, ...f.visible].join("\n"))
  assert.equal(await readSeedTryRecord(f.evidenceRoot, "later"), null)
  const stoppedRecord = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(stoppedRecord?.status, "stopped")
  assert.equal(stoppedRecord?.chains[0].build.status, "interrupted")
  assert.equal(stoppedRecord?.chains[0].build.reason, null)
  assert.equal(stoppedRecord?.chains[0].build.sessionId, "gemini-interrupted-1")
  const interruptedOutput = f.visible.join("\n")
  assert.ok(
    interruptedOutput.includes("1. interrupted: gemini gemini-4-neon high"),
    interruptedOutput,
  )
  assert.ok(
    interruptedOutput.includes("Session: gemini-interrupted-1"),
    interruptedOutput,
  )
  assert.ok(
    interruptedOutput.includes(
      `Rerun: pnpm audit-round file-audit build ${seedName}`,
    ),
    interruptedOutput,
  )
  assert.doesNotMatch(interruptedOutput, /1\. failed:/)

  // `file-audit print` shows the interrupted build state rather than failed.
  assert.equal(
    await runCommand(["file-audit", "print"], f.runtime, {
      ...f.options,
      settings: singleCoderSettings,
    }),
    0,
  )
  assert.ok(
    (f.visible.at(-1) ?? "").includes("| interrupted |"),
    f.visible.at(-1) ?? "",
  )

  // Rerun resumes the interrupted build session and finishes the try.
  assert.equal(
    await runBuild([seedName], { settings: singleCoderSettings }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(installed.length, 1)
  const finalRecord = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(finalRecord?.status, "finished")
  assert.equal(finalRecord?.chains[0].build.status, "built")
  assert.equal(finalRecord?.chains[0].series.status, "finished")
  const buildPrompts = (await f.prompts()).filter((call) =>
    call.prompt.startsWith(
      "Run the implement phase, one unattended seed-build worker",
    ),
  )
  assert.equal(buildPrompts.length, 2)
  assert.ok(buildPrompts[1].args.includes("--conversation"))
  assert.ok(buildPrompts[1].args.includes("gemini-interrupted-1"))
})

test("file-audit build runs parallel auditors per chain, borrows implementationAudit.merger and converges into try-report", async (t) => {
  const { f, startCommit, runBuild } = await seedTryCliFixture(t)
  const parallelSettings: RoundSettings = {
    ...testSettings,
    implementationAudit: {
      ...testSettings.implementationAudit,
      // Distinct from fileAudit.merger (claude) to prove chain merges borrow implementationAudit.merger.
      merger: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    fileAudit: {
      ...testSettings.fileAudit,
      merger: { assistant: "claude", model: "opus", effort: "high" },
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
          { assistant: "claude", model: "opus", effort: "high" },
        ],
        auditors: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix merged fault.",
    "- Burden: unchanged.",
  ].join("\n")

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): build fix in gemini copy",
              },
            ],
            stream: await phaseStream(
              "gemini",
              finishedPhase,
              "gemini-build-1",
            ),
          },
          claude: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "abh growth-none !B1 redesign(pkg-application): build fix in claude copy",
              },
            ],
            stream: await phaseStream(
              "claude",
              finishedPhase,
              "claude-build-2",
            ),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "audit-c"),
          },
          gemini: {
            stream: await phaseStream("gemini", auditFixture([]), "audit-g"),
          },
        },
        perCwdResults: true,
        results: {
          // Each chain finds a shared B fault on both auditors in Round 1, then clean on Round 2's parallel re-read.
          claude: [auditFixture([bFinding]), auditFixture([])],
          gemini: [
            auditFixture([{ ...bFinding, title: "Duplicate fixture finding" }]),
            auditFixture([]),
          ],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "vet-c"),
          },
        },
        result: vetFixture("accept"),
      },
      merge: {
        usage: {
          path: join(f.root, "rollout-merge-codex.jsonl"),
          text: await recorded("codex-rollout.jsonl"),
        },
        assistants: {
          codex: {
            stream: await phaseStream(
              "codex",
              {
                status: "finished",
                reason: null,
                report: {
                  entries: [
                    {
                      sources: [
                        { auditor: 1, finding: 1 },
                        { auditor: 2, finding: 1 },
                      ],
                      chosen: { auditor: 1, finding: 1 },
                      tier: "B",
                      reason: "Both point to the same create-handler defect.",
                    },
                  ],
                },
              },
              "merge-codex",
            ),
          },
        },
      },
      fix: {
        assistants: {
          gemini: {
            commits: [
              {
                subject:
                  "obh growth-none b1 fix(pkg-application): fix merged fault in gemini copy",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fixed merged finding.",
              },
              "fix-gemini",
            ),
          },
          claude: {
            commits: [
              {
                subject:
                  "obh growth-none b1 fix(pkg-application): fix merged fault in claude copy",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fixed merged finding.",
              },
              "fix-claude",
            ),
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1, 2], { 1: ["r1-f1"], 2: ["r1-f1"] }),
              "report-parallel",
            ),
          },
        },
      },
    },
  })

  let offsetMs = 10_000
  const exit = await runBuild([seedName], {
    settings: parallelSettings,
    now: () => {
      offsetMs += 5_000
      return Date.now() + offsetMs
    },
  })
  assert.equal(exit, 0, [...f.errors, ...f.visible].join("\n"))

  const record = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.ok(record)
  assert.equal(record.status, "finished")
  assert.equal(record.chains.length, 2)
  assert.equal(record.chains[0].series.status, "finished")
  assert.equal(record.chains[1].series.status, "finished")
  assert.ok(record.report)

  const allPrompts = await f.prompts()
  const mergePrompts = allPrompts.filter((call) =>
    call.prompt.startsWith("Run the merge phase "),
  )
  assert.ok(mergePrompts.length >= 1)
  assert.ok(
    mergePrompts.every((call) => call.assistant === "codex"),
    "seed-try chain merges must borrow implementationAudit.merger (codex)",
  )
  assert.ok(
    mergePrompts.every((call) => call.prompt.includes("round-merge.md")),
    "seed-try chain merges must use standard round-merge.md",
  )

  // Verify the chain that merged recorded both lane entries and its merge entry in tryFolder.
  const tryDir = seedTryFolder(f.evidenceRoot, seedName)
  const chainRounds = await Promise.all(
    record.chains.map((chain) =>
      readSeriesRoundData({ roundRoot: tryDir }, chain.series.label as string),
    ),
  )
  const mergedChainRounds = chainRounds.find((rounds) =>
    rounds.some((round) => round.merge.kind === "finished"),
  )
  assert.ok(
    mergedChainRounds,
    "expected a chain with a stored merged multi-lane round",
  )
  const mergedRound = mergedChainRounds.find(
    (round) => round.merge.kind === "finished",
  )
  assert.equal(mergedRound?.lanes.length, 2)
  assert.equal(
    mergedRound?.merge.kind === "finished"
      ? mergedRound.merge.entry.merger.assistant
      : null,
    "codex",
  )
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })).stdout,
    startCommit,
  )
})

test("file-audit build resumes a parallel chain after a failed fix, honours self-vet exclusions and ignores newly added auditors on the saved round", async (t) => {
  const { f, installed, runBuild } = await seedTryCliFixture(t)
  const initialSettings: RoundSettings = {
    ...testSettings,
    implementationSelfVetExclusions: ["claude", "gemini"],
    implementationAudit: {
      ...testSettings.implementationAudit,
      // Distinct from fileAudit.merger (claude) to prove chain merges borrow implementationAudit.merger.
      merger: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    fileAudit: {
      ...testSettings.fileAudit,
      merger: { assistant: "claude", model: "opus", effort: "high" },
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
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
  const grownSettings: RoundSettings = {
    ...initialSettings,
    fileAudit: {
      ...initialSettings.fileAudit,
      seedTry: {
        ...initialSettings.fileAudit.seedTry,
        auditors: [
          ...initialSettings.fileAudit.seedTry.auditors,
          { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
        ],
      },
    },
  }
  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix merged fault on retry.",
    "- Burden: unchanged.",
  ].join("\n")

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): build fix in gemini copy",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "gemini-build"),
          },
        },
      },
      audit: {
        usage: {
          path: join(f.root, "rollout-audit-o.jsonl"),
          text: await recorded("codex-rollout.jsonl"),
        },
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "audit-c"),
          },
          gemini: {
            stream: await phaseStream("gemini", auditFixture([]), "audit-g"),
          },
          codex: {
            stream: await phaseStream("codex", auditFixture([]), "audit-o"),
          },
        },
        results: {
          claude: [auditFixture([bFinding]), auditFixture([])],
          gemini: [
            auditFixture([{ ...bFinding, title: "Duplicate fixture finding" }]),
            auditFixture([]),
          ],
          codex: [auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "vet-c"),
          },
          gemini: {
            stream: await phaseStream("gemini", vetFixture("accept"), "vet-g"),
          },
        },
        result: vetFixture("accept"),
      },
      merge: {
        usage: {
          path: join(f.root, "rollout-merge-codex.jsonl"),
          text: await recorded("codex-rollout.jsonl"),
        },
        assistants: {
          codex: {
            stream: await phaseStream(
              "codex",
              {
                status: "finished",
                reason: null,
                report: {
                  entries: [
                    {
                      sources: [
                        { auditor: 1, finding: 1 },
                        { auditor: 2, finding: 1 },
                      ],
                      chosen: { auditor: 1, finding: 1 },
                      tier: "B",
                      reason: "Both point to the same create-handler defect.",
                    },
                  ],
                },
              },
              "merge-codex",
            ),
          },
        },
      },
      fix: {
        assistants: {
          gemini: {
            turns: [
              {
                stream: await phaseStream(
                  "gemini",
                  {
                    status: "failed",
                    reason: "Transient fix failure after merge.",
                    settling: null,
                    closingNote: "Lost stream.",
                  },
                  "fix-fail-1",
                ),
              },
              {
                commits: [
                  {
                    subject:
                      "obh growth-none b1 fix(pkg-application): fix merged fault on retry",
                    body: fixBody,
                  },
                ],
                stream: await phaseStream(
                  "gemini",
                  {
                    status: "finished",
                    reason: null,
                    settling: null,
                    closingNote: "Fixed merged finding.",
                  },
                  "fix-ok-2",
                ),
              },
            ],
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1], { 1: ["r1-f1"] }),
              "report-resume",
            ),
          },
        },
      },
    },
  })

  let offsetMs = 10_000
  const advancingNow = () => {
    offsetMs += 5_000
    return Date.now() + offsetMs
  }

  // Run 1 stops when fix fails after both audits, both self-vet-excluded vets and the codex merge succeeded.
  assert.equal(
    await runBuild([seedName], {
      settings: initialSettings,
      now: advancingNow,
    }),
    1,
  )
  const stopped = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(stopped?.status, "stopped")
  assert.equal(stopped?.chains[0].series.status, "failed")
  assert.match(
    stopped?.chains[0].series.reason ?? "",
    /Transient fix failure after merge/,
  )
  assert.equal(installed.length, 1)

  // Run 2 grows fileAudit.seedTry.auditors: the resumed round keeps its saved two lanes and reuses kept audit, vet and merge reports.
  assert.equal(
    await runBuild([seedName], {
      settings: grownSettings,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(installed.length, 1)
  const finished = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(finished?.status, "finished")
  assert.equal(finished?.chains[0].series.status, "finished")
  assert.equal(finished?.chains[0].series.rounds, 2)
  assert.deepEqual(finished?.chains[0].series.findingsByRound, [
    { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
    { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
  ])

  const prompts = await f.prompts()
  const auditPrompts = prompts.filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  const round1Audits = auditPrompts.filter((call) =>
    call.prompt.includes("-01-2-audit-"),
  )
  assert.deepEqual(round1Audits.map((call) => call.assistant).toSorted(), [
    "claude",
    "gemini",
  ])
  const vetPrompts = prompts.filter((call) =>
    call.prompt.startsWith("Run the vet phase "),
  )
  assert.deepEqual(vetPrompts.map((call) => call.assistant).toSorted(), [
    "claude",
    "gemini",
  ])
  const mergePrompts = prompts.filter((call) =>
    call.prompt.startsWith("Run the merge phase "),
  )
  assert.equal(mergePrompts.length, 1)
  assert.equal(mergePrompts[0].assistant, "codex")
  const fixPrompts = prompts.filter((call) =>
    call.prompt.startsWith("Run the fix phase "),
  )
  assert.equal(fixPrompts.length, 2)

  const tryDir = seedTryFolder(f.evidenceRoot, seedName)
  const storedRounds = await readSeriesRoundData(
    { roundRoot: tryDir },
    finished?.chains[0].series.label as string,
  )
  assert.equal(storedRounds.length, 2)
  assert.equal(storedRounds[0].lanes.length, 2)
  assert.equal(storedRounds[0].merge.kind, "finished")
  assert.equal(storedRounds[0].merge.entry.merger.assistant, "codex")
  assert.equal(storedRounds[1].lanes.length, 3)
  assert.equal(storedRounds[1].answer?.judge.answer, "stop")
})

test("file-audit build resumes a parallel round after every audit finished using the saved startingHead", async (t) => {
  const { f, runBuild } = await seedTryCliFixture(t)
  const parallelSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        auditors: [
          { assistant: "claude", model: "opus", effort: "high" },
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                roundStamp: false,
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): build fix in gemini copy",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "gemini-build"),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              auditFixture([bFinding]),
              "audit-c-1",
            ),
          },
          gemini: {
            stream: await phaseStream("gemini", auditFixture([]), "audit-g-1"),
          },
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "vet-c"),
          },
        },
        result: vetFixture("accept"),
      },
      fix: {
        assistants: {
          gemini: {
            turns: [
              {
                stream: await phaseStream(
                  "gemini",
                  {
                    status: "failed",
                    reason: "Transient fix failure after both audits.",
                    settling: null,
                    closingNote: "Lost stream.",
                  },
                  "fix-fail-1",
                ),
              },
              {
                stream: await phaseStream(
                  "gemini",
                  {
                    status: "finished",
                    reason: null,
                    settling: null,
                    closingNote: "Nothing to land.",
                  },
                  "fix-ok-2",
                ),
              },
            ],
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1]),
              "report-head",
            ),
          },
        },
      },
    },
  })

  let offsetMs = 10_000
  const advancingNow = () => {
    offsetMs += 5_000
    return Date.now() + offsetMs
  }

  // Run 1 finishes both audits and vet, then stops when fix fails.
  assert.equal(
    await runBuild([seedName], {
      settings: parallelSettings,
      now: advancingNow,
    }),
    1,
  )
  const stopped = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(stopped?.status, "stopped")
  assert.equal(stopped?.chains[0].series.status, "failed")
  const buildCommit = stopped?.chains[0].build.commit
  assert.ok(buildCommit)

  // Advance the worktree copy's HEAD before retrying the stopped parallel round.
  const copyDir = seedTryCopyPath(f.repoRoot, stopped.chains[0].copy)
  await writeFile(join(copyDir, "extra-note.txt"), "extra commit\n")
  const newerHead = await commitAll(
    copyDir,
    "gbh growth-none d1 chore(repo): advance copy head before retry",
  )
  assert.notEqual(newerHead, buildCommit)

  // Run 2 continues round 1 without re-running either audit and keeps the saved startingHead.
  assert.equal(
    await runBuild([seedName], {
      settings: parallelSettings,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const finished = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(finished?.status, "finished")

  const prompts = await f.prompts()
  const auditPrompts = prompts.filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(
    auditPrompts.filter((call) => call.assistant === "claude").length,
    1,
  )
  assert.equal(
    auditPrompts.filter((call) => call.assistant === "gemini").length,
    1,
  )
  const fixPrompts = prompts.filter((call) =>
    call.prompt.startsWith("Run the fix phase "),
  )
  assert.equal(fixPrompts.length, 2)

  const tryDir = seedTryFolder(f.evidenceRoot, seedName)
  const storedRounds = await readSeriesRoundData(
    { roundRoot: tryDir },
    finished?.chains[0].series.label as string,
  )
  assert.equal(storedRounds.length, 1)
  assert.equal(storedRounds[0]?.lanes.length, 2)
  for (const lane of storedRounds[0]?.lanes ?? []) {
    assert.equal(lane.groups[0]?.startingHead, buildCommit.slice(0, 6))
    assert.notEqual(lane.groups[0]?.startingHead, newerHead.slice(0, 6))
    assert.equal(lane.originalGroups[0]?.startingHead, buildCommit.slice(0, 6))
    assert.deepEqual(lane.groups[0]?.commits, [buildCommit])
  }
})
