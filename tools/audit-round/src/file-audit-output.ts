import { execa } from "execa"
import { join as shellJoin } from "shellwords"
import type { AssistantRuntime } from "./assistant.js"
import type { ExecutionContext } from "./context.js"
import { readCommitTimes } from "./episode-log.js"
import type { ModelReleases } from "./feedback.js"
import {
  markFileAuditChainEnded,
  runFileAuditChain,
} from "./file-audit-chain.js"
import {
  type FileAuditDueDependencies,
  fileAuditEmptyText,
  fileAuditExhaustedText,
  rankFileAuditFiles,
  selectDueFileAuditFiles,
} from "./file-audit-due.js"
import {
  type FileAuditRecord,
  readFileAuditRecords,
  writeFileAuditRecord,
} from "./file-audit-records.js"
import {
  type FileTarget,
  requireCommittedFile,
  resolveFileTarget,
} from "./file-target.js"
import { auditorText } from "./judge.js"
import type { OutputOptions, RoundOutput, Run } from "./output.js"
import { durationText } from "./output-readings.js"
import { roundRun } from "./output-runs.js"
import { auditorSetting } from "./queue.js"
import { runRound } from "./round.js"
import { readFileAuditRoundData } from "./round-data-files.js"
import type { RoundDependencies } from "./round-dependencies.js"
import type { RoundResult } from "./round-setup.js"
import type { RunClock } from "./run-clock.js"
import { type Assistant, type AuditorSeat, noOverride } from "./selection.js"
import type { RoundSettings } from "./settings.js"
import { countSourceLines } from "./split-source.js"
import { type RoundContext, roundContext } from "./target.js"

export type FileAuditCall =
  | {
      readonly mode: "run"
      readonly path: string
      readonly verbose?: boolean
    }
  | {
      readonly mode: "run-next"
      readonly count: number
      readonly area?: string
      readonly verbose?: boolean
    }

/** One file's position in a `file-audit run next [n]` call. */
export type FileAuditPlace = {
  readonly file: number
  readonly of: number
}

export type TakenFileAudit = {
  readonly source: string
  readonly record: FileAuditRecord
  readonly rounds: number
}

export type StoppedFileAudit = {
  readonly source: string
  readonly outcome: "failed" | "awaiting-ruling"
}

export type FileAuditStageOptions = {
  readonly terminal: OutputOptions["terminal"]
  readonly clock: RunClock
  readonly settings: RoundSettings
  readonly prepare: () => Promise<Record<Assistant, ModelReleases>>
  readonly open: (run: Run) => RoundOutput
  readonly dependenciesFor: (
    active: RoundOutput,
    phaseContext: RoundContext,
  ) => RoundDependencies
  readonly onResult: (round: RoundResult) => void
  readonly now: () => number
  readonly coin?: (count: number) => number
  readonly due?: FileAuditDueDependencies
}

/** The command that reruns or continues one file audit. */
export function fileAuditRerunCommand(
  source: string,
  verbose?: boolean,
): string {
  return shellJoin([
    "pnpm",
    "audit-round",
    "file-audit",
    "run",
    source,
    ...(verbose ? ["-v"] : []),
  ])
}

/** Add `(file k of m)` to a file-audit round title when running under `run next`. */
export function withFileAuditPlace(
  title: string,
  place: FileAuditPlace | null,
): string {
  if (place === null) return title
  const marker = " (round "
  const index = title.indexOf(marker)
  if (index !== -1)
    return `${title.slice(0, index)} (file ${place.file} of ${place.of}, round ${title.slice(index + marker.length)}`
  return `${title} (file ${place.file} of ${place.of})`
}

function findingsDetail(record: FileAuditRecord): string {
  const parts: string[] = []
  if (record.fixedFindings > 0)
    parts.push(
      `${record.fixedFindings} ${record.fixedFindings === 1 ? "finding" : "findings"} fixed`,
    )
  if (record.seeds.length > 0)
    parts.push(
      `${record.seeds.length} ${record.seeds.length === 1 ? "seed" : "seeds"}`,
    )
  return parts.join(", ")
}

/** One closing line for a finished single-file chain. */
export function fileAuditResultLine(
  source: string,
  record: FileAuditRecord,
  rounds: number,
): string {
  const roundText = `${rounds} ${rounds === 1 ? "round" : "rounds"}`
  if (record.result === "sound")
    return `File audit result: sound — ${source} (${roundText}).`
  return `File audit result: findings — ${source} (${findingsDetail(record)}; ${roundText}).`
}

/**
 * End-of-call summary for `file-audit run next [n] [--area <area>]`: one
 * numbered line per completed file, a count line of results and a run-time
 * line with the average per file taken.
 */
export function fileAuditRunSummary(
  taken: readonly TakenFileAudit[],
  stopped: StoppedFileAudit | null,
  runTime: number,
): string {
  const entries = taken.map((entry, index) =>
    entry.record.result === "sound"
      ? `${index + 1}. sound — ${entry.source}`
      : `${index + 1}. findings — ${entry.source} (${findingsDetail(entry.record)})`,
  )
  const soundCount = taken.filter(
    (entry) => entry.record.result === "sound",
  ).length
  const findingsCount = taken.length - soundCount
  const fixedTotal = taken.reduce(
    (sum, entry) => sum + entry.record.fixedFindings,
    0,
  )
  const seedsTotal = taken.reduce(
    (sum, entry) => sum + entry.record.seeds.length,
    0,
  )
  const breakdown: string[] = []
  if (soundCount > 0) breakdown.push(`${soundCount} sound`)
  if (findingsCount > 0) {
    const details: string[] = []
    if (fixedTotal > 0)
      details.push(
        `${fixedTotal} ${fixedTotal === 1 ? "finding" : "findings"} fixed`,
      )
    if (seedsTotal > 0)
      details.push(`${seedsTotal} ${seedsTotal === 1 ? "seed" : "seeds"}`)
    breakdown.push(
      `${findingsCount} with findings${details.length > 0 ? ` (${details.join(", ")})` : ""}`,
    )
  }
  const readPrefix = `${taken.length} ${taken.length === 1 ? "file" : "files"} read`
  const stoppedSuffix =
    stopped === null
      ? ""
      : `, 1 stopped (${stopped.outcome === "failed" ? "failed" : "awaiting ruling"})`
  const tally = `${readPrefix}${stoppedSuffix}: ${breakdown.join(", ")}.`
  const totalCounted = taken.length + (stopped === null ? 0 : 1)
  const time = `Run time ${durationText(runTime)}, average ${durationText(runTime / totalCounted)} per file.`
  return `${entries.join("\n")}\n\n${tally}\n${time}`
}

/**
 * Execute `file-audit run <source>` or `file-audit run next [n] [--area <area>]`,
 * returning the command exit code (0 on finish or awaiting-ruling, 1 on failure).
 */
export async function fileAuditStage(
  context: ExecutionContext,
  call: FileAuditCall,
  runtime: AssistantRuntime,
  options: FileAuditStageOptions,
): Promise<number> {
  const { settings } = options
  const session = roundContext(context, "implementation")

  const runOne = async (
    target: FileTarget,
    releases: Record<Assistant, ModelReleases>,
    place: FileAuditPlace | null,
  ) => {
    let active: RoundOutput | undefined
    const say = async (text: string) => {
      if (active === undefined) options.terminal.write(text)
      else await active.message(text)
    }
    const rerun = fileAuditRerunCommand(target.source, call.verbose)
    const chain = await runFileAuditChain(
      {
        ...context,
        target,
        settings,
        releases,
        coin: options.coin,
      },
      {
        readRounds: readFileAuditRoundData,
        markChainEnded: markFileAuditChainEnded,
        readRecords: readFileAuditRecords,
        writeRecord: writeFileAuditRecord,
        readHead: async (cwd) =>
          (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout,
        countLines: countSourceLines,
        readCommitTimes,
        message: say,
        runRound: async (roundCall) => {
          const setup = {
            ...session,
            ...roundCall.target,
            ...roundCall.fixer,
            auditor: roundCall.seat.assistant,
            auditorSelectionSource: "settings" as const,
            override: roundCall.seat.override,
            pool: roundCall.pool,
            knownSeeds: roundCall.knownSeeds,
            chainStart: roundCall.chainStart,
          }
          const baseRun = await roundRun(
            setup,
            options.now(),
            releases,
            settings,
            rerun,
          )
          const run =
            place === null
              ? baseRun
              : { ...baseRun, title: withFileAuditPlace(baseRun.title, place) }
          const ranSeat: AuditorSeat =
            run.stored === undefined
              ? roundCall.seat
              : {
                  assistant: run.setup.auditor,
                  override: run.setup.override ?? noOverride,
                }
          const opening =
            run.stored !== undefined
              ? `Continuing round ${run.stored.round}, which ended ${run.stored.status}, on its kept audit report by ${auditorText(auditorSetting(ranSeat, releases, settings))}.`
              : roundCall.decisionReason !== null
                ? roundCall.completed === 0
                  ? `Opening round: ${auditorText(auditorSetting(roundCall.seat, releases, settings))}. ${roundCall.decisionReason}`
                  : `Next round: ${auditorText(auditorSetting(roundCall.seat, releases, settings))}; ${roundCall.maximumAutomaticRounds - roundCall.completed} rounds remain before the maximum. ${roundCall.decisionReason}`
                : null
          if (opening !== null) await say(opening)
          active = options.open(run)
          const round = await runRound(
            {
              ...run.setup,
              documents: run.documents,
              transcript: run.paths.markdown,
              watch: null,
              ...(run.stored === undefined ? {} : { stored: run.stored }),
            },
            options.dependenciesFor(active, session),
            releases,
            settings,
          )
          options.onResult(round)
          active.finish(round, runtime.signal)
          return { round }
        },
      },
    )
    if (chain.status === "finished") {
      await say(fileAuditResultLine(target.source, chain.record, chain.rounds))
    }
    return chain
  }

  if (call.mode === "run") {
    const target = await resolveFileTarget(context.repoEduRoot, call.path)
    runtime.signal?.throwIfAborted()
    const releases = await options.prepare()
    runtime.signal?.throwIfAborted()
    const chain = await runOne(target, releases, null)
    return chain.status === "stopped" && chain.outcome === "failed" ? 1 : 0
  }

  let ranked = await rankFileAuditFiles(
    context.repoEduRoot,
    { area: call.area },
    options.due,
  )
  let files = await selectDueFileAuditFiles(
    context.evidenceRoot,
    ranked,
    { depth: call.area !== undefined },
    options.due,
  )
  if (files.length === 0) {
    options.terminal.write(fileAuditEmptyText(call.area))
    return 0
  }

  const takenPaths = new Set<string>()
  const taken: TakenFileAudit[] = []
  let stopped: StoppedFileAudit | null = null
  let releases: Record<Assistant, ModelReleases> | undefined
  let needsReindex = false

  try {
    while (taken.length < call.count) {
      runtime.signal?.throwIfAborted()
      if (taken.length > 0) {
        if (needsReindex) {
          ranked = await rankFileAuditFiles(
            context.repoEduRoot,
            { area: call.area },
            options.due,
          )
          needsReindex = false
        }
        files = await selectDueFileAuditFiles(
          context.evidenceRoot,
          ranked,
          { depth: call.area !== undefined, exclude: takenPaths },
          options.due,
        )
      }
      const [next] = files
      if (next === undefined) {
        options.terminal.write(fileAuditExhaustedText(call.area))
        break
      }
      await requireCommittedFile(context.repoEduRoot, next.path)
      if (releases === undefined) {
        releases = await options.prepare()
        runtime.signal?.throwIfAborted()
      }
      const place: FileAuditPlace = {
        file: taken.length + 1,
        of: Math.min(call.count, taken.length + files.length),
      }
      const chain = await runOne(
        { roundKind: "implementation", source: next.path },
        releases,
        place,
      )
      if (chain.status === "stopped") {
        stopped = { source: next.path, outcome: chain.outcome }
        break
      }
      taken.push({
        source: next.path,
        record: chain.record,
        rounds: chain.rounds,
      })
      takenPaths.add(next.path)
      if (chain.record.commits.length > 0) needsReindex = true
    }
  } finally {
    if (taken.length > 0) {
      options.terminal.write(
        fileAuditRunSummary(
          taken,
          stopped,
          options.clock.elapsed(options.clock.invocation),
        ),
      )
    }
  }
  return stopped?.outcome === "failed" ? 1 : 0
}
