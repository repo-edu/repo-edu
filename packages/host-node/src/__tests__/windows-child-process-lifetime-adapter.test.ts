import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { performance } from "node:perf_hooks"
import type { Readable, Writable } from "node:stream"
import { describe, it } from "node:test"
import { ChildProcessTreeUnconfirmedError } from "../child-process-lifetime-contract"
import { cleanBeforeTargetAdmission } from "../windows-child-process-lifetime-adapter"
import type { WindowsKillOnCloseJob } from "../windows-job"

function emptyJob(onClose: () => void): WindowsKillOnCloseJob {
  return {
    assign() {},
    close: onClose,
    contains: () => false,
    hasActiveProcesses: () => false,
    saveProcessIdentity() {
      throw new Error("No process identity is needed for this test.")
    },
    terminate() {},
  }
}

describe("Windows child-process cleanup", () => {
  it("releases local resources but retains an unconfirmed assigned job", async () => {
    let jobClosed = false
    const job: WindowsKillOnCloseJob = {
      ...emptyJob(() => {
        jobClosed = true
      }),
      hasActiveProcesses: () => true,
    }
    const child = spawn(
      process.execPath,
      ["-e", "setInterval(() => undefined, 1_000)"],
      { stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"] },
    )
    await once(child, "spawn")

    try {
      await assert.rejects(
        cleanBeforeTargetAdmission({
          assigned: true,
          child,
          controlInput: child.stdio[3] as Writable,
          controlLines: null,
          exit: null,
          forcedStopConfirmationPeriodMs: 0,
          job,
        }),
        ChildProcessTreeUnconfirmedError,
      )
      assert.equal(jobClosed, false)
      assert.equal(
        child.stdio.every(
          (stream) => stream === null || (stream as Readable).destroyed,
        ),
        true,
      )
    } finally {
      const closed = once(child, "close")
      child.kill("SIGKILL")
      await closed
    }
  })

  it("uses the forced-stop period for an unassigned launcher", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    let jobClosed = false
    const cleanup = cleanBeforeTargetAdmission({
      assigned: false,
      child: null,
      controlInput: null,
      controlLines: null,
      exit: new Promise<never>(() => {}),
      forcedStopConfirmationPeriodMs: 40,
      job: emptyJob(() => {
        jobClosed = true
      }),
    })
    let cleanupError: unknown
    void cleanup.catch((error: unknown) => {
      cleanupError = error
    })

    context.mock.timers.tick(39)
    await Promise.resolve()
    assert.equal(cleanupError, undefined)
    assert.equal(jobClosed, false)

    context.mock.timers.tick(1)
    await assert.rejects(cleanup, /Windows unassigned launcher exit timed out/)
    assert.equal(jobClosed, true)
  })

  it("does not extend Windows job confirmation when the system clock moves backwards", async () => {
    const originalDateNow = Date.now
    let clockOffsetMs = 0
    let jobClosed = false
    let checks = 0
    const job: WindowsKillOnCloseJob = {
      ...emptyJob(() => {
        jobClosed = true
      }),
      hasActiveProcesses() {
        checks += 1
        if (checks === 1) {
          clockOffsetMs = -60_000
        }
        return true
      },
    }

    Date.now = () => originalDateNow() + clockOffsetMs
    try {
      const startedAt = performance.now()
      await assert.rejects(
        cleanBeforeTargetAdmission({
          assigned: true,
          child: null,
          controlInput: null,
          controlLines: null,
          exit: null,
          forcedStopConfirmationPeriodMs: 40,
          job,
        }),
        ChildProcessTreeUnconfirmedError,
      )
      assert.equal(jobClosed, false)
      assert.ok(checks >= 1)
      assert.ok(performance.now() - startedAt < 1_000)
    } finally {
      Date.now = originalDateNow
    }
  })
})
