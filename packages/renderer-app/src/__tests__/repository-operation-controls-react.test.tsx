import assert from "node:assert/strict"
import { it } from "node:test"
import React from "react"
import {
  flush,
  mountCloneAll,
  typingPause,
} from "./repository-operation-controls.test-support.js"
import {
  deferred,
  testSessionStart,
} from "./session-controller.test-support.js"

it("lists only on Search and clones only matching results", {
  timeout: 5000,
}, async (t) => {
  const release = deferred<void>()
  const exportRelease = deferred<void>()
  const pending = deferred<void>()
  const first = {
    repositories: [{ name: "old", identifier: "old", archived: false }],
  }
  const second = {
    repositories: [{ name: "new", identifier: "new", archived: false }],
  }
  // Registered before the mount, so the held calls end before its teardown.
  t.after(() => {
    release.resolve()
    exportRelease.resolve()
  })
  const {
    window,
    controller,
    client,
    filters,
    cloneInputs,
    listingCredentials,
    showHook,
    hide,
    read,
  } = await mountCloneAll(t, async (call) => {
    if (call === 2) {
      pending.resolve()
      await release.promise
    }
    return call === 1 ? first : second
  })
  await React.act(async () => {
    showHook()
    await flush()
  })
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.deepEqual(filters, [])
  assert.equal(read().listResult, null)
  assert.equal(read().canClone, false)
  await React.act(async () => {
    read().setFilter("draft")
    await flush()
  })
  await React.act(async () => {
    read().setFilter("")
    read().setIncludeArchived(true)
    await flush()
  })
  await React.act(async () => {
    read().setIncludeArchived(false)
    await flush()
  })
  assert.deepEqual(filters, [])
  await React.act(async () => {
    read().search()
    await flush()
  })
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.deepEqual(filters, [undefined])
  assert.deepEqual(read().listResult, first)
  assert.equal(read().canClone, true)

  const listingCalls = filters.length
  await React.act(async () => {
    controller.addLmsConnection({
      id: "lms",
      name: "Course LMS",
      provider: "canvas",
      baseUrl: "https://canvas.example.edu",
      token: "example-token",
    })
    controller.addLlmConnection({
      id: "llm",
      name: "Question model",
      provider: "codex",
      authMode: "api",
      apiKey: "example-key",
    })
    controller.addGitConnection({
      id: "other-git",
      provider: "gitlab",
      baseUrl: "https://gitlab.example.edu",
      token: "example-token",
    })
    await flush()
  })
  assert.equal(read().canClone, true)
  await React.act(flush)
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(filters.length, listingCalls)
  await React.act(async () => {
    read().setFilter("new")
    await flush()
  })
  assert.equal(read().canClone, false)
  assert.equal(read().listResult, null)
  read().handleBulkClone()
  assert.deepEqual(cloneInputs, [])
  await React.act(async () => {
    read().setFilter("")
    await flush()
  })
  assert.equal(read().canClone, true)
  assert.equal(filters.length, listingCalls)
  await React.act(async () => {
    read().setFilter("new")
    await flush()
  })
  await React.act(async () => {
    await typingPause()
  })
  assert.equal(filters.length, listingCalls)
  await React.act(async () => {
    read().search()
    await flush()
  })
  await pending.promise
  assert.equal(read().canStartQueries, false)
  assert.equal(read().canClone, false)
  assert.equal(read().listResult, null)
  read().handleBulkClone()
  assert.deepEqual(cloneInputs, [])
  assert.equal(client.isFetching(), 1)
  await React.act(async () => {
    release.resolve()
    await controller.waitForIdle()
    await flush()
  })
  assert.deepEqual(filters, [undefined, "new"])
  assert.equal(read().canStartQueries, true)
  await React.act(flush)
  assert.deepEqual(filters, [undefined, "new"])
  await React.act(async () => {
    hide()
    await flush()
  })
  await React.act(async () => {
    showHook()
    await flush()
  })
  await React.act(async () => {
    await flush()
  })
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.deepEqual(filters, [undefined, "new"])
  assert.equal(read().listResult, null)
  assert.equal(read().canClone, false)
  await React.act(async () => {
    read().search()
    await flush()
  })
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.deepEqual(filters, [undefined, "new", undefined])
  assert.deepEqual(read().listResult, second)
  assert.equal(read().canClone, true)
  let exporting: Promise<void> | undefined
  await React.act(async () => {
    exporting = controller.operations.execute(
      testSessionStart("groupSetExport"),
      "groupSet.export",
      () => exportRelease.promise,
    )
    await flush()
  })
  assert.equal(read().canStartQueries, false)
  assert.deepEqual(read().listResult, second)
  await React.act(async () => {
    exportRelease.resolve()
    await exporting
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(read().canClone, true)
  assert.equal(read().canStartQueries, true)
  assert.equal(filters.length, 3, "export completion must not list again")

  await t.test(
    "saving the active connection with the panel mounted waits for search",
    async () => {
      const callsBeforeCredentialChange = filters.length
      await React.act(async () => {
        controller.updateGitConnection("git", {
          id: "git",
          provider: "github",
          baseUrl: "https://github.com",
          token: "updated-example-token",
        })
        await flush()
      })
      await React.act(async () => {
        await controller.waitForIdle()
        await flush()
      })
      assert.equal(filters.length, callsBeforeCredentialChange)
      assert.equal(read().canStartQueries, true)
      assert.equal(read().canClone, false)
      assert.equal(read().listResult, null)
      read().handleBulkClone()
      assert.deepEqual(cloneInputs, [])
      assert.equal(
        window.document.querySelector("[data-session-input-frozen]"),
        null,
      )
      await React.act(async () => {
        read().search()
        await flush()
      })
      await React.act(async () => {
        await controller.waitForIdle()
        await flush()
      })
      assert.equal(filters.length, callsBeforeCredentialChange + 1)
      assert.equal(
        listingCredentials.at(-1)?.gitConnections[0].token,
        "updated-example-token",
      )
      assert.equal(read().canClone, true)
    },
  )
})

it("the controls list only on Search or Enter and are disabled during a clone", {
  timeout: 5000,
}, async (t) => {
  const listing = {
    repositories: [{ name: "new", identifier: "new", archived: false }],
  }
  const {
    window,
    container,
    controller,
    filters,
    namespaces,
    archived,
    cloneRelease,
    showControls,
    hide,
  } = await mountCloneAll(t, async () => listing)
  await React.act(async () => {
    showControls()
    await flush()
  })
  await React.act(flush)
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  const pressSearch = async () => {
    const search = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Search",
    )
    assert.ok(search)
    assert.equal(search.disabled, false)
    await React.act(async () => {
      search.click()
      await flush()
    })
    await React.act(async () => {
      await controller.waitForIdle()
      await flush()
    })
  }
  assert.match(container.textContent, /Press Search to list repositories/)
  const beforeOpeningControls = filters.length
  await pressSearch()
  assert.equal(filters.length, beforeOpeningControls + 1)
  let controls = Array.from(container.querySelectorAll("input, button")).filter(
    (control) => control.id !== "group-set-test-namespace",
  )
  let cloneButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.startsWith("Clone 1 Repository"),
  )
  assert.ok(cloneButton)
  assert.ok(container.querySelector("#clone-all-filter"))
  assert.ok(container.querySelector("#clone-all-include-archived"))
  assert.ok(container.querySelector("#clone-all-target"))
  assert.match(container.textContent, /Press Enter to search/)
  const filterInput =
    container.querySelector<HTMLInputElement>("#clone-all-filter")
  const archivedControl = container.querySelector<HTMLButtonElement>(
    "#clone-all-include-archived",
  )
  assert.ok(filterInput)
  assert.ok(archivedControl)
  const beforeInputEvents = filters.length
  await React.act(async () => {
    filterInput.focus()
    const setValue = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set
    assert.ok(setValue)
    setValue.call(filterInput, "typed-*")
    filterInput.dispatchEvent(
      new window.Event("input", { bubbles: true }) as unknown as Event,
    )
    await flush()
  })
  assert.equal(filterInput.value, "typed-*")
  assert.match(container.textContent, /Press Search to list repositories/)
  assert.doesNotMatch(container.textContent, /1 repository match/)
  await React.act(async () => {
    filterInput.dispatchEvent(
      new window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
    )
    await typingPause()
  })
  assert.equal(filters.length, beforeInputEvents)
  await React.act(async () => {
    filterInput.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }) as unknown as Event,
    )
    await flush()
  })
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(filters.length, beforeInputEvents + 1)
  assert.equal(filters.at(-1), "typed-*")
  await React.act(async () => {
    archivedControl.click()
    await flush()
  })
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(filters.length, beforeInputEvents + 1)
  assert.match(container.textContent, /Press Search to list repositories/)
  await pressSearch()
  assert.equal(filters.length, beforeInputEvents + 2)
  assert.equal(archived.at(-1), true)

  const namespaceInput = container.querySelector<HTMLInputElement>(
    "#group-set-test-namespace",
  )
  assert.ok(namespaceInput)
  const typeNamespace = async (next: string) => {
    await React.act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set
      assert.ok(setValue)
      setValue.call(namespaceInput, next)
      namespaceInput.dispatchEvent(
        new window.Event("input", { bubbles: true }) as unknown as Event,
      )
      await flush()
    })
  }
  const beforeNamespaceEdit = filters.length
  for (const draft of ["", "o", "or", "org"]) await typeNamespace(draft)
  assert.equal(filters.length, beforeNamespaceEdit)
  cloneButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.startsWith("Clone 1 Repository"),
  )
  assert.ok(cloneButton)
  assert.equal(cloneButton.disabled, false)
  for (const draft of ["", "n", "ne", "new-org"]) await typeNamespace(draft)
  await React.act(async () => {
    namespaceInput.dispatchEvent(
      new window.FocusEvent("focusout", { bubbles: true }) as unknown as Event,
    )
    await typingPause()
  })
  assert.equal(filters.length, beforeNamespaceEdit)
  cloneButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.startsWith("Clone 1 Repository"),
  )
  assert.equal(cloneButton, undefined)
  await React.act(async () => {
    namespaceInput.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }) as unknown as Event,
    )
    await flush()
  })
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(filters.length, beforeNamespaceEdit + 1)
  assert.equal(namespaces.at(-1), "new-org")
  assert.equal(filters.at(-1), "typed-*")
  cloneButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.startsWith("Clone 1 Repository"),
  )
  assert.ok(cloneButton)
  assert.equal(cloneButton.disabled, false)
  controls = Array.from(container.querySelectorAll("input, button")).filter(
    (control) => control.id !== "group-set-test-namespace",
  )
  // Happy DOM does not include a parent fieldset in its :disabled check.
  const isDisabled = (control: Element) =>
    control.matches(":disabled") ||
    control.closest("fieldset[disabled]") !== null
  assert.ok(controls.every((control) => !isDisabled(control)))
  const beforeClone = filters.length
  await React.act(async () => {
    cloneButton?.click()
    await flush()
  })
  assert.match(container.textContent, /Cloning/)
  assert.match(container.textContent, /new/)
  for (const control of controls) {
    assert.equal(isDisabled(control), true, control.outerHTML)
  }
  await React.act(async () => {
    cloneRelease.resolve()
    await controller.waitForIdle()
    await flush()
  })
  assert.match(container.textContent, /1 cloned \/ 0 failed/)
  assert.ok(controls.every((control) => !isDisabled(control)))
  assert.equal(
    filters.length,
    beforeClone,
    "clone completion must not list again",
  )

  await React.act(async () => {
    hide()
    await flush()
  })
  await React.act(async () => {
    showControls("")
    await flush()
  })
  const emptyNamespace = container.querySelector<HTMLInputElement>(
    "#group-set-test-namespace",
  )
  assert.ok(emptyNamespace)
  await React.act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set
    assert.ok(setValue)
    setValue.call(emptyNamespace, "first-org")
    emptyNamespace.dispatchEvent(
      new window.Event("input", { bubbles: true }) as unknown as Event,
    )
    await flush()
  })
  assert.equal(filters.length, beforeClone)
  await React.act(async () => {
    emptyNamespace.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }) as unknown as Event,
    )
    await flush()
  })
  await React.act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(filters.length, beforeClone + 1)
  assert.equal(namespaces.at(-1), "first-org")
})
