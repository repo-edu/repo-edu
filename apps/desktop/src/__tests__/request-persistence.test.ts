import assert from "node:assert/strict"
import { it } from "node:test"
import { createCourseWorkflowHandlers } from "@repo-edu/application"
import {
  defaultAppCredentials,
  defaultAppPreferences,
} from "@repo-edu/domain/settings"
import { createBlankCourse } from "@repo-edu/domain/types"
import { HostAdmission } from "../host-admission"
import type { HostRequest } from "../host-admission-model"
import { createHostRequestTransport } from "../host-request-transport"
import {
  createPreloadRequestTransport,
  type RendererRequestObserver,
  type RendererRequestOwner,
} from "../preload-request-transport"
import {
  commitRequestPersistence,
  type PreparationHandlers,
} from "../request-persistence"
import { createRequestPersistenceExchange } from "../request-persistence-exchange"
import { requestChannel, until } from "./request-port-harness"

const course = createBlankCourse("course", "2026-09-07T00:00:00.000Z", {
  backing: "repobee",
  displayName: "Course",
})
const bundle = {
  course,
  credentials: defaultAppCredentials,
  preferences: defaultAppPreferences,
}
const stamp = { revision: 1, updatedAt: "2026-09-07T01:00:00.000Z" }

function admitted(close = false) {
  const effects: string[] = []
  const admission = new HostAdmission((effect) => {
    effects.push(effect.type)
  })
  const request: HostRequest = { cancel() {} }
  admission.dispatch({ type: "bootstrap-acknowledged" })
  admission.dispatch(
    close
      ? { type: "host-start", source: "window-close", request }
      : { type: "exclusive-intent", command: "repo.clone", request },
  )
  return { admission, request, effects }
}

for (const close of [false, true]) {
  for (const unit of ["credentials", "preferences", "course"] as const) {
    for (const boundary of ["before", "after"] as const) {
      it(`terminates ${close ? "close" : "command"} ${boundary} the ${unit} commit without publishing partial success`, async () => {
        const h = admitted(close)
        const writes: string[] = []
        const error = new Error(`${unit} ${boundary}`)
        const write = async (name: string): Promise<undefined> => {
          if (name === unit && boundary === "before") throw error
          writes.push(name)
          if (name === unit && boundary === "after") throw error
        }
        let published = false
        await commitRequestPersistence({
          ...h,
          bundle,
          handlers: {
            "settings.saveCredentials": () => write("credentials"),
            "settings.savePreferences": () => write("preferences"),
            "course.save": async () => {
              await write("course")
              return stamp
            },
          },
          transport: {
            persistenceCommitted() {
              published = true
            },
            settlement() {
              assert.fail("No settlement after a failed commit")
            },
          },
        })
        assert.equal(h.admission.getSnapshot().phase, "terminal")
        assert.equal(published, false)
        assert.equal(
          h.effects.filter((value) => value === "end-host").length,
          1,
        )
        const order = ["credentials", "preferences", "course"]
        assert.deepEqual(
          writes,
          order.slice(0, order.indexOf(unit) + (boundary === "after" ? 1 : 0)),
        )
      })
    }
  }
}

it("treats an application-handler row mismatch as terminal preparation", async () => {
  const h = admitted()
  const handlers = createCourseWorkflowHandlers({
    listCourses: async () => [],
    loadCourse: async () => null,
    deleteCourse: async () => {},
    saveCourse: async () => {
      throw new Error("row mismatch")
    },
  })
  await commitRequestPersistence({
    ...h,
    bundle: { course },
    handlers: {
      ...handlers,
      "settings.saveCredentials": async () => undefined,
      "settings.savePreferences": async () => undefined,
    },
    transport: {
      persistenceCommitted() {
        assert.fail("No result after row mismatch")
      },
      settlement() {
        assert.fail("No settlement after row mismatch")
      },
    },
  })
  const state = h.admission.getSnapshot()
  assert.equal(state.phase, "terminal")
  if (state.phase === "terminal")
    assert.equal((state.error as { type: string }).type, "course-storage")
})

for (const close of [false, true]) {
  it(`commits and returns stamps over the ${close ? "close" : "command"} request port`, async () => {
    const channel = requestChannel()
    const h = admitted(close)
    // Commands are admitted by their transport below.
    const admission = close ? h.admission : new HostAdmission(() => {})
    if (!close) admission.dispatch({ type: "bootstrap-acknowledged" })
    const writes: string[] = []
    const handlers: PreparationHandlers = {
      "settings.saveCredentials": async () => {
        writes.push("credentials")
      },
      "settings.savePreferences": async () => {
        writes.push("preferences")
      },
      "course.save": async () => {
        writes.push("course")
        return stamp
      },
    }
    const host = createHostRequestTransport({
      admission,
      receive(request, message) {
        assert.equal(message.type, "bundle")
        if (message.type === "bundle")
          void commitRequestPersistence({
            request,
            bundle: message.bundle,
            admission,
            handlers,
            transport: host,
          })
      },
    })
    const renderer = createPreloadRequestTransport({
      channel: (command) => ({
        renderer: channel.renderer,
        transfer: () => {
          host.acceptCommand(command, channel.host)
        },
      }),
      terminal: (error) => {
        admission.dispatch({ type: "terminal", error })
      },
    })
    let exchange:
      | ReturnType<typeof createRequestPersistenceExchange>
      | undefined
    let prepared = false
    const owner: RendererRequestOwner = (request) => {
      exchange = createRequestPersistenceExchange(request)
      return observer
    }
    const observer: RendererRequestObserver = {
      admission() {},
      prepare() {
        prepared = true
      },
      persisted(value) {
        assert.ok(exchange)
        exchange.persisted(value)
      },
      failed(value) {
        assert.ok(exchange)
        exchange.failed(value)
      },
      progress() {},
      output() {},
      settlement() {},
      released() {},
      closeAcknowledged() {},
    }
    try {
      if (close) {
        renderer.bridge.onClose(owner)
        host.prepareClose(h.request, channel.host)
        renderer.close(channel.renderer)
      } else {
        renderer.bridge.command("repo.clone", owner)
      }
      const ready = await until(() => (prepared ? exchange : undefined))
      const result = await ready.commit(bundle)
      assert.deepEqual(writes, ["credentials", "preferences", "course"])
      assert.deepEqual(result, { course: stamp })
      assert.equal(
        admission.getSnapshot().phase,
        close ? "closing.preparing" : "preparing",
      )
    } finally {
      host.dispose()
      renderer.dispose()
      channel.dispose()
    }
  })
}
