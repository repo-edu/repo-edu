import assert from "node:assert/strict"
import { test } from "node:test"
import { RoundOutput } from "../output.js"
import { RunClock } from "../run-clock.js"
import {
  type Assistant,
  type AuditorOverride,
  pinned,
  releases,
  roundPhases,
  roundRun,
  testFixer,
} from "./configured-runner.js"
import { fixture, inTurn, testContext, testSetup } from "./helpers.js"

test("commit stamps retain each phase's reported selection across later phases", async (t) => {
  const f = await fixture(t)
  const setup = {
    ...testContext(f.root),
    ...testFixer,
    plan: "example.md",
    scope: "1",
    auditor: "claude" as const,
    auditorSelectionSource: "--auditor" as const,
    override: {
      option: "--auditor",
      strength: "top",
      effort: "xhigh",
    } as const,
  }
  const phases = roundPhases(setup.auditor, setup.override)
  const run = await roundRun(setup, 0, releases)
  const output = new RoundOutput(run, {
    clock: new RunClock(Date.now),
    terminal: { write() {}, status() {}, clear() {} },
  })
  t.after(() => output.close())
  assert.equal(output.commitStamps(), undefined)
  for (const [phase, selection] of [
    ["audit", { model: "claude-fable-5-1", effort: "high" }],
    ["vet", { model: "gpt-6-astra", effort: "medium" }],
    ["rebut", { model: "claude-fable-5-1", effort: "xhigh" }],
    ["fix", { model: "gpt-6-astra", effort: "medium" }],
    ["watch", { model: "gpt-5.6-sol", effort: "low" }],
  ] as const) {
    const phaseRun = phase === "vet" ? phases.vet[0] : phases[phase]
    assert.ok(phaseRun)
    await inTurn(output).start(
      {
        ...setup,
        ...phaseRun,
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
              : phase === "watch"
                ? { phase, evidence: "Episode facts", arguments: [] as const }
                : {
                    phase,
                    findings: [],
                    arguments: ["/report.md", run.documents.vets[0]] as const,
                  }),

        sessionId: null,
      },
      "prompt",
    )
    await inTurn(output).observe({ type: "model", selection })
  }
  assert.deepEqual(output.commitStamps(), {
    phases:
      "audit: claude-fable-5-1 high\nvet, fix: gpt-6-astra medium\nrebut: claude-fable-5-1 xhigh",
    auditor: "ath",
    series: null,
  })
})

test("reported model feedback prints a change notice after the phase line", async (t) => {
  const f = await fixture(t)
  const visible: string[] = []
  const run = await roundRun(
    { ...testSetup(f.root), plan: "example.md", scope: "1" },
    0,
    releases,
  )
  const output = new RoundOutput(
    {
      ...run,
      previousModels: [
        {
          assistant: "codex",
          launched: { model: "gpt-5.6-sol", effort: "high" },
          reported: { model: "earlier-model", effort: "high" },
        },
      ],
    },
    {
      clock: new RunClock(Date.now),
      terminal: {
        write: (text) => visible.push(text),
        status() {},
        clear() {},
      },
      openFiles: () => ({ log() {}, markdown() {}, close() {} }),
    },
  )
  t.after(() => output.close())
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
    "prompt",
  )
  await inTurn(output).observe({
    type: "model",
    selection: { model: "reported-model", effort: "xhigh" },
  })
  assert.deepEqual(visible.slice(-2), [
    "[audit] codex reported-model extra high",
    "Warning: Model change: audit reported reported-model xhigh; the newest earlier codex run launched on gpt-5.6-sol high reported earlier-model high.",
  ])
})

test("the settings header lists phases in round order in aligned columns", async (t) => {
  const markdown: string[] = []
  const header = async (auditor: Assistant) => {
    const f = await fixture(t)
    const visible: string[] = []
    const output = new RoundOutput(
      await roundRun(
        {
          ...testContext(f.root),
          ...testFixer,
          plan: "example.md",
          scope: "1",
          auditor,
          auditorSelectionSource: "settings",
        },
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
        openFiles: () => ({
          log: () => {},
          markdown: (text) => markdown.push(text),
          close: () => {},
        }),
      },
    )
    t.after(() => output.close())
    output.models({
      claude: new Map([["opus", "claude-opus-5[1m]"]]),
      codex: new Map(),
      gemini: new Map(),
    })
    return visible.at(-1)
  }
  // Model, effort and source each start in their own column.
  const codexHeader = [
    "audit    codex   gpt-5.6-sol       high  audit-round defaults",
    "vet abh  claude  claude-opus-5[1m] high  audit-round implementation vetters",
    "rebut    codex   gpt-5.6-sol       high  audit-round defaults",
    "rule     claude  claude-opus-5[1m] high  audit-round implementation ruler",
    "fix      codex   gpt-5.6-sol       high  audit-round coders",
    "watch    codex   gpt-5.6-sol       high  audit-round implementation watch",
  ]
  assert.equal(
    await header("claude"),
    [
      "audit    claude  claude-opus-5[1m] high  audit-round defaults",
      "vet abh  claude  claude-opus-5[1m] high  audit-round implementation vetters",
      "rebut    claude  claude-opus-5[1m] high  audit-round defaults",
      "rule     claude  claude-opus-5[1m] high  audit-round implementation ruler",
      "fix      codex   gpt-5.6-sol       high  audit-round coders",
      "watch    codex   gpt-5.6-sol       high  audit-round implementation watch",
    ].join("\n"),
  )
  assert.equal(await header("codex"), codexHeader.join("\n"))
  assert.equal(
    markdown.at(-1),
    `\`\`\`text\n${codexHeader.join("\n")}\n\`\`\`\n`,
  )
})

test("the settings header names what set each phase's model and effort", async (t) => {
  const header = async (
    override: AuditorOverride,
    auditor: Assistant = "codex",
  ) => {
    const f = await fixture(t)
    const visible: string[] = []
    const output = new RoundOutput(
      await roundRun(
        {
          ...testContext(f.root),
          ...testFixer,
          plan: "example.md",
          scope: "1",
          auditor,
          auditorSelectionSource:
            typeof override === "object" && "option" in override
              ? override.option
              : "settings",
          override,
        },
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
        openFiles: () => ({
          log: () => {},
          markdown: () => {},
          close: () => {},
        }),
      },
    )
    t.after(() => output.close())
    output.models({
      claude: new Map([["opus", "claude-opus-5-5"]]),
      codex: new Map(),
      gemini: new Map(),
    })
    return (visible.at(-1) as string).split("\n")
  }
  const auditorRow = (row: string) => /^(audit|rebut) /.test(row)
  // Both flags name the whole selection, and the fix keeps the defaults.
  assert.deepEqual(
    await header({ option: "--auditor", strength: "top", effort: "xhigh" }),
    [
      "audit    codex   gpt-6-astra     extra high  --auditor",
      "vet abh  claude  claude-opus-5-5 high        audit-round implementation vetters",
      "rebut    codex   gpt-6-astra     extra high  --auditor",
      "rule     claude  claude-opus-5-5 high        audit-round implementation ruler",
      "fix      codex   gpt-5.6-sol     high        audit-round coders",
      "watch    codex   gpt-5.6-sol     high        audit-round implementation watch",
    ],
  )
  // One flag names one field, so the row reports both sources, model first.
  assert.deepEqual(
    (
      await header({ option: "--auditor", strength: "top", effort: null })
    ).filter(auditorRow),
    [
      "audit    codex   gpt-6-astra     high  --auditor/audit-round defaults",
      "rebut    codex   gpt-6-astra     high  --auditor/audit-round defaults",
    ],
  )
  assert.deepEqual(
    (
      await header({ option: "--auditor", strength: null, effort: "medium" })
    ).filter(auditorRow),
    [
      "audit    codex   gpt-5.6-sol     medium  audit-round defaults/--auditor",
      "rebut    codex   gpt-5.6-sol     medium  audit-round defaults/--auditor",
    ],
  )
  // A listed auditor names both fields from the auditor list.
  assert.deepEqual(
    (
      await header({ listed: { model: "gpt-6-astra", effort: "xhigh" } })
    ).filter(auditorRow),
    [
      "audit    codex   gpt-6-astra     extra high  audit-round auditors",
      "rebut    codex   gpt-6-astra     extra high  audit-round auditors",
    ],
  )
  // A --first tag names its own option.
  assert.deepEqual(
    (
      await header({ option: "--first", strength: "top", effort: "xhigh" })
    ).filter(auditorRow),
    [
      "audit    codex   gpt-6-astra     extra high  --first",
      "rebut    codex   gpt-6-astra     extra high  --first",
    ],
  )
  // A family alias reads as the release the assistant resolved it to.
  assert.deepEqual(
    (
      await header(
        { option: "--auditor", strength: "base", effort: "xhigh" },
        "claude",
      )
    ).slice(0, 3),
    [
      "audit    claude  claude-opus-5-5 extra high  --auditor",
      "vet abh  claude  claude-opus-5-5 high        audit-round implementation vetters",
      "rebut    claude  claude-opus-5-5 extra high  --auditor",
    ],
  )
})
