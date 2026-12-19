import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
import { windowsLauncherProtocolVersion } from "../windows-launcher-protocol.js"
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

  it("does not leave an unhandled rejection when confirmation expires before stream completion", async () => {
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

  it("rejects the Windows proof helper when confirmation loses launcher completion proof", async (context) => {
    const tempDir = await mkdtemp(join(tmpdir(), "repo-edu-windows-proof-"))
    context.after(async () => {
      await rm(tempDir, { force: true, recursive: true })
    })
    const launcherEntryPath = join(tempDir, "failing-launcher.cjs")
    await writeFile(
      launcherEntryPath,
      [
        'const { createReadStream, createWriteStream } = require("node:fs")',
        'const { createInterface } = require("node:readline")',
        "const controlInput = createReadStream(null, { fd: 3, autoClose: false })",
        "const controlOutput = createWriteStream(null, { fd: 4, autoClose: false })",
        "const controlLines = createInterface({ input: controlInput, crlfDelay: Infinity })",
        'controlLines.once("line", () => {',
        "  controlLines.close()",
        '  controlOutput.write(JSON.stringify({ kind: "started" }) + "\\n")',
        '  controlOutput.write(JSON.stringify({ kind: "exited", exitCode: 0, signal: null }) + "\\n")',
        '  controlOutput.end(JSON.stringify({ kind: "terminal", exitCode: 0, signal: null }) + "\\n", () => {',
        "    process.exitCode = 1",
        "  })",
        "})",
        `controlOutput.write(JSON.stringify({ kind: "ready", protocolVersion: ${windowsLauncherProtocolVersion}, runtime: "node" }) + "\\n")`,
      ].join("\n"),
      "utf8",
    )

    await assert.rejects(
      runWindowsChildLifetimeTarget(
        {
          executablePath: process.execPath,
          launcherEntryPath,
          runAsNode: false,
        },
        {
          command: process.execPath,
        },
      ),
      /The Windows launcher failed after its target: 1/,
    )
  })
})
