import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { readPlanRoundData } from "../round-data-files.js"
import {
  runCommand,
  singleAuditorSettings,
  splitAuditorSettings,
} from "./configured-runner.js"
import { phaseStream } from "./helpers.js"
import {
  auditFixture,
  fixtureFinding,
  roundFixture,
  vetFixture,
} from "./round-fixture.js"

const deferralRatings =
  "[growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none]"

function implementationDeferralReport() {
  return auditFixture([
    {
      ...fixtureFinding,
      title: "Decide the plan correction",
      tier: "C",
      location: {
        kind: "deferred",
        repository: "plan",
        plan: "../plan/example.md#decisions",
      },
      evidence: "The plan needs the deferred decision.",
    },
  ])
}

function planningDeferralReport(clean: boolean) {
  return auditFixture(
    clean
      ? []
      : [
          {
            ...fixtureFinding,
            title: "Apply the deferred decision",
            location: {
              kind: "planning",
              field: "missing",
              section: "decisions",
            },
            evidence:
              "Apply the correction admitted by the implementation audit.",
          },
        ],
  )
}

async function commitWithBody(
  cwd: string,
  subject: string,
  body: string,
): Promise<string> {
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
      "--allow-empty",
      "-q",
      "-m",
      subject,
      "-m",
      body,
    ],
    { cwd },
  )
  return (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout
}

async function seedPlanDeferral(
  f: Awaited<ReturnType<typeof roundFixture>>,
): Promise<string> {
  return commitWithBody(
    f.repoRoot,
    "example/impl-audit-1 oth c1: defer the plan decision",
    `- [C] [plan:../plan/example.md#decisions] ${deferralRatings} Plan decision: the plan needs a decision.`,
  )
}

async function seedRepoEduDeferral(
  f: Awaited<ReturnType<typeof roundFixture>>,
): Promise<string> {
  return commitWithBody(
    f.planRoot,
    "example/plan-audit oth growth-none c1: defer the runner correction",
    `- C [field:missing] [area:tool-audit-round] ${deferralRatings} Runner correction: the runner needs a correction.`,
  )
}

async function auditStreams(
  reports: readonly object[],
): Promise<readonly string[]> {
  return Promise.all(
    reports.map((report) => phaseStream("codex", report, "audit-session")),
  )
}

test("an implementation audit receives open deferrals into Repo Edu", async (t) => {
  const f = await roundFixture(t)
  const sha = await seedRepoEduDeferral(f)

  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "codex", "--no-watch"],
      f.runtime,
      { ...f.options, settings: singleAuditorSettings },
    ),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )

  const audit = (await f.prompts()).find((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.ok(audit)
  const args = JSON.parse(
    /^Phase arguments \(JSON array\): (.+)$/m.exec(audit.prompt)?.[1] ?? "[]",
  ) as unknown[]
  assert.deepEqual(args.at(-1), {
    deferrals: [
      {
        deferringRepository: "plan",
        sha,
        position: 1,
        tier: "c",
        destination: "tool-audit-round",
        title: "Runner correction",
      },
    ],
  })
})

test("an implementation deferral chains a clean planning round before the series decision", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "c")
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: [
          await phaseStream(
            "codex",
            implementationDeferralReport(),
            "audit-session",
          ),
          await phaseStream(
            "claude",
            planningDeferralReport(true),
            "audit-session",
          ),
        ],
      },
      vet: {
        ...(f.phases.vet as Record<string, unknown>),
        result: vetFixture("accept"),
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: f.repoRoot,
            subject: "example/impl-audit-1 oth c1: defer the plan decision",
            body: `- [C] [finding:1] [plan:../plan/example.md#decisions] ${deferralRatings} Plan decision: the plan needs a decision.`,
          },
        ],
      },
    },
  })

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings: splitAuditorSettings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const prompts = await f.prompts()
  assert.deepEqual(
    prompts
      .filter((call) => call.prompt.startsWith("Run the audit phase "))
      .map((call) => [
        call.assistant,
        call.prompt.match(/unattended (.+?) round/)?.[1],
      ]),
    [
      ["codex", "implementation-audit"],
      ["claude", "planning"],
    ],
  )
  assert.equal(
    prompts.some((call) => call.prompt.startsWith("Run the judge phase")),
    false,
  )
  const planBody = (
    await execa("git", ["show", "-s", "--format=%B", "HEAD"], {
      cwd: f.planRoot,
    })
  ).stdout
  assert.match(planBody, /- \[applies:[0-9a-f]{40}\/1\] The plan stands\./)
  const opening =
    /Plan audit of [^\n]+\n\n?The implementation audit series for step 1 uses this round to review 1 deferred plan correction\.\n\n?Started /
  assert.match(f.visible.join("\n"), opening)
  const files = (await f.roundFiles()).filter((name) =>
    name.startsWith("example-plan-audit-"),
  )
  assert.equal(files.length, 2)
  for (const name of files) {
    assert.match(await readFile(join(f.roundRoot, name), "utf8"), opening)
  }
  const stored = await readPlanRoundData(f.roundRoot, "example")
  assert.equal(stored.planning?.length, 1)
  assert.equal(stored.planning?.[0]?.openedSeriesScope, undefined)
  assert.equal(stored.planning?.[0]?.lanes[0]?.openedSeriesScope, undefined)
  assert.match(f.visible.join("\n"), /No deferrals are open for example\./)
})

test("a red implementation watch leaves a new plan deferral open", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "c", true)
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: await auditStreams([
          implementationDeferralReport(),
          planningDeferralReport(true),
        ]),
      },
      vet: {
        ...(f.phases.vet as Record<string, unknown>),
        result: vetFixture("accept"),
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: f.repoRoot,
            subject: "example/impl-audit-1 oth c1: defer the plan decision",
            body: `- [C] [finding:1] [plan:../plan/example.md#decisions] ${deferralRatings} Plan decision: the plan needs a decision.`,
          },
        ],
      },
    },
  })

  assert.equal(
    await runCommand(["round", "example.md", "1"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const prompts = await f.prompts()
  assert.equal(
    prompts.filter((call) => call.prompt.startsWith("Run the audit phase "))
      .length,
    1,
  )
  assert.equal(
    prompts.some((call) => call.prompt.startsWith("Run the judge phase")),
    false,
  )
  const visible = f.visible.join("\n")
  assert.match(visible, /Auditor sequence stopped: the watch graded red\./)
  assert.match(visible, /Open deferrals for example:/)
})

test("an automatic series opens with a chained deferral round", async (t) => {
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
  await seedPlanDeferral(f)
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: [
          await phaseStream(
            "claude",
            planningDeferralReport(true),
            "audit-session",
          ),
          await phaseStream("codex", auditFixture(), "audit-session"),
        ],
      },
    },
  })

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings: splitAuditorSettings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.match(audits[0].prompt, /unattended planning round/)
  assert.match(audits[1].prompt, /unattended implementation-audit round/)
  assert.match(
    f.visible.join("\n"),
    /The implementation audit series for step 1 uses this round to review 1 deferred plan correction\./,
  )
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["claude", "codex"],
  )
  const args = JSON.parse(
    /^Phase arguments \(JSON array\): (.+)$/m.exec(audits[0].prompt)?.[1] ??
      "[]",
  ) as unknown[]
  assert.equal((args[2] as { deferrals: unknown[] }).deferrals.length, 1)
  const stored = await readPlanRoundData(f.roundRoot, "example")
  assert.equal(stored.planning?.length, 1)
  assert.equal(stored.planning?.[0]?.openedSeriesScope, "1")
  assert.equal(stored.planning?.[0]?.lanes[0]?.openedSeriesScope, "1")
})

test("a ruling in the chained deferral round stops the implementation series", async (t) => {
  const f = await roundFixture(t)
  await seedPlanDeferral(f)
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: await auditStreams([planningDeferralReport(false)]),
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        document: { text: "Choose whether to change the plan." },
        streams: [
          await phaseStream(
            "codex",
            {
              status: "needs-ruling",
              reason: null,
              closingNote: "Choose whether to change the plan.",
              settling: null,
            },
            "fix-session",
          ),
        ],
      },
    },
  })

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )
  const prompts = await f.prompts()
  assert.equal(
    prompts.filter((call) => call.prompt.startsWith("Run the audit phase "))
      .length,
    1,
  )
  assert.equal(
    prompts.some((call) => call.prompt.startsWith("Run the judge phase")),
    false,
  )
  const visible = f.visible.join("\n")
  assert.match(visible, /chained deferral round ended with awaiting ruling/)
  assert.match(visible, /Open deferrals for example:/)
  const stored = await readPlanRoundData(f.roundRoot, "example")
  assert.equal(stored.planning?.length, 1)
  assert.equal(stored.planning?.[0]?.status, "awaiting-ruling")
  assert.equal(stored.planning?.[0]?.openedSeriesScope, "1")
})

test("a continued chained deferral round writes openedSeriesScope from the continuing call", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "c")
  await f.steps(2)
  const deferral = await seedPlanDeferral(f)
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: await auditStreams([planningDeferralReport(false)]),
      },
      vet: {
        ...(f.phases.vet as Record<string, unknown>),
        result: vetFixture("accept"),
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        document: { text: "Choose whether to change the plan." },
        streams: [
          await phaseStream(
            "codex",
            {
              status: "needs-ruling",
              reason: null,
              closingNote: "Choose whether to change the plan.",
              settling: null,
            },
            "fix-session",
          ),
        ],
      },
    },
  })

  assert.equal(
    await runCommand(["round", "example.md", "2", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )
  const stopped = await readPlanRoundData(f.roundRoot, "example")
  assert.equal(stopped.planning?.[0]?.openedSeriesScope, "2")

  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: await auditStreams([auditFixture()]),
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        document: undefined,
        streams: undefined,
        commits: [
          {
            cwd: f.planRoot,
            subject:
              "example/plan-audit oth growth-none b1: apply the deferred plan decision",
            body: `- B [finding:1] [field:missing] [section:decisions] [applies:${deferral}/1] ${deferralRatings} Plan decision: applied.`,
          },
        ],
      },
    },
  })

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const stored = await readPlanRoundData(f.roundRoot, "example")
  assert.equal(stored.planning?.length, 1)
  assert.equal(stored.planning?.[0]?.round, 1)
  assert.equal(stored.planning?.[0]?.status, "finished")
  assert.equal(stored.planning?.[0]?.openedSeriesScope, "1")
  assert.equal(stored.implementation?.length, 1)
})

test("an applied deferral does not start a chained planning round", async (t) => {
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
  const deferral = await seedPlanDeferral(f)
  await commitWithBody(
    f.planRoot,
    "example/plan-audit oth clean: record that the plan stands",
    `- [applies:${deferral}/1] The plan stands.`,
  )
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: await auditStreams([auditFixture()]),
      },
    },
  })

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 1)
  assert.match(audits[0].prompt, /unattended implementation-audit round/)
})

test("a vet-dropped deferral lands an untiered citation", async (t) => {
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
  const deferral = await seedPlanDeferral(f)
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: await auditStreams([
          planningDeferralReport(false),
          auditFixture(),
        ]),
      },
      vet: {
        ...(f.phases.vet as Record<string, unknown>),
        result: vetFixture("drop", "The plan already stands."),
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: f.planRoot,
            subject:
              "example/plan-audit oth clean: record that the plan stands",
            body: `- [applies:${deferral}/1] The plan stands.`,
          },
        ],
      },
    },
  })

  assert.equal(
    await runCommand(["round", "example.md", "1", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    `${f.errors.join("\n")}\n${f.visible.join("\n")}`,
  )
  const planBody = (
    await execa("git", ["show", "-s", "--format=%B", "HEAD"], {
      cwd: f.planRoot,
    })
  ).stdout
  assert.match(planBody, new RegExp(`\\[applies:${deferral}/1\\]`))
  assert.match(f.visible.join("\n"), /No deferrals are open for example\./)
})

test("a random defaultAuditor selects the planning auditor for a chained deferral round", async (t) => {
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
  await seedPlanDeferral(f)
  const settings = structuredClone(splitAuditorSettings)
  settings.defaultAuditor = "random"
  settings.planningAudit.auditors = [
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    { assistant: "claude", model: "opus", effort: "high" },
  ]
  const counts: number[] = []
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          claude: planningDeferralReport(true),
          codex: auditFixture(),
        },
      },
    },
  })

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
  assert.deepEqual(counts, [2])
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.deepEqual(
    audits.map((call) => [
      call.assistant,
      call.prompt.match(/unattended (.+?) round/)?.[1],
    ]),
    [
      ["claude", "planning"],
      ["codex", "implementation-audit"],
    ],
  )
})
