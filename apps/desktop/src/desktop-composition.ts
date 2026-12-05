import type { ChildProcessLifetimeController } from "@repo-edu/host-node/child-process-lifetime"
import type { ExaminationArchiveDatabaseHandle } from "@repo-edu/host-node/examination-archive"
import type { NodeCodexSdkHostCommand } from "@repo-edu/host-node/llm"
import type { installDesktopEntryGateway } from "./desktop-entry-gateway"
import type { DesktopHostEnvironment } from "./desktop-host"
import type { DesktopLlm } from "./desktop-llm"
import type { installDesktopTerminalSources } from "./desktop-terminal-sources"
import type { HostAdmission } from "./host-admission"
import type { HostRequest } from "./host-admission-model"
import type { DesktopRouterPorts } from "./trpc"

export const desktopAppName = "Repo Edu"

type DesktopEntryGateway = ReturnType<typeof installDesktopEntryGateway>

/**
 * What exists only once startup has opened it. The installer creates the one
 * record, window creation fills it and the admission effects use and close it.
 */
export type DesktopOpened = {
  gateway: DesktopEntryGateway | null
  examinationArchiveHandle: ExaminationArchiveDatabaseHandle | null
  examinationArchiveClosed: boolean
}

/** The parts the installer builds once. Each later step names the ones it reads. */
export type DesktopComposition = {
  readonly admission: HostAdmission
  readonly childProcessLifetimeController: ChildProcessLifetimeController
  readonly codexSdkHostCommand: NodeCodexSdkHostCommand
  readonly currentDir: string
  readonly desktopHost: DesktopHostEnvironment
  readonly llm: DesktopLlm
  readonly opened: DesktopOpened
  readonly terminalSources: ReturnType<typeof installDesktopTerminalSources>
  readonly workflowPorts: Pick<
    DesktopRouterPorts,
    "http" | "gitCommand" | "fileSystem" | "tokenizer"
  >
  readonly isMeasureMode: boolean
  readonly isTRPCValidationMode: boolean
  readonly trpcValidationTimeoutMs: number
  readonly startupStartedAt: number
}

export function closeRequest(): HostRequest {
  return { cancel() {} }
}
