import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import type { CommitMergeRoundData, CommitRoundData } from "../round-data.js"
import { roundDataFilename, writeRoundEntries } from "../round-data-files.js"
import { seriesArchiveFolder } from "../round-paths.js"
import { runCommand, singleAuditorSettings } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { auditFixture, fixtureFinding, roundFixture } from "./round-fixture.js"

test("a commit series keeps its label while a selective re-read reads the original commits and landed fix", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    "b",
    false,
    "repo-edu",
    false,
    true,
  )
  await commitFixture(f.repoRoot, "Unrelated middle commit")
  await commitFixture(f.repoRoot, "Original newest commit")
  const original = await Promise.all(
    ["HEAD~2", "HEAD"].map(
      async (revision) =>
        (await execa("git", ["rev-parse", revision], { cwd: f.repoRoot }))
          .stdout,
    ),
  )
  const omitted = (
    await execa("git", ["rev-parse", "HEAD~1"], { cwd: f.repoRoot })
  ).stdout
  const label = `commit-${original[0].slice(0, 6)}..${original[1].slice(0, 6)}`
  const manualSubject =
    "obh growth-none c1 fix(audit-round): unrelated hand-run correction"
  const bugReport = auditFixture([
    {
      ...fixtureFinding,
      tier: "B",
      location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
    },
  ])
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          codex: [bugReport, auditFixture()],
          claude: auditFixture(),
        },
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            ...((f.phases.fix as { commits: Record<string, unknown>[] })
              .commits[0] ?? {}),
            body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix the bug.",
          },
          {
            cwd: f.repoRoot,
            subject: manualSubject,
            body: "gpt-5.6-sol high",
            roundStamp: false,
          },
        ],
      },
    },
  })

  let clockOffsetMs = 10_000
  const now = () => {
    clockOffsetMs += 5_000
    return Date.now() + clockOffsetMs
  }
  assert.equal(
    await runCommand(
      ["round-commits", "HEAD-2", "HEAD", "--no-watch"],
      f.runtime,
      { ...f.options, now },
    ),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )

  const prompts = await f.prompts()
  const audits = prompts.filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  // Round 1 runs codex and claude in parallel; codex found B so round 2 re-reads codex solo.
  assert.equal(audits.length, 3)
  assert.deepEqual(
    audits
      .slice(0, 2)
      .map((call) => call.assistant)
      .toSorted(),
    ["claude", "codex"],
  )
  assert.equal(audits[2].assistant, "codex")
  // The round hands its full opening to the hook, so its fix gets that opening
  // and the hand-run commit beside it stays outside the round.
  const fixes = prompts.filter((call) =>
    call.prompt.startsWith("Run the fix phase "),
  )
  assert.equal(fixes.length, 1)
  assert.deepEqual(
    [...new Set(fixes.map((call) => call.form))],
    [`${label}/commit-audit`],
  )
  const fixSubjects = (
    await execa("git", ["log", "--format=%s", "--grep", "/commit-audit "], {
      cwd: f.repoRoot,
    })
  ).stdout.split("\n")
  assert.ok(
    fixSubjects.includes(
      `${label}/commit-audit oth growth-none b1 fix(audit-round): fixture`,
    ),
    fixSubjects.join("\n"),
  )
  const secondArguments = /^Phase arguments \(JSON array\): (.+)$/m.exec(
    audits[2].prompt,
  )
  assert.ok(secondArguments)
  const [, secondGroup] = JSON.parse(secondArguments[1]) as [
    string,
    {
      commits: string[]
      originalCommits: string[]
      references: string[]
      startingHead: string
    },
  ]
  assert.equal(secondGroup.commits.length, 3)
  assert.deepEqual(secondGroup.commits.slice(0, 2), original)
  assert.deepEqual(secondGroup.originalCommits, original)
  assert.equal(secondGroup.commits.includes(omitted), false)
  const manual = (
    await execa(
      "git",
      ["log", "--reverse", "--format=%H", "--grep", manualSubject],
      { cwd: f.repoRoot },
    )
  ).stdout.split("\n")
  assert.equal(manual.length, 1)
  assert.ok(manual.every((commit) => !secondGroup.commits.includes(commit)))
  assert.deepEqual(secondGroup.references, secondGroup.commits)
  assert.equal(secondGroup.startingHead, manual[0])

  const data = JSON.parse(
    await readFile(
      join(seriesArchiveFolder(f.evidenceRoot, label), `${label}-rounds.json`),
      "utf8",
    ),
  ) as {
    rounds: {
      round: number
      target: string
      originalGroups: { commits: string[] }[]
      groups: { commits: string[] }[]
    }[]
  }
  assert.deepEqual(
    data.rounds.map((entry) => [entry.round, entry.target]),
    [
      [1, label],
      [1, label],
      [2, label],
    ],
  )
  assert.deepEqual(data.rounds[2].originalGroups[0].commits, original)
  assert.deepEqual(data.rounds[2].groups[0].commits, secondGroup.commits)
})

test("a commit series keeps its clean record out of the next round's audited set", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  const original = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout
  const label = `commit-${original.slice(0, 6)}`

  assert.equal(
    await runCommand(["round-commits", "HEAD", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  assert.equal(
    await runCommand(["round-commits", original, "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )

  const data = JSON.parse(
    await readFile(
      join(seriesArchiveFolder(f.evidenceRoot, label), `${label}-rounds.json`),
      "utf8",
    ),
  ) as {
    rounds: {
      commits: { sha: string }[]
      groups: { commits: string[] }[]
    }[]
  }
  assert.equal(data.rounds.length, 2)
  const clean = data.rounds[0].commits.map((commit) => commit.sha)
  assert.equal(clean.length, 1)
  assert.match(
    (
      await execa("git", ["show", "-s", "--format=%s", clean[0]], {
        cwd: f.repoRoot,
      })
    ).stdout,
    new RegExp(`^${label}/commit-audit [ao][btu][lmhx] clean: `),
  )
  // The second auditor reads the original commit alone, at the head that
  // holds the first round's clean record.
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 2)
  const secondArguments = /^Phase arguments \(JSON array\): (.+)$/m.exec(
    audits[1].prompt,
  )
  assert.ok(secondArguments)
  const [, secondGroup] = JSON.parse(secondArguments[1]) as [
    string,
    { commits: string[]; startingHead: string },
  ]
  assert.deepEqual(secondGroup.commits, [original])
  assert.equal(secondGroup.startingHead, clean[0])
  assert.deepEqual(data.rounds[1].groups[0].commits, [original])
})

test("a rerun starts with fixes retained by the same commit-series label", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    "c",
    false,
    "repo-edu",
    false,
    true,
  )
  await commitFixture(f.repoRoot, "Original newest commit")
  const original = await Promise.all(
    ["HEAD~1", "HEAD"].map(
      async (revision) =>
        (await execa("git", ["rev-parse", revision], { cwd: f.repoRoot }))
          .stdout,
    ),
  )
  const label = `commit-${original[0].slice(0, 6)}..${original[1].slice(0, 6)}`
  for (const expected of ["Rule 2", "Rule 2"]) {
    assert.equal(
      await runCommand(
        ["round-commits", ...original, "--no-watch"],
        f.runtime,
        {
          ...f.options,
          settings: singleAuditorSettings,
        },
      ),
      0,
      `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
    )
    // The archive line follows the series' stop.
    assert.match(f.visible.at(-2) ?? "", new RegExp(expected))
    assert.match(f.visible.at(-1) ?? "", new RegExp(`^Moved .* of ${label} `))
  }

  const data = JSON.parse(
    await readFile(
      join(seriesArchiveFolder(f.evidenceRoot, label), `${label}-rounds.json`),
      "utf8",
    ),
  ) as {
    rounds: { commits: { repository: string; sha: string }[] }[]
  }
  const retainedFix = data.rounds[0].commits[0]
  assert.ok(retainedFix)
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 2)
  const secondArguments = /^Phase arguments \(JSON array\): (.+)$/m.exec(
    audits[1].prompt,
  )
  assert.ok(secondArguments)
  const [, secondGroup] = JSON.parse(secondArguments[1]) as [
    string,
    { commits: string[]; originalCommits: string[] },
  ]
  assert.deepEqual(secondGroup.originalCommits, original)
  assert.deepEqual(secondGroup.commits, [...original, retainedFix.sha])
})

test("a commit series advances retainedCommits from landedCommits on a multi-lane round", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  const original = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout
  const label = `commit-${original.slice(0, 6)}`
  await commitFixture(
    f.repoRoot,
    `${label}/commit-audit abh growth-none c1 fix(audit-round): prior multi-lane fix`,
  )
  const retainedFix = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout

  const group = {
    repository: "repo-edu" as const,
    commits: [original],
    startingHead: original,
  }
  const finding = {
    number: 1,
    title: "Prior finding",
    tier: "C" as const,
    reach: "developer" as const,
    rarity: "ordinary" as const,
    complexity: "none" as const,
    growthPattern: "none",
    location: {
      kind: "repo-edu" as const,
      area: "tool-audit-round",
      covers: [],
    },
    reviews: [],
    outcome: "kept" as const,
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  }
  const lane1: CommitRoundData = {
    target: label,
    round: 1,
    tag: "obh",
    started: "2026-12-13T10:00:00.000Z",
    status: "finished",
    auditorIndex: 1,
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5", effort: "high" },
      ],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "high",
      chosenBy: "settings",
    },
    phases: [],
    commits: [{ repository: "repo-edu", sha: retainedFix }],
    findings: [finding],
    judge: null,
    originalGroups: [group],
    groups: [group],
    judgedRepos: ["repo-edu"],
  }
  const lane2: CommitRoundData = {
    ...lane1,
    tag: "abh",
    auditorIndex: 2,
    auditor: {
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      chosenBy: "settings",
    },
  }
  const merge: CommitMergeRoundData = {
    entryKind: "merge",
    target: label,
    round: 1,
    tag: "abh",
    started: lane1.started,
    status: "finished",
    judgedRepos: ["repo-edu"],
    settings: {
      merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
      fix: lane1.settings.fix,
    },
    merger: { assistant: "claude", model: "claude-opus-5", effort: "high" },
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
        reason: "Same C issue.",
      },
    ],
    findings: [finding],
    commits: [{ repository: "repo-edu", sha: retainedFix }],
    judge: { answer: "stop", reason: "Prior round converged." },
  }
  await writeFile(join(f.roundRoot, `${label}-01-0-claim.md`), "")
  writeRoundEntries(join(f.roundRoot, roundDataFilename(label, "series")), [
    lane1,
    lane2,
    merge,
  ])

  assert.equal(
    await runCommand(["round-commits", original, "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )

  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 1)
  const auditArgs = /^Phase arguments \(JSON array\): (.+)$/m.exec(
    audits[0].prompt,
  )
  assert.ok(auditArgs)
  const [, auditedGroup] = JSON.parse(auditArgs[1]) as [
    string,
    { commits: string[]; originalCommits: string[] },
  ]
  assert.deepEqual(auditedGroup.originalCommits, [original])
  assert.deepEqual(auditedGroup.commits, [original, retainedFix])
})
