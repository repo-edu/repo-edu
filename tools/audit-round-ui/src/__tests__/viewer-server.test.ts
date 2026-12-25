import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import {
  createConnection,
  createServer as createNetServer,
  type Socket,
} from "node:net"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { viewerSocketPath } from "@repo-edu/audit-round/viewer-host"
import {
  DEFAULT_LANE_ID,
  VIEWER_HOST,
  VIEWER_URL,
  type ViewerEvent,
  viewerEventSchema,
  viewerRequestSchema,
} from "@repo-edu/audit-round/viewer-protocol"
import {
  SSE_EVENT_EARLIER_RUN_END,
  SSE_EVENT_REPLAY_COMPLETE,
  SSE_EVENT_RUN_END,
  SSE_EVENT_RUNS,
  SSE_EVENT_VIEWER_EVENT,
  viewerApiErrorSchema,
  viewerEarlierRunEndSchema,
  viewerReplayCompleteSchema,
  viewerRunEndSchema,
  viewerRunEventsApiPath,
  viewerRunListResponseSchema,
  viewerRunStopAfterRoundApiPath,
  viewerRunsApiPath,
  viewerStopAfterRoundResponseSchema,
} from "../api-protocol.js"
import { buildClientAssets } from "../server/build-client.js"
import { runLogPath } from "../server/run-store.js"
import { runViewerCli, startViewerServer } from "../server/viewer-server.js"

async function socketSkipReason(): Promise<string | false> {
  if (process.platform === "win32") {
    return "Viewer sockets require macOS or Linux"
  }
  const folder = await mkdtemp("/tmp/audit-round-ui-probe-")
  const netServer = createNetServer()
  const httpServer = createHttpServer()
  try {
    await new Promise<void>((resolve, reject) => {
      netServer.once("error", reject)
      netServer.listen(join(folder, "probe.sock"), resolve)
    })
    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject)
      httpServer.listen(0, VIEWER_HOST, resolve)
    })
    return false
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? String(error)
    return `Viewer sockets cannot listen here (${code})`
  } finally {
    await new Promise((resolve) => netServer.close(resolve))
    await new Promise((resolve) => httpServer.close(resolve))
    await rm(folder, { recursive: true, force: true })
  }
}

const socketRequirement = await socketSkipReason()

async function shortTempRoot(t: TestContext): Promise<string> {
  const dir = await mkdtemp("/tmp/audit-round-ui-")
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function createStubClientDir(t: TestContext): Promise<string> {
  const dir = await shortTempRoot(t)
  await mkdir(join(dir, "assets"), { recursive: true })
  await writeFile(
    join(dir, "index.html"),
    "<!doctype html><html><body>viewer-shell</body></html>\n",
  )
  await writeFile(join(dir, "assets/app.js"), 'console.log("viewer-ready")\n')
  await writeFile(join(dir, "assets/app.css"), "body { color: white; }\n")
  return dir
}

async function connectSocket(socketPath: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath })
    socket.once("connect", () => resolve(socket))
    socket.once("error", reject)
  })
}

type ParsedSseMessage = {
  readonly event: string
  readonly id: string | null
  readonly data: string
}

async function openSseStream(
  url: string,
  headers: Record<string, string> = {},
): Promise<{
  readonly response: Response
  readonly nextEvent: (timeoutMs?: number) => Promise<ParsedSseMessage | null>
  readonly close: () => void
}> {
  const controller = new AbortController()
  const response = await fetch(url, {
    headers,
    signal: controller.signal,
  })
  assert.equal(response.status, 200)
  assert.ok(response.body !== null)

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const queue: ParsedSseMessage[] = []
  let ended = false

  const parseBlock = (block: string): ParsedSseMessage | null => {
    let event = "message"
    let id: string | null = null
    const dataLines: string[] = []
    for (const line of block.split("\n")) {
      if (line.length === 0 || line.startsWith(":")) continue
      if (line.startsWith("event:")) event = line.slice(6).trim()
      else if (line.startsWith("id:")) id = line.slice(3).trim()
      else if (line.startsWith("data:"))
        dataLines.push(line.slice(5).trimStart())
    }
    if (dataLines.length === 0) return null
    return { event, id, data: dataLines.join("\n") }
  }

  const nextEvent = async (
    timeoutMs = 5_000,
  ): Promise<ParsedSseMessage | null> => {
    const deadline = Date.now() + timeoutMs
    while (queue.length === 0 && !ended) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for SSE event from ${url}`)
      }
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Timed out reading SSE chunk from ${url}`)),
            remaining,
          ),
        ),
      ])
      if (chunk.done) {
        ended = true
        break
      }
      buffer += decoder.decode(chunk.value, { stream: true })
      let separator = buffer.indexOf("\n\n")
      while (separator !== -1) {
        const block = buffer.slice(0, separator)
        buffer = buffer.slice(separator + 2)
        const parsed = parseBlock(block)
        if (parsed !== null) queue.push(parsed)
        separator = buffer.indexOf("\n\n")
      }
    }
    return queue.shift() ?? null
  }

  return {
    response,
    nextEvent,
    close: () => {
      controller.abort()
      void reader.cancel().catch(() => {})
    },
  }
}

async function createStaleUnixSocket(socketPath: string): Promise<void> {
  const child = spawn(
    process.execPath,
    [
      "-e",
      [
        'const net = require("node:net");',
        "const s = net.createServer();",
        "s.listen(process.argv[1], () => process.stdout.write('ready\\n'));",
      ].join(" "),
      socketPath,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  )
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject)
    child.stdout.once("data", () => resolve())
    child.once("exit", (code) =>
      reject(new Error(`Stale socket helper exited early (${code})`)),
    )
  })
  // SIGKILL leaves the socket file behind without unlinking it (ECONNREFUSED).
  child.kill("SIGKILL")
  await new Promise<void>((resolve) => child.once("close", () => resolve()))
}

async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("Timed out waiting for viewer server state condition")
}

function sampleRunEvents(runId: string): readonly ViewerEvent[] {
  return [
    {
      type: "run-started",
      runId,
      timestamp: 10_000,
      command: "audit-round round sample-plan",
      commandKind: "round",
      target: "sample-plan",
      title: "Audit round of sample-plan",
      continues: [],
    },
    {
      type: "notice",
      runId,
      timestamp: 10_500,
      laneId: DEFAULT_LANE_ID,
      roundId: null,
      slotKey: null,
      level: "info",
      text: "Hello — résumé UTF-8 check",
    },
    {
      type: "run-finished",
      runId,
      timestamp: 12_000,
      status: "finished",
      exitCode: 0,
      elapsedMs: 2_000,
    },
  ]
}

test("ingests NDJSON over viewer.sock, streams live SSE, replays on reload and supports Last-Event-ID", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => server.close())

  const globalSse = await openSseStream(`${server.url}/api/events`)
  t.after(() => globalSse.close())

  const initialRunsEvent = await globalSse.nextEvent()
  assert.equal(initialRunsEvent?.event, SSE_EVENT_RUNS)
  assert.deepEqual(
    viewerRunListResponseSchema.parse(JSON.parse(initialRunsEvent.data)).runs,
    [],
  )

  const events = sampleRunEvents("run-live-1")
  const socket = await connectSocket(server.socketPath)
  t.after(() => socket.destroy())

  // Send first two events, splitting a multi-byte UTF-8 character across chunks.
  const firstPayload = Buffer.from(
    `${JSON.stringify(events[0])}\n${JSON.stringify(events[1])}\n`,
    "utf8",
  )
  const splitAt = firstPayload.indexOf(Buffer.from("—", "utf8")) + 1
  assert.ok(splitAt > 0)
  socket.write(firstPayload.subarray(0, splitAt))
  socket.write(firstPayload.subarray(splitAt))

  const startedRunsEvent = await globalSse.nextEvent()
  assert.equal(startedRunsEvent?.event, SSE_EVENT_RUNS)
  const startedRuns = viewerRunListResponseSchema.parse(
    JSON.parse(startedRunsEvent.data),
  ).runs
  assert.equal(startedRuns.length, 1)
  assert.equal(startedRuns[0].runId, "run-live-1")
  assert.equal(startedRuns[0].status, "running")

  // Connect a per-run SSE subscriber: should replay events 0 and 1, send
  // replay-complete, then stream event 2 live and close on run-end.
  const runSse = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-live-1")}`,
  )
  t.after(() => runSse.close())

  const ev0 = await runSse.nextEvent()
  assert.equal(ev0?.event, SSE_EVENT_VIEWER_EVENT)
  assert.equal(ev0?.id, "0")
  assert.deepEqual(viewerEventSchema.parse(JSON.parse(ev0.data)), events[0])

  const ev1 = await runSse.nextEvent()
  assert.equal(ev1?.event, SSE_EVENT_VIEWER_EVENT)
  assert.equal(ev1?.id, "1")
  assert.deepEqual(viewerEventSchema.parse(JSON.parse(ev1.data)), events[1])

  const replayDone = await runSse.nextEvent()
  assert.equal(replayDone?.event, SSE_EVENT_REPLAY_COMPLETE)
  assert.equal(
    viewerReplayCompleteSchema.parse(JSON.parse(replayDone.data)).run.status,
    "running",
  )

  // Now send run-finished and close the CLI socket cleanly.
  socket.end(`${JSON.stringify(events[2])}\n`)

  const ev2 = await runSse.nextEvent()
  assert.equal(ev2?.event, SSE_EVENT_VIEWER_EVENT)
  assert.equal(ev2?.id, "2")
  assert.deepEqual(viewerEventSchema.parse(JSON.parse(ev2.data)), events[2])

  const runEnd = await runSse.nextEvent()
  assert.equal(runEnd?.event, SSE_EVENT_RUN_END)
  assert.equal(
    viewerRunEndSchema.parse(JSON.parse(runEnd.data)).run.status,
    "finished",
  )
  assert.equal(await runSse.nextEvent(), null)

  const finishedRunsEvent = await globalSse.nextEvent()
  assert.equal(finishedRunsEvent?.event, SSE_EVENT_RUNS)
  assert.equal(
    viewerRunListResponseSchema.parse(JSON.parse(finishedRunsEvent.data))
      .runs[0].status,
    "finished",
  )

  // Reloading the finished run replays all 3 events from its NDJSON log.
  const reloadSse = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-live-1")}`,
  )
  t.after(() => reloadSse.close())
  const replayedIds: string[] = []
  while (true) {
    const msg = await reloadSse.nextEvent()
    if (msg === null) break
    if (msg.event === SSE_EVENT_VIEWER_EVENT && msg.id !== null) {
      replayedIds.push(msg.id)
    }
  }
  assert.deepEqual(replayedIds, ["0", "1", "2"])

  // Last-Event-ID skips already-received events.
  const resumedSse = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-live-1")}`,
    { "Last-Event-ID": "1" },
  )
  t.after(() => resumedSse.close())
  const resumedIds: string[] = []
  while (true) {
    const msg = await resumedSse.nextEvent()
    if (msg === null) break
    if (msg.event === SSE_EVENT_VIEWER_EVENT && msg.id !== null) {
      resumedIds.push(msg.id)
    }
  }
  assert.deepEqual(resumedIds, ["2"])
})

test("marks a run disconnected on abrupt socket EOF and preserves that status across reload", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => server.close())

  const events = sampleRunEvents("run-killed")
  const socket = await connectSocket(server.socketPath)
  socket.write(`${JSON.stringify(events[0])}\n`)

  await waitForCondition(async () => {
    const response = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const payload = viewerRunListResponseSchema.parse(await response.json())
    return payload.runs.some((run) => run.runId === "run-killed")
  })

  const runSse = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-killed")}`,
  )
  t.after(() => runSse.close())
  assert.equal((await runSse.nextEvent())?.event, SSE_EVENT_VIEWER_EVENT)
  assert.equal((await runSse.nextEvent())?.event, SSE_EVENT_REPLAY_COMPLETE)

  // Simulate SIGKILL: abrupt EOF without run-finished.
  socket.destroy()

  const endMsg = await runSse.nextEvent()
  assert.equal(endMsg?.event, SSE_EVENT_RUN_END)
  assert.equal(
    viewerRunEndSchema.parse(JSON.parse(endMsg.data)).run.status,
    "disconnected",
  )

  const apiResponse = await fetch(`${server.url}${viewerRunsApiPath()}`)
  const payload = viewerRunListResponseSchema.parse(await apiResponse.json())
  assert.equal(payload.runs[0].status, "disconnected")

  // Reloading the disconnected run also reports status disconnected.
  const reloadSse = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-killed")}`,
  )
  t.after(() => reloadSse.close())
  assert.equal((await reloadSse.nextEvent())?.event, SSE_EVENT_VIEWER_EVENT)
  const replayDone = await reloadSse.nextEvent()
  assert.equal(replayDone?.event, SSE_EVENT_REPLAY_COMPLETE)
  assert.equal(
    viewerReplayCompleteSchema.parse(JSON.parse(replayDone.data)).run.status,
    "disconnected",
  )
  const reloadEnd = await reloadSse.nextEvent()
  assert.equal(reloadEnd?.event, SSE_EVENT_RUN_END)
  assert.equal(
    viewerRunEndSchema.parse(JSON.parse(reloadEnd.data)).run.status,
    "disconnected",
  )
})

test("enforces GET-only HTTP routes, serves static assets and SPA routes and blocks path traversal", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => server.close())

  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const response = await fetch(`${server.url}/api/runs`, { method })
    assert.equal(response.status, 405)
    assert.equal(response.headers.get("allow"), "GET")
  }

  const unknownApi = await fetch(`${server.url}/api/unknown`)
  assert.equal(unknownApi.status, 404)

  const unknownRun = await fetch(
    `${server.url}${viewerRunEventsApiPath("does-not-exist")}`,
  )
  assert.equal(unknownRun.status, 404)

  for (const spaPath of ["/", "/runs/run-123"]) {
    const page = await fetch(`${server.url}${spaPath}`)
    assert.equal(page.status, 200)
    assert.match(page.headers.get("content-type") ?? "", /^text\/html/)
    assert.match(await page.text(), /viewer-shell/)
  }

  const script = await fetch(`${server.url}/assets/app.js`)
  assert.equal(script.status, 200)
  assert.match(
    script.headers.get("content-type") ?? "",
    /^application\/javascript/,
  )
  assert.match(script.headers.get("cache-control") ?? "", /immutable/)

  const missingAsset = await fetch(`${server.url}/assets/missing.js`)
  assert.equal(missingAsset.status, 404)

  const traversal = await fetch(`${server.url}/%2e%2e/package.json`)
  assert.equal(traversal.status, 404)
})

test("probes an existing viewer.sock before building, cleans stale sockets and fails clearly on port clash", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)

  // Leave a real stale Unix socket behind (ECONNREFUSED from a SIGKILLed listener).
  const stalePath = viewerSocketPath(cacheRoot)
  await createStaleUnixSocket(stalePath)

  let buildCalls = 0
  const controller = new AbortController()
  const stdout: string[] = []
  let readyResolve: (() => void) | undefined
  const ready = new Promise<void>((resolve) => {
    readyResolve = resolve
  })

  let boundPort = 0
  const firstRun = runViewerCli({
    cacheRoot,
    port: 0,
    signal: controller.signal,
    buildClient: async () => {
      buildCalls += 1
      return clientDir
    },
    writeOut: (text) => stdout.push(text),
    onReady: (server) => {
      boundPort = server.port
      readyResolve?.()
    },
  })
  t.after(async () => {
    controller.abort()
    await firstRun.catch(() => {})
  })
  await Promise.race([
    ready,
    firstRun.then((result) => {
      throw new Error(`Viewer CLI exited before ready: ${result.status}`)
    }),
  ])
  assert.equal(buildCalls, 1)
  assert.match(
    stdout.join(""),
    new RegExp(`http://${VIEWER_HOST}:${boundPort}`),
  )

  // Second invocation probes viewer.sock, prints VIEWER_URL and exits without building.
  const secondOut: string[] = []
  const secondResult = await runViewerCli({
    cacheRoot,
    port: 0,
    buildClient: async () => {
      buildCalls += 1
      return clientDir
    },
    writeOut: (text) => secondOut.push(text),
  })
  assert.deepEqual(secondResult, {
    status: "already-running",
    url: VIEWER_URL,
  })
  assert.equal(buildCalls, 1)
  assert.match(secondOut.join(""), new RegExp(VIEWER_URL))

  // Probe connection must not have created a stray run entry.
  const runsResponse = await fetch(
    `http://${VIEWER_HOST}:${boundPort}/api/runs`,
  )
  const runsPayload = viewerRunListResponseSchema.parse(
    await runsResponse.json(),
  )
  assert.deepEqual(runsPayload.runs, [])

  // Port clash fails clearly BEFORE touching viewer.sock.
  const clashCacheRoot = await shortTempRoot(t)
  await assert.rejects(
    () =>
      startViewerServer({
        cacheRoot: clashCacheRoot,
        port: boundPort,
        clientDir,
      }),
    new RegExp(`${VIEWER_HOST}:${boundPort} is already in use`),
  )
  await assert.rejects(
    () => stat(viewerSocketPath(clashCacheRoot)),
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  )

  controller.abort()
  assert.equal((await firstRun).status, "stopped")
})

test("ignores invalid NDJSON lines, out-of-order events before run-started and duplicate runIds", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const errors: string[] = []
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
    onError: (message) => errors.push(message),
  })
  t.after(() => server.close())

  const events = sampleRunEvents("run-valid")
  const socket = await connectSocket(server.socketPath)
  t.after(() => socket.destroy())

  // Malformed JSON, schema error and notice before run-started are dropped safely.
  socket.write("not-json\n")
  socket.write(`${JSON.stringify({ type: "unknown-event" })}\n`)
  socket.write(`${JSON.stringify(events[1])}\n`)
  // Valid run starts and completes cleanly afterwards.
  socket.write(`${JSON.stringify(events[0])}\n`)
  // Mismatched runId on same socket is dropped.
  socket.write(`${JSON.stringify({ ...events[1], runId: "other-run" })}\n`)
  socket.end(`${JSON.stringify(events[2])}\n`)

  await waitForCondition(async () => {
    const response = await fetch(`${server.url}/api/runs`)
    const payload = viewerRunListResponseSchema.parse(await response.json())
    return payload.runs.length === 1 && payload.runs[0].status === "finished"
  })

  // Duplicate runId on a second connection is rejected.
  const dupSocket = await connectSocket(server.socketPath)
  t.after(() => dupSocket.destroy())
  dupSocket.end(`${JSON.stringify(events[0])}\n`)
  await waitForCondition(async () => errors.length >= 5)

  const response = await fetch(`${server.url}/api/runs`)
  const payload = viewerRunListResponseSchema.parse(await response.json())
  assert.equal(payload.runs.length, 1)
  assert.equal(payload.runs[0].runId, "run-valid")
  assert.equal(payload.runs[0].status, "finished")
  assert.ok(errors.length >= 4)
})

test("builds the React + Tailwind client via Vite programmatic build() and serves it", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const outDir = await shortTempRoot(t)
  const builtDir = await buildClientAssets(undefined, outDir)
  assert.equal(builtDir, outDir)

  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir: builtDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => server.close())

  const indexResponse = await fetch(`${server.url}/`)
  assert.equal(indexResponse.status, 200)
  const html = await indexResponse.text()
  assert.match(html, /Audit-round Viewer/)

  const scriptMatch = /src="(\/assets\/[^"]+\.js)"/.exec(html)
  assert.ok(scriptMatch !== null, "built index.html must reference a JS bundle")
  const jsResponse = await fetch(`${server.url}${scriptMatch[1]}`)
  assert.equal(jsResponse.status, 200)
  assert.match(
    jsResponse.headers.get("content-type") ?? "",
    /^application\/javascript/,
  )

  const cssMatch = /href="(\/assets\/[^"]+\.css)"/.exec(html)
  assert.ok(cssMatch !== null, "built index.html must reference a CSS bundle")
  const cssResponse = await fetch(`${server.url}${cssMatch[1]}`)
  assert.equal(cssResponse.status, 200)
  assert.match(cssResponse.headers.get("content-type") ?? "", /^text\/css/)
})

async function sendSocketRun(
  socketPath: string,
  events: readonly ViewerEvent[],
  options: { readonly abruptClose?: boolean } = {},
): Promise<void> {
  const socket = await connectSocket(socketPath)
  const payload = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
  if (options.abruptClose) {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject)
      socket.write(payload, () => {
        socket.destroy()
        resolve()
      })
    })
    return
  }
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject)
    socket.once("close", () => resolve())
    socket.end(payload)
  })
}

async function readAllSseEvents(
  url: string,
  headers: Record<string, string> = {},
): Promise<readonly ParsedSseMessage[]> {
  const stream = await openSseStream(url, headers)
  const messages: ParsedSseMessage[] = []
  try {
    while (true) {
      const next = await stream.nextEvent()
      if (next === null) break
      messages.push(next)
    }
  } finally {
    stream.close()
  }
  return messages
}

async function readSseUntilReplayComplete(
  stream: Awaited<ReturnType<typeof openSseStream>>,
): Promise<readonly ParsedSseMessage[]> {
  const messages: ParsedSseMessage[] = []
  while (true) {
    const next = await stream.nextEvent()
    assert.ok(
      next !== null,
      `SSE stream ended before ${SSE_EVENT_REPLAY_COMPLETE}`,
    )
    if (next.event === SSE_EVENT_REPLAY_COMPLETE) {
      return messages
    }
    messages.push(next)
  }
}

function testClock(slotMs = 1_000, spanMs = 1_000, runMs = 1_000) {
  return { slotMs, spanLabel: "round", spanMs, runMs }
}

test("replays linked earlier runs oldest first with event filtering, earlier-run-end markers and Last-Event-ID reconnects", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => server.close())

  // Run 1: stopped with an unrelated round, a lane update before round-started,
  // a phase warning (with slotKey), a round warning outside any phase (slotKey null),
  // a run-level notice, a ruling request and its answer.
  const run1Events: readonly ViewerEvent[] = [
    {
      type: "run-started",
      runId: "run-1",
      timestamp: 10_000,
      command: "audit-round round sample-plan",
      commandKind: "round",
      target: "sample-plan",
      title: "Audit round of sample-plan",
      continues: [],
    },
    {
      type: "lane-updated",
      runId: "run-1",
      timestamp: 10_050,
      laneId: DEFAULT_LANE_ID,
      roundId: null,
      kind: "default",
      index: 1,
      label: "sample-plan",
      assistant: null,
      model: null,
      effort: null,
      worktreePath: null,
      status: "in-progress",
    },
    {
      type: "round-started",
      runId: "run-1",
      timestamp: 10_100,
      laneId: DEFAULT_LANE_ID,
      roundId: "round-other",
      name: "detail R0",
      title: "Unrelated round",
      label: "R0",
      target: "other-plan",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/run-1-other.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      type: "slot-started",
      runId: "run-1",
      timestamp: 10_150,
      laneId: DEFAULT_LANE_ID,
      roundId: "round-other",
      slotKey: "audit",
      clock: testClock(0, 0, 0),
      phase: "audit",
      auditor: null,
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/tmp/other-audit.md",
    },
    // Emitted BEFORE round-started for round-1: the store's round map lets it pass.
    {
      type: "lane-updated",
      runId: "run-1",
      timestamp: 10_200,
      laneId: "auditor-1",
      roundId: "round-1",
      kind: "auditor",
      index: 1,
      label: "Auditor 1",
      assistant: "codex",
      model: "gpt-5.4",
      effort: "xhigh",
      worktreePath: null,
      status: "in-progress",
    },
    {
      type: "round-started",
      runId: "run-1",
      timestamp: 10_250,
      laneId: null,
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1 on sample-plan",
      label: "R1",
      target: "sample-plan",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/run-1-round-1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      type: "slot-started",
      runId: "run-1",
      timestamp: 10_300,
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit",
      clock: testClock(0, 0, 0),
      phase: "audit",
      auditor: null,
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "xhigh", tag: "otx" },
      mode: "fresh",
      reportPath: "/tmp/sample-plan-audit.md",
    },
    {
      type: "text",
      runId: "run-1",
      timestamp: 10_400,
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit",
      clock: testClock(100, 100, 100),
      text: "Audit body from run 1",
    },
    {
      type: "notice",
      runId: "run-1",
      timestamp: 10_450,
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit",
      level: "warning",
      text: "Context compacted during audit",
    },
    {
      type: "notice",
      runId: "run-1",
      timestamp: 10_500,
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: null,
      level: "warning",
      text: "Warning outside phase on round-1",
    },
    {
      type: "notice",
      runId: "run-1",
      timestamp: 10_520,
      laneId: null,
      roundId: null,
      slotKey: null,
      level: "info",
      text: "Run-level note from run 1",
    },
    {
      type: "ruling-requested",
      runId: "run-1",
      timestamp: 10_600,
      laneId: null,
      roundId: "round-1",
      slotKey: "fix",
      ruling: {
        target: "sample-plan",
        title: "Round 1 on sample-plan",
        ruling: "/tmp/ruling.md",
        reports: ["/tmp/sample-plan-audit.md"],
        fixerSide: "auditor",
        questions: [{ finding: 1, needs: "winner" }],
        panel: ["abx"],
      },
      rulingText: "# Ruling\n\nPick a winner.",
    },
    {
      type: "ruling-answered",
      runId: "run-1",
      timestamp: 10_700,
      laneId: null,
      roundId: "round-1",
      target: "sample-plan",
      answered: true,
      summary: "Picked auditor.",
    },
    {
      type: "slot-finished",
      runId: "run-1",
      timestamp: 10_800,
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit",
      clock: testClock(500, 500, 500),
      status: "finished",
      reason: null,
      outcome: "1 finding: B1",
      tokens: [],
    },
    {
      type: "slot-outcome",
      runId: "run-1",
      timestamp: 10_850,
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit",
      outcome: "1 finding: B1",
    },
    {
      type: "run-finished",
      runId: "run-1",
      timestamp: 11_000,
      status: "interrupted",
      exitCode: 0,
      elapsedMs: 1_000,
    },
  ]

  // Run 2 restarts sample-plan and also stops interrupted.
  const run2Events: readonly ViewerEvent[] = [
    {
      type: "run-started",
      runId: "run-2",
      timestamp: 20_000,
      command: "audit-round round sample-plan",
      commandKind: "round",
      target: "sample-plan",
      title: "Audit round of sample-plan",
      continues: ["sample-plan"],
    },
    {
      type: "round-started",
      runId: "run-2",
      timestamp: 20_100,
      laneId: null,
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1 on sample-plan",
      label: "R1",
      target: "sample-plan",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/run-2-round-1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      type: "slot-kept",
      runId: "run-2",
      timestamp: 20_110,
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "audit",
      phase: "audit",
      auditor: 1,
      phaseGroupKey: "audit",
      assistant: "codex",
      selection: { model: "gpt-5.4", effort: "xhigh", tag: "otx" },
      reportPath: "/tmp/sample-plan-audit.md",
      outcome: "1 finding: B1",
    },
    {
      type: "slot-started",
      runId: "run-2",
      timestamp: 20_200,
      laneId: "auditor-1",
      roundId: "round-1",
      slotKey: "vet abx",
      clock: testClock(0, 0, 0),
      phase: "vet",
      auditor: 1,
      assistant: "claude",
      selection: { model: "claude-opus-4-7", effort: "xhigh", tag: "abx" },
      mode: "fresh",
      reportPath: "/tmp/sample-plan-vet.md",
    },
    {
      type: "run-finished",
      runId: "run-2",
      timestamp: 21_000,
      status: "interrupted",
      exitCode: 0,
      elapsedMs: 1_000,
    },
  ]

  // Run 3 restarts sample-plan again, chaining run-1 -> run-2 -> run-3.
  const run3Events: readonly ViewerEvent[] = [
    {
      type: "run-started",
      runId: "run-3",
      timestamp: 30_000,
      command: "audit-round round sample-plan",
      commandKind: "round",
      target: "sample-plan",
      title: "Audit round of sample-plan",
      continues: ["sample-plan"],
    },
    {
      type: "round-started",
      runId: "run-3",
      timestamp: 30_100,
      laneId: null,
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1 on sample-plan",
      label: "R1",
      target: "sample-plan",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/run-3-round-1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      type: "run-finished",
      runId: "run-3",
      timestamp: 31_000,
      status: "finished",
      exitCode: 0,
      elapsedMs: 1_000,
    },
  ]

  await sendSocketRun(server.socketPath, run1Events)
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-1" && run.status === "interrupted",
    )
  })

  await sendSocketRun(server.socketPath, run2Events)
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-2" && run.status === "interrupted",
    )
  })

  await sendSocketRun(server.socketPath, run3Events)
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-3" && run.status === "finished",
    )
  })

  // Replay the same round through original run-1 (History): carries the phase warning,
  // the warning outside the phase, the ruling request and its answer, and nothing from later runs.
  const run1Stream = await readAllSseEvents(
    `${server.url}${viewerRunEventsApiPath("run-1")}`,
  )
  assert.equal(
    run1Stream.some((msg) => msg.event === SSE_EVENT_EARLIER_RUN_END),
    false,
  )
  const run1ViewerEvents = run1Stream
    .filter((msg) => msg.event === SSE_EVENT_VIEWER_EVENT)
    .map((msg) => viewerEventSchema.parse(JSON.parse(msg.data)))
  assert.equal(
    run1ViewerEvents.every((event) => event.runId === "run-1"),
    true,
  )
  assert.equal(
    run1ViewerEvents.some(
      (event) =>
        event.type === "notice" &&
        event.slotKey === "audit" &&
        event.text === "Context compacted during audit",
    ),
    true,
  )
  assert.equal(
    run1ViewerEvents.some(
      (event) =>
        event.type === "notice" &&
        event.slotKey === null &&
        event.text === "Warning outside phase on round-1",
    ),
    true,
  )
  assert.equal(
    run1ViewerEvents.some((event) => event.type === "ruling-requested"),
    true,
  )
  assert.equal(
    run1ViewerEvents.some((event) => event.type === "ruling-answered"),
    true,
  )

  // Replay through restarted run-2 (middle run): shows run-1's matching round first
  // (including pre-round-started lane-updated and phase warning), skips unrelated rounds,
  // roundless events, non-slot warnings, ruling requests and answers, closes with
  // earlier-run-end, then sends run-2's own events with SSE IDs and nothing from run-3.
  const run2Stream = await readAllSseEvents(
    `${server.url}${viewerRunEventsApiPath("run-2")}`,
  )
  const earlierEndIndex = run2Stream.findIndex(
    (msg) => msg.event === SSE_EVENT_EARLIER_RUN_END,
  )
  assert.ok(earlierEndIndex > 0)
  assert.equal(run2Stream[earlierEndIndex].id, null)
  assert.deepEqual(
    viewerEarlierRunEndSchema.parse(
      JSON.parse(run2Stream[earlierEndIndex].data),
    ),
    { runId: "run-1", status: "interrupted" },
  )

  const run2EarlierMsgs = run2Stream.slice(0, earlierEndIndex)
  assert.equal(
    run2EarlierMsgs.every(
      (msg) => msg.event === SSE_EVENT_VIEWER_EVENT && msg.id === null,
    ),
    true,
  )
  const run2EarlierEvents = run2EarlierMsgs.map((msg) =>
    viewerEventSchema.parse(JSON.parse(msg.data)),
  )
  assert.deepEqual(
    run2EarlierEvents.map((event) => `${event.runId}:${event.type}`),
    [
      "run-1:lane-updated",
      "run-1:round-started",
      "run-1:slot-started",
      "run-1:text",
      "run-1:notice",
      "run-1:slot-finished",
      "run-1:slot-outcome",
    ],
  )
  assert.equal(
    run2EarlierEvents.some(
      (event) =>
        event.type === "notice" &&
        event.slotKey === "audit" &&
        event.text === "Context compacted during audit",
    ),
    true,
  )
  assert.equal(
    run2EarlierEvents.some(
      (event) => event.type === "notice" && event.slotKey === null,
    ),
    false,
  )
  assert.equal(
    run2EarlierEvents.some(
      (event) =>
        event.type === "ruling-requested" || event.type === "ruling-answered",
    ),
    false,
  )

  const run2OwnMsgs = run2Stream
    .slice(earlierEndIndex + 1)
    .filter((msg) => msg.event === SSE_EVENT_VIEWER_EVENT)
  assert.deepEqual(
    run2OwnMsgs.map((msg) => msg.id),
    ["0", "1", "2", "3", "4"],
  )
  assert.equal(
    run2OwnMsgs.every(
      (msg) => viewerEventSchema.parse(JSON.parse(msg.data)).runId === "run-2",
    ),
    true,
  )

  // Opening run-3 replays run-1 and run-2 oldest first, each closed by earlier-run-end.
  const run3Stream = await readAllSseEvents(
    `${server.url}${viewerRunEventsApiPath("run-3")}`,
  )
  const run3EarlierEnds = run3Stream
    .filter((msg) => msg.event === SSE_EVENT_EARLIER_RUN_END)
    .map((msg) => viewerEarlierRunEndSchema.parse(JSON.parse(msg.data)))
  assert.deepEqual(run3EarlierEnds, [
    { runId: "run-1", status: "interrupted" },
    { runId: "run-2", status: "interrupted" },
  ])

  // Reconnecting with Last-Event-ID skips earlier runs and resumes in run-2's own log.
  const run2Reconnect = await readAllSseEvents(
    `${server.url}${viewerRunEventsApiPath("run-2")}`,
    { "Last-Event-ID": "1" },
  )
  assert.equal(
    run2Reconnect.some((msg) => msg.event === SSE_EVENT_EARLIER_RUN_END),
    false,
  )
  const reconnectEvents = run2Reconnect.filter(
    (msg) => msg.event === SSE_EVENT_VIEWER_EVENT,
  )
  assert.deepEqual(
    reconnectEvents.map((msg) => msg.id),
    ["2", "3", "4"],
  )
  assert.equal(
    reconnectEvents.every(
      (msg) => viewerEventSchema.parse(JSON.parse(msg.data)).runId === "run-2",
    ),
    true,
  )
})

test("starts no link after a finished run and never links to a live run", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => server.close())

  // Run 1 stops interrupted, Run 2 finishes cleanly on the same target.
  await sendSocketRun(server.socketPath, [
    {
      type: "run-started",
      runId: "run-1",
      timestamp: 10_000,
      command: "audit-round round plan-done",
      commandKind: "round",
      target: "plan-done",
      title: "Audit round of plan-done",
      continues: [],
    },
    {
      type: "round-started",
      runId: "run-1",
      timestamp: 10_100,
      laneId: DEFAULT_LANE_ID,
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1",
      label: "R1",
      target: "plan-done",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/plan-done-1.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      type: "run-finished",
      runId: "run-1",
      timestamp: 10_500,
      status: "interrupted",
      exitCode: 0,
      elapsedMs: 500,
    },
  ])
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-1" && run.status === "interrupted",
    )
  })

  await sendSocketRun(server.socketPath, [
    {
      type: "run-started",
      runId: "run-2",
      timestamp: 20_000,
      command: "audit-round round plan-done",
      commandKind: "round",
      target: "plan-done",
      title: "Audit round of plan-done",
      continues: ["plan-done"],
    },
    {
      type: "round-started",
      runId: "run-2",
      timestamp: 20_100,
      laneId: DEFAULT_LANE_ID,
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1",
      label: "R1",
      target: "plan-done",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/plan-done-2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      type: "run-finished",
      runId: "run-2",
      timestamp: 20_500,
      status: "finished",
      exitCode: 0,
      elapsedMs: 500,
    },
  ])
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-2" && run.status === "finished",
    )
  })

  // Run 3 follows finished Run 2: starts no link.
  await sendSocketRun(server.socketPath, [
    {
      type: "run-started",
      runId: "run-3",
      timestamp: 30_000,
      command: "audit-round round plan-done",
      commandKind: "round",
      target: "plan-done",
      title: "Audit round of plan-done",
      continues: ["plan-done"],
    },
    {
      type: "run-finished",
      runId: "run-3",
      timestamp: 30_200,
      status: "finished",
      exitCode: 0,
      elapsedMs: 200,
    },
  ])
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-3" && run.status === "finished",
    )
  })

  const run3Stream = await readAllSseEvents(
    `${server.url}${viewerRunEventsApiPath("run-3")}`,
  )
  assert.equal(
    run3Stream.some((msg) => msg.event === SSE_EVENT_EARLIER_RUN_END),
    false,
  )
  const run3Events = run3Stream.filter(
    (msg) => msg.event === SSE_EVENT_VIEWER_EVENT,
  )
  assert.deepEqual(
    run3Events.map((msg) => msg.id),
    ["0", "1"],
  )
  assert.equal(
    run3Events.every(
      (msg) => viewerEventSchema.parse(JSON.parse(msg.data)).runId === "run-3",
    ),
    true,
  )

  // Keep a live run open on plan-live: a concurrent run naming plan-live never links to it.
  const liveSocket = await connectSocket(server.socketPath)
  t.after(() => liveSocket.destroy())
  liveSocket.write(
    `${JSON.stringify({
      type: "run-started",
      runId: "run-live",
      timestamp: 40_000,
      command: "audit-round round plan-live",
      commandKind: "round",
      target: "plan-live",
      title: "Live run",
      continues: [],
    } satisfies ViewerEvent)}\n${JSON.stringify({
      type: "round-started",
      runId: "run-live",
      timestamp: 40_100,
      laneId: DEFAULT_LANE_ID,
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1",
      label: "R1",
      target: "plan-live",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/plan-live.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    } satisfies ViewerEvent)}\n`,
  )
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-live" && run.status === "running",
    )
  })

  await sendSocketRun(server.socketPath, [
    {
      type: "run-started",
      runId: "run-concurrent",
      timestamp: 41_000,
      command: "audit-round round plan-live",
      commandKind: "round",
      target: "plan-live",
      title: "Concurrent run",
      continues: ["plan-live"],
    },
    {
      type: "run-finished",
      runId: "run-concurrent",
      timestamp: 41_200,
      status: "finished",
      exitCode: 0,
      elapsedMs: 200,
    },
  ])
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-concurrent" && run.status === "finished",
    )
  })

  const concurrentStream = await readAllSseEvents(
    `${server.url}${viewerRunEventsApiPath("run-concurrent")}`,
  )
  assert.equal(
    concurrentStream.some((msg) => msg.event === SSE_EVENT_EARLIER_RUN_END),
    false,
  )
  assert.equal(
    concurrentStream
      .filter((msg) => msg.event === SSE_EVENT_VIEWER_EVENT)
      .every(
        (msg) =>
          viewerEventSchema.parse(JSON.parse(msg.data)).runId ===
          "run-concurrent",
      ),
    true,
  )
})

test("skips pruned and missing earlier logs cleanly and rebuilds links across server restarts", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    maxFinishedRuns: 2,
    heartbeatIntervalMs: 0,
    now: () => 10_500,
  })
  let serverClosed = false
  t.after(async () => {
    if (!serverClosed) await server.close()
  })

  // Run 1 disconnects abruptly (no run-finished).
  await sendSocketRun(
    server.socketPath,
    [
      {
        type: "run-started",
        runId: "run-1",
        timestamp: 10_000,
        command: "audit-round round plan-prune",
        commandKind: "round",
        target: "plan-prune",
        title: "Audit round of plan-prune",
        continues: [],
      },
      {
        type: "round-started",
        runId: "run-1",
        timestamp: 10_100,
        laneId: DEFAULT_LANE_ID,
        roundId: "round-1",
        name: "detail R1",
        title: "Round 1",
        label: "R1",
        target: "plan-prune",
        spanLabel: "round",
        openingNote: null,
        logPath: "/tmp/prune-1.log",
        markdownPath: null,
        phases: [],
        stopAfter: false,
      },
    ],
    { abruptClose: true },
  )
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-1" && run.status === "disconnected",
    )
  })

  // Run 2 continues plan-prune and ends interrupted (linked to [run-1]).
  await sendSocketRun(server.socketPath, [
    {
      type: "run-started",
      runId: "run-2",
      timestamp: 20_000,
      command: "audit-round round plan-prune",
      commandKind: "round",
      target: "plan-prune",
      title: "Audit round of plan-prune",
      continues: ["plan-prune"],
    },
    {
      type: "round-started",
      runId: "run-2",
      timestamp: 20_100,
      laneId: DEFAULT_LANE_ID,
      roundId: "round-1",
      name: "detail R1",
      title: "Round 1",
      label: "R1",
      target: "plan-prune",
      spanLabel: "round",
      openingNote: null,
      logPath: "/tmp/prune-2.log",
      markdownPath: null,
      phases: [],
      stopAfter: false,
    },
    {
      type: "run-finished",
      runId: "run-2",
      timestamp: 20_500,
      status: "interrupted",
      exitCode: 0,
      elapsedMs: 500,
    },
  ])
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-2" && run.status === "interrupted",
    )
  })

  // Run 3 finishes on another target, pushing run-1 past maxFinishedRuns = 2 so run-1 is pruned.
  await sendSocketRun(server.socketPath, [
    {
      type: "run-started",
      runId: "run-3",
      timestamp: 25_000,
      command: "audit-round round other-plan",
      commandKind: "round",
      target: "other-plan",
      title: "Other plan",
      continues: [],
    },
    {
      type: "run-finished",
      runId: "run-3",
      timestamp: 25_500,
      status: "finished",
      exitCode: 0,
      elapsedMs: 500,
    },
  ])
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return (
      body.runs.length === 2 && !body.runs.some((run) => run.runId === "run-1")
    )
  })
  await server.store.flushAll()

  // Run 4 continues plan-prune: linked to [run-1, run-2], where run-1 is pruned.
  const run4Socket = await connectSocket(server.socketPath)
  t.after(() => run4Socket.destroy())
  run4Socket.write(
    `${JSON.stringify({
      type: "run-started",
      runId: "run-4",
      timestamp: 30_000,
      command: "audit-round round plan-prune",
      commandKind: "round",
      target: "plan-prune",
      title: "Audit round of plan-prune",
      continues: ["plan-prune"],
    } satisfies ViewerEvent)}\n`,
  )
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-4" && run.status === "running",
    )
  })

  // Open run-4 live stream: pruned run-1 is skipped cleanly, run-2 replays with its marker,
  // then run-4's own event and replay-complete arrive.
  const run4Sse = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-4")}`,
  )
  t.after(() => run4Sse.close())

  const firstMsg = await run4Sse.nextEvent()
  assert.equal(firstMsg?.event, SSE_EVENT_VIEWER_EVENT)
  assert.equal(firstMsg?.id, null)
  const firstEvent = viewerEventSchema.parse(JSON.parse(firstMsg.data))
  assert.equal(firstEvent.runId, "run-2")
  assert.equal(firstEvent.type, "round-started")

  const secondMsg = await run4Sse.nextEvent()
  assert.equal(secondMsg?.event, SSE_EVENT_EARLIER_RUN_END)
  assert.deepEqual(
    viewerEarlierRunEndSchema.parse(JSON.parse(secondMsg.data)),
    { runId: "run-2", status: "interrupted" },
  )

  const thirdMsg = await run4Sse.nextEvent()
  assert.equal(thirdMsg?.event, SSE_EVENT_VIEWER_EVENT)
  assert.equal(thirdMsg?.id, "0")
  assert.equal(
    viewerEventSchema.parse(JSON.parse(thirdMsg.data)).runId,
    "run-4",
  )

  const replayDone = await run4Sse.nextEvent()
  assert.equal(replayDone?.event, SSE_EVENT_REPLAY_COMPLETE)
  run4Sse.close()

  // End run-4 cleanly before closing the first server.
  run4Socket.end(
    `${JSON.stringify({
      type: "run-finished",
      runId: "run-4",
      timestamp: 30_500,
      status: "interrupted",
      exitCode: 0,
      elapsedMs: 500,
    } satisfies ViewerEvent)}\n`,
  )
  await waitForCondition(async () => {
    const res = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "run-4" && run.status === "interrupted",
    )
  })
  // Wait for run-4 to finish writing; note run-2 is older than run-3 (25_500) so run-2 would be
  // pruned under maxFinishedRuns=2 once run-4 finishes. Check ENOENT on a restarted server using
  // two fresh linked runs with higher retention.
  await server.close()
  serverClosed = true

  const restartCacheRoot = await shortTempRoot(t)
  const server2 = await startViewerServer({
    cacheRoot: restartCacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
    now: () => 10_500,
  })
  let server2Closed = false
  t.after(async () => {
    if (!server2Closed) await server2.close()
  })

  await sendSocketRun(
    server2.socketPath,
    [
      {
        type: "run-started",
        runId: "disc-1",
        timestamp: 10_000,
        command: "audit-round round plan-reload",
        commandKind: "round",
        target: "plan-reload",
        title: "Reload run 1",
        continues: [],
      },
      {
        type: "round-started",
        runId: "disc-1",
        timestamp: 10_100,
        laneId: DEFAULT_LANE_ID,
        roundId: "round-1",
        name: "detail R1",
        title: "Round 1",
        label: "R1",
        target: "plan-reload",
        spanLabel: "round",
        openingNote: null,
        logPath: "/tmp/reload-1.log",
        markdownPath: null,
        phases: [],
        stopAfter: false,
      },
    ],
    { abruptClose: true },
  )
  await waitForCondition(async () => {
    const res = await fetch(`${server2.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "disc-1" && run.status === "disconnected",
    )
  })

  await sendSocketRun(server2.socketPath, [
    {
      type: "run-started",
      runId: "cont-2",
      timestamp: 20_000,
      command: "audit-round round plan-reload",
      commandKind: "round",
      target: "plan-reload",
      title: "Reload run 2",
      continues: ["plan-reload"],
    },
    {
      type: "run-finished",
      runId: "cont-2",
      timestamp: 20_500,
      status: "interrupted",
      exitCode: 0,
      elapsedMs: 500,
    },
  ])
  await waitForCondition(async () => {
    const res = await fetch(`${server2.url}${viewerRunsApiPath()}`)
    const body = viewerRunListResponseSchema.parse(await res.json())
    return body.runs.some(
      (run) => run.runId === "cont-2" && run.status === "interrupted",
    )
  })
  await server2.close()
  server2Closed = true

  // Restart the viewer server from disk: links rebuild in start order and replay disc-1.
  const reloadedServer = await startViewerServer({
    cacheRoot: restartCacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => reloadedServer.close())

  const reloadedStream = await readAllSseEvents(
    `${reloadedServer.url}${viewerRunEventsApiPath("cont-2")}`,
  )
  const reloadedEarlierEnd = reloadedStream.find(
    (msg) => msg.event === SSE_EVENT_EARLIER_RUN_END,
  )
  assert.ok(reloadedEarlierEnd !== undefined)
  assert.deepEqual(
    viewerEarlierRunEndSchema.parse(JSON.parse(reloadedEarlierEnd.data)),
    { runId: "disc-1", status: "disconnected" },
  )

  // If the earlier log disappears on disk (ENOENT), the route skips it cleanly.
  await rm(runLogPath(restartCacheRoot, "disc-1"), { force: true })
  const missingStream = await readAllSseEvents(
    `${reloadedServer.url}${viewerRunEventsApiPath("cont-2")}`,
  )
  assert.equal(
    missingStream.some((msg) => msg.event === SSE_EVENT_EARLIER_RUN_END),
    false,
  )
  const missingEvents = missingStream.filter(
    (msg) => msg.event === SSE_EVENT_VIEWER_EVENT,
  )
  assert.deepEqual(
    missingEvents.map((msg) => msg.id),
    ["0", "1"],
  )
  assert.equal(
    missingEvents.every(
      (msg) => viewerEventSchema.parse(JSON.parse(msg.data)).runId === "cont-2",
    ),
    true,
  )
})

test("forwards POST stop-after-round over a real socket to only the targeted run, streams confirmation and skips stop-requested on earlier-run replay", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => server.close())

  const socketA = await connectSocket(server.socketPath)
  const socketB = await connectSocket(server.socketPath)
  t.after(() => {
    socketA.destroy()
    socketB.destroy()
  })

  const receivedA: string[] = []
  const receivedB: string[] = []
  let bufferA = ""
  let bufferB = ""
  socketA.on("data", (chunk: Buffer) => {
    bufferA += chunk.toString("utf8")
    let newline = bufferA.indexOf("\n")
    while (newline !== -1) {
      receivedA.push(bufferA.slice(0, newline))
      bufferA = bufferA.slice(newline + 1)
      newline = bufferA.indexOf("\n")
    }
  })
  socketB.on("data", (chunk: Buffer) => {
    bufferB += chunk.toString("utf8")
    let newline = bufferB.indexOf("\n")
    while (newline !== -1) {
      receivedB.push(bufferB.slice(0, newline))
      bufferB = bufferB.slice(newline + 1)
      newline = bufferB.indexOf("\n")
    }
  })

  const startEvents = (
    runId: string,
    target: string,
  ): readonly ViewerEvent[] => [
    {
      type: "run-started",
      runId,
      timestamp: 10_000,
      command: `audit-round round ${target}`,
      commandKind: "round",
      target,
      title: `Audit round of ${target}`,
      continues: [],
    },
    {
      type: "round-started",
      runId,
      timestamp: 10_100,
      laneId: DEFAULT_LANE_ID,
      roundId: "round-2",
      name: "detail R2",
      title: `Round 2 of ${target}`,
      label: "R2",
      target,
      spanLabel: "round",
      openingNote: null,
      logPath: `/tmp/${runId}-r2.log`,
      markdownPath: null,
      phases: [],
      stopAfter: true,
    },
  ]

  for (const event of startEvents("run-a", "plan-a")) {
    socketA.write(`${JSON.stringify(event)}\n`)
  }
  for (const event of startEvents("run-b", "plan-b")) {
    socketB.write(`${JSON.stringify(event)}\n`)
  }

  await waitForCondition(async () => {
    const response = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const payload = viewerRunListResponseSchema.parse(await response.json())
    return payload.runs.length === 2
  })

  // Open SSE streams for both live runs and drain up to replay-complete.
  const sseA = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-a")}`,
  )
  const sseB = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-b")}`,
  )
  t.after(() => {
    sseA.close()
    sseB.close()
  })
  await readSseUntilReplayComplete(sseA)
  await readSseUntilReplayComplete(sseB)

  // Duplicate runId connection must not disturb run-a's bound live socket.
  const dupSocket = await connectSocket(server.socketPath)
  t.after(() => dupSocket.destroy())
  dupSocket.end(`${JSON.stringify(startEvents("run-a", "plan-a")[0])}\n`)

  const postResponse = await fetch(
    `${server.url}${viewerRunStopAfterRoundApiPath("run-a")}`,
    { method: "POST" },
  )
  assert.equal(postResponse.status, 202)
  assert.equal(postResponse.headers.get("access-control-allow-origin"), null)
  assert.deepEqual(
    viewerStopAfterRoundResponseSchema.parse(await postResponse.json()),
    { ok: true },
  )

  await waitForCondition(async () => receivedA.length === 1)
  assert.deepEqual(viewerRequestSchema.parse(JSON.parse(receivedA[0])), {
    type: "stop-after-round",
  })

  // Confirm from run-a over the same socket; run-b receives nothing.
  const stopConfirmed: ViewerEvent = {
    type: "stop-requested",
    runId: "run-a",
    timestamp: 10_500,
  }
  const stopNotice: ViewerEvent = {
    type: "notice",
    runId: "run-a",
    timestamp: 10_510,
    laneId: DEFAULT_LANE_ID,
    roundId: "round-2",
    slotKey: null,
    level: "info",
    text: "Stop requested: this run will end after the current round.",
  }
  socketA.write(`${JSON.stringify(stopConfirmed)}\n`)
  socketA.write(`${JSON.stringify(stopNotice)}\n`)

  const liveStop = await sseA.nextEvent()
  assert.equal(liveStop?.event, SSE_EVENT_VIEWER_EVENT)
  assert.deepEqual(
    viewerEventSchema.parse(JSON.parse(liveStop.data)),
    stopConfirmed,
  )
  const liveNotice = await sseA.nextEvent()
  assert.equal(liveNotice?.event, SSE_EVENT_VIEWER_EVENT)
  assert.deepEqual(
    viewerEventSchema.parse(JSON.parse(liveNotice.data)),
    stopNotice,
  )

  // Verify run-b is untouched by checking a follow-up event on run-b arrives with no stop request on socketB.
  const bMarker: ViewerEvent = {
    type: "notice",
    runId: "run-b",
    timestamp: 10_600,
    laneId: DEFAULT_LANE_ID,
    roundId: "round-2",
    slotKey: null,
    level: "info",
    text: "Run B continues unaffected.",
  }
  socketB.write(`${JSON.stringify(bMarker)}\n`)
  const bEvent = await sseB.nextEvent()
  assert.equal(bEvent?.event, SSE_EVENT_VIEWER_EVENT)
  assert.deepEqual(viewerEventSchema.parse(JSON.parse(bEvent.data)), bMarker)
  assert.deepEqual(receivedB, [])
  assert.equal(bufferB, "")

  // Reloading live run-a replays stop-requested and its notice before replay-complete.
  const reloadA = await openSseStream(
    `${server.url}${viewerRunEventsApiPath("run-a")}`,
  )
  t.after(() => reloadA.close())
  const replayedTypes = (await readSseUntilReplayComplete(reloadA))
    .filter((msg) => msg.event === SSE_EVENT_VIEWER_EVENT)
    .map((msg) => viewerEventSchema.parse(JSON.parse(msg.data)).type)
  assert.deepEqual(replayedTypes, [
    "run-started",
    "round-started",
    "stop-requested",
    "notice",
  ])

  // End run-a as interrupted (exitCode 0); a subsequent rerun skips stop-requested in earlier-run replay.
  socketA.end(
    `${JSON.stringify({
      type: "run-finished",
      runId: "run-a",
      timestamp: 11_000,
      status: "interrupted",
      exitCode: 0,
      elapsedMs: 1_000,
    } satisfies ViewerEvent)}\n`,
  )
  await waitForCondition(async () => {
    const response = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const payload = viewerRunListResponseSchema.parse(await response.json())
    return payload.runs.some(
      (run) => run.runId === "run-a" && run.status === "interrupted",
    )
  })

  await sendSocketRun(server.socketPath, [
    {
      type: "run-started",
      runId: "run-a-rerun",
      timestamp: 12_000,
      command: "audit-round round plan-a",
      commandKind: "round",
      target: "plan-a",
      title: "Audit round of plan-a",
      continues: ["plan-a"],
    },
    {
      type: "run-finished",
      runId: "run-a-rerun",
      timestamp: 12_500,
      status: "finished",
      exitCode: 0,
      elapsedMs: 500,
    },
  ])
  const rerunEvents = await readAllSseEvents(
    `${server.url}${viewerRunEventsApiPath("run-a-rerun")}`,
  )
  const earlierEvents = rerunEvents
    .filter((msg) => msg.event === SSE_EVENT_VIEWER_EVENT && msg.id === null)
    .map((msg) => viewerEventSchema.parse(JSON.parse(msg.data)))
  assert.deepEqual(
    earlierEvents.map((event) => event.type),
    ["round-started"],
  )
})

test("rejects stop-after-round for runs without a live connection and enforces route methods", {
  skip: socketRequirement,
}, async (t) => {
  const cacheRoot = await shortTempRoot(t)
  const clientDir = await createStubClientDir(t)
  const server = await startViewerServer({
    cacheRoot,
    port: 0,
    clientDir,
    heartbeatIntervalMs: 0,
  })
  t.after(() => server.close())

  // Unknown run returns 409.
  const unknownRes = await fetch(
    `${server.url}${viewerRunStopAfterRoundApiPath("unknown-run")}`,
    { method: "POST" },
  )
  assert.equal(unknownRes.status, 409)
  assert.deepEqual(viewerApiErrorSchema.parse(await unknownRes.json()), {
    error: "Run is not connected.",
  })

  // Malformed percent-encoding returns 400.
  const invalidIdRes = await fetch(
    `${server.url}/api/runs/%E0%A4%A/stop-after-round`,
    { method: "POST" },
  )
  assert.equal(invalidIdRes.status, 400)
  assert.deepEqual(viewerApiErrorSchema.parse(await invalidIdRes.json()), {
    error: "Invalid run identifier",
  })

  // Non-POST methods on stop-after-round return 405 with Allow: POST.
  for (const method of ["GET", "PUT", "DELETE"]) {
    const methodRes = await fetch(
      `${server.url}${viewerRunStopAfterRoundApiPath("any-run")}`,
      { method },
    )
    assert.equal(methodRes.status, 405)
    assert.equal(methodRes.headers.get("allow"), "POST")
  }

  // Finished run returns 409.
  await sendSocketRun(server.socketPath, sampleRunEvents("finished-run"))
  await waitForCondition(async () => {
    const response = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const payload = viewerRunListResponseSchema.parse(await response.json())
    return payload.runs.some(
      (run) => run.runId === "finished-run" && run.status === "finished",
    )
  })
  const finishedRes = await fetch(
    `${server.url}${viewerRunStopAfterRoundApiPath("finished-run")}`,
    { method: "POST" },
  )
  assert.equal(finishedRes.status, 409)
  assert.deepEqual(viewerApiErrorSchema.parse(await finishedRes.json()), {
    error: "Run is not connected.",
  })

  // Disconnected run returns 409 after abrupt socket close.
  const liveSocket = await connectSocket(server.socketPath)
  liveSocket.write(`${JSON.stringify(sampleRunEvents("gone-run")[0])}\n`)
  await waitForCondition(async () => {
    const response = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const payload = viewerRunListResponseSchema.parse(await response.json())
    return payload.runs.some(
      (run) => run.runId === "gone-run" && run.status === "running",
    )
  })
  liveSocket.destroy()
  await waitForCondition(async () => {
    const response = await fetch(`${server.url}${viewerRunsApiPath()}`)
    const payload = viewerRunListResponseSchema.parse(await response.json())
    return payload.runs.some(
      (run) => run.runId === "gone-run" && run.status === "disconnected",
    )
  })
  const disconnectedRes = await fetch(
    `${server.url}${viewerRunStopAfterRoundApiPath("gone-run")}`,
    { method: "POST" },
  )
  assert.equal(disconnectedRes.status, 409)
  assert.deepEqual(viewerApiErrorSchema.parse(await disconnectedRes.json()), {
    error: "Run is not connected.",
  })
})
