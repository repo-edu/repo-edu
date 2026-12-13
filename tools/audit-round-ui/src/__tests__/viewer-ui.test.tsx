import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  SlotClock,
  ViewerEvent,
  ViewerRunEntry,
} from "@repo-edu/audit-round/viewer-protocol"
import { Window } from "happy-dom"
import React from "react"
import {
  SSE_EVENT_REPLAY_COMPLETE,
  SSE_EVENT_RUN_END,
  SSE_EVENT_RUNS,
  SSE_EVENT_VIEWER_EVENT,
} from "../api-protocol.js"

type MockEventListener = (event: MessageEvent<string> | Event) => void

class MockEventSource {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  static instances: MockEventSource[] = []

  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSED = 2
  readonly url: string
  readyState = MockEventSource.CONNECTING
  closed = false
  private readonly listeners = new Map<string, Set<MockEventListener>>()

  constructor(url: string | URL) {
    this.url = String(url)
    MockEventSource.instances.push(this)
  }

  addEventListener(type: string, listener: MockEventListener): void {
    let set = this.listeners.get(type)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: MockEventListener): void {
    this.listeners.get(type)?.delete(listener)
  }

  close(): void {
    this.closed = true
    this.readyState = MockEventSource.CLOSED
  }

  emitOpen(): void {
    this.readyState = MockEventSource.OPEN
    for (const listener of [...(this.listeners.get("open") ?? [])]) {
      listener(new Event("open"))
    }
  }

  emitMessage(type: string, payload: unknown, lastEventId = ""): void {
    const event = {
      type,
      data: JSON.stringify(payload),
      lastEventId,
    } as MessageEvent<string>
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event)
    }
  }

  emitClosedError(): void {
    this.readyState = MockEventSource.CLOSED
    for (const listener of [...(this.listeners.get("error") ?? [])]) {
      listener(new Event("error"))
    }
  }
}

function clock(slotMs: number, spanLabel = "round"): SlotClock {
  return { slotMs, spanLabel, spanMs: slotMs, runMs: slotMs }
}

async function mountViewer(
  t: { after: (fn: () => Promise<void> | void) => void },
  initialPath = "/",
  options: {
    readonly writeText?: (text: string) => Promise<void>
  } = {},
) {
  MockEventSource.instances = []
  const copied: string[] = []
  const window = new Window({ url: `http://127.0.0.1:4317${initialPath}` })

  // ResizeObserver stub for react-resizable-panels under happy-dom.
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText:
        options.writeText ??
        (async (text: string) => {
          copied.push(text)
        }),
    },
  })

  const globals: Record<string, unknown> = {
    window,
    document: window.document,
    navigator: window.navigator,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    HTMLAnchorElement: window.HTMLAnchorElement,
    HTMLButtonElement: window.HTMLButtonElement,
    DocumentFragment: window.DocumentFragment,
    DOMRect: window.DOMRect,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: MockResizeObserver,
    CustomEvent: window.CustomEvent,
    Event: window.Event,
    KeyboardEvent: window.KeyboardEvent,
    MouseEvent: window.MouseEvent,
    PointerEvent: window.PointerEvent,
    SVGElement: window.SVGElement,
    NodeFilter: window.NodeFilter,
    EventSource: MockEventSource,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      setTimeout(() => callback(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    value: MockResizeObserver,
  })
  Object.defineProperty(window, "EventSource", {
    configurable: true,
    value: MockEventSource,
  })

  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  }

  const { createRoot } = await import("react-dom/client")
  const { App } = await import("../client/App.js")

  const container = window.document.createElement("div")
  window.document.body.appendChild(container)
  const root = createRoot(container as unknown as HTMLElement)

  t.after(async () => {
    await React.act(async () => {
      root.unmount()
    })
    await window.happyDOM.close()
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key]
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  await React.act(async () => {
    root.render(<App />)
  })

  return {
    window,
    container,
    copied,
    latestSource(urlPrefix: string): MockEventSource {
      const matches = MockEventSource.instances.filter((instance) =>
        instance.url.startsWith(urlPrefix),
      )
      const latest = matches.at(-1)
      assert.ok(latest, `Expected EventSource for ${urlPrefix}`)
      return latest
    },
  }
}

test("renders run switcher, two-level parallel seed-try panes, GFM Markdown, round/phase history, live tool toggle, maximise and converging try-report", async (t) => {
  const { window, container, latestSource } = await mountViewer(t, "/")
  const t0 = 1_700_000_000_000

  const seedRun: ViewerRunEntry = {
    runId: "seed-1",
    command: "pnpm audit-round file-audit build fix-lock",
    commandKind: "file-audit-build",
    target: "fix-lock",
    title: "Seed try of fix-lock",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const olderRun: ViewerRunEntry = {
    runId: "older-2",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "finished",
    startedAt: t0 - 120_000,
    endedAt: t0 - 60_000,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [seedRun, olderRun] })
  })

  // Switcher renders active runs inline and collapses finished runs behind History (1).
  assert.match(container.textContent ?? "", /Connected/)
  assert.match(container.textContent ?? "", /Active/)
  assert.match(container.textContent ?? "", /History \(1\)/)
  assert.ok(container.querySelector('[data-run-id="seed-1"]'))
  assert.equal(container.querySelector('[data-run-id="older-2"]'), null)

  const runStream = latestSource("/api/runs/seed-1/events")
  const seedEvents: ViewerEvent[] = [
    {
      runId: "seed-1",
      timestamp: t0,
      type: "run-started",
      command: seedRun.command,
      commandKind: seedRun.commandKind,
      target: seedRun.target,
      title: seedRun.title,
    },
    {
      runId: "seed-1",
      timestamp: t0 + 100,
      type: "lane-updated",
      laneId: "chain-1",
      kind: "chain",
      index: 1,
      label: "Coder 1: claude claude-opus-4-6 high",
      assistant: "claude",
      model: "claude-opus-4-6",
      effort: "high",
      worktreePath: "/tmp/repo-edu-try-fix-lock-1",
      status: "in-progress",
    },
    {
      runId: "seed-1",
      timestamp: t0 + 100,
      type: "lane-updated",
      laneId: "chain-2",
      kind: "chain",
      index: 2,
      label: "Coder 2: codex gpt-5.4 high",
      assistant: "codex",
      model: "gpt-5.4",
      effort: "high",
      worktreePath: "/tmp/repo-edu-try-fix-lock-2",
      status: "in-progress",
    },
    {
      runId: "seed-1",
      timestamp: t0 + 500,
      type: "round-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      name: "Seed build",
      title: "Seed build 1",
      label: "build 1",
      target: "try-fix-lock-1",
      spanLabel: "build 1",
      openingNote: null,
      logPath: "/tmp/build-1.log",
      markdownPath: "/tmp/build-1.md",
      phases: [],
    },
    {
      runId: "seed-1",
      timestamp: t0 + 600,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      phase: "implement",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "build 1"),
    },
    {
      runId: "seed-1",
      timestamp: t0 + 1_200,
      type: "text",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      text: "Earlier build prose on coder 1.",
      clock: clock(600, "build 1"),
    },
    {
      runId: "seed-1",
      timestamp: t0 + 1_500,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(900, "build 1"),
    },
    // Chain 1 round 1 opens two live parallel vetters.
    {
      runId: "seed-1",
      timestamp: t0 + 2_000,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      name: "Round",
      title: "Chain 1 round 1",
      label: "R1",
      target: "try-fix-lock-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/chain-1-r1.log",
      markdownPath: "/tmp/chain-1-r1.md",
      phases: [],
    },
    {
      runId: "seed-1",
      timestamp: t0 + 2_100,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet abx",
      phase: "vet",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abx" },
      mode: "fresh",
      reportPath: "/tmp/vet-abx.md",
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-1",
      timestamp: t0 + 2_100,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet gbx",
      phase: "vet",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/tmp/vet-gbx.md",
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-1",
      timestamp: t0 + 2_500,
      type: "tool",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet abx",
      invocation: "git diff HEAD~1 -- src/lock.ts",
      stepMs: 400,
      context: { tokens: 24_000, window: 200_000 },
      contextDelta: 2_400,
      clock: clock(400, "chain 1"),
    },
    {
      runId: "seed-1",
      timestamp: t0 + 3_000,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet abx",
      text: "| Finding | Verdict |\n| --- | --- |\n| 1 | accept |",
      clock: clock(900, "chain 1"),
    },
    {
      runId: "seed-1",
      timestamp: t0 + 3_100,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet gbx",
      text: "Vetter gbx streaming concurrently.",
      clock: clock(1_000, "chain 1"),
    },
    // Coder 2 lane runs implement 2 concurrently.
    {
      runId: "seed-1",
      timestamp: t0 + 2_200,
      type: "round-started",
      laneId: "chain-2",
      roundId: "build-2-3",
      name: "Seed build",
      title: "Seed build 2",
      label: "build 2",
      target: "try-fix-lock-2",
      spanLabel: "build 2",
      openingNote: null,
      logPath: "/tmp/build-2.log",
      markdownPath: "/tmp/build-2.md",
      phases: [],
    },
    {
      runId: "seed-1",
      timestamp: t0 + 2_300,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      phase: "implement",
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "high", tag: "obh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "build 2"),
    },
    {
      runId: "seed-1",
      timestamp: t0 + 2_800,
      type: "text",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      text: "Coder 2 working in its own column.",
      clock: clock(500, "build 2"),
    },
  ]

  await React.act(async () => {
    for (const [index, event] of seedEvents.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: seedRun })
  })

  // Both coder lane columns and both parallel vetters inside chain-1 render simultaneously.
  const lane1 = container.querySelector('[data-lane-id="chain-1"]')
  const lane2 = container.querySelector('[data-lane-id="chain-2"]')
  assert.ok(lane1 && lane2)
  assert.match(lane1.textContent ?? "", /repo-edu-try-fix-lock-1/)
  assert.match(lane2.textContent ?? "", /repo-edu-try-fix-lock-2/)
  assert.ok(lane1.querySelector('[data-slot-key="vet abx"]'))
  assert.ok(lane1.querySelector('[data-slot-key="vet gbx"]'))
  assert.match(lane1.textContent ?? "", /Vetter gbx streaming concurrently\./)

  // GFM table rendered inside vet abx without raw HTML injection.
  const vetAbxPane = lane1.querySelector('[data-slot-key="vet abx"]')
  assert.ok(vetAbxPane)
  assert.ok(vetAbxPane.querySelector("table"))
  assert.match(vetAbxPane.textContent ?? "", /accept/)

  // Tool call hidden by default and toggled live on vet abx only.
  assert.doesNotMatch(
    vetAbxPane.textContent ?? "",
    /git diff HEAD~1 -- src\/lock\.ts/,
  )
  const toggleToolsBtn = vetAbxPane.querySelector(
    'button[aria-label="Show tool calls for vet abx"]',
  )
  assert.ok(toggleToolsBtn)
  await React.act(async () => {
    toggleToolsBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(vetAbxPane.textContent ?? "", /git diff HEAD~1 -- src\/lock\.ts/)
  await React.act(async () => {
    toggleToolsBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.doesNotMatch(
    vetAbxPane.textContent ?? "",
    /git diff HEAD~1 -- src\/lock\.ts/,
  )

  // Round/phase history strip labels chain round 1 as R1 after build 1 and lets user inspect build 1 and snap back via Follow latest.
  assert.equal(
    lane1
      .querySelector('button[data-phase-pill="chain-1-round-2::vet"]')
      ?.textContent?.trim(),
    "vet (abx gbx)",
  )
  const lane1RoundButtons = [...lane1.querySelectorAll("nav button")].map(
    (btn) => btn.textContent?.trim(),
  )
  assert.ok(lane1RoundButtons.includes("build 1"))
  assert.ok(lane1RoundButtons.includes("R1"))
  assert.ok(!lane1RoundButtons.includes("R2"))
  const build1Button = [...lane1.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "build 1",
  )
  assert.ok(build1Button, "expected build 1 button in lane 1 history strip")
  await React.act(async () => {
    build1Button.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(lane1.textContent ?? "", /Earlier build prose on coder 1\./)
  assert.equal(
    lane1
      .querySelector('button[data-phase-pill="build-1-1::implement 1"]')
      ?.textContent?.trim(),
    "implement 1 (abh)",
  )
  const followLatestBtn = [...lane1.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followLatestBtn)
  await React.act(async () => {
    followLatestBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.ok(lane1.querySelector('[data-slot-key="vet abx"]'))

  // Maximise expands a single pane full-bleed and Escape restores the split layout.
  const maxBtn = container.querySelector(
    'button[aria-label="Maximise vet abx pane"]',
  )
  assert.ok(maxBtn)
  await React.act(async () => {
    maxBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(container.querySelector('[data-lane-id="chain-2"]'), null)
  assert.ok(
    container.querySelector('button[aria-label="Restore vet abx pane"]'),
  )
  await React.act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }))
  })
  assert.ok(container.querySelector('[data-lane-id="chain-2"]'))

  // Converging try-report opens its full-width section with the rendered report table.
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "seed-1",
        timestamp: t0 + 5_000,
        type: "slot-started",
        laneId: null,
        roundId: "try-report-4",
        slotKey: "try-report",
        phase: "try-report",
        assistant: "claude",
        selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0, "report"),
      } satisfies ViewerEvent,
      "16",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "seed-1",
        timestamp: t0 + 5_200,
        type: "report",
        laneId: null,
        roundId: "try-report-4",
        slotKey: "try-report",
        kind: "try-report",
        path: "/tmp/try/report.md",
        content: "# Seed try report\n\nComparison summary ready.",
      } satisfies ViewerEvent,
      "17",
    )
  })
  const converging = container.querySelector('[data-lane-id="__converging__"]')
  assert.ok(converging)
  assert.equal(
    converging
      .querySelector('button[data-phase-pill="try-report-4::try-report"]')
      ?.textContent?.trim(),
    "try-report (abh)",
  )
  assert.match(converging.textContent ?? "", /Comparison summary ready\./)

  // Opening History and clicking a finished run updates the browser URL, opens its stream and closes the menu.
  const historyTrigger = container.querySelector(
    'button[data-history-trigger="true"]',
  )
  assert.ok(historyTrigger)
  await React.act(async () => {
    historyTrigger.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        button: 0,
        ctrlKey: false,
        bubbles: true,
      }),
    )
  })
  assert.match(window.document.body.textContent ?? "", /Recent runs/)
  const olderLink = window.document.querySelector('a[data-run-id="older-2"]')
  assert.ok(olderLink)
  await React.act(async () => {
    olderLink.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  assert.equal(window.location.pathname, "/runs/older-2")
  assert.ok(latestSource("/api/runs/older-2/events"))
  assert.equal(window.document.querySelector('a[data-run-id="older-2"]'), null)
  assert.equal(historyTrigger.getAttribute("data-history-selected"), "true")
})

test("highlights waiting rulings, links matched report paths, leaves earlier-run reports plain, copies commands and clears on answer", async (t) => {
  const { window, container, copied, latestSource } = await mountViewer(
    t,
    "/runs/fa-1",
  )
  const t0 = 1_700_000_200_000

  const faRun: ViewerRunEntry = {
    runId: "fa-1",
    command: "pnpm audit-round file-audit run src/app.ts",
    commandKind: "file-audit-run",
    target: "src/app.ts",
    title: "File audit of src/app.ts",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "file-app.ts-12345",
        title: "File audit of src/app.ts (round 1)",
        laneId: null,
        roundId: "round-1",
        slotKey: null,
      },
    ],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/fa-1/events")

  const events: ViewerEvent[] = [
    {
      runId: "fa-1",
      timestamp: t0,
      type: "run-started",
      command: faRun.command,
      commandKind: faRun.commandKind,
      target: faRun.target,
      title: faRun.title,
    },
    {
      runId: "fa-1",
      timestamp: t0 + 50,
      type: "lane-updated",
      laneId: "auditor-1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1: claude",
      assistant: "claude",
      model: "claude-opus-4-6",
      effort: "high",
      worktreePath: null,
      status: "finished",
    },
    {
      runId: "fa-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit 1",
      phase: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/evidence/audit-1.md",
      clock: clock(0),
    },
    {
      runId: "fa-1",
      timestamp: t0 + 200,
      type: "text",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit 1",
      text: "Audit 1 finding body.",
      clock: clock(100),
    },
    {
      runId: "fa-1",
      timestamp: t0 + 300,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "rebut 1",
      phase: "rebut",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/evidence/rebut-1.md",
      clock: clock(0),
    },
    {
      runId: "fa-1",
      timestamp: t0 + 400,
      type: "text",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "rebut 1",
      text: "Rebuttal 1 body.",
      clock: clock(100),
    },
    {
      runId: "fa-1",
      timestamp: t0 + 500,
      type: "ruling-requested",
      laneId: null,
      roundId: "round-1",
      slotKey: null,
      ruling: {
        target: "file-app.ts-12345",
        title: "File audit of src/app.ts (round 1)",
        ruling: "/evidence/fix-ruling.md",
        reports: ["/evidence/audit-1.md", "/evidence/earlier-run-vet.md"],
        fixerSide: { vet: "gbx" },
        questions: [
          { finding: 2, needs: "winner" },
          { finding: 4, needs: "choice" },
        ],
        panel: ["abx", "gbx"],
      },
      rulingText: "## Open ruling\n\nChoose whether to keep guard.",
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [faRun] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: faRun })
  })

  // Switcher highlights the waiting run.
  const switcherTab = container.querySelector('[data-run-id="fa-1"]')
  assert.equal(switcherTab?.getAttribute("data-awaiting-ruling"), "true")

  // Ruling banner displays questions, fixer side, ruling Markdown, linked report and plain earlier-run report.
  const banner = container.querySelector(
    '[data-ruling-target="file-app.ts-12345"]',
  )
  assert.ok(banner)
  assert.match(banner.textContent ?? "", /#2 \(needs winner\)/)
  assert.match(banner.textContent ?? "", /#4 \(needs choice\)/)
  assert.match(banner.textContent ?? "", /vet gbx/)
  assert.match(banner.textContent ?? "", /Choose whether to keep guard\./)

  const reportLink = banner.querySelector(
    'button[data-report-link="/evidence/audit-1.md"]',
  )
  const plainReport = banner.querySelector(
    'span[data-report-plain="/evidence/earlier-run-vet.md"]',
  )
  assert.ok(reportLink, "matched report path must render as a button link")
  assert.ok(plainReport, "unmatched report path must render as plain text")

  assert.equal(
    container
      .querySelector('button[data-phase-pill="round-1::audit 1"]')
      ?.textContent?.trim(),
    "audit 1 (abh)",
  )
  assert.equal(
    container
      .querySelector('button[data-phase-pill="round-1::rebut 1"]')
      ?.textContent?.trim(),
    "rebut 1 (abh)",
  )

  // Clicking the report link switches auditor-1 from rebut 1 straight to audit 1 and focuses it.
  assert.match(container.textContent ?? "", /Rebuttal 1 body\./)
  await React.act(async () => {
    reportLink.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const audit1Pane = container.querySelector('[data-slot-key="audit 1"]')
  assert.ok(audit1Pane)
  assert.equal(audit1Pane.getAttribute("data-focused"), "true")
  assert.match(audit1Pane.textContent ?? "", /Audit 1 finding body\./)

  // One-click copy buttons copy both `/ruling` and `$ruling` commands.
  const slashBtn = [...banner.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("/ruling file-app.ts-12345"),
  )
  const dollarBtn = [...banner.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("$ruling file-app.ts-12345"),
  )
  assert.ok(slashBtn && dollarBtn)
  await React.act(async () => {
    slashBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    dollarBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.deepEqual(copied, [
    "/ruling file-app.ts-12345",
    "$ruling file-app.ts-12345",
  ])
  assert.ok(dollarBtn.querySelector(".text-success"))

  // Answering the ruling clears the banner and records the answer notice.
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "fa-1",
        timestamp: t0 + 900,
        type: "ruling-answered",
        laneId: null,
        roundId: "round-1",
        target: "file-app.ts-12345",
        answered: true,
        summary: "Keep the guard.",
      } satisfies ViewerEvent,
      "7",
    )
  })
  assert.equal(
    container.querySelector('[data-ruling-target="file-app.ts-12345"]'),
    null,
  )
})

test("replays a disconnected run from SSE events and closes EventSource cleanly on run-end", async (t) => {
  const { container, latestSource } = await mountViewer(t, "/runs/killed-1")
  const t0 = 1_700_000_300_000

  const disconnectedRun: ViewerRunEntry = {
    runId: "killed-1",
    command: "pnpm audit-round round plan-x",
    commandKind: "round",
    target: "plan-x",
    title: "Planning round of plan-x",
    status: "disconnected",
    startedAt: t0,
    endedAt: t0 + 8_000,
    waitingRulings: [],
  }

  const runStream = latestSource("/api/runs/killed-1/events")
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "killed-1",
        timestamp: t0,
        type: "run-started",
        command: disconnectedRun.command,
        commandKind: disconnectedRun.commandKind,
        target: disconnectedRun.target,
        title: disconnectedRun.title,
      } satisfies ViewerEvent,
      "0",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "killed-1",
        timestamp: t0 + 100,
        type: "lane-updated",
        laneId: "default",
        kind: "default",
        index: 1,
        label: "plan-x",
        assistant: null,
        model: null,
        effort: null,
        worktreePath: null,
        status: "in-progress",
      } satisfies ViewerEvent,
      "1",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "killed-1",
        timestamp: t0 + 500,
        type: "slot-started",
        laneId: "default",
        roundId: "round-1",
        slotKey: "audit",
        phase: "audit",
        assistant: "codex",
        selection: { model: "gpt-5.4", effort: "xhigh", tag: "obx" },
        mode: "fresh",
        reportPath: "/evidence/audit.md",
        clock: clock(0),
      } satisfies ViewerEvent,
      "2",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "killed-1",
        timestamp: t0 + 4_000,
        type: "text",
        laneId: "default",
        roundId: "round-1",
        slotKey: "audit",
        text: "Partial audit prose before SIGKILL.",
        clock: clock(3_500),
      } satisfies ViewerEvent,
      "3",
    )
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: disconnectedRun })
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: disconnectedRun })
  })

  assert.equal(runStream.closed, true)
  assert.match(
    container.textContent ?? "",
    /Partial audit prose before SIGKILL\./,
  )
  const defaultLane = container.querySelector('[data-lane-id="default"]')
  assert.ok(defaultLane)
  assert.ok(defaultLane.querySelector('[data-status="disconnected"]'))
  const auditPane = container.querySelector('[data-slot-key="audit"]')
  assert.ok(auditPane)
  assert.ok(auditPane.querySelector('[data-status="disconnected"]'))
})

test("settles active lane statuses to interrupted on terminal run-finished while preserving completed lanes", async (t) => {
  const { container, latestSource } = await mountViewer(t, "/runs/stopped-1")
  const t0 = 1_700_000_400_000

  const runningRun: ViewerRunEntry = {
    runId: "stopped-1",
    command: "pnpm audit-round file-audit build fix-lock",
    commandKind: "file-audit-build",
    target: "fix-lock",
    title: "Seed try of fix-lock",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "try-fix-lock-2",
        title: "Seed build 2",
        laneId: "chain-2",
        roundId: "build-2",
        slotKey: "implement 2",
      },
    ],
  }
  const interruptedRun: ViewerRunEntry = {
    ...runningRun,
    status: "interrupted",
    endedAt: t0 + 4_000,
    waitingRulings: [],
  }

  const runStream = latestSource("/api/runs/stopped-1/events")
  const lanes: ReadonlyArray<{
    readonly laneId: string
    readonly index: number
    readonly status:
      | "in-progress"
      | "awaiting-ruling"
      | "built"
      | "finished"
      | "failed"
  }> = [
    { laneId: "chain-1", index: 1, status: "in-progress" },
    { laneId: "chain-2", index: 2, status: "awaiting-ruling" },
    { laneId: "chain-3", index: 3, status: "built" },
    { laneId: "chain-4", index: 4, status: "finished" },
    { laneId: "chain-5", index: 5, status: "failed" },
  ]

  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stopped-1",
        timestamp: t0,
        type: "run-started",
        command: runningRun.command,
        commandKind: runningRun.commandKind,
        target: runningRun.target,
        title: runningRun.title,
      } satisfies ViewerEvent,
      "0",
    )
    for (const [offset, lane] of lanes.entries()) {
      runStream.emitMessage(
        SSE_EVENT_VIEWER_EVENT,
        {
          runId: "stopped-1",
          timestamp: t0 + 100 + offset,
          type: "lane-updated",
          laneId: lane.laneId,
          kind: "chain",
          index: lane.index,
          label: `Coder ${lane.index}`,
          assistant: "claude",
          model: "claude-opus-4-6",
          effort: "high",
          worktreePath: null,
          status: lane.status,
        } satisfies ViewerEvent,
        String(offset + 1),
      )
    }
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stopped-1",
        timestamp: t0 + 500,
        type: "ruling-requested",
        laneId: "chain-2",
        roundId: "build-2",
        slotKey: "implement 2",
        ruling: {
          target: "try-fix-lock-2",
          title: "Seed build 2",
          ruling: "/tmp/ruling.md",
          reports: [],
          fixerSide: null,
          questions: [],
          panel: [],
        },
        rulingText: "Pick one.",
      } satisfies ViewerEvent,
      "6",
    )
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: runningRun })
  })

  const laneStatus = (laneId: string) =>
    container
      .querySelector(`[data-lane-id="${laneId}"] [data-status]`)
      ?.getAttribute("data-status")

  // While live, active lanes keep their live badges.
  assert.equal(laneStatus("chain-1"), "in-progress")
  assert.equal(laneStatus("chain-2"), "awaiting-ruling")
  assert.equal(laneStatus("chain-3"), "built")
  assert.equal(laneStatus("chain-4"), "finished")
  assert.equal(laneStatus("chain-5"), "failed")

  // When the run ends, still-active lanes settle to interrupted while completed lanes stay unchanged.
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stopped-1",
        timestamp: t0 + 3_900,
        type: "ruling-answered",
        laneId: "chain-2",
        roundId: "build-2",
        target: "try-fix-lock-2",
        answered: false,
        summary: null,
      } satisfies ViewerEvent,
      "7",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stopped-1",
        timestamp: t0 + 4_000,
        type: "run-finished",
        status: "interrupted",
        exitCode: 0,
        elapsedMs: 4_000,
      } satisfies ViewerEvent,
      "8",
    )
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: interruptedRun })
  })

  assert.equal(laneStatus("chain-1"), "interrupted")
  assert.equal(laneStatus("chain-2"), "interrupted")
  assert.equal(laneStatus("chain-3"), "interrupted")
  assert.equal(laneStatus("chain-4"), "finished")
  assert.equal(laneStatus("chain-5"), "failed")
})

test("keeps the run header clock ticking in step with the switcher during a ruling wait with no running slots", async (t) => {
  const t0 = 1_700_000_500_000
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: t0 + 5_000 })

  const { container, latestSource } = await mountViewer(t, "/runs/ruling-1")
  const waitingRun: ViewerRunEntry = {
    runId: "ruling-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "demo",
        title: "Planning round of demo",
        laneId: "default",
        roundId: "round-1",
        slotKey: null,
      },
    ],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/ruling-1/events")

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [waitingRun] })
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "ruling-1",
        timestamp: t0,
        type: "run-started",
        command: waitingRun.command,
        commandKind: waitingRun.commandKind,
        target: waitingRun.target,
        title: waitingRun.title,
      } satisfies ViewerEvent,
      "0",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "ruling-1",
        timestamp: t0 + 4_000,
        type: "ruling-requested",
        laneId: "default",
        roundId: "round-1",
        slotKey: null,
        ruling: {
          target: "demo",
          title: "Planning round of demo",
          ruling: null,
          reports: [],
          fixerSide: null,
          questions: [{ finding: 1, needs: "winner" }],
          panel: ["abx"],
        },
        rulingText: null,
      } satisfies ViewerEvent,
      "1",
    )
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: waitingRun })
  })

  const switcherTab = container.querySelector('[data-run-id="ruling-1"]')
  const runHeader = container.querySelector("main > div")
  assert.match(switcherTab?.textContent ?? "", /5 s/)
  assert.match(runHeader?.textContent ?? "", /5 s/)

  await React.act(async () => {
    t.mock.timers.tick(3_000)
  })

  assert.match(switcherTab?.textContent ?? "", /8 s/)
  assert.match(runHeader?.textContent ?? "", /8 s/)
})

test("does not show the copy success check when clipboard write fails", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/copy-fail",
    {
      writeText: async () => {
        throw new Error("clipboard denied")
      },
    },
  )
  const t0 = 1_700_000_600_000

  const waitingRun: ViewerRunEntry = {
    runId: "copy-fail",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "demo",
        title: "Planning round of demo",
        laneId: null,
        roundId: "round-1",
        slotKey: null,
      },
    ],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/copy-fail/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [waitingRun] })
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "copy-fail",
        timestamp: t0,
        type: "run-started",
        command: waitingRun.command,
        commandKind: waitingRun.commandKind,
        target: waitingRun.target,
        title: waitingRun.title,
      } satisfies ViewerEvent,
      "0",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "copy-fail",
        timestamp: t0 + 100,
        type: "ruling-requested",
        laneId: null,
        roundId: "round-1",
        slotKey: null,
        ruling: {
          target: "demo",
          title: "Planning round of demo",
          ruling: null,
          reports: [],
          fixerSide: null,
          questions: [],
          panel: [],
        },
        rulingText: null,
      } satisfies ViewerEvent,
      "1",
    )
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: waitingRun })
  })

  const banner = container.querySelector('[data-ruling-target="demo"]')
  assert.ok(banner)
  const slashBtn = [...banner.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("/ruling demo"),
  )
  assert.ok(slashBtn)
  assert.equal(slashBtn.querySelector(".text-success"), null)

  await React.act(async () => {
    slashBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })

  assert.equal(slashBtn.querySelector(".text-success"), null)
})

test("keeps finished slots finished and focusable during a pre-fix ruling with null slotKey", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/prefix-1",
  )
  const t0 = 1_700_000_700_000

  const waitingRun: ViewerRunEntry = {
    runId: "prefix-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "demo",
        title: "Planning round of demo",
        laneId: "default",
        roundId: "round-1",
        slotKey: null,
      },
    ],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/prefix-1/events")
  const events: ViewerEvent[] = [
    {
      runId: "prefix-1",
      timestamp: t0,
      type: "run-started",
      command: waitingRun.command,
      commandKind: waitingRun.commandKind,
      target: waitingRun.target,
      title: waitingRun.title,
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 50,
      type: "lane-updated",
      laneId: "default",
      kind: "default",
      index: 1,
      label: "demo",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "in-progress",
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      phase: "audit",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/audit.md",
      clock: clock(0),
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 200,
      type: "text",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      text: "Audit report prose.",
      clock: clock(100),
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 300,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(200),
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 400,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "rebut",
      phase: "rebut",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/rebut.md",
      clock: clock(0),
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 500,
      type: "text",
      laneId: "default",
      roundId: "round-1",
      slotKey: "rebut",
      text: "Rebuttal report prose.",
      clock: clock(100),
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 600,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "rebut",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(200),
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 700,
      type: "ruling-requested",
      laneId: "default",
      roundId: "round-1",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "Planning round of demo",
        ruling: null,
        reports: ["/evidence/audit.md", "/evidence/rebut.md"],
        fixerSide: null,
        questions: [{ finding: 1, needs: "winner" }],
        panel: ["abx", "otx"],
      },
      rulingText: null,
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [waitingRun] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: waitingRun })
  })

  // The lane highlights as awaiting ruling while completed phase pills and panes stay finished.
  const lane = container.querySelector('[data-lane-id="default"]')
  assert.ok(lane)
  assert.equal(lane.getAttribute("data-awaiting-ruling"), "true")
  assert.equal(
    lane.querySelector("[data-status]")?.getAttribute("data-status"),
    "awaiting-ruling",
  )

  assert.equal(
    lane
      .querySelector('button[data-phase-pill="round-1::audit"]')
      ?.textContent?.trim(),
    "audit (gbx)",
  )
  assert.equal(
    lane
      .querySelector('button[data-phase-pill="round-1::rebut"]')
      ?.textContent?.trim(),
    "rebut (gbx)",
  )

  const auditPillDot = lane.querySelector(
    '[data-phase-pill="round-1::audit"] span',
  )
  const rebutPillDot = lane.querySelector(
    '[data-phase-pill="round-1::rebut"] span',
  )
  assert.ok(auditPillDot?.className.includes("bg-success"))
  assert.ok(rebutPillDot?.className.includes("bg-success"))

  const rebutPane = lane.querySelector('[data-slot-key="rebut"]')
  assert.ok(rebutPane)
  assert.equal(rebutPane.getAttribute("data-awaiting-ruling"), null)
  assert.equal(
    rebutPane.querySelector("[data-status]")?.getAttribute("data-status"),
    "finished",
  )

  // Clicking a report link in RulingBanner focuses the finished audit slot with the blue focus ring.
  const auditReportLink = container.querySelector(
    'button[data-report-link="/evidence/audit.md"]',
  )
  assert.ok(auditReportLink)
  await React.act(async () => {
    auditReportLink.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })

  const auditPane = lane.querySelector('[data-slot-key="audit"]')
  assert.ok(auditPane)
  assert.equal(auditPane.getAttribute("data-awaiting-ruling"), null)
  assert.equal(auditPane.getAttribute("data-focused"), "true")
  assert.ok(auditPane.className.includes("ring-primary/70"))
  assert.equal(
    auditPane.querySelector("[data-status]")?.getAttribute("data-status"),
    "finished",
  )
})

test("resets single-slot scroll position across equal-count phase switches and scrolls to closing failure banners", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/scroll-1",
  )
  const t0 = 1_700_000_800_000

  let currentScrollHeight = 500
  Object.defineProperty(window.HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return this.classList?.contains("overflow-y-auto")
        ? currentScrollHeight
        : 0
    },
  })
  Object.defineProperty(window.HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return this.classList?.contains("overflow-y-auto") ? 300 : 0
    },
  })

  const liveRun: ViewerRunEntry = {
    runId: "scroll-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/scroll-1/events")
  const events: ViewerEvent[] = [
    {
      runId: "scroll-1",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
    },
    {
      runId: "scroll-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      phase: "audit",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/audit.md",
      clock: clock(0),
    },
    {
      runId: "scroll-1",
      timestamp: t0 + 200,
      type: "text",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      text: "Single prose block in audit.",
      clock: clock(100),
    },
    {
      runId: "scroll-1",
      timestamp: t0 + 300,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(200),
    },
    {
      runId: "scroll-1",
      timestamp: t0 + 400,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "rebut",
      phase: "rebut",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/rebut.md",
      clock: clock(0),
    },
    {
      runId: "scroll-1",
      timestamp: t0 + 500,
      type: "text",
      laneId: "default",
      roundId: "round-1",
      slotKey: "rebut",
      text: "Single prose block in rebut.",
      clock: clock(100),
    },
    {
      runId: "scroll-1",
      timestamp: t0 + 600,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "rebut",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(200),
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  const scrollBoxOf = (slotKey: string) => {
    const pane = container.querySelector(`[data-slot-key="${slotKey}"]`)
    assert.ok(pane, `expected pane for ${slotKey}`)
    const box = pane.querySelector(".overflow-y-auto")
    assert.ok(box, `expected scroll container for ${slotKey}`)
    return box
  }

  const auditPill = container.querySelector(
    'button[data-phase-pill="round-1::audit"]',
  )
  const rebutPill = container.querySelector(
    'button[data-phase-pill="round-1::rebut"]',
  )
  assert.ok(auditPill && rebutPill)

  // Switching between two equal-count phases with auto-follow on scrolls the newly opened phase to its bottom.
  const rebutScroll = scrollBoxOf("rebut")
  assert.equal(rebutScroll.scrollTop, 500)
  rebutScroll.scrollTop = 180
  await React.act(async () => {
    rebutScroll.dispatchEvent(new window.Event("scroll"))
  })
  await React.act(async () => {
    auditPill.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const auditScroll = scrollBoxOf("audit")
  assert.equal(auditScroll.scrollTop, 500)

  // With auto-follow off on both phases, switching starts the new pane at the top instead of inheriting scrollTop.
  const auditFollowBtn = container.querySelector(
    'button[aria-label="Auto-follow audit"]',
  )
  assert.ok(auditFollowBtn)
  await React.act(async () => {
    auditFollowBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  await React.act(async () => {
    rebutPill.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const rebutFollowBtn = container.querySelector(
    'button[aria-label="Auto-follow rebut"]',
  )
  assert.ok(rebutFollowBtn)
  await React.act(async () => {
    rebutFollowBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  scrollBoxOf("rebut").scrollTop = 120
  await React.act(async () => {
    auditPill.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(scrollBoxOf("audit").scrollTop, 0)

  // Return to the latest phase (`rebut`) so the lane follows subsequent slots.
  await React.act(async () => {
    rebutPill.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })

  // Auto-follow scrolls down when a closing failure reason arrives after visible items.
  currentScrollHeight = 300
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "scroll-1",
        timestamp: t0 + 700,
        type: "slot-started",
        laneId: "default",
        roundId: "round-1",
        slotKey: "fix",
        phase: "fix",
        assistant: "gemini",
        selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      } satisfies ViewerEvent,
      "7",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "scroll-1",
        timestamp: t0 + 800,
        type: "text",
        laneId: "default",
        roundId: "round-1",
        slotKey: "fix",
        text: "Applying fixes.",
        clock: clock(100),
      } satisfies ViewerEvent,
      "8",
    )
  })
  assert.equal(scrollBoxOf("fix").scrollTop, 300)

  currentScrollHeight = 420
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "scroll-1",
        timestamp: t0 + 900,
        type: "slot-finished",
        laneId: "default",
        roundId: "round-1",
        slotKey: "fix",
        status: "failed",
        reason: "Fix command failed.",
        outcome: null,
        tokens: [],
        clock: clock(200),
      } satisfies ViewerEvent,
      "9",
    )
  })
  assert.equal(scrollBoxOf("fix").scrollTop, 420)
  assert.match(
    container.querySelector('[data-slot-key="fix"]')?.textContent ?? "",
    /Fix command failed\./,
  )

  // Auto-follow also scrolls when a failure reason arrives with zero visible items.
  currentScrollHeight = 140
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "scroll-1",
        timestamp: t0 + 1_000,
        type: "slot-started",
        laneId: "default",
        roundId: "round-1",
        slotKey: "rule",
        phase: "rule",
        assistant: "claude",
        selection: { model: "claude-opus-5-5", effort: "xhigh", tag: "abx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      } satisfies ViewerEvent,
      "10",
    )
  })
  assert.equal(scrollBoxOf("rule").scrollTop, 0)

  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "scroll-1",
        timestamp: t0 + 1_100,
        type: "slot-finished",
        laneId: "default",
        roundId: "round-1",
        slotKey: "rule",
        status: "failed",
        reason: "Ruler timed out.",
        outcome: null,
        tokens: [],
        clock: clock(100),
      } satisfies ViewerEvent,
      "11",
    )
  })
  assert.equal(scrollBoxOf("rule").scrollTop, 140)
  assert.match(
    container.querySelector('[data-slot-key="rule"]')?.textContent ?? "",
    /Ruler timed out\./,
  )
})

test("labels round history pills from runner labels across build+chain, continued chains and empty rounds", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/round-labels",
  )
  const t0 = 1_700_000_900_000

  const liveRun: ViewerRunEntry = {
    runId: "round-labels",
    command: "pnpm audit-round file-audit build fix-lock",
    commandKind: "file-audit-build",
    target: "fix-lock",
    title: "Seed try of fix-lock",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/round-labels/events")
  const events: ViewerEvent[] = [
    {
      runId: "round-labels",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
    },
    // Lane 1: fresh build 1 followed by chain round 1 (R1), plus a newly opened empty round 2 (no slots yet).
    {
      runId: "round-labels",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-1",
      kind: "chain",
      index: 1,
      label: "Coder 1: claude",
      assistant: "claude",
      model: "claude-opus-4-6",
      effort: "high",
      worktreePath: "/tmp/try-1",
      status: "in-progress",
    },
    // Lane 2: continued chain whose first visible round is R2, followed by R3.
    {
      runId: "round-labels",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-2",
      kind: "chain",
      index: 2,
      label: "Coder 2: codex",
      assistant: "codex",
      model: "gpt-5.4",
      effort: "high",
      worktreePath: "/tmp/try-2",
      status: "in-progress",
    },
    // Lane 3: one visible round (R2) plus a second round with no phase groups yet (must render no round strip).
    {
      runId: "round-labels",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-3",
      kind: "chain",
      index: 3,
      label: "Coder 3: gemini",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: "/tmp/try-3",
      status: "in-progress",
    },
    // Lane 1 build 1
    {
      runId: "round-labels",
      timestamp: t0 + 100,
      type: "round-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      name: "Seed build",
      title: "Seed build 1",
      label: "build 1",
      target: "try-fix-lock-1",
      spanLabel: "build 1",
      openingNote: null,
      logPath: "/tmp/b1.log",
      markdownPath: "/tmp/b1.md",
      phases: [],
    },
    {
      runId: "round-labels",
      timestamp: t0 + 120,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      phase: "implement",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "build 1"),
    },
    {
      runId: "round-labels",
      timestamp: t0 + 150,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(30, "build 1"),
    },
    // Lane 1 chain round 1 (R1)
    {
      runId: "round-labels",
      timestamp: t0 + 200,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      name: "Audit round",
      title: "Seed try chain 1: Commit audit (round 1)",
      label: "R1",
      target: "try-fix-lock-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1-r1.log",
      markdownPath: "/tmp/c1-r1.md",
      phases: [],
    },
    {
      runId: "round-labels",
      timestamp: t0 + 220,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "audit",
      phase: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/tmp/c1-r1-audit.md",
      clock: clock(0, "chain 1"),
    },
    // Lane 1 empty round 2 (no slots yet)
    {
      runId: "round-labels",
      timestamp: t0 + 250,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-round-3",
      name: "Audit round",
      title: "Seed try chain 1: Commit audit (round 2)",
      label: "R2",
      target: "try-fix-lock-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1-r2.log",
      markdownPath: "/tmp/c1-r2.md",
      phases: [],
    },
    // Lane 2 continued chain starting at R2, then R3
    {
      runId: "round-labels",
      timestamp: t0 + 300,
      type: "round-started",
      laneId: "chain-2",
      roundId: "chain-2-round-4",
      name: "Audit round",
      title: "Seed try chain 2: Commit audit (round 2), continued",
      label: "R2",
      target: "try-fix-lock-2",
      spanLabel: "chain 2",
      openingNote: null,
      logPath: "/tmp/c2-r2.log",
      markdownPath: "/tmp/c2-r2.md",
      phases: [],
    },
    {
      runId: "round-labels",
      timestamp: t0 + 320,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "chain-2-round-4",
      slotKey: "fix",
      phase: "fix",
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "high", tag: "obh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "chain 2"),
    },
    {
      runId: "round-labels",
      timestamp: t0 + 340,
      type: "text",
      laneId: "chain-2",
      roundId: "chain-2-round-4",
      slotKey: "fix",
      text: "Continued round 2 fix prose.",
      clock: clock(20, "chain 2"),
    },
    {
      runId: "round-labels",
      timestamp: t0 + 360,
      type: "slot-finished",
      laneId: "chain-2",
      roundId: "chain-2-round-4",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(40, "chain 2"),
    },
    {
      runId: "round-labels",
      timestamp: t0 + 400,
      type: "round-started",
      laneId: "chain-2",
      roundId: "chain-2-round-5",
      name: "Audit round",
      title: "Seed try chain 2: Commit audit (round 3)",
      label: "R3",
      target: "try-fix-lock-2",
      spanLabel: "chain 2",
      openingNote: null,
      logPath: "/tmp/c2-r3.log",
      markdownPath: "/tmp/c2-r3.md",
      phases: [],
    },
    {
      runId: "round-labels",
      timestamp: t0 + 420,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "chain-2-round-5",
      slotKey: "audit",
      phase: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/tmp/c2-r3-audit.md",
      clock: clock(0, "chain 2"),
    },
    {
      runId: "round-labels",
      timestamp: t0 + 440,
      type: "text",
      laneId: "chain-2",
      roundId: "chain-2-round-5",
      slotKey: "audit",
      text: "Round 3 audit prose.",
      clock: clock(20, "chain 2"),
    },
    // Lane 3: one visible round R2 and one empty round R3
    {
      runId: "round-labels",
      timestamp: t0 + 500,
      type: "round-started",
      laneId: "chain-3",
      roundId: "chain-3-round-6",
      name: "Audit round",
      title: "Seed try chain 3: Commit audit (round 2)",
      label: "R2",
      target: "try-fix-lock-3",
      spanLabel: "chain 3",
      openingNote: null,
      logPath: "/tmp/c3-r2.log",
      markdownPath: "/tmp/c3-r2.md",
      phases: [],
    },
    {
      runId: "round-labels",
      timestamp: t0 + 520,
      type: "slot-started",
      laneId: "chain-3",
      roundId: "chain-3-round-6",
      slotKey: "audit",
      phase: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/tmp/c3-r2-audit.md",
      clock: clock(0, "chain 3"),
    },
    {
      runId: "round-labels",
      timestamp: t0 + 550,
      type: "round-started",
      laneId: "chain-3",
      roundId: "chain-3-round-7",
      name: "Audit round",
      title: "Seed try chain 3: Commit audit (round 3)",
      label: "R3",
      target: "try-fix-lock-3",
      spanLabel: "chain 3",
      openingNote: null,
      logPath: "/tmp/c3-r3.log",
      markdownPath: "/tmp/c3-r3.md",
      phases: [],
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  const roundStripLabels = (laneId: string) => {
    const lane = container.querySelector(`[data-lane-id="${laneId}"]`)
    assert.ok(lane, `expected lane ${laneId}`)
    const strip = lane.querySelector("nav div.border-r")
    if (strip === null) return []
    return [...strip.querySelectorAll("button")].map(
      (btn) => btn.textContent?.trim() ?? "",
    )
  }

  // Lane 1 shows build 1 and R1, omitting the empty round 2.
  assert.deepEqual(roundStripLabels("chain-1"), ["build 1", "R1"])

  // Lane 2 shows R2 as its first visible round followed by R3, and switching to R2 displays round 2's fix prose.
  assert.deepEqual(roundStripLabels("chain-2"), ["R2", "R3"])
  const lane2 = container.querySelector('[data-lane-id="chain-2"]')
  assert.ok(lane2)
  assert.match(lane2.textContent ?? "", /Round 3 audit prose\./)
  const r2Button = [...lane2.querySelectorAll("nav div.border-r button")].find(
    (btn) => btn.textContent?.trim() === "R2",
  )
  assert.ok(r2Button)
  await React.act(async () => {
    r2Button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(lane2.textContent ?? "", /Continued round 2 fix prose\./)

  // Lane 3 has only one round with phase groups (plus one empty round), so no round pill strip renders.
  assert.deepEqual(roundStripLabels("chain-3"), [])
})

test("keeps manual phase selection across round switches, falls back when absent and resets on Follow latest", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/sticky-ui",
  )
  const t0 = 1_700_001_000_000

  const liveRun: ViewerRunEntry = {
    runId: "sticky-ui",
    command: "pnpm audit-round file-audit build fix-lock",
    commandKind: "file-audit-build",
    target: "fix-lock",
    title: "Seed try of fix-lock",
    status: "finished",
    startedAt: t0,
    endedAt: t0 + 5_000,
    waitingRulings: [],
  }

  const events: ViewerEvent[] = [
    {
      runId: "sticky-ui",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
    },
    {
      runId: "sticky-ui",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-1",
      kind: "chain",
      index: 1,
      label: "Coder 1: gemini",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: "/tmp/try-1",
      status: "finished",
    },
  ]

  const addRound = (
    roundId: string,
    label: string,
    offset: number,
    slots: ReadonlyArray<{
      readonly slotKey: string
      readonly phase: "implement" | "audit" | "vet" | "rebut" | "fix"
      readonly prose: string
    }>,
  ) => {
    events.push({
      runId: "sticky-ui",
      timestamp: t0 + offset,
      type: "round-started",
      laneId: "chain-1",
      roundId,
      name: "Round",
      title: `Round ${label}`,
      label,
      target: "fix-lock",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: `/tmp/${roundId}.log`,
      markdownPath: `/tmp/${roundId}.md`,
      phases: [],
    })
    for (const [idx, slot] of slots.entries()) {
      const slotStart = offset + 20 + idx * 40
      events.push(
        {
          runId: "sticky-ui",
          timestamp: t0 + slotStart,
          type: "slot-started",
          laneId: "chain-1",
          roundId,
          slotKey: slot.slotKey,
          phase: slot.phase,
          assistant: "gemini",
          selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
          mode: "fresh",
          reportPath: null,
          clock: clock(0, "chain 1"),
        },
        {
          runId: "sticky-ui",
          timestamp: t0 + slotStart + 10,
          type: "text",
          laneId: "chain-1",
          roundId,
          slotKey: slot.slotKey,
          text: slot.prose,
          clock: clock(10, "chain 1"),
        },
        {
          runId: "sticky-ui",
          timestamp: t0 + slotStart + 20,
          type: "slot-finished",
          laneId: "chain-1",
          roundId,
          slotKey: slot.slotKey,
          status: "finished",
          reason: null,
          outcome: null,
          tokens: [],
          clock: clock(20, "chain 1"),
        },
      )
    }
  }

  addRound("build-1", "build 1", 100, [
    {
      slotKey: "implement 1",
      phase: "implement",
      prose: "Build 1 implement prose.",
    },
  ])
  addRound("round-1", "R1", 300, [
    { slotKey: "audit", phase: "audit", prose: "R1 audit prose." },
    { slotKey: "vet gbx", phase: "vet", prose: "R1 vet prose." },
    { slotKey: "rebut", phase: "rebut", prose: "R1 rebut prose." },
    { slotKey: "fix", phase: "fix", prose: "R1 fix prose." },
  ])
  // R2 omits rebut.
  addRound("round-2", "R2", 700, [
    { slotKey: "audit", phase: "audit", prose: "R2 audit prose." },
    { slotKey: "vet gbx", phase: "vet", prose: "R2 vet prose." },
    { slotKey: "fix", phase: "fix", prose: "R2 fix prose." },
  ])
  addRound("round-3", "R3", 1_100, [
    { slotKey: "audit", phase: "audit", prose: "R3 audit prose." },
    { slotKey: "vet gbx", phase: "vet", prose: "R3 vet prose." },
    { slotKey: "rebut", phase: "rebut", prose: "R3 rebut prose." },
    { slotKey: "fix", phase: "fix", prose: "R3 fix prose." },
  ])

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/sticky-ui/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: liveRun })
  })

  const clickRound = async (label: string) => {
    const button = [
      ...container.querySelectorAll("nav div.border-r button"),
    ].find((btn) => btn.textContent?.trim() === label)
    assert.ok(button, `expected round pill ${label}`)
    await React.act(async () => {
      button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    })
  }

  const clickPhase = async (roundId: string, groupKey: string) => {
    const button = container.querySelector(
      `button[data-phase-pill="${roundId}::${groupKey}"]`,
    )
    assert.ok(button, `expected phase pill ${roundId}::${groupKey}`)
    await React.act(async () => {
      button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    })
  }

  // Initial view shows R3's fix; clicking R1 with no prior manual phase selection shows R1's fix.
  assert.match(container.textContent ?? "", /R3 fix prose\./)
  await clickRound("R1")
  assert.match(container.textContent ?? "", /R1 fix prose\./)

  // Selecting audit on R1 keeps audit selected across R2 and R3.
  await clickPhase("round-1", "audit")
  assert.match(container.textContent ?? "", /R1 audit prose\./)
  await clickRound("R2")
  assert.match(container.textContent ?? "", /R2 audit prose\./)
  await clickRound("R3")
  assert.match(container.textContent ?? "", /R3 audit prose\./)

  // Selecting rebut on R3 falls back on R2 (fix) and build 1 (implement 1), then restores rebut on R1.
  await clickPhase("round-3", "rebut")
  assert.match(container.textContent ?? "", /R3 rebut prose\./)
  await clickRound("R2")
  assert.match(container.textContent ?? "", /R2 fix prose\./)
  await clickRound("build 1")
  assert.match(container.textContent ?? "", /Build 1 implement prose\./)
  await clickRound("R1")
  assert.match(container.textContent ?? "", /R1 rebut prose\./)

  // Follow latest returns to R3 fix and clears the manual phase selection.
  const followLatestBtn = [...container.querySelectorAll("nav button")].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followLatestBtn)
  await React.act(async () => {
    followLatestBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(container.textContent ?? "", /R3 fix prose\./)

  await clickRound("R1")
  assert.match(container.textContent ?? "", /R1 fix prose\./)
})

test("renders open ruling documents in a resizable split, supports Hide/Show and Maximise/Restore transitions, and keeps pre-fix rulings compact", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/ruling-pane-1",
  )
  const t0 = 1_700_001_100_000

  const waitingRun: ViewerRunEntry = {
    runId: "ruling-pane-1",
    command: "pnpm audit-round implement demo",
    commandKind: "implement",
    target: "demo",
    title: "Implementation of demo, step 1",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "demo",
        title: "Implementation of demo, step 1",
        laneId: "default",
        roundId: "step-1",
        slotKey: "implement",
      },
    ],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/ruling-pane-1/events")

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [waitingRun] })
    const initialEvents: ViewerEvent[] = [
      {
        runId: "ruling-pane-1",
        timestamp: t0,
        type: "run-started",
        command: waitingRun.command,
        commandKind: waitingRun.commandKind,
        target: waitingRun.target,
        title: waitingRun.title,
      },
      {
        runId: "ruling-pane-1",
        timestamp: t0 + 50,
        type: "lane-updated",
        laneId: "default",
        kind: "default",
        index: 1,
        label: "demo",
        assistant: null,
        model: null,
        effort: null,
        worktreePath: null,
        status: "in-progress",
      },
      {
        runId: "ruling-pane-1",
        timestamp: t0 + 100,
        type: "slot-started",
        laneId: "default",
        roundId: "step-1",
        slotKey: "implement",
        phase: "implement",
        assistant: "gemini",
        selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      },
      {
        runId: "ruling-pane-1",
        timestamp: t0 + 200,
        type: "text",
        laneId: "default",
        roundId: "step-1",
        slotKey: "implement",
        text: "Wrote the ruling requesting authorisation.",
        clock: clock(100),
      },
      {
        runId: "ruling-pane-1",
        timestamp: t0 + 300,
        type: "slot-finished",
        laneId: "default",
        roundId: "step-1",
        slotKey: "implement",
        status: "needs-ruling",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(200),
      },
      {
        runId: "ruling-pane-1",
        timestamp: t0 + 400,
        type: "ruling-requested",
        laneId: "default",
        roundId: "step-1",
        slotKey: "implement",
        ruling: {
          target: "demo",
          title: "Implementation of demo, step 1",
          ruling: "/evidence/demo-impl-01-ruling.gbx.md",
          reports: [],
          fixerSide: null,
          questions: [],
          panel: [],
        },
        rulingText: "## Recommendation\n\nOption 1: apply the clean fix first.",
      },
    ]
    for (const [index, event] of initialEvents.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: waitingRun })
  })

  const rulingSection = () =>
    container.querySelector('section[aria-label="Waiting rulings"]')

  const clickRulingButton = async (label: string) => {
    const section = rulingSection()
    assert.ok(section, `expected waiting rulings section for ${label}`)
    const button = [...section.querySelectorAll("button")].find((btn) => {
      const text = btn.textContent?.trim() ?? ""
      return (
        text === label ||
        (text.includes("Ruling document") && text.endsWith(label))
      )
    })
    assert.ok(button, `expected button ${label}`)
    await React.act(async () => {
      button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    })
  }

  // 1. Open ruling document beside a lane renders split layout with separator and no max-h-56 cap.
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "split")
  assert.ok(container.querySelector('[role="separator"]'))
  assert.equal(rulingSection()?.querySelector(".max-h-56"), null)
  assert.match(
    rulingSection()?.textContent ?? "",
    /Option 1: apply the clean fix first\./,
  )
  assert.ok(container.querySelector('[data-lane-id="default"]'))

  // 2. Clicking Hide collapses to compact without separator; clicking Show restores split.
  await clickRulingButton("Hide")
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "compact")
  assert.equal(container.querySelector('[role="separator"]'), null)
  assert.doesNotMatch(
    rulingSection()?.textContent ?? "",
    /Option 1: apply the clean fix first\./,
  )

  await clickRulingButton("Show")
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "split")
  assert.ok(container.querySelector('[role="separator"]'))
  assert.match(
    rulingSection()?.textContent ?? "",
    /Option 1: apply the clean fix first\./,
  )

  // 3. Maximise expands the ruling across the workspace, omits Hide and hides the lane; Escape restores split.
  const maxRulingBtn = container.querySelector(
    'button[aria-label="Maximise ruling demo"]',
  )
  assert.ok(maxRulingBtn)
  await React.act(async () => {
    maxRulingBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "maximized")
  assert.equal(container.querySelector('[data-lane-id="default"]'), null)
  assert.equal(container.querySelector('[role="separator"]'), null)
  assert.ok(container.querySelector('button[aria-label="Restore ruling demo"]'))
  assert.equal(
    [...(rulingSection()?.querySelectorAll("button") ?? [])].some((btn) =>
      btn.textContent?.includes("Hide"),
    ),
    false,
  )

  await React.act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }))
  })
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "split")
  assert.ok(container.querySelector('[data-lane-id="default"]'))

  // 4. Clicking Maximise while the document is hidden automatically displays the document in maximized mode.
  await clickRulingButton("Hide")
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "compact")
  const maxWhileHiddenBtn = container.querySelector(
    'button[aria-label="Maximise ruling demo"]',
  )
  assert.ok(maxWhileHiddenBtn)
  await React.act(async () => {
    maxWhileHiddenBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "maximized")
  assert.match(
    rulingSection()?.textContent ?? "",
    /Option 1: apply the clean fix first\./,
  )

  // 5. Clicking Open implement inside a maximised ruling exits maximisation and focuses the slot.
  await clickRulingButton("Open implement")
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "split")
  const implPane = container.querySelector('[data-slot-key="implement"]')
  assert.ok(implPane)
  assert.equal(implPane.getAttribute("data-focused"), "true")

  // 6. Maximising a slot hides the waiting-ruling banner until Restore / Escape.
  const maxSlotBtn = container.querySelector(
    'button[aria-label="Maximise implement pane"]',
  )
  assert.ok(maxSlotBtn)
  await React.act(async () => {
    maxSlotBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(rulingSection(), null)
  const restoreSlotBtn = container.querySelector(
    'button[aria-label="Restore implement pane"]',
  )
  assert.ok(restoreSlotBtn)
  await React.act(async () => {
    restoreSlotBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "split")

  // 7. Answering a maximised ruling removes the banner and restores the workspace panes.
  const maxAgainBtn = container.querySelector(
    'button[aria-label="Maximise ruling demo"]',
  )
  assert.ok(maxAgainBtn)
  await React.act(async () => {
    maxAgainBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "maximized")
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "ruling-pane-1",
        timestamp: t0 + 500,
        type: "ruling-answered",
        laneId: "default",
        roundId: "step-1",
        target: "demo",
        answered: true,
        summary: "Option 1.",
      } satisfies ViewerEvent,
      "6",
    )
  })
  assert.equal(rulingSection(), null)
  assert.ok(container.querySelector('[data-lane-id="default"]'))

  // 8. A pre-fix ruling with rulingText: null renders in compact mode with no ruling Maximise button.
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "ruling-pane-1",
        timestamp: t0 + 600,
        type: "ruling-requested",
        laneId: "default",
        roundId: "round-2",
        slotKey: null,
        ruling: {
          target: "demo",
          title: "Round 2 of demo",
          ruling: null,
          reports: [],
          fixerSide: null,
          questions: [{ finding: 1, needs: "winner" }],
          panel: ["abx", "otx"],
        },
        rulingText: null,
      } satisfies ViewerEvent,
      "7",
    )
  })
  assert.equal(rulingSection()?.getAttribute("data-ruling-layout"), "compact")
  assert.equal(container.querySelector('[role="separator"]'), null)
  assert.equal(
    container.querySelector('button[aria-label="Maximise ruling demo"]'),
    null,
  )
})

test("renders 20 finished runs inside the History popover, preserves modifier clicks and keeps maximised panes open on Escape", async (t) => {
  const { window, container, latestSource } = await mountViewer(t, "/")
  const t0 = 1_700_001_200_000
  const statuses: ViewerRunEntry["status"][] = [
    "finished",
    "failed",
    "interrupted",
    "disconnected",
  ]

  const finishedRuns: ViewerRunEntry[] = Array.from(
    { length: 20 },
    (_, index) => {
      const n = index + 1
      const status = statuses[index % statuses.length]
      return {
        runId: `hist-${n}`,
        command: `pnpm audit-round file-audit run src/file-${n}.ts`,
        commandKind: "file-audit-run",
        target: `packages/renderer-app/src/components/long-path/file-${n}.ts`,
        title: `File audit of file-${n}.ts`,
        status,
        startedAt: t0 - n * 60_000,
        endedAt: t0 - n * 60_000 + (n + 5) * 1_000,
        waitingRulings: [],
      }
    },
  )

  const globalStream = latestSource("/api/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: finishedRuns })
  })

  // Finished runs stay out of the top header bar and mark the History trigger selected.
  assert.equal(container.querySelectorAll("header [data-run-id]").length, 0)
  const historyTrigger = container.querySelector(
    'button[data-history-trigger="true"]',
  )
  assert.ok(historyTrigger)
  assert.match(historyTrigger.textContent ?? "", /History \(20\)/)
  assert.equal(historyTrigger.getAttribute("data-history-selected"), "true")

  const openHistory = async () => {
    await React.act(async () => {
      historyTrigger.dispatchEvent(
        new window.PointerEvent("pointerdown", {
          button: 0,
          ctrlKey: false,
          bubbles: true,
        }),
      )
    })
  }

  await openHistory()

  const menuLinks = [
    ...window.document.querySelectorAll('a[data-run-id^="hist-"]'),
  ]
  assert.equal(menuLinks.length, 20)
  assert.equal(menuLinks[0]?.getAttribute("data-run-id"), "hist-1")
  assert.equal(menuLinks[0]?.getAttribute("aria-current"), "page")
  assert.match(
    menuLinks[0]?.textContent ?? "",
    /packages\/renderer-app\/src\/components\/long-path\/file-1\.ts/,
  )
  assert.match(
    menuLinks[0]?.textContent ?? "",
    /pnpm audit-round file-audit run src\/file-1\.ts/,
  )
  assert.match(menuLinks[0]?.textContent ?? "", /finished/)
  assert.match(menuLinks[0]?.textContent ?? "", /6 s/)
  assert.equal(menuLinks[1]?.getAttribute("aria-current"), null)

  // Modifier click leaves default link navigation intact and keeps the current route.
  const secondLink = menuLinks[1]
  assert.ok(secondLink)
  const openedUrls: string[] = []
  const originalOpen = window.open
  window.open = ((url?: string | URL) => {
    openedUrls.push(String(url ?? ""))
    return null
  }) as typeof window.open
  let modifierClickEvent!: InstanceType<typeof window.MouseEvent>
  try {
    await React.act(async () => {
      modifierClickEvent = new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        metaKey: true,
      })
      secondLink.dispatchEvent(modifierClickEvent)
    })
  } finally {
    window.open = originalOpen
  }
  assert.equal(modifierClickEvent.defaultPrevented, false)
  assert.equal(openedUrls.length, 1)
  assert.match(openedUrls[0], /\/runs\/hist-2$/)
  assert.equal(window.location.pathname, "/")
  assert.equal(
    MockEventSource.instances.some((source) =>
      source.url.startsWith("/api/runs/hist-2/events"),
    ),
    false,
  )

  // Plain left-click switches to hist-2, opens its stream and closes the popover.
  await openHistory()
  const plainTarget = window.document.querySelector('a[data-run-id="hist-2"]')
  assert.ok(plainTarget)
  await React.act(async () => {
    plainTarget.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  assert.equal(window.location.pathname, "/runs/hist-2")
  assert.equal(window.document.querySelector('a[data-run-id="hist-2"]'), null)

  const hist2Stream = latestSource("/api/runs/hist-2/events")
  await React.act(async () => {
    const events: ViewerEvent[] = [
      {
        runId: "hist-2",
        timestamp: t0 - 120_000,
        type: "run-started",
        command: finishedRuns[1].command,
        commandKind: finishedRuns[1].commandKind,
        target: finishedRuns[1].target,
        title: finishedRuns[1].title,
      },
      {
        runId: "hist-2",
        timestamp: t0 - 119_900,
        type: "lane-updated",
        laneId: "default",
        kind: "default",
        index: 1,
        label: "file-2",
        assistant: "claude",
        model: "claude-opus-4-6",
        effort: "high",
        worktreePath: null,
        status: "finished",
      },
      {
        runId: "hist-2",
        timestamp: t0 - 119_800,
        type: "slot-started",
        laneId: "default",
        roundId: "round-1",
        slotKey: "audit 1",
        phase: "audit",
        assistant: "claude",
        selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      },
      {
        runId: "hist-2",
        timestamp: t0 - 119_700,
        type: "text",
        laneId: "default",
        roundId: "round-1",
        slotKey: "audit 1",
        text: "Audit prose for file-2.",
        clock: clock(100),
      },
      {
        runId: "hist-2",
        timestamp: t0 - 119_600,
        type: "slot-finished",
        laneId: "default",
        roundId: "round-1",
        slotKey: "audit 1",
        status: "finished",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(200),
      },
    ]
    for (const [index, event] of events.entries()) {
      hist2Stream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    hist2Stream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: finishedRuns[1] })
  })

  // Maximise the slot pane, open History and press Escape: closes popover while keeping the pane maximised.
  const maxBtn = container.querySelector(
    'button[aria-label="Maximise audit 1 pane"]',
  )
  assert.ok(maxBtn)
  await React.act(async () => {
    maxBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(
    container.querySelector('button[aria-label="Restore audit 1 pane"]'),
  )

  await openHistory()
  assert.ok(window.document.querySelector('a[data-run-id="hist-1"]'))

  await React.act(async () => {
    window.document.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  assert.equal(window.document.querySelector('a[data-run-id="hist-1"]'), null)
  assert.ok(
    container.querySelector('button[aria-label="Restore audit 1 pane"]'),
  )

  // Second Escape restores the maximised pane.
  await React.act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }))
  })
  assert.equal(
    container.querySelector('button[aria-label="Restore audit 1 pane"]'),
    null,
  )
  assert.ok(
    container.querySelector('button[aria-label="Maximise audit 1 pane"]'),
  )
})

test("renders vet finding headings as h3 elements without folding into preceding ordered lists", async (t) => {
  const { container, latestSource } = await mountViewer(
    t,
    "/runs/vet-headings-1",
  )
  const t0 = 1_700_000_500_000

  const run: ViewerRunEntry = {
    runId: "vet-headings-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Round of demo",
    status: "finished",
    startedAt: t0,
    endedAt: t0 + 1_000,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/vet-headings-1/events")

  const events: ViewerEvent[] = [
    {
      runId: "vet-headings-1",
      timestamp: t0,
      type: "run-started",
      command: run.command,
      commandKind: run.commandKind,
      target: run.target,
      title: run.title,
    },
    {
      runId: "vet-headings-1",
      timestamp: t0 + 50,
      type: "lane-updated",
      laneId: "default",
      kind: "default",
      index: 1,
      label: "demo",
      assistant: "claude",
      model: "claude-opus-4-6",
      effort: "high",
      worktreePath: null,
      status: "finished",
    },
    {
      runId: "vet-headings-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "vet abx",
      phase: "vet",
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/vet.md",
      clock: clock(0),
    },
    {
      runId: "vet-headings-1",
      timestamp: t0 + 200,
      type: "text",
      laneId: "default",
      roundId: "round-1",
      slotKey: "vet abx",
      text: [
        "### 1. [B] Accept",
        "",
        "Grounded.",
        "",
        "### 2. [C] Revise",
        "",
        "Revise the correction:",
        "",
        "1. First item.",
        "2. Second item.",
        "3. Third item.",
        "4. Fourth item.",
        "",
        "### 3. [B] Accept",
        "",
        "Grounded after ordered list.",
      ].join("\n"),
      clock: clock(100),
    },
    {
      runId: "vet-headings-1",
      timestamp: t0 + 300,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "vet abx",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(200),
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [run] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  const vetPane = container.querySelector('[data-slot-key="vet abx"]')
  assert.ok(vetPane)
  const headings = [...vetPane.querySelectorAll(".viewer-markdown h3")].map(
    (heading) => heading.textContent,
  )
  assert.deepEqual(headings, [
    "1. [B] Accept",
    "2. [C] Revise",
    "3. [B] Accept",
  ])
  const lists = vetPane.querySelectorAll(".viewer-markdown ol")
  assert.equal(lists.length, 1)
  assert.equal(lists[0].querySelectorAll("li").length, 4)
})
