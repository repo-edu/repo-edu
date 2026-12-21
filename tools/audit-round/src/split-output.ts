import { mkdir, open } from "node:fs/promises"
import { join } from "node:path"
import { join as shellJoin } from "shellwords"
import { type AssistantRuntime, runAssistantPhase } from "./assistant.js"
import type { ExecutionContext } from "./context.js"
import { type ModelReleases, observedOutput } from "./feedback.js"
import { readPreviousRoundModels } from "./model-change.js"
import { type OutputOptions, RoundOutput } from "./output.js"
import type { RunEntry } from "./output-format.js"
import type { PhaseInput } from "./phase.js"
import { splitRoles } from "./phase-runs.js"
import { type Assistant, efforts, selectionTag } from "./selection.js"
import type { RoundSettings } from "./settings.js"
import {
  namesSavedDesign,
  runCheck,
  runSplit,
  type SplitCall,
  type SplitDependencies,
} from "./split.js"
import { attemptMoveList } from "./split-attempt.js"
import type { SessionResult } from "./split-design.js"
import {
  callLogFilename,
  designFilename,
  splitFolder,
  splitLabel,
} from "./split-paths.js"
import { type SplitResult, splitResultText } from "./split-result.js"
import { nextSplitNumber, type Writer } from "./split-saved-designs.js"

export type SplitStageOutcome =
  | { readonly code: 1; readonly status: "failed" }
  | { readonly code: 0; readonly status: "designs-saved" }
  | { readonly code: 0; readonly status: "tried" }
  | {
      readonly code: 0
      readonly status: "result"
      readonly result: SplitResult
    }

/**
 * Create a call's own empty log under the next number of its source. The
 * exclusive create keeps two calls out of one file, so a name that another
 * call took meanwhile sends this call to the next number.
 */
export async function claimCallLog(
  folder: string,
  form: SplitCall["mode"],
): Promise<string> {
  while (true) {
    const number = await nextSplitNumber(folder, "call")
    const path = join(folder, callLogFilename(number, form))
    try {
      await (await open(path, "wx")).close()
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
  }
}

/**
 * A file's number among the files one `split run` with a selector takes, and
 * how many files that call can take. The title carries both, so the opening
 * and every later phase line say how far the call is.
 */
export type SplitPlace = { readonly file: number; readonly of: number }

/** Format a `pnpm audit-round split <mode> <source> ...` continuation or rerun command. */
export function splitCommand(
  mode: "run" | "design" | "pick" | "apply",
  source: string,
  rest: readonly string[] = [],
  flags?: { readonly verbose?: boolean; readonly plain?: boolean },
): string {
  return shellJoin([
    "pnpm",
    "audit-round",
    "split",
    mode,
    source,
    ...rest,
    ...(flags?.verbose ? ["--verbose"] : []),
    ...(flags?.plain ? ["--plain"] : []),
  ])
}

/** An apply call and a try call have no assistant phases or release lookups. */
export async function splitStage(
  context: ExecutionContext,
  call: SplitCall,
  runtime: AssistantRuntime,
  options: OutputOptions & { readonly plain?: boolean },
  settings: RoundSettings,
  releases: Record<Assistant, ModelReleases>,
  started: number,
  rerun: string,
  /** Null for a call that takes one file. */
  place: SplitPlace | null,
  dependencies?: Partial<Pick<SplitDependencies, "attempt" | "check">>,
): Promise<SplitStageOutcome> {
  const { plain, ...outputOptions } = options
  const { source } = call
  const label = splitLabel(source)
  const folder = splitFolder(context.evidenceRoot, source)
  await mkdir(folder, { recursive: true })
  const session = { ...context, cwd: context.repoEduRoot }
  const { designers, picker } = splitRoles(settings, {
    designers: call.mode === "design" ? call.designers : undefined,
    picker: call.mode === "pick" ? call.picker : undefined,
  })
  const entries: RunEntry[] = []
  if (call.mode === "design" || call.mode === "run")
    entries.push(
      ...designers.map(({ run }, i) => ({
        ...run,
        phase: "design" as const,
        tag: String(i + 1),
      })),
    )
  if (call.mode === "pick" || call.mode === "run")
    entries.push({ ...picker, phase: "pick" })
  const pickCommand = (numbers: readonly number[]) =>
    splitCommand("pick", source, numbers.map(String), {
      verbose: outputOptions.verbose,
      plain,
    })
  const previousModels = namesSavedDesign(call)
    ? []
    : await readPreviousRoundModels(context)
  const roundLabel =
    place !== null
      ? `file ${place.file}`
      : entries.length === 1
        ? entries[0].phase
        : undefined
  const output = new RoundOutput(
    {
      name: "Split",
      ...(roundLabel === undefined ? {} : { label: roundLabel }),
      title: `Split of ${source}${place === null ? "" : ` (file ${place.file} of ${place.of})`}`,
      target: label,
      span: "split",
      started,
      settings,
      releases,
      phases: entries,
      paths: {
        claim: null,
        log: await claimCallLog(folder, call.mode),
        markdown: null,
        // The claim created the log, so the run opens the same file.
        mode: "a",
      },
      previousModels,
    },
    outputOptions,
  )
  const invoke = async <P extends "design" | "pick">(
    input: PhaseInput<P>,
  ): Promise<SessionResult<P>> => {
    let writer: Writer | undefined
    const recorder = observedOutput(output.phase, (feedback) => {
      if (feedback.type !== "model") return
      const { model, effort: reported } = feedback.selection
      const effort =
        efforts.find((value) => value === reported) ?? input.model.effort.value
      writer = {
        model,
        effort,
        tag: selectionTag(input.assistant, model, effort, settings),
      }
    })
    const result = await runAssistantPhase<P>(input, recorder, {
      ...runtime,
      cwd: session.cwd,
    })
    if (result.status === "failed") return result
    if (!writer)
      return {
        status: "failed",
        reason: `The ${input.phase} session reported no model.`,
        sessionId: result.sessionId,
      }
    return { ...result, writer }
  }
  try {
    const outcome = await runSplit(
      context,
      namesSavedDesign(call)
        ? call
        : {
            ...call,
            sessions: {
              designers: designers.map(({ run, density }, index) => ({
                density,
                run: (hash) =>
                  invoke({
                    ...session,
                    ...run,
                    phase: "design",
                    number: index + 1,
                    arguments: [source, hash, density],
                    sessionId: null,
                  }),
              })),
              pick: (hash, designs) =>
                invoke({
                  ...session,
                  ...picker,
                  phase: "pick",
                  arguments: [source, hash, designs],
                  sessionId: null,
                }),
            },
          },
      {
        attempt:
          dependencies?.attempt ??
          ((list) =>
            attemptMoveList(context.repoEduRoot, list, runtime.signal)),
        check:
          dependencies?.check ??
          ((args) => runCheck(context.repoEduRoot, args, runtime.signal)),
        keep: output.keep,
        message: output.message,
        step: output.step,
        onReport: ({ kind, slotKey, path, content }) =>
          output.reportDocument(kind, path, content, slotKey),
      },
    )
    // Every ending prints the call's time just above its last line.
    if (outcome.status === "failed") {
      // A failed picker inside `split run` retries as a pick of the designs
      // the run saved. Every other failed call retries as it was typed.
      const retry =
        call.mode === "run" && outcome.pickNumbers
          ? pickCommand(outcome.pickNumbers)
          : rerun
      await output.message(output.timeLine())
      await output.message(
        `Split session failed: ${outcome.reason}\nSession: ${outcome.sessionId ?? "unavailable"}\nRerun: ${retry}`,
      )
      return { code: 1, status: "failed" }
    }
    if (outcome.status === "designs-saved") {
      const paths = outcome.designs.map(({ record }) =>
        join(folder, designFilename(record.number, record.tag)),
      )
      const message = pickCommand(
        outcome.designs.map(({ record }) => record.number),
      )
      await output.message(
        `Designs saved:\n${paths.join("\n")}\nPick: ${message}`,
      )
      await output.message(output.timeLine())
      await output.message(
        splitResultText({ result: "designs-saved", message }),
      )
      return { code: 0, status: "designs-saved" }
    }
    // A try reports the move tool's word in place of a split result.
    if (outcome.status === "tried") {
      const reason = outcome.message === null ? "" : `\n${outcome.message}`
      await output.message(output.timeLine())
      await output.message(`Try ${outcome.design}: ${outcome.outcome}${reason}`)
      return { code: 0, status: "tried" }
    }
    if (outcome.design !== undefined) {
      await output.message(`Design: ${outcome.result.message}`)
      await output.message(
        `Apply: ${splitCommand("apply", source, [String(outcome.design)], { plain })}`,
      )
    }
    await output.message(output.timeLine())
    await output.message(splitResultText(outcome.result))
    return { code: 0, status: "result", result: outcome.result }
  } finally {
    output.close()
  }
}
