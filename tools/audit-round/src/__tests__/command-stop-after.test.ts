import assert from "node:assert/strict"
import { access, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { readImplementationProgress } from "../implement.js"
import { readPlanRoundData, readSeriesRoundData } from "../round-data-files.js"
import { seriesArchiveFolder } from "../round-paths.js"
import {
  type ViewerEvent,
  type ViewerRequest,
  type ViewerSink,
  viewerEventSchema,
} from "../viewer-protocol.js"
import {
  runCommand,
  singleAuditorSettings,
  splitAuditorSettings,
  testSettings,
} from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { codexImplementerUsage, finishedPhase, phaseStream } from "./helpers.js"
import {
  auditFixture,
  fixtureFinding,
  roundFixture,
  vetFixture,
} from "./round-fixture.js"

type Fixture = Awaited<ReturnType<typeof roundFixture>>

const ratings =
  "[growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none]"

const runSettings = {
  ...testSettings,
  defaultAuditor: "first" as const,
  planningAudit: {
    ...testSettings.planningAudit,
    auditors: [testSettings.planningAudit.auditors[0]],
  },
  coders: [
    {
      assistant: "codex" as const,
      model: "gpt-5.6-sol",
      effort: "xhigh" as const,
    },
  ],
  implementationAudit: {
    ...testSettings.implementationAudit,
    auditors: [testSettings.implementationAudit.auditors[0]],
  },
}

function viewerCollector(
  onEvent?: (
    event: ViewerEvent,
    send: (request: ViewerRequest) => void,
  ) => void,
): {
  readonly events: ViewerEvent[]
  readonly sink: ViewerSink
  readonly hasHandler: () => boolean
  readonly send: (request: ViewerRequest) => void
} {
  const events: ViewerEvent[] = []
  let handler: ((request: ViewerRequest) => void) | undefined
  const send = (request: ViewerRequest) => {
    handler?.(request)
  }
  return {
    events,
    hasHandler: () => handler !== undefined,
    send,
    sink: {
      emit(event) {
        const parsed = viewerEventSchema.parse(event)
        events.push(parsed)
        onEvent?.(parsed, send)
      },
      onRequest(registered) {
        handler = registered
      },
    },
  }
}

function advancingClock(): () => number {
  let offsetMs = 10_000
  return () => {
    offsetMs += 5_000
    return Date.now() + offsetMs
  }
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

async function commitPlan(f: Fixture, name: string): Promise<void> {
  await execa("git", ["add", join("active", name)], { cwd: f.planRoot })
  await commitFixture(f.planRoot, `example/init ath: add ${name}`)
}

async function seedThreeStepPlan(f: Fixture): Promise<void> {
  const plan = [
    "# Multi-step fixture",
    "",
    "## Implementation plan",
    "",
    "1. **Step one.** Hosted in Repo Edu.",
    "2. **Step two.** Hosted in Repo Edu.",
    "3. **Step three.** Hosted in Repo Edu.",
    "",
    "### Execution and audits",
    "",
    "Audit ranges: 1, 2, 3.",
    "",
  ].join("\n")
  await writeFile(join(f.activeRoot, "example.md"), plan, "utf8")
  await execa("git", ["add", "active/example.md"], { cwd: f.planRoot })
  await commitFixture(f.planRoot, "example/chat ath: add three steps")
  await commitFixture(f.repoRoot, "example/impl-2 obx feat(repo): step 2")
  await commitFixture(f.repoRoot, "example/impl-3 obx feat(repo): step 3")
  await commitFixture(f.repoRoot, "example/implemented obx: complete share")
}

function repoEduBugReport() {
  return auditFixture([
    {
      ...fixtureFinding,
      tier: "B",
      location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
    },
  ])
}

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

test("stop-after-round stops before the next automatic round, keeps the series answer, ignores duplicates and reports interrupted with exit 0", async (t) => {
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
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          codex: [repoEduBugReport(), auditFixture()],
        },
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: f.repoRoot,
            subject:
              "example/impl-audit-1 oth growth-none b1 fix(audit-round): fix bug",
            body: `- [B] [finding:1] [area:tool-audit-round] ${ratings} Fixture finding: fix bug.`,
          },
        ],
      },
    },
  })

  const collector = viewerCollector((event, send) => {
    // Request once while the audit is running and a second time when it finishes; the second must be a no-op.
    if (event.type === "slot-started" && event.phase === "audit") {
      send({ type: "stop-after-round" })
    } else if (event.type === "slot-finished" && event.slotKey === "audit") {
      send({ type: "stop-after-round" })
    }
  })

  const code = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: singleAuditorSettings,
      now: advancingClock(),
      viewer: collector.sink,
    },
  )

  assert.equal(code, 0, f.errors.join("\n"))
  assert.equal(collector.hasHandler(), true)

  const roundStarts = collector.events.filter(
    (event) => event.type === "round-started",
  )
  assert.equal(roundStarts.length, 1)
  assert.equal(roundStarts[0].stopAfter, true)

  const stopEvents = collector.events.filter(
    (event) => event.type === "stop-requested",
  )
  assert.equal(stopEvents.length, 1)
  assert.equal("roundId" in stopEvents[0], false)

  const confirmNotices = collector.events.filter(
    (event) =>
      event.type === "notice" &&
      event.text.includes(
        "Stop requested: this run will end after the current round.",
      ),
  )
  assert.equal(confirmNotices.length, 1)

  const finished = collector.events.at(-1)
  assert.ok(finished && finished.type === "run-finished")
  assert.equal(finished.status, "interrupted")
  assert.equal(finished.exitCode, 0)

  const prompts = await f.prompts()
  assert.equal(
    prompts.filter((call) => call.prompt.startsWith("Run the audit phase "))
      .length,
    1,
  )

  // Round 1 still finished normally, kept its series answer naming the due auditor and recorded in-range.
  const { implementation = [] } = await readPlanRoundData(
    f.roundRoot,
    "example",
  )
  assert.equal(implementation.length, 1)
  assert.equal(implementation[0].status, "finished")
  assert.ok(Array.isArray(implementation[0].answer?.judge.answer))
  assert.equal(implementation[0].answer.judge.answer.length, 1)
  assert.equal(implementation[0].requestedStop, "in-range")

  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Stop requested: this run will end after the current round\./,
  )
  assert.match(
    visible,
    /automatic auditor series stopped after 1 round at your request\. Next due: codex /,
  )
  assert.match(visible, /No deferrals are open for example\./)
  assert.match(
    visible,
    /^Rerun: pnpm audit-round round example\.md 1 --no-watch$/m,
  )
  const { log } = await f.records()
  assert.match(
    log,
    /Stop requested: this run will end after the current round\./,
  )
})

test("stop-after-round during an opening chained deferral round finishes that round and stops before the first implementation audit", async (t) => {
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
  await commitWithBody(
    f.repoRoot,
    "example/impl-audit-1 oth c1: defer the plan decision",
    `- [C] [plan:../plan/example.md#decisions] ${ratings} Plan decision: the plan needs a decision.`,
  )
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })

  const collector = viewerCollector((event, send) => {
    if (event.type === "slot-started" && event.phase === "audit") {
      send({ type: "stop-after-round" })
    }
  })

  const code = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: splitAuditorSettings,
      now: advancingClock(),
      viewer: collector.sink,
    },
  )

  assert.equal(code, 0, [...f.errors, ...f.visible].join("\n"))
  const roundStarts = collector.events.filter(
    (event) => event.type === "round-started",
  )
  assert.equal(roundStarts.length, 1)
  assert.equal(roundStarts[0].stopAfter, true)

  const finished = collector.events.at(-1)
  assert.ok(finished && finished.type === "run-finished")
  assert.equal(finished.status, "interrupted")
  assert.equal(finished.exitCode, 0)

  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  // Only the opening chained planning round ran; the implementation round never started.
  assert.equal(audits.length, 1)
  assert.equal(audits[0].assistant, "claude")

  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /stopped after the opening chained deferral round at your request\. Next due: codex /,
  )
  assert.match(
    visible,
    /^Rerun: pnpm audit-round round example\.md 1 --no-watch$/m,
  )
})

test("stop-after-round withholds a post-round chained planning round, leaves the deferral open and stores no series answer", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "c")
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: implementationDeferralReport(),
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
            body: `- [C] [finding:1] [plan:../plan/example.md#decisions] ${ratings} Plan decision: the plan needs a decision.`,
          },
        ],
      },
    },
  })

  const collector = viewerCollector((event, send) => {
    if (event.type === "round-started") {
      send({ type: "stop-after-round" })
    }
  })

  const code = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: splitAuditorSettings,
      now: advancingClock(),
      viewer: collector.sink,
    },
  )

  assert.equal(code, 0, [...f.errors, ...f.visible].join("\n"))
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 1)
  assert.equal(audits[0].assistant, "codex")

  const { implementation = [], planning = [] } = await readPlanRoundData(
    f.roundRoot,
    "example",
  )
  assert.equal(planning.length, 0)
  assert.equal(implementation.length, 1)
  assert.equal(implementation[0].status, "finished")
  assert.equal(implementation[0].answer, null)
  assert.equal(implementation[0].requestedStop, null)

  const finished = collector.events.at(-1)
  assert.ok(finished && finished.type === "run-finished")
  assert.equal(finished.status, "interrupted")
  assert.equal(finished.exitCode, 0)

  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /stopped at your request before starting the chained deferral round\./,
  )
  assert.match(visible, /Open deferrals for example:/)
  assert.match(visible, /Plan decision/)
  assert.match(
    visible,
    /^Rerun: pnpm audit-round round example\.md 1 --no-watch$/m,
  )
})

test("stop-after-round during an already-running post-round chained planning round finishes it, stores the parent series answer and stops before the next round", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "b")
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        streams: [
          await phaseStream(
            "codex",
            auditFixture([
              {
                ...fixtureFinding,
                title: "Decide the plan correction",
                tier: "B",
                location: {
                  kind: "deferred",
                  repository: "plan",
                  plan: "../plan/example.md#decisions",
                },
                evidence: "The plan needs the deferred decision.",
              },
            ]),
            "audit-session",
          ),
          await phaseStream("claude", auditFixture(), "audit-session"),
          await phaseStream("codex", auditFixture(), "audit-session"),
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
            subject: "example/impl-audit-1 oth b1: defer the plan decision",
            body: `- [B] [finding:1] [plan:../plan/example.md#decisions] ${ratings} Plan decision: the plan needs a decision.`,
          },
        ],
      },
    },
  })

  let roundStartCount = 0
  const collector = viewerCollector((event, send) => {
    if (event.type === "round-started") {
      roundStartCount += 1
    } else if (
      event.type === "slot-started" &&
      event.phase === "audit" &&
      roundStartCount === 2
    ) {
      // Request arrives while the nested chained planning round is already running.
      send({ type: "stop-after-round" })
    }
  })

  const code = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: splitAuditorSettings,
      now: advancingClock(),
      viewer: collector.sink,
    },
  )

  assert.equal(code, 0, [...f.errors, ...f.visible].join("\n"))
  const roundStarts = collector.events.filter(
    (event) => event.type === "round-started",
  )
  assert.equal(roundStarts.length, 2)
  assert.deepEqual(
    roundStarts.map((event) => event.stopAfter),
    [true, true],
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  // Implementation round 1 + nested chained planning round ran; implementation round 2 did not.
  assert.deepEqual(
    audits.map((call) => call.assistant),
    ["codex", "claude"],
  )
  const { implementation = [], planning = [] } = await readPlanRoundData(
    f.roundRoot,
    "example",
  )
  assert.equal(planning.length, 1)
  assert.equal(planning[0].status, "finished")
  assert.equal(implementation.length, 1)
  assert.equal(implementation[0].status, "finished")
  // Parent implementation round still computed and stored its series answer naming the due auditor.
  assert.ok(Array.isArray(implementation[0].answer?.judge.answer))
  const finished = collector.events.at(-1)
  assert.ok(finished && finished.type === "run-finished")
  assert.equal(finished.status, "interrupted")
  assert.equal(finished.exitCode, 0)
})

test("a typed scope list stopped inside a scope includes that scope in Rerun, and stopped after a scope leaves it out", async (t) => {
  // Case 1: stopped inside scope 1 (check 1: round 2 of scope 1 was due).
  const insideFixture = await roundFixture(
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
  await seedThreeStepPlan(insideFixture)
  await insideFixture.configure({
    phases: {
      ...insideFixture.phases,
      audit: {
        ...(insideFixture.phases.audit as Record<string, unknown>),
        result: undefined,
        results: { codex: [repoEduBugReport(), auditFixture()] },
      },
      fix: {
        ...(insideFixture.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: insideFixture.repoRoot,
            subject:
              "example/impl-audit-1 oth growth-none b1 fix(audit-round): fix step 1",
            body: `- [B] [finding:1] [area:tool-audit-round] ${ratings} Fixture finding: fix step 1.`,
          },
        ],
      },
    },
  })
  const insideCollector = viewerCollector((event, send) => {
    if (event.type === "round-started") send({ type: "stop-after-round" })
  })
  const insideCode = await runCommand(
    ["round", "example.md", "1,2,3", "--no-watch"],
    insideFixture.runtime,
    {
      ...insideFixture.options,
      settings: singleAuditorSettings,
      now: advancingClock(),
      viewer: insideCollector.sink,
    },
  )
  assert.equal(insideCode, 0, insideFixture.errors.join("\n"))
  const insideVisible = insideFixture.visible.join("\n")
  assert.match(insideVisible, /Scope list stopped before 2, 3\./)
  assert.match(
    insideVisible,
    /^Rerun: pnpm audit-round round example\.md 1 2 3 --no-watch$/m,
  )
  const insideEnd = insideCollector.events.at(-1)
  assert.ok(insideEnd && insideEnd.type === "run-finished")
  assert.equal(insideEnd.status, "interrupted")

  // Case 2: stopped after scope 1 finished cleanly (check 2: before scope 2).
  const afterFixture = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  await seedThreeStepPlan(afterFixture)
  const afterCollector = viewerCollector((event, send) => {
    if (event.type === "round-started") send({ type: "stop-after-round" })
  })
  const afterCode = await runCommand(
    ["round", "example.md", "1,2,3", "--no-watch"],
    afterFixture.runtime,
    {
      ...afterFixture.options,
      settings: singleAuditorSettings,
      now: advancingClock(),
      viewer: afterCollector.sink,
    },
  )
  assert.equal(afterCode, 0, afterFixture.errors.join("\n"))
  const afterAudits = (await afterFixture.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(afterAudits.length, 1)
  const afterVisible = afterFixture.visible.join("\n")
  assert.match(afterVisible, /Scope list stopped at your request before 2, 3\./)
  assert.match(
    afterVisible,
    /^Rerun: pnpm audit-round round example\.md 2 3 --no-watch$/m,
  )
  const afterEnd = afterCollector.events.at(-1)
  assert.ok(afterEnd && afterEnd.type === "run-finished")
  assert.equal(afterEnd.status, "interrupted")
  assert.equal(afterEnd.exitCode, 0)
})

test("a HEAD commit series stopped after a landed fix stays in active/, prints the original commit ID and continues on rerun", async (t) => {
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
  const original = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout
  const shortId = original.slice(0, 6)
  const label = `commit-${shortId}`
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          codex: [repoEduBugReport(), auditFixture()],
        },
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            ...((f.phases.fix as { commits: Record<string, unknown>[] })
              .commits[0] ?? {}),
            body: `- [B] [finding:1] [area:tool-audit-round] ${ratings} Fixture finding: fix bug.`,
          },
        ],
      },
    },
  })

  const now = advancingClock()
  const firstCollector = viewerCollector((event, send) => {
    if (event.type === "round-started") send({ type: "stop-after-round" })
  })
  const firstCode = await runCommand(
    ["round-commits", "HEAD", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: singleAuditorSettings,
      now,
      viewer: firstCollector.sink,
    },
  )

  assert.equal(firstCode, 0, f.errors.join("\n"))
  const movedHead = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })
  ).stdout
  assert.notEqual(movedHead, original)

  const firstEnd = firstCollector.events.at(-1)
  assert.ok(firstEnd && firstEnd.type === "run-finished")
  assert.equal(firstEnd.status, "interrupted")
  assert.equal(firstEnd.exitCode, 0)

  // Series files stay in active/ rather than archiving to commits/<label>/.
  const activeRounds = await readSeriesRoundData(
    { roundRoot: f.roundRoot },
    label,
  )
  assert.equal(activeRounds.length, 1)
  assert.equal(activeRounds[0].status, "finished")
  await assert.rejects(access(seriesArchiveFolder(f.evidenceRoot, label)), {
    code: "ENOENT",
  })

  const visible = f.visible.join("\n")
  const rerunMatch = /^Rerun: pnpm audit-round (.+)$/m.exec(visible)
  assert.ok(rerunMatch, visible)
  assert.equal(rerunMatch[1], `round-commits ${shortId} --no-watch`)

  // Running the printed command continues round 2 on the same series and archives it.
  const secondCollector = viewerCollector()
  const secondCode = await runCommand(rerunMatch[1].split(" "), f.runtime, {
    ...f.options,
    settings: singleAuditorSettings,
    now,
    viewer: secondCollector.sink,
  })
  assert.equal(secondCode, 0, f.errors.join("\n"))
  const secondEnd = secondCollector.events.at(-1)
  assert.ok(secondEnd && secondEnd.type === "run-finished")
  assert.equal(secondEnd.status, "finished")

  const archivedData = JSON.parse(
    await readFile(
      join(seriesArchiveFolder(f.evidenceRoot, label), `${label}-rounds.json`),
      "utf8",
    ),
  ) as { rounds: { round: number }[] }
  assert.deepEqual(
    archivedData.rounds.map((entry) => entry.round),
    [1, 2],
  )
})

test("run stops before settle, before ready and before close on a request without printing a second Rerun line", async (t) => {
  // 1. Widening settle answer -> stops before settlePlan.
  const widen = await roundFixture(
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
  await execa("git", ["rm", "active/example.md"], { cwd: widen.planRoot })
  await commitPlan(widen, "example-widen.md")
  await widen.configure({
    phases: {
      ...widen.phases,
      audit: {
        ...(widen.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })
  const widenCollector = viewerCollector((event, send) => {
    if (event.type === "round-started") send({ type: "stop-after-round" })
  })
  const widenCode = await runCommand(["run", "example"], widen.runtime, {
    ...widen.options,
    settings: runSettings,
    now: advancingClock(),
    viewer: widenCollector.sink,
  })
  assert.equal(widenCode, 0, [...widen.errors, ...widen.visible].join("\n"))
  await access(join(widen.activeRoot, "example-widen.md"))
  const widenVisible = widen.visible.join("\n")
  assert.match(
    widenVisible,
    /Widening is done: run pnpm audit-round settle example\./,
  )
  assert.match(
    widenVisible,
    /Run of example stopped at your request before settle\./,
  )
  assert.match(
    widenVisible,
    /Run of example ended in the widening series\. Once that ending is handled, pnpm audit-round run example continues from where the plan stands\./,
  )
  assert.doesNotMatch(widenVisible, /^Rerun:/m)
  const widenEnd = widenCollector.events.at(-1)
  assert.ok(widenEnd && widenEnd.type === "run-finished")
  assert.equal(widenEnd.status, "interrupted")
  assert.equal(widenEnd.exitCode, 0)

  // 2. Detailing ready answer -> stops before readyPlan.
  const detail = await roundFixture(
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
  await rm(join(detail.activeRoot, "example-widen.md"))
  await commitPlan(detail, "example.md")
  await detail.configure({
    phases: {
      ...detail.phases,
      audit: {
        ...(detail.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })
  const detailCollector = viewerCollector((event, send) => {
    if (event.type === "round-started") send({ type: "stop-after-round" })
  })
  const detailCode = await runCommand(["run", "example"], detail.runtime, {
    ...detail.options,
    settings: runSettings,
    now: advancingClock(),
    viewer: detailCollector.sink,
  })
  assert.equal(detailCode, 0, [...detail.errors, ...detail.visible].join("\n"))
  const detailSubjects = (
    await execa("git", ["log", "--format=%s"], { cwd: detail.planRoot })
  ).stdout.split("\n")
  assert.equal(
    detailSubjects.some((subject) => subject.startsWith("example/ready:")),
    false,
  )
  const detailVisible = detail.visible.join("\n")
  assert.match(
    detailVisible,
    /Detailing is done: run pnpm audit-round ready example\./,
  )
  assert.match(
    detailVisible,
    /Run of example stopped at your request before ready\./,
  )
  assert.doesNotMatch(detailVisible, /^Rerun:/m)
  const detailEnd = detailCollector.events.at(-1)
  assert.ok(detailEnd && detailEnd.type === "run-finished")
  assert.equal(detailEnd.status, "interrupted")

  // 3. Audit range series finishes -> stops before close, and also verifies stopAfter per stage of run.
  const full = await roundFixture(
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
  await rm(join(full.activeRoot, "example-widen.md"))
  await commitPlan(full, "example.md")
  full.phases.implement = {
    commits: [
      {
        cwd: full.repoRoot,
        subject: "example/impl-1 obx feat(audit-round): implement fixture",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage: {
      path: `${full.root}/rollout-implementation-session.jsonl`,
      text: await codexImplementerUsage(),
    },
  }
  await full.configure({
    phases: {
      ...full.phases,
      audit: {
        ...(full.phases.audit as Record<string, unknown>),
        results: {
          codex: [auditFixture(), auditFixture()],
        },
      },
    },
  })
  const fullCollector = viewerCollector((event, send) => {
    // Request stop only once the implementation audit range round starts (not during detailing or implement).
    if (event.type === "round-started" && event.label === "S1 R1") {
      send({ type: "stop-after-round" })
    }
  })
  const fullCode = await runCommand(["run", "example"], full.runtime, {
    ...full.options,
    settings: runSettings,
    now: advancingClock(),
    viewer: fullCollector.sink,
  })
  assert.equal(fullCode, 0, [...full.errors, ...full.visible].join("\n"))
  // Plan is still active because close never started.
  await access(join(full.activeRoot, "example.md"))
  const fullStarts = fullCollector.events.filter(
    (event) => event.type === "round-started",
  )
  assert.deepEqual(
    fullStarts.map((event) => [event.label, event.stopAfter]),
    [
      ["detail R1", true],
      ["S1", false],
      ["S1 R1", true],
    ],
  )
  const fullVisible = full.visible.join("\n")
  assert.match(
    fullVisible,
    /Run of example stopped at your request before close\./,
  )
  assert.doesNotMatch(fullVisible, /^Rerun:/m)
  const fullEnd = fullCollector.events.at(-1)
  assert.ok(fullEnd && fullEnd.type === "run-finished")
  assert.equal(fullEnd.status, "interrupted")
  assert.equal(fullEnd.exitCode, 0)
})

test("a ruling wait still finishes and resumes its fix before the requested stop ends the run", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const collector = viewerCollector()
  const code = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: singleAuditorSettings,
      now: advancingClock(),
      viewer: collector.sink,
      awaitAnswer: async () => {
        collector.send({ type: "stop-after-round" })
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
            audit: {
              ...(f.phases.audit as Record<string, unknown>),
              result: auditFixture(),
            },
            fix: {
              ...(f.phases.fix as Record<string, unknown>),
              assistants: { codex: { stream } },
              commits: [
                {
                  cwd: f.repoRoot,
                  subject:
                    "example/impl-audit-1 oth growth-none b1 fix(audit-round): apply ruling",
                  body: `- [B] [finding:1] [area:tool-audit-round] ${ratings} Fixture finding: apply ruling.`,
                },
              ],
            },
          },
        })
        return { rulings: [], choices: [], reply: "Proceed with option 1." }
      },
    },
  )

  assert.equal(code, 0, f.errors.join("\n"))
  assert.equal(
    (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length,
    1,
  )
  assert.match(f.visible.join("\n"), /Applied the ruling/)
  const end = collector.events.at(-1)
  assert.ok(end && end.type === "run-finished")
  assert.equal(end.status, "interrupted")
  assert.equal(end.exitCode, 0)
})

test("a request during a round that ends the command anyway reports finished and prints no Rerun line", async (t) => {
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
  const collector = viewerCollector((event, send) => {
    if (event.type === "round-started") send({ type: "stop-after-round" })
  })
  const code = await runCommand(
    ["round", "example.md", "1", "--auditor", "codex", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: singleAuditorSettings,
      now: advancingClock(),
      viewer: collector.sink,
    },
  )
  assert.equal(code, 0, f.errors.join("\n"))
  const roundStart = collector.events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(roundStart && roundStart.type === "round-started")
  assert.equal(roundStart.stopAfter, true)
  assert.equal(
    collector.events.filter((event) => event.type === "stop-requested").length,
    1,
  )
  const end = collector.events.at(-1)
  assert.ok(end && end.type === "run-finished")
  assert.equal(end.status, "finished")
  assert.equal(end.exitCode, 0)
  assert.doesNotMatch(f.visible.join("\n"), /^Rerun:/m)
})

test("a failed round with a stop request keeps its failure status, exit code 1 and single Rerun line", async (t) => {
  const f = await roundFixture(t)
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: { status: "failed", reason: "Audit failed", report: null },
      },
    },
  })
  const collector = viewerCollector((event, send) => {
    if (event.type === "slot-started" && event.phase === "audit") {
      send({ type: "stop-after-round" })
    }
  })
  const code = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: singleAuditorSettings,
      now: advancingClock(),
      viewer: collector.sink,
    },
  )
  assert.equal(code, 1)
  const end = collector.events.at(-1)
  assert.ok(end && end.type === "run-finished")
  assert.equal(end.status, "failed")
  assert.equal(end.exitCode, 1)
  const rerunLines = f.visible.filter((line) => /(?:^|\n)Rerun: /.test(line))
  assert.equal(rerunLines.length, 1)
})

test("non-series commands emit stopAfter false and register no viewer request handler", async (t) => {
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
  await commitPlan(f, "example.md")
  await commitWithBody(
    f.planRoot,
    "example/ready: declare the plan ready for implementation",
    "Coder: codex gpt-5.6-sol xhigh",
  )
  f.phases.implement = {
    commits: [
      {
        cwd: f.repoRoot,
        subject: "example/impl-1 obx feat(audit-round): implement fixture",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage: {
      path: `${f.root}/rollout-implementation-session.jsonl`,
      text: await codexImplementerUsage(),
    },
  }
  await f.configure({ phases: f.phases })

  const implCollector = viewerCollector()
  const implCode = await runCommand(["implement", "example"], f.runtime, {
    ...f.options,
    settings: runSettings,
    viewer: implCollector.sink,
  })
  assert.equal(implCode, 0, f.errors.join("\n"))
  assert.equal(implCollector.hasHandler(), false)
  const implStart = implCollector.events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(implStart && implStart.type === "round-started")
  assert.equal(implStart.stopAfter, false)

  const closeCollector = viewerCollector()
  const closeCode = await runCommand(["close", "example"], f.runtime, {
    ...f.options,
    settings: runSettings,
    viewer: closeCollector.sink,
  })
  assert.equal(closeCode, 0, f.errors.join("\n"))
  assert.equal(closeCollector.hasHandler(), false)
  const closeStart = closeCollector.events.find(
    (event) => event.type === "round-started",
  )
  assert.ok(closeStart && closeStart.type === "round-started")
  assert.equal(closeStart.stopAfter, false)
})

test("bare plan range rerun starts at the stopped range after in-range and at the next range after after-range, until outlived", async (t) => {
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
  await seedThreeStepPlan(f)
  const now = advancingClock()

  // Pass 1: scope 1 finishes cleanly; stop requested during scope 1 -> after-range on scope 1.
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          codex: [
            // Run 1: scope 1 clean -> stop -> Check 2 writes after-range.
            auditFixture(),
            // Run 2: resumes at scope 2 -> bug fixed -> due codex -> Check 1 writes in-range.
            repoEduBugReport(),
            // Run 3: resumes at scope 2 -> clean -> scope 3 clean -> 1-3 clean.
            auditFixture(),
            auditFixture(),
            auditFixture(),
            // Run 4: after-range on scope 1 is outlived by scope 2's rounds -> starts back at scope 1.
            auditFixture(),
            auditFixture(),
            auditFixture(),
            auditFixture(),
          ],
        },
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: f.repoRoot,
            subject:
              "example/impl-audit-2 oth growth-none b1 fix(audit-round): fix step 2",
            body: `- [B] [finding:1] [area:tool-audit-round] ${ratings} Fixture finding: fix step 2.`,
          },
        ],
      },
    },
  })

  const run1Collector = viewerCollector((event, send) => {
    if (event.type === "round-started" && event.label === "S1 R1")
      send({ type: "stop-after-round" })
  })
  assert.equal(
    await runCommand(["round", "example", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
      now,
      viewer: run1Collector.sink,
    }),
    0,
    f.errors.join("\n"),
  )
  const afterRun1 = await readPlanRoundData(f.roundRoot, "example")
  assert.deepEqual(
    afterRun1.implementation?.map((round) => [
      round.target,
      round.round,
      round.requestedStop,
    ]),
    [["example-impl-audit-01..01", 1, "after-range"]],
  )

  // Run 2: bare plan skips scope 1, opens at scope 2, stops mid-range on scope 2 -> in-range.
  const run2Collector = viewerCollector((event, send) => {
    if (event.type === "round-started" && event.label === "S2 R1")
      send({ type: "stop-after-round" })
  })
  assert.equal(
    await runCommand(["round", "example", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
      now,
      viewer: run2Collector.sink,
    }),
    0,
    f.errors.join("\n"),
  )
  assert.deepEqual(
    run2Collector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S2 R1"],
  )
  const afterRun2 = await readPlanRoundData(f.roundRoot, "example")
  assert.deepEqual(
    afterRun2.implementation?.map((round) => [
      round.target,
      round.round,
      round.requestedStop,
    ]),
    [
      ["example-impl-audit-01..01", 1, "after-range"],
      ["example-impl-audit-02..02", 1, "in-range"],
    ],
  )

  // Run 3: bare plan resumes at scope 2 (round 2) and finishes scope 3 and 1-3.
  const run3Collector = viewerCollector()
  assert.equal(
    await runCommand(["round", "example", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
      now,
      viewer: run3Collector.sink,
    }),
    0,
    f.errors.join("\n"),
  )
  assert.deepEqual(
    run3Collector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S2 R2", "S3 R1", "S1-3 R1"],
  )

  // Run 4: scope 1's after-range mark was outlived by scope 2, so a new pass starts at scope 1.
  const run4Collector = viewerCollector()
  assert.equal(
    await runCommand(["round", "example", "--no-watch"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
      now,
      viewer: run4Collector.sink,
    }),
    0,
    f.errors.join("\n"),
  )
  assert.deepEqual(
    run4Collector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S1 R2", "S2 R3", "S3 R2", "S1-3 R2"],
  )
})

test("run after a requested stop before close goes straight to close after full-range stop and reopens full range after round maximum", async (t) => {
  // Case 1: full range ends on stop -> requested stop before close writes no mark -> rerun goes straight to close.
  const settled = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  await seedThreeStepPlan(settled)
  await commitWithBody(
    settled.planRoot,
    "example/ready: declare ready",
    "Coder: codex gpt-5.6-sol xhigh",
  )
  const settledNow = advancingClock()
  await settled.configure({
    phases: {
      ...settled.phases,
      audit: {
        ...(settled.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })
  const settledRun1 = viewerCollector((event, send) => {
    if (event.type === "round-started" && event.label === "S1-3 R1")
      send({ type: "stop-after-round" })
  })
  assert.equal(
    await runCommand(["run", "example"], settled.runtime, {
      ...settled.options,
      settings: runSettings,
      now: settledNow,
      viewer: settledRun1.sink,
    }),
    0,
    [...settled.errors, ...settled.visible].join("\n"),
  )
  const settledData = await readPlanRoundData(settled.roundRoot, "example")
  const settledFull = settledData.implementation?.find(
    (round) => round.target === "example-impl-audit-01..03",
  )
  assert.equal(settledFull?.answer?.judge.answer, "stop")
  assert.equal(settledFull?.requestedStop, null)

  // Rerun of `run example` goes straight to close with no new audit round.
  const settledRun2 = viewerCollector()
  assert.equal(
    await runCommand(["run", "example"], settled.runtime, {
      ...settled.options,
      settings: runSettings,
      now: settledNow,
      viewer: settledRun2.sink,
    }),
    0,
    [...settled.errors, ...settled.visible].join("\n"),
  )
  assert.deepEqual(
    settledRun2.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["close"],
  )

  // Case 2: full range reaches maximumAutomaticRounds with auditors still due -> requested stop before close
  // writes in-range -> rerun reopens directly at 1-3 (not scope 1), finishes 1-3 cleanly and closes.
  const limited = await roundFixture(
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
  await seedThreeStepPlan(limited)
  await commitWithBody(
    limited.planRoot,
    "example/ready: declare ready",
    "Coder: codex gpt-5.6-sol xhigh",
  )
  const limitedSettings = {
    ...runSettings,
    maximumAutomaticRounds: 1,
  }
  const limitedNow = advancingClock()
  await limited.configure({
    phases: {
      ...limited.phases,
      audit: {
        ...(limited.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          codex: [
            // Run 1: scope 1 clean, scope 2 clean, scope 3 clean, 1-3 bug -> limit reached.
            auditFixture(),
            auditFixture(),
            auditFixture(),
            repoEduBugReport(),
            // Run 2: resumes directly at 1-3 -> clean -> close.
            auditFixture(),
          ],
        },
      },
      fix: {
        ...(limited.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: limited.repoRoot,
            subject:
              "example/impl-audit-1-3 oth growth-none b1 fix(audit-round): fix full range",
            body: `- [B] [finding:1] [area:tool-audit-round] ${ratings} Fixture finding: fix full range.`,
          },
        ],
      },
    },
  })
  const limitedRun1 = viewerCollector((event, send) => {
    if (event.type === "round-started" && event.label === "S1-3 R1")
      send({ type: "stop-after-round" })
  })
  assert.equal(
    await runCommand(["run", "example"], limited.runtime, {
      ...limited.options,
      settings: limitedSettings,
      now: limitedNow,
      viewer: limitedRun1.sink,
    }),
    0,
    [...limited.errors, ...limited.visible].join("\n"),
  )
  const limitedData = await readPlanRoundData(limited.roundRoot, "example")
  const limitedFull = limitedData.implementation?.find(
    (round) => round.target === "example-impl-audit-01..03",
  )
  assert.ok(Array.isArray(limitedFull?.answer?.judge.answer))
  assert.equal(limitedFull?.requestedStop, "in-range")
  await access(join(limited.activeRoot, "example.md"))

  // Rerun skips scopes 1, 2 and 3, runs 1-3 R2 cleanly and closes the plan.
  const limitedRun2 = viewerCollector()
  assert.equal(
    await runCommand(["run", "example"], limited.runtime, {
      ...limited.options,
      settings: limitedSettings,
      now: limitedNow,
      viewer: limitedRun2.sink,
    }),
    0,
    [...limited.errors, ...limited.visible].join("\n"),
  )
  assert.deepEqual(
    limitedRun2.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S1-3 R2", "close"],
  )
  await assert.rejects(access(join(limited.activeRoot, "example.md")), {
    code: "ENOENT",
  })
})

test("after-range mark written when a range hits maximumAutomaticRounds before a later scope resumes at the next scope", async (t) => {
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
  await seedThreeStepPlan(f)
  const now = advancingClock()
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          codex: [
            // Run 1: scope 1 finds a bug and hits maximumAutomaticRounds: 1 -> Check 2 writes after-range.
            repoEduBugReport(),
            // Run 2: resumes at scope 2 (skipping scope 1) -> clean -> scope 3 clean -> 1-3 clean.
            auditFixture(),
            auditFixture(),
            auditFixture(),
          ],
        },
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: f.repoRoot,
            subject:
              "example/impl-audit-1 oth growth-none b1 fix(audit-round): fix step 1",
            body: `- [B] [finding:1] [area:tool-audit-round] ${ratings} Fixture finding: fix step 1.`,
          },
        ],
      },
    },
  })

  const limitSettings = {
    ...singleAuditorSettings,
    maximumAutomaticRounds: 1,
  }
  const run1Collector = viewerCollector((event, send) => {
    if (event.type === "round-started" && event.label === "S1 R1")
      send({ type: "stop-after-round" })
  })
  assert.equal(
    await runCommand(["round", "example", "--no-watch"], f.runtime, {
      ...f.options,
      settings: limitSettings,
      now,
      viewer: run1Collector.sink,
    }),
    0,
    f.errors.join("\n"),
  )
  const afterRun1 = await readPlanRoundData(f.roundRoot, "example")
  assert.equal(afterRun1.implementation?.[0]?.requestedStop, "after-range")

  const run2Collector = viewerCollector()
  assert.equal(
    await runCommand(["round", "example", "--no-watch"], f.runtime, {
      ...f.options,
      settings: limitSettings,
      now,
      viewer: run2Collector.sink,
    }),
    0,
    f.errors.join("\n"),
  )
  assert.deepEqual(
    run2Collector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S2 R1", "S3 R1", "S1-3 R1"],
  )
})

test("a request sent on Next scope or during the next scope's round preparation ends between scopes with after-range and remaining scopes", async (t) => {
  for (const trigger of ["next-scope", "opening-round"] as const) {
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
    await seedThreeStepPlan(f)
    if (trigger === "opening-round") {
      // Give scope 2 a settled round older than the next commit so its rerun prints Opening round: after preparation.
      const base = Date.now()
      assert.equal(
        await runCommand(
          ["round", "example.md", "2", "--no-watch"],
          f.runtime,
          {
            ...f.options,
            settings: singleAuditorSettings,
            now: advancingClock(),
            viewer: viewerCollector().sink,
          },
        ),
        0,
        f.errors.join("\n"),
      )
      await commitFixture(
        f.repoRoot,
        "example/impl-2 obx feat(repo): update step 2",
        new Date(base + 3_600_000).toISOString(),
      )
      f.visible.length = 0
    }
    let sawNextScope = false
    let triggered = false
    const collector = viewerCollector((event, send) => {
      if (event.type !== "notice") return
      if (event.text.startsWith("Next scope: ")) {
        sawNextScope = true
        if (trigger === "next-scope") {
          triggered = true
          send({ type: "stop-after-round" })
        }
      } else if (
        trigger === "opening-round" &&
        sawNextScope &&
        event.text.startsWith("Opening round: ")
      ) {
        triggered = true
        send({ type: "stop-after-round" })
      }
    })
    let offsetMs = trigger === "opening-round" ? 7_200_000 : 10_000
    const code = await runCommand(
      ["round", "example.md", "1,2,3", "--no-watch"],
      f.runtime,
      {
        ...f.options,
        settings: singleAuditorSettings,
        now: () => {
          offsetMs += 5_000
          return Date.now() + offsetMs
        },
        viewer: collector.sink,
      },
    )
    assert.equal(code, 0, [...f.errors, ...f.visible].join("\n"))
    assert.equal(triggered, true)
    assert.deepEqual(
      collector.events
        .filter((event) => event.type === "round-started")
        .map((event) => event.label),
      ["S1 R1"],
    )
    const data = await readPlanRoundData(f.roundRoot, "example")
    const scope1 = data.implementation?.find(
      (round) => round.target === "example-impl-audit-01..01",
    )
    assert.equal(scope1?.requestedStop, "after-range")
    const scope2Rounds = data.implementation?.filter(
      (round) => round.target === "example-impl-audit-02..02",
    )
    assert.equal(scope2Rounds?.length ?? 0, trigger === "opening-round" ? 1 : 0)
    const visible = f.visible.join("\n")
    assert.match(visible, /Scope list stopped at your request before 2, 3\./)
    assert.match(
      visible,
      /^Rerun: pnpm audit-round round example\.md 2 3 --no-watch$/m,
    )
    const end = collector.events.at(-1)
    assert.ok(end && end.type === "run-finished")
    assert.equal(end.status, "interrupted")
    assert.equal(end.exitCode, 0)
  }
})

test("a request sent on starting the close stops before archiving and preserves in-range after a full-range round maximum", async (t) => {
  // Case 1: full range ended on stop -> stop on starting the close keeps requestedStop null -> rerun goes straight to close.
  const settled = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  await seedThreeStepPlan(settled)
  await commitWithBody(
    settled.planRoot,
    "example/ready: declare ready",
    "Coder: codex gpt-5.6-sol xhigh",
  )
  const settledNow = advancingClock()
  await settled.configure({
    phases: {
      ...settled.phases,
      audit: {
        ...(settled.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })
  const settledRun1 = viewerCollector((event, send) => {
    if (
      event.type === "notice" &&
      event.text === "Run of example: starting the close."
    ) {
      send({ type: "stop-after-round" })
    }
  })
  assert.equal(
    await runCommand(["run", "example"], settled.runtime, {
      ...settled.options,
      settings: runSettings,
      now: settledNow,
      viewer: settledRun1.sink,
    }),
    0,
    [...settled.errors, ...settled.visible].join("\n"),
  )
  await access(join(settled.activeRoot, "example.md"))
  assert.deepEqual(
    settledRun1.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S1 R1", "S2 R1", "S3 R1", "S1-3 R1"],
  )
  assert.match(
    settled.visible.join("\n"),
    /Run of example stopped at your request before close\./,
  )
  const settledEnd = settledRun1.events.at(-1)
  assert.ok(settledEnd && settledEnd.type === "run-finished")
  assert.equal(settledEnd.status, "interrupted")
  assert.equal(settledEnd.exitCode, 0)
  const settledData = await readPlanRoundData(settled.roundRoot, "example")
  const settledFull = settledData.implementation?.find(
    (round) => round.target === "example-impl-audit-01..03",
  )
  assert.equal(settledFull?.requestedStop, null)

  const settledRun2 = viewerCollector()
  assert.equal(
    await runCommand(["run", "example"], settled.runtime, {
      ...settled.options,
      settings: runSettings,
      now: settledNow,
      viewer: settledRun2.sink,
    }),
    0,
    [...settled.errors, ...settled.visible].join("\n"),
  )
  assert.deepEqual(
    settledRun2.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["close"],
  )

  // Case 2: full range reached round maximum -> stop on starting the close writes in-range -> rerun reopens 1-3 and closes.
  const limited = await roundFixture(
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
  await seedThreeStepPlan(limited)
  await commitWithBody(
    limited.planRoot,
    "example/ready: declare ready",
    "Coder: codex gpt-5.6-sol xhigh",
  )
  const limitedSettings = {
    ...runSettings,
    maximumAutomaticRounds: 1,
  }
  const limitedNow = advancingClock()
  await limited.configure({
    phases: {
      ...limited.phases,
      audit: {
        ...(limited.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          codex: [
            auditFixture(),
            auditFixture(),
            auditFixture(),
            repoEduBugReport(),
            auditFixture(),
          ],
        },
      },
      fix: {
        ...(limited.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: limited.repoRoot,
            subject:
              "example/impl-audit-1-3 oth growth-none b1 fix(audit-round): fix full range",
            body: `- [B] [finding:1] [area:tool-audit-round] ${ratings} Fixture finding: fix full range.`,
          },
        ],
      },
    },
  })
  const limitedRun1 = viewerCollector((event, send) => {
    if (
      event.type === "notice" &&
      event.text === "Run of example: starting the close."
    ) {
      send({ type: "stop-after-round" })
    }
  })
  assert.equal(
    await runCommand(["run", "example"], limited.runtime, {
      ...limited.options,
      settings: limitedSettings,
      now: limitedNow,
      viewer: limitedRun1.sink,
    }),
    0,
    [...limited.errors, ...limited.visible].join("\n"),
  )
  await access(join(limited.activeRoot, "example.md"))
  assert.deepEqual(
    limitedRun1.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S1 R1", "S2 R1", "S3 R1", "S1-3 R1"],
  )
  assert.match(
    limited.visible.join("\n"),
    /Run of example stopped at your request before close\./,
  )
  const limitedEnd = limitedRun1.events.at(-1)
  assert.ok(limitedEnd && limitedEnd.type === "run-finished")
  assert.equal(limitedEnd.status, "interrupted")
  assert.equal(limitedEnd.exitCode, 0)
  const limitedData = await readPlanRoundData(limited.roundRoot, "example")
  const limitedFull = limitedData.implementation?.find(
    (round) => round.target === "example-impl-audit-01..03",
  )
  assert.equal(limitedFull?.requestedStop, "in-range")

  const limitedRun2 = viewerCollector()
  assert.equal(
    await runCommand(["run", "example"], limited.runtime, {
      ...limited.options,
      settings: limitedSettings,
      now: limitedNow,
      viewer: limitedRun2.sink,
    }),
    0,
    [...limited.errors, ...limited.visible].join("\n"),
  )
  assert.deepEqual(
    limitedRun2.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S1-3 R2", "close"],
  )
})

test("a request sent during post-stage preparation in run stops before opening detailing, implementation or ranges", async (t) => {
  // Case 1: after widening and settle, a request on starting the detailing series stops before detailing R1 opens.
  const widen = await roundFixture(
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
  await execa("git", ["rm", "active/example.md"], { cwd: widen.planRoot })
  await commitPlan(widen, "example-widen.md")
  await widen.configure({
    phases: {
      ...widen.phases,
      audit: {
        ...(widen.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })
  let triggeredDetailing = false
  const widenCollector = viewerCollector((event, send) => {
    if (
      event.type === "notice" &&
      event.text === "Run of example: starting the detailing series."
    ) {
      triggeredDetailing = true
      send({ type: "stop-after-round" })
    }
  })
  const widenCode = await runCommand(["run", "example"], widen.runtime, {
    ...widen.options,
    settings: runSettings,
    now: advancingClock(),
    viewer: widenCollector.sink,
  })
  assert.equal(widenCode, 0, [...widen.errors, ...widen.visible].join("\n"))
  assert.equal(triggeredDetailing, true)
  assert.deepEqual(
    widenCollector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["widen R1"],
  )
  const widenVisible = widen.visible.join("\n")
  assert.match(
    widenVisible,
    /Run of example stopped at your request before the detailing series\./,
  )
  const widenEnd = widenCollector.events.at(-1)
  assert.ok(widenEnd && widenEnd.type === "run-finished")
  assert.equal(widenEnd.status, "interrupted")
  assert.equal(widenEnd.exitCode, 0)

  // Case 2: after detailing and ready, a request on starting the implementation stops before any step starts.
  const detail = await roundFixture(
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
  await rm(join(detail.activeRoot, "example-widen.md"))
  await commitPlan(detail, "example.md")
  await detail.configure({
    phases: {
      ...detail.phases,
      audit: {
        ...(detail.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })
  const detailCollector = viewerCollector((event, send) => {
    if (
      event.type === "notice" &&
      event.text === "Run of example: starting the implementation."
    ) {
      send({ type: "stop-after-round" })
    }
  })
  const detailCode = await runCommand(["run", "example"], detail.runtime, {
    ...detail.options,
    settings: runSettings,
    now: advancingClock(),
    viewer: detailCollector.sink,
  })
  assert.equal(detailCode, 0, [...detail.errors, ...detail.visible].join("\n"))
  assert.deepEqual(
    detailCollector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["detail R1"],
  )
  const detailVisible = detail.visible.join("\n")
  assert.match(
    detailVisible,
    /Run of example stopped at your request before the implementation\./,
  )
  const detailEnd = detailCollector.events.at(-1)
  assert.ok(detailEnd && detailEnd.type === "run-finished")
  assert.equal(detailEnd.status, "interrupted")
  assert.equal(detailEnd.exitCode, 0)

  // Case 3: after implement finishes, a request on ranges' Opening round stops inside runSeries before S1 R2 opens.
  const ranges = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  await writeFile(
    join(ranges.activeRoot, "example.md"),
    [
      "# Two-step fixture",
      "",
      "## Implementation plan",
      "",
      "1. **Step one.** Hosted in Repo Edu.",
      "2. **Step two.** Hosted in Repo Edu.",
      "",
      "### Execution and audits",
      "",
      "Audit ranges: 1, 2.",
      "",
    ].join("\n"),
    "utf8",
  )
  await execa("git", ["add", "active/example.md"], { cwd: ranges.planRoot })
  await commitFixture(ranges.planRoot, "example/chat ath: add two steps")
  await commitWithBody(
    ranges.planRoot,
    "example/ready: declare ready",
    "Coder: codex gpt-5.6-sol xhigh",
  )
  ranges.phases.implement = {
    commits: [
      {
        cwd: ranges.repoRoot,
        subject: "example/impl-2 obx feat(audit-round): implement step 2",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage: {
      path: `${ranges.root}/rollout-implementation-session.jsonl`,
      text: await codexImplementerUsage(),
    },
  }
  await ranges.configure({
    phases: {
      ...ranges.phases,
      audit: {
        ...(ranges.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })
  let past = Date.now() - 120_000
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--no-watch"],
      ranges.runtime,
      {
        ...ranges.options,
        settings: { ...runSettings, maximumAutomaticRounds: 1 },
        now: () => {
          past += 1
          return past
        },
        viewer: viewerCollector().sink,
      },
    ),
    0,
    ranges.errors.join("\n"),
  )
  ranges.visible.length = 0
  let startedRanges = false
  let triggeredRanges = false
  const rangesCollector = viewerCollector((event, send) => {
    if (event.type !== "notice") return
    if (event.text === "Run of example: starting the audit range series.") {
      startedRanges = true
    } else if (startedRanges && event.text.startsWith("Opening round: ")) {
      triggeredRanges = true
      send({ type: "stop-after-round" })
    }
  })
  const rangesCode = await runCommand(["run", "example"], ranges.runtime, {
    ...ranges.options,
    settings: runSettings,
    now: advancingClock(),
    viewer: rangesCollector.sink,
  })
  assert.equal(rangesCode, 0, [...ranges.errors, ...ranges.visible].join("\n"))
  assert.equal(triggeredRanges, true)
  assert.deepEqual(
    rangesCollector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["S2"],
  )
  assert.match(
    ranges.visible.join("\n"),
    /Run of example stopped at your request before the audit range series\./,
  )
  const rangesEnd = rangesCollector.events.at(-1)
  assert.ok(rangesEnd && rangesEnd.type === "run-finished")
  assert.equal(rangesEnd.status, "interrupted")
  assert.equal(rangesEnd.exitCode, 0)
})

test("a request arriving during the initial implementation progress read stops run before any step starts", async (t) => {
  // Case 1: stop request arrives while reading initial implementation progress -> stops before step 1 opens.
  const stopped = await roundFixture(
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
  await rm(join(stopped.activeRoot, "example-widen.md"))
  await commitPlan(stopped, "example.md")
  stopped.phases.implement = {
    commits: [
      {
        cwd: stopped.repoRoot,
        subject: "example/impl-1 obx feat(audit-round): implement fixture",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage: {
      path: `${stopped.root}/rollout-implementation-session.jsonl`,
      text: await codexImplementerUsage(),
    },
  }
  await stopped.configure({
    phases: {
      ...stopped.phases,
      audit: {
        ...(stopped.phases.audit as Record<string, unknown>),
        result: auditFixture(),
      },
    },
  })
  let stoppedReads = 0
  const stoppedCollector = viewerCollector()
  const stoppedCode = await runCommand(["run", "example"], stopped.runtime, {
    ...stopped.options,
    settings: runSettings,
    now: advancingClock(),
    viewer: stoppedCollector.sink,
    readImplementationProgress: async (context, stem, steps) => {
      stoppedReads += 1
      const progress = await readImplementationProgress(context, stem, steps)
      stoppedCollector.send({ type: "stop-after-round" })
      return progress
    },
  })
  assert.equal(
    stoppedCode,
    0,
    [...stopped.errors, ...stopped.visible].join("\n"),
  )
  assert.equal(stoppedReads, 1)
  assert.deepEqual(
    stoppedCollector.events
      .filter((event) => event.type === "round-started")
      .map((event) => event.label),
    ["detail R1"],
  )
  assert.equal(
    (await stopped.prompts()).some((call) =>
      call.prompt.startsWith("Run the implement phase"),
    ),
    false,
  )
  const repoSubjects = (
    await execa("git", ["log", "--format=%s"], { cwd: stopped.repoRoot })
  ).stdout.split("\n")
  assert.equal(
    repoSubjects.some((subject) => subject.startsWith("example/impl-1")),
    false,
  )
  assert.match(
    stopped.visible.join("\n"),
    /Run of example stopped at your request before the implementation\./,
  )
  const stoppedEnd = stoppedCollector.events.at(-1)
  assert.ok(stoppedEnd && stoppedEnd.type === "run-finished")
  assert.equal(stoppedEnd.status, "interrupted")
  assert.equal(stoppedEnd.exitCode, 0)

  // Case 2: without a request during that read, step 1 opens directly from the initial read without a second read first.
  const continued = await roundFixture(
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
  await rm(join(continued.activeRoot, "example-widen.md"))
  await commitPlan(continued, "example.md")
  continued.phases.implement = {
    commits: [
      {
        cwd: continued.repoRoot,
        subject: "example/impl-1 obx feat(audit-round): implement fixture",
      },
    ],
    stream: await phaseStream("codex", finishedPhase, "implementation-session"),
    usage: {
      path: `${continued.root}/rollout-implementation-session.jsonl`,
      text: await codexImplementerUsage(),
    },
  }
  await continued.configure({
    phases: {
      ...continued.phases,
      audit: {
        ...(continued.phases.audit as Record<string, unknown>),
        results: {
          codex: [auditFixture(), auditFixture()],
        },
      },
    },
  })
  let continuedReads = 0
  let readsAtStepOpen: number | null = null
  const continuedCollector = viewerCollector((event, send) => {
    if (event.type === "round-started" && event.label === "S1") {
      readsAtStepOpen = continuedReads
    } else if (event.type === "round-started" && event.label === "S1 R1") {
      send({ type: "stop-after-round" })
    }
  })
  const continuedCode = await runCommand(
    ["run", "example"],
    continued.runtime,
    {
      ...continued.options,
      settings: runSettings,
      now: advancingClock(),
      viewer: continuedCollector.sink,
      readImplementationProgress: async (context, stem, steps) => {
        continuedReads += 1
        return readImplementationProgress(context, stem, steps)
      },
    },
  )
  assert.equal(
    continuedCode,
    0,
    [...continued.errors, ...continued.visible].join("\n"),
  )
  assert.equal(readsAtStepOpen, 1)
})
