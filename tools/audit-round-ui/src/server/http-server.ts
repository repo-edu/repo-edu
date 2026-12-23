import { createReadStream } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http"
import { extname, isAbsolute, relative, resolve } from "node:path"
import { createInterface } from "node:readline"
import {
  VIEWER_HOST,
  VIEWER_PORT,
  type ViewerEvent,
  type ViewerRequest,
  viewerEventSchema,
} from "@repo-edu/audit-round/viewer-protocol"
import {
  SSE_EVENT_EARLIER_RUN_END,
  SSE_EVENT_REPLAY_COMPLETE,
  SSE_EVENT_RUN_END,
  SSE_EVENT_RUNS,
  SSE_EVENT_VIEWER_EVENT,
} from "../api-protocol.js"
import type { ViewerRunStore } from "./run-store.js"

const DEFAULT_HEARTBEAT_MS = 15_000

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
}

export type ViewerHttpServerOptions = {
  readonly host?: string
  readonly port?: number
  readonly clientDir: string
  readonly store: ViewerRunStore
  readonly sendRequest?: (
    runId: string,
    request: ViewerRequest,
  ) => Promise<boolean>
  readonly heartbeatIntervalMs?: number
}

export type ViewerHttpServer = {
  readonly host: string
  readonly port: number
  readonly url: string
  readonly close: () => Promise<void>
}

function writeJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
  })
  response.end(JSON.stringify(body))
}

function writeText(
  response: ServerResponse,
  status: number,
  text: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  })
  response.end(text)
}

function writeSseEvent(
  response: ServerResponse,
  eventName: string,
  data: string,
  id?: number,
): void {
  if (response.destroyed || response.writableEnded) return
  const prefix = id === undefined ? "" : `id: ${id}\n`
  response.write(`event: ${eventName}\n${prefix}data: ${data}\n\n`)
}

function parseLastEventId(request: IncomingMessage): number | null {
  const header = request.headers["last-event-id"]
  const raw = Array.isArray(header) ? header[0] : header
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null
  const parsed = Number.parseInt(raw.trim(), 10)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

function shouldReplayEarlierEvent(
  event: ViewerEvent,
  matchingRoundIds: ReadonlySet<string>,
): boolean {
  switch (event.type) {
    case "run-started":
    case "run-finished":
    case "stop-requested":
    case "ruling-requested":
    case "ruling-answered":
      return false
    case "notice":
      return (
        event.roundId !== null &&
        event.slotKey !== null &&
        matchingRoundIds.has(event.roundId)
      )
    case "lane-updated":
    case "report":
      return event.roundId !== null && matchingRoundIds.has(event.roundId)
    default:
      return matchingRoundIds.has(event.roundId)
  }
}

async function readNdjsonLogEvents(
  logPath: string,
  shouldStop: () => boolean,
  onEvent: (event: ViewerEvent) => void,
): Promise<boolean> {
  try {
    const stream = createReadStream(logPath, { encoding: "utf8" })
    const lines = createInterface({ input: stream, crlfDelay: Infinity })
    try {
      for await (const rawLine of lines) {
        if (shouldStop()) break
        const trimmed = rawLine.trim()
        if (trimmed.length === 0) continue
        let parsedJson: unknown
        try {
          parsedJson = JSON.parse(trimmed)
        } catch {
          continue
        }
        const checked = viewerEventSchema.safeParse(parsedJson)
        if (!checked.success) continue
        onEvent(checked.data)
      }
    } finally {
      lines.close()
      stream.destroy()
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

function isSpaRoute(pathname: string): boolean {
  return pathname === "/" || /^\/runs\/[^/]+\/?$/.test(pathname)
}

function resolveContainedAssetPath(
  clientRoot: string,
  decodedPathname: string,
): string | null {
  if (decodedPathname.includes("\0")) return null
  const trimmed = decodedPathname.replace(/^\/+/, "")
  if (trimmed.length === 0) return null
  const candidate = resolve(clientRoot, trimmed)
  const rel = relative(clientRoot, candidate)
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) return null
  return candidate
}

async function serveStaticFile(
  response: ServerResponse,
  filePath: string,
  cacheControl: string,
): Promise<boolean> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) return false
    const content = await readFile(filePath)
    const contentType =
      MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream"
    response.writeHead(200, {
      "cache-control": cacheControl,
      "content-length": String(content.byteLength),
      "content-type": contentType,
      "x-content-type-options": "nosniff",
    })
    response.end(content)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") return false
    throw error
  }
}

/**
 * Loopback `node:http` server serving static viewer assets, `GET` JSON/SSE
 * routes (`GET /api/runs`, `GET /api/events`, `GET /api/runs/:runId/events`)
 * and one `POST` route (`POST /api/runs/:runId/stop-after-round`). Other
 * methods on those routes are rejected with `405`.
 */
export async function startViewerHttpServer(
  options: ViewerHttpServerOptions,
): Promise<ViewerHttpServer> {
  const host = options.host ?? VIEWER_HOST
  const port = options.port ?? VIEWER_PORT
  const clientRoot = resolve(options.clientDir)
  const { store } = options
  const sendRequest = options.sendRequest ?? (() => Promise.resolve(false))
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS

  const openSseResponses = new Set<ServerResponse>()
  const heartbeat =
    heartbeatIntervalMs > 0
      ? setInterval(() => {
          for (const response of openSseResponses) {
            if (!response.destroyed && !response.writableEnded) {
              response.write(": keepalive\n\n")
            }
          }
        }, heartbeatIntervalMs)
      : null
  heartbeat?.unref()

  const openSse = (response: ServerResponse): void => {
    response.writeHead(200, {
      "cache-control": "no-cache",
      connection: "keep-alive",
      "content-type": "text/event-stream; charset=utf-8",
      "x-content-type-options": "nosniff",
    })
    response.flushHeaders()
    openSseResponses.add(response)
  }

  const handleGlobalEvents = (
    request: IncomingMessage,
    response: ServerResponse,
  ): void => {
    openSse(response)
    writeSseEvent(
      response,
      SSE_EVENT_RUNS,
      JSON.stringify({ runs: store.listRuns() }),
    )
    const unsubscribe = store.subscribeRunList((runs) => {
      writeSseEvent(response, SSE_EVENT_RUNS, JSON.stringify({ runs }))
    })
    const cleanup = () => {
      unsubscribe()
      openSseResponses.delete(response)
    }
    request.once("close", cleanup)
    response.once("close", cleanup)
  }

  const handleRunEvents = async (
    request: IncomingMessage,
    response: ServerResponse,
    runId: string,
  ): Promise<void> => {
    const lastEventId = parseLastEventId(request)
    const subscription = store.subscribeRun(runId, {
      includeEarlier: lastEventId === null,
    })
    if (subscription === null) {
      writeJson(response, 404, { error: "Run not found" })
      return
    }

    openSse(response)
    let closed = false
    const cleanup = () => {
      if (closed) return
      closed = true
      subscription.unsubscribe()
      openSseResponses.delete(response)
    }
    request.once("close", cleanup)
    response.once("close", cleanup)

    try {
      for (const earlier of subscription.earlierRuns) {
        if (closed) break
        try {
          await earlier.waitForFlushed()
          if (closed) break
          let sentAny = false
          const found = await readNdjsonLogEvents(
            earlier.logPath,
            () => closed,
            (event) => {
              if (!shouldReplayEarlierEvent(event, earlier.matchingRoundIds)) {
                return
              }
              writeSseEvent(
                response,
                SSE_EVENT_VIEWER_EVENT,
                JSON.stringify(event),
              )
              sentAny = true
            },
          )
          if (found && !closed && sentAny) {
            writeSseEvent(
              response,
              SSE_EVENT_EARLIER_RUN_END,
              JSON.stringify({
                runId: earlier.runId,
                status: earlier.status,
              }),
            )
          }
        } finally {
          earlier.release()
        }
      }

      if (closed) return
      await subscription.waitForFlushed()
      if (closed) return

      if (subscription.replayCutoff > 0) {
        let index = 0
        await readNdjsonLogEvents(
          subscription.logPath,
          () => closed || index >= subscription.replayCutoff,
          (event) => {
            if (lastEventId === null || index > lastEventId) {
              writeSseEvent(
                response,
                SSE_EVENT_VIEWER_EVENT,
                JSON.stringify(event),
                index,
              )
            }
            index += 1
          },
        )
      }

      if (closed) return
      subscription.activateLive(
        (eventIndex, rawLine) => {
          if (closed) return
          if (lastEventId === null || eventIndex > lastEventId) {
            writeSseEvent(response, SSE_EVENT_VIEWER_EVENT, rawLine, eventIndex)
          }
        },
        (currentSummary) => {
          if (closed) return
          writeSseEvent(
            response,
            SSE_EVENT_REPLAY_COMPLETE,
            JSON.stringify({ run: currentSummary }),
          )
        },
        (finalSummary) => {
          if (closed) return
          writeSseEvent(
            response,
            SSE_EVENT_RUN_END,
            JSON.stringify({ run: finalSummary }),
          )
          response.end()
          cleanup()
        },
      )
    } catch {
      cleanup()
      if (!response.destroyed && !response.writableEnded) {
        response.end()
      }
    }
  }

  const server: Server = createServer((request, response) => {
    void (async () => {
      const parsedUrl = new URL(request.url ?? "/", `http://${host}:${port}`)
      const rawPathname = parsedUrl.pathname

      const stopAfterMatch = /^\/api\/runs\/([^/]+)\/stop-after-round$/.exec(
        rawPathname,
      )
      if (stopAfterMatch !== null) {
        request.resume()
        if (request.method !== "POST") {
          writeText(
            response,
            405,
            "Stop-after-round accepts POST requests only.",
            { allow: "POST" },
          )
          return
        }
        let runId: string
        try {
          runId = decodeURIComponent(stopAfterMatch[1])
        } catch {
          writeJson(response, 400, { error: "Invalid run identifier" })
          return
        }
        if (runId.length === 0) {
          writeJson(response, 400, { error: "Invalid run identifier" })
          return
        }
        const sent = await sendRequest(runId, { type: "stop-after-round" })
        if (!sent) {
          writeJson(response, 409, { error: "Run is not connected." })
          return
        }
        writeJson(response, 202, { ok: true })
        return
      }

      if (request.method !== "GET") {
        request.resume()
        writeText(
          response,
          405,
          "This audit-round viewer route serves GET requests only.",
          { allow: "GET" },
        )
        return
      }

      if (rawPathname === "/api/runs") {
        writeJson(response, 200, { runs: store.listRuns() })
        return
      }

      if (rawPathname === "/api/events") {
        handleGlobalEvents(request, response)
        return
      }

      const runEventsMatch = /^\/api\/runs\/([^/]+)\/events$/.exec(rawPathname)
      if (runEventsMatch !== null) {
        let runId: string
        try {
          runId = decodeURIComponent(runEventsMatch[1])
        } catch {
          writeJson(response, 400, { error: "Invalid run identifier" })
          return
        }
        await handleRunEvents(request, response, runId)
        return
      }

      if (rawPathname === "/api" || rawPathname.startsWith("/api/")) {
        writeJson(response, 404, { error: "Not found" })
        return
      }

      let decodedPathname: string
      try {
        decodedPathname = decodeURIComponent(rawPathname)
      } catch {
        writeText(response, 400, "Invalid request path.")
        return
      }

      if (decodedPathname.includes("\0")) {
        writeText(response, 400, "Invalid request path.")
        return
      }

      const assetPath = resolveContainedAssetPath(clientRoot, decodedPathname)
      if (assetPath !== null) {
        const cacheControl = decodedPathname.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache"
        if (await serveStaticFile(response, assetPath, cacheControl)) {
          return
        }
      }

      if (isSpaRoute(rawPathname)) {
        const indexPath = resolve(clientRoot, "index.html")
        if (await serveStaticFile(response, indexPath, "no-cache")) {
          return
        }
      }

      writeText(response, 404, "Not found.")
    })().catch((error: unknown) => {
      if (!response.headersSent) {
        const message = error instanceof Error ? error.message : String(error)
        writeText(response, 500, `Viewer server error: ${message}`)
      } else if (!response.destroyed && !response.writableEnded) {
        response.end()
      }
    })
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        rejectListen(
          new Error(
            `Cannot start audit-round viewer: ${host}:${port} is already in use.`,
          ),
        )
      } else {
        rejectListen(error)
      }
    }
    server.once("error", onError)
    server.listen(port, host, () => {
      server.off("error", onError)
      resolveListen()
    })
  })

  const address = server.address()
  if (typeof address !== "object" || address === null) {
    server.close()
    throw new Error("Unable to read audit-round viewer HTTP server address.")
  }

  let closePromise: Promise<void> | undefined
  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      if (heartbeat !== null) clearInterval(heartbeat)
      for (const response of [...openSseResponses]) {
        if (!response.destroyed && !response.writableEnded) {
          response.end()
        }
      }
      openSseResponses.clear()
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
        server.closeAllConnections()
      })
    })()
    return closePromise
  }

  return {
    host,
    port: address.port,
    url: `http://${host}:${address.port}`,
    close,
  }
}
