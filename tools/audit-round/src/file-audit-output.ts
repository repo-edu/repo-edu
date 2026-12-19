import { InvalidArgumentError } from "commander"
import { execa } from "execa"
import { join as shellJoin } from "shellwords"
import type { AssistantRuntime } from "./assistant.js"
import { isInterruptedSignal } from "./assistant-process.js"
import type { ExecutionContext } from "./context.js"
import { shortSha } from "./episode-log.js"
import type { ModelReleases } from "./feedback.js"
import { type AppliedFileAuditFinding, runFileAudit } from "./file-audit.js"
import {
  type FileAuditDueDependencies,
  fileAuditEmptyText,
  fileAuditExhaustedText,
  rankFileAuditFiles,
  selectDueFileAuditFiles,
} from "./file-audit-due.js"
import {
  type FileAuditRecord,
  markStoredSeedFixed,
  readFileAuditRecords,
  type StoredFileAuditSeed,
  writeFileAuditRecord,
} from "./file-audit-records.js"
import { prepareParallelRound, runMultiFileRound } from "./file-audit-round.js"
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
import { seedTryRerunCommand } from "./seed-try-output.js"
import {
  type Assistant,
  type AuditorSeat,
  listedSeat,
  noOverride,
} from "./selection.js"
import type { RoundSettings } from "./settings.js"
import { countSourceLines } from "./split-source.js"
import { type RoundContext, roundContext } from "./target.js"
import type { ViewerRunEmitter } from "./viewer-events.js"
import { DEFAULT_LANE_ID, type ViewerLaneStatus } from "./viewer-protocol.js"

const noticeRule = "─".repeat(72)

export type FileAuditCall =
  | {
      readonly mode: "run"
      readonly path: string
      readonly verbose?: boolean
      readonly plain?: boolean
    }
  | {
      readonly mode: "run-next"
      readonly count: number
      readonly area?: string
      readonly verbose?: boolean
      readonly plain?: boolean
    }

export type FileAuditFixedCall = {
  readonly mode: "fixed"
  readonly seed: string
  readonly commits: readonly string[]
}

/** One file's position in a `file-audit run next [n]` call. */
export type FileAuditPlace = {
  readonly file: number
  readonly of: number
}

export type TakenFileAudit = {
  readonly source: string
  readonly record: FileAuditRecord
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
  readonly due?: FileAuditDueDependencies
  readonly startRun?: (info: {
    readonly commandKind: string
    readonly target: string
    readonly title: string
  }) => Promise<ViewerRunEmitter | undefined> | ViewerRunEmitter | undefined
}

/** The command that reruns or continues one file audit. */
export function fileAuditRerunCommand(
  source: string,
  verbose?: boolean,
  plain?: boolean,
): string {
  return shellJoin([
    "pnpm",
    "audit-round",
    "file-audit",
    "run",
    source,
    ...(verbose ? ["-v"] : []),
    ...(plain ? ["--plain"] : []),
  ])
}

/** The `round-commits` command that audits one file audit's landed fix commit(s). */
export function directFixAuditCommand(commits: readonly string[]): string {
  if (commits.length === 0)
    throw new Error("A direct-fix audit command requires at least one commit")
  return shellJoin([
    "pnpm",
    "audit-round",
    "round-commits",
    ...commits.map(shortSha),
  ])
}

/**
 * Standalone notice printed when a file audit lands one or more fix commits in
 * Repo Edu. Returns null when no fix commit landed (sound or seed-only).
 */
export function directFixNotice(
  source: string,
  commits: readonly string[],
  appliedFindings: readonly AppliedFileAuditFinding[],
): string | null {
  if (commits.length === 0) return null
  const plural = commits.length > 1
  const commitList = commits.map(shortSha).join(", ")
  const command = directFixAuditCommand(commits)
  const findings = appliedFindings.map(
    (finding, index) => `${index + 1}. [${finding.tier}] ${finding.title}`,
  )
  return [
    noticeRule,
    `Direct fix landed: ${source}`,
    plural
      ? "Code changed in Repo Edu with no plan, and no audit has read these commits."
      : "Code changed in Repo Edu with no plan, and no audit has read this commit.",
    `${plural ? "Commits" : "Commit"}: ${commitList}`,
    "Applied findings:",
    ...findings,
    `${plural ? "Audit these commits" : "Audit this commit"}: ${command}`,
    noticeRule,
  ].join("\n")
}

/**
 * Notice printed when a finished file audit stored one or more seeds: each
 * seed's tier, name, rating and try command, then the command that shows scope
 * and files and the two other choices. It carries no rule of its own, so it
 * reads on from the result line or a direct-fix notice's closing rule. Returns
 * null when the record holds no seed.
 */
export function seedNotice(
  source: string,
  seeds: readonly StoredFileAuditSeed[],
): string | null {
  if (seeds.length === 0) return null
  const plural = seeds.length > 1
  const entries = seeds.flatMap((seed, index) => {
    const rating =
      seed.harm === undefined
        ? seed.rarity
        : `${seed.rarity}, ${seed.harm} harm`
    return [
      `${index + 1}. [${seed.tier}] ${seed.name} (${rating})`,
      `   Try: ${seedTryRerunCommand(seed.name)}`,
    ]
  })
  return [
    `${plural ? "Seeds" : "Seed"} stored: ${source}`,
    plural
      ? "These findings need a plan, so no code changed for them."
      : "This finding needs a plan, so no code changed for it.",
    ...entries,
    "Scope and files: pnpm audit-round file-audit print",
    `Or open a plan from ${plural ? "a seed" : "the seed"} in a chat in the plan checkout, or leave it stored.`,
  ].join("\n")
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

/** Add the file position to a file-audit round's title and strip label under `run next`. */
function withFileAuditRunPlace<R extends Run>(
  run: R,
  place: FileAuditPlace | null,
): R {
  if (place === null) return run
  return {
    ...run,
    title: withFileAuditPlace(run.title, place),
    label:
      run.label === undefined
        ? `file ${place.file}`
        : `file ${place.file} ${run.label}`,
  }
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

/** One closing line for a finished file audit. */
export function fileAuditResultLine(
  source: string,
  record: FileAuditRecord,
): string {
  if (record.result === "sound") return `File audit result: sound — ${source}.`
  return `File audit result: findings — ${source} (${findingsDetail(record)}).`
}

/**
 * End-of-call summary for `file-audit run next [n] [--area <area>]`: one
 * numbered entry per completed file (repeating under its file each landed
 * direct-fix commit with its `round-commits` command and the names of its
 * seeds), a count line of results and a run-time line with the average per
 * file taken.
 */
export function fileAuditRunSummary(
  taken: readonly TakenFileAudit[],
  stopped: StoppedFileAudit | null,
  runTime: number,
): string {
  const entries = taken.map((entry, index) => {
    const header =
      entry.record.result === "sound"
        ? `${index + 1}. sound — ${entry.source}`
        : `${index + 1}. findings — ${entry.source} (${findingsDetail(entry.record)})`
    const lines = [header]
    if (entry.record.commits.length > 0) {
      const plural = entry.record.commits.length > 1
      const commitList = entry.record.commits.map(shortSha).join(", ")
      lines.push(
        `   Direct fix ${plural ? "commits" : "commit"}: ${commitList} (no plan, not audited)`,
        `   Audit: ${directFixAuditCommand(entry.record.commits)}`,
      )
    }
    if (entry.record.seeds.length > 0) {
      const names = entry.record.seeds.map((seed) => seed.name).join(", ")
      lines.push(
        `   ${entry.record.seeds.length > 1 ? "Seeds" : "Seed"}: ${names}`,
      )
    }
    return lines.join("\n")
  })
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
  let viewer: ViewerRunEmitter | undefined

  const runOne = async (
    target: FileTarget,
    releases: Record<Assistant, ModelReleases>,
    place: FileAuditPlace | null,
  ) => {
    let active: RoundOutput | undefined
    const say = async (text: string) => {
      if (active === undefined) {
        options.terminal.write(text)
        viewer?.emitNotice(null, null, null, "info", text)
      } else {
        await active.message(text)
      }
    }
    const rerun = fileAuditRerunCommand(target.source, call.verbose, call.plain)
    const audit = await runFileAudit(
      {
        ...context,
        target,
        settings,
      },
      {
        readRecords: readFileAuditRecords,
        readRounds: readFileAuditRoundData,
        writeRecord: writeFileAuditRecord,
        readHead: async (cwd) =>
          (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout,
        countLines: countSourceLines,
        runRound: async (roundCall) => {
          const parallel = await prepareParallelRound(
            {
              ...session,
              ...roundCall.target,
              ...roundCall.fixer,
              auditors: roundCall.auditors,
              knownSeeds: roundCall.knownSeeds,
            },
            options.now,
            releases,
            settings,
            rerun,
          )
          if (parallel !== null) {
            const run = withFileAuditRunPlace(parallel.run, place)
            if (parallel.openingLine !== null) await say(parallel.openingLine)
            active = options.open(run)
            const round = await runMultiFileRound(
              parallel.runInput,
              options.dependenciesFor(active, session),
              releases,
              settings,
            )
            options.onResult(round)
            active.finish(round, runtime.signal)
            return { round }
          }
          const seat = listedSeat(roundCall.auditors[0])
          const setup = {
            ...session,
            ...roundCall.target,
            ...roundCall.fixer,
            auditor: seat.assistant,
            auditorSelectionSource: "settings" as const,
            override: seat.override,
            knownSeeds: roundCall.knownSeeds,
          }
          const baseRun = await roundRun(
            setup,
            options.now(),
            releases,
            settings,
            rerun,
          )
          const run = withFileAuditRunPlace(baseRun, place)
          const ranSeat: AuditorSeat =
            run.stored === undefined
              ? seat
              : {
                  assistant: run.setup.auditor,
                  override: run.setup.override ?? noOverride,
                }
          if (run.stored !== undefined) {
            await say(
              `Continuing round ${run.stored.round}, which ended ${run.stored.status}, on its kept audit report by ${auditorText(auditorSetting(ranSeat, releases, settings))}.`,
            )
          }
          const output = options.open(run)
          active = output
          const emitSingleLane = (status: ViewerLaneStatus) => {
            if (viewer === undefined) return
            const selection = output.auditSelection()
            viewer.emit({
              type: "lane-updated",
              laneId: DEFAULT_LANE_ID,
              roundId: output.roundId,
              kind: "default",
              index: 1,
              label: target.source,
              assistant: run.data?.auditor.assistant ?? run.setup.auditor,
              model: selection?.model ?? null,
              effort: selection?.effort ?? null,
              worktreePath: null,
              status,
            })
          }
          emitSingleLane("in-progress")
          const round = await runRound(
            {
              ...run.setup,
              documents: run.documents,
              transcript: run.paths.markdown,
              watch: null,
              ...(run.stored === undefined ? {} : { stored: run.stored }),
            },
            options.dependenciesFor(output, session),
            releases,
            settings,
          )
          options.onResult(round)
          output.finish(round, runtime.signal)
          emitSingleLane(
            round.status === "finished"
              ? "finished"
              : round.status === "awaiting-ruling"
                ? "awaiting-ruling"
                : isInterruptedSignal(runtime.signal)
                  ? "interrupted"
                  : "failed",
          )
          return { round }
        },
      },
    )
    if (audit.status === "finished") {
      await say(fileAuditResultLine(target.source, audit.record))
      const notice = directFixNotice(
        target.source,
        audit.record.commits,
        audit.appliedFindings,
      )
      if (notice !== null) await say(notice)
      const seeds = seedNotice(target.source, audit.record.seeds)
      if (seeds !== null) await say(seeds)
    }
    return audit
  }

  if (call.mode === "run") {
    const target = await resolveFileTarget(context.repoEduRoot, call.path)
    runtime.signal?.throwIfAborted()
    viewer = await options.startRun?.({
      commandKind: "file-audit-run",
      target: target.source,
      title: `File audit of ${target.source}`,
    })
    const releases = await options.prepare()
    runtime.signal?.throwIfAborted()
    const audit = await runOne(target, releases, null)
    return audit.status === "stopped" && audit.outcome === "failed" ? 1 : 0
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
        const text = fileAuditExhaustedText(call.area)
        options.terminal.write(text)
        viewer?.emitNotice(null, null, null, "info", text)
        break
      }
      await requireCommittedFile(context.repoEduRoot, next.path)
      if (releases === undefined) {
        viewer = await options.startRun?.({
          commandKind: "file-audit-run",
          target: call.area === undefined ? "next" : `next (${call.area})`,
          title:
            call.area === undefined
              ? "File audit (next)"
              : `File audit (next, ${call.area})`,
        })
        releases = await options.prepare()
        runtime.signal?.throwIfAborted()
      }
      const place: FileAuditPlace = {
        file: taken.length + 1,
        of: Math.min(call.count, taken.length + files.length),
      }
      const audit = await runOne(
        { roundKind: "implementation", source: next.path },
        releases,
        place,
      )
      if (audit.status === "stopped") {
        stopped = { source: next.path, outcome: audit.outcome }
        break
      }
      taken.push({
        source: next.path,
        record: audit.record,
      })
      takenPaths.add(next.path)
      if (audit.record.commits.length > 0) needsReindex = true
    }
  } finally {
    if (taken.length > 0) {
      const summary = fileAuditRunSummary(
        taken,
        stopped,
        options.clock.elapsed(options.clock.invocation),
      )
      options.terminal.write(summary)
      viewer?.emitNotice(null, null, null, "info", summary)
    }
  }
  return stopped?.outcome === "failed" ? 1 : 0
}

/**
 * Execute `file-audit fixed <seed> <commit>...`: store the named Repo Edu
 * commits as the stored seed's fix, for a seed fixed outside a seed try. A
 * commit that Repo Edu does not hold or a seed that names no single stored
 * seed is refused before the record changes. A rerun replaces the list.
 */
export async function fileAuditFixedStage(
  context: ExecutionContext,
  call: FileAuditFixedCall,
  options: { readonly terminal: OutputOptions["terminal"] },
): Promise<number> {
  const cwd = context.repoEduRoot
  const commits: { readonly sha: string; readonly subject: string }[] = []
  for (const reference of call.commits) {
    const resolved = await execa(
      "git",
      [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        `${reference}^{commit}`,
      ],
      { cwd, reject: false },
    )
    if (resolved.exitCode !== 0)
      throw new InvalidArgumentError(
        `${reference} names no commit in the repo-edu checkout.`,
      )
    const sha = resolved.stdout
    if (commits.some((commit) => commit.sha === sha)) continue
    const { stdout: subject } = await execa(
      "git",
      ["show", "-s", "--format=%s", sha],
      { cwd },
    )
    commits.push({ sha, subject })
  }
  const { source, replaced } = await markStoredSeedFixed(
    context.evidenceRoot,
    call.seed,
    commits.map((commit) => commit.sha),
  )
  options.terminal.write(
    [
      `Marked ${call.seed} (${source}) as fixed by:`,
      ...commits.map(
        (commit, index) =>
          `${index + 1}. ${shortSha(commit.sha)} ${commit.subject}`,
      ),
      ...(replaced.length === 0
        ? []
        : [`Replaced the earlier mark: ${replaced.map(shortSha).join(", ")}.`]),
    ].join("\n"),
  )
  return 0
}
