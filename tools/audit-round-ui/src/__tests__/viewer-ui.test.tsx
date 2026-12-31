import assert from "node:assert/strict"
import { type TestContext, test } from "node:test"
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

test("switches across parallel reviews in one click and keeps one pane with live tool controls", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/parallel-1",
  )
  const t0 = 1_700_000_000_000
  const run: ViewerRunEntry = {
    runId: "parallel-1",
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
  const runStream = latestSource("/api/runs/parallel-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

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
      laneId: "auditor-1",
      roundId: "r1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-fable-5-2",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 11,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "r1",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "codex",
      model: "gpt-6.3-astra",
      effort: "xhigh",
      worktreePath: null,
      status: "finished",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 15,
      type: "round-started",
      laneId: null,
      roundId: "r1",
      name: "detail R1",
      title: "Detail R1",
      label: "detail R1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 20,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: "/evidence/a1.md",
      clock: clock(0),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 25,
      type: "text",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      text: "Audit 1 findings\n\n| Col |\n| --- |\n| Val |",
      clock: clock(5_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 30,
      type: "tool",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      invocation: "read_file plan.md",
      stepMs: 1_200,
      context: { tokens: 42_000, window: 200_000 },
      contextDelta: 4_200,
      clock: clock(10_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 32,
      type: "compaction",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      count: 2,
      clock: clock(12_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 35,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: "2 findings: B1 C1",
      tokens: [],
      clock: clock(15_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 40,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "vet 1 otx",
      phase: "vet",
      auditor: 1,
      assistant: "codex",
      selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/evidence/v1-otx.md",
      clock: clock(0, "round", 15_000, 15_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 42,
      type: "text",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "vet 1 otx",
      text: "Vet OTX prose.",
      clock: clock(2_000, "round", 17_000, 17_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 45,
      type: "slot-started",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "vet 1 gtx",
      phase: "vet",
      auditor: 1,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gtx" },
      mode: "fresh",
      reportPath: "/evidence/v1-gtx.md",
      clock: clock(0, "round", 17_000, 17_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 48,
      type: "text",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "vet 1 gtx",
      text: "Vet GTX prose.",
      clock: clock(3_000, "round", 20_000, 20_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 50,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "codex",
      selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/evidence/a2.md",
      clock: clock(0, "round", 20_000, 20_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 55,
      type: "slot-finished",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      status: "finished",
      reason: null,
      outcome: "0 findings",
      tokens: [],
      clock: clock(5_000, "round", 25_000, 25_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 60,
      type: "slot-started",
      laneId: null,
      roundId: "r1",
      slotKey: "merge",
      phase: "merge",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: "/evidence/merge.md",
      clock: clock(0, "round", 25_000, 25_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 62,
      type: "text",
      laneId: null,
      roundId: "r1",
      slotKey: "merge",
      text: "Merge prose.",
      clock: clock(2_000, "round", 27_000, 27_000),
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  // Only one reading pane is mounted (no multi-column or nested panes, no Maximise button).
  assert.equal(container.querySelectorAll("section[data-slot-id]").length, 1)
  assert.equal(container.querySelector('button[aria-label^="Maximise"]'), null)
  assert.equal(container.querySelector('button[aria-label^="Restore"]'), null)

  const stages = container.querySelector('[data-nav-column="stages"]')
  const phases = container.querySelector('[data-nav-column="phases"]')
  assert.ok(stages && phases)
  assert.equal(stages.textContent, "detail R1") // Stored labels pass through unchanged.
  assert.deepEqual(
    [...phases.querySelectorAll("[data-row-label]")].map(
      (node) => node.textContent,
    ),
    ["Audit", "Vet", "Merge"],
  )
  assert.ok(phases.querySelector('[data-pass-through="2"]'))
  assert.ok(phases.querySelector('[data-connector="join"]'))
  const l1 = phases.querySelector('[data-phase-pill="r1::audit 1"]')
  const l2 = phases.querySelector('[data-phase-pill="r1::audit 2"]')
  const shared = phases.querySelector('[data-phase-pill="r1::merge"]')
  assert.ok(l1 && l2 && shared)
  assert.equal(shared.getAttribute("aria-pressed"), "true")
  assert.equal(shared.getAttribute("data-nav-state"), "running")
  assert.ok(shared.classList.contains("nav-live-pulse"))
  assert.ok(shared.classList.contains("nav-selected"))
  // Tooltips carry full name, assistant/model/effort, status and time.
  assert.match(
    l1.getAttribute("aria-label") ?? "",
    /Auditor 1.*claude claude-fable-5-2 xhigh.*running/,
  )
  assert.match(
    l2.getAttribute("aria-label") ?? "",
    /Auditor 2.*codex gpt-6\.3-astra xhigh.*finished/,
  )

  await React.act(async () => {
    l2.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector('section[data-slot-id="r1::audit 2"]'))
  assert.equal(shared.getAttribute("aria-pressed"), "false")
  assert.ok(!shared.classList.contains("nav-selected"))
  const vetGroup = container.querySelector('[data-parallel-group="vet"]')
  assert.ok(vetGroup)
  assert.deepEqual(
    [...vetGroup.querySelectorAll("button")].map((b) => b.textContent?.trim()),
    ["otx", "gtx"],
  )
  // Clicking vet (gtx) switches the single reading pane to vet 1 gtx and holds the run.
  const vetGtxBtn = container.querySelector(
    'button[data-phase-pill="r1::vet 1 gtx"]',
  )
  assert.ok(vetGtxBtn)
  await React.act(async () => {
    vetGtxBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(container.querySelectorAll("section[data-slot-id]").length, 1)
  assert.match(
    container.querySelector("section[data-slot-id]")?.textContent ?? "",
    /Vet GTX prose\./,
  )
  assert.ok(
    [...container.querySelectorAll("button")].some(
      (b) => b.textContent?.trim() === "Follow latest",
    ),
  )

  // Resizing either column reveals its own selection, even inside a group.
  const scrollSpy = t.mock.method(
    window.HTMLButtonElement.prototype,
    "scrollIntoView",
  )
  scrollSpy.mock.resetCalls()
  phases.dispatchEvent(new window.Event("resize"))
  assert.equal(scrollSpy.mock.callCount(), 1)
  assert.equal(scrollSpy.mock.calls[0].this, vetGtxBtn)
  stages.dispatchEvent(new window.Event("resize"))
  assert.equal(scrollSpy.mock.calls[1].this, stages.querySelector("button"))

  // Clicking audit (atx) shows GFM table and toggles tool calls live.
  const auditBtn = container.querySelector(
    'button[data-phase-pill="r1::audit 1"]',
  )
  assert.ok(auditBtn)
  await React.act(async () => {
    auditBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector("table"))
  assert.equal(container.querySelector('[data-item-kind="tool"]'), null)
  const toolsBtn = container.querySelector(
    'button[aria-label="Show tool calls for audit 1"]',
  )
  assert.ok(toolsBtn)
  await React.act(async () => {
    toolsBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(
    container.querySelector('[data-item-kind="tool"]')?.textContent ?? "",
    /read_file plan\.md/,
  )
  // Pane header omits slotKey title and token totals while showing summary line, ctx and compaction count, with no Outcome: box in body.
  const paneHeader = container.querySelector("section[data-slot-id] header")
  assert.doesNotMatch(paneHeader?.textContent ?? "", /audit 1/)
  assert.equal(
    paneHeader?.querySelector('[data-slot-summary="true"]')?.textContent,
    "2 findings: B1 C1",
  )
  assert.match(paneHeader?.textContent ?? "", /ctx 42k \(21%\)/)
  assert.match(paneHeader?.textContent ?? "", /compacted ×2/)
  assert.doesNotMatch(
    container.querySelector("section[data-slot-id]")?.textContent ?? "",
    /Outcome:/,
  )

  // Clicking Follow latest returns to the newest running phase (`merge`) and hides Follow latest.
  const followBtn = [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Follow latest",
  )
  assert.ok(followBtn)
  await React.act(async () => {
    followBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(
    container.querySelector("section[data-slot-id]")?.textContent ?? "",
    /Merge prose\./,
  )
  assert.equal(
    [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Follow latest",
    ),
    undefined,
  )
})

async function mountPanels(t: TestContext) {
  const { container, latestSource, window } = await mountViewer(
    t,
    "/runs/panels",
  )
  const runId = "panels"
  const timestamp = 1_700_000_000_000
  const stream = latestSource("/api/runs/panels/events")
  let seq = 0
  const emit = (event: ViewerEvent) =>
    stream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  const start = (
    roundId: string,
    phase: "audit" | "vet" | "rebut" | "plan-design",
    auditor: number | null,
    slotKey: string,
    tag: string,
  ) => {
    emit({
      type: "slot-started",
      runId,
      timestamp,
      laneId: auditor === null ? "default" : `auditor-${auditor}`,
      roundId,
      slotKey,
      phase,
      auditor,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
  }
  return { container, window, start, stream, runId, timestamp }
}

test("sizes the phase column for horizontal panels and pins labels only beyond 400 px", async (t) => {
  const { container, window, start } = await mountPanels(t)
  const cases = [
    [1, 2, 196],
    [2, 1, 196],
    [2, 2, 252],
    [2, 3, 336],
    [3, 2, 346],
    [4, 1, 320],
    [4, 2, 440],
    [3, 3, 472],
  ]
  await React.act(async () => {
    for (const [tracks, vetters] of cases) {
      const roundId = `r${tracks}-${vetters}`
      for (let i = 1; i <= tracks; i++) {
        const auditor = tracks === 1 ? null : i
        start(roundId, "audit", auditor, `audit ${i}`, "atx")
        for (const tag of ["otx", "gbx", "abx"].slice(0, vetters)) {
          start(roundId, "vet", auditor, `vet ${i} ${tag}`, tag)
        }
      }
    }
    for (const [i, tag] of ["atx", "otx", "gbx"].entries()) {
      start("init", "plan-design", null, `plan-design ${i + 1}`, tag)
    }
  })
  const select = async (id: string) => {
    const stage = container.querySelector(`[data-round-pill="${id}"]`)
    assert.ok(stage)
    await React.act(async () => {
      stage.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    })
    const phases = container.querySelector('[data-nav-column="phases"]')
    assert.ok(phases)
    return phases
  }
  for (const [tracks, vetters, required] of cases) {
    const phases = await select(`r${tracks}-${vetters}`)
    assert.equal(
      phases
        .getAttribute("style")
        ?.includes(`--phase-width: ${Math.min(400, required)}px`),
      true,
    )
    assert.equal(
      phases.querySelectorAll("button").length,
      tracks * (1 + vetters),
    )
    assert.equal(
      phases.querySelectorAll("[data-parallel-group]").length,
      vetters > 1 ? tracks : 0,
    )
    assert.equal(
      phases.querySelectorAll("[data-row-label].sticky").length,
      required > 400 ? 2 : 0,
    )
    assert.equal(
      phases.classList.contains("sm:scrollbar-none"),
      required <= 400,
    )
    if (required > 400) {
      assert.match(
        phases.getAttribute("style") ?? "",
        /scroll-padding-inline-start: 56px/,
      )
      assert.ok(phases.classList.contains("overflow-x-auto"))
    }
    if (tracks === 1) assert.ok(phases.querySelector('[data-connector="fork"]'))
  }
  const init = await select("init")
  assert.match(init.getAttribute("style") ?? "", /--phase-width: 248px/)
  assert.deepEqual(
    [...init.querySelectorAll("button")].map((node) => node.textContent),
    ["#1 atx", "#2 otx", "#3 gbx"],
  )
})

test("reveals the followed vetter when its row widens and leaves hand scrolling alone when a row appears", async (t) => {
  const { container, window, start, stream, runId, timestamp } =
    await mountPanels(t)
  const startPanel = (auditor: number) => {
    for (const tag of ["otx", "gbx", "abx"]) {
      start("r1", "vet", auditor, `vet ${auditor} ${tag}`, tag)
    }
  }
  await React.act(async () => {
    for (const i of [1, 2, 3]) start("r1", "audit", i, `audit ${i}`, "atx")
    startPanel(1)
    startPanel(3)
    stream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, {
      run: {
        runId,
        command: "pnpm audit-round round demo",
        commandKind: "round",
        target: "demo",
        title: "Planning round of demo",
        status: "running",
        startedAt: timestamp,
        endedAt: null,
        waitingRulings: [],
      } satisfies ViewerRunEntry,
    })
  })
  const selected = container.querySelector('[data-phase-pill="r1::vet 3 abx"]')
  const row = selected?.closest("[data-nav-row]")
  const graph = row?.parentElement
  assert.ok(selected && row && graph instanceof window.HTMLElement)
  assert.equal(selected.getAttribute("aria-pressed"), "true")
  assert.equal(graph.style.minWidth, "400px")
  const scroll = t.mock.method(selected, "scrollIntoView")

  await React.act(async () => startPanel(2))
  assert.equal(graph.style.minWidth, "472px")
  row.dispatchEvent(new window.Event("resize"))
  assert.equal(scroll.mock.callCount(), 1)

  // Only the graph grows taller. Keep the user's horizontal scroll position.
  scroll.mock.resetCalls()
  await React.act(async () => start("r1", "rebut", 1, "rebut 1", "atx"))
  assert.ok(graph.querySelector('[data-row-label="Rebut"]'))
  graph.dispatchEvent(new window.Event("resize"))
  assert.equal(scroll.mock.callCount(), 0)
})

test("keeps a restarted seed and a later seed separate across four scrolling coder tracks", async (t) => {
  const { container, window, latestSource } = await mountViewer(
    t,
    "/runs/batch",
  )
  const runId = "batch"
  const timestamp = 1_700_000_000_000
  const stream = latestSource("/api/runs/batch/events")
  let seq = 0
  const emit = (event: ViewerEvent) =>
    stream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  const section = (text: string, roundId: string | null = null) =>
    emit({
      runId,
      timestamp,
      type: "notice",
      level: "section",
      text,
      roundId,
      laneId: null,
      slotKey: null,
    })
  const stage = (
    source: string,
    roundId: string,
    index: number,
    label: string,
    elapsed: number,
  ) => {
    const laneId = `chain-${index}`
    const build = label === "Build"
    const phase = build ? "implement" : "audit"
    const slotKey = build ? `implement ${index}` : "audit"
    const model = "claude-opus-5"
    const base = { runId: source, timestamp, roundId, laneId }
    emit({
      ...base,
      type: "round-started",
      label,
      title: label,
      name: label,
      target: `try-demo-${index}`,
      spanLabel: build ? `build ${index}` : `chain ${index}`,
      logPath: "/tmp/round.log",
      markdownPath: null,
      openingNote: null,
      stopAfter: false,
      phases: build
        ? [
            {
              slotKey,
              phase,
              assistant: "claude",
              model,
              effort: "xhigh",
              source: "settings",
            },
          ]
        : [],
    })
    emit({
      ...base,
      type: "slot-started",
      phase,
      slotKey,
      auditor: null,
      assistant: "claude",
      selection: { model, tag: "abx", effort: "xhigh" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      ...base,
      type: "slot-finished",
      status: "finished",
      slotKey,
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(elapsed),
    })
  }
  const coder = (
    index: number,
    seed: string,
    status: "finished" | "building",
  ) =>
    emit({
      runId,
      timestamp,
      type: "lane-updated",
      laneId: `chain-${index}`,
      roundId: null,
      kind: "chain",
      index,
      label: `Coder ${index}`,
      assistant: "claude",
      model: `model-${seed}`,
      effort: "xhigh",
      worktreePath: `/tmp/${seed}-${index}`,
      status,
    })
  await React.act(async () => {
    stage("previous", "r1", 1, "Round 2", 1000)
    stream.emitMessage(SSE_EVENT_EARLIER_RUN_END, {
      runId: "previous",
      status: "interrupted",
    })
    section("Seed 1 of 2: first")
    for (let i = 1; i <= 4; i++) coder(i, "first", "finished")
    stage(runId, "r1", 1, "Round 2", 12000)
    stage(runId, "r2", 1, "Round 10", 42000)
    section("Glance", "r2")
    stage(runId, "r3", 4, "Round 3", 9000)
    section("Seed 2 of 2: second")
    coder(1, "second", "building")
    stage(runId, "b1", 1, "Build", 6000)
    emit({
      runId,
      timestamp,
      type: "ruling-requested",
      laneId: "chain-1",
      roundId: "b1",
      slotKey: "implement 1",
      ruling: {
        target: "try-demo-1",
        title: "Build",
        ruling: "/tmp/ruling.md",
        reports: [],
        fixerSide: null,
        questions: [],
        panel: [],
      },
      rulingText: "Choose.",
    })
  })
  const stages = container.querySelector('[data-nav-column="stages"]')
  assert.ok(stages)
  assert.ok(stages.classList.contains("overflow-x-auto"))
  assert.deepEqual(
    [...stages.querySelectorAll("h2,[data-row-label],[data-restart-mark]")].map(
      (node) => node.textContent,
    ),
    [
      "Seed 1 of 2: first",
      "Round 2",
      "restart",
      "Round 2",
      "Round 3",
      "Round 10",
      "Seed 2 of 2: second",
      "Build",
    ],
  )
  const first = stages.querySelector('[data-round-pill="r1"]')
  const second = stages.querySelector('[data-round-pill="b1"]')
  assert.ok(first && second)
  assert.match(
    first.getAttribute("aria-label") ?? "",
    /model-first.*finished.*first-1.*42 s/,
  )
  assert.equal(first.getAttribute("data-nav-state"), "finished")
  assert.match(
    second.getAttribute("aria-label") ?? "",
    /model-second.*awaiting ruling.*second-1.*6 s/,
  )
  assert.equal(second.textContent, "›")
  await React.act(async () => {
    first.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(
    container.querySelector("[data-round-clock]")?.textContent,
    "Round 2 12 s",
  )
  await React.act(async () => {
    second.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.deepEqual(
    [
      ...container.querySelectorAll(
        '[data-nav-column="phases"] [data-row-label]',
      ),
    ].map((node) => node.textContent),
    ["Impl", "Ruling"],
  )
  assert.equal(
    container.querySelector("[data-ruling-pill]")?.textContent,
    "waiting",
  )
})

test("shows the stage name once beside a lone model and keeps runner commands separate", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/single-1",
  )
  const t0 = 1_700_000_100_000
  const run: ViewerRunEntry = {
    runId: "single-1",
    command: "pnpm audit-round run demo",
    commandKind: "run",
    target: "demo",
    title: "Run demo",
    status: "finished",
    startedAt: t0,
    endedAt: t0 + 30_000,
    waitingRulings: [],
  }
  const runStream = latestSource("/api/runs/single-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [run] })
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
      type: "round-started",
      laneId: "default",
      roundId: "s1",
      name: "S1",
      title: "Step 1",
      label: "Step 1",
      target: "demo",
      spanLabel: "step",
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
      runId: run.runId,
      timestamp: t0 + 20,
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
      clock: clock(0, "step"),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 30,
      type: "slot-finished",
      laneId: "default",
      roundId: "s1",
      slotKey: "implement",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(10_000, "step"),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 40,
      type: "round-started",
      laneId: "default",
      roundId: "split-1",
      name: "Split",
      title: "Split",
      label: "split",
      target: "demo",
      spanLabel: "split",
      openingNote: null,
      logPath: "/tmp/split.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    for (const [slotKey, phase, tag] of [
      ["design 1", "design", "atx"],
      ["design 2", "design", "otx"],
      ["try 1", "step", null],
      ["pnpm check", "step", null],
      ["pnpm test packages/application-contract", "step", null],
    ] as const) {
      emit({
        runId: run.runId,
        timestamp: t0 + 50 + seq * 5,
        type: "slot-started",
        laneId: "default",
        roundId: "split-1",
        slotKey,
        phase,
        auditor: null,
        assistant: tag === null ? null : "claude",
        selection:
          tag === null
            ? null
            : { model: "claude-fable-5-2", effort: "xhigh", tag },
        mode: tag === null ? null : "fresh",
        reportPath: null,
        clock: clock(0, "split"),
      })
      emit({
        runId: run.runId,
        timestamp: t0 + 52 + seq * 5,
        type: "slot-finished",
        laneId: "default",
        roundId: "split-1",
        slotKey,
        status: "finished",
        reason: null,
        outcome: tag === null ? "passed" : null,
        tokens: [],
        clock: clock(5_000, "split"),
      })
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  // Designers share a parallel outline while runner steps stay separate without outlines.
  assert.ok(container.querySelector('[data-parallel-group="design"]'))
  assert.equal(container.querySelector('[data-parallel-group="step"]'), null)
  assert.equal(
    container.querySelector('button[data-phase-pill="split-1::pnpm check"]')
      ?.textContent,
    "pnpm check",
  )

  const command = container.querySelector(
    '[data-phase-pill="split-1::pnpm test packages/application-contract"]',
  )
  assert.equal(command?.textContent, "pnpm test packages/application-contract")
  assert.ok(command?.classList.contains("wrap-anywhere"))
  assert.ok(!command?.classList.contains("whitespace-nowrap"))
  const stagesBefore = [...container.querySelectorAll("[data-round-pill]")]
  const s1Btn = container.querySelector('button[data-round-pill="s1"]')
  assert.ok(s1Btn)
  assert.equal(s1Btn.textContent?.trim(), "Step 1")
  await React.act(async () => {
    s1Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const leaf = container.querySelector('[data-nav-column="phases"]')
  assert.equal(leaf?.textContent, "gbx")
  assert.equal(leaf?.querySelector("[data-row-label]"), null)
  assert.equal(
    leaf?.querySelector("button")?.getAttribute("aria-pressed"),
    "true",
  )
  const stagesAfter = container.querySelectorAll("[data-round-pill]")
  assert.equal(stagesAfter.length, stagesBefore.length)
  for (const [i, stage] of stagesBefore.entries()) {
    assert.equal(stagesAfter[i], stage)
  }
})

test("opens seed builds and reports directly and shows every auditor beside a chain round", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/seed-two",
  )
  const t0 = 1_700_000_200_000
  const run: ViewerRunEntry = {
    runId: "seed-two",
    command: "pnpm audit-round file-audit build fix-lock",
    commandKind: "file-audit-build",
    target: "fix-lock",
    title: "Seed try of fix-lock",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const runStream = latestSource("/api/runs/seed-two/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [run] })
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
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: "/tmp/try-1",
      status: "auditing",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 11,
      type: "lane-updated",
      laneId: "chain-2",
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: "/tmp/try-2",
      status: "building",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 15,
      type: "lane-updated",
      laneId: "auditor-1",
      roundId: "c1-r1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "claude",
      model: "claude-fable-5-2",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 16,
      type: "lane-updated",
      laneId: "auditor-2",
      roundId: "c1-r1",
      kind: "auditor",
      index: 2,
      label: "Auditor 2",
      assistant: "codex",
      model: "gpt-6.3-astra",
      effort: "xhigh",
      worktreePath: null,
      status: "finished",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 20,
      type: "round-started",
      laneId: "chain-1",
      roundId: "c1-r1",
      name: "R1",
      title: "Chain 1 R1",
      label: "Round 1",
      target: "try-fix-lock-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 25,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "c1-r1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "chain 1"),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 30,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "c1-r1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "codex",
      selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "chain 1"),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 35,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "c1-r1",
      slotKey: "audit 2",
      status: "finished",
      reason: null,
      outcome: "0 findings",
      tokens: [],
      clock: clock(5_000, "chain 1"),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 40,
      type: "round-started",
      laneId: "chain-2",
      roundId: "b2",
      name: "Build 2",
      title: "Build 2",
      label: "Build",
      target: "try-fix-lock-2",
      spanLabel: "build 2",
      openingNote: null,
      logPath: "/tmp/b2.log",
      markdownPath: null,
      phases: [
        {
          phase: "implement",
          slotKey: "implement 2",
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 45,
      type: "slot-started",
      laneId: "chain-2",
      roundId: "b2",
      slotKey: "implement 2",
      phase: "implement",
      auditor: null,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "build 2"),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 50,
      type: "text",
      laneId: "chain-2",
      roundId: "b2",
      slotKey: "implement 2",
      text: "Coder 2 building fix.",
      clock: clock(5_000, "build 2"),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 55,
      type: "notice",
      laneId: "chain-1",
      roundId: "c1-r1",
      slotKey: null,
      level: "info",
      text: "Chain 1 round opened.",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 60,
      type: "notice",
      laneId: "chain-2",
      roundId: "b2",
      slotKey: null,
      level: "warning",
      text: "Chain 2 worktree warning.",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 70,
      type: "round-started",
      laneId: null,
      roundId: "rep-1",
      name: "Report",
      title: "Report",
      label: "Report",
      target: "fix-lock",
      spanLabel: "report",
      openingNote: null,
      logPath: "/tmp/rep.log",
      markdownPath: null,
      phases: [
        {
          phase: "try-report",
          slotKey: "try-report",
          assistant: "claude",
          model: "claude-fable-5-2",
          effort: "xhigh",
          source: "settings",
        },
      ],
      stopAfter: false,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 75,
      type: "slot-started",
      laneId: null,
      roundId: "rep-1",
      slotKey: "try-report",
      phase: "try-report",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-fable-5-2", effort: "xhigh", tag: "atx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0, "report"),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 80,
      type: "text",
      laneId: null,
      roundId: "rep-1",
      slotKey: "try-report",
      text: "Try report comparison.",
      clock: clock(5_000, "report"),
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  const c1 = container.querySelector('[data-round-pill="c1-r1"]')
  const c2 = container.querySelector('[data-round-pill="b2"]')
  const rep = container.querySelector('[data-round-pill="rep-1"]')
  assert.ok(c1 && c2 && rep)
  assert.deepEqual(
    [...container.querySelectorAll("[data-row-label]")].map(
      (node) => node.textContent,
    ),
    ["Build", "Round 1", "Report"],
  )
  assert.equal(c1.textContent, "›")
  assert.equal(c2.textContent, "gbx")
  assert.equal(rep.textContent, "atx")
  assert.match(c1.getAttribute("aria-label") ?? "", /Coder 1.*auditing.*try-1/)
  assert.match(c2.getAttribute("aria-label") ?? "", /Coder 2.*building.*try-2/)
  assert.equal(container.querySelector('[data-nav-column="phases"]'), null)
  assert.ok(container.querySelector('[data-pass-through="2"]'))

  // No per-coder Notices button exists; chain warnings are prominent above pane and routine chain notices live in Run log.
  assert.equal(
    [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Notices ("),
    ),
    undefined,
  )
  assert.match(
    container.querySelector('section[aria-label="Run notices"]')?.textContent ??
      "",
    /Coder 2.*Chain 2 worktree warning\./,
  )
  const runLogBtn = [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Run log (2)"),
  )
  assert.ok(runLogBtn)
  await React.act(async () => {
    runLogBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(
    container.querySelector('section[aria-label="Run notices"]')?.textContent ??
      "",
    /Coder 1.*Chain 1 round opened\./,
  )

  await React.act(async () => {
    c1.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector('[data-phase-pill="c1-r1::audit 1"]'))
  assert.ok(container.querySelector('[data-phase-pill="c1-r1::audit 2"]'))
  const roundClock = container.querySelector(
    'main > div:first-child [data-round-clock="c1-r1"]',
  )
  assert.match(roundClock?.textContent ?? "", /^Round 1 /)
  assert.match(roundClock?.getAttribute("title") ?? "", /chain 1/)

  await React.act(async () => {
    c2.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(container.querySelector('[data-nav-column="phases"]'), null)
  assert.match(
    container.querySelector("[data-round-clock]")?.textContent ?? "",
    /^Build /,
  )
  assert.match(
    container.querySelector("section[data-slot-id]")?.textContent ?? "",
    /Coder 2 building fix\./,
  )

  // The same report button remains in place.
  await React.act(async () => {
    rep.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector('button[data-round-pill="rep-1"]'))
  assert.match(
    container.querySelector("section[data-slot-id]")?.textContent ?? "",
    /Try report comparison\./,
  )
})

test("renders restarted run with restart mark, kept audit chip opening linked earlier slot or fallback pane and ruling report links", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/restart-2",
  )
  const t0 = 1_700_000_300_000
  const run: ViewerRunEntry = {
    runId: "restart-2",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Round of demo",
    status: "awaiting-ruling",
    startedAt: t0 + 60_000,
    endedAt: null,
    waitingRulings: [
      {
        target: "demo",
        title: "Round 1",
        laneId: null,
        roundId: "r1",
        slotKey: null,
      },
    ],
  }
  const runStream = latestSource("/api/runs/restart-2/events")
  let seq = 0
  const emitEarlier = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event)
  }
  const emitCurr = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [run] })
    // Earlier run had finished audit 1 and unfinished audit 2, ended interrupted.
    emitEarlier({
      runId: "restart-1",
      timestamp: t0,
      type: "round-started",
      laneId: null,
      roundId: "r1",
      name: "R1",
      title: "Earlier R1",
      label: "Round 1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/prev.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    })
    emitEarlier({
      runId: "restart-1",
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
      reportPath: "/evidence/a1.md",
      clock: clock(0),
    })
    emitEarlier({
      runId: "restart-1",
      timestamp: t0 + 20,
      type: "text",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      text: "Earlier audit 1 prose.",
      clock: clock(10_000),
    })
    emitEarlier({
      runId: "restart-1",
      timestamp: t0 + 30,
      type: "slot-finished",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      status: "finished",
      reason: null,
      outcome: "1 finding: B1",
      tokens: [],
      clock: clock(20_000),
    })
    emitEarlier({
      runId: "restart-1",
      timestamp: t0 + 35,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "codex",
      selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/evidence/a2.md",
      clock: clock(0),
    })
    emitEarlier({
      runId: "restart-1",
      timestamp: t0 + 40,
      type: "text",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      text: "Earlier audit 2 prose.",
      clock: clock(15_000),
    })
    runStream.emitMessage(SSE_EVENT_EARLIER_RUN_END, {
      runId: "restart-1",
      status: "interrupted",
    })

    // Current run continues R1 with hidden kept audit 1, linked kept audit 2 and missing-log kept audit 3.
    emitCurr({
      runId: run.runId,
      timestamp: t0 + 60_000,
      type: "run-started",
      command: run.command,
      commandKind: run.commandKind,
      target: run.target,
      title: run.title,
      continues: ["demo"],
    })
    emitCurr({
      runId: run.runId,
      timestamp: t0 + 60_100,
      type: "round-started",
      laneId: null,
      roundId: "r1",
      name: "R1",
      title: "Continued R1",
      label: "Round 1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/curr.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    })
    emitCurr({
      runId: run.runId,
      timestamp: t0 + 60_110,
      type: "slot-kept",
      laneId: "auditor-1",
      roundId: "r1",
      slotKey: "audit 1",
      phase: "audit",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      reportPath: "/evidence/a1.md",
      outcome: "1 finding: B1",
    })
    emitCurr({
      runId: run.runId,
      timestamp: t0 + 60_115,
      type: "slot-kept",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "audit 2",
      phase: "audit",
      auditor: 2,
      assistant: "codex",
      selection: { model: "gpt-6.3-astra", effort: "xhigh", tag: "otx" },
      reportPath: "/evidence/a2.md",
      outcome: "2 findings: B1 C1",
    })
    emitCurr({
      runId: run.runId,
      timestamp: t0 + 60_118,
      type: "slot-kept",
      laneId: "auditor-3",
      roundId: "r1",
      slotKey: "audit 3",
      phase: "audit",
      auditor: 3,
      assistant: "gemini",
      selection: { model: "gemini-4-neon", effort: "xhigh", tag: "gbx" },
      reportPath: "/evidence/a3.md",
      outcome: "3 findings: A1 B1 C1",
    })
    emitCurr({
      runId: run.runId,
      timestamp: t0 + 60_120,
      type: "slot-started",
      laneId: "auditor-2",
      roundId: "r1",
      slotKey: "vet 2 abx",
      phase: "vet",
      auditor: 2,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/v2.md",
      clock: clock(0),
    })
    emitCurr({
      runId: run.runId,
      timestamp: t0 + 60_125,
      type: "slot-started",
      laneId: "auditor-3",
      roundId: "r1",
      slotKey: "vet 3 abx",
      phase: "vet",
      auditor: 3,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/evidence/v3.md",
      clock: clock(0),
    })
    emitCurr({
      runId: run.runId,
      timestamp: t0 + 60_130,
      type: "ruling-requested",
      laneId: null,
      roundId: "r1",
      slotKey: null,
      ruling: {
        target: "demo",
        title: "Round 1",
        ruling: null,
        reports: ["/evidence/a2.md", "/evidence/a1.md", "/evidence/none.md"],
        fixerSide: "neither",
        questions: [{ finding: 1, needs: "choice" }],
        panel: ["abx"],
      },
      rulingText: null,
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  // Restart mark separates earlier R1 and current R1; auditor 1 kept audit stays hidden.
  assert.ok(container.querySelector('[data-restart-mark="true"]'))
  assert.equal(
    container.querySelector('[data-audit-lane-entry="auditor-1"]'),
    null,
  )
  assert.equal(
    container.querySelector('button[data-kept-slot="r1::audit 1"]'),
    null,
  )

  // Both visible kept audits open directly.
  const keptAudit2Btn = container.querySelector(
    'button[data-kept-slot="r1::audit 2"]',
  )
  assert.ok(keptAudit2Btn)
  assert.equal(
    keptAudit2Btn.querySelector('[data-kept-mark="true"]')?.textContent,
    "kept",
  )
  await React.act(async () => {
    keptAudit2Btn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  assert.equal(container.querySelector("[data-kept-pane]"), null)
  const linkedKeptPane = container.querySelector(
    'section[data-slot-id="restart-1::r1::audit 2"]',
  )
  assert.ok(linkedKeptPane)
  assert.match(linkedKeptPane.textContent ?? "", /Earlier audit 2 prose\./)
  const linkedHeader = linkedKeptPane.querySelector("header")
  assert.doesNotMatch(linkedHeader?.textContent ?? "", /audit 2/)
  assert.equal(
    linkedHeader?.querySelector('[data-status="finished"]')?.textContent,
    "finished",
  )
  assert.equal(linkedHeader?.querySelector('[data-status="interrupted"]'), null)
  assert.equal(
    linkedHeader?.querySelector('[data-pane-kept="true"]')?.textContent,
    "kept",
  )
  assert.equal(
    linkedHeader?.querySelector('[data-slot-summary="true"]')?.textContent,
    "2 findings: B1 C1",
  )

  // Audit 3 has no earlier log.
  const keptAudit3Btn = container.querySelector(
    'button[data-kept-slot="r1::audit 3"]',
  )
  assert.ok(keptAudit3Btn)
  assert.equal(
    keptAudit3Btn.querySelector('[data-kept-mark="true"]')?.textContent,
    "kept",
  )
  await React.act(async () => {
    keptAudit3Btn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  const keptPane = container.querySelector('[data-kept-pane="r1::audit 3"]')
  assert.ok(keptPane)
  const keptHeader = keptPane.querySelector("header")
  assert.doesNotMatch(keptHeader?.textContent ?? "", /audit 3/)
  assert.equal(
    keptHeader?.querySelector('[data-pane-kept="true"]')?.textContent,
    "kept",
  )
  assert.equal(
    keptHeader?.querySelector('[data-slot-summary="true"]')?.textContent,
    "3 findings: A1 B1 C1",
  )
  assert.equal(
    keptPane.querySelector('[data-kept-report-path="/evidence/a3.md"]')
      ?.textContent,
    "/evidence/a3.md",
  )

  // Amber ruling chip in the run bar returns to the ruling pane in one click.
  const rulingChip = container.querySelector('[data-ruling-chip-target="demo"]')
  assert.ok(rulingChip)
  assert.equal(rulingChip.textContent?.trim(), "ruling")
  await React.act(async () => {
    rulingChip.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector("[data-ruling-pane]"))
  assert.equal(
    container.querySelector('[data-ruling-summary="true"]')?.textContent,
    "1 open: 1 choice",
  )

  // Report link to visible kept audit 2 opens its linked earlier slot with kept mark and count.
  const a2Link = container.querySelector('[data-report-link="/evidence/a2.md"]')
  assert.ok(a2Link)
  await React.act(async () => {
    a2Link.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const linkedViaReport = container.querySelector(
    'section[data-slot-id="restart-1::r1::audit 2"]',
  )
  assert.ok(linkedViaReport)
  assert.equal(
    linkedViaReport.querySelector('header [data-status="finished"]')
      ?.textContent,
    "finished",
  )
  assert.equal(
    linkedViaReport.querySelector('header [data-status="interrupted"]'),
    null,
  )
  assert.equal(
    linkedViaReport.querySelector('header [data-pane-kept="true"]')
      ?.textContent,
    "kept",
  )
  assert.equal(
    linkedViaReport.querySelector('header [data-slot-summary="true"]')
      ?.textContent,
    "2 findings: B1 C1",
  )

  // Return to ruling pane via the chip; report link to hidden kept audit 1 opens earlier audit 1 slot; missing report stays plain text.
  await React.act(async () => {
    container
      .querySelector('[data-ruling-chip-target="demo"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const a1Link = container.querySelector('[data-report-link="/evidence/a1.md"]')
  assert.ok(a1Link)
  assert.ok(container.querySelector('[data-report-plain="/evidence/none.md"]'))
  await React.act(async () => {
    a1Link.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.match(
    container.querySelector("section[data-slot-id]")?.textContent ?? "",
    /Earlier audit 1 prose\./,
  )
  assert.equal(
    container.querySelector("section[data-slot-id] header [data-pane-kept]"),
    null,
  )
  assert.equal(
    container.querySelector(
      'section[data-slot-id] header [data-slot-summary="true"]',
    )?.textContent,
    "1 finding: B1",
  )

  // Clicking the amber ruling chip again brings you right back to the ruling pane.
  await React.act(async () => {
    container
      .querySelector('[data-ruling-chip-target="demo"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(container.querySelector("[data-ruling-pane]"))

  // Opening the original earlier round directly preserves audit 2's interrupted status without the kept mark (Decision 7 item 5).
  const earlierR1Btn = container.querySelector(
    'button[data-round-pill="restart-1::r1"]',
  )
  assert.ok(earlierR1Btn)
  await React.act(async () => {
    earlierR1Btn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })
  const earlierAudit2Pane = container.querySelector(
    'section[data-slot-id="restart-1::r1::audit 2"]',
  )
  assert.ok(earlierAudit2Pane)
  assert.equal(earlierAudit2Pane.querySelector("header [data-pane-kept]"), null)
  assert.equal(
    earlierAudit2Pane.querySelector('header [data-status="interrupted"]')
      ?.textContent,
    "interrupted",
  )
  assert.equal(
    earlierAudit2Pane.querySelector('header [data-status="finished"]'),
    null,
  )
})

test("renders ruling as phase item and reading pane with copy commands, summary line, answer retention and no alert banner or collapse toggle", async (t) => {
  const { window, container, copied, latestSource } = await mountViewer(
    t,
    "/runs/ruling-1",
  )
  const t0 = 1_700_000_400_000
  const run: ViewerRunEntry = {
    runId: "ruling-1",
    command: "pnpm audit-round file-audit run src/app.ts",
    commandKind: "file-audit-run",
    target: "file-app.ts-12345",
    title: "File audit of src/app.ts",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "file-app.ts-12345",
        title: "Round 1",
        laneId: null,
        roundId: "r1",
        slotKey: "fix",
      },
    ],
  }
  const runStream = latestSource("/api/runs/ruling-1/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [run] })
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
      type: "round-started",
      laneId: "default",
      roundId: "r1",
      name: "R1",
      title: "Round 1",
      label: "Round 1",
      target: run.target,
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 20,
      type: "slot-started",
      laneId: "default",
      roundId: "r1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 25,
      type: "slot-finished",
      laneId: "default",
      roundId: "r1",
      slotKey: "fix",
      status: "needs-ruling",
      reason: null,
      outcome: "needs ruling",
      tokens: [],
      clock: clock(5_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 30,
      type: "ruling-requested",
      laneId: "default",
      roundId: "r1",
      slotKey: "fix",
      ruling: {
        target: "file-app.ts-12345",
        title: "Round 1",
        ruling: "/evidence/ruling.md",
        reports: [],
        fixerSide: "neither",
        questions: [
          {
            finding: 1,
            source: { auditor: 1, finding: 2 },
            needs: "winner",
            panel: ["obx"],
          },
          { finding: 1, needs: "choice" },
        ],
        panel: ["obx", "abx"],
      },
      rulingText: "## Open item\n\nChoose option 1 or 2.",
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  // No alert banner above workspace; ruling sits in the phase row and opens in the reading pane.
  assert.equal(
    container.querySelector('section[aria-label="Waiting rulings"]'),
    null,
  )
  const rulingPill = container.querySelector("button[data-ruling-pill]")
  assert.ok(rulingPill)
  assert.equal(rulingPill.textContent?.trim(), "waiting")
  const runChip = container.querySelector("button[data-ruling-chip]")
  assert.ok(runChip)
  for (const chip of [rulingPill, runChip]) {
    assert.equal(chip.getAttribute("aria-pressed"), "true")
    assert.equal(chip.getAttribute("data-nav-state"), "awaiting-ruling")
    assert.ok(chip.classList.contains("nav-live-pulse"))
    assert.ok(chip.classList.contains("nav-selected"))
  }
  assert.equal(rulingPill.getAttribute("data-awaiting-ruling"), "true")

  const pane = container.querySelector("[data-ruling-pane]")
  assert.ok(pane)
  assert.equal(pane.getAttribute("data-ruling-target"), "file-app.ts-12345")
  const header = pane.querySelector("header")
  assert.equal(
    header?.querySelector('[data-status="awaiting-ruling"]')?.textContent,
    "awaiting ruling",
  )
  assert.equal(
    header?.querySelector('[data-ruling-summary="true"]')?.textContent,
    "reply needed",
  )
  assert.doesNotMatch(header?.textContent ?? "", /Round 1|Waiting for ruling/)
  assert.equal(pane.querySelector('button[aria-label^="Maximise"]'), null)
  assert.equal(
    [...pane.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Hide"),
    ),
    undefined,
  )
  assert.match(
    pane.textContent ?? "",
    /#1 \[auditor 1 #2\] \(needs winner; panel: obx\)/,
  )
  assert.match(pane.textContent ?? "", /#1 \(needs choice\)/)
  assert.match(pane.textContent ?? "", /Choose option 1 or 2\./)

  // Copy button copies /ruling command.
  const slashBtn = [...pane.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("/ruling file-app.ts-12345"),
  )
  assert.ok(slashBtn)
  await React.act(async () => {
    slashBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.deepEqual(copied, ["/ruling file-app.ts-12345"])

  // Answering keeps the ruling item with answered summary, removes copy buttons and chip, and records Run log notice.
  await React.act(async () => {
    emit({
      runId: run.runId,
      timestamp: t0 + 100,
      type: "ruling-answered",
      laneId: "default",
      roundId: "r1",
      target: "file-app.ts-12345",
      answered: true,
      summary: "Option 1 chosen.",
    })
  })
  assert.equal(
    container.querySelector('[data-ruling-chip-target="file-app.ts-12345"]'),
    null,
  )
  assert.equal(rulingPill.textContent, "answered")
  const answeredPane = container.querySelector("[data-ruling-pane]")
  assert.ok(answeredPane)
  assert.equal(answeredPane.getAttribute("data-ruling-status"), "answered")
  assert.equal(
    answeredPane.querySelector('[data-ruling-summary="true"]')?.textContent,
    "answered",
  )
  assert.match(
    answeredPane.querySelector('[data-ruling-answer="true"]')?.textContent ??
      "",
    /Option 1 chosen\./,
  )
  assert.equal(
    [...answeredPane.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("/ruling file-app.ts-12345"),
    ),
    undefined,
  )
  assert.equal(
    container
      .querySelector("button[data-ruling-pill]")
      ?.getAttribute("data-awaiting-ruling"),
    null,
  )
  const runLogBtn = [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Run log (1)"),
  )
  assert.ok(runLogBtn)

  // Resuming and finishing fix updates the header summary line via slot-outcome with no Outcome: box in body.
  await React.act(async () => {
    emit({
      runId: run.runId,
      timestamp: t0 + 110,
      type: "slot-started",
      laneId: "default",
      roundId: "r1",
      slotKey: "fix",
      phase: "fix",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "resumed",
      reportPath: null,
      clock: clock(5_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 120,
      type: "text",
      laneId: "default",
      roundId: "r1",
      slotKey: "fix",
      text: "Applied fix.",
      clock: clock(8_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 130,
      type: "slot-finished",
      laneId: "default",
      roundId: "r1",
      slotKey: "fix",
      status: "finished",
      reason: null,
      outcome: null,
      tokens: [],
      clock: clock(9_000),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 135,
      type: "slot-outcome",
      laneId: "default",
      roundId: "r1",
      slotKey: "fix",
      outcome: "3 kept, 1 dropped",
    })
  })
  const fixPane = container.querySelector('section[data-slot-key="fix"]')
  assert.ok(fixPane)
  assert.equal(
    fixPane.querySelector('header [data-slot-summary="true"]')?.textContent,
    "3 kept, 1 dropped",
  )
  assert.doesNotMatch(fixPane.textContent ?? "", /Outcome:/)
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
  const runStream = latestSource("/api/runs/copy-fail/events")
  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, {
      runs: [waitingRun],
    })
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
  await React.act(async () => {
    slashBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(slashBtn.querySelector(".text-success"), null)
})

test("replays a disconnected run, keeps latest seed name on batch disconnect and shows ended empty-workspace message", async (t) => {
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
  assert.match(container.textContent ?? "", /Waiting for phase output…/)

  const second = "Seed 2 of 3: repository-examination-source-context"
  await React.act(async () => {
    stream.emitMessage(SSE_EVENT_VIEWER_EVENT, {
      ...section,
      timestamp: run.startedAt + 2,
      text: second,
    } satisfies ViewerEvent)
    stream.emitMessage(SSE_EVENT_RUN_END, {
      run: { ...run, status: "disconnected", endedAt: run.startedAt + 4 },
    })
  })
  assert.equal(stream.closed, true)
  assert.ok(container.querySelector('main [data-status="disconnected"]'))
  assert.equal(heading(), second)
  assert.match(
    container.textContent ?? "",
    /No phase panes were recorded for this run\./,
  )
})

test("renders 20 finished runs inside the History popover and preserves modifier clicks", async (t) => {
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
      return {
        runId: `hist-${n}`,
        command: `pnpm audit-round file-audit run src/file-${n}.ts`,
        commandKind: "file-audit-run",
        target: `packages/renderer-app/src/components/long-path/file-${n}.ts`,
        title: `File audit of file-${n}.ts`,
        status: statuses[index % statuses.length],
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

  const historyTrigger = container.querySelector(
    'button[data-history-trigger="true"]',
  )
  assert.ok(historyTrigger)
  assert.equal(historyTrigger.getAttribute("data-history-selected-index"), "1")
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

  const menuLinks = [
    ...window.document.querySelectorAll('a[data-run-id^="hist-"]'),
  ]
  assert.equal(menuLinks.length, 20)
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
  assert.equal(window.location.pathname, "/")

  await openHistory()
  const plainTarget = window.document.querySelector('a[data-run-id="hist-2"]')
  assert.ok(plainTarget)
  await React.act(async () => {
    plainTarget.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  assert.equal(window.location.pathname, "/runs/hist-2")
  assert.equal(historyTrigger.getAttribute("data-history-selected-index"), "2")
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
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [run] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  const vetPane = container.querySelector('[data-slot-key="vet abx"]')
  assert.ok(vetPane)
  assert.deepEqual(
    [...vetPane.querySelectorAll(".viewer-markdown h3")].map(
      (heading) => heading.textContent,
    ),
    ["1. [B] Accept", "2. [C] Revise", "3. [B] Accept"],
  )
  assert.equal(vetPane.querySelectorAll(".viewer-markdown ol").length, 1)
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

  await resizeTo(900)
  assert.equal(isCollapsed("url"), false)
  assert.equal(isCollapsed("active-label"), false)
  assert.equal(isDotOnly("active-1"), false)

  await resizeTo(750)
  assert.equal(isCollapsed("url"), true)
  assert.equal(isCollapsed("brand-title"), false)

  await resizeTo(620)
  assert.equal(isCollapsed("active-label"), true)
  assert.equal(isCollapsed("connected-label"), true)

  await resizeTo(390)
  assert.equal(isDotOnly("active-1"), true)

  await resizeTo(240)
  assert.equal(isCollapsed("history-icon-left"), true)
  assert.match(
    headerInner.querySelector('[data-history-trigger="true"]')?.textContent ??
      "",
    /History \(1\)/,
  )

  await React.act(async () => {
    globalStream.emitClosedError()
  })
  await resizeTo(690)
  assert.equal(isCollapsed("connected-label"), false)
  assert.match(container.textContent ?? "", /Reconnecting…/)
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
  const width = 480
  Object.defineProperty(headerInner, "clientWidth", {
    configurable: true,
    get: () => width,
  })
  await React.act(async () => {
    headerInner.dispatchEvent(new window.Event("resize"))
  })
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
})

function stopAfterRoundEvents(
  liveRun: ViewerRunEntry,
  t0: number,
): readonly ViewerEvent[] {
  return [
    {
      runId: liveRun.runId,
      timestamp: t0,
      type: "run-started",
      command: liveRun.command,
      commandKind: liveRun.commandKind,
      target: liveRun.target,
      title: liveRun.title,
      continues: [],
    },
    {
      runId: liveRun.runId,
      timestamp: t0 + 100,
      type: "round-started",
      laneId: "default",
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1",
      label: "Round 1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
    },
    {
      runId: liveRun.runId,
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
      runId: liveRun.runId,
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
      runId: liveRun.runId,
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
      runId: liveRun.runId,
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
}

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
  const runStream = latestSource("/api/runs/stop-run-1/events")
  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    const events = stopAfterRoundEvents(liveRun, t0)
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  const findStopButton = () =>
    [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Stop after round",
    )
  const stopButton = findStopButton()
  assert.ok(stopButton)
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

  // Switch to earlier round R1; runner confirmation still names live round R2.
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
  })
  assert.equal(
    container
      .querySelector('[data-stop-after-status="stopping"]')
      ?.textContent?.trim(),
    "Stopping after R2",
  )

  // Ending the run clears the stopping badge.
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
      "7",
    )
    runStream.emitMessage(SSE_EVENT_RUN_END, {
      run: { ...liveRun, status: "interrupted", endedAt: t0 + 900 },
    })
  })
  assert.equal(
    container.querySelector('[data-stop-after-status="stopping"]'),
    null,
  )
})

test("restores Stopping after <label> when reloading a live run whose log has stop-requested", async (t) => {
  const t0 = 1_700_001_500_000
  const { container, latestSource } = await mountViewer(
    t,
    "/runs/stop-reload-1",
  )
  const liveRun: ViewerRunEntry = {
    runId: "stop-reload-1",
    command: "pnpm audit-round round demo",
    commandKind: "round",
    target: "demo",
    title: "Planning round of demo",
    status: "running",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [],
  }
  const runStream = latestSource("/api/runs/stop-reload-1/events")
  const events: readonly ViewerEvent[] = [
    ...stopAfterRoundEvents(liveRun, t0),
    {
      runId: "stop-reload-1",
      timestamp: t0 + 400,
      type: "stop-requested",
    },
  ]

  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
    for (const [index, event] of events.entries()) {
      runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(index))
    }
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  assert.equal(
    container
      .querySelector('[data-stop-after-status="stopping"]')
      ?.textContent?.trim(),
    "Stopping after R2",
  )
  assert.equal(
    [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Stop after round",
    ),
    undefined,
  )
})

test("shows a short error beside Stop after round on failed POST without retrying and shows Stop requested on stopAfter false", async (t) => {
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
  const runStream = latestSource("/api/runs/stop-err-1/events")
  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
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
        label: "Round 1",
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
    container
      .querySelector('[data-stop-after-error="true"]')
      ?.textContent?.trim(),
    "Run is not connected.",
  )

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
    runStream.emitMessage(
      SSE_EVENT_VIEWER_EVENT,
      {
        runId: "stop-err-1",
        timestamp: t0 + 350,
        type: "stop-requested",
      } satisfies ViewerEvent,
      "3",
    )
  })
  assert.equal(
    container
      .querySelector('[data-stop-after-status="stopping"]')
      ?.textContent?.trim(),
    "Stop requested",
  )
})

test("in a two-file single-auditor file audit, run bar names the shown round's file and only the waiting round button is marked", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/two-files",
  )
  const t0 = 1_700_003_500_000
  const run: ViewerRunEntry = {
    runId: "two-files",
    command: "pnpm audit-round file-audit run next 2",
    commandKind: "file-audit-run",
    target: "Audit · a.ts (up to 2 files)",
    title: "Audit · a.ts (up to 2 files)",
    status: "awaiting-ruling",
    startedAt: t0,
    endedAt: null,
    waitingRulings: [
      {
        target: "file-b.ts-22222",
        title: "File 2",
        laneId: "default",
        roundId: "r2",
        slotKey: null,
      },
    ],
  }
  const runStream = latestSource("/api/runs/two-files/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [run] })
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
      type: "notice",
      runId: run.runId,
      timestamp: t0 + 9,
      level: "section",
      text: "File 1",
      laneId: null,
      roundId: null,
      slotKey: null,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 10,
      type: "round-started",
      laneId: "default",
      roundId: "r1",
      name: "file 1 R1",
      title: "File 1",
      label: "Round 1",
      target: "file-a.ts-11111",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/f1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 12,
      type: "lane-updated",
      laneId: "default",
      roundId: "r1",
      kind: "default",
      index: 1,
      label: "src/a.ts",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: null,
      status: "finished",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 15,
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
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 20,
      type: "slot-finished",
      laneId: "default",
      roundId: "r1",
      slotKey: "audit",
      status: "finished",
      reason: null,
      outcome: "0 findings",
      tokens: [],
      clock: clock(5_000),
    })
    emit({
      type: "notice",
      runId: run.runId,
      timestamp: t0 + 29,
      level: "section",
      text: "File 2",
      laneId: null,
      roundId: null,
      slotKey: null,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 30,
      type: "round-started",
      laneId: "default",
      roundId: "r2",
      name: "file 2 R1",
      title: "File 2",
      label: "Round 1",
      target: "file-b.ts-22222",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/f2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 32,
      type: "lane-updated",
      laneId: "default",
      roundId: "r2",
      kind: "default",
      index: 1,
      label: "src/b.ts",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 35,
      type: "slot-started",
      laneId: "default",
      roundId: "r2",
      slotKey: "audit",
      phase: "audit",
      auditor: null,
      assistant: "claude",
      selection: { model: "claude-opus-5", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: null,
      clock: clock(0),
    })
    emit({
      runId: run.runId,
      timestamp: t0 + 40,
      type: "ruling-requested",
      laneId: "default",
      roundId: "r2",
      slotKey: null,
      ruling: {
        target: "file-b.ts-22222",
        title: "File 2",
        ruling: null,
        reports: [],
        fixerSide: "neither",
        questions: [{ finding: 1, needs: "choice" }],
        panel: ["abx"],
      },
      rulingText: null,
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run })
  })

  const r1Btn = container.querySelector('button[data-round-pill="r1"]')
  const r2Btn = container.querySelector('button[data-round-pill="r2"]')
  assert.ok(r1Btn && r2Btn)
  assert.deepEqual(
    [...container.querySelectorAll('[data-nav-column="stages"] h2')].map(
      (node) => node.textContent,
    ),
    ["File 1", "File 2"],
  )
  assert.equal(r1Btn.textContent, "Round 1")
  assert.equal(r2Btn.textContent, "Round 1")
  assert.equal(r1Btn.getAttribute("data-awaiting-ruling"), null)
  assert.equal(r2Btn.getAttribute("data-awaiting-ruling"), "true")

  // Selecting file 1 updates the run bar target chip to src/a.ts and keeps the amber ruling chip for file 2.
  await React.act(async () => {
    r1Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const runBar = container.querySelector("main > div")
  assert.match(runBar?.textContent ?? "", /src\/a\.ts/)
  assert.equal(
    container.querySelector(
      'section[data-slot-id] header [data-slot-summary="true"]',
    )?.textContent,
    "0 findings",
  )
  const chip = container.querySelector(
    '[data-ruling-chip-target="file-b.ts-22222"]',
  )
  assert.ok(chip)
  assert.equal(chip.textContent?.trim(), "ruling")

  // Clicking the amber ruling chip jumps straight back to file 2's ruling pane.
  await React.act(async () => {
    chip.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(
    container.querySelector(
      '[data-ruling-pane][data-ruling-target="file-b.ts-22222"]',
    ),
  )
  assert.match(
    container.querySelector("main > div")?.textContent ?? "",
    /src\/b\.ts/,
  )
})

test("seed-try run-bar ruling chip names the coder and disconnected runs close open rulings without waiting marks or copy buttons", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/seed-ruling",
  )
  const t0 = 1_700_004_000_000
  const liveRun: ViewerRunEntry = {
    runId: "seed-ruling",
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
        title: "C2 R1",
        laneId: "chain-2",
        roundId: "c2-r1",
        slotKey: null,
      },
    ],
  }
  const runStream = latestSource("/api/runs/seed-ruling/events")
  let seq = 0
  const emit = (event: ViewerEvent) => {
    runStream.emitMessage(SSE_EVENT_VIEWER_EVENT, event, String(seq++))
  }

  await React.act(async () => {
    latestSource("/api/events").emitOpen()
    latestSource("/api/events").emitMessage(SSE_EVENT_RUNS, { runs: [liveRun] })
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
      timestamp: t0 + 5,
      type: "lane-updated",
      laneId: "chain-1",
      roundId: null,
      kind: "chain",
      index: 1,
      label: "Coder 1",
      assistant: "gemini",
      model: "gemini-4-neon",
      effort: "xhigh",
      worktreePath: "/tmp/c1",
      status: "auditing",
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 6,
      type: "lane-updated",
      laneId: "chain-2",
      roundId: null,
      kind: "chain",
      index: 2,
      label: "Coder 2",
      assistant: "claude",
      model: "claude-opus-5",
      effort: "xhigh",
      worktreePath: "/tmp/c2",
      status: "awaiting-ruling",
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 10,
      type: "round-started",
      laneId: "chain-1",
      roundId: "c1-r1",
      name: "R1",
      title: "C1 R1",
      label: "Round 1",
      target: "try-demo-1",
      spanLabel: "chain 1",
      openingNote: null,
      logPath: "/tmp/c1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 12,
      type: "slot-started",
      laneId: "chain-1",
      roundId: "c1-r1",
      slotKey: "pnpm check",
      phase: "step",
      auditor: null,
      assistant: null,
      selection: null,
      mode: null,
      reportPath: null,
      clock: clock(0, "chain 1"),
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 14,
      type: "slot-finished",
      laneId: "chain-1",
      roundId: "c1-r1",
      slotKey: "pnpm check",
      status: "finished",
      reason: null,
      outcome: "passed",
      tokens: [],
      clock: clock(2_000, "chain 1"),
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 20,
      type: "round-started",
      laneId: "chain-2",
      roundId: "c2-r1",
      name: "R1",
      title: "C2 R1",
      label: "Round 1",
      target: "try-demo-2",
      spanLabel: "chain 2",
      openingNote: null,
      logPath: "/tmp/c2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    })
    emit({
      runId: liveRun.runId,
      timestamp: t0 + 25,
      type: "ruling-requested",
      laneId: "chain-2",
      roundId: "c2-r1",
      slotKey: null,
      ruling: {
        target: "try-demo-2",
        title: "C2 R1",
        ruling: null,
        reports: ["/evidence/missing.md"],
        fixerSide: "neither",
        questions: [{ finding: 1, needs: "winner-and-choice" }],
        panel: ["atx"],
      },
      rulingText: null,
    })
    runStream.emitMessage(SSE_EVENT_REPLAY_COMPLETE, { run: liveRun })
  })

  // Seed try chip names Coder 2 and pane shows 2 open: 1 winner, 1 choice.
  const coderChip = container.querySelector(
    '[data-ruling-chip-target="try-demo-2"]',
  )
  assert.ok(coderChip)
  assert.equal(coderChip.textContent?.trim(), "ruling · Coder 2")
  assert.equal(
    container.querySelector('[data-ruling-summary="true"]')?.textContent,
    "2 open: 1 winner, 1 choice",
  )

  // Clicking Coder 1 opens its runner step with `passed` in the header and no `Outcome:` box.
  const c1Btn = container.querySelector('[data-round-pill="c1-r1"]')
  assert.ok(c1Btn)
  await React.act(async () => {
    c1Btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  const stepPane = container.querySelector(
    'section[data-slot-key="pnpm check"]',
  )
  assert.ok(stepPane)
  assert.equal(
    stepPane.querySelector('header [data-slot-summary="true"]')?.textContent,
    "passed",
  )
  assert.doesNotMatch(stepPane.textContent ?? "", /Outcome:/)

  // Clicking the Coder 2 ruling chip jumps back to Coder 2's ruling pane.
  await React.act(async () => {
    container
      .querySelector('[data-ruling-chip-target="try-demo-2"]')
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.ok(
    container.querySelector(
      '[data-ruling-pane][data-ruling-target="try-demo-2"]',
    ),
  )

  // Run disconnects without an answer event -> waiting marks, chip and copy buttons clear while questions & links remain.
  await React.act(async () => {
    runStream.emitMessage(SSE_EVENT_RUN_END, {
      run: {
        ...liveRun,
        status: "disconnected",
        endedAt: t0 + 100,
        waitingRulings: [],
      },
    })
  })
  assert.equal(
    container.querySelector('[data-ruling-chip-target="try-demo-2"]'),
    null,
  )
  const closedPane = container.querySelector("[data-ruling-pane]")
  assert.ok(closedPane)
  assert.equal(closedPane.getAttribute("data-ruling-status"), "disconnected")
  assert.equal(closedPane.getAttribute("data-awaiting-ruling"), null)
  assert.equal(
    closedPane.querySelector('[data-ruling-summary="true"]')?.textContent,
    "disconnected, no answer recorded",
  )
  assert.match(
    closedPane.querySelector('[data-ruling-ending="disconnected"]')
      ?.textContent ?? "",
    /The viewer disconnected without recording an answer\./,
  )
  assert.match(closedPane.textContent ?? "", /#1 \(needs winner and choice\)/)
  assert.ok(
    closedPane.querySelector('[data-report-plain="/evidence/missing.md"]'),
  )
  assert.equal(
    [...closedPane.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("/ruling try-demo-2"),
    ),
    undefined,
  )
})

test("resets single-pane scroll position across equal-count phase switches and scrolls to closing failure reasons", async (t) => {
  const { window, container, latestSource } = await mountViewer(
    t,
    "/runs/scroll-1",
  )
  const t0 = 1_700_005_000_000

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
  const events: readonly ViewerEvent[] = [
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
      timestamp: t0 + 50,
      type: "round-started",
      laneId: "default",
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1",
      label: "Round 1",
      target: "demo",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/scroll-r1.log",
      markdownPath: null,
      phases: [],
      stopAfter: true,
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
      outcome: "1 finding: C1",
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
      outcome: "1 agree",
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

  // Switching between two equal-count phases with Follow on scrolls the newly opened phase to its bottom.
  const rebutScroll = scrollBoxOf("rebut")
  assert.equal(rebutScroll.scrollTop, 500)
  rebutScroll.scrollTop = 180
  await React.act(async () => {
    rebutScroll.dispatchEvent(new window.Event("scroll"))
  })
  await React.act(async () => {
    auditPill.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  })
  assert.equal(scrollBoxOf("audit").scrollTop, 500)

  // With Follow off on both phases, switching starts the new pane at the top instead of inheriting scrollTop.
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

  // Clicking phase pills held the pane; click Follow latest so subsequent slots take the pane.
  const followLatestBtn = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Follow latest",
  )
  assert.ok(followLatestBtn)
  await React.act(async () => {
    followLatestBtn.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    )
  })

  // Follow scrolls down when a closing failure reason arrives after visible items.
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
      "8",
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
      "9",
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
      "10",
    )
  })
  assert.equal(scrollBoxOf("fix").scrollTop, 420)
  assert.match(
    container.querySelector('[data-slot-key="fix"]')?.textContent ?? "",
    /Fix command failed\./,
  )

  // Follow also scrolls when a failure reason arrives with zero visible items.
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
        selection: { model: "claude-opus-5-5", effort: "xhigh", tag: "atx" },
        mode: "fresh",
        reportPath: null,
        clock: clock(0),
      } satisfies ViewerEvent,
      "11",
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
      "12",
    )
  })
  assert.equal(scrollBoxOf("rule").scrollTop, 140)
  assert.match(
    container.querySelector('[data-slot-key="rule"]')?.textContent ?? "",
    /Ruler timed out\./,
  )
})
