import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { decodeClaude } from "../claude.js"
import { decodeCodex } from "../codex.js"
import { RunClock } from "../run-clock.js"
import { ViewerRunEmitter } from "../viewer-events.js"
import {
  DEFAULT_LANE_ID,
  type ViewerEvent,
  viewerEventSchema,
} from "../viewer-protocol.js"
import {
  commandText,
  pinned,
  RoundOutput,
  roundRun,
} from "./configured-runner.js"
import { fixture, inTurn, releases, testContext, testSetup } from "./helpers.js"

test("output records complete invocations incrementally and refreshes only while a phase runs", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10000 })
  const visible: string[] = []
  const rendered: string[] = []
  const status: string[] = []
  let clears = 0
  const output = new RoundOutput(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1" },
      Date.now(),
      releases,
    ),
    {
      clock: new RunClock(Date.now),
      verbose: true,
      terminal: {
        write: (text, format) => {
          visible.push(text)
          if (format === "markdown") rendered.push(text)
        },
        status: (text) => {
          status.push(text)
        },
        clear: () => {
          clears++
        },
      },
    },
  )
  t.after(() => output.close())
  const start = () =>
    inTurn(output).start(
      {
        phase: "audit",
        reportScope: { target: "example.md 1", planPhase: null, heads: [] },
        assistant: "codex",
        model: pinned("codex"),
        ...testContext(f.root),
        arguments: ["example-impl-audit-01..01-01", "example.md"],
        sessionId: null,
      },
      "Full prompt\nMore prompt",
    )
  t.mock.timers.tick(5000)
  await start()
  const tool = async (command: string) => {
    for (const event of decodeCodex({
      type: "item.started",
      item: {
        type: "command_execution",
        command,
        aggregated_output: "",
        exit_code: null,
        status: "in_progress",
      },
    }))
      if (event.type === "tool") await inTurn(output).observe(event)
  }
  await tool("first command")
  // The step time counts from the phase start, the totals from the round and invocation starts.
  assert.match(
    visible.at(-1) as string,
    /^ {2}00:00 {2}00:05 {2}00:05\s+--\s+--\s+--\s+first command/,
  )
  await inTurn(output).observe({
    type: "context",
    tokens: 26000,
    window: 100000,
  })
  await tool("/bin/zsh -lc 'printf audit-round-probe'")
  assert.match(
    visible.at(-1) as string,
    /--\s+26k\s+26%\s+printf audit-round-probe/,
  )
  await inTurn(output).observe({
    type: "context",
    tokens: 26200,
    window: 100000,
  })
  await tool("second command")
  assert.match(visible.at(-1) as string, /0\.2k\s+26k\s+26%/)
  t.mock.timers.tick(3000)
  assert.match(
    status.at(-1) as string,
    /\[audit\] 00:03\s+round 00:08\s+run 00:08\s+context\s+26\.2k\s+26k\s+26%/,
  )
  await inTurn(output).observe({
    type: "text",
    text: "Full assistant text\n\n| A | B |\n| --- | --- |\n| 1 | 2 |",
  })
  // The written stamp consumed the growth, so the live line restarts from it.
  assert.match(status.at(-1) as string, /context\s+26k\s+26%/)
  const markdown = await readFile(output.paths.markdown, "utf8")
  assert.match(markdown, /Full assistant text/)
  assert.match(markdown, /\| 1 \| 2 \|/)
  assert.deepEqual(rendered, [
    "Full assistant text\n\n| A | B |\n| --- | --- |\n| 1 | 2 |",
  ])
  assert.doesNotMatch(
    await readFile(output.paths.log, "utf8"),
    /Full assistant text/,
  )
  await tool("same count")
  assert.doesNotMatch(visible.at(-1) as string, /0\.0k|0\.2k/)
  // Three seconds passed since the previous tool line, whatever the text stamp reported.
  assert.match(visible.at(-1) as string, /^ {2}00:03 {2}00:08\s+/)
  await inTurn(output).observe({
    type: "context",
    tokens: 8000,
    window: 100000,
  })
  const long = `/bin/zsh -lc 'printf ${"x".repeat(400)}'`
  await tool(long)
  assert.match(visible.at(-1) as string, /^ {2}00:00\s+/)
  assert.equal(visible.at(-1)?.length, 160)
  const log = await readFile(output.paths.log, "utf8")
  assert.equal(log.includes(long), false)
  assert.doesNotMatch(log, /tool started|aggregated_output|exit_code/)
  assert.ok(log.includes("x".repeat(400)))
  assert.match(log, /-18\.2k\s+8k\s+8%/)
  assert.match(log, /Full prompt\nMore prompt/)
  await inTurn(output).finish({
    status: "finished",
    sessionId: "audit",
  })
  inTurn(output).release()
  const count = status.length
  t.mock.timers.tick(5000)
  assert.equal(status.length, count)
  assert.ok(clears > 0)
  await start()
  await tool("new phase")
  assert.match(
    visible.at(-1) as string,
    /^ {2}00:00 {2}00:13 {2}00:13\s+--\s+--\s+--/,
  )
})

test("written status stamps chain into the running total", async (t) => {
  const f = await fixture(t)
  const visible: string[] = []
  const output = new RoundOutput(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1" },
      Date.now(),
      releases,
    ),
    {
      clock: new RunClock(Date.now),
      terminal: {
        write: (text) => {
          visible.push(text)
        },
        status: () => {},
        clear: () => {},
      },
    },
  )
  t.after(() => output.close())
  const context = (tokens: number) =>
    inTurn(output).observe({ type: "context", tokens, window: 260000 })
  const text = () => inTurn(output).observe({ type: "text", text: "Progress" })
  const stamp = () => visible.at(-2) as string
  await inTurn(output).start(
    {
      phase: "audit",
      reportScope: { target: "example.md 1", planPhase: null, heads: [] },
      assistant: "codex",
      model: pinned("codex"),
      ...testContext(f.root),
      arguments: ["example-impl-audit-01..01-01", "example.md"],
      sessionId: null,
    },
    "Prompt",
  )
  await context(52000)
  await text()
  assert.match(stamp(), /context\s+52\.0k\s+52k\s+20%/)
  await context(89000)
  await text()
  assert.match(stamp(), /context\s+37\.0k\s+89k\s+34%/)
  await inTurn(output).start(
    {
      phase: "fix",
      arguments: ["/report.md", "/vet.md", "/rebut.md"],
      rulingFile: "/ruling.md",
      rulingReply: "Apply the corrections.",
      assistant: "codex",
      model: pinned("codex"),
      ...testContext(f.root),

      sessionId: "prior",
    },
    "Prompt",
  )
  assert.ok(
    visible.at(-1)?.endsWith(`${output.title}\n[fix] starting codex (resumed)`),
  )
  // A resumed session carries context the round never observed.
  await context(131000)
  await text()
  assert.match(stamp(), /context\s+--\s+131k\s+50%/)
  await context(179000)
  await text()
  assert.match(stamp(), /context\s+48\.0k\s+179k\s+69%/)
})

for (const assistant of ["claude", "codex"] as const) {
  for (const verbose of [false, true]) {
    test(`${assistant} records only invocation lines with verbose=${verbose}`, async (t) => {
      const f = await fixture(t)
      const visible: string[] = []
      const output = new RoundOutput(
        await roundRun(
          { ...testSetup(f.root), plan: "example.md", scope: "1" },
          Date.now(),
          releases,
        ),
        {
          clock: new RunClock(Date.now),
          verbose,
          terminal: {
            write: (text) => {
              visible.push(text)
            },
            status: () => {},
            clear: () => {},
          },
        },
      )
      t.after(() => output.close())
      await inTurn(output).start(
        {
          phase: "audit",
          reportScope: { target: "example.md 1", planPhase: null, heads: [] },
          assistant,
          model: pinned(assistant),
          ...testContext(f.root),
          arguments: ["example-impl-audit-01..01-01", "example.md"],
          sessionId: null,
        },
        "prompt",
      )
      const logBefore = await readFile(output.paths.log, "utf8")
      const visibleBefore = visible.length
      const records: unknown[] = []
      const expected: string[] = []
      if (assistant === "codex") {
        for (const [item, invocation] of [
          [
            {
              type: "command_execution",
              command: "/bin/zsh -lc 'cat .agents/skills/audit/SKILL.md'",
              aggregated_output: "result-payload",
              exit_code: 0,
              status: "completed",
            },
            "cat .agents/skills/audit/SKILL.md",
          ],
          [
            {
              type: "mcp_tool_call",
              server: "docs",
              tool: "lookup",
              arguments: { topic: "audit" },
              result: "result-payload",
            },
            'docs.lookup {"topic":"audit"}',
          ],
          [{ type: "web_search", query: "audit\nround" }, "web audit round"],
          [
            {
              type: "web_search",
              action: { type: "open", url: "https://example.com" },
            },
            'web {"type":"open","url":"https://example.com"}',
          ],
          [
            {
              type: "file_change",
              changes: [
                { kind: "update", path: "a.ts" },
                { kind: "add", path: "b.ts" },
              ],
            },
            "files update a.ts, add b.ts",
          ],
        ] as const) {
          for (const type of ["item.started", "item.updated", "item.completed"])
            records.push({ type, item: { id: "envelope-id", ...item } })
          expected.push(invocation)
        }
      } else {
        const tools = [
          [
            "Bash",
            {
              command: "cat .agents/skills/audit/SKILL.md",
              description: "hidden description",
            },
            "Bash cat .agents/skills/audit/SKILL.md",
          ],
          ["Read", { file_path: "/tmp/a.ts", offset: 5 }, "Read /tmp/a.ts"],
          ["Glob", { path: "/tmp", pattern: "*.ts" }, "Glob /tmp"],
          [
            "Grep",
            { pattern: "audit", description: "hidden description" },
            "Grep audit",
          ],
          ["Skill", { skill: "audit" }, "Skill audit"],
          [
            "Task",
            { description: "inspect\tthe\nrunner" },
            "Task inspect the runner",
          ],
          ["Other", { topic: "audit" }, 'Other {"topic":"audit"}'],
        ] as const
        records.push(
          {
            type: "assistant",
            message: {
              usage: {
                input_tokens: 0,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
              content: tools.map(([name, input]) => ({
                type: "tool_use",
                name,
                input,
              })),
            },
          },
          {
            type: "user",
            message: {
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "envelope-id",
                  content: "result-payload",
                },
              ],
            },
          },
        )
        expected.push(...tools.map(([, , invocation]) => invocation))
      }
      const decode = assistant === "codex" ? decodeCodex : decodeClaude
      for (const record of records)
        for (const event of decode(record))
          if (event.type === "tool") await inTurn(output).observe(event)
      const invocations = (text: string) =>
        text
          .trim()
          .split("\n")
          .map((line) =>
            line
              .trimStart()
              .replace(/^\d+:\d\d\s+\d+:\d\d\s+\d+:\d\d\s+--\s+--\s+--\s+/, ""),
          )
      const log = (await readFile(output.paths.log, "utf8")).slice(
        logBefore.length,
      )
      assert.deepEqual(invocations(log), expected)
      if (verbose)
        assert.deepEqual(
          invocations(visible.slice(visibleBefore).join("\n")),
          expected,
        )
      else assert.equal(visible.length, visibleBefore)
    })
  }
}

test("Claude measurements omit percentages when the window is unknown", async (t) => {
  const f = await fixture(t)
  const visible: string[] = []
  const output = new RoundOutput(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1" },
      Date.now(),
      releases,
    ),
    {
      clock: new RunClock(Date.now),
      terminal: {
        write: (text) => {
          visible.push(text)
        },
        status: () => {},
        clear: () => {},
      },
    },
  )
  t.after(() => output.close())
  await inTurn(output).start(
    {
      phase: "fix",
      rulingFile: "/ruling.md",
      assistant: "claude",
      model: pinned("claude"),
      ...testContext(f.root),
      arguments: ["/AUDIT.md"],
      sessionId: null,
    },
    "prompt",
  )
  await inTurn(output).observe({ type: "context", tokens: 12000, window: null })
  await inTurn(output).observe({ type: "text", text: "Assistant reply" })
  assert.match(visible.join("\n"), /context\s+12\.0k\s+12k/)
  assert.doesNotMatch(visible.join("\n"), /%/)
})

test("shell display decoding retains unrecognised commands without evaluating them", () => {
  assert.equal(
    commandText("/bin/zsh -lc 'printf \"hello world\"; $(danger)'"),
    'printf "hello world"; $(danger)',
  )
  for (const value of [
    "/bin/zsh -lc 'unclosed",
    "env KEY=value /bin/zsh -lc 'printf test'",
    "zsh -lc 'printf test' extra",
    "bash -c 'printf test'",
  ])
    assert.equal(commandText(value), value)
})

test("RoundOutput emits slot-kept right after round-started for single, auditor-lane and shared-chain kept audits", async (t) => {
  const f = await fixture(t)
  const silentTerminal = { write() {}, status() {}, clear() {} }

  const openAndCollect = (
    run: Awaited<ReturnType<typeof roundRun>>,
    laneId?: string | null,
  ) => {
    const events: ViewerEvent[] = []
    const viewer = new ViewerRunEmitter("run-kept", Date.now, {
      emit: (event) => events.push(viewerEventSchema.parse(event)),
    })
    const output = new RoundOutput(run, {
      clock: new RunClock(Date.now),
      terminal: silentTerminal,
      viewer,
      ...(laneId === undefined ? {} : { laneId }),
    })
    output.close()
    return events
  }

  // 1. Fresh round with no keptAudits emits zero slot-kept events.
  const freshRun = await roundRun(
    { ...testSetup(f.root), plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  const freshEvents = openAndCollect(freshRun)
  assert.equal(
    freshEvents.filter((event) => event.type === "slot-kept").length,
    0,
  )

  // 2. Single-auditor kept audit on default lane and inside a seed-try chain lane.
  const singleKept = {
    assistant: "codex" as const,
    model: "gpt-6.2-astra",
    effort: "xhigh",
    tag: "otx",
    reportPath: "/evidence/example-01-2-audit.otx.md",
    outcome: "2 findings: B1 C1",
  }
  const singleRun = {
    ...freshRun,
    paths: { ...freshRun.paths, claim: null, mode: "a" as const },
    keptAudits: [singleKept],
  }
  const defaultEvents = openAndCollect(singleRun)
  const roundIndex = defaultEvents.findIndex(
    (event) => event.type === "round-started",
  )
  assert.ok(roundIndex >= 0)
  const defaultKept = defaultEvents[roundIndex + 1]
  assert.ok(defaultKept && defaultKept.type === "slot-kept")
  assert.deepEqual(
    {
      laneId: defaultKept.laneId,
      slotKey: defaultKept.slotKey,
      phase: defaultKept.phase,
      auditor: defaultKept.auditor,
      phaseGroupKey: defaultKept.phaseGroupKey,
      assistant: defaultKept.assistant,
      selection: defaultKept.selection,
      reportPath: defaultKept.reportPath,
      outcome: defaultKept.outcome,
    },
    {
      laneId: DEFAULT_LANE_ID,
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      phaseGroupKey: "audit",
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      reportPath: "/evidence/example-01-2-audit.otx.md",
      outcome: "2 findings: B1 C1",
    },
  )

  const chainSingleEvents = openAndCollect(singleRun, "chain-1")
  const chainSingleKept = chainSingleEvents.find(
    (event) => event.type === "slot-kept",
  )
  assert.ok(chainSingleKept && chainSingleKept.type === "slot-kept")
  assert.equal(chainSingleKept.laneId, "chain-1")
  assert.equal(chainSingleKept.slotKey, "audit")
  assert.equal(chainSingleKept.auditor, null)
  assert.equal(chainSingleKept.phaseGroupKey, "audit")
  assert.equal(chainSingleKept.outcome, "2 findings: B1 C1")

  // 3. Multi-auditor kept audits on auditor lanes (laneId omitted -> null) vs shared chain lane.
  const parallelRun = {
    ...singleRun,
    auditorLanes: [
      {
        auditorIndex: 1,
        assistant: "claude" as const,
        model: "claude-opus-5",
        effort: "xhigh",
      },
      {
        auditorIndex: 2,
        assistant: "codex" as const,
        model: "gpt-6.2-astra",
        effort: "xhigh",
      },
    ],
    keptAudits: [
      {
        auditorIndex: 1,
        assistant: "claude" as const,
        model: "claude-opus-5",
        effort: "xhigh",
        tag: "abx",
        reportPath: "/evidence/example-01-2-audit-1.abx.md",
        outcome: "1 finding: A1",
      },
      {
        auditorIndex: 2,
        assistant: "codex" as const,
        model: "gpt-6.2-astra",
        effort: "xhigh",
        tag: "otx",
        reportPath: "/evidence/example-01-2-audit-2.otx.md",
        outcome: "0 findings",
      },
    ],
  }
  const auditorEvents = openAndCollect(parallelRun)
  const auditorRoundIndex = auditorEvents.findIndex(
    (event) => event.type === "round-started",
  )
  assert.deepEqual(
    auditorEvents
      .slice(auditorRoundIndex + 1, auditorRoundIndex + 3)
      .map((event) =>
        event.type === "slot-kept"
          ? [
              event.laneId,
              event.slotKey,
              event.auditor,
              event.phaseGroupKey,
              event.selection.tag,
              event.reportPath,
              event.outcome,
            ]
          : null,
      ),
    [
      [
        "auditor-1",
        "audit 1",
        1,
        "audit 1",
        "abx",
        "/evidence/example-01-2-audit-1.abx.md",
        "1 finding: A1",
      ],
      [
        "auditor-2",
        "audit 2",
        2,
        "audit 2",
        "otx",
        "/evidence/example-01-2-audit-2.otx.md",
        "0 findings",
      ],
    ],
  )

  const chainParallelEvents = openAndCollect(parallelRun, "chain-2")
  const chainRoundIndex = chainParallelEvents.findIndex(
    (event) => event.type === "round-started",
  )
  const chainRound = chainParallelEvents[chainRoundIndex]
  assert.ok(chainRound && chainRound.type === "round-started")
  assert.deepEqual(
    chainParallelEvents
      .slice(0, chainRoundIndex)
      .map((event) =>
        event.type === "lane-updated"
          ? [event.laneId, event.roundId, event.kind, event.index, event.status]
          : null,
      ),
    [
      ["auditor-1", chainRound.roundId, "auditor", 1, "in-progress"],
      ["auditor-2", chainRound.roundId, "auditor", 2, "in-progress"],
    ],
  )
  assert.deepEqual(
    chainParallelEvents
      .slice(chainRoundIndex + 1, chainRoundIndex + 3)
      .map((event) =>
        event.type === "slot-kept"
          ? [
              event.laneId,
              event.slotKey,
              event.auditor,
              event.phaseGroupKey,
              event.selection.tag,
              event.reportPath,
              event.outcome,
            ]
          : null,
      ),
    [
      [
        "chain-2",
        "audit 1",
        1,
        "audit",
        "abx",
        "/evidence/example-01-2-audit-1.abx.md",
        "1 finding: A1",
      ],
      [
        "chain-2",
        "audit 2",
        2,
        "audit",
        "otx",
        "/evidence/example-01-2-audit-2.otx.md",
        "0 findings",
      ],
    ],
  )
})

test("RoundOutput emits auditor on slot-started, outcome on slot-finished, slot-outcome and chain auditor lane updates", async (t) => {
  const f = await fixture(t)
  const setup = testSetup(f.root)
  const baseRun = await roundRun(
    { ...setup, plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  const events: ViewerEvent[] = []
  const viewer = new ViewerRunEmitter("run-outcomes", Date.now, {
    emit: (event) => events.push(viewerEventSchema.parse(event)),
  })
  const output = new RoundOutput(
    {
      ...baseRun,
      auditorLanes: [
        {
          auditorIndex: 1,
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
        },
        {
          auditorIndex: 2,
          assistant: "codex",
          model: "gpt-6.2-astra",
          effort: "xhigh",
        },
      ],
    },
    {
      clock: new RunClock(Date.now),
      terminal: { write() {}, status() {}, clear() {} },
      viewer,
      laneId: "chain-1",
      roundId: "chain-1-round-1",
    },
  )

  const auditSlot = await output.phase.start(
    {
      ...setup,
      phase: "audit",
      reportIndex: 1,
      assistant: "claude",
      model: pinned("claude"),
      reportScope: {
        target: "example 1",
        planPhase: null,
        heads: [{ repository: "repo-edu", head: "abcdef" }],
      },
      arguments: ["/evidence/audit-1.md", "example.md", "1"],
      sessionId: null,
    },
    "audit prompt",
  )
  await auditSlot.finish(
    { status: "finished", sessionId: "s-audit" },
    "2 findings: A1 B1",
  )
  output.setAuditorLaneStatus(1, "finished")

  const fixSlot = await output.phase.start(
    {
      ...setup,
      phase: "fix",
      assistant: "codex",
      model: pinned("codex"),
      arguments: ["/evidence/audit-1.md"],
      rulingFile: "/evidence/ruling.md",
      sessionId: null,
    },
    "fix prompt",
  )
  await fixSlot.finish({
    status: "finished",
    sessionId: "s-fix",
    settling: null,
  })
  output.setSlotOutcome("fix", "2 kept")
  output.finish({
    status: "finished",
    report: "/evidence/audit-1.md",
    decision: null,
    watch: null,
    deferralChain: "none",
    commits: [],
    account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
  })
  output.close()

  const auditStart = events.find(
    (event) => event.type === "slot-started" && event.slotKey === "audit 1",
  )
  assert.ok(auditStart && auditStart.type === "slot-started")
  assert.equal(auditStart.laneId, "chain-1")
  assert.equal(auditStart.auditor, 1)

  const auditEnd = events.find(
    (event) => event.type === "slot-finished" && event.slotKey === "audit 1",
  )
  assert.ok(auditEnd && auditEnd.type === "slot-finished")
  assert.equal(auditEnd.outcome, "2 findings: A1 B1")

  const fixStart = events.find(
    (event) => event.type === "slot-started" && event.slotKey === "fix",
  )
  assert.ok(fixStart && fixStart.type === "slot-started")
  assert.equal(fixStart.laneId, "chain-1")
  assert.equal(fixStart.auditor, null)

  const fixEnd = events.find(
    (event) => event.type === "slot-finished" && event.slotKey === "fix",
  )
  assert.ok(fixEnd && fixEnd.type === "slot-finished")
  assert.equal(fixEnd.outcome, null)

  const fixOutcome = events.find((event) => event.type === "slot-outcome")
  assert.ok(fixOutcome && fixOutcome.type === "slot-outcome")
  assert.deepEqual(
    {
      laneId: fixOutcome.laneId,
      roundId: fixOutcome.roundId,
      slotKey: fixOutcome.slotKey,
      outcome: fixOutcome.outcome,
    },
    {
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "fix",
      outcome: "2 kept",
    },
  )

  const laneUpdates = events
    .filter((event) => event.type === "lane-updated")
    .map((event) => [event.laneId, event.roundId, event.status])
  assert.deepEqual(laneUpdates, [
    ["auditor-1", "chain-1-round-1", "in-progress"],
    ["auditor-2", "chain-1-round-1", "in-progress"],
    ["auditor-1", "chain-1-round-1", "finished"],
    ["auditor-2", "chain-1-round-1", "finished"],
  ])
})
