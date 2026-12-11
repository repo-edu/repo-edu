import { VIEWER_URL } from "@repo-edu/audit-round/viewer-protocol"
import { useEffect, useReducer, useState } from "react"
import {
  SSE_EVENT_RUNS,
  type ViewerRunEntry,
  viewerEventsApiPath,
  viewerRunListResponseSchema,
} from "../api-protocol.js"
import { parseRunRoute, runRoutePath } from "./format.js"
import { RunSwitcher } from "./RunSwitcher.js"
import { RunView } from "./RunView.js"

type ShellState = {
  readonly runs: readonly ViewerRunEntry[]
  readonly connected: boolean
  readonly selectedRunId: string | null
}

type ShellAction =
  | { readonly type: "connected"; readonly connected: boolean }
  | { readonly type: "runs"; readonly runs: readonly ViewerRunEntry[] }
  | { readonly type: "select-run"; readonly runId: string }
  | { readonly type: "route-changed"; readonly runId: string | null }

function createInitialShellState(): ShellState {
  const routeRunId =
    typeof window !== "undefined"
      ? parseRunRoute(window.location.pathname)
      : null
  return {
    runs: [],
    connected: false,
    selectedRunId: routeRunId,
  }
}

function shellReducer(state: ShellState, action: ShellAction): ShellState {
  switch (action.type) {
    case "connected":
      return state.connected === action.connected
        ? state
        : { ...state, connected: action.connected }

    case "runs": {
      const nextSelected =
        state.selectedRunId !== null
          ? state.selectedRunId
          : (action.runs[0]?.runId ?? null)
      return {
        ...state,
        runs: action.runs,
        selectedRunId: nextSelected,
      }
    }

    case "select-run":
      return {
        ...state,
        selectedRunId: action.runId,
      }

    case "route-changed":
      return {
        ...state,
        selectedRunId: action.runId ?? state.runs[0]?.runId ?? null,
      }
  }
}

export function App() {
  const [state, dispatch] = useReducer(
    shellReducer,
    undefined,
    createInitialShellState,
  )
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const source = new EventSource(viewerEventsApiPath())
    const onRuns = (event: MessageEvent<string>) => {
      try {
        const parsed = viewerRunListResponseSchema.safeParse(
          JSON.parse(event.data),
        )
        if (parsed.success) {
          dispatch({ type: "runs", runs: parsed.data.runs })
        }
      } catch {
        // Ignore malformed payloads on the stream.
      }
    }
    const onOpen = () => dispatch({ type: "connected", connected: true })
    const onError = () => dispatch({ type: "connected", connected: false })
    source.addEventListener("open", onOpen)
    source.addEventListener("error", onError)
    source.addEventListener(SSE_EVENT_RUNS, onRuns as EventListener)
    return () => {
      source.close()
    }
  }, [])

  useEffect(() => {
    const onPopState = () => {
      dispatch({
        type: "route-changed",
        runId: parseRunRoute(window.location.pathname),
      })
    }
    window.addEventListener("popstate", onPopState)
    return () => window.removeEventListener("popstate", onPopState)
  }, [])

  const hasActiveRun = state.runs.some(
    (run) => run.status === "running" || run.status === "awaiting-ruling",
  )
  useEffect(() => {
    if (!hasActiveRun) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [hasActiveRun])

  const handleSelectRun = (runId: string) => {
    dispatch({ type: "select-run", runId })
    const targetPath = runRoutePath(runId)
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, "", targetPath)
    }
  }

  const selectedSummary =
    state.selectedRunId === null
      ? null
      : (state.runs.find((run) => run.runId === state.selectedRunId) ?? null)

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <RunSwitcher
        runs={state.runs}
        selectedRunId={state.selectedRunId}
        connected={state.connected}
        now={now}
        onSelectRun={handleSelectRun}
      />

      {state.selectedRunId !== null ? (
        <RunView
          key={state.selectedRunId}
          runId={state.selectedRunId}
          initialSummary={selectedSummary}
          now={now}
        />
      ) : (
        <main className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <h1 className="text-base font-semibold text-foreground">
            Waiting for audit-round runs
          </h1>
          <p className="max-w-md text-xs text-muted-foreground">
            Start any long-running{" "}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
              pnpm audit-round
            </code>{" "}
            command from any terminal tab and it will attach automatically to{" "}
            <span className="font-mono">{VIEWER_URL}</span>.
          </p>
        </main>
      )}
    </div>
  )
}
