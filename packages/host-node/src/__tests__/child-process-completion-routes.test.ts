import assert from "node:assert/strict"
import { once } from "node:events"
import { performance } from "node:perf_hooks"
import { describe, it } from "node:test"
import type {
  ChildProcessLifetimeController,
  ChildProcessLifetimePlatformAdapter,
} from "../child-process-lifetime.js"
import {
  ChildProcessLaunchRefusedError,
  type ChildProcessTreeUnconfirmedError,
  createChildProcessLifetimeController,
  isPendingLaunchStoppedError,
} from "../child-process-lifetime.js"
import { createPosixChildProcessLifetimeAdapter } from "../posix-child-process-lifetime-adapter.js"
import { createWindowsChildProcessLifetimeAdapter } from "../windows-child-lifetime.js"
import {
  createWarningController,
  deadlineProofStopPolicy,
  windowsLauncherEntryPath,
} from "./child-process-completion-routes.test-support.js"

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
    warnUnconfirmedTree() {},
    windowsAdapter,
  })
}

function adapterWithDeadlineProofPolicy(
  adapter: ChildProcessLifetimePlatformAdapter,
): ChildProcessLifetimePlatformAdapter {
  return {
    async launch(request, pendingStopSignal) {
      return await adapter.launch(
        request,
        pendingStopSignal,
        deadlineProofStopPolicy,
      )
    },
  }
}

function signalRealProcessGroup(
  processGroupId: number,
  signal: "SIGKILL" | "SIGTERM",
): boolean {
  try {
    process.kill(-processGroupId, signal)
    return true
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false
    }
    throw error
  }
}

describe("child-process completion routes", {
  skip: !supportsController,
}, () => {
  it("returns unknown only after a lost proving connection stops the real owned tree", async (context) => {
    const controller = createController()
    context.after(async () => {
      await controller.stopAndConfirm()
    })
    const tree = await controller.launch({
      command: process.execPath,
      args: [
        "-e",
        "process.stdout.write('started'); setInterval(() => undefined, 1_000)",
      ],
      proof: "reported",
    })
    await once(tree.stdout, "data")

    tree.reportProofLost(new Error("proving connection lost"))

    assert.deepEqual(await tree.outcome, {
      outcome: "unknown",
      reason: "proof-lost",
    })
  })

  it("rejects a POSIX launch whose target cannot be spawned", {
    skip: !supportsProcessGroups,
  }, async (context) => {
    const controller = createController()
    context.after(async () => {
      await controller.stopAndConfirm()
    })

    await assert.rejects(
      controller.launch({
        command: "/repo-edu-tests/definitely-missing-command",
        proof: "target-exit",
      }),
      (error: unknown) =>
        error instanceof ChildProcessLaunchRefusedError &&
        (error.cause as NodeJS.ErrnoException).code === "ENOENT",
    )
  })

  it("rejects a POSIX launch that spawn refuses at once", {
    skip: !supportsProcessGroups,
  }, async (context) => {
    const controller = createController()
    context.after(async () => {
      await controller.stopAndConfirm()
    })

    await assert.rejects(
      controller.launch({
        command: process.execPath,
        args: ["-e", ""],
        cwd: windowsLauncherEntryPath,
        proof: "target-exit",
      }),
      (error: unknown) =>
        error instanceof ChildProcessLaunchRefusedError &&
        (error.cause as NodeJS.ErrnoException).code === "ENOTDIR",
    )
  })

  it("stops a pending POSIX launch without reporting a failure", {
    skip: !supportsProcessGroups,
  }, async () => {
    const diagnostics: unknown[] = []
    const controller = createChildProcessLifetimeController({
      diagnosticSink(diagnostic) {
        diagnostics.push(diagnostic.failure)
      },
      warnUnconfirmedTree(error): never {
        throw error
      },
    })

    const launch = controller.launch({
      command: process.execPath,
      proof: "target-exit",
    })
    const shutdown = controller.stopAndConfirm()

    await assert.rejects(launch, isPendingLaunchStoppedError)
    await shutdown
    assert.deepEqual(diagnostics, [])
  })

  it("returns unknown when escaped descendants hold the output pipes", {
    skip: !supportsProcessGroups,
  }, async () => {
    const posixAdapter = createPosixChildProcessLifetimeAdapter()
    const warnings: ChildProcessTreeUnconfirmedError[] = []
    const controller = createWarningController(
      adapterWithDeadlineProofPolicy(posixAdapter),
      warnings,
    )
    const tree = await controller.launch({
      command: process.execPath,
      args: [
        "-e",
        [
          'const { spawn } = require("node:child_process")',
          'spawn(process.execPath, ["-e", "setTimeout(() => undefined, 2_000)"], {',
          "  detached: true,",
          '  stdio: ["ignore", "inherit", "ignore"],',
          "}).unref()",
        ].join("\n"),
      ],
      proof: "target-exit",
    })
    tree.stdout.resume()
    tree.stderr.resume()

    const startedAt = Date.now()
    assert.deepEqual(await tree.outcome, {
      outcome: "unknown",
      reason: "confirmation-expired",
    })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]?.message ?? "", /output pipes stayed open/)
    // The pipe wait shares the forced-stop deadline instead of adding its own.
    assert.ok(Date.now() - startedAt < 1_500)
  })

  it("returns unknown when POSIX forced-stop confirmation expires", {
    skip: !supportsProcessGroups,
  }, async () => {
    const posixAdapter = createPosixChildProcessLifetimeAdapter({
      processGroupExists: () => true,
      signalProcessGroup: signalRealProcessGroup,
    })
    const warnings: ChildProcessTreeUnconfirmedError[] = []
    const controller = createWarningController(
      adapterWithDeadlineProofPolicy(posixAdapter),
      warnings,
    )
    const tree = await controller.launch({
      command: process.execPath,
      args: ["-e", "setInterval(() => undefined, 1_000)"],
      proof: "target-exit",
    })

    tree.requestCancellation()

    assert.deepEqual(await tree.outcome, {
      outcome: "unknown",
      reason: "confirmation-expired",
    })
    assert.equal(warnings.length, 1)
  })

  it("releases local resources when a POSIX stop operation fails", {
    skip: !supportsProcessGroups,
  }, async () => {
    const stopFailure = new Error("POSIX stop operation failed")
    const posixAdapter = createPosixChildProcessLifetimeAdapter({
      processGroupExists: () => true,
      signalProcessGroup(): never {
        throw stopFailure
      },
    })
    const tree = await posixAdapter.launch(
      {
        command: process.execPath,
        args: ["-e", "setTimeout(() => undefined, 250)"],
        proof: "target-exit",
      },
      new AbortController().signal,
      deadlineProofStopPolicy,
    )

    await assert.rejects(tree.stopAndConfirm(), stopFailure)
    assert.equal(tree.stdin.destroyed, true)
    assert.equal(tree.stdout.destroyed, true)
    assert.equal(tree.stderr.destroyed, true)
    await tree.result
  })

  it("does not extend POSIX stop confirmation when the system clock moves backwards", {
    skip: !supportsProcessGroups,
  }, async () => {
    const originalDateNow = Date.now
    let clockOffsetMs = 0
    let checks = 0
    const posixAdapter = createPosixChildProcessLifetimeAdapter({
      processGroupExists() {
        checks += 1
        if (checks >= 2) {
          clockOffsetMs = -60_000
        }
        return true
      },
      signalProcessGroup: signalRealProcessGroup,
    })
    const warnings: ChildProcessTreeUnconfirmedError[] = []
    const controller = createWarningController(
      adapterWithDeadlineProofPolicy(posixAdapter),
      warnings,
    )

    Date.now = () => originalDateNow() + clockOffsetMs
    try {
      const tree = await controller.launch({
        command: process.execPath,
        args: ["-e", "setInterval(() => undefined, 1_000)"],
        proof: "target-exit",
      })
      const startedAt = performance.now()
      tree.requestCancellation()

      assert.deepEqual(await tree.outcome, {
        outcome: "unknown",
        reason: "confirmation-expired",
      })
      assert.equal(warnings.length, 1)
      assert.ok(checks >= 2)
      assert.ok(performance.now() - startedAt < 1_000)
    } finally {
      Date.now = originalDateNow
    }
  })
})
