import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import { roundDataFilename, writeRoundData } from "../round-data-files.js"
import {
  cherryPickChainCommits,
  keepSeedTry,
  resolveKeepChain,
} from "../seed-try-keep.js"
import {
  isContinuingSeedTry,
  readSeedTryRecord,
  type SeedTryRecord,
  seedTryCopyPath,
  seedTryFolder,
  seedTryRecordSchema,
  writeSeedTryRecord,
} from "../seed-try-records.js"
import {
  fixtureBuildCopy,
  fixtureRepository,
  fixtureTries,
} from "./git-fixture.js"
import { commitEntry } from "./round-data-fixture.js"

const fileA = "packages/application/src/a.ts"
const fileB = "packages/application/src/b.ts"
const fileUnrelated = "packages/application/src/unrelated.ts"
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

async function keepFixture(t: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "audit-round-seed-keep-")),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  const repoEduRoot = join(root, "repo-edu")
  const evidenceRoot = join(root, "plan-evidence")
  await mkdir(join(repoEduRoot, "packages/application/src"), {
    recursive: true,
  })
  await mkdir(join(evidenceRoot, "active"), { recursive: true })
  await writeFile(join(repoEduRoot, fileA), "export const a = 0\n")
  await writeFile(join(repoEduRoot, fileB), "export const b = 0\n")
  await writeFile(join(repoEduRoot, fileUnrelated), "export const u = 0\n")

  await fixtureRepository(repoEduRoot)
  await git(repoEduRoot, ["add", "--all"])
  await git(repoEduRoot, [
    "commit",
    "-q",
    "-m",
    "gbx growth-none c1 chore(repo): init fixture",
  ])
  const startCommit = await git(repoEduRoot, ["rev-parse", "HEAD"])

  const copy1Name = `repo-edu-try-${seedName}-1`
  const copy2Name = `repo-edu-try-${seedName}-2`
  const copy1Path = seedTryCopyPath(repoEduRoot, copy1Name)
  const copy2Path = seedTryCopyPath(repoEduRoot, copy2Name)

  const triesRoot = await fixtureTries(repoEduRoot)
  await fixtureBuildCopy(
    repoEduRoot,
    copy1Path,
    startCommit,
    `${seedName}/try-1/build-1`,
  )
  await fixtureBuildCopy(
    repoEduRoot,
    copy2Path,
    startCommit,
    `${seedName}/try-1/build-2`,
  )

  // Chain 1 (gemini): build commit changes fileA, fix commit changes fileB.
  const build1Message = [
    `${seedName}/try-1-build-1 gbx growth-none !B1 redesign(pkg-application): fix create result in build 1`,
    "",
    "gemini-4-neon xhigh",
    "",
    "- [B] [area:pkg-application] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Create result: report partial failures.",
    "- Burden: adds error aggregation.",
    "",
    "Seed (as given):",
    `Name: ${seedName}`,
  ].join("\n")
  await writeFile(join(copy1Path, fileA), "export const a = 1\n")
  await git(copy1Path, ["add", fileA])
  await git(copy1Path, ["commit", "-q", "-m", build1Message])
  const build1Sha = await git(copy1Path, ["rev-parse", "HEAD"])
  const series1Label = `commit-${build1Sha.slice(0, 6)}`

  const fix1Message = [
    `${seedName}/try-1-build-1-audit abx growth-none b1 fix(pkg-application): name refused repository`,
    "",
    "audit, vet: claude-opus-5-5 xhigh",
    "fix: gemini-4-neon xhigh",
    "Audit and vet took 3 min.",
    "",
    "- [B] [finding:1] [area:pkg-application] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Missing repo name: include repository.",
    "- Burden: unchanged.",
  ].join("\n")
  await writeFile(join(copy1Path, fileB), "export const b = 1\n")
  await git(copy1Path, ["add", fileB])
  await git(copy1Path, ["commit", "-q", "-m", fix1Message])
  const fix1Sha = await git(copy1Path, ["rev-parse", "HEAD"])

  // Chain 2 (claude): single build commit touching fileA.
  await writeFile(join(copy2Path, fileA), "export const a = 2\n")
  await git(copy2Path, ["add", fileA])
  await git(copy2Path, [
    "commit",
    "-q",
    "-m",
    `${seedName}/try-1-build-2 abx growth-none !B1 redesign(pkg-application): fix create result in build 2`,
  ])
  const build2Sha = await git(copy2Path, ["rev-parse", "HEAD"])
  const series2Label = `commit-${build2Sha.slice(0, 6)}`

  const record: SeedTryRecord = {
    started: "2026-12-09T10:00:00.000Z",
    status: "finished",
    startCommit,
    seed: {
      source: fileA,
      name: seedName,
      scope: "what Create returns and what the groups tab shows for it",
      files: [fileA, fileB],
      tier: "B",
      rarity: "rare",
      harm: "high",
      brief: `Name: ${seedName}`,
    },
    chains: [
      {
        index: 1,
        coder: { assistant: "gemini", model: "gemini-4-neon", effort: "xhigh" },
        release: "gemini-4-neon",
        tag: "gbx",
        copy: copy1Name,
        build: {
          status: "built",
          commit: build1Sha,
          lines: { source: 1, test: 0 },
          sessionId: "b1",
          reason: null,
          rulingFile: null,
          milliseconds: 60_000,
        },
        series: {
          status: "finished",
          label: series1Label,
          ending: "complete",
          commits: [fix1Sha],
          rounds: 2,
          findingsByRound: [
            { round: 1, kept: { A: 0, B: 1, C: 0, D: 0 } },
            { round: 2, kept: { A: 0, B: 0, C: 0, D: 0 } },
          ],
          lines: { source: 2, test: 0 },
          milliseconds: 120_000,
          reason: "Rule 2: stop.",
        },
        report: {
          seedSteps: { wrongResultGone: true, basis: "read", trace: "Fixed." },
          seriousFindings: [],
          productChoices: [],
          beyondScope: [],
          testCases: [],
          untestedFixedParts: [],
        },
        keptCommits: null,
      },
      {
        index: 2,
        coder: { assistant: "claude", model: "opus", effort: "xhigh" },
        release: "claude-opus-5-5",
        tag: "abx",
        copy: copy2Name,
        build: {
          status: "built",
          commit: build2Sha,
          lines: { source: 1, test: 0 },
          sessionId: "b2",
          reason: null,
          rulingFile: null,
          milliseconds: 90_000,
        },
        series: {
          status: "finished",
          label: series2Label,
          ending: "complete",
          commits: [],
          rounds: 1,
          findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
          lines: { source: 1, test: 0 },
          milliseconds: 30_000,
          reason: "Rule 2: stop.",
        },
        report: {
          seedSteps: { wrongResultGone: true, basis: "read", trace: "Fixed." },
          seriousFindings: [],
          productChoices: [],
          beyondScope: [],
          testCases: [],
          untestedFixedParts: [],
        },
        keptCommits: null,
      },
    ],
    report: {
      file: "report.md",
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "xhigh",
      tag: "abx",
      milliseconds: 10_000,
      parts: [
        {
          description: "Partial failure reported",
          states: [
            {
              build: 1,
              afterBuild: "fixed",
              atEnd: "fixed",
              basis: "read",
              note: "",
            },
            {
              build: 2,
              afterBuild: "fixed",
              atEnd: "fixed",
              basis: "read",
              note: "",
            },
          ],
        },
      ],
    },
  }
  const firstFolder = seedTryFolder(evidenceRoot, seedName, 1)
  await writeSeedTryRecord(firstFolder, record)

  return {
    root,
    triesRoot,
    repoEduRoot,
    evidenceRoot,
    firstFolder,
    startCommit,
    copy1Path,
    copy2Path,
    build1Message,
    fix1Message,
    build1Sha,
    fix1Sha,
    build2Sha,
    record,
  }
}

test("resolveKeepChain matches assistant, tags, model, release, full label and build number, refusing ambiguity", async (t) => {
  const f = await keepFixture(t)
  assert.equal(resolveKeepChain(f.record, "gemini").index, 1)
  assert.equal(resolveKeepChain(f.record, "gbx").index, 1)
  assert.equal(resolveKeepChain(f.record, "g").index, 1)
  assert.equal(resolveKeepChain(f.record, "gb").index, 1)
  assert.equal(resolveKeepChain(f.record, "gemini-4-neon").index, 1)
  assert.equal(
    resolveKeepChain(f.record, "gemini gemini-4-neon xhigh").index,
    1,
  )
  assert.equal(resolveKeepChain(f.record, "1").index, 1)

  assert.equal(resolveKeepChain(f.record, "claude").index, 2)
  assert.equal(resolveKeepChain(f.record, "abx").index, 2)
  assert.equal(resolveKeepChain(f.record, "opus").index, 2)
  assert.equal(resolveKeepChain(f.record, "claude-opus-5-5").index, 2)
  assert.equal(resolveKeepChain(f.record, "2").index, 2)

  assert.throws(
    () => resolveKeepChain(f.record, "codex"),
    /No chain matching "codex"/,
  )
  assert.throws(() => resolveKeepChain(f.record, "3"), /No build 3/)

  // Duplicate coder entries require build number disambiguation.
  const duplicate: SeedTryRecord = {
    ...f.record,
    chains: [
      f.record.chains[0],
      {
        ...f.record.chains[1],
        coder: f.record.chains[0].coder,
        release: f.record.chains[0].release,
        tag: f.record.chains[0].tag,
      },
    ],
  }
  assert.throws(
    () => resolveKeepChain(duplicate, "gemini"),
    /matches 2 chains.*build number/,
  )
  assert.equal(resolveKeepChain(duplicate, "1").index, 1)
  assert.equal(resolveKeepChain(duplicate, "2").index, 2)
})

test("keepSeedTry cherry-picks build and fix commits in order keeping messages, records keptCommits, preserves unrelated edits and removes all copies", async (t) => {
  const f = await keepFixture(t)
  // Unrelated unstaged local edit stays intact when kept commits apply cleanly.
  await writeFile(join(f.repoEduRoot, fileUnrelated), "export const u = 99\n")

  const outcome = await keepSeedTry({
    context: { repoEduRoot: f.repoEduRoot, evidenceRoot: f.evidenceRoot },
    seedName,
    coder: "gemini",
  })
  assert.equal(outcome.status, "kept")
  if (outcome.status !== "kept") return
  assert.equal(outcome.chain.index, 1)
  assert.equal(outcome.commits.length, 2)
  assert.equal(outcome.removedCopies, 2)

  // Both commits landed in order with their exact messages preserved.
  const landedShas = (
    await git(f.repoEduRoot, [
      "rev-list",
      "--reverse",
      `${f.startCommit}..HEAD`,
    ])
  ).split("\n")
  assert.deepEqual(
    landedShas,
    outcome.commits.map((commit) => commit.sha),
  )
  assert.equal(
    (
      await git(f.repoEduRoot, ["show", "-s", "--format=%B", landedShas[0]])
    ).trim(),
    f.build1Message,
  )
  assert.equal(
    (
      await git(f.repoEduRoot, ["show", "-s", "--format=%B", landedShas[1]])
    ).trim(),
    f.fix1Message,
  )
  assert.equal(
    await readFile(join(f.repoEduRoot, fileA), "utf8"),
    "export const a = 1\n",
  )
  assert.equal(
    await readFile(join(f.repoEduRoot, fileB), "utf8"),
    "export const b = 1\n",
  )
  assert.equal(
    await readFile(join(f.repoEduRoot, fileUnrelated), "utf8"),
    "export const u = 99\n",
  )

  // try.json records the landed main-checkout SHAs on chain 1 only, and all copies are gone.
  const stored = await readSeedTryRecord(f.firstFolder)
  assert.deepEqual(stored?.chains[0].keptCommits, landedShas)
  assert.equal(stored?.chains[1].keptCommits, null)
  await assert.rejects(stat(f.copy1Path), { code: "ENOENT" })
  await assert.rejects(stat(f.copy2Path), { code: "ENOENT" })
  assert.equal(await git(f.triesRoot, ["rev-parse", "main^2"]), f.fix1Sha)
  assert.equal(await git(f.triesRoot, ["rev-parse", "main^3"]), f.build2Sha)
  assert.equal(
    await git(f.triesRoot, ["for-each-ref", `refs/heads/${seedName}`]),
    "",
  )
  assert.equal(
    await git(f.repoEduRoot, ["for-each-ref", `refs/heads/${seedName}`]),
    "",
  )
  await assert.rejects(git(f.repoEduRoot, ["cat-file", "-t", f.build2Sha]))

  // A second keep on the same try is refused.
  await assert.rejects(
    keepSeedTry({
      context: { repoEduRoot: f.repoEduRoot, evidenceRoot: f.evidenceRoot },
      seedName,
      coder: "claude",
    }),
    /already kept chain 1/,
  )
})

test("keep leaves Repo Edu untouched when the archive checkout or an unarchived branch is missing", async (t) => {
  const f = await keepFixture(t)
  for (const copy of [f.copy1Path, f.copy2Path]) {
    await git(f.triesRoot, ["worktree", "remove", copy])
  }
  const original = join(f.root, "original")
  await rename(f.triesRoot, original)
  const input = {
    context: { repoEduRoot: f.repoEduRoot, evidenceRoot: f.evidenceRoot },
    seedName,
    coder: "claude",
  }
  await assert.rejects(keepSeedTry(input), (error: Error) => {
    assert.match(error.message, /repo-edu-tries/)
    assert.match(error.message, /The report was saved\. No chain was kept\./)
    assert.match(
      error.message,
      /Could not tell whether main already includes create-result\/try-1/,
    )
    assert.match(
      error.message,
      /Rerun: pnpm audit-round file-audit keep create-result 2/,
    )
    assert.doesNotMatch(error.message, /stays local|Push main|file-audit build/)
    return true
  })
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), f.startCommit)
  assert.deepEqual(await readSeedTryRecord(f.firstFolder), f.record)

  await git(f.root, ["clone", "--no-local", original, f.triesRoot])
  assert.equal(
    await git(f.triesRoot, ["for-each-ref", `refs/heads/${seedName}`]),
    "",
  )
  assert.equal(
    await git(f.triesRoot, ["rev-parse", `origin/${seedName}/try-1/build-1`]),
    f.fix1Sha,
  )
  await assert.rejects(
    keepSeedTry(input),
    /Could not archive.*create-result\/try-1/,
  )
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), f.startCommit)
  assert.deepEqual(await readSeedTryRecord(f.firstFolder), f.record)
})

test("keep refuses to archive a sibling branch that lacks its recorded fix", async (t) => {
  const f = await keepFixture(t)
  const main = await git(f.triesRoot, ["rev-parse", "main"])
  const branch = `${seedName}/try-1/build-1`
  // The working folder has the recorded fix, but its original branch does not.
  await git(f.copy1Path, ["switch", "--detach"])
  await git(f.triesRoot, ["branch", "-f", branch, f.build1Sha])
  const keep = () => keepSeedTry({ context: f, seedName, coder: "claude" })
  await assert.rejects(keep(), (error: Error) => {
    assert.match(error.message, /Build 1:/)
    assert.ok(error.message.includes(branch))
    assert.ok(error.message.includes(f.fix1Sha))
    assert.match(
      error.message,
      /Rerun: pnpm audit-round file-audit keep create-result 2/,
    )
    return true
  })
  assert.equal(await git(f.triesRoot, ["rev-parse", "main"]), main)
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), f.startCommit)
  assert.equal(await git(f.copy1Path, ["rev-parse", "HEAD"]), f.fix1Sha)
  assert.deepEqual(await readSeedTryRecord(f.firstFolder), f.record)

  await git(f.triesRoot, ["branch", "-f", branch, f.fix1Sha])
  await git(f.copy1Path, ["switch", branch])
  assert.equal((await keep()).status, "kept")
  assert.equal(await git(f.triesRoot, ["rev-parse", "main^2"]), f.fix1Sha)
})

test("keep requires both recorded fixes when the branch moved between rounds", async (t) => {
  const f = await keepFixture(t)
  const main = await git(f.triesRoot, ["rev-parse", "main"])
  const [first, second] = f.record.chains
  const keep = () => keepSeedTry({ context: f, seedName, coder: "1" })

  // The second fix starts from the build again and changes a different file.
  await git(f.copy1Path, ["reset", "--hard", f.build1Sha])
  await writeFile(join(f.copy1Path, fileUnrelated), "export const u = 2\n")
  await git(f.copy1Path, ["commit", "-am", "Independent second fix"])
  const later = await git(f.copy1Path, ["rev-parse", "HEAD"])
  await writeSeedTryRecord(f.firstFolder, {
    ...f.record,
    chains: [
      { ...first, series: { ...first.series, commits: [f.fix1Sha, later] } },
      second,
    ],
  })

  await assert.rejects(keep(), (error: Error) => {
    assert.ok(error.message.includes(f.fix1Sha), error.message)
    assert.doesNotMatch(error.message, /Push main/)
    return true
  })
  assert.equal(await git(f.triesRoot, ["rev-parse", "main"]), main)
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), f.startCommit)

  await git(f.copy1Path, ["merge", "--no-edit", f.fix1Sha])
  assert.equal((await keep()).status, "kept")
  assert.equal(
    await git(f.repoEduRoot, [
      "log",
      "--reverse",
      "--format=%s",
      `${f.startCommit}..HEAD`,
    ]),
    [
      f.build1Message.split("\n")[0],
      f.fix1Message.split("\n")[0],
      "Independent second fix",
    ].join("\n"),
  )
  assert.equal(await git(f.triesRoot, ["rev-parse", "main^2^1"]), later)
  assert.equal(await git(f.triesRoot, ["rev-parse", "main^2^2"]), f.fix1Sha)
})

test("early keep includes a fix saved by the round before a failed Git read left try.json behind", async (t) => {
  const f = await keepFixture(t)
  const [first, second] = f.record.chains
  const { label } = first.series
  assert.ok(label)
  const data = join(f.firstFolder, roundDataFilename(label, "series"))
  const audit = `${seedName}/try-1-build-1-audit abx`
  await git(f.copy1Path, [
    "commit",
    "--allow-empty",
    "-m",
    `${audit} clean: no findings`,
  ])
  const clean = await git(f.copy1Path, ["rev-parse", "HEAD"])
  await writeFile(join(f.copy1Path, fileB), "export const b = 2\n")
  await git(f.copy1Path, [
    "commit",
    "-am",
    `${audit} growth-none b1 fix(pkg-application): second fix`,
  ])
  const latest = await git(f.copy1Path, ["rev-parse", "HEAD"])
  for (const [index, sha] of [f.fix1Sha, clean, latest].entries()) {
    writeRoundData(data, {
      ...commitEntry(label, index + 1),
      commits: [{ repository: "repo-edu", sha }],
    })
  }

  // The line count failed after round 3. Only the first two rounds reached try.json.
  await writeSeedTryRecord(f.firstFolder, {
    ...f.record,
    status: "stopped",
    report: null,
    chains: [
      {
        ...first,
        report: null,
        series: {
          ...first.series,
          status: "in-progress",
          ending: null,
          reason: null,
        },
      },
      { ...second, report: null },
    ],
  })

  const kept = await keepSeedTry({ context: f, seedName, coder: "1" })
  assert.equal(kept.status, "kept")
  assert.equal(
    await readFile(join(f.repoEduRoot, fileB), "utf8"),
    "export const b = 2\n",
  )
  const landed = (
    await git(f.repoEduRoot, [
      "rev-list",
      "--reverse",
      `${f.startCommit}..HEAD`,
    ])
  ).split("\n")
  assert.equal(landed.length, 3)
  const stored = await readSeedTryRecord(f.firstFolder)
  assert.deepEqual(stored?.chains[0].series.commits, [f.fix1Sha, latest])
  assert.deepEqual(stored?.chains[0].keptCommits, landed)
  assert.equal(await git(f.triesRoot, ["rev-parse", "main^2^"]), clean)
})

test("early keep waits for a detached audit fix that the stopped chain did not record", async (t) => {
  const f = await keepFixture(t)
  const main = await git(f.triesRoot, ["rev-parse", "main"])
  const [first, second] = f.record.chains
  const keep = () => keepSeedTry({ context: f, seedName, coder: "2" })
  await git(f.copy1Path, ["switch", "--detach"])
  await writeFile(join(f.copy1Path, fileB), "export const b = 2\n")
  await git(f.copy1Path, ["commit", "-am", "Audit fix before a failed read"])
  const detached = await git(f.copy1Path, ["rev-parse", "HEAD"])
  await writeSeedTryRecord(f.firstFolder, {
    ...f.record,
    status: "stopped",
    report: null,
    chains: [
      {
        ...first,
        report: null,
        series: {
          ...first.series,
          status: "failed",
          ending: null,
          reason: "Could not read the fix commits.",
        },
      },
      { ...second, report: null },
    ],
  })

  await assert.rejects(keep(), (error: Error) => {
    assert.ok(error.message.includes(detached), error.message)
    assert.match(error.message, /Chain 2 is already in Repo Edu.*stays local/)
    assert.doesNotMatch(error.message, /Push main/)
    return true
  })
  assert.equal(await git(f.triesRoot, ["rev-parse", "main"]), main)
  assert.equal(await git(f.copy1Path, ["rev-parse", "HEAD"]), detached)
  const kept = await git(f.repoEduRoot, ["rev-parse", "HEAD"])

  await git(f.copy1Path, [
    "switch",
    "-C",
    `${seedName}/try-1/build-1`,
    detached,
  ])
  assert.equal((await keep()).status, "kept")
  assert.equal(await git(f.triesRoot, ["rev-parse", "main^2"]), detached)
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), kept)
})

test("keepSeedTry rolls back completely when commits conflict after HEAD moved on", async (t) => {
  const f = await keepFixture(t)
  // Advance main HEAD on fileB so commit 1 (fileA) applies cleanly and commit 2 (fileB) conflicts!
  await writeFile(join(f.repoEduRoot, fileB), "export const b = 999\n")
  await git(f.repoEduRoot, ["add", fileB])
  await git(f.repoEduRoot, [
    "commit",
    "-q",
    "-m",
    "gbx growth-none c1 fix(pkg-application): conflicting edit on main",
  ])
  const movedHead = await git(f.repoEduRoot, ["rev-parse", "HEAD"])

  const outcome = await keepSeedTry({
    context: { repoEduRoot: f.repoEduRoot, evidenceRoot: f.evidenceRoot },
    seedName,
    coder: "gemini",
  })
  assert.equal(outcome.status, "failed")
  if (outcome.status !== "failed") return
  assert.match(outcome.gitMessage, /could not apply/i)

  // Nothing landed: HEAD is back at movedHead, fileA is reverted, no sequencer remains, copies stay.
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), movedHead)
  assert.equal(
    await readFile(join(f.repoEduRoot, fileA), "utf8"),
    "export const a = 0\n",
  )
  assert.equal(
    await readFile(join(f.repoEduRoot, fileB), "utf8"),
    "export const b = 999\n",
  )
  await assert.rejects(stat(join(f.repoEduRoot, ".git/CHERRY_PICK_HEAD")), {
    code: "ENOENT",
  })
  await assert.rejects(stat(join(f.repoEduRoot, ".git/sequencer")), {
    code: "ENOENT",
  })
  assert.ok((await stat(f.copy1Path)).isDirectory())
  assert.ok((await stat(f.copy2Path)).isDirectory())
  const stored = await readSeedTryRecord(f.firstFolder)
  assert.equal(stored?.chains[0].keptCommits, null)
})

test("keepSeedTry lands nothing and preserves both unstaged and staged local edits on touched files", async (t) => {
  const f = await keepFixture(t)

  // Case 1: unstaged modification to fileB (touched by the SECOND commit of chain 1!).
  await writeFile(
    join(f.repoEduRoot, fileB),
    "export const b = 'local-dirty'\n",
  )
  const unstaged = await keepSeedTry({
    context: { repoEduRoot: f.repoEduRoot, evidenceRoot: f.evidenceRoot },
    seedName,
    coder: "gemini",
  })
  assert.equal(unstaged.status, "failed")
  if (unstaged.status !== "failed") return
  assert.match(unstaged.gitMessage, /local changes.*overwritten/i)
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), f.startCommit)
  assert.equal(
    await readFile(join(f.repoEduRoot, fileA), "utf8"),
    "export const a = 0\n",
  )
  assert.equal(
    await readFile(join(f.repoEduRoot, fileB), "utf8"),
    "export const b = 'local-dirty'\n",
  )
  await assert.rejects(stat(join(f.repoEduRoot, ".git/sequencer")), {
    code: "ENOENT",
  })

  // Case 2: staged modification to fileB (must NOT be wiped by cherry-pick --abort!).
  await git(f.repoEduRoot, ["add", fileB])
  const staged = await keepSeedTry({
    context: { repoEduRoot: f.repoEduRoot, evidenceRoot: f.evidenceRoot },
    seedName,
    coder: "gemini",
  })
  assert.equal(staged.status, "failed")
  if (staged.status !== "failed") return
  assert.match(staged.gitMessage, /local changes.*overwritten/i)
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), f.startCommit)
  assert.equal(
    await readFile(join(f.repoEduRoot, fileB), "utf8"),
    "export const b = 'local-dirty'\n",
  )
  assert.equal(
    await git(f.repoEduRoot, ["diff", "--cached", "--name-only"]),
    fileB,
  )
  await assert.rejects(stat(join(f.repoEduRoot, ".git/sequencer")), {
    code: "ENOENT",
  })
  assert.ok((await stat(f.copy1Path)).isDirectory())
})

test("keepSeedTry keeps a chain whose series stopped before finishing and refuses a try that is still running", async (t) => {
  for (const status of ["red-watch", "interrupted"] as const) {
    const f = await keepFixture(t)
    const [chain1, chain2] = f.record.chains
    const stopped: SeedTryRecord = {
      ...f.record,
      status: "stopped",
      report: null,
      chains: [
        {
          ...chain1,
          report: null,
          series: {
            ...chain1.series,
            status,
            ending: null,
            reason: null,
            ...(status === "red-watch"
              ? { watchFile: `${chain1.series.label}-02-9-watch.abx.md` }
              : {}),
          },
        },
        { ...chain2, report: null },
      ],
    }
    await writeSeedTryRecord(f.firstFolder, stopped)

    const kept = await keepSeedTry({
      context: { repoEduRoot: f.repoEduRoot, evidenceRoot: f.evidenceRoot },
      seedName,
      coder: "1",
    })
    assert.equal(kept.status, "kept", status)
    if (kept.status !== "kept") return

    // The build and the fix landed so far reach Repo Edu, and both copies are gone.
    assert.equal(kept.commits.length, 2)
    assert.equal(
      await readFile(join(f.repoEduRoot, fileA), "utf8"),
      "export const a = 1\n",
    )
    assert.equal(
      await readFile(join(f.repoEduRoot, fileB), "utf8"),
      "export const b = 1\n",
    )
    await assert.rejects(stat(f.copy1Path), { code: "ENOENT" })
    await assert.rejects(stat(f.copy2Path), { code: "ENOENT" })

    // The record keeps the stopped state, and a later build no longer continues this try.
    const stored = await readSeedTryRecord(f.firstFolder)
    assert.equal(stored?.status, "stopped")
    assert.equal(stored?.chains[0].series.status, status)
    assert.equal(stored?.chains[0].keptCommits?.length, 2)
    assert.equal(isContinuingSeedTry(stored), false)
  }

  // A try whose run is still working is refused before anything lands.
  const f = await keepFixture(t)
  const [chain1, chain2] = f.record.chains
  await writeSeedTryRecord(f.firstFolder, {
    ...f.record,
    status: "in-progress",
    report: null,
    chains: [
      { ...chain1, report: null },
      {
        ...chain2,
        report: null,
        series: {
          ...chain2.series,
          status: "in-progress",
          ending: null,
          reason: null,
        },
      },
    ],
  })
  await assert.rejects(
    keepSeedTry({
      context: { repoEduRoot: f.repoEduRoot, evidenceRoot: f.evidenceRoot },
      seedName,
      coder: "1",
    }),
    /Try of create-result is still running/,
  )
  assert.equal(await git(f.repoEduRoot, ["rev-parse", "HEAD"]), f.startCommit)
  assert.ok((await stat(f.copy1Path)).isDirectory())
  assert.ok((await stat(f.copy2Path)).isDirectory())
})

test("seedTryRecordSchema rejects multiple kept chains or mismatched kept commit counts, and cherryPickChainCommits leaves pre-existing cherry-picks untouched", async (t) => {
  const f = await keepFixture(t)
  const sha = "a".repeat(40)
  const sha2 = "b".repeat(40)

  // Two chains with keptCommits is invalid.
  assert.throws(
    () =>
      seedTryRecordSchema.parse({
        ...f.record,
        chains: [
          { ...f.record.chains[0], keptCommits: [sha, sha2] },
          { ...f.record.chains[1], keptCommits: [sha] },
        ],
      }),
    /At most one chain/,
  )

  // Mismatched commit count (chain 1 has build + 1 fix = 2 commits).
  assert.throws(
    () =>
      seedTryRecordSchema.parse({
        ...f.record,
        chains: [{ ...f.record.chains[0], keptCommits: [sha] }],
      }),
    /Kept commit count \(1\) must match.*\(2\)/,
  )

  // Kept commits need a landed build, whatever state the chain's series is in.
  assert.throws(
    () =>
      seedTryRecordSchema.parse({
        ...f.record,
        status: "stopped",
        report: null,
        chains: [
          {
            ...f.record.chains[0],
            report: null,
            build: {
              ...f.record.chains[0].build,
              status: "failed",
              commit: null,
              lines: null,
              reason: "Build failed.",
            },
            keptCommits: [sha, sha2],
          },
          { ...f.record.chains[1], report: null },
        ],
      }),
    /Only a chain with a landed build may record kept commits/,
  )

  // Pre-existing cherry-pick state is NOT aborted by cherryPickChainCommits.
  await git(f.repoEduRoot, ["fetch", f.triesRoot, f.build2Sha, f.build1Sha])
  await writeFile(join(f.repoEduRoot, fileA), "export const a = 777\n")
  await git(f.repoEduRoot, ["add", fileA])
  await git(f.repoEduRoot, [
    "commit",
    "-q",
    "-m",
    "gbx growth-none c1 fix(pkg-application): conflict for pre-existing cherry-pick",
  ])
  await execa("git", ["cherry-pick", f.build2Sha], {
    cwd: f.repoEduRoot,
    reject: false,
  })
  assert.ok((await stat(join(f.repoEduRoot, ".git/CHERRY_PICK_HEAD"))).isFile())
  const blocked = await cherryPickChainCommits(f.repoEduRoot, [f.build1Sha])
  assert.equal(blocked.ok, false)
  // Pre-existing CHERRY_PICK_HEAD was preserved rather than aborted.
  assert.ok((await stat(join(f.repoEduRoot, ".git/CHERRY_PICK_HEAD"))).isFile())
})

test("keepSeedTry moves a stopped sibling chain's handoff from active/ into the try folder and leaves unrelated files untouched", async (t) => {
  const f = await keepFixture(t)
  const activeDir = join(f.evidenceRoot, "active")
  const tryDir = f.firstFolder
  const stoppedChainLabel = f.record.chains[1].series.label as string

  // Mark chain 2 as stopped (awaiting-ruling) after round 1 wrote a handoff into active/.
  const stoppedRecord: SeedTryRecord = {
    ...f.record,
    status: "stopped",
    report: null,
    chains: [
      { ...f.record.chains[0], report: null },
      {
        ...f.record.chains[1],
        report: null,
        series: {
          ...f.record.chains[1].series,
          status: "awaiting-ruling",
          ending: null,
          reason: null,
        },
      },
    ],
  }
  await writeSeedTryRecord(f.firstFolder, stoppedRecord)

  const stoppedHandoff = `${stoppedChainLabel}-handoff.abcdef.md`
  const unrelatedHandoff = "commit-999999-handoff.123456.md"
  await writeFile(
    join(activeDir, stoppedHandoff),
    `${stoppedChainLabel}\nStopped chain handoff.\n`,
  )
  await writeFile(join(activeDir, unrelatedHandoff), "other try\n")

  // A failed keep leaves the stopped chain's handoff in active/.
  await writeFile(join(f.repoEduRoot, fileB), "export const b = 'dirty'\n")
  const failed = await keepSeedTry({
    context: {
      repoEduRoot: f.repoEduRoot,
      evidenceRoot: f.evidenceRoot,
      roundRoot: activeDir,
    },
    seedName,
    coder: "gemini",
  })
  assert.equal(failed.status, "failed")
  assert.deepEqual(
    (await readdir(activeDir)).sort(),
    [unrelatedHandoff, stoppedHandoff].sort(),
  )

  // Once local edit is cleared, keeping chain 1 moves chain 2's handoff into the try folder.
  await writeFile(join(f.repoEduRoot, fileB), "export const b = 0\n")
  const kept = await keepSeedTry({
    context: {
      repoEduRoot: f.repoEduRoot,
      evidenceRoot: f.evidenceRoot,
      roundRoot: activeDir,
    },
    seedName,
    coder: "gemini",
  })
  assert.equal(kept.status, "kept")
  assert.equal(
    await readFile(join(tryDir, stoppedHandoff), "utf8"),
    `${stoppedChainLabel}\nStopped chain handoff.\n`,
  )
  assert.deepEqual(await readdir(activeDir), [unrelatedHandoff])
})
