export type {
  WindowsChildLifetimeProofTarget,
  WindowsChildLifetimeRun,
  WindowsLauncherReadinessEvidence,
} from "./windows-child-lifetime-proof.js"
export {
  proveWindowsLauncherReadiness,
  runWindowsChildLifetimeTarget,
} from "./windows-child-lifetime-proof.js"
export type {
  WindowsChildLifetimeEvidence,
  WindowsChildLifetimeRuntime,
} from "./windows-child-process-lifetime-adapter.js"
export { createWindowsChildProcessLifetimeAdapter } from "./windows-child-process-lifetime-adapter.js"
export type { WindowsChildLifetimeTarget } from "./windows-launcher-protocol.js"

export function resolveWindowsChildProcessLifetimeLauncherEntryUrl(): URL {
  return new URL(
    "../resources/host-child-lifetime/windows-launcher.cjs",
    import.meta.url,
  )
}
