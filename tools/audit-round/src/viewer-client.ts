import { createConnection, type Socket } from "node:net"
import { createInterface, type Interface } from "node:readline"
import {
  type ViewerEvent,
  type ViewerRequest,
  type ViewerSink,
  viewerRequestSchema,
} from "./viewer-protocol.js"

const DEFAULT_CONNECT_TIMEOUT_MS = 500
const DEFAULT_CLOSE_TIMEOUT_MS = 500
const DEFAULT_MAX_BUFFERED_BYTES = 8 * 1024 * 1024

export type ViewerClient = ViewerSink & {
  /** Whether the underlying Unix socket is still open for best-effort writes. */
  readonly connected: boolean
  /** Flush pending NDJSON events with FIN and close within a bounded timeout. */
  readonly close: () => Promise<void>
}

export type ViewerClientOptions = {
  readonly signal?: AbortSignal
  readonly connectTimeoutMs?: number
  readonly closeTimeoutMs?: number
  readonly maxBufferedBytes?: number
  /** Receives validated JSON request lines written back on this run's socket. */
  readonly onRequest?: (request: ViewerRequest) => void
}

/**
 * Probe `<cacheRoot>/viewer.sock` and attach a best-effort NDJSON client when
 * the standing viewer server listens. Returns `null` when no viewer responds,
 * the platform cannot use Unix sockets, the signal aborts or connecting fails.
 * When `onRequest` is supplied, reads newline-delimited JSON requests, validates
 * each against `viewerRequestSchema`, drops every other line and detaches on
 * read faults as on write faults; without `onRequest`, drains without reading.
 * Never throws into a run.
 */
export function connectViewerClient(
  socketPath: string,
  options: ViewerClientOptions = {},
): Promise<ViewerClient | null> {
  if (process.platform === "win32" || options.signal?.aborted === true) {
    return Promise.resolve(null)
  }
  const connectTimeoutMs =
    options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS
  const maxBufferedBytes =
    options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES

  return new Promise<ViewerClient | null>((resolve) => {
    let socket: Socket
    try {
      socket = createConnection({ path: socketPath })
    } catch {
      resolve(null)
      return
    }

    let settled = false
    const onConnect = () => {
      if (settled) return
      settled = true
      cleanupProbe()
      resolve(
        createConnectedClient(
          socket,
          { closeTimeoutMs, maxBufferedBytes },
          options.onRequest,
        ),
      )
    }
    const onFail = () => {
      if (settled) return
      settled = true
      cleanupProbe()
      socket.destroy()
      resolve(null)
    }
    const timer = setTimeout(onFail, connectTimeoutMs)
    const cleanupProbe = () => {
      clearTimeout(timer)
      socket.off("connect", onConnect)
      socket.off("error", onFail)
      socket.off("close", onFail)
      options.signal?.removeEventListener("abort", onFail)
      // Keep a no-op error listener so any late async error after destroy cannot throw.
      socket.on("error", () => {})
    }

    socket.once("connect", onConnect)
    socket.once("error", onFail)
    socket.once("close", onFail)
    options.signal?.addEventListener("abort", onFail, { once: true })
  })
}

function createConnectedClient(
  socket: Socket,
  limits: {
    readonly closeTimeoutMs: number
    readonly maxBufferedBytes: number
  },
  onRequest?: (request: ViewerRequest) => void,
): ViewerClient {
  let detached = false
  // Do not let an unclosed or idle viewer socket keep the CLI process alive.
  socket.unref()
  let lines: Interface | undefined

  const detach = () => {
    if (detached) return
    detached = true
    lines?.close()
    lines = undefined
    socket.off("error", detach)
    socket.off("close", detach)
    socket.destroy()
  }

  if (onRequest === undefined) {
    // Drain without reading so server EOF fires `close` promptly when no requests are read.
    socket.resume()
  } else {
    lines = createInterface({ input: socket, crlfDelay: Infinity })
    lines.on("line", (rawLine) => {
      if (detached) return
      const trimmed = rawLine.trim()
      if (trimmed.length === 0) return
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        return
      }
      const checked = viewerRequestSchema.safeParse(parsed)
      if (!checked.success) return
      try {
        onRequest(checked.data)
      } catch {
        // Best-effort viewer client never throws into a run.
      }
    })
    lines.on("error", detach)
  }

  socket.on("error", detach)
  socket.on("close", detach)

  return {
    get connected(): boolean {
      return !detached && !socket.destroyed && socket.writable
    },
    emit(event: ViewerEvent): void {
      if (detached || socket.destroyed || !socket.writable) return
      if (socket.writableLength > limits.maxBufferedBytes) {
        detach()
        return
      }
      try {
        socket.write(`${JSON.stringify(event)}\n`)
      } catch {
        detach()
      }
    },
    close(): Promise<void> {
      if (detached || socket.destroyed) {
        detached = true
        lines?.close()
        lines = undefined
        return Promise.resolve()
      }
      detached = true
      lines?.close()
      lines = undefined
      socket.off("error", detach)
      socket.off("close", detach)
      socket.ref()
      // Resume after closing readline so server FIN triggers `close` promptly.
      socket.resume()
      return new Promise<void>((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          clearTimeout(timer)
          socket.off("close", finish)
          socket.off("error", finish)
          resolve()
        }
        const timer = setTimeout(() => {
          socket.destroy()
          finish()
        }, limits.closeTimeoutMs)
        socket.once("close", finish)
        socket.once("error", finish)
        try {
          socket.end()
        } catch {
          socket.destroy()
          finish()
        }
      })
    },
  }
}
