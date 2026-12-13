import assert from "node:assert/strict"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { replayRows } from "../replay.js"
import { readPlanRoundData } from "../round-data-files.js"
import {
  runCommand,
  singleAuditorSettings,
  splitAuditorSettings,
  testSettings,
} from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { phaseStream, testContext } from "./helpers.js"
import { auditFixture, roundFixture } from "./round-fixture.js"

test("a ruling resumes the fix and the remaining auditor sequence without replaying internal prompts", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const reply = "Choose option 1.\nKeep the existing range."
  let requests = 0
  const code = await runCommand(
    ["round", "example.md", "1", "--auditor", "codex,claude", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      awaitAnswer: async () => {
        requests++
        // The notice names the ruling; the chat, not the terminal, shows its text.
        assert.ok(
          f.visible.some((text) => text.includes("Your ruling is needed")),
        )
        assert.equal(
          f.visible.some((text) => text.includes("Written ruling by fix")),
          false,
        )
        const stream = await phaseStream(
          "codex",
          {
            status: "finished",
            reason: null,
            closingNote: "Applied the ruling.",
            settling: null,
          },
          "fix-session",
        )
        await f.configure({
          phases: {
            ...f.phases,
            fix: {
              ...(f.phases.fix as Record<string, unknown>),
              assistants: { codex: { stream } },
              commits: [
                {
                  cwd: f.repoRoot,
                  subject:
                    "example/impl-audit-1 oth growth-none c1 fix(audit-round): apply ruling",
                },
              ],
            },
          },
        })
        return { rulings: [], choices: [], reply }
      },
    },
  )
  assert.equal(code, 0, f.errors.join("\n"))
  assert.equal(requests, 1)
  const visible = f.visible.join("\n")
  assert.match(visible, /Applied the ruling/)
  assert.doesNotMatch(
    visible,
    /Run the .* phase|Phase arguments|SKILL\.md|OpenAI Codex/,
  )
  assert.match(visible, /Next round: claude; 1 auditor entries remain\./)
  assert.match(visible, /Auditor sequence finished after 2 rounds\./)
  assert.doesNotMatch(visible, /Auditor sequence stopped/)
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as { rounds: { auditor: { chosenBy: string } }[] }
  assert.deepEqual(
    stored.rounds.map((entry) => entry.auditor.chosenBy),
    ["--auditor", "--auditor"],
  )
  const calls = await f.calls()
  assert.equal(
    calls.some((call) => call.args[0] === "resume"),
    false,
  )
  const resumed = calls.find(
    (call) => call.args[0] === "exec" && call.args.includes("fix-session"),
  )
  assert.ok(resumed)
  assert.ok(resumed.args.includes("--json"))
  assert.ok(resumed.args.includes("--approve-for-me"))
  const roundFiles = await f.roundFiles()
  assert.equal(roundFiles.length, 4)
  const firstMarkdown = roundFiles.find((name) =>
    /-01-1-round\..+\.md$/.test(name),
  )
  const firstLog = roundFiles.find((name) => /-01-1-round\..+\.log$/.test(name))
  assert.ok(firstMarkdown)
  assert.ok(firstLog)
  const markdown = await readFile(join(f.roundRoot, firstMarkdown), "utf8")
  const log = await readFile(join(f.roundRoot, firstLog), "utf8")
  assert.ok(markdown.includes(`## User ruling\n\n${reply}`))
  assert.ok(log.includes(reply))
  assert.match(log, /Run the fix phase .* resumed session/)
})

/** The ruling pause lets a test act as the user editing the queue mid-round. */
async function finishFixOnReply(
  f: Awaited<ReturnType<typeof roundFixture>>,
  _judgeAnswers?: readonly string[],
  /** The advice from the widening fix that follows the resumed one. */
  settling?: { recommendation: "settle" | "keep open"; reason: string },
) {
  const stream = await phaseStream(
    "codex",
    {
      status: "finished",
      reason: null,
      closingNote: "Applied the ruling.",
      settling: null,
    },
    "fix-session",
  )
  const streams =
    settling === undefined
      ? undefined
      : [
          stream,
          await phaseStream(
            "codex",
            {
              status: "finished",
              reason: null,
              closingNote: "Applied the corrections.",
              settling,
            },
            "fix-session",
          ),
        ]
  await f.configure({
    phases: {
      ...f.phases,
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        assistants: { codex: { stream } },
        ...(streams === undefined ? {} : { streams }),
        commits: [
          {
            cwd: f.repoRoot,
            subject:
              "example/impl-audit-1 oth growth-none c1 fix(audit-round): apply ruling",
          },
        ],
      },
    },
  })
}

for (const { auditors, seeded, edit, rounds } of [
  // Extending a single round.
  { auditors: "codex", seeded: "", edit: "claude\n", rounds: 2 },
  // Emptying the queue ends the sequence after this round.
  {
    auditors: "codex,claude,atx",
    seeded: "claude\natx\n",
    edit: "",
    rounds: 1,
  },
  // Deleting the file does the same.
  { auditors: "codex claude", seeded: "claude\n", edit: null, rounds: 1 },
  // Entries may share a line, as in --auditor.
  { auditors: "codex", seeded: "", edit: "claude, a\n", rounds: 3 },
]) {
  test(`the queue file seeded with ${JSON.stringify(seeded)} takes ${JSON.stringify(edit)} before the next round`, async (t) => {
    const f = await roundFixture(t, "codex", "repo-edu", true)
    const queue = join(f.roundRoot, "example-impl-audit-01..01-queue.md")
    const code = await runCommand(
      ["round", "example.md", "1", "--auditor", auditors, "--no-watch"],
      f.runtime,
      {
        ...f.options,
        awaitAnswer: async () => {
          assert.equal(await readFile(queue, "utf8"), seeded)
          if (edit === null) await rm(queue)
          else await writeFile(queue, edit)
          await finishFixOnReply(f)
          return { rulings: [], choices: [], reply: "Choose option 1." }
        },
      },
    )
    assert.equal(code, 0, f.errors.join("\n"))
    assert.equal((await f.roundFiles()).length, rounds * 2)
    const visible = f.visible.join("\n")
    assert.ok(
      visible.includes(
        `Queued after this round: ${seeded.trim().split("\n").join(", ") || "none"}. Edit ${queue} to add or remove rounds.`,
      ),
    )
    assert.match(
      visible,
      new RegExp(
        `Auditor sequence finished after ${rounds} round${rounds === 1 ? "" : "s"}\\.`,
      ),
    )
    // The finished sequence keeps its emptied queue as a round file.
    assert.equal(await readFile(queue, "utf8"), "")
  })
}

test("a malformed queue edit stops the sequence and names the entry", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const queue = join(f.roundRoot, "example-impl-audit-01..01-queue.md")
  const code = await runCommand(
    ["round", "example.md", "1", "--auditor", "codex,claude", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      awaitAnswer: async () => {
        await writeFile(queue, "claude\nclaud\n")
        await finishFixOnReply(f)
        return { rulings: [], choices: [], reply: "Choose option 1." }
      },
    },
  )
  assert.equal(code, 1)
  assert.ok(
    f.errors
      .join("\n")
      .includes(`${queue}: Auditor entry 2 (claud): expected claude, codex`),
  )
  assert.equal((await f.roundFiles()).length, 2)
  // The stopped sequence keeps the edit it refused.
  assert.equal(await readFile(queue, "utf8"), "claude\nclaud\n")
})

test("a commit audit keeps no queue file", async (t) => {
  const f = await roundFixture(t)
  assert.equal(
    await runCommand(
      ["round-commits", "HEAD", "--no-watch"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  assert.doesNotMatch(
    f.visible.join("\n"),
    /Queued after this round|Auditor sequence/,
  )
})

/** A widening fix returns its recommendation with the result. */
async function configureWideningSeries(
  f: Awaited<ReturnType<typeof roundFixture>>,
  settling: { recommendation: "settle" | "keep open"; reason: string },
) {
  const stream = await phaseStream(
    "codex",
    {
      status: "finished",
      reason: null,
      closingNote: "Applied the corrections.",
      settling,
    },
    "fix-session",
  )
  await f.configure({
    phases: {
      ...f.phases,
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        stream,
        assistants: { claude: { stream }, codex: { stream } },
      },
    },
  })
}

test("one plan uses its planning and implementation auditor lists independently", async (t) => {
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
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: [
          await phaseStream("claude", auditFixture(), "audit-session"),
          await phaseStream("codex", auditFixture(), "audit-session"),
        ],
      },
    },
  })

  for (const args of [
    ["round", "example.md", "plan", "--no-watch"],
    ["round", "example.md", "1", "--no-watch"],
  ])
    assert.equal(
      await runCommand(args, f.runtime, {
        ...f.options,
        settings: splitAuditorSettings,
      }),
      0,
      `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
    )

  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["claude", "codex"],
  )
})

for (const target of [
  {
    name: "plan-repo commit target",
    args: ["plan@HEAD"],
    workClass: "planning",
    assistant: "claude",
  },
  {
    name: "Repo Edu commit target",
    args: ["HEAD"],
    workClass: "implementation",
    assistant: "codex",
  },
  {
    name: "two-repo commit target",
    args: ["HEAD", "plan@HEAD"],
    workClass: "implementation",
    assistant: "codex",
  },
] as const) {
  test(`${target.name} uses the ${target.workClass} auditor list`, async (t) => {
    const f = await roundFixture(
      t,
      target.assistant,
      target.args[0] === "plan@HEAD" ? "plan" : "repo-edu",
      false,
      null,
      false,
      "repo-edu",
      true,
    )
    const report = auditFixture()
    await f.configure({
      phases: {
        ...f.phases,
        audit: {
          ...(f.phases.audit as Record<string, unknown>),
          result: undefined,
          streams: [
            await phaseStream(target.assistant, report, "audit-session"),
          ],
        },
      },
    })

    assert.equal(
      await runCommand(
        ["round-commits", ...target.args, "--no-watch"],
        f.runtime,
        {
          ...f.options,
          settings: splitAuditorSettings,
        },
      ),
      0,
      `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
    )
    const audit = (await f.prompts()).find((call) =>
      call.prompt.startsWith("Run the audit phase "),
    )
    assert.equal(audit?.assistant, target.assistant)
  })
}

test("an automatic series follows the deterministic switch and stores its decision without a queue", async (t) => {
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
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--no-watch"],
      f.runtime,
      f.options,
    ),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["codex", "claude"],
  )
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Next round: claude opus high; \d+ rounds remain before the maximum\. Rule 3: claude opus high has no read of this scope yet\./,
  )
  assert.match(
    visible,
    /Implementation audit of example, step 1: automatic auditor series stopped after 2 rounds\. Rule 2: every listed auditor has a current read; the series stops\./,
  )
  const transcripts = (await f.roundFiles()).filter((name) =>
    /-1-round\..+\.md$/.test(name),
  )
  assert.equal(transcripts.length, 2)
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as {
    rounds: {
      status: string
      pool?: unknown[]
      judge: { answer: unknown } | null
    }[]
  }
  assert.deepEqual(
    stored.rounds.map((entry) => ({
      status: entry.status,
      answer: entry.judge?.answer,
    })),
    [
      {
        status: "finished",
        answer: { assistant: "claude", model: "opus", effort: "high" },
      },
      { status: "finished", answer: "stop" },
    ],
  )
  assert.deepEqual(stored.rounds[0].pool, [
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    { assistant: "claude", model: "opus", effort: "high" },
  ])
  await assert.rejects(
    readFile(join(f.roundRoot, "example-impl-audit-01..01-queue.md")),
    { code: "ENOENT" },
  )
})

test("a fast implementation series uses each class's first selection and replays its stop", async (t) => {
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
  await commitFixture(
    f.repoRoot,
    [
      "example/impl-audit-1 oth c1: defer the plan decision",
      "",
      "- [C] [plan:../plan/example.md#decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Plan decision: the plan needs a decision.",
    ].join("\n"),
  )
  const settings = structuredClone(testSettings)
  settings.defaultAuditor = "random"
  settings.planningAudit.auditors.reverse()
  settings.planningAudit.vetters = settings.implementationAudit.auditors
  settings.implementationAudit.vetters = settings.planningAudit.auditors
  // The chained planning read clears the deferral. The implementation read has a finding.
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as object),
        results: { claude: auditFixture() },
      },
    },
  })
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--fast", "--no-watch"],
      f.runtime,
      {
        ...f.options,
        settings,
        coin: () => assert.fail("A sole auditor needs no random draw"),
      },
    ),
    0,
    f.errors.join("\n"),
  )

  const data = await readPlanRoundData(f.roundRoot, "example")
  assert.deepEqual(
    data.planning?.map((round) => round.lanes[0].auditor.assistant),
    ["claude"],
  )
  assert.deepEqual(
    data.planning?.[0].lanes[0].settings.vetters.map((vet) => vet.assistant),
    ["codex"],
  )
  assert.deepEqual(
    data.implementation?.map((round) => round.answer?.pool),
    [[settings.implementationAudit.auditors[0]]],
  )
  assert.deepEqual(
    data.implementation?.[0].lanes[0].settings.vetters.map(
      (vet) => vet.assistant,
    ),
    ["claude"],
  )
  const reviews = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the vet phase "),
  )
  assert.deepEqual(
    reviews.map((call) => call.assistant),
    ["claude"],
  )
  const replay = await replayRows(testContext(f.repoRoot))
  assert.deepEqual(
    replay.map((row) => [row.computed, row.matches]),
    [["stop", true]],
  )
})

test("a fast manual queue keeps a stopped round's auditor and selects its eligible vetter", async (t) => {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    "c",
    false,
    "repo-edu",
    false,
    true,
  )
  const settings = structuredClone(testSettings)
  settings.implementationSelfVetExclusions = ["claude", "codex"]
  settings.implementationAudit.vetters = [
    ...settings.implementationAudit.auditors.toReversed(),
    { assistant: "gemini", ...settings.defaults.gemini },
  ]
  const options = { ...f.options, settings }
  const command = [
    "round",
    "example.md",
    "1",
    "--fast",
    "--no-watch",
    "--auditor",
  ]
  await f.configure({
    phases: {
      ...f.phases,
      vet: {
        ...(f.phases.vet as object),
        result: { status: "failed", reason: "Vetter stopped", report: null },
      },
    },
  })
  assert.equal(await runCommand([...command, "claude"], f.runtime, options), 1)
  assert.match(
    f.visible.join("\n"),
    /^Rerun: pnpm audit-round round example\.md 1 --fast --auditor claude --no-watch$/m,
  )
  await f.configure({ phases: f.phases })
  assert.equal(
    await runCommand([...command, "codex"], f.runtime, options),
    0,
    f.errors.join("\n"),
  )
  const { implementation } = await readPlanRoundData(f.roundRoot, "example")
  assert.deepEqual(
    implementation?.map((round) => [
      round.round,
      round.status,
      round.lanes[0].auditor.assistant,
      round.lanes[0].settings.vetters.map((vet) => vet.assistant),
    ]),
    [
      [1, "finished", "claude", ["codex"]],
      [2, "finished", "codex", ["claude"]],
    ],
  )
})

test("an archived plan without --auditor is refused", async (t) => {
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
  const archive = join(f.planRoot, "archive/example")
  const archivedPlan = join(archive, "plan.md")
  await mkdir(archive, { recursive: true })
  await rm(join(f.activeRoot, "example-widen.md"))
  await rename(join(f.activeRoot, "example.md"), archivedPlan)

  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--no-watch"],
      f.runtime,
      f.options,
    ),
    1,
  )
  assert.match(f.errors.join("\n"), /Archived plans are not audit targets/)
  await assert.rejects(f.prompts())
})

test("a random default auditor opens the series on the coin before deterministic selection", async (t) => {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    "c",
    false,
    "repo-edu",
    false,
    true,
  )
  const settings = structuredClone(testSettings)
  settings.defaultAuditor = "random"
  const counts: number[] = []

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings,
      coin: (count) => {
        counts.push(count)
        return 1
      },
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["claude", "codex"],
  )
  // The coin picks one entry of the whole list, once for the scope's series.
  assert.deepEqual(counts, [settings.implementationAudit.auditors.length])
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as {
    rounds: { auditor: { assistant: string; chosenBy: string } }[]
  }
  assert.deepEqual(
    stored.rounds.map((entry) => entry.auditor.chosenBy),
    ["settings", "settings"],
  )
})

test("--first replaces the default auditor's first round before deterministic selection", async (t) => {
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
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--first", "ab", "--no-watch"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["claude", "codex"],
  )
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as { rounds: { auditor: { chosenBy: string } }[] }
  assert.deepEqual(
    stored.rounds.map((entry) => entry.auditor.chosenBy),
    ["--first", "settings"],
  )
  // The selection names the listed Claude auditor, so it opens the series in
  // the configured first entry's place and the runner continues the list.
  for (const argument of ["--model", "opus", "--effort", "high"])
    assert.ok(audits[0].args.includes(argument), audits[0].args.join(" "))
  for (const argument of [
    "-m",
    "gpt-5.6-sol",
    "-c",
    "model_reasoning_effort=high",
  ])
    assert.ok(audits[1].args.includes(argument), audits[1].args.join(" "))
  const firstLog = (await f.roundFiles()).find((name) =>
    /-01-1-round\..+\.log$/.test(name),
  )
  assert.ok(firstLog)
  assert.match(
    await readFile(join(f.roundRoot, firstLog), "utf8"),
    /audit +claude +\S+ +high +--first/,
  )
  const visible = f.visible.join("\n")
  assert.match(visible, /Next round: codex gpt-5\.6-sol high;/)
  assert.match(
    visible,
    /Implementation audit of example, step 1: automatic auditor series stopped after 2 rounds\./,
  )
  await assert.rejects(
    readFile(join(f.roundRoot, "example-impl-audit-01..01-queue.md")),
    { code: "ENOENT" },
  )
})

test("an automatic series needs a current read from each listed model of one assistant", async (t) => {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    "c",
    false,
    "repo-edu",
    false,
    true,
  )
  const settings = structuredClone(testSettings)
  settings.implementationAudit.auditors = [
    { assistant: "claude", model: "claude-fable-5-1", effort: "high" },
    { assistant: "claude", model: "opus", effort: "xhigh" },
  ]
  // The alias resolves to a release at startup. The round data names each
  // round's auditor by that release, so the auditor list offers it under that name.
  await f.configure({
    phases: f.phases,
    releases: { opus: "claude-opus-5-5" },
  })

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const prompts = await f.prompts()
  const audits = prompts.filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["claude", "claude"],
  )
  for (const argument of ["--model", "claude-fable-5-1", "--effort", "high"])
    assert.ok(audits[0].args.includes(argument), audits[0].args.join(" "))
  for (const argument of ["--model", "opus", "--effort", "xhigh"])
    assert.ok(audits[1].args.includes(argument), audits[1].args.join(" "))
  // The class's panel vets each round whichever Claude model audited.
  assert.deepEqual(
    prompts
      .filter((call) => call.prompt.startsWith("Run the vet phase "))
      .map((call) => call.assistant),
    ["claude", "claude"],
  )
  assert.match(
    f.visible.join("\n"),
    /automatic auditor series stopped after 2 rounds\. Rule 2:/,
  )
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as { rounds: { pool?: unknown[]; judge: { answer: unknown } | null }[] }
  assert.deepEqual(stored.rounds[0].judge?.answer, {
    assistant: "claude",
    model: "claude-opus-5-5",
    effort: "xhigh",
  })
  assert.equal(stored.rounds[1].judge?.answer, "stop")
  assert.deepEqual(stored.rounds[0].pool, [
    { assistant: "claude", model: "claude-fable-5-1", effort: "high" },
    { assistant: "claude", model: "claude-opus-5-5", effort: "xhigh" },
  ])
})

test("a --first selection outside the target class's auditor list is refused before any round", async (t) => {
  const f = await roundFixture(
    t,
    "claude",
    "plan",
    false,
    null,
    false,
    "plan",
    true,
    true,
  )
  const settings = structuredClone(testSettings)
  settings.planningAudit.auditors = [
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ]
  settings.implementationAudit.auditors = [
    { assistant: "claude", model: "claude-fable-5-1", effort: "xhigh" },
  ]
  assert.equal(
    await runCommand(
      ["round", "example.md", "plan", "--first", "atx", "--no-watch"],
      f.runtime,
      { ...f.options, settings },
    ),
    2,
  )
  assert.match(
    f.errors.join("\n"),
    /--first atx resolves to claude claude-fable-5-1 xhigh, which the auditor list planningAudit\.auditors in settings\.json does not hold\. Name a listed auditor: codex gpt-5\.6-sol high\./,
  )
  await assert.rejects(f.prompts(), { code: "ENOENT" })
})

test("an automatic series stops when its fix reopens the plan", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    true,
    "b",
    false,
    "plan",
    false,
    true,
    false,
  )
  const settled = join(f.activeRoot, "example.md")
  const widening = join(f.activeRoot, "example-widen.md")

  assert.equal(
    await runCommand(["round", "example.md", "--no-watch"], f.runtime, {
      ...f.options,
      awaitAnswer: async () => {
        await rm(widening)
        await rename(settled, widening)
        await finishFixOnReply(f)
        return { rulings: [], choices: [], reply: "Reopen the plan." }
      },
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )

  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 1)
  assert.equal(
    (await f.prompts()).some((call) =>
      call.prompt.startsWith("Run the judge phase"),
    ),
    false,
  )
  assert.match(
    f.visible.join("\n"),
    /Plan audit of example: automatic auditor series stopped after 1 round because the plan changed from detailing to widening\./,
  )
  const {
    rounds: [stored],
  } = JSON.parse(
    await readFile(join(f.roundRoot, "example-plan-rounds.json"), "utf8"),
  ) as { rounds: { status: string; judge: unknown }[] }
  assert.deepEqual(
    { status: stored.status, judge: stored.judge },
    { status: "finished", judge: null },
  )
})

test("a manual queue follows a plan reopened by its fix", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    true,
    "b",
    false,
    "plan",
    false,
    true,
    false,
  )
  const settled = join(f.activeRoot, "example.md")
  const widening = join(f.activeRoot, "example-widen.md")

  assert.equal(
    await runCommand(
      ["round", "example.md", "--auditor", "codex,claude", "--no-watch"],
      f.runtime,
      {
        ...f.options,
        awaitAnswer: async () => {
          await rm(widening)
          await rename(settled, widening)
          f.auditSettling(
            "keep open",
            "The reopened decision still needs evidence.",
          )
          await finishFixOnReply(f, undefined, {
            recommendation: "keep open",
            reason: "The reopened decision still needs evidence.",
          })
          return { rulings: [], choices: [], reply: "Reopen the plan." }
        },
      },
    ),
    0,
    f.errors.join("\n"),
  )

  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 2)
  const argumentsLine = /^Phase arguments \(JSON array\): (.+)$/m.exec(
    audits[1].prompt,
  )
  assert.ok(argumentsLine)
  assert.equal((JSON.parse(argumentsLine[1]) as string[])[1], widening)
})

test("an automatic series stops at its configured maximum", async (t) => {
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
  const settings = structuredClone(testSettings)
  settings.maximumAutomaticRounds = 1

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings,
    }),
    0,
    f.errors.join("\n"),
  )
  assert.equal(
    (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length,
    1,
  )
  assert.match(
    f.visible.join("\n"),
    /Implementation audit of example, step 1: automatic auditor series reached its maximum of 1 round\./,
  )
})

test("a clean automatic audit follows the deterministic selection", async (t) => {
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
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--no-watch"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const prompts = await f.prompts()
  assert.deepEqual(
    prompts
      .filter((call) => call.prompt.startsWith("Run the audit phase "))
      .map((call) => call.assistant),
    ["codex", "claude"],
  )
  assert.equal(
    prompts.some((call) => /^Run the (vet|rebut|fix) phase /.test(call.prompt)),
    false,
  )
})

test("a widening series ends on its settled recommendation", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    "b",
    false,
    "plan",
    false,
    true,
    false,
  )
  await rm(join(f.activeRoot, "example.md"))
  f.auditSettling(
    "keep open",
    "Finding 1 must land before the shape can close.",
  )
  await configureWideningSeries(f, {
    recommendation: "settle",
    reason: "Finding 1 landed and no shape question remains.",
  })

  assert.equal(
    await runCommand(["round", "example-widen.md", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )
  assert.equal(
    (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length,
    1,
  )
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Plan audit of example: automatic auditor series ended after 1 round\. Widening is done: run pnpm audit-round settle example\. Rule 2: every listed auditor has a current read, and the widening recommendation is settle\./,
  )
  assert.doesNotMatch(visible, /settle recommendation/)
  const {
    rounds: [stored],
  } = JSON.parse(
    await readFile(join(f.roundRoot, "example-plan-rounds.json"), "utf8"),
  ) as {
    rounds: {
      phase: string
      settling: string
      pool?: unknown[]
      judge: { answer: string; reason: string } | null
    }[]
  }
  assert.equal(stored?.phase, "widening")
  assert.equal(
    stored?.settling,
    "settle. Finding 1 landed and no shape question remains.",
  )
  assert.deepEqual(stored?.judge, {
    answer: "settle",
    reason:
      "Rule 2: every listed auditor has a current read, and the widening recommendation is settle.",
  })
  assert.deepEqual(stored?.pool, [
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ])
})

test("a widening keep-open recommendation stops the series without settling", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    false,
    "plan",
    true,
    false,
    false,
  )
  await rm(join(f.activeRoot, "example.md"))
  f.auditSettling(
    "keep open",
    "The shape question needs evidence only the user can supply.",
  )
  await f.configure({ phases: f.phases })
  assert.equal(
    await runCommand(["round", "example-widen.md", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )
  // A clean audit runs no fix, so the audit report's closing line is the retained recommendation.
  const {
    rounds: [stored],
  } = JSON.parse(
    await readFile(join(f.roundRoot, "example-plan-rounds.json"), "utf8"),
  ) as { rounds: { settling: string }[] }
  assert.equal(
    stored?.settling,
    "keep open. The shape question needs evidence only the user can supply.",
  )
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Plan audit of example: automatic auditor series stopped after 1 round\. Rule 2: every listed auditor has a current read; keep open\. The shape question needs evidence only the user can supply\./,
  )
})

test("a detailing series ends ready after every represented assistant has a current read", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "plan",
    false,
    null,
    false,
    "plan",
    true,
    false,
    false,
  )
  await rm(join(f.activeRoot, "example-widen.md"))
  assert.equal(
    await runCommand(["round", "example.md", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Plan audit of example: automatic auditor series ended after 1 round\. Detailing is done: run pnpm audit-round ready example\. Rule 2: every listed auditor has a current read; the detailing plan is ready\./,
  )
  const {
    rounds: [stored],
  } = JSON.parse(
    await readFile(join(f.roundRoot, "example-plan-rounds.json"), "utf8"),
  ) as {
    rounds: {
      phase: string
      pool?: unknown[]
      judge: { answer: string; reason: string } | null
    }[]
  }
  assert.equal(stored?.phase, "detailing")
  assert.deepEqual(stored?.judge, {
    answer: "ready",
    reason:
      "Rule 2: every listed auditor has a current read; the detailing plan is ready.",
  })
  assert.deepEqual(stored?.pool, [
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ])
})

test("a failed round stops a scope list before later scopes", async (t) => {
  const f = await roundFixture(t)
  await rm(join(f.activeRoot, "example.md"))
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as object),
        assistants: undefined,
        result: undefined,
        stream: await phaseStream(
          "codex",
          { status: "failed", reason: "Audit failure", report: null },
          "audit-session",
        ),
      },
    },
  })

  assert.equal(
    await runCommand(
      ["round", "example-widen.md", "1,2", "--no-watch"],
      f.runtime,
      f.options,
    ),
    1,
  )
  assert.equal(
    (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length,
    1,
  )
  const visible = f.visible.join("\n")
  assert.match(visible, /Auditor sequence stopped: this round failed\./)
  assert.match(visible, /Scope list stopped before 2\./)
})

test("a configured Claude fixer starts and resumes the fix whoever audited", async (t) => {
  const f = await roundFixture(t, "claude", "repo-edu", true)
  const settings = structuredClone(testSettings)
  settings.coders[0].assistant = "claude"
  const code = await runCommand(
    ["round", "example.md", "1", "--auditor", "a", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings,
      awaitAnswer: async () => {
        const stream = await phaseStream(
          "claude",
          {
            status: "finished",
            reason: null,
            closingNote: "Applied the ruling.",
            settling: null,
          },
          "fix-session",
        )
        await f.configure({
          phases: {
            ...f.phases,
            fix: {
              ...(f.phases.fix as Record<string, unknown>),
              assistants: { claude: { stream } },
              commits: [
                {
                  cwd: f.repoRoot,
                  subject:
                    "example/impl-audit-1 ath growth-none c1 fix(audit-round): apply ruling",
                },
              ],
            },
          },
        })
        return { rulings: [], choices: [], reply: "Choose option 1." }
      },
    },
  )
  assert.equal(code, 0, f.errors.join("\n"))
  const fixes = (await f.prompts()).filter((call) =>
    /^Run the fix phase /.test(call.prompt),
  )
  assert.deepEqual(
    fixes.map((call) => [call.assistant, call.args.includes("--resume")]),
    [
      ["claude", false],
      ["claude", true],
    ],
  )
  const resumed = fixes[1].args
  assert.equal(resumed[resumed.indexOf("--resume") + 1], "fix-session")
  const { log } = await f.records()
  assert.ok(
    log.includes(
      `Source file: ${join(f.repoRoot, ".agents/skills/fix/references/workflow.md")} `,
    ),
  )
  assert.match(log, /fix +claude /)
})

test("a scope list runs one automatic series per scope in list order", async (t) => {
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
  await f.steps(2)
  assert.equal(
    await runCommand(["round", "example.md", "1,2", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )
  assert.equal(
    (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length,
    2,
  )
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Implementation audit of example, step 1: automatic auditor series stopped after 1 round\./,
  )
  assert.match(
    visible,
    /Next scope: Implementation audit of example, step 2; 0 scopes remain after it\./,
  )
  assert.match(
    visible,
    /Implementation audit of example, step 2: automatic auditor series stopped after 1 round\./,
  )
  assert.doesNotMatch(visible, /Scope list stopped/)
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as {
    rounds: { target: string; round: number; scope: string }[]
  }
  assert.deepEqual(
    stored.rounds.map((entry) => [entry.target, entry.round, entry.scope]),
    [
      ["example-impl-audit-01..01", 1, "1"],
      ["example-impl-audit-02..02", 1, "2"],
    ],
  )
})

test("a ruling left unanswered stops the scope list before its later scopes", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  assert.equal(
    await runCommand(
      ["round", "example.md", "1,2,3-4", "--no-watch"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  assert.equal(
    (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length,
    1,
  )
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Auditor sequence stopped: this round required your ruling\./,
  )
  assert.match(visible, /Scope list stopped before 2, 3-4\./)
})

test("a scope list is refused beside --auditor", async (t) => {
  const f = await roundFixture(t)
  assert.equal(
    await runCommand(
      ["round", "example.md", "1,2", "--auditor", "codex"],
      f.runtime,
      f.options,
    ),
    2,
  )
  assert.match(f.errors.join("\n"), /Use --auditor with one scope/)
  assert.deepEqual(await f.roundFiles(), [])
})

test("a rerun opens on the assistant without a current read and names its claimed round", async (t) => {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    "c",
    false,
    "repo-edu",
    false,
    true,
  )
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "a", "--no-watch"],
      f.runtime,
      f.options,
    ),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const settings = structuredClone(testSettings)
  settings.defaultAuditor = "random"
  const counts: number[] = []
  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings,
      coin: (count) => {
        counts.push(count)
        return 1
      },
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["claude", "codex"],
  )
  // The retained claude read opens the rerun on codex; the coin is never thrown.
  assert.deepEqual(counts, [])
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Opening round: codex gpt-5\.6-sol high\. Rule 3: codex gpt-5\.6-sol high has no read of this scope yet\./,
  )
  assert.match(
    visible,
    /Implementation audit of example, step 1: automatic auditor series stopped after 1 round\. Rule 2: every listed auditor has a current read; the series stops\./,
  )
  const transcripts = (await f.roundFiles()).filter((name) =>
    /-1-round\..+\.md$/.test(name),
  )
  assert.deepEqual(transcripts.toSorted(), [
    "example-impl-audit-01..01-01-1-round.abh.md",
    "example-impl-audit-01..01-02-1-round.obh.md",
  ])
  const second = await readFile(
    join(f.roundRoot, "example-impl-audit-01..01-02-1-round.obh.md"),
    "utf8",
  )
  assert.match(
    second,
    /^# Implementation audit of .*example\.md, step 1 \(round 2\)\n/,
  )
})
