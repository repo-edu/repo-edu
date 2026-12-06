import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  type ChildProcessLifetimePlatformAdapter,
  ChildProcessTreeUnconfirmedError,
  createChildProcessLifetimeController,
} from "../child-process-lifetime.js"
import { runWindowsChildLifetimeTarget } from "../windows-child-lifetime.js"
import {
  launchAssignedTarget,
  type WindowsChildLifetimeAdapterOperations,
} from "../windows-child-process-lifetime-adapter.js"
import {
  createWindowsKillOnCloseJob,
  type WindowsKillOnCloseJob,
} from "../windows-job.js"
import {
  createWarningController,
  deadlineProofStopPolicy,
  windowsLauncherEntryPath,
} from "./child-process-completion-routes.test-support.js"

describe("Windows child-process completion routes", {
  skip: process.platform !== "win32",
}, () => {
  it("lets a Windows target run longer than the launcher handshake bound", async () => {
    const startedAt = Date.now()
    const run = await runWindowsChildLifetimeTarget(
      {
        executablePath: process.execPath,
        launcherEntryPath: windowsLauncherEntryPath,
        runAsNode: false,
      },
      {
        command: process.execPath,
        args: [
          "-e",
          "setTimeout(() => process.stdout.write('finished'), 30_100)",
        ],
      },
    )

    assert.equal(run.result.exitCode, 0)
    assert.equal(run.result.stdout, "finished")
    assert.ok(Date.now() - startedAt >= 30000)
  })

  it("returns unknown and retains the job when Windows confirmation expires", async () => {
    let realJob: WindowsKillOnCloseJob | undefined
    let jobClosed = false
    const operations: WindowsChildLifetimeAdapterOperations = {
      async createJob() {
        realJob = await createWindowsKillOnCloseJob()
        return {
          ...realJob,
          close() {
            jobClosed = true
            realJob?.close()
          },
          hasActiveProcesses: () => true,
        }
      },
    }
    const adapter: ChildProcessLifetimePlatformAdapter = {
      async launch(request, pendingStopSignal) {
        return (
          await launchAssignedTarget(
            {
              executablePath: process.execPath,
              launcherEntryPath: windowsLauncherEntryPath,
              runAsNode: false,
            },
            {
              command: request.command,
              args: request.args,
              cwd: request.cwd,
              env: request.env,
              signal: request.signal,
            },
            deadlineProofStopPolicy,
            pendingStopSignal,
            operations,
          )
        ).tree
      },
    }
    const warnings: ChildProcessTreeUnconfirmedError[] = []
    const controller = createWarningController(adapter, warnings)

    try {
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
      assert.equal(jobClosed, false)
    } finally {
      realJob?.close()
    }
  })

  it("releases local streams and retains the job when a Windows job query fails", async () => {
    const queryFailure = new Error("Windows job query failed")
    let realJob: WindowsKillOnCloseJob | undefined
    let jobClosed = false
    const operations: WindowsChildLifetimeAdapterOperations = {
      async createJob() {
        realJob = await createWindowsKillOnCloseJob()
        return {
          ...realJob,
          close() {
            jobClosed = true
            realJob?.close()
          },
          hasActiveProcesses() {
            throw queryFailure
          },
        }
      },
    }

    try {
      const launched = await launchAssignedTarget(
        {
          executablePath: process.execPath,
          launcherEntryPath: windowsLauncherEntryPath,
          runAsNode: false,
        },
        {
          command: process.execPath,
          args: ["-e", "setInterval(() => undefined, 1_000)"],
        },
        deadlineProofStopPolicy,
        undefined,
        operations,
      )

      await assert.rejects(
        launched.tree.stopAndConfirm(),
        (error: unknown) =>
          error instanceof ChildProcessTreeUnconfirmedError &&
          error.cause === queryFailure,
      )
      assert.equal(jobClosed, false)
      assert.equal(launched.tree.stdin.destroyed, true)
      assert.equal(launched.tree.stdout.destroyed, true)
      assert.equal(launched.tree.stderr.destroyed, true)
    } finally {
      realJob?.close()
    }
  })

  it("reports one diagnostic when Windows confirmation expires after target exit", async () => {
    let realJob: WindowsKillOnCloseJob | undefined
    const operations: WindowsChildLifetimeAdapterOperations = {
      async createJob() {
        realJob = await createWindowsKillOnCloseJob()
        return {
          ...realJob,
          close() {
            realJob?.close()
          },
          hasActiveProcesses: () => true,
        }
      },
    }
    const adapter: ChildProcessLifetimePlatformAdapter = {
      async launch(request, pendingStopSignal) {
        return (
          await launchAssignedTarget(
            {
              executablePath: process.execPath,
              launcherEntryPath: windowsLauncherEntryPath,
              runAsNode: false,
            },
            {
              command: request.command,
              args: request.args,
              cwd: request.cwd,
              env: request.env,
              signal: request.signal,
            },
            deadlineProofStopPolicy,
            pendingStopSignal,
            operations,
          )
        ).tree
      },
    }
    const diagnostics: unknown[] = []
    const warnings: ChildProcessTreeUnconfirmedError[] = []
    const controller = createChildProcessLifetimeController({
      diagnosticSink(diagnostic) {
        diagnostics.push(diagnostic.failure)
      },
      warnUnconfirmedTree(error) {
        warnings.push(error)
      },
      runtimePlatform: "win32",
      windowsAdapter: adapter,
    })

    try {
      const tree = await controller.launch({
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        proof: "target-exit",
      })
      tree.stdout.resume()
      tree.stderr.resume()

      assert.deepEqual(await tree.outcome, {
        outcome: "unknown",
        reason: "confirmation-expired",
      })
      assert.equal(warnings.length, 1)
      assert.equal(diagnostics.length, 1)
      assert.equal(diagnostics[0], warnings[0])
    } finally {
      realJob?.close()
    }
  })
})
