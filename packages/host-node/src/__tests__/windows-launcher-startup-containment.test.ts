import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import {
  childProcessStopGracePeriodMs,
  createChildProcessLifetimeController,
} from "../child-process-lifetime.js"
import {
  createWindowsChildProcessLifetimeAdapter,
  proveWindowsLauncherReadiness,
  runWindowsChildLifetimeTarget,
} from "../windows-child-lifetime.js"
import { windowsLauncherProtocolVersion } from "../windows-launcher-protocol.js"
import {
  assertMarkerStable,
  fixturePath,
  markerPath,
  valueWithin,
  waitForMarker,
  windowsLauncherEntryPath,
} from "./child-process-containment.test-support.js"

const stalledWindowsLauncherEntryPath = fileURLToPath(
  new URL("./fixtures/windows-launcher-stall.cjs", import.meta.url),
)
const windowsLauncherStallEnvironmentVariable =
  "REPO_EDU_WINDOWS_LAUNCHER_STALL"
const windowsLauncherStallMarkerEnvironmentVariable =
  "REPO_EDU_WINDOWS_LAUNCHER_STALL_MARKER"
const windowsLauncherProtocolVersionEnvironmentVariable =
  "REPO_EDU_WINDOWS_LAUNCHER_PROTOCOL_VERSION"

async function completeWithin(
  promise: Promise<unknown>,
  durationMs: number,
): Promise<void> {
  await valueWithin(promise, durationMs)
}

function restoreEnvironmentVariable(
  name: string,
  previous: string | undefined,
): void {
  if (previous === undefined) {
    delete process.env[name]
    return
  }
  process.env[name] = previous
}

function configureWindowsLauncherStall(
  mode: "readiness" | "target-start",
  marker: string,
): () => void {
  const previousMode = process.env[windowsLauncherStallEnvironmentVariable]
  const previousMarker =
    process.env[windowsLauncherStallMarkerEnvironmentVariable]
  const previousProtocolVersion =
    process.env[windowsLauncherProtocolVersionEnvironmentVariable]

  process.env[windowsLauncherStallEnvironmentVariable] = mode
  process.env[windowsLauncherStallMarkerEnvironmentVariable] = marker
  process.env[windowsLauncherProtocolVersionEnvironmentVariable] = String(
    windowsLauncherProtocolVersion,
  )

  return () => {
    restoreEnvironmentVariable(
      windowsLauncherStallEnvironmentVariable,
      previousMode,
    )
    restoreEnvironmentVariable(
      windowsLauncherStallMarkerEnvironmentVariable,
      previousMarker,
    )
    restoreEnvironmentVariable(
      windowsLauncherProtocolVersionEnvironmentVariable,
      previousProtocolVersion,
    )
  }
}

describe("Windows launcher startup containment", {
  skip: process.platform !== "win32",
}, () => {
  it("exits the Windows launcher when control closes before target admission", async () => {
    const evidence = await proveWindowsLauncherReadiness({
      executablePath: process.execPath,
      launcherEntryPath: windowsLauncherEntryPath,
      runAsNode: false,
    })

    assert.equal(evidence.assignedToJob, true)
    assert.equal(evidence.identitySavedInSpawnTurn, true)
    assert.equal(evidence.jobHandleInherited, false)
    assert.equal(evidence.targetAdmittedAfterAssignment, false)
    assert.equal(evidence.exitCode, 0)
  })

  it("assigns the Windows launcher before changing descendant work starts", async () => {
    const marker = await markerPath("windows-assignment.txt")
    const run = await runWindowsChildLifetimeTarget(
      {
        executablePath: process.execPath,
        launcherEntryPath: windowsLauncherEntryPath,
        runAsNode: false,
      },
      {
        command: process.execPath,
        args: [fixturePath, "tree-completes", marker],
      },
    )

    assert.equal(run.evidence.assignedToJob, true)
    assert.equal(run.evidence.targetAdmittedAfterAssignment, true)
    assert.equal(run.evidence.jobHandleInherited, false)
    assert.deepEqual(run.result, {
      exitCode: 0,
      signal: null,
      stderr: "",
      stdout: "",
    })
    await assertMarkerStable(marker)
  })

  it("keeps caller cancellation distinct while Windows readiness is pending", async (context) => {
    const marker = await markerPath("caller-cancelled-readiness.txt")
    const restoreLauncherEnvironment = configureWindowsLauncherStall(
      "readiness",
      marker,
    )

    const controller = createChildProcessLifetimeController({
      diagnosticSink() {},
      warnUnconfirmedTree(error): never {
        throw error
      },
      windowsAdapter: createWindowsChildProcessLifetimeAdapter({
        executablePath: process.execPath,
        launcherEntryPath: stalledWindowsLauncherEntryPath,
        runAsNode: false,
      }),
    })
    context.after(async () => {
      await controller.stopAndConfirm()
    })

    try {
      const abortController = new AbortController()
      const launch = controller.launch({
        command: process.execPath,
        proof: "target-exit",
        signal: abortController.signal,
      })
      await waitForMarker(marker, /readiness-pending/)
      const launchRejected = assert.rejects(
        launch,
        (error) => error instanceof DOMException && error.name === "AbortError",
      )

      abortController.abort()

      await completeWithin(launchRejected, childProcessStopGracePeriodMs + 2000)
      await controller.stopAndConfirm()
    } finally {
      restoreLauncherEnvironment()
    }
  })

  it("directs caller cancellation at the Windows group while target start is pending", async (context) => {
    const marker = await markerPath("caller-cancelled-target-start.txt")
    const restoreLauncherEnvironment = configureWindowsLauncherStall(
      "target-start",
      marker,
    )

    const controller = createChildProcessLifetimeController({
      diagnosticSink() {},
      warnUnconfirmedTree(error): never {
        throw error
      },
      windowsAdapter: createWindowsChildProcessLifetimeAdapter({
        executablePath: process.execPath,
        launcherEntryPath: stalledWindowsLauncherEntryPath,
        runAsNode: false,
      }),
    })
    context.after(async () => {
      await controller.stopAndConfirm()
    })

    try {
      const abortController = new AbortController()
      const launch = controller.launch({
        command: process.execPath,
        proof: "target-exit",
        signal: abortController.signal,
      })
      await waitForMarker(marker, /target-start-pending/)
      abortController.abort()
      const tree = await valueWithin(
        launch,
        childProcessStopGracePeriodMs + 2000,
      )
      assert.deepEqual(await tree.outcome, {
        outcome: "unknown",
        reason: "proof-lost",
      })
      await controller.stopAndConfirm()
    } finally {
      restoreLauncherEnvironment()
    }
  })

  for (const pendingPhase of [
    {
      mode: "readiness",
      marker: /readiness-pending/,
      expected: "rejected",
    },
    {
      mode: "target-start",
      marker: /target-start-pending/,
      expected: "unknown",
    },
  ] as const) {
    it(`stops Windows startup while ${pendingPhase.mode} is pending`, async (context) => {
      const marker = await markerPath(`${pendingPhase.mode}.txt`)
      const restoreLauncherEnvironment = configureWindowsLauncherStall(
        pendingPhase.mode,
        marker,
      )

      const controller = createChildProcessLifetimeController({
        diagnosticSink() {},
        warnUnconfirmedTree(error): never {
          throw error
        },
        windowsAdapter: createWindowsChildProcessLifetimeAdapter({
          executablePath: process.execPath,
          launcherEntryPath: stalledWindowsLauncherEntryPath,
          runAsNode: false,
        }),
      })
      context.after(async () => {
        await controller.stopAndConfirm()
      })

      try {
        const launch = controller.launch({
          command: process.execPath,
          proof: "target-exit",
        })
        await waitForMarker(marker, pendingPhase.marker)
        const launchSettled =
          pendingPhase.expected === "rejected"
            ? assert.rejects(launch, /pending child-process launch was stopped/)
            : launch.then(async (tree) => {
                assert.deepEqual(await tree.outcome, {
                  outcome: "unknown",
                  reason: "proof-lost",
                })
              })

        await completeWithin(
          controller.stopAndConfirm(),
          childProcessStopGracePeriodMs + 2000,
        )
        await launchSettled
      } finally {
        restoreLauncherEnvironment()
      }
    })
  }
})
