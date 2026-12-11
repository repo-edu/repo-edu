import { mkdir, rm } from "node:fs/promises"
import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net"
import { dirname } from "node:path"
import { StringDecoder } from "node:string_decoder"
import { viewerEventSchema } from "@repo-edu/audit-round/viewer-protocol"
import type { ViewerRunStore } from "./run-store.js"

const DEFAULT_PROBE_TIMEOUT_MS = 1000
const MAX_LINE_LENGTH_CHARS = 64 * 1024 * 1024

export type SocketProbeResult = "live" | "absent"

/**
 * Probe `<cacheRoot>/viewer.sock` to detect an already-running viewer instance.
 * Returns `"live"` when a listener accepts the connection and `"absent"` on
 * `ENOENT` or `ECONNREFUSED`. Unexpected errors or timeouts reject so a busy
 * live server's socket is never unlinked blindly.
 */
export function probeViewerSocket(
  socketPath: string,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<SocketProbeResult> {
  return new Promise<SocketProbeResult>((resolve, reject) => {
    let socket: Socket
    try {
      socket = createConnection({ path: socketPath })
    } catch (error) {
      reject(error)
      return
    }

    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      socket.off("connect", onConnect)
      socket.off("error", onError)
      socket.on("error", () => {})
    }
    const onConnect = () => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      resolve("live")
    }
    const onError = (error: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        resolve("absent")
      } else {
        reject(error)
      }
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      reject(
        new Error(
          `Timed out probing viewer socket ${socketPath} after ${timeoutMs} ms.`,
        ),
      )
    }, timeoutMs)

    socket.once("connect", onConnect)
    socket.once("error", onError)
  })
}

export type ViewerSocketServer = {
  readonly socketPath: string
  readonly close: () => Promise<void>
}

export type ViewerSocketServerOptions = {
  readonly socketPath: string
  readonly store: ViewerRunStore
  readonly onError?: (message: string) => void
}

/**
 * Listen on `<cacheRoot>/viewer.sock` for one-way NDJSON run-event streams from
 * CLI invocations. Removes any stale socket file first (caller probes for live
 * instances beforehand). Empty probe connections close silently; an active run
 * whose socket closes without `run-finished` is marked `disconnected`.
 */
export async function startViewerSocketServer(
  options: ViewerSocketServerOptions,
): Promise<ViewerSocketServer> {
  const { socketPath, store } = options
  const onError = options.onError ?? (() => {})
  await mkdir(dirname(socketPath), { recursive: true })
  await rm(socketPath, { force: true })

  const openSockets = new Set<Socket>()

  const server: Server = createServer((socket) => {
    openSockets.add(socket)
    const decoder = new StringDecoder("utf8")
    let buffer = ""
    let boundRunId: string | null = null
    let finished = false
    let rejected = false

    const handleLine = (rawLine: string): void => {
      if (rejected || finished) return
      const trimmed = rawLine.trim()
      if (trimmed.length === 0) return

      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(trimmed)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        onError(`Dropped invalid JSON on viewer socket: ${message}`)
        return
      }

      const checked = viewerEventSchema.safeParse(parsedJson)
      if (!checked.success) {
        onError(
          `Dropped invalid viewer event on socket: ${checked.error.message}`,
        )
        return
      }
      const event = checked.data

      if (boundRunId === null) {
        if (event.type !== "run-started") {
          onError(
            `Dropped viewer event "${event.type}" received before run-started.`,
          )
          return
        }
        const accepted = store.ingestEvent(event)
        if (!accepted) {
          rejected = true
          onError(`Rejected duplicate runId "${event.runId}" on viewer socket.`)
          return
        }
        boundRunId = event.runId
        return
      }

      if (event.runId !== boundRunId) {
        onError(
          `Dropped viewer event for mismatched runId "${event.runId}" (expected "${boundRunId}").`,
        )
        return
      }

      store.ingestEvent(event)
      if (event.type === "run-finished") {
        finished = true
      }
    }

    socket.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk)
      if (buffer.length > MAX_LINE_LENGTH_CHARS) {
        onError(
          "Closed viewer socket after exceeding maximum NDJSON line size.",
        )
        socket.destroy()
        return
      }
      let newline = buffer.indexOf("\n")
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        handleLine(line)
        newline = buffer.indexOf("\n")
      }
    })

    socket.on("end", () => {
      buffer += decoder.end()
      if (buffer.trim().length > 0) {
        handleLine(buffer)
      }
      buffer = ""
    })

    socket.on("close", () => {
      openSockets.delete(socket)
      if (boundRunId !== null && !finished && !rejected) {
        store.markDisconnected(boundRunId)
      }
    })

    socket.on("error", () => {})
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(socketPath, () => {
      server.off("error", reject)
      resolve()
    })
  })

  let closePromise: Promise<void> | undefined
  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      for (const socket of openSockets) {
        socket.destroy()
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(socketPath, { force: true })
    })()
    return closePromise
  }

  return { socketPath, close }
}
