import assert from "node:assert/strict"
import { it } from "node:test"
import React from "react"
import { SessionControllerProvider } from "../session/session-controller-context.js"
import {
  deferred,
  makeCourse,
  makeSettings,
  resetStores,
  startController,
  testSessionStart,
  workflowClient,
} from "./session-controller.test-support.js"
import {
  flush,
  installRemoteRequestDom,
} from "./session-remote-request.test-support.js"

it("Escape cannot dismiss a dialog while a command is admitted", {
  timeout: 10000,
}, async (t) => {
  const dom = await installRemoteRequestDom()
  const { window, createRoot, Dialog, DialogContent, DialogTitle } = dom
  resetStores()
  const controller = startController({
    workflowClient: workflowClient(async (id) => {
      if (id === "course.list") return [makeCourse("course")]
      if (id === "settings.loadApp") return makeSettings()
      assert.fail(id)
    }),
  })
  await controller.waitForIdle()
  const container = window.document.createElement("div")
  window.document.body.appendChild(container)
  const root = createRoot(container as unknown as HTMLElement)
  const release = deferred<void>()
  t.after(async () => {
    await React.act(async () => {
      release.resolve()
      await controller.waitForIdle()
      root.unmount()
    })
    controller.dispose()
    container.remove()
    await dom.uninstall()
  })
  let dismissals = 0
  await React.act(async () => {
    root.render(
      <SessionControllerProvider controller={controller}>
        <Dialog defaultOpen onOpenChange={() => dismissals++}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Import Git Usernames</DialogTitle>
            <button type="button">Import</button>
          </DialogContent>
        </Dialog>
      </SessionControllerProvider>,
    )
    await flush()
  })
  const dialog = window.document.querySelector('[role="dialog"]')
  assert.ok(dialog)
  const input = dialog.querySelector("button")
  assert.ok(input)
  const pressEscape = () => {
    const event = new window.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(event)
    return event
  }
  let running: Promise<unknown> | undefined
  await React.act(async () => {
    running = controller.operations.execute(
      testSessionStart("analysisRun"),
      "gitUsernames.import",
      async () => {
        await release.promise
      },
    )
    // Admission must take effect before React has rendered the freeze.
    assert.equal(pressEscape().defaultPrevented, true)
    assert.equal(dismissals, 0)
  })
  assert.ok(window.document.querySelector("[data-session-input-frozen]"))
  assert.equal(pressEscape().defaultPrevented, true)
  assert.equal(dismissals, 0)
  assert.equal(window.document.querySelector('[role="dialog"]'), dialog)
  await React.act(async () => {
    release.resolve()
    await running
    await controller.waitForIdle()
  })
  await React.act(async () => {
    pressEscape()
    await flush()
  })
  assert.equal(dismissals, 1)
  assert.equal(window.document.querySelector('[role="dialog"]'), null)
})
