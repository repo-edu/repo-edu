import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { execa } from "execa"
import { join as shellJoin } from "shellwords"
import { type AssistantRuntime, runAssistantPhase } from "./assistant.js"
import { type ExecutionContext, executionContext } from "./context.js"
import { auditorSetting } from "./entries.js"
import { type ModelReleases, observedOutput } from "./feedback.js"
import { nextSeedBuilds } from "./file-audit-due.js"
import { prepareParallelRound, runMultiFileRound } from "./file-audit-round.js"
import { auditorText, seriesOpeningLine } from "./judge.js"
import { type OutputOptions, RoundOutput, type Run } from "./output.js"
import { roundRun } from "./output-runs.js"
import { implementationPhase, seedTryReportPhase } from "./phase-runs.js"
import { runRound } from "./round.js"
import { readSeriesRoundData } from "./round-data-files.js"
import type { RoundDependencies } from "./round-dependencies.js"
import { seedBuildNames } from "./round-paths.js"
import type { RulingInput, WaitingRuling } from "./ruling-wait.js"
import { RunClock } from "./run-clock.js"
import {
  installWorktreeCopy,
  isCleanWorktree,
  runSeedTry,
  type SeedTryResult,
  verifySeedBuildCommit,
} from "./seed-try.js"
import {
  archiveNotice,
  type SavedSeedTry,
  seedTryCheckout,
} from "./seed-try-archive.js"
import { runSeedTryChain } from "./seed-try-chain.js"
import { keepSeedTry, seedTryKeepCommand } from "./seed-try-keep.js"
import {
  isContinuingSeedTry,
  lookupSeedForTry,
  readPendingSeedTries,
  readSeedTryForBuild,
  type SeedTryChain,
  type SeedTryRecord,
  seedTryBuildOutputBase,
  seedTryBuildRulingFilename,
  seedTryCopyPath,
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
  listedSeat,
  noOverride,
  selectionTag,
} from "./selection.js"
import type { RoundSettings } from "./settings.js"
import { type RoundContext, roundContext } from "./target.js"
import type { Terminal } from "./terminal.js"
import { seedTryLaneId, type ViewerRunEmitter } from "./viewer-events.js"
import type { ViewerLaneStatus } from "./viewer-protocol.js"

export type SeedTryBuildCall = (
  | { readonly mode: "build"; readonly seed: string }
  | { readonly mode: "build-next"; readonly count: number }
) & {
  readonly verbose?: boolean
  readonly plain?: boolean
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
  readonly installCopy?: SeedTryStageDependencies["installCopy"]
  readonly startRun?: (info: {
    readonly commandKind: string
    readonly target: string
    readonly title: string
    readonly continues?: readonly string[]
  }) => Promise<ViewerRunEmitter | undefined> | ViewerRunEmitter | undefined
  readonly onOutcome?: (outcome: SeedTryResult["outcome"]) => void
}

/** Map a seed-try chain's build and series states to its viewer lane status. */
export function seedTryLaneStatus(chain: SeedTryChain): ViewerLaneStatus {
  if (chain.build.status !== "built") {
    return chain.build.status === "in-progress"
      ? "building"
      : chain.build.status
  }
  if (chain.series.status === "pending") return "built"
  if (chain.series.status === "in-progress") return "auditing"
  if (chain.series.status === "red-watch") return "red-watch"
  return chain.series.status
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
        write(text, mode) {
          terminal.write(text, mode)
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

/** The command that starts a seed try or continues a stopped one. */
export function seedTryRerunCommand(
  seedName: string,
  verbose?: boolean,
  plain?: boolean,
): string {
  return shellJoin([
    "pnpm",
    "audit-round",
    "file-audit",
    "build",
    seedName,
    ...(verbose ? ["-v"] : []),
    ...(plain ? ["--plain"] : []),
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

/** The same actionable list appears on request and at the end of a build or keep. */
export async function pendingSeedDecisions(
  evidenceRoot: string,
): Promise<string> {
  const pending = await readPendingSeedTries(evidenceRoot)
  if (pending.length === 0) return "No pending keep decisions."
  const lines = [`Pending keep decisions (${pending.length}), oldest first`]
  for (const [index, { record, tryFolder }] of pending.entries()) {
    const { seed, chains } = record
    lines.push(
      `${index + 1}. ${seed.name}`,
      `   Report: ${seedTryReportPath(tryFolder)}`,
    )
    for (const chain of chains) {
      lines.push(
        `   ${chain.coder.assistant} ${chain.release} ${chain.coder.effort}: ${seedTryKeepCommand(seed.name, chain.index)}`,
      )
    }
    lines.push(`   pnpm audit-round file-audit pass ${seed.name}`)
  }
  return lines.join("\n")
}

/** Format the closing summary for `file-audit build <seed>`. */
export function seedTryBuildSummary(
  record: SeedTryRecord,
  reportReason: string | null = null,
  tryFolder?: string,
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
        if (chain.series.status === "red-watch") {
          const watchPath =
            chain.series.watchFile === undefined
              ? null
              : tryFolder === undefined
                ? chain.series.watchFile
                : join(tryFolder, chain.series.watchFile)
          const watchLine = watchPath === null ? "" : `\n   Watch: ${watchPath}`
          const keepLine = `\n   Keep: ${seedTryKeepCommand(record.seed.name, chain.index)}`
          return `${chain.index}. red watch: ${label} (${buildPart}; ${chain.series.label}, ${roundText})${watchLine}${keepLine}`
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
  return lines.join("\n")
}

/**
 * Prepare once for the call. Only a finished try advances the batch, since
 * interruption, an unanswered ruling and a red watch also return a successful
 * exit code.
 */
export async function seedTryBuildStage(
  context: ExecutionContext,
  call: SeedTryBuildCall,
  runtime: AssistantRuntime,
  options: SeedTryStageOptions,
): Promise<number> {
  const initial =
    call.mode === "build"
      ? [call.seed]
      : await nextSeedBuilds(context.evidenceRoot, call.count)
  if (initial.length === 0) {
    options.terminal.write("No unfinished or untried open seeds.")
    return 0
  }
  const { current, continuing } = await readSeedTryForBuild(
    context.evidenceRoot,
    initial[0],
  )
  if (call.mode === "build" && current === null) {
    await lookupSeedForTry(context.evidenceRoot, call.seed)
  }
  // A saved try can be resumed even if checkout or startup fails.
  let openTry: SavedSeedTry | null = continuing ? current : null
  let viewer: ViewerRunEmitter | undefined
  const notice = (text: string) => {
    options.terminal.write(text)
    viewer?.emitNotice(null, null, null, "info", text)
  }
  try {
    const triesRoot = await seedTryCheckout(
      context.repoEduRoot,
      current,
      seedTryRerunCommand(initial[0], call.verbose, call.plain),
    )
    runtime.signal?.throwIfAborted()
    const continues =
      openTry?.record.chains.map((chain) =>
        seedTryRulingTarget(initial[0], chain.index),
      ) ?? []
    const limit = initial.length > 1 ? ` (up to ${initial.length} seeds)` : ""
    const target =
      call.mode === "build" ? call.seed : `Build · ${initial[0]}${limit}`
    viewer = await options.startRun?.({
      commandKind: "file-audit-build",
      target,
      title: call.mode === "build" ? `Seed try of ${call.seed}` : target,
      continues,
    })
    const buildOptions = {
      ...options,
      triesRoot,
      viewer,
      releases: await options.prepare(),
      onRecord(record: SeedTryRecord, tryFolder: string) {
        openTry = isContinuingSeedTry(record) ? { record, tryFolder } : null
      },
    }
    for (let index = 0; index < initial.length; index++) {
      runtime.signal?.throwIfAborted()
      // A decision made while the previous try ran can change which seed is due.
      const [seed] =
        index === 0 ? initial : await nextSeedBuilds(context.evidenceRoot, 1)
      if (seed === undefined) break
      const seedNumber = call.mode === "build-next" ? index + 1 : null
      if (seedNumber !== null) {
        const line = `Seed ${seedNumber} of ${initial.length}: ${seed}`
        options.terminal.write(line)
        viewer?.emitNotice(null, null, null, "section", line)
      }
      const result = await buildOneSeed(
        context,
        seed,
        seedNumber,
        call,
        runtime,
        buildOptions,
      )
      if (result.status === "finished")
        notice(archiveNotice(result.tryFolder, result.archive))
      options.onOutcome?.(result.outcome)
      if (result.outcome !== "finished")
        return result.outcome === "failed" ? 1 : 0
    }
    return 0
  } finally {
    if (openTry !== null) {
      const rerun = seedTryRerunCommand(
        openTry.record.seed.name,
        call.verbose,
        call.plain,
      )
      notice(`${archiveNotice(openTry.tryFolder, null)}\nRerun: ${rerun}`)
    }
  }
}

async function buildOneSeed(
  context: ExecutionContext,
  seedName: string,
  seedNumber: number | null,
  call: SeedTryBuildCall,
  runtime: AssistantRuntime,
  options: SeedTryStageOptions & {
    readonly triesRoot: string
    readonly releases: Record<Assistant, ModelReleases>
    readonly viewer: ViewerRunEmitter | undefined
    readonly onRecord: (record: SeedTryRecord, tryFolder: string) => void
  },
): Promise<SeedTryResult> {
  const { settings, now, triesRoot, releases, viewer } = options
  const labelPrefix = seedNumber === null ? "" : `seed ${seedNumber} `
  const installCopy = options.installCopy ?? installWorktreeCopy
  const multiplexer = multiplexedTerminals(options.terminal)
  const rerun = seedTryRerunCommand(seedName, call.verbose, call.plain)
  const lastLaneState = new Map<number, string>()
  let tryReportRoundId: string | null = null

  const emitSeedTryLanes = (snapshot: SeedTryRecord) => {
    if (viewer === undefined) return
    for (const chain of snapshot.chains) {
      const status = seedTryLaneStatus(chain)
      const label = `Coder ${chain.index}`
      const worktreePath = seedTryCopyPath(context.repoEduRoot, chain.copy)
      const key = JSON.stringify([
        label,
        chain.coder.assistant,
        chain.release,
        chain.coder.effort,
        worktreePath,
        status,
      ])
      if (lastLaneState.get(chain.index) === key) continue
      lastLaneState.set(chain.index, key)
      viewer.emit({
        type: "lane-updated",
        laneId: seedTryLaneId(chain.index),
        roundId: null,
        kind: "chain",
        index: chain.index,
        label,
        assistant: chain.coder.assistant,
        model: chain.release,
        effort: chain.coder.effort,
        worktreePath,
        status,
      })
    }
  }

  const result = await runSeedTry(
    {
      context,
      seedName,
      rerun,
      settings,
      releases,
      now,
      signal: runtime.signal,
    },
    {
      readHead: async (cwd) =>
        (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout,
      lookupSeed: lookupSeedForTry,
      readTry: readSeedTryForBuild,
      writeTry: writeSeedTryRecord,
      onRecord: (snapshot, tryFolder) => {
        options.onRecord(snapshot, tryFolder)
        emitSeedTryLanes(snapshot)
      },
      triesRoot,
      installCopy,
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
      message: async (text) => {
        options.terminal.write(text)
        viewer?.emitNotice(null, null, null, "info", text)
      },
      openBuild: async ({ seed, chain, total, tryFolder, resumedSession }) => {
        const base = seedTryBuildOutputBase(tryFolder, chain.index)
        const rulingFile = join(
          tryFolder,
          seedTryBuildRulingFilename(chain.index, chain.tag),
        )
        const phaseRun = implementationPhase(
          chain.coder,
          "audit-round seed-try coders",
        )
        const run: Run = {
          name: "Seed build",
          title: `Seed build of ${seed.name}, coder ${chain.index} of ${total} (${chain.coder.assistant} ${chain.release} ${chain.coder.effort})${resumedSession === null ? "" : `, resuming session ${resumedSession}`}`,
          target: seedTryRulingTarget(seed.name, chain.index),
          label: `${labelPrefix}build ${chain.index}`,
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
          viewer,
          laneId: seedTryLaneId(chain.index),
          roundId: viewer?.nextRoundId(`build-${chain.index}`),
          signal: runtime.signal,
        })
        return {
          rulingFile,
          runImplementer: async (input) => {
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
                  `Seed build implementer reported ${feedback.selection.model} ${feedback.selection.effort ?? "effort unavailable"}; the runner launched ${input.assistant} on ${expected.model} ${expected.effort}.`,
                )
            })
            const implementer = await runAssistantPhase(input, phaseOutput, {
              ...runtime,
              cwd: input.cwd,
              env: {
                ...runtime.env,
                COMMIT_AUDITOR: "",
                COMMIT_PHASES: "",
                COMMIT_FORM: seedBuildNames(tryFolder, chain.index).buildForm,
              },
            })
            if (implementer.status !== "failed" && !reported)
              return {
                status: "failed" as const,
                sessionId: implementer.sessionId,
                reason:
                  "Seed build implementer finished without reporting its model and effort.",
              }
            return implementer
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
        const chainLane = seedTryLaneId(chain.index)
        const chainPrefix = `Chain ${chain.index} (${chain.coder.assistant} ${chain.release} ${chain.coder.effort})`
        return runSeedTryChain(
          {
            copyContext,
            tryFolder,
            seedName: seed.name,
            seedScope: seed.scope,
            coderIndex: chain.index,
            rerunCommand: rerun,
            startCommit,
            buildCommit: chain.build.commit,
            coder: chain.coder,
            settings,
            releases,
            signal: runtime.signal,
          },
          {
            onProgress,
            message: async (text, level = "info") => {
              const line = `${chainPrefix}: ${text}`
              options.terminal.write(line)
              viewer?.emitNotice(chainLane, null, null, level, line)
            },
            runRound: async (roundCall) => {
              const parallel = await prepareParallelRound(
                {
                  ...chainSession,
                  ...roundCall.target,
                  ...roundCall.fixer,
                  auditors: roundCall.auditors,
                  pool: roundCall.pool,
                },
                now,
                releases,
                settings,
                rerun,
                {
                  series: {
                    completed: roundCall.completed,
                    maximumAutomaticRounds: roundCall.maximumAutomaticRounds,
                    decisionReason: roundCall.decisionReason,
                  },
                  watch: (file) => ({
                    file,
                    workflowRoot: context.repoEduRoot,
                  }),
                },
              )
              if (parallel !== null) {
                const run = {
                  ...parallel.run,
                  target: seedTryRulingTarget(seed.name, chain.index),
                  label: `${labelPrefix}${parallel.run.label ?? `chain ${chain.index}`}`,
                  span: `chain ${chain.index}`,
                  title: withSeedTryChainTitle(
                    parallel.run.title,
                    chain,
                    total,
                  ),
                }
                if (parallel.openingLine !== null) {
                  const opening = `${chainPrefix}: ${parallel.openingLine}`
                  options.terminal.write(opening)
                  viewer?.emitNotice(chainLane, null, null, "info", opening)
                }
                const active = new RoundOutput(run, {
                  terminal: multiplexer.forSlot(`slot-${chain.index}`),
                  verbose: call.verbose,
                  clock: chainClock,
                  viewer,
                  laneId: chainLane,
                  roundId: viewer?.nextRoundId(`chain-${chain.index}-round`),
                  signal: runtime.signal,
                })
                try {
                  const round = await runMultiFileRound(
                    parallel.runInput,
                    options.dependenciesFor(active, chainSession),
                    releases,
                    settings,
                  )
                  active.finish(round, runtime.signal)
                  return { round }
                } finally {
                  active.close()
                }
              }
              const seat = listedSeat(roundCall.auditors[0])
              const setup = {
                ...chainSession,
                ...roundCall.target,
                ...roundCall.fixer,
                auditor: seat.assistant,
                auditorSelectionSource: "settings" as const,
                override: seat.override,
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
                label: `${labelPrefix}${baseRun.label ?? `chain ${chain.index}`}`,
                span: `chain ${chain.index}`,
                title: withSeedTryChainTitle(baseRun.title, chain, total),
              }
              const ranSeat: AuditorSeat =
                run.stored === undefined
                  ? seat
                  : {
                      assistant: run.setup.auditor,
                      override: run.setup.override ?? noOverride,
                    }
              const opening =
                run.stored !== undefined
                  ? `${chainPrefix}: Continuing round ${run.stored.round}, which ended ${run.stored.status}, on its kept audit report by ${auditorText(auditorSetting(ranSeat, releases, settings))}.`
                  : roundCall.decisionReason !== null
                    ? `${chainPrefix}: ${seriesOpeningLine(
                        [auditorSetting(seat, releases, settings)],
                        roundCall.completed,
                        roundCall.maximumAutomaticRounds,
                        roundCall.decisionReason,
                      )}`
                    : null
              if (opening !== null) {
                options.terminal.write(opening)
                viewer?.emitNotice(chainLane, null, null, "info", opening)
              }
              const active = new RoundOutput(run, {
                terminal: multiplexer.forSlot(`slot-${chain.index}`),
                verbose: call.verbose,
                clock: chainClock,
                viewer,
                laneId: chainLane,
                roundId: viewer?.nextRoundId(`chain-${chain.index}-round`),
                signal: runtime.signal,
              })
              try {
                const round = await runRound(
                  {
                    ...run.setup,
                    documents: run.documents,
                    transcript: run.paths.markdown,
                    watch:
                      run.watch === null
                        ? null
                        : {
                            file: run.watch,
                            workflowRoot: context.repoEduRoot,
                          },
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
          label: `${labelPrefix}report`,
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
        tryReportRoundId = viewer?.nextRoundId("try-report") ?? null
        const active = new RoundOutput(run, {
          terminal: options.terminal,
          verbose: call.verbose,
          clock: new RunClock(now),
          viewer,
          laneId: null,
          roundId: tryReportRoundId ?? undefined,
          signal: runtime.signal,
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
    const reportPath = seedTryReportPath(result.tryFolder)
    options.terminal.write(result.reportMarkdown, "markdown")
    viewer?.emitReport(
      null,
      tryReportRoundId,
      "try-report",
      "try-report",
      reportPath,
      result.reportMarkdown,
    )
    const reportLine = `Report: ${reportPath}`
    options.terminal.write(reportLine)
    viewer?.emitNotice(null, tryReportRoundId, null, "info", reportLine)
  } else {
    const summary = seedTryBuildSummary(
      result.record,
      result.reportReason,
      result.tryFolder,
    )
    options.terminal.write(summary)
    viewer?.emitNotice(
      null,
      null,
      null,
      result.outcome === "failed" ? "warning" : "info",
      summary,
    )
  }
  return result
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
      `audit-round: Could not apply chain ${result.chain.index} (${coder}) of ${call.seed}.\n${result.gitMessage}`,
    )
    options.terminal.write(archiveNotice(result.tryFolder, result.archive))
    return 1
  }
  const coder = `${result.chain.coder.assistant} ${result.chain.release} ${result.chain.coder.effort}`
  const lines = [
    result.commits.length === 0
      ? `Chain ${result.chain.index} of ${call.seed} was already in Repo Edu. Finished clean-up.`
      : `Kept chain ${result.chain.index} (${coder}) of ${call.seed}:`,
    ...result.commits.map(
      (commit, index) =>
        `${index + 1}. ${commit.sha.slice(0, 6)} ${commit.subject}`,
    ),
    `Removed ${result.removedCopies} worktree ${result.removedCopies === 1 ? "copy" : "copies"}.`,
    archiveNotice(result.tryFolder, result.archive),
  ]
  options.terminal.write(lines.join("\n"))
  return 0
}
