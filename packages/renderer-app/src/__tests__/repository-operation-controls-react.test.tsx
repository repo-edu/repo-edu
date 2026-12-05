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
