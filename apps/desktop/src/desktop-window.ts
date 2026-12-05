import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { HostAdmissionRefusedError } from "@repo-edu/application-contract"
import {
  app,
  BrowserWindow,
  ipcMain,
  MessageChannelMain,
  nativeTheme,
} from "electron"
import { downloadUpdate } from "./auto-updater"
import { loadDesktopBootstrap } from "./desktop-bootstrap"
import {
  closeRequest,
  type DesktopComposition,
  desktopAppName,
} from "./desktop-composition"
import { installDesktopEntryGateway } from "./desktop-entry-gateway"
import {
  reportStartupOnLoad,
  watchTrpcValidationMarker,
} from "./desktop-stdout-markers"
import type { DesktopDirectMessage } from "./desktop-wire"
import type { HostAdmission } from "./host-admission"
import {
  createDesktopWorkflowRegistry,
  createDesktopWorkflowRouter,
} from "./trpc"
import { saveDesktopWindowState } from "./window-state-store"

export async function createWindow(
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
