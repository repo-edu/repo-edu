import os from "node:os"
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  shell,
} from "electron"
import {
  checkForUpdatesNow,
  downloadUpdate,
  getAutoUpdaterState,
} from "./auto-updater"
import { closeRequest, desktopAppName } from "./desktop-composition"
import { createDesktopMenuTemplate } from "./desktop-menu"
import type { HostAdmission } from "./host-admission"
import { updateRestartRefusedMessage } from "./renderer-host-bridge"

const docsWebsiteUrl = "https://repo-edu.github.io/repo-edu/"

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

export function installApplicationMenu(admission: HostAdmission) {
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
