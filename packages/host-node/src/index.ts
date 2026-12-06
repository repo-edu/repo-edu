import { packageId as hostRuntimePackageId } from "@repo-edu/host-runtime-contract"
import { packageId as grammarAssetsPackageId } from "@repo-edu/tree-sitter-grammar-assets"

export const packageId = "@repo-edu/host-node"
export const workspaceDependencies = [
  hostRuntimePackageId,
  grammarAssetsPackageId,
] as const

export type { ResolveRepoEduAppDataRootOptions } from "./app-data-root.js"
export { resolveRepoEduAppDataRoot } from "./app-data-root.js"
export type {
  ChildProcessLifetimeArtifactProbeClaims,
  ChildProcessLifetimeArtifactProbeRun,
  ChildProcessLifetimeArtifactProbeTarget,
} from "./child-process-lifetime-artifact-probe.js"
export {
  childProcessLifetimeArtifactProbeEnvironmentVariable,
  childProcessLifetimeArtifactProbeFixtureEnvironmentVariable,
  childProcessLifetimeArtifactProbeMarker,
  childProcessLifetimeArtifactProbeMarkerEnvironmentVariable,
  childProcessLifetimeArtifactProbeRuntimeEnvironmentVariable,
  finishChildProcessLifetimeArtifactProbe,
  isChildProcessLifetimeArtifactProbe,
  resolveChildProcessLifetimeArtifactProbeTarget,
  startChildProcessLifetimeArtifactProbe,
} from "./child-process-lifetime-artifact-probe.js"
export { createCourseStore } from "./course-database/store.js"
export { createNodeFileSystemPort } from "./file-system-port.js"
export { createNodeHttpPort } from "./http-port.js"
export type {
  CreateNodeLlmTextClientOptions,
  NodeCodexSdkHostCommand,
} from "./llm.js"
export {
  createNodeLlmPort,
  createNodeLlmTextClient,
  launchNodeCodexSdkHost,
} from "./llm.js"
export {
  createNodeGitCommandPort,
  createNodeProcessPort,
} from "./process-port.js"
export type { ProgramGateClaim } from "./program-gate.js"
export {
  claimProgramGate,
  isProgramGateArtifactProbe,
  programConflictMessage,
  programGateArtifactProbeEnvironmentVariable,
  programGateArtifactProbeMarker,
  programGateArtifactProbeReleaseEnvironmentVariable,
  waitForProgramGateArtifactProbeRelease,
  writeProgramGateArtifactProbeMarker,
} from "./program-gate.js"
export { createNodeSettingsSectionReader } from "./settings-section-reader.js"
export type { NodeSettingsSectionStore } from "./settings-section-store.js"
export { createNodeSettingsSectionStore } from "./settings-section-store.js"
export {
  isStorageArtifactProbe,
  runStorageArtifactProbe,
} from "./storage-artifact-probe.js"
export { createNodeTokenizerPort } from "./tokenizer-port.js"
export type {
  NodeWindowState,
  NodeWindowStateStore,
} from "./window-state-store.js"
export {
  createNodeWindowStateStore,
  defaultNodeWindowState,
} from "./window-state-store.js"
