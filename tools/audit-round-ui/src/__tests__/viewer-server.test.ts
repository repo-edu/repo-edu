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
} from "@repo-edu/audit-round/viewer-protocol"
import {
  SSE_EVENT_REPLAY_COMPLETE,
  SSE_EVENT_RUN_END,
  SSE_EVENT_RUNS,
  SSE_EVENT_VIEWER_EVENT,
  viewerReplayCompleteSchema,
  viewerRunEndSchema,
  viewerRunEventsApiPath,
  viewerRunListResponseSchema,
  viewerRunsApiPath,
} from "../api-protocol.js"
import { buildClientAssets } from "../server/build-client.js"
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

  // Windows platform guard.
  await assert.rejects(
    () =>
      runViewerCli({
        cacheRoot: clashCacheRoot,
        platform: "win32",
      }),
    /does not run on Windows/,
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
