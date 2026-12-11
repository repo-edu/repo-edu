import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { basename } from "node:path"
import { test } from "node:test"
import { roundRun as buildRoundRun } from "../output-runs.js"
import { parseRoundDataFile } from "../round-data-files.js"
import { RunClock } from "../run-clock.js"
import { settingsSchema } from "../settings.js"
import {
  noOverride,
  pinned,
  RoundOutput,
  roundPhases,
  roundRun,
  testSettings,
} from "./configured-runner.js"
import {
  fixture,
  inTurn,
  releases,
  reply,
  testContext,
  testSetup,
  waiting,
} from "./helpers.js"

for (const { zone, instant, timestamp } of [
  {
    zone: "Europe/Amsterdam",
    instant: "2026-09-11T08:28:41.208Z",
    timestamp: "2026-09-11T10:28:41.208+02:00",
  },
  {
    zone: "Europe/Amsterdam",
    instant: "2026-01-11T08:28:41.208Z",
    timestamp: "2026-01-11T09:28:41.208+01:00",
  },
  {
    zone: "Europe/Amsterdam",
    instant: "2026-10-25T00:30:00.000Z",
    timestamp: "2026-10-25T02:30:00.000+02:00",
  },
  {
    zone: "Europe/Amsterdam",
    instant: "2026-10-25T01:30:00.000Z",
    timestamp: "2026-10-25T02:30:00.000+01:00",
  },
  {
    zone: "America/Los_Angeles",
    instant: "2026-01-01T00:15:00.009Z",
    timestamp: "2025-12-31T16:15:00.009-08:00",
  },
  {
    zone: "Asia/Kathmandu",
    instant: "2026-09-11T23:30:00.000Z",
    timestamp: "2026-09-12T05:15:00.000+05:45",
  },
]) {
  test(`run headers retain the system zone ${zone} at ${instant}`, async (t) => {
    const f = await fixture(t)
    const previousZone = process.env.TZ
    process.env.TZ = zone
    t.after(() => {
      if (previousZone === undefined) delete process.env.TZ
      else process.env.TZ = previousZone
    })
    const log: string[] = []
    const markdown: string[] = []
    const visible: string[] = []
    const output = new RoundOutput(
      await roundRun(
        { ...testSetup(f.root), plan: "example.md", scope: "1" },
        Date.parse(instant),
        releases,
      ),
      {
        clock: new RunClock(() => Date.parse(instant)),
        terminal: {
          write: (text) => {
            visible.push(text)
          },
          status: () => {},
          clear: () => {},
        },
        openFiles: () => ({
          log: (text) => {
            log.push(text)
          },
          markdown: (text) => {
            markdown.push(text)
          },
          close: () => {},
        }),
      },
    )
    t.after(() => output.close())

    const logName = basename(output.paths.log)
    assert.equal(logName, "example-impl-audit-01..01-01-1-round.obh.log")
    assert.doesNotMatch(logName, /[:<>"|?*]/)
    assert.equal(
      output.paths.markdown,
      output.paths.log.replace(/\.log$/, ".md"),
    )
    for (const content of [log, markdown, visible]) {
      assert.ok(content.join("\n").includes(`Started ${timestamp}\n`))
    }
  })
}

test("elapsed readings count assistant work and never the user's own time", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10_000 })
  const log: string[] = []
  const run = await roundRun(
    { ...testSetup(f.root), plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
    openFiles: () => ({
      log: (text) => {
        log.push(text)
      },
      markdown: () => {},
      close: () => {},
    }),
  })
  t.after(() => output.close())
  const stamp = () => log.filter((text) => text.startsWith("\n[fix]")).at(-1)

  t.mock.timers.tick(5_000)
  await inTurn(output).start(
    {
      phase: "fix",
      rulingFile: "RULING.md",
      assistant: "codex",
      model: pinned("codex"),
      ...testContext("/repo"),
      arguments: ["REPORT.md"],
      sessionId: null,
    },
    "Full prompt",
  )
  t.mock.timers.tick(60_000)
  await inTurn(output).observe({ type: "text", text: "A ruling is needed." })
  assert.equal(stamp(), "\n[fix] 01:00  round 01:05  run 01:05")
  await inTurn(output).finish({
    status: "needs-ruling",
    sessionId: "session",
  })

  const session = {
    assistant: "codex" as const,
    model: pinned("codex"),
    sessionId: "session",
    ...testContext("/repo"),
  }
  output.beginRuling(waiting, null)
  // The user is away with the ruling; the round is doing nothing meanwhile.
  t.mock.timers.tick(30 * 60_000)
  output.endRuling(reply("Take the redesign."))
  await inTurn(output).start(
    {
      ...session,
      phase: "fix",
      rulingFile: "RULING.md",
      arguments: ["REPORT.md"],
      rulingReply: "Take the redesign.",
    },
    "Continue the fix",
  )
  await inTurn(output).observe({ type: "text", text: "Applying your ruling." })
  assert.equal(stamp(), "\n[fix] 00:00  round 01:05  run 01:05")

  t.mock.timers.tick(120_000)
  await inTurn(output).observe({ type: "text", text: "Applied." })
  assert.equal(stamp(), "\n[fix] 02:00  round 03:05  run 03:05")

  output.beginRuling(waiting, null)
  t.mock.timers.tick(10 * 60_000)
  output.endRuling(null)
  output.finish({
    status: "awaiting-ruling",
    report: "REPORT.md",
    sessionId: session.sessionId,
    commits: [],
    account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
  })
  assert.equal(stamp(), "\n[fix] 02:00  round 03:05  run 03:05")
  assert.ok(run.data)
  assert.equal(
    parseRoundDataFile(run.data.path, await readFile(run.data.path, "utf8"))
      .rounds[0]?.phases[0]?.milliseconds,
    180_000,
  )
})

test("outputs sharing one clock carry the run reading across rounds and subtract a later wait", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10_000 })
  const clock = new RunClock(Date.now)
  const setup = { ...testSetup(f.root), plan: "example.md", scope: "1" }
  const fix = {
    phase: "fix" as const,
    rulingFile: "RULING.md",
    assistant: "codex" as const,
    model: pinned("codex"),
    ...testContext("/repo"),
    arguments: ["REPORT.md"] as const,
  }
  const open = async () => {
    const log: string[] = []
    const output = new RoundOutput(
      await roundRun(setup, Date.now(), releases),
      {
        clock,
        terminal: { write: () => {}, status: () => {}, clear: () => {} },
        openFiles: () => ({
          log: (text) => {
            log.push(text)
          },
          markdown: () => {},
          close: () => {},
        }),
      },
    )
    t.after(() => output.close())
    const stamp = () => log.filter((text) => text.startsWith("\n[fix]")).at(-1)
    return { output, stamp }
  }

  // Startup work before the first round counts for the run alone.
  t.mock.timers.tick(2 * 60_000)
  const first = await open()
  await inTurn(first.output).start({ ...fix, sessionId: null }, "Full prompt")
  t.mock.timers.tick(3 * 60_000)
  await inTurn(first.output).observe({ type: "text", text: "Fixed." })
  assert.equal(first.stamp(), "\n[fix] 03:00  round 03:00  run 05:00")
  await inTurn(first.output).finish({ status: "finished", sessionId: "first" })
  first.output.close()

  // Runner work between the rounds belongs to the run too.
  t.mock.timers.tick(60_000)
  const second = await open()
  await inTurn(second.output).start({ ...fix, sessionId: null }, "Full prompt")
  t.mock.timers.tick(60_000)
  await inTurn(second.output).observe({ type: "text", text: "A ruling." })
  assert.equal(second.stamp(), "\n[fix] 01:00  round 01:00  run 07:00")
  await inTurn(second.output).finish({
    status: "needs-ruling",
    sessionId: "second",
  })
  second.output.beginRuling(waiting, null)
  t.mock.timers.tick(30 * 60_000)
  second.output.endRuling(reply("Take the redesign."))
  await inTurn(second.output).start(
    { ...fix, sessionId: "second", rulingReply: "Take the redesign." },
    "Continue the fix",
  )
  t.mock.timers.tick(2 * 60_000)
  await inTurn(second.output).observe({ type: "text", text: "Applied." })
  // The half hour with the ruling leaves the round and the run alike.
  assert.equal(second.stamp(), "\n[fix] 02:00  round 03:00  run 09:00")
})

test("a finished phase stops its status timer", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10_000 })
  const statuses: string[] = []
  const output = new RoundOutput(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1" },
      Date.now(),
      releases,
    ),
    {
      clock: new RunClock(Date.now),
      terminal: {
        write: () => {},
        status: (text) => statuses.push(text),
        clear: () => {},
      },
    },
  )
  t.after(() => output.close())

  await inTurn(output).start(
    {
      phase: "fix",
      rulingFile: "RULING.md",
      assistant: "codex",
      model: pinned("codex"),
      ...testContext("/repo"),
      arguments: ["REPORT.md"],
      sessionId: null,
    },
    "Full prompt",
  )
  t.mock.timers.tick(1_000)
  await inTurn(output).finish({ status: "finished", sessionId: "session" })
  const finishedStatuses = statuses.length

  t.mock.timers.tick(1_000)

  assert.equal(statuses.length, finishedStatuses)
})

test("commit stamps time the finished audit, every vetter and the rebuttal and never the fix", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10_000 })
  const setup = { ...testSetup(f.root), plan: "example.md", scope: "1" }
  const settings = settingsSchema.parse({
    ...testSettings,
    implementationAudit: {
      ...testSettings.implementationAudit,
      vetters: [
        { assistant: "claude", model: "opus", effort: "high" },
        { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      ],
    },
  })
  const phases = roundPhases("codex", noOverride, settings)
  const run = await buildRoundRun(
    setup,
    Date.now(),
    releases,
    settings,
    "pnpm audit-round run example",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
    openFiles: () => ({ log: () => {}, markdown: () => {}, close: () => {} }),
  })
  t.after(() => output.close())
  const time = () => output.commitStamps()?.phases.split("\n").at(-1)
  const vet = (index: number) =>
    output.phase.start(
      {
        ...setup,
        ...phases.vet[index],
        phase: "vet",
        findings: [],
        arguments: ["/report.md", run.documents.vets[index]],
        sessionId: null,
      },
      "prompt",
    )
  const start = (phase: "audit" | "rebut" | "fix") =>
    inTurn(output).start(
      {
        ...setup,
        ...phases[phase],
        ...(phase === "audit"
          ? {
              phase,
              reportScope: {
                target: "example.md 1",
                planPhase: null,
                heads: [],
              },
              arguments: [
                "example-impl-audit-01..01-01",
                "example.md",
              ] as const,
            }
          : phase === "rebut"
            ? {
                phase,
                findings: [],
                reviews: [],
                arguments: ["/report.md", "/vet.md", "/rebut.md"] as const,
              }
            : phase === "fix"
              ? {
                  phase,
                  arguments: ["/report.md"] as const,
                  rulingFile: "/ruling.md",
                }
              : {
                  phase,
                  arguments: ["/report.md", "/rebut.md"] as const,
                  rulingFile: "/ruling.md",
                }),
        sessionId: null,
      },
      "prompt",
    )
  const finished = { status: "finished", sessionId: "session" } as const
  const finish = () => inTurn(output).finish(finished)

  await start("audit")
  t.mock.timers.tick(4 * 60_000)
  // A running audit has taken no time a commit could state yet.
  assert.equal(time(), "audit: gpt-5.6-sol high")
  await finish()
  assert.equal(time(), "Audit took 4 min.")
  // Both vetters run at once; the line adds up each vetter's own time.
  const first = await vet(0)
  const second = await vet(1)
  t.mock.timers.tick(2 * 60_000)
  await first.finish(finished)
  first.release()
  t.mock.timers.tick(60_000)
  await second.finish(finished)
  second.release()
  assert.equal(time(), "Audit and vet took 9 min.")
  // The Codex vetter runs on the audit's own selection, so it shares its line.
  assert.deepEqual(output.commitStamps()?.phases.split("\n").slice(0, -1), [
    "audit, vet: gpt-5.6-sol high",
    "vet: claude-opus-5 high",
  ])
  await start("rebut")
  t.mock.timers.tick(60_000)
  await finish()
  await start("fix")
  t.mock.timers.tick(10 * 60_000)
  await finish()
  // The fix commits while it runs, so the line never counts it.
  assert.equal(time(), "Audit, vet and rebuttal took 10 min.")
})

test("tool lines report step and total assistant time, excluding user waits", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10_000 })
  const log: string[] = []
  const output = new RoundOutput(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1" },
      Date.now(),
      releases,
    ),
    {
      clock: new RunClock(Date.now),
      terminal: { write: () => {}, status: () => {}, clear: () => {} },
      openFiles: () => ({
        log: (text) => {
          log.push(text)
        },
        markdown: () => {},
        close: () => {},
      }),
    },
  )
  t.after(() => output.close())
  const tool = (invocation: string) =>
    inTurn(output).observe({
      type: "tool",
      invocation,
      detail: null,
      stage: "started",
    })
  const line = () => log.at(-1)

  await inTurn(output).start(
    {
      phase: "fix",
      rulingFile: "RULING.md",
      assistant: "codex",
      model: pinned("codex"),
      ...testContext("/repo"),
      arguments: ["REPORT.md"],
      sessionId: null,
    },
    "Full prompt",
  )
  t.mock.timers.tick(7_000)
  await tool("first")
  assert.match(
    line() as string,
    /^ {2}00:07 {2}00:07 {2}00:07\s+--\s+--\s+--\s+first$/,
  )
  // A written stamp in between does not reset the step: it counts tool line to tool line.
  t.mock.timers.tick(60_000)
  await inTurn(output).observe({ type: "text", text: "Half way." })
  t.mock.timers.tick(11 * 60_000)
  await tool("second")
  assert.match(
    line() as string,
    /^ {2}12:00 {2}12:07 {2}12:07\s+--\s+--\s+--\s+second$/,
  )

  const session = {
    assistant: "codex" as const,
    model: pinned("codex"),
    sessionId: "session",
    ...testContext("/repo"),
  }
  output.beginRuling(waiting, null)
  t.mock.timers.tick(30 * 60_000)
  output.endRuling(reply("Take the redesign."))
  await inTurn(output).start(
    {
      ...session,
      phase: "fix",
      rulingFile: "RULING.md",
      arguments: ["REPORT.md"],
      rulingReply: "Take the redesign.",
    },
    "Continue the fix",
  )
  await inTurn(output).observe({ type: "text", text: "Applying your ruling." })
  t.mock.timers.tick(4_000)
  await inTurn(output).observe({
    type: "tool",
    invocation: "third",
    detail: null,
    stage: "started",
  })
  // The resumed fix restarted the step and the user's half hour was theirs.
  assert.match(
    line() as string,
    /^ {2}00:04 {2}12:11 {2}12:11\s+--\s+--\s+--\s+third$/,
  )
})

test("a split call names its middle reading split, prints a designer's text as it arrives and reports each runner step with its time", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10_000 })
  const log: string[] = []
  const visible: string[] = []
  const status: string[] = []
  const clock = new RunClock(Date.now)
  // Startup precedes the split's header, so the run reading leads by it.
  t.mock.timers.tick(4_000)
  const output = new RoundOutput(
    {
      name: "Split",
      title: "Split of packages/demo/src/source.ts",
      target: "split-source.ts",
      span: "split",
      started: Date.now(),
      settings: testSettings,
      releases,
      phases: [],
      paths: {
        claim: null,
        log: "call-01-run.log",
        markdown: null,
        mode: "a",
      },
      previousModels: [],
    },
    {
      clock,
      terminal: {
        write: (text) => {
          visible.push(text)
        },
        status: (text) => {
          status.push(text)
        },
        clear: () => {},
      },
      openFiles: () => ({
        log: (text) => {
          log.push(text)
        },
        markdown: null,
        close: () => {},
      }),
    },
  )
  t.after(() => output.close())
  const designer = await output.phase.start(
    {
      phase: "design",
      number: 2,
      assistant: "claude",
      model: pinned("claude"),
      ...testContext("/repo"),
      arguments: ["packages/demo/src/source.ts", "0".repeat(40), "normal"],
      sessionId: null,
    },
    "prompt",
  )
  t.mock.timers.tick(60_000)
  // The text prints at once under the designer's own stamp, not at its end.
  await designer.observe({ type: "text", text: "Reading the source." })
  assert.deepEqual(visible.slice(-2), [
    "\n[design 2] 01:00  split 01:00  run 01:04",
    "Reading the source.",
  ])
  await designer.observe({
    type: "tool",
    invocation: "rg seam",
    detail: null,
    stage: "started",
  })
  assert.match(
    log.at(-1) ?? "",
    /^\[design 2\] {3}01:00 {2}01:00 {2}01:04 .* rg seam$/,
  )
  await designer.finish({ status: "finished", sessionId: "designer" })
  designer.release()
  assert.equal(
    visible.filter((text) => text.startsWith("\n[design 2]")).length,
    2,
  )

  // A runner step has a start line, a ticking place in the status line and an end line.
  let end = () => {}
  const trial = output.step(
    "try 4",
    () =>
      new Promise<string>((resolve) => {
        end = () => resolve("clean")
      }),
    (word) => word,
  )
  assert.equal(visible.at(-1), "[try 4] starting")
  t.mock.timers.tick(41_000)
  assert.equal(status.at(-1), "\n[try 4] 00:41  split 01:41  run 01:45")
  end()
  assert.equal(await trial, "clean")
  assert.equal(visible.at(-1), "[try 4] 00:41  clean")
  assert.equal(log.at(-1), "[try 4] 00:41  clean")
  assert.equal(output.timeLine(), "Split time 01:41, run time 01:45.")

  // Work that throws still ends its step's line.
  await assert.rejects(
    output.step(
      "pnpm check",
      async () => {
        throw new Error("Interrupted")
      },
      () => "passed",
    ),
    /Interrupted/,
  )
  assert.equal(visible.at(-1), "[pnpm check] 00:00  did not finish")
})
