import type { ClosedRoundFiles } from "./evidence.js"
import { errorMessage } from "./feedback.js"
import type { LifecycleCommit } from "./git-commit.js"
import type { OpenDeferral } from "./open-deferrals.js"
import { closePhase } from "./phase-runs.js"
import type { RoundDependencies } from "./round-dependencies.js"
import type { RoundFailure } from "./round-setup.js"
import type { RoundSettings } from "./settings.js"
import { planStem, type RoundContext } from "./target.js"

export type CloseInput = RoundContext & {
  /** The active plan the close archives. */
  readonly plan: string
  /** The close session's own capability tag and model record for its commits. */
  readonly tag: string
  readonly record: string
  /** Why an episode that never shipped is abandoned; null for a completed plan. */
  readonly reason: string | null
  /** Open deferrals resolved before the close session starts. */
  readonly deferrals: readonly OpenDeferral[]
}

export type CloseResult =
  | {
      readonly status: "finished"
      /** The runner's own commit of the archived round data, or null when the plan had none. */
      readonly archived: LifecycleCommit | null
      /** The plan's round files the runner moved out of the round folder. */
      readonly moved: ClosedRoundFiles
    }
  | RoundFailure

/**
 * Loop-close runs alone, on its own settings, and belongs to no round. The
 * session cannot tell its own capability, so it receives the tag and model
 * record its commits carry; its workflow owns the plan move and the commits.
 * The runner itself then moves and commits the plan's round data, and moves
 * the plan's other round files into its own folder of the evidence checkout,
 * so neither depends on the session remembering it.
 */
export async function runClose(
  input: CloseInput,
  dependencies: Pick<
    RoundDependencies,
    "runPhase" | "fileExists" | "archiveRoundData" | "moveRoundFiles"
  >,
  settings: RoundSettings,
): Promise<CloseResult> {
  const run = closePhase(settings)
  const {
    cwd,
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    roundKind,
  } = input
  const context = {
    cwd,
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    roundKind,
  }
  const close = await dependencies.runPhase.close({
    phase: "close",
    ...run,
    ...context,
    arguments:
      input.reason === null
        ? [input.plan, input.tag, input.record, { deferrals: input.deferrals }]
        : [
            input.plan,
            input.tag,
            input.record,
            { deferrals: input.deferrals },
            input.reason,
          ],
    sessionId: null,
  })
  if (close.status === "failed")
    return { ...close, phase: "close", ...run, ...context }
  // The move is the close; a session that finished without it closed nothing.
  const failed = (reason: string): CloseResult => ({
    status: "failed",
    sessionId: close.sessionId,
    phase: "close",
    ...run,
    ...context,
    reason,
  })
  try {
    if (await dependencies.fileExists(input.plan))
      return failed(
        `The finished close left ${input.plan} in the active folder`,
      )
    const stem = planStem(input.plan)
    const archived = await dependencies.archiveRoundData(
      stem,
      input.tag,
      input.record,
    )
    const moved = await dependencies.moveRoundFiles(stem)
    return { status: "finished", archived, moved }
  } catch (error) {
    return failed(errorMessage(error))
  }
}
