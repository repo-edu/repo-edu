import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import { test } from "node:test"
import {
  listenForRuling,
  rulingSocketPath,
  waitingRun,
} from "../ruling-socket.js"
import { shortCacheRoot as cacheRoot, socketRequirement } from "./helpers.js"
import { exists, send, waiting } from "./ruling-wait-fixture.js"

test("ending the wait returns no answer and removes the socket", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await cacheRoot(t)
  const interruption = new AbortController()
  const wait = await listenForRuling({
    cacheRoot: cache,
    ruling: waiting("example"),
    signal: interruption.signal,
  })
  interruption.abort(new Error("Interrupted"))
  assert.equal(await wait.answer, null)
  assert.equal(await exists(rulingSocketPath(cache, "example")), false)
})

test("no waiting run is reported for an absent target and an empty folder", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await cacheRoot(t)
  await assert.rejects(waitingRun(cache, undefined), {
    message: "No run waits for a ruling.",
  })
  await assert.rejects(waitingRun(cache, "example"), {
    message: "No run waits for a ruling on example.",
  })
})

test("a dead run's socket file blocks neither the commands nor a later wait", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await cacheRoot(t)
  const path = rulingSocketPath(cache, "example")
  await mkdir(dirname(path), { recursive: true })
  // A killed run never closes its server, so its socket file stays.
  const child = spawn(
    process.execPath,
    [
      "-e",
      `require("node:net").createServer().listen(${JSON.stringify(path)}, () => console.log("up"))`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  )
  await once(child.stdout, "data")
  child.kill("SIGKILL")
  await once(child, "exit")
  assert.equal(await exists(path), true)
  await assert.rejects(waitingRun(cache, undefined), {
    message: "No run waits for a ruling.",
  })
  await assert.rejects(waitingRun(cache, "example"), {
    message: "No run waits for a ruling on example.",
  })
  const wait = await listenForRuling({
    cacheRoot: cache,
    ruling: waiting("example", []),
  })
  assert.equal(
    (await send(cache, "example", { rulings: [], reply: "Go on." })).accepted,
    true,
  )
  assert.notEqual(await wait.answer, null)
})

test("several waiting runs need the target named", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await cacheRoot(t)
  const waits = await Promise.all(
    ["alpha", "beta"].map((target) =>
      listenForRuling({ cacheRoot: cache, ruling: waiting(target, []) }),
    ),
  )
  await assert.rejects(waitingRun(cache, undefined), {
    message:
      /^Several runs wait for a ruling; name one of: (alpha, beta|beta, alpha)\.$/,
  })
  for (const target of ["alpha", "beta"]) {
    assert.equal((await waitingRun(cache, target)).ruling.target, target)
    assert.equal(
      (await send(cache, target, { rulings: [], reply: `Go on, ${target}.` }))
        .accepted,
      true,
    )
  }
  assert.deepEqual(
    (await Promise.all(waits.map((wait) => wait.answer))).map(
      (answer) => answer?.reply,
    ),
    ["Go on, alpha.", "Go on, beta."],
  )
})

test("a long target keeps a short socket path", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await cacheRoot(t)
  const target = `commit-${"0123456789abcdef".repeat(12)}+plan-${"f".repeat(80)}`
  const path = rulingSocketPath(cache, target)
  assert.equal(path.length - cache.length, "/rulings/".length + 16 + 5)
  const wait = await listenForRuling({
    cacheRoot: cache,
    ruling: waiting(target, []),
  })
  assert.equal((await waitingRun(cache, undefined)).ruling.target, target)
  assert.equal(
    (await send(cache, target, { rulings: [], reply: "Go on." })).accepted,
    true,
  )
  assert.notEqual(await wait.answer, null)
})
