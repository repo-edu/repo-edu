import assert from "node:assert/strict"
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { fileURLToPath } from "node:url"
import { execa } from "execa"
import { executionContext } from "../context.js"
import {
  readFileAuditRecords,
  writeFileAuditRecord,
} from "../file-audit-records.js"
import { runChainGlance } from "../glance.js"
import { replayRows } from "../replay.js"
import type { CommitRoundData } from "../round-data.js"
import { readSeriesRoundData, writeRoundEntries } from "../round-data-files.js"
import {
  readSeedTryRecord,
  type SeedTryChain,
  seedTryBuildOutputBase,
  seedTryCopyName,
  seedTryCopyPath,
  seedTryFolder,
  seedTryReportLogPath,
  seedTryReportPath,
  writeSeedTryRecord,
} from "../seed-try-records.js"
import { chainAssistantMilliseconds } from "../seed-try-report.js"
import type { RoundSettings } from "../settings.js"
import { type ViewerEvent, viewerEventSchema } from "../viewer-protocol.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { fixtureBuildCopy, fixtureTries } from "./git-fixture.js"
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
  mergeFixture,
  roundFixture,
  vetFixture,
} from "./round-fixture.js"

const seedSource = "packages/application/src/create-handler.ts"
const seedName = "create-result"

async function git(cwd: string, ...args: string[]) {
  return (await execa("git", args, { cwd })).stdout
}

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
  const triesRoot = await fixtureTries(f.repoRoot)
  // Track `.agents/` and `pnpm-workspace.yaml` in Git so worktrees pass `executionContext`.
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

  const firstFolder = join(
    f.evidenceRoot,
    "file-audits",
    "tries",
    seedName,
    "try-1",
  )
  return { f, triesRoot, startCommit, installed, runBuild, firstFolder }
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

test("a missing repo-edu-tries stops build before startup without creating a checkout", async (t) => {
  const { f, triesRoot, firstFolder, runBuild } = await seedTryCliFixture(t)
  await rm(triesRoot, { recursive: true })
  assert.equal(await runBuild([seedName]), 1)
  assert.match(f.errors.at(-1) ?? "", /repo-edu-tries/)
  assert.doesNotMatch(f.errors.at(-1) ?? "", /Could not archive|Rerun:/)
  assert.equal(f.releaseLookup.mock.callCount(), 0)
  await assert.rejects(stat(triesRoot), { code: "ENOENT" })
  await assert.rejects(stat(firstFolder), { code: "ENOENT" })
  assert.doesNotMatch(f.visible.join("\n"), /Push main|Rerun:|stays local/)
})

test("a thrown build or failed resume gives one named retry for the saved try", async (t) => {
  const { f, triesRoot, installed, firstFolder, runBuild } =
    await seedTryCliFixture(t)
  // Opening each build log fails after the first save of try.json.
  for (const index of [1, 2]) {
    await mkdir(`${seedTryBuildOutputBase(firstFolder, index)}.log`, {
      recursive: true,
    })
  }
  const events: ViewerEvent[] = []
  assert.equal(
    await runBuild([seedName, "-v"], {
      viewer: { emit: (event) => events.push(event) },
    }),
    1,
  )
  assert.match(f.errors.at(-1) ?? "", /EISDIR.*build-01.log/)
  assert.equal((await readSeedTryRecord(firstFolder))?.status, "stopped")
  const lists = f.visible.filter((text) =>
    text.includes(`${seedName}/try-1 stays local`),
  )
  assert.equal(lists.length, 1)
  assert.match(lists[0], /Pushing main will not include/)
  assert.match(
    lists[0],
    /Rerun: pnpm audit-round file-audit build create-result -v$/,
  )
  assert.equal(
    events.filter((event) => event.type === "notice" && event.text === lists[0])
      .length,
    1,
  )
  assert.equal(f.visible.at(-1), "No pending keep decisions.")

  const failedResume = async (reason: RegExp) => {
    const before = f.visible.length
    assert.equal(await runBuild(["next", "-v", "--plain"]), 1)
    assert.match(f.errors.at(-1) ?? "", reason)
    assert.doesNotMatch(f.errors.at(-1) ?? "", /Could not archive|Rerun:/)
    assert.equal((await readSeedTryRecord(firstFolder))?.status, "stopped")
    const output = f.visible.slice(before).join("\n")
    assert.match(
      output,
      /create-result\/try-1 stays local.*\nRerun: pnpm audit-round file-audit build create-result -v --plain/,
    )
    assert.equal(output.match(/Rerun:/g)?.length, 1)
  }
  // Fail inside the try, then before the batch can start its first seed.
  await rm(join(installed[0], "pnpm-workspace.yaml"))
  await failedResume(/pnpm-workspace.yaml/)
  await rename(triesRoot, join(f.root, "unavailable"))
  await failedResume(/repo-edu-tries/)
})

test("a failed installation frees its try number without touching the archive", async (t) => {
  const { f, triesRoot, firstFolder, runBuild } = await seedTryCliFixture(t)
  await writeFile(join(triesRoot, "README.md"), "A different try\n")
  const head = await commitAll(triesRoot, `${seedName}/try-10: archive builds`)
  assert.equal(
    await runBuild([seedName], {
      seedTry: {
        installCopy: async () => {
          throw new Error("Installation failed")
        },
      },
    }),
    1,
  )
  assert.match(f.errors.at(-1) ?? "", /Installation failed/)
  assert.equal(await readSeedTryRecord(firstFolder), null)
  assert.doesNotMatch(f.visible.join("\n"), /Rerun:|stays local/)
  assert.equal(await git(triesRoot, "rev-parse", "main"), head)
  assert.equal(
    await git(triesRoot, "branch", "--format=%(refname:short)"),
    "main",
  )
  await assert.rejects(
    stat(seedTryCopyPath(f.repoRoot, seedTryCopyName(seedName, 1))),
    { code: "ENOENT" },
  )
})

async function stoppedTry(t: TestContext) {
  const fixture = await seedTryCliFixture(t)
  const { f, runBuild, firstFolder } = fixture
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                files: { [seedSource]: "export const create = () => 'kept'\n" },
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): fix create result",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "built"),
          },
          claude: {
            stream: await phaseStream(
              "claude",
              {
                status: "failed",
                reason: "Build stopped.",
                closingNote: "Stopped.",
              },
              "stopped",
            ),
          },
        },
      },
    },
  })
  assert.equal(await runBuild([seedName]), 1)
  const record = await readSeedTryRecord(firstFolder)
  assert.equal(record?.status, "stopped")
  assert.equal(record.chains[0].build.status, "built")
  assert.equal(record.chains[1].build.commit, null)
  const keep = () =>
    runCommand(["file-audit", "keep", seedName, "1"], f.runtime, f.options)
  return { ...fixture, keep, record }
}

test("an early keep requires the clean audit in the archive and picks only the build", async (t) => {
  const { f, triesRoot, startCommit, installed, keep, record } =
    await stoppedTry(t)
  const branch = `${seedName}/try-1/build-1`
  const [copy] = installed
  const main = await git(triesRoot, "rev-parse", "main")
  const build = record.chains[0].build.commit
  assert.ok(build)
  const clean = await git(copy, "rev-parse", "HEAD")
  assert.match(
    await git(copy, "show", "-s", "--format=%s", clean),
    /-audit .* clean:/,
  )

  // Leave the clean record on the working folder's HEAD alone.
  await git(copy, "switch", "--detach")
  await git(triesRoot, "branch", "-f", branch, build)
  assert.equal(await keep(), 1)
  const failure = f.errors.at(-1) ?? ""
  assert.ok(failure.includes(branch), failure)
  assert.ok(failure.includes(clean), failure)
  assert.match(
    failure,
    /Rerun: pnpm audit-round file-audit keep create-result 1/,
  )
  assert.equal(await git(triesRoot, "rev-parse", "main"), main)
  const kept = await git(f.repoRoot, "rev-parse", "HEAD")
  assert.equal(await git(f.repoRoot, "rev-parse", "HEAD^"), startCommit)

  // Any descendant of both recorded commits is a valid archive parent.
  await git(copy, "switch", "-C", branch, clean)
  await writeFile(join(copy, "later"), "later work\n")
  const tip = await commitAll(copy, "Later work")
  assert.equal(await keep(), 0, f.errors.join("\n"))
  assert.equal(await git(triesRoot, "rev-parse", "main^2"), tip)
  assert.equal(await git(triesRoot, "rev-parse", "main^2^"), clean)
  assert.equal(await git(f.repoRoot, "rev-parse", "HEAD"), kept)
})

test("an early keep waits for the branch to include an unfinished build's detached commit", async (t) => {
  const { f, triesRoot, installed, keep } = await stoppedTry(t)
  const branch = `${seedName}/try-1/build-2`
  const main = await git(triesRoot, "rev-parse", "main")
  const [, copy] = installed
  await git(copy, "switch", "--detach")
  await writeFile(join(copy, "unfinished"), "original\n")
  const sibling = await commitAll(copy, "Incomplete sibling")

  assert.equal(await keep(), 1)
  const failure = f.errors.at(-1) ?? ""
  assert.ok(failure.includes(branch), failure)
  assert.ok(failure.includes(sibling), failure)
  assert.match(failure, /Chain 1 is already in Repo Edu.*stays local/)
  assert.doesNotMatch(failure, /Push main/)
  assert.equal(await git(triesRoot, "rev-parse", "main"), main)
  assert.equal(await git(copy, "rev-parse", "HEAD"), sibling)
  const kept = await git(f.repoRoot, "rev-parse", "HEAD")

  await git(copy, "switch", "-C", branch, sibling)
  assert.equal(await keep(), 0, f.errors.join("\n"))
  assert.equal(await git(triesRoot, "rev-parse", "main^3"), sibling)
  assert.equal(await git(f.repoRoot, "rev-parse", "HEAD"), kept)
})

test("an early keep retries the archive and partial removal without picking twice or deleting a moved branch", async (t) => {
  const { f, triesRoot, firstFolder, startCommit, installed, keep } =
    await stoppedTry(t)
  const root = await git(triesRoot, "rev-parse", "main")
  const [copy1, copy2] = installed
  const tip = await git(copy1, "rev-parse", "HEAD")
  // The incomplete build committed before the runner could record its ID.
  await writeFile(join(copy2, "unfinished"), "original\n")
  const sibling = await commitAll(copy2, "Incomplete sibling")
  const lock = join(triesRoot, ".git/refs/heads/main.lock")
  await writeFile(lock, "")
  assert.equal(await keep(), 1)
  const landed = await git(f.repoRoot, "rev-parse", "HEAD")
  assert.equal(await git(f.repoRoot, "rev-parse", "HEAD^"), startCommit)
  assert.deepEqual(
    (await readSeedTryRecord(firstFolder))?.chains[0].keptCommits,
    [landed],
  )
  assert.match(
    f.errors.at(-1) ?? "",
    /No report was saved.*Chain 1 is already in Repo Edu.*stays local.*\nRerun: pnpm audit-round file-audit keep create-result 1/,
  )
  assert.equal(await git(triesRoot, "rev-parse", "main"), root)
  assert.ok((await stat(copy1)).isDirectory())
  assert.ok((await stat(copy2)).isDirectory())
  await rm(lock)

  await git(triesRoot, "worktree", "lock", copy2)
  assert.equal(await keep(), 1)
  assert.match(f.errors.at(-1) ?? "", /Could not finish clean-up.*locked/s)
  const entry = await git(triesRoot, "rev-parse", "main")
  assert.equal(
    await git(triesRoot, "show", "-s", "--format=%P", entry),
    [root, tip, sibling].join(" "),
  )
  assert.equal(
    await git(triesRoot, "rev-parse", `${seedName}/try-1/build-1`),
    tip,
  )
  await git(triesRoot, "worktree", "unlock", copy2)
  await writeFile(join(copy2, "unfinished"), "later\n")
  const moved = await commitAll(copy2, "Local change after the archive")
  const branch = `${seedName}/try-1/build-2`
  assert.equal(await keep(), 1)
  assert.match(f.errors.at(-1) ?? "", /build-2 has moved since archiving/)
  assert.equal(await git(triesRoot, "rev-parse", branch), moved)
  assert.equal(
    await git(
      triesRoot,
      "for-each-ref",
      "--format=%(refname:short)",
      `refs/heads/${seedName}`,
    ),
    branch,
  )
  await git(triesRoot, "update-ref", `refs/heads/${branch}`, sibling, moved)
  assert.equal(await keep(), 0, f.errors.join("\n"))
  assert.equal(
    await git(triesRoot, "branch", "--format=%(refname:short)"),
    "main",
  )
  assert.equal(await keep(), 1)
  assert.match(f.errors.at(-1) ?? "", /already kept chain 1/)
  assert.equal(await git(f.repoRoot, "rev-parse", "HEAD"), landed)
  assert.equal(await git(triesRoot, "rev-parse", "main"), entry)
})

test("a failed early keep leaves the try open and a failed record save names the landed IDs before repair", async (t) => {
  const { f, triesRoot, firstFolder, startCommit, installed, keep, record } =
    await stoppedTry(t)
  const root = await git(triesRoot, "rev-parse", "main")
  const unavailable = join(f.root, "unavailable")
  await rename(triesRoot, unavailable)
  assert.equal(await keep(), 1)
  const missingCheckout = f.errors.at(-1) ?? ""
  assert.match(missingCheckout, /repo-edu-tries/)
  assert.match(
    missingCheckout,
    /create-result\/try-1 stays local\. Pushing main will not include these builds\./,
  )
  assert.doesNotMatch(missingCheckout, /Could not archive|Rerun:|Push main/)
  await rename(unavailable, triesRoot)

  await writeFile(join(f.repoRoot, seedSource), "local edit\n")
  assert.equal(await keep(), 1)
  assert.match(f.visible.at(-2) ?? "", /stays local/)
  assert.equal(await git(f.repoRoot, "rev-parse", "HEAD"), startCommit)
  assert.deepEqual(await readSeedTryRecord(firstFolder), record)
  await git(f.repoRoot, "restore", seedSource)

  // Block the record replacement after cherry-pick, leaving the old record available.
  const hooks = join(f.root, "hooks")
  await mkdir(hooks)
  const path = join(firstFolder, "try.json")
  await writeFile(
    join(hooks, "post-commit"),
    `#!/bin/sh
mv "${path}" "${path}.saved" && mkdir "${path}"
`,
    { mode: 0o755 },
  )
  await git(f.repoRoot, "config", "core.hooksPath", hooks)
  assert.equal(await keep(), 1)
  const landed = await git(f.repoRoot, "rev-parse", "HEAD")
  assert.notEqual(landed, startCommit)
  const failure = f.errors.join("\n")
  assert.ok(
    failure.includes(
      `Chain 1 of ${seedName}/try-1 landed in Repo Edu: ${landed}`,
    ),
    failure,
  )
  assert.match(
    failure,
    /record was not saved.*archive retry cannot repair.*Do not run build.*Remove only those commits.*keep create-result 1/s,
  )
  assert.equal(await git(triesRoot, "rev-parse", "main"), root)
  for (const copy of installed) assert.ok((await stat(copy)).isDirectory())

  await rm(join(hooks, "post-commit"))
  await rm(path, { recursive: true })
  await rename(`${path}.saved`, path)
  await git(f.repoRoot, "reset", "--hard", startCommit)
  assert.equal(await keep(), 0, f.errors.join("\n"))
  const message = await git(triesRoot, "show", "-s", "--format=%B", "main")
  assert.match(message, /Build 2: .*no commit/)
  assert.equal(
    (await git(triesRoot, "show", "-s", "--format=%P", "main")).split(" ")
      .length,
    2,
  )
  assert.equal(
    await git(triesRoot, "branch", "--format=%(refname:short)"),
    "main",
  )
})

test("an unreadable pick gives the pre-pick range and repair before resuming the stopped try", async (t) => {
  const { f, firstFolder, startCommit, installed, keep, record } =
    await stoppedTry(t)
  const hooks = join(f.root, "hooks")
  await mkdir(hooks)
  // Hide HEAD after the pick so the next Git read cannot list the commits.
  await writeFile(
    join(hooks, "post-commit"),
    "#!/bin/sh\nmv .git/HEAD .git/HEAD.saved\n",
    { mode: 0o755 },
  )
  await git(f.repoRoot, "config", "core.hooksPath", hooks)
  assert.equal(await keep(), 1)
  await rename(
    join(f.repoRoot, ".git/HEAD.saved"),
    join(f.repoRoot, ".git/HEAD"),
  )
  assert.equal(await git(f.repoRoot, "rev-parse", "HEAD^"), startCommit)
  assert.deepEqual(await readSeedTryRecord(firstFolder), record)
  for (const copy of installed) assert.ok((await stat(copy)).isDirectory())
  const failure = f.errors.at(-1) ?? ""
  assert.match(failure, /Chain 1 of create-result\/try-1 landed in Repo Edu/)
  assert.ok(failure.includes(`${startCommit}..HEAD`), failure)
  assert.match(
    failure,
    /record was not saved.*archive retry cannot repair.*Do not run build.*Remove only those commits.*keep create-result 1/s,
  )
})

test("a count mismatch after keep reports all observed IDs without saving them", async (t) => {
  const { f, firstFolder, startCommit, keep, record } = await stoppedTry(t)
  const hooks = join(f.root, "hooks")
  await mkdir(hooks)
  await writeFile(
    join(hooks, "post-commit"),
    "#!/bin/sh\ngit -c core.hooksPath=/dev/null commit -q --allow-empty -m unrelated\n",
    { mode: 0o755 },
  )
  await git(f.repoRoot, "config", "core.hooksPath", hooks)
  assert.equal(await keep(), 1)
  const ids = (await git(f.repoRoot, "rev-list", `${startCommit}..HEAD`)).split(
    "\n",
  )
  assert.equal(ids.length, 2)
  const failure = f.errors.at(-1) ?? ""
  for (const id of ids) assert.ok(failure.includes(id), failure)
  assert.match(
    failure,
    /identify the picked commits.*record was not saved.*found 2.*Do not run build/s,
  )
  assert.deepEqual(await readSeedTryRecord(firstFolder), record)
})

test("seed batches share one viewer run and remind about older decisions until keep, pass or fixed", async (t) => {
  const { f, firstFolder, startCommit, installed, runBuild } =
    await seedTryCliFixture(t)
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
  // A folder without a first record leaves the seed untried for build next.
  await mkdir(firstFolder, { recursive: true })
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
  assert.deepEqual(starts[0].continues, [])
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
  assert.ok(reminder.includes(seedTryReportPath(firstFolder)))
  assert.ok(
    events.some((event) => event.type === "notice" && event.text === reminder),
  )
  assert.equal(await invoke("print", "pending"), 0)
  assert.equal(f.visible.at(-1), reminder)

  assert.equal(await invoke("pass", "z-priority"), 0)
  assert.equal(
    (await readSeedTryRecord(seedTryFolder(f.evidenceRoot, "z-priority", 1)))
      ?.status,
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

  // A named rebuild brings the seed back to the pending list with its new report.
  assert.equal(
    await runBuild(["z-priority"], { settings }),
    0,
    f.errors.join("\n"),
  )
  assert.match(f.visible.at(-1) ?? "", /file-audit keep z-priority 1/)
  await writeFileAuditRecord(f.evidenceRoot, seedSource, record)
  assert.equal(await invoke("print", "pending"), 0)
  assert.match(f.visible.at(-1) ?? "", /file-audit keep z-priority 1/)
  assert.match(f.visible.at(-1) ?? "", /z-priority\/try-2\/report\.md/)
  const current = seedTryFolder(f.evidenceRoot, "z-priority", 2)
  await mkdir(seedTryFolder(f.evidenceRoot, "z-priority", 3))
  assert.equal(await invoke("pass", "z-priority"), 0)
  assert.equal((await readSeedTryRecord(current))?.status, "passed")
  assert.equal(await invoke("print", "pending"), 0)
  // The re-read dropped the fixed mark on "seed", so its reminder remains.
  assert.match(f.visible.at(-1) ?? "", /file-audit keep seed 1/)
  assert.doesNotMatch(f.visible.at(-1) ?? "", /z-priority/)
})

test("file-audit build runs two coders side by side, handles a ruling wait and commits evidence outside active/", async (t) => {
  const { f, firstFolder, startCommit, installed, runBuild } =
    await seedTryCliFixture(t)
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

  const record = await readSeedTryRecord(firstFolder)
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
  const reportMarkdown = await readFile(seedTryReportPath(firstFolder), "utf8")
  assert.ok(reportMarkdown.includes("# Seed try report: create-result"))
  assert.ok(reportMarkdown.includes("## Builds"))
  assert.ok(reportMarkdown.includes("## Parts of the fault"))
  assert.ok((await stat(seedTryReportLogPath(firstFolder))).isFile())
  assert.ok(
    f.visible.some((text) => text.includes("# Seed try report: create-result")),
  )

  // Prompts ran inside each coder's sibling worktree copy with the seed-build workflow.
  const prompts = allPrompts.filter((call) =>
    call.prompt.startsWith(
      "Run the implement phase, one unattended seed-build implementer",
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
    `${seedTryBuildOutputBase(firstFolder, 2)}.md`,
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
  const { f, firstFolder, installed, runBuild } = await seedTryCliFixture(t)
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
  assert.equal(
    await readSeedTryRecord(seedTryFolder(f.evidenceRoot, "later", 1)),
    null,
  )
  assert.equal(f.visible.at(-1), "No pending keep decisions.")
  assert.equal(
    await runCommand(["file-audit", "pass", seedName], f.runtime, f.options),
    1,
  )
  const firstPrinted = f.visible.join("\n")
  assert.equal(
    firstPrinted.match(/Rerun: pnpm audit-round file-audit build/g)?.length,
    1,
  )
  assert.ok(
    firstPrinted.includes(
      `Rerun: pnpm audit-round file-audit build ${seedName}`,
    ),
    firstPrinted,
  )
  const stoppedRecord = await readSeedTryRecord(firstFolder)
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
  const finalRecord = await readSeedTryRecord(firstFolder)
  assert.equal(finalRecord?.status, "finished")
  assert.equal(finalRecord?.chains[0].build.status, "built")
  assert.equal(finalRecord?.chains[0].series.status, "finished")
  assert.equal(finalRecord?.chains[1].build.status, "built")
  assert.equal(finalRecord?.chains[1].series.status, "finished")

  const prompts = (await f.prompts()).filter((call) =>
    call.prompt.startsWith(
      "Run the implement phase, one unattended seed-build implementer",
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
  const { f, firstFolder, startCommit, runBuild } = await seedTryCliFixture(t)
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

  const record = await readSeedTryRecord(firstFolder)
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
  assert.equal(fixes[0].form, "create-result/try-1-build-1-audit")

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
  const rounds = await readSeriesRoundData({ roundRoot: firstFolder }, label)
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
  assert.match(copySubjects[0], /^create-result\/try-1-build-1 /)
  assert.match(copySubjects[1], /^create-result\/try-1-build-1-audit /)
  assert.match(copySubjects[2], /^create-result\/try-1-build-1-audit .* clean:/)
  const mainContext = await executionContext(f.repoRoot)
  assert.deepEqual(await replayRows(mainContext), [])
})

test("file-audit build continues a stopped chain on rerun without rebuilding or re-auditing its kept round", async (t) => {
  const { f, firstFolder, installed, runBuild, triesRoot } =
    await seedTryCliFixture(t)
  const original = await git(triesRoot, "rev-parse", "main")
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
  const stopped = await readSeedTryRecord(firstFolder)
  assert.equal(await git(triesRoot, "rev-parse", "main"), original)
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
  const reportStopped = await readSeedTryRecord(firstFolder)
  assert.equal(await git(triesRoot, "rev-parse", "main"), original)
  assert.doesNotMatch(f.visible.join("\n"), /Push main/)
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

  const finished = await readSeedTryRecord(firstFolder)
  assert.equal(await git(triesRoot, "rev-parse", "main^1"), original)
  assert.equal(
    await git(triesRoot, "rev-parse", "main^2"),
    await git(installed[0], "rev-parse", "HEAD"),
  )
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
  const { f, firstFolder, startCommit, runBuild } = await seedTryCliFixture(t)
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

  const builtRecord = await readSeedTryRecord(firstFolder)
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
  assert.match(f.errors.at(-1) ?? "", /Nothing landed and local changes remain/)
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
    (await readSeedTryRecord(firstFolder))?.chains[0].keptCommits,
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
  assert.match(f.errors.at(-1) ?? "", /Nothing landed and local changes remain/)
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

  // Block rollback after the first commit lands in the fixture.
  const hooks = join(f.root, "keep-hooks")
  await mkdir(hooks)
  await writeFile(
    join(hooks, "post-commit"),
    "#!/bin/sh\ntouch .git/index.lock\n",
    {
      mode: 0o755,
    },
  )
  await execa("git", ["config", "core.hooksPath", hooks], { cwd: f.repoRoot })
  assert.equal(await runKeep([seedName, "gemini"]), 1)
  const failure = f.errors.at(-1) ?? ""
  assert.match(failure, /checkout may have changed/)
  assert.match(failure, /git cherry-pick --abort failed:.*index\.lock/s)
  assert.doesNotMatch(failure, /nothing landed/i)
  assert.notEqual(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })).stdout,
    conflictingHead,
  )
  assert.deepEqual(await readSeedTryRecord(firstFolder), builtRecord)
  await rm(join(hooks, "post-commit"))
  await rm(join(f.repoRoot, ".git/index.lock"))
  await execa("git", ["cherry-pick", "--abort"], { cwd: f.repoRoot })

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
    "create-result/try-1-build-1 gbh growth-none !B1 redesign(pkg-application): fix create result in gemini build",
  )
  assert.match(subjects[1], /^create-result\/try-1-build-1-audit /)
  const buildBodyLanded = (
    await execa("git", ["show", "-s", "--format=%b", landedShas[0]], {
      cwd: f.repoRoot,
    })
  ).stdout
  assert.ok(buildBodyLanded.includes(`Seed: ${seedName}`), buildBodyLanded)

  // Copy is removed and try.json records the landed main-checkout SHAs (committed in plan-evidence).
  await assert.rejects(stat(copyPath), { code: "ENOENT" })
  const keptRecord = await readSeedTryRecord(firstFolder)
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

test("one push of main preserves conflicting builds and later tries after branch removal, and a clone can keep by ID", async (t) => {
  const { f, triesRoot, firstFolder, runBuild } = await seedTryCliFixture(t)
  const head = async (cwd: string, ref = "HEAD") =>
    (await execa("git", ["rev-parse", ref], { cwd })).stdout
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

  // An archive failure after the report stops the batch with both copies intact.
  const root = await head(triesRoot)
  const mainLock = join(triesRoot, ".git/refs/heads/main.lock")
  await writeFile(mainLock, "")
  const stored = (await readFileAuditRecords(f.evidenceRoot))[seedSource]
  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    ...stored,
    seeds: [...stored.seeds, { ...stored.seeds[0], name: "later" }],
  })
  assert.equal(await runBuild(["next", "2"], { settings: twoCoderSettings }), 1)
  assert.match(
    f.errors.at(-1) ?? "",
    /report was saved.*stays local.*\nRerun: pnpm audit-round file-audit build create-result/,
  )
  assert.equal(await head(triesRoot), root)
  assert.equal(
    await readSeedTryRecord(seedTryFolder(f.evidenceRoot, "later", 1)),
    null,
  )
  assert.doesNotMatch(f.visible.join("\n"), /Push main/)
  await rm(mainLock)
  const calls = (await f.prompts()).length
  // The saved report makes this a retry of try 1, even before Git can read main.
  const unavailable = join(f.root, "unavailable")
  await rename(triesRoot, unavailable)
  assert.equal(await runBuild([seedName, "-v", "--plain"]), 1)
  const missingCheckout = f.errors.at(-1) ?? ""
  assert.match(missingCheckout, /repo-edu-tries/)
  assert.match(missingCheckout, /The report was saved\. No chain was kept\./)
  assert.match(
    missingCheckout,
    /Could not tell whether main already includes create-result\/try-1/,
  )
  assert.match(
    missingCheckout,
    /Rerun: pnpm audit-round file-audit build create-result -v --plain/,
  )
  assert.doesNotMatch(missingCheckout, /stays local|Push main/)
  await rename(unavailable, triesRoot)

  assert.equal(
    await runBuild([seedName], { settings: twoCoderSettings }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const firstTry = await readSeedTryRecord(firstFolder)
  assert.ok(firstTry)
  assert.equal((await f.prompts()).length, calls)
  assert.equal(
    await readSeedTryRecord(seedTryFolder(f.evidenceRoot, seedName, 2)),
    null,
  )
  assert.equal(firstTry.chains.length, 2)
  const firstReport = await readFile(seedTryReportPath(firstFolder), "utf8")
  const copy1 = seedTryCopyPath(f.repoRoot, firstTry.chains[0].copy)
  const copy2 = seedTryCopyPath(f.repoRoot, firstTry.chains[1].copy)
  assert.ok((await stat(copy1)).isDirectory())
  assert.ok((await stat(copy2)).isDirectory())
  const oldHeads = [await head(copy1), await head(copy2)]
  const firstEntry = await head(triesRoot)
  assert.ok(
    f.visible.some((line) =>
      line.includes(`${seedName}/try-1 at ${firstEntry}. Push main`),
    ),
  )
  assert.equal(
    await git(triesRoot, "show", "-s", "--format=%P", firstEntry),
    [root, ...oldHeads].join(" "),
  )
  assert.equal(
    await head(triesRoot, "main^{tree}"),
    await head(triesRoot, `${root}^{tree}`),
  )
  for (const sha of oldHeads)
    assert.match(
      await git(triesRoot, "show", "-s", "--format=%s", sha),
      /-audit .* clean:/,
    )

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
  await writeFile(join(f.repoRoot, "later.txt"), "later start\n")
  const secondStart = await commitAll(
    f.repoRoot,
    "gbh growth-none c1 chore(repo): later start",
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
  const newHead = await head(copy1)
  const secondEntry = await head(triesRoot)
  assert.equal(await head(triesRoot, "main^1"), firstEntry)
  assert.equal(await head(triesRoot, "main^2"), newHead)
  assert.equal(
    await head(triesRoot, "main^{tree}"),
    await head(triesRoot, `${root}^{tree}`),
  )
  assert.equal(
    await git(triesRoot, "for-each-ref", `refs/heads/${seedName}/try-1`),
    "",
  )

  const secondFolder = seedTryFolder(f.evidenceRoot, seedName, 2)
  const secondReport = await readFile(seedTryReportPath(secondFolder), "utf8")
  assert.ok(f.visible.includes(`Report: ${seedTryReportPath(secondFolder)}`))
  assert.match(firstReport, /Banner wording in build 2/)
  assert.doesNotMatch(secondReport, /Banner wording in build 2/)
  await mkdir(seedTryFolder(f.evidenceRoot, seedName, 3))
  assert.equal(
    await runCommand(["file-audit", "print"], f.runtime, f.options),
    0,
  )
  const summary = f.visible.at(-1) ?? ""
  assert.match(summary, /Banner wording in build 1/)
  assert.doesNotMatch(summary, /Banner wording in build 2/)
  assert.ok(summary.includes("| gemini gemini-4-neon high | 1 | 1 | 0 |"))

  // Keeping chain 1 removes its remaining copy too.
  const beforeKeep = f.visible.length
  assert.equal(
    await runCommand(["file-audit", "keep", seedName, "1"], f.runtime, {
      ...f.options,
      settings: oneCoderSettings,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  await assert.rejects(stat(copy1), { code: "ENOENT" })
  assert.ok(
    f.visible
      .slice(beforeKeep)
      .some((line) => line.includes(`${seedName}/try-2 at ${secondEntry}`)),
  )
  assert.equal(
    await git(triesRoot, "branch", "--format=%(refname:short)"),
    "main",
  )
  assert.equal(await head(triesRoot), secondEntry)
  assert.deepEqual(await readSeedTryRecord(firstFolder), firstTry)
  assert.equal(
    await readFile(seedTryReportPath(firstFolder), "utf8"),
    firstReport,
  )
  assert.ok((await readSeedTryRecord(secondFolder))?.chains[0].keptCommits)
  assert.equal(
    await readFile(join(f.repoRoot, seedSource), "utf8"),
    "export const create = () => 'gemini-v2'\n",
  )

  const remote = join(f.root, "remote.git")
  await git(f.root, "init", "--bare", "-b", "main", remote)
  await git(triesRoot, "push", remote, "main")
  const other = await seedTryCliFixture(t)
  const clone = other.triesRoot
  await rename(clone, join(other.f.root, "unused-tries"))
  await git(other.f.root, "clone", "--no-local", remote, clone)
  assert.equal(await git(clone, "branch", "--format=%(refname:short)"), "main")
  assert.equal(await git(clone, "ls-tree", "--name-only", "HEAD"), "README.md")
  assert.equal(await readFile(join(clone, "README.md"), "utf8"), "Seed tries\n")
  assert.equal(
    await git(clone, "log", "--first-parent", "--format=%H"),
    [secondEntry, firstEntry, root].join("\n"),
  )
  assert.equal(
    await git(clone, "rev-list", "--max-parents=0", "main").then(
      (s) => s.split("\n").length,
    ),
    2,
  )
  const message = await git(clone, "show", "-s", "--format=%B", firstEntry)
  assert.ok(message.startsWith(`${seedName}/try-1: archive builds`))
  assert.ok(message.includes(firstTry.startCommit))
  for (const [i, sha] of oldHeads.entries()) {
    const chain: SeedTryChain = firstTry.chains[i]
    assert.ok(
      message.includes(
        `Build ${chain.index}: ${sha} ${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`,
      ),
    )
    assert.equal(await head(clone, `${sha}^`), chain.build.commit)
    assert.equal(await head(clone, `${sha}~2`), firstTry.startCommit)
    assert.equal(
      await git(clone, "show", `${sha}:${seedSource}`),
      `export const create = () => '${chain.coder.assistant}'`,
    )
  }
  assert.ok(
    (await git(clone, "show", "-s", "--format=%B", secondEntry)).includes(
      secondStart,
    ),
  )
  assert.equal(await git(clone, "show", `${newHead}:later.txt`), "later start")

  // A stale evidence checkout must not reuse an archived name.
  assert.equal(await other.runBuild([seedName]), 1)
  assert.match(
    other.f.errors.at(-1) ?? "",
    /main already holds create-result\/try-1 .*plan-evidence looks older.*up to date/,
  )
  assert.equal(other.installed.length, 0)
  assert.equal(await readSeedTryRecord(other.firstFolder), null)
  assert.equal(await git(clone, "branch", "--format=%(refname:short)"), "main")
  await writeSeedTryRecord(other.firstFolder, firstTry)
  const invoke = (...args: string[]) =>
    runCommand(["file-audit", ...args], other.f.runtime, other.f.options)
  // Temporarily hide the archive from a keep that has no saved IDs.
  await git(clone, "branch", "-m", "main", "unavailable")
  assert.equal(await invoke("keep", seedName, "claude"), 1)
  const failure = other.f.errors.at(-1) ?? ""
  assert.match(
    failure,
    /Could not tell whether main already includes create-result\/try-1/,
  )
  assert.match(
    failure,
    /Rerun: pnpm audit-round file-audit keep create-result 2/,
  )
  assert.doesNotMatch(failure, /stays local|file-audit build/)
  assert.equal(await head(other.f.repoRoot), other.startCommit)
  assert.deepEqual(await readSeedTryRecord(other.firstFolder), firstTry)
  await git(clone, "branch", "-m", "unavailable", "main")
  assert.equal(await invoke("pass", seedName), 0)
  assert.equal(
    await invoke("keep", seedName, "2"),
    0,
    other.f.errors.join("\n"),
  )
  assert.equal(await head(clone), secondEntry)
  assert.equal(await head(other.f.repoRoot, "HEAD^"), other.startCommit)
  assert.equal(
    await readFile(join(other.f.repoRoot, seedSource), "utf8"),
    "export const create = () => 'claude'\n",
  )
})

test("file-audit build records an interrupted build with exit code 0 and continues it on rerun", async (t) => {
  const { f, firstFolder, installed, runBuild } = await seedTryCliFixture(t)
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
  assert.equal(
    await readSeedTryRecord(seedTryFolder(f.evidenceRoot, "later", 1)),
    null,
  )
  const stoppedRecord = await readSeedTryRecord(firstFolder)
  assert.equal(stoppedRecord?.status, "stopped")
  assert.equal(stoppedRecord?.chains[0].build.status, "interrupted")
  assert.equal(stoppedRecord?.chains[0].build.reason, null)
  assert.equal(stoppedRecord?.chains[0].build.sessionId, "gemini-interrupted-1")
  const interruptedOutput = f.visible.join("\n")
  assert.ok(interruptedOutput.includes(`${seedName}/try-1 stays local`))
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
  const finalRecord = await readSeedTryRecord(firstFolder)
  assert.equal(finalRecord?.status, "finished")
  assert.equal(finalRecord?.chains[0].build.status, "built")
  assert.equal(finalRecord?.chains[0].series.status, "finished")
  const buildPrompts = (await f.prompts()).filter((call) =>
    call.prompt.startsWith(
      "Run the implement phase, one unattended seed-build implementer",
    ),
  )
  assert.equal(buildPrompts.length, 2)
  assert.ok(buildPrompts[1].args.includes("--conversation"))
  assert.ok(buildPrompts[1].args.includes("gemini-interrupted-1"))
})

test("file-audit build runs parallel auditors per chain, borrows implementationAudit.merger and converges into try-report", async (t) => {
  const { f, firstFolder, startCommit, runBuild, triesRoot } =
    await seedTryCliFixture(t)
  const hooks = join(f.root, "try-hooks")
  await mkdir(hooks)
  const main = fileURLToPath(new URL("../commit-msg-main.ts", import.meta.url))
  await writeFile(
    join(hooks, "commit-msg"),
    `#!/bin/sh
git diff --cached --name-only --no-renames -z |
  "${process.execPath}" --import "${import.meta.resolve("tsx")}" "${main}" repo-edu "$1"
`,
    { mode: 0o755 },
  )
  await execa("git", ["config", "core.hooksPath", hooks], { cwd: triesRoot })
  const buildBody = (model: string) =>
    [
      `${model} high`,
      "",
      "- [B] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:none] Create result: return failed teams.",
      "- Burden: unchanged.",
    ].join("\n")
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
                useHook: true,
                files: { [seedSource]: "export const build = 1\n" },
                subject:
                  "gbh growth-none redesign(pkg-application): build fix in gemini copy",
                body: buildBody("gemini-4-neon"),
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
                useHook: true,
                files: { [seedSource]: "export const build = 2\n" },
                subject:
                  "abh growth-none redesign(pkg-application): build fix in claude copy",
                body: buildBody("claude-opus-5-5"),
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
                roundStamp: false,
                subject:
                  "create-result/try-1-build-2-audit obh growth-none b1 fix(pkg-application): sibling fix",
                body: fixBody,
              },
              {
                useHook: true,
                files: { [seedSource]: "export const fixed = 1\n" },
                subject:
                  "obh growth-none fix(pkg-application): fix merged fault in gemini copy",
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
                useHook: true,
                files: { [seedSource]: "export const fixed = 2\n" },
                subject:
                  "obh growth-none fix(pkg-application): fix merged fault in claude copy",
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

  const record = await readSeedTryRecord(firstFolder)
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

  for (const chain of record.chains) {
    const opening = `create-result/try-1-build-${chain.index}`
    const cwd = seedTryCopyPath(f.repoRoot, chain.copy)
    const { stdout } = await execa(
      "git",
      ["log", "--reverse", "--format=%H %s", `${startCommit}..HEAD`],
      { cwd },
    )
    const commits = stdout.split("\n")
    // The first copy also contains a commit with the other build's opening.
    if (chain.index === 1) {
      assert.match(
        commits[1],
        /create-result\/try-1-build-2-audit .*: sibling fix$/,
      )
      commits.splice(1, 1)
    }
    assert.equal(commits.length, 3)
    const [build, fix, clean] = commits
    assert.ok(
      build.startsWith(
        `${chain.build.commit} ${opening} ${chain.tag} growth-none !B1 `,
      ),
      build,
    )
    assert.match(
      fix,
      new RegExp(`^\\w+ ${opening}-audit \\w+ growth-none b1 fix`),
    )
    assert.match(clean, new RegExp(`^\\w+ ${opening}-audit \\w+ clean:`))
    const fixSha = fix.split(" ")[0]
    assert.deepEqual(chain.series.commits, [fixSha])
    assert.ok(chain.build.commit)
    assert.ok(chain.series.label)
    const { episode, rounds } = await runChainGlance({
      copyRoot: cwd,
      tryFolder: firstFolder,
      label: chain.series.label,
      auditForm: `${opening}-audit`,
      buildCommit: chain.build.commit,
    })
    assert.deepEqual(episode.tokens.areas, { "pkg-application": 1 })
    assert.deepEqual(rounds[0].landedCommits, [
      { repository: "repo-edu", sha: fixSha },
    ])
    assert.deepEqual(rounds[1].landedCommits, [
      { repository: "repo-edu", sha: clean.split(" ")[0] },
    ])
    assert.equal(rounds[0].lanes.length, 2)
    const merge = rounds[0].merge
    assert.equal(merge.kind, "finished")
    assert.equal(merge.entry.merger.assistant, "codex")
  }
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })).stdout,
    startCommit,
  )
})

test("file-audit build resumes a parallel chain after a failed fix, honours self-vet exclusions and ignores newly added auditors on the saved round", async (t) => {
  const { f, firstFolder, installed, runBuild } = await seedTryCliFixture(t)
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
  const stopped = await readSeedTryRecord(firstFolder)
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
  const finished = await readSeedTryRecord(firstFolder)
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

  const storedRounds = await readSeriesRoundData(
    { roundRoot: firstFolder },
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
  const { f, firstFolder, runBuild } = await seedTryCliFixture(t)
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
  const stopped = await readSeedTryRecord(firstFolder)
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
  const finished = await readSeedTryRecord(firstFolder)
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

  const storedRounds = await readSeriesRoundData(
    { roundRoot: firstFolder },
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

function watchResultFixture(grade: "green" | "amber" | "red", title: string) {
  return {
    status: "finished" as const,
    reason: null,
    result: {
      document: `# ${title}: trajectory watch\n\nGrade is ${grade}.`,
      grade,
    },
  }
}

async function seedRetainedTwoFixChain(input: {
  readonly repoRoot: string
  readonly evidenceRoot: string
  readonly startCommit: string
  readonly seedName: string
  readonly copyIndex: number
  readonly coder: RoundSettings["fileAudit"]["seedTry"]["coders"][number]
  readonly coderRelease: string
  readonly coderTag: string
  readonly auditors: RoundSettings["fileAudit"]["seedTry"]["auditors"]
  readonly file: string
}) {
  const copyName = seedTryCopyName(input.seedName, input.copyIndex)
  const copyPath = seedTryCopyPath(input.repoRoot, copyName)
  await fixtureBuildCopy(
    input.repoRoot,
    copyPath,
    input.startCommit,
    `${input.seedName}/try-1/build-${input.copyIndex}`,
  )
  await writeFile(
    join(copyPath, input.file),
    `export const create = () => "build-${input.copyIndex}"\n`,
  )
  const buildCommit = await commitAll(
    copyPath,
    `${input.seedName}/try-1-build-${input.copyIndex} ${input.coderTag} growth-none !B1 redesign(pkg-application): build ${input.copyIndex} for ${input.seedName}`,
  )
  const label = `commit-${buildCommit.slice(0, 6)}`
  const tryFolder = seedTryFolder(input.evidenceRoot, input.seedName, 1)
  await mkdir(tryFolder, { recursive: true })

  const fixCommits: string[] = []
  const dataPath = join(tryFolder, `${label}-rounds.json`)
  const resolvedPool = input.auditors.map((auditor) => ({
    assistant: auditor.assistant,
    model: auditor.model === "opus" ? "claude-opus-5-5" : auditor.model,
    effort: auditor.effort,
  }))
  const primaryAuditor = resolvedPool[0]
  const priorTime = "2026-12-20T10:00:00.000Z"

  for (const round of [1, 2]) {
    await writeFile(
      join(copyPath, input.file),
      `export const create = () => "build-${input.copyIndex}-fix-${round}"\n`,
    )
    const body = [
      "audit, vet: claude-opus-5-5 high",
      `fix: ${input.coderRelease} ${input.coder.effort}`,
      "Audit and vet took 1 min.",
      "",
      `- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fix ${round}: fix ${round}.`,
      "- Burden: unchanged.",
    ].join("\n")
    await execa("git", ["add", "--all"], { cwd: copyPath })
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
        `${input.seedName}/try-1-build-${input.copyIndex}-audit abh growth-none b1 fix(pkg-application): fix ${round}`,
        "-m",
        body,
      ],
      { cwd: copyPath },
    )
    const sha = (await execa("git", ["rev-parse", "HEAD"], { cwd: copyPath }))
      .stdout
    fixCommits.push(sha)
    const pad = String(round).padStart(2, "0")
    await writeFile(join(tryFolder, `${label}-${pad}-0-claim.md`), "")
    await writeFile(
      join(tryFolder, `${label}-${pad}-2-audit.abh.md`),
      `# Audit ${round}\n`,
    )
    const groupCommits =
      round === 1 ? [buildCommit] : [buildCommit, fixCommits[0]]
    const entry: CommitRoundData = {
      target: label,
      round,
      tag: "abh",
      started: priorTime,
      status: "finished",
      settings: {
        vetters: [
          { assistant: "claude", model: "claude-opus-5-5", effort: "high" },
        ],
        fix: {
          assistant: input.coder.assistant,
          model: input.coderRelease,
          effort: input.coder.effort,
        },
      },
      auditor: {
        assistant: primaryAuditor.assistant,
        model: primaryAuditor.model,
        effort: primaryAuditor.effort,
        chosenBy: "settings",
        seat: { model: primaryAuditor.model, effort: primaryAuditor.effort },
      },
      phases: [
        {
          phase: "audit",
          assistant: primaryAuditor.assistant,
          model: primaryAuditor.model,
          effort: primaryAuditor.effort,
          milliseconds: 10_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
      ],
      reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
      commits: [{ repository: "repo-edu", sha }],
      findings: [
        {
          number: 1,
          title: `Fix ${round}`,
          tier: "B",
          reach: "developer",
          rarity: "ordinary",
          complexity: "none",
          growthPattern: "none",
          location: { kind: "repo-edu", area: "pkg-application", covers: [] },
          reviews: [{ vet: "abh", verdict: "accept", answer: null }],
          outcome: "kept",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
      pool: resolvedPool,
      judge: {
        answer: resolvedPool,
        reason: `Round ${round} fixed a real bug.`,
      },
      originalGroups: [
        {
          repository: "repo-edu",
          commits: [buildCommit],
          startingHead: buildCommit.slice(0, 6),
        },
      ],
      groups: [
        {
          repository: "repo-edu",
          commits: groupCommits,
          startingHead: groupCommits.at(-1)?.slice(0, 6) ?? "",
        },
      ],
      judgedRepos: ["repo-edu"],
    }
    writeRoundEntries(dataPath, [entry])
  }

  return { copyName, copyPath, buildCommit, label, fixCommits, tryFolder }
}

test("clean build chains, ordinary round-commits and file-audit run all skip glance and watch", async (t) => {
  const { f, runBuild } = await seedTryCliFixture(t)
  const watchCacheBefore = await readFile(
    join(f.options.cacheRoot, "watch.json"),
    "utf8",
  )
  const singleCoder: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
      auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
      vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      seedTry: {
        coders: [
          { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
        ],
        auditors: [{ assistant: "claude", model: "opus", effort: "high" }],
        vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      },
    },
  }
  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fileAuditFinding = {
    title: "Direct fix finding",
    tier: "B",
    growthPattern: "none",
    reach: "developer",
    rarity: "ordinary",
    harm: null,
    complexity: "none",
    needsPlan: false,
    planReason: "Local to one file.",
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
    evidence: "Wrong return value.",
    correction: "Return the right value.",
    seed: null,
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fix: repair value.",
    "- Burden: unchanged.",
  ].join("\n")

  // 1) Clean seed-try chain skips glance and watch.
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                files: {
                  [seedSource]: "export const create = () => 'clean-build'\n",
                },
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): clean build",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "g-clean-build"),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "a-clean"),
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1]),
              "r-clean",
            ),
          },
        },
      },
    },
  })
  assert.equal(
    await runBuild([seedName], { settings: singleCoder }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(
    (await f.prompts()).some((call) =>
      call.prompt.startsWith("Run the watch phase "),
    ),
    false,
  )
  assert.doesNotMatch(f.visible.join("\n"), /\[glance\]/)

  // 2) Ordinary round-commits skips glance and watch even after 3 fixes in one area.
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "rc-audit"),
          },
          codex: {
            stream: await phaseStream("codex", auditFixture([]), "rc-audit-o"),
            usage: {
              path: join(f.root, "rollout-rc-audit-o.jsonl"),
              text: await recorded("codex-rollout.jsonl"),
            },
          },
        },
        results: {
          claude: [
            auditFixture([bFinding]),
            auditFixture([bFinding]),
            auditFixture([bFinding]),
            auditFixture([]),
          ],
          codex: [auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "rc-vet"),
          },
        },
        result: vetFixture("accept"),
      },
      fix: {
        assistants: {
          codex: {
            turns: [1, 2, 3].map((n) => ({
              commits: [
                {
                  files: {
                    [seedSource]: `export const create = () => 'rc-${n}'\n`,
                  },
                  subject: `abh growth-none b1 fix(pkg-application): ordinary commit fix ${n}`,
                  body: fixBody,
                },
              ],
            })),
            stream: await phaseStream(
              "codex",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fixed.",
              },
              "rc-fix",
            ),
            usage: {
              path: join(f.root, "rollout-rc-fix.jsonl"),
              text: await recorded("codex-rollout.jsonl"),
            },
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
  const rcVisibleBefore = f.visible.length
  assert.equal(
    await runCommand(["round-commits", "HEAD"], f.runtime, {
      ...f.options,
      settings: singleCoder,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.doesNotMatch(f.visible.slice(rcVisibleBefore).join("\n"), /\[glance\]/)

  // 3) file-audit run skips glance and watch.
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              auditFixture([fileAuditFinding]),
              "fa-audit",
            ),
          },
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "fa-vet"),
          },
        },
        result: vetFixture("accept"),
      },
      fix: {
        assistants: {
          codex: {
            commits: [
              {
                files: {
                  [seedSource]: "export const create = () => 'fa-fixed'\n",
                },
                subject: "abh growth-none b1 fix(pkg-application): direct fix",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "codex",
              {
                status: "finished",
                reason: null,
                settling: null,
                seeds: [],
                closingNote: "Fixed directly.",
              },
              "fa-fix",
            ),
            usage: {
              path: join(f.root, "rollout-fa-fix.jsonl"),
              text: await recorded("codex-rollout.jsonl"),
            },
          },
        },
      },
    },
  })
  const faVisibleBefore = f.visible.length
  assert.equal(
    await runCommand(["file-audit", "run", seedSource], f.runtime, {
      ...f.options,
      settings: singleCoder,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.doesNotMatch(f.visible.slice(faVisibleBefore).join("\n"), /\[glance\]/)
  assert.equal(
    (await f.prompts()).some((call) =>
      call.prompt.startsWith("Run the watch phase "),
    ),
    false,
  )
  assert.equal(
    await readFile(join(f.options.cacheRoot, "watch.json"), "utf8"),
    watchCacheBefore,
  )
})

test("sole-fix parallel build chain runs compacted amber then green watches at thresholds 3 and 2 and resets history on a fresh try", async (t) => {
  const { f, firstFolder, runBuild } = await seedTryCliFixture(t)
  const watchCacheBefore = await readFile(
    join(f.options.cacheRoot, "watch.json"),
    "utf8",
  )
  const soleParallelSettings: RoundSettings = {
    ...testSettings,
    maximumAutomaticRounds: 8,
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
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: tighten create result.",
    "- Burden: unchanged.",
  ].join("\n")

  // Round 1: claude finds B, gemini clean (sole fix #1) -> only claude re-reads on round 2.
  // Round 2: claude finds B (fix #2).
  // Round 3: claude finds B (fix #3) -> green limit 3 -> watch #1 (compacted) grades AMBER -> continues!
  // Round 4: claude finds B (fix #4).
  // Round 5: claude finds B (fix #5) -> amber limit 2 -> watch #2 grades GREEN -> continues!
  // Round 6: claude clean -> chain stops and report runs.
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                files: {
                  [seedSource]: "export const create = () => 'sole-build'\n",
                },
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): sole build",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "sole-build"),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "sole-a-c"),
          },
          gemini: {
            stream: await phaseStream("gemini", auditFixture([]), "sole-a-g"),
          },
        },
        results: {
          claude: [
            auditFixture([bFinding]),
            auditFixture([bFinding]),
            auditFixture([bFinding]),
            auditFixture([bFinding]),
            auditFixture([bFinding]),
            auditFixture([]),
          ],
          gemini: [auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "sole-v"),
          },
        },
        result: vetFixture("accept"),
      },
      fix: {
        assistants: {
          gemini: {
            turns: [1, 2, 3, 4, 5].map((n) => ({
              commits: [
                {
                  files: {
                    [seedSource]: `export const create = () => 'sole-fix-${n}'\n`,
                  },
                  subject: `abh growth-none b1 fix(pkg-application): sole fix ${n}`,
                  body: fixBody,
                },
              ],
            })),
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Applied sole fix.",
              },
              "sole-fix",
            ),
          },
        },
      },
      watch: {
        assistants: {
          codex: {
            stream: await phaseStream(
              "codex",
              watchResultFixture("amber", seedName),
              "sole-watch",
            ),
            usage: {
              path: join(f.root, "rollout-sole-watch.jsonl"),
              text: await recorded("codex-compacted.jsonl"),
            },
          },
        },
        results: {
          codex: [
            watchResultFixture("amber", `${seedName}-1`),
            watchResultFixture("green", `${seedName}-2`),
          ],
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1], {
                1: ["r1-f1", "r2-f1", "r3-f1", "r4-f1", "r5-f1"],
              }),
              "sole-report",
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
      settings: soleParallelSettings,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )

  const record = await readSeedTryRecord(firstFolder)
  assert.ok(record)
  assert.equal(record.status, "finished")
  const [chain] = record.chains
  assert.equal(chain.series.status, "finished")
  assert.equal(chain.series.rounds, 6)
  assert.equal(chain.series.commits.length, 5)
  const label = chain.series.label as string
  const storedRounds = await readSeriesRoundData(
    { roundRoot: firstFolder },
    label,
  )
  assert.equal(storedRounds.length, 6)
  // Round 1 was parallel with only lane 1 having findings (sole fix); round 3 hit green threshold 3 (amber); round 5 hit amber threshold 2 (green).
  assert.equal(storedRounds[0].lanes.length, 2)
  assert.equal(storedRounds[0].merge.kind, "none")
  assert.equal(storedRounds[0].watch, null)
  assert.equal(storedRounds[1].watch, null)
  assert.deepEqual(storedRounds[2].watch, {
    grade: "amber",
    head: chain.series.commits[2],
    document: `${label}-03-9-watch.obh.md`,
  })
  assert.equal(storedRounds[3].watch, null)
  assert.deepEqual(storedRounds[4].watch, {
    grade: "green",
    head: chain.series.commits[4],
    document: `${label}-05-9-watch.obh.md`,
  })
  assert.equal(storedRounds[5].watch, null)

  // Compacted watch still counted and recorded compactions once.
  const r3WatchPhase = storedRounds[2].allPhases.filter(
    (phase) => phase.phase === "watch",
  )
  assert.equal(r3WatchPhase.length, 1)
  assert.equal(r3WatchPhase[0].compactions, 1)
  assert.equal(
    chain.series.milliseconds,
    chainAssistantMilliseconds(storedRounds),
  )

  const watch3Text = await readFile(
    join(firstFolder, `${label}-03-9-watch.obh.md`),
    "utf8",
  )
  const watch5Text = await readFile(
    join(firstFolder, `${label}-05-9-watch.obh.md`),
    "utf8",
  )
  assert.match(watch3Text, /Grade is amber\./)
  assert.match(watch5Text, /Grade is green\./)

  // Round 5 watch prompt received earlierWatches referencing round 3's amber watch.
  const watchPrompts = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the watch phase "),
  )
  assert.equal(watchPrompts.length, 2)
  const secondWatchEvidence = JSON.parse(
    watchPrompts[1].prompt.slice(
      watchPrompts[1].prompt.lastIndexOf("Chain watch evidence:\n") + 22,
    ),
  )
  assert.deepEqual(secondWatchEvidence.earlierWatches, [
    {
      round: 3,
      grade: "amber",
      head: chain.series.commits[2].slice(0, 6),
      document: `${label}-03-9-watch.obh.md`,
    },
  ])
  assert.equal(
    await readFile(join(f.options.cacheRoot, "watch.json"), "utf8"),
    watchCacheBefore,
  )

  // The new try starts green. The earlier watches stay with the earlier build.
  await rm(join(f.root, "audit-claude-result-count"), { force: true })
  await rm(join(f.root, "audit-gemini-result-count"), { force: true })
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                files: {
                  [seedSource]: "export const create = () => 'fresh-build'\n",
                },
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): fresh try build",
              },
            ],
            stream: await phaseStream("gemini", finishedPhase, "fresh-build"),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "fresh-a-c"),
          },
          gemini: {
            stream: await phaseStream("gemini", auditFixture([]), "fresh-a-g"),
          },
        },
        results: {
          claude: [auditFixture([bFinding]), auditFixture([])],
          gemini: [auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              vetFixture("accept"),
              "fresh-v",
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
                  [seedSource]: "export const create = () => 'fresh-fix-1'\n",
                },
                subject: "abh growth-none b1 fix(pkg-application): fresh fix 1",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fresh fix 1.",
              },
              "fresh-fix",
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
              "fresh-report",
            ),
          },
        },
      },
    },
  })
  assert.equal(
    await runBuild([seedName], {
      settings: soleParallelSettings,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(
    await readFile(join(firstFolder, `${label}-05-9-watch.obh.md`), "utf8"),
    watch5Text,
  )
  const freshFiles = await readdir(seedTryFolder(f.evidenceRoot, seedName, 2))
  assert.equal(
    freshFiles.some((name) => name.includes("-9-watch.")),
    false,
  )
  const freshPrompts = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the watch phase "),
  )
  // Still only the 2 watch calls from the first try; the fresh try had 1 fix and stayed green.
  assert.equal(freshPrompts.length, 2)
})

test("two simultaneous watches run in parallel on merged fixes, use the installation watch workflow for pre-change copies and emit per-lane viewer events", async (t) => {
  const { f, firstFolder, startCommit, runBuild } = await seedTryCliFixture(t)
  const watchCacheBefore = await readFile(
    join(f.options.cacheRoot, "watch.json"),
    "utf8",
  )
  const twoCoderMergedSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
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
  const chain1 = await seedRetainedTwoFixChain({
    repoRoot: f.repoRoot,
    evidenceRoot: f.evidenceRoot,
    startCommit,
    seedName,
    copyIndex: 1,
    coder: twoCoderMergedSettings.fileAudit.seedTry.coders[0],
    coderRelease: "gemini-4-neon",
    coderTag: "gbh",
    auditors: twoCoderMergedSettings.fileAudit.seedTry.auditors,
    file: seedSource,
  })
  const chain2 = await seedRetainedTwoFixChain({
    repoRoot: f.repoRoot,
    evidenceRoot: f.evidenceRoot,
    startCommit,
    seedName,
    copyIndex: 2,
    coder: twoCoderMergedSettings.fileAudit.seedTry.coders[1],
    coderRelease: "claude-opus-5-5",
    coderTag: "abh",
    auditors: twoCoderMergedSettings.fileAudit.seedTry.auditors,
    file: seedSource,
  })

  // Simulate copies created before this change: remove/outdate each copy's watch workflow while
  // the runner installation (`f.repoRoot`) holds the updated watch workflow and its reads file.
  await writeFile(
    join(f.repoRoot, "watch-install-doctrine.md"),
    "CURRENT INSTALL WATCH READS\n",
  )
  await writeFile(
    join(f.repoRoot, ".agents/skills/watch/references/workflow.md"),
    "---\nreads:\n  - ../../../../watch-install-doctrine.md\n---\n\nCURRENT INSTALL WATCH WORKFLOW\n",
  )
  await writeFile(
    join(chain1.copyPath, ".agents/skills/watch/references/workflow.md"),
    "---\nreads: []\n---\n\nSTALE COPY WATCH WORKFLOW 1\n",
  )
  await rm(join(chain2.copyPath, ".agents/skills/watch/references/workflow.md"))

  // Place a chain-2 handoff in active/ to verify a red pause retains it there until completion.
  const chain2Handoff = `${chain2.label}-handoff.${chain2.fixCommits[1].slice(0, 6)}.md`
  await writeFile(join(f.roundRoot, chain2Handoff), "Chain 2 handoff\n")

  const initialRecord = (await readFileAuditRecords(f.evidenceRoot))[seedSource]
  const storedSeed = initialRecord.seeds[0]
  await writeSeedTryRecord(firstFolder, {
    started: "2026-12-20T09:50:00.000Z",
    status: "stopped",
    startCommit,
    seed: {
      source: seedSource,
      name: storedSeed.name,
      scope: storedSeed.scope,
      files: storedSeed.files,
      tier: storedSeed.tier,
      rarity: storedSeed.rarity,
      harm: storedSeed.harm,
      brief: "# Seed brief\n\nFix create result.\n",
    },
    chains: [
      {
        index: 1,
        coder: twoCoderMergedSettings.fileAudit.seedTry.coders[0],
        release: "gemini-4-neon",
        tag: "gbh",
        copy: chain1.copyName,
        build: {
          status: "built",
          commit: chain1.buildCommit,
          lines: { source: 1, test: 0 },
          sessionId: "b1",
          reason: null,
          rulingFile: null,
          milliseconds: 5_000,
        },
        series: {
          status: "interrupted",
          label: chain1.label,
          ending: null,
          commits: chain1.fixCommits,
          rounds: 2,
          findingsByRound: [
            { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
            { round: 2, kept: { A: 0, B: 1, C: 0, D: 0 } },
          ],
          lines: { source: 1, test: 0 },
          milliseconds: 20_000,
          reason: null,
        },
        report: null,
        keptCommits: null,
      },
      {
        index: 2,
        coder: twoCoderMergedSettings.fileAudit.seedTry.coders[1],
        release: "claude-opus-5-5",
        tag: "abh",
        copy: chain2.copyName,
        build: {
          status: "built",
          commit: chain2.buildCommit,
          lines: { source: 1, test: 0 },
          sessionId: "b2",
          reason: null,
          rulingFile: null,
          milliseconds: 5_000,
        },
        series: {
          status: "interrupted",
          label: chain2.label,
          ending: null,
          commits: chain2.fixCommits,
          rounds: 2,
          findingsByRound: [
            { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
            { round: 2, kept: { A: 0, B: 1, C: 0, D: 0 } },
          ],
          lines: { source: 1, test: 0 },
          milliseconds: 20_000,
          reason: null,
        },
        report: null,
        keptCommits: null,
      },
    ],
    report: null,
  })

  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fix 3: third fix.",
    "- Burden: unchanged.",
  ].join("\n")

  // Round 3 in both chains: both auditors find B -> merged fix #3 -> simultaneous green watches -> round 4 clean!
  await writeFile(
    join(f.root, "rollout-sim-watch.jsonl"),
    await recorded("codex-rollout.jsonl"),
  )
  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      audit: {
        perCwdResults: true,
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "sim-a-c"),
          },
          gemini: {
            stream: await phaseStream("gemini", auditFixture([]), "sim-a-g"),
          },
        },
        results: {
          claude: [auditFixture([bFinding]), auditFixture([])],
          gemini: [auditFixture([bFinding]), auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "sim-v"),
          },
        },
        result: vetFixture("accept"),
      },
      merge: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", mergeFixture(), "sim-m"),
          },
        },
        result: mergeFixture(),
      },
      fix: {
        assistants: {
          gemini: {
            commits: [
              {
                files: {
                  [seedSource]: "export const create = () => 'c1-fix-3'\n",
                },
                subject:
                  "abh growth-none b1 fix(pkg-application): merged fix 3 in chain 1",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Chain 1 merged fix 3.",
              },
              "sim-fix-1",
            ),
          },
          claude: {
            commits: [
              {
                files: {
                  [seedSource]: "export const create = () => 'c2-fix-3'\n",
                },
                subject:
                  "abh growth-none b1 fix(pkg-application): merged fix 3 in chain 2",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Chain 2 merged fix 3.",
              },
              "sim-fix-2",
            ),
          },
        },
      },
      watch: {
        assistants: {
          codex: {
            stream: await phaseStream(
              "codex",
              watchResultFixture("green", seedName),
              "sim-watch",
            ),
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1, 2], {
                1: ["r1-f1", "r2-f1", "r3-f1"],
                2: ["r1-f1", "r2-f1", "r3-f1"],
              }),
              "sim-report",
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
  const events: ViewerEvent[] = []
  assert.equal(
    await runBuild([seedName], {
      settings: twoCoderMergedSettings,
      now: advancingNow,
      viewer: { emit: (event) => events.push(event) },
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )

  const finished = await readSeedTryRecord(firstFolder)
  assert.ok(finished)
  assert.equal(finished.status, "finished")
  assert.ok(finished.report)

  const finishedChains = finished.chains
  for (const [index, chainInfo] of [chain1, chain2].entries()) {
    const chainRecord = finishedChains[index]
    const rounds = await readSeriesRoundData(
      { roundRoot: firstFolder },
      chainInfo.label,
    )
    assert.equal(rounds.length, 4)
    const r3 = rounds[2]
    assert.equal(r3.merge.kind, "finished")
    // Watch grade and watch phase measurement live ONLY on the merge entry, not on report lanes.
    assert.deepEqual(r3.watch, {
      grade: "green",
      head: chainRecord.series.commits[2],
      document: `${chainInfo.label}-03-9-watch.obh.md`,
    })
    assert.equal(r3.merge.entry.watch?.grade, "green")
    assert.equal(
      r3.merge.entry.phases.filter((phase) => phase.phase === "watch").length,
      1,
    )
    for (const lane of r3.lanes) {
      assert.equal(lane.watch, undefined)
      assert.equal(
        lane.phases.some((phase) => phase.phase === "watch"),
        false,
      )
    }
    assert.equal(
      chainRecord.series.milliseconds,
      chainAssistantMilliseconds(rounds),
    )
    const watchDoc = await readFile(
      join(firstFolder, `${chainInfo.label}-03-9-watch.obh.md`),
      "utf8",
    )
    assert.match(watchDoc, /Grade is green\./)

    const laneId = `chain-${index + 1}`
    assert.ok(
      events.some(
        (event) =>
          event.type === "notice" &&
          event.laneId === laneId &&
          event.level === "section" &&
          event.text.startsWith("[glance] due:"),
      ),
    )
    assert.ok(
      events.some(
        (event) =>
          event.type === "slot-started" &&
          event.laneId === laneId &&
          event.phase === "watch" &&
          event.slotKey === "watch",
      ),
    )
    assert.ok(
      events.some(
        (event) =>
          event.type === "report" &&
          event.laneId === laneId &&
          event.kind === "watch" &&
          event.path ===
            join(firstFolder, `${chainInfo.label}-03-9-watch.obh.md`),
      ),
    )
  }

  // Both watches used the runner installation's workflow and reads while working inside their own copies.
  const watchPrompts = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the watch phase "),
  )
  assert.equal(watchPrompts.length, 2)
  const receivedWatchTargets = watchPrompts.map((call) => {
    assert.ok(call.prompt.includes("CURRENT INSTALL WATCH WORKFLOW"))
    assert.ok(call.prompt.includes("CURRENT INSTALL WATCH READS"))
    assert.doesNotMatch(call.prompt, /STALE COPY WATCH WORKFLOW/)
    const cwdMatch = /^Working directory: (.+)$/m.exec(call.prompt)
    assert.ok(cwdMatch)
    const evidenceMarker = "\n\nChain watch evidence:\n"
    const evidenceStart = call.prompt.indexOf(evidenceMarker)
    assert.notEqual(evidenceStart, -1)
    const evidence = JSON.parse(
      call.prompt.slice(evidenceStart + evidenceMarker.length),
    ) as { build: number; label: string }
    return {
      cwd: cwdMatch[1],
      build: evidence.build,
      label: evidence.label,
    }
  })
  assert.deepEqual(
    receivedWatchTargets.toSorted((left, right) => left.build - right.build),
    [
      { cwd: chain1.copyPath, build: 1, label: chain1.label },
      { cwd: chain2.copyPath, build: 2, label: chain2.label },
    ],
  )
  assert.equal(
    await readFile(join(f.options.cacheRoot, "watch.json"), "utf8"),
    watchCacheBefore,
  )
  // Handoff moved to the try folder once chain 2 finished.
  await assert.rejects(stat(join(f.roundRoot, chain2Handoff)), {
    code: "ENOENT",
  })
  assert.ok((await stat(join(firstFolder, chain2Handoff))).isFile())
})

test("red watch pauses only the affected chain, stops a build next batch with exit 0 and interrupted viewer status, and rerun continues cleanly", async (t) => {
  const { f, firstFolder, startCommit, installed, runBuild } =
    await seedTryCliFixture(t)
  const record = (await readFileAuditRecords(f.evidenceRoot))[seedSource]
  const seed = record.seeds[0]
  await writeFileAuditRecord(f.evidenceRoot, seedSource, {
    ...record,
    seeds: [seed, { ...seed, name: "second-seed" }],
  })
  const twoCoderSettings: RoundSettings = {
    ...testSettings,
    fileAudit: {
      ...testSettings.fileAudit,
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
  // Chain 1 starts pending (0 prior fixes -> finishes during the same run); chain 2 has 2 retained fixes so round 3 triggers a red watch.
  const chain1CopyName = seedTryCopyName(seedName, 1)
  const chain1CopyPath = seedTryCopyPath(f.repoRoot, chain1CopyName)
  await fixtureBuildCopy(
    f.repoRoot,
    chain1CopyPath,
    startCommit,
    `${seedName}/try-1/build-1`,
  )
  await writeFile(
    join(chain1CopyPath, seedSource),
    "export const create = () => 'c1-build'\n",
  )
  const chain1Build = await commitAll(
    chain1CopyPath,
    `${seedName}/try-1-build-1 gbh growth-none !B1 redesign(pkg-application): sibling build`,
  )
  const chain2 = await seedRetainedTwoFixChain({
    repoRoot: f.repoRoot,
    evidenceRoot: f.evidenceRoot,
    startCommit,
    seedName,
    copyIndex: 2,
    coder: twoCoderSettings.fileAudit.seedTry.coders[1],
    coderRelease: "claude-opus-5-5",
    coderTag: "abh",
    auditors: twoCoderSettings.fileAudit.seedTry.auditors,
    file: seedSource,
  })
  const chain2Handoff = `${chain2.label}-handoff.${chain2.fixCommits[1].slice(0, 6)}.md`
  await writeFile(join(f.roundRoot, chain2Handoff), "Chain 2 handoff\n")

  await writeSeedTryRecord(firstFolder, {
    started: "2026-12-20T09:50:00.000Z",
    status: "stopped",
    startCommit,
    seed: {
      source: seedSource,
      name: seed.name,
      scope: seed.scope,
      files: seed.files,
      tier: seed.tier,
      rarity: seed.rarity,
      harm: seed.harm,
      brief: "# Seed brief\n\nFix create result.\n",
    },
    chains: [
      {
        index: 1,
        coder: twoCoderSettings.fileAudit.seedTry.coders[0],
        release: "gemini-4-neon",
        tag: "gbh",
        copy: chain1CopyName,
        build: {
          status: "built",
          commit: chain1Build,
          lines: { source: 1, test: 0 },
          sessionId: "b1",
          reason: null,
          rulingFile: null,
          milliseconds: 5_000,
        },
        series: {
          status: "pending",
          label: null,
          ending: null,
          commits: [],
          rounds: 0,
          findingsByRound: [],
          lines: null,
          milliseconds: 0,
          reason: null,
        },
        report: null,
        keptCommits: null,
      },
      {
        index: 2,
        coder: twoCoderSettings.fileAudit.seedTry.coders[1],
        release: "claude-opus-5-5",
        tag: "abh",
        copy: chain2.copyName,
        build: {
          status: "built",
          commit: chain2.buildCommit,
          lines: { source: 1, test: 0 },
          sessionId: "b2",
          reason: null,
          rulingFile: null,
          milliseconds: 5_000,
        },
        series: {
          status: "interrupted",
          label: chain2.label,
          ending: null,
          commits: chain2.fixCommits,
          rounds: 2,
          findingsByRound: [
            { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
            { round: 2, kept: { A: 0, B: 1, C: 0, D: 0 } },
          ],
          lines: { source: 1, test: 0 },
          milliseconds: 20_000,
          reason: null,
        },
        report: null,
        keptCommits: null,
      },
    ],
    report: null,
  })

  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fix 3: third fix.",
    "- Burden: unchanged.",
  ].join("\n")

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      audit: {
        perCwdResults: true,
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "red-a"),
          },
        },
        results: {
          claude: [auditFixture([bFinding]), auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "red-v"),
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
                  [seedSource]: "export const create = () => 'c1-fix-1'\n",
                },
                subject:
                  "abh growth-none b1 fix(pkg-application): sibling fix 1",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Sibling fix 1.",
              },
              "red-fix-1",
            ),
          },
          claude: {
            commits: [
              {
                files: {
                  [seedSource]: "export const create = () => 'c2-fix-3-red'\n",
                },
                subject: "abh growth-none b1 fix(pkg-application): fix 3",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "claude",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fix 3.",
              },
              "red-fix-2",
            ),
          },
        },
      },
      watch: {
        assistants: {
          codex: {
            stream: await phaseStream(
              "codex",
              watchResultFixture("red", seedName),
              "red-watch",
            ),
            usage: {
              path: join(f.root, "rollout-red-watch.jsonl"),
              text: await recorded("codex-rollout.jsonl"),
            },
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1, 2], {
                1: ["r1-f1"],
                2: ["r1-f1", "r2-f1", "r3-f1"],
              }),
              "red-report",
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
  const events: ViewerEvent[] = []
  // Run batch `build next 2`: pauses on `create-result`'s red watch, exits 0 and does not start `second-seed`.
  assert.equal(
    await runBuild(["next", "2"], {
      settings: twoCoderSettings,
      now: advancingNow,
      viewer: { emit: (event) => events.push(event) },
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  assert.equal(installed.length, 0)
  assert.equal(
    await readSeedTryRecord(seedTryFolder(f.evidenceRoot, "second-seed", 1)),
    null,
  )

  const paused = await readSeedTryRecord(firstFolder)
  assert.ok(paused)
  assert.equal(paused.status, "stopped")
  assert.equal(paused.report, null)
  assert.equal(paused.chains[0].series.status, "finished")
  assert.equal(paused.chains[1].series.status, "red-watch")
  assert.equal(paused.chains[1].series.ending, null)
  assert.equal(
    paused.chains[1].series.watchFile,
    `${chain2.label}-03-9-watch.obh.md`,
  )

  const watchPath = join(chain2.tryFolder, `${chain2.label}-03-9-watch.obh.md`)
  assert.ok((await stat(watchPath)).isFile())
  // Handoff stays in active/ while paused on red.
  assert.ok((await stat(join(f.roundRoot, chain2Handoff))).isFile())

  const visible = f.visible.join("\n")
  assert.ok(visible.includes("1. finished: gemini gemini-4-neon high"), visible)
  assert.ok(
    visible.includes("2. red watch: claude claude-opus-5-5 high"),
    visible,
  )
  assert.ok(visible.includes(`Watch: ${watchPath}`), visible)
  assert.ok(
    visible.includes(`Keep: pnpm audit-round file-audit keep ${seedName} 2`),
    visible,
  )
  assert.ok(
    visible.includes(`Rerun: pnpm audit-round file-audit build ${seedName}`),
    visible,
  )

  // Viewer status: batch continuing `create-result` names both chains in continues;
  // chain-2 transitions through auditing before ending `red-watch` on red watch.
  const runStart = events.find((event) => event.type === "run-started")
  assert.ok(runStart && runStart.type === "run-started")
  assert.deepEqual(runStart.continues, [
    `try-${seedName}-1`,
    `try-${seedName}-2`,
  ])
  const chain2Updates = events.filter(
    (event): event is Extract<ViewerEvent, { type: "lane-updated" }> =>
      event.type === "lane-updated" && event.laneId === "chain-2",
  )
  assert.ok(chain2Updates.some((event) => event.status === "auditing"))
  assert.equal(chain2Updates.at(-1)?.status, "red-watch")
  const runFinished = events.find((event) => event.type === "run-finished")
  assert.ok(runFinished && runFinished.type === "run-finished")
  assert.equal(runFinished.status, "red-watch")
  assert.equal(runFinished.exitCode, 0)
  assert.ok(
    events.some(
      (event) =>
        event.type === "report" &&
        event.laneId === "chain-2" &&
        event.kind === "watch" &&
        event.path === watchPath &&
        event.grade === "red",
    ),
  )
  assert.ok(
    events.some(
      (event) =>
        event.type === "notice" &&
        event.laneId === "chain-2" &&
        event.level === "warning" &&
        event.text.includes("paused because the watch graded red"),
    ),
  )

  // Rerun continues chain 2 from retained fixes without repeating round 3 or pausing on the old red grade.
  assert.equal(
    await runBuild([seedName], {
      settings: twoCoderSettings,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const completed = await readSeedTryRecord(firstFolder)
  assert.ok(completed)
  assert.equal(completed.status, "finished")
  assert.ok(completed.report)
  assert.equal(completed.chains[1].series.status, "finished")
  assert.equal(completed.chains[1].series.rounds, 4)
  assert.equal(completed.chains[1].series.commits.length, 3)
  // Watch ran only once (round 3), not repeated on rerun.
  assert.equal(
    (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the watch phase "),
    ).length,
    1,
  )
  await assert.rejects(stat(join(f.roundRoot, chain2Handoff)), {
    code: "ENOENT",
  })
  assert.ok((await stat(join(chain2.tryFolder, chain2Handoff))).isFile())
})

test("a failed chain watch stops without advancing the grade, preserves the landed fix and retries fresh on rerun", async (t) => {
  const { f, firstFolder, startCommit, runBuild } = await seedTryCliFixture(t)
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
  const chain = await seedRetainedTwoFixChain({
    repoRoot: f.repoRoot,
    evidenceRoot: f.evidenceRoot,
    startCommit,
    seedName,
    copyIndex: 1,
    coder: singleCoderSettings.fileAudit.seedTry.coders[0],
    coderRelease: "gemini-4-neon",
    coderTag: "gbh",
    auditors: singleCoderSettings.fileAudit.seedTry.auditors,
    file: seedSource,
  })
  const record = (await readFileAuditRecords(f.evidenceRoot))[seedSource]
  const seed = record.seeds[0]
  await writeSeedTryRecord(firstFolder, {
    started: "2026-12-20T09:50:00.000Z",
    status: "stopped",
    startCommit,
    seed: {
      source: seedSource,
      name: seed.name,
      scope: seed.scope,
      files: seed.files,
      tier: seed.tier,
      rarity: seed.rarity,
      harm: seed.harm,
      brief: "# Seed brief\n\nFix create result.\n",
    },
    chains: [
      {
        index: 1,
        coder: singleCoderSettings.fileAudit.seedTry.coders[0],
        release: "gemini-4-neon",
        tag: "gbh",
        copy: chain.copyName,
        build: {
          status: "built",
          commit: chain.buildCommit,
          lines: { source: 1, test: 0 },
          sessionId: "b1",
          reason: null,
          rulingFile: null,
          milliseconds: 5_000,
        },
        series: {
          status: "interrupted",
          label: chain.label,
          ending: null,
          commits: chain.fixCommits,
          rounds: 2,
          findingsByRound: [
            { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
            { round: 2, kept: { A: 0, B: 1, C: 0, D: 0 } },
          ],
          lines: { source: 1, test: 0 },
          milliseconds: 20_000,
          reason: null,
        },
        report: null,
        keptCommits: null,
      },
    ],
    report: null,
  })
  const bFinding = {
    ...fixtureFinding,
    location: { kind: "repo-edu", area: "pkg-application", covers: [] },
  }
  const fixBody = [
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fix 3: third fix.",
    "- Burden: unchanged.",
  ].join("\n")

  await f.configure({
    releases: { opus: "claude-opus-5-5" },
    phases: {
      ...f.phases,
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", auditFixture([]), "wf-a"),
          },
        },
        results: {
          claude: [auditFixture([bFinding]), auditFixture([])],
        },
      },
      vet: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", vetFixture("accept"), "wf-v"),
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
                  [seedSource]: "export const create = () => 'wf-fix-3'\n",
                },
                subject: "abh growth-none b1 fix(pkg-application): fix 3",
                body: fixBody,
              },
            ],
            stream: await phaseStream(
              "gemini",
              {
                status: "finished",
                reason: null,
                settling: null,
                closingNote: "Fix 3 landed.",
              },
              "wf-fix",
            ),
          },
        },
      },
      watch: {
        assistants: {
          codex: {
            turns: [
              {
                stream: await phaseStream(
                  "codex",
                  {
                    status: "failed",
                    reason: "Watch session lost connection.",
                    result: null,
                  },
                  "wf-watch-fail",
                ),
                usage: {
                  path: join(f.root, "rollout-wf-watch-fail.jsonl"),
                  text: await recorded("codex-rollout.jsonl"),
                },
              },
              {
                stream: await phaseStream(
                  "codex",
                  watchResultFixture("green", seedName),
                  "wf-watch-ok",
                ),
                usage: {
                  path: join(f.root, "rollout-wf-watch-ok.jsonl"),
                  text: await recorded("codex-rollout.jsonl"),
                },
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
              tryReportFixture([1], { 1: ["r1-f1", "r2-f1", "r3-f1"] }),
              "wf-report",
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
  // Attempt 1: round 3 fix lands, watch fails -> exits 1, landed fix preserved, no watch grade stored.
  assert.equal(
    await runBuild([seedName], {
      settings: singleCoderSettings,
      now: advancingNow,
    }),
    1,
  )
  const failedRecord = await readSeedTryRecord(firstFolder)
  assert.equal(failedRecord?.status, "stopped")
  assert.equal(failedRecord?.chains[0].series.status, "failed")
  assert.equal(failedRecord?.chains[0].series.commits.length, 3)
  const roundsAfterFail = await readSeriesRoundData(
    { roundRoot: chain.tryFolder },
    chain.label,
  )
  assert.equal(roundsAfterFail.length, 3)
  assert.equal(roundsAfterFail[2].status, "failed")
  assert.equal(roundsAfterFail[2].watch, null)
  assert.equal(roundsAfterFail[2].landedCommits.length, 1)

  // Attempt 2: continues settled round 3 without re-running audit/vet/fix, runs fresh watch and finishes.
  assert.equal(
    await runBuild([seedName], {
      settings: singleCoderSettings,
      now: advancingNow,
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const done = await readSeedTryRecord(firstFolder)
  assert.equal(done?.status, "finished")
  assert.equal(done?.chains[0].series.commits.length, 3)
  const finalRounds = await readSeriesRoundData(
    { roundRoot: chain.tryFolder },
    chain.label,
  )
  assert.equal(finalRounds.length, 4)
  assert.deepEqual(finalRounds[2].watch, {
    grade: "green",
    head: done?.chains[0].series.commits[2],
    document: `${chain.label}-03-9-watch.obh.md`,
  })
  const prompts = await f.prompts()
  assert.equal(
    prompts.filter((call) => call.prompt.startsWith("Run the fix phase "))
      .length,
    1,
  )
  assert.equal(
    prompts.filter((call) => call.prompt.startsWith("Run the watch phase "))
      .length,
    2,
  )
})

test("resuming an interrupted build emits building and auditing chain statuses with continues, and a new try sends empty continues", async (t) => {
  const { f, firstFolder, startCommit, runBuild } = await seedTryCliFixture(t)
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
  const storedRecord = await readFileAuditRecords(f.evidenceRoot)
  const storedSeed = storedRecord[seedSource].seeds[0]
  const copyName = seedTryCopyName(seedName, 1)
  await fixtureBuildCopy(
    f.repoRoot,
    seedTryCopyPath(f.repoRoot, copyName),
    startCommit,
    `${seedName}/try-1/build-1`,
  )
  await writeSeedTryRecord(firstFolder, {
    started: "2026-12-20T09:00:00.000Z",
    status: "stopped",
    startCommit,
    seed: {
      source: seedSource,
      name: storedSeed.name,
      scope: storedSeed.scope,
      files: [...storedSeed.files],
      tier: storedSeed.tier,
      rarity: storedSeed.rarity,
      ...(storedSeed.harm === undefined ? {} : { harm: storedSeed.harm }),
      brief: "# Seed brief\n\nFix create result.\n",
    },
    chains: [
      {
        index: 1,
        coder: singleCoderSettings.fileAudit.seedTry.coders[0],
        release: "gemini-4-neon",
        tag: "gbh",
        copy: copyName,
        build: {
          status: "interrupted",
          commit: null,
          lines: null,
          sessionId: "interrupted-build-session",
          reason: null,
          rulingFile: null,
          milliseconds: 12_000,
        },
        series: {
          status: "pending",
          label: null,
          ending: null,
          commits: [],
          rounds: 0,
          findingsByRound: [],
          lines: null,
          milliseconds: 0,
          reason: null,
        },
        report: null,
        keptCommits: null,
      },
    ],
    report: null,
  })
  await f.configure({
    phases: {
      ...f.phases,
      implement: {
        assistants: {
          gemini: {
            commits: [
              {
                repository: "repo-edu",
                file: seedSource,
                content: "export const fixed = true\n",
                subject:
                  "gbh growth-none !B1 redesign(pkg-application): resumed build fix",
              },
            ],
            stream: await phaseStream(
              "gemini",
              finishedPhase,
              "interrupted-build-session",
            ),
          },
        },
      },
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              auditFixture([], "Nothing dropped."),
              "clean-audit",
            ),
          },
        },
      },
      "try-report": {
        assistants: {
          claude: {
            stream: await phaseStream(
              "claude",
              tryReportFixture([1]),
              "resumed-report",
            ),
          },
        },
      },
    },
  })

  const resumedEvents: ViewerEvent[] = []
  assert.equal(
    await runBuild([seedName], {
      settings: singleCoderSettings,
      viewer: {
        emit: (event) => resumedEvents.push(viewerEventSchema.parse(event)),
      },
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const resumedStart = resumedEvents.find(
    (event) => event.type === "run-started",
  )
  assert.ok(resumedStart && resumedStart.type === "run-started")
  assert.deepEqual(resumedStart.continues, [`try-${seedName}-1`])
  const chainStatuses = resumedEvents
    .filter(
      (event): event is Extract<ViewerEvent, { type: "lane-updated" }> =>
        event.type === "lane-updated" && event.laneId === "chain-1",
    )
    .map((event) => event.status)
  assert.deepEqual(chainStatuses, [
    "interrupted",
    "building",
    "built",
    "auditing",
    "finished",
  ])
  const finishedTry = await readSeedTryRecord(firstFolder)
  assert.ok(finishedTry)
  assert.equal(finishedTry.status, "finished")
  assert.equal(
    finishedTry.chains[0].build.sessionId,
    "interrupted-build-session",
  )
  assert.ok(finishedTry.chains[0].build.milliseconds >= 12_000)

  // Starting a new try after a finished try sends empty continues.
  const newTryEvents: ViewerEvent[] = []
  assert.equal(
    await runBuild([seedName], {
      settings: singleCoderSettings,
      viewer: {
        emit: (event) => newTryEvents.push(viewerEventSchema.parse(event)),
      },
    }),
    0,
    [...f.errors, ...f.visible].join("\n"),
  )
  const newTryStart = newTryEvents.find((event) => event.type === "run-started")
  assert.ok(newTryStart && newTryStart.type === "run-started")
  assert.deepEqual(newTryStart.continues, [])
  const secondFolder = seedTryFolder(f.evidenceRoot, seedName, 2)
  assert.ok((await stat(seedTryReportPath(secondFolder))).isFile())
})
