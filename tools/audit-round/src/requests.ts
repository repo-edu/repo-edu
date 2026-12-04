import { readFileSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"
import { join as shellJoin } from "shellwords"
import { VFile } from "vfile"
import { matter } from "vfile-matter"
import { z } from "zod"
import { assistantExecutables } from "./assistant-process.js"
import { additionalDirectories } from "./context.js"
import { errorMessage } from "./feedback.js"
import type {
  AssistantTurnInput,
  InteractiveSession,
  PhaseInput,
} from "./phase.js"
import { phaseWorkflow } from "./phase.js"
import type { PinnedField } from "./phase-runs.js"
import type { RoundKind } from "./target.js"

export const claudeSettingsRequest = {
  type: "control_request",
  request_id: "audit-round-settings",
  request: { subtype: "get_settings" },
} as const

/**
 * What an assistant is told to run on. What named each field stays with the round. A
 * phase names both fields; only a release lookup names the model alone.
 */
export type ModelRequest = {
  readonly model: Pick<PinnedField, "value">
  readonly effort: Pick<PinnedField, "value"> | null
}

/** How Claude names a phase's model and effort. */
function claudePin(model: ModelRequest): string[] {
  return [
    "--model",
    model.model.value,
    ...(model.effort === null ? [] : ["--effort", model.effort.value]),
  ]
}

/**
 * How Codex names them. A pin precedes any subcommand, where `codex exec` and
 * `codex resume` take their own options, so a resumed session keeps it.
 */
function codexPin(model: ModelRequest): string[] {
  return [
    "-m",
    model.model.value,
    ...(model.effort === null
      ? []
      : ["-c", `model_reasoning_effort=${model.effort.value}`]),
  ]
}

export function claudeArguments(
  directories: readonly string[],
  sessionId: string | null,
  model: ModelRequest,
): string[] {
  return [
    "-p",
    ...(sessionId === null ? [] : ["--resume", sessionId]),
    ...claudePin(model),
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "auto",
    ...(directories.length === 0 ? [] : ["--add-dir", ...directories]),
  ]
}

export function codexArguments(
  sessionId: string | null,
  model: ModelRequest,
  schemaPath?: string,
): string[] {
  const pin = codexPin(model)
  const options = [
    "--json",
    ...(schemaPath === undefined ? [] : ["--output-schema", schemaPath]),
  ]
  return sessionId === null
    ? ["exec", "--approve-for-me", ...pin, ...options]
    : ["exec", "--approve-for-me", ...pin, "resume", ...options, sessionId, "-"]
}

function geminiPin(model: ModelRequest): string[] {
  return [
    "--model",
    model.effort === null
      ? model.model.value
      : `${model.model.value}-${model.effort.value}`,
  ]
}

function geminiDirectories(directories: readonly string[]): string[] {
  return directories.flatMap((directory) => ["--add-dir", directory])
}

export function geminiArguments(
  directories: readonly string[],
  sessionId: string | null,
  model: ModelRequest,
  schemaArgument?: string,
): string[] {
  return [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    ...geminiPin(model),
    "--dangerously-skip-permissions",
    "--disable-slash-commands",
    ...geminiDirectories(directories),
    ...(sessionId === null ? [] : ["--conversation", sessionId]),
    ...(schemaArgument === undefined ? [] : ["--json-schema", schemaArgument]),
    "-p",
    "",
  ]
}

export function interactiveArguments(session: InteractiveSession): string[] {
  const { model } = session
  switch (session.assistant) {
    case "codex":
      return [
        ...codexPin(model),
        "resume",
        "--approve-for-me",
        session.sessionId,
      ]
    case "claude":
      return [
        "--resume",
        session.sessionId,
        ...claudePin(model),
        "--permission-mode",
        "auto",
        "--add-dir",
        ...additionalDirectories(session),
      ]
    case "gemini":
      return [
        "--conversation",
        session.sessionId,
        ...geminiPin(model),
        ...geminiDirectories(additionalDirectories(session)),
      ]
  }
}

export function recoveryCommand(session: InteractiveSession): string {
  return `${shellJoin(["cd", session.cwd])} && ${shellJoin([assistantExecutables[session.assistant], ...interactiveArguments(session)])}`
}

const workflowHeader = z.strictObject({
  reads: z.array(z.string().trim().min(1)),
})

/** Headers resolve from their own file, including a routed workflow's reads. */
function phaseInstructions(workflow: string): ReadonlyMap<string, string> {
  const files = new Map<string, string>()
  function supply(path: string): void {
    const source = resolve(path)
    if (files.has(source)) return
    const content = readFileSync(source, "utf8")
    files.set(source, content)
    if (basename(source) !== "workflow.md") return
    const file = new VFile({ path: source, value: content })
    matter(file)
    const header = workflowHeader.safeParse(file.data.matter)
    if (!header.success)
      throw new Error(
        `Invalid workflow header in ${source}: ${errorMessage(header.error)}`,
      )
    for (const reference of header.data.reads)
      supply(resolve(dirname(source), reference))
  }
  supply(workflow)
  return files
}

export type AssistantPrompt = {
  readonly text: string
  readonly log: string
  /**
   * The absolute paths of the files supplied whole in the prompt. A ruler's
   * reading check counts each as opened; a resumed session receives none.
   */
  readonly supplied: readonly string[]
}

/** How a phase prompt names each kind of round. */
const roundNames = {
  planning: "planning",
  implementation: "implementation-audit",
} as const satisfies Record<RoundKind, string>

/** Opens every phase prompt and names the unattended phase the session runs. */
function phaseOpening(input: PhaseInput, session: "fresh" | "resumed"): string {
  const { phase } = input
  return phase === "close"
    ? `Run the close phase, the unattended loop-close of one plan, in this ${session} session.`
    : phase === "pick"
      ? `Run the pick phase, the unattended choice of one split design, in this ${session} session.`
      : phase === "design"
        ? `Run the design phase, the unattended design session of one file split, in this ${session} session.`
        : phase === "implement"
          ? `Run the implement phase, one unattended plan-step worker, in this ${session} session.`
          : `Run the ${phase} phase of an unattended ${roundNames[input.roundKind]} round in this ${session} session.`
}

function runnerResultRule(repoEduRoot: string): string {
  return `For every ending, follow the shared Runner result rule in ${repoEduRoot}/.agents/references/round-protocol.md#runner-result.`
}

export function phasePrompt(input: PhaseInput): AssistantPrompt {
  const files =
    input.sessionId === null ? phaseInstructions(phaseWorkflow(input)) : null
  return {
    text: formatPhasePrompt(
      input,
      files === null
        ? null
        : [...files]
            .map(([path, content]) => `Source file: ${path}\n\n${content}`)
            .join("\n\n"),
    ),
    log: formatPhasePrompt(
      input,
      files === null
        ? null
        : [...files.keys()]
            .map((path) => `Source file: ${path} (contents omitted from log)`)
            .join("\n"),
      true,
    ),
    supplied: files === null ? [] : [...files.keys()],
  }
}

/**
 * Sends a ruler back once to open the sources its report named without
 * opening them. It asks for the complete result again because the runner uses
 * only the last turn's structured result.
 */
export function rulerSourceRequest(
  input: PhaseInput,
  missed: readonly string[],
): string {
  return `${phaseOpening(input, "resumed")}
Your ruler report names sources this session did not open: ${missed.map((source) => `\`${source}\``).join(", ")}. Open each one now with a tool call that holds that name as written: a file read by its absolute path, or a command that holds the path or the commit's six characters, as the round review protocol's Ruler duties require. Judge again from what you read. Return the complete result again under the supplied schema. The runner uses the new result, and a second miss fails the round.
${runnerResultRule(input.repoEduRoot)}`
}

function formatPhasePrompt(
  input: PhaseInput,
  instructions: string | null,
  omitEvidence = false,
): string {
  const { repoEduRoot, cwd } = input
  const ending = `${runnerResultRule(repoEduRoot)}\nReturn your final response in the supplied schema. Use the schema for this invocation even when continuing an earlier session.`
  const prompt = `${phaseOpening(input, input.sessionId === null ? "fresh" : "resumed")}
Working directory: ${cwd}
Repo Edu checkout: ${repoEduRoot}
Plan checkout: ${input.planRoot}
${instructions === null ? "Continue the supplied workflow in this resumed session." : `Follow the supplied workflow below. The workflow's listed files are supplied whole under their source paths; do not fetch them again.\n\n${instructions}\n\nEnd of supplied phase instructions.`}
Phase arguments (JSON array): ${JSON.stringify(input.arguments)}
${input.phase === "audit" ? `Audit scope (JSON): ${JSON.stringify(input.reportScope)}\n` : ""}Workflow: ${phaseWorkflow(input)}
The supplied workflow and phase arguments are already resolved. Work in the printed working directory and follow its repository instructions even if this session started elsewhere. This invokes the selected phase with its ordinary authority and gates.
${ending}${input.phase === "watch" ? `\n\nJoined watch evidence:\n${omitEvidence ? "(contents omitted from log)" : input.evidence}` : ""}`
  if (input.phase !== "fix" && input.phase !== "implement") return prompt
  const fixPrompt = `${prompt}\n\nRuling output path (JSON string): ${JSON.stringify(input.rulingFile)}\nIf a user decision remains open, follow ${repoEduRoot}/.agents/skills/fix/references/ruling.md at that path.`
  if (input.rulingReply === undefined) return fixPrompt
  return `${fixPrompt}\n\nThe runner displayed your ruling and collected the user's reply below. Continue this ${input.phase} session. Do not repeat the internal launch instructions.\n\nUser reply:\n${input.rulingReply}`
}

/**
 * The session is named apart from the input, because the invocation owner
 * can resume a session it started for the ruler's source check.
 */
export function phaseRequest(
  input: AssistantTurnInput,
  sessionId: string | null,
  prompt: string,
  schemaArgument?: string,
) {
  const { assistant, model } = input
  switch (assistant) {
    case "codex":
      return {
        args: codexArguments(sessionId, model, schemaArgument),
        input: prompt,
      }
    case "claude":
      return {
        args: [
          ...claudeArguments(additionalDirectories(input), sessionId, model),
          ...(schemaArgument === undefined
            ? []
            : ["--json-schema", schemaArgument]),
        ],
        input: `${JSON.stringify(claudeSettingsRequest)}\n${JSON.stringify({ type: "user", message: { role: "user", content: prompt } })}\n`,
      }
    case "gemini":
      return {
        args: geminiArguments(
          additionalDirectories(input),
          sessionId,
          model,
          schemaArgument,
        ),
        input: `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
      }
  }
}
