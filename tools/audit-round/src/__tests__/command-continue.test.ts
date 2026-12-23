import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { readPlanRoundData } from "../round-data-files.js"
import { documentTag, seriesArchiveFolder } from "../round-paths.js"
import {
  runCommand,
  singleAuditorSettings,
  testSettings,
} from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { phaseStream } from "./helpers.js"
import { rebutFixture, roundFixture, vetFixture } from "./round-fixture.js"

/**
 * A continued round's landed B makes its auditor's read stale, so the series
 * would read again. The continuation tests follow the continued round alone.
 */
const continuedRoundSettings = {
  ...singleAuditorSettings,
  maximumAutomaticRounds: 1,
}

test("a fast rerun after the fix keeps both vetters and their measurements", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    true,
    "repo-edu",
    false,
    true,
  )
  const settings = structuredClone(continuedRoundSettings)
  settings.implementationAudit.vetters = [
    { assistant: "claude", ...settings.defaults.claude },
    { assistant: "codex", ...settings.defaults.codex },
  ]
  const options = { ...f.options, settings }
  const command = ["round", "example.md", "1"]
  const stream = await phaseStream(
    "codex",
    {
      status: "failed",
      reason: "Watch stopped",
      result: null,
    },
    "watch-session",
  )
  await f.configure({
    phases: {
      ...f.phases,
      watch: {
        ...(f.phases.watch as object),
        stream,
        assistants: { codex: { stream } },
      },
    },
  })
  assert.equal(await runCommand(command, f.runtime, options), 1)
  assert.match(f.visible.join("\n"), /\[watch\] failed: Watch stopped/)
  const records = async () =>
    (await readPlanRoundData(f.roundRoot, "example")).implementation
  const stopped = (await records())?.[0]
  assert.equal(stopped?.status, "failed")
  const measurements = stopped.allPhases.filter(
    (phase) => phase.phase === "vet",
  )
  assert.equal(measurements.length, 2)

  assert.equal(
    await runCommand([...command, "--fast", "--no-watch"], f.runtime, options),
    0,
    f.errors.join("\n"),
  )
  const finished = await records()
  assert.equal(finished?.length, 1)
  assert.equal(finished[0].status, "finished")
  assert.deepEqual(finished[0].effectiveFindings, stopped.effectiveFindings)
  assert.deepEqual(
    finished[0].lanes[0].settings.vetters,
    stopped.lanes[0].settings.vetters,
  )
  assert.deepEqual(
    finished[0].allPhases.filter((phase) => phase.phase === "vet"),
    measurements,
  )
})

test("a rerun asks again for a stopped serious contest on its kept reports before a fresh fix", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const command = ["round", "example.md", "1", "--no-watch"]
  const options = { ...f.options, settings: continuedRoundSettings }
  await f.configure({
    phases: {
      ...f.phases,
      rebut: {
        ...(f.phases.rebut as Record<string, unknown>),
        result: rebutFixture(
          "contest",
          "The report quotes the owning contract.",
        ),
      },
    },
  })
  assert.equal(
    await runCommand(command, f.runtime, options),
    0,
    f.errors.join("\n"),
  )
  const stopped = f.visible.join("\n")
  // The round stops at the question before the fix, so no fix session ran.
  assert.match(stopped, /^Stopped without a ruling\./m)
  assert.match(stopped, /^Session: unavailable$/m)
  assert.match(
    stopped,
    /^Rerun: pnpm audit-round round example\.md 1 --no-watch$/m,
  )
  assert.doesNotMatch(stopped, /Resume:/)
  const priorCalls = (await f.calls()).length
  const priorPrompts = (await f.prompts()).length

  // The audit, vet and rebuttal reports stand. The runner asks the unanswered
  // question again, and the fix starts once the user names the winner.
  assert.equal(
    await runCommand(command, f.runtime, {
      ...options,
      awaitAnswer: async (ruling) => {
        assert.equal(ruling.ruling, null)
        assert.deepEqual(ruling.questions, [{ finding: 1, needs: "winner" }])
        const stream = await phaseStream(
          "codex",
          {
            status: "finished",
            reason: null,
            closingNote: "Applied the stored ruling.",
            settling: null,
          },
          "fix-session",
        )
        await f.configure({
          phases: {
            ...f.phases,
            fix: {
              ...(f.phases.fix as Record<string, unknown>),
              stream,
              assistants: { codex: { stream } },
              commits: [
                {
                  cwd: f.repoRoot,
                  subject:
                    "example/impl-audit-1 obh growth-none b1 fix(audit-round): apply stored contest ruling",
                  body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: The owning contract decides the correction.",
                },
              ],
            },
          },
        })
        return {
          rulings: [
            {
              finding: 1,
              winner: "report",
              reason: "The report quotes the owning contract.",
            },
          ],
          choices: [],
          reply: "",
        }
      },
    }),
    0,
    f.errors.join("\n"),
  )

  const recoveryCalls = (await f.calls()).slice(priorCalls)
  const phasePrompts = (await f.prompts())
    .slice(priorPrompts)
    .filter((call) => call.prompt.startsWith("Run the "))
  assert.deepEqual(
    phasePrompts.map(({ prompt }) =>
      /^Run the (\w+) phase .* in this (\w+) session\./.exec(prompt)?.slice(1),
    ),
    [["fix", "fresh"]],
  )
  // The one fix call starts with the contest's winner, so no commit is blocked.
  const fixCalls = recoveryCalls.filter((call) => call.args[0] === "exec")
  assert.deepEqual(
    fixCalls.map((call) => [
      call.openContests,
      call.args.includes("fix-session"),
    ]),
    [["", false]],
  )
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as {
    rounds: {
      status: string
      findings: unknown[]
    }[]
  }
  assert.equal(stored.rounds.length, 1)
  assert.equal(stored.rounds[0]?.status, "finished")
  assert.deepEqual(stored.rounds[0]?.findings[0], {
    number: 1,
    title: "Fixture finding",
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
    reviews: [
      { vet: documentTag(f.vet), verdict: "revise", answer: "contest" },
    ],
    ruling: {
      winner: "report",
      reason: "The report quotes the owning contract.",
      namedBy: "user",
    },
    outcome: "kept",
    finalTier: null,
    finalReach: null,
    finalRarity: null,
  })
  // The finished fix keeps the round's reports until the close.
  for (const path of [f.report, f.vet, f.rebut]) await readFile(path)
  const { log, markdown } = await f.records()
  assert.equal(log.match(/^Started /gm)?.length, 2)
  assert.equal(markdown.match(/^Started /gm)?.length, 2)
})

test("a targetless round's rerun names its plan and continues it after another plan becomes newest", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const options = { ...f.options, settings: continuedRoundSettings }
  await commitFixture(f.repoRoot, "example/implemented ath: marker")
  await f.configure({
    phases: {
      ...f.phases,
      rebut: {
        ...(f.phases.rebut as Record<string, unknown>),
        result: rebutFixture(
          "contest",
          "The report quotes the owning contract.",
        ),
      },
    },
  })
  assert.equal(
    await runCommand(["round", "--no-watch"], f.runtime, options),
    0,
    f.errors.join("\n"),
  )
  const rerun = f.visible
    .join("\n")
    .match(/^Rerun: pnpm audit-round (.+)$/m)?.[1]
  assert.equal(rerun, "round example --no-watch")
  // Another active plan gains the newest stem commit, so an omitted target
  // typed again would now open rounds on it.
  await writeFile(join(f.activeRoot, "other.md"), "# Other plan\n")
  const nextDay = Math.floor(Date.now() / 1000) + 86400
  await commitFixture(
    f.planRoot,
    "other/init ath: other plan",
    `@${nextDay} +0000`,
  )
  f.visible.length = 0
  assert.equal(await runCommand(["plan"], f.runtime, options), 0)
  assert.ok(f.visible.join("\n").includes(join(f.activeRoot, "other.md")))
  const priorPrompts = (await f.prompts()).length

  assert.equal(
    await runCommand(rerun.split(" "), f.runtime, {
      ...options,
      awaitAnswer: async (ruling) => {
        assert.equal(ruling.ruling, null)
        assert.deepEqual(ruling.questions, [{ finding: 1, needs: "winner" }])
        const stream = await phaseStream(
          "codex",
          {
            status: "finished",
            reason: null,
            closingNote: "Applied the stored ruling.",
            settling: null,
          },
          "fix-session",
        )
        await f.configure({
          phases: {
            ...f.phases,
            fix: {
              ...(f.phases.fix as Record<string, unknown>),
              stream,
              assistants: { codex: { stream } },
              commits: [
                {
                  cwd: f.repoRoot,
                  subject:
                    "example/impl-audit-1 obh growth-none b1 fix(audit-round): apply stored contest ruling",
                  body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: The owning contract decides the correction.",
                },
              ],
            },
          },
        })
        return {
          rulings: [
            {
              finding: 1,
              winner: "report",
              reason: "The report quotes the owning contract.",
            },
          ],
          choices: [],
          reply: "",
        }
      },
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  // The rerun found the stopped round on its own plan, so only the fix ran
  // and no round opened on the newer plan.
  assert.deepEqual(
    (await f.prompts())
      .slice(priorPrompts)
      .filter((call) => call.prompt.startsWith("Run the "))
      .map(({ prompt }) =>
        /^Run the (\w+) phase .* in this (\w+) session\./
          .exec(prompt)
          ?.slice(1),
      ),
    [["fix", "fresh"]],
  )
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as { rounds: { status: string }[] }
  assert.deepEqual(
    stored.rounds.map((entry) => entry.status),
    ["finished"],
  )
  assert.equal(
    (await f.roundFiles()).some((name) => name.startsWith("other-")),
    false,
  )
})

test("a rerun asks again for a stopped panel split before a fresh fix that reads every kept vet report", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const command = ["round", "example.md", "1", "--no-watch"]
  const settings = structuredClone(continuedRoundSettings)
  settings.implementationAudit.vetters = [
    { assistant: "claude", model: "opus", effort: "high" },
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ]
  const options = { ...f.options, settings }
  // Claude accepts the B finding and Codex, on the auditor's own model,
  // drops it, so the panel splits and the finding goes to the user.
  await f.configure({
    phases: {
      ...f.phases,
      vet: {
        ...(f.phases.vet as Record<string, unknown>),
        results: {
          claude: vetFixture("accept"),
          codex: vetFixture("drop", "The contract already holds."),
        },
      },
      rebut: {
        ...(f.phases.rebut as Record<string, unknown>),
        result: rebutFixture("contest", "The contract is unmet.", "obh"),
      },
    },
  })
  assert.equal(
    await runCommand(command, f.runtime, options),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const report = f.report
  const vets = ["abh", "obh"].map((tag) =>
    report.replace(/-2-audit\.[a-z]{3}\.md$/, `-3-vet.${tag}.md`),
  )
  for (const vet of vets) assert.ok((await readFile(vet, "utf8")).length > 0)
  assert.match(
    f.visible.join("\n"),
    /^Rerun: pnpm audit-round round example\.md 1 --no-watch$/m,
  )
  const priorPrompts = (await f.prompts()).length

  assert.equal(
    await runCommand(command, f.runtime, {
      ...options,
      awaitAnswer: async (ruling) => {
        assert.equal(ruling.ruling, null)
        assert.deepEqual(ruling.questions, [{ finding: 1, needs: "winner" }])
        assert.deepEqual(ruling.panel, ["abh", "obh"])
        const stream = await phaseStream(
          "codex",
          {
            status: "finished",
            reason: null,
            closingNote: "Applied the stored ruling.",
            settling: null,
          },
          "fix-session",
        )
        await f.configure({
          phases: {
            ...f.phases,
            fix: {
              ...(f.phases.fix as Record<string, unknown>),
              stream,
              assistants: { codex: { stream } },
              commits: [
                {
                  cwd: f.repoRoot,
                  subject:
                    "example/impl-audit-1 obh growth-none b1 fix(audit-round): apply stored split ruling",
                  body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: The Claude vet was right.",
                },
              ],
            },
          },
        })
        return {
          rulings: [
            {
              finding: 1,
              winner: ["abh"],
              reason: "The finding holds as written.",
            },
          ],
          choices: [],
          reply: "",
        }
      },
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  // Only the fix runs, after the user's answer; the kept vet reports stand.
  const started = (await f.prompts())
    .slice(priorPrompts)
    .filter((call) => call.prompt.startsWith("Run the "))
  assert.deepEqual(
    started.map(({ prompt }) =>
      /^Run the (\w+) phase .* in this (\w+) session\./.exec(prompt)?.slice(1),
    ),
    [["fix", "fresh"]],
  )
  // The prompt carries its arguments as JSON, which escapes Windows separators.
  for (const vet of vets)
    assert.ok(started[0]?.prompt.includes(JSON.stringify(vet)), vet)
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as {
    rounds: {
      status: string
      phases: { phase: string; tag?: string; assistant: string }[]
      findings: { reviews: unknown[]; ruling?: unknown }[]
    }[]
  }
  assert.equal(stored.rounds.length, 1)
  assert.equal(stored.rounds[0]?.status, "finished")
  // Concurrent vetters can start in either order. Both tagged entries survive the rerun.
  assert.deepEqual(
    stored.rounds[0]?.phases
      .filter((phase) => phase.phase === "vet")
      .map(({ tag, assistant }) => ({ tag, assistant }))
      .sort((a, b) => a.assistant.localeCompare(b.assistant)),
    [
      { tag: "abh", assistant: "claude" },
      { tag: "obh", assistant: "codex" },
    ],
  )
  assert.deepEqual(stored.rounds[0]?.findings[0]?.reviews, [
    { vet: "abh", verdict: "accept", answer: null },
    { vet: "obh", verdict: "drop", answer: "contest" },
  ])
  assert.deepEqual(stored.rounds[0]?.findings[0]?.ruling, {
    winner: ["abh"],
    reason: "The finding holds as written.",
    namedBy: "user",
  })
  for (const path of [report, ...vets, f.rebut]) await readFile(path)
})

test("a fix that failed after the user named a split's winner finishes on the rerun without asking again", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu")
  const command = ["round", "example.md", "1", "--no-watch"]
  const settings = structuredClone(continuedRoundSettings)
  settings.implementationAudit.vetters = [
    { assistant: "claude", model: "opus", effort: "high" },
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ]
  const options = { ...f.options, settings }
  const fixPhase = async (
    result: string,
    rest: Record<string, unknown> = {},
  ) => {
    const stream = await phaseStream(
      "codex",
      { ...JSON.parse(result), closingNote: "Fix turn.", settling: null },
      "fix-session",
    )
    return {
      ...(f.phases.fix as Record<string, unknown>),
      stream,
      assistants: { codex: { stream } },
      document: undefined,
      commits: [],
      ...rest,
    }
  }
  // Claude accepts the B finding and Codex drops it, so the panel splits and
  // the finding needs the user's winner. The rebuttal agrees with the drop,
  // so no contest joins the split. The user names the winner before the fix,
  // and the fix fails.
  await f.configure({
    phases: {
      ...f.phases,
      vet: {
        ...(f.phases.vet as Record<string, unknown>),
        results: {
          claude: vetFixture("accept"),
          codex: vetFixture("drop", "The contract already holds."),
        },
      },
      rebut: {
        ...(f.phases.rebut as Record<string, unknown>),
        result: rebutFixture("agree", "", "obh"),
      },
      fix: await fixPhase(
        '{"status":"failed","reason":"Selected model is at capacity."}',
      ),
    },
  })
  let asked = 0
  assert.equal(
    await runCommand(command, f.runtime, {
      ...options,
      awaitAnswer: async (ruling) => {
        asked++
        assert.equal(ruling.ruling, null)
        assert.deepEqual(ruling.questions, [{ finding: 1, needs: "winner" }])
        assert.deepEqual(ruling.panel, ["abh", "obh"])
        return {
          rulings: [
            {
              finding: 1,
              winner: ["abh"],
              reason: "The finding holds as written.",
            },
          ],
          choices: [],
          reply: "",
        }
      },
    }),
    1,
  )
  assert.equal(asked, 1)
  const failed = f.visible.join("\n")
  assert.match(failed, /\[fix\] failed: Selected model is at capacity\./)
  assert.match(failed, /^Session: fix-session$/m)
  assert.match(
    failed,
    /^Rerun: pnpm audit-round round example\.md 1 --no-watch$/m,
  )
  assert.doesNotMatch(failed, /Resume:|by hand/)
  const roundData = join(f.roundRoot, "example-impl-rounds.json")
  const stored = async () =>
    JSON.parse(await readFile(roundData, "utf8")) as {
      rounds: {
        status: string
        findings: { reviews: unknown[]; ruling?: unknown }[]
      }[]
    }
  assert.equal((await stored()).rounds[0]?.status, "failed")

  // The stored winner survives the failed fix, so the rerun's fresh fix
  // starts with it and asks nothing.
  await f.configure({
    phases: {
      ...f.phases,
      fix: await fixPhase('{"status":"finished","reason":null}', {
        commits: [
          {
            cwd: f.repoRoot,
            subject:
              "example/impl-audit-1 obh growth-none b1 fix(audit-round): apply stored split ruling",
            body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: The Claude vet was right.",
          },
        ],
      }),
    },
  })
  assert.equal(
    await runCommand(command, f.runtime, {
      ...options,
      awaitAnswer: async () => {
        asked++
        return null
      },
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  assert.equal(asked, 1)
  const { rounds } = await stored()
  assert.equal(rounds.length, 1)
  assert.equal(rounds[0]?.status, "finished")
  assert.deepEqual(rounds[0]?.findings[0]?.reviews, [
    { vet: "abh", verdict: "accept", answer: null },
    { vet: "obh", verdict: "drop", answer: "agree" },
  ])
  assert.deepEqual(rounds[0]?.findings[0]?.ruling, {
    winner: ["abh"],
    reason: "The finding holds as written.",
    namedBy: "user",
  })
})

test("a stopped commit round names its commits by ID and its rerun continues it on the kept target", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const head = await commitFixture(f.repoRoot, "oth docs(x): fixture")
  const options = { ...f.options, settings: continuedRoundSettings }
  await f.configure({
    phases: {
      ...f.phases,
      rebut: {
        ...(f.phases.rebut as Record<string, unknown>),
        result: rebutFixture(
          "contest",
          "The report quotes the owning contract.",
        ),
      },
    },
  })
  assert.equal(
    await runCommand(["round-commits", "HEAD"], f.runtime, options),
    0,
    f.errors.join("\n"),
  )
  // A `HEAD` form typed again would name another commit once HEAD moves.
  const rerun = f.visible
    .join("\n")
    .match(/^Rerun: pnpm audit-round (.+)$/m)?.[1]
  assert.ok(rerun)
  assert.equal(rerun, `round-commits ${head.slice(0, 6)}`)
  await commitFixture(f.repoRoot, "oth docs(x): later work")
  const priorPrompts = (await f.prompts()).length
  assert.equal(
    await runCommand(rerun.split(" "), f.runtime, {
      ...options,
      awaitAnswer: async (ruling) => {
        assert.equal(ruling.ruling, null)
        assert.deepEqual(ruling.questions, [{ finding: 1, needs: "winner" }])
        const stream = await phaseStream(
          "codex",
          {
            status: "finished",
            reason: null,
            closingNote: "Applied the stored ruling.",
            settling: null,
          },
          "fix-session",
        )
        await f.configure({
          phases: {
            ...f.phases,
            fix: {
              ...(f.phases.fix as Record<string, unknown>),
              stream,
              assistants: { codex: { stream } },
              commits: [],
            },
          },
        })
        return {
          rulings: [
            {
              finding: 1,
              winner: "report",
              reason: "The report quotes the owning contract.",
            },
          ],
          choices: [],
          reply: "",
        }
      },
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  // The saved audit result and its report are still present, so only the fix runs.
  assert.deepEqual(
    (await f.prompts())
      .slice(priorPrompts)
      .filter((call) => call.prompt.startsWith("Run the "))
      .map(({ prompt }) =>
        /^Run the (\w+) phase .* in this (\w+) session\./
          .exec(prompt)
          ?.slice(1),
      ),
    [["fix", "fresh"]],
  )
  const stored = JSON.parse(
    await readFile(
      join(
        seriesArchiveFolder(f.evidenceRoot, `commit-${head.slice(0, 6)}`),
        `commit-${head.slice(0, 6)}-rounds.json`,
      ),
      "utf8",
    ),
  ) as { rounds: { status: string; groups: { references: string[] }[] }[] }
  assert.equal(stored.rounds.length, 1)
  assert.equal(stored.rounds[0]?.status, "finished")
  assert.deepEqual(stored.rounds[0]?.groups[0]?.references, ["HEAD"])
})

test("an --auditor rerun finishes the stopped round as its one round and a second call runs the chosen auditor", async (t) => {
  const f = await roundFixture(t)
  const command = [
    "round",
    "example.md",
    "1",
    "--auditor",
    "codex",
    "--no-watch",
  ]
  const failing = await phaseStream(
    "codex",
    {
      status: "failed",
      reason: "Selected model is at capacity.",
      closingNote: "Fix turn.",
      settling: null,
    },
    "fix-session",
  )
  await f.configure({
    phases: {
      ...f.phases,
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        stream: failing,
        assistants: { codex: { stream: failing } },
        commits: [],
      },
    },
  })
  assert.equal(await runCommand(command, f.runtime, f.options), 1)
  assert.match(
    f.visible.join("\n"),
    /^Rerun: pnpm audit-round round example\.md 1 --auditor codex --no-watch$/m,
  )
  await f.configure({ phases: f.phases })
  f.visible.length = 0
  assert.equal(
    await runCommand(command, f.runtime, f.options),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Continuing round 1, which ended failed, on its kept audit report by codex /,
  )
  assert.doesNotMatch(visible, /Next round:|Auditor sequence finished/)
  const afterContinue = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as { rounds: { round: number; status: string }[] }
  assert.deepEqual(
    afterContinue.rounds.map(({ round, status }) => ({ round, status })),
    [{ round: 1, status: "finished" }],
  )
  assert.equal(
    await runCommand(command, f.runtime, f.options),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const stored = JSON.parse(
    await readFile(join(f.roundRoot, "example-impl-rounds.json"), "utf8"),
  ) as { rounds: { round: number; status: string }[] }
  assert.deepEqual(
    stored.rounds.map(({ round, status }) => ({ round, status })),
    [
      { round: 1, status: "finished" },
      { round: 2, status: "finished" },
    ],
  )
})

test("an --auditor or automatic rerun continues a stopped parallel implementation round under an equivalent step spelling", async (t) => {
  for (const mode of ["auditor", "automatic"] as const) {
    const f = await roundFixture(t, "codex", "repo-edu", false, "b")
    await f.steps(3)
    const settings = structuredClone(testSettings)
    settings.maximumAutomaticRounds = 1
    settings.implementationSelfVetExclusions = []
    settings.implementationAudit.auditors = [
      { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      { assistant: "claude", model: "opus", effort: "high" },
    ]
    settings.implementationAudit.vetters = [
      { assistant: "claude", model: "opus", effort: "high" },
    ]
    const options = { ...f.options, settings }
    const failing = await phaseStream(
      "codex",
      {
        status: "failed",
        reason: "Selected model is at capacity.",
        closingNote: "Fix turn.",
        settling: null,
      },
      "fix-session",
    )
    await f.configure({
      phases: {
        ...f.phases,
        vet: {
          ...(f.phases.vet as Record<string, unknown>),
          result: vetFixture("accept"),
        },
        fix: {
          ...(f.phases.fix as Record<string, unknown>),
          stream: failing,
          assistants: { codex: { stream: failing } },
          commits: [],
        },
      },
    })

    const initialScope = mode === "auditor" ? "3" : "3-3"
    const rerunScope = mode === "auditor" ? "3-3" : "3"
    assert.equal(
      await runCommand(
        ["round", "example.md", initialScope, "--no-watch"],
        f.runtime,
        options,
      ),
      1,
    )
    const afterFail = (await readPlanRoundData(f.roundRoot, "example"))
      .implementation
    assert.equal(afterFail?.length, 1)
    assert.equal(afterFail[0].round, 1)
    assert.equal(afterFail[0].status, "failed")
    assert.equal(afterFail[0].lanes.length, 2)

    const priorAudits = (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length
    assert.equal(priorAudits, 2)

    const finishedFix = await phaseStream(
      "codex",
      {
        status: "finished",
        reason: null,
        closingNote: "Applied the merged fix.",
        settling: null,
      },
      "fix-session",
    )
    await f.configure({
      phases: {
        ...f.phases,
        vet: {
          ...(f.phases.vet as Record<string, unknown>),
          result: vetFixture("accept"),
        },
        fix: {
          ...(f.phases.fix as Record<string, unknown>),
          stream: finishedFix,
          assistants: { codex: { stream: finishedFix } },
          commits: [
            {
              cwd: f.repoRoot,
              subject: `example/impl-audit-${rerunScope} abh growth-none b1 fix(audit-round): finish parallel round`,
              body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: finish parallel round.",
            },
          ],
        },
      },
    })
    f.visible.length = 0

    const rerunArgs =
      mode === "auditor"
        ? [
            "round",
            "example.md",
            rerunScope,
            "--auditor",
            "codex",
            "--no-watch",
          ]
        : ["round", "example.md", rerunScope, "--no-watch"]
    assert.equal(
      await runCommand(rerunArgs, f.runtime, options),
      0,
      `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
    )
    assert.match(
      f.visible.join("\n"),
      /Continuing round 1, which ended failed, with 2 kept audit reports\./,
    )
    const afterAudits = (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length
    assert.equal(afterAudits, priorAudits)
    const afterRerun = (await readPlanRoundData(f.roundRoot, "example"))
      .implementation
    assert.equal(afterRerun?.length, 1)
    assert.equal(afterRerun[0].round, 1)
    assert.equal(afterRerun[0].status, "finished")
  }
})
