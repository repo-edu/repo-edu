import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir } from "node:fs/promises"
import { createServer, type Server, type Socket } from "node:net"
import { dirname } from "node:path"
import { type TestContext, test } from "node:test"
import { fileAuditRerunCommand } from "../file-audit-output.js"
import { seedTryRerunCommand } from "../seed-try-output.js"
import { connectViewerClient } from "../viewer-client.js"
import { viewerSocketPath } from "../viewer-host.js"
import {
  VIEWER_URL,
  type ViewerEvent,
  type ViewerRequest,
  viewerEventSchema,
  viewerRunUrl,
} from "../viewer-protocol.js"
import { runCommand, singleAuditorSettings } from "./configured-runner.js"
import { shortCacheRoot, socketRequirement } from "./helpers.js"
import { auditFixture, fixtureFinding, roundFixture } from "./round-fixture.js"

type RecordedSocketServer = {
  readonly socketPath: string
  readonly events: ViewerEvent[]
  readonly connections: () => number
  readonly waitUntilClosed: () => Promise<void>
  readonly close: () => Promise<void>
}

async function startNdjsonServer(
  t: TestContext,
  cacheRoot: string,
  options: {
    readonly onConnection?: (socket: Socket) => void
    readonly destroyAfterFirstLine?: boolean
    readonly sendBackOnConnect?: string
  } = {},
): Promise<RecordedSocketServer> {
  const socketPath = viewerSocketPath(cacheRoot)
  await mkdir(dirname(socketPath), { recursive: true })
  const events: ViewerEvent[] = []
  let connectionCount = 0
  const openSockets = new Set<Socket>()
  const closedPromises: Promise<void>[] = []

  const server: Server = createServer((socket) => {
    connectionCount += 1
    openSockets.add(socket)
    if (options.sendBackOnConnect !== undefined) {
      socket.write(options.sendBackOnConnect)
    }
    let buffer = ""
    const closed = new Promise<void>((resolve) => {
      socket.once("close", () => {
        openSockets.delete(socket)
        resolve()
      })
    })
    closedPromises.push(closed)
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8")
      let newline = buffer.indexOf("\n")
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.length > 0) {
          events.push(viewerEventSchema.parse(JSON.parse(line)))
          if (options.destroyAfterFirstLine === true) {
            socket.destroy()
            return
          }
        }
        newline = buffer.indexOf("\n")
      }
    })
    socket.on("error", () => {})
    options.onConnection?.(socket)
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(socketPath, () => {
      server.off("error", reject)
      resolve()
    })
  })

  const close = async () => {
    for (const socket of openSockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  t.after(close)

  return {
    socketPath,
    events,
    connections: () => connectionCount,
    waitUntilClosed: async () => {
      await Promise.all(closedPromises)
    },
    close,
  }
}

function sampleRunStarted(runId = "run-1"): ViewerEvent {
  return {
    type: "run-started",
    runId,
    timestamp: 1_000,
    command: "audit-round round example",
    commandKind: "round",
    target: "example",
    title: "Audit round of example",
    continues: [],
  }
}

function sampleRunFinished(runId = "run-1"): ViewerEvent {
  return {
    type: "run-finished",
    runId,
    timestamp: 2_000,
    status: "finished",
    exitCode: 0,
    elapsedMs: 1_000,
  }
}

test("viewerRunUrl builds per-run URL from VIEWER_URL and rerun helpers preserve --plain", () => {
  assert.equal(viewerRunUrl("run-123"), `${VIEWER_URL}/runs/run-123`)
  assert.equal(viewerRunUrl("a/b c"), `${VIEWER_URL}/runs/a%2Fb%20c`)
  assert.equal(
    fileAuditRerunCommand("packages/domain/src/a.ts", false, true),
    "pnpm audit-round file-audit run packages/domain/src/a.ts --plain",
  )
  assert.equal(
    fileAuditRerunCommand("packages/domain/src/a.ts", true, true),
    "pnpm audit-round file-audit run packages/domain/src/a.ts -v --plain",
  )
  assert.equal(
    fileAuditRerunCommand("packages/domain/src/a.ts", false, false),
    "pnpm audit-round file-audit run packages/domain/src/a.ts",
  )
  assert.equal(
    seedTryRerunCommand("create-result", false, true),
    "pnpm audit-round file-audit build create-result --plain",
  )
  assert.equal(
    seedTryRerunCommand("create-result", true, true),
    "pnpm audit-round file-audit build create-result -v --plain",
  )
})

test("connectViewerClient returns null for absent socket, stale socket or aborted signal", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await shortCacheRoot(t)
  const socketPath = viewerSocketPath(cache)

  // Absent socket (ENOENT).
  assert.equal(await connectViewerClient(socketPath), null)

  // Already-aborted signal skips connecting.
  const aborted = new AbortController()
  aborted.abort(new Error("Interrupted"))
  assert.equal(
    await connectViewerClient(socketPath, { signal: aborted.signal }),
    null,
  )

  // Stale socket file left by a hard-killed process (ECONNREFUSED).
  const child = spawn(
    process.execPath,
    [
      "-e",
      `require("node:net").createServer().listen(${JSON.stringify(socketPath)}, () => console.log("up"))`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  )
  await once(child.stdout, "data")
  child.kill("SIGKILL")
  await once(child, "exit")
  assert.equal(await connectViewerClient(socketPath), null)
})

test("connectViewerClient reads validated requests across split chunks, ignores other lines and detaches on read faults", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await shortCacheRoot(t)
  let accepted: Socket | undefined
  const server = await startNdjsonServer(t, cache, {
    onConnection(socket) {
      accepted = socket
    },
  })

  const received: ViewerRequest[] = []
  const client = await connectViewerClient(server.socketPath, {
    onRequest: (request) => received.push(request),
  })
  assert.notEqual(client, null)
  if (client === null) return

  // Ignore blank lines, bad JSON, unknown types and extra keys; accept split valid JSON line.
  accepted?.write("\nnot-json\n")
  accepted?.write('{"type":"unknown"}\n')
  accepted?.write('{"type":"stop-after-round","extra":true}\n')
  accepted?.write('{"type":"stop-')
  await new Promise((resolve) => setTimeout(resolve, 10))
  accepted?.write('after-round"}\n')
  await new Promise((resolve) => setTimeout(resolve, 30))

  assert.deepEqual(received, [{ type: "stop-after-round" }])
  assert.equal(client.connected, true)

  // Abrupt close detaches cleanly without throwing.
  accepted?.destroy()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(client.connected, false)
  await client.close()
})

test("connectViewerClient streams NDJSON, flushes on close and ignores server bytes when no handler is given", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await shortCacheRoot(t)
  const server = await startNdjsonServer(t, cache, {
    // Verify the one-way client ignores any bytes written back by a server.
    sendBackOnConnect: "ignored-server-bytes\n",
  })

  const client = await connectViewerClient(server.socketPath)
  assert.notEqual(client, null)
  if (client === null) return
  assert.equal(client.connected, true)

  client.emit(sampleRunStarted("run-stream"))
  client.emit(sampleRunFinished("run-stream"))
  await client.close()
  await client.close() // idempotent
  await server.waitUntilClosed()

  assert.equal(client.connected, false)
  assert.equal(server.events.length, 2)
  assert.equal(server.events[0]?.type, "run-started")
  assert.equal(server.events[1]?.type, "run-finished")

  // Emit after close is a silent no-op.
  client.emit(sampleRunFinished("run-stream"))
  assert.equal(server.events.length, 2)
})

test("connectViewerClient detaches silently when the viewer server stops mid-stream", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await shortCacheRoot(t)
  let accepted: Socket | undefined
  const server = await startNdjsonServer(t, cache, {
    onConnection(socket) {
      accepted = socket
    },
  })

  const client = await connectViewerClient(server.socketPath)
  assert.notEqual(client, null)
  if (client === null) return

  client.emit(sampleRunStarted("run-drop"))
  await new Promise((resolve) => setTimeout(resolve, 20))
  accepted?.end()
  await server.waitUntilClosed()
  // Allow client socket to process EOF.
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(client.connected, false)
  assert.doesNotThrow(() => client.emit(sampleRunFinished("run-drop")))
  await client.close()
})

test("connectViewerClient detaches cleanly when backpressure exceeds maxBufferedBytes", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await shortCacheRoot(t)
  const socketPath = viewerSocketPath(cache)
  const openSockets: Socket[] = []
  const server = createServer((socket) => {
    openSockets.push(socket)
    // Pause reading so client writes queue in writableLength.
    socket.pause()
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(socketPath, () => {
      server.off("error", reject)
      resolve()
    })
  })
  t.after(async () => {
    for (const socket of openSockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  const client = await connectViewerClient(socketPath, {
    maxBufferedBytes: 128,
    closeTimeoutMs: 100,
  })
  assert.notEqual(client, null)
  if (client === null) return

  const bigText = "x".repeat(4_096)
  for (let i = 0; i < 64 && client.connected; i += 1) {
    client.emit({
      type: "notice",
      runId: "run-backpressure",
      timestamp: 1_000 + i,
      laneId: null,
      roundId: null,
      slotKey: null,
      level: "info",
      text: bigText,
    })
  }
  assert.equal(client.connected, false)
  await client.close()
})

test("runCommand auto-attaches to viewer.sock, prints only milestones and viewer URL, and keeps full durable files", {
  skip: socketRequirement,
}, async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    false,
    true,
  )
  const cache = await shortCacheRoot(t)
  const server = await startNdjsonServer(t, cache)

  const exit = await runCommand(
    ["round", "example.md", "1", "-v", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      cacheRoot: cache,
      settings: singleAuditorSettings,
      runId: () => "attached-round-1",
    },
  )
  await server.waitUntilClosed()

  assert.equal(exit, 0, f.errors.join("\n"))
  assert.equal(server.connections(), 1)
  assert.equal(server.events[0]?.type, "run-started")
  assert.equal(server.events.at(-1)?.type, "run-finished")
  assert.ok(server.events.every((event) => event.runId === "attached-round-1"))
  assert.ok(server.events.some((event) => event.type === "round-started"))
  assert.ok(server.events.some((event) => event.type === "slot-started"))
  assert.ok(server.events.some((event) => event.type === "text"))
  assert.ok(server.events.some((event) => event.type === "tool"))

  const visible = f.visible.join("\n")
  // Opening viewer URL and milestones stay visible.
  assert.equal(f.visible[0], `Viewer: ${VIEWER_URL}/runs/attached-round-1`)
  assert.match(
    visible,
    /Implementation audit of .*example\.md, step 1 \(round 1\)/,
  )
  assert.match(visible, /^Log: /m)
  assert.match(visible, /\[audit\] starting codex \(fresh\)/)
  assert.match(visible, /\[audit\] finished/)
  assert.match(visible, /Audit round finished\./)

  // Detail lines (models table, session/model lines, assistant Markdown prose, -v tool lines)
  // and live status updates are omitted on the attached terminal.
  assert.doesNotMatch(visible, /audit-round auditors/)
  assert.doesNotMatch(visible, /\[audit\] codex session audit-session/)
  assert.doesNotMatch(visible, /Complete fix text\./)
  assert.doesNotMatch(visible, /printf audit-round-probe/)
  assert.equal(f.status.length, 0)
  assert.equal(f.clears(), 0)

  // Durable .log and .md files still retain the complete records unchanged.
  const { log, markdown } = await f.records()
  assert.match(log, /audit-round auditors/)
  assert.match(log, /\[audit\] codex session audit-session/)
  assert.match(log, /printf audit-round-probe/)
  assert.match(markdown, /Complete fix text\./)
})

test("--plain keeps full terminal output and does not connect to viewer.sock", {
  skip: socketRequirement,
}, async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    false,
    true,
  )
  const cache = await shortCacheRoot(t)
  const server = await startNdjsonServer(t, cache)

  const exit = await runCommand(
    ["round", "example.md", "1", "-v", "--plain", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      cacheRoot: cache,
      settings: singleAuditorSettings,
    },
  )

  assert.equal(exit, 0, f.errors.join("\n"))
  assert.equal(server.connections(), 0)
  assert.equal(server.events.length, 0)

  const visible = f.visible.join("\n")
  assert.doesNotMatch(visible, /^Viewer: /m)
  assert.match(visible, /audit-round auditors/)
  assert.match(visible, /\[audit\] codex session audit-session/)
  assert.match(visible, /Complete fix text\./)
  assert.match(visible, /printf audit-round-probe/)
  assert.ok(f.status.length > 0)
  assert.ok(f.clears() > 0)
})

test("when no viewer listens, CLI keeps full plain output without errors", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    false,
    true,
  )
  const exit = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: singleAuditorSettings,
    },
  )
  assert.equal(exit, 0, f.errors.join("\n"))
  const visible = f.visible.join("\n")
  assert.doesNotMatch(visible, /^Viewer: /m)
  assert.match(visible, /audit-round auditors/)
  assert.match(visible, /Complete fix text\./)
  assert.ok(f.status.length > 0)
})

test("quick commands never connect to viewer.sock even when listening", {
  skip: socketRequirement,
}, async (t) => {
  const f = await roundFixture(t)
  const cache = await shortCacheRoot(t)
  const server = await startNdjsonServer(t, cache)

  for (const argv of [["plan"], ["replay"], ["models"]]) {
    const exit = await runCommand(argv, f.runtime, {
      ...f.options,
      cacheRoot: cache,
    })
    assert.equal(exit, 0, f.errors.join("\n"))
  }
  assert.equal(server.connections(), 0)
  assert.equal(server.events.length, 0)
})

test("mid-run viewer disconnect never fails or interrupts CLI execution or durable writes", {
  skip: socketRequirement,
}, async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    false,
    true,
  )
  const cache = await shortCacheRoot(t)
  const server = await startNdjsonServer(t, cache, {
    destroyAfterFirstLine: true,
  })

  const exit = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      cacheRoot: cache,
      settings: singleAuditorSettings,
      runId: () => "dropped-mid-run",
    },
  )
  await server.waitUntilClosed()

  assert.equal(exit, 0, f.errors.join("\n"))
  assert.deepEqual(f.errors, [])
  assert.equal(server.connections(), 1)
  assert.equal(server.events.length, 1)
  assert.equal(server.events[0]?.type, "run-started")

  const visible = f.visible.join("\n")
  assert.equal(f.visible[0], `Viewer: ${VIEWER_URL}/runs/dropped-mid-run`)
  assert.match(visible, /Audit round finished\./)

  const { log, markdown } = await f.records()
  assert.match(log, /Audit round finished\./)
  assert.match(markdown, /Complete fix text\./)
})

test("runCommand attached to viewer.sock accepts stop-after-round over the socket and ends interrupted with exit 0", {
  skip: socketRequirement,
}, async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    "b",
    false,
    "repo-edu",
    false,
    true,
  )
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...(f.phases.audit as Record<string, unknown>),
        result: undefined,
        results: {
          codex: [
            auditFixture([
              {
                ...fixtureFinding,
                title: "Socket stop finding",
                tier: "B",
                location: {
                  kind: "repo-edu",
                  area: "tool-audit-round",
                  covers: [],
                },
              },
            ]),
            auditFixture(),
          ],
        },
      },
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            cwd: f.repoRoot,
            subject:
              "example/impl-audit-1 oth growth-none b1 fix(audit-round): fix socket test",
            body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Socket stop finding: fix it.",
          },
        ],
      },
    },
  })
  const cache = await shortCacheRoot(t)
  let sentStop = false
  const server = await startNdjsonServer(t, cache, {
    onConnection(socket) {
      socket.on("data", () => {
        if (
          !sentStop &&
          server.events.some((event) => event.type === "round-started")
        ) {
          sentStop = true
          socket.write('{"type":"stop-after-round"}\n')
        }
      })
    },
  })

  let offsetMs = 10_000
  const exit = await runCommand(
    ["round", "example.md", "1", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      cacheRoot: cache,
      settings: singleAuditorSettings,
      now: () => {
        offsetMs += 5_000
        return Date.now() + offsetMs
      },
      runId: () => "socket-stop-run",
    },
  )
  await server.waitUntilClosed()

  assert.equal(exit, 0, f.errors.join("\n"))
  assert.equal(sentStop, true)
  assert.ok(server.events.some((event) => event.type === "stop-requested"))
  const finished = server.events.at(-1)
  assert.ok(finished && finished.type === "run-finished")
  assert.equal(finished.status, "interrupted")
  assert.equal(finished.exitCode, 0)
  assert.equal(
    (await f.prompts()).filter((call) =>
      call.prompt.startsWith("Run the audit phase "),
    ).length,
    1,
  )
})

test("stopped round preserves --plain in its Rerun line", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    true,
    null,
    false,
    "repo-edu",
    false,
    true,
  )
  const exit = await runCommand(
    ["round", "example.md", "1", "--plain", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      settings: singleAuditorSettings,
    },
  )
  assert.equal(exit, 0, f.errors.join("\n"))
  assert.match(
    f.visible.join("\n"),
    /^Rerun: pnpm audit-round round example\.md 1 --no-watch --plain$/m,
  )
})
