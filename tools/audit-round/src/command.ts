import { randomUUID } from "node:crypto"
import { readFile, stat, writeFile } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import { InvalidArgumentError } from "commander"
import { format } from "date-fns"
import { execa } from "execa"
import { join as shellJoin } from "shellwords"
import {
  type AssistantRuntime,
  assistantDependencies,
  runAssistantPhase,
} from "./assistant.js"
import { isInterruptedSignal } from "./assistant-process.js"
import { completeClean } from "./clean.js"
import { type CloseResult, runClose } from "./close.js"
import { planBlockedSplits } from "./close-split.js"
import {
  type Invocation,
  type LineRange,
  parseInvocation,
  type SeriesOptions,
} from "./command-grammar.js"
import {
  advanceCommitTarget,
  commitTargetRequest,
  planRepositoryPrefix,
} from "./commit-target.js"
import { type ExecutionContext, executionContext } from "./context.js"
import {
  type AuditTargets,
  defaultPlan,
  resolveTargets,
} from "./default-target.js"
import { auditorSetting } from "./entries.js"
import { readLog } from "./episode-log.js"
import { readWatchEvidence } from "./episode-watch-evidence.js"
import {
  archiveSeries,
  closedRoundFilesText,
  commitEvidence,
  evidenceFailureText,
  moveClosedRoundFiles,
  movedSeriesText,
  planRoundFiles,
  restoreSeries,
} from "./evidence.js"
import { errorMessage, type ModelReleases, observedOutput } from "./feedback.js"
import {
  fileAuditAreaIds,
  formatDueFileAuditFiles,
  listDueFileAuditFiles,
  readFileAuditSummary,
} from "./file-audit-due.js"
import { fileAuditFixedStage, fileAuditStage } from "./file-audit-output.js"
import { prepareParallelRound, runMultiFileRound } from "./file-audit-round.js"
import { requireCommittedFile } from "./file-target.js"
import { commitOnly } from "./git-commit.js"
import { runChainGlance, runGlance, writeWatchRecord } from "./glance.js"
import {
  type ImplementationResult,
  type ImplementerResume,
  type PreparedImplementation,
  prepareImplementation,
  readImplementationProgress,
  runImplementation,
} from "./implement.js"
import {
  implementationIdentity,
  implementationRun,
} from "./implement-output.js"
import type { ImplementationProgress } from "./implementation-progress.js"
import {
  auditorText,
  configuredAuditorsFor,
  openingAuditors,
  seriesOpeningLine,
} from "./judge.js"
import {
  activeRoundData,
  archiveRoundData,
  markImplemented,
  requireMoveAtHead,
  requirePlanAtHead,
} from "./lifecycle.js"
import {
  readReadyCoder,
  readyPlan,
  requireReadyMarker,
} from "./lifecycle-ready.js"
import { type SettleCommit, settlePlan } from "./lifecycle-settle.js"
import { type LifecycleStage, lifecycleStage } from "./lifecycle-stage.js"
import { modelsReport } from "./models.js"
import { type OpenDeferral, openDeferrals } from "./open-deferrals.js"
import { type OutputOptions, RoundOutput, type Run } from "./output.js"
import { elapsedText } from "./output-readings.js"
import { closeRun, closeStamps, roundRun } from "./output-runs.js"
import type { Pager } from "./pager.js"
import { roundFixer, targetAuditors } from "./phase-runs.js"
import { planInitStage, preparePlanInit } from "./plan-init.js"
import { readPlanSteps } from "./plan-steps.js"
import { replayReport } from "./replay.js"
import { recoveryCommand } from "./requests.js"
import { runRound } from "./round.js"
import type { DisprovedFinding, LandedCommit } from "./round-data.js"
import {
  planRoundDataFolder,
  readSeriesRoundData,
  readStoredRound,
  resolveStoredRoundFinding,
  roundDataFilename,
  selectLaterRulingTargets,
  writeDisprovedFinding,
} from "./round-data-files.js"
import type {
  DeferralChainOutcome,
  LandedRecord,
  RoundDependencies,
} from "./round-dependencies.js"
import {
  commitTargetLabel,
  markerPath,
  planTargetKind,
  roundSubject,
  targetLabel,
} from "./round-paths.js"
import type { RoundResult } from "./round-setup.js"
import { type RulingDialog, rulingDialogText } from "./ruling-dialog.js"
import {
  listenForRuling,
  sendRulingAnswer,
  waitingRun,
} from "./ruling-socket.js"
import {
  answerFormText,
  type RulingInput,
  type WaitingRuling,
  waitingRulingText,
} from "./ruling-wait.js"
import { RunClock } from "./run-clock.js"
import { claimRound } from "./run-files.js"
import {
  pendingSeedDecisions,
  type SeedTryStageDependencies,
  seedTryBuildStage,
  seedTryKeepStage,
} from "./seed-try-output.js"
import { passSeedTry } from "./seed-try-records.js"
import {
  type Assistant,
  type AuditorSeat,
  listedSeat,
  noOverride,
} from "./selection.js"
import { readSeriesEvidence } from "./series-evidence.js"
import { type Auditor, type RoundSettings, readSettings } from "./settings.js"
import {
  namesSavedDesign,
  type SplitCall,
  type SplitDependencies,
} from "./split.js"
import {
  formatSplitFiles,
  listSplitFiles,
  splitListTexts,
  withRetryNotice,
} from "./split-due.js"
import { splitCommand, splitStage } from "./split-output.js"
import { splitRunSummary, type TakenSplit } from "./split-result.js"
import { splitSource } from "./split-source.js"
import { prepareAssistants, resolveCacheRoot } from "./startup.js"
import {
  activePlan,
  archivedPlans,
  planPhase,
  planStem,
  planTargetRequest,
  type RoundContext,
  type RoundKind,
  refusePath,
  requiredActivePlan,
  resolvePlan,
  roundContext,
  type SeriesTarget,
  type TargetRequest,
} from "./target.js"
import { createAttachedTerminal, type Terminal } from "./terminal.js"
import { connectViewerClient, type ViewerClient } from "./viewer-client.js"
import { ViewerRunEmitter } from "./viewer-events.js"
import { viewerSocketPath } from "./viewer-host.js"
import {
  DEFAULT_LANE_ID,
  type ViewerNoticeLevel,
  type ViewerRequest,
  type ViewerSink,
  viewerRunUrl,
} from "./viewer-protocol.js"

/**
 * The commands that may write a round file. Each ends with an evidence commit;
 * the others write nothing there and leave a hand-run session's files for the
 * next of these.
 */
const roundFileWriters: ReadonlySet<Invocation["kind"]> = new Set([
  "run",
  "init",
  "round",
  "round-commits",
  "implement",
  "close",
  "mark",
  "settle",
  "disprove",
  "split",
  "file-audit",
])

function requestedTarget(
  invocation: Extract<Invocation, { kind: "round" | "round-commits" }>,
): TargetRequest | null {
  if (invocation.kind === "round-commits")
    return commitTargetRequest(invocation.commits)
  return invocation.stem === undefined
    ? null
    : planTargetRequest(invocation.stem, invocation.scopes)
}

/**
 * A resolved target list runs one automatic series per target. It joins no
 * `--auditor` option, which runs one round on one target.
 */
function requireSingleTarget(
  invocation: Extract<Invocation, { kind: "round" }>,
  targets: AuditTargets,
): void {
  if (targets.length === 1) return
  if (invocation.auditor !== undefined)
    throw new InvalidArgumentError(
      "A scope list runs one automatic series per scope. Use --auditor with one scope.",
    )
}

type DisproveFile = {
  readonly path: string
  readonly archived: boolean
}

async function disproveFile(
  context: ExecutionContext,
  invocation: Extract<Invocation, { kind: "disprove" }>,
): Promise<DisproveFile> {
  const folder = await planRoundDataFolder(context, invocation.stem)
  if (folder === null)
    throw new Error(
      `No active or archived plan named ${invocation.stem} in plan checkout ${context.planRoot}.`,
    )
  return {
    path: await disprovePath(folder.directory, invocation),
    archived: folder.archived,
  }
}

async function disprovePath(
  directory: string,
  { stem, target, finding }: Extract<Invocation, { kind: "disprove" }>,
): Promise<string> {
  if (!("round" in finding)) {
    const kind = planTargetKind(stem, target)
    if (kind === null)
      throw new InvalidArgumentError(
        `The target must be ${stem}-plan-audit or a ${stem}-impl-audit-<scope> target.`,
      )
    if ("coder" in finding && kind !== "implementation")
      throw new InvalidArgumentError(
        "An implementation finding needs an implementation target.",
      )
    return join(directory, roundDataFilename(stem, kind))
  }

  for (const kind of ["planning", "implementation"] as const) {
    const path = join(directory, roundDataFilename(stem, kind))
    const round = await readStoredRound(path, target, finding.round)
    if (round === null) continue
    const resolved = resolveStoredRoundFinding(round, finding.number)
    if (resolved === null)
      throw new Error(
        `No finding ${finding.number} exists in ${target} round ${finding.round}.`,
      )
    selectLaterRulingTargets(resolved, finding.number, finding.statement)
    return path
  }
  throw new Error(`No ${target} round ${finding.round} exists for ${stem}.`)
}

function watchEvidencePage(evidence: string, range: LineRange): string {
  const lines = evidence.split("\n")
  const page = lines.slice(range.first - 1, range.last)
  const returned =
    page.length === 0
      ? "none"
      : `${range.first}-${range.first + page.length - 1}`
  return [`Evidence lines ${returned} of ${lines.length}.`, ...page].join("\n")
}

/**
 * How one auditor series ended. `settle` and `ready` carry the runner's
 * lifecycle answer and `complete` says every requested round ran: a stop
 * answer or a finished `--auditor` round.
 * `limit` is the round maximum reached with another auditor due, and `stopped`
 * an ending that needs the user: a failure, an unanswered ruling, a red watch,
 * a phase change, a user stop request or a chained deferral round that ended
 * the series.
 */
type SeriesEnding = "settle" | "ready" | "complete" | "limit" | "stopped"

type SeriesRunResult = {
  readonly ending: SeriesEnding
  readonly stoppedByRequest: boolean
  readonly beforeFirstRound?: boolean
}

type DeferralState = {
  readonly deferrals: readonly OpenDeferral[]
}

async function deferralState(
  context: ExecutionContext,
  stem: string,
): Promise<DeferralState> {
  const [repoEdu, plan] = await Promise.all([
    readLog(context.repoEduRoot),
    readLog(context.planRoot),
  ])
  const logs = { "repo-edu": repoEdu, plan }
  return { deferrals: openDeferrals(stem, logs) }
}

function openDeferralText(stem: string, deferrals: readonly OpenDeferral[]) {
  if (deferrals.length === 0) return `No deferrals are open for ${stem}.`
  return [
    `Open deferrals for ${stem}:`,
    ...deferrals.map(
      (deferral) =>
        `- ${deferral.deferringRepository}@${deferral.sha}/${deferral.position} [${deferral.tier.toUpperCase()}] -> ${deferral.destination}: ${deferral.title}`,
    ),
  ].join("\n")
}

/**
 * The plan a close archives, resolved before any assistant starts. A close
 * without an abort reason archives shipped work, so it refuses a plan whose
 * stem scan holds no `ready` marker.
 */
async function closePlan(
  context: ExecutionContext,
  invocation: Extract<Invocation, { kind: "close" }>,
): Promise<string> {
  const plan =
    invocation.stem === undefined
      ? await defaultPlan(context)
      : await requiredActivePlan(context.activeRoot, invocation.stem, "close")
  if (invocation.aborted === undefined)
    await requireReadyMarker(context.planRoot, plan)
  return plan
}

/**
 * A close of an active plan runs the close session. A close of a plan already
 * under `archive/` whose round data or round files still sit in the round
 * folder has one thing left to do: a resumed close session moved the plan
 * without the runner there to move them, so the rerun finishes those moves
 * and starts no session. The rerun waits for that session's commit of the
 * move.
 */
async function preparedClose(
  context: ExecutionContext,
  invocation: Extract<Invocation, { kind: "close" }>,
) {
  if (invocation.stem !== undefined) {
    refusePath(invocation.stem)
    const stem = planStem(invocation.stem)
    if (
      (await activePlan(context.activeRoot, stem)) === null &&
      ((await activeRoundData(context, stem)).length > 0 ||
        (await planRoundFiles(context.roundRoot, stem)).length > 0)
    ) {
      const archived = await archivedPlans(context.planRoot, stem)
      if (archived.length > 0) {
        for (const plan of archived)
          await requireMoveAtHead(context.planRoot, plan)
        return { ...invocation, leftover: stem }
      }
    }
  }
  const plan = await closePlan(context, invocation)
  const { deferrals } = await deferralState(context, planStem(plan))
  const blocked =
    invocation.aborted === undefined ? await planBlockedSplits(context) : []
  return { ...invocation, plan, deferrals, planBlockedSplits: blocked }
}

type PreparedClose = Awaited<ReturnType<typeof preparedClose>>

/**
 * Requirements stay beside an active plan until close. Only a new topic
 * starts with them, even if a close moved the plan before moving its evidence.
 */
async function preparedRun(
  context: ExecutionContext,
  invocation: Extract<Invocation, { kind: "run" | "init" }>,
) {
  const { stem } = invocation
  if (invocation.kind === "run") {
    const plan = await activePlan(context.activeRoot, stem)
    if (plan !== null) {
      const stage = await lifecycleStage(context, plan)
      if (stage === "widening" || stage === "detailing")
        await requirePlanAtHead(context.planRoot, plan)
      return { ...invocation, stage }
    }
    if ((await archivedPlans(context.planRoot, stem)).length > 0)
      throw new Error(
        `The plan ${stem} is archived. If its close left files behind, run ${shellJoin(["pnpm", "audit-round", "close", stem])} to finish the move.`,
      )
  }
  return {
    ...invocation,
    stage: "init" as const,
    init: await preparePlanInit(context, stem),
  }
}

type PreparedRun = Awaited<ReturnType<typeof preparedRun>>

function planRunCommand(
  run: Extract<Invocation, { kind: "run" | "init" }>,
): string[] {
  return [
    "pnpm",
    "audit-round",
    run.kind,
    run.stem,
    ...(run.kind === "run" && run.fast ? ["--fast"] : []),
    ...(run.verbose ? ["-v"] : []),
    ...(run.plain ? ["--plain"] : []),
  ]
}

/** One landed commit with the subject and message its round's records are read from. */
async function readLandedRecord(
  cwd: string,
  sha: string,
  repository: LandedCommit["repository"],
): Promise<LandedRecord> {
  const [subject, message] = await Promise.all([
    execa("git", ["show", "-s", "--format=%s", sha], { cwd }),
    execa("git", ["show", "-s", "--format=%B", sha], { cwd }),
  ])
  return { repository, sha, subject: subject.stdout, message: message.stdout }
}

const runStageNames: Readonly<Record<PreparedRun["stage"], string>> = {
  init: "plan design and selection",
  widening: "widening series",
  detailing: "detailing series",
  implement: "implementation",
  ranges: "audit range series",
  close: "close",
}

/** Only implementation and its audit ranges start in Repo Edu. */
function stageRoundKind(stage: PreparedRun["stage"]): RoundKind {
  return stage === "implement" || stage === "ranges"
    ? "implementation"
    : "planning"
}

/** What a settle reports, from the settle command and from the run. */
function settleReport(result: SettleCommit): string {
  return [
    `Committed ${result.sha}: ${result.subject}`,
    `Marker: ${result.marker}`,
    ...(result.uncommitted.length === 0
      ? []
      : [
          `Links rewritten but left uncommitted beside other changes: ${result.uncommitted.join(", ")}`,
        ]),
  ].join("\n")
}

export async function runCommand(
  argv: readonly string[],
  runtime: AssistantRuntime,
  options: Omit<
    OutputOptions,
    "clock" | "viewer" | "laneId" | "roundId" | "signal"
  > & {
    /** The invocation's time source; its clock and every dated record read it. */
    readonly now?: () => number
    readonly emergency: (text: string) => void
    readonly cacheRoot?: string
    readonly repoEduRoot?: string
    readonly settings?: RoundSettings
    /** Answers a waiting ruling in place of the socket, in tests. */
    readonly awaitAnswer?: (
      ruling: WaitingRuling,
    ) => Promise<RulingInput | null>
    /** Shows each ruling wait in a window that needs a click; none where the platform has none. */
    readonly dialog?: RulingDialog
    /** Supplies a random default's opener index below the count in deterministic tests. */
    readonly coin?: (count: number) => number
    /** Shows the model read-out in the full-screen view before it is printed. */
    readonly pager?: Pager
    /** Supplies move attempts and checks in place of child processes, in tests. */
    readonly split?: Partial<Pick<SplitDependencies, "attempt" | "check">>
    /** Supplies worktree copy installation in place of `pnpm install`, in tests. */
    readonly seedTry?: Partial<Pick<SeedTryStageDependencies, "installCopy">>
    /** Optional viewer event sink beside the terminal. */
    readonly viewer?: ViewerSink
    /** Supplies deterministic run IDs in tests; defaults to `randomUUID`. */
    readonly runId?: () => string
    /** Supplies implementation progress reads in place of Git logs, in tests. */
    readonly readImplementationProgress?: typeof readImplementationProgress
  },
): Promise<number> {
  const loadImplementationProgress =
    options.readImplementationProgress ?? readImplementationProgress
  const now = options.now ?? Date.now
  // One clock per invocation, so the run reading spans every output it opens.
  const clock = new RunClock(now)
  const invocation = parseInvocation(argv, clock.invocation.instant, options)
  if (typeof invocation === "number") return invocation
  let output: RoundOutput | undefined
  let nestedOutput: RoundOutput | undefined
  let result: RoundResult | CloseResult | undefined
  let code = 1
  /** Set once the context resolves, so the command's evidence commit knows its checkout. */
  let evidenceRoot: string | undefined
  let viewer: ViewerRunEmitter | undefined
  let viewerClient: ViewerClient | undefined
  let defaultLaneLabel: string | null = null
  let viewerOutcome:
    | "finished"
    | "red-watch"
    | "failed"
    | "interrupted"
    | null = null
  let stopAfterRound = false
  let runClosing = false
  const plainMode = "plain" in invocation && invocation.plain === true
  let activeTerminal: Terminal = options.terminal
  const terminal: Terminal = {
    write: (text, mode) => activeTerminal.write(text, mode),
    status: (text) => activeTerminal.status(text),
    clear: () => activeTerminal.clear(),
  }
  const writeRunNotice = async (
    text: string,
    level: ViewerNoticeLevel = "info",
  ) => {
    const active = nestedOutput ?? output
    if (active === undefined) {
      terminal.write(text)
      viewer?.emitNotice(DEFAULT_LANE_ID, null, null, level, text)
    } else {
      await active.message(text, level)
    }
  }
  const handleViewerRequest = (request: ViewerRequest): void => {
    if (runClosing || stopAfterRound || request.type !== "stop-after-round")
      return
    stopAfterRound = true
    viewer?.emit({ type: "stop-requested" })
    void writeRunNotice(
      "Stop requested: this run will end after the current round.",
    ).catch(() => {})
  }
  const commandText = shellJoin(["audit-round", ...argv])
  /** A finished or interrupted outcome exits clean; only a failure exits 1. */
  const exitCode = (outcome: { readonly status: string }): number =>
    outcome.status === "failed" ? 1 : 0
  const startViewerRun = async (info: {
    readonly commandKind: string
    readonly target: string
    readonly title: string
    readonly defaultLane?: string
    readonly continues?: readonly string[]
    readonly onRequest?: (request: ViewerRequest) => void
  }): Promise<ViewerRunEmitter | undefined> => {
    if (plainMode) return undefined
    if (viewer !== undefined) return viewer
    let sink = options.viewer
    let attachedToSocket = false
    if (sink === undefined) {
      const socketPath = viewerSocketPath(
        resolveCacheRoot(runtime, options.cacheRoot),
      )
      const client = await connectViewerClient(socketPath, {
        signal: runtime.signal,
        ...(info.onRequest === undefined ? {} : { onRequest: info.onRequest }),
      })
      if (client === null) return undefined
      viewerClient = client
      sink = client
      attachedToSocket = true
    }
    const runId = options.runId?.() ?? randomUUID()
    if (attachedToSocket) {
      activeTerminal = createAttachedTerminal(options.terminal)
      activeTerminal.write(`Viewer: ${viewerRunUrl(runId)}`)
    }
    // Target selection can take seconds before the viewer attaches.
    sink.emit({
      type: "run-started",
      runId,
      timestamp: Math.max(0, Math.round(clock.invocation.instant)),
      command: commandText,
      commandKind: info.commandKind,
      target: info.target,
      title: info.title,
      continues: info.continues ?? [],
    })
    viewer = new ViewerRunEmitter(runId, now, sink)
    if (info.defaultLane !== undefined) {
      defaultLaneLabel = info.defaultLane
      viewer.emit({
        type: "lane-updated",
        laneId: DEFAULT_LANE_ID,
        roundId: null,
        kind: "default",
        index: 1,
        label: info.defaultLane,
        assistant: null,
        model: null,
        effort: null,
        worktreePath: null,
        status: "in-progress",
      })
    }
    if (!attachedToSocket && info.onRequest !== undefined) {
      sink.onRequest?.(info.onRequest)
    }
    return viewer
  }
  try {
    const context = await executionContext(options.repoEduRoot)
    evidenceRoot = context.evidenceRoot
    if (invocation.kind === "episode") {
      const { evidence } = await readWatchEvidence({
        ...context,
        target: invocation.target,
      })
      options.terminal.write(watchEvidencePage(evidence, invocation.lines))
      return 0
    }
    if (invocation.kind === "models") {
      const modelSettings = options.settings ?? (await readSettings())
      const readOut = await modelsReport(context, modelSettings, invocation)
      await options.pager?.(readOut)
      options.terminal.write(readOut, "markdown")
      return 0
    }
    if (invocation.kind === "replay") {
      options.terminal.write(await replayReport(context), "markdown")
      return 0
    }
    if (invocation.kind === "disprove") {
      const file = await disproveFile(context, invocation)
      const date = format(new Date(now()), "yyyy-MM-dd")
      let entry: DisprovedFinding
      let subject: string
      if ("round" in invocation.finding) {
        const statement = invocation.finding.statement
        entry = {
          date,
          reason: invocation.reason,
          target: invocation.target,
          round: invocation.finding.round,
          finding: invocation.finding.number,
          ...statement,
        }
        const side =
          "side" in statement && statement.side === "vet"
            ? "vet finding"
            : "finding"
        subject = `${invocation.stem}/disprove: ${invocation.target} round ${invocation.finding.round} ${side} ${invocation.finding.number}`
      } else {
        const author =
          "coder" in invocation.finding
            ? invocation.finding.coder
            : invocation.finding.auditor
        entry = {
          date,
          reason: invocation.reason,
          ...invocation.finding,
        }
        subject = `${invocation.stem}/disprove: ${invocation.target} by ${author.model} ${author.effort}`
      }
      writeDisprovedFinding(file.path, entry)
      if (file.archived) {
        const commit = await commitOnly({
          cwd: context.planRoot,
          subject,
          body: invocation.reason,
          paths: [relative(context.planRoot, file.path)],
        })
        options.terminal.write(`Committed ${commit.sha}: ${commit.subject}`)
      } else {
        options.terminal.write(
          `Recorded the later ruling in ${file.path}. Loop-close will commit it with the archive move.`,
        )
      }
      return 0
    }
    if (invocation.kind === "plan") {
      options.terminal.write(await defaultPlan(context))
      return 0
    }
    if (invocation.kind === "split-print") {
      const settings = options.settings ?? (await readSettings())
      const files = await listSplitFiles(
        context,
        invocation.selector,
        settings.split,
      )
      options.terminal.write(
        await withRetryNotice(
          context,
          invocation.selector,
          formatSplitFiles(
            files.slice(0, invocation.count),
            invocation.selector,
          ),
        ),
      )
      return 0
    }
    if (invocation.kind === "file-audit-print") {
      if (invocation.mode === "pending") {
        options.terminal.write(await pendingSeedDecisions(context.evidenceRoot))
        return 0
      }
      if (invocation.mode === "areas") {
        options.terminal.write(fileAuditAreaIds(context.repoEduRoot).join("\n"))
        return 0
      }
      if (invocation.mode !== "next") {
        options.terminal.write(
          await readFileAuditSummary(context, invocation),
          "markdown",
        )
        return 0
      }
      const settings =
        options.settings ?? (await readSettings(undefined, "read-only"))
      const files = await listDueFileAuditFiles(context, {
        area: invocation.area,
        excludedAreas: settings.fileAudit.excludedAreas,
      })
      options.terminal.write(
        formatDueFileAuditFiles(
          files.slice(0, invocation.count),
          invocation.area,
        ),
      )
      return 0
    }
    if (invocation.kind === "ruling") {
      const { ruling } = await waitingRun(
        resolveCacheRoot(runtime, options.cacheRoot),
        invocation.target,
      )
      options.terminal.write(
        `${waitingRulingText(ruling)}\n${answerFormText(ruling)}`,
      )
      return 0
    }
    if (invocation.kind === "answer") {
      const document = await readFile(
        resolve(runtime.cwd, invocation.file),
        "utf8",
      )
      const { socket, ruling } = await waitingRun(
        resolveCacheRoot(runtime, options.cacheRoot),
        invocation.target,
      )
      const sent = await sendRulingAnswer(socket, ruling.target, document)
      options.terminal.write(sent.text)
      return sent.accepted ? 0 : 1
    }
    if (invocation.kind === "mark") {
      let plan: string
      if (invocation.stem === undefined) plan = await defaultPlan(context)
      else {
        const stem = planStem(invocation.stem)
        const active = await activePlan(context.activeRoot, stem)
        if (active === null)
          throw new Error(
            `No active plan named ${stem} at ${context.activeRoot}. A marker records a phase change of an active plan.`,
          )
        plan = active
      }
      const marker = await markerPath(context, plan, invocation.marker)
      claimRound(marker)
      options.terminal.write(marker)
      return 0
    }
    if (invocation.kind === "settle" || invocation.kind === "ready") {
      const plan =
        invocation.stem === undefined
          ? await defaultPlan(context)
          : await requiredActivePlan(
              context.activeRoot,
              invocation.stem,
              invocation.kind,
            )
      if (invocation.kind === "settle") {
        options.terminal.write(settleReport(await settlePlan(context, plan)))
      } else {
        const lifecycleSettings = options.settings ?? (await readSettings())
        const result = await readyPlan(context, plan, lifecycleSettings.coders)
        options.terminal.write(`Committed ${result.sha}: ${result.subject}`)
      }
      return 0
    }
    const prepare = (cwd: string, settings: RoundSettings) =>
      prepareAssistants(
        { ...runtime, cwd },
        {
          message: async (text) => {
            terminal.write(text)
            viewer?.emitNotice(null, null, null, "info", text)
          },
          warning: async (text) => {
            terminal.write(`Warning: ${text}`)
            viewer?.emitNotice(null, null, null, "warning", text)
          },
        },
        settings,
        { cacheRoot: options.cacheRoot },
      )
    /**
     * Each round records its own file pair, so a chained run opens one output
     * per round and retires the previous one first. Updates and releases are
     * read once; later rounds reuse them rather than asking the assistant again.
     */
    const openOutput = (run: Run, verbose?: boolean): RoundOutput => {
      const previous = output
      output = undefined
      previous?.close()
      runtime.signal?.throwIfAborted()
      const active = new RoundOutput(run, {
        ...options,
        terminal,
        verbose,
        clock,
        viewer,
        signal: runtime.signal,
      })
      output = active
      return active
    }
    let evidenceCommitQueue = Promise.resolve()
    const serializeEvidenceCommit = (subject: string) => {
      const next = evidenceCommitQueue.then(() =>
        commitEvidence(context.evidenceRoot, subject),
      )
      evidenceCommitQueue = next.then(
        () => undefined,
        () => undefined,
      )
      return next
    }
    /**
     * Wait for the chat's answer to one ruling. The run listens before it
     * prints the notice and shows the dialog, so the chat finds it as soon as
     * the user acts on either. The dialog lives as long as the wait: ending
     * the wait closes it, so no stale dialog outlives its ruling.
     */
    const awaitRuling = async (
      active: RoundOutput,
      request: Pick<
        WaitingRuling,
        "ruling" | "reports" | "fixerSide" | "questions" | "panel"
      >,
    ): Promise<RulingInput | null> => {
      const ruling: WaitingRuling = {
        target: active.target,
        title: active.title,
        ...request,
      }
      const seam = options.awaitAnswer
      const answered: () => Promise<RulingInput | null> =
        seam === undefined
          ? await listenForRuling({
              cacheRoot: resolveCacheRoot(runtime, options.cacheRoot),
              ruling,
              signal: runtime.signal,
            }).then((wait) => () => wait.answer)
          : () => seam(ruling)
      // A later ruling of the same session replaces its file, so Git keeps
      // each version before the user is asked.
      const evidence = await serializeEvidenceCommit(
        `${commandText}: before the ruling wait of ${active.title}`,
      )
      if (evidence.status === "failed")
        await active.message(evidenceFailureText(evidence))
      let answer: RulingInput | null = null
      let rulingText: string | null = null
      if (ruling.ruling !== null && viewer !== undefined) {
        try {
          rulingText = await readFile(ruling.ruling, "utf8")
        } catch {
          rulingText = null
        }
      }
      active.beginRuling(ruling, rulingText)
      const dialog = new AbortController()
      const shown = options
        .dialog?.(rulingDialogText(ruling), dialog.signal)
        .then((failure) => {
          if (failure !== null) active.dialogFailed(failure)
        })
      try {
        answer = await answered()
        return answer
      } finally {
        dialog.abort()
        await shown
        active.endRuling(answer)
      }
    }
    // The commit stamps are the output's, because the output records which
    // phases ran and a child reads them only when it starts.
    const dependenciesFor = (
      active: RoundOutput,
      phaseContext: RoundContext,
      chainDeferrals: RoundDependencies["chainDeferrals"] = async () => "none",
    ): RoundDependencies => ({
      watchEvidence: readWatchEvidence,
      writeWatchDocument: async (file, document, grade) => {
        await writeFile(file, `${document}\n`, "utf8")
        active.watchDocument(document, file, grade)
      },
      writeWatchRecord,
      checkFile: async (file) => {
        if (!(await readFile(file, "utf8")).trim())
          throw new Error(`Phase output is empty: ${file}`)
      },
      completeClean: async (input) => {
        const stamps =
          "source" in input
            ? { auditor: null, phases: null, series: null }
            : active.commitStamps()
        if (stamps === undefined) throw new Error("Missing audit model record")
        const completion = await completeClean(input, stamps)
        active.cleanCompletion(completion.message)
        return completion
      },
      seriesEvidence: readSeriesEvidence,
      chainDeferrals,
      readHead: async (cwd) =>
        (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout,
      readSteps: async (plan) => readPlanSteps(await readFile(plan, "utf8")),
      requireCommittedFile,
      resolvePlan,
      fileExists: async (file) => {
        try {
          await stat(file)
          return true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
          throw error
        }
      },
      archiveRoundData: (stem, tag, record) =>
        archiveRoundData(context, stem, tag, record),
      moveRoundFiles: (stem) =>
        moveClosedRoundFiles(context.evidenceRoot, context.roundRoot, stem),
      readRecords: async (cwd, before, repository) => {
        const { stdout } = await execa(
          "git",
          ["rev-list", "--reverse", `${before}..HEAD`],
          { cwd },
        )
        const shas = stdout.length === 0 ? [] : stdout.split("\n")
        return Promise.all(
          shas.map((sha) => readLandedRecord(cwd, sha, repository)),
        )
      },
      readRecord: readLandedRecord,
      ...assistantDependencies(
        { ...runtime, cwd: phaseContext.cwd, commit: active.commitStamps },
        active.phase,
      ),
      writeSettledRound: (commits, account, multiFile, storedWatch) =>
        active.writeSettledRound(commits, account, multiFile, storedWatch),
      setCommitCredit: (key) => active.setCommitCredit(key),
      setAuditorLaneStatus: (auditorIndex, status) =>
        active.setAuditorLaneStatus(auditorIndex, status),
      setSlotOutcome: (key, outcome) => active.setSlotOutcome(key, outcome),
      requestRuling: (request) =>
        awaitRuling(active, {
          ruling: request.document,
          reports: request.reports,
          fixerSide: request.fixerSide,
          questions: request.questions,
          panel: request.panel,
        }),
      // The glance decides in the runner; its sentence opens the watch's section
      // of the log and terminal, whether or not a watch follows.
      glance: async (input) => {
        const decision = await runGlance(input)
        await active.section(
          `[glance] ${decision.due ? "due" : "not due"}: ${decision.text}`,
        )
        return decision
      },
      chainGlance: async (input) => {
        const decision = await runChainGlance(input)
        await active.section(
          `[glance] ${decision.due ? "due" : "not due"}: ${decision.text}`,
        )
        return decision
      },
    })
    if (invocation.kind === "file-audit") {
      if (invocation.mode === "pass") {
        await passSeedTry(context.evidenceRoot, invocation.seed)
        options.terminal.write(`Passed on ${invocation.seed}. No chain kept.`)
        return 0
      }
      if (invocation.mode === "keep") {
        code = await seedTryKeepStage(context, invocation, runtime, {
          terminal: options.terminal,
          emergency: options.emergency,
        })
        return code
      }
      if (invocation.mode === "fixed") {
        code = await fileAuditFixedStage(context, invocation, {
          terminal: options.terminal,
        })
        return code
      }
      const settings = options.settings ?? (await readSettings())
      if (invocation.mode === "build" || invocation.mode === "build-next") {
        code = await seedTryBuildStage(context, invocation, runtime, {
          terminal,
          settings,
          prepare: () => prepare(context.repoEduRoot, settings),
          awaitRuling,
          dependenciesFor,
          now,
          installCopy: options.seedTry?.installCopy,
          startRun: startViewerRun,
          onOutcome: (outcome) => {
            viewerOutcome =
              outcome === "awaiting-ruling" ? "interrupted" : outcome
          },
        })
        return code
      }
      code = await fileAuditStage(context, invocation, runtime, {
        terminal,
        clock,
        settings,
        prepare: () => prepare(context.repoEduRoot, settings),
        open: (run) => openOutput(run, invocation.verbose),
        dependenciesFor,
        onResult: (round) => {
          result = round
        },
        now,
        startRun: startViewerRun,
      })
      return code
    }
    if (invocation.kind === "split") {
      const settings = options.settings ?? (await readSettings())
      if (invocation.mode === "run-next") {
        const texts = splitListTexts[invocation.selector]
        const report = async (text: string) => {
          const line = await withRetryNotice(context, invocation.selector, text)
          terminal.write(line)
          viewer?.emitNotice(DEFAULT_LANE_ID, null, null, "info", line)
        }
        // A skipped file stays due and a file that fails again still waits
        // for a retry, so the call leaves out every file it has taken.
        const takenPaths = new Set<string>()
        const taken: TakenSplit[] = []
        let releases: Record<Assistant, ModelReleases> | undefined
        let sessionFailed = false
        while (taken.length < invocation.count) {
          runtime.signal?.throwIfAborted()
          const files = await listSplitFiles(
            context,
            invocation.selector,
            settings.split,
            takenPaths,
          )
          const [next] = files
          if (next === undefined) {
            await report(taken.length === 0 ? texts.empty : texts.exhausted)
            break
          }
          if (releases === undefined) {
            await startViewerRun({
              commandKind: "split",
              target: invocation.selector,
              title: `Split ${invocation.selector}`,
              defaultLane: invocation.selector,
            })
            releases = await prepare(context.repoEduRoot, settings)
            runtime.signal?.throwIfAborted()
          }
          const stage = await splitStage(
            context,
            { mode: "run", source: next.path },
            runtime,
            {
              ...options,
              terminal,
              clock,
              verbose: invocation.verbose,
              plain: invocation.plain,
              viewer,
              laneId: DEFAULT_LANE_ID,
              signal: runtime.signal,
            },
            settings,
            releases,
            now(),
            splitCommand("run", next.path, [], {
              verbose: invocation.verbose,
              plain: invocation.plain,
            }),
            // The list can hold fewer files than the count asks for, so the
            // total is the number of files the call can still reach.
            {
              file: taken.length + 1,
              of: Math.min(invocation.count, taken.length + files.length),
            },
            options.split,
          )
          // The split has printed its failure lines, so the call ends here.
          if (stage.status === "failed") {
            sessionFailed = true
            break
          }
          if (stage.status !== "result")
            throw new Error(`Unexpected split run outcome: ${stage.status}`)
          taken.push({ source: next.path, ...stage.result })
          takenPaths.add(next.path)
          if (stage.result.result === "checks-failed") {
            const stoppedLine = `Stopped after checks failed on ${next.path}.`
            terminal.write(stoppedLine)
            viewer?.emitNotice(DEFAULT_LANE_ID, null, null, "info", stoppedLine)
            break
          }
        }
        // A call whose first file failed has nothing to add to those lines.
        if (taken.length > 0) {
          const summary = splitRunSummary(
            taken,
            sessionFailed,
            clock.elapsed(clock.invocation),
          )
          terminal.write(summary)
          viewer?.emitNotice(DEFAULT_LANE_ID, null, null, "info", summary)
        }
        code = sessionFailed ? 1 : 0
        return code
      }
      let call: SplitCall
      // A call with a selector names no file, so its rerun names the file it took.
      let rerun = `pnpm ${commandText}`
      if (invocation.mode === "run") {
        call = {
          mode: "run",
          source: await splitSource(context.repoEduRoot, invocation.path),
        }
      } else {
        let source: string
        if (typeof invocation.source === "string") {
          const [next] = await listSplitFiles(
            context,
            invocation.source,
            settings.split,
          )
          if (next === undefined) {
            terminal.write(
              await withRetryNotice(
                context,
                invocation.source,
                splitListTexts[invocation.source].empty,
              ),
            )
            code = 0
            return code
          }
          source = next.path
          // A call that names a saved design starts no session, so it has
          // no rerun.
          if (!namesSavedDesign(invocation))
            rerun = splitCommand(
              invocation.mode,
              source,
              invocation.mode === "pick"
                ? [
                    ...invocation.numbers.map(String),
                    ...(invocation.model === undefined
                      ? []
                      : ["--model", invocation.model.text]),
                  ]
                : invocation.models === undefined
                  ? []
                  : [
                      "--models",
                      invocation.models.map((entry) => entry.text).join(","),
                    ],
              { verbose: invocation.verbose, plain: invocation.plain },
            )
        } else {
          source = await splitSource(
            context.repoEduRoot,
            invocation.source.path,
          )
        }
        call = namesSavedDesign(invocation)
          ? { mode: invocation.mode, source, number: invocation.number }
          : invocation.mode === "pick"
            ? {
                mode: "pick",
                source,
                numbers: invocation.numbers,
                picker: invocation.model,
              }
            : { mode: "design", source, designers: invocation.models }
      }
      await startViewerRun({
        commandKind: "split",
        target: call.source,
        title: `Split of ${call.source}`,
        defaultLane: call.source,
      })
      const releases = namesSavedDesign(call)
        ? {
            claude: new Map<string, string>(),
            codex: new Map<string, string>(),
            gemini: new Map<string, string>(),
          }
        : await prepare(context.repoEduRoot, settings)
      runtime.signal?.throwIfAborted()
      const stage = await splitStage(
        context,
        call,
        runtime,
        {
          ...options,
          terminal,
          clock,
          verbose: invocation.verbose,
          plain: invocation.plain,
          viewer,
          laneId: DEFAULT_LANE_ID,
          signal: runtime.signal,
        },
        settings,
        releases,
        now(),
        rerun,
        null,
        options.split,
      )
      code = stage.code
      return code
    }
    const prepared =
      invocation.kind === "implement"
        ? {
            ...invocation,
            ...(await prepareImplementation(
              context,
              invocation.stem,
              invocation.scope,
            )),
          }
        : invocation.kind === "close"
          ? await preparedClose(context, invocation)
          : invocation.kind === "run" || invocation.kind === "init"
            ? await preparedRun(context, invocation)
            : {
                ...invocation,
                targets: await resolveTargets(
                  context,
                  requestedTarget(invocation),
                ),
              }
    if (prepared.kind === "round")
      requireSingleTarget(prepared, prepared.targets)
    // The close moves the plan and commits in the plan checkout first.
    const session = roundContext(
      context,
      prepared.kind === "implement"
        ? "implementation"
        : prepared.kind === "close"
          ? "planning"
          : prepared.kind === "run" || prepared.kind === "init"
            ? stageRoundKind(prepared.stage)
            : prepared.targets[0].roundKind,
    )
    const settings = options.settings ?? (await readSettings())
    runtime.signal?.throwIfAborted()
    const runTarget =
      prepared.kind === "implement" ||
      prepared.kind === "run" ||
      prepared.kind === "init"
        ? prepared.stem
        : prepared.kind === "close"
          ? "leftover" in prepared
            ? prepared.leftover
            : planStem(prepared.plan)
          : "plan" in prepared.targets[0]
            ? planStem(prepared.targets[0].plan)
            : targetLabel(prepared.targets[0])
    const runTitle =
      prepared.kind === "implement"
        ? `Implementation of ${runTarget}`
        : prepared.kind === "close"
          ? `Close of ${runTarget}`
          : prepared.kind === "run"
            ? `Run of ${runTarget}`
            : prepared.kind === "init"
              ? `Plan init of ${runTarget}`
              : prepared.kind === "round-commits"
                ? `Commit audit of ${runTarget}`
                : `Audit round of ${runTarget}`
    const acceptsStopAfter =
      prepared.kind === "run" ||
      prepared.kind === "round" ||
      prepared.kind === "round-commits"
    await startViewerRun({
      commandKind: prepared.kind,
      target: runTarget,
      title: runTitle,
      defaultLane: runTarget,
      continues:
        prepared.kind === "close" || prepared.kind === "init"
          ? []
          : [runTarget],
      ...(acceptsStopAfter ? { onRequest: handleViewerRequest } : {}),
    })
    const releases = await prepare(session.cwd, settings)
    runtime.signal?.throwIfAborted()
    const { verbose } = prepared
    const open = (run: Run): RoundOutput => openOutput(run, verbose)

    const initStage = async (
      entry: Extract<PreparedRun, { stage: "init" }>,
    ) => {
      const outcome = await planInitStage(
        context,
        entry.init,
        runtime,
        {
          ...options,
          terminal,
          clock,
          verbose,
          viewer,
          laneId: DEFAULT_LANE_ID,
          signal: runtime.signal,
        },
        settings,
        releases,
        now(),
        shellJoin(planRunCommand(entry)),
      )
      code = outcome.code
      return outcome.status
    }
    if (prepared.kind === "init") {
      await initStage(prepared)
      return code
    }

    /**
     * One implementation stage: an implementer per pending step, then the markers
     * due. The entry is the typed runner command that owns the stage, so a
     * failed implementer's recovery re-enters it with the same authority.
     */
    const implementStage = async (
      implementation: PreparedImplementation,
      entry: {
        readonly command: readonly string[]
        readonly resume: ImplementerResume | null
      },
      initialProgress?: ImplementationProgress,
    ): Promise<ImplementationResult["status"]> => {
      const implementationSession = roundContext(context, "implementation")
      const identity = implementationIdentity(
        implementation.coder,
        releases,
        settings,
      )
      const outcome = await runImplementation(
        {
          ...context,
          plan: implementation.plan,
          stem: implementation.stem,
          steps: implementation.steps,
          selectedSteps: implementation.selectedSteps,
          coder: implementation.coder,
          phaseRun: identity.phaseRun,
          release: identity.release,
          effort: identity.effort,
          resume: entry.resume,
          ...(initialProgress === undefined ? {} : { initialProgress }),
        },
        {
          readProgress: () =>
            loadImplementationProgress(
              context,
              implementation.stem,
              implementation.steps,
            ),
          openStep: async (step, _shares, resumedSession) => {
            const run = implementationRun(
              implementation.plan,
              context.roundRoot,
              step.number,
              now(),
              releases,
              settings,
              identity,
              resumedSession,
            )
            open(run)
            return { rulingFile: run.ruling }
          },
          runImplementer: async (input) => {
            const active = output
            if (active === undefined)
              throw new Error("Implementer has no active output")
            const expected = {
              model: input.arguments[3],
              effort: input.arguments[4],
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
                  `Implementer reported ${feedback.selection.model} ${feedback.selection.effort ?? "effort unavailable"}; the runner launched ${input.assistant} on ${expected.model} ${expected.effort}.`,
                )
            })
            const implementer = await runAssistantPhase(input, phaseOutput, {
              ...runtime,
              cwd: implementationSession.cwd,
              env: {
                ...runtime.env,
                COMMIT_AUDITOR: "",
                COMMIT_PHASES: "",
                COMMIT_SERIES: "",
              },
            })
            if (implementer.status !== "failed" && !reported)
              return {
                status: "failed" as const,
                sessionId: implementer.sessionId,
                reason:
                  "Implementer finished without reporting its model and effort.",
              }
            return implementer
          },
          checkFile: async (file) => {
            if (!(await readFile(file, "utf8")).trim())
              throw new Error(`Phase output is empty: ${file}`)
          },
          requestRuling: async (request) => {
            const active = output
            if (active === undefined)
              throw new Error("Implementation ruling has no active output")
            const answer = await awaitRuling(active, {
              ruling: request.document,
              reports: [],
              fixerSide: null,
              questions: [],
              panel: [],
            })
            return answer?.reply ?? null
          },
          markImplemented: (repository) =>
            markImplemented(
              context,
              implementation.stem,
              repository,
              identity.tag,
              identity.record,
            ),
          message: writeRunNotice,
        },
      )
      if (outcome.status === "finished") {
        const text =
          outcome.markers.length === 0
            ? "Implementation finished; no completion marker was due."
            : "Implementation finished."
        if (output !== undefined) await output.message(text)
        else if (outcome.markers.length === 0) await writeRunNotice(text)
        code = 0
        viewerOutcome = "finished"
      } else {
        const line =
          outcome.status === "failed"
            ? `Step ${outcome.step} failed: ${outcome.reason}`
            : `Step ${outcome.step} stopped without a ruling reply.`
        await writeRunNotice(line)
        // A failed implementer returns through its runner entry; an unanswered
        // ruling is answered in the implementer's own session.
        if (outcome.session !== null) {
          const resume = `Resume: ${
            outcome.status === "failed"
              ? shellJoin([
                  ...entry.command,
                  "--resume",
                  `${outcome.step}:${outcome.session.sessionId}`,
                ])
              : recoveryCommand(outcome.session)
          }`
          await writeRunNotice(resume)
        }
        code = outcome.status === "failed" ? 1 : 0
        viewerOutcome =
          outcome.status === "awaiting-ruling" ? "interrupted" : outcome.status
      }
      return outcome.status
    }
    /** One loop-close session on its plan and the open deferrals resolved before it. */
    const closeStage = async (
      close: PreparedClose,
      stopBeforeOpen?: () => Promise<void>,
    ): Promise<CloseResult["status"] | "stopped"> => {
      if (stopBeforeOpen !== undefined && stopAfterRound) {
        await stopBeforeOpen()
        return "stopped"
      }
      if ("leftover" in close) {
        const { tag, record } = closeStamps(releases, settings)
        const commit = await archiveRoundData(
          context,
          close.leftover,
          tag,
          record,
        )
        const moved = await moveClosedRoundFiles(
          context.evidenceRoot,
          context.roundRoot,
          close.leftover,
        )
        const text = [
          commit === null
            ? `No round data of ${close.leftover} is left in ${context.roundRoot}.`
            : `Committed ${commit.sha}: ${commit.subject}`,
          closedRoundFilesText(close.leftover, moved),
        ].join("\n")
        terminal.write(text)
        viewer?.emitNotice(DEFAULT_LANE_ID, null, null, "info", text)
        code = 0
        return "finished"
      }
      const closeSession = roundContext(context, "planning")
      const run = await closeRun(close.plan, context, now(), releases, settings)
      if (stopBeforeOpen !== undefined && stopAfterRound) {
        await stopBeforeOpen()
        return "stopped"
      }
      const active = open(run)
      const closed = await runClose(
        {
          ...closeSession,
          plan: close.plan,
          tag: run.tag,
          record: run.record,
          reason: close.aborted ?? null,
          deferrals: close.deferrals,
          planBlockedSplits: close.planBlockedSplits,
        },
        dependenciesFor(active, closeSession),
        settings,
      )
      result = closed
      if (closed.status === "finished") {
        if (closed.archived !== null)
          await active.message(
            `Committed ${closed.archived.sha}: ${closed.archived.subject}`,
          )
        await active.message(
          closedRoundFilesText(planStem(close.plan), closed.moved),
        )
      }
      active.finish(closed, runtime.signal)
      code = exitCode(closed)
      return closed.status
    }
    /**
     * The command a stopped round prints to continue it: the command the user
     * typed. A commit target is spelled by its original commits, each by its
     * six-character ID, because a `HEAD` form typed again names other commits
     * once `HEAD` has moved and the stopped round would not be found. An
     * omitted plan is named explicitly because another plan may have gained
     * the newest stem commit since the series started.
     */
    const rerunCommand = (
      target: SeriesTarget,
      remainingScopes?: readonly string[],
    ): string => {
      if (invocation.kind === "run")
        return shellJoin(planRunCommand(invocation))
      if (invocation.kind !== "round" && invocation.kind !== "round-commits")
        throw new Error(`The ${invocation.kind} command opens no round`)
      const words =
        "groups" in target
          ? target.originalGroups.flatMap((group) =>
              group.commits.map(
                (commit, index) =>
                  `${group.repository === "plan" && index === 0 ? planRepositoryPrefix : ""}${commit.slice(0, 6)}`,
              ),
            )
          : invocation.kind === "round" && invocation.stem !== undefined
            ? [invocation.stem, ...(remainingScopes ?? invocation.scopes)]
            : [planStem(target.plan)]
      return shellJoin([
        "pnpm",
        "audit-round",
        invocation.kind,
        ...words,
        ...(invocation.fast ? ["--fast"] : []),
        ...(invocation.auditor === undefined
          ? []
          : ["--auditor", invocation.auditor.text]),
        ...(invocation.watch ? [] : ["--no-watch"]),
        ...(invocation.verbose === true ? ["-v"] : []),
        ...(invocation.plain === true ? ["--plain"] : []),
      ])
    }
    const typedRemainingScopes = (
      remainingTargets: readonly SeriesTarget[],
    ): readonly string[] | undefined => {
      if (
        invocation.kind !== "round" ||
        invocation.stem === undefined ||
        invocation.scopes.length === 0
      )
        return undefined
      const scopes = remainingTargets.flatMap((entry) =>
        "scope" in entry ? [entry.scope] : [],
      )
      return scopes.length > 0 ? scopes : undefined
    }
    const printRequestedStopRerun = async (
      target: SeriesTarget,
      remainingTargets: readonly SeriesTarget[],
    ): Promise<void> => {
      if (invocation.kind !== "round" && invocation.kind !== "round-commits")
        return
      await writeRunNotice(
        `Rerun: ${rerunCommand(target, typedRemainingScopes(remainingTargets))}`,
      )
    }
    /**
     * The audit series a resolved target list asks for, one per target in
     * order. The ending is the last series' own, or `stopped` when a series
     * needed the user and the rest of the list did not run.
     */
    const seriesStage = async (
      targets: AuditTargets,
      series: SeriesOptions,
      stopBeforeFirstRound?: () => Promise<void>,
    ): Promise<SeriesEnding> => {
      const seriesSession = roundContext(context, targets[0].roundKind)
      const explicitAuditor = series.auditor
      const automatic = explicitAuditor === undefined
      const coin =
        options.coin ?? ((count: number) => Math.floor(Math.random() * count))
      const cacheRoot = resolveCacheRoot(runtime, options.cacheRoot)
      const classAuditors = targetAuditors(targets[0], settings, series.fast)
      // `defaultAuditor` selects the planning auditor for a chained deferral round.
      const settingsOpener = (auditors: readonly Auditor[]): AuditorSeat =>
        listedSeat(
          auditors[
            auditors.length > 1 && settings.defaultAuditor === "random"
              ? coin(auditors.length)
              : 0
          ],
        )
      // The series routes among the listed auditors only.
      const pool: readonly AuditorSeat[] = classAuditors.map(listedSeat)
      // The rules read each round's auditor as the release its assistant resolved,
      // so the auditor list keeps every listed auditor under that same name.
      const poolAuditors = pool.map((seat) =>
        auditorSetting(seat, releases, settings),
      )
      // Only an implementation plan target reads its ready assignment; the
      // planning fixer and the first coder need none.
      const fixerFor = async (target: SeriesTarget) =>
        roundFixer(
          target,
          target.roundKind === "implementation" && "plan" in target
            ? await readReadyCoder(context.planRoot, planStem(target.plan))
            : null,
          settings,
        )
      const deferralsInto = async (
        plan: string,
        destination: "repo-edu" | "plan",
      ) => {
        const state = await deferralState(context, planStem(plan))
        return {
          ...state,
          deferrals: state.deferrals.filter(
            (deferral) => deferral.deferringRepository !== destination,
          ),
        }
      }
      const finishSeriesRound = (active: RoundOutput, round: RoundResult) => {
        active.finish(round, runtime.signal)
        // A fix can also change the plan's phase. The run must keep the red
        // grade whichever stop notice the series prints.
        if (round.status === "finished" && round.watch === "red")
          viewerOutcome = "red-watch"
      }
      const runDeferralRound = async (
        parent: Extract<SeriesTarget, { scope: string }>,
        nested: boolean,
        canStopBeforeOpen: boolean,
      ): Promise<DeferralChainOutcome> => {
        const { deferrals } = await deferralsInto(parent.plan, "plan")
        if (deferrals.length === 0) return "none"
        if ((nested || canStopBeforeOpen) && stopAfterRound)
          return "stop-requested"
        const currentPlan = await resolvePlan(context, planStem(parent.plan))
        const target = { roundKind: "planning" as const, plan: currentPlan }
        const seat = settingsOpener(
          targetAuditors(target, settings, series.fast),
        )
        const planningSession = roundContext(context, "planning")
        const setup = {
          ...planningSession,
          ...target,
          ...(await fixerFor(target)),
          ...(series.fast ? { fast: true } : {}),
          auditor: seat.assistant,
          auditorSelectionSource: "settings" as const,
          override: seat.override,
          deferrals,
        }
        const chainedRun = {
          ...(await roundRun(
            {
              ...setup,
              implementationSeriesScope: parent.scope,
              ...(nested ? {} : { openedSeriesScope: parent.scope }),
            },
            now(),
            releases,
            settings,
            rerunCommand(setup),
          )),
          stopAfter: true,
        }
        if ((nested || canStopBeforeOpen) && stopAfterRound)
          return "stop-requested"
        const active = nested
          ? new RoundOutput(chainedRun, {
              ...options,
              terminal,
              verbose,
              clock,
              viewer,
              laneId: DEFAULT_LANE_ID,
              signal: runtime.signal,
            })
          : open(chainedRun)
        if (nested) nestedOutput = active
        try {
          const chained = await runRound(
            {
              ...chainedRun.setup,
              documents: chainedRun.documents,
              transcript: chainedRun.paths.markdown,
              watch:
                series.watch && chainedRun.watch !== null
                  ? { file: chainedRun.watch, cacheRoot }
                  : null,
              ...(chainedRun.stored === undefined
                ? {}
                : { stored: chainedRun.stored }),
            },
            dependenciesFor(active, planningSession),
            releases,
            settings,
          )
          if (!nested) result = chained
          finishSeriesRound(active, chained)
          if (chained.status === "failed") return "failed"
          if (chained.status === "awaiting-ruling") return "awaiting-ruling"
          const landedPlan = await resolvePlan(context, planStem(currentPlan))
          if (planPhase(landedPlan) !== planPhase(currentPlan))
            return "phase-change"
          if (chained.watch === "red") return "red-watch"
          return "finished"
        } finally {
          if (nested) {
            nestedOutput = undefined
            active.close()
          }
        }
      }
      /**
       * One auditor series on one target. Each scope of a list opens as its
       * own series, so the opener is chosen again and the round count starts
       * over. A settle or ready answer names that lifecycle call; stop, the
       * maximum or a finished `--auditor` round ends the series; an ending
       * that needs the user stops the whole list.
       */
      const runSeries = async (
        initial: SeriesTarget,
        hasPriorWork: boolean,
      ): Promise<SeriesRunResult> => {
        const stoppedBeforeFirstRound: SeriesRunResult = {
          ending: "stopped",
          stoppedByRequest: true,
          beforeFirstRound: true,
        }
        if (hasPriorWork && stopAfterRound) return stoppedBeforeFirstRound
        let target = initial
        let completed = 0
        let openedWithChainedRound = false
        // The reason behind the rule answer that chose the next auditors, printed
        // with the next round's opening line so the log carries it.
        let decisionReason: string | null = null
        let dueAuditors: readonly Auditor[] = []
        let currentAuditors: readonly [Auditor, ...Auditor[]] | null = null
        if (automatic) {
          const opening = openingAuditors(
            await readSeriesEvidence({ ...seriesSession, target: initial }),
            targetLabel(initial),
            poolAuditors,
          )
          decisionReason = opening.reason
          dueAuditors = opening.answer
          currentAuditors = configuredAuditorsFor(
            opening.answer,
            poolAuditors,
            classAuditors,
          )
          if (hasPriorWork && stopAfterRound) return stoppedBeforeFirstRound
        }
        const seriesName = (value: SeriesTarget): string =>
          "plan" in value
            ? `${roundSubject(value, planStem(value.plan))}: automatic auditor series`
            : "Commit audit: automatic auditor series"
        if ("groups" in target) {
          let retainedCommits: readonly LandedCommit[] = []
          try {
            retainedCommits = (
              await readSeriesRoundData(context, commitTargetLabel(target))
            ).flatMap((round) => round.landedCommits)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
          }
          if (retainedCommits.length > 0)
            target = await advanceCommitTarget(target, retainedCommits, context)
        }
        const printDeferrals = async () => {
          if (!("plan" in target)) return
          const state = await deferralState(context, planStem(target.plan))
          await writeRunNotice(
            openDeferralText(planStem(target.plan), state.deferrals),
          )
        }
        const stopBeforeNextRound = async (): Promise<SeriesRunResult> => {
          if (completed > 0 && "scope" in target)
            output?.recordRequestedStop("in-range")
          viewerOutcome = "interrupted"
          code = 0
          const due = dueAuditors.map(auditorText).join(", ")
          const after =
            completed === 0
              ? "after the opening chained deferral round"
              : `after ${completed} round${completed === 1 ? "" : "s"}`
          await writeRunNotice(
            `${seriesName(target)} stopped ${after} at your request.${due.length === 0 ? "" : ` Next due: ${due}.`}${decisionReason === null ? "" : ` ${decisionReason}`}`,
          )
          await printDeferrals()
          return { ending: "stopped", stoppedByRequest: true }
        }
        const stopForChain = async (
          outcome: Exclude<DeferralChainOutcome, "none" | "finished">,
        ): Promise<SeriesRunResult> => {
          code = outcome === "failed" ? 1 : 0
          if (outcome === "awaiting-ruling" || outcome === "stop-requested")
            viewerOutcome = "interrupted"
          const series =
            "plan" in initial
              ? roundSubject(initial, planStem(initial.plan))
              : "Commit audit"
          await writeRunNotice(
            outcome === "stop-requested"
              ? `${series}: automatic auditor series stopped at your request before starting the chained deferral round.`
              : `${series}: automatic auditor series stopped because the chained deferral round ended with ${outcome.replace("-", " ")}.`,
            outcome === "red-watch" ? "warning" : "info",
          )
          await printDeferrals()
          return {
            ending: "stopped",
            stoppedByRequest: outcome === "stop-requested",
          }
        }
        if (automatic && "scope" in target) {
          const outcome = await runDeferralRound(target, false, hasPriorWork)
          if (outcome === "stop-requested") return stoppedBeforeFirstRound
          if (outcome !== "none" && outcome !== "finished")
            return stopForChain(outcome)
          if (outcome === "finished") {
            openedWithChainedRound = true
            if (stopAfterRound) return stopBeforeNextRound()
          }
        }
        for (;;) {
          const canStop =
            completed > 0 || openedWithChainedRound || hasPriorWork
          const stopBeforeOpen = ():
            | Promise<SeriesRunResult>
            | SeriesRunResult =>
            completed === 0 && !openedWithChainedRound
              ? stoppedBeforeFirstRound
              : stopBeforeNextRound()
          if (canStop && stopAfterRound) return stopBeforeOpen()
          const repoEduDeferrals =
            seriesSession.roundKind === "implementation" && "plan" in target
              ? (await deferralsInto(target.plan, "repo-edu")).deferrals
              : undefined
          const fixer = await fixerFor(target)
          const plannedAuditors = automatic ? (currentAuditors ?? []) : []
          const parallel = await prepareParallelRound(
            {
              ...seriesSession,
              ...target,
              ...fixer,
              ...(series.fast ? { fast: true } : {}),
              auditors: plannedAuditors,
              ...(automatic ? { pool: poolAuditors } : {}),
              ...(repoEduDeferrals === undefined
                ? {}
                : { deferrals: repoEduDeferrals }),
            },
            now,
            releases,
            settings,
            rerunCommand(target),
            {
              ...(automatic
                ? {
                    series: {
                      completed,
                      maximumAutomaticRounds: settings.maximumAutomaticRounds,
                      decisionReason,
                    },
                  }
                : {}),
              watch: (file) => (series.watch ? { file, cacheRoot } : null),
            },
          )
          let prepared: {
            readonly run: Run
            readonly openingLine: string | null
            readonly watchPath: string | null
            readonly execute: (
              dependencies: RoundDependencies,
            ) => Promise<RoundResult>
          }
          if (parallel !== null) {
            const { run, openingLine, runInput } = parallel
            prepared = {
              run,
              openingLine,
              watchPath: run.watch,
              execute: (dependencies) =>
                runMultiFileRound(runInput, dependencies, releases, settings),
            }
          } else {
            const seat: AuditorSeat =
              explicitAuditor !== undefined
                ? explicitAuditor
                : listedSeat(
                    (currentAuditors as readonly [Auditor, ...Auditor[]])[0],
                  )
            const setup = {
              ...seriesSession,
              ...target,
              ...fixer,
              ...(series.fast ? { fast: true } : {}),
              auditor: seat.assistant,
              auditorSelectionSource: automatic
                ? ("settings" as const)
                : ("--auditor" as const),
              override: seat.override,
              ...(automatic ? { pool: poolAuditors } : {}),
              ...(repoEduDeferrals === undefined
                ? {}
                : { deferrals: repoEduDeferrals }),
            }
            const run = await roundRun(
              setup,
              now(),
              releases,
              settings,
              rerunCommand(target),
            )
            // A continued round runs on the auditor its kept audit report
            // fixes, so the opening line names that stored auditor.
            const ranSeat: AuditorSeat =
              run.stored === undefined
                ? seat
                : {
                    assistant: run.setup.auditor,
                    override: run.setup.override ?? noOverride,
                  }
            const openingLine =
              run.stored !== undefined
                ? `Continuing round ${run.stored.round}, which ended ${run.stored.status}, on its kept audit report by ${auditorText(auditorSetting(ranSeat, releases, settings))}.`
                : automatic && decisionReason !== null
                  ? seriesOpeningLine(
                      [auditorSetting(seat, releases, settings)],
                      completed,
                      settings.maximumAutomaticRounds,
                      decisionReason,
                    )
                  : null
            prepared = {
              run,
              openingLine,
              watchPath: run.watch,
              execute: (dependencies) =>
                runRound(
                  {
                    ...run.setup,
                    documents: run.documents,
                    transcript: run.paths.markdown,
                    watch:
                      series.watch && run.watch !== null
                        ? { file: run.watch, cacheRoot }
                        : null,
                    ...(run.stored === undefined ? {} : { stored: run.stored }),
                  },
                  dependencies,
                  releases,
                  settings,
                ),
            }
          }
          if (canStop && stopAfterRound) return stopBeforeOpen()
          if (prepared.openingLine !== null) {
            await writeRunNotice(prepared.openingLine)
            if (canStop && stopAfterRound) return stopBeforeOpen()
          }
          const active = open({ ...prepared.run, stopAfter: true })
          const watchPath = prepared.watchPath
          const round = await prepared.execute(
            dependenciesFor(active, seriesSession, (parent) =>
              runDeferralRound(parent, true, true),
            ),
          )
          result = round
          code = exitCode(round)
          finishSeriesRound(active, round)
          completed += 1
          if (
            round.status === "finished" &&
            round.deferralChain !== "none" &&
            round.deferralChain !== "finished"
          )
            return stopForChain(round.deferralChain)
          if (round.status !== "finished") {
            await active.message(
              round.status === "failed"
                ? "Auditor sequence stopped: this round failed."
                : "Auditor sequence stopped: this round required your ruling.",
            )
            if (automatic) await printDeferrals()
            return { ending: "stopped", stoppedByRequest: false }
          }
          if (automatic && "plan" in target) {
            const previousPhase = planPhase(target.plan)
            const plan = await resolvePlan(context, planStem(target.plan))
            target = { ...target, plan }
            const currentPhase = planPhase(plan)
            if (currentPhase !== previousPhase) {
              await active.message(
                `${roundSubject(target, planStem(plan))}: automatic auditor series stopped after ${completed} round${completed === 1 ? "" : "s"} because the plan changed from ${previousPhase} to ${currentPhase}.`,
              )
              await printDeferrals()
              return { ending: "stopped", stoppedByRequest: false }
            }
          }
          // A red watch asks the user to act now, so no further round starts first.
          if (round.watch === "red") {
            await active.message(
              `Auditor sequence stopped: the watch graded red. Read ${watchPath} before running more rounds.`,
              "warning",
            )
            if (automatic) await printDeferrals()
            return { ending: "stopped", stoppedByRequest: false }
          }
          if (!automatic) return { ending: "complete", stoppedByRequest: false }
          const name = seriesName(target)
          const decision = round.decision
          if (decision === null)
            throw new Error("Automatic round finished without a series answer")
          if (decision.answer === "stop") {
            await active.message(
              `${name} stopped after ${completed} round${completed === 1 ? "" : "s"}. ${decision.reason}`,
            )
            await printDeferrals()
            return { ending: "complete", stoppedByRequest: false }
          }
          if (decision.answer === "settle") {
            if (!("plan" in target))
              throw new Error(
                "Commit series returned the plan-only settle answer",
              )
            await active.message(
              `${name} ended after ${completed} round${completed === 1 ? "" : "s"}. Widening is done: run pnpm audit-round settle ${planStem(target.plan)}. ${decision.reason}`,
            )
            await printDeferrals()
            return { ending: "settle", stoppedByRequest: false }
          }
          if (decision.answer === "ready") {
            if (!("plan" in target))
              throw new Error(
                "Commit series returned the plan-only ready answer",
              )
            await active.message(
              `${name} ended after ${completed} round${completed === 1 ? "" : "s"}. Detailing is done: run pnpm audit-round ready ${planStem(target.plan)}. ${decision.reason}`,
            )
            await printDeferrals()
            return { ending: "ready", stoppedByRequest: false }
          }
          if (completed >= settings.maximumAutomaticRounds) {
            await active.message(
              `${name} reached its maximum of ${settings.maximumAutomaticRounds} round${settings.maximumAutomaticRounds === 1 ? "" : "s"}. ${decision.reason}`,
            )
            await printDeferrals()
            return { ending: "limit", stoppedByRequest: false }
          }
          dueAuditors = decision.answer
          currentAuditors = configuredAuditorsFor(
            decision.answer,
            poolAuditors,
            classAuditors,
          )
          decisionReason = decision.reason
          if (stopAfterRound) return stopBeforeNextRound()
          if ("groups" in target)
            target = await advanceCommitTarget(target, round.commits, context)
        }
      }
      const say = async (text: string | null) => {
        if (text === null) return
        await writeRunNotice(text)
      }
      const stopBeforeScopes = async (
        previous: SeriesTarget,
        remaining: readonly SeriesTarget[],
      ): Promise<void> => {
        if ("scope" in previous) output?.recordRequestedStop("after-range")
        viewerOutcome = "interrupted"
        code = 0
        const unrun = remaining.flatMap((scope) =>
          "scope" in scope ? [scope.scope] : [],
        )
        if (unrun.length > 0)
          await writeRunNotice(
            `Scope list stopped at your request before ${unrun.join(", ")}.`,
          )
        await printRequestedStopRerun(previous, remaining)
      }
      let ending: SeriesEnding = "complete"
      for (const [index, target] of targets.entries()) {
        const later = targets.slice(index + 1)
        const hasPriorWork = index > 0 || stopBeforeFirstRound !== undefined
        if (index > 0 && "plan" in target) {
          await writeRunNotice(
            `Next scope: ${roundSubject(target, planStem(target.plan))}; ${later.length} scope${later.length === 1 ? "" : "s"} remain after it.`,
          )
          if (stopAfterRound) {
            await stopBeforeScopes(targets[index - 1], targets.slice(index))
            ending = "stopped"
            break
          }
        }
        // A finished commit series waits in its archive folder. A rerun
        // brings it back before anything reads it, so the series keeps its
        // numbering and earlier fixes.
        const label = "groups" in target ? targetLabel(target) : null
        if (label !== null)
          await say(
            movedSeriesText(
              label,
              await restoreSeries(
                context.evidenceRoot,
                context.roundRoot,
                label,
              ),
            ),
          )
        const seriesResult = await runSeries(target, hasPriorWork)
        ending = seriesResult.ending
        if (seriesResult.beforeFirstRound) {
          if (index > 0)
            await stopBeforeScopes(targets[index - 1], targets.slice(index))
          else await stopBeforeFirstRound?.()
          break
        }
        // A series is finished when the rules stop it. The maximum and every
        // ending that needs the user leave it in the round folder, where its
        // rerun reads it.
        if (label !== null && ending === "complete")
          await say(
            movedSeriesText(
              label,
              await archiveSeries(
                context.evidenceRoot,
                context.roundRoot,
                label,
              ),
            ),
          )
        if (ending === "stopped") {
          const unrun = later.flatMap((scope) =>
            "scope" in scope ? [scope.scope] : [],
          )
          if (unrun.length > 0)
            await writeRunNotice(
              `Scope list stopped before ${unrun.join(", ")}.`,
            )
          if (seriesResult.stoppedByRequest)
            await printRequestedStopRerun(target, targets.slice(index))
          break
        }
        // Every ending but stopped lets the next scope run unless a stop was requested.
        if (later.length > 0 && stopAfterRound) {
          await stopBeforeScopes(target, later)
          ending = "stopped"
          break
        }
      }
      return ending
    }
    /**
     * The lifecycle from the stage the plan's state calls for. Invoking it is
     * the user's settle, ready and close call given in advance, so the runner's
     * settle or ready answer and a range series that needed nobody move on
     * through the lifecycle owner's functions. Every other ending ends the
     * run with the stage's own lines; a rerun reads the plan's state again.
     */
    const runStages = async (
      run: Extract<PreparedRun, { kind: "run" }>,
    ): Promise<void> => {
      const { stem } = run
      const completed: string[] = []
      const say = writeRunNotice
      // The ending repeats the invocation's reading, so it survives the last stamp.
      const runTime = () =>
        `Run time ${elapsedText(clock.elapsed(clock.invocation))}.`
      const ended = (stage: string) =>
        say(
          `Run of ${stem} ended in the ${stage}${completed.length === 0 ? "" : ` after the ${completed.join(", ")}`}. Once that ending is handled, ${shellJoin(planRunCommand(run))} continues from where the plan stands. ${runTime()}`,
        )
      const defaults: SeriesOptions = {
        watch: true,
        ...(run.fast ? { fast: true } : {}),
      }
      // An implementer's session belongs to the implementation the run starts in.
      if (run.resume !== undefined && run.stage !== "implement")
        await say(
          `${stem} starts in the ${runStageNames[run.stage]}, so session ${run.resume.sessionId} stays unused.`,
        )
      const stopBeforeStage = async (next: string): Promise<void> => {
        viewerOutcome = "interrupted"
        code = 0
        await say(`Run of ${stem} stopped at your request before ${next}.`)
      }
      let current = runStageNames[run.stage]
      let closed = false
      let rangesLimited = false
      const stopBeforeCurrentStage = async (
        activeStage: LifecycleStage,
      ): Promise<void> => {
        if (activeStage === "close" && rangesLimited)
          output?.recordRequestedStop("in-range")
        await stopBeforeStage(
          activeStage === "close"
            ? "close"
            : `the ${runStageNames[activeStage]}`,
        )
      }
      try {
        let stage: LifecycleStage
        if (run.stage === "init") {
          await say(`Run of ${stem}: starting the ${current}.`)
          if ((await initStage(run)) === "failed") return ended(current)
          stage = await lifecycleStage(
            context,
            await resolvePlan(context, stem),
          )
          if (stopAfterRound) {
            await stopBeforeStage(`the ${runStageNames[stage]}`)
            return ended(current)
          }
          completed.push(current)
        } else stage = run.stage
        for (;;) {
          current = runStageNames[stage]
          await say(`Run of ${stem}: starting the ${current}.`)
          if (completed.length > 0 && stopAfterRound) {
            await stopBeforeCurrentStage(stage)
            break
          }
          if (stage === "widening" || stage === "detailing") {
            const plan = await resolvePlan(context, stem)
            if (completed.length > 0 && stopAfterRound) {
              await stopBeforeCurrentStage(stage)
              break
            }
            const call = stage === "widening" ? "settle" : "ready"
            const ending = await seriesStage(
              [{ roundKind: "planning", plan }],
              defaults,
              completed.length > 0
                ? () => stopBeforeCurrentStage(stage)
                : undefined,
            )
            if (ending !== call) break
            if (stopAfterRound) {
              await stopBeforeStage(call)
              break
            }
            completed.push(current)
            current = call
            if (call === "settle") {
              await say(settleReport(await settlePlan(context, plan)))
            } else {
              const ready = await readyPlan(context, plan, settings.coders)
              await say(`Committed ${ready.sha}: ${ready.subject}`)
            }
            // A plan reopened after its ready marker keeps that marker, so
            // the plan's state, not the stage just run, names the next stage.
            stage = await lifecycleStage(
              context,
              await resolvePlan(context, stem),
            )
            if (stopAfterRound) {
              await stopBeforeCurrentStage(stage)
              break
            }
          } else if (stage === "implement") {
            const implementation = await prepareImplementation(context, stem)
            const initialProgress = await loadImplementationProgress(
              context,
              implementation.stem,
              implementation.steps,
            )
            if (completed.length > 0 && stopAfterRound) {
              await stopBeforeCurrentStage(stage)
              break
            }
            const status = await implementStage(
              implementation,
              {
                command: planRunCommand(run),
                resume: run.stage === "implement" ? (run.resume ?? null) : null,
              },
              initialProgress,
            )
            if (status !== "finished") break
            stage = "ranges"
            if (stopAfterRound) {
              await stopBeforeCurrentStage(stage)
              break
            }
          } else if (stage === "ranges") {
            rangesLimited = false
            viewerOutcome = null
            const targets = await resolveTargets(context, {
              plan: stem,
              scope: null,
            })
            if (completed.length > 0 && stopAfterRound) {
              await stopBeforeCurrentStage(stage)
              break
            }
            const ending = await seriesStage(
              targets,
              defaults,
              completed.length > 0
                ? () => stopBeforeCurrentStage(stage)
                : undefined,
            )
            if (ending === "stopped") break
            if (stopAfterRound) {
              if (ending === "limit") output?.recordRequestedStop("in-range")
              await stopBeforeStage("close")
              break
            }
            rangesLimited = ending === "limit"
            stage = "close"
          } else {
            viewerOutcome = null
            const preparedForClose = await preparedClose(context, {
              kind: "close",
              stem,
              verbose: run.verbose,
              plain: run.plain,
            })
            const status = await closeStage(
              preparedForClose,
              completed.length > 0
                ? () => stopBeforeCurrentStage("close")
                : undefined,
            )
            closed = status === "finished"
            break
          }
          completed.push(current)
        }
      } catch (error) {
        await ended(current)
        throw error
      }
      if (closed)
        await say(`Run of ${stem} finished: the plan is closed. ${runTime()}`)
      else await ended(current)
    }
    if (prepared.kind === "implement")
      await implementStage(prepared, {
        command: [
          "pnpm",
          "audit-round",
          "implement",
          prepared.stem,
          ...(prepared.scope === undefined ? [] : [prepared.scope]),
          ...(prepared.verbose === true ? ["-v"] : []),
          ...(prepared.plain === true ? ["--plain"] : []),
        ],
        resume: prepared.resume ?? null,
      })
    else if (prepared.kind === "close") await closeStage(prepared)
    else if (prepared.kind === "run") await runStages(prepared)
    else await seriesStage(prepared.targets, prepared)
  } catch (error) {
    code = error instanceof InvalidArgumentError ? 2 : 1
    terminal.clear()
    const errorLine = `audit-round: ${errorMessage(error)}`
    options.emergency(errorLine)
    viewer?.emitNotice(null, null, null, "warning", errorLine)
    // Required recording failures cannot be reported through the failed writer.
    if (result?.status === "failed") {
      options.emergency(
        `[${result.phase}] failed: ${result.reason}\nSession: ${result.sessionId ?? "unavailable"}`,
      )
      const recovery = output?.recoveryText(result) ?? null
      if (recovery !== null) options.emergency(recovery)
    }
  } finally {
    runClosing = true
    try {
      output?.close()
    } catch (error) {
      options.emergency(
        `audit-round: closing run files failed: ${errorMessage(error)}`,
      )
      code = 1
    } finally {
      output = undefined
    }
    if (
      evidenceRoot !== undefined &&
      invocation.kind === "file-audit" &&
      (invocation.mode === "build" ||
        invocation.mode === "build-next" ||
        invocation.mode === "keep")
    ) {
      // A reminder failure must not change the result of a build or a landed keep.
      try {
        const pending = await pendingSeedDecisions(evidenceRoot)
        terminal.write(pending)
        viewer?.emitNotice(null, null, null, "info", pending)
      } catch (error) {
        options.emergency(
          `Warning: Could not list pending keep decisions: ${errorMessage(error)}`,
        )
      }
    }
    if (viewer !== undefined) {
      const interrupted = isInterruptedSignal(runtime.signal)
      const finalStatus = interrupted
        ? "interrupted"
        : code !== 0
          ? "failed"
          : viewerOutcome !== null
            ? viewerOutcome
            : result?.status === "awaiting-ruling"
              ? "interrupted"
              : "finished"
      if (defaultLaneLabel !== null) {
        viewer.emit({
          type: "lane-updated",
          laneId: DEFAULT_LANE_ID,
          roundId: null,
          kind: "default",
          index: 1,
          label: defaultLaneLabel,
          assistant: null,
          model: null,
          effort: null,
          worktreePath: null,
          status: finalStatus,
        })
      }
      viewer.emit({
        type: "run-finished",
        status: finalStatus,
        exitCode: code,
        elapsedMs: Math.max(0, Math.round(now() - clock.invocation.instant)),
      })
    }
    await viewerClient?.close()
    // After the run files close, so the commit takes their last lines. A
    // command refused for its arguments wrote no round file, so it leaves any
    // pending file for the next writer rather than commit under its own text.
    if (
      evidenceRoot !== undefined &&
      code !== 2 &&
      roundFileWriters.has(invocation.kind)
    ) {
      const evidence = await commitEvidence(evidenceRoot, commandText)
      if (evidence.status === "failed")
        options.emergency(evidenceFailureText(evidence))
    }
  }
  return code
}
