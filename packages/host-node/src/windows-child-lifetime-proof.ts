import type { Readable } from "node:stream"
import type { ProcessResult } from "@repo-edu/host-runtime-contract"
import { ChildProcessTreeUnconfirmedError } from "./child-process-lifetime-contract.js"
import {
  childProcessForcedStopConfirmationPeriodMs,
  childProcessStopGracePeriodMs,
} from "./child-process-lifetime-controller.js"
import {
  defaultAdapterOperations,
  forcedJobExitCode,
  formatLauncherExit,
  launchAssignedTarget,
  launcherTimeoutMs,
  requiredInput,
  startAssignedLauncher,
  type WindowsChildLifetimeEvidence,
  type WindowsChildLifetimeRuntime,
  waitForJobExit,
  withTimeout,
} from "./windows-child-process-lifetime-adapter.js"
import type { WindowsChildLifetimeTarget } from "./windows-launcher-protocol.js"

export type WindowsChildLifetimeRun = {
  readonly evidence: WindowsChildLifetimeEvidence & {
    readonly targetAdmittedAfterAssignment: true
  }
  readonly result: ProcessResult
}

// The launcher protocol never carries stdin text. The proof runner writes it
// to the target's input itself, so the field belongs to this request type.
export type WindowsChildLifetimeProofTarget = WindowsChildLifetimeTarget & {
  readonly stdinText?: string
}

function releaseProofStreams(
  tree: Awaited<ReturnType<typeof launchAssignedTarget>>["tree"],
  failure: unknown,
): void {
  for (const stream of [tree.stdin, tree.stdout, tree.stderr]) {
    if (!stream.destroyed) {
      stream.once("error", () => {})
      stream.destroy(failure instanceof Error ? failure : undefined)
    }
  }
}

function collectOutput(stream: Readable): Promise<string> {
  stream.setEncoding("utf8")
  let output = ""
  stream.on("data", (chunk: string) => {
    output += chunk
  })
  return new Promise((resolve, reject) => {
    stream.once("error", reject)
    stream.once("end", () => {
      resolve(output)
    })
  })
}

export async function runWindowsChildLifetimeTarget(
  runtime: WindowsChildLifetimeRuntime,
  target: WindowsChildLifetimeProofTarget,
): Promise<WindowsChildLifetimeRun> {
  const run = await launchAssignedTarget(runtime, target, {
    forcedStopConfirmationPeriodMs: childProcessForcedStopConfirmationPeriodMs,
    gracefulStopPeriodMs: childProcessStopGracePeriodMs,
  })
  const stdout = collectOutput(run.tree.stdout)
  const stderr = collectOutput(run.tree.stderr)
  const output = Promise.all([stdout, stderr]).then(
    ([capturedStdout, capturedStderr]) =>
      ({ status: "fulfilled", capturedStdout, capturedStderr }) as const,
    (failure: unknown) => ({ status: "rejected", failure }) as const,
  )
  run.tree.stdin.end(target.stdinText)

  const terminal = await run.tree.result
  if ("outcome" in terminal) {
    let failure = terminal.failure
    try {
      await run.tree.stopAndConfirm()
    } catch (cleanupFailure) {
      failure = new AggregateError(
        [failure, cleanupFailure],
        "The Windows lifetime proof was lost and its target could not be confirmed stopped.",
      )
    }
    releaseProofStreams(run.tree, failure)
    await output
    throw failure instanceof Error ? failure : new Error(String(failure))
  }

  // Confirmation settles the launcher's completion proof, so the known exit
  // facts count only after the tree is confirmed gone.
  try {
    const confirmation = await run.tree.stopAndConfirm()
    if (confirmation.outcome === "proof-lost") {
      throw confirmation.failure instanceof Error
        ? confirmation.failure
        : new Error(String(confirmation.failure))
    }
  } catch (confirmationFailure) {
    releaseProofStreams(run.tree, confirmationFailure)
    await output
    throw confirmationFailure
  }

  const captured = await output
  if (captured.status === "rejected") {
    throw captured.failure
  }
  if (run.admission !== "confirmed") {
    throw new Error(
      "The Windows launcher returned a known result without confirmed target admission.",
    )
  }

  return {
    evidence: run.evidence,
    result: {
      ...terminal,
      stdout: captured.capturedStdout,
      stderr: captured.capturedStderr,
    },
  }
}

export type WindowsLauncherReadinessEvidence = WindowsChildLifetimeEvidence & {
  readonly targetAdmittedAfterAssignment: false
  readonly exitCode: 0
}

export async function proveWindowsLauncherReadiness(
  runtime: WindowsChildLifetimeRuntime,
): Promise<WindowsLauncherReadinessEvidence> {
  const launcher = await startAssignedLauncher(
    runtime,
    [],
    childProcessForcedStopConfirmationPeriodMs,
    defaultAdapterOperations,
  )
  let evidence: WindowsLauncherReadinessEvidence | undefined
  let readinessFailure: unknown
  try {
    launcher.closeControl()
    requiredInput(launcher.child).end()
    const exit = await withTimeout(launcher.exit, "Windows ready launcher exit")
    if (exit.code !== 0 || exit.signal !== null) {
      throw new Error(
        `The ready Windows launcher did not exit cleanly: ${formatLauncherExit(exit)}`,
      )
    }
    if (!(await waitForJobExit(launcher.job, launcherTimeoutMs))) {
      throw new Error("The ready Windows launcher remained in its job.")
    }
    evidence = {
      ...launcher.evidence,
      targetAdmittedAfterAssignment: false,
      exitCode: 0,
    }
  } catch (error) {
    readinessFailure = error
  }

  let cleanupFailure: unknown
  try {
    if (launcher.job.hasActiveProcesses()) {
      launcher.job.terminate(forcedJobExitCode)
      if (
        !(await waitForJobExit(
          launcher.job,
          childProcessForcedStopConfirmationPeriodMs,
        ))
      ) {
        cleanupFailure = new ChildProcessTreeUnconfirmedError(
          "The ready Windows launcher remained after its forced stop.",
        )
      }
    }
  } catch (error) {
    cleanupFailure = error
  } finally {
    // An unconfirmed Windows job keeps its kill-on-close handle until the
    // host process exits.
    if (cleanupFailure instanceof ChildProcessTreeUnconfirmedError) {
      launcher.releaseLocalResources()
    } else {
      launcher.closeResources()
    }
  }

  if (cleanupFailure !== undefined) {
    if (readinessFailure !== undefined) {
      throw new ChildProcessTreeUnconfirmedError(
        "The Windows launcher readiness proof failed and its job could not be confirmed stopped.",
        { cause: new AggregateError([readinessFailure, cleanupFailure]) },
      )
    }
    throw cleanupFailure
  }
  if (readinessFailure !== undefined) {
    throw readinessFailure
  }
  if (evidence === undefined) {
    throw new Error(
      "The Windows launcher readiness proof returned no evidence.",
    )
  }
  return evidence
}
