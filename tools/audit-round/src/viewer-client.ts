import { createConnection, type Socket } from "node:net"
import type { ViewerEvent, ViewerSink } from "./viewer-protocol.js"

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
}

/**
 * Probe `<cacheRoot>/viewer.sock` and attach a best-effort, one-way NDJSON
 * writer when the standing viewer server listens. Returns `null` when no
 * viewer responds, the platform cannot use Unix sockets, the signal aborts or
 * connecting fails. Never reads from the socket and never throws into a run.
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
        createConnectedClient(socket, { closeTimeoutMs, maxBufferedBytes }),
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
): ViewerClient {
  let detached = false
  // Do not let an unclosed or idle viewer socket keep the CLI process alive.
  socket.unref()
  // Drain without reading so server EOF fires `close` promptly on a one-way socket.
  socket.resume()

  const detach = () => {
    if (detached) return
    detached = true
    socket.off("error", detach)
    socket.off("close", detach)
    socket.destroy()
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
        return Promise.resolve()
      }
      detached = true
      socket.off("error", detach)
      socket.off("close", detach)
      socket.ref()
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
