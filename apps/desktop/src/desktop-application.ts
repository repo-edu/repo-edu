import { writeSync } from "node:fs"
import os from "node:os"
import { delimiter, dirname, join } from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath, pathToFileURL } from "node:url"
import { inspect } from "node:util"
import { HostAdmissionRefusedError } from "@repo-edu/application-contract"
import {
  defaultAppCredentials,
  defaultAppPreferences,
  type PersistedAppCredentials,
} from "@repo-edu/domain/settings"
import {
  claimProgramGate,
  createCourseStore,
  createNodeFileSystemPort,
  createNodeGitCommandPort,
  createNodeHttpPort,
  createNodeLlmPort,
  createNodeLlmTextClient,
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
import type { ChildProcessLifetimeController } from "@repo-edu/host-node/child-process-lifetime"
import type { ExaminationArchiveDatabaseHandle } from "@repo-edu/host-node/examination-archive"
import type { NodeCodexSdkHostCommand } from "@repo-edu/host-node/llm"
import { createWindowsChildProcessLifetimeAdapter } from "@repo-edu/host-node/windows-child-lifetime"
import type {
  LlmPort,
  LlmRunRequest,
  LlmRunResult,
  LlmStreamEvent,
} from "@repo-edu/host-runtime-contract"
import type {
  LlmRuntimeConfig,
  LlmTextClient,
} from "@repo-edu/integrations-llm-contract"
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  MessageChannelMain,
  nativeTheme,
  shell,
} from "electron"
import {
  checkForUpdatesNow,
  downloadUpdate,
  getAutoUpdaterState,
  initAutoUpdater,
  onAutoUpdaterStateChange,
  quitAndInstall,
} from "./auto-updater"
import {
  isChildLifetimeArtifactProbe,
  runChildLifetimeArtifactProbe,
} from "./child-lifetime-artifact-probe"
import { createDesktopChildProcessLifetimeController } from "./child-process-lifetime"
import { resolveUnpackedCodexBinaryPath } from "./codex-binary"
import { createDesktopCodexSdkHostCommand } from "./codex-sdk-host-command"
import { loadDesktopBootstrap } from "./desktop-bootstrap"
import { installDesktopEntryGateway } from "./desktop-entry-gateway"
import {
  createDesktopHostEnvironment,
  type DesktopHostEnvironment,
} from "./desktop-host"
import { createDesktopMenuTemplate } from "./desktop-menu"
import { installDesktopSessionLifetime } from "./desktop-session-lifetime"
import { endDesktopHost, isDesktopEnding } from "./desktop-terminal"
import { installDesktopTerminalSources } from "./desktop-terminal-sources"
import type { DesktopDirectMessage } from "./desktop-wire"
import { HostAdmission } from "./host-admission"
import type {
  HostAdmissionHostEffect,
  HostRequest,
} from "./host-admission-model"
import { settleCancelledPreparation } from "./host-command-settlement"
import { desktopLlmRuntimeConfigFromSettings } from "./llm-runtime-config"
import { updateRestartRefusedMessage } from "./renderer-host-bridge"
import { createDesktopAppSettingsStore } from "./settings-store"
import {
  createDesktopWorkflowRegistry,
  createDesktopWorkflowRouter,
  type DesktopRouterPorts,
} from "./trpc"
import { saveDesktopWindowState } from "./window-state-store"
import {
  resolveDevelopmentWindowsChildLifetimeRuntime,
  resolvePackagedWindowsChildLifetimeRuntime,
} from "./windows-child-lifetime-runtime"

const desktopAppName = "Repo Edu"
const startupMarker = "repo-edu-desktop-cold-start"
const trpcMarker = "repo-edu-desktop-trpc"
const docsWebsiteUrl = "https://repo-edu.github.io/repo-edu/"

type DesktopEntryGateway = ReturnType<typeof installDesktopEntryGateway>

/**
 * What exists only once startup has opened it. The installer creates the one
 * record, window creation fills it and the admission effects use and close it.
 */
type DesktopOpened = {
  gateway: DesktopEntryGateway | null
  examinationArchiveHandle: ExaminationArchiveDatabaseHandle | null
  examinationArchiveClosed: boolean
}

/** The parts the installer builds once. Each later step names the ones it reads. */
type DesktopComposition = {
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

type AdmissionEffectInputs = Pick<
  DesktopComposition,
  | "admission"
  | "childProcessLifetimeController"
  | "opened"
  | "isTRPCValidationMode"
>

type LlmConnectionDraft = {
  provider: "claude" | "codex"
  authMode: "subscription" | "api"
  apiKey: string
  maxTokens?: number
}

type DesktopLlmInputs = {
  readonly childProcessLifetimeController: ChildProcessLifetimeController
  readonly codexSdkHostCommand: NodeCodexSdkHostCommand
  readonly packagedCodexBinaryPath: string | undefined
}

type DesktopLlm = ReturnType<typeof createDesktopLlm>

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

async function createWindow(
  composition: DesktopComposition,
  storageRootPath: string,
  validationCourseId: string,
): Promise<BrowserWindow | null> {
  const {
    admission,
    currentDir,
    desktopHost,
    llm,
    opened,
    isMeasureMode,
    isTRPCValidationMode,
  } = composition
  const isMac = process.platform === "darwin"
  const bootstrap = await loadDesktopBootstrap(
    storageRootPath,
    admission,
  ).catch((error): null => {
    if (admission.getSnapshot().phase !== "starting") return null
    throw error
  })
  if (!bootstrap) return null
  const {
    appSettingsStore,
    settings,
    courseStore,
    windowStateStore,
    windowState,
    archiveHandle,
    examinationArchive,
  } = bootstrap
  if (admission.getSnapshot().phase !== "starting") {
    archiveHandle.close()
    return null
  }
  opened.examinationArchiveHandle = archiveHandle

  const mainWindow = new BrowserWindow({
    width: windowState.width,
    height: windowState.height,
    show: !(isMeasureMode || isTRPCValidationMode),
    title: desktopAppName,
    backgroundColor: "#f5f5f5",
    ...(isMac
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {}),
    webPreferences: {
      contextIsolation: true,
      preload: resolvePreloadPath(currentDir),
      sandbox: true,
      devTools: !app.isPackaged,
    },
  })

  composition.terminalSources.observeRenderer(mainWindow.webContents)
  let resizeTimer: ReturnType<typeof setTimeout> | null = null
  mainWindow.on("resize", () => {
    if (resizeTimer) clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      saveDesktopWindowState(windowStateStore, mainWindow.getSize())
    }, 300)
  })

  mainWindow.on("close", (event) => {
    if (admission.getSnapshot().phase === "closing.installing") return
    event.preventDefault()
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = null
    }
    saveDesktopWindowState(windowStateStore, mainWindow.getSize())
    admission.dispatch({
      type: "host-start",
      source: "window-close",
      request: closeRequest(),
    })
  })

  llm.rebuild(settings.credentials)
  const desktopWorkflows = createDesktopWorkflowRegistry({
    ...composition.workflowPorts,
    courseStore,
    appSettingsStore,
    userFile: desktopHost.userFilePort,
    llm: llm.port,
    examinationArchive,
    initialSettingsLoadResult: settings,
    onAppCredentialsSaved: llm.rebuildIfCredentialsChanged,
    createDraftLlmTextClient: llm.createDraftTextClient,
  })
  const gateway = installDesktopEntryGateway({
    createRequestChannel: () => new MessageChannelMain(),
    ipc: ipcMain,
    window: mainWindow,
    rendererUrl: resolveRendererUrl({
      currentDir,
      isTRPCValidationMode,
      validationCourseId,
    }),
    router: createDesktopWorkflowRouter(desktopWorkflows),
    handlers: desktopWorkflows,
    admission,
    direct: (message) =>
      runRendererHostAction(mainWindow, message, composition),
  })
  opened.gateway = gateway
  mainWindow.once("closed", () => {
    opened.gateway?.dispose()
    opened.gateway = null
  })

  if (isTRPCValidationMode) {
    watchTrpcValidationMarker(mainWindow, composition.trpcValidationTimeoutMs)
  }

  if (isMeasureMode) {
    reportStartupOnLoad(mainWindow, composition.startupStartedAt)
  }

  await gateway.loadRenderer()

  return mainWindow
}

function resolvePreloadPath(currentDir: string) {
  return join(currentDir, "../preload/preload.cjs")
}

function resolveRendererUrl(options: {
  currentDir: string
  isTRPCValidationMode: boolean
  validationCourseId: string
}) {
  const baseUrl =
    process.env.ELECTRON_RENDERER_URL ??
    pathToFileURL(join(options.currentDir, "../renderer/index.html")).toString()
  const url = new URL(baseUrl)

  if (options.isTRPCValidationMode) {
    url.searchParams.set("mode", "validate-trpc")
    url.searchParams.set("courseId", options.validationCourseId)
  }

  return url.toString()
}

function runRendererHostAction(
  parent: BrowserWindow,
  message: DesktopDirectMessage,
  {
    admission,
    desktopHost,
  }: Pick<DesktopComposition, "admission" | "desktopHost">,
) {
  switch (message.action) {
    case "pickUserFile":
      admission.admitShell(message.action)
      return desktopHost.pickUserFile(parent, message.input)
    case "pickSaveTarget":
      admission.admitShell(message.action)
      return desktopHost.pickSaveTarget(parent, message.input)
    case "pickDirectory":
      admission.admitShell(message.action)
      return desktopHost.pickDirectory(parent, message.input)
    case "setNativeTheme":
      admission.admitShell(message.action)
      nativeTheme.themeSource = message.input
      return
    case "downloadUpdate":
      admission.admitShell(message.action)
      return downloadUpdate()
    case "quitAndInstall":
      if (requestUpdateRestart(admission) !== "accepted") {
        throw new HostAdmissionRefusedError()
      }
      return
    case "bootstrapReady": {
      const decision = admission.dispatch({ type: "bootstrap-acknowledged" })
      if (decision !== "accepted" && decision !== "ignored") {
        throw new Error("The desktop could not accept bootstrap readiness.")
      }
      return
    }
  }
  message satisfies never
}

function requestUpdateRestart(admission: HostAdmission) {
  return admission.dispatch({
    type: "update-restart",
    request: closeRequest(),
  })
}

/** Reports the renderer's validation marker on stdout, then quits. */
function watchTrpcValidationMarker(
  mainWindow: BrowserWindow,
  timeoutMs: number,
): void {
  let validationSettled = false

  const validationPoll = setInterval(() => {
    void mainWindow.webContents
      .executeJavaScript(
        "document.querySelector('#repo-edu-trpc-marker')?.textContent ?? ''",
        true,
      )
      .then((markerText) => {
        if (
          typeof markerText === "string" &&
          markerText &&
          !validationSettled
        ) {
          validationSettled = true
          handleValidationMarker(markerText)
        }
      })
      .catch(() => {
        // Ignore validation polling errors during early page startup.
      })
  }, 50)

  const validationTimeout = setTimeout(() => {
    if (validationSettled) {
      return
    }

    validationSettled = true

    void mainWindow.webContents
      .executeJavaScript(
        "document.querySelector('#app')?.textContent ?? ''",
        true,
      )
      .then((textContent) => {
        process.stdout.write(
          `${JSON.stringify({
            marker: trpcMarker,
            timeout: true,
            textContent,
          })}\n`,
        )
      })
      .finally(() => {
        app.quit()
      })
  }, timeoutMs)

  mainWindow.on("closed", () => {
    clearInterval(validationPoll)
    clearTimeout(validationTimeout)
  })
}

function handleValidationMarker(message: string) {
  try {
    const parsed = JSON.parse(message)

    if (parsed.marker !== trpcMarker) {
      return
    }

    process.stdout.write(`${JSON.stringify(parsed)}\n`)
    setTimeout(() => {
      app.quit()
    }, 50)
  } catch {
    // Ignore unrelated renderer markers.
  }
}

/** Reports the cold-start time on stdout once the renderer has loaded, then quits. */
function reportStartupOnLoad(
  mainWindow: BrowserWindow,
  startupStartedAt: number,
): void {
  mainWindow.webContents.once("did-finish-load", () => {
    const didFinishLoadMs = Number(
      (performance.now() - startupStartedAt).toFixed(2),
    )

    process.stdout.write(
      `${JSON.stringify({
        marker: startupMarker,
        didFinishLoadMs,
      })}\n`,
    )

    setTimeout(() => {
      app.quit()
    }, 50)
  })
}

function performAdmissionEffect(
  effect: HostAdmissionHostEffect,
  inputs: AdmissionEffectInputs,
): void {
  const { admission, opened } = inputs
  switch (effect.type) {
    case "report-terminal":
      writeSync(2, `[desktop] terminal ${desktopErrorText(effect.error)}\n`)
      return
    case "install-update":
      quitAndInstall()
      return
    case "exit-failed":
      app.exit(1)
      return
    case "disable-input":
      disableInput()
      return
    case "settle-cancelled-preparation":
      if (opened.gateway)
        settleCancelledPreparation(
          effect.request,
          admission,
          opened.gateway.requests,
        )
      return
    case "release-command":
      opened.gateway?.requests.release(effect.request)
      return
    case "prepare-close": {
      const mainWindow = BrowserWindow.getAllWindows()[0]
      if (!mainWindow || inputs.isTRPCValidationMode) {
        admission.dispatch({ type: "close-ready", request: effect.request })
        return
      }
      if (!opened.gateway) {
        admission.terminal(
          new Error("The interactive desktop has no entry gateway."),
        )
        return
      }
      opened.gateway.prepareClose(effect.request)
      return
    }
    case "end-host":
      void endDesktopHost({
        reason: effect.reason,
        controller: inputs.childProcessLifetimeController,
        snapshot: admission.getSnapshot,
        closeStorage: () => closeExaminationArchiveDatabase(opened),
        warn: (message) =>
          dialog.showErrorBox(
            `${desktopAppName} could not confirm shutdown`,
            message,
          ),
        report: (error) => {
          process.stderr.write(
            `[desktop] shutdown-failed ${desktopErrorText(error)}\n`,
          )
        },
        exit: (code) => app.exit(code),
        installUpdate: () => {
          admission.dispatch({ type: "update-ending-confirmed" })
        },
      })
      return
    default:
      effect satisfies never
  }
}

function closeRequest(): HostRequest {
  return { cancel() {} }
}

function disableInput(): void {
  for (const window of BrowserWindow.getAllWindows()) window.setEnabled(false)
}

function closeExaminationArchiveDatabase(opened: DesktopOpened): void {
  if (opened.examinationArchiveClosed) return
  opened.examinationArchiveClosed = true
  const handle = opened.examinationArchiveHandle
  if (!handle) return
  try {
    handle.close()
  } catch {
    // Best-effort — WAL durability survives close failures.
  }
  opened.examinationArchiveHandle = null
}

/**
 * Owns the active LLM adapter behind one stable port. The adapter is rebuilt
 * whenever the active LLM connection or its credentials change so a settings
 * save reaches the next workflow invocation without recreating the tRPC router.
 */
function createDesktopLlm(inputs: DesktopLlmInputs) {
  const {
    childProcessLifetimeController,
    codexSdkHostCommand,
    packagedCodexBinaryPath,
  } = inputs
  let activePort: LlmPort = createNodeLlmPort(
    childProcessLifetimeController,
    undefined,
    { codexSdkHost: codexSdkHostCommand },
  )
  let activeCredentialsKey = llmCredentialsSubsetKey(defaultAppCredentials)

  const port: LlmPort = {
    run(request: LlmRunRequest): Promise<LlmRunResult> {
      return activePort.run(request)
    },
    stream(request: LlmRunRequest): AsyncIterable<LlmStreamEvent> {
      return activePort.stream(request)
    },
  }

  function rebuild(settings: PersistedAppCredentials | null): void {
    // The Codex binary path is a host constant the SDK needs in packaged builds,
    // so seed the port even when no credentials loaded: absent credentials
    // resolve to no active connection and contribute only the host carrier.
    const resolved = settings ?? defaultAppCredentials
    activeCredentialsKey = llmCredentialsSubsetKey(resolved)
    activePort = createNodeLlmPort(
      childProcessLifetimeController,
      desktopLlmRuntimeConfigFromSettings(resolved, {
        codexBinaryPath: packagedCodexBinaryPath,
      }),
      { codexSdkHost: codexSdkHostCommand },
    )
  }

  // Credential saves rebuild the port only when the LLM subset changes, so an
  // LMS or Git connection edit does not churn the provider SDK clients.
  function rebuildIfCredentialsChanged(
    credentials: PersistedAppCredentials,
  ): void {
    if (llmCredentialsSubsetKey(credentials) === activeCredentialsKey) {
      return
    }
    rebuild(credentials)
  }

  function createDraftTextClient(draft: LlmConnectionDraft): LlmTextClient {
    return createNodeLlmTextClient(
      childProcessLifetimeController,
      configForDraft(draft, packagedCodexBinaryPath),
      { codexSdkHost: codexSdkHostCommand },
    )
  }

  return { port, rebuild, rebuildIfCredentialsChanged, createDraftTextClient }
}

function configForDraft(
  draft: LlmConnectionDraft,
  packagedCodexBinaryPath: string | undefined,
): LlmRuntimeConfig {
  const providerConfig =
    draft.authMode === "subscription"
      ? { authMode: draft.authMode }
      : { authMode: draft.authMode, apiKey: draft.apiKey }
  if (draft.provider === "claude") {
    return {
      claude:
        draft.authMode === "api"
          ? {
              ...providerConfig,
              maxTokens: draft.maxTokens,
            }
          : providerConfig,
    }
  }
  return { codex: { ...providerConfig, binaryPath: packagedCodexBinaryPath } }
}

// Identifies the LLM-relevant credential subset (connection records and the
// active LLM id). The port always carries the host Codex binary carrier, so
// only a change to this subset can alter the resolved runtime config.
function llmCredentialsSubsetKey(credentials: PersistedAppCredentials): string {
  return JSON.stringify({
    activeLlmConnectionId: credentials.activeLlmConnectionId,
    llmConnections: credentials.llmConnections,
  })
}

function buildUpdateMenuItems(
  admission: HostAdmission,
): MenuItemConstructorOptions[] {
  const updaterState = getAutoUpdaterState()
  const checkLabel = !updaterState.supported
    ? "Check for Updates... (Packaged builds only)"
    : !updaterState.initialized
      ? "Check for Updates... (Initializing)"
      : updaterState.checking
        ? "Checking for Updates..."
        : "Check for Updates..."
  const downloadLabel = updaterState.downloading
    ? "Downloading Update..."
    : updaterState.availableVersion
      ? `Download Update ${updaterState.availableVersion}`
      : "Download Update"

  const starts = {
    check: {
      label: checkLabel,
      enabled:
        updaterState.supported &&
        updaterState.initialized &&
        !updaterState.checking,
      click: () => {
        void checkForUpdatesNow({ manual: true })
      },
    },
    download: {
      label: downloadLabel,
      enabled:
        updaterState.supported &&
        updaterState.initialized &&
        updaterState.updateAvailable &&
        !updaterState.downloading,
      click: () => {
        void downloadUpdate()
      },
    },
    restart: {
      label: "Install Update and Restart",
      enabled:
        updaterState.supported &&
        updaterState.initialized &&
        updaterState.updateDownloaded,
      click: () => {
        const decision = admission.dispatch({
          type: "host-start",
          source: "menu-update-restart",
          request: closeRequest(),
        })
        if (decision !== "accepted") {
          dialog.showMessageBoxSync({
            type: "info",
            title: "Update restart unavailable",
            message: updateRestartRefusedMessage,
            buttons: ["OK"],
          })
        }
      },
    },
  }
  const items: MenuItemConstructorOptions[] = Object.values(starts)

  if (updaterState.errorMessage) {
    items.push(
      { type: "separator" },
      {
        label: `Update Error: ${updaterState.errorMessage}`,
        enabled: false,
      },
    )
  }

  return items
}

async function showAboutDialog() {
  const version = app.getVersion()
  const runtime = app.isPackaged ? "Packaged build" : "Development build"
  const detail = [
    `Version: ${version}`,
    `Electron: ${process.versions.electron}`,
    `Chrome: ${process.versions.chrome}`,
    `Node.js: ${process.versions.node}`,
    `OS: ${os.type()} ${os.arch()} ${os.release()}`,
    `Runtime: ${runtime}`,
  ].join("\n")

  const options = {
    type: "info" as const,
    title: `About ${desktopAppName}`,
    message: `${desktopAppName}`,
    detail,
    buttons: ["OK"],
    defaultId: 0,
  }
  const parent = BrowserWindow.getFocusedWindow()
  if (parent) {
    await dialog.showMessageBox(parent, options)
  } else {
    await dialog.showMessageBox(options)
  }
}

function installApplicationMenu(admission: HostAdmission) {
  const template = createDesktopMenuTemplate({
    isMac: process.platform === "darwin",
    appName: desktopAppName,
    updateItems: buildUpdateMenuItems(admission),
    documentation: () => {
      void shell.openExternal(docsWebsiteUrl)
    },
    about: () => {
      void showAboutDialog()
    },
    close: () => {
      admission.dispatch({
        type: "host-start",
        source: "menu-close",
        request: closeRequest(),
      })
    },
    quit: () => {
      admission.dispatch({
        type: "host-start",
        source: "menu-quit",
        request: closeRequest(),
      })
    },
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function desktopErrorText(error: unknown): string {
  return inspect(error, { colors: false, depth: 6 })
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
