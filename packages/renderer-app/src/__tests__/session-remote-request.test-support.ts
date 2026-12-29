import { Window } from "happy-dom"

export const flush = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))

export async function installRemoteRequestDom() {
  const window = new Window()
  window.document.documentElement.style.setProperty("--foreground", "#1f1f1f")
  const globals = {
    window,
    document: window.document,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLFormElement: window.HTMLFormElement,
    DocumentFragment: window.DocumentFragment,
    Event: window.Event,
    EventTarget: window.EventTarget,
    Node: window.Node,
    NodeFilter: window.NodeFilter,
    MutationObserver: window.MutationObserver,
    CustomEvent: window.CustomEvent,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  // Radix checks DOM availability at import time.
  const { createRoot } = await import("react-dom/client")
  const { Dialog, DialogContent, DialogTitle } = await import("@repo-edu/ui")
  const { StudentSyncDialog } = await import(
    "../components/dialogs/StudentSyncDialog.js"
  )
  const { ConnectLmsGroupSetDialog } = await import(
    "../components/dialogs/ConnectLmsGroupSetDialog.js"
  )
  const { CloneAllRepositoriesPanel } = await import(
    "../components/tabs/groups-assignments/GroupSetGroupsTable/CloneAllRepositoriesPanel.js"
  )
  return {
    window,
    createRoot,
    Dialog,
    DialogContent,
    DialogTitle,
    StudentSyncDialog,
    ConnectLmsGroupSetDialog,
    CloneAllRepositoriesPanel,
    // Each test calls this last in its own after hook. Node runs a test's
    // after hooks in the order they were added, so a hook added here would
    // close the window before the test unmounts its root.
    async uninstall() {
      await window.happyDOM.close()
      for (const key of Object.keys(globals)) {
        const descriptor = descriptors[key]
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
    },
  }
}
