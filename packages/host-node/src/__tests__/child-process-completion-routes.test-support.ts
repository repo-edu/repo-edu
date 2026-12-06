import { fileURLToPath } from "node:url"
import {
  type ChildProcessLifetimeController,
  type ChildProcessLifetimePlatformAdapter,
  type ChildProcessTreeUnconfirmedError,
  createChildProcessLifetimeController,
} from "../child-process-lifetime.js"
import { resolveWindowsChildProcessLifetimeLauncherEntryUrl } from "../windows-child-lifetime.js"

export const windowsLauncherEntryPath = fileURLToPath(
  resolveWindowsChildProcessLifetimeLauncherEntryUrl(),
)
export const deadlineProofStopPolicy = {
  forcedStopConfirmationPeriodMs: 40,
  gracefulStopPeriodMs: 40,
}

export function createWarningController(
  adapter: ChildProcessLifetimePlatformAdapter,
  warnings: ChildProcessTreeUnconfirmedError[],
): ChildProcessLifetimeController {
  return createChildProcessLifetimeController({
    diagnosticSink() {},
    warnUnconfirmedTree(error) {
      warnings.push(error)
    },
    runtimePlatform: "win32",
    windowsAdapter: adapter,
  })
}
