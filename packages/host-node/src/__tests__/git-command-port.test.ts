import assert from "node:assert/strict"
import { PassThrough, Readable, Writable } from "node:stream"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import type {
  ProcessPort,
  ProcessRequest,
  ProcessResult,
} from "@repo-edu/host-runtime-contract"
import type {
  ChildProcessLifetimeController,
  ChildProcessLifetimeLaunch,
  ChildProcessLifetimePlatformAdapter,
  OwnedChildProcessTree,
} from "../child-process-lifetime.js"
import { createChildProcessLifetimeController } from "../child-process-lifetime.js"
import { createNodeGitCommandPort, createNodeProcessPort } from "../index.js"

describe("createNodeGitCommandPort", () => {
  it("wraps the process port with the system git command", async () => {
    const captured: ProcessRequest[] = []
    const processPort: ProcessPort = {
      cancellation: "best-effort",
      async run(request: ProcessRequest): Promise<ProcessResult> {
        captured.push(request)

        return {
          exitCode: 0,
          signal: null,
          stdout: "ok",
          stderr: "",
        }
      },
    }

    const gitPort = createNodeGitCommandPort(processPort)
    const abortController = new AbortController()
    const result = await gitPort.run({
      args: ["log", "--follow", "--", "README.md"],
      cwd: "/tmp/repo-edu",
      env: { GIT_TERMINAL_PROMPT: "0" },
      stdinText: "stdin",
      stdoutEncoding: "base64",
      signal: abortController.signal,
    })

    assert.equal(gitPort.cancellation, "best-effort")
    assert.deepStrictEqual(captured, [
      {
        command: "git",
        args: ["log", "--follow", "--", "README.md"],
        cwd: "/tmp/repo-edu",
        env: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        stdinText: "stdin",
        stdoutEncoding: "base64",
        signal: abortController.signal,
      },
    ])
    assert.deepStrictEqual(result, {
      exitCode: 0,
      signal: null,
      stdout: "ok",
      stderr: "",
    })
  })

  it("adds the fixed locale and drops inherited repository-binding Git variables when no env is supplied", async () => {
    const hostVariable = "REPO_EDU_GIT_PORT_HOST_VARIABLE"
    const droppedVars = [
      "GIT_ALTERNATE_OBJECT_DIRECTORIES",
      "GIT_COMMON_DIR",
      "GIT_CONFIG",
      "GIT_DIR",
      "GIT_GRAFT_FILE",
      "GIT_IMPLICIT_WORK_TREE",
      "GIT_INDEX_FILE",
      "GIT_NO_REPLACE_OBJECTS",
      "GIT_OBJECT_DIRECTORY",
      "GIT_PREFIX",
      "GIT_REPLACE_REF_BASE",
      "GIT_SHALLOW_FILE",
      "GIT_WORK_TREE",
    ]
    const keptVars: Record<string, string> = {
      [hostVariable]: "host-value",
      GIT_CONFIG_PARAMETERS: "'color.ui=false'",
      GIT_CONFIG_COUNT: "0",
    }
    const touchedKeys = [...droppedVars, "Git_Dir", ...Object.keys(keptVars)]
    const previous = new Map<string, string | undefined>(
      touchedKeys.map((key) => [key, process.env[key]]),
    )
    let receivedEnvironment: Readonly<Record<string, string>> | undefined
    const processPort: ProcessPort = {
      cancellation: "best-effort",
      async run(request): Promise<ProcessResult> {
        receivedEnvironment = request.env
        return {
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "",
        }
      },
    }

    try {
      for (const [key, value] of Object.entries(keptVars)) {
        process.env[key] = value
      }
      for (const key of droppedVars) {
        process.env[key] = `/other/${key}`
      }
      process.env.Git_Dir = "/other/mixed-case"

      await createNodeGitCommandPort(processPort).run({ args: ["status"] })

      assert.ok(receivedEnvironment)
      for (const [key, value] of Object.entries(keptVars)) {
        assert.equal(receivedEnvironment[key], value)
      }
      assert.equal(receivedEnvironment.LC_ALL, "C")
      for (const key of [...droppedVars, "Git_Dir"]) {
        assert.equal(key in receivedEnvironment, false)
      }
      assert.equal(
        Object.keys(receivedEnvironment).some(
          (key) => key.toUpperCase() === "GIT_DIR",
        ),
        false,
      )

      // Also check mixed-case Git_Dir on its own without uppercase GIT_DIR.
      delete process.env.GIT_DIR
      process.env.Git_Dir = "/other/mixed-case-only"
      await createNodeGitCommandPort(processPort).run({ args: ["status"] })
      assert.ok(receivedEnvironment)
      assert.equal("Git_Dir" in receivedEnvironment, false)
      assert.equal(
        Object.keys(receivedEnvironment).some(
          (key) => key.toUpperCase() === "GIT_DIR",
        ),
        false,
      )
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }
  })

  it("routes Git through one controller-owned tree", async () => {
    const launches: ChildProcessLifetimeLaunch[] = []
    let callerReportedFacts = 0
    const controller: ChildProcessLifetimeController = {
      async launch<TCompleted, TFailed>(request: ChildProcessLifetimeLaunch) {
        launches.push(request)
        const owned = {
          stdin: new Writable({
            write(_chunk, _encoding, done) {
              done()
            },
          }),
          stdout: Readable.from(["git output"]),
          stderr: Readable.from([]),
          outcome: Promise.resolve({
            outcome: "completed" as const,
            targetResult: { exitCode: 0, signal: null },
            value: { exitCode: 0, signal: null },
          }),
          requestCancellation() {},
          reportFailure() {
            callerReportedFacts += 1
          },
          reportProofLost() {
            callerReportedFacts += 1
          },
          reportResult() {
            callerReportedFacts += 1
          },
        }
        return owned as unknown as OwnedChildProcessTree<TCompleted, TFailed>
      },
      async stopAndConfirm() {
        return { outcome: "confirmed" }
      },
    }

    const result = await createNodeGitCommandPort(
      createNodeProcessPort(controller),
    ).run({
      args: ["status", "--short"],
      cwd: "/tmp/repo-edu",
      env: { GIT_TERMINAL_PROMPT: "0" },
      stdinText: "input",
    })

    assert.equal(launches.length, 1)
    assert.equal(launches[0]?.command, "git")
    assert.deepEqual(launches[0]?.args, ["status", "--short"])
    assert.equal(launches[0]?.proof, "target-exit")
    assert.equal(callerReportedFacts, 0)
    assert.equal(result.stdout, "git output")
  })

  it("settles process-port cancellation through the controller's bounded stop", async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    )
    const terminal = Promise.withResolvers<{
      exitCode: null
      signal: string
    }>()
    let stopConfirmations = 0
    const windowsAdapter: ChildProcessLifetimePlatformAdapter = {
      async launch(_request) {
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        return {
          stdin,
          stdout,
          stderr,
          result: terminal.promise,
          async stopAndConfirm() {
            stopConfirmations += 1
            stdin.end()
            stdout.end()
            stderr.end()
            terminal.resolve({ exitCode: null, signal: "SIGTERM" })
            return { outcome: "confirmed" }
          },
        }
      },
    }

    try {
      Object.defineProperty(process, "platform", {
        ...platformDescriptor,
        value: "win32",
      })
      const abortController = new AbortController()
      const processPort = createNodeProcessPort(
        createChildProcessLifetimeController({
          diagnosticSink() {},
          warnUnconfirmedTree(error): never {
            throw error
          },
          windowsAdapter,
        }),
      )
      const result = processPort.run({
        command: "waiting-target",
        args: [],
        signal: abortController.signal,
      })

      abortController.abort()

      await assert.rejects(
        result,
        (error) =>
          error instanceof CommandOutcomeError &&
          error.outcome.disposition === "stopped",
      )
      assert.equal(stopConfirmations, 1)
    } finally {
      if (platformDescriptor) {
        Object.defineProperty(process, "platform", platformDescriptor)
      }
    }
  })
})
