export type ProcessCancellation =
  | "non-cancellable"
  | "best-effort"
  | "cooperative"

/** `base64` keeps binary standard output intact; `utf8` is the default. */
export type ProcessOutputEncoding = "utf8" | "base64"

export type ProcessRequest = {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  stdinText?: string
  stdoutEncoding?: ProcessOutputEncoding
  signal?: AbortSignal
}

export type ProcessResult = {
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
}

export type ProcessPort = {
  cancellation: ProcessCancellation
  run(request: ProcessRequest): Promise<ProcessResult>
}

export type GitCommandRequest = {
  args: string[]
  cwd?: string
  env?: Record<string, string>
  stdinText?: string
  stdoutEncoding?: ProcessOutputEncoding
  signal?: AbortSignal
}

export type GitCommandPort = {
  cancellation: ProcessCancellation
  run(request: GitCommandRequest): Promise<ProcessResult>
}
