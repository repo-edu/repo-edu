import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createNodeHttpPort } from "../http-port.js"

describe("createNodeHttpPort", () => {
  it("passes request fields through to global fetch and returns normalized response", async () => {
    const originalFetch = globalThis.fetch
    const requests: Array<{ input: string; init: RequestInit | undefined }> = []

    ;(globalThis as { fetch: typeof globalThis.fetch }).fetch = (async (
      input,
      init,
    ) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url
      requests.push({ input: url, init })
      return new Response("accepted", {
        status: 202,
        statusText: "Accepted",
        headers: { "x-test-header": "ok" },
      })
    }) as typeof globalThis.fetch

    try {
      const httpPort = createNodeHttpPort()
      const controller = new AbortController()
      const result = await httpPort.fetch({
        url: "https://example.test/repositories",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"name":"repo-edu"}',
        signal: controller.signal,
      })

      assert.equal(requests.length, 1)
      assert.equal(requests[0].input, "https://example.test/repositories")
      assert.equal(requests[0].init?.method, "POST")
      assert.equal(requests[0].init?.body, '{"name":"repo-edu"}')
      assert.deepStrictEqual(requests[0].init?.headers, {
        "content-type": "application/json",
      })
      assert.equal(requests[0].init?.signal, controller.signal)

      assert.deepStrictEqual(result, {
        status: 202,
        statusText: "Accepted",
        headers: {
          "content-type": "text/plain;charset=UTF-8",
          "x-test-header": "ok",
        },
        body: "accepted",
      })
    } finally {
      ;(globalThis as { fetch: typeof globalThis.fetch }).fetch = originalFetch
    }
  })

  it("returns every reply status as a value and passes a transport failure through unchanged", async () => {
    // The Git adapter owns both answers: it reads the statuses it names and
    // decides whether a failed request changed anything.
    const originalFetch = globalThis.fetch
    const transportFailure = new TypeError("fetch failed")
    let fail = false
    ;(globalThis as { fetch: typeof globalThis.fetch }).fetch = (async () => {
      if (fail) throw transportFailure
      return new Response("missing", { status: 404, statusText: "Not Found" })
    }) as typeof globalThis.fetch

    try {
      const httpPort = createNodeHttpPort()
      const reply = await httpPort.fetch({ url: "https://example.test/repo" })
      fail = true

      assert.equal(reply.status, 404)
      assert.equal(reply.body, "missing")
      await assert.rejects(
        httpPort.fetch({ url: "https://example.test/repo", method: "POST" }),
        (error) => error === transportFailure,
      )
    } finally {
      ;(globalThis as { fetch: typeof globalThis.fetch }).fetch = originalFetch
    }
  })

  it("defaults the method to GET when request.method is omitted", async () => {
    const originalFetch = globalThis.fetch
    let capturedMethod: string | undefined

    ;(globalThis as { fetch: typeof globalThis.fetch }).fetch = (async (
      _input,
      init,
    ) => {
      capturedMethod = init?.method
      return new Response("", {
        status: 200,
        statusText: "OK",
      })
    }) as typeof globalThis.fetch

    try {
      const httpPort = createNodeHttpPort()
      const result = await httpPort.fetch({
        url: "https://example.test/health",
      })

      assert.equal(capturedMethod, "GET")
      assert.equal(result.status, 200)
      assert.equal(result.statusText, "OK")
      assert.equal(result.body, "")
    } finally {
      ;(globalThis as { fetch: typeof globalThis.fetch }).fetch = originalFetch
    }
  })
})
