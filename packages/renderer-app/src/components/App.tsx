import type {
  ExclusiveCommandClient,
  OrdinaryWorkflowId,
  WorkflowClient,
} from "@repo-edu/application-contract"
import type { RendererHost } from "@repo-edu/renderer-host-contract"
import { Button, TooltipProvider } from "@repo-edu/ui"
import { QueryClientProvider } from "@tanstack/react-query"
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react"
import { createRendererQueryClient } from "../analysis/analysis-query-client.js"
import { AnalysisCoordinatorProvider } from "../analysis/analysis-query-coordinator.js"
import { configureApp } from "../configure-app.js"
import { RendererHostProvider } from "../contexts/renderer-host.js"
import { WorkflowClientProvider } from "../contexts/workflow-client.js"
import { selectBootstrapState } from "../session/selectors.js"
import { SessionController } from "../session/session-controller.js"
import {
  clearSessionController,
  SessionControllerProvider,
  setSessionController,
  useSessionController,
  useSessionControllerSelector,
} from "../session/session-controller-context.js"
import { AppShell } from "./AppShell.js"

export type RendererSessionRootProps = {
  /** Ordinary calls only; commands and cancellation use the command client. */
  workflowClient: WorkflowClient<OrdinaryWorkflowId>
  commandClient: ExclusiveCommandClient
  rendererHost: RendererHost
  onBootstrapReady: () => Promise<void>
  children?: ReactNode
}

export function RendererSessionRoot({
  workflowClient,
  commandClient,
  rendererHost,
  onBootstrapReady,
  children,
}: RendererSessionRootProps) {
  // A controller is bound to one mount lifecycle: its disposal is terminal, so
  // each mount must construct a fresh instance rather than reuse a cached one.
  // Constructing inside the layout effect and publishing through state keeps
  // construction and disposal paired across remounts (including StrictMode's
  // mount/unmount/remount); the layout-effect state update is flushed before
  // paint, so the brief null render is never visible.
  const [controller, setController] = useState<SessionController | null>(null)
  const [queryClient] = useState(() => createRendererQueryClient())

  useLayoutEffect(() => {
    const instance = new SessionController({
      workflowClient,
      commandClient,
      onBootstrapReady,
    })
    setController(instance)
    setSessionController(instance)
    const cleanup = configureApp({
      workflowClient: instance.operations,
      rendererHost,
    })
    instance.start()
    return () => {
      cleanup()
      clearSessionController(instance)
      instance.dispose()
    }
  }, [workflowClient, commandClient, rendererHost, onBootstrapReady])

  useEffect(() => {
    if (controller === null) return
    return rendererHost.onCloseRequest((commit) =>
      controller.requestClose(commit),
    )
  }, [controller, rendererHost])

  if (controller === null) return null

  return (
    <WorkflowClientProvider value={controller.operations}>
      <QueryClientProvider client={queryClient}>
        <RendererHostProvider value={rendererHost}>
          <SessionControllerProvider controller={controller}>
            <AnalysisCoordinatorProvider>
              <TooltipProvider>
                <AppView />
                {children}
              </TooltipProvider>
            </AnalysisCoordinatorProvider>
          </SessionControllerProvider>
        </RendererHostProvider>
      </QueryClientProvider>
    </WorkflowClientProvider>
  )
}

function AppView() {
  const controller = useSessionController()
  const bootstrap = useSessionControllerSelector(selectBootstrapState)

  if (bootstrap.status !== "ready") {
    return (
      <BootstrapView
        state={bootstrap}
        onRetry={() => controller.retryBootstrap()}
      />
    )
  }

  return <AppShell />
}

function BootstrapView({
  state,
  onRetry,
}: {
  state: Exclude<ReturnType<typeof selectBootstrapState>, { status: "ready" }>
  onRetry: () => void
}) {
  return (
    <div className="flex h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-md space-y-3">
        {state.status === "error" ? (
          <>
            <h1 className="text-base font-semibold">Settings could not load</h1>
            <p className="text-sm text-muted-foreground">{state.message}</p>
            <Button type="button" onClick={onRetry}>
              Retry
            </Button>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Loading settings…</p>
        )}
      </div>
    </div>
  )
}
