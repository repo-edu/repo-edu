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
import { writeFileAuditRecord } from "../file-audit-records.js"
import {
  readSeedTryRecord,
  seedTryBuildOutputBase,
  seedTryCopyPath,
  seedTryFolder,
} from "../seed-try-records.js"
import { runCommand, testSettings } from "./configured-runner.js"
import {
  evidenceSubjects,
  finishedPhase,
  phaseStream,
  reply,
} from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

const seedSource = "packages/application/src/create-handler.ts"
const seedName = "create-result"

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
  assert.ok(record.chains[0].build.commit)
  assert.ok(record.chains[1].build.commit)

  // Prompts ran inside each coder's sibling worktree copy with the seed-build workflow.
  const prompts = (await f.prompts()).filter((call) =>
    call.prompt.startsWith(
      "Run the implement phase, one unattended seed-build worker",
    ),
  )
  assert.equal(prompts.length, 3)
  const geminiPrompt = prompts.find((call) => call.assistant === "gemini")
  assert.ok(geminiPrompt)
  const copy1 = await realpath(
    seedTryCopyPath(f.repoRoot, record.chains[0].copy),
  )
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
  const tryDir = seedTryFolder(f.evidenceRoot, seedName)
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
    },
  })

  assert.equal(await runBuild([seedName]), 1)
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
  assert.equal(stoppedRecord?.chains[1].build.status, "failed")
  assert.equal(stoppedRecord?.chains[1].build.sessionId, "claude-build-2")
  assert.equal(installed.length, 2)

  // Rerun resumes only Claude on claude-build-2 without reinstalling copies.
  assert.equal(
    await runBuild([seedName]),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(installed.length, 2)
  const finalRecord = await readSeedTryRecord(f.evidenceRoot, seedName)
  assert.equal(finalRecord?.status, "finished")
  assert.equal(finalRecord?.chains[0].build.status, "built")
  assert.equal(finalRecord?.chains[1].build.status, "built")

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
