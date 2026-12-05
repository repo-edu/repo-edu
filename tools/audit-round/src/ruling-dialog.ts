import { execa } from "execa"
import type { WaitingRuling } from "./ruling-wait.js"

/**
 * Shows a ruling's message in a window that stays until the user closes it or
 * the signal ends the wait. It resolves once the window is gone, with null, or
 * with the reason it could not show.
 */
export type RulingDialog = (
  message: string,
  signal: AbortSignal,
) => Promise<string | null>

/**
 * The notice and dialog share the chat command for each app.
 */
export function rulingCommandsText(target: string): string {
  return [
    "In a chat on the Repo Edu or plan checkout, type:",
    `Claude: /ruling ${target}`,
    `Codex: $ruling ${target}`,
    `Antigravity: /ruling ${target}`,
  ].join("\n")
}

/** The dialog's message: the round or step, then the commands to type. */
export function rulingDialogText(ruling: WaitingRuling): string {
  return `${ruling.title}\n\n${rulingCommandsText(ruling.target)}`
}

/**
 * The macOS ruling dialog. `display dialog` draws a wider window than
 * `display alert`, so a file path in the title breaks across fewer lines. The
 * message and title travel as script arguments, so no text needs AppleScript
 * quoting.
 */
export const macRulingDialog: RulingDialog = async (message, signal) => {
  const result = await execa(
    "osascript",
    [
      "-e",
      "on run argv",
      "-e",
      'display dialog (item 1 of argv) with title (item 2 of argv) with icon caution buttons {"OK"} default button "OK"',
      "-e",
      "end run",
      message,
      "Audit round needs your ruling",
    ],
    { reject: false, cancelSignal: signal },
  )
  if (!result.failed || result.isCanceled) return null
  const stderr = result.stderr.trim()
  const reason = stderr.length > 0 ? stderr : String(result.shortMessage)
  return reason.split("\n", 1)[0] ?? reason
}
