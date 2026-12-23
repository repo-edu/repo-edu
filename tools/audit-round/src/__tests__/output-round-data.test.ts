import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { RoundOutput } from "../output.js"
import { pinnedSelection } from "../output-format.js"
import { roundRun as buildRoundRun } from "../output-runs.js"
import type { ImplementationRoundData } from "../round-data.js"
import { readStoredRound, writeRoundEntries } from "../round-data-files.js"
import { RunClock } from "../run-clock.js"
import { noOverride } from "../selection.js"
import { settingsSchema } from "../settings.js"
import {
  pinned,
  releases,
  roundPhases,
  roundRun,
  testSettings,
} from "./configured-runner.js"
import {
  fixture,
  inTurn,
  reply,
  resolved,
  testContext,
  testSetup,
  waiting,
} from "./helpers.js"

test("round data attributes the auditor to the audit phase's reported model", async (t) => {
  const f = await fixture(t)
  const setup = { ...testSetup(f.root), plan: "example.md", scope: "1" }
  const run = await buildRoundRun(
    setup,
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round run example",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
  })
  t.after(() => output.close())
  const audit = roundPhases("codex", noOverride).audit
  await inTurn(output).start(
    {
      ...setup,
      ...audit,
      phase: "audit",
      reportScope: { target: "example.md 1", planPhase: null, heads: [] },
      arguments: ["example-impl-audit-01..01-01", "example.md"],
      sessionId: null,
    },
    "Run the audit",
  )
  await inTurn(output).observe({
    type: "model",
    selection: { model: "reported-auditor", effort: "xhigh" },
  })
  await inTurn(output).finish({
    status: "finished",
    sessionId: "audit-session",
  })
  output.finish({
    status: "finished",
    report: "REPORT.md",
    cleanAudit: true,
    decision: null,
    watch: null,
    deferralChain: "none",
    commits: [],
    account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
  })

  assert.ok(run.data)
  const stored = await readStoredRound(
    run.data.path,
    run.data.target,
    run.data.round,
  )
  assert.ok(stored)
  const entry = stored.lanes[0]
  // The reported selection names the auditor; the stored selection keeps what it launched on.
  assert.deepEqual(entry.auditor, {
    assistant: "codex",
    model: "reported-auditor",
    effort: "xhigh",
    chosenBy: "settings",
    seat: resolved("codex"),
  })
})

test("stopping between retained writes leaves the settled entry in progress", async (t) => {
  const f = await fixture(t)
  const run = await buildRoundRun(
    {
      ...testSetup(f.root),
      plan: "example.md",
      scope: "1",
      pool: testSettings.implementationAudit.auditors,
    },
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round run example",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
  })
  output.writeSettledRound([], {
    settling: "",
    judgedRepos: ["repo-edu"],
    findings: [],
  })
  output.close()

  assert.ok(run.data)
  const stored = await readStoredRound(
    run.data.path,
    run.data.target,
    run.data.round,
  )
  assert.equal(stored?.status, "in-progress")
  assert.equal(stored?.answer, null)
})

test("widening planning data retains the settling recommendation", async (t) => {
  const f = await fixture(t)
  const run = await buildRoundRun(
    {
      ...testSetup(f.root, "planning"),
      plan: "example-widen.md",
    },
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round run example",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
  })
  const settling = "keep open. Settle once finding 1 has landed."
  output.writeSettledRound([], {
    settling,
    judgedRepos: ["plan"],
    findings: [],
  })
  output.close()

  assert.ok(run.data)
  const stored = await readStoredRound(
    run.data.path,
    run.data.target,
    run.data.round,
  )
  assert.ok(stored && stored.kind === "planning")
  assert.equal(stored.lanes[0].phase, "widening")
  assert.deepEqual(stored.settlingLines, { kind: "lanes", lines: [settling] })
})

test("the final retained write stores the series answer and resolved auditor list", async (t) => {
  const f = await fixture(t)
  const run = await buildRoundRun(
    {
      ...testSetup(f.root),
      plan: "example.md",
      scope: "1",
      pool: testSettings.implementationAudit.auditors,
    },
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round run example",
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
  })
  t.after(() => output.close())
  const account = {
    settling: "",
    judgedRepos: ["repo-edu"] as const,
    findings: [],
  }
  output.writeSettledRound([], account)
  output.finish({
    status: "finished",
    report: "REPORT.md",
    cleanAudit: true,
    decision: {
      answer: [testSettings.implementationAudit.auditors[1]],
      reason: "Cross-check the retained result.",
    },
    watch: null,
    deferralChain: "none",
    commits: [],
    account,
  })

  assert.ok(run.data)
  const stored = await readStoredRound(
    run.data.path,
    run.data.target,
    run.data.round,
  )
  assert.ok(stored && stored.kind === "implementation")
  assert.equal(stored.status, "finished")
  assert.deepEqual(stored.answer?.judge, {
    answer: [{ assistant: "claude", model: "opus", effort: "high" }],
    reason: "Cross-check the retained result.",
  })
  assert.deepEqual(
    stored.answer?.pool,
    testSettings.implementationAudit.auditors,
  )
})

for (const [name, abortReason, status] of [
  ["Ctrl-C cancellation", "Interrupted", "interrupted"],
  ["stdout failure cancellation", "stdout failed", "failed"],
] as const) {
  test(`${name} writes the matching retained status`, async (t) => {
    const f = await fixture(t)
    const run = await buildRoundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1" },
      Date.now(),
      releases,
      testSettings,
      "pnpm audit-round run example",
    )
    const output = new RoundOutput(run, {
      clock: new RunClock(Date.now),
      terminal: { write: () => {}, status: () => {}, clear: () => {} },
    })
    t.after(() => output.close())
    const account = {
      settling: "",
      judgedRepos: ["repo-edu"] as const,
      findings: [],
    }
    const interruption = new AbortController()
    interruption.abort(new Error(abortReason))
    output.finish(
      {
        status: "failed",
        phase: "audit",
        sessionId: "audit-session",
        assistant: "codex",
        model: pinned("codex"),
        ...testContext(f.root),
        reason: "Command was canceled",
        commits: [],
        account,
      },
      interruption.signal,
    )

    assert.ok(run.data)
    const stored = await readStoredRound(
      run.data.path,
      run.data.target,
      run.data.round,
    )
    assert.equal(stored?.status, status)
  })
}

for (const assistant of ["claude", "codex"] as const) {
  test(`${assistant} fix tokens span a ruling resume exactly once in retained round data`, async (t) => {
    const f = await fixture(t)
    t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10000 })
    const settings = {
      ...testSettings,
      coders: [{ ...testSettings.coders[0], assistant }],
    }
    const setup = {
      ...testSetup(f.root),
      plan: "example.md",
      scope: "1",
      fixer: settings.coders[0],
    }
    const run = await buildRoundRun(
      setup,
      Date.now(),
      releases,
      settings,
      "pnpm audit-round run example",
    )
    const log: string[] = []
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
    const turn = {
      ...setup,
      phase: "fix" as const,
      rulingFile: "RULING.md",
      assistant,
      model: pinned(assistant),
      arguments: ["REPORT.md"] as const,
    }
    const tokens = (input: number, cached: number, outputTokens: number) =>
      assistant === "claude"
        ? ({
            type: "tokens",
            update: {
              kind: "models",
              models: [
                {
                  model: resolved("claude").model,
                  input,
                  cached,
                  output: outputTokens,
                },
              ],
            },
          } as const)
        : ({
            type: "tokens",
            update: {
              kind: "selected-model",
              tokens: { input, cached, output: outputTokens },
            },
          } as const)

    await inTurn(output).start({ ...turn, sessionId: null }, "Start the fix")
    await inTurn(output).observe(tokens(100, 50, 10))
    t.mock.timers.tick(1000)
    await inTurn(output).finish({
      status: "needs-ruling",
      sessionId: "fix-session",
    })
    output.beginRuling(waiting, null)
    t.mock.timers.tick(60000)
    output.endRuling(reply("Use the single owner."))
    await inTurn(output).start(
      {
        ...turn,
        sessionId: "fix-session",
        rulingReply: "Use the single owner.",
      },
      "Resume the fix",
    )
    await inTurn(output).observe(tokens(120, 60, 12))
    t.mock.timers.tick(2000)
    await inTurn(output).finish({
      status: "finished",
      sessionId: "fix-session",
    })
    output.finish({
      status: "finished",
      report: "REPORT.md",
      cleanAudit: false,
      decision: null,
      watch: null,
      deferralChain: "none",
      commits: [
        {
          repository: "repo-edu",
          sha: "0123456789abcdef0123456789abcdef01234567",
        },
      ],
      account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
    })

    assert.ok(run.data)
    const stored = await readStoredRound(
      run.data.path,
      run.data.target,
      run.data.round,
    )
    assert.ok(stored)
    const data = stored.lanes[0]
    assert.equal(data.target, "example-impl-audit-01..01")
    assert.equal(data.round, 1)
    assert.equal(data.started, "1970-01-01T00:00:10.000Z")
    assert.equal(data.settings.fix.assistant, assistant)
    assert.deepEqual(data.auditor, {
      assistant: "codex",
      ...resolved("codex"),
      chosenBy: "settings",
      seat: resolved("codex"),
    })
    assert.deepEqual(data.phases, [
      {
        phase: "fix",
        assistant,
        ...resolved(assistant),
        launched: pinnedSelection(pinned(assistant)),
        milliseconds: 3000,
        tokens: [
          {
            model: resolved(assistant).model,
            input: 120,
            cached: 60,
            output: 12,
          },
        ],
        peakContext: null,
        compactions: 0,
      },
    ])
    assert.deepEqual(data.commits, [
      {
        repository: "repo-edu",
        sha: "0123456789abcdef0123456789abcdef01234567",
      },
    ])
    assert.ok(
      log.some(
        (line) => line.includes("tokens  ") && line.includes("input 0.1k"),
      ),
    )
  })
}

for (const assistant of ["claude", "codex"] as const) {
  test(`${assistant} phase retains peak context and warns once after compaction`, async (t) => {
    const f = await fixture(t)
    const visible: string[] = []
    const settings = {
      ...testSettings,
      coders: [{ ...testSettings.coders[0], assistant }],
    }
    const setup = {
      ...testSetup(f.root),
      plan: "example.md",
      scope: "1",
      fixer: settings.coders[0],
    }
    const run = await buildRoundRun(
      setup,
      Date.now(),
      releases,
      settings,
      "pnpm audit-round run example",
    )
    const output = new RoundOutput(run, {
      clock: new RunClock(Date.now),
      terminal: {
        write: (text) => visible.push(text),
        status: () => {},
        clear: () => {},
      },
    })
    t.after(() => output.close())
    await inTurn(output).start(
      {
        ...setup,
        phase: "fix",
        rulingFile: "RULING.md",
        assistant,
        model: pinned(assistant),
        arguments: ["REPORT.md"],
        sessionId: null,
      },
      "Run the fix",
    )
    await inTurn(output).observe({
      type: "context",
      tokens: 240000,
      window: assistant === "codex" ? 258400 : null,
    })
    await inTurn(output).observe({ type: "compaction" })
    await inTurn(output).observe({
      type: "context",
      tokens: 12000,
      window: null,
    })
    await inTurn(output).observe({ type: "compaction" })
    await inTurn(output).finish({ status: "finished", sessionId: "session" })
    output.finish({
      status: "finished",
      report: "REPORT.md",
      cleanAudit: false,
      decision: null,
      watch: null,
      deferralChain: "none",
      commits: [],
      account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
    })

    assert.ok(run.data)
    const phase = (
      await readStoredRound(run.data.path, run.data.target, run.data.round)
    )?.allPhases[0]
    assert.deepEqual(phase?.peakContext, {
      tokens: 240000,
      window: assistant === "codex" ? 258400 : null,
    })
    assert.equal(phase?.compactions, 2)
    assert.equal(
      visible.filter((text) => text.includes("phase compacted")).length,
      1,
    )
    assert.match(
      visible.join("\n"),
      /Use a narrower scope instead of a larger context window\./,
    )
  })
}

test("two vetters' mixed events keep their own slots and records, each vetter's text held whole and named by its tag", async (t) => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10000 })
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
  const log: string[] = []
  const markdown: string[] = []
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
    openFiles: () => ({
      log: (text) => {
        log.push(text)
      },
      markdown: (text) => {
        markdown.push(text)
      },
      close: () => {},
    }),
  })
  t.after(() => output.close())
  const [claude, codex] = await Promise.all(
    phases.vet.map((vet, index) =>
      output.phase.start(
        {
          ...setup,
          ...vet,
          phase: "vet",
          findings: [],
          arguments: ["/report.md", run.documents.vets[index]],
          sessionId: null,
        },
        "prompt",
      ),
    ),
  )
  const tokens = (input: number) =>
    ({
      type: "tokens",
      update: {
        kind: "selected-model",
        tokens: { input, cached: 0, output: 1 },
      },
    }) as const
  // The two vetters' events arrive interleaved, as two sessions stream at once.
  await claude.observe({ type: "session", sessionId: "claude-vet" })
  await codex.observe({ type: "session", sessionId: "codex-vet" })
  await claude.observe({ type: "text", text: "Claude opens." })
  await codex.observe({ type: "text", text: "Codex opens." })
  await codex.observe({
    type: "tool",
    invocation: "rg finding",
    detail: null,
    stage: "started",
  })
  await claude.observe({ type: "text", text: "Claude closes." })
  await claude.observe(tokens(100))
  await codex.observe(tokens(200))
  t.mock.timers.tick(2 * 60000)
  // Only a vetter that ends writes its texts, whole and under its own heading.
  assert.equal(
    markdown.some((text) => text.includes("opens.")),
    false,
  )
  await codex.observe({ type: "text", text: "Codex closes." })
  await codex.finish({ status: "finished", sessionId: "codex-vet" })
  codex.release()
  t.mock.timers.tick(60000)
  await claude.finish({ status: "finished", sessionId: "claude-vet" })
  claude.release()

  const transcript = markdown.join("")
  const codexStart = transcript.indexOf("## vet obh (codex, fresh)")
  const claudeStart = transcript.indexOf("## vet abh (claude, fresh)")
  assert.ok(codexStart >= 0 && claudeStart > codexStart, transcript)
  assert.deepEqual(
    ["Codex opens.", "Codex closes.", "Claude opens.", "Claude closes."].map(
      (text) =>
        transcript.indexOf(text) >
        (text.startsWith("Codex") ? codexStart : claudeStart),
    ),
    [true, true, true, true],
  )
  assert.ok(transcript.indexOf("Codex closes.") < claudeStart)
  const text = log.join("\n")
  assert.match(text, /\[vet abh\] claude session claude-vet/)
  assert.match(text, /\[vet obh\] codex session codex-vet/)
  assert.match(text, /\[vet obh\] .* rg finding/)
  assert.match(text, /\[vet obh\] finished/)
  assert.match(text, /\[vet abh\] finished/)
  output.finish({
    status: "finished",
    report: "REPORT.md",
    cleanAudit: false,
    decision: null,
    watch: null,
    deferralChain: "none",
    commits: [],
    account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
  })
  assert.ok(run.data)
  const stored = await readStoredRound(
    run.data.path,
    run.data.target,
    run.data.round,
  )
  assert.ok(stored)
  const entry = stored.lanes[0]
  // Each vetter keeps its own phase entry: its tag, model, time and tokens.
  assert.deepEqual(
    entry.phases.map((phase) =>
      phase.phase === "vet"
        ? {
            tag: phase.tag,
            assistant: phase.assistant,
            milliseconds: phase.milliseconds,
            input: phase.tokens.map((usage) => usage.input),
          }
        : phase.phase,
    ),
    [
      { tag: "abh", assistant: "claude", milliseconds: 180000, input: [100] },
      { tag: "obh", assistant: "codex", milliseconds: 120000, input: [200] },
    ],
  )
  // The settings name the panel by the releases its aliases resolved to.
  assert.deepEqual(entry.settings.vetters, [
    { assistant: "claude", model: "claude-opus-5", effort: "high" },
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ])
})

test("a clean commit audit records its complete commit scope", async (t) => {
  const f = await fixture(t)
  const commit = "a".repeat(40)
  const startingHead = "b".repeat(40)
  const group = {
    references: [commit] as const,
    repository: "repo-edu" as const,
    startingHead,
    commits: [commit] as const,
    shortReferences: [commit.slice(0, 6)] as const,
  }
  const run = await roundRun(
    {
      ...testSetup(f.root),
      originalGroups: [group],
      groups: [group],
    },
    Date.now(),
    releases,
  )
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write() {}, status() {}, clear() {} },
  })
  t.after(() => output.close())
  output.finish({
    status: "finished",
    report: "REPORT.md",
    cleanAudit: true,
    decision: null,
    watch: null,
    deferralChain: "none",
    commits: [],
    account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
  })

  assert.ok(run.data)
  const stored = await readStoredRound(
    run.data.path,
    run.data.target,
    run.data.round,
  )
  assert.ok(stored && stored.kind === "commit")
  const entry = stored.lanes[0]
  assert.deepEqual(entry.originalGroups, [
    { repository: "repo-edu", commits: [commit], startingHead },
  ])
  // The audited groups keep the references the audit report's target repeats.
  assert.deepEqual(entry.groups, [
    {
      repository: "repo-edu",
      commits: [commit],
      startingHead,
      references: [commit],
    },
  ])
  assert.deepEqual(entry.judgedRepos, ["repo-edu"])
  assert.equal(entry.status, "finished")
})

test("standard roundRun does not continue a multi-lane stopped round", async (t) => {
  const f = await fixture(t)
  const setup = { ...testSetup(f.root), plan: "example.md", scope: "1" }
  const dataPath = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const target = "example-impl-audit-01..01"
  await writeFile(join(f.runtime.roundRoot, `${target}-01-0-claim.md`), "")
  await writeFile(
    join(f.runtime.roundRoot, `${target}-01-2-audit.obh.md`),
    "# Audit\n",
  )
  const lane = (auditorIndex: number): ImplementationRoundData => ({
    target,
    round: 1,
    tag: auditorIndex === 1 ? "obh" : "abh",
    started: "2026-12-13T10:00:00.000Z",
    status: "failed",
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5", effort: "high" },
      ],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: auditorIndex === 1 ? "codex" : "claude",
      model: auditorIndex === 1 ? "gpt-5.6-sol" : "claude-opus-5",
      effort: "high",
      chosenBy: "settings",
    },
    phases: [],
    reports: { audit: true, vets: [], rebut: false, rule: false },
    commits: [],
    findings: [],
    auditorIndex,
    judge: null,
    scope: "1",
    judgedRepos: ["repo-edu"],
  })
  writeRoundEntries(dataPath, [lane(1), lane(2)])

  const next = await buildRoundRun(
    setup,
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round round example 1",
  )
  assert.equal(next.stored, undefined)
  assert.equal(next.nameStart, `${target}-02`)
})

test("single-lane settled resume keeps saved phase assistants when settings change and records the new assistant if a phase runs again", async (t) => {
  const f = await fixture(t)
  const dataPath = join(f.runtime.roundRoot, "example-plan-rounds.json")
  const target = "example-plan-audit"
  const commitSha = "1".repeat(40)
  await writeFile(join(f.runtime.roundRoot, `${target}-01-0-claim.md`), "")
  await writeFile(
    join(f.runtime.roundRoot, `${target}-01-2-audit.obh.md`),
    "# Audit\n",
  )
  writeRoundEntries(dataPath, [
    {
      target,
      round: 1,
      tag: "obh",
      started: "2026-12-13T10:00:00.000Z",
      status: "failed",
      phase: "detailing",
      settling: "",
      settings: {
        vetters: [
          { assistant: "claude", model: "claude-opus-5", effort: "high" },
        ],
        ruler: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
        fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
      },
      auditor: {
        assistant: "codex",
        model: "gpt-5.6-sol",
        effort: "high",
        chosenBy: "settings",
      },
      phases: [
        {
          phase: "audit",
          assistant: "codex",
          model: "gpt-5.6-sol",
          effort: "high",
          milliseconds: 60_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
        {
          phase: "rule",
          assistant: "codex",
          model: "gpt-5.6-sol",
          effort: "high",
          milliseconds: 20_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
        {
          phase: "fix",
          assistant: "codex",
          model: "gpt-5.6-sol",
          effort: "high",
          milliseconds: 45_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
        {
          phase: "watch",
          assistant: "codex",
          model: "gpt-5.6-sol",
          effort: "high",
          milliseconds: 15_000,
          tokens: [],
          peakContext: null,
          compactions: 0,
        },
      ],
      reports: { audit: true, vets: ["abh"], rebut: true, rule: true },
      commits: [{ repository: "plan", sha: commitSha }],
      findings: [
        {
          number: 1,
          title: "Saved finding",
          tier: "C",
          reach: "developer",
          rarity: "ordinary",
          complexity: "none",
          growthPattern: "none",
          location: {
            kind: "planning",
            field: "missing",
            section: "decisions",
          },
          reviews: [{ vet: "abh", verdict: "accept", answer: null }],
          outcome: "kept",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
      judge: null,
    },
  ])

  const changedSettings = structuredClone(testSettings)
  changedSettings.planningAudit.ruler = {
    assistant: "claude",
    model: "opus",
    effort: "high",
  }
  changedSettings.planningAudit.fixer = {
    assistant: "claude",
    model: "opus",
    effort: "high",
  }
  changedSettings.planningAudit.watch = {
    assistant: "gemini",
    model: "gemini-4-neon",
    effort: "high",
  }
  const setup = {
    ...testSetup(f.root, "planning"),
    plan: "example.md",
    fixer: changedSettings.planningAudit.fixer,
  }

  // Case 1: watch does not rerun -> restored rule, fix and watch all keep codex.
  const reusedRun = await buildRoundRun(
    setup,
    Date.now(),
    releases,
    changedSettings,
    "pnpm audit-round round example",
  )
  const reusedOutput = new RoundOutput(reusedRun, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
  })
  assert.ok(reusedRun.stored)
  reusedOutput.finish({
    status: "finished",
    report: reusedRun.documents.report,
    cleanAudit: false,
    decision: null,
    watch: null,
    deferralChain: "none",
    commits: reusedRun.stored.commits,
    account: {
      settling: "",
      judgedRepos: ["plan"],
      findings: reusedRun.stored.findings,
      reports: reusedRun.stored.reports,
    },
  })
  reusedOutput.close()

  const afterReused = await readStoredRound(dataPath, target, 1)
  assert.ok(afterReused)
  assert.deepEqual(
    afterReused.allPhases.map(({ phase, assistant, model }) => ({
      phase,
      assistant,
      model,
    })),
    [
      { phase: "audit", assistant: "codex", model: "gpt-5.6-sol" },
      { phase: "rule", assistant: "codex", model: "gpt-5.6-sol" },
      { phase: "fix", assistant: "codex", model: "gpt-5.6-sol" },
      { phase: "watch", assistant: "codex", model: "gpt-5.6-sol" },
    ],
  )

  // Case 2: reset to failed and rerun watch on gemini -> watch records gemini while rule and fix keep codex.
  writeRoundEntries(dataPath, [
    { ...afterReused.lanes[0], status: "failed" as const },
  ])
  const rerunRun = await buildRoundRun(
    setup,
    Date.now(),
    releases,
    changedSettings,
    "pnpm audit-round round example",
  )
  const rerunOutput = new RoundOutput(rerunRun, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
  })
  t.after(() => rerunOutput.close())
  await inTurn(rerunOutput).start(
    {
      ...setup,
      phase: "watch",
      assistant: "gemini",
      model: pinned("gemini"),
      arguments: [],
      evidence: "{}",
      sessionId: null,
    },
    "Run the watch",
  )
  await inTurn(rerunOutput).finish({
    status: "finished",
    sessionId: "watch-session",
  })
  assert.ok(rerunRun.stored)
  rerunOutput.finish({
    status: "finished",
    report: rerunRun.documents.report,
    cleanAudit: false,
    decision: null,
    watch: "green",
    deferralChain: "none",
    commits: rerunRun.stored.commits,
    account: {
      settling: "",
      judgedRepos: ["plan"],
      findings: rerunRun.stored.findings,
      reports: rerunRun.stored.reports,
    },
  })

  const afterRerun = await readStoredRound(dataPath, target, 1)
  assert.ok(afterRerun)
  assert.deepEqual(
    afterRerun.allPhases.map(({ phase, assistant, model }) => ({
      phase,
      assistant,
      model,
    })),
    [
      { phase: "audit", assistant: "codex", model: "gpt-5.6-sol" },
      { phase: "rule", assistant: "codex", model: "gpt-5.6-sol" },
      { phase: "fix", assistant: "codex", model: "gpt-5.6-sol" },
      { phase: "watch", assistant: "gemini", model: "gemini-4-neon" },
    ],
  )
})

test("RoundOutput.recordRequestedStop writes the mark on the answer-owning entry for single- and multi-lane implementation rounds", async (t) => {
  const f = await fixture(t)
  const pool = testSettings.implementationAudit.auditors
  const account = {
    settling: "",
    judgedRepos: ["repo-edu"] as const,
    findings: [],
  }

  // Case 1: single-lane finished answered implementation round.
  const singleRun = await buildRoundRun(
    {
      ...testSetup(f.root),
      plan: "example.md",
      scope: "1",
      pool,
    },
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round round example",
  )
  const singleOutput = new RoundOutput(singleRun, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
  })
  t.after(() => singleOutput.close())
  singleOutput.writeSettledRound([], account)
  // Cannot mark an in-progress round before finish writes its series answer.
  assert.throws(
    () => singleOutput.recordRequestedStop("in-range"),
    /finished answered implementation round/,
  )
  singleOutput.finish({
    status: "finished",
    report: "REPORT.md",
    cleanAudit: true,
    decision: {
      answer: [pool[0]],
      reason: "Rule 3: auditor still needs a current read.",
    },
    watch: null,
    deferralChain: "none",
    commits: [],
    account,
  })
  singleOutput.recordRequestedStop("in-range")
  assert.ok(singleRun.data)
  const storedSingle = await readStoredRound(
    singleRun.data.path,
    singleRun.data.target,
    singleRun.data.round,
  )
  assert.ok(storedSingle && storedSingle.kind === "implementation")
  assert.equal(storedSingle.requestedStop, "in-range")
  assert.equal(storedSingle.lanes[0].requestedStop, "in-range")

  // Case 2: multi-lane finished merged implementation round puts requestedStop only on the merge entry.
  const finding = {
    number: 1,
    title: "Shared fault",
    tier: "B" as const,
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
  const multiPath = join(f.runtime.roundRoot, "example-impl-rounds.json")
  const multiOutput = new RoundOutput(
    {
      ...singleRun,
      data: undefined,
      multiFileData: {
        path: multiPath,
        target: "example-impl-audit-02..02",
        round: 1,
        started: new Date().toISOString(),
        scope: "2",
        pool,
        reports: [
          {
            auditorIndex: 1,
            tag: "obx",
            settings: singleRun.data.settings,
            auditor: singleRun.data.auditor,
          },
          {
            auditorIndex: 2,
            tag: "abh",
            settings: singleRun.data.settings,
            auditor: {
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
              chosenBy: "settings",
            },
          },
        ],
        merge: {
          tag: "abh",
          settings: {
            merger: {
              assistant: "claude",
              model: "claude-opus-5",
              effort: "high",
            },
            fix: singleRun.data.settings.fix,
          },
          merger: {
            assistant: "claude",
            model: "claude-opus-5",
            effort: "high",
          },
        },
      },
      paths: {
        claim: null,
        log: join(f.runtime.roundRoot, "multi.log"),
        markdown: join(f.runtime.roundRoot, "multi.md"),
        mode: "w",
      },
    },
    {
      clock: new RunClock(Date.now),
      terminal: { write: () => {}, status: () => {}, clear: () => {} },
    },
  )
  t.after(() => multiOutput.close())
  const laneAccount = {
    settling: "",
    judgedRepos: ["repo-edu"] as const,
    findings: [finding],
  }
  multiOutput.finish({
    status: "finished",
    report: "MERGE.md",
    cleanAudit: false,
    decision: {
      answer: "stop",
      reason: "Rule 2: every listed auditor has a current read.",
    },
    watch: null,
    deferralChain: "none",
    commits: [],
    account: laneAccount,
    multiFile: {
      reports: [
        {
          auditorIndex: 1,
          tag: "obx",
          ownsFix: false,
          commits: [],
          account: laneAccount,
        },
        {
          auditorIndex: 2,
          tag: "abh",
          ownsFix: false,
          commits: [],
          account: laneAccount,
        },
      ],
      merge: {
        tag: "abh",
        written: true,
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
        judgedRepos: ["repo-edu"],
        commits: [],
      },
    },
  })
  multiOutput.recordRequestedStop("after-range")
  const storedMulti = await readStoredRound(
    multiPath,
    "example-impl-audit-02..02",
    1,
  )
  assert.ok(storedMulti && storedMulti.kind === "implementation")
  assert.equal(storedMulti.requestedStop, "after-range")
  assert.equal(storedMulti.lanes[0].requestedStop, undefined)
  assert.equal(storedMulti.lanes[1].requestedStop, undefined)
  assert.ok(storedMulti.merge.kind === "finished")
  assert.equal(storedMulti.merge.entry.requestedStop, "after-range")

  // Case 3: a planning round refuses recordRequestedStop.
  const planRun = await buildRoundRun(
    {
      ...testSetup(f.root, "planning"),
      plan: "example.md",
      pool: testSettings.planningAudit.auditors,
    },
    Date.now(),
    releases,
    testSettings,
    "pnpm audit-round round example",
  )
  const planOutput = new RoundOutput(planRun, {
    clock: new RunClock(Date.now),
    terminal: { write: () => {}, status: () => {}, clear: () => {} },
  })
  t.after(() => planOutput.close())
  planOutput.finish({
    status: "finished",
    report: "REPORT.md",
    cleanAudit: true,
    decision: {
      answer: "ready",
      reason: "Rule 2: detailing ready.",
    },
    watch: null,
    deferralChain: "none",
    commits: [],
    account: { settling: "", judgedRepos: ["plan"], findings: [] },
  })
  assert.throws(
    () => planOutput.recordRequestedStop("in-range"),
    /finished answered implementation round/,
  )
})
