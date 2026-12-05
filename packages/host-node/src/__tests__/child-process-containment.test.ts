import assert from "node:assert/strict"
import { Readable } from "node:stream"
import { describe, it } from "node:test"
import type {
  ChildProcessLifetimeController,
  ChildProcessLifetimeLaunch,
  OwnedChildProcessTree,
} from "../child-process-lifetime.js"
import {
  childProcessStopGracePeriodMs,
  createChildProcessLifetimeController,
} from "../child-process-lifetime.js"
import { createNodeProcessPort } from "../index.js"
import { createWindowsChildProcessLifetimeAdapter } from "../windows-child-lifetime.js"
import {
  assertMarkerStable,
  fixturePath,
  markerPath,
  readMarker,
  valueWithin,
  waitForMarker,
  windowsLauncherEntryPath,
} from "./child-process-containment.test-support.js"

const supportsController =
  process.platform === "darwin" ||
  process.platform === "linux" ||
  process.platform === "win32"
const supportsProcessGroups =
  process.platform === "darwin" || process.platform === "linux"
function createController(): ChildProcessLifetimeController {
  const windowsAdapter =
    process.platform === "win32"
      ? createWindowsChildProcessLifetimeAdapter({
          executablePath: process.execPath,
          launcherEntryPath: windowsLauncherEntryPath,
          runAsNode: false,
        })
      : undefined
  return createChildProcessLifetimeController({
    diagnosticSink() {},
    warnUnconfirmedTree(error): never {
      throw error
    },
    windowsAdapter,
  })
}

async function launchTree(
  controller: ChildProcessLifetimeController,
  mode: string,
  marker: string,
): Promise<OwnedChildProcessTree> {
  return await controller.launch({
    command: process.execPath,
    args: [fixturePath, mode, marker],
    proof: "target-exit",
  })
}

async function targetResult(tree: OwnedChildProcessTree): Promise<{
  readonly exitCode: number | null
  readonly signal: string | null
}> {
  const outcome = await tree.outcome
  if (outcome.outcome === "unknown" || outcome.outcome === "cancelled") {
    throw new Error(`The target ended ${outcome.outcome}.`)
  }
  return outcome.value
}

function processIds(content: string): number[] {
  return [...content.matchAll(/-pid:(\d+)/g)].map((match) => Number(match[1]))
}

function createLocalOutputFailure(
  controller: ChildProcessLifetimeController,
): ChildProcessLifetimeController {
  return {
    async launch<TCompleted, TFailed>(request: ChildProcessLifetimeLaunch) {
      const tree = await controller.launch<TCompleted, TFailed>(request)
      let reading = false
      const stdout = new Readable({
        read() {
          if (reading) {
            return
          }
          reading = true
          tree.stdout.once("data", () => {
            this.destroy(new Error("local output failure"))
          })
          tree.stdout.resume()
        },
      })
      return { ...tree, stdout }
    },
    stopAndConfirm: controller.stopAndConfirm,
  }
}

describe("child-process containment", { skip: !supportsController }, () => {
  it("freezes a changing descendant before reporting normal completion", async (context) => {
    const marker = await markerPath("normal-completion.txt")
    const controller = createController()
    context.after(async () => {
      await controller.stopAndConfirm()
    })

    const tree = await launchTree(controller, "tree-completes", marker)

    assert.deepEqual(await targetResult(tree), { exitCode: 0, signal: null })
    await assertMarkerStable(marker)
  })

  it("stops an outliving descendant that inherits target output", async (context) => {
    const marker = await markerPath("inherited-output.txt")
    const controller = createController()
    context.after(async () => {
      await controller.stopAndConfirm()
    })

    const tree = await launchTree(
      controller,
      "parent-exits-inherited-output",
      marker,
    )
    const result = await valueWithin(
      targetResult(tree),
      childProcessStopGracePeriodMs + 2_000,
    )
    const stopped = await readMarker(marker)

    assert.deepEqual(result, { exitCode: 25, signal: null })
    assert.match(stopped, /grandchild-ready/)
    if (supportsProcessGroups) {
      assert.match(stopped, /grandchild-stopped/)
    }
    await assertMarkerStable(marker)
  })

  it("freezes a changing descendant after a requested stop", async (context) => {
    const marker = await markerPath("requested-stop.txt")
    const controller = createController()
    context.after(async () => {
      await controller.stopAndConfirm()
    })
    const tree = await launchTree(controller, "tree-waits", marker)
    await waitForMarker(marker, /grandchild-tick/)

    tree.requestCancellation()
    assert.deepEqual(await tree.outcome, { outcome: "cancelled" })

    await assertMarkerStable(marker)
  })

  it("forces an uncooperative changing tree to stop", async (context) => {
    const marker = await markerPath("forced-stop.txt")
    const controller = createController()
    context.after(async () => {
      await controller.stopAndConfirm()
    })
    const tree = await launchTree(controller, "tree-ignores-stop", marker)
    await waitForMarker(marker, /grandchild-ignores-stop-tick/)

    tree.requestCancellation()
    assert.deepEqual(
      await tree.outcome,
      process.platform === "win32"
        ? { outcome: "unknown", reason: "proof-lost" }
        : { outcome: "cancelled" },
    )

    await assertMarkerStable(marker)
  })

  it("stops a changing tree before returning unknown for a lost stream", async (context) => {
    const marker = await markerPath("local-failure.txt")
    const controller = createController()
    context.after(async () => {
      await controller.stopAndConfirm()
    })
    const processPort = createNodeProcessPort(
      createLocalOutputFailure(controller),
    )

    await assert.rejects(
      processPort.run({
        command: process.execPath,
        args: [fixturePath, "tree-waits", marker],
      }),
      (error) =>
        error instanceof Error &&
        error.message === "The command result could not be confirmed.",
    )

    await waitForMarker(marker, /grandchild-ready/)
    await assertMarkerStable(marker)
  })

  for (const proof of [
    { label: "Git", mode: "tree-waits" },
    { label: "Claude", mode: "tree-waits" },
    {
      label: "Codex",
      mode: "codex-sdk-host-tree-waits",
    },
  ]) {
    it(`keeps every ${proof.label} descendant in its process group`, {
      skip: !supportsProcessGroups,
    }, async (context) => {
      const marker = await markerPath(`${proof.label.toLowerCase()}-group.txt`)
      const controller = createController()
      context.after(async () => {
        await controller.stopAndConfirm()
      })
      const tree = await launchTree(controller, proof.mode, marker)
      const content = await waitForMarker(
        marker,
        proof.label === "Codex" ? /tool-descendant-tick/ : /grandchild-tick/,
      )
      const ids = processIds(content)

      assert.equal(ids.length, proof.label === "Codex" ? 3 : 2)
      assert.doesNotThrow(() => {
        process.kill(-(ids[0] ?? 0), 0)
      })

      tree.requestCancellation()
      assert.deepEqual(await tree.outcome, { outcome: "cancelled" })
      const stopped = await readMarker(marker)
      assert.match(stopped, /parent-stopped/)
      if (proof.label === "Codex") {
        assert.match(stopped, /codex-process-stopped/)
        assert.match(stopped, /tool-descendant-stopped/)
      } else {
        assert.match(stopped, /grandchild-stopped/)
      }
      await assertMarkerStable(marker)
    })
  }
})
