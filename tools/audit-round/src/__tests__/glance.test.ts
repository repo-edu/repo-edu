import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { computeChainEpisode } from "../episode.js"
import { type LogCommit, readLog } from "../episode-log.js"
import { formatChainWatchEvidence } from "../episode-watch-evidence.js"
import {
  chainGlanceDecision,
  glanceDecision as decide,
  latestChainWatch,
  readWatchRecord,
  readWatchRecords,
  runChainGlance,
  runGlance,
  writeWatchRecord,
} from "../glance.js"
import type { CommitMergeRoundData, CommitRoundData } from "../round-data.js"
import { groupRoundEntries, writeRoundEntries } from "../round-data-files.js"
import { reviewedRoundFindings } from "../round-data-findings.js"
import type { Repository } from "../subject.js"
import {
  areas,
  bullet,
  commit,
  correction,
  episode,
  history,
  ratings,
} from "./episode-fixture.js"
import { commitFixture } from "./git-fixture.js"
import {
  commitEntry,
  measured,
  reportFinding,
  settings,
} from "./round-data-fixture.js"
import { roundGrammarExamples } from "./round-grammar.js"

const glanceDecision = (
  log: readonly LogCommit[],
  records: Readonly<Record<string, unknown>> | null,
  repository: Repository,
) => decide(episode(log, repository), records)
const record = (
  grade: "green" | "amber" | "red",
  head = "c00001",
  repository = "repo-edu",
) => ({
  example: {
    heads: {
      "repo-edu": repository === "repo-edu" ? head : "repo0001",
      plan: repository === "plan" ? head : "plan0001",
    },
    grade,
    written: "2026-09-20",
  },
})

test("the runner grammar's watch examples require both repository heads", () => {
  for (const example of roundGrammarExamples("watch/")) {
    if (example.outcome === "parsed") {
      assert.deepEqual(readWatchRecord(example.source, "example").heads, {
        "repo-edu": "def456",
        plan: "abc123",
      })
    } else {
      assert.throws(
        () => readWatchRecord(example.source, "example"),
        (error: unknown) =>
          error instanceof Error && error.message === example.refusal,
        example.id,
      )
    }
  }
})

test("missing, invalid and former watch records read green from the episode's anchor", () => {
  for (const records of [
    null,
    {},
    {
      example: {
        heads: { plan: "c00001" },
        grade: "green",
        written: "2026-09-20",
      },
    },
    { example: { sha: "c00001", grade: "green", horizon: 4, written: "x" } },
    { example: { ...record("amber").example, horizon: 6 } },
  ]) {
    const decision = glanceDecision(history(), records, "repo-edu")
    assert.equal(decision.due, false)
    assert.match(
      decision.text,
      /has no watch record for repo-edu; it reads green from its anchor\. No A–C audit correction commits since\. No area reached the green limit of 3/,
    )
  }
  const stale = glanceDecision(history(), record("red", "deadbeef"), "repo-edu")
  assert.equal(stale.due, false)
  assert.match(
    stale.text,
    /recorded red at deadbeef, which is not on HEAD's history; it reads green from its anchor/,
  )
})

test("without a record plan audits count from the earliest stem commit", () => {
  const before = {
    ...correction(),
    subject: "ath growth-none c1 fix(x): before the episode",
  }
  const two = history(correction(), correction())
  assert.equal(glanceDecision(two, null, "repo-edu").due, false)
  const three = history(correction(), correction(), correction())
  const decision = glanceDecision(three, null, "repo-edu")
  assert.equal(decision.due, true)
  assert.match(decision.text, /area:area-a 3.*green limit of 3\./)
  // A correction older than the episode's first stem commit is outside it.
  const older = [...two, { ...before, sha: "c00000" }]
  assert.equal(glanceDecision(older, null, "repo-edu").due, false)
  assert.match(glanceDecision(older, null, "repo-edu").text, /area:area-a 2/)
  // Unstemmed history contains no audit corrections for a plan.
  const bare = three.map(({ sha }) => ({
    ...correction(),
    sha,
    subject: "ath growth-none c1 fix(x): correction",
  }))
  assert.equal(glanceDecision(bare, null, "repo-edu").due, false)
})

test("green requires three correction commits in one area; amber and red require two", () => {
  for (const [grade, limit] of [
    ["green", 3],
    ["amber", 2],
    ["red", 2],
  ] as const) {
    for (const count of [limit - 1, limit, limit + 1]) {
      const decision = glanceDecision(
        history(...Array.from({ length: count }, () => correction())),
        record(grade),
        "repo-edu",
      )
      assert.equal(decision.due, count >= limit)
      assert.ok(decision.text.includes(`area:area-a ${count}`))
      assert.ok(decision.text.includes(`${grade} limit of ${limit}`))
    }
  }
})

test("corrections in separate areas never add together", () => {
  const decision = glanceDecision(
    history(...["a", "b", "c", "d", "e"].map((area) => correction(area))),
    record("green"),
    "repo-edu",
  )
  assert.equal(decision.due, false)
})

test("D-only work, clean records, deferrals, steps and empty commits do not advance counts", () => {
  const skipped = [
    commit("example/impl-audit-1 ath growth-none D2d1 docs(x): polish"),
    commit("example/impl-audit-1 ath clean: clear"),
    commit("example/impl-audit-1 ath B1: deferred"),
    commit("example/impl-2 ath feat(x): step"),
    commit("example/implemented ath: finished"),
    commit("ath growth-none d1 fix(x): polish"),
    { ...correction(), files: [] },
    commit("c1 fix(x): older subject", "- [C] [area:area-a] Old grammar."),
  ]
  assert.equal(
    glanceDecision(
      history(...skipped, ...skipped, correction()),
      record("amber"),
      "repo-edu",
    ).due,
    false,
  )
})

test("mixed tiers count only areas with A-C corrections, once per commit", () => {
  const mixed = commit(
    "example/impl-audit-1 ath growth-none C2d1 fix(x): mixed corrections",
    [bullet(), bullet(), bullet("area:area-b", "D")].join("\n"),
  )
  const decision = glanceDecision(
    history(mixed, correction("area-b")),
    record("amber"),
    "repo-edu",
  )
  assert.equal(decision.due, false)
  assert.match(decision.text, /area:area-a 1, area:area-b 1/)
  assert.equal(
    glanceDecision(
      history(mixed, correction("area-a")),
      record("amber"),
      "repo-edu",
    ).due,
    true,
  )
})

test("a commit can correct two areas without merging their counts", () => {
  const mixed = commit(
    "example/impl-audit-1 ath growth-none c2 fix(x): two areas",
    [bullet(), bullet("area:area-b")].join("\n"),
  )
  assert.equal(
    glanceDecision(
      history(mixed, correction("area-b")),
      record("amber"),
      "repo-edu",
    ).due,
    true,
  )
})

test("severity, reach and growth have no early trigger; both cases count", () => {
  const severe = commit(
    "example/impl-audit-1 ath growth-none A1 redesign(x): proper correction",
    bullet("area:area-a", "A"),
  )
  assert.equal(
    glanceDecision(history(severe), record("green"), "repo-edu").due,
    false,
  )
  const b = correction("area-a", "!B1", "B")
  assert.equal(
    glanceDecision(history(b, b), record("green"), "repo-edu").due,
    false,
  )
  const growth = {
    ...correction(),
    subject:
      "example/impl-audit-1 ath growth-high c1 redesign(x): correct the owner",
  }
  assert.equal(
    glanceDecision(history(growth, growth), record("green"), "repo-edu").due,
    false,
  )
  assert.equal(
    glanceDecision(history(severe, correction()), record("amber"), "repo-edu")
      .due,
    true,
  )
})

test("only plan audit corrections after the saved head count", () => {
  const offPlan = {
    ...correction(),
    subject: "ath growth-none c1 fix(x): rework",
  }
  const outside = {
    ...correction(),
    subject: "ath growth-none c1 fix(y): outside",
    files: ["src/other.ts"],
  }
  const log = history(offPlan, outside, correction(), correction())
  assert.equal(
    glanceDecision(log, record("amber", "c00003"), "repo-edu").due,
    false,
  )
  assert.equal(glanceDecision(log, record("amber"), "repo-edu").due, true)
  assert.match(
    glanceDecision(log, record("amber"), "repo-edu").text,
    /area:area-a 2/,
  )
})

test("maintenance and other plans' audits remain evidence without triggering a watch", () => {
  for (const repository of ["repo-edu", "plan"] as const) {
    const audit =
      repository === "repo-edu"
        ? correction()
        : commit(
            "example/plan-audit ath growth-none c1: correct the plan",
            `- C [field:missing] [section:decisions] ${ratings} Correct: it.`,
          )
    const maintenance = commit(
      "ath growth-none c1 fix(x): maintenance",
      repository === "repo-edu"
        ? bullet()
        : `- C [section:decisions] ${ratings} Correct: it.`,
    )
    const otherAudit = {
      ...audit,
      subject: audit.subject.replace("example/", "other/"),
    }
    const data = episode(
      history(maintenance, maintenance, maintenance, otherAudit, audit),
      repository,
      "example",
    )
    assert.equal(data.commits.length, 6)
    assert.ok(data.commits.every((commit) => commit.unreadable === null))
    const saved = record("green", "c00001", repository)
    const decision = decide(data, saved)
    assert.equal(decision.due, false)
    assert.match(decision.text, /(?:area:area-a|section:decisions) 1\./)
    assert.equal(
      decide(
        episode(
          history(maintenance, otherAudit, audit, audit, audit, audit),
          repository,
          "example",
        ),
        saved,
      ).due,
      true,
    )
  }
})

test("plan rounds count sections independently and ignore D findings", () => {
  const plan = (section: string) =>
    commit(
      "example/plan-audit ath growth-none C1D1: correct the plan",
      `- C [field:missing] [section:${section}] ${ratings} Correct: it.\n- D [field:missing] [section:wording] ${ratings} Words: polish.`,
      ["example.md"],
    )
  const saved = record("amber", "c00001", "plan")
  assert.equal(
    glanceDecision(
      history(plan("decisions"), plan("target-state")),
      saved,
      "plan",
    ).due,
    false,
  )
  assert.equal(
    glanceDecision(history(plan("decisions"), plan("decisions")), saved, "plan")
      .due,
    true,
  )
})

test("plan commits count local sections without counting deferred Repo Edu findings", () => {
  const mixed = commit(
    "example/impl-audit-1 ath growth-none C2 docs(x): correct the plan and defer the code",
    `- C [section:decisions] ${ratings} Correct: it.\n- C [area:tool-audit-round] ${ratings} Defer: it.`,
  )
  const deferred = commit(
    "example/impl-audit-1 ath growth-none C1 docs(x): record the deferred code fix",
    `- C [area:tool-audit-round] ${ratings} Defer: it.`,
  )
  const decision = glanceDecision(
    history(mixed, deferred),
    record("amber", "c00001", "plan"),
    "plan",
  )
  assert.equal(decision.due, false)
  assert.match(decision.text, /section:decisions 1/)
  assert.doesNotMatch(decision.text, /area:tool-audit-round/)
  assert.equal(
    glanceDecision(
      history(mixed, mixed),
      record("amber", "c00001", "plan"),
      "plan",
    ).due,
    true,
  )
})

test("different step scopes share the plan's count", () => {
  const a = {
    ...correction(),
    subject: "example/impl-audit-1-2 ath growth-none c1 fix(x): correction",
  }
  const b = {
    ...correction(),
    subject: "example/impl-audit-3-4 ath growth-none c1 fix(x): correction",
  }
  assert.equal(
    glanceDecision(history(a, b), record("amber"), "repo-edu").due,
    true,
  )
  const bare = history(correction(), correction()).map((c) => ({
    ...c,
    subject: "ath growth-none c1 fix(x): correction",
  }))
  assert.equal(
    glanceDecision(bare, { "-": record("amber").example }, "repo-edu").due,
    false,
  )
})

test("unreadable corrections stay in episode evidence without contributing partial counts", () => {
  const data = episode(
    history(
      commit("example/impl-audit-1 ath growth-none c1 fix(x): correction"),
    ),
  )
  assert.notEqual(data.commits[0].unreadable, null)
  assert.equal(decide(data, record("green")).due, false)
})

test("the supplied topic wins over HEAD and retired areas count once in each child", () => {
  const log = history(
    commit("other/impl-1 ath feat(x): another plan", "", ["other.ts"]),
    correction("retired"),
    correction("retired"),
  )
  const decision = decide(episode(log, "repo-edu", "example"), record("amber"))
  assert.equal(decision.due, true)
  assert.match(decision.text, /episode example.*area:child-a 2, area:child-b 2/)
})

test("real Git history carries finding bodies and touched files into the decision", async () => {
  const directory = await mkdtemp(join(tmpdir(), "glance-"))
  try {
    const cwd = join(directory, "repo")
    await mkdir(cwd)
    const first = await commitFixture(
      cwd,
      "example/impl-1 ath feat(x): fixture",
    )
    const body = bullet("area:fixture-area")
    for (let i = 0; i < 2; i++) {
      await writeFile(join(cwd, "a.md"), String(i))
      await execa("git", ["add", "."], { cwd })
      await commitFixture(
        cwd,
        `example/impl-audit-1 ath growth-none c1 fix(x): correction\n\n${body}`,
      )
    }
    const commits = await readLog(cwd)
    assert.equal(commits.length, 3)
    assert.equal(commits[0].body.trim(), body)
    assert.deepEqual(commits[0].files, ["a.md"])
    assert.ok(commits[2].sha.startsWith(first))
    const cacheRoot = join(directory, "cache")
    assert.equal(await readWatchRecords(cacheRoot), null)
    await mkdir(cacheRoot)
    await writeFile(join(cacheRoot, "watch.json"), "{broken")
    assert.equal(await readWatchRecords(cacheRoot), null)
    await assert.rejects(
      writeWatchRecord({
        cacheRoot,
        stem: "example",
        heads: { "repo-edu": first, plan: "plan0001" },
        grade: "amber",
      }),
      /JSON/,
    )
    await writeFile(
      join(cacheRoot, "watch.json"),
      JSON.stringify({ ...record("amber", first), peer: { kept: true } }),
    )
    await writeWatchRecord({
      cacheRoot,
      stem: "example",
      heads: { "repo-edu": first, plan: "plan0001" },
      grade: "red",
    })
    const saved = JSON.parse(
      await readFile(join(cacheRoot, "watch.json"), "utf8"),
    )
    assert.equal(saved.example.grade, "red")
    assert.deepEqual(saved.peer, { kept: true })
    const repoEduRoot = join(directory, "repo-edu")
    const modelDirectory = join(repoEduRoot, "tools/architecture-check/src")
    await mkdir(modelDirectory, { recursive: true })
    await writeFile(
      join(modelDirectory, "area-model.json"),
      JSON.stringify({
        schemaVersion: 1,
        areas: [
          {
            id: "fixture-area",
            kind: "partition",
            name: "Fixture area",
            members: [{ type: "pattern", path: "^src/" }],
          },
        ],
      }),
    )
    const decision = await runGlance({
      cwd,
      repoEduRoot,
      repository: "repo-edu",
      cacheRoot,
      stem: "example",
    })
    assert.equal(decision.due, true)
    assert.match(decision.text, /area:fixture-area 2/)
    await assert.rejects(
      runGlance({
        cwd: directory,
        repoEduRoot,
        repository: "repo-edu",
        cacheRoot,
      }),
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

const chainAreas = [
  ...areas,
  { id: "pkg-application", kind: "partition" },
] as const

function chainSha(prefix: string, digit: string): string {
  return `${prefix}${digit.repeat(40 - prefix.length)}`
}

const auditForm = "create-result/try-1-build-1-audit"
const siblingForm = "create-result/try-1-build-2-audit"

function chainFix(
  form: string,
  area = "pkg-application",
  severity = "B1",
  tier = "B",
  tokens = ratings.replace("developer", "end-user"),
  files: string[] = ["packages/application/src/core.ts"],
) {
  return commit(
    `${form} otx growth-none ${severity} fix(application): fix ${area}`,
    bullet(`area:${area}`, tier, tokens),
    files,
  )
}

function chainBuild(area = "pkg-application", build = 1) {
  return commit(
    `create-result/try-1-build-${build} gbx growth-none b1 fix(application): initial seed build`,
    bullet(`area:${area}`, "B"),
    ["packages/application/src/core.ts"],
  )
}

test("chain glance triggers on the recorded three-fix sequence while its two-fix sibling stays not due", () => {
  const build2 = chainSha("cef6fc", "0")
  const label2 = "commit-cef6fc"
  const fix1 = chainSha("7b2d18", "1")
  const fix2 = chainSha("48b4f0", "2")
  const fix3 = chainSha("464f3b", "3")
  const fullLog2: LogCommit[] = [
    { ...chainFix(siblingForm), sha: fix3 },
    { ...chainFix(siblingForm), sha: fix2 },
    { ...chainFix(siblingForm), sha: fix1 },
    { ...chainBuild("pkg-application", 2), sha: build2 },
  ]
  const rounds2 = groupRoundEntries("commit", [
    {
      ...commitEntry(label2, 1, "finished"),
      commits: [{ repository: "repo-edu", sha: fix1 }],
    },
    {
      ...commitEntry(label2, 2, "finished"),
      commits: [{ repository: "repo-edu", sha: fix2 }],
    },
    {
      ...commitEntry(label2, 3, "in-progress"),
      commits: [{ repository: "repo-edu", sha: fix3 }],
    },
  ])

  const after1 = chainGlanceDecision(
    computeChainEpisode(
      fullLog2.slice(2),
      label2,
      siblingForm,
      build2,
      rounds2.slice(0, 1),
      chainAreas,
    ),
    rounds2.slice(0, 1),
  )
  assert.equal(after1.due, false)
  assert.match(
    after1.text,
    /chain commit-cef6fc has no watch record.*area:pkg-application 1.*green limit of 3/,
  )

  const after2 = chainGlanceDecision(
    computeChainEpisode(
      fullLog2.slice(1),
      label2,
      siblingForm,
      build2,
      rounds2.slice(0, 2),
      chainAreas,
    ),
    rounds2.slice(0, 2),
  )
  assert.equal(after2.due, false)
  assert.match(after2.text, /area:pkg-application 2/)

  const after3 = chainGlanceDecision(
    computeChainEpisode(
      fullLog2,
      label2,
      siblingForm,
      build2,
      rounds2,
      chainAreas,
    ),
    rounds2,
  )
  assert.equal(after3.due, true)
  assert.match(
    after3.text,
    /chain commit-cef6fc.*area:pkg-application 3\. An area reached the green limit of 3\./,
  )

  // Sibling chain commit-a07910 finished only two fixes and does not trigger.
  const build1 = chainSha("a07910", "0")
  const label1 = "commit-a07910"
  const sibFix1 = chainSha("111111", "1")
  const sibFix2 = chainSha("222222", "2")
  const sibLog: LogCommit[] = [
    { ...chainFix(auditForm), sha: sibFix2 },
    { ...chainFix(auditForm), sha: sibFix1 },
    { ...chainBuild(), sha: build1 },
  ]
  const sibRounds = groupRoundEntries("commit", [
    {
      ...commitEntry(label1, 1, "finished"),
      commits: [{ repository: "repo-edu", sha: sibFix1 }],
    },
    {
      ...commitEntry(label1, 2, "in-progress"),
      commits: [{ repository: "repo-edu", sha: sibFix2 }],
    },
  ])
  const sibling = chainGlanceDecision(
    computeChainEpisode(
      sibLog,
      label1,
      auditForm,
      build1,
      sibRounds,
      chainAreas,
    ),
    sibRounds,
  )
  assert.equal(sibling.due, false)
  assert.match(sibling.text, /chain commit-a07910.*area:pkg-application 2/)
})

test("chain glance keeps independent chains separate and ignores a sibling fix recorded in its own rounds", () => {
  const buildSha = chainSha("aaaaaa", "0")
  const label = "commit-aaaaaa"
  const ownFix1 = chainSha("111111", "a")
  const ownFix2 = chainSha("222222", "a")
  const foreignFix = chainSha("333333", "b")
  const log: LogCommit[] = [
    { ...chainFix(siblingForm), sha: foreignFix },
    { ...chainFix(auditForm), sha: ownFix2 },
    { ...chainFix(auditForm), sha: ownFix1 },
    { ...chainBuild(), sha: buildSha },
  ]
  const rounds = groupRoundEntries("commit", [
    {
      ...commitEntry(label, 1, "finished"),
      commits: [{ repository: "repo-edu", sha: ownFix1 }],
    },
    {
      ...commitEntry(label, 2, "finished"),
      commits: [{ repository: "repo-edu", sha: ownFix2 }],
    },
    {
      ...commitEntry(label, 3, "in-progress"),
      commits: [{ repository: "repo-edu", sha: foreignFix }],
    },
  ])
  const decision = chainGlanceDecision(
    computeChainEpisode(log, label, auditForm, buildSha, rounds, chainAreas),
    rounds,
  )
  assert.equal(decision.due, false)
  assert.match(decision.text, /area:pkg-application 2/)
})

test("chain glance handles mixed areas, tiers, reaches, split and unknown areas, deferrals and empty commits", () => {
  const buildSha = chainSha("aa0000", "0")
  const label = "commit-aa0000"
  const mixedSha = chainSha("aa0001", "1")
  const multiAreaSha = chainSha("aa0002", "2")
  const dOnlySha = chainSha("aa0003", "3")
  const deferredSha = chainSha("aa0004", "4")
  const emptyDiffSha = chainSha("aa0005", "5")
  const splitSha = chainSha("aa0006", "6")
  const split2Sha = chainSha("aa0007", "7")

  const log: LogCommit[] = [
    {
      ...commit(
        `${auditForm} otx growth-high !A1 fix(x): retired second`,
        bullet("area:retired", "A", ratings.replace("developer", "end-user")),
      ),
      sha: split2Sha,
    },
    {
      ...commit(
        `${auditForm} otx growth-none c2 fix(x): retired and unknown`,
        [bullet("area:retired", "C"), bullet("area:missing", "C")].join("\n"),
      ),
      sha: splitSha,
    },
    {
      ...chainFix(auditForm, "area-a", "c1", "C", ratings, []),
      sha: emptyDiffSha,
    },
    {
      ...commit(
        `${auditForm} otx growth-none c1 fix(x): deferred`,
        `- [C] [plan:other] ${ratings} Defer: move to plan.`,
      ),
      sha: deferredSha,
    },
    {
      ...commit(
        `${auditForm} otx growth-none d2 docs(x): wording only`,
        [bullet("area:area-a", "D"), bullet("area:area-b", "D")].join("\n"),
      ),
      sha: dOnlySha,
    },
    {
      ...commit(
        `${auditForm} otx growth-none c2 fix(x): two areas`,
        [bullet("area:area-a", "C"), bullet("area:area-b", "C")].join("\n"),
      ),
      sha: multiAreaSha,
    },
    {
      ...commit(
        `${auditForm} otx growth-none !B1c1d1 fix(x): same area twice plus D`,
        [
          bullet("area:area-a", "B", ratings.replace("developer", "end-user")),
          bullet("area:area-a", "C"),
          bullet("area:area-b", "D"),
        ].join("\n"),
      ),
      sha: mixedSha,
    },
    { ...chainBuild("area-a"), sha: buildSha },
  ]
  const rounds = groupRoundEntries(
    "commit",
    [
      mixedSha,
      multiAreaSha,
      dOnlySha,
      deferredSha,
      emptyDiffSha,
      splitSha,
      split2Sha,
    ].map((sha, index) => ({
      ...commitEntry(label, index + 1, "finished"),
      commits: [{ repository: "repo-edu" as const, sha }],
    })),
  )

  const greenDecision = chainGlanceDecision(
    computeChainEpisode(log, label, auditForm, buildSha, rounds, chainAreas),
    rounds,
  )
  assert.equal(greenDecision.due, false)
  assert.match(
    greenDecision.text,
    /area:area-a 2, area:area-b 1, area:child-a 2, area:child-b 2\./,
  )

  // Under amber (limit 2), area-a and both split children reach 2.
  const amberRounds = groupRoundEntries("commit", [
    {
      ...commitEntry(label, 1, "finished"),
      watch: {
        grade: "amber",
        head: buildSha,
        document: `${label}-01-9-watch.abx.md`,
      },
    },
    ...[
      mixedSha,
      multiAreaSha,
      dOnlySha,
      deferredSha,
      emptyDiffSha,
      splitSha,
      split2Sha,
    ].map((sha, index) => ({
      ...commitEntry(label, index + 2, "finished"),
      commits: [{ repository: "repo-edu" as const, sha }],
    })),
  ])
  const amberDecision = chainGlanceDecision(
    computeChainEpisode(
      log,
      label,
      auditForm,
      buildSha,
      amberRounds,
      chainAreas,
    ),
    amberRounds,
  )
  assert.equal(amberDecision.due, true)
  assert.match(amberDecision.text, /amber limit of 2/)
})

test("chain glance counts duplicate lanes once per commit and ignores clean and unreadable records", () => {
  const buildSha = chainSha("bb0000", "0")
  const label = "commit-bb0000"
  const fix1Sha = chainSha("bb0001", "1")
  const cleanSha = chainSha("bb0002", "2")
  const unreadableSha = chainSha("bb0003", "3")
  const fix2Sha = chainSha("bb0004", "4")
  const finding = {
    ...reviewedRoundFindings([reportFinding(1, "Shared defect")])[0],
    outcome: "kept" as const,
  }
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }

  const log: LogCommit[] = [
    { ...chainFix(auditForm), sha: fix2Sha },
    {
      ...commit(
        `${auditForm} otx growth-none B1 fix(application): missing bullet`,
        "",
      ),
      sha: unreadableSha,
    },
    {
      ...commit(`${auditForm} otx clean: clean pass`, "", []),
      sha: cleanSha,
    },
    { ...chainFix(auditForm), sha: fix1Sha },
    { ...chainBuild(), sha: buildSha },
  ]
  const lane1: CommitRoundData = {
    ...commitEntry(label, 1, "finished"),
    auditorIndex: 1,
    findings: [finding],
    commits: [{ repository: "repo-edu", sha: fix1Sha }],
  }
  const lane2: CommitRoundData = {
    ...commitEntry(label, 1, "finished"),
    tag: "abh",
    auditorIndex: 2,
    findings: [finding],
    commits: [{ repository: "repo-edu", sha: fix1Sha }],
  }
  const mergeEntry: CommitMergeRoundData = {
    entryKind: "merge",
    target: label,
    round: 1,
    tag: "abx",
    started: lane1.started,
    status: "finished",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [{ phase: "watch", ...mergerSelection, ...measured }],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Same fault.",
      },
    ],
    findings: [finding],
    commits: [{ repository: "repo-edu", sha: fix1Sha }],
    judge: null,
  }
  const rounds = groupRoundEntries("commit", [
    lane1,
    lane2,
    mergeEntry,
    {
      ...commitEntry(label, 2, "finished"),
      commits: [{ repository: "repo-edu", sha: cleanSha }],
    },
    {
      ...commitEntry(label, 3, "finished"),
      commits: [{ repository: "repo-edu", sha: unreadableSha }],
    },
    {
      ...commitEntry(label, 4, "in-progress"),
      commits: [{ repository: "repo-edu", sha: fix2Sha }],
    },
  ])

  const ep = computeChainEpisode(
    log,
    label,
    auditForm,
    buildSha,
    rounds,
    chainAreas,
  )
  assert.equal(ep.commits.length, 5)
  assert.notEqual(
    ep.commits.find((c) => c.sha === unreadableSha)?.unreadable,
    null,
  )
  assert.equal(latestChainWatch(rounds, label), null)
  const decision = chainGlanceDecision(ep, rounds)
  assert.equal(decision.due, false)
  assert.match(decision.text, /has no watch record.*area:pkg-application 2/)
})

test("chain glance handles both thresholds, strict post-head counting, compacted valid watches and off-history grades", () => {
  const buildSha = chainSha("cc0000", "0")
  const preBuildSha = chainSha("ccffff", "f")
  const label = "commit-cc0000"
  const fixes = [1, 2, 3, 4, 5, 6].map((n) => chainSha(`cc000${n}`, String(n)))
  const log: LogCommit[] = [
    ...fixes
      .slice()
      .reverse()
      .map((sha) => ({ ...chainFix(auditForm), sha })),
    { ...chainBuild(), sha: buildSha },
    { ...chainFix(auditForm), sha: preBuildSha },
  ]
  const baseRounds = fixes.map((sha, index) => ({
    ...commitEntry(label, index + 1, "finished"),
    commits: [{ repository: "repo-edu" as const, sha }],
  }))

  // Same head incurs no second watch (0 commits strictly after HEAD).
  const sameHeadRounds = groupRoundEntries("commit", [
    ...baseRounds.slice(0, 5),
    {
      ...baseRounds[5],
      status: "failed",
      watch: {
        grade: "red",
        head: fixes[5],
        document: `${label}-06-9-watch.abx.md`,
      },
    },
  ])
  const sameHeadDecision = chainGlanceDecision(
    computeChainEpisode(
      log,
      label,
      auditForm,
      buildSha,
      sameHeadRounds,
      chainAreas,
    ),
    sameHeadRounds,
  )
  assert.equal(sameHeadDecision.due, false)
  assert.match(
    sameHeadDecision.text,
    /recorded red at cc0006\. No A–C audit correction commits since\./,
  )

  // Green requires 3 fixes strictly after the graded head; amber and red require 2.
  for (const [grade, limit] of [
    ["green", 3],
    ["amber", 2],
    ["red", 2],
  ] as const) {
    for (const afterCount of [limit - 1, limit]) {
      const gradedIndex = 2 // fixes[2] is round 3; fixes[3..] come strictly after it.
      const sliceRounds = groupRoundEntries("commit", [
        ...baseRounds.slice(0, gradedIndex),
        {
          ...baseRounds[gradedIndex],
          phases: [
            {
              phase: "watch",
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
              ...measured,
              compactions: 2,
            },
          ],
          watch: {
            grade,
            head: fixes[gradedIndex],
            document: `${label}-03-9-watch.abx.md`,
          },
        },
        ...baseRounds.slice(gradedIndex + 1, gradedIndex + 1 + afterCount),
      ])
      const sliceLog = log.slice(fixes.length - (gradedIndex + 1 + afterCount))
      const decision = chainGlanceDecision(
        computeChainEpisode(
          sliceLog,
          label,
          auditForm,
          buildSha,
          sliceRounds,
          chainAreas,
        ),
        sliceRounds,
      )
      assert.equal(decision.due, afterCount >= limit, `${grade}/${afterCount}`)
      assert.match(
        decision.text,
        new RegExp(`area:pkg-application ${afterCount}`),
      )
      assert.match(decision.text, new RegExp(`${grade} limit of ${limit}`))
    }
  }

  // Failed watch phase measurement in a later round leaves the earlier admitted grade intact.
  const failedLaterWatch = groupRoundEntries("commit", [
    ...baseRounds.slice(0, 2),
    {
      ...baseRounds[2],
      watch: {
        grade: "amber",
        head: fixes[2],
        document: `${label}-03-9-watch.abx.md`,
      },
    },
    baseRounds[3],
    {
      ...baseRounds[4],
      status: "failed",
      phases: [
        {
          phase: "watch",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "high",
          ...measured,
        },
      ],
    },
  ])
  const afterFailedWatch = chainGlanceDecision(
    computeChainEpisode(
      log.slice(1),
      label,
      auditForm,
      buildSha,
      failedLaterWatch,
      chainAreas,
    ),
    failedLaterWatch,
  )
  assert.equal(afterFailedWatch.due, true)
  assert.match(
    afterFailedWatch.text,
    /recorded amber at cc0003.*area:pkg-application 2/,
  )

  // Off-history and pre-build graded heads read green from the build.
  for (const offHead of ["deadbeef", preBuildSha]) {
    const offHistoryRounds = groupRoundEntries("commit", [
      {
        ...baseRounds[0],
        watch: {
          grade: "red",
          head: offHead,
          document: `${label}-01-9-watch.abx.md`,
        },
      },
      baseRounds[1],
    ])
    const offDecision = chainGlanceDecision(
      computeChainEpisode(
        log.slice(4),
        label,
        auditForm,
        buildSha,
        offHistoryRounds,
        chainAreas,
      ),
      offHistoryRounds,
    )
    assert.equal(offDecision.due, false)
    assert.match(
      offDecision.text,
      /which is not on HEAD's history; it reads green from its build\. A–C audit correction commits since: area:pkg-application 2\. No area reached the green limit of 3\./,
    )
  }
})

test("runChainGlance reads a real copy and try folder and returns the same episode and head", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chain-glance-"))
  try {
    const copyRoot = join(dir, "copy")
    const tryFolder = join(dir, "try")
    await mkdir(copyRoot)
    await mkdir(tryFolder)
    const modelDir = join(copyRoot, "tools/architecture-check/src")
    await mkdir(modelDir, { recursive: true })
    await writeFile(
      join(modelDir, "area-model.json"),
      JSON.stringify({
        schemaVersion: 1,
        areas: [
          {
            id: "pkg-application",
            kind: "partition",
            name: "Application",
            members: [{ type: "pattern", path: "^src/" }],
          },
        ],
      }),
    )

    await commitFixture(copyRoot, "ath growth-none c1 fix(x): base")
    await writeFile(join(copyRoot, "app.ts"), "v0\n")
    await execa("git", ["add", "app.ts"], { cwd: copyRoot })
    await commitFixture(
      copyRoot,
      `create-result/try-1-build-1 gbx growth-none b1 fix(application): build\n\n${bullet("area:pkg-application", "B")}`,
    )
    const buildCommit = (
      await execa("git", ["rev-parse", "HEAD"], { cwd: copyRoot })
    ).stdout
    const label = `commit-${buildCommit.slice(0, 6)}`
    const roundPath = join(tryFolder, `${label}-rounds.json`)
    const body = bullet(
      "area:pkg-application",
      "B",
      ratings.replace("developer", "end-user"),
    )

    let head = buildCommit
    for (let i = 1; i <= 3; i++) {
      await writeFile(join(copyRoot, "app.ts"), `v${i}\n`)
      await execa("git", ["add", "app.ts"], { cwd: copyRoot })
      await commitFixture(
        copyRoot,
        `${auditForm} otx growth-none B1 fix(application): fix ${i}\n\n${body}`,
      )
      head = (await execa("git", ["rev-parse", "HEAD"], { cwd: copyRoot }))
        .stdout
      writeRoundEntries(roundPath, [
        {
          ...commitEntry(label, i, i === 3 ? "in-progress" : "finished"),
          commits: [{ repository: "repo-edu", sha: head }],
        },
      ])
    }

    const result = await runChainGlance({
      copyRoot,
      tryFolder,
      label,
      auditForm,
      buildCommit,
    })
    assert.equal(result.due, true)
    assert.equal(result.episode.head, head)
    assert.equal(result.episode.anchor, buildCommit)
    assert.equal(result.rounds.length, 3)
    assert.match(result.text, /area:pkg-application 3.*green limit of 3/)

    const watch = formatChainWatchEvidence({
      episode: result.episode,
      rounds: result.rounds,
      seed: { name: "sample-seed", scope: "Sample scope." },
      build: 1,
    })
    assert.equal(watch.head, result.episode.head)
    const parsed = JSON.parse(watch.evidence)
    assert.deepEqual(
      parsed.commits.map((c: { sha: string }) => c.sha),
      result.episode.commits.map((c) => c.sha.slice(0, 6)),
    )
    assert.equal(parsed.rounds.at(-1)?.status, "in-progress")
    assert.deepEqual(parsed.tokens.areas, { "pkg-application": 3 })

    await assert.rejects(
      runChainGlance({
        copyRoot,
        tryFolder,
        label,
        auditForm,
        buildCommit: "deadbeef",
      }),
      /not on HEAD's history/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
