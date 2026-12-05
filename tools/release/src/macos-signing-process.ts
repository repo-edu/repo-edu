import { execFile } from "node:child_process"

export type ProcessRunnerResult = {
  readonly stdout: string
  readonly stderr: string
}

export type ProcessRunner = (
  command: string,
  args: readonly string[],
) => Promise<ProcessRunnerResult>
const sensitiveArgumentFlags = new Set([
  "-p",
  "-P",
  "-k",
  "--key",
  "--key-id",
  "--issuer",
  "--password",
  "--apple-id",
  "--team-id",
])

export async function defaultProcessRunner(
  command: string,
  args: readonly string[],
): Promise<ProcessRunnerResult> {
  return await new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      { encoding: "utf8", maxBuffer: 1024 * 1024 * 10 },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stdout, stderr }))
          return
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) })
      },
    )
  })
}

export async function runCommand(
  runner: ProcessRunner,
  label: string,
  command: string,
  args: readonly string[],
): Promise<ProcessRunnerResult> {
  try {
    return await runner(command, args)
  } catch (error) {
    throw new Error(`${label} failed: ${formatProcessFailure(error, args)}`)
  }
}

function formatProcessFailure(error: unknown, args: readonly string[]): string {
  if (error instanceof Error) {
    const processError = error as Error & {
      readonly code?: unknown
      readonly signal?: unknown
      readonly stderr?: unknown
      readonly stdout?: unknown
    }
    const summary = formatProcessFailureSummary(processError, args)
    const stderr =
      typeof processError.stderr === "string"
        ? redactSensitiveArguments(processError.stderr.trim(), args)
        : ""
    const stdout =
      typeof processError.stdout === "string"
        ? redactSensitiveArguments(processError.stdout.trim(), args)
        : ""
    return [summary, stderr, stdout].filter(Boolean).join("\n")
  }
  return redactSensitiveArguments(String(error), args)
}

function formatProcessFailureSummary(
  error: Error & { readonly code?: unknown; readonly signal?: unknown },
  args: readonly string[],
): string {
  const details = [
    error.code === undefined ? "" : `exit code ${String(error.code)}`,
    error.signal === undefined ? "" : `signal ${String(error.signal)}`,
  ].filter(Boolean)

  if ("cmd" in error || details.length > 0) {
    return details.length > 0
      ? `process failed (${details.join(", ")})`
      : "process failed"
  }

  return redactSensitiveArguments(error.message, args)
}

function redactSensitiveArguments(
  value: string,
  args: readonly string[],
): string {
  let redacted = value
  for (const secret of collectSensitiveArgumentValues(args)) {
    redacted = redacted.replaceAll(secret, "[redacted]")
  }
  return redacted
}

function collectSensitiveArgumentValues(
  args: readonly string[],
): readonly string[] {
  const secrets = new Set<string>()
  for (let index = 0; index < args.length - 1; index += 1) {
    const flag = args[index]
    const secret = args[index + 1]
    if (flag && secret && sensitiveArgumentFlags.has(flag)) {
      secrets.add(secret)
    }
  }
  return [...secrets].sort((left, right) => right.length - left.length)
}
