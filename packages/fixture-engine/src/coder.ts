import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import type { FixtureModelSpec } from "@repo-edu/integrations-llm-catalog"
import { LlmError, type LlmUsage } from "@repo-edu/integrations-llm-contract"
import {
  applyTrailerAndCommit,
  gitResetHard,
  headSha,
  parseCoderTrailer,
  shortLog,
} from "./coder-git"
import {
  CODER_AGREEMENT,
  COMMENTS_FREE_TIER,
  STATE_BASENAME,
} from "./constants"
import { runFixtureCoder } from "./llm-client"
import { emit, formatSeconds, progress, withTicker } from "./log"
import type { Plan, PlannedCommit } from "./plan-md"
import type { Project } from "./project-md"
import { loadPrompt, loadSection } from "./prompt-loader"
import {
  pythonRepoContext,
  repoSnapshot,
  targetFileContent,
} from "./repo-context"

export interface CoderRunOpts {
  coderSpec: FixtureModelSpec
  reviewerSpec: FixtureModelSpec
  comments: number
  students: number
}

export interface RoundRecord {
  commit_index: number
  author_index: number
  kind: "build" | "review" | "refactor"
  coder_summary: string
  usage: LlmUsage
}

export interface State {
  commit_index: number
  rounds: RoundRecord[]
  stopped: boolean
}

export class CoderRoundLlmError extends Error {
  readonly error: LlmError
  readonly activeSpec: FixtureModelSpec

  constructor(error: LlmError, activeSpec: FixtureModelSpec) {
    super(error.message, { cause: error })
    this.name = "CoderRoundLlmError"
    this.error = error
    this.activeSpec = activeSpec
  }
}

function composeCoderPrompt(
  project: Project,
  plan: Plan,
  commit: PlannedCommit,
  opts: CoderRunOpts,
  absPath: string,
): string {
  const persona = plan.team[commit.author_index]
  const commentsDirective =
    opts.comments === COMMENTS_FREE_TIER
      ? ""
      : loadSection("coder/comments", String(opts.comments))
  const primaryModule =
    commit.kind === "build" ? (commit.primary_module ?? "") : ""

  const ctx: Record<string, string> = {
    persona_name: persona.name,
    persona_email: persona.email,
    assignment: project.assignment,
    abs_path: absPath,
    coder_agreement_path: CODER_AGREEMENT,
    repo_snapshot: repoSnapshot(absPath),
    repo_context: pythonRepoContext(absPath, primaryModule),
    target_file: primaryModule,
    target_file_content: targetFileContent(absPath, primaryModule),
    round_goal: commit.note,
    comments_directive: commentsDirective,
  }
  if (commit.kind === "review" || commit.kind === "refactor") {
    ctx.commit_log = shortLog(absPath)
  }
  const template =
    commit.kind === "review"
      ? "coder/review"
      : commit.kind === "refactor"
        ? "coder/refactor"
        : "coder/build"
  return loadPrompt(template, ctx)
}

function firstParagraph(reply: string): string {
  const trimmed = reply.trim()
  const endIdx = trimmed.search(/\n\s*\n/)
  return (endIdx > 0 ? trimmed.slice(0, endIdx) : trimmed).trim().slice(0, 500)
}

function writeRunState(dir: string, state: State): void {
  writeFileSync(
    resolve(dir, STATE_BASENAME),
    `${JSON.stringify(state, null, 2)}\n`,
  )
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

export async function runCoderLoop(
  project: Project,
  plan: Plan,
  opts: CoderRunOpts,
  dir: string,
  runStart: number,
): Promise<State> {
  const state: State = { commit_index: 0, rounds: [], stopped: false }
  const coderPersona = loadPrompt("coder/persona").trim()

  let sigintCount = 0
  const onSigint = () => {
    sigintCount++
    if (sigintCount === 1) {
      state.stopped = true
      process.stderr.write(
        "\nfixture: stop requested — finishing current round, then writing summary. Press Ctrl+C again to force exit.\n",
      )
      return
    }
    process.stderr.write("\nfixture: force exit\n")
    process.exit(130)
  }
  process.on("SIGINT", onSigint)

  try {
    for (let i = 0; i < plan.commits.length; i++) {
      const commit = plan.commits[i]
      const persona = plan.team[commit.author_index]
      const prompt = composeCoderPrompt(project, plan, commit, opts, dir)
      const roundHeader = `\n## Round ${i + 1} · ${commit.kind} · author ${commit.author_index}`
      emit(2, `${roundHeader}\n\n### Prompt\n\n${prompt}`)
      emit(3, `${roundHeader}\n\n### Prompt\n\n${prompt}`)
      const beforeSha = headSha(dir)
      const roundSpec =
        commit.kind === "review" ? opts.reviewerSpec : opts.coderSpec
      let reply: string
      let usage: LlmUsage
      try {
        ;({ reply, usage } = await withTicker(
          `fixture: round ${i + 1}/${plan.commits.length} (${commit.kind}, author ${commit.author_index})…`,
          async () => {
            try {
              return await runFixtureCoder({
                spec: roundSpec,
                prompt,
                cwd: dir,
                appendInstructions: coderPersona,
              })
            } catch (err) {
              if (err instanceof LlmError) {
                throw new CoderRoundLlmError(err, roundSpec)
              }
              throw err
            }
          },
        ))
      } catch (err) {
        if (
          err instanceof CoderRoundLlmError &&
          err.error.kind === "guardrail"
        ) {
          gitResetHard(dir)
          const skipNote = `round ${i + 1} skipped (${err.error.message})`
          emit(2, `\n### Skipped\n\n${skipNote}`)
          emit(3, `\n### Skipped\n\n${skipNote}`)
          state.rounds.push({
            commit_index: i,
            author_index: commit.author_index,
            kind: commit.kind,
            coder_summary: `(skipped: ${err.error.message})`,
            usage: {
              inputTokens: 0,
              cachedInputTokens: 0,
              outputTokens: 0,
              reasoningOutputTokens: 0,
              wallMs: 0,
              authMode: err.error.context.authMode ?? "api",
            },
          })
          state.commit_index = i + 1
          writeRunState(dir, state)
          progress(skipNote)
          if (state.stopped) break
          continue
        }
        if (state.stopped) {
          gitResetHard(dir)
          const stopNote = `round ${i + 1} stopped after stop request (${errorMessage(err)})`
          emit(2, `\n### Stopped\n\n${stopNote}`)
          emit(3, `\n### Stopped\n\n${stopNote}`)
          writeRunState(dir, state)
          progress(stopNote)
          break
        }
        throw err
      }
      const trailer = parseCoderTrailer(reply)
      const outcome = applyTrailerAndCommit(dir, trailer, commit, persona)
      const afterSha = headSha(dir)
      const committed = outcome.committed && afterSha !== beforeSha
      const tail = `\n### Reply\n\n${reply}\n\n### Trailer\n\n- commit: ${trailer.commitSubject === null ? "(absent)" : trailer.commitSubject === "" ? "(skip)" : JSON.stringify(trailer.commitSubject)}\n- deletes: ${trailer.deletes.length === 0 ? "(none)" : trailer.deletes.map((p) => JSON.stringify(p)).join(", ")}\n- committed: ${committed}${outcome.reason ? ` (${outcome.reason})` : ""}\n\n### Usage\n\n- inputTokens: ${usage.inputTokens}\n- cachedInputTokens: ${usage.cachedInputTokens}\n- outputTokens: ${usage.outputTokens}\n- wallMs: ${usage.wallMs}\n- authMode: ${usage.authMode}`
      emit(2, tail)
      emit(3, tail)
      state.rounds.push({
        commit_index: i,
        author_index: commit.author_index,
        kind: commit.kind,
        coder_summary: firstParagraph(reply),
        usage,
      })
      state.commit_index = i + 1
      writeRunState(dir, state)
      progress(
        `round ${i + 1} ${commit.kind} done (${formatSeconds(usage.wallMs)}, cumulative ${formatSeconds(Date.now() - runStart)})${committed ? "" : " (no commit)"}`,
      )
      if (state.stopped) break
    }
  } finally {
    process.off("SIGINT", onSigint)
  }

  return state
}
