import { execa } from "execa"
import type { Assistant } from "./selection.js"

export const assistantExecutables: Record<Assistant, string> = {
  claude: "claude",
  codex: "codex",
  gemini: "agy",
}

/**
 * The signals that stop a run: Ctrl-C, a closed terminal and a termination
 * request. Each ends a round as Ctrl-C does, so a closed terminal still
 * leaves the round's entry.
 */
export const stopSignals = ["SIGINT", "SIGHUP", "SIGTERM"] as const

/** The error message attached when a stop signal aborts a run's signal. */
export const interruptedMessage = "Interrupted"

/** Whether an abort signal stopped from a stop signal rather than an output failure. */
export function isInterruptedSignal(signal: AbortSignal | undefined): boolean {
  return (
    signal?.aborted === true &&
    signal.reason instanceof Error &&
    signal.reason.message === interruptedMessage
  )
}

export type ProcessRuntime = {
  readonly cwd: string
  readonly executables?: Partial<
    Record<
      Assistant,
      { readonly file: string; readonly args: readonly string[] }
    >
  >
  readonly env?: Readonly<Record<string, string>>
  /**
   * What the commit-msg hook stamps into a commit this round's work lands: the
   * body's phase lines, the auditor's subject mark and a commit round's series
   * label. It is read when a child starts, so the phase lines name the phases
   * that ran by then; a run with no audit stamps nothing.
   */
  readonly commit?: () =>
    | {
        readonly phases: string
        readonly auditor: string | null
        readonly series: string | null
      }
    | undefined
  /** Serious contest findings whose missing winners block a fix commit. */
  readonly openContests?: readonly number[]
  readonly signal?: AbortSignal
}

/**
 * The child's environment. The round's commit stamps travel with it and
 * override any inherited ones, so a phase records the round that ran rather
 * than whatever started it.
 */
function environment(runtime: ProcessRuntime) {
  const stamps = runtime.commit?.()
  const admission = {
    COMMIT_OPEN_CONTESTS: (runtime.openContests ?? []).join(","),
  }
  if (stamps === undefined) return { ...runtime.env, ...admission }
  const { phases, auditor, series } = stamps
  return {
    ...runtime.env,
    ...admission,
    COMMIT_PHASES: phases,
    // A plan round's empty label clears an inherited one, which would turn
    // its records into a commit round's.
    COMMIT_SERIES: series ?? "",
    ...(auditor === null ? {} : { COMMIT_AUDITOR: auditor }),
  }
}

/** The assistant's executable and arguments, as the runtime configures them. */
export function assistantCommand(
  runtime: ProcessRuntime,
  assistant: Assistant,
  args: readonly string[],
) {
  const executable = runtime.executables?.[assistant]
  return {
    file: executable?.file ?? assistantExecutables[assistant],
    args: [...(executable?.args ?? []), ...args],
  }
}

function launch(
  runtime: ProcessRuntime,
  assistant: Assistant,
  args: readonly string[],
  input?: string,
) {
  const invocation = assistantCommand(runtime, assistant, args)
  return execa(invocation.file, invocation.args, {
    cwd: runtime.cwd,
    env: environment(runtime),
    input,
    buffer: false,
    reject: false,
    cancelSignal: runtime.signal,
    forceKillAfterDelay: 5000,
  })
}

export type AssistantProcess = ReturnType<typeof launch>

export async function readProcessLines(
  child: AssistantProcess,
  from: "stdout" | "stderr",
  consume: (line: string) => Promise<void>,
): Promise<void> {
  for await (const line of child.iterable({ from })) {
    try {
      await consume(line)
    } catch (error) {
      // Execa's iterator return waits for the child. Stop it before unwinding.
      child.kill()
      throw error
    }
  }
}

/** Owns a child through stream consumption, cancellation and final settlement. */
export async function withAssistantProcess<T>(
  runtime: ProcessRuntime,
  assistant: Assistant,
  args: readonly string[],
  input: string | undefined,
  consume: (child: AssistantProcess) => Promise<T>,
  diagnostic: (text: string) => Promise<void>,
  /**
   * The failure code the last completed turn named, read once the streams have
   * ended. An exit with that code alone is that turn's own ending.
   */
  failingExit?: () => number | undefined,
): Promise<T> {
  const interruption = new AbortController()
  const signal =
    runtime.signal === undefined
      ? interruption.signal
      : AbortSignal.any([interruption.signal, runtime.signal])
  const child = launch({ ...runtime, signal }, assistant, args, input)
  // The assistant process shares the terminal's process group, so Ctrl-C and
  // a closed terminal reach it too; cancellation prevents further work even
  // when that process handles the signal and exits with a successful code.
  const interrupt = () => interruption.abort(new Error(interruptedMessage))
  for (const stop of stopSignals) process.on(stop, interrupt)
  const work = consume(child)
  const stderr = readProcessLines(child, "stderr", diagnostic)
  try {
    const [value, , result] = await Promise.all([work, stderr, child])
    // Execa's cancellation message includes the whole command and inline schema.
    if (result.isCanceled && isInterruptedSignal(signal)) throw signal.reason
    const named = failingExit?.()
    const ownEnding =
      named !== undefined && result.exitCode === named && !result.isCanceled
    if (result.failed && !ownEnding) throw result
    return value
  } finally {
    // A consumer failure must not leave the assistant process running or
    // readers unobserved.
    child.kill()
    await Promise.allSettled([work, stderr, child])
    for (const stop of stopSignals) process.off(stop, interrupt)
  }
}
