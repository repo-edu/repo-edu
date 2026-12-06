import {
  type AppValidationIssue,
  type CommandFailure,
  CommandOutcomeError,
  isAppError,
  type WorkflowHandler,
  type WorkflowId,
} from "@repo-edu/application-contract"
import type { GitEffectFailure } from "@repo-edu/integrations-git-contract"

/** Call only at a workflow-owned boundary that has not started mutation. */
export function commandRefusal(error: CommandFailure): CommandOutcomeError {
  return new CommandOutcomeError({ disposition: "refused", error })
}

export function commandValidationError(
  message: string,
  issues: AppValidationIssue[],
): CommandOutcomeError {
  return commandRefusal({ type: "validation", message, issues })
}

/** A sequential workflow has awaited its previous effect before checking here. */
export function commandThrowIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new CommandOutcomeError({ disposition: "stopped", result: null })
}

/** These handlers only read outside data and compose an uncommitted value.
 * Their owner therefore proves absence of mutation independently of category. */
export function readOnlyCommand<K extends WorkflowId>(
  handler: WorkflowHandler<K>,
): WorkflowHandler<K> {
  return (input, options) => commandPreparation(() => handler(input, options))
}

export async function commandPreparation<T>(
  body: () => T | Promise<T>,
): Promise<T> {
  try {
    return await body()
  } catch (error) {
    if (error instanceof CommandOutcomeError) throw error
    if (isAppError(error)) {
      switch (error.type) {
        case "cancelled":
          throw new CommandOutcomeError({
            disposition: "stopped",
            result: null,
          })
        case "validation":
        case "not-found":
        case "conflict":
        case "provider":
          throw commandRefusal(error)
      }
    }
    if (error instanceof DOMException && error.name === "AbortError")
      throw new CommandOutcomeError({ disposition: "stopped", result: null })
    throw error
  }
}

/** Call only after the effect owner proved that its run ended. */
export function commandCompletedFailure(
  error: CommandFailure,
): CommandOutcomeError {
  return new CommandOutcomeError<never>({
    disposition: "completed",
    completion: { status: "failed", error, result: null },
  })
}

/** A port's effect ended with a known failure and nothing keeps running. */
export function isCompletedCommandFailure(
  error: unknown,
): error is CommandOutcomeError {
  return (
    error instanceof CommandOutcomeError &&
    error.outcome.disposition === "completed" &&
    error.outcome.completion.status === "failed"
  )
}

export function isGitEffectFailure(error: unknown): error is GitEffectFailure {
  return (
    error instanceof Error && "type" in error && error.type === "git-effect"
  )
}

/** One item's provider write was answered with a refusal. A run over several
 * items warns and goes on; a stop or a failure without an outcome ends it. */
export function isCompletedGitEffectFailure(
  error: unknown,
): error is GitEffectFailure {
  return isGitEffectFailure(error) && error.disposition === "completed"
}

/** The Git adapter owns request, response and sequential-stop proof. Only an
 * exclusive command calls this; ordinary calls normalise the same failure to
 * an `AppError`. */
export function rethrowGitEffectFailure(error: unknown): void {
  if (!isGitEffectFailure(error)) return
  if (error.disposition === "stopped") {
    throw new CommandOutcomeError({ disposition: "stopped", result: null })
  }
  throw commandCompletedFailure({ type: "effect", message: error.message })
}

export async function mapConcurrent<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  limit: number,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0

  async function worker() {
    while (next < items.length) {
      const index = next++
      try {
        results[index] = await fn(items[index])
      } catch (error) {
        next = items.length
        throw error
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker(),
  )
  const endings = await Promise.allSettled(workers)
  const failures = endings.flatMap((ending) =>
    ending.status === "rejected" ? [ending.reason as unknown] : [],
  )
  // Every started effect must have proof. One stop cannot hide a sibling's loss.
  const terminal = failures.findIndex(
    (error) =>
      !(error instanceof CommandOutcomeError) ||
      (error.outcome.disposition === "uncertain" &&
        error.outcome.reason === "proof-lost"),
  )
  if (terminal !== -1) throw failures[terminal]
  const unknown = failures.find(
    (error) =>
      error instanceof CommandOutcomeError &&
      error.outcome.disposition === "uncertain",
  )
  if (unknown !== undefined) throw unknown
  if (failures.length > 0) throw failures[0]
  return results
}
