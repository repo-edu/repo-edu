import { readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { execa } from "execa"
import { join as shellJoin } from "shellwords"
import { type AssistantRuntime, runAssistantPhase } from "./assistant.js"
import { type ExecutionContext, executionContext } from "./context.js"
import { type ModelReleases, observedOutput } from "./feedback.js"
import { type OutputOptions, RoundOutput, type Run } from "./output.js"
import { implementationPhase } from "./phase-runs.js"
import type { RulingInput, WaitingRuling } from "./ruling-wait.js"
import { RunClock } from "./run-clock.js"
import {
  ensureWorktreeCopy,
  installWorktreeCopy,
  isCleanWorktree,
  removeWorktreeCopy,
  runSeedTryBuilds,
  verifySeedBuildCommit,
} from "./seed-try.js"
import {
  lookupSeedForTry,
  readSeedTryRecord,
  type SeedTryRecord,
  seedTryBuildOutputBase,
  seedTryBuildRulingFilename,
  seedTryRulingTarget,
  writeSeedTryRecord,
} from "./seed-try-records.js"
import type { Assistant } from "./selection.js"
import type { RoundSettings } from "./settings.js"
import type { Terminal } from "./terminal.js"

export type SeedTryBuildCall = {
  readonly mode: "build"
  readonly seed: string
  readonly verbose?: boolean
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
  readonly now: () => number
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

/** Format the closing build summary for `file-audit build <seed>`. */
export function seedTryBuildSummary(
  record: SeedTryRecord,
  rerun: string,
): string {
  const lines = [
    `Seed try of ${record.seed.name} at ${record.startCommit.slice(0, 6)}:`,
    ...record.chains.map((chain) => {
      const label = `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`
      if (chain.build.status === "built" && chain.build.commit !== null)
        return `${chain.index}. built: ${label} (${chain.build.commit.slice(0, 6)}, ${chain.copy})`
      const session =
        chain.build.sessionId === null
          ? ""
          : `\n   Session: ${chain.build.sessionId}`
      if (chain.build.status === "awaiting-ruling")
        return `${chain.index}. awaiting ruling: ${label}${session}`
      return `${chain.index}. failed: ${label}: ${chain.build.reason ?? "build did not finish"}${session}`
    }),
  ]
  if (record.status !== "finished") lines.push(`Rerun: ${rerun}`)
  return lines.join("\n")
}

/**
 * Execute `file-audit build <seed>`, returning 0 on completion or unanswered
 * ruling and 1 when any build failed.
 */
export async function seedTryBuildStage(
  context: ExecutionContext,
  call: SeedTryBuildCall,
  runtime: AssistantRuntime,
  options: SeedTryStageOptions,
): Promise<number> {
  const { settings, now } = options
  const existing = await readSeedTryRecord(context.evidenceRoot, call.seed)
  if (existing === null || existing.status === "finished")
    await lookupSeedForTry(context.evidenceRoot, call.seed)
  runtime.signal?.throwIfAborted()
  const releases = await options.prepare()
  runtime.signal?.throwIfAborted()

  const installCopy = options.installCopy ?? installWorktreeCopy
  const multiplexer = multiplexedTerminals(options.terminal)

  const result = await runSeedTryBuilds(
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
      ensureCopy: (copyPath, startCommit, reuseExisting) =>
        ensureWorktreeCopy(
          context.repoEduRoot,
          copyPath,
          startCommit,
          reuseExisting,
          installCopy,
          runtime.signal,
        ),
      removeCopy: (copyPath) =>
        removeWorktreeCopy(context.repoEduRoot, copyPath),
      resolveCopyContext: (copyPath) => executionContext(copyPath),
      verifyCommit: verifySeedBuildCommit,
      isCleanWorktree,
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
          span: "build",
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
          terminal: multiplexer.forSlot(`build-${chain.index}`),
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
    },
  )

  options.terminal.write(
    seedTryBuildSummary(
      result.record,
      seedTryRerunCommand(call.seed, call.verbose),
    ),
  )
  return result.outcome === "failed" ? 1 : 0
}
