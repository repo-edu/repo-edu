import { mkdir } from "node:fs/promises"
import {
  resolveViewerCacheRoot,
  viewerSocketPath,
} from "@repo-edu/audit-round/viewer-host"
import {
  VIEWER_HOST,
  VIEWER_PORT,
  VIEWER_URL,
} from "@repo-edu/audit-round/viewer-protocol"
import { buildClientAssets, defaultClientOutDir } from "./build-client.js"
import { startViewerHttpServer } from "./http-server.js"
import { DEFAULT_MAX_FINISHED_RUNS, ViewerRunStore } from "./run-store.js"
import { probeViewerSocket, startViewerSocketServer } from "./socket-server.js"

export type StartViewerServerOptions = {
  readonly cacheRoot?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly host?: string
  readonly port?: number
  readonly clientDir?: string
  readonly maxFinishedRuns?: number
  readonly heartbeatIntervalMs?: number
  readonly now?: () => number
  readonly onError?: (message: string) => void
}

export type RunningViewerServer = {
  readonly url: string
  readonly host: string
  readonly port: number
  readonly cacheRoot: string
  readonly socketPath: string
  readonly store: ViewerRunStore
  readonly close: () => Promise<void>
}

/**
 * Start the standing audit-round viewer server: initializes the per-run NDJSON
 * log store, binds the loopback HTTP server first (so port conflicts fail
 * before touching `viewer.sock`) and then listens on `<cacheRoot>/viewer.sock`.
 * Tests pass `port: 0` here rather than through a CLI option.
 */
export async function startViewerServer(
  options: StartViewerServerOptions = {},
): Promise<RunningViewerServer> {
  const cacheRoot = resolveViewerCacheRoot(options.cacheRoot, options.env)
  const socketPath = viewerSocketPath(cacheRoot)
  const clientDir = options.clientDir ?? defaultClientOutDir()

  await mkdir(cacheRoot, { recursive: true })
  const store = new ViewerRunStore({
    cacheRoot,
    maxFinishedRuns: options.maxFinishedRuns ?? DEFAULT_MAX_FINISHED_RUNS,
    now: options.now,
    onError: options.onError,
  })
  await store.init()

  const httpServer = await startViewerHttpServer({
    host: options.host ?? VIEWER_HOST,
    port: options.port ?? VIEWER_PORT,
    clientDir,
    store,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
  })

  let socketServer: Awaited<ReturnType<typeof startViewerSocketServer>>
  try {
    socketServer = await startViewerSocketServer({
      socketPath,
      store,
      onError: options.onError,
    })
  } catch (error) {
    await httpServer.close()
    throw error
  }

  let closePromise: Promise<void> | undefined
  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      await socketServer.close()
      await httpServer.close()
      await store.flushAll()
    })()
    return closePromise
  }

  return {
    url: httpServer.url,
    host: httpServer.host,
    port: httpServer.port,
    cacheRoot,
    socketPath,
    store,
    close,
  }
}

export type RunViewerCliOptions = {
  readonly cacheRoot?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly host?: string
  readonly port?: number
  readonly maxFinishedRuns?: number
  readonly heartbeatIntervalMs?: number
  readonly signal?: AbortSignal
  readonly platform?: NodeJS.Platform
  readonly buildClient?: () => Promise<string>
  readonly writeOut?: (text: string) => void
  readonly writeErr?: (text: string) => void
  readonly onReady?: (server: RunningViewerServer) => void
}

export type RunViewerCliResult =
  | { readonly status: "already-running"; readonly url: string }
  | { readonly status: "stopped"; readonly url: string }

/**
 * Standing CLI lifecycle for `pnpm audit-round:ui`:
 * 1. Probe `<cacheRoot>/viewer.sock`; if already live, print `VIEWER_URL` and
 *    exit cleanly without rebuilding.
 * 2. Build `dist/client` via Vite's programmatic `build()`.
 * 3. Re-probe `viewer.sock`, start the HTTP and Unix socket servers and persist
 *    until `signal` aborts.
 */
export async function runViewerCli(
  options: RunViewerCliOptions = {},
): Promise<RunViewerCliResult> {
  const platform = options.platform ?? process.platform
  if (platform === "win32") {
    throw new Error(
      "The audit-round viewer is a macOS and Linux developer tool and does not run on Windows.",
    )
  }

  const writeOut = options.writeOut ?? ((text) => process.stdout.write(text))
  const writeErr = options.writeErr ?? ((text) => process.stderr.write(text))
  const cacheRoot = resolveViewerCacheRoot(options.cacheRoot, options.env)
  const socketPath = viewerSocketPath(cacheRoot)

  if ((await probeViewerSocket(socketPath)) === "live") {
    writeOut(`Audit-round viewer is already running at ${VIEWER_URL}\n`)
    return { status: "already-running", url: VIEWER_URL }
  }

  const buildClient = options.buildClient ?? (() => buildClientAssets())
  const clientDir = await buildClient()

  if ((await probeViewerSocket(socketPath)) === "live") {
    writeOut(`Audit-round viewer is already running at ${VIEWER_URL}\n`)
    return { status: "already-running", url: VIEWER_URL }
  }

  const server = await startViewerServer({
    cacheRoot,
    env: options.env,
    host: options.host,
    port: options.port,
    clientDir,
    maxFinishedRuns: options.maxFinishedRuns,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    onError: (message) => writeErr(`audit-round-ui: ${message}\n`),
  })

  writeOut(`Audit-round viewer listening at ${server.url}\n`)
  options.onReady?.(server)

  await new Promise<void>((resolveWait) => {
    if (options.signal?.aborted === true) {
      resolveWait()
      return
    }
    const onAbort = () => resolveWait()
    options.signal?.addEventListener("abort", onAbort, { once: true })
  })

  await server.close()
  return { status: "stopped", url: server.url }
}
