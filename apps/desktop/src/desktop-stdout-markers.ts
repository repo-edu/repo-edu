import { performance } from "node:perf_hooks"
import { app, type BrowserWindow } from "electron"

const startupMarker = "repo-edu-desktop-cold-start"
const trpcMarker = "repo-edu-desktop-trpc"

/** Reports the renderer's validation marker on stdout, then quits. */
export function watchTrpcValidationMarker(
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
export function reportStartupOnLoad(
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
