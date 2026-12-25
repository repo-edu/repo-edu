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
  SSE_EVENT_EARLIER_RUN_END,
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

function clock(
  slotMs: number,
  spanLabel = "round",
  runMs = slotMs,
  spanMs = slotMs,
): SlotClock {
  return { slotMs, spanLabel, spanMs, runMs }
}

async function mountViewer(
  t: { after: (fn: () => Promise<void> | void) => void },
  initialPath = "/",
  options: {
    readonly writeText?: (text: string) => Promise<void>
    readonly fetch?: typeof globalThis.fetch
  } = {},
) {
  MockEventSource.instances = []
  const copied: string[] = []
  const window = new Window({ url: `http://127.0.0.1:4317${initialPath}` })

  // happy-dom has no layout engine. Tests signal a size change on the element.
  class MockResizeObserver {
    private readonly targets = new Set<Element>()

    constructor(private readonly notify: () => void) {}

    observe(target: Element) {
      this.targets.add(target)
      target.addEventListener("resize", this.notify)
    }

    unobserve(target: Element) {
      target.removeEventListener("resize", this.notify)
      this.targets.delete(target)
    }

    disconnect() {
      for (const target of this.targets) this.unobserve(target)
    }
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
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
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
  if (options.fetch !== undefined) {
    Object.defineProperty(window, "fetch", {
      configurable: true,
      value: options.fetch,
    })
  }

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
  assert.match(
    container.querySelector('[data-run-id="seed-1"]')?.textContent ?? "",
    /^running\s*fix-lock$/,
  )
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
      continues: [],
    },
    {
      runId: "seed-1",
      timestamp: t0 + 100,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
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
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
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
      phases: [
        {
          slotKey: "implement 1",
          phase: "implement",
          assistant: "claude",
          model: "claude-opus-4-6",
          effort: "high",
          source: "audit-round seed-try coders",
        },
      ],
      stopAfter: false,
    },
    {
      runId: "seed-1",
      timestamp: t0 + 600,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      phase: "implement",
      auditor: null,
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
      stopAfter: false,
    },
    {
      runId: "seed-1",
      timestamp: t0 + 2_100,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "vet abx",
      phase: "vet",
      auditor: null,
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
      auditor: null,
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
      phases: [
        {
          slotKey: "implement 2",
          phase: "implement",
          assistant: "codex",
          model: "gpt-5.4",
          effort: "high",
          source: "audit-round seed-try coders",
        },
      ],
      stopAfter: false,
    },
    {
      runId: "seed-1",
      timestamp: t0 + 2_300,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "build-2-3",
      slotKey: "implement 2",
      phase: "implement",
      auditor: null,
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

  assert.equal(container.querySelector("main h1")?.textContent, seedRun.title)

  // Both coder lane columns and both parallel vetters inside chain-1 render simultaneously.
  const lane1 = container.querySelector('[data-lane-id="chain-1"]')
  const lane2 = container.querySelector('[data-lane-id="chain-2"]')
  assert.ok(lane1 && lane2)
  const coderHeader = lane1.querySelector("div")
  assert.ok(coderHeader)
  assert.equal(coderHeader.querySelector("h2")?.textContent, "Coder 1")
  assert.match(coderHeader.textContent ?? "", /claude claude-opus-4-6 high/)
  assert.match(coderHeader.textContent ?? "", /ctx 24k \(12%\)/)
  assert.match(coderHeader.textContent ?? "", /repo-edu-try-fix-lock-1/)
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
  assert.equal(
    vetAbxPane.querySelector('[data-item-kind="tool"] span')?.textContent,
    "0 s",
  )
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
  assert.ok(lane1RoundButtons.includes("build 1 (abh)"))
  assert.ok(lane1RoundButtons.includes("R1"))
  assert.ok(!lane1RoundButtons.includes("R2"))
  const build1Button = lane1.querySelector(
    'button[data-phase-pill="build-1-1::implement 1"]',
  )
  assert.ok(
    build1Button,
    "expected folded build 1 button in lane 1 history strip",
  )
  assert.equal(build1Button.textContent?.trim(), "build 1 (abh)")
  await React.act(async () => {
    build1Button.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(lane1.textContent ?? "", /Earlier build prose on coder 1\./)
  assert.equal(lane1.querySelector('nav [aria-label="Phases"]'), null)
  assert.equal(
    lane1.querySelectorAll('button[data-phase-pill="build-1-1::implement 1"]')
      .length,
    1,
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
        auditor: null,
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

  // The accent and element indicator follow the selection between the live tab and the closed History menu.
  const historyTrigger = container.querySelector(
    'button[data-history-trigger="true"]',
  )
  assert.ok(historyTrigger)
  const liveTab = container.querySelector('a[data-run-id="seed-1"]')
  assert.ok(liveTab)
  assert.ok(liveTab.classList.contains("border-primary"))
  assert.ok(liveTab.classList.contains("bg-selection"))
  assert.ok(historyTrigger.classList.contains("border-transparent"))
  assert.ok(historyTrigger.classList.contains("text-muted-foreground"))
  assert.equal(historyTrigger.getAttribute("data-history-selected-index"), null)
  assert.equal(historyTrigger.querySelector("[data-status]"), null)
  assert.match(historyTrigger.textContent ?? "", /History \(1\)/)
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
  assert.ok(historyTrigger.classList.contains("border-primary"))
  assert.ok(historyTrigger.classList.contains("bg-selection"))
  assert.equal(historyTrigger.getAttribute("data-history-selected-index"), "1")
  assert.equal(
    historyTrigger
      .querySelector('[data-status="finished"]')
      ?.getAttribute("data-dot-only"),
    "true",
  )
  assert.match(historyTrigger.textContent ?? "", /History.*#1\/1/)
  assert.match(
    historyTrigger.getAttribute("title") ?? "",
    /Viewing History #1 of 1/,
  )
  assert.match(
    historyTrigger.getAttribute("title") ?? "",
    /Planning round of demo/,
  )

  await React.act(async () => {
    liveTab.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  assert.equal(window.location.pathname, "/runs/seed-1")
  assert.ok(historyTrigger.classList.contains("border-transparent"))
  assert.ok(historyTrigger.classList.contains("text-muted-foreground"))
  assert.equal(historyTrigger.className.includes("bg-selection"), false)
  assert.equal(historyTrigger.getAttribute("data-history-selected-index"), null)
  assert.equal(historyTrigger.querySelector("[data-status]"), null)
  assert.match(historyTrigger.textContent ?? "", /History \(1\)/)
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
      continues: [],
    },
    {
      runId: "fa-1",
      timestamp: t0 + 50,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "round-1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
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
      auditor: 1,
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
      auditor: 1,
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
        continues: [],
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
        roundId: null,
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
        auditor: null,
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
  })
  // While replay is in progress, time since the recorded event is not live work.
  const runBar = container.querySelector("main > div")
  assert.ok(runBar)
  assert.equal(
    runBar.querySelector('[title="Assistant time"]')?.textContent,
    "ai 3 s",
  )
  await React.act(async () => {
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: disconnectedRun })
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: disconnectedRun })
  })

  assert.equal(runStream.closed, true)
  assert.match(
    container.textContent ?? "",
    /Partial audit prose before SIGKILL\./,
  )
  assert.ok(runBar.querySelector('[data-status="disconnected"]'))
  assert.equal(
    runBar.querySelector('[title="Assistant time"]')?.textContent,
    "ai 3 s",
  )
  const defaultLane = container.querySelector('[data-lane-id="default"]')
  assert.ok(defaultLane)
  assert.equal(defaultLane.querySelector("h2"), null)
  const auditPane = container.querySelector('[data-slot-key="audit"]')
  assert.ok(auditPane)
  assert.ok(auditPane.querySelector('[data-status="disconnected"]'))
})

test("the run bar keeps the latest seed name when a batch disconnects during setup", async (t) => {
  const { container, latestSource } = await mountViewer(t, "/runs/batch")
  const stream = latestSource("/api/runs/batch/events")
  const target = "Build · fix-lock (up to 3 seeds)"
  const batch = {
    runId: "batch",
    command: "audit-round file-audit build next 3",
    commandKind: "file-audit-build",
    target,
    title: target,
  }
  const run: ViewerRunEntry = {
    ...batch,
    status: "running",
    startedAt: 1_700_000_000_000,
    endedAt: null,
    waitingRulings: [],
  }
  const section = {
    type: "notice",
    runId: run.runId,
    level: "section",
    laneId: null,
    roundId: null,
    slotKey: null,
  } as const
  const heading = () => container.querySelector("main h1")?.textContent
  await React.act(async () => {
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [run] })
    stream.emitMessage(SSE_EVENT_VIEWER_EVENT, {
      ...batch,
      type: "run-started",
      timestamp: run.startedAt,
      continues: [],
    } satisfies ViewerEvent)
    stream.emitMessage(SSE_EVENT_VIEWER_EVENT, {
      ...section,
      timestamp: run.startedAt + 1,
      text: "Seed 1 of 3: fix-lock",
    } satisfies ViewerEvent)
    stream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })
  assert.equal(heading(), "Seed 1 of 3: fix-lock")

  const second = "Seed 2 of 3: repository-examination-source-context"
  await React.act(async () => {
    stream.emitMessage(SSE_EVENT_VIEWER_EVENT, {
      ...section,
      timestamp: run.startedAt + 2,
      text: second,
    } satisfies ViewerEvent)
    stream.emitMessage(SSE_EVENT_VIEWER_EVENT, {
      ...section,
      timestamp: run.startedAt + 3,
      level: "info",
      text: "Preparing worktrees",
    } satisfies ViewerEvent)
  })
  assert.equal(heading(), second)
  assert.doesNotMatch(
    container.querySelector("main")?.textContent ?? "",
    /fix-lock/,
  )
  assert.ok(
    container
      .querySelector('[data-run-id="batch"]')
      ?.textContent?.includes(target),
  )

  await React.act(async () => {
    stream.emitMessage(SSE_EVENT_RUN_END, {
      run: { ...run, status: "disconnected", endedAt: run.startedAt + 4 },
    })
  })
  assert.ok(container.querySelector('main [data-status="disconnected"]'))
  assert.equal(heading(), second)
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
      | "building"
      | "auditing"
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
    { laneId: "chain-6", index: 6, status: "building" },
    { laneId: "chain-7", index: 7, status: "auditing" },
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
        continues: [],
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
          roundId: null,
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
      "8",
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
  assert.equal(laneStatus("chain-6"), "building")
  assert.equal(laneStatus("chain-7"), "auditing")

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
      "9",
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
      "10",
    )
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: interruptedRun })
  })

  assert.equal(laneStatus("chain-1"), "interrupted")
  assert.equal(laneStatus("chain-2"), "interrupted")
  assert.equal(laneStatus("chain-3"), "interrupted")
  assert.equal(laneStatus("chain-4"), "finished")
  assert.equal(laneStatus("chain-5"), "failed")
  assert.equal(laneStatus("chain-6"), "interrupted")
  assert.equal(laneStatus("chain-7"), "interrupted")
})

test("keeps the clock in the run bar while the active tab shows only status and target during a ruling wait", async (t) => {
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
        continues: [],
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

  const tabText = () =>
    container.querySelector('[data-run-id="ruling-1"]')?.textContent ?? ""
  const runHeader = container.querySelector("main > div")
  assert.match(tabText(), /^awaiting ruling\s*demo$/)
  assert.match(runHeader?.textContent ?? "", /5 s/)

  await React.act(async () => {
    t.mock.timers.tick(3_000)
  })

  assert.match(tabText(), /^awaiting ruling\s*demo$/)
  assert.match(runHeader?.textContent ?? "", /8 s/)
  assert.equal(
    runHeader?.querySelector('[title="Assistant time"]')?.textContent,
    "ai 0 s",
  )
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
        continues: [],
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
      continues: [],
    },
    {
      runId: "prefix-1",
      timestamp: t0 + 50,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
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
      auditor: null,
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
      auditor: null,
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

  // The unified run bar and lane highlight as awaiting ruling while completed phase pills and panes stay finished.
  const runBar = container.querySelector("main > div")
  assert.ok(runBar)
  assert.ok(runBar.className.includes("bg-warning-muted/40"))
  assert.equal(
    runBar.querySelector("[data-status]")?.getAttribute("data-status"),
    "awaiting-ruling",
  )
  const lane = container.querySelector('[data-lane-id="default"]')
  assert.ok(lane)
  assert.equal(lane.querySelector("h2"), null)
  assert.equal(lane.querySelector("nav"), null)
  assert.equal(lane.getAttribute("data-awaiting-ruling"), "true")
  assert.ok(lane.className.includes("ring-warning/60"))

  const runStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(runStrip)
  assert.equal(
    runStrip
      .querySelector('button[data-round-pill="round-1"]')
      ?.getAttribute("data-awaiting-ruling"),
    "true",
  )
  assert.equal(
    runStrip
      .querySelector('button[data-phase-pill="round-1::audit"]')
      ?.textContent?.trim(),
    "audit (gbx)",
  )
  assert.equal(
    runStrip
      .querySelector('button[data-phase-pill="round-1::rebut"]')
      ?.textContent?.trim(),
    "rebut (gbx)",
  )

  const auditPillDot = runStrip.querySelector(
    '[data-phase-pill="round-1::audit"] span',
  )
  const rebutPillDot = runStrip.querySelector(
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
      continues: [],
    },
    {
      runId: "scroll-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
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
      auditor: null,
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
        auditor: null,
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
        auditor: null,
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
      continues: [],
    },
    // Lane 1: fresh build 1 followed by chain round 1 (R1), plus a newly opened empty round 2 (no slots yet).
    {
      runId: "round-labels",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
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
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "codex",
      model: "gpt-5.4",
      effort: "high",
      worktreePath: "/tmp/try-2",
      status: "in-progress",
    },
    // Lane 3: one visible round (R2) plus a second round with no phase groups yet (shows R2 and omits empty R3).
    {
      runId: "round-labels",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-3",
      roundId: null,
      kind: "chain",
      index: 3,
      label: "Coder 3",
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
      phases: [
        {
          slotKey: "implement 1",
          phase: "implement",
          assistant: "claude",
          model: "claude-opus-4-6",
          effort: "high",
          source: "audit-round seed-try coders",
        },
      ],
      stopAfter: false,
    },
    {
      runId: "round-labels",
      timestamp: t0 + 120,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "build-1-1",
      slotKey: "implement 1",
      phase: "implement",
      auditor: null,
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
      stopAfter: false,
    },
    {
      runId: "round-labels",
      timestamp: t0 + 220,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-2",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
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
      stopAfter: false,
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
      stopAfter: false,
    },
    {
      runId: "round-labels",
      timestamp: t0 + 320,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "chain-2-round-4",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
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
      stopAfter: false,
    },
    {
      runId: "round-labels",
      timestamp: t0 + 420,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "chain-2-round-5",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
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
      stopAfter: false,
    },
    {
      runId: "round-labels",
      timestamp: t0 + 520,
      type: "slot-started",
      laneId: "chain-3",
      roundId: "chain-3-round-6",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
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
      stopAfter: false,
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
    return [...lane.querySelectorAll("nav button[data-round-pill]")].map(
      (btn) => btn.textContent?.trim() ?? "",
    )
  }

  // Lane 1 shows folded build 1 and R1, omitting the empty round 2.
  assert.deepEqual(roundStripLabels("chain-1"), ["build 1 (abh)", "R1"])

  // Lane 2 shows R2 as its first visible round followed by R3, and switching to R2 displays round 2's fix prose.
  assert.deepEqual(roundStripLabels("chain-2"), ["R2", "R3"])
  const lane2 = container.querySelector('[data-lane-id="chain-2"]')
  assert.ok(lane2)
  assert.match(lane2.textContent ?? "", /Round 3 audit prose\./)
  const r2Button = [
    ...lane2.querySelectorAll("nav button[data-round-pill]"),
  ].find((btn) => btn.textContent?.trim() === "R2")
  assert.ok(r2Button)
  await React.act(async () => {
    r2Button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(lane2.textContent ?? "", /Continued round 2 fix prose\./)

  // Lane 3 has one round with phase groups (plus one empty round), so R2 shows from the first round and empty R3 stays omitted.
  assert.deepEqual(roundStripLabels("chain-3"), ["R2"])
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
      continues: [],
    },
    {
      runId: "sticky-ui",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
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
      phases: slots.map((slot) => ({
        slotKey: slot.slotKey,
        phase: slot.phase,
        assistant: "gemini" as const,
        model: "gemini-4-neon",
        effort: "xhigh",
        source: "settings",
      })),
      stopAfter: false,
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
          auditor: (() => {
            const m = /^(?:audit|vet|rebut|rule) (\d+)\b/.exec(slot.slotKey)
            return m ? Number(m[1]) : null
          })(),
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
    const button = [...container.querySelectorAll("nav button")].find(
      (btn) => btn.textContent?.trim() === label,
    )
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
  await clickRound("build 1 (gbx)")
  assert.match(container.textContent ?? "", /Build 1 implement prose\./)
  assert.equal(container.querySelector('nav [aria-label="Phases"]'), null)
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
        continues: [],
      },
      {
        runId: "ruling-pane-1",
        timestamp: t0 + 50,
        type: "lane-updated",
        laneId: "default",
        roundId: null,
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
        auditor: null,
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

  // The first finished run is selected by default, so History shows the active selection indicator.
  assert.equal(container.querySelectorAll("header [data-run-id]").length, 0)
  const watchedNav = container.querySelector('nav[aria-label="Watched runs"]')
  assert.ok(watchedNav)
  assert.equal(watchedNav.textContent?.trim(), "")
  assert.equal(
    watchedNav.querySelector('button[data-history-trigger="true"]'),
    null,
  )
  const historyTrigger = container.querySelector(
    'button[data-history-trigger="true"]',
  )
  assert.ok(historyTrigger)
  assert.ok(historyTrigger.classList.contains("border-primary"))
  assert.ok(historyTrigger.classList.contains("bg-selection"))
  assert.equal(historyTrigger.getAttribute("data-history-selected-index"), "1")
  assert.equal(
    historyTrigger
      .querySelector('[data-status="finished"]')
      ?.getAttribute("data-dot-only"),
    "true",
  )
  assert.match(historyTrigger.textContent ?? "", /History.*#1\/20/)

  const openHistory = async () => {
    await React.act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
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

  assert.equal(historyTrigger.getAttribute("data-state"), "open")
  assert.ok(historyTrigger.classList.contains("border-primary"))
  const menuContent = window.document.querySelector('[role="menu"]')
  assert.equal(menuContent?.getAttribute("data-align"), "end")

  const menuLinks = [
    ...window.document.querySelectorAll('a[data-run-id^="hist-"]'),
  ]
  assert.equal(menuLinks.length, 20)
  assert.equal(menuLinks[0]?.getAttribute("data-run-id"), "hist-1")
  assert.equal(menuLinks[0]?.getAttribute("aria-current"), "page")
  assert.equal(
    menuLinks[0]?.querySelector('[data-history-index="1"]')?.textContent,
    "#1",
  )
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
  assert.equal(
    menuLinks[1]?.querySelector('[data-history-index="2"]')?.textContent,
    "#2",
  )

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

  // Plain left-click switches to hist-2, updates the closed History button, opens its stream and closes the popover.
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
  assert.equal(historyTrigger.getAttribute("data-history-selected-index"), "2")
  assert.equal(
    historyTrigger
      .querySelector('[data-status="failed"]')
      ?.getAttribute("data-dot-only"),
    "true",
  )
  assert.match(historyTrigger.textContent ?? "", /History.*#2\/20/)
  assert.match(
    historyTrigger.getAttribute("title") ?? "",
    /Viewing History #2 of 20/,
  )
  assert.match(
    historyTrigger.getAttribute("title") ?? "",
    /File audit of file-2\.ts/,
  )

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
        continues: [],
      },
      {
        runId: "hist-2",
        timestamp: t0 - 119_900,
        type: "lane-updated",
        laneId: "default",
        roundId: "round-1",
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
        auditor: 1,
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
      continues: [],
    },
    {
      runId: "vet-headings-1",
      timestamp: t0 + 50,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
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
      auditor: null,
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

test("unifies single-lane headers, deduplicates target chips, restores headers when converging arrives and keeps phase badges out of lane headers", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/single-1",
  )
  const t0 = 1_700_002_000_000

  const singleRun: ViewerRunEntry = {
    runId: "single-1",
    command: "pnpm audit-round run models-effort-filter",
    commandKind: "run",
    target: "models-effort-filter",
    title: "Run of models-effort-filter",
    status: "finished",
    startedAt: t0,
    endedAt: t0 + 12_000,
    waitingRulings: [],
  }
  const runNextFileRun: ViewerRunEntry = {
    runId: "single-2",
    command: "pnpm audit-round file-audit run next",
    commandKind: "file-audit-run",
    target: "next",
    title: "File audit (next)",
    status: "finished",
    startedAt: t0 - 30_000,
    endedAt: t0 - 20_000,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/single-1/events")
  const events: ViewerEvent[] = [
    {
      runId: "single-1",
      timestamp: t0,
      type: "run-started",
      command: singleRun.command,
      commandKind: singleRun.commandKind,
      target: singleRun.target,
      title: singleRun.title,
      continues: [],
    },
    {
      runId: "single-1",
      timestamp: t0 + 50,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
      kind: "default",
      index: 1,
      label: "models-effort-filter",
      assistant: "claude",
      model: "claude-opus-4-6",
      effort: "high",
      worktreePath: null,
      status: "finished",
    },
    {
      runId: "single-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 2_945_675),
    },
    {
      runId: "single-1",
      timestamp: t0 + 4_100,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(4_000, "round", 2_949_675),
    },
    {
      runId: "single-1",
      timestamp: t0 + 4_200,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 2_949_675),
    },
    {
      runId: "single-1",
      timestamp: t0 + 124_434,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(120_234, "round", 3_069_909),
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, {
      runs: [singleRun, runNextFileRun],
    })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: singleRun })
  })

  // Single default lane collapses its lane header into the unified run bar and deduplicates target + command.
  const runBar = container.querySelector("main > div")
  assert.ok(runBar)
  const heading = runBar.querySelector("h1")
  assert.equal(heading?.textContent, "Run of models-effort-filter")
  assert.equal(
    heading?.getAttribute("title"),
    "pnpm audit-round run models-effort-filter",
  )
  assert.doesNotMatch(
    runBar.textContent ?? "",
    /pnpm audit-round run models-effort-filter/,
  )
  assert.equal(
    (runBar.textContent ?? "").match(/models-effort-filter/g)?.length,
    1,
  )
  assert.match(runBar.textContent ?? "", /claude claude-opus-4-6 high/)
  const assistantClock = () =>
    runBar.querySelector('[title="Assistant time"]')?.textContent
  assert.equal(assistantClock(), "ai 51:09 min")
  const slotClock = container.querySelector(
    'section[data-slot-key="fix"] [data-slot-clock]',
  )
  assert.equal(slotClock?.textContent?.trim(), "2:00 min")
  assert.equal(
    slotClock?.getAttribute("title"),
    "round 2:00 min · run 51:09 min",
  )
  const wallClock = runBar.querySelector('[title="Wall-clock duration"]')
  assert.equal(wallClock?.textContent?.trim(), "12 s")
  assert.equal(container.querySelector('[data-lane-id="default"] h2'), null)

  // When a converging phase arrives, the lane header restores and shows no phase badge while converging renders without a header row.
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "single-1",
        timestamp: t0 + 7_000,
        type: "slot-started",
        laneId: null,
        roundId: "round-1",
        slotKey: "merge",
        phase: "merge",
        auditor: null,
        assistant: "codex",
        selection: { model: "gpt-5.4", effort: "high", tag: "obh" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      } satisfies ViewerEvent,
      "6",
    )
  })
  assert.equal(assistantClock(), "ai 51:09 min")
  const laneHeader = container.querySelector('[data-lane-id="default"] > div')
  assert.ok(laneHeader)
  assert.equal(laneHeader.querySelector("h2")?.textContent, singleRun.target)
  assert.match(laneHeader.textContent ?? "", /claude claude-opus-4-6 high/)
  const convergingPane = container.querySelector(
    '[data-lane-id="__converging__"]',
  )
  assert.ok(convergingPane)
  assert.equal(convergingPane.querySelector("h2"), null)
  assert.equal(
    convergingPane.querySelector('[data-lane-clock="__converging__"]'),
    null,
  )
  assert.ok(
    convergingPane.querySelector('button[data-phase-pill="round-1::merge"]'),
  )
  assert.doesNotMatch(laneHeader.textContent ?? "", /fix \(gbx\)/)

  // Pinning the lane to an earlier phase (`audit`) reveals Follow latest in the run bar without adding a phase badge to the lane header.
  const auditPill = container.querySelector(
    '[data-lane-id="default"] button[data-phase-pill="round-1::audit"]',
  )
  assert.ok(auditPill)
  await React.act(async () => {
    auditPill.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.doesNotMatch(laneHeader.textContent ?? "", /fix \(gbx\)/)

  const followLatestBtn = [...runBar.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followLatestBtn)
  await React.act(async () => {
    followLatestBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.doesNotMatch(laneHeader.textContent ?? "", /fix \(gbx\)/)

  // Switching to a single-auditor `file-audit run next` run shows the selected file path once in the unified bar.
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
  const runNextLink = window.document.querySelector('a[data-run-id="single-2"]')
  assert.ok(runNextLink)
  await React.act(async () => {
    runNextLink.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  const run2Stream = latestSource("/api/runs/single-2/events")
  await React.act(async () => {
    run2Stream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "single-2",
        timestamp: t0 - 30_000,
        type: "run-started",
        command: runNextFileRun.command,
        commandKind: runNextFileRun.commandKind,
        target: runNextFileRun.target,
        title: runNextFileRun.title,
        continues: [],
      } satisfies ViewerEvent,
      "0",
    )
    run2Stream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "single-2",
        timestamp: t0 - 29_900,
        type: "lane-updated",
        laneId: "default",
        roundId: "round-1",
        kind: "default",
        index: 1,
        label: "tools/audit-round-ui/src/client/RunView.tsx",
        assistant: "claude",
        model: "claude-opus-4-6",
        effort: "high",
        worktreePath: null,
        status: "finished",
      } satisfies ViewerEvent,
      "1",
    )
    run2Stream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "single-2",
        timestamp: t0 - 29_800,
        type: "slot-started",
        laneId: "default",
        roundId: "round-1",
        slotKey: "audit",
        phase: "audit",
        auditor: null,
        assistant: "claude",
        selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      } satisfies ViewerEvent,
      "2",
    )
    run2Stream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, {
      run: runNextFileRun,
    })
  })
  const run2Bar = container.querySelector("main > div")
  assert.ok(run2Bar)
  assert.equal(run2Bar.querySelector("h1")?.textContent, "File audit (next)")
  assert.equal(
    run2Bar.querySelector("h1")?.getAttribute("title"),
    runNextFileRun.command,
  )
  assert.equal(
    (run2Bar.textContent ?? "").match(
      /tools\/audit-round-ui\/src\/client\/RunView\.tsx/g,
    )?.length,
    1,
  )
  assert.equal(container.querySelector('[data-lane-id="default"] h2'), null)
})

test("folds single-phase rounds onto round buttons from the first round while keeping multi-phase and parallel rounds unfolded", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/fold-1",
  )
  const t0 = 1_700_002_100_000

  const multiRoundRun: ViewerRunEntry = {
    runId: "fold-1",
    command: "pnpm audit-round run models-effort-filter",
    commandKind: "run",
    target: "models-effort-filter",
    title: "Run of models-effort-filter",
    status: "finished",
    startedAt: t0,
    endedAt: t0 + 10_000,
    waitingRulings: [],
  }
  const singleRoundRun: ViewerRunEntry = {
    runId: "fold-single",
    command: "pnpm audit-round close models-effort-filter",
    commandKind: "close",
    target: "models-effort-filter",
    title: "Close of models-effort-filter",
    status: "finished",
    startedAt: t0 - 20_000,
    endedAt: t0 - 15_000,
    waitingRulings: [],
  }

  const planned = (
    phase: "audit" | "vet" | "fix" | "implement" | "close",
    slotKey: string,
  ) => ({
    slotKey,
    phase,
    assistant: "gemini" as const,
    model: "gemini-4-neon",
    effort: "xhigh",
    source: "settings",
  })

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/fold-1/events")
  const events: ViewerEvent[] = [
    {
      runId: "fold-1",
      timestamp: t0,
      type: "run-started",
      command: multiRoundRun.command,
      commandKind: multiRoundRun.commandKind,
      target: multiRoundRun.target,
      title: multiRoundRun.title,
      continues: [],
    },
    {
      runId: "fold-1",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
      kind: "default",
      index: 1,
      label: "models-effort-filter",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "finished",
    },
    // Multi-phase widening round W1 with audit + fix.
    {
      runId: "fold-1",
      timestamp: t0 + 100,
      type: "round-started",
      laneId: "default",
      roundId: "w1",
      name: "Round",
      title: "Widening round 1",
      label: "W1",
      target: "models-effort-filter",
      spanLabel: "W1",
      openingNote: null,
      logPath: "/tmp/w1.log",
      markdownPath: "/tmp/w1.md",
      phases: [planned("audit", "audit"), planned("fix", "fix")],
      stopAfter: false,
    },
    {
      runId: "fold-1",
      timestamp: t0 + 110,
      type: "slot-started",
      laneId: "default",
      roundId: "w1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 120,
      type: "text",
      laneId: "default",
      roundId: "w1",
      slotKey: "audit",
      text: "W1 audit prose.",
      clock: clock(10),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 130,
      type: "slot-finished",
      laneId: "default",
      roundId: "w1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(20),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 140,
      type: "slot-started",
      laneId: "default",
      roundId: "w1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 150,
      type: "text",
      laneId: "default",
      roundId: "w1",
      slotKey: "fix",
      text: "W1 fix prose.",
      clock: clock(10),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 160,
      type: "slot-finished",
      laneId: "default",
      roundId: "w1",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(20),
    },
    // Multi-phase detailing round D1 with audit + fix (verifies manual phase retention across folded rounds).
    {
      runId: "fold-1",
      timestamp: t0 + 200,
      type: "round-started",
      laneId: "default",
      roundId: "d1",
      name: "Round",
      title: "Detailing round 1",
      label: "D1",
      target: "models-effort-filter",
      spanLabel: "D1",
      openingNote: null,
      logPath: "/tmp/d1.log",
      markdownPath: "/tmp/d1.md",
      phases: [planned("audit", "audit"), planned("fix", "fix")],
      stopAfter: false,
    },
    {
      runId: "fold-1",
      timestamp: t0 + 210,
      type: "slot-started",
      laneId: "default",
      roundId: "d1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "xhigh", tag: "obx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 220,
      type: "text",
      laneId: "default",
      roundId: "d1",
      slotKey: "audit",
      text: "D1 audit prose.",
      clock: clock(10),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 230,
      type: "slot-finished",
      laneId: "default",
      roundId: "d1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(20),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 240,
      type: "slot-started",
      laneId: "default",
      roundId: "d1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 250,
      type: "text",
      laneId: "default",
      roundId: "d1",
      slotKey: "fix",
      text: "D1 fix prose.",
      clock: clock(10),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 260,
      type: "slot-finished",
      laneId: "default",
      roundId: "d1",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(20),
    },
    // Single-phase plan step S1 (folds onto round button).
    {
      runId: "fold-1",
      timestamp: t0 + 300,
      type: "round-started",
      laneId: "default",
      roundId: "step-1",
      name: "Implement",
      title: "Step 1",
      label: "S1",
      target: "models-effort-filter",
      spanLabel: "S1",
      openingNote: null,
      logPath: "/tmp/s1.log",
      markdownPath: "/tmp/s1.md",
      phases: [planned("implement", "implement")],
      stopAfter: false,
    },
    {
      runId: "fold-1",
      timestamp: t0 + 310,
      type: "slot-started",
      laneId: "default",
      roundId: "step-1",
      slotKey: "implement",
      phase: "implement",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 320,
      type: "text",
      laneId: "default",
      roundId: "step-1",
      slotKey: "implement",
      text: "Step 1 implement prose.",
      clock: clock(10),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 330,
      type: "slot-finished",
      laneId: "default",
      roundId: "step-1",
      slotKey: "implement",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(20),
    },
    // Untagged single-phase step S2 (folds without empty parentheses).
    {
      runId: "fold-1",
      timestamp: t0 + 350,
      type: "round-started",
      laneId: "default",
      roundId: "step-2",
      name: "Implement",
      title: "Step 2",
      label: "S2",
      target: "models-effort-filter",
      spanLabel: "S2",
      openingNote: null,
      logPath: "/tmp/s2.log",
      markdownPath: "/tmp/s2.md",
      phases: [planned("implement", "implement")],
      stopAfter: false,
    },
    {
      runId: "fold-1",
      timestamp: t0 + 360,
      type: "slot-started",
      laneId: "default",
      roundId: "step-2",
      slotKey: "implement",
      phase: "implement",
      auditor: null,
      assistant: null,
      selection: null,
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 370,
      type: "slot-finished",
      laneId: "default",
      roundId: "step-2",
      slotKey: "implement",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    },
    // Audit round R1 with 2 planned phases where only audit has started (must NOT fold).
    {
      runId: "fold-1",
      timestamp: t0 + 400,
      type: "round-started",
      laneId: "default",
      roundId: "r1",
      name: "Round",
      title: "Impl round 1",
      label: "R1",
      target: "models-effort-filter",
      spanLabel: "R1",
      openingNote: null,
      logPath: "/tmp/r1.log",
      markdownPath: "/tmp/r1.md",
      phases: [planned("audit", "audit"), planned("vet", "vet abx")],
      stopAfter: false,
    },
    {
      runId: "fold-1",
      timestamp: t0 + 410,
      type: "slot-started",
      laneId: "default",
      roundId: "r1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 420,
      type: "slot-finished",
      laneId: "default",
      roundId: "r1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    },
    // Round with 1 planned phase but 2 parallel sibling slots (must NOT fold).
    {
      runId: "fold-1",
      timestamp: t0 + 450,
      type: "round-started",
      laneId: "default",
      roundId: "par-1",
      name: "Round",
      title: "Parallel vet round",
      label: "P1",
      target: "models-effort-filter",
      spanLabel: "P1",
      openingNote: null,
      logPath: "/tmp/p1.log",
      markdownPath: "/tmp/p1.md",
      phases: [planned("vet", "vet abx")],
      stopAfter: false,
    },
    {
      runId: "fold-1",
      timestamp: t0 + 460,
      type: "slot-started",
      laneId: "default",
      roundId: "par-1",
      slotKey: "vet abx",
      phase: "vet",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 465,
      type: "slot-started",
      laneId: "default",
      roundId: "par-1",
      slotKey: "vet gbx",
      phase: "vet",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    // Single-phase close round (folds onto round button; selected by default as latest).
    {
      runId: "fold-1",
      timestamp: t0 + 500,
      type: "round-started",
      laneId: "default",
      roundId: "close-1",
      name: "Close",
      title: "Close",
      label: "close",
      target: "models-effort-filter",
      spanLabel: "close",
      openingNote: null,
      logPath: "/tmp/close.log",
      markdownPath: "/tmp/close.md",
      phases: [planned("close", "close")],
      stopAfter: false,
    },
    {
      runId: "fold-1",
      timestamp: t0 + 510,
      type: "slot-started",
      laneId: "default",
      roundId: "close-1",
      slotKey: "close",
      phase: "close",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 520,
      type: "text",
      laneId: "default",
      roundId: "close-1",
      slotKey: "close",
      text: "Close summary prose.",
      clock: clock(10),
    },
    {
      runId: "fold-1",
      timestamp: t0 + 530,
      type: "slot-finished",
      laneId: "default",
      roundId: "close-1",
      slotKey: "close",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(20),
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, {
      runs: [multiRoundRun, singleRoundRun],
    })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: multiRoundRun })
  })

  const lane = container.querySelector('[data-lane-id="default"]')
  assert.ok(lane)
  assert.equal(lane.querySelector("nav"), null)
  const nav = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(nav)

  // The selected single-phase close round needs no separate phase row.
  assert.equal(nav.querySelector('[aria-label="Phases"]'), null)
  const stripButtons = [...nav.querySelectorAll("button")].map((btn) =>
    btn.textContent?.trim(),
  )
  assert.deepEqual(stripButtons, [
    "W1",
    "D1",
    "S1 (gbx)",
    "S2",
    "R1",
    "P1",
    "close (gbx)",
  ])
  const closeBtn = nav.querySelector('button[data-phase-pill="close-1::close"]')
  assert.ok(closeBtn)
  assert.equal(closeBtn.getAttribute("aria-pressed"), "true")
  assert.ok(closeBtn.querySelector("span")?.className.includes("bg-success"))
  const s1Btn = nav.querySelector('button[data-phase-pill="step-1::implement"]')
  assert.ok(s1Btn)
  assert.equal(s1Btn.textContent?.trim(), "S1 (gbx)")
  const s2Btn = nav.querySelector('button[data-phase-pill="step-2::implement"]')
  assert.ok(s2Btn)
  assert.equal(s2Btn.textContent?.trim(), "S2")

  // Selecting folded S1 keeps the phase row hidden.
  await React.act(async () => {
    s1Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(nav.querySelector('[aria-label="Phases"]'), null)
  assert.match(lane.textContent ?? "", /Step 1 implement prose\./)

  // R1 has several planned phases. The audit gets its own row from the start.
  const findNavBtn = (text: string) => {
    const button = [...nav.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === text,
    )
    assert.ok(button, `expected nav button ${text}`)
    return button
  }
  await React.act(async () => {
    findNavBtn("R1").dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(
    nav
      .querySelector(
        '[aria-label="Phases"] button[data-phase-pill="r1::audit"]',
      )
      ?.textContent?.trim(),
    "audit (abx)",
  )

  // P1 shows parallel vet slots together on the phase row.
  await React.act(async () => {
    findNavBtn("P1").dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(
    nav
      .querySelector(
        '[aria-label="Phases"] button[data-phase-pill="par-1::vet"]',
      )
      ?.textContent?.trim(),
    "vet (abx gbx)",
  )

  // Selecting audit on W1, visiting folded close (gbx) and then switching to D1 preserves manual audit selection.
  await React.act(async () => {
    findNavBtn("W1").dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  const w1Audit = nav.querySelector('button[data-phase-pill="w1::audit"]')
  assert.ok(w1Audit)
  await React.act(async () => {
    w1Audit.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(lane.textContent ?? "", /W1 audit prose\./)

  await React.act(async () => {
    findNavBtn("close (gbx)").dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(lane.textContent ?? "", /Close summary prose\./)

  await React.act(async () => {
    findNavBtn("D1").dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(lane.textContent ?? "", /D1 audit prose\./)

  // Single-round run with one planned phase folds onto its round button in the run strip and omits the lane's inner strip.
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
  const singleLink = window.document.querySelector(
    'a[data-run-id="fold-single"]',
  )
  assert.ok(singleLink)
  await React.act(async () => {
    singleLink.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  const singleStream = latestSource("/api/runs/fold-single/events")
  await React.act(async () => {
    const singleEvents: ViewerEvent[] = [
      {
        runId: "fold-single",
        timestamp: t0 - 20_000,
        type: "run-started",
        command: singleRoundRun.command,
        commandKind: singleRoundRun.commandKind,
        target: singleRoundRun.target,
        title: singleRoundRun.title,
        continues: [],
      },
      {
        runId: "fold-single",
        timestamp: t0 - 19_900,
        type: "lane-updated",
        laneId: "default",
        roundId: null,
        kind: "default",
        index: 1,
        label: "models-effort-filter",
        assistant: null,
        model: null,
        effort: null,
        worktreePath: null,
        status: "finished",
      },
      {
        runId: "fold-single",
        timestamp: t0 - 19_800,
        type: "round-started",
        laneId: "default",
        roundId: "close-only",
        name: "Close",
        title: "Close",
        label: "close",
        target: "models-effort-filter",
        spanLabel: "close",
        openingNote: null,
        logPath: "/tmp/close-only.log",
        markdownPath: "/tmp/close-only.md",
        phases: [planned("close", "close")],
        stopAfter: false,
      },
      {
        runId: "fold-single",
        timestamp: t0 - 19_700,
        type: "slot-started",
        laneId: "default",
        roundId: "close-only",
        slotKey: "close",
        phase: "close",
        auditor: null,
        assistant: "gemini",
        selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      },
    ]
    for (const [index, event] of singleEvents.entries()) {
      singleStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    singleStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, {
      run: singleRoundRun,
    })
  })
  assert.equal(container.querySelector('[data-lane-id="default"] nav'), null)
  const singleNav = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(singleNav)
  assert.equal(singleNav.querySelector('[aria-label="Phases"]'), null)
  const singleButtons = [...singleNav.querySelectorAll("button")].map((btn) =>
    btn.textContent?.trim(),
  )
  assert.deepEqual(singleButtons, ["close (gbx)"])
  const closeOnlyBtn = singleNav.querySelector(
    'button[data-round-pill="close-only"][data-phase-pill="close-only::close"]',
  )
  assert.ok(closeOnlyBtn)
  assert.equal(closeOnlyBtn.textContent?.trim(), "close (gbx)")
})

test("omits slotKey on single unmaximised panes, keeps it on parallel and maximised panes and omits token totals while keeping ctx and compaction", async (t) => {
  const t0 = 1_700_002_200_000
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: t0 + 500 })
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/slot-chrome-1",
  )

  const run: ViewerRunEntry = {
    runId: "slot-chrome-1",
    command: "pnpm audit-round file-audit run src/app.ts",
    commandKind: "file-audit-run",
    target: "src/app.ts",
    title: "File audit of src/app.ts",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/slot-chrome-1/events")
  const events: ViewerEvent[] = [
    {
      runId: "slot-chrome-1",
      timestamp: t0,
      type: "run-started",
      command: run.command,
      commandKind: run.commandKind,
      target: run.target,
      title: run.title,
      continues: [],
    },
    {
      runId: "slot-chrome-1",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "round-1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "in-progress",
    },
    {
      runId: "slot-chrome-1",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "round-1",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    },
    // Auditor 1 single slot with context, compaction and tokens events.
    {
      runId: "slot-chrome-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "slot-chrome-1",
      timestamp: t0 + 200,
      type: "context",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit 1",
      context: { tokens: 42_000, window: 200_000 },
      clock: clock(100),
    },
    {
      runId: "slot-chrome-1",
      timestamp: t0 + 250,
      type: "compaction",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit 1",
      count: 2,
      clock: clock(150),
    },
    {
      runId: "slot-chrome-1",
      timestamp: t0 + 500,
      type: "tokens",
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit 1",
      models: [
        {
          model: "claude-opus-4-6",
          input: 40_385_600,
          cached: 37_731_900,
          output: 288_600,
        },
      ],
      clock: clock(2_000),
    },
    // Auditor 2 parallel sibling vet slots.
    {
      runId: "slot-chrome-1",
      timestamp: t0 + 400,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "round-1",
      slotKey: "vet abx",
      phase: "vet",
      auditor: 2,
      assistant: "claude",
      selection: { model: "claude-opus-4-6", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "slot-chrome-1",
      timestamp: t0 + 410,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "round-1",
      slotKey: "vet gbx",
      phase: "vet",
      auditor: 2,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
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

  // The lane keeps the clock. Context and compaction belong to the phase.
  assert.doesNotMatch(container.textContent ?? "", /cached /)
  assert.doesNotMatch(container.textContent ?? "", /40385\.6k/)

  const lane1Header = container.querySelector(
    '[data-lane-id="auditor-1"] > div',
  )
  assert.ok(lane1Header)
  assert.equal(lane1Header.querySelector("h2")?.textContent, "Audit lane 1")
  assert.doesNotMatch(lane1Header.textContent ?? "", /ctx/)
  assert.equal(
    lane1Header
      .querySelector('[data-lane-clock="auditor-1"]')
      ?.textContent?.trim(),
    "2 s",
  )

  // Single unmaximised slot omits its visible slotKey heading while preserving DOM attributes, ctx and compaction.
  const audit1Section = container.querySelector(
    'section[data-slot-key="audit 1"]',
  )
  assert.ok(audit1Section)
  assert.equal(audit1Section.getAttribute("aria-label"), "Slot audit 1")
  const audit1Header = audit1Section.querySelector("header")
  assert.ok(audit1Header)
  assert.doesNotMatch(audit1Header.textContent ?? "", /audit 1/)
  assert.match(audit1Header.textContent ?? "", /ctx 42k \(21%\)/)
  assert.match(audit1Header.textContent ?? "", /compacted ×2/)

  // Parallel sibling panes keep their visible slotKey headings.
  const vetAbxHeader = container.querySelector(
    'section[data-slot-key="vet abx"] header',
  )
  const vetGbxHeader = container.querySelector(
    'section[data-slot-key="vet gbx"] header',
  )
  assert.match(vetAbxHeader?.textContent ?? "", /vet abx/)
  assert.match(vetGbxHeader?.textContent ?? "", /vet gbx/)

  // Maximising the single slot restores its visible slotKey heading; restoring hides it again.
  const maxBtn = audit1Section.querySelector(
    'button[aria-label="Maximise audit 1 pane"]',
  )
  assert.ok(maxBtn)
  await React.act(async () => {
    maxBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const maximizedHeader = container.querySelector(
    'section[data-slot-key="audit 1"] header',
  )
  assert.match(maximizedHeader?.textContent ?? "", /audit 1/)

  const restoreBtn = container.querySelector(
    'button[aria-label="Restore audit 1 pane"]',
  )
  assert.ok(restoreBtn)
  await React.act(async () => {
    restoreBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const restoredHeader = container.querySelector(
    'section[data-slot-key="audit 1"] header',
  )
  assert.doesNotMatch(restoredHeader?.textContent ?? "", /audit 1/)
})

test("RulingBanner renders per-finding source and panel badges when a merged entry splits across different panels", async (t) => {
  const { container, latestSource } = await mountViewer(t, "/runs/fa-split-1")
  const t0 = 1_700_000_000_000

  const faRun: ViewerRunEntry = {
    runId: "fa-split-1",
    command: "audit-round file-audit run src/app.ts",
    commandKind: "file-audit-run",
    target: "file-app.ts-12345",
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
  const runStream = latestSource("/api/runs/fa-split-1/events")

  const events: ViewerEvent[] = [
    {
      runId: "fa-split-1",
      timestamp: t0,
      type: "run-started",
      command: faRun.command,
      commandKind: faRun.commandKind,
      target: faRun.target,
      title: faRun.title,
      continues: [],
    },
    {
      runId: "fa-split-1",
      timestamp: t0 + 100,
      type: "ruling-requested",
      laneId: null,
      roundId: "round-1",
      slotKey: null,
      ruling: {
        target: "file-app.ts-12345",
        title: "File audit of src/app.ts (round 1)",
        ruling: null,
        reports: ["/evidence/merge.md"],
        fixerSide: "neither",
        questions: [
          {
            finding: 1,
            source: { auditor: 1, finding: 2 },
            needs: "winner",
            panel: ["obx"],
          },
          {
            finding: 1,
            source: { auditor: 2, finding: 1 },
            needs: "winner",
            panel: ["abx"],
          },
          { finding: 1, needs: "choice" },
        ],
        panel: ["obx", "abx"],
      },
      rulingText: null,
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

  const banner = container.querySelector(
    '[data-ruling-target="file-app.ts-12345"]',
  )
  assert.ok(banner)
  assert.match(
    banner.textContent ?? "",
    /#1 \[auditor 1 #2\] \(needs winner; panel: obx\)/,
  )
  assert.match(
    banner.textContent ?? "",
    /#1 \[auditor 2 #1\] \(needs winner; panel: abx\)/,
  )
  assert.match(banner.textContent ?? "", /#1 \(needs choice\)/)
})

test("stacks Level-2 parallel audit, vet, rebut and rule panes inside seed-try chain columns before chain merge, chain fix and converging try-report", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/seed-parallel-ui",
  )
  const t0 = 1_700_000_900_000
  const runEntry: ViewerRunEntry = {
    runId: "seed-parallel-ui",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/seed-parallel-ui/events")

  const events: ViewerEvent[] = [
    {
      runId: "seed-parallel-ui",
      timestamp: t0,
      type: "run-started",
      command: runEntry.command,
      commandKind: runEntry.commandKind,
      target: runEntry.target,
      title: runEntry.title,
      continues: [],
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "high",
      worktreePath: "/tmp/repo-edu-try-demo-1",
      status: "in-progress",
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-2",
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      worktreePath: "/tmp/repo-edu-try-demo-2",
      status: "in-progress",
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 50,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      name: "Audit round",
      title: "Chain 1 round 1",
      label: "R1",
      target: "try-demo-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1-r1.log",
      markdownPath: "/tmp/c1-r1.md",
      phases: [],
      stopAfter: false,
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      phaseGroupKey: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/evidence/c1-audit-1.md",
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 110,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "audit 1",
      text: "Claude audit 1 prose.",
      clock: clock(10, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 120,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      phaseGroupKey: "audit",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "high", tag: "gbh" },
      mode: "fresh",
      reportPath: "/evidence/c1-audit-2.md",
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 130,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "audit 2",
      text: "Gemini audit 2 prose.",
      clock: clock(10, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 200,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(100, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 210,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "audit 2",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(90, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 300,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "rebut 1",
      phase: "rebut",
      auditor: 1,
      phaseGroupKey: "rebut",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/evidence/c1-rebut-1.md",
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 310,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "rebut 2",
      phase: "rebut",
      auditor: 2,
      phaseGroupKey: "rebut",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "high", tag: "gbh" },
      mode: "fresh",
      reportPath: "/evidence/c1-rebut-2.md",
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 400,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "merge",
      phase: "merge",
      auditor: null,
      phaseGroupKey: "merge",
      assistant: "codex",
      selection: { model: "gpt-5.6-sol", effort: "high", tag: "obh" },
      mode: "fresh",
      reportPath: "/evidence/c1-merge.md",
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 410,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "merge",
      text: "Chain 1 merge summary.",
      clock: clock(10, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 450,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "merge",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(50, "chain 1"),
    },
    {
      runId: "seed-parallel-ui",
      timestamp: t0 + 500,
      type: "ruling-requested",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: null,
      ruling: {
        target: "try-demo-1",
        title: "Chain 1 round 1",
        ruling: null,
        reports: ["/evidence/c1-merge.md", "/evidence/c1-audit-2.md"],
        fixerSide: "neither",
        questions: [{ finding: 1, needs: "choice" }],
        panel: ["abh", "gbh"],
      },
      rulingText: null,
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [runEntry] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: runEntry })
  })

  const lane1 = container.querySelector('[data-lane-id="chain-1"]')
  const lane2 = container.querySelector('[data-lane-id="chain-2"]')
  assert.ok(lane1 && lane2)
  assert.equal(
    lane1
      .querySelector('button[data-phase-pill="chain-1-r1::audit"]')
      ?.textContent?.trim(),
    "audit (abh gbh)",
  )
  assert.equal(
    lane1
      .querySelector('button[data-phase-pill="chain-1-r1::rebut"]')
      ?.textContent?.trim(),
    "rebut (abh gbh)",
  )
  assert.equal(
    lane1
      .querySelector('button[data-phase-pill="chain-1-r1::merge"]')
      ?.textContent?.trim(),
    "merge (obh)",
  )

  // Clicking the report link for audit 2 switches chain-1 to the stacked `audit` group and renders both audit panes with headers.
  const audit2Link = container.querySelector(
    'button[data-report-link="/evidence/c1-audit-2.md"]',
  )
  assert.ok(audit2Link)
  await React.act(async () => {
    audit2Link.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const audit1Pane = lane1.querySelector('section[data-slot-key="audit 1"]')
  const audit2Pane = lane1.querySelector('section[data-slot-key="audit 2"]')
  assert.ok(audit1Pane && audit2Pane)
  assert.equal(audit2Pane.getAttribute("data-focused"), "true")
  assert.match(audit1Pane.querySelector("header")?.textContent ?? "", /audit 1/)
  assert.match(audit2Pane.querySelector("header")?.textContent ?? "", /audit 2/)
  assert.match(audit1Pane.textContent ?? "", /Claude audit 1 prose\./)
  assert.match(audit2Pane.textContent ?? "", /Gemini audit 2 prose\./)
})

test("shows the merge and fix total below parallel auditors and keeps the hidden default lane's notices", async (t) => {
  const t0 = 1_700_000_950_000
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: t0 + 125_000 })
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/std-parallel-ui",
  )
  const runEntry: ViewerRunEntry = {
    runId: "std-parallel-ui",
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
  const runStream = latestSource("/api/runs/std-parallel-ui/events")

  const events: ViewerEvent[] = [
    {
      runId: "std-parallel-ui",
      timestamp: t0,
      type: "run-started",
      command: runEntry.command,
      commandKind: runEntry.commandKind,
      target: runEntry.target,
      title: runEntry.title,
      continues: [],
    },
    {
      runId: "std-parallel-ui",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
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
      runId: "std-parallel-ui",
      timestamp: t0 + 15,
      type: "notice",
      laneId: "default",
      roundId: null,
      slotKey: null,
      level: "info",
      text: "Opening parallel round for demo.",
    },
    {
      runId: "std-parallel-ui",
      timestamp: t0 + 20,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "r1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      worktreePath: null,
      status: "finished",
    },
    {
      runId: "std-parallel-ui",
      timestamp: t0 + 20,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "r1",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "high",
      worktreePath: null,
      status: "finished",
    },
    {
      runId: "std-parallel-ui",
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      phaseGroupKey: "audit 1",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/evidence/a1.md",
      clock: clock(0),
    },
    {
      runId: "std-parallel-ui",
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      phaseGroupKey: "audit 2",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "high", tag: "gbh" },
      mode: "fresh",
      reportPath: "/evidence/a2.md",
      clock: clock(0),
    },
    {
      runId: "std-parallel-ui",
      timestamp: t0 + 60_000,
      type: "slot-started",
      laneId: null,
      roundId: "r1",
      slotKey: "merge",
      phase: "merge",
      auditor: null,
      phaseGroupKey: "merge",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: "/evidence/merge.md",
      clock: clock(0, "round", 60_000, 60_000),
    },
    {
      runId: "std-parallel-ui",
      timestamp: t0 + 90_500,
      type: "slot-finished",
      laneId: null,
      roundId: "r1",
      slotKey: "merge",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(30_500, "round", 90_500, 90_500),
    },
    {
      runId: "std-parallel-ui",
      timestamp: t0 + 90_500,
      type: "slot-started",
      laneId: null,
      roundId: "r1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "high", tag: "obh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 90_500, 90_500),
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [runEntry] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: runEntry })
  })

  assert.equal(container.querySelector('[data-lane-id="default"]'), null)
  assert.ok(container.querySelector('[data-lane-id="auditor-1"]'))
  assert.ok(container.querySelector('[data-lane-id="auditor-2"]'))
  const phases = container.querySelector(
    '[data-lane-id="__converging__"] [aria-label="Phases"]',
  )
  assert.ok(phases)
  const total = () => phases.querySelector("[data-phase-clock]")?.textContent
  assert.equal(total(), "total 1:05 min")
  assert.equal(container.querySelectorAll("[data-phase-clock]").length, 1)
  assert.equal(
    container.querySelector("[data-round-clock]")?.textContent,
    "round 2:05 min",
  )

  // Selecting the finished merge leaves the running fix in the total.
  const merge = phases.querySelector('button[data-phase-pill="r1::merge"]')
  assert.ok(merge)
  await React.act(async () => {
    merge.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    t.mock.timers.tick(1_000)
  })
  assert.equal(merge.getAttribute("aria-pressed"), "true")
  assert.equal(total(), "total 1:06 min")

  // Notice emitted onto the hidden placeholder default lane remains accessible in Run log.
  const runLogBtn = [...container.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("Run log (1)"),
  )
  assert.ok(runLogBtn)
  await React.act(async () => {
    runLogBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(container.textContent ?? "", /Opening parallel round for demo\./)
})

test("audit lane keeps its heading while the phase chip and pane identify the selected model across rounds", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/run-history-auditor",
  )
  const t0 = 1_700_000_980_000
  const runEntry: ViewerRunEntry = {
    runId: "run-history-auditor",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/run-history-auditor/events")

  const events: ViewerEvent[] = [
    {
      runId: "run-history-auditor",
      timestamp: t0,
      type: "run-started",
      command: runEntry.command,
      commandKind: runEntry.commandKind,
      target: runEntry.target,
      title: runEntry.title,
      continues: [],
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "r-plan",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: null,
      status: "finished",
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 15,
      type: "round-started",
      laneId: null,
      roundId: "r-plan",
      name: "Audit round",
      title: "Planning audit of demo",
      label: "detail R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/evidence/r-plan.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 20,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r-plan",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      phaseGroupKey: "audit 1",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/plan-audit-1.md",
      clock: clock(0),
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 30,
      type: "text",
      laneId: "auditor-1",
      roundId: "r-plan",
      slotKey: "audit 1",
      text: "Claude planning audit prose.",
      clock: clock(10),
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 40,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r-plan",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: "finished",
      tokens: [],
      clock: clock(20),
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 50,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r-plan",
      slotKey: "vet 1 otx",
      phase: "vet",
      auditor: 1,
      phaseGroupKey: "vet",
      assistant: "codex",
      selection: { model: "gpt-6-sol", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/evidence/plan-vet-1.md",
      clock: clock(0),
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 60,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r-plan",
      slotKey: "vet 1 otx",
      status: "finished",
      reason: null,
      outcome: "finished",
      tokens: [],
      clock: clock(10),
    },
    // Later implementation round reuses auditor-1 with Gemini as auditor 1.
    {
      runId: "run-history-auditor",
      timestamp: t0 + 100,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "r-impl",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 105,
      type: "round-started",
      laneId: null,
      roundId: "r-impl",
      name: "Audit round",
      title: "Implementation audit of demo",
      label: "S1 R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/evidence/r-impl.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 110,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r-impl",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      phaseGroupKey: "audit 1",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/impl-audit-1.md",
      clock: clock(0),
    },
    {
      runId: "run-history-auditor",
      timestamp: t0 + 120,
      type: "text",
      laneId: "auditor-1",
      roundId: "r-impl",
      slotKey: "audit 1",
      text: "Gemini implementation audit prose.",
      clock: clock(10),
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [runEntry] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: runEntry })
  })

  const assertPhase = (chip: string, model: RegExp) => {
    const lane = container.querySelector('[data-lane-id="auditor-1"]')
    assert.ok(lane)
    const header = lane.querySelector("div")
    assert.ok(header)
    assert.equal(header.querySelector("h2")?.textContent, "Audit lane 1")
    assert.doesNotMatch(header.textContent ?? "", /claude|gemini|codex|xhigh/)
    const strip = lane.querySelector(
      'nav[aria-label="Phase history for Audit lane 1"]',
    )
    assert.ok(strip)
    assert.equal(
      strip.querySelector('[aria-pressed="true"]')?.textContent?.trim(),
      chip,
    )
    assert.match(lane.querySelector("section header")?.textContent ?? "", model)
  }
  assertPhase("audit 1 (gbx)", /gemini gemini-4-neon xhigh/)

  // The earlier round opens on the vetter while the audit chip still identifies the auditor.
  const planRoundBtn = [
    ...container.querySelectorAll('nav[data-strip-scope="run"] button'),
  ].find((btn) => btn.textContent?.trim() === "detail R1")
  assert.ok(planRoundBtn)
  await React.act(async () => {
    planRoundBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assertPhase("vet (otx)", /codex gpt-6-sol xhigh/)

  const planAuditBtn = container.querySelector(
    'button[data-phase-pill="r-plan::audit 1"]',
  )
  assert.ok(planAuditBtn)
  assert.equal(planAuditBtn.textContent?.trim(), "audit 1 (abx)")
  await React.act(async () => {
    planAuditBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assertPhase("audit 1 (abx)", /claude claude-opus-5 xhigh/)
  assert.match(container.textContent ?? "", /Claude planning audit prose\./)

  // Following latest restores the implementation audit.
  const runBar = container.querySelector("main > div")
  assert.ok(runBar)
  const followLatestBtn = [...runBar.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followLatestBtn)
  await React.act(async () => {
    followLatestBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assertPhase("audit 1 (gbx)", /gemini gemini-4-neon xhigh/)
})

test("lists parallel rounds and steps in one run strip, shows only the shown round's panes and keeps per-round auditor facts, clocks and context", async (t) => {
  const t0 = 1_700_003_000_000
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: t0 + 440 })
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/mixed-ui-1",
  )
  const liveRun: ViewerRunEntry = {
    runId: "mixed-ui-1",
    command: "pnpm audit-round run stopped-parallel-rounds",
    commandKind: "run",
    target: "stopped-parallel-rounds",
    title: "Run of stopped-parallel-rounds",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const planned = (phase: "implement", slotKey: string) => ({
    slotKey,
    phase,
    assistant: "gemini" as const,
    model: "gemini-4-neon",
    effort: "xhigh",
    source: "settings",
  })

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/mixed-ui-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  // First emit detail R1 (two Claude auditors + merge) and the opening lane update of detail R2 BEFORE detail R2's round-started.
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
      kind: "default",
      index: 1,
      label: "stopped-parallel-rounds",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "in-progress",
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 20,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "d1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 21,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "d1",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "claude",
      model: "claude-fable-5-2",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 30,
      type: "round-started",
      laneId: null,
      roundId: "d1",
      name: "Audit round",
      title: "Detailing round 1",
      label: "detail R1",
      target: liveRun.target,
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/d1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 40,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "d1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 63_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 45,
      type: "context",
      laneId: "auditor-1",
      roundId: "d1",
      slotKey: "audit 1",
      context: { tokens: 106_000, window: 200_000 },
      clock: clock(63_000, "round", 63_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 50,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "d1",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(63_000, "round", 63_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 55,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "d1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 81_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 60,
      type: "context",
      laneId: "auditor-2",
      roundId: "d1",
      slotKey: "audit 2",
      context: { tokens: 124_000, window: 200_000 },
      clock: clock(81_000, "round", 81_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 65,
      type: "slot-finished",
      laneId: "auditor-2",
      roundId: "d1",
      slotKey: "audit 2",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(81_000, "round", 81_000),
    })
    // Outcome update for auditor-2 replaces model and clears effort to null.
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 70,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "d1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: null,
      status: "finished",
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 71,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "d1",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "claude",
      model: "claude-fable-5-3",
      effort: null,
      worktreePath: null,
      status: "finished",
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 75,
      type: "slot-started",
      laneId: null,
      roundId: "d1",
      slotKey: "merge",
      phase: "merge",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 90_000),
    })
    // Opening lane update for detail R2 (with Codex on auditor-2) arrives before detail R2's round-started.
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 90,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "d2",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "codex",
      model: "gpt-6.2-astra",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  // The next round's opening lane update leaves the shown round and its phase details intact.
  const audit2Details = () =>
    container.querySelector('section[data-slot-key="audit 2"] header')
      ?.textContent ?? ""
  const a2HeaderBefore = container.querySelector(
    '[data-lane-id="auditor-2"] > div',
  )
  assert.ok(a2HeaderBefore)
  assert.equal(a2HeaderBefore.querySelector("h2")?.textContent, "Audit lane 2")
  assert.doesNotMatch(a2HeaderBefore.textContent ?? "", /claude|codex|ctx/)
  assert.equal(
    a2HeaderBefore.querySelector("[data-status]")?.getAttribute("data-status"),
    "finished",
  )
  assert.equal(
    a2HeaderBefore
      .querySelector('[data-lane-clock="auditor-2"]')
      ?.textContent?.trim(),
    "1:21 min",
  )
  assert.match(audit2Details(), /claude claude-fable-5-2 xhigh/)
  assert.match(audit2Details(), /ctx 124k \(62%\)/)

  // Now emit detail R2, S1, S2 and 3-auditor S1-2 R1 with merge.
  await React.act(async () => {
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 95,
      type: "slot-finished",
      laneId: null,
      roundId: "d1",
      slotKey: "merge",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(9_000, "round", 90_000, 90_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 100,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "d2",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: null,
      status: "finished",
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 105,
      type: "round-started",
      laneId: null,
      roundId: "d2",
      name: "Audit round",
      title: "Detailing round 2",
      label: "detail R2",
      target: liveRun.target,
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/d2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 110,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "d2",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 110_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 111,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "d2",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 112_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 115,
      type: "context",
      laneId: "auditor-2",
      roundId: "d2",
      slotKey: "audit 2",
      context: { tokens: 30_000, window: 100_000 },
      clock: clock(12_000, "round", 122_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 116,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "d2",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10_000, "round", 120_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 117,
      type: "slot-finished",
      laneId: "auditor-2",
      roundId: "d2",
      slotKey: "audit 2",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(12_000, "round", 122_000),
    })
    for (const [roundId, label, prose, offset] of [
      ["s1", "S1", "Step 1 work.", 200],
      ["s2", "S2", "Step 2 work.", 300],
    ] as const) {
      emit({
        runId: "mixed-ui-1",
        timestamp: t0 + offset,
        type: "round-started",
        laneId: "default",
        roundId,
        name: "Implement",
        title: `Step ${label}`,
        label,
        target: liveRun.target,
        spanLabel: label,
        openingNote: null,
        logPath: `/tmp/${roundId}.log`,
        markdownPath: null,
        phases: [planned("implement", "implement")],
        stopAfter: false,
      })
      emit({
        runId: "mixed-ui-1",
        timestamp: t0 + offset + 10,
        type: "slot-started",
        laneId: "default",
        roundId,
        slotKey: "implement",
        phase: "implement",
        auditor: null,
        assistant: "gemini",
        selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0, label, 130_000 + offset),
      })
      emit({
        runId: "mixed-ui-1",
        timestamp: t0 + offset + 20,
        type: "text",
        laneId: "default",
        roundId,
        slotKey: "implement",
        text: prose,
        clock: clock(10, label, 130_010 + offset),
      })
      emit({
        runId: "mixed-ui-1",
        timestamp: t0 + offset + 30,
        type: "slot-finished",
        laneId: "default",
        roundId,
        slotKey: "implement",
        status: "finished",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(20, label, 130_020 + offset),
      })
    }
    // 3-auditor S1-2 R1 + merge.
    for (const [idx, assistant, model] of [
      [1, "claude", "claude-opus-5"],
      [2, "codex", "gpt-6.2-astra"],
      [3, "gemini", "gemini-4-neon"],
    ] as const) {
      emit({
        runId: "mixed-ui-1",
        timestamp: t0 + 400 + idx,
        type: "lane-updated",
        laneId: `auditor-${idx}`,
        roundId: "impl-r1",
        kind: "auditor",
        index: idx,
        label: `Auditor ${idx}`,
        assistant,
        model,
        effort: "xhigh",
        worktreePath: null,
        status: "finished",
      })
    }
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 410,
      type: "round-started",
      laneId: null,
      roundId: "impl-r1",
      name: "Audit round",
      title: "Implementation audit 1",
      label: "S1-2 R1",
      target: liveRun.target,
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/impl-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    for (const idx of [1, 2, 3]) {
      emit({
        runId: "mixed-ui-1",
        timestamp: t0 + 420 + idx,
        type: "slot-started",
        laneId: `auditor-${idx}`,
        roundId: "impl-r1",
        slotKey: `audit ${idx}`,
        phase: "audit",
        auditor: null,
        assistant: "gemini",
        selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0, "round", 200_000),
      })
      emit({
        runId: "mixed-ui-1",
        timestamp: t0 + 430 + idx,
        type: "slot-finished",
        laneId: `auditor-${idx}`,
        roundId: "impl-r1",
        slotKey: `audit ${idx}`,
        status: "finished",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(10, "round", 200_010),
      })
    }
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 440,
      type: "slot-started",
      laneId: null,
      roundId: "impl-r1",
      slotKey: "merge",
      phase: "merge",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", 3_599_000, 120_000),
    })
  })

  const runStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(runStrip)
  assert.deepEqual(
    [...runStrip.querySelectorAll("button")].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["detail R1", "detail R2", "S1 (gbx)", "S2 (gbx)", "S1-2 R1"],
  )

  const viewport = runStrip.querySelector(".overflow-x-auto")
  assert.ok(viewport)
  assert.equal(viewport.querySelector("[data-round-clock]"), null)
  const scroll = t.mock.method(
    window.HTMLButtonElement.prototype,
    "scrollIntoView",
  )
  const checkVisibleRound = (roundId: string) => {
    const round = viewport.querySelector(`button[data-round-pill="${roundId}"]`)
    assert.ok(round)
    scroll.mock.resetCalls()
    viewport.dispatchEvent(new window.Event("resize"))
    assert.equal(scroll.mock.callCount(), 1)
    assert.equal(scroll.mock.calls[0].this, round)
  }
  checkVisibleRound("impl-r1")

  // Untouched, the newest round S1-2 R1 shows 3 auditor columns + merge and no default column.
  const runBar = container.querySelector("main > div")
  assert.ok(runBar)
  const assistantClock = () =>
    runBar.querySelector('[title="Assistant time"]')?.textContent
  assert.equal(assistantClock(), "ai 59:59 min")
  assert.ok(container.querySelector('[data-lane-id="auditor-1"]'))
  assert.ok(container.querySelector('[data-lane-id="auditor-2"]'))
  assert.ok(container.querySelector('[data-lane-id="auditor-3"]'))
  const implConverging = container.querySelector(
    '[data-lane-id="__converging__"]',
  )
  assert.ok(implConverging)
  assert.equal(implConverging.querySelector("h2"), null)
  assert.equal(
    implConverging.querySelector('[data-lane-clock="__converging__"]'),
    null,
  )
  assert.equal(
    runStrip.querySelector('[data-round-clock="impl-r1"]')?.textContent?.trim(),
    "round 2:00 min",
  )
  assert.equal(container.querySelector('[data-lane-id="default"]'), null)

  // Choosing S2 shows one full-width default pane and no auditor column or merge.
  const s2Btn = runStrip.querySelector('button[data-round-pill="s2"]')
  assert.ok(s2Btn)
  await React.act(async () => {
    s2Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  checkVisibleRound("s2")
  assert.ok(container.querySelector('[data-lane-id="default"]'))
  assert.equal(container.querySelector('[data-lane-id="default"] h2'), null)
  assert.equal(container.querySelector('[data-lane-id="auditor-1"]'), null)
  assert.equal(container.querySelector('[data-lane-id="auditor-2"]'), null)
  assert.equal(container.querySelector('[data-lane-id="auditor-3"]'), null)
  assert.equal(container.querySelector('[data-lane-id="__converging__"]'), null)
  assert.match(container.textContent ?? "", /Step 2 work\./)
  assert.equal(assistantClock(), "ai 59:59 min")
  assert.equal(
    runStrip.querySelector('[data-round-clock="s2"]')?.textContent?.trim(),
    "S2 0 s",
  )
  await React.act(async () => {
    t.mock.timers.tick(1_000)
  })
  assert.equal(assistantClock(), "ai 1:00 h")
  assert.equal(
    runStrip.querySelector('[data-round-clock="s2"]')?.textContent?.trim(),
    "S2 0 s",
  )

  // Lane status and time follow the round. The phase shows its own model and context.
  const d2Btn = runStrip.querySelector('button[data-round-pill="d2"]')
  assert.ok(d2Btn)
  await React.act(async () => {
    d2Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const d2A2Header = container.querySelector('[data-lane-id="auditor-2"] > div')
  assert.match(audit2Details(), /codex gpt-6\.2-astra xhigh/)
  assert.equal(
    d2A2Header?.querySelector("[data-status]")?.getAttribute("data-status"),
    "in-progress",
  )
  const d2A2Clock = d2A2Header?.querySelector('[data-lane-clock="auditor-2"]')
  assert.equal(d2A2Clock?.textContent?.trim(), "12 s")
  assert.equal(
    d2A2Clock?.getAttribute("title"),
    "Lane assistant time in this round",
  )
  assert.equal(
    runStrip.querySelector('[data-round-clock="d2"]')?.textContent?.trim(),
    "round 12 s",
  )
  assert.match(audit2Details(), /ctx 30k \(30%\)/)
  assert.equal(container.querySelector('[data-lane-id="auditor-3"]'), null)
  assert.equal(container.querySelector('[data-lane-id="__converging__"]'), null)

  const d1Btn = runStrip.querySelector('button[data-round-pill="d1"]')
  assert.ok(d1Btn)
  await React.act(async () => {
    d1Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const d1A2Header = container.querySelector('[data-lane-id="auditor-2"] > div')
  assert.match(audit2Details(), /claude claude-fable-5-2 xhigh/)
  assert.equal(
    d1A2Header?.querySelector("[data-status]")?.getAttribute("data-status"),
    "finished",
  )
  assert.equal(
    d1A2Header
      ?.querySelector('[data-lane-clock="auditor-2"]')
      ?.textContent?.trim(),
    "1:21 min",
  )
  assert.equal(
    runStrip.querySelector('[data-round-clock="d1"]')?.textContent?.trim(),
    "round 1:30 min",
  )
  assert.match(audit2Details(), /ctx 124k \(62%\)/)

  // Return to live, then a later round with fewer auditors (2 auditors) shows only those 2 columns.
  const followBtn = [...runBar.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followBtn)
  await React.act(async () => {
    followBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  checkVisibleRound("impl-r1")
  await React.act(async () => {
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 490,
      type: "slot-finished",
      laneId: null,
      roundId: "impl-r1",
      slotKey: "merge",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(1_000, "round", 3_600_000, 121_000),
    })
    emit({
      runId: "mixed-ui-1",
      timestamp: t0 + 500,
      type: "round-started",
      laneId: null,
      roundId: "impl-r2",
      name: "Audit round",
      title: "Implementation audit 2",
      label: "S1-2 R2",
      target: liveRun.target,
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/impl-r2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    for (const idx of [1, 2]) {
      emit({
        runId: "mixed-ui-1",
        timestamp: t0 + 510 + idx,
        type: "slot-started",
        laneId: `auditor-${idx}`,
        roundId: "impl-r2",
        slotKey: `audit ${idx}`,
        phase: "audit",
        auditor: null,
        assistant: "claude",
        selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0, "round", 7_093_309),
      })
    }
  })
  assert.ok(container.querySelector('[data-lane-id="auditor-1"]'))
  assert.ok(container.querySelector('[data-lane-id="auditor-2"]'))
  assert.equal(container.querySelector('[data-lane-id="auditor-3"]'), null)
  assert.equal(container.querySelector('[data-lane-id="__converging__"]'), null)
  assert.equal(assistantClock(), "ai 1:58 h")
  assert.equal(
    container.querySelector('[data-lane-clock="auditor-1"]')?.textContent,
    "0 s",
  )
  assert.equal(
    runStrip.querySelector('[data-round-clock="impl-r2"]')?.textContent?.trim(),
    "round 0 s",
  )
  checkVisibleRound("impl-r2")
  await React.act(async () => {
    t.mock.timers.tick(1_000)
  })
  assert.equal(
    runStrip.querySelector('[data-round-clock="impl-r2"]')?.textContent?.trim(),
    "round 1 s",
  )
  assert.equal(assistantClock(), "ai 1:58 h")

  // A finished run keeps both totals when the reader returns to an earlier parallel round.
  await React.act(async () => {
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 37_076_016,
      type: "run-finished",
      status: "finished",
      exitCode: 0,
      elapsedMs: 37_076_016,
    })
  })
  await React.act(async () => {
    d1Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(d1Btn.getAttribute("aria-pressed"), "true")
  assert.equal(assistantClock(), "ai 1:58 h")
  assert.equal(
    runStrip.querySelector('[data-round-clock="d1"]')?.textContent?.trim(),
    "round 1:30 min",
  )
  assert.equal(
    runBar.querySelector('[title="Wall-clock duration"]')?.textContent,
    "10:17 h",
  )
})

test("renders continued fix-only rounds at full width, opens vet-only continuations, and lists clean, startless and round-started-less rounds", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/cont-ui-1",
  )
  const t0 = 1_700_003_100_000
  const liveRun: ViewerRunEntry = {
    runId: "cont-ui-1",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/cont-ui-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    emit({
      runId: "cont-ui-1",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    })
    // 1. Continued round keeping all audits: lane updates + planned audits, only converging fix.
    for (const idx of [1, 2]) {
      emit({
        runId: "cont-ui-1",
        timestamp: t0 + 10 + idx,
        type: "lane-updated",
        laneId: `auditor-${idx}`,
        roundId: "r-fix-only",
        kind: "auditor",
        index: idx,
        label: `Auditor ${idx}`,
        assistant: "claude",
        model: "claude-opus-5",
        effort: "xhigh",
        worktreePath: null,
        status: "finished",
      })
    }
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 20,
      type: "round-started",
      laneId: null,
      roundId: "r-fix-only",
      name: "Audit round",
      title: "Continued round 1",
      label: "R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "audit 1",
          phase: "audit",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
          source: "settings",
        },
        {
          slotKey: "audit 2",
          phase: "audit",
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: null,
      roundId: "r-fix-only",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 35,
      type: "slot-finished",
      laneId: null,
      roundId: "r-fix-only",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(5),
    })
    // 2. Review continuing at vet on auditor-1 (no audit 1 slot).
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 40,
      type: "round-started",
      laneId: null,
      roundId: "r-vet-cont",
      name: "Audit round",
      title: "Continued vet round",
      label: "R2",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 45,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r-vet-cont",
      slotKey: "vet 1 gbx",
      phase: "vet",
      auditor: 1,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 50,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r-vet-cont",
      slotKey: "vet 1 gbx",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(5),
    })
    // 3. Clean round without converging phase.
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 60,
      type: "round-started",
      laneId: null,
      roundId: "r-clean",
      name: "Audit round",
      title: "Clean round",
      label: "R3",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r3.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 65,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r-clean",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 70,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r-clean",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(5),
    })
    // 4. Slot without slot-started event and without round-started event on an auditor lane.
    emit({
      runId: "cont-ui-1",
      timestamp: t0 + 80,
      type: "text",
      laneId: "auditor-2",
      roundId: "r-orphan",
      slotKey: "audit 2",
      text: "Startless auditor prose.",
      clock: clock(5),
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  const runStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(runStrip)
  assert.deepEqual(
    [...runStrip.querySelectorAll("button")].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["R1", "R2", "R3", "r-orphan"],
  )
  // Newest round r-orphan shows auditor-2 and its text.
  assert.ok(container.querySelector('[data-lane-id="auditor-2"]'))
  assert.equal(container.querySelector('[data-lane-id="auditor-1"]'), null)
  assert.match(container.textContent ?? "", /Startless auditor prose\./)

  // Selecting R1 shows full-width converging fix and zero empty auditor columns.
  await React.act(async () => {
    runStrip
      .querySelector('button[data-round-pill="r-fix-only"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector('[data-lane-id="__converging__"]'))
  assert.equal(container.querySelector('[data-lane-id="auditor-1"]'), null)
  assert.equal(container.querySelector('[data-lane-id="auditor-2"]'), null)

  // Selecting R2 opens auditor-1 at its vet phase.
  await React.act(async () => {
    runStrip
      .querySelector('button[data-round-pill="r-vet-cont"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector('[data-lane-id="auditor-1"]'))
  assert.ok(
    container.querySelector('button[data-phase-pill="r-vet-cont::vet"]'),
  )
  assert.equal(container.querySelector('[data-lane-id="auditor-2"]'), null)
  assert.equal(container.querySelector('[data-lane-id="__converging__"]'), null)
})

test("holds a round on an earlier phase in single-round and multi-round parallel runs, keeps sibling slots, survives switches and routes report links", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/hold-ui-1",
  )
  const t0 = 1_700_003_200_000
  const liveRun: ViewerRunEntry = {
    runId: "hold-ui-1",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/hold-ui-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  // Single parallel round R1 with two auditors.
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    emit({
      runId: "hold-ui-1",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 10,
      type: "round-started",
      laneId: null,
      roundId: "r1",
      name: "Audit round",
      title: "Round 1",
      label: "R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 20,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/r1-a1.md",
      clock: clock(0),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 25,
      type: "text",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      text: "R1 audit 1 prose.",
      clock: clock(5),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 30,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 35,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "rebut 1",
      phase: "rebut",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/r1-r1.md",
      clock: clock(0),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 40,
      type: "text",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "rebut 1",
      text: "R1 rebut 1 prose.",
      clock: clock(5),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 45,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/r1-a2.md",
      clock: clock(0),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 50,
      type: "slot-finished",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(5),
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  const findFollowLatestInRunBar = () => {
    const runBar = container.querySelector("main > div")
    return [...(runBar?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent?.trim() === "Follow latest",
    )
  }

  // Parallel run of one round: R1 shows in the run strip from the first round and holding an earlier phase shows Follow latest in the run bar.
  assert.equal(
    container
      .querySelector('nav[data-strip-scope="run"] button[data-round-pill="r1"]')
      ?.textContent?.trim(),
    "R1",
  )
  const a1AuditPill = container.querySelector(
    'button[data-phase-pill="r1::audit 1"]',
  )
  assert.ok(a1AuditPill)
  await React.act(async () => {
    a1AuditPill.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    container
      .querySelector('nav[data-strip-scope="run"] button[data-round-pill="r1"]')
      ?.textContent?.trim(),
    "R1",
  )
  assert.ok(findFollowLatestInRunBar())
  assert.match(
    container.querySelector('[data-lane-id="auditor-1"]')?.textContent ?? "",
    /R1 audit 1 prose\./,
  )

  // While R1 is held on auditor-1's audit 1, auditor-2 advances to vet and receives a sibling vetter, and S1 starts without taking the view.
  await React.act(async () => {
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 60,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "vet 2 abx",
      phase: "vet",
      auditor: 2,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 65,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "vet 2 otx",
      phase: "vet",
      auditor: 2,
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 70,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "rebut 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 75,
      type: "slot-finished",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "vet 2 abx",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 76,
      type: "slot-finished",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "vet 2 otx",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 80,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "rebut 2",
      phase: "rebut",
      auditor: 2,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/r1-r2.md",
      clock: clock(0),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 85,
      type: "slot-finished",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "rebut 2",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(5),
    })
    // Next round S1 starts while R1 is held.
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 100,
      type: "round-started",
      laneId: "default",
      roundId: "s1",
      name: "Implement",
      title: "Step 1",
      label: "S1",
      target: "demo",
      spanLabel: "S1",
      openingNote: null,
      logPath: "/tmp/s1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 110,
      type: "slot-started",
      laneId: "default",
      roundId: "s1",
      slotKey: "implement",
      phase: "implement",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 120,
      type: "slot-finished",
      laneId: "default",
      roundId: "s1",
      slotKey: "implement",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
  })

  // View stayed on R1 with auditor-1 on audit 1 while auditor-2 advanced to rebut 2.
  assert.ok(container.querySelector('[data-lane-id="auditor-1"]'))
  assert.ok(
    container
      .querySelector('button[data-phase-pill="r1::audit 1"]')
      ?.getAttribute("aria-pressed") === "true",
  )
  assert.ok(
    container
      .querySelector('button[data-phase-pill="r1::rebut 2"]')
      ?.getAttribute("aria-pressed") === "true",
  )

  // Clicking S1 and then back to R1 keeps auditor-1's audit 1 choice.
  await React.act(async () => {
    container
      .querySelector('nav[data-strip-scope="run"] button[data-round-pill="s1"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector('[data-lane-id="default"]'))
  assert.equal(findFollowLatestInRunBar(), undefined)

  await React.act(async () => {
    container
      .querySelector('nav[data-strip-scope="run"] button[data-round-pill="r1"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    container
      .querySelector('button[data-phase-pill="r1::audit 1"]')
      ?.getAttribute("aria-pressed"),
    "true",
  )

  // Follow latest returns to S1; then R2 opens with a waiting ruling linking audit 1, rebut 1 and rebut 2.
  await React.act(async () => {
    findFollowLatestInRunBar()?.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.ok(container.querySelector('[data-lane-id="default"]'))
  assert.equal(findFollowLatestInRunBar(), undefined)

  await React.act(async () => {
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 200,
      type: "round-started",
      laneId: null,
      roundId: "r2",
      name: "Audit round",
      title: "Round 2",
      label: "R2",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    for (const [laneId, slotKey, phase, reportPath] of [
      ["auditor-1", "audit 1", "audit", "/evidence/r2-a1.md"],
      ["auditor-1", "rebut 1", "rebut", "/evidence/r2-r1.md"],
      ["auditor-2", "audit 2", "audit", "/evidence/r2-a2.md"],
      ["auditor-2", "rebut 2", "rebut", "/evidence/r2-r2.md"],
    ] as const) {
      emit({
        runId: "hold-ui-1",
        timestamp: t0 + 210,
        type: "slot-started",
        laneId,
        roundId: "r2",
        slotKey,
        phase,
        auditor: laneId?.startsWith("auditor-")
          ? Number(laneId.slice("auditor-".length))
          : null,
        assistant: "claude",
        selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
        mode: "fresh",
        reportPath,
        clock: clock(0),
      })
      emit({
        runId: "hold-ui-1",
        timestamp: t0 + 220,
        type: "slot-finished",
        laneId,
        roundId: "r2",
        slotKey,
        status: "finished",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(10),
      })
    }
    emit({
      runId: "hold-ui-1",
      timestamp: t0 + 230,
      type: "ruling-requested",
      laneId: null,
      roundId: "r2",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "Round 2",
        ruling: null,
        reports: [
          "/evidence/r2-a1.md",
          "/evidence/r2-r1.md",
          "/evidence/r2-r2.md",
        ],
        fixerSide: null,
        questions: [{ finding: 1, needs: "winner" }],
        panel: ["abx", "gbx"],
      },
      rulingText: null,
    })
  })

  // Switch to S1, then click report link for r2 audit 1 -> switches to R2, opens audit 1 and holds run.
  await React.act(async () => {
    container
      .querySelector('nav[data-strip-scope="run"] button[data-round-pill="s1"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  await React.act(async () => {
    container
      .querySelector('button[data-report-link="/evidence/r2-a1.md"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    container
      .querySelector('button[data-phase-pill="r2::audit 1"]')
      ?.getAttribute("aria-pressed"),
    "true",
  )
  assert.ok(findFollowLatestInRunBar())

  // Clicking report link for r2 rebut 2 leaves auditor-1 on audit 1 and keeps Follow latest visible.
  await React.act(async () => {
    container
      .querySelector('button[data-report-link="/evidence/r2-r2.md"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    container
      .querySelector('button[data-phase-pill="r2::audit 1"]')
      ?.getAttribute("aria-pressed"),
    "true",
  )
  assert.equal(
    container
      .querySelector('button[data-phase-pill="r2::rebut 2"]')
      ?.getAttribute("aria-pressed"),
    "true",
  )
  assert.ok(findFollowLatestInRunBar())

  // Clicking report link for r2 rebut 1 releases the last held pane so Follow latest hides.
  await React.act(async () => {
    container
      .querySelector('button[data-report-link="/evidence/r2-r1.md"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(findFollowLatestInRunBar(), undefined)
})

test("maximised S1 slot and maximised ruling return to live round via Follow latest; waiting rulings mark only their round and pane and shared failure keeps finished auditor finished", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/max-wait-1",
  )
  const t0 = 1_700_003_300_000
  const liveRun: ViewerRunEntry = {
    runId: "max-wait-1",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/max-wait-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  // Start S1 and maximise S1's implement slot.
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    emit({
      runId: "max-wait-1",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    })
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
      kind: "default",
      index: 1,
      label: "demo",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "in-progress",
    })
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 20,
      type: "round-started",
      laneId: "default",
      roundId: "s1",
      name: "Implement",
      title: "Step 1",
      label: "S1",
      target: "demo",
      spanLabel: "S1",
      openingNote: null,
      logPath: "/tmp/s1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: "default",
      roundId: "s1",
      slotKey: "implement",
      phase: "implement",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 40,
      type: "text",
      laneId: "default",
      roundId: "s1",
      slotKey: "implement",
      text: "Step 1 implementation output.",
      clock: clock(10),
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  await React.act(async () => {
    container
      .querySelector('button[aria-label="Maximise implement pane"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(
    container.querySelector('button[aria-label="Restore implement pane"]'),
  )

  // S1 finishes; S1-2 R1 runs two finished auditors (8 report slots) and first waits BEFORE converging opens.
  const nineReports = Array.from(
    { length: 9 },
    (_, i) => `/evidence/report-${i + 1}.md`,
  )
  const auditorReportSlots = [
    {
      laneId: "auditor-1",
      slotKey: "audit 1",
      phase: "audit" as const,
      assistant: "claude" as const,
      model: "claude-opus-5",
      tag: "abx",
      reportPath: nineReports[0],
    },
    {
      laneId: "auditor-1",
      slotKey: "vet 1 gbx",
      phase: "vet" as const,
      assistant: "gemini" as const,
      model: "gemini-4-neon",
      tag: "gbx",
      reportPath: nineReports[1],
    },
    {
      laneId: "auditor-1",
      slotKey: "vet 1 otx",
      phase: "vet" as const,
      assistant: "codex" as const,
      model: "gpt-6.2-astra",
      tag: "otx",
      reportPath: nineReports[2],
    },
    {
      laneId: "auditor-1",
      slotKey: "rebut 1",
      phase: "rebut" as const,
      assistant: "claude" as const,
      model: "claude-opus-5",
      tag: "abx",
      reportPath: nineReports[3],
    },
    {
      laneId: "auditor-2",
      slotKey: "audit 2",
      phase: "audit" as const,
      assistant: "gemini" as const,
      model: "gemini-4-neon",
      tag: "gbx",
      reportPath: nineReports[4],
    },
    {
      laneId: "auditor-2",
      slotKey: "vet 2 abx",
      phase: "vet" as const,
      assistant: "claude" as const,
      model: "claude-opus-5",
      tag: "abx",
      reportPath: nineReports[5],
    },
    {
      laneId: "auditor-2",
      slotKey: "vet 2 otx",
      phase: "vet" as const,
      assistant: "codex" as const,
      model: "gpt-6.2-astra",
      tag: "otx",
      reportPath: nineReports[6],
    },
    {
      laneId: "auditor-2",
      slotKey: "rebut 2",
      phase: "rebut" as const,
      assistant: "gemini" as const,
      model: "gemini-4-neon",
      tag: "gbx",
      reportPath: nineReports[7],
    },
  ]
  await React.act(async () => {
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 50,
      type: "slot-finished",
      laneId: "default",
      roundId: "s1",
      slotKey: "implement",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(20),
    })
    for (const idx of [1, 2]) {
      emit({
        runId: "max-wait-1",
        timestamp: t0 + 60 + idx,
        type: "lane-updated",
        laneId: `auditor-${idx}`,
        roundId: "r1",
        kind: "auditor",
        index: idx,
        label: `Auditor ${idx}`,
        assistant: idx === 1 ? "claude" : "gemini",
        model: idx === 1 ? "claude-opus-5" : "gemini-4-neon",
        effort: "xhigh",
        worktreePath: null,
        status: "finished",
      })
    }
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 70,
      type: "round-started",
      laneId: null,
      roundId: "r1",
      name: "Audit round",
      title: "S1-2 R1",
      label: "S1-2 R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    for (const [offset, slot] of auditorReportSlots.entries()) {
      emit({
        runId: "max-wait-1",
        timestamp: t0 + 80 + offset * 2,
        type: "slot-started",
        laneId: slot.laneId,
        roundId: "r1",
        slotKey: slot.slotKey,
        phase: slot.phase,
        auditor: (() => {
          const m = /^(?:audit|vet|rebut|rule) (\d+)\b/.exec(slot.slotKey)
          return m ? Number(m[1]) : null
        })(),
        assistant: slot.assistant,
        selection: {
          model: slot.model,
          effort: "xhigh",
          tag: slot.tag,
        },
        mode: "fresh",
        reportPath: slot.reportPath,
        clock: clock(0),
      })
      emit({
        runId: "max-wait-1",
        timestamp: t0 + 81 + offset * 2,
        type: "slot-finished",
        laneId: slot.laneId,
        roundId: "r1",
        slotKey: slot.slotKey,
        status: "finished",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(10),
      })
    }
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 100,
      type: "ruling-requested",
      laneId: null,
      roundId: "r1",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "S1-2 R1",
        ruling: null,
        reports: nineReports.slice(0, 8),
        fixerSide: null,
        questions: [{ finding: 1, needs: "winner" }],
        panel: ["abx", "gbx"],
      },
      rulingText: null,
    })
  })

  // S1 stays maximised, strip stays hidden, run bar shows awaiting-ruling and Follow latest.
  assert.ok(
    container.querySelector('button[aria-label="Restore implement pane"]'),
  )
  assert.equal(container.querySelector('nav[data-strip-scope="run"]'), null)
  const runBar = () => container.querySelector("main > div")
  assert.equal(
    runBar()?.querySelector("[data-status]")?.getAttribute("data-status"),
    "awaiting-ruling",
  )
  const followBtn1 = [...(runBar()?.querySelectorAll("button") ?? [])].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followBtn1)

  // Clicking Follow latest returns in one click to S1-2 R1's columns and alert, without opening an empty converging pane.
  await React.act(async () => {
    followBtn1.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector('[data-lane-id="auditor-1"]'))
  assert.ok(container.querySelector('[data-lane-id="auditor-2"]'))
  assert.equal(container.querySelector('[data-lane-id="__converging__"]'), null)
  const preMergeBanner = container.querySelector('[data-ruling-target="demo"]')
  assert.ok(preMergeBanner)
  assert.equal(
    container
      .querySelector('nav[data-strip-scope="run"] button[data-round-pill="r1"]')
      ?.getAttribute("data-awaiting-ruling"),
    "true",
  )
  assert.equal(
    container
      .querySelector('nav[data-strip-scope="run"] button[data-round-pill="s1"]')
      ?.getAttribute("data-awaiting-ruling"),
    null,
  )

  // Recorded order: merge completes with the 9th report path, then the pre-fix ruling arrives with all 9 linked reports and no document.
  await React.act(async () => {
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 105,
      type: "ruling-answered",
      laneId: null,
      roundId: "r1",
      target: "demo",
      answered: true,
      summary: null,
    })
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 110,
      type: "slot-started",
      laneId: null,
      roundId: "r1",
      slotKey: "merge",
      phase: "merge",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: nineReports[8],
      clock: clock(0),
    })
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 120,
      type: "slot-finished",
      laneId: null,
      roundId: "r1",
      slotKey: "merge",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 125,
      type: "ruling-requested",
      laneId: null,
      roundId: "r1",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "S1-2 R1",
        ruling: null,
        reports: nineReports,
        fixerSide: null,
        questions: [{ finding: 1, needs: "winner" }],
        panel: ["abx", "gbx"],
      },
      rulingText: null,
    })
  })
  const banner = container.querySelector('[data-ruling-target="demo"]')
  assert.ok(banner)
  assert.equal(banner.querySelectorAll("button[data-report-link]").length, 9)
  assert.equal(banner.querySelectorAll("span[data-report-plain]").length, 0)
  assert.equal(
    container
      .querySelector('[data-lane-id="__converging__"]')
      ?.getAttribute("data-awaiting-ruling"),
    "true",
  )
  assert.equal(
    container.querySelector('[data-lane-id="__converging__"] h2'),
    null,
  )
  assert.equal(
    container
      .querySelector('[data-slot-key="merge"]')
      ?.getAttribute("data-awaiting-ruling"),
    null,
  )

  // Selecting S1 leaves S1's unified run bar and pane unmarked while the run bar status and R1 button show the wait.
  await React.act(async () => {
    container
      .querySelector('nav[data-strip-scope="run"] button[data-round-pill="s1"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(runBar()?.className.includes("bg-warning-muted/40"), false)
  assert.equal(
    runBar()?.querySelector("[data-status]")?.getAttribute("data-status"),
    "awaiting-ruling",
  )
  assert.equal(
    container
      .querySelector('[data-lane-id="default"]')
      ?.getAttribute("data-awaiting-ruling"),
    null,
  )

  // Ruling updates with a document; maximising that ruling from held S1 keeps Follow latest in the run bar and returns in one click to S1-2 R1's columns, merge and alert.
  await React.act(async () => {
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 130,
      type: "ruling-requested",
      laneId: null,
      roundId: "r1",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "S1-2 R1",
        ruling: "/evidence/r1-ruling.md",
        reports: nineReports,
        fixerSide: null,
        questions: [{ finding: 1, needs: "winner" }],
        panel: ["abx", "gbx"],
      },
      rulingText: "## Ruling\n\nPick one.",
    })
  })
  await React.act(async () => {
    container
      .querySelector('button[aria-label="Maximise ruling demo"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    container
      .querySelector('section[aria-label="Waiting rulings"]')
      ?.getAttribute("data-ruling-layout"),
    "maximized",
  )
  const followBtn2 = [...(runBar()?.querySelectorAll("button") ?? [])].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followBtn2)
  await React.act(async () => {
    followBtn2.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    container
      .querySelector('section[aria-label="Waiting rulings"]')
      ?.getAttribute("data-ruling-layout"),
    "split",
  )
  assert.ok(container.querySelector('[data-lane-id="auditor-1"]'))
  assert.ok(container.querySelector('[data-lane-id="__converging__"]'))

  // A shared failure leaves finished auditors finished.
  await React.act(async () => {
    emit({
      runId: "max-wait-1",
      timestamp: t0 + 200,
      type: "run-finished",
      status: "failed",
      exitCode: 1,
      elapsedMs: 200,
    })
  })
  assert.equal(
    container
      .querySelector('[data-lane-id="auditor-1"] > div [data-status]')
      ?.getAttribute("data-status"),
    "finished",
  )
  assert.equal(
    container
      .querySelector('[data-lane-id="auditor-2"] > div [data-status]')
      ?.getAttribute("data-status"),
    "finished",
  )
})

test("omits status badges for lanes without round lane facts and settles unfinished lanes on ended runs", async (t) => {
  const { container, latestSource } = await mountViewer(t, "/runs/facts-ui-1")
  const t0 = 1_700_003_400_000
  const liveRun: ViewerRunEntry = {
    runId: "facts-ui-1",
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
  const runStream = latestSource("/api/runs/facts-ui-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    emit({
      runId: "facts-ui-1",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    })
    // auditor-1 has NO lane-updated for r1; auditor-2 has lane-updated with in-progress.
    emit({
      runId: "facts-ui-1",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "r1",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    })
    emit({
      runId: "facts-ui-1",
      timestamp: t0 + 20,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "facts-ui-1",
      timestamp: t0 + 25,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  // The lane number is known before the first status arrives.
  const a1Header = () =>
    container.querySelector('[data-lane-id="auditor-1"] > div')
  const a2Header = () =>
    container.querySelector('[data-lane-id="auditor-2"] > div')
  assert.equal(
    a1Header()?.querySelector("h2")?.textContent?.trim(),
    "Audit lane 1",
  )
  assert.equal(a1Header()?.querySelector("[data-status]"), null)
  assert.ok(container.querySelector('[data-slot-key="audit 1"]'))
  assert.equal(
    a2Header()?.querySelector("[data-status]")?.getAttribute("data-status"),
    "in-progress",
  )

  // Interrupted ended run: auditor-1 still has no badge; auditor-2 settles to interrupted.
  await React.act(async () => {
    emit({
      runId: "facts-ui-1",
      timestamp: t0 + 100,
      type: "run-finished",
      status: "interrupted",
      exitCode: 0,
      elapsedMs: 100,
    })
  })
  assert.equal(a1Header()?.querySelector("[data-status]"), null)
  assert.equal(
    a2Header()?.querySelector("[data-status]")?.getAttribute("data-status"),
    "interrupted",
  )

  // Disconnected ended run: auditor-1 still has no badge; auditor-2 settles to disconnected.
  await React.act(async () => {
    runStream.emitMessage(SSE_EVENT_RUN_END, {
      run: { ...liveRun, status: "disconnected", endedAt: t0 + 120 },
    })
  })
  assert.equal(a1Header()?.querySelector("[data-status]"), null)
  assert.equal(
    a2Header()?.querySelector("[data-status]")?.getAttribute("data-status"),
    "disconnected",
  )
})

test("in a two-file single-auditor file audit, run bar names file 1, alert names file 2 and only file 2's button is marked", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/two-files-1",
  )
  const t0 = 1_700_003_500_000
  const waitingRun: ViewerRunEntry = {
    runId: "two-files-1",
    command: "pnpm audit-round file-audit run next --limit 2",
    commandKind: "file-audit-run",
    target: "next",
    title: "File audit (next)",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "file-two.ts-22222",
        title: "File audit of src/file-two.ts",
        laneId: "default",
        roundId: "file-2",
        slotKey: null,
      },
    ],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/two-files-1/events")
  const events: ViewerEvent[] = [
    {
      runId: "two-files-1",
      timestamp: t0,
      type: "run-started",
      command: waitingRun.command,
      commandKind: waitingRun.commandKind,
      target: waitingRun.target,
      title: waitingRun.title,
      continues: [],
    },
    {
      runId: "two-files-1",
      timestamp: t0 + 10,
      type: "round-started",
      laneId: "default",
      roundId: "file-1",
      name: "File audit",
      title: "File audit of src/file-one.ts",
      label: "file-one.ts",
      target: "src/file-one.ts",
      spanLabel: "file-one.ts",
      openingNote: null,
      logPath: "/tmp/f1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "two-files-1",
      timestamp: t0 + 15,
      type: "lane-updated",
      laneId: "default",
      roundId: "file-1",
      kind: "default",
      index: 1,
      label: "src/file-one.ts",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: null,
      status: "finished",
    },
    {
      runId: "two-files-1",
      timestamp: t0 + 20,
      type: "slot-started",
      laneId: "default",
      roundId: "file-1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "two-files-1",
      timestamp: t0 + 30,
      type: "slot-finished",
      laneId: "default",
      roundId: "file-1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    },
    {
      runId: "two-files-1",
      timestamp: t0 + 40,
      type: "round-started",
      laneId: "default",
      roundId: "file-2",
      name: "File audit",
      title: "File audit of src/file-two.ts",
      label: "file-two.ts",
      target: "src/file-two.ts",
      spanLabel: "file-two.ts",
      openingNote: null,
      logPath: "/tmp/f2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "two-files-1",
      timestamp: t0 + 45,
      type: "lane-updated",
      laneId: "default",
      roundId: "file-2",
      kind: "default",
      index: 1,
      label: "src/file-two.ts",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    },
    {
      runId: "two-files-1",
      timestamp: t0 + 50,
      type: "slot-started",
      laneId: "default",
      roundId: "file-2",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "two-files-1",
      timestamp: t0 + 60,
      type: "ruling-requested",
      laneId: "default",
      roundId: "file-2",
      slotKey: null,
      ruling: {
        target: "file-two.ts-22222",
        title: "File audit of src/file-two.ts",
        ruling: null,
        reports: [],
        fixerSide: null,
        questions: [{ finding: 1, needs: "choice" }],
        panel: [],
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

  // Select file 1 from the run strip.
  const f1Btn = container.querySelector(
    'nav[data-strip-scope="run"] button[data-round-pill="file-1"]',
  )
  const f2Btn = container.querySelector(
    'nav[data-strip-scope="run"] button[data-round-pill="file-2"]',
  )
  assert.ok(f1Btn && f2Btn)
  await React.act(async () => {
    f1Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })

  const runBar = container.querySelector("main > div")
  assert.ok(runBar)
  assert.match(runBar.textContent ?? "", /src\/file-one\.ts/)
  assert.doesNotMatch(runBar.textContent ?? "", /src\/file-two\.ts/)
  assert.equal(runBar.className.includes("bg-warning-muted/40"), false)
  assert.equal(
    runBar.querySelector("[data-status]")?.getAttribute("data-status"),
    "awaiting-ruling",
  )

  const banner = container.querySelector(
    '[data-ruling-target="file-two.ts-22222"]',
  )
  assert.ok(banner)
  assert.equal(
    banner.querySelector("[data-ruling-lane-label]")?.textContent?.trim(),
    "src/file-two.ts",
  )
  assert.doesNotMatch(banner.textContent ?? "", /src\/file-one\.ts/)
  assert.equal(f1Btn.getAttribute("data-awaiting-ruling"), null)
  assert.equal(f2Btn.getAttribute("data-awaiting-ruling"), "true")
})

test("seed try keeps chain strips without a run strip, scopes chain Follow latest to one chain and shows the chain label in its ruling alert", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/seed-iso-1",
  )
  const t0 = 1_700_003_600_000
  const seedRun: ViewerRunEntry = {
    runId: "seed-iso-1",
    command: "pnpm audit-round file-audit build demo",
    commandKind: "file-audit-build",
    target: "demo",
    title: "Seed try of demo",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "try-demo-2",
        title: "Seed build 2",
        laneId: "chain-2",
        roundId: "b2",
        slotKey: null,
      },
    ],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/seed-iso-1/events")
  const events: ViewerEvent[] = [
    {
      runId: "seed-iso-1",
      timestamp: t0,
      type: "run-started",
      command: seedRun.command,
      commandKind: seedRun.commandKind,
      target: seedRun.target,
      title: seedRun.title,
      continues: [],
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: "/tmp/try-1",
      status: "in-progress",
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 11,
      type: "lane-updated",
      laneId: "chain-2",
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "codex",
      model: "gpt-6.2-astra",
      effort: "xhigh",
      worktreePath: "/tmp/try-2",
      status: "in-progress",
    },
    // Chain 1: build 1 + R1.
    {
      runId: "seed-iso-1",
      timestamp: t0 + 20,
      type: "round-started",
      laneId: "chain-1",
      roundId: "b1",
      name: "Build",
      title: "Build 1",
      label: "build 1",
      target: "try-demo-1",
      spanLabel: "build 1",
      openingNote: null,
      logPath: "/tmp/b1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 25,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "b1",
      slotKey: "implement 1",
      phase: "implement",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 30,
      type: "text",
      laneId: "chain-1",
      roundId: "b1",
      slotKey: "implement 1",
      text: "Chain 1 build prose.",
      clock: clock(5),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 35,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "b1",
      slotKey: "implement 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 40,
      type: "round-started",
      laneId: "chain-1",
      roundId: "c1-r1",
      name: "Round",
      title: "Chain 1 R1",
      label: "R1",
      target: "try-demo-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 45,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "c1-r1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 50,
      type: "text",
      laneId: "chain-1",
      roundId: "c1-r1",
      slotKey: "audit",
      text: "Chain 1 R1 prose.",
      clock: clock(5),
    },
    // Chain 2: build 2 + R1 + waiting ruling on build 2.
    {
      runId: "seed-iso-1",
      timestamp: t0 + 60,
      type: "round-started",
      laneId: "chain-2",
      roundId: "b2",
      name: "Build",
      title: "Build 2",
      label: "build 2",
      target: "try-demo-2",
      spanLabel: "build 2",
      openingNote: null,
      logPath: "/tmp/b2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 65,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "b2",
      slotKey: "implement 2",
      phase: "implement",
      auditor: null,
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 70,
      type: "text",
      laneId: "chain-2",
      roundId: "b2",
      slotKey: "implement 2",
      text: "Chain 2 build prose.",
      clock: clock(5),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 75,
      type: "slot-finished",
      laneId: "chain-2",
      roundId: "b2",
      slotKey: "implement 2",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 80,
      type: "round-started",
      laneId: "chain-2",
      roundId: "c2-r1",
      name: "Round",
      title: "Chain 2 R1",
      label: "R1",
      target: "try-demo-2",
      spanLabel: "chain 2",
      openingNote: null,
      logPath: "/tmp/c2-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 85,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "c2-r1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 90,
      type: "text",
      laneId: "chain-2",
      roundId: "c2-r1",
      slotKey: "audit",
      text: "Chain 2 R1 prose.",
      clock: clock(5),
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 95,
      type: "ruling-requested",
      laneId: "chain-2",
      roundId: "b2",
      slotKey: null,
      ruling: {
        target: "try-demo-2",
        title: "Seed build 2",
        ruling: null,
        reports: [],
        fixerSide: null,
        questions: [{ finding: 1, needs: "choice" }],
        panel: [],
      },
      rulingText: null,
    },
    {
      runId: "seed-iso-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: null,
      roundId: "try-report",
      slotKey: "try-report",
      phase: "try-report",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
  ]

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [seedRun] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: seedRun })
  })

  // No run strip, both chain columns and converging try-report present, and alert shows Coder 2.
  assert.equal(container.querySelector('nav[data-strip-scope="run"]'), null)
  const c1 = container.querySelector('[data-lane-id="chain-1"]')
  const c2 = container.querySelector('[data-lane-id="chain-2"]')
  assert.ok(c1 && c2)
  assert.ok(container.querySelector('[data-lane-id="__converging__"]'))
  assert.match(
    container.querySelector('[data-ruling-target="try-demo-2"]')?.textContent ??
      "",
    /Coder 2/,
  )

  // Pin both chains to their build round, then click Follow latest on chain-1 only.
  await React.act(async () => {
    c1.querySelector('button[data-round-pill="b1"]')?.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
    c2.querySelector('button[data-round-pill="b2"]')?.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(c1.textContent ?? "", /Chain 1 build prose\./)
  assert.match(c2.textContent ?? "", /Chain 2 build prose\./)

  const c1Follow = [...c1.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(c1Follow)
  await React.act(async () => {
    c1Follow.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(c1.textContent ?? "", /Chain 1 R1 prose\./)
  assert.match(c2.textContent ?? "", /Chain 2 build prose\./)
})

test("single-lane run shows waiting text, groups sibling slots and collects notices and ruling summaries in Run log in order", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/single-multi-1",
  )
  const t0 = 1_700_003_700_000
  const liveRun: ViewerRunEntry = {
    runId: "single-multi-1",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/single-multi-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  // Before first output: workspace holds no pane and shows waiting text while live.
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    emit({
      runId: "single-multi-1",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
      kind: "default",
      index: 1,
      label: "demo",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "in-progress",
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })
  assert.equal(container.querySelector('[data-lane-id="default"]'), null)
  assert.match(container.textContent ?? "", /Waiting for phase output…/)

  // Emit notices on default and null plus a ruling answer summary, and two rounds (W1 with sibling vet slots, S1 folded).
  await React.act(async () => {
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 20,
      type: "notice",
      laneId: "default",
      roundId: "w1",
      slotKey: null,
      level: "info",
      text: "Notice 1 from default lane.",
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 30,
      type: "round-started",
      laneId: "default",
      roundId: "w1",
      name: "Round",
      title: "Widening 1",
      label: "W1",
      target: "demo",
      spanLabel: "W1",
      openingNote: null,
      logPath: "/tmp/w1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "vet abx",
          phase: "vet",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
          source: "settings",
        },
        {
          slotKey: "vet gbx",
          phase: "vet",
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 40,
      type: "slot-started",
      laneId: "default",
      roundId: "w1",
      slotKey: "vet abx",
      phase: "vet",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 45,
      type: "slot-started",
      laneId: "default",
      roundId: "w1",
      slotKey: "vet gbx",
      phase: "vet",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 50,
      type: "slot-finished",
      laneId: "default",
      roundId: "w1",
      slotKey: "vet abx",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 51,
      type: "slot-finished",
      laneId: "default",
      roundId: "w1",
      slotKey: "vet gbx",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10),
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 60,
      type: "ruling-requested",
      laneId: "default",
      roundId: "w1",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "Widening 1",
        ruling: null,
        reports: [],
        fixerSide: null,
        questions: [{ finding: 1, needs: "choice" }],
        panel: [],
      },
      rulingText: null,
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 70,
      type: "ruling-answered",
      laneId: "default",
      roundId: "w1",
      target: "demo",
      answered: true,
      summary: "Keep option 2.",
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 80,
      type: "notice",
      laneId: null,
      roundId: null,
      slotKey: null,
      level: "info",
      text: "Notice 3 from run.",
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 90,
      type: "round-started",
      laneId: "default",
      roundId: "s1",
      name: "Implement",
      title: "Step 1",
      label: "S1",
      target: "demo",
      spanLabel: "S1",
      openingNote: null,
      logPath: "/tmp/s1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "implement",
          phase: "implement",
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emit({
      runId: "single-multi-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "default",
      roundId: "s1",
      slotKey: "implement",
      phase: "implement",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
  })

  // The default lane shares the run header and navigation.
  const defaultLane = container.querySelector('[data-lane-id="default"]')
  assert.ok(defaultLane)
  assert.equal(defaultLane.querySelector("h2"), null)
  assert.equal(defaultLane.querySelector("nav"), null)
  const runStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(runStrip)
  assert.deepEqual(
    [...runStrip.querySelectorAll("button")].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["W1", "S1 (gbx)"],
  )

  // Selecting W1 shows its sibling vet slots together on the phase row.
  await React.act(async () => {
    runStrip
      .querySelector('button[data-round-pill="w1"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    runStrip
      .querySelector('button[data-phase-pill="w1::vet"]')
      ?.textContent?.trim(),
    "vet (abx gbx)",
  )
  assert.ok(container.querySelector('[data-slot-key="vet abx"]'))
  assert.ok(container.querySelector('[data-slot-key="vet gbx"]'))

  // Run log holds all three notices (default notice, ruling answer summary, run notice) in event order.
  const runLogBtn = [...container.querySelectorAll("main > div button")].find(
    (btn) => btn.textContent?.includes("Run log (3)"),
  )
  assert.ok(runLogBtn)
  await React.act(async () => {
    runLogBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const noticeSection = container.querySelector(
    'section[aria-label="Run notices"]',
  )
  assert.ok(noticeSection)
  const noticeTexts = [...noticeSection.querySelectorAll("span")].map((span) =>
    span.textContent?.trim(),
  )
  assert.deepEqual(noticeTexts, [
    "Notice 1 from default lane.",
    "Ruling answered (demo): Keep option 2.",
    "Notice 3 from run.",
  ])
})

test("shows the ended empty-workspace message when a run finishes with no phase panes", async (t) => {
  const { container, latestSource } = await mountViewer(
    t,
    "/runs/empty-ended-1",
  )
  const t0 = 1_700_003_800_000
  const endedRun: ViewerRunEntry = {
    runId: "empty-ended-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
    status: "finished",
    startedAt: t0,
    endedAt: t0 + 500,
    waitingRulings: [],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/empty-ended-1/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [endedRun] })
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "empty-ended-1",
        timestamp: t0,
        type: "run-started",
        command: endedRun.command,
        commandKind: endedRun.commandKind,
        target: endedRun.target,
        title: endedRun.title,
        continues: [],
      } satisfies ViewerEvent,
      "0",
    )
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: endedRun })
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: endedRun })
  })
  assert.match(
    container.textContent ?? "",
    /No phase panes were recorded for this run\./,
  )
})

test("opens Run log notices on click while a slot or ruling document is maximised while keeping automatic prominent notices hidden", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/max-log-1",
  )
  const t0 = 1_700_003_900_000
  const liveRun: ViewerRunEntry = {
    runId: "max-log-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Round of demo",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "demo",
        title: "Round 1",
        laneId: "default",
        roundId: "r1",
        slotKey: null,
      },
    ],
  }
  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/max-log-1/events")
  const events: ViewerEvent[] = [
    {
      runId: "max-log-1",
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    },
    {
      runId: "max-log-1",
      timestamp: t0 + 10,
      type: "notice",
      laneId: "default",
      roundId: "r1",
      slotKey: null,
      level: "warning",
      text: "Prominent warning notice.",
    },
    {
      runId: "max-log-1",
      timestamp: t0 + 20,
      type: "notice",
      laneId: "default",
      roundId: "r1",
      slotKey: null,
      level: "info",
      text: "Routine run notice.",
    },
    {
      runId: "max-log-1",
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: "default",
      roundId: "r1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "max-log-1",
      timestamp: t0 + 40,
      type: "ruling-requested",
      laneId: "default",
      roundId: "r1",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "Round 1",
        ruling: "/evidence/r1-ruling.md",
        reports: [],
        fixerSide: { auditors: [3], vet: "gbx" },
        questions: [],
        panel: [],
      },
      rulingText: "## Ruling\n\nChoose an option.",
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

  assert.match(
    container.querySelector('[data-ruling-target="demo"]')?.textContent ?? "",
    /Fixer side:\s*auditor 3, vet gbx/,
  )

  const runLogBtn = () =>
    [...container.querySelectorAll("main > div button")].find((btn) =>
      btn.textContent?.includes("Run log (2)"),
    )
  const noticesSection = () =>
    container.querySelector('section[aria-label="Run notices"]')

  // In the ordinary workspace, prominent warning shows automatically.
  assert.match(
    noticesSection()?.textContent ?? "",
    /Prominent warning notice\./,
  )
  assert.doesNotMatch(
    noticesSection()?.textContent ?? "",
    /Routine run notice\./,
  )

  // Maximise the slot: automatic prominent notices hide, and clicking Run log opens all notices.
  await React.act(async () => {
    container
      .querySelector('button[aria-label="Maximise audit pane"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(noticesSection(), null)
  assert.equal(runLogBtn()?.getAttribute("aria-expanded"), "false")

  await React.act(async () => {
    runLogBtn()?.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(runLogBtn()?.getAttribute("aria-expanded"), "true")
  assert.match(
    noticesSection()?.textContent ?? "",
    /Prominent warning notice\./,
  )
  assert.match(noticesSection()?.textContent ?? "", /Routine run notice\./)

  // Close Run log and restore the slot, then maximise the ruling document and open Run log again.
  await React.act(async () => {
    runLogBtn()?.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(noticesSection(), null)
  await React.act(async () => {
    container
      .querySelector('button[aria-label="Restore audit pane"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  await React.act(async () => {
    container
      .querySelector('button[aria-label="Maximise ruling demo"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(noticesSection(), null)

  await React.act(async () => {
    runLogBtn()?.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(runLogBtn()?.getAttribute("aria-expanded"), "true")
  assert.match(
    noticesSection()?.textContent ?? "",
    /Prominent warning notice\./,
  )
  assert.match(noticesSection()?.textContent ?? "", /Routine run notice\./)
})

test("renders building and auditing chain badges, keeps awaiting ruling across chain rounds without tinting earlier rounds and settles both on terminal runs", async (t) => {
  const { container, latestSource, window } = await mountViewer(
    t,
    "/runs/chain-badges-1",
  )
  const t0 = 1_700_009_000_000

  const liveRun: ViewerRunEntry = {
    runId: "chain-badges-1",
    command: "pnpm audit-round file-audit build fix-lock",
    commandKind: "file-audit-build",
    target: "fix-lock",
    title: "Seed try of fix-lock",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const runStream = latestSource("/api/runs/chain-badges-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    emit({
      runId: liveRun.runId,
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: "/tmp/repo-edu-try-fix-lock-1",
      status: "auditing",
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "chain-2",
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: "/tmp/repo-edu-try-fix-lock-2",
      status: "building",
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 20,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      name: "Audit round",
      title: "Chain 1 round 1",
      label: "R1",
      target: "try-fix-lock-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1-r1.log",
      markdownPath: "/tmp/c1-r1.md",
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 25,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/tmp/c1-r1-audit.md",
      clock: { slotMs: 0, spanLabel: "chain 1", spanMs: 0, runMs: 0 },
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 30,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-r1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: {
        slotMs: 1_000,
        spanLabel: "chain 1",
        spanMs: 1_000,
        runMs: 1_000,
      },
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 40,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-r2",
      name: "Audit round",
      title: "Chain 1 round 2",
      label: "R2",
      target: "try-fix-lock-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1-r2.log",
      markdownPath: "/tmp/c1-r2.md",
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 45,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-r2",
      slotKey: "vet abx",
      phase: "vet",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/tmp/c1-r2-vet.md",
      clock: { slotMs: 0, spanLabel: "chain 1", spanMs: 0, runMs: 1_000 },
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 50,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-r2",
      slotKey: "vet abx",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: { slotMs: 500, spanLabel: "chain 1", spanMs: 500, runMs: 1_500 },
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 55,
      type: "round-started",
      laneId: "chain-2",
      roundId: "build-2",
      name: "Seed build",
      title: "Seed build 2",
      label: "build 2",
      target: "try-fix-lock-2",
      spanLabel: "build 2",
      openingNote: null,
      logPath: "/tmp/b2.log",
      markdownPath: "/tmp/b2.md",
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 60,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "build-2",
      slotKey: "implement 2",
      phase: "implement",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: { slotMs: 0, spanLabel: "build 2", spanMs: 0, runMs: 0 },
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  const laneEl = (laneId: string) =>
    container.querySelector(`[data-lane-id="${laneId}"]`)
  const laneBadge = (laneId: string) =>
    laneEl(laneId)?.querySelector("[data-status]")

  assert.equal(laneBadge("chain-1")?.getAttribute("data-status"), "auditing")
  assert.equal(laneBadge("chain-1")?.textContent, "auditing")
  assert.equal(laneBadge("chain-2")?.getAttribute("data-status"), "building")
  assert.equal(laneBadge("chain-2")?.textContent, "building")

  // A waiting ruling in chain-1 R2 sets the chain-1 badge and tints chain-1 while R2 is shown.
  await React.act(async () => {
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 70,
      type: "ruling-requested",
      laneId: "chain-1",
      roundId: "chain-1-r2",
      slotKey: null,
      ruling: {
        target: "try-fix-lock-1",
        title: "Chain 1 round 2",
        ruling: null,
        reports: ["/tmp/c1-r2-vet.md"],
        fixerSide: "neither",
        questions: [{ finding: 1, needs: "choice" }],
        panel: ["abx"],
      },
      rulingText: null,
    })
  })
  assert.equal(
    laneBadge("chain-1")?.getAttribute("data-status"),
    "awaiting-ruling",
  )
  assert.equal(laneBadge("chain-1")?.textContent, "awaiting ruling")
  assert.equal(laneEl("chain-1")?.getAttribute("data-awaiting-ruling"), "true")

  // Selecting earlier R1 removes pane tint and R1 round mark, while chain-1's header badge stays awaiting ruling.
  await React.act(async () => {
    laneEl("chain-1")
      ?.querySelector('button[data-round-pill="chain-1-r1"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    laneBadge("chain-1")?.getAttribute("data-status"),
    "awaiting-ruling",
  )
  assert.equal(laneEl("chain-1")?.getAttribute("data-awaiting-ruling"), null)
  assert.equal(
    laneEl("chain-1")
      ?.querySelector('button[data-round-pill="chain-1-r1"]')
      ?.getAttribute("data-awaiting-ruling"),
    null,
  )
  assert.equal(
    laneEl("chain-1")
      ?.querySelector('button[data-round-pill="chain-1-r2"]')
      ?.getAttribute("data-awaiting-ruling"),
    "true",
  )

  // Answering the ruling restores chain-1's badge directly to auditing (never running).
  await React.act(async () => {
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 80,
      type: "ruling-answered",
      laneId: "chain-1",
      roundId: "chain-1-r2",
      target: "try-fix-lock-1",
      answered: true,
      summary: "Keep the check.",
    })
  })
  assert.equal(laneBadge("chain-1")?.getAttribute("data-status"), "auditing")
  assert.equal(laneBadge("chain-1")?.textContent, "auditing")
  assert.equal(laneBadge("chain-2")?.getAttribute("data-status"), "building")

  // Ending the run as disconnected settles both auditing and building to disconnected.
  await React.act(async () => {
    runStream.emitMessage(SSE_EVENT_RUN_END, {
      run: { ...liveRun, status: "disconnected", endedAt: t0 + 100 },
    })
  })
  assert.equal(
    laneBadge("chain-1")?.getAttribute("data-status"),
    "disconnected",
  )
  assert.equal(
    laneBadge("chain-2")?.getAttribute("data-status"),
    "disconnected",
  )
})

test("shows round buttons and applies single-phase folding from the first round on run and chain strips while keeping the two-round rule for a seed try's run strip", async (t) => {
  const t0 = 1_700_010_000_000
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/first-round-audit",
  )

  const auditRun: ViewerRunEntry = {
    runId: "first-round-audit",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Audit round of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const stepRun: ViewerRunEntry = {
    runId: "first-round-step",
    command: "pnpm audit-round implement demo",
    commandKind: "implement",
    target: "demo",
    title: "Implementation of demo, step 1",
    status: "running",
    startedAt: t0 - 10_000,
    endedAt: null,
    waitingRulings: [],
  }
  const seedTryRun: ViewerRunEntry = {
    runId: "first-round-seed",
    command: "pnpm audit-round file-audit build next 2",
    commandKind: "file-audit-build",
    target: "Build · fix-lock (up to 2 seeds)",
    title: "Build · fix-lock (up to 2 seeds)",
    status: "running",
    startedAt: t0 - 20_000,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const auditStream = latestSource("/api/runs/first-round-audit/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, {
      runs: [auditRun, stepRun, seedTryRun],
    })
    auditStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: auditRun.runId,
        timestamp: t0,
        type: "run-started",
        command: auditRun.command,
        commandKind: auditRun.commandKind,
        target: auditRun.target,
        title: auditRun.title,
        continues: [],
      } satisfies ViewerEvent,
      "0",
    )
    auditStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: auditRun.runId,
        timestamp: t0 + 10,
        type: "lane-updated",
        laneId: "default",
        roundId: null,
        kind: "default",
        index: 1,
        label: "demo",
        assistant: null,
        model: null,
        effort: null,
        worktreePath: null,
        status: "in-progress",
      } satisfies ViewerEvent,
      "1",
    )
    auditStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: auditRun.runId,
        timestamp: t0 + 20,
        type: "round-started",
        laneId: "default",
        roundId: "r1",
        name: "Audit round",
        title: "Audit round 1",
        label: "R1",
        target: "demo",
        spanLabel: "round",
        openingNote: null,
        logPath: "/tmp/r1.log",
        markdownPath: null,
        phases: [
          {
            slotKey: "audit",
            phase: "audit",
            assistant: "claude",
            model: "claude-opus-5",
            effort: "xhigh",
            source: "settings",
          },
          {
            slotKey: "vet gbx",
            phase: "vet",
            assistant: "gemini",
            model: "gemini-4-neon",
            effort: "xhigh",
            source: "settings",
          },
        ],
        stopAfter: false,
      } satisfies ViewerEvent,
      "2",
    )
    auditStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: auditRun })
  })

  // Before the first slot starts, round-started alone adds no run strip row.
  assert.equal(container.querySelector('nav[data-strip-scope="run"]'), null)

  // The first audit opens separate round and phase rows under the run bar.
  await React.act(async () => {
    auditStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: auditRun.runId,
        timestamp: t0 + 30,
        type: "slot-started",
        laneId: "default",
        roundId: "r1",
        slotKey: "audit",
        phase: "audit",
        auditor: null,
        assistant: "claude",
        selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      } satisfies ViewerEvent,
      "3",
    )
  })
  const auditRunStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(auditRunStrip)
  assert.equal(
    auditRunStrip.querySelector('[aria-label="Rounds"]')?.textContent?.trim(),
    "R1",
  )
  assert.equal(
    auditRunStrip.querySelector('[aria-label="Phases"]')?.textContent?.trim(),
    "audit (abx)",
  )
  assert.equal(container.querySelector('[data-lane-id="default"] h2'), null)
  assert.equal(container.querySelector('[data-lane-id="default"] nav'), null)

  // Switch to the single-step implement run: S1 stays hidden at round-started and folds to S1 (gbx) when implement starts.
  const stepTab = container.querySelector('a[data-run-id="first-round-step"]')
  assert.ok(stepTab)
  await React.act(async () => {
    stepTab.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  const stepStream = latestSource("/api/runs/first-round-step/events")
  await React.act(async () => {
    stepStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: stepRun.runId,
        timestamp: t0 - 10_000,
        type: "run-started",
        command: stepRun.command,
        commandKind: stepRun.commandKind,
        target: stepRun.target,
        title: stepRun.title,
        continues: [],
      } satisfies ViewerEvent,
      "0",
    )
    stepStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: stepRun.runId,
        timestamp: t0 - 9_990,
        type: "lane-updated",
        laneId: "default",
        roundId: null,
        kind: "default",
        index: 1,
        label: "demo",
        assistant: null,
        model: null,
        effort: null,
        worktreePath: null,
        status: "in-progress",
      } satisfies ViewerEvent,
      "1",
    )
    stepStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: stepRun.runId,
        timestamp: t0 - 9_980,
        type: "round-started",
        laneId: "default",
        roundId: "s1",
        name: "Implement",
        title: "Step 1",
        label: "S1",
        target: "demo",
        spanLabel: "S1",
        openingNote: null,
        logPath: "/tmp/s1.log",
        markdownPath: null,
        phases: [
          {
            slotKey: "implement",
            phase: "implement",
            assistant: "gemini",
            model: "gemini-4-neon",
            effort: "xhigh",
            source: "settings",
          },
        ],
        stopAfter: false,
      } satisfies ViewerEvent,
      "2",
    )
    stepStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: stepRun })
  })
  assert.equal(container.querySelector('nav[data-strip-scope="run"]'), null)

  await React.act(async () => {
    stepStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: stepRun.runId,
        timestamp: t0 - 9_970,
        type: "slot-started",
        laneId: "default",
        roundId: "s1",
        slotKey: "implement",
        phase: "implement",
        auditor: null,
        assistant: "gemini",
        selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0, "S1"),
      } satisfies ViewerEvent,
      "3",
    )
  })
  const stepRunStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(stepRunStrip)
  assert.equal(stepRunStrip.querySelector('[aria-label="Phases"]'), null)
  assert.deepEqual(
    [...stepRunStrip.querySelectorAll("button")].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["S1 (gbx)"],
  )
  assert.ok(
    stepRunStrip.querySelector(
      'button[data-round-pill="s1"][data-phase-pill="s1::implement"]',
    ),
  )
  assert.equal(container.querySelector('[data-lane-id="default"] h2'), null)
  assert.equal(container.querySelector('[data-lane-id="default"] nav'), null)

  // Switch to the seed try: chain strips show from their first round (folding build 1 and keeping R1 unfolded),
  // while the seed try's run strip stays hidden for a single try-report and appears once a second seed's report starts.
  const seedTab = container.querySelector('a[data-run-id="first-round-seed"]')
  assert.ok(seedTab)
  await React.act(async () => {
    seedTab.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  const seedStream = latestSource("/api/runs/first-round-seed/events")
  let seedSeq = 0
  const emitSeed = (event: ViewerEvent) => {
    seedStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seedSeq++))
  }
  await React.act(async () => {
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 20_000,
      type: "run-started",
      command: seedTryRun.command,
      commandKind: seedTryRun.commandKind,
      target: seedTryRun.target,
      title: seedTryRun.title,
      continues: [],
    })
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_990,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "high",
      worktreePath: "/tmp/try-1",
      status: "building",
    })
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_990,
      type: "lane-updated",
      laneId: "chain-2",
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "codex",
      model: "gpt-6.2-astra",
      effort: "xhigh",
      worktreePath: "/tmp/try-2",
      status: "auditing",
    })
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_980,
      type: "round-started",
      laneId: "chain-1",
      roundId: "b1",
      name: "Seed build",
      title: "Seed build 1",
      label: "build 1",
      target: "try-fix-lock-1",
      spanLabel: "build 1",
      openingNote: null,
      logPath: "/tmp/b1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "implement 1",
          phase: "implement",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "high",
          source: "audit-round seed-try coders",
        },
      ],
      stopAfter: false,
    })
    seedStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: seedTryRun })
  })

  // Chain 1 has round-started for build 1 with no slots yet: no round strip renders.
  const chain1 = () => container.querySelector('[data-lane-id="chain-1"]')
  const chain2 = () => container.querySelector('[data-lane-id="chain-2"]')
  assert.equal(chain1()?.querySelector("nav"), null)

  // Start chain 1's single-phase build and chain 2's first multi-phase audit round, plus the first try-report.
  await React.act(async () => {
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_970,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "b1",
      slotKey: "implement 1",
      phase: "implement",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "build 1"),
    })
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_960,
      type: "round-started",
      laneId: "chain-2",
      roundId: "c2-r1",
      name: "Audit round",
      title: "Chain 2 round 1",
      label: "R1",
      target: "try-fix-lock-2",
      spanLabel: "chain 2",
      openingNote: null,
      logPath: "/tmp/c2-r1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "audit",
          phase: "audit",
          assistant: "codex",
          model: "gpt-6.2-astra",
          effort: "xhigh",
          source: "settings",
        },
        {
          slotKey: "vet abx",
          phase: "vet",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_950,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "c2-r1",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "chain 2"),
    })
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_940,
      type: "round-started",
      laneId: null,
      roundId: "report-1",
      name: "Try report",
      title: "Seed 1 report",
      label: "seed 1 report",
      target: "fix-lock",
      spanLabel: "report",
      openingNote: null,
      logPath: "/tmp/report-1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "try-report",
          phase: "try-report",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "high",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_930,
      type: "slot-started",
      laneId: null,
      roundId: "report-1",
      slotKey: "try-report",
      phase: "try-report",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "report"),
    })
  })

  // Chain 1 folds the build. Chain 2 shows audit below R1. One report adds no run strip.
  assert.equal(chain1()?.querySelector('nav [aria-label="Phases"]'), null)
  assert.deepEqual(
    [...(chain1()?.querySelectorAll("nav button") ?? [])].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["build 1 (abh)"],
  )
  assert.ok(
    chain1()?.querySelector(
      'button[data-round-pill="b1"][data-phase-pill="b1::implement 1"]',
    ),
  )
  assert.equal(
    chain2()?.querySelector('nav [aria-label="Rounds"]')?.textContent?.trim(),
    "R1",
  )
  assert.equal(
    chain2()?.querySelector('nav [aria-label="Phases"]')?.textContent?.trim(),
    "audit (otx)",
  )
  assert.equal(container.querySelector('nav[data-strip-scope="run"]'), null)

  // A second seed's try-report opens the seed try's run strip with both report buttons.
  await React.act(async () => {
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_920,
      type: "round-started",
      laneId: null,
      roundId: "report-2",
      name: "Try report",
      title: "Seed 2 report",
      label: "seed 2 report",
      target: "next-seed",
      spanLabel: "report",
      openingNote: null,
      logPath: "/tmp/report-2.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "try-report",
          phase: "try-report",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "high",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emitSeed({
      runId: seedTryRun.runId,
      timestamp: t0 - 19_910,
      type: "slot-started",
      laneId: null,
      roundId: "report-2",
      slotKey: "try-report",
      phase: "try-report",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "high", tag: "abh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "report"),
    })
  })
  const seedRunStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(seedRunStrip)
  assert.deepEqual(
    [...seedRunStrip.querySelectorAll("button")].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["seed 1 report (abh)", "seed 2 report (abh)"],
  )
})

test("renders restarted seed try earlier rounds, restart mark, delayed chain status badge, shared-chain kept chips, checked-audit vet labels and persistent earlier phase warnings", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/restart-seed-2",
  )
  const t0 = 1_700_005_000_000
  const currRun: ViewerRunEntry = {
    runId: "restart-seed-2",
    command: "pnpm audit-round file-audit build demo-seed",
    commandKind: "file-audit-build",
    target: "demo-seed",
    title: "Seed try of demo-seed",
    status: "running",
    startedAt: t0 + 60_000,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/restart-seed-2/events")
  let currSeq = 0
  const emitEarlier = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event)
  }
  const emitCurrent = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(currSeq++))
  }

  // Feed earlier run's build 1 and parallel R1 (with phase warning inside audit 2) BEFORE any current-run lane-updated.
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [currRun] })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0,
      type: "round-started",
      laneId: "chain-1",
      roundId: "build-1",
      name: "Seed build",
      title: "Seed build 1",
      label: "build 1",
      target: "try-demo-seed-1",
      spanLabel: "build 1",
      openingNote: null,
      logPath: "/tmp/prev-b1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "implement 1",
          phase: "implement",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 100,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "build-1",
      slotKey: "implement 1",
      phase: "implement",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "build 1", 0, 0),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 5_000,
      type: "text",
      laneId: "chain-1",
      roundId: "build-1",
      slotKey: "implement 1",
      text: "Earlier build 1 prose.",
      clock: clock(4_900, "build 1", 4_900, 4_900),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 6_000,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "build-1",
      slotKey: "implement 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(5_900, "build 1", 5_900, 5_900),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 7_000,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      name: "Audit round",
      title: "Earlier chain 1 round 1",
      label: "R1",
      target: "try-demo-seed-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/prev-r1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "audit 1",
          phase: "audit",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
          source: "settings",
        },
        {
          slotKey: "audit 2",
          phase: "audit",
          assistant: "codex",
          model: "gpt-6.2-astra",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 8_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      phaseGroupKey: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/seed-audit-1.abx.md",
      clock: clock(0, "chain 1", 120_000, 0),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 9_000,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 1",
      text: "Earlier audit 1 full findings.",
      clock: clock(1_000, "chain 1", 121_000, 1_000),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 9_500,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(1_500, "chain 1", 121_500, 1_500),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 10_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      phaseGroupKey: "audit",
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/evidence/seed-audit-2.otx.md",
      clock: clock(0, "chain 1", 122_000, 1_500),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 10_500,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 2",
      text: "Earlier audit 2 full findings.",
      clock: clock(500, "chain 1", 122_500, 2_000),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 10_600,
      type: "notice",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 2",
      level: "warning",
      text: "Audit 2 compacted once before restart.",
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 10_700,
      type: "notice",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: null,
      level: "warning",
      text: "Earlier chain notice that must stay in History.",
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 11_000,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 2",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(1_000, "chain 1", 123_000, 2_500),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 11_500,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      phaseGroupKey: "fix",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "chain 1", 123_000, 2_500),
    })
    emitEarlier({
      runId: "restart-seed-1",
      timestamp: t0 + 12_000,
      type: "text",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "fix",
      text: "Earlier fix attempt before stop.",
      clock: clock(500, "chain 1", 123_500, 3_000),
    })
    runStream.emitMessage(SSE_EVENT_EARLIER_RUN_END, {
      runId: "restart-seed-1",
      status: "interrupted",
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 60_000,
      type: "run-started",
      command: currRun.command,
      commandKind: currRun.commandKind,
      target: currRun.target,
      title: currRun.title,
      continues: ["try-demo-seed-1"],
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: currRun })
  })

  // Chain 1 created from earlier rounds renders immediately with no status badge and no earlier-run clock.
  const chain1 = () => container.querySelector('[data-lane-id="chain-1"]')
  assert.ok(chain1())
  assert.equal(chain1()?.querySelector("h2")?.textContent?.trim(), "Coder 1")
  assert.equal(
    chain1()
      ?.querySelector("h2")
      ?.parentElement?.querySelector("[data-status]"),
    null,
  )
  assert.equal(chain1()?.querySelector('[data-lane-clock="chain-1"]'), null)
  assert.doesNotMatch(
    container.textContent ?? "",
    /Earlier chain notice that must stay in History/,
  )
  // Run bar ai clock counts only the current call (0 s, not 2:03 min from earlier run).
  assert.match(container.textContent ?? "", /ai 0 s/)

  // Now the shown run sends lane-updated (`auditing`), opens continued R1 with two kept audits and starts vet 2 abx and vet 1 otx.
  await React.act(async () => {
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 63_000,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: "/tmp/repo-edu-try-demo-seed-1",
      status: "auditing",
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 63_100,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      name: "Audit round",
      title: "Continued chain 1 round 1",
      label: "R1",
      target: "try-demo-seed-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/curr-r1.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "audit 1",
          phase: "audit",
          assistant: "claude",
          model: "claude-opus-5",
          effort: "xhigh",
          source: "settings",
        },
        {
          slotKey: "audit 2",
          phase: "audit",
          assistant: "codex",
          model: "gpt-6.2-astra",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 63_110,
      type: "slot-kept",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      phaseGroupKey: "audit",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      reportPath: "/evidence/seed-audit-1.abx.md",
      outcome: "1 finding: B1",
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 63_120,
      type: "slot-kept",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      phaseGroupKey: "audit",
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      reportPath: "/evidence/seed-audit-2.otx.md",
      outcome: "1 finding: C1",
    })
  })

  // Before any live phase starts in continued R1, kept audits alone add no second R1 button or restart mark.
  assert.equal(
    chain1()?.querySelectorAll('nav [data-restart-mark="true"]').length,
    0,
  )
  assert.equal(
    chain1()
      ?.querySelector("h2")
      ?.parentElement?.querySelector('[data-status="auditing"]')
      ?.textContent?.trim(),
    "auditing",
  )

  // Live vet 2 abx starts: restart mark appears between earlier R1 and continued R1, kept chips precede vet (abx on 2 otx).
  await React.act(async () => {
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 64_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "vet 2 abx",
      phase: "vet",
      auditor: 2,
      phaseGroupKey: "vet",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/seed-vet-2.abx.md",
      clock: clock(0, "chain 1", 0, 0),
    })
  })

  const nav = chain1()?.querySelector("nav")
  assert.ok(nav)
  assert.equal(nav.querySelectorAll('[data-restart-mark="true"]').length, 1)
  assert.deepEqual(
    [...nav.querySelectorAll("button")].map((btn) => btn.textContent?.trim()),
    [
      "build 1 (abx)",
      "R1",
      "R1",
      "audit 1 (abx)",
      "audit 2 (otx)",
      "vet (abx on 2 otx)",
    ],
  )
  // Verify exact DOM order of rounds and restart mark without relying on divider styling.
  assert.deepEqual(
    [
      ...nav.querySelectorAll('[data-round-pill], [data-restart-mark="true"]'),
    ].map(
      (element) =>
        element.getAttribute("data-round-pill") ??
        (element.getAttribute("data-restart-mark") === "true"
          ? "RESTART"
          : "OTHER"),
    ),
    [
      "restart-seed-1::build-1",
      "restart-seed-1::chain-1-round-1",
      "RESTART",
      "chain-1-round-1",
    ],
  )

  const scroll = t.mock.method(
    window.HTMLButtonElement.prototype,
    "scrollIntoView",
  )
  const checkChainVisibleRound = (roundId: string) => {
    const round = nav.querySelector(`button[data-round-pill="${roundId}"]`)
    assert.ok(round)
    const roundList = round.parentElement
    assert.ok(roundList)
    assert.ok(roundList.classList.contains("overflow-x-auto"))
    assert.ok(roundList.classList.contains("scrollbar-none"))
    scroll.mock.resetCalls()
    roundList.dispatchEvent(new window.Event("resize"))
    assert.equal(scroll.mock.callCount(), 1)
    assert.equal(scroll.mock.calls[0].this, round)
    scroll.mock.resetCalls()
    round.dispatchEvent(new window.Event("resize"))
    assert.equal(scroll.mock.callCount(), 1)
    assert.equal(scroll.mock.calls[0].this, round)
  }
  checkChainVisibleRound("chain-1-round-1")

  // Second vet joins: chip updates to vet (abx on 2 otx, otx on 1 abx).
  await React.act(async () => {
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 65_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "vet 1 otx",
      phase: "vet",
      auditor: 1,
      phaseGroupKey: "vet",
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/evidence/seed-vet-1.otx.md",
      clock: clock(0, "chain 1", 1_000, 1_000),
    })
  })
  assert.equal(
    nav
      .querySelector('button[data-phase-pill="chain-1-round-1::vet"]')
      ?.textContent?.trim(),
    "vet (abx on 2 otx, otx on 1 abx)",
  )

  // Clicking kept chip `audit 2 (otx)` stays on continued R1 and opens the earlier audit 2's full pane with its warning.
  const keptAudit2Btn = nav.querySelector(
    'button[data-kept-slot="chain-1-round-1::audit 2"]',
  )
  assert.ok(keptAudit2Btn)
  await React.act(async () => {
    keptAudit2Btn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(keptAudit2Btn.getAttribute("aria-pressed"), "true")
  assert.match(chain1()?.textContent ?? "", /Earlier audit 2 full findings\./)
  assert.match(
    chain1()?.textContent ?? "",
    /Audit 2 compacted once before restart\./,
  )
  assert.match(chain1()?.textContent ?? "", /Follow latest/)

  // Switching directly to the stopped attempt (which reached fix) keeps the audit group selected rather than falling back to fix.
  const earlierR1Btn = nav.querySelector(
    'button[data-round-pill="restart-seed-1::chain-1-round-1"]',
  )
  assert.ok(earlierR1Btn)
  await React.act(async () => {
    earlierR1Btn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(
    nav
      .querySelector(
        'button[data-phase-pill="restart-seed-1::chain-1-round-1::audit"]',
      )
      ?.getAttribute("aria-pressed"),
    "true",
  )
  assert.match(
    chain1()?.textContent ?? "",
    /Audit 2 compacted once before restart\./,
  )
  assert.doesNotMatch(
    chain1()?.textContent ?? "",
    /Earlier fix attempt before stop\./,
  )

  // Switching back to continued R1 preserves the numbered audit 2 kept-chip selection.
  const currentR1Btn = nav.querySelector(
    'button[data-round-pill="chain-1-round-1"]',
  )
  assert.ok(currentR1Btn)
  await React.act(async () => {
    currentR1Btn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(
    nav
      .querySelector('button[data-kept-slot="chain-1-round-1::audit 2"]')
      ?.getAttribute("aria-pressed"),
    "true",
  )

  // Switching to earlier build 1 hides audit 2's warning; switching back to earlier R1 keeps the audit group and its warning in view.
  const earlierBuildBtn = nav.querySelector(
    'button[data-round-pill="restart-seed-1::build-1"]',
  )
  assert.ok(earlierBuildBtn)
  await React.act(async () => {
    earlierBuildBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(chain1()?.textContent ?? "", /Earlier build 1 prose\./)
  assert.doesNotMatch(
    chain1()?.textContent ?? "",
    /Audit 2 compacted once before restart\./,
  )
  checkChainVisibleRound("restart-seed-1::build-1")

  await React.act(async () => {
    earlierR1Btn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(
    nav
      .querySelector(
        'button[data-phase-pill="restart-seed-1::chain-1-round-1::audit"]',
      )
      ?.getAttribute("aria-pressed"),
    "true",
  )
  assert.match(
    chain1()?.textContent ?? "",
    /Audit 2 compacted once before restart\./,
  )
  assert.doesNotMatch(
    chain1()?.textContent ?? "",
    /Earlier fix attempt before stop\./,
  )

  // Follow latest returns to continued R1's live vet pane.
  const followBtn = [...(chain1()?.querySelectorAll("button") ?? [])].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followBtn)
  await React.act(async () => {
    followBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    nav
      .querySelector('button[data-phase-pill="chain-1-round-1::vet"]')
      ?.getAttribute("aria-pressed"),
    "true",
  )
  checkChainVisibleRound("chain-1-round-1")
})

test("renders kept audit fallback pane without earlier log, resolves waiting-ruling links across kept chips and earlier slots, and applies earlier ending status to auditor headers", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/restart-plan-3",
  )
  const t0 = 1_700_006_000_000
  const currRun: ViewerRunEntry = {
    runId: "restart-plan-3",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "running",
    startedAt: t0 + 50_000,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/restart-plan-3/events")
  let seq = 0
  const emitEarlier = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event)
  }
  const emitCurrent = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [currRun] })
    // Earlier run 1 ended disconnected with two auditors left in-progress on detail R2 (like log e3052733).
    for (const idx of [1, 2]) {
      emitEarlier({
        runId: "restart-plan-1",
        timestamp: t0 + idx,
        type: "lane-updated",
        laneId: `auditor-${idx}`,
        roundId: "r2",
        kind: "auditor",
        index: idx,
        label: `Auditor ${idx}`,
        assistant: idx === 1 ? "claude" : "gemini",
        model: idx === 1 ? "claude-opus-5" : "gemini-4-neon",
        effort: "xhigh",
        worktreePath: null,
        status: "in-progress",
      })
    }
    emitEarlier({
      runId: "restart-plan-1",
      timestamp: t0 + 10,
      type: "round-started",
      laneId: null,
      roundId: "r2",
      name: "Audit round",
      title: "Detailing round 2",
      label: "detail R2",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/p1-r2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emitEarlier({
      runId: "restart-plan-1",
      timestamp: t0 + 20,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r2",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/p1-audit-1.md",
      clock: clock(0),
    })
    emitEarlier({
      runId: "restart-plan-1",
      timestamp: t0 + 25,
      type: "text",
      laneId: "auditor-1",
      roundId: "r2",
      slotKey: "audit 1",
      text: "Disconnected auditor 1 prose.",
      clock: clock(5_000, "round", 5_000, 5_000),
    })
    emitEarlier({
      runId: "restart-plan-1",
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r2",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/p1-audit-2.md",
      clock: clock(0),
    })
    runStream.emitMessage(SSE_EVENT_EARLIER_RUN_END, {
      runId: "restart-plan-1",
      status: "disconnected",
    })

    // Earlier run 2 ran a single-auditor round R3 that finished its audit and was interrupted during vet.
    emitEarlier({
      runId: "restart-plan-2",
      timestamp: t0 + 10_000,
      type: "round-started",
      laneId: "default",
      roundId: "r3",
      name: "Audit round",
      title: "Detailing round 3",
      label: "detail R3",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/p2-r3.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emitEarlier({
      runId: "restart-plan-2",
      timestamp: t0 + 10_100,
      type: "slot-started",
      laneId: "default",
      roundId: "r3",
      slotKey: "vet abx",
      phase: "vet",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/p2-vet.abx.md",
      clock: clock(2_000, "round", 2_000, 2_000),
    })
    emitEarlier({
      runId: "restart-plan-2",
      timestamp: t0 + 10_200,
      type: "text",
      laneId: "default",
      roundId: "r3",
      slotKey: "vet abx",
      text: "Earlier run 2 vet prose.",
      clock: clock(2_100, "round", 2_100, 2_100),
    })
    runStream.emitMessage(SSE_EVENT_EARLIER_RUN_END, {
      runId: "restart-plan-2",
      status: "interrupted",
    })

    // Shown run 3 continues detail R3 on default lane with a kept audit whose earlier log is NOT loaded, plus live vet gbx.
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 50_000,
      type: "run-started",
      command: currRun.command,
      commandKind: currRun.commandKind,
      target: currRun.target,
      title: currRun.title,
      continues: ["demo"],
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 50_010,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
      kind: "default",
      index: 1,
      label: "demo",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "in-progress",
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 50_020,
      type: "round-started",
      laneId: "default",
      roundId: "r3",
      name: "Audit round",
      title: "Continued detailing round 3",
      label: "detail R3",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/p3-r3.log",
      markdownPath: null,
      phases: [
        {
          slotKey: "audit",
          phase: "audit",
          assistant: "codex",
          model: "gpt-6.2-astra",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 50_025,
      type: "slot-kept",
      laneId: "default",
      roundId: "r3",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      phaseGroupKey: "audit",
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      reportPath: "/evidence/unloaded-audit.otx.md",
      outcome: "2 findings: B1 C1",
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 50_030,
      type: "slot-started",
      laneId: "default",
      roundId: "r3",
      slotKey: "vet gbx",
      phase: "vet",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: "/evidence/p3-vet.gbx.md",
      clock: clock(0),
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 50_040,
      type: "ruling-requested",
      laneId: "default",
      roundId: "r3",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "Continued detailing round 3",
        ruling: null,
        reports: [
          "/evidence/unloaded-audit.otx.md",
          "/evidence/p2-vet.abx.md",
          "/evidence/not-loaded-anywhere.md",
        ],
        fixerSide: "neither",
        questions: [{ finding: 1, needs: "choice" }],
        panel: ["abx", "gbx"],
      },
      rulingText: null,
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: currRun })
  })

  // Restart marks stay with the rounds. The kept audit precedes the live vet below.
  const runStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(runStrip)
  assert.equal(
    runStrip.querySelectorAll(
      '[aria-label="Rounds"] [data-restart-mark="true"]',
    ).length,
    2,
  )
  assert.deepEqual(
    [...runStrip.querySelectorAll('[aria-label="Rounds"] button')].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["detail R2", "detail R3", "detail R3"],
  )
  assert.deepEqual(
    [...runStrip.querySelectorAll('[aria-label="Phases"] button')].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["audit (otx)", "vet (gbx)"],
  )

  // Waiting ruling links: unloaded kept audit opens its kept-facts pane, earlier vet opens earlier run 2's slot, unknown path stays plain.
  const keptAuditLink = container.querySelector(
    'button[data-report-link="/evidence/unloaded-audit.otx.md"]',
  )
  const earlierVetLink = container.querySelector(
    'button[data-report-link="/evidence/p2-vet.abx.md"]',
  )
  const missingPlain = container.querySelector(
    'span[data-report-plain="/evidence/not-loaded-anywhere.md"]',
  )
  assert.ok(keptAuditLink)
  assert.ok(earlierVetLink)
  assert.ok(missingPlain)

  await React.act(async () => {
    keptAuditLink.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  const keptPane = container.querySelector('[data-kept-pane="r3::audit"]')
  assert.ok(keptPane)
  assert.equal(keptPane.getAttribute("data-focused"), "true")
  assert.match(keptPane.textContent ?? "", /codex gpt-6\.2-astra xhigh/)
  assert.equal(
    keptPane
      .querySelector(
        '[data-kept-report-path="/evidence/unloaded-audit.otx.md"]',
      )
      ?.textContent?.trim(),
    "/evidence/unloaded-audit.otx.md",
  )

  await React.act(async () => {
    earlierVetLink.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(container.textContent ?? "", /Earlier run 2 vet prose\./)

  // Selecting earlier run 1's detail R2 shows both auditor headers as `disconnected` while the run bar stays `awaiting ruling`.
  const r2Btn = runStrip.querySelector(
    'button[data-round-pill="restart-plan-1::r2"]',
  )
  assert.ok(r2Btn)
  await React.act(async () => {
    r2Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const auditor1 = container.querySelector('[data-lane-id="auditor-1"]')
  const auditor2 = container.querySelector('[data-lane-id="auditor-2"]')
  assert.ok(auditor1)
  assert.ok(auditor2)
  assert.equal(
    auditor1
      .querySelector("h2")
      ?.parentElement?.querySelector('[data-status="disconnected"]')
      ?.textContent?.trim(),
    "disconnected",
  )
  assert.equal(
    auditor2
      .querySelector("h2")
      ?.parentElement?.querySelector('[data-status="disconnected"]')
      ?.textContent?.trim(),
    "disconnected",
  )
  assert.equal(
    container
      .querySelector("main h1")
      ?.parentElement?.querySelector('[data-status="awaiting-ruling"]')
      ?.textContent?.trim(),
    "awaiting ruling",
  )
})

test("hides kept chips in unopened auditor columns and falls back waiting-ruling links to loaded earlier slots", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/par-cont-2",
  )
  const t0 = 1_700_007_000_000
  const currRun: ViewerRunEntry = {
    runId: "par-cont-2",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Parallel round of demo",
    status: "running",
    startedAt: t0 + 30_000,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/par-cont-2/events")
  let seq = 0
  const emitEarlier = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event)
  }
  const emitCurrent = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [currRun] })
    // Earlier run loaded audit 1 only (audit 2's earlier log is absent).
    emitEarlier({
      runId: "par-cont-1",
      timestamp: t0,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "r1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: null,
      status: "finished",
    })
    emitEarlier({
      runId: "par-cont-1",
      timestamp: t0 + 5,
      type: "round-started",
      laneId: null,
      roundId: "r1",
      name: "Audit round",
      title: "Earlier round 1",
      label: "R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/par1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emitEarlier({
      runId: "par-cont-1",
      timestamp: t0 + 10,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/par-audit-1.md",
      clock: clock(0),
    })
    emitEarlier({
      runId: "par-cont-1",
      timestamp: t0 + 15,
      type: "text",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      text: "Loaded earlier auditor 1 prose.",
      clock: clock(100),
    })
    emitEarlier({
      runId: "par-cont-1",
      timestamp: t0 + 20,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(200),
    })
    runStream.emitMessage(SSE_EVENT_EARLIER_RUN_END, {
      runId: "par-cont-1",
      status: "interrupted",
    })

    // Continued run keeps both audit 1 and audit 2, runs no auditor phases yet and hits a pre-fix ruling wait.
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 30_000,
      type: "run-started",
      command: currRun.command,
      commandKind: currRun.commandKind,
      target: currRun.target,
      title: currRun.title,
      continues: ["demo"],
    })
    for (const idx of [1, 2]) {
      emitCurrent({
        runId: currRun.runId,
        timestamp: t0 + 30_000 + idx,
        type: "lane-updated",
        laneId: `auditor-${idx}`,
        roundId: "r-fix-only",
        kind: "auditor",
        index: idx,
        label: `Auditor ${idx}`,
        assistant: idx === 1 ? "claude" : "gemini",
        model: idx === 1 ? "claude-opus-5" : "gemini-4-neon",
        effort: "xhigh",
        worktreePath: null,
        status: "finished",
      })
    }
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 30_010,
      type: "round-started",
      laneId: null,
      roundId: "r-fix-only",
      name: "Audit round",
      title: "Continued pre-fix round",
      label: "R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/par2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 30_011,
      type: "slot-kept",
      laneId: "auditor-1",
      roundId: "r-fix-only",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      phaseGroupKey: "audit 1",
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      reportPath: "/evidence/par-audit-1.md",
      outcome: "1 finding: B1",
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 30_012,
      type: "slot-kept",
      laneId: "auditor-2",
      roundId: "r-fix-only",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      phaseGroupKey: "audit 2",
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      reportPath: "/evidence/par-audit-2-absent.md",
      outcome: "0 findings",
    })
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 30_020,
      type: "ruling-requested",
      laneId: null,
      roundId: "r-fix-only",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "Continued pre-fix round",
        ruling: null,
        reports: [
          "/evidence/par-audit-1.md",
          "/evidence/par-audit-2-absent.md",
        ],
        fixerSide: "neither",
        questions: [{ finding: 1, needs: "choice" }],
        panel: ["abx", "gbx"],
      },
      rulingText: null,
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: currRun })
  })

  // Kept audits alone add no r-fix-only round button and open no auditor-2 column.
  const runStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(runStrip)
  assert.deepEqual(
    [...runStrip.querySelectorAll("button")].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["R1"],
  )
  assert.equal(
    runStrip.querySelector('button[data-round-pill="r-fix-only"]'),
    null,
  )
  assert.equal(container.querySelector('[data-lane-id="auditor-2"]'), null)

  // Unshown kept audit 1 links to the loaded earlier run's slot; unloaded unshown kept audit 2 stays plain text.
  const audit1Link = container.querySelector(
    'button[data-report-link="/evidence/par-audit-1.md"]',
  )
  const audit2Plain = container.querySelector(
    'span[data-report-plain="/evidence/par-audit-2-absent.md"]',
  )
  assert.ok(audit1Link)
  assert.ok(audit2Plain)

  await React.act(async () => {
    audit1Link.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(container.textContent ?? "", /Loaded earlier auditor 1 prose\./)

  // Once auditor-2 opens a live vet phase, the view automatically follows the new live round r-fix-only,
  // opening auditor-2 with kept chip `audit 2 (gbx)` before plain `vet (otx)` (not a chain pane), while auditor-1 stays closed.
  await React.act(async () => {
    emitCurrent({
      runId: currRun.runId,
      timestamp: t0 + 30_030,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r-fix-only",
      slotKey: "vet 2 otx",
      phase: "vet",
      auditor: 2,
      assistant: "codex",
      selection: { model: "gpt-6.2-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
  })
  assert.equal(container.querySelector('[data-lane-id="auditor-1"]'), null)
  const auditor2 = container.querySelector('[data-lane-id="auditor-2"]')
  assert.ok(auditor2)
  assert.deepEqual(
    [...auditor2.querySelectorAll("nav button")].map((btn) =>
      btn.textContent?.trim(),
    ),
    ["audit 2 (gbx)", "vet (otx)"],
  )
  // Now audit 2's kept chip IS shown, so its ruling link becomes clickable (opening its kept fallback pane),
  // while unshown audit 1 still falls back to the loaded earlier run's slot and holds the run with Follow latest.
  const audit2LinkNow = container.querySelector(
    'button[data-report-link="/evidence/par-audit-2-absent.md"]',
  )
  assert.ok(audit2LinkNow)
  await React.act(async () => {
    audit2LinkNow.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.ok(container.querySelector('[data-kept-pane="r-fix-only::audit 2"]'))

  const audit1LinkStillEarlier = container.querySelector(
    'button[data-report-link="/evidence/par-audit-1.md"]',
  )
  assert.ok(audit1LinkStillEarlier)
  await React.act(async () => {
    audit1LinkStillEarlier.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.match(container.textContent ?? "", /Loaded earlier auditor 1 prose\./)
  const followLatestBtn = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followLatestBtn)
  await React.act(async () => {
    followLatestBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(container.querySelector('[data-lane-id="auditor-1"]'), null)
  assert.ok(container.querySelector('[data-lane-id="auditor-2"]'))
})

test("shows single-lane phases below the scrollable rounds and keeps the clock with the rounds", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/long-single-lane",
  )
  const t0 = 1_700_007_000_000
  const run: ViewerRunEntry = {
    runId: "long-single-lane",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/long-single-lane/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }
  const emitRound = (
    offset: number,
    roundId: string,
    label: string,
    spanLabel: string,
    phases: Extract<ViewerEvent, { type: "round-started" }>["phases"],
  ) =>
    emit({
      runId: run.runId,
      timestamp: t0 + offset,
      type: "round-started",
      laneId: null,
      roundId,
      name: `${spanLabel} ${label}`,
      title: `${spanLabel} ${label}`,
      label,
      target: "demo",
      spanLabel,
      openingNote: null,
      logPath: `/tmp/${roundId}.log`,
      markdownPath: null,
      phases,
      stopAfter: false,
    })
  const emitSlot = (
    offset: number,
    roundId: string,
    slotKey: string,
    phase: Extract<ViewerEvent, { type: "slot-started" }>["phase"],
    assistant: "claude" | "codex" | "gemini",
    model: string,
    tag: string,
    finished: boolean,
  ) => {
    emit({
      runId: run.runId,
      timestamp: t0 + offset,
      type: "slot-started",
      laneId: "default",
      roundId,
      slotKey,
      phase,
      auditor: null,
      assistant,
      selection: { model, effort: "xhigh", tag },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "round", offset * 10, 0),
    })
    if (finished) {
      emit({
        runId: run.runId,
        timestamp: t0 + offset + 30,
        type: "slot-finished",
        laneId: "default",
        roundId,
        slotKey,
        status: "finished",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(30, "round", offset * 10 + 30, 30),
      })
    }
  }
  const auditPhase = {
    slotKey: "audit",
    phase: "audit" as const,
    assistant: "codex" as const,
    model: "gpt-6.2-astra",
    effort: "xhigh" as const,
    source: "settings",
  }
  const vetPhase = (slotKey: string, assistant: "claude" | "gemini") => ({
    slotKey,
    phase: "vet" as const,
    assistant,
    model: assistant === "claude" ? "claude-opus-5" : "gemini-4-neon",
    effort: "xhigh" as const,
    source: "settings",
  })

  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [run] })
    emit({
      runId: run.runId,
      timestamp: t0,
      type: "run-started",
      command: run.command,
      commandKind: run.commandKind,
      target: run.target,
      title: run.title,
      continues: [],
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 10,
      type: "lane-updated",
      laneId: "default",
      roundId: null,
      kind: "default",
      index: 1,
      label: "demo",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "in-progress",
    })
    for (const [offset, stepId, label] of [
      [100, "s1", "S1"],
      [200, "s2", "S2"],
      [300, "s3", "S3"],
    ] as const) {
      emitRound(offset, stepId, label, "step", [
        {
          slotKey: "implement",
          phase: "implement",
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "xhigh",
          source: "settings",
        },
      ])
      emitSlot(
        offset + 10,
        stepId,
        "implement",
        "implement",
        "gemini",
        "gemini-4-neon",
        "gbx",
        true,
      )
    }
    for (const [offset, roundId, label] of [
      [400, "s1-r1", "S1 R1"],
      [500, "s2-3-r1", "S2-3 R1"],
    ] as const) {
      emitRound(offset, roundId, label, "round", [
        auditPhase,
        vetPhase("vet abx", "claude"),
      ])
      emitSlot(
        offset + 10,
        roundId,
        "audit",
        "audit",
        "codex",
        "gpt-6.2-astra",
        "otx",
        true,
      )
    }
    emitRound(600, "s2-3-r2", "S2-3 R2", "round", [
      auditPhase,
      vetPhase("vet abx", "claude"),
      vetPhase("vet gbx", "gemini"),
    ])
    emitSlot(
      610,
      "s2-3-r2",
      "audit",
      "audit",
      "codex",
      "gpt-6.2-astra",
      "otx",
      true,
    )
    emitSlot(
      660,
      "s2-3-r2",
      "vet abx",
      "vet",
      "claude",
      "claude-opus-5",
      "abx",
      false,
    )
    emitSlot(
      670,
      "s2-3-r2",
      "vet gbx",
      "vet",
      "gemini",
      "gemini-4-neon",
      "gbx",
      false,
    )
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  const runStrip = container.querySelector('nav[data-strip-scope="run"]')
  assert.ok(runStrip)
  const roundList = runStrip.querySelector('[aria-label="Rounds"]')
  const phaseList = runStrip.querySelector('[aria-label="Phases"]')
  assert.ok(roundList)
  assert.ok(phaseList)
  const selectedRound = roundList.querySelector(
    'button[data-round-pill="s2-3-r2"]',
  )
  const auditChip = phaseList.querySelector(
    'button[data-phase-pill="s2-3-r2::audit"]',
  )
  const vetChip = phaseList.querySelector(
    'button[data-phase-pill="s2-3-r2::vet"]',
  )
  assert.ok(selectedRound)
  assert.ok(auditChip)
  assert.ok(vetChip)
  assert.equal(auditChip.textContent?.trim(), "audit (otx)")
  assert.equal(vetChip.textContent?.trim(), "vet (abx gbx)")

  // The two rows scroll independently. The clock stays outside both scroll areas.
  const roundClock = runStrip.querySelector('[data-round-clock="s2-3-r2"]')
  assert.ok(roundClock)
  assert.ok(runStrip.classList.contains("flex-col"))
  assert.ok(roundList.classList.contains("overflow-x-auto"))
  assert.ok(roundList.classList.contains("scrollbar-none"))
  assert.ok(phaseList.classList.contains("overflow-x-auto"))
  assert.ok(phaseList.classList.contains("scrollbar-none"))
  assert.equal(roundList.contains(roundClock), false)
  assert.equal(phaseList.contains(roundClock), false)
  assert.equal(roundList.querySelectorAll("[data-round-pill]").length, 6)
  assert.equal(phaseList.querySelectorAll("[data-phase-pill]").length, 2)

  // Narrowing the round list or resizing the selected round button keeps it visible.
  const scroll = t.mock.method(
    window.HTMLButtonElement.prototype,
    "scrollIntoView",
  )
  roundList.dispatchEvent(new window.Event("resize"))
  assert.equal(scroll.mock.callCount(), 1)
  assert.equal(scroll.mock.calls[0].this, selectedRound)
  scroll.mock.resetCalls()
  selectedRound.dispatchEvent(new window.Event("resize"))
  assert.equal(scroll.mock.callCount(), 1)
  assert.equal(scroll.mock.calls[0].this, selectedRound)

  // Selecting an earlier round brings it into view and replaces the phase row.
  const earlierRound = roundList.querySelector(
    'button[data-round-pill="s1-r1"]',
  )
  assert.ok(earlierRound)
  await React.act(async () => {
    earlierRound.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  const earlierAudit = runStrip.querySelector(
    '[aria-label="Phases"] button[data-phase-pill="s1-r1::audit"]',
  )
  assert.ok(earlierAudit)
  assert.equal(runStrip.contains(vetChip), false)
  scroll.mock.resetCalls()
  roundList.dispatchEvent(new window.Event("resize"))
  assert.equal(scroll.mock.callCount(), 1)
  assert.equal(scroll.mock.calls[0].this, earlierRound)
})

test("sheds secondary top-bar labels gradually by available width instead of fixed breakpoints", async (t) => {
  const { window, container, latestSource } = await mountViewer(t, "/")
  const t0 = 1_700_000_900_000

  const activeRun: ViewerRunEntry = {
    runId: "active-1",
    command: "pnpm audit-round round viewer-header-cleanup",
    commandKind: "round",
    target: "viewer-header-cleanup",
    title: "Planning round of viewer-header-cleanup",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const finishedRun: ViewerRunEntry = {
    runId: "done-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "finished",
    startedAt: t0 - 60_000,
    endedAt: t0 - 30_000,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, {
      runs: [activeRun, finishedRun],
    })
  })

  const headerInner = container.querySelector("header > div")
  assert.ok(headerInner)
  let width = 900
  Object.defineProperty(headerInner, "clientWidth", {
    configurable: true,
    get: () => width,
  })
  const resizeTo = async (nextWidth: number) => {
    width = nextWidth
    await React.act(async () => {
      headerInner.dispatchEvent(new window.Event("resize"))
    })
  }
  const isCollapsed = (key: string) =>
    headerInner
      .querySelector(`[data-switcher-slot="${key}"]`)
      ?.getAttribute("data-collapsed") === "true"
  const isDotOnly = (runId: string) =>
    headerInner
      .querySelector(`[data-run-id="${runId}"] [data-status]`)
      ?.getAttribute("data-dot-only") === "true"

  // At 900px (narrower than old 1280px/1024px breakpoints), spare space keeps every label visible.
  await resizeTo(900)
  assert.equal(isCollapsed("url"), false)
  assert.equal(isCollapsed("active-label"), false)
  assert.equal(isCollapsed("connected-label"), false)
  assert.equal(isCollapsed("brand-title"), false)
  assert.equal(isCollapsed("brand-icon"), false)
  assert.equal(isCollapsed("history-icon-left"), false)
  assert.equal(isDotOnly("active-1"), false)

  // Sheds URL first.
  await resizeTo(750)
  assert.equal(isCollapsed("url"), true)
  assert.equal(isCollapsed("active-label"), false)
  assert.equal(isCollapsed("connected-label"), false)
  assert.equal(isCollapsed("brand-title"), false)

  // Sheds Active and Connected labels next while keeping the title.
  await resizeTo(620)
  assert.equal(isCollapsed("active-label"), true)
  assert.equal(isCollapsed("connected-label"), true)
  assert.equal(isCollapsed("brand-title"), false)
  assert.equal(isDotOnly("active-1"), false)

  // Sheds the brand title and divider next while keeping the monitor icon and full badge.
  await resizeTo(460)
  assert.equal(isCollapsed("brand-title"), true)
  assert.equal(isCollapsed("brand-divider"), true)
  assert.equal(isCollapsed("brand-icon"), false)
  assert.equal(isDotOnly("active-1"), false)

  // Compacts active status badge to a dot before hiding decorative icons.
  await resizeTo(390)
  assert.equal(isDotOnly("active-1"), true)
  assert.equal(isCollapsed("brand-icon"), false)
  assert.equal(isCollapsed("history-icon-left"), false)

  // Hides brand icon, then History icons at ultra-narrow widths while keeping History (1) visible.
  await resizeTo(280)
  assert.equal(isCollapsed("brand-icon"), true)
  assert.equal(isCollapsed("history-icon-left"), false)

  await resizeTo(240)
  assert.equal(isCollapsed("history-icon-left"), true)
  assert.equal(isCollapsed("history-icon-right"), true)
  assert.ok(headerInner.querySelector('[data-history-trigger="true"]'))
  assert.match(
    headerInner.querySelector('[data-history-trigger="true"]')?.textContent ??
      "",
    /History \(1\)/,
  )

  // Keeps "Reconnecting…" text visible past normal connected-label hiding when disconnected.
  await React.act(async () => {
    globalStream.emitClosedError()
  })
  await resizeTo(690)
  assert.equal(isCollapsed("active-label"), true)
  assert.equal(isCollapsed("connected-label"), false)
  assert.match(container.textContent ?? "", /Reconnecting…/)

  // Re-widening restores every collapsed element and full status badge.
  await React.act(async () => {
    globalStream.emitOpen()
  })
  await resizeTo(900)
  assert.equal(isCollapsed("url"), false)
  assert.equal(isCollapsed("active-label"), false)
  assert.equal(isCollapsed("brand-title"), false)
  assert.equal(isDotOnly("active-1"), false)
})

test("moves excess simultaneous active runs into a +N overflow menu while keeping selected and waiting-ruling runs prioritised", async (t) => {
  const { window, container, latestSource } = await mountViewer(t, "/")
  const t0 = 1_700_001_000_000

  const makeRun = (
    runId: string,
    target: string,
    status: ViewerRunEntry["status"] = "running",
  ): ViewerRunEntry => ({
    runId,
    command: `pnpm audit-round round ${target}`,
    commandKind: "round",
    target,
    title: `Planning round of ${target}`,
    status,
    startedAt: t0,
    endedAt: null,
    waitingRulings:
      status === "awaiting-ruling"
        ? [
            {
              target,
              title: `Ruling for ${target}`,
              laneId: null,
              roundId: "r1",
              slotKey: null,
            },
          ]
        : [],
  })

  const runs: ViewerRunEntry[] = [
    makeRun("plan-1", "alpha-plan-work", "running"),
    makeRun("plan-2", "beta-plan-work", "running"),
    makeRun("plan-3", "gamma-plan-work", "running"),
    makeRun("plan-4", "delta-plan-work", "awaiting-ruling"),
    makeRun("plan-5", "epsilon-work", "awaiting-ruling"),
    {
      runId: "hist-1",
      command: "pnpm audit-round round done",
      commandKind: "round",
      target: "done",
      title: "Done run",
      status: "finished",
      startedAt: t0 - 60_000,
      endedAt: t0 - 30_000,
      waitingRulings: [],
    },
  ]

  const globalStream = latestSource("/api/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs })
  })

  const headerInner = container.querySelector("header > div")
  assert.ok(headerInner)
  let width = 1100
  Object.defineProperty(headerInner, "clientWidth", {
    configurable: true,
    get: () => width,
  })
  const resizeTo = async (nextWidth: number) => {
    width = nextWidth
    await React.act(async () => {
      headerInner.dispatchEvent(new window.Event("resize"))
    })
  }

  // At 1100px, secondary chrome yields so all 5 simultaneous runs stay visible with compact dot badges.
  await resizeTo(1100)
  assert.equal(headerInner.querySelectorAll("nav a[data-run-id]").length, 5)
  assert.equal(
    headerInner.querySelector('[data-active-overflow-trigger="true"]'),
    null,
  )
  assert.equal(
    headerInner
      .querySelector('[data-run-id="plan-1"] [data-status]')
      ?.getAttribute("data-dot-only"),
    "true",
  )

  // At 480px, excess runs move to +3 while selected plan-1 and awaiting-ruling plan-4 stay visible,
  // and +3 gets the waiting-ruling highlight because plan-5 overflowed.
  await resizeTo(480)
  const visibleIds = [
    ...headerInner.querySelectorAll("nav a[data-run-id]"),
  ].map((el) => el.getAttribute("data-run-id"))
  assert.deepEqual(visibleIds, ["plan-1", "plan-4"])

  const overflowTrigger = headerInner.querySelector(
    '[data-active-overflow-trigger="true"]',
  )
  assert.ok(overflowTrigger)
  assert.equal(overflowTrigger.textContent?.trim(), "+3")
  assert.equal(overflowTrigger.getAttribute("data-awaiting-ruling"), "true")

  // Opening +3 lists overflowed runs and clicking one selects and promotes it into the visible bar.
  await React.act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    overflowTrigger.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        button: 0,
        ctrlKey: false,
        bubbles: true,
      }),
    )
  })
  assert.match(window.document.body.textContent ?? "", /More active runs/)
  assert.equal(window.document.querySelector("[data-history-index]"), null)
  const gammaLink = window.document.querySelector('a[data-run-id="plan-3"]')
  assert.ok(gammaLink)
  assert.ok(window.document.querySelector('a[data-run-id="plan-5"]'))

  await React.act(async () => {
    gammaLink.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  assert.equal(window.location.pathname, "/runs/plan-3")
  assert.ok(latestSource("/api/runs/plan-3/events"))
  const visibleAfterClick = [
    ...headerInner.querySelectorAll("nav a[data-run-id]"),
  ].map((el) => el.getAttribute("data-run-id"))
  assert.deepEqual(visibleAfterClick, ["plan-3", "plan-4"])
})

test("renders Stop after round in the run bar, confirms only on runner event with live round label and clears on run end", async (t) => {
  const fetchCalls: Array<{
    readonly url: string
    readonly method: string | undefined
  }> = []
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/stop-run-1",
    {
      fetch: async (input, init) => {
        fetchCalls.push({ url: String(input), method: init?.method })
        return new Response(JSON.stringify({ ok: true }), {
          status: 202,
          headers: { "content-type": "application/json" },
        })
      },
    },
  )
  const t0 = 1_700_001_000_000
  const liveRun: ViewerRunEntry = {
    runId: "stop-run-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/stop-run-1/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    const events: ViewerEvent[] = [
      {
        runId: "stop-run-1",
        timestamp: t0,
        type: "run-started",
        command: liveRun.command,
        commandKind: liveRun.commandKind,
        target: liveRun.target,
        title: liveRun.title,
        continues: [],
      },
      {
        runId: "stop-run-1",
        timestamp: t0 + 100,
        type: "round-started",
        laneId: "default",
        roundId: "round-1",
        name: "detail R1",
        title: "Round 1",
        label: "R1",
        target: "demo",
        spanLabel: "round",
        openingNote: null,
        logPath: "/tmp/r1.log",
        markdownPath: null,
        phases: [],
        stopAfter: true,
      },
      {
        runId: "stop-run-1",
        timestamp: t0 + 110,
        type: "slot-started",
        laneId: "default",
        roundId: "round-1",
        slotKey: "audit",
        phase: "audit",
        auditor: null,
        assistant: "claude",
        selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      },
      {
        runId: "stop-run-1",
        timestamp: t0 + 200,
        type: "slot-finished",
        laneId: "default",
        roundId: "round-1",
        slotKey: "audit",
        status: "finished",
        reason: null,
        outcome: null,
        tokens: [],
        clock: clock(100),
      },
      {
        runId: "stop-run-1",
        timestamp: t0 + 300,
        type: "round-started",
        laneId: "default",
        roundId: "round-2",
        name: "detail R2",
        title: "Round 2",
        label: "R2",
        target: "demo",
        spanLabel: "round",
        openingNote: null,
        logPath: "/tmp/r2.log",
        markdownPath: null,
        phases: [],
        stopAfter: true,
      },
      {
        runId: "stop-run-1",
        timestamp: t0 + 310,
        type: "slot-started",
        laneId: "default",
        roundId: "round-2",
        slotKey: "audit",
        phase: "audit",
        auditor: null,
        assistant: "gemini",
        selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0, "round", 100, 0),
      },
    ]
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  // Before click, the run bar shows Stop after round without naming a round.
  const findStopButton = () =>
    [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Stop after round",
    )
  const stopButton = findStopButton()
  assert.ok(stopButton, "expected Stop after round button in run bar")
  assert.equal(
    container.querySelector('[data-stop-after-status="stopping"]'),
    null,
  )

  // Clicking sends POST once and does not claim Stopping until the runner emits stop-requested.
  await React.act(async () => {
    stopButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    await Promise.resolve()
  })
  assert.deepEqual(fetchCalls, [
    { url: "/api/runs/stop-run-1/stop-after-round", method: "POST" },
  ])
  assert.equal(
    container.querySelector('[data-stop-after-status="stopping"]'),
    null,
  )
  assert.ok(findStopButton())

  // Switch to earlier round R1 before runner confirms; confirmation still names live round R2.
  const r1Button = container.querySelector('button[data-round-pill="round-1"]')
  assert.ok(r1Button)
  await React.act(async () => {
    r1Button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-run-1",
        timestamp: t0 + 400,
        type: "stop-requested",
      } satisfies ViewerEvent,
      "6",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-run-1",
        timestamp: t0 + 405,
        type: "notice",
        laneId: "default",
        roundId: "round-2",
        slotKey: null,
        level: "info",
        text: "Stop requested: this run will end after the current round.",
      } satisfies ViewerEvent,
      "7",
    )
  })
  assert.equal(findStopButton(), undefined)
  assert.equal(
    container
      .querySelector('[data-stop-after-status="stopping"]')
      ?.textContent?.trim(),
    "Stopping after R2",
  )

  // Stopping status stays visible while a ruling waits and clears once the run ends.
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-run-1",
        timestamp: t0 + 500,
        type: "ruling-requested",
        laneId: "default",
        roundId: "round-2",
        slotKey: null,
        ruling: {
          target: "demo",
          title: "Round 2",
          ruling: null,
          reports: [],
          fixerSide: "neither",
          questions: [{ finding: 1, needs: "choice" }],
          panel: ["abx"],
        },
        rulingText: null,
      } satisfies ViewerEvent,
      "8",
    )
  })
  assert.equal(
    container
      .querySelector('[data-stop-after-status="stopping"]')
      ?.textContent?.trim(),
    "Stopping after R2",
  )

  const endedRun: ViewerRunEntry = {
    ...liveRun,
    status: "interrupted",
    endedAt: t0 + 900,
  }
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-run-1",
        timestamp: t0 + 900,
        type: "run-finished",
        status: "interrupted",
        exitCode: 0,
        elapsedMs: 900,
      } satisfies ViewerEvent,
      "9",
    )
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: endedRun })
  })
  assert.equal(
    container.querySelector('[data-stop-after-status="stopping"]'),
    null,
  )
  assert.equal(findStopButton(), undefined)
})

test("shows a short error beside Stop after round on failed POST without retrying and hides for stopAfter false", async (t) => {
  let postCount = 0
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/stop-err-1",
    {
      fetch: async () => {
        postCount += 1
        return new Response(
          JSON.stringify({ error: "Run is not connected." }),
          {
            status: 409,
            headers: { "content-type": "application/json" },
          },
        )
      },
    },
  )
  const t0 = 1_700_002_000_000
  const liveRun: ViewerRunEntry = {
    runId: "stop-err-1",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  const runStream = latestSource("/api/runs/stop-err-1/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-err-1",
        timestamp: t0,
        type: "run-started",
        command: liveRun.command,
        commandKind: liveRun.commandKind,
        target: liveRun.target,
        title: liveRun.title,
        continues: [],
      } satisfies ViewerEvent,
      "0",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-err-1",
        timestamp: t0 + 100,
        type: "round-started",
        laneId: "default",
        roundId: "round-1",
        name: "detail R1",
        title: "Round 1",
        label: "R1",
        target: "demo",
        spanLabel: "round",
        openingNote: null,
        logPath: "/tmp/err-r1.log",
        markdownPath: null,
        phases: [],
        stopAfter: true,
      } satisfies ViewerEvent,
      "1",
    )
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  const stopButton = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Stop after round",
  )
  assert.ok(stopButton)
  await React.act(async () => {
    stopButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    await Promise.resolve()
  })
  assert.equal(postCount, 1)
  assert.equal(
    container.querySelector('[data-stop-after-status="stopping"]'),
    null,
  )
  assert.equal(
    container
      .querySelector('[data-stop-after-error="true"]')
      ?.textContent?.trim(),
    "Run is not connected.",
  )
  assert.doesNotMatch(container.textContent ?? "", /Stopping/)

  // Moving to a stage whose round has stopAfter: false hides the button and error.
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-err-1",
        timestamp: t0 + 300,
        type: "round-started",
        laneId: "default",
        roundId: "step-1",
        name: "Implement step 1",
        title: "Implement step 1",
        label: "S1",
        target: "demo",
        spanLabel: "step",
        openingNote: null,
        logPath: "/tmp/err-s1.log",
        markdownPath: null,
        phases: [],
        stopAfter: false,
      } satisfies ViewerEvent,
      "2",
    )
  })
  assert.equal(container.querySelector('[data-stop-after-error="true"]'), null)
  assert.equal(
    [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Stop after round",
    ),
    undefined,
  )
})

test("restores Stopping after <label> directly when reloading a live run whose log has stop-requested", async (t) => {
  const t0 = 1_700_002_500_000
  const reloadMount = await mountViewer(t, "/runs/stop-reload-1")
  const reloadRun: ViewerRunEntry = {
    runId: "stop-reload-1",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const reloadStream = reloadMount.latestSource(
    "/api/runs/stop-reload-1/events",
  )
  await React.act(async () => {
    reloadStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-reload-1",
        timestamp: t0,
        type: "run-started",
        command: reloadRun.command,
        commandKind: reloadRun.commandKind,
        target: reloadRun.target,
        title: reloadRun.title,
        continues: [],
      } satisfies ViewerEvent,
      "0",
    )
    reloadStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-reload-1",
        timestamp: t0 + 100,
        type: "round-started",
        laneId: "default",
        roundId: "round-2",
        name: "detail R2",
        title: "Round 2",
        label: "R2",
        target: "demo",
        spanLabel: "round",
        openingNote: null,
        logPath: "/tmp/reload-r2.log",
        markdownPath: null,
        phases: [],
        stopAfter: true,
      } satisfies ViewerEvent,
      "1",
    )
    reloadStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-reload-1",
        timestamp: t0 + 200,
        type: "stop-requested",
      } satisfies ViewerEvent,
      "2",
    )
    reloadStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: reloadRun })
  })
  assert.equal(
    reloadMount.container
      .querySelector('[data-stop-after-status="stopping"]')
      ?.textContent?.trim(),
    "Stopping after R2",
  )
})

test("shows Stop requested instead of an implementation step label when stop-requested arrives after a stopAfter false stage opens", async (t) => {
  const t0 = 1_700_003_000_000
  const { container, latestSource } = await mountViewer(t, "/runs/stop-stage-1")
  const liveRun: ViewerRunEntry = {
    runId: "stop-stage-1",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const runStream = latestSource("/api/runs/stop-stage-1/events")
  await React.act(async () => {
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-stage-1",
        timestamp: t0,
        type: "run-started",
        command: liveRun.command,
        commandKind: liveRun.commandKind,
        target: liveRun.target,
        title: liveRun.title,
        continues: [],
      } satisfies ViewerEvent,
      "0",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-stage-1",
        timestamp: t0 + 100,
        type: "round-started",
        laneId: "default",
        roundId: "round-1",
        name: "detail R1",
        title: "Round 1",
        label: "detail R1",
        target: "demo",
        spanLabel: "round",
        openingNote: null,
        logPath: "/tmp/stage-r1.log",
        markdownPath: null,
        phases: [],
        stopAfter: true,
      } satisfies ViewerEvent,
      "1",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-stage-1",
        timestamp: t0 + 200,
        type: "round-started",
        laneId: "default",
        roundId: "step-1",
        name: "Implement step 1",
        title: "Implement step 1",
        label: "S1",
        target: "demo",
        spanLabel: "step",
        openingNote: null,
        logPath: "/tmp/stage-s1.log",
        markdownPath: null,
        phases: [],
        stopAfter: false,
      } satisfies ViewerEvent,
      "2",
    )
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-stage-1",
        timestamp: t0 + 250,
        type: "stop-requested",
      } satisfies ViewerEvent,
      "3",
    )
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })
  assert.equal(
    container
      .querySelector('[data-stop-after-status="stopping"]')
      ?.textContent?.trim(),
    "Stop requested",
  )
  assert.equal(
    [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Stop after round",
    ),
    undefined,
  )
})
