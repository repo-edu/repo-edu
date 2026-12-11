import { VIEWER_URL } from "@repo-edu/audit-round/viewer-protocol"
import { runViewerCli } from "./server/viewer-server.js"

const STOP_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"]

const HELP_TEXT = [
  "Usage: pnpm audit-round:ui",
  "",
  `Starts the standing local audit-round web viewer at ${VIEWER_URL}.`,
  "Probes <cacheRoot>/viewer.sock first; if already running, prints the URL",
  "and exits cleanly without rebuilding.",
].join("\n")

const args = process.argv.slice(2)
if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
  process.stdout.write(`${HELP_TEXT}\n`)
  process.exitCode = 0
} else if (args.length > 0) {
  process.stderr.write(
    `audit-round-ui: unexpected arguments: ${args.join(" ")}\n${HELP_TEXT}\n`,
  )
  process.exitCode = 2
} else {
  const controller = new AbortController()
  const stop = () => controller.abort()
  for (const signal of STOP_SIGNALS) {
    process.on(signal, stop)
  }
  try {
    await runViewerCli({ signal: controller.signal })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`audit-round-ui: ${message}\n`)
    process.exitCode = 1
  } finally {
    for (const signal of STOP_SIGNALS) {
      process.off(signal, stop)
    }
  }
}
