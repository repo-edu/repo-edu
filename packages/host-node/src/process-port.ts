import type { Readable, Writable } from "node:stream"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import type {
  GitCommandPort,
  GitCommandRequest,
  ProcessOutputEncoding,
  ProcessPort,
  ProcessRequest,
  ProcessResult,
} from "@repo-edu/host-runtime-contract"
import {
  ChildProcessLaunchRefusedError,
  type ChildProcessLifetimeController,
  ChildProcessTreeUnconfirmedError,
} from "./child-process-lifetime.js"

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new CommandOutcomeError({ disposition: "stopped", result: null })
  }
}

function completeEnvironment(
  environment: Readonly<Record<string, string>> | undefined,
): NodeJS.ProcessEnv {
  return environment ?? process.env
}

// Repository-binding Git environment variables from
// `git rev-parse --local-env-vars`, keeping `GIT_CONFIG_PARAMETERS` and
// `GIT_CONFIG_COUNT` so inherited Git config entries stay intact.
const INHERITED_GIT_LOCAL_ENV_VARS = new Set([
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
])

function completeGitEnvironment(
  environment: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const base =
    environment ??
    Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined &&
          !INHERITED_GIT_LOCAL_ENV_VARS.has(entry[0].toUpperCase()),
      ),
    )
  return { ...base, LC_ALL: "C" }
}

async function collectOutput(
  stream: Readable,
  encoding: ProcessOutputEncoding,
): Promise<string> {
  stream.setEncoding(encoding)
  let output = ""
  for await (const chunk of stream) {
    output += String(chunk)
  }
  return output
}

function writeInput(
  stream: Writable,
  input: string | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once("error", reject)
    stream.once("finish", resolve)
    stream.end(input)
  })
}

export function createNodeProcessPort(
  childProcessLifetimeController: ChildProcessLifetimeController,
): ProcessPort {
  return {
    cancellation: "best-effort",

    async run(request: ProcessRequest): Promise<ProcessResult> {
      throwIfAborted(request.signal)

      const child = await childProcessLifetimeController
        .launch({
          command: request.command,
          args: request.args,
          cwd: request.cwd,
          env: completeEnvironment(request.env),
          proof: "target-exit",
          signal: request.signal,
        })
        .catch((error: unknown) => {
          if (error instanceof ChildProcessTreeUnconfirmedError)
            throw new CommandOutcomeError({
              disposition: "uncertain",
              reason: "confirmation-expired",
              message: error.message,
            })
          if (error instanceof DOMException && error.name === "AbortError")
            throw new CommandOutcomeError({
              disposition: "stopped",
              result: null,
            })
          if (error instanceof ChildProcessLaunchRefusedError) {
            const place =
              request.cwd === undefined ? "" : ` in '${request.cwd}'`
            throw new CommandOutcomeError({
              disposition: "completed",
              completion: {
                status: "failed",
                error: {
                  type: "effect",
                  message: `Could not start '${request.command}'${place}: ${error.message}`,
                },
                result: null,
              },
            })
          }
          throw error
        })
      const failStream = (error: unknown): void => {
        child.reportProofLost(error)
      }
      // `null` marks output the port could not read in full.
      const stdout = collectOutput(
        child.stdout,
        request.stdoutEncoding ?? "utf8",
      ).catch((error: unknown) => {
        failStream(error)
        return null
      })
      const stderr = collectOutput(child.stderr, "utf8").catch(
        (error: unknown) => {
          failStream(error)
          return null
        },
      )
      const input = writeInput(child.stdin, request.stdinText).catch(failStream)

      const [outcome, capturedStdout, capturedStderr] = await Promise.all([
        child.outcome,
        stdout,
        stderr,
        input,
      ])
      if (outcome.outcome === "unknown") {
        throw new CommandOutcomeError({
          disposition: "uncertain",
          reason: outcome.reason,
          message: "The command result could not be confirmed.",
        })
      }
      if (outcome.outcome === "cancelled") {
        throw new CommandOutcomeError({ disposition: "stopped", result: null })
      }
      // The controller makes a run unknown when a stream fails before it
      // chooses the outcome. Output lost after that choice is still no
      // result, so the port gives the same answer instead of short output.
      if (capturedStdout === null || capturedStderr === null) {
        throw new CommandOutcomeError({
          disposition: "uncertain",
          reason: "proof-lost",
          message: "The command output could not be read in full.",
        })
      }
      return {
        ...outcome.value,
        stdout: capturedStdout,
        stderr: capturedStderr,
      }
    },
  }
}

export function createNodeGitCommandPort(
  processPort: ProcessPort,
): GitCommandPort {
  return {
    cancellation: processPort.cancellation,

    async run(request: GitCommandRequest): Promise<ProcessResult> {
      return await processPort.run({
        command: "git",
        args: request.args,
        cwd: request.cwd,
        env: completeGitEnvironment(request.env),
        stdinText: request.stdinText,
        stdoutEncoding: request.stdoutEncoding,
        signal: request.signal,
      })
    },
  }
}
