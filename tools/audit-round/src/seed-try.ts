import { rm, stat } from "node:fs/promises"
import { basename, join } from "node:path"
import { execa } from "execa"
import type { ExecutionContext } from "./context.js"
import { errorMessage, type ModelReleases } from "./feedback.js"
import { implementationIdentity } from "./implement-output.js"
import type { PhaseResult, SeedBuildInput } from "./phase.js"
import { implementationPhase } from "./phase-runs.js"
import {
  type SeedTryChain,
  type SeedTryRecord,
  type SeedTrySeed,
  type SeedTrySeries,
  seedTryCopyName,
  seedTryCopyPath,
  seedTryFolder,
} from "./seed-try-records.js"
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
      reason: "Build worker finished without landing a commit in its copy.",
    }
  if (shas.length > 1)
    return {
      ok: false,
      reason: `Build worker landed ${shas.length} commits after ${startCommit.slice(0, 6)}; expected one off-plan O1 commit.`,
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
  readonly runWorker: (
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
  readonly chain: SeedTryChain
  readonly total: number
  readonly tryFolder: string
  readonly copyContext: ExecutionContext
  readonly onProgress: (series: SeedTrySeries) => Promise<void>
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
  readonly checkFile: (file: string) => Promise<void>
  readonly openBuild: (request: OpenBuildRequest) => Promise<BuildSessionHandle>
  readonly runChain: (request: RunChainRequest) => Promise<SeedTrySeries>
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
  readonly outcome: "finished" | "failed" | "awaiting-ruling" | "interrupted"
  readonly continuing: boolean
  readonly record: SeedTryRecord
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
  const continuing = existing !== null && existing.status !== "finished"

  let seed: SeedTrySeed
  let startCommit: string
  let started: string
  let chains: SeedTryChain[]

  if (continuing) {
    seed = existing.seed
    startCommit = existing.startCommit
    started = existing.started
    chains = existing.chains.map((chain) => ({
      ...chain,
      build: { ...chain.build },
      series: { ...chain.series, commits: [...chain.series.commits] },
    }))
    const finishedCount = chains.filter(
      (chain) =>
        chain.build.status === "built" && chain.series.status === "finished",
    ).length
    const pendingCount = chains.length - finishedCount
    await dependencies.message(
      `Continuing try of ${seed.name} at ${startCommit.slice(0, 6)}: ${finishedCount} of ${chains.length} chains finished, ${pendingCount} remaining.`,
    )
  } else {
    seed = await dependencies.lookupSeed(context.evidenceRoot, seedName)
    startCommit = await dependencies.readHead(context.repoEduRoot)
    started = new Date(now()).toISOString()
    if (existing !== null) {
      for (const oldChain of existing.chains)
        await dependencies.removeCopy(
          seedTryCopyPath(context.repoEduRoot, oldChain.copy),
        )
      await dependencies.clearTryFolder(tryFolder)
    }
    chains = settings.fileAudit.coders.map((coder, zeroIndex) => {
      const index = zeroIndex + 1
      const identity = implementationIdentity(
        coder,
        releases,
        settings,
        "audit-round file-audit coders",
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
          reason: null,
        },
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
  } catch (error) {
    for (const copyPath of createdCopies)
      await dependencies.removeCopy(copyPath)
    throw error
  }

  let persistQueue = Promise.resolve()
  const persist = (status: SeedTryRecord["status"]): Promise<SeedTryRecord> => {
    const snapshot: SeedTryRecord = {
      started,
      status,
      startCommit,
      seed,
      chains: chains.map((chain) => ({
        ...chain,
        build: { ...chain.build },
        series: { ...chain.series, commits: [...chain.series.commits] },
      })),
    }
    const write = persistQueue.then(() =>
      dependencies.writeTry(context.evidenceRoot, seed.name, snapshot),
    )
    persistQueue = write.catch(() => {})
    return write.then(() => snapshot)
  }

  const updateChain = (
    index: number,
    patch: Partial<Pick<SeedTryChain, "build" | "series">>,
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
          await setBuild({
            ...current.build,
            status: "built",
            commit: existingCommit.sha,
            reason: null,
            rulingFile: null,
          })
          await dependencies.message(
            `Build ${current.index} (${current.coder.assistant} ${current.release} ${current.coder.effort}): commit ${existingCommit.sha.slice(0, 6)} already landed in ${current.copy}.`,
          )
          return true
        }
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
            await setBuild({
              ...current.build,
              status: "in-progress",
              reason: null,
              rulingFile: null,
            })
          }
        }

        const phaseRun = implementationPhase(
          current.coder,
          "audit-round file-audit coders",
        )
        const workerContext = roundContext(copyContext, "implementation")

        while (true) {
          const common = {
            ...workerContext,
            ...phaseRun,
            phase: "implement" as const,
            seedBuild: true as const,
            number: current.index,
            seed: seed.brief,
            arguments: [
              seed.name,
              current.release,
              current.coder.effort,
            ] as const,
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
          const worker = await handle.runWorker(turnInput)
          const elapsed = Math.max(0, Math.round(now() - turnStarted))
          const milliseconds = current.build.milliseconds + elapsed
          rulingReply = undefined

          if (worker.status === "failed") {
            await setBuild({
              status: "failed",
              commit: null,
              sessionId: worker.sessionId ?? sessionId,
              reason: worker.reason,
              rulingFile: null,
              milliseconds,
            })
            await handle.message(
              `Build ${current.index} failed: ${worker.reason}`,
            )
            return false
          }

          if (worker.status === "needs-ruling") {
            try {
              await dependencies.checkFile(handle.rulingFile)
            } catch (error) {
              const reason = errorMessage(error)
              await setBuild({
                status: "failed",
                commit: null,
                sessionId: worker.sessionId,
                reason,
                rulingFile: null,
                milliseconds,
              })
              await handle.message(`Build ${current.index} failed: ${reason}`)
              return false
            }
            sessionId = worker.sessionId
            await setBuild({
              status: "awaiting-ruling",
              commit: null,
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
              sessionId: worker.sessionId,
              reason: verified.reason,
              rulingFile: null,
              milliseconds,
            })
            await handle.message(
              `Build ${current.index} failed: ${verified.reason}`,
            )
            return false
          }

          await setBuild({
            status: "built",
            commit: verified.sha,
            sessionId: worker.sessionId,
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

  const allFinished = chains.every(
    (chain) =>
      chain.build.status === "built" && chain.series.status === "finished",
  )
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
    (chain) => chain.series.status === "interrupted",
  )
  const finalStatus: SeedTryRecord["status"] =
    rejected === undefined && allFinished ? "finished" : "stopped"
  const record = await persist(finalStatus)

  if (rejected !== undefined) throw rejected.reason

  const outcome: SeedTryResult["outcome"] = allFinished
    ? "finished"
    : anyFailed
      ? "failed"
      : anyWaiting
        ? "awaiting-ruling"
        : anyInterrupted
          ? "interrupted"
          : "failed"
  return { status: finalStatus, outcome, continuing, record }
}
