import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { join as shellJoin } from "shellwords"
import { type AssistantRuntime, runAssistantPhase } from "./assistant.js"
import type { ExecutionContext } from "./context.js"
import { type ModelReleases, observedOutput } from "./feedback.js"
import { readPreviousRoundModels } from "./model-change.js"
import { type OutputOptions, RoundOutput } from "./output.js"
import type { RunEntry } from "./output-format.js"
import {
  type Assistant,
  efforts,
  implementationPhase,
  type PhaseInput,
  selectionTag,
} from "./phase.js"
import {
  designFilename,
  splitFolder,
  splitLabel,
  splitLogFilename,
} from "./round-paths.js"
import type { RoundSettings } from "./settings.js"
import {
  runChecks,
  runSplit,
  type SplitCall,
  type SplitDependencies,
} from "./split.js"
import { attemptMoveList } from "./split-attempt.js"
import type { SessionResult } from "./split-design.js"
import { type SplitResult, splitResultLine } from "./split-result.js"
import type { Writer } from "./split-saved-designs.js"

export type SplitStageOutcome =
  | { readonly code: 1; readonly status: "failed" }
  | { readonly code: 0; readonly status: "designs-saved" }
  | {
      readonly code: 0
      readonly status: "result"
      readonly result: SplitResult
    }

/** A call on a named design has no assistant phases or release lookups. */
export async function splitStage(
  context: ExecutionContext,
  call: SplitCall,
  runtime: AssistantRuntime,
  options: OutputOptions,
  settings: RoundSettings,
  releases: Record<Assistant, ModelReleases>,
  started: number,
  rerun: string,
  dependencies?: Partial<Pick<SplitDependencies, "attempt" | "checks">>,
): Promise<SplitStageOutcome> {
  const source = call.mode === "apply" ? call.named.list.source : call.source
  const label = splitLabel(source)
  const folder = splitFolder(context.evidenceRoot, label)
  await mkdir(folder, { recursive: true })
  const session = { ...context, cwd: context.repoEduRoot }
  const designers = settings.split.designers.map((designer) =>
    implementationPhase(designer, "audit-round split designers"),
  )
  const picker = implementationPhase(
    settings.split.picker,
    "audit-round split picker",
  )
  const entries: RunEntry[] = []
  if (call.mode === "design" || call.mode === "run")
    entries.push(
      ...designers.map((entry, i) => ({
        ...entry,
        phase: "design" as const,
        tag: String(i + 1),
      })),
    )
  if (call.mode === "pick" || call.mode === "run")
    entries.push({ ...picker, phase: "pick" })
  const pickCommand = (numbers: readonly number[]) =>
    shellJoin([
      "pnpm",
      "audit-round",
      "split",
      "pick",
      source,
      ...numbers.map(String),
      ...(options.verbose ? ["--verbose"] : []),
    ])
  const output = new RoundOutput(
    {
      name: "Split",
      title: `Split of ${source}`,
      target: label,
      started,
      settings,
      releases,
      phases: entries,
      paths: {
        claim: null,
        log: join(folder, splitLogFilename(label)),
        markdown: null,
        mode: "a",
      },
      previousModels:
        call.mode === "apply" ? [] : await readPreviousRoundModels(context),
    },
    options,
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
      call.mode === "apply"
        ? call
        : {
            ...call,
            sessions: {
              designers: designers.map((entry, index) => {
                const { density } = settings.split.designers[index]
                return {
                  density,
                  run: (hash) =>
                    invoke({
                      ...session,
                      ...entry,
                      phase: "design",
                      number: index + 1,
                      arguments: [source, hash, density],
                      sessionId: null,
                    }),
                }
              }),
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
        checks:
          dependencies?.checks ??
          ((pkg) => runChecks(context.repoEduRoot, pkg, runtime.signal)),
        message: output.message,
        showReport: (text) => options.terminal.write(text, "markdown"),
      },
    )
    if (outcome.status === "failed") {
      const retry = outcome.pickNumbers
        ? pickCommand(outcome.pickNumbers)
        : rerun
      await output.message(
        `Split session failed: ${outcome.reason}\nSession: ${outcome.sessionId ?? "unavailable"}\nRerun: ${retry}`,
      )
      return { code: 1, status: "failed" }
    }
    if (outcome.status === "designs-saved") {
      const paths = outcome.designs.map(({ record }) =>
        join(folder, designFilename(label, record.number, record.tag)),
      )
      const message = pickCommand(
        outcome.designs.map(({ record }) => record.number),
      )
      await output.message(
        `Designs saved:\n${paths.join("\n")}\nPick: ${message}`,
      )
      await output.message(
        splitResultLine({
          result: "designs-saved",
          hash: outcome.hash,
          message,
        }),
      )
      return { code: 0, status: "designs-saved" }
    }
    if (outcome.result.result === "designed")
      await output.message(
        `Apply: ${shellJoin(["pnpm", "audit-round", "split", "apply", outcome.result.message])}`,
      )
    await output.message(splitResultLine(outcome.result))
    return { code: 0, status: "result", result: outcome.result }
  } finally {
    output.close()
  }
}
