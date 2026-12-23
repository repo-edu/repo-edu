import { mkdir, open, readdir, writeFile } from "node:fs/promises"
import { basename, join, relative } from "node:path"
import { execa } from "execa"
import { join as shellJoin } from "shellwords"
import { type AssistantRuntime, runAssistantPhase } from "./assistant.js"
import type { ExecutionContext } from "./context.js"
import { errorMessage, type ModelReleases, observedOutput } from "./feedback.js"
import { requireCommittedPlan, uncommittedStates } from "./lifecycle.js"
import { readPreviousRoundModels } from "./model-change.js"
import { type OutputOptions, RoundOutput } from "./output.js"
import {
  capabilityTag,
  phaseSelection,
  type RunEntry,
} from "./output-format.js"
import type { PhaseFailure, PhaseInput, PhaseResult } from "./phase.js"
import type { PlanDesignResult } from "./phase-result-schema.js"
import { planDesignRoles } from "./phase-runs.js"
import {
  planDesignInputs,
  planInitDesignFilename,
  planInitLogFilename,
  readPlanInitCallNumber,
} from "./round-paths.js"
import {
  type Assistant,
  type Effort,
  efforts,
  selectionTag,
} from "./selection.js"
import type { RoundSettings } from "./settings.js"
import { planForm } from "./subject.js"
import { activePlan } from "./target.js"

/** Inputs resolved once before any designer starts for one `init` call. */
export type PreparedPlanInit = {
  readonly stem: string
  readonly requirements: readonly string[]
  readonly statements: readonly string[]
}

/** Writer metadata observed from a finished `plan-design` session. */
export type PlanInitWriter = {
  readonly assistant: Assistant
  readonly model: string
  readonly effort: Effort
  readonly tag: string
}

/** One independent design saved in the round folder by this `init` call. */
export type SavedPlanDesign = {
  readonly designer: number
  readonly writer: PlanInitWriter
  readonly path: string
  readonly content: string
}

/** One landed `<stem>/init` commit in the plan checkout. */
export type LandedInitCommit = {
  readonly sha: string
  readonly subject: string
}

export type PlanInitResult =
  | {
      readonly status: "finished"
      readonly call: number
      readonly plan: string
      readonly commit: LandedInitCommit
      readonly designs: readonly SavedPlanDesign[]
    }
  | {
      readonly status: "failed"
      readonly call: number
      readonly phase: "plan-design" | "plan-pick"
      readonly reason: string
      readonly sessionId: string | null
      readonly designs: readonly SavedPlanDesign[]
    }

export type PlanInitStageOutcome =
  | { readonly code: 0; readonly status: "finished" }
  | { readonly code: 1; readonly status: "failed" }

export type PlanDesignSessionResult =
  | PhaseFailure
  | (Extract<PhaseResult<"plan-design">, { status: "finished" }> & {
      readonly writer: PlanInitWriter
    })

export type PlanInitDependencies = {
  readonly designers: readonly (() => Promise<PlanDesignSessionResult>)[]
  readonly pick: (
    designPaths: readonly string[],
  ) => Promise<PhaseResult<"plan-pick">>
  readonly writeDesign?: (path: string, content: string) => Promise<void>
  readonly onReport?: (design: SavedPlanDesign) => void
  readonly onDesignsSaved?: (
    designs: readonly SavedPlanDesign[],
  ) => Promise<void>
  readonly readPlanHead: () => Promise<string>
  readonly verifyInit: (
    beforeHead: string,
  ) => Promise<{ readonly plan: string; readonly commit: LandedInitCommit }>
}

/**
 * Validate preconditions and select the topic's current input files once
 * before starting any assistant session.
 */
export async function preparePlanInit(
  context: ExecutionContext,
  stem: string,
): Promise<PreparedPlanInit> {
  const existing = await activePlan(context.activeRoot, stem)
  if (existing !== null)
    throw new Error(
      `An active plan already exists at ${existing}. The init command starts a new plan from requirements files.`,
    )
  for (const name of [`${stem}.md`, `${stem}-widen.md`]) {
    const path = relative(context.planRoot, join(context.activeRoot, name))
    const states = await uncommittedStates(context.planRoot, path)
    if (states.length > 0)
      throw new Error(
        `${path} has ${states.join(" and ")} in ${context.planRoot}. Commit or restore changes to the target plan path before running init.`,
      )
  }
  const { requirements, statements } = await planDesignInputs(
    context.roundRoot,
    stem,
  )
  if (requirements.length === 0)
    throw new Error(
      `No requirements files found for ${stem} in ${context.roundRoot} (expected ${stem}.requirements.<chat>.md).`,
    )
  return { stem, requirements, statements }
}

async function nextPlanInitCall(
  roundRoot: string,
  stem: string,
): Promise<number> {
  let names: string[]
  try {
    names = await readdir(roundRoot)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 1
    throw error
  }
  let last = 0
  for (const name of names)
    last = Math.max(last, readPlanInitCallNumber(stem, name) ?? 0)
  return last + 1
}

/**
 * Exclusively claim the next call number and create its empty log file in the
 * round folder, so concurrent calls never collide on log or design filenames.
 */
export async function claimPlanInitLog(
  roundRoot: string,
  stem: string,
): Promise<{ readonly call: number; readonly logPath: string }> {
  await mkdir(roundRoot, { recursive: true })
  let call = await nextPlanInitCall(roundRoot, stem)
  while (true) {
    const logPath = join(roundRoot, planInitLogFilename(stem, call))
    try {
      await (await open(logPath, "wx")).close()
      return { call, logPath }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      call += 1
    }
  }
}

/** Render one designer's four answers into Markdown for the picker and human readers. */
export function formatPlanDesign(input: {
  readonly stem: string
  readonly call: number
  readonly designer: number
  readonly writer: PlanInitWriter
  readonly requirements: readonly string[]
  readonly design: PlanDesignResult
}): string {
  const { stem, call, designer, writer, requirements, design } = input
  return [
    `# Plan design ${designer} for ${stem}`,
    "",
    `- Call: ${call}`,
    `- Designer: ${designer} (${writer.assistant} ${writer.model} ${writer.effort}, \`${writer.tag}\`)`,
    `- Requirements: ${requirements.map((path) => basename(path)).join(", ")}`,
    "",
    "## 1. Structure",
    "",
    design.structure.trim(),
    "",
    "## 2. Behaviour",
    "",
    design.behaviour.trim(),
    "",
    "## 3. Choices",
    "",
    design.choices.trim(),
    "",
    "## 4. Feasibility",
    "",
    design.feasibility.trim(),
    "",
  ].join("\n")
}

/**
 * Verify that a finished picker created the active plan file, left it
 * committed as it stands at HEAD and landed an `<stem>/init` commit after
 * `beforeHead`.
 */
async function verifyLandedInit(
  context: ExecutionContext,
  stem: string,
  beforeHead: string,
): Promise<{ readonly plan: string; readonly commit: LandedInitCommit }> {
  const plan = await activePlan(context.activeRoot, stem)
  if (plan === null)
    throw new Error(
      `The finished plan-pick left no active plan for ${stem} at ${context.activeRoot}.`,
    )
  await requireCommittedPlan(context.planRoot, plan)
  const { stdout } = await execa(
    "git",
    ["rev-list", "--reverse", `${beforeHead}..HEAD`],
    { cwd: context.planRoot },
  )
  const shas = stdout.length === 0 ? [] : stdout.split("\n")
  let landed: LandedInitCommit | undefined
  for (const sha of shas) {
    const subject = (
      await execa("git", ["show", "-s", "--format=%s", sha], {
        cwd: context.planRoot,
      })
    ).stdout
    const form = planForm(subject)
    if (form !== null && form.stem === stem && form.role === "init")
      landed = { sha, subject }
  }
  if (landed === undefined)
    throw new Error(
      `The finished plan-pick landed no ${stem}/init commit in ${context.planRoot}.`,
    )
  return { plan, commit: landed }
}

/**
 * Run every designer side by side, wait until all have ended, save all
 * finished designs together and start the picker only when every designer
 * succeeded.
 */
export async function runPlanInit(
  input: PreparedPlanInit & {
    readonly call: number
    readonly roundRoot: string
  },
  dependencies: PlanInitDependencies,
): Promise<PlanInitResult> {
  const writeDesign =
    dependencies.writeDesign ??
    ((path: string, content: string) => writeFile(path, content, "utf8"))
  const settled = await Promise.allSettled(
    dependencies.designers.map(async (run, index) => {
      const designer = index + 1
      const outcome = await run()
      if (outcome.status === "failed") return outcome
      const content = formatPlanDesign({
        stem: input.stem,
        call: input.call,
        designer,
        writer: outcome.writer,
        requirements: input.requirements,
        design: outcome.design,
      })
      const path = join(
        input.roundRoot,
        planInitDesignFilename(
          input.stem,
          input.call,
          designer,
          outcome.writer.tag,
        ),
      )
      return {
        designer,
        writer: outcome.writer,
        path,
        content,
      } satisfies SavedPlanDesign
    }),
  )
  const drafts: SavedPlanDesign[] = []
  let failure: PhaseFailure | undefined
  for (const outcome of settled) {
    if (outcome.status === "rejected") {
      failure ??= {
        status: "failed",
        reason: errorMessage(outcome.reason),
        sessionId: null,
      }
    } else if ("status" in outcome.value) {
      failure ??= outcome.value
    } else {
      drafts.push(outcome.value)
    }
  }
  for (const draft of drafts) {
    await writeDesign(draft.path, draft.content)
    dependencies.onReport?.(draft)
  }
  if (failure !== undefined)
    return {
      status: "failed",
      call: input.call,
      phase: "plan-design",
      reason: failure.reason,
      sessionId: failure.sessionId,
      designs: drafts,
    }
  await dependencies.onDesignsSaved?.(drafts)
  const beforeHead = await dependencies.readPlanHead()
  const pick = await dependencies.pick(drafts.map((draft) => draft.path))
  if (pick.status === "failed")
    return {
      status: "failed",
      call: input.call,
      phase: "plan-pick",
      reason: pick.reason,
      sessionId: pick.sessionId,
      designs: drafts,
    }
  try {
    const verified = await dependencies.verifyInit(beforeHead)
    return {
      status: "finished",
      call: input.call,
      plan: verified.plan,
      commit: verified.commit,
      designs: drafts,
    }
  } catch (error) {
    return {
      status: "failed",
      call: input.call,
      phase: "plan-pick",
      reason: errorMessage(error),
      sessionId: pick.sessionId,
      designs: drafts,
    }
  }
}

/** Both entry points keep the design log and viewer events in one init stage. */
export async function planInitStage(
  context: ExecutionContext,
  prepared: PreparedPlanInit,
  runtime: AssistantRuntime,
  options: OutputOptions,
  settings: RoundSettings,
  releases: Record<Assistant, ModelReleases>,
  started: number,
  rerun: string,
): Promise<PlanInitStageOutcome> {
  const { designers, picker } = planDesignRoles(settings)
  const pickerEntry = { phase: "plan-pick" as const, ...picker }
  const resolvedPicker = phaseSelection(
    picker.model,
    releases[picker.assistant],
  )
  const pickerTag = capabilityTag(
    pickerEntry,
    releases[picker.assistant],
    settings,
  )
  const pickerRecord = `${resolvedPicker.model} ${resolvedPicker.effort}`
  const { call, logPath } = await claimPlanInitLog(
    context.roundRoot,
    prepared.stem,
  )
  const entries: RunEntry[] = [
    ...designers.map((run, index) => ({
      ...run,
      phase: "plan-design" as const,
      tag: String(index + 1),
    })),
    pickerEntry,
  ]
  const openingLines = [
    `Requirements: ${prepared.requirements.map((path) => basename(path)).join(", ")}`,
    ...(prepared.statements.length === 0
      ? []
      : [
          `Original statements (picker only): ${prepared.statements.map((path) => basename(path)).join(", ")}`,
        ]),
  ]
  const output = new RoundOutput(
    {
      name: "Plan init",
      label: "init",
      title: `Plan init of ${prepared.stem} (call ${call})`,
      openingNote: openingLines.join("\n"),
      target: prepared.stem,
      span: "init",
      started,
      settings,
      releases,
      phases: entries,
      paths: {
        claim: null,
        log: logPath,
        markdown: null,
        // `claimPlanInitLog` created the log exclusively, so open it to append.
        mode: "a",
      },
      previousModels: await readPreviousRoundModels(context),
    },
    options,
  )
  // Clear inherited round commit-hook variables so `plan-pick`'s `init` commit
  // validates with its own supplied tag and single-model record.
  const phaseRuntime: AssistantRuntime = {
    ...runtime,
    cwd: context.planRoot,
    env: {
      ...runtime.env,
      COMMIT_AUDITOR: "",
      COMMIT_PHASES: "",
      COMMIT_SERIES: "",
    },
  }
  const sessionContext = { ...context, cwd: context.planRoot }
  const invokeDesigner = async (
    input: PhaseInput<"plan-design">,
  ): Promise<PlanDesignSessionResult> => {
    let writer: PlanInitWriter | undefined
    const recorder = observedOutput(output.phase, (feedback) => {
      if (feedback.type !== "model") return
      const { model, effort: reported } = feedback.selection
      const effort =
        efforts.find((value) => value === reported) ?? input.model.effort.value
      writer = {
        assistant: input.assistant,
        model,
        effort,
        tag: selectionTag(input.assistant, model, effort, settings),
      }
    })
    const result = await runAssistantPhase<"plan-design">(
      input,
      recorder,
      phaseRuntime,
    )
    if (result.status === "failed") return result
    if (writer === undefined)
      return {
        status: "failed",
        reason: "The plan-design session reported no model.",
        sessionId: result.sessionId,
      }
    return { ...result, writer }
  }
  const reportSavedDesigns = async (designs: readonly SavedPlanDesign[]) => {
    if (designs.length === 0) return
    await output.message(
      `Designs saved:\n${designs.map((design) => design.path).join("\n")}`,
    )
  }
  try {
    const outcome = await runPlanInit(
      { ...prepared, call, roundRoot: context.roundRoot },
      {
        designers: designers.map(
          (run, index) => () =>
            invokeDesigner({
              ...sessionContext,
              ...run,
              phase: "plan-design",
              number: index + 1,
              arguments: [prepared.stem, prepared.requirements],
              sessionId: null,
            }),
        ),
        pick: (designPaths) =>
          runAssistantPhase<"plan-pick">(
            {
              ...sessionContext,
              ...picker,
              phase: "plan-pick",
              arguments: [
                prepared.stem,
                pickerTag,
                pickerRecord,
                prepared.requirements,
                prepared.statements,
                designPaths,
              ],
              sessionId: null,
            },
            output.phase,
            phaseRuntime,
          ),
        onReport: (design) =>
          output.reportDocument(
            "design",
            design.path,
            design.content,
            `plan-design ${design.designer}`,
          ),
        onDesignsSaved: reportSavedDesigns,
        readPlanHead: async () =>
          (await execa("git", ["rev-parse", "HEAD"], { cwd: context.planRoot }))
            .stdout,
        verifyInit: (beforeHead) =>
          verifyLandedInit(context, prepared.stem, beforeHead),
      },
    )
    if (outcome.status === "failed") {
      if (outcome.phase === "plan-design")
        await reportSavedDesigns(outcome.designs)
      await output.message(output.timeLine())
      const recovery =
        outcome.phase === "plan-pick"
          ? `If ${prepared.stem}/init already landed, repeat the full run command. After standalone init, continue with: ${shellJoin(["pnpm", "audit-round", "round", prepared.stem])}\nOtherwise resolve the blocker or answer the product question, then rerun: ${rerun}`
          : `Rerun: ${rerun}`
      await output.message(
        `[${outcome.phase}] failed: ${outcome.reason}\nSession: ${outcome.sessionId ?? "unavailable"}\n${recovery}`,
      )
      return { code: 1, status: "failed" }
    }
    await output.message(
      `Committed ${outcome.commit.sha}: ${outcome.commit.subject}`,
    )
    await output.message(`Plan: ${outcome.plan}`)
    await output.message(output.timeLine())
    await output.message("Plan init finished.")
    return { code: 0, status: "finished" }
  } finally {
    output.close()
  }
}
