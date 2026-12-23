import { readFileSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"
import { VFile } from "vfile"
import { matter } from "vfile-matter"
import { z } from "zod"
import { errorMessage } from "./feedback.js"
import { type PhaseInput, phaseWorkflow } from "./phase.js"
import type { RoundKind } from "./target.js"

const workflowHeader = z.strictObject({
  reads: z.array(z.string().trim().min(1)),
})

/** Headers resolve from their own file, including the entry workflow and any routed workflow. */
function phaseInstructions(workflow: string): ReadonlyMap<string, string> {
  const entry = resolve(workflow)
  const files = new Map<string, string>()
  function supply(path: string): void {
    const source = resolve(path)
    if (files.has(source)) return
    const content = readFileSync(source, "utf8")
    files.set(source, content)
    if (source !== entry && basename(source) !== "workflow.md") return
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
        : phase === "plan-design"
          ? `Run the plan-design phase, one unattended plan design session, in this ${session} session.`
          : phase === "plan-pick"
            ? `Run the plan-pick phase, the unattended choice and completion of one initial plan, in this ${session} session.`
            : phase === "try-report"
              ? `Run the try-report phase, the unattended comparison report of one seed try, in this ${session} session.`
              : phase === "implement"
                ? input.seedBuild === true
                  ? `Run the implement phase, one unattended seed-build implementer, in this ${session} session.`
                  : `Run the implement phase, one unattended plan-step implementer, in this ${session} session.`
                : phase === "watch" && input.chain === true
                  ? `Run the watch phase of an unattended seed-try build chain round in this ${session} session.`
                  : `Run the ${phase} phase of an unattended ${(phase === "merge" && input.fileAudit === true) || (phase === "audit" && input.reportScope?.fileAudit === true) ? "file-audit" : roundNames[input.roundKind]} round in this ${session} session.`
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
  const protocolRoot =
    input.phase === "watch" ? (input.workflowRoot ?? repoEduRoot) : repoEduRoot
  const ending = `${runnerResultRule(protocolRoot)}\nReturn your final response in the supplied schema. Use the schema for this invocation even when continuing an earlier session.`
  const seedBlock =
    input.sessionId === null &&
    ((input.phase === "implement" && input.seedBuild === true) ||
      input.phase === "try-report")
      ? `\n\nSeed (as given):\n${input.seed}`
      : ""
  const watchBlock =
    input.phase === "watch"
      ? `\n\n${input.chain === true ? "Chain watch evidence" : "Joined watch evidence"}:\n${omitEvidence ? "(contents omitted from log)" : input.evidence}`
      : ""
  const prompt = `${phaseOpening(input, input.sessionId === null ? "fresh" : "resumed")}
Working directory: ${cwd}
Repo Edu checkout: ${repoEduRoot}
Plan checkout: ${input.planRoot}
${instructions === null ? "Continue the supplied workflow in this resumed session." : `Follow the supplied workflow below. The workflow's listed files are supplied whole under their source paths; do not fetch them again.\n\n${instructions}\n\nEnd of supplied phase instructions.`}
Phase arguments (JSON array): ${JSON.stringify(input.arguments)}
${input.phase === "audit" ? `Audit scope (JSON): ${JSON.stringify(input.reportScope)}\n` : ""}Workflow: ${phaseWorkflow(input)}
The supplied workflow and phase arguments are already resolved. Work in the printed working directory and follow its repository instructions even if this session started elsewhere. This invokes the selected phase with its ordinary authority and gates.
${ending}${watchBlock}${seedBlock}`
  if (input.phase !== "fix" && input.phase !== "implement") return prompt
  const fixPrompt = `${prompt}\n\nRuling output path (JSON string): ${JSON.stringify(input.rulingFile)}\nIf a user decision remains open, follow ${repoEduRoot}/.agents/skills/fix/references/ruling.md at that path.`
  if (input.rulingReply === undefined) return fixPrompt
  return `${fixPrompt}\n\nThe runner displayed your ruling and collected the user's reply below. Continue this ${input.phase} session. Do not repeat the internal launch instructions.\n\nUser reply:\n${input.rulingReply}`
}
