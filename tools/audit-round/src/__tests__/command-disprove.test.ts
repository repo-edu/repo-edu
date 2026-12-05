import assert from "node:assert/strict"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import type { ImplementationRoundData } from "../round-data.js"
import { parseRoundDataFile, writeRoundData } from "../round-data-files.js"
import type { RoundFindingReview } from "../round-data-findings.js"
import { runCommand } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { type Fixture, lifecyclePlan } from "./lifecycle-fixture.js"
import { roundFixture } from "./round-fixture.js"

function disproveRound(
  target = "example-impl-audit-01..01",
  roundNumber = 1,
  verdicts: readonly RoundFindingReview["verdict"][] = ["accept"],
): ImplementationRoundData {
  const vets = ["abx", "atx"].slice(0, verdicts.length)
  return {
    target,
    round: roundNumber,
    tag: "otx",
    started: "2026-11-05T10:00:00.000Z",
    status: "finished",
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5-5", effort: "xhigh" },
      ],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "xhigh" },
    },
    auditor: {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "xhigh",
      chosenBy: "settings",
    },
    phases: vets.map((tag) => ({
      phase: "vet" as const,
      tag,
      assistant: "claude" as const,
      model: tag === "abx" ? "claude-opus-5-5" : "claude-fable-5-1",
      effort: "xhigh",
      milliseconds: 1000,
      tokens: [],
      peakContext: null,
      compactions: 0,
    })),
    commits: [],
    findings: [
      {
        number: 1,
        title: "Unsupported claim",
        tier: "B",
        reach: "developer",
        rarity: "ordinary",
        complexity: "none",
        growthPattern: "none",
        location: {
          kind: "repo-edu",
          area: "tool-audit-round",
          covers: [],
        },
        reviews: verdicts.map((verdict, index) => ({
          vet: vets[index] as string,
          verdict,
          answer: verdict === "accept" ? null : "agree",
        })),
        outcome: verdicts.includes("drop") ? "dropped" : "kept",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
    judge: null,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
}

async function archivedPlan(fixture: Fixture, stem = "example") {
  const directory = join(fixture.planRoot, "archive", stem)
  await mkdir(directory, { recursive: true })
  await rm(join(fixture.activeRoot, `${stem}.md`), { force: true })
  await rm(join(fixture.activeRoot, `${stem}-widen.md`), { force: true })
  await writeFile(join(directory, "plan.md"), `# ${stem}\n`)
  await execa("git", ["add", "-A"], { cwd: fixture.planRoot })
  await commitFixture(fixture.planRoot, `${stem}/closed oth: archive fixture`)
  return directory
}

test("disprove appends an attached ruling to active data without committing", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await lifecyclePlan(f, "settled")
  const path = join(f.roundRoot, "example-impl-rounds.json")
  writeRoundData(path, disproveRound())
  const head = (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot }))
    .stdout

  assert.equal(
    await runCommand(
      [
        "disprove",
        "example",
        "example-impl-audit-01..01",
        "1",
        "1",
        "The retained evidence disproves the claim.",
      ],
      f.runtime,
      { ...f.options, now: () => Date.UTC(2026, 10, 5, 12) },
    ),
    0,
    f.errors.join("\n"),
  )

  const data = parseRoundDataFile(path, await readFile(path, "utf8"))
  assert.ok("disproved" in data)
  assert.deepEqual(data.disproved, [
    {
      date: "2026-11-05",
      reason: "The retained evidence disproves the claim.",
      target: "example-impl-audit-01..01",
      round: 1,
      finding: 1,
      side: "finding",
    },
  ])
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })).stdout,
    head,
  )
  assert.equal(
    f.visible.at(-1),
    `Recorded the later ruling in ${path}. Loop-close will commit it with the archive move.`,
  )
  assert.equal(
    await runCommand(
      [
        "disprove",
        "example",
        "example-impl-audit-01..01",
        "1",
        "1",
        "--vet",
        "The finding stood as written.",
      ],
      f.runtime,
      { ...f.options, now: () => Date.UTC(2026, 10, 6, 12) },
    ),
    0,
    f.errors.join("\n"),
  )
  const restored = parseRoundDataFile(path, await readFile(path, "utf8"))
  assert.ok("disproved" in restored)
  assert.deepEqual(restored.disproved, [
    {
      ...data.disproved[0],
      date: "2026-11-06",
      reason: "The finding stood as written.",
      side: "vet",
    },
  ])
})

test("disprove --vet commits only an archived attached ruling and names its side", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const archive = await archivedPlan(f)
  const path = join(archive, "example-impl-rounds.json")
  writeRoundData(path, disproveRound(undefined, 1, ["drop"]))
  await execa("git", ["add", "--", relative(f.planRoot, path)], {
    cwd: f.planRoot,
  })
  await commitFixture(f.planRoot, "fixture/init oth: track round data")
  await writeFile(join(f.planRoot, "staged.txt"), "Staged work\n")
  await execa("git", ["add", "staged.txt"], { cwd: f.planRoot })

  assert.equal(
    await runCommand(
      [
        "disprove",
        "example",
        "example-impl-audit-01..01",
        "1",
        "1",
        "--vet",
        "The retained evidence disproves the vet verdict.",
      ],
      f.runtime,
      { ...f.options, now: () => Date.UTC(2026, 10, 5, 12) },
    ),
    0,
    f.errors.join("\n"),
  )

  assert.equal(
    (
      await execa("git", ["log", "-1", "--format=%B"], { cwd: f.planRoot })
    ).stdout.trim(),
    "example/disprove: example-impl-audit-01..01 round 1 vet finding 1\n\nThe retained evidence disproves the vet verdict.",
  )
  assert.equal(
    (
      await execa(
        "git",
        ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"],
        {
          cwd: f.planRoot,
        },
      )
    ).stdout,
    "archive/example/example-impl-rounds.json",
  )
  assert.equal(
    (
      await execa("git", ["diff", "--cached", "--name-only"], {
        cwd: f.planRoot,
      })
    ).stdout,
    "staged.txt",
  )
})

test("disprove --revision uses the archived round's stored target and checks the named vetter", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const archive = await archivedPlan(f)
  const path = join(archive, "example-impl-rounds.json")
  const target = "example-impl-01..01"
  writeRoundData(path, disproveRound(target, 1, ["accept", "revise"]))
  const reason = "The smaller revision was enough."
  const rule = (tag: string, roundTarget = target) =>
    runCommand(
      ["disprove", "example", roundTarget, "1", "1", "--revision", tag, reason],
      f.runtime,
      { ...f.options, now: () => Date.UTC(2026, 10, 5, 12) },
    )
  assert.equal(await rule("atx", "example-impl-audit-01..01"), 1)
  assert.match(f.errors.at(-1) ?? "", /No example-impl-audit-01\.\.01 round 1/)
  assert.equal(await rule("atx"), 0, f.errors.join("\n"))

  assert.equal(
    (
      await execa("git", ["log", "-1", "--format=%B"], { cwd: f.planRoot })
    ).stdout.trim(),
    `example/disprove: ${target} round 1 finding 1\n\n${reason}`,
  )
  for (const tag of ["abx", "otx"]) {
    assert.equal(await rule(tag), 1)
    assert.match(f.errors.at(-1) ?? "", /gave no revision on finding 1/)
  }
  const data = parseRoundDataFile(path, await readFile(path, "utf8"))
  assert.ok("disproved" in data)
  assert.deepEqual(data.disproved, [
    {
      target,
      round: 1,
      finding: 1,
      date: "2026-11-05",
      reason,
      revision: "atx",
    },
  ])
})

test("disprove --vetters records the named vetters and refuses a tag without a verdict", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const archive = await archivedPlan(f)
  const path = join(archive, "example-impl-rounds.json")
  const target = "example-impl-audit-01..01"
  writeRoundData(path, disproveRound(target, 1, ["accept", "revise"]))
  const reason = "Both verdicts followed a doctrine text."
  const rule = (tags: string) =>
    runCommand(
      ["disprove", "example", target, "1", "1", "--vetters", tags, reason],
      f.runtime,
      { ...f.options, now: () => Date.UTC(2026, 10, 5, 12) },
    )
  assert.equal(await rule("abx,otx"), 1)
  assert.match(f.errors.at(-1) ?? "", /Vetter otx gave no verdict on finding 1/)
  assert.equal(await rule(","), 2)
  assert.match(f.errors.at(-1) ?? "", /Expected at least one vetter tag/)
  assert.equal(await rule("abx, atx"), 0, f.errors.join("\n"))

  assert.equal(
    (
      await execa("git", ["log", "-1", "--format=%B"], { cwd: f.planRoot })
    ).stdout.trim(),
    `example/disprove: ${target} round 1 finding 1\n\n${reason}`,
  )
  const data = parseRoundDataFile(path, await readFile(path, "utf8"))
  assert.ok("disproved" in data)
  assert.deepEqual(data.disproved, [
    {
      target,
      round: 1,
      finding: 1,
      date: "2026-11-05",
      reason,
      vetters: ["abx", "atx"],
    },
  ])
})

test("disprove creates and commits detached archived data", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const archive = await archivedPlan(f)
  const path = join(archive, "example-plan-rounds.json")

  assert.equal(
    await runCommand(
      [
        "disprove",
        "example",
        "example-plan-audit",
        "--by",
        "gpt-5.6-sol xhigh",
        "The finding predates retained round data.",
      ],
      f.runtime,
      { ...f.options, now: () => Date.UTC(2026, 10, 5, 12) },
    ),
    0,
    f.errors.join("\n"),
  )

  assert.deepEqual(parseRoundDataFile(path, await readFile(path, "utf8")), {
    rounds: [],
    disproved: [
      {
        date: "2026-11-05",
        reason: "The finding predates retained round data.",
        auditor: { model: "gpt-5.6-sol", effort: "xhigh" },
      },
    ],
  })
  assert.equal(
    (
      await execa("git", ["log", "-1", "--format=%B"], { cwd: f.planRoot })
    ).stdout.trim(),
    "example/disprove: example-plan-audit by gpt-5.6-sol xhigh\n\nThe finding predates retained round data.",
  )
})

test("disprove records a graded implementation finding against its coder", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await lifecyclePlan(f, "settled")
  const path = join(f.roundRoot, "example-impl-rounds.json")
  writeRoundData(path, disproveRound())
  const reason =
    "The schema left the audit unable to finish. The session exhausted its output limit."
  const args = [
    "disprove",
    "example",
    "example-impl-audit-01..01",
    "--by",
    "gpt-6.2-sol xhigh",
    "--implementation",
    "A",
    reason,
  ]
  assert.equal(
    await runCommand(args, f.runtime, {
      ...f.options,
      now: () => Date.UTC(2026, 10, 26, 12),
    }),
    0,
    f.errors.join("\n"),
  )
  const data = parseRoundDataFile(path, await readFile(path, "utf8"))
  assert.ok("disproved" in data)
  assert.equal(data.rounds.length, 1)
  assert.deepEqual(data.disproved, [
    {
      date: "2026-11-26",
      reason,
      coder: { model: "gpt-6.2-sol", effort: "xhigh" },
      tier: "A",
    },
  ])
  assert.equal(
    await runCommand(["models"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )
  assert.match(f.visible.at(-1) ?? "", /### Implementation findings/)
  assert.match(f.visible.at(-1) ?? "", /\| A \| gpt-6\.2-sol xhigh \|/)
})

test("implementation finding options reject missing attribution and incompatible targets or verdicts", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await lifecyclePlan(f, "settled")
  for (const [target, options, message] of [
    ["example-impl-audit-01..01", ["--implementation", "A"], /requires --by/],
    [
      "example-plan-audit",
      ["--by", "gpt-6.2-sol xhigh", "--implementation", "A"],
      /implementation target/,
    ],
    [
      "example-impl-audit-01..01",
      ["--by", "gpt-6.2-sol xhigh", "--implementation", "E"],
      /Allowed choices/,
    ],
    [
      "example-impl-audit-01..01",
      ["--by", "gpt-6.2-sol xhigh", "--implementation", "A", "--vet"],
      /cannot be used/,
    ],
    [
      "example-impl-audit-01..01",
      [
        "--by",
        "gpt-6.2-sol xhigh",
        "--implementation",
        "A",
        "--revision",
        "abx",
      ],
      /cannot be used/,
    ],
  ] as const) {
    assert.equal(
      await runCommand(
        [
          "disprove",
          "example",
          target,
          ...options,
          "The implementation failed.",
        ],
        f.runtime,
        f.options,
      ),
      2,
      f.errors.join("\n"),
    )
    assert.match(f.errors.at(-1) ?? "", message)
  }
})

test("an archived implementation finding uses the existing named-model ruling commit", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const archive = await archivedPlan(f)
  const reason = "The implementation failed after its plan closed."
  assert.equal(
    await runCommand(
      [
        "disprove",
        "example",
        "example-impl-audit-01..01",
        "--by",
        "gpt-6.2-sol xhigh",
        "--implementation",
        "A",
        reason,
      ],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const path = join(archive, "example-impl-rounds.json")
  const data = parseRoundDataFile(path, await readFile(path, "utf8"))
  assert.ok("disproved" in data)
  assert.equal(data.disproved.length, 1)
  assert.equal(
    (
      await execa("git", ["log", "-1", "--format=%B"], { cwd: f.planRoot })
    ).stdout.trim(),
    `example/disprove: example-impl-audit-01..01 by gpt-6.2-sol xhigh\n\n${reason}`,
  )
})

test("disprove prints an action refusal with the runner prefix and a parser refusal without it", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")

  assert.equal(
    await runCommand(
      ["disprove", "a/example", "example-plan-audit", "1", "1", "Reason."],
      f.runtime,
      f.options,
    ),
    2,
  )
  assert.equal(
    f.errors.at(-1),
    "audit-round: Name the plan by its stem, without a path.",
  )

  assert.equal(
    await runCommand(
      ["disprove", "example", "example-plan-audit", "--by", "bad", "Reason."],
      f.runtime,
      f.options,
    ),
    2,
  )
  assert.match(f.errors.at(-1) ?? "", /^error: option '--by <model-effort>'/)

  assert.equal(
    await runCommand(
      [
        "disprove",
        "example",
        "example-plan-audit",
        "--by",
        "gpt-5.6-sol xhigh",
        "--vet",
        "Reason.",
      ],
      f.runtime,
      f.options,
    ),
    2,
  )
  assert.match(f.errors.at(-1) ?? "", /cannot be used with/)
  const by = ["--by", "gpt-5.6-sol xhigh"]
  for (const flags of [
    ["--revision", "abx", "--vet"],
    ["--revision", "abx", ...by],
    ["--vetters", "abx", "--vet"],
    ["--vetters", "abx", ...by],
    ["--vetters", "abx", "--revision", "abx"],
  ]) {
    assert.equal(
      await runCommand(
        [
          "disprove",
          "example",
          "example-plan-audit",
          "1",
          "1",
          ...flags,
          "Reason.",
        ],
        f.runtime,
        f.options,
      ),
      2,
    )
    assert.match(f.errors.at(-1) ?? "", /cannot be used with/)
  }
})
