import { readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { execa } from "execa"
import { join as shellJoin } from "shellwords"
import { type AssistantRuntime, runAssistantPhase } from "./assistant.js"
import { type ExecutionContext, executionContext } from "./context.js"
import { type ModelReleases, observedOutput } from "./feedback.js"
import { auditorText } from "./judge.js"
import { type OutputOptions, RoundOutput, type Run } from "./output.js"
import { roundRun } from "./output-runs.js"
import { implementationPhase, seedTryReportPhase } from "./phase-runs.js"
import { auditorSetting } from "./queue.js"
import { runRound } from "./round.js"
import { readSeriesRoundData } from "./round-data-files.js"
import type { RoundDependencies } from "./round-dependencies.js"
import type { RulingInput, WaitingRuling } from "./ruling-wait.js"
import { RunClock } from "./run-clock.js"
import {
  ensureWorktreeCopy,
  installWorktreeCopy,
  isCleanWorktree,
  removeWorktreeCopy,
  runSeedTry,
  verifySeedBuildCommit,
} from "./seed-try.js"
import { runSeedTryChain } from "./seed-try-chain.js"
import { keepSeedTry } from "./seed-try-keep.js"
import {
  isContinuingSeedTry,
  lookupSeedForTry,
  readSeedTryRecord,
  type SeedTryChain,
  type SeedTryRecord,
  seedTryBuildOutputBase,
  seedTryBuildRulingFilename,
  seedTryFolder,
  seedTryReportLogPath,
  seedTryReportPath,
  seedTryRulingTarget,
  writeSeedTryRecord,
} from "./seed-try-records.js"
import { countDiffLines, type SeedTryReportWriter } from "./seed-try-report.js"
import {
  type Assistant,
  type AuditorSeat,
  efforts,
  noOverride,
  selectionTag,
} from "./selection.js"
import type { RoundSettings } from "./settings.js"
import { type RoundContext, roundContext } from "./target.js"
import type { Terminal } from "./terminal.js"

export type SeedTryBuildCall = {
  readonly mode: "build"
  readonly seed: string
  readonly verbose?: boolean
}

export type SeedTryKeepCall = {
  readonly mode: "keep"
  readonly seed: string
  readonly coder: string
}

export type SeedTryStageDependencies = {
  readonly installCopy: (
    copyPath: string,
    signal?: AbortSignal,
  ) => Promise<void>
}

export type SeedTryStageOptions = {
  readonly terminal: OutputOptions["terminal"]
  readonly settings: RoundSettings
  readonly prepare: () => Promise<Record<Assistant, ModelReleases>>
  readonly awaitRuling: (
    active: RoundOutput,
    request: Pick<
      WaitingRuling,
      "ruling" | "reports" | "fixerSide" | "questions" | "panel"
    >,
  ) => Promise<RulingInput | null>
  readonly dependenciesFor: (
    active: RoundOutput,
    phaseContext: RoundContext,
  ) => RoundDependencies
  readonly now: () => number
  readonly coin?: (count: number) => number
  readonly installCopy?: SeedTryStageDependencies["installCopy"]
}

/**
 * Combine concurrent status lines from parallel builds into one shared
 * terminal update so sibling builds never overwrite or clear each other's
 * live progress.
 */
function multiplexedTerminals(terminal: Terminal) {
  const statuses = new Map<string, string>()
  const renderStatus = () => {
    const combined = [...statuses.values()].filter(Boolean).join("")
    if (combined.length === 0) terminal.clear()
    else terminal.status(combined)
  }
  return {
    forSlot(key: string): Terminal {
      return {
        write(text, format) {
          terminal.write(text, format)
          renderStatus()
        },
        status(text) {
          if (text.length === 0) statuses.delete(key)
          else statuses.set(key, text)
          renderStatus()
        },
        clear() {
          statuses.delete(key)
          renderStatus()
        },
      }
    },
  }
}

/** The command that continues a stopped seed try. */
export function seedTryRerunCommand(
  seedName: string,
  verbose?: boolean,
): string {
  return shellJoin([
    "pnpm",
    "audit-round",
    "file-audit",
    "build",
    seedName,
    ...(verbose ? ["-v"] : []),
  ])
}

function withSeedTryChainTitle(
  title: string,
  chain: SeedTryChain,
  total: number,
): string {
  const coder = `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`
  return `Seed try chain ${chain.index} of ${total} (${coder}): ${title}`
}

/** Format the closing summary for `file-audit build <seed>`. */
export function seedTryBuildSummary(
  record: SeedTryRecord,
  rerun: string,
  reportReason: string | null = null,
): string {
  const lines = [
    `Seed try of ${record.seed.name} at ${record.startCommit.slice(0, 6)}:`,
    ...record.chains.map((chain) => {
      const label = `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`
      if (chain.build.status === "built" && chain.build.commit !== null) {
        const buildPart = `build ${chain.build.commit.slice(0, 6)}, ${chain.copy}`
        const roundText = `${chain.series.rounds} ${chain.series.rounds === 1 ? "round" : "rounds"}`
        if (chain.series.status === "finished") {
          const fixes = chain.series.commits.length
          const fixPart =
            fixes === 0 ? "" : `, ${fixes} ${fixes === 1 ? "fix" : "fixes"}`
          const ending = chain.series.ending === "limit" ? "limit" : "stopped"
          return `${chain.index}. finished: ${label} (${buildPart}; ${chain.series.label}, ${roundText}${fixPart}, ${ending})`
        }
        if (chain.series.status === "awaiting-ruling")
          return `${chain.index}. awaiting ruling: ${label} (${buildPart}; ${chain.series.label}, ${roundText})`
        if (chain.series.status === "interrupted")
          return `${chain.index}. interrupted: ${label} (${buildPart}; ${chain.series.label}, ${roundText})`
        if (chain.series.status === "failed")
          return `${chain.index}. failed: ${label} (${buildPart}; ${chain.series.label}): ${chain.series.reason ?? "chain did not finish"}`
        return `${chain.index}. built: ${label} (${buildPart})`
      }
      const session =
        chain.build.sessionId === null
          ? ""
          : `\n   Session: ${chain.build.sessionId}`
      if (chain.build.status === "awaiting-ruling")
        return `${chain.index}. awaiting ruling: ${label}${session}`
      if (chain.build.status === "interrupted")
        return `${chain.index}. interrupted: ${label}${session}`
      return `${chain.index}. failed: ${label}: ${chain.build.reason ?? "build did not finish"}${session}`
    }),
  ]
  if (reportReason !== null) lines.push(`Report failed: ${reportReason}`)
  else if (record.report !== null) lines.push(`Report: ${record.report.file}`)
  if (record.status !== "finished") lines.push(`Rerun: ${rerun}`)
  return lines.join("\n")
}

/**
 * Execute `file-audit build <seed>`, returning 0 on completion, interruption or
 * unanswered ruling and 1 when any build or chain failed.
 */
export async function seedTryBuildStage(
  context: ExecutionContext,
  call: SeedTryBuildCall,
  runtime: AssistantRuntime,
  options: SeedTryStageOptions,
): Promise<number> {
  const { settings, now } = options
  const existing = await readSeedTryRecord(context.evidenceRoot, call.seed)
  if (!isContinuingSeedTry(existing))
    await lookupSeedForTry(context.evidenceRoot, call.seed)
  runtime.signal?.throwIfAborted()
  const releases = await options.prepare()
  runtime.signal?.throwIfAborted()

  const installCopy = options.installCopy ?? installWorktreeCopy
  const multiplexer = multiplexedTerminals(options.terminal)
  const rerun = seedTryRerunCommand(call.seed, call.verbose)

  const result = await runSeedTry(
    {
      context,
      seedName: call.seed,
      settings,
      releases,
      now,
      signal: runtime.signal,
    },
    {
      readHead: async (cwd) =>
        (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout,
      lookupSeed: lookupSeedForTry,
      readTry: readSeedTryRecord,
      writeTry: writeSeedTryRecord,
      clearTryFolder: (folder) => rm(folder, { recursive: true, force: true }),
      ensureCopy: (copyPath, startCommit, mode) =>
        ensureWorktreeCopy(
          context.repoEduRoot,
          copyPath,
          startCommit,
          mode,
          installCopy,
          runtime.signal,
        ),
      removeCopy: (copyPath) =>
        removeWorktreeCopy(context.repoEduRoot, copyPath),
      resolveCopyContext: (copyPath) => executionContext(copyPath),
      verifyCommit: verifySeedBuildCommit,
      isCleanWorktree,
      countDiffLines,
      readChainRounds: (tryFolder, label) =>
        readSeriesRoundData({ roundRoot: tryFolder }, label),
      writeReportFile: (reportPath, markdown) =>
        writeFile(reportPath, `${markdown}\n`, "utf8"),
      checkFile: async (file) => {
        if (!(await readFile(file, "utf8")).trim())
          throw new Error(`Phase output is empty: ${file}`)
      },
      message: async (text) => options.terminal.write(text),
      openBuild: async ({ seed, chain, total, tryFolder, resumedSession }) => {
        const base = seedTryBuildOutputBase(tryFolder, chain.index)
        const rulingFile = join(
          tryFolder,
          seedTryBuildRulingFilename(chain.index, chain.tag),
        )
        const phaseRun = implementationPhase(
          chain.coder,
          "audit-round file-audit coders",
        )
        const run: Run = {
          name: "Seed build",
          title: `Seed build of ${seed.name}, coder ${chain.index} of ${total} (${chain.coder.assistant} ${chain.release} ${chain.coder.effort})${resumedSession === null ? "" : `, resuming session ${resumedSession}`}`,
          target: seedTryRulingTarget(seed.name, chain.index),
          span: `build ${chain.index}`,
          phases: [
            { phase: "implement", tag: String(chain.index), ...phaseRun },
          ],
          settings,
          releases,
          paths: {
            claim: null,
            log: `${base}.log`,
            markdown: `${base}.md`,
            mode: resumedSession === null ? "w" : "a",
          },
          previousModels: [],
          started: now(),
        }
        const active = new RoundOutput(run, {
          terminal: multiplexer.forSlot(`slot-${chain.index}`),
          verbose: call.verbose,
          clock: new RunClock(now),
        })
        return {
          rulingFile,
          runWorker: async (input) => {
            const expected = {
              model: input.arguments[1],
              effort: input.arguments[2],
            }
            let reported = false
            const phaseOutput = observedOutput(active.phase, (feedback) => {
              if (feedback.type !== "model") return
              reported = true
              if (
                feedback.selection.model !== expected.model ||
                feedback.selection.effort !== expected.effort
              )
                throw new Error(
                  `Seed build worker reported ${feedback.selection.model} ${feedback.selection.effort ?? "effort unavailable"}; the runner launched ${input.assistant} on ${expected.model} ${expected.effort}.`,
                )
            })
            const worker = await runAssistantPhase(input, phaseOutput, {
              ...runtime,
              cwd: input.cwd,
              env: {
                ...runtime.env,
                COMMIT_AUDITOR: "",
                COMMIT_PHASES: "",
                COMMIT_SERIES: "",
              },
            })
            if (worker.status !== "failed" && !reported)
              return {
                status: "failed" as const,
                sessionId: worker.sessionId,
                reason:
                  "Seed build worker finished without reporting its model and effort.",
              }
            return worker
          },
          requestRuling: async ({ document }) => {
            const answer = await options.awaitRuling(active, {
              ruling: document,
              reports: [],
              fixerSide: null,
              questions: [],
              panel: [],
            })
            return answer?.reply ?? null
          },
          message: active.message,
          close: () => active.close(),
        }
      },
      runChain: async ({
        seed,
        startCommit,
        chain,
        total,
        tryFolder,
        copyContext,
        onProgress,
      }) => {
        if (chain.build.commit === null)
          throw new Error(`Build ${chain.index} has no landed commit to audit`)
        const chainSession = roundContext(copyContext, "implementation")
        const chainClock = new RunClock(now)
        const chainPrefix = `Chain ${chain.index} (${chain.coder.assistant} ${chain.release} ${chain.coder.effort})`
        return runSeedTryChain(
          {
            copyContext,
            tryFolder,
            startCommit,
            buildCommit: chain.build.commit,
            coder: chain.coder,
            settings,
            releases,
            coin: options.coin,
            signal: runtime.signal,
          },
          {
            onProgress,
            message: async (text) =>
              options.terminal.write(`${chainPrefix}: ${text}`),
            runRound: async (roundCall) => {
              const setup = {
                ...chainSession,
                ...roundCall.target,
                ...roundCall.fixer,
                auditor: roundCall.seat.assistant,
                auditorSelectionSource: "settings" as const,
                override: roundCall.seat.override,
                pool: roundCall.pool,
              }
              const baseRun = await roundRun(
                setup,
                now(),
                releases,
                settings,
                rerun,
              )
              const run: typeof baseRun = {
                ...baseRun,
                target: seedTryRulingTarget(seed.name, chain.index),
                span: `chain ${chain.index}`,
                title: withSeedTryChainTitle(baseRun.title, chain, total),
              }
              const ranSeat: AuditorSeat =
                run.stored === undefined
                  ? roundCall.seat
                  : {
                      assistant: run.setup.auditor,
                      override: run.setup.override ?? noOverride,
                    }
              const opening =
                run.stored !== undefined
                  ? `${chainPrefix}: Continuing round ${run.stored.round}, which ended ${run.stored.status}, on its kept audit report by ${auditorText(auditorSetting(ranSeat, releases, settings))}.`
                  : roundCall.decisionReason !== null
                    ? roundCall.completed === 0
                      ? `${chainPrefix}: Opening round: ${auditorText(auditorSetting(roundCall.seat, releases, settings))}. ${roundCall.decisionReason}`
                      : `${chainPrefix}: Next round: ${auditorText(auditorSetting(roundCall.seat, releases, settings))}; ${roundCall.maximumAutomaticRounds - roundCall.completed} rounds remain before the maximum. ${roundCall.decisionReason}`
                    : null
              if (opening !== null) options.terminal.write(opening)
              const active = new RoundOutput(run, {
                terminal: multiplexer.forSlot(`slot-${chain.index}`),
                verbose: call.verbose,
                clock: chainClock,
              })
              try {
                const round = await runRound(
                  {
                    ...run.setup,
                    documents: run.documents,
                    transcript: run.paths.markdown,
                    watch: null,
                    ...(run.stored === undefined ? {} : { stored: run.stored }),
                  },
                  options.dependenciesFor(active, chainSession),
                  releases,
                  settings,
                )
                active.finish(round, runtime.signal)
                return { round }
              } finally {
                active.close()
              }
            },
          },
        )
      },
      runReport: async ({ seed, startCommit, tryFolder, builds }) => {
        const phaseRun = seedTryReportPhase(settings)
        const started = now()
        const run: Run = {
          name: "Seed try report",
          title: `Seed try report of ${seed.name}`,
          target: `try-${seed.name}-report`,
          span: "report",
          phases: [{ phase: "try-report", ...phaseRun }],
          settings,
          releases,
          paths: {
            claim: null,
            log: seedTryReportLogPath(tryFolder),
            markdown: null,
            mode: "w",
          },
          previousModels: [],
          started,
        }
        const active = new RoundOutput(run, {
          terminal: options.terminal,
          verbose: call.verbose,
          clock: new RunClock(now),
        })
        try {
          let writer: SeedTryReportWriter | undefined
          const phaseOutput = observedOutput(active.phase, (feedback) => {
            if (feedback.type !== "model") return
            const { model, effort: reported } = feedback.selection
            const effort =
              efforts.find((value) => value === reported) ??
              phaseRun.model.effort.value
            writer = {
              assistant: phaseRun.assistant,
              model,
              effort: reported,
              tag: selectionTag(phaseRun.assistant, model, effort, settings),
            }
          })
          const outcome = await runAssistantPhase<"try-report">(
            {
              ...context,
              cwd: context.repoEduRoot,
              ...phaseRun,
              phase: "try-report",
              seed: seed.brief,
              extraDirectories: builds.map((build) => build.copyPath),
              arguments: [seed.name, startCommit, builds],
              sessionId: null,
            },
            phaseOutput,
            {
              ...runtime,
              cwd: context.repoEduRoot,
            },
          )
          const milliseconds = Math.max(0, Math.round(now() - started))
          if (outcome.status === "failed") return outcome
          if (writer === undefined)
            return {
              status: "failed",
              sessionId: outcome.sessionId,
              reason:
                "Seed try report session finished without reporting its model.",
            }
          return {
            status: "finished",
            report: outcome.report,
            writer,
            milliseconds,
          }
        } finally {
          active.close()
        }
      },
    },
  )

  if (result.reportMarkdown !== null) {
    options.terminal.write(result.reportMarkdown, "markdown")
    options.terminal.write(
      `Report: ${seedTryReportPath(seedTryFolder(context.evidenceRoot, call.seed))}`,
    )
  } else {
    options.terminal.write(
      seedTryBuildSummary(result.record, rerun, result.reportReason),
    )
  }
  return result.outcome === "failed" ? 1 : 0
}

/**
 * Execute `file-audit keep <seed> <coder>`: apply the chosen chain's commits
 * to Repo Edu's `HEAD` in order, record the kept commits in `try.json` and
 * remove the try's worktree copies. Starts no assistant and runs no checks.
 */
export async function seedTryKeepStage(
  context: ExecutionContext,
  call: SeedTryKeepCall,
  runtime: AssistantRuntime,
  options: {
    readonly terminal: OutputOptions["terminal"]
    readonly emergency: (text: string) => void
  },
): Promise<number> {
  const result = await keepSeedTry({
    context,
    seedName: call.seed,
    coder: call.coder,
    env: runtime.env,
  })
  if (result.status === "failed") {
    const coder = `${result.chain.coder.assistant} ${result.chain.release} ${result.chain.coder.effort}`
    options.emergency(
      `audit-round: Could not apply chain ${result.chain.index} (${coder}) of ${call.seed}; nothing landed and local changes remain.\n${result.gitMessage}`,
    )
    return 1
  }
  const coder = `${result.chain.coder.assistant} ${result.chain.release} ${result.chain.coder.effort}`
  const lines = [
    `Kept chain ${result.chain.index} (${coder}) of ${call.seed}:`,
    ...result.commits.map(
      (commit, index) =>
        `${index + 1}. ${commit.sha.slice(0, 6)} ${commit.subject}`,
    ),
    `Removed ${result.removedCopies} worktree ${result.removedCopies === 1 ? "copy" : "copies"}.`,
  ]
  options.terminal.write(lines.join("\n"))
  return 0
}
