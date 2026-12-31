import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  SlotClock,
  ViewerEvent,
  ViewerRunEntry,
} from "@repo-edu/audit-round/viewer-protocol"
import { type Element as DOMElement, Window } from "happy-dom"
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
) {
  MockEventSource.instances = []
  const window = new Window({ url: `http://127.0.0.1:4317${initialPath}` })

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
    async click(button: DOMElement | null | undefined) {
      assert.ok(button instanceof window.HTMLButtonElement)
      await React.act(async () => {
        button.click()
      })
    },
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

test("watch slot header, phase chip, round pill, report card and red-watch notice render grade colours and keep scroll at top", async (t) => {
  const { window, container, click, latestSource } = await mountViewer(
    t,
    "/runs/watch-plan",
  )
  const t0 = 1_700_100_000_000

  const runSummary: ViewerRunEntry = {
    runId: "watch-plan",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "red-watch",
    startedAt: t0,
    endedAt: t0 + 120_000,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [runSummary] })
  })

  const runStream = latestSource("/api/runs/watch-plan/events")
  const events: ViewerEvent[] = [
    {
      runId: "watch-plan",
      timestamp: t0,
      type: "run-started",
      command: runSummary.command,
      commandKind: runSummary.commandKind,
      target: runSummary.target,
      title: runSummary.title,
      continues: [],
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 5_000,
      type: "round-started",
      laneId: "default",
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1",
      label: "detail R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 6_000,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 20_000,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(14_000),
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 21_000,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "watch",
      phase: "watch",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 35_000,
      type: "report",
      laneId: "default",
      roundId: "round-1",
      slotKey: "watch",
      kind: "watch",
      path: "/evidence/demo-01-9-watch.atx.md",
      content: "# Demo: trajectory watch\n\n## The grade\n\nAmber.",
      grade: "amber",
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 36_000,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "watch",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(15_000),
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 40_000,
      type: "round-started",
      laneId: "default",
      roundId: "round-2",
      name: "detail R2",
      title: "Round 2",
      label: "detail R2",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r2.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 41_000,
      type: "slot-started",
      laneId: "default",
      roundId: "round-2",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 55_000,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-2",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(14_000),
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 56_000,
      type: "slot-started",
      laneId: "default",
      roundId: "round-2",
      slotKey: "watch",
      phase: "watch",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 80_000,
      type: "report",
      laneId: "default",
      roundId: "round-2",
      slotKey: "watch",
      kind: "watch",
      path: "/evidence/demo-02-9-watch.atx.md",
      content:
        "# Demo: trajectory watch\n\n## What is drifting\n\nLong prose.\n\n## The grade\n\nRed.",
      grade: "red",
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 81_000,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-2",
      slotKey: "watch",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(25_000),
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 82_000,
      type: "notice",
      laneId: "default",
      roundId: "round-2",
      slotKey: null,
      level: "warning",
      text: "Auditor sequence stopped: the watch graded red. Read /evidence/demo-02-9-watch.atx.md before running more rounds.",
    },
    {
      runId: "watch-plan",
      timestamp: t0 + 83_000,
      type: "run-finished",
      status: "red-watch",
      exitCode: 0,
      elapsedMs: 83_000,
    },
  ]

  await React.act(async () => {
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: runSummary })
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: runSummary })
  })

  // Closed History button shows the red-watch dot beside #1/1 and includes status in tooltip.
  const historyTrigger = container.querySelector(
    '[data-history-trigger="true"]',
  )
  assert.ok(historyTrigger)
  assert.equal(
    historyTrigger
      .querySelector('[data-status="red-watch"]')
      ?.getAttribute("data-dot-only"),
    "true",
  )
  assert.match(historyTrigger.textContent ?? "", /History.*#1\/1/)
  assert.match(historyTrigger.getAttribute("title") ?? "", /Status: red watch/)

  // Run bar displays RED WATCH status badge.
  const runBarBadge = container.querySelector('main [data-status="red-watch"]')
  assert.equal(runBarBadge?.textContent, "red watch")

  // Round pills mark amber and red grades across rounds without red ring strokes.
  const round1Pill = container.querySelector('[data-round-pill="round-1"]')
  const round2Pill = container.querySelector('[data-round-pill="round-2"]')
  assert.equal(round1Pill?.getAttribute("data-watch-grade"), "amber")
  assert.equal(round2Pill?.getAttribute("data-watch-grade"), "red")
  assert.ok(round1Pill?.classList.contains("nav-tone-ruling"))
  assert.ok(!round1Pill.classList.contains("nav-live-pulse"))
  assert.ok(round2Pill?.classList.contains("nav-tone-failed"))

  // The model chip keeps the grade colour without an inline grade word.
  const watchChip = container.querySelector(
    '[data-phase-pill="round-2::watch"]',
  )
  assert.equal(watchChip?.getAttribute("data-watch-grade"), "red")
  assert.equal(watchChip?.textContent, "atx")
  assert.ok(watchChip?.classList.contains("nav-tone-failed"))
  assert.equal(watchChip.getAttribute("aria-pressed"), "true")

  // Finished watch slot header omits status and grade pills while leaving Follow off.
  const watchSection = container.querySelector('section[data-slot-key="watch"]')
  assert.equal(watchSection?.getAttribute("data-watch-grade"), "red")
  const slotHeader = watchSection?.querySelector("header")
  assert.equal(slotHeader?.querySelector("[data-status]"), null)
  assert.equal(slotHeader?.querySelector("[data-watch-grade]"), null)

  const followButton = watchSection?.querySelector(
    'button[aria-label="Auto-follow watch"]',
  )
  assert.equal(followButton?.getAttribute("aria-pressed"), "false")

  // Watch report card displays a borderless grade badge.
  const reportCard = watchSection?.querySelector(
    '[data-item-kind="report"][data-report-kind="watch"]',
  )
  assert.equal(reportCard?.getAttribute("data-watch-grade"), "red")
  const reportBadge = reportCard?.querySelector('[data-watch-grade="red"]')
  assert.equal(reportBadge?.textContent, "watch: red")
  assert.ok(
    !(reportBadge?.className ?? "")
      .split(/\s+/)
      .some((token) => token === "border" || token.startsWith("border-")),
  )

  // Only the pane column gains a warning when the red round is shown.
  const redNotice = container.querySelector('[data-red-watch-notice="true"]')
  assert.ok(redNotice)
  assert.ok(redNotice.closest("[data-pane-column]"))
  const stages = container.querySelector('[data-nav-column="stages"]')
  assert.ok(stages)
  const stageText = stages.textContent
  assert.match(
    redNotice.textContent ?? "",
    /Auditor sequence stopped: the watch graded red\./,
  )

  // The earlier watch and fix keep the run status without the later warning.
  await click(round1Pill)
  assert.ok(
    container.querySelector(
      'section[data-slot-key="watch"][data-watch-grade="amber"]',
    ),
  )
  assert.ok(container.querySelector('main [data-status="red-watch"]'))
  assert.equal(container.querySelector("[data-red-watch-notice]"), null)

  assert.equal(stages.textContent, stageText)
  assert.equal(stages.querySelectorAll("button")[1], round2Pill)
  const amberChip = container.querySelector(
    '[data-phase-pill="round-1::watch"]',
  )
  assert.ok(amberChip)
  assert.ok(amberChip.classList.contains("nav-tone-ruling"))
  assert.ok(!amberChip.classList.contains("nav-live-pulse"))

  // Even a log containing only the stop notice is available from any round.
  const runLog = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Run log (1)"),
  )
  await click(runLog)
  assert.equal(
    container.querySelector("[data-red-watch-notice]")?.textContent,
    redNotice.textContent,
  )
  await click(runLog)
  assert.equal(container.querySelector("[data-red-watch-notice]"), null)
  await click(container.querySelector('[data-phase-pill="round-1::fix"]'))
  assert.equal(container.querySelector("[data-red-watch-notice]"), null)

  await click(round2Pill)
  assert.ok(container.querySelector('section[data-slot-key="fix"]'))
  assert.ok(container.querySelector("[data-red-watch-notice]"))

  // History dropdown row displays RED WATCH status badge.
  await React.act(async () => {
    historyTrigger.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        button: 0,
        ctrlKey: false,
        bubbles: true,
      }),
    )
  })
  const historyRowBadge = window.document.querySelector(
    'a[data-run-id="watch-plan"] [data-status="red-watch"]',
  )
  assert.equal(historyRowBadge?.textContent, "red watch")
})

test("a deferral stop reported by the parent belongs to the chained round of this run", async (t) => {
  const { container, click, latestSource } = await mountViewer(
    t,
    "/runs/resumed",
  )
  const stream = latestSource("/api/runs/resumed/events")
  const watch = {
    type: "report",
    laneId: "default",
    slotKey: "watch",
    kind: "watch",
    path: null,
    content: "Watch report",
  } as const
  const events: ViewerEvent[] = [
    { ...watch, runId: "prior", roundId: "defer", timestamp: 1, grade: "red" },
    {
      ...watch,
      runId: "resumed",
      roundId: "parent",
      timestamp: 2,
      grade: "amber",
    },
    {
      ...watch,
      runId: "resumed",
      roundId: "defer",
      timestamp: 3,
      grade: "red",
    },
    {
      runId: "resumed",
      timestamp: 4,
      type: "notice",
      laneId: "default",
      roundId: "parent",
      slotKey: null,
      level: "warning",
      text: "Automatic auditor series stopped because the chained deferral round ended with red watch.",
    },
  ]
  await React.act(async () => {
    for (const event of events)
      stream.emitMessage(SSE_EVENT_VIEWER_EVENT, event)
  })

  await click(container.querySelector('[data-round-pill="defer"]'))
  assert.ok(container.querySelector("[data-red-watch-notice]"))
  await click(container.querySelector('[data-round-pill="parent"]'))
  assert.equal(container.querySelector("[data-red-watch-notice]"), null)
  await click(container.querySelector('[data-earlier-round="true"]'))
  assert.equal(container.querySelector("[data-red-watch-notice]"), null)
})

test("green watch renders green badge while failed watch keeps FAILED status without grade badge", async (t) => {
  const { container, click, latestSource } = await mountViewer(
    t,
    "/runs/watch-states",
  )
  const t0 = 1_700_200_000_000

  const runSummary: ViewerRunEntry = {
    runId: "watch-states",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "failed",
    startedAt: t0,
    endedAt: t0 + 30_000,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [runSummary] })
  })

  const runStream = latestSource("/api/runs/watch-states/events")
  const events: ViewerEvent[] = [
    {
      runId: "watch-states",
      timestamp: t0,
      type: "run-started",
      command: runSummary.command,
      commandKind: runSummary.commandKind,
      target: runSummary.target,
      title: runSummary.title,
      continues: [],
    },
    {
      runId: "watch-states",
      timestamp: t0 + 1_000,
      type: "round-started",
      laneId: "default",
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1",
      label: "detail R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/g-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    },
    {
      runId: "watch-states",
      timestamp: t0 + 2_000,
      type: "slot-started",
      laneId: "default",
      roundId: "round-1",
      slotKey: "watch",
      phase: "watch",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "watch-states",
      timestamp: t0 + 10_000,
      type: "report",
      laneId: "default",
      roundId: "round-1",
      slotKey: "watch",
      kind: "watch",
      path: "/evidence/demo-01-9-watch.atx.md",
      content: "# Demo: trajectory watch\n\n## The grade\n\nGreen.",
      grade: "green",
    },
    {
      runId: "watch-states",
      timestamp: t0 + 11_000,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-1",
      slotKey: "watch",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(9_000),
    },
    {
      runId: "watch-states",
      timestamp: t0 + 12_000,
      type: "round-started",
      laneId: "default",
      roundId: "round-2",
      name: "detail R2",
      title: "Round 2",
      label: "detail R2",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/g-r2.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    },
    {
      runId: "watch-states",
      timestamp: t0 + 13_000,
      type: "slot-started",
      laneId: "default",
      roundId: "round-2",
      slotKey: "watch",
      phase: "watch",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    },
    {
      runId: "watch-states",
      timestamp: t0 + 20_000,
      type: "slot-finished",
      laneId: "default",
      roundId: "round-2",
      slotKey: "watch",
      status: "failed",
      reason: "Missing output",
      outcome: null,
      tokens: [],
      clock: clock(7_000),
    },
  ]

  await React.act(async () => {
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: runSummary })
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: runSummary })
  })

  // Round 2 failed watch keeps FAILED status and no watch-grade badge.
  const failedRoundPill = container.querySelector('[data-round-pill="round-2"]')
  assert.equal(failedRoundPill?.getAttribute("data-watch-grade"), null)
  const failedWatchSection = container.querySelector(
    'section[data-slot-key="watch"]',
  )
  assert.equal(failedWatchSection?.getAttribute("data-watch-grade"), null)
  assert.equal(
    failedWatchSection?.querySelector('header [data-status="failed"]')
      ?.textContent,
    "failed",
  )

  // Switch back to Round 1 to check green watch badge.
  const greenRoundPill = container.querySelector('[data-round-pill="round-1"]')
  assert.ok(greenRoundPill)
  assert.equal(greenRoundPill.getAttribute("data-watch-grade"), "green")
  await click(greenRoundPill)

  const greenChip = container.querySelector(
    '[data-phase-pill="round-1::watch"]',
  )
  assert.equal(greenChip?.getAttribute("data-watch-grade"), "green")
  assert.equal(greenChip?.textContent, "atx")
  assert.ok(greenChip?.classList.contains("nav-tone-done"))
  const greenWatchSection = container.querySelector(
    'section[data-slot-key="watch"]',
  )
  const greenSlotHeader = greenWatchSection?.querySelector("header")
  assert.equal(greenSlotHeader?.querySelector("[data-status]"), null)
  assert.equal(greenSlotHeader?.querySelector("[data-watch-grade]"), null)
  const greenReportBadge = greenWatchSection?.querySelector(
    '[data-item-kind="report"][data-report-kind="watch"] [data-watch-grade="green"]',
  )
  assert.equal(greenReportBadge?.textContent, "watch: green")
  assert.ok(
    !(greenReportBadge?.className ?? "")
      .split(/\s+/)
      .some((token) => token === "border" || token.startsWith("border-")),
  )
})

test("a red watch colours the coder round opener and shows the warning only beside that round", async (t) => {
  const { container, click, latestSource } = await mountViewer(
    t,
    "/runs/seed-red",
  )
  const t0 = 1_700_300_000_000

  const runSummary: ViewerRunEntry = {
    runId: "seed-red",
    command: "pnpm audit-round file-audit build fix-lock",
    commandKind: "file-audit-build",
    target: "fix-lock",
    title: "Seed try of fix-lock",
    status: "red-watch",
    startedAt: t0,
    endedAt: t0 + 90_000,
    waitingRulings: [],
  }

  const globalStream = latestSource("/api/events")
  await React.act(async () => {
    globalStream.emitOpen()
    globalStream.emitMessage(SSE_EVENT_RUNS, { runs: [runSummary] })
  })

  const runStream = latestSource("/api/runs/seed-red/events")
  const events: ViewerEvent[] = [
    {
      runId: "seed-red",
      timestamp: t0,
      type: "run-started",
      command: runSummary.command,
      commandKind: runSummary.commandKind,
      target: runSummary.target,
      title: runSummary.title,
      continues: [],
    },
    {
      runId: "seed-red",
      timestamp: t0 + 1_000,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "high",
      worktreePath: "/tmp/repo-edu-try-fix-lock-1",
      status: "red-watch",
    },
    {
      runId: "seed-red",
      timestamp: t0 + 1_050,
      type: "lane-updated",
      laneId: "chain-2",
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: "/tmp/repo-edu-try-fix-lock-2",
      status: "finished",
    },
    {
      runId: "seed-red",
      timestamp: t0 + 1_500,
      type: "round-started",
      laneId: "chain-2",
      roundId: "chain-2-round-1",
      name: "R1",
      title: "Chain 2 round 1",
      label: "Round 1",
      target: "try-fix-lock-2",
      spanLabel: "chain 2",
      openingNote: null,
      logPath: "/tmp/c2-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "seed-red",
      timestamp: t0 + 1_600,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "chain-2-round-1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "chain 2"),
    },
    {
      runId: "seed-red",
      timestamp: t0 + 1_800,
      type: "slot-finished",
      laneId: "chain-2",
      roundId: "chain-2-round-1",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(200, "chain 2"),
    },
    {
      runId: "seed-red",
      timestamp: t0 + 2_000,
      type: "round-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      name: "R1",
      title: "Chain 1 round 1",
      label: "Round 1",
      target: "try-fix-lock-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      runId: "seed-red",
      timestamp: t0 + 3_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "high", tag: "gbh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-red",
      timestamp: t0 + 10_000,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(7_000, "chain 1"),
    },
    {
      runId: "seed-red",
      timestamp: t0 + 11_000,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "watch",
      phase: "watch",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "chain 1"),
    },
    {
      runId: "seed-red",
      timestamp: t0 + 20_000,
      type: "report",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "watch",
      kind: "watch",
      path: "/evidence/tries/fix-lock/commit-abc123-01-9-watch.atx.md",
      content: "# fix-lock build 1: trajectory watch\n\nRed.",
      grade: "red",
    },
    {
      runId: "seed-red",
      timestamp: t0 + 21_000,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "chain-1-round-1",
      slotKey: "watch",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(9_000, "chain 1"),
    },
    {
      runId: "seed-red",
      timestamp: t0 + 22_000,
      type: "notice",
      laneId: "chain-1",
      roundId: null,
      slotKey: null,
      level: "warning",
      text: "Chain 1 (gemini gemini-4-neon high): Chain commit-abc123 (seed fix-lock, coder 1): paused because the watch graded red. Read /evidence/tries/fix-lock/commit-abc123-01-9-watch.atx.md before continuing.",
    },
  ]

  await React.act(async () => {
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: runSummary })
    runStream.emitMessage(SSE_EVENT_RUN_END, { run: runSummary })
  })

  const coder1 = container.querySelector('[data-round-pill="chain-1-round-1"]')
  assert.ok(coder1)
  assert.equal(coder1.textContent, "›")
  assert.match(coder1.getAttribute("aria-label") ?? "", /Coder 1.*red watch/)
  assert.ok(coder1.classList.contains("nav-tone-failed"))
  assert.equal(coder1.getAttribute("data-nav-state"), "failed")
  assert.equal(coder1.getAttribute("data-watch-grade"), "red")
  assert.equal(
    container
      .querySelector('[data-history-trigger="true"] [data-status="red-watch"]')
      ?.getAttribute("data-dot-only"),
    "true",
  )
  assert.equal(
    container
      .querySelector('[data-round-pill="chain-1-round-1"]')
      ?.getAttribute("data-watch-grade"),
    "red",
  )
  assert.equal(
    container
      .querySelector('[data-phase-pill="chain-1-round-1::watch"]')
      ?.getAttribute("data-watch-grade"),
    "red",
  )
  const chainSlotHeader = container.querySelector(
    'section[data-slot-key="watch"] header',
  )
  assert.equal(chainSlotHeader?.querySelector("[data-status]"), null)
  assert.equal(chainSlotHeader?.querySelector("[data-watch-grade]"), null)
  assert.equal(
    container.querySelector(
      'section[data-slot-key="watch"] [data-item-kind="report"][data-report-kind="watch"] [data-watch-grade="red"]',
    )?.textContent,
    "watch: red",
  )
  const redNotice = container.querySelector('[data-red-watch-notice="true"]')
  assert.ok(redNotice)
  assert.equal(
    redNotice.querySelector('[data-notice-coder="chain-1"]')?.textContent,
    "Coder 1",
  )
  assert.match(
    redNotice.textContent ?? "",
    /paused because the watch graded red/,
  )

  await click(container.querySelector('[data-round-pill="chain-2-round-1"]'))
  assert.equal(container.querySelector("[data-red-watch-notice]"), null)
  await click(coder1)
  assert.ok(container.querySelector("[data-red-watch-notice]"))
})
