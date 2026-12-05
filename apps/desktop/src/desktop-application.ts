import { delimiter, dirname } from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"
import { defaultAppPreferences } from "@repo-edu/domain/settings"
import {
  claimProgramGate,
  createCourseStore,
  createNodeFileSystemPort,
  createNodeGitCommandPort,
  createNodeHttpPort,
  createNodeProcessPort,
  createNodeTokenizerPort,
  isProgramGateArtifactProbe,
  isStorageArtifactProbe,
  type ProgramGateClaim,
  programConflictMessage,
  resolveRepoEduAppDataRoot,
  runStorageArtifactProbe,
  waitForProgramGateArtifactProbeRelease,
  writeProgramGateArtifactProbeMarker,
} from "@repo-edu/host-node"
import { createWindowsChildProcessLifetimeAdapter } from "@repo-edu/host-node/windows-child-lifetime"
import { app, BrowserWindow, dialog } from "electron"
import { initAutoUpdater, onAutoUpdaterStateChange } from "./auto-updater"
import {
  isChildLifetimeArtifactProbe,
  runChildLifetimeArtifactProbe,
} from "./child-lifetime-artifact-probe"
import { createDesktopChildProcessLifetimeController } from "./child-process-lifetime"
import { resolveUnpackedCodexBinaryPath } from "./codex-binary"
import { createDesktopCodexSdkHostCommand } from "./codex-sdk-host-command"
import { performAdmissionEffect } from "./desktop-admission-effects"
import { installApplicationMenu } from "./desktop-application-menu"
import {
  closeRequest,
  type DesktopComposition,
  type DesktopOpened,
  desktopAppName,
} from "./desktop-composition"
import { createDesktopHostEnvironment } from "./desktop-host"
import { createDesktopLlm } from "./desktop-llm"
import { installDesktopSessionLifetime } from "./desktop-session-lifetime"
import { isDesktopEnding } from "./desktop-terminal"
import { installDesktopTerminalSources } from "./desktop-terminal-sources"
import { createWindow } from "./desktop-window"
import { HostAdmission } from "./host-admission"
import { createDesktopAppSettingsStore } from "./settings-store"
import {
  resolveDevelopmentWindowsChildLifetimeRuntime,
  resolvePackagedWindowsChildLifetimeRuntime,
} from "./windows-child-lifetime-runtime"

/** Performs all pre-ready installation synchronously; importing this module starts nothing. */
export function installDesktopApplication(): void {
  // Every switch must precede both exclusion mechanisms and Electron readiness.
  if (process.platform === "linux") {
    // Repo Edu does not use safeStorage or the Linux login keyring.
    app.commandLine.appendSwitch("password-store", "basic")
  }
  if (!app.requestSingleInstanceLock()) {
    app.exit(0)
    return
  }

  const startupStartedAt = performance.now()
  const isMeasureMode = process.env.REPO_EDU_DESKTOP_MEASURE === "1"
  const isTRPCValidationMode =
    process.env.REPO_EDU_DESKTOP_VALIDATE_TRPC === "1"
  const trpcValidationTimeoutMs = readPositiveIntegerEnv(
    "REPO_EDU_DESKTOP_VALIDATE_TRPC_TIMEOUT_MS",
    10_000,
  )

  const currentDir = dirname(fileURLToPath(import.meta.url))
  const codexSdkHostCommand = createDesktopCodexSdkHostCommand({
    currentDir,
    executablePath: process.execPath,
  })
  const desktopHost = createDesktopHostEnvironment()
  const childProcessLifetimeController =
    createDesktopChildProcessLifetimeController({
      appName: desktopAppName,
      showWarning: (title, message) => {
        // Shutdown presents one fatal warning from the controller's ending.
        if (isDesktopEnding(admission.getSnapshot())) return
        dialog.showMessageBoxSync({
          buttons: ["OK"],
          message,
          title,
          type: "warning",
        })
      },
      writeStderr: (message) => process.stderr.write(message),
      windowsAdapter:
        process.platform === "win32"
          ? createWindowsChildProcessLifetimeAdapter(
              app.isPackaged
                ? resolvePackagedWindowsChildLifetimeRuntime(
                    process.resourcesPath,
                    process.execPath,
                  )
                : resolveDevelopmentWindowsChildLifetimeRuntime(
                    currentDir,
                    process.execPath,
                  ),
            )
          : undefined,
    })
  const workflowPorts = {
    http: createNodeHttpPort(),
    gitCommand: createNodeGitCommandPort(
      createNodeProcessPort(childProcessLifetimeController),
    ),
    fileSystem: createNodeFileSystemPort(),
    tokenizer: createNodeTokenizerPort(),
  }
  const llm = createDesktopLlm({
    childProcessLifetimeController,
    codexSdkHostCommand,
    // Packaged builds need an explicit Codex binary path: the SDK otherwise
    // resolves a non-spawnable `app.asar` path. In development the SDK resolves the
    // binary from node_modules directly, so no override is needed.
    packagedCodexBinaryPath: app.isPackaged
      ? resolveUnpackedCodexBinaryPath(process.resourcesPath)
      : undefined,
  })
  const opened: DesktopOpened = {
    gateway: null,
    examinationArchiveHandle: null,
    examinationArchiveClosed: false,
  }
  const admission: HostAdmission = new HostAdmission((effect) =>
    performAdmissionEffect(effect, {
      admission,
      childProcessLifetimeController,
      opened,
      isTRPCValidationMode,
    }),
  )
  const terminalSources = installDesktopTerminalSources({
    app,
    process,
    terminal: admission.terminal,
  })
  const composition: DesktopComposition = {
    admission,
    childProcessLifetimeController,
    codexSdkHostCommand,
    currentDir,
    desktopHost,
    llm,
    opened,
    terminalSources,
    workflowPorts,
    isMeasureMode,
    isTRPCValidationMode,
    trpcValidationTimeoutMs,
    startupStartedAt,
  }

  app.setName(desktopAppName)
  installDesktopSessionLifetime({
    app,
    getWindow: () => BrowserWindow.getAllWindows()[0],
    close: () => app.quit(),
  })
  app.on("before-quit", (event) => {
    if (admission.getSnapshot().phase === "closing.installing") return
    event.preventDefault()
    admission.dispatch({
      type: "host-start",
      source: "application-quit",
      request: closeRequest(),
    })
  })

  // Register readiness without keeping Electron's entry import pending.
  const ready = app.whenReady()
  void bootstrapDesktop(composition, ready).catch(admission.terminal)
}

async function bootstrapDesktop(
  composition: DesktopComposition,
  ready: Promise<void>,
): Promise<void> {
  const { admission, childProcessLifetimeController, codexSdkHostCommand } =
    composition
  if (
    [
      isProgramGateArtifactProbe(),
      isChildLifetimeArtifactProbe(),
      isStorageArtifactProbe(),
    ].filter(Boolean).length > 1
  ) {
    throw new Error("Only one desktop artifact probe may run at a time.")
  }
  if (isChildLifetimeArtifactProbe()) {
    await runChildLifetimeArtifactProbe({
      childProcessLifetimeController,
      codexSdkHostCommand,
      resourcesPath: process.resourcesPath,
      executablePath: process.execPath,
      isPackaged: app.isPackaged,
    })
    app.exit(0)
    return
  }

  const artifactProbe = isProgramGateArtifactProbe()
  let storageRootPath: string
  let claim: ProgramGateClaim
  let claimStartedAt = 0
  try {
    storageRootPath = resolveStorageRootPath()
    claimStartedAt = performance.now()
    claim = await claimProgramGate(storageRootPath)
  } catch (error) {
    reportProgramGateFailure(
      `Program gate failed: ${desktopErrorMessage(error)}`,
    )
    return
  }
  const claimDurationMs = performance.now() - claimStartedAt

  if (claim.status === "busy") {
    if (artifactProbe) {
      await writeProgramGateArtifactProbeMarker("busy", claimDurationMs)
      process.stderr.write(`${programConflictMessage}\n`)
      app.exit(1)
      return
    }
    reportProgramGateFailure(programConflictMessage)
    return
  }

  // The listener retains the connection for the full process lifetime and
  // closes it only when no further product work can run.
  process.once("exit", claim.release)

  if (isStorageArtifactProbe()) {
    const settingsStore = createDesktopAppSettingsStore(storageRootPath)
    await runStorageArtifactProbe(
      createCourseStore(storageRootPath),
      async () => settingsStore.preferences.save(defaultAppPreferences),
    )
    app.exit(0)
    return
  }

  if (artifactProbe) {
    await writeProgramGateArtifactProbeMarker("held", claimDurationMs)
    await waitForProgramGateArtifactProbeRelease()
    app.exit(0)
    return
  }

  await ready
  if (admission.getSnapshot().phase === "starting")
    await startDesktop(composition, storageRootPath)
}

function reportProgramGateFailure(message: string): void {
  dialog.showErrorBox(`${desktopAppName} could not start`, message)
  app.exit(1)
}

function resolveStorageRootPath() {
  return resolveRepoEduAppDataRoot({
    platform: process.platform,
    platformAppDataDirectory: app.getPath("appData"),
  })
}

async function startDesktop(
  composition: DesktopComposition,
  storageRootPath: string,
): Promise<void> {
  const { admission, desktopHost } = composition
  onAutoUpdaterStateChange(() => {
    installApplicationMenu(admission)
  })

  const userFileQueue = parsePathQueue(
    process.env.REPO_EDU_TEST_USER_FILE_QUEUE,
  )
  for (const path of userFileQueue) {
    desktopHost.queueUserFilePath(path)
  }

  const saveTargetQueue = parsePathQueue(
    process.env.REPO_EDU_TEST_SAVE_TARGET_QUEUE,
  )
  for (const path of saveTargetQueue) {
    desktopHost.queueSaveTargetPath(path)
  }

  const validationCourseId =
    process.env.REPO_EDU_VALIDATION_COURSE_ID?.trim() ?? ""

  const mainWindow = await createWindow(
    composition,
    storageRootPath,
    validationCourseId,
  )
  if (mainWindow) {
    initAutoUpdater(mainWindow, (error) => {
      if (admission.getSnapshot().phase === "closing.installing") {
        admission.terminal(error)
      }
    })
  }
}

function parsePathQueue(value: string | undefined): string[] {
  const trimmed = value?.trim()
  if (!trimmed) {
    return []
  }

  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as unknown
    if (
      !Array.isArray(parsed) ||
      !parsed.every((entry) => typeof entry === "string")
    ) {
      throw new Error(
        "Path queue env vars must be JSON arrays of strings when JSON format is used.",
      )
    }
    return parsed
  }

  return trimmed
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

function desktopErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) {
    return fallback
  }

  const value = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`)
  }
  return value
}
