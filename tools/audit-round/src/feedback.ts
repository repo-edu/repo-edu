import { z } from "zod"
import type {
  AssistantTurnInput,
  PhaseControlResult,
  SessionContext,
} from "./phase.js"
import type { ModelTokenUsage } from "./round-data.js"

export const selectionSchema = z.object({
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
})
export type ModelSelection = z.infer<typeof selectionSchema>

/**
 * The release each model name the settings may pin resolves to, as the assistant
 * answered at startup. A name the assistant was not asked about runs as written.
 */
export type ModelReleases = ReadonlyMap<string, string>

export type Feedback =
  | { readonly type: "session"; readonly sessionId: string }
  | { readonly type: "model"; readonly selection: ModelSelection }
  | ({ readonly type: "context" } & SessionContext)
  | { readonly type: "compaction" }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "structured-result"; readonly value: unknown }
  | { readonly type: "diagnostic"; readonly text: string }
  | {
      readonly type: "tokens"
      /** Each assistant reports the session's latest running total. */
      readonly update:
        | {
            readonly kind: "models"
            readonly models: readonly ModelTokenUsage[]
          }
        | {
            readonly kind: "selected-model"
            readonly tokens: Omit<ModelTokenUsage, "model">
          }
    }
  | {
      readonly type: "tool"
      /** Present once per invocation, including completed file changes. */
      readonly invocation: string | null
      readonly detail: unknown
      readonly stage: "started" | "completed"
    }

/**
 * Turn evidence stays with the invocation, outside display state. `final` is
 * a turn's text and `complete` marks a finished turn; a session may hold
 * several, and the invocation reads the last turn's text as the phase result.
 */
export type AssistantEvent =
  | Feedback
  | {
      readonly type: "final"
      readonly text: string | undefined
      readonly structuredOutput?: unknown
    }
  | CompletedTurn

export type CompletedTurn = {
  readonly type: "complete"
  /**
   * The failure code the assistant process exits with when this turn is its
   * last, although the turn delivered its answer.
   */
  readonly failingExit?: number
}

/**
 * Where an invocation's output goes. Starting one opens its own recorder, so
 * vetters of one panel that run at the same time never share a record: each
 * event reaches the recorder of the invocation that produced it.
 */
export type PhaseOutput = {
  readonly start: (
    input: AssistantTurnInput,
    prompt: string,
  ) => Promise<PhaseRecorder>
}

/**
 * The same output with one more step after each event a started invocation
 * records, for a caller that checks what the assistant reports.
 */
export function observedOutput(
  output: PhaseOutput,
  after: (feedback: Feedback) => Promise<void> | void,
): PhaseOutput {
  return {
    start: async (input, prompt) => {
      const recorder = await output.start(input, prompt)
      return {
        ...recorder,
        observe: async (feedback) => {
          await recorder.observe(feedback)
          await after(feedback)
        },
      }
    },
  }
}

/** One started invocation's events and ending. */
export type PhaseRecorder = {
  readonly observe: (feedback: Feedback) => Promise<void>
  readonly finish: (
    result: PhaseControlResult,
    outcome?: string | null,
  ) => Promise<void>
  /**
   * Ends the invocation's live output even after a required write fails. An
   * invocation that never finished keeps the time and tokens it spent.
   */
  readonly release: (reason?: string) => void
}

export const eventSchema = z.looseObject({ type: z.string().min(1) })
export const tokenSchema = z.number().int().nonnegative()

/**
 * An error as text for the user. A failed schema check lists its issues on
 * their own lines below the caller's label, because the schema library's own
 * message is a JSON list.
 */
export function errorMessage(error: unknown): string {
  if (error instanceof z.ZodError) return `\n${z.prettifyError(error)}`
  return error instanceof Error ? error.message : String(error)
}
