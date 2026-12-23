import { rm, stat } from "node:fs/promises"
import { basename, join } from "node:path"
import { execa } from "execa"
import { isInterruptedSignal } from "./assistant-process.js"
import type { ExecutionContext } from "./context.js"
import { errorMessage, type ModelReleases } from "./feedback.js"
import { implementationIdentity } from "./implement-output.js"
import type { PhaseResult, SeedBuildInput } from "./phase.js"
import type { StoredCommitRound } from "./round-data-files.js"
import {
  isContinuingSeedTry,
  type SeedTryChain,
  type SeedTryLineCounts,
  type SeedTryRecord,
  type SeedTryReportMeta,
  type SeedTrySeed,
  type SeedTrySeries,
  seedTryCopyName,
  seedTryCopyPath,
  seedTryFolder,
  seedTryReportPath,
} from "./seed-try-records.js"
import {
  applySeedTryReport,
  formatSeedTryReport,
  keptFindingsForReport,
  type SeedTryReportBuildInput,
  type SeedTryReportResult,
  type SeedTryReportWriter,
} from "./seed-try-report.js"
import type { Assistant } from "./selection.js"
import type { RoundSettings } from "./settings.js"
import { parseSubject, SubjectError } from "./subject.js"
import { roundContext } from "./target.js"

export type BuildCommitVerification =
  | {
      readonly ok: true
      readonly sha: string
      readonly subject: string
    }
  | {
      readonly ok: false
      readonly reason: string
    }

/** Install a fresh Repo Edu worktree copy so `AGENTS.md` links and workspace packages are ready. */
export async function installWorktreeCopy(
  copyPath: string,
  signal?: AbortSignal,
): Promise<void> {
  await execa("pnpm", ["install", "--frozen-lockfile"], {
    cwd: copyPath,
    cancelSignal: signal,
  })
}

/** Remove one detached worktree copy and prune stale Git worktree records. */
export async function removeWorktreeCopy(
  repoEduRoot: string,
  copyPath: string,
): Promise<void> {
  await execa("git", ["worktree", "remove", "--force", copyPath], {
    cwd: repoEduRoot,
    reject: false,
  })
  await rm(copyPath, { recursive: true, force: true })
  await execa("git", ["worktree", "prune"], {
    cwd: repoEduRoot,
    reject: false,
  })
}

async function hasGitCheckout(copyPath: string): Promise<boolean> {
  try {
    await stat(join(copyPath, ".git"))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

/** How `ensureWorktreeCopy` treats an existing sibling worktree copy. */
export type CopyMode = "create" | "reuse" | "require"

/**
 * Create a detached Git worktree of Repo Edu at `startCommit` beside the main
 * checkout and run `installCopy`. Reuses an existing worktree when continuing
 * a stopped try, and requires the copy to exist when continuing a built chain.
 */
export async function ensureWorktreeCopy(
  repoEduRoot: string,
  copyPath: string,
  startCommit: string,
  mode: CopyMode,
  installCopy: (copyPath: string, signal?: AbortSignal) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const exists = await hasGitCheckout(copyPath)
  if (mode === "require") {
    if (!exists)
      throw new Error(
        `Worktree copy ${copyPath} is missing; cannot continue a built chain without its copy.`,
      )
    return
  }
  if (mode === "reuse" && exists) return
  await removeWorktreeCopy(repoEduRoot, copyPath)
  await execa("git", ["worktree", "add", "--detach", copyPath, startCommit], {
    cwd: repoEduRoot,
    cancelSignal: signal,
  })
  try {
    await installCopy(copyPath, signal)
  } catch (error) {
    await removeWorktreeCopy(repoEduRoot, copyPath)
    throw error
  }
}

/**
 * Check that a build copy landed exactly one commit on top of `startCommit`
 * and that its subject parses as an off-plan Repo Edu `O1` commit.
 */
export async function verifySeedBuildCommit(
  copyPath: string,
  startCommit: string,
): Promise<BuildCommitVerification> {
  const ancestor = await execa(
    "git",
    ["merge-base", "--is-ancestor", startCommit, "HEAD"],
    { cwd: copyPath, reject: false },
  )
  if (ancestor.exitCode !== 0)
    return {
      ok: false,
      reason: `Copy HEAD is not descended from start commit ${startCommit.slice(0, 6)}.`,
    }
  const { stdout } = await execa(
    "git",
    ["rev-list", "--reverse", `${startCommit}..HEAD`],
    { cwd: copyPath },
  )
  const shas = stdout.length === 0 ? [] : stdout.split("\n")
  if (shas.length === 0)
    return {
      ok: false,
      reason:
        "Build implementer finished without landing a commit in its copy.",
    }
  if (shas.length > 1)
    return {
      ok: false,
      reason: `Build implementer landed ${shas.length} commits after ${startCommit.slice(0, 6)}; expected one off-plan O1 commit.`,
    }
  const sha = shas[0]
  const subject = (
    await execa("git", ["show", "-s", "--format=%s", sha], { cwd: copyPath })
  ).stdout
  try {
    const parsed = parseSubject(subject, "repo-edu")
    if (parsed.class !== "O1")
      return {
        ok: false,
        reason: `Build commit ${sha.slice(0, 6)} uses subject class ${parsed.class}; expected off-plan Repo Edu class O1: ${subject}`,
      }
  } catch (error) {
    const detail = error instanceof SubjectError ? error.message : String(error)
    return {
      ok: false,
      reason: `Build commit ${sha.slice(0, 6)} has an invalid subject (${detail}): ${subject}`,
    }
  }
  return { ok: true, sha, subject }
}

/** Whether a worktree copy has no staged, unstaged or untracked changes. */
export async function isCleanWorktree(copyPath: string): Promise<boolean> {
  const { stdout } = await execa(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd: copyPath },
  )
  return stdout.trim().length === 0
}

export type BuildSessionHandle = {
  readonly rulingFile: string
  readonly runImplementer: (
    input: SeedBuildInput,
  ) => Promise<PhaseResult<"implement">>
  readonly requestRuling: (request: {
    readonly document: string
  }) => Promise<string | null>
  readonly message: (text: string) => Promise<void>
  readonly close: () => void
}

export type OpenBuildRequest = {
  readonly seed: SeedTrySeed
  readonly chain: SeedTryChain
  readonly total: number
  readonly tryFolder: string
  readonly copyContext: ExecutionContext
  readonly resumedSession: string | null
}

export type RunChainRequest = {
  readonly seed: SeedTrySeed
  readonly startCommit: string
  readonly chain: SeedTryChain
  readonly total: number
  readonly tryFolder: string
  readonly copyContext: ExecutionContext
  readonly onProgress: (series: SeedTrySeries) => Promise<void>
}

export type RunReportRequest = {
  readonly seed: SeedTrySeed
  readonly startCommit: string
  readonly tryFolder: string
  readonly builds: readonly SeedTryReportBuildInput[]
}

export type SeedTryReportRunResult =
  | {
      readonly status: "finished"
      readonly report: SeedTryReportResult
      readonly writer: SeedTryReportWriter
      readonly milliseconds: number
    }
  | {
      readonly status: "failed"
      readonly reason: string
      readonly sessionId: string | null
    }

export type SeedTryDependencies = {
  readonly readHead: (cwd: string) => Promise<string>
  readonly lookupSeed: (
    evidenceRoot: string,
    seedName: string,
  ) => Promise<SeedTrySeed>
  readonly readTry: (
    evidenceRoot: string,
    seedName: string,
  ) => Promise<SeedTryRecord | null>
  readonly writeTry: (
    evidenceRoot: string,
    seedName: string,
    record: SeedTryRecord,
  ) => Promise<void>
  readonly clearTryFolder: (folder: string) => Promise<void>
  readonly ensureCopy: (
    copyPath: string,
    startCommit: string,
    mode: CopyMode,
  ) => Promise<void>
  readonly removeCopy: (copyPath: string) => Promise<void>
  readonly resolveCopyContext: (copyPath: string) => Promise<ExecutionContext>
  readonly verifyCommit: (
    copyPath: string,
    startCommit: string,
  ) => Promise<BuildCommitVerification>
  readonly isCleanWorktree: (copyPath: string) => Promise<boolean>
  readonly countDiffLines: (
    copyPath: string,
    fromCommit: string,
    toCommit: string,
  ) => Promise<SeedTryLineCounts>
  readonly readChainRounds: (
    tryFolder: string,
    label: string,
  ) => Promise<readonly StoredCommitRound[]>
  readonly checkFile: (file: string) => Promise<void>
  readonly openBuild: (request: OpenBuildRequest) => Promise<BuildSessionHandle>
  readonly runChain: (request: RunChainRequest) => Promise<SeedTrySeries>
  readonly runReport: (
    request: RunReportRequest,
  ) => Promise<SeedTryReportRunResult>
  readonly writeReportFile: (
    reportPath: string,
    markdown: string,
  ) => Promise<void>
  readonly message: (text: string) => Promise<void>
}

export type SeedTryInput = {
  readonly context: ExecutionContext
  readonly seedName: string
  readonly settings: RoundSettings
  readonly releases: Record<Assistant, ModelReleases>
  readonly now: () => number
  readonly signal?: AbortSignal
}

export type SeedTryResult = {
  readonly status: "finished" | "stopped"
  readonly outcome:
    | "finished"
    | "failed"
    | "awaiting-ruling"
    | "interrupted"
    | "red-watch"
  readonly continuing: boolean
  readonly record: SeedTryRecord
  /** Rendered Markdown try report when finished, or null when stopped before reporting. */
  readonly reportMarkdown: string | null
  /** Report session failure reason when all chains finished but the report failed. */
  readonly reportReason: string | null
}

function cloneChain(chain: SeedTryChain): SeedTryChain {
  return {
    ...chain,
    build: {
      ...chain.build,
      lines: chain.build.lines === null ? null : { ...chain.build.lines },
    },
    series: {
      ...chain.series,
      commits: [...chain.series.commits],
      findingsByRound: chain.series.findingsByRound.map((entry) => ({
        round: entry.round,
        kept: { ...entry.kept },
      })),
      lines: chain.series.lines === null ? null : { ...chain.series.lines },
    },
    keptCommits: chain.keptCommits === null ? null : [...chain.keptCommits],
  }
}

/**
 * Start a fresh try for `seedName`, or continue a stopped try whose builds or
 * chains have not all finished. Creates one detached worktree copy per listed
 * coder beside Repo Edu, resolves each copy through `executionContext`, runs
 * all pending coder slots concurrently (each build immediately followed by its
 * commit-series chain) and persists progress to `try.json`.
 */
export async function runSeedTry(
  input: SeedTryInput,
  dependencies: SeedTryDependencies,
): Promise<SeedTryResult> {
  const { context, seedName, settings, releases, now, signal } = input
  const tryFolder = seedTryFolder(context.evidenceRoot, seedName)
  const existing = await dependencies.readTry(context.evidenceRoot, seedName)
  const continuing = isContinuingSeedTry(existing)

  let seed: SeedTrySeed
  let startCommit: string
  let started: string
  let chains: SeedTryChain[]
  let reportMeta: SeedTryReportMeta | null = null

  if (existing !== null && continuing) {
    seed = existing.seed
    startCommit = existing.startCommit
    started = existing.started
    chains = existing.chains.map(cloneChain)
    const finishedCount = chains.filter(
      (chain) =>
        chain.build.status === "built" && chain.series.status === "finished",
    ).length
    const pendingCount = chains.length - finishedCount
    await dependencies.message(
      pendingCount === 0
        ? `Continuing try of ${seed.name} at ${startCommit.slice(0, 6)}: all ${chains.length} chains finished, running report session.`
        : `Continuing try of ${seed.name} at ${startCommit.slice(0, 6)}: ${finishedCount} of ${chains.length} chains finished, ${pendingCount} remaining.`,
    )
  } else {
    seed = await dependencies.lookupSeed(context.evidenceRoot, seedName)
    startCommit = await dependencies.readHead(context.repoEduRoot)
    started = new Date(now()).toISOString()
    chains = settings.fileAudit.seedTry.coders.map((coder, zeroIndex) => {
      const index = zeroIndex + 1
      const identity = implementationIdentity(
        coder,
        releases,
        settings,
        "audit-round seed-try coders",
      )
      return {
        index,
        coder,
        release: identity.release,
        tag: identity.tag,
        copy: seedTryCopyName(seed.name, index),
        build: {
          status: "in-progress",
          commit: null,
          lines: null,
          sessionId: null,
          reason: null,
          rulingFile: null,
          milliseconds: 0,
        },
        series: {
          status: "pending",
          label: null,
          ending: null,
          commits: [],
          rounds: 0,
          findingsByRound: [],
          lines: null,
          milliseconds: 0,
          reason: null,
        },
        report: null,
        keptCommits: null,
      }
    })
  }

  const pending = chains.filter(
    (chain) =>
      chain.build.status !== "built" || chain.series.status !== "finished",
  )
  const copyContexts = new Map<number, ExecutionContext>()
  const createdCopies: string[] = []
  try {
    // Worktrees share the parent repo's Git metadata, so create them sequentially.
    for (const chain of pending) {
      signal?.throwIfAborted()
      const copyPath = seedTryCopyPath(context.repoEduRoot, chain.copy)
      const mode: CopyMode = !continuing
        ? "create"
        : chain.build.status === "built"
          ? "require"
          : "reuse"
      await dependencies.ensureCopy(copyPath, startCommit, mode)
      if (!continuing) createdCopies.push(copyPath)
      copyContexts.set(
        chain.index,
        await dependencies.resolveCopyContext(copyPath),
      )
    }
    signal?.throwIfAborted()
  } catch (error) {
    for (const copyPath of createdCopies)
      await dependencies.removeCopy(copyPath)
    throw error
  }

  if (existing !== null && !continuing) {
    const currentCopies = new Set(chains.map((chain) => chain.copy))
    for (const oldChain of existing.chains) {
      if (!currentCopies.has(oldChain.copy))
        await dependencies.removeCopy(
          seedTryCopyPath(context.repoEduRoot, oldChain.copy),
        )
    }
    await dependencies.clearTryFolder(tryFolder)
  }

  const buildSnapshot = (status: SeedTryRecord["status"]): SeedTryRecord => ({
    started,
    status,
    startCommit,
    seed,
    chains: chains.map(cloneChain),
    report: reportMeta,
  })

  let persistQueue = Promise.resolve()
  const persist = (status: SeedTryRecord["status"]): Promise<SeedTryRecord> => {
    const snapshot = buildSnapshot(status)
    const write = persistQueue.then(() =>
      dependencies.writeTry(context.evidenceRoot, seed.name, snapshot),
    )
    persistQueue = write.catch(() => {})
    return write.then(() => snapshot)
  }

  const updateChain = (
    index: number,
    patch: Partial<Pick<SeedTryChain, "build" | "series" | "release" | "tag">>,
  ): void => {
    const slot = chains.findIndex((candidate) => candidate.index === index)
    if (slot === -1) return
    chains[slot] = { ...chains[slot], ...patch }
  }

  await persist("in-progress")

  const runOne = async (initialChain: SeedTryChain): Promise<void> => {
    let current = initialChain
    const copyContext = copyContexts.get(current.index)
    if (copyContext === undefined)
      throw new Error(`Missing copy context for build ${current.index}`)

    const setBuild = async (build: SeedTryChain["build"]): Promise<void> => {
      current = { ...current, build }
      updateChain(current.index, { build })
      await persist("in-progress")
    }

    const setSeries = async (series: SeedTrySeries): Promise<void> => {
      current = { ...current, series }
      updateChain(current.index, { series })
      await persist("in-progress")
    }

    const completeBuild = async (): Promise<boolean> => {
      if (current.build.status === "built") return true

      if (continuing) {
        const existingCommit = await dependencies.verifyCommit(
          copyContext.repoEduRoot,
          startCommit,
        )
        if (
          existingCommit.ok &&
          (await dependencies.isCleanWorktree(copyContext.repoEduRoot))
        ) {
          const lines = await dependencies.countDiffLines(
            copyContext.repoEduRoot,
            startCommit,
            existingCommit.sha,
          )
          await setBuild({
            ...current.build,
            status: "built",
            commit: existingCommit.sha,
            lines,
            reason: null,
            rulingFile: null,
          })
          await dependencies.message(
            `Build ${current.index} (${current.coder.assistant} ${current.release} ${current.coder.effort}): commit ${existingCommit.sha.slice(0, 6)} already landed in ${current.copy}.`,
          )
          return true
        }
      }

      const identity = implementationIdentity(
        current.coder,
        releases,
        settings,
        "audit-round seed-try coders",
      )
      if (
        identity.release !== current.release ||
        identity.tag !== current.tag
      ) {
        current = { ...current, release: identity.release, tag: identity.tag }
        updateChain(current.index, {
          release: identity.release,
          tag: identity.tag,
        })
        await persist("in-progress")
      }

      let sessionId = continuing ? current.build.sessionId : null
      let rulingReply: string | undefined
      const pendingRulingFile =
        continuing &&
        current.build.status === "awaiting-ruling" &&
        current.build.rulingFile !== null
          ? join(tryFolder, current.build.rulingFile)
          : null

      const handle = await dependencies.openBuild({
        seed,
        chain: current,
        total: chains.length,
        tryFolder,
        copyContext,
        resumedSession: sessionId,
      })

      const waitForRuling = async (
        document: string,
      ): Promise<string | null> => {
        try {
          return await handle.requestRuling({ document })
        } catch (error) {
          if (signal?.aborted === true) return null
          throw error
        }
      }

      try {
        if (pendingRulingFile !== null && sessionId !== null) {
          let hasRuling = false
          try {
            await dependencies.checkFile(pendingRulingFile)
            hasRuling = true
          } catch {
            hasRuling = false
          }
          if (hasRuling) {
            const reply = await waitForRuling(pendingRulingFile)
            if (reply === null) {
              await handle.message(
                `Build ${current.index} stopped without a ruling reply.`,
              )
              return false
            }
            rulingReply = reply
          }
        }

        if (current.build.status !== "in-progress") {
          await setBuild({
            ...current.build,
            status: "in-progress",
            reason: null,
            rulingFile: null,
          })
        }

        const phaseRun = identity.phaseRun
        const implementerContext = roundContext(copyContext, "implementation")

        while (true) {
          const common = {
            ...implementerContext,
            ...phaseRun,
            phase: "implement" as const,
            seedBuild: true as const,
            number: current.index,
            seed: seed.brief,
            arguments: [seed.name, identity.release, identity.effort] as const,
            rulingFile: handle.rulingFile,
          }
          const turnInput: SeedBuildInput =
            sessionId === null
              ? { ...common, sessionId: null }
              : {
                  ...common,
                  sessionId,
                  ...(rulingReply === undefined ? {} : { rulingReply }),
                }
          const turnStarted = now()
          const implementer = await handle.runImplementer(turnInput)
          const elapsed = Math.max(0, Math.round(now() - turnStarted))
          const milliseconds = current.build.milliseconds + elapsed
          rulingReply = undefined

          if (implementer.status === "failed") {
            const interrupted = isInterruptedSignal(signal)
            await setBuild({
              status: interrupted ? "interrupted" : "failed",
              commit: null,
              lines: null,
              sessionId: implementer.sessionId ?? sessionId,
              reason: interrupted ? null : implementer.reason,
              rulingFile: null,
              milliseconds,
            })
            await handle.message(
              interrupted
                ? `Build ${current.index} interrupted.`
                : `Build ${current.index} failed: ${implementer.reason}`,
            )
            return false
          }

          if (implementer.status === "needs-ruling") {
            try {
              await dependencies.checkFile(handle.rulingFile)
            } catch (error) {
              const reason = errorMessage(error)
              await setBuild({
                status: "failed",
                commit: null,
                lines: null,
                sessionId: implementer.sessionId,
                reason,
                rulingFile: null,
                milliseconds,
              })
              await handle.message(`Build ${current.index} failed: ${reason}`)
              return false
            }
            sessionId = implementer.sessionId
            await setBuild({
              status: "awaiting-ruling",
              commit: null,
              lines: null,
              sessionId,
              reason: null,
              rulingFile: basename(handle.rulingFile),
              milliseconds,
            })
            const reply = await waitForRuling(handle.rulingFile)
            if (reply === null) {
              await handle.message(
                `Build ${current.index} stopped without a ruling reply.`,
              )
              return false
            }
            rulingReply = reply
            await setBuild({
              ...current.build,
              status: "in-progress",
              rulingFile: null,
            })
            continue
          }

          const verified = await dependencies.verifyCommit(
            copyContext.repoEduRoot,
            startCommit,
          )
          if (!verified.ok) {
            await setBuild({
              status: "failed",
              commit: null,
              lines: null,
              sessionId: implementer.sessionId,
              reason: verified.reason,
              rulingFile: null,
              milliseconds,
            })
            await handle.message(
              `Build ${current.index} failed: ${verified.reason}`,
            )
            return false
          }

          const lines = await dependencies.countDiffLines(
            copyContext.repoEduRoot,
            startCommit,
            verified.sha,
          )
          await setBuild({
            status: "built",
            commit: verified.sha,
            lines,
            sessionId: implementer.sessionId,
            reason: null,
            rulingFile: null,
            milliseconds,
          })
          await handle.message(
            `Build ${current.index} landed ${verified.sha.slice(0, 6)}: ${verified.subject}`,
          )
          return true
        }
      } finally {
        handle.close()
      }
    }

    if (!(await completeBuild())) return
    if (current.series.status === "finished") return

    const finalSeries = await dependencies.runChain({
      seed,
      startCommit,
      chain: current,
      total: chains.length,
      tryFolder,
      copyContext,
      onProgress: setSeries,
    })
    await setSeries(finalSeries)
  }

  const settled = await Promise.allSettled(
    pending.map((chain) => runOne(chain)),
  )
  const rejected = settled.find(
    (item): item is PromiseRejectedResult => item.status === "rejected",
  )

  if (rejected !== undefined) {
    await persist("stopped")
    throw rejected.reason
  }

  const allChainsFinished = chains.every(
    (chain) =>
      chain.build.status === "built" && chain.series.status === "finished",
  )
  if (!allChainsFinished) {
    const anyFailed = chains.some(
      (chain) =>
        chain.build.status === "failed" || chain.series.status === "failed",
    )
    const anyWaiting = chains.some(
      (chain) =>
        chain.build.status === "awaiting-ruling" ||
        chain.series.status === "awaiting-ruling",
    )
    const anyInterrupted = chains.some(
      (chain) =>
        chain.build.status === "interrupted" ||
        chain.series.status === "interrupted",
    )
    const anyRedWatch = chains.some(
      (chain) => chain.series.status === "red-watch",
    )
    const record = await persist("stopped")
    const outcome: SeedTryResult["outcome"] = anyFailed
      ? "failed"
      : anyWaiting
        ? "awaiting-ruling"
        : anyInterrupted
          ? "interrupted"
          : anyRedWatch
            ? "red-watch"
            : "failed"
    return {
      status: "stopped",
      outcome,
      continuing,
      record,
      reportMarkdown: null,
      reportReason: null,
    }
  }

  if (signal?.aborted === true) {
    const record = await persist("stopped")
    return {
      status: "stopped",
      outcome: isInterruptedSignal(signal) ? "interrupted" : "failed",
      continuing,
      record,
      reportMarkdown: null,
      reportReason: null,
    }
  }

  // Ensure every chain's worktree copy is still present for the report session,
  // including chains that finished in an earlier invocation of this try.
  for (const chain of chains) {
    if (copyContexts.has(chain.index)) continue
    const copyPath = seedTryCopyPath(context.repoEduRoot, chain.copy)
    await dependencies.ensureCopy(copyPath, startCommit, "require")
    copyContexts.set(
      chain.index,
      await dependencies.resolveCopyContext(copyPath),
    )
  }

  const reportBuilds: SeedTryReportBuildInput[] = []
  for (const chain of chains) {
    const copyContext = copyContexts.get(chain.index)
    if (copyContext === undefined)
      throw new Error(`Missing copy context for build ${chain.index}`)
    if (chain.build.commit === null || chain.series.label === null)
      throw new Error(
        `Finished chain ${chain.index} is missing its build commit or series label`,
      )
    const rounds = await dependencies.readChainRounds(
      tryFolder,
      chain.series.label,
    )
    reportBuilds.push({
      build: chain.index,
      copyPath: copyContext.repoEduRoot,
      buildCommit: chain.build.commit,
      fixCommits: [...chain.series.commits],
      endCommit: chain.series.commits.at(-1) ?? chain.build.commit,
      keptFindings: keptFindingsForReport(rounds),
    })
  }

  const reportRun = await dependencies.runReport({
    seed,
    startCommit,
    tryFolder,
    builds: reportBuilds,
  })
  if (reportRun.status === "failed") {
    const interrupted = isInterruptedSignal(signal)
    const record = await persist("stopped")
    return {
      status: "stopped",
      outcome: interrupted ? "interrupted" : "failed",
      continuing,
      record,
      reportMarkdown: null,
      reportReason: interrupted ? null : reportRun.reason,
    }
  }

  const applied = applySeedTryReport({
    chains,
    builds: reportBuilds,
    result: reportRun.report,
    writer: reportRun.writer,
    milliseconds: reportRun.milliseconds,
  })
  reportMeta = applied.report
  chains = [...applied.chains]

  const reportMarkdown = formatSeedTryReport(buildSnapshot("finished"))
  await dependencies.writeReportFile(
    seedTryReportPath(tryFolder),
    reportMarkdown,
  )
  const record = await persist("finished")
  return {
    status: "finished",
    outcome: "finished",
    continuing,
    record,
    reportMarkdown,
    reportReason: null,
  }
}
