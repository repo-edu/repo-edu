import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { fileAuditFolder, fileAuditLabel } from "../file-target.js"
import { readModelEvidence } from "../model-evidence.js"
import { writeDisprovedFinding, writeRoundData } from "../round-data-files.js"
import type { TerminalWriteMode } from "../terminal.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { fixture } from "./helpers.js"
import {
  archivePlan,
  coderSection,
  commit,
  finding,
  implementationAuditors,
  modelFixture,
  phase,
  round,
  selection,
  settings,
} from "./models-fixture.js"

test("the model read-out ignores commit and file-audit round data and file-audit commits", async (t) => {
  const f = await modelFixture(t)
  await writeFile(
    join(f.roundRoot, "commit-abc123-rounds.json"),
    "not plan round data\n",
  )
  const source = "packages/domain/src/roster.ts"
  const label = fileAuditLabel(source)
  const folder = fileAuditFolder(f.runtime.evidenceRoot, source)
  await mkdir(folder, { recursive: true })
  writeRoundData(join(folder, `${label}-rounds.json`), {
    ...round(
      label,
      1,
      "2026-12-09T10:00:00.000Z",
      { assistant: "claude", ...selection("audit-file"), chosenBy: "settings" },
      settings,
      [phase("audit", "claude", "audit-file", 60_000)],
      [{ repository: "repo-edu", sha: "1".repeat(40) }],
    ),
    source,
    judgedRepos: ["repo-edu"],
  })
  await writeFile(
    join(f.roundRoot, `${label}-rounds.json`),
    "not plan round data\n",
  )
  await commit(
    f.root,
    `${label}/file-audit abx growth-none !B1 fix(pkg-domain): fix roster`,
    "audit, vet: claude-opus-5 xhigh\nfix: gpt-5.6-sol high\nAudit and vet took 2 min.",
    "2026-12-09T10:05:00Z",
  )

  const evidence = await readModelEvidence(f.runtime)
  assert.equal(evidence.auditors.size, 0)
  assert.deepEqual(evidence.pairedAuditors, [])
  assert.equal(evidence.coders.size, 0)
  assert.deepEqual(evidence.vetPairs, [])
  assert.deepEqual(evidence.disproved, [])
})

test("--from counts back to local midnight and follows the round start for later rulings", async (t) => {
  const f = await modelFixture(t)
  const file = join(f.roundRoot, "example-plan-rounds.json")
  const midnight = new Date(2025, 11, 20).getTime()
  const instants = [midnight - 1, midnight, new Date(2026, 10, 24).getTime()]
  for (const [i, instant] of instants.entries()) {
    const model = ["before-midnight", "at-midnight", "today"][i]
    writeRoundData(file, {
      ...round(
        "example-plan-audit",
        i + 1,
        new Date(instant).toISOString(),
        { assistant: "codex", ...selection(model), chosenBy: "settings" },
        settings,
        [phase("vet", "claude", `vet-${model}`, 60_000)],
        [{ repository: "plan", sha: "a".repeat(40) }],
      ),
      phase: "detailing",
      settling: "",
    })
    writeDisprovedFinding(file, {
      date: "2026-11-24",
      target: "example-plan-audit",
      round: i + 1,
      finding: 1,
      reason: `Ruling on ${model}.`,
    })
  }
  writeDisprovedFinding(file, {
    date: "2026-11-24",
    auditor: { model: "undated", effort: "xhigh" },
    reason: "Detached ruling.",
  })
  const visible: string[] = []
  const errors: string[] = []
  const options = {
    repoEduRoot: f.root,
    now: () => new Date(2026, 10, 24, 12).getTime(),
    terminal: {
      write: (text) => visible.push(text),
      status: () => {},
      clear: () => {},
    },
    emergency: (text) => errors.push(text),
  } satisfies Parameters<typeof runCommand>[2]
  const filtered = async (date: string) => {
    assert.equal(
      await runCommand(["models", "--all", "--from", date], f.runtime, options),
      0,
      errors.join("\n"),
    )
    return visible.pop() ?? ""
  }
  const december = await filtered("20-12")
  assert.match(december, /20-12-2025/)
  assert.match(december, /Ruling on at-midnight/)
  assert.match(december, /vet-at-midnight/)
  assert.match(december, /Ruling on today/)
  assert.doesNotMatch(december, /before-midnight|undated|Detached ruling/)
  const today = await filtered("24-11")
  assert.match(today, /24-11-2026/)
  assert.match(today, /Ruling on today/)
  assert.doesNotMatch(today, /at-midnight|before-midnight/)
  assert.match(await filtered("29-02"), /29-02-2024/)
  for (const invalid of ["31-04", "2-12", "20-12-2025", "12-20"]) {
    assert.equal(
      await runCommand(["models", "--from", invalid], f.runtime, options),
      2,
    )
    assert.match(errors.at(-1) ?? "", /DD-MM/)
  }

  const evidence = await readModelEvidence(f.runtime, {
    from: new Date(midnight),
  })
  const samples = [...evidence.auditors.values()].flatMap((row) => row.samples)
  assert.equal(samples.length, 2)
  assert.ok(samples.every((sample) => !sample.first))
})

test("models groups every recorded model, counts rebuttal cost, admits settings openings and excludes mixed and planning-fix coder evidence", async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.root, "pnpm-workspace.yaml"), "packages: []\n")
  await commitFixture(f.root)
  const planRoot = join(f.root, "../plan")
  const roundRoot = f.runtime.roundRoot
  await commitFixture(planRoot)

  await commit(
    planRoot,
    "mixed/ready: declare the plan ready for implementation",
    "Coder: codex coder-alpha low",
    "2026-09-30T10:00:00Z",
  )
  await commit(
    f.root,
    "mixed/impl-1 obl feat(audit-round): fixture step",
    "coder-alpha low\nImplementation took 10 min.",
    "2026-10-01T09:00:00Z",
  )
  const audit = await commit(
    f.root,
    "mixed/impl-audit-1 obl clean: record the whole-plan audit",
    "coder-alpha low",
    "2026-10-01T10:00:00Z",
  )
  await commit(
    planRoot,
    "mixed/closed obl: close the fixture plan",
    "coder-alpha low",
    "2026-10-01T11:00:00Z",
  )

  const commits = [{ repository: "repo-edu" as const, sha: audit }]

  const mixedArchive = await archivePlan(planRoot, "mixed", ["repo-edu"])
  writeRoundData(join(mixedArchive, "mixed-impl-rounds.json"), {
    ...round(
      "mixed-impl-audit-01..01",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [
        phase("audit", "codex", "audit-alpha", 60_000),
        phase("rebut", "codex", "audit-alpha", 120_000),
        phase("fix", "codex", "coder-beta", 60_000, "low"),
      ],
      commits,
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })
  writeRoundData(join(roundRoot, "mixed-plan-rounds.json"), {
    ...round(
      "mixed-plan-audit",
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-claude"),
        chosenBy: "settings",
      },
      settings,
      [
        phase("audit", "claude", "audit-claude", 60_000),
        phase("fix", "codex", "planning-fixer", 60_000),
      ],
      commits,
    ),
    phase: "detailing",
    settling: "",
  })

  await commit(
    planRoot,
    "no-assignment/ready: declare the plan ready for implementation",
    "Legacy ready marker",
    "2026-10-04T08:00:00Z",
  )
  await commit(
    f.root,
    "no-assignment/impl-1 obl feat(audit-round): fixture step",
    "coder-alpha low\nImplementation took 10 min.",
    "2026-10-04T09:00:00Z",
  )
  const noAssignmentAudit = await commit(
    f.root,
    "no-assignment/impl-audit-1 obl clean: record the whole-plan audit",
    "coder-alpha low",
    "2026-10-04T10:00:00Z",
  )
  await commit(
    planRoot,
    "no-assignment/closed obl: close the fixture plan",
    "coder-alpha low",
    "2026-10-04T11:00:00Z",
  )
  const noAssignmentArchive = await archivePlan(planRoot, "no-assignment", [
    "repo-edu",
  ])
  writeRoundData(join(noAssignmentArchive, "no-assignment-impl-rounds.json"), {
    ...round(
      "no-assignment-impl-audit-01..01",
      1,
      "2026-10-04T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-admission"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-admission", 60_000)],
      [{ repository: "repo-edu", sha: noAssignmentAudit }],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  await commit(
    planRoot,
    "effort-mixed/ready: declare the plan ready for implementation",
    "Coder: codex coder-alpha low",
    "2026-10-05T08:00:00Z",
  )
  await commit(
    f.root,
    "effort-mixed/impl-1 obl feat(audit-round): fixture step",
    "coder-alpha low\nImplementation took 10 min.",
    "2026-10-05T09:00:00Z",
  )
  const effortMixedAudit = await commit(
    f.root,
    "effort-mixed/impl-audit-1 obl clean: record the whole-plan audit",
    "coder-alpha low",
    "2026-10-05T10:00:00Z",
  )
  await commit(
    planRoot,
    "effort-mixed/closed obl: close the fixture plan",
    "coder-alpha low",
    "2026-10-05T11:00:00Z",
  )
  const effortMixedArchive = await archivePlan(planRoot, "effort-mixed", [
    "repo-edu",
  ])
  writeRoundData(join(effortMixedArchive, "effort-mixed-impl-rounds.json"), {
    ...round(
      "effort-mixed-impl-audit-01..01",
      1,
      "2026-10-05T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-admission"),
        chosenBy: "settings",
      },
      settings,
      [
        phase("audit", "codex", "audit-admission", 60_000),
        phase("fix", "codex", "coder-alpha", 60_000, "high"),
      ],
      [{ repository: "repo-edu", sha: effortMixedAudit }],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })
  writeRoundData(join(roundRoot, "mixed-plan-rounds.json"), {
    ...round(
      "mixed-plan-audit",
      2,
      "2026-10-03T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-third"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-third", 60_000)],
      commits,
      [finding("kept yield"), finding("unmatched work", "unmatched")],
    ),
    phase: "detailing",
    settling: "",
  })

  const visible: {
    readonly text: string
    readonly format?: TerminalWriteMode
  }[] = []
  const paged: string[] = []
  const errors: string[] = []
  const commandOptions = {
    repoEduRoot: f.root,
    settings: {
      ...testSettings,
      coders: [
        { assistant: "codex", model: "coder-alpha", effort: "low" },
        { assistant: "codex", model: "coder-beta", effort: "low" },
      ],
    },
    terminal: {
      write: (text, format) => visible.push({ text, format }),
      status: () => {},
      clear: () => {},
    },
    pager: async (text) => {
      // The reader leaves the view before the read-out is printed.
      assert.equal(visible.length, 0)
      paged.push(text)
    },
    emergency: (text) => errors.push(text),
  } satisfies Parameters<typeof runCommand>[2]
  const code = await runCommand(
    ["models", "--all", "--all-models"],
    f.runtime,
    commandOptions,
  )
  assert.equal(code, 0, errors.join("\n"))
  assert.equal(visible.length, 1)
  assert.equal(visible[0].format, "markdown")
  const output = visible[0].text
  assert.deepEqual(paged, [output])
  const winnerHeadings =
    /^## (?:Planning|Implementation) (?:ruling|ruler) winners$/gm
  const expectedWinnerHeadings = [
    "## Planning ruling winners",
    "## Implementation ruling winners",
    "## Planning ruler winners",
    "## Implementation ruler winners",
  ]
  assert.deepEqual(output.match(winnerHeadings), expectedWinnerHeadings)
  assert.match(output, /## Planning auditors/)
  assert.match(output, /## Implementation auditors/)
  assert.match(output, /audit-alpha xhigh/)
  assert.match(output, /audit-claude xhigh/)
  assert.match(output, /audit-third xhigh/)
  const thinImplementation = implementationAuditors(output, "A/B").split(
    "Fewer than 5 shared plans:\n\n",
  )[1]
  assert.match(
    thinImplementation,
    /\| audit-alpha xhigh \| 0 \| 0 in 0 \| — \| 0 in 0 \| — \| 3\.0 \| 0% \|/,
  )
  assert.equal(
    thinImplementation.match(/\| audit-admission xhigh \|/g)?.length,
    1,
  )
  assert.doesNotMatch(output, /more shared plan/)
  assert.match(
    output,
    /\| audit-third xhigh \| 1 \| 1 in 1 \| 1\.00 \| 1 in 1 \| 1\.00 \| 1\.0 \| 0% \|/,
  )
  assert.match(output, /## Coders/)
  assert.match(output, /\| coder-alpha low \| 1 \| 1 \| 1 \| 1\.00 \| 10\.0 \|/)
  assert.match(output, /## Excluded plans/)
  assert.match(output, /## Planning rounds by plan/)
  assert.match(output, /## Implementation rounds by plan/)
  assert.match(output, /mixed: coder-alpha low, coder-beta low/)
  assert.match(output, /effort-mixed: coder-alpha high, coder-alpha low/)
  assert.doesNotMatch(output, /no-assignment:/)
  const coders = coderSection(output, "A/B")
  assert.match(
    coders,
    /coder-alpha low needs 2 more plans before it is compared\./,
  )
  assert.equal(coders.match(/coder-alpha low needs/g)?.length, 1)
  assert.doesNotMatch(coders, /coder-beta low/)
  assert.doesNotMatch(coders, /coder-alpha high/)
  assert.doesNotMatch(coders, /needs 0 more/)
  assert.doesNotMatch(output, /planning-fixer/)
  assert.match(output, /The records do not separate one coder clearly\./)
  assert.doesNotMatch(output, /codex-vet low/)
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  visible.length = 0
  assert.equal(await runCommand(["models"], f.runtime, commandOptions), 0)
  assert.equal(visible.length, 1)
  assert.doesNotMatch(visible[0].text, winnerHeadings)
  assert.doesNotMatch(visible[0].text, /## Excluded plans/)
  assert.doesNotMatch(visible[0].text, /## Planning rounds by plan/)
  assert.doesNotMatch(visible[0].text, /## Implementation rounds by plan/)
  assert.doesNotMatch(visible[0].text, /mixed:/)
  assert.match(visible[0].text, /## Later rulings\n\nNo later rulings\./)
  assert.ok(visible[0].text.endsWith("\n"))
  assert.ok(!visible[0].text.endsWith("\n\n"))
  visible.length = 0
  assert.equal(
    await runCommand(["models", "--winners"], f.runtime, commandOptions),
    0,
  )
  assert.deepEqual(
    visible[0].text.match(winnerHeadings),
    expectedWinnerHeadings,
  )
  assert.doesNotMatch(
    visible[0].text,
    /^## .*by auditor and judge|^## .*rounds by plan|^## Excluded plans/m,
  )
  visible.length = 0
  assert.equal(
    await runCommand(
      ["models", "--from", "04-10", "--all", "--all-models"],
      f.runtime,
      {
        ...commandOptions,
        now: () => new Date(2026, 9, 6).getTime(),
      },
    ),
    0,
  )
  assert.match(
    visible[0].text,
    /\| coder-alpha low \| 1 \| 1 \| 1 \| 1\.00 \| 10\.0 \|/,
  )
  assert.match(
    visible[0].text,
    /effort-mixed: coder-alpha high, coder-alpha low/,
  )
  assert.doesNotMatch(
    visible[0].text,
    /audit-alpha|audit-claude|audit-third|coder-beta/,
  )
})

test("models keeps xhigh models by default with a header notice and treats --all and --all-models independently", async (t) => {
  const f = await modelFixture(t)
  const auditCommit = await commit(
    f.root,
    "example/impl-audit-1 obx clean: fixture audit",
    "coder-xhigh xhigh",
    "2026-10-02T10:00:00Z",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const planFile = join(f.roundRoot, "example-plan-rounds.json")
  writeRoundData(planFile, {
    ...round(
      "example-plan-audit",
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-xhigh", "xhigh"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "claude", "audit-xhigh", 60_000, "xhigh")],
      commits,
    ),
    phase: "detailing",
    settling: "",
  })
  writeRoundData(planFile, {
    ...round(
      "example-plan-audit",
      2,
      "2026-10-02T11:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-high", "high"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-high", 60_000, "high")],
      commits,
    ),
    phase: "detailing",
    settling: "",
  })
  writeRoundData(join(f.roundRoot, "high-only-impl-rounds.json"), {
    ...round(
      "high-only-impl-audit-01..01",
      1,
      "2026-10-02T12:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-high", "high"),
        chosenBy: "settings",
      },
      settings,
      [phase("fix", "codex", "coder-high", 60_000, "high")],
      commits,
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const visible: string[] = []
  const errors: string[] = []
  const options = {
    repoEduRoot: f.root,
    settings: testSettings,
    now: () => new Date(2026, 9, 10, 12).getTime(),
    terminal: {
      write: (text) => visible.push(text),
      status: () => {},
      clear: () => {},
    },
    emergency: (text) => errors.push(text),
  } satisfies Parameters<typeof runCommand>[2]
  const run = async (argv: string[]) => {
    assert.equal(
      await runCommand(argv, f.runtime, options),
      0,
      errors.join("\n"),
    )
    return visible.pop() ?? ""
  }

  const notice =
    "Comparing xhigh effort models (pass --all-models to include all models and efforts)."

  const defaultOut = await run(["models"])
  assert.ok(
    defaultOut.startsWith(
      `# Model read-out\n\n${notice}\n\n## Planning auditors`,
    ),
  )
  assert.match(defaultOut, /audit-xhigh xhigh/)
  assert.doesNotMatch(defaultOut, /audit-high high|coder-high high/)
  assert.doesNotMatch(
    defaultOut,
    /## Planning rounds by plan|## Excluded plans/,
  )

  const fromDefault = await run(["models", "--from", "01-10"])
  assert.ok(
    fromDefault.startsWith(
      `# Model read-out\n\nRuns from 01-10-2026 (local midnight).\n\n${notice}\n\n## Planning auditors`,
    ),
  )

  const allOnly = await run(["models", "--all"])
  assert.ok(
    allOnly.startsWith(`# Model read-out\n\n${notice}\n\n## Planning auditors`),
  )
  assert.match(allOnly, /## Planning rounds by plan/)
  assert.match(allOnly, /## Excluded plans\n\nNo plans are excluded\./)
  assert.match(allOnly, /audit-xhigh xhigh/)
  assert.doesNotMatch(allOnly, /audit-high high|coder-high high/)

  const allModelsOnly = await run(["models", "--all-models"])
  assert.ok(
    allModelsOnly.startsWith("# Model read-out\n\n## Planning auditors"),
  )
  assert.doesNotMatch(allModelsOnly, /Comparing xhigh effort models/)
  assert.match(allModelsOnly, /audit-xhigh xhigh/)
  assert.match(allModelsOnly, /audit-high high/)
  assert.doesNotMatch(
    allModelsOnly,
    /## Planning rounds by plan|## Excluded plans|## Planning ruling winners/,
  )

  const fromAllModels = await run(["models", "--from", "01-10", "--all-models"])
  assert.ok(
    fromAllModels.startsWith(
      "# Model read-out\n\nRuns from 01-10-2026 (local midnight).\n\n## Planning auditors",
    ),
  )
  assert.doesNotMatch(fromAllModels, /Comparing xhigh effort models/)

  const allAndAllModels = await run(["models", "--all", "--all-models"])
  assert.doesNotMatch(allAndAllModels, /Comparing xhigh effort models/)
  assert.match(allAndAllModels, /## Planning rounds by plan/)
  assert.match(allAndAllModels, /audit-high high/)
  assert.match(allAndAllModels, /high-only: coder-high high/)

  const noticeFor = async (
    excluded: readonly string[],
    argv: string[] = ["models"],
  ) => {
    assert.equal(
      await runCommand(argv, f.runtime, {
        ...options,
        settings: { ...testSettings, modelReadOutExclusions: [...excluded] },
      }),
      0,
      errors.join("\n"),
    )
    return visible.pop() ?? ""
  }

  assert.ok(
    (await noticeFor(["gpt-5.6-sol"])).startsWith(
      "# Model read-out\n\nComparing xhigh effort models, excluding gpt-5.6-sol (pass --all-models to include all models and efforts).\n\n## Planning auditors",
    ),
  )
  assert.ok(
    (
      await noticeFor(["gpt-5.6-sol", "gpt-6.2-sol"], ["models", "--all"])
    ).startsWith(
      "# Model read-out\n\nComparing xhigh effort models, excluding gpt-5.6-sol and gpt-6.2-sol (pass --all-models to include all models and efforts).\n\n## Planning auditors",
    ),
  )
  assert.ok(
    (
      await noticeFor([
        "gpt-5.6-sol",
        "gpt-6.2-sol",
        "audit-xhigh",
        "gpt-5.6-sol",
      ])
    ).startsWith(
      "# Model read-out\n\nComparing xhigh effort models, excluding gpt-5.6-sol, gpt-6.2-sol and audit-xhigh (pass --all-models to include all models and efforts).\n\n## Planning auditors",
    ),
  )
  assert.doesNotMatch(
    await noticeFor(["gpt-5.6-sol", "gpt-6.2-sol"], ["models", "--all-models"]),
    /Comparing xhigh effort models/,
  )
})
