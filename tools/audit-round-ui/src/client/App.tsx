import { VIEWER_URL, viewerRunUrl } from "@repo-edu/audit-round/viewer-protocol"
import { useEffect, useState } from "react"
import {
  SSE_EVENT_RUNS,
  type ViewerRunEntry,
  viewerEventsApiPath,
  viewerRunListResponseSchema,
} from "../api-protocol.js"

export function App() {
  const [runs, setRuns] = useState<readonly ViewerRunEntry[]>([])
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    const source = new EventSource(viewerEventsApiPath())
    const onRuns = (event: MessageEvent<string>) => {
      try {
        const parsed = viewerRunListResponseSchema.safeParse(
          JSON.parse(event.data),
        )
        if (parsed.success) {
          setRuns(parsed.data.runs)
        }
      } catch {
        // Ignore malformed payloads on the stream.
      }
    }
    source.addEventListener("open", () => setConnected(true))
    source.addEventListener("error", () => setConnected(false))
    source.addEventListener(SSE_EVENT_RUNS, onRuns as EventListener)
    return () => {
      source.close()
    }
  }, [])

  return (
    <main className="mx-auto max-w-4xl p-6 font-sans">
      <header className="mb-6 flex items-baseline justify-between border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">
            Audit-round Viewer
          </h1>
          <p className="text-xs text-slate-400">{VIEWER_URL}</p>
        </div>
        <span className="text-xs text-slate-400">
          {connected ? "Connected" : "Reconnecting..."}
        </span>
      </header>
      {runs.length === 0 ? (
        <p className="text-sm text-slate-400">
          Waiting for audit-round runs to attach.
        </p>
      ) : (
        <ul className="space-y-2">
          {runs.map((run) => (
            <li
              key={run.runId}
              className="rounded border border-slate-800 bg-slate-900 px-4 py-3"
            >
              <a
                href={viewerRunUrl(run.runId)}
                className="flex items-center justify-between gap-4 hover:underline"
              >
                <span className="font-medium text-slate-100">{run.title}</span>
                <span className="text-xs uppercase tracking-wide text-slate-400">
                  {run.status}
                </span>
              </a>
              <p className="mt-1 text-xs text-slate-400">{run.target}</p>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
