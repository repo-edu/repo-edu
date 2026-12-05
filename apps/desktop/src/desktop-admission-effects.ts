import { writeSync } from "node:fs"
import { inspect } from "node:util"
import { app, BrowserWindow, dialog } from "electron"
import { quitAndInstall } from "./auto-updater"
import {
  type DesktopComposition,
  type DesktopOpened,
  desktopAppName,
} from "./desktop-composition"
import { endDesktopHost } from "./desktop-terminal"
import type { HostAdmissionHostEffect } from "./host-admission-model"
import { settleCancelledPreparation } from "./host-command-settlement"

type AdmissionEffectInputs = Pick<
  DesktopComposition,
  | "admission"
  | "childProcessLifetimeController"
  | "opened"
  | "isTRPCValidationMode"
>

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

function desktopErrorText(error: unknown): string {
  return inspect(error, { colors: false, depth: 6 })
}

export function performAdmissionEffect(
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
