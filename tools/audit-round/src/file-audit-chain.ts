import { join } from "node:path"
import type { ExecutionContext } from "./context.js"
import type { ModelReleases } from "./feedback.js"
import {
  activeFileAuditChain,
  buildFileAuditRecord,
  type FileAuditRecord,
  type FileAuditRecords,
  type KnownFileAuditSeed,
  lookupKnownSeeds,
} from "./file-audit-records.js"
import {
  type FileTarget,
  fileAuditFolder,
  fileAuditLabel,
} from "./file-target.js"
import { auditorText, openingAuditor } from "./judge.js"
import { type RoundFixer, roundFixer, targetAuditors } from "./phase-runs.js"
import { auditorSetting } from "./queue.js"
import type { FileAuditRoundData } from "./round-data.js"
import { roundDataFilename, writeRoundData } from "./round-data-files.js"
import type { RoundResult } from "./round-setup.js"
import { type Assistant, type AuditorSeat, listedSeat } from "./selection.js"
import {
  fileAuditSeriesEvidence,
  roundCommitKey,
  timestamp,
} from "./series-evidence.js"
import type { Auditor, RoundSettings } from "./settings.js"

/** Everything the chain passes to its round executor for one file round. */
export type FileAuditRoundCall = {
  readonly target: FileTarget
  readonly seat: AuditorSeat
  readonly pool: readonly Auditor[]
  readonly fixer: RoundFixer
  /** Stored seeds naming this file from other records and earlier rounds of this chain. */
  readonly knownSeeds: readonly KnownFileAuditSeed[]
  /** First round number of the chain this round belongs to. */
  readonly chainStart: number
  /** Rule 3 reason that selected this round's auditor, or null on a default opener. */
  readonly decisionReason: string | null
  /** Zero-based count of rounds already completed in this invocation. */
  readonly completed: number
  readonly maximumAutomaticRounds: number
}

export type FileAuditRoundOutcome = {
  readonly round: RoundResult
}

export type FileAuditChainInput = ExecutionContext & {
  readonly target: FileTarget
  readonly settings: RoundSettings
  readonly releases: Record<Assistant, ModelReleases>
  /** Supplies a random default's opener index below the count in deterministic tests. */
  readonly coin?: (count: number) => number
}

export type FileAuditChainDependencies = {
  /** Read this source file's retained file-audit rounds from its evidence folder. */
  readonly readRounds: (
    evidenceRoot: string,
    source: string,
  ) => Promise<readonly FileAuditRoundData[]>
  /** Mark a chain-ending round (such as one capped by maximumAutomaticRounds) in round data. */
  readonly markChainEnded: (
    evidenceRoot: string,
    source: string,
    entry: FileAuditRoundData,
  ) => Promise<void> | void
  /** Read the shared file-audit record file for cross-file seed lookup. */
  readonly readRecords: (evidenceRoot: string) => Promise<FileAuditRecords>
  /** Atomically write this source file's record when its chain ends. */
  readonly writeRecord: (
    evidenceRoot: string,
    source: string,
    record: FileAuditRecord,
  ) => Promise<void>
  /** Read Repo Edu's current HEAD commit SHA for the final record. */
  readonly readHead: (repoEduRoot: string) => Promise<string>
  /** Read the source file's line count for the final record. */
  readonly countLines: (repoEduRoot: string, source: string) => Promise<number>
  /** Read commit timestamps for retained round commits when choosing the opening auditor. */
  readonly readCommitTimes: (
    repoEduRoot: string,
    shas: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>
  /** Allocate and execute one round of the chain, writing its round data and series answer. */
  readonly runRound: (
    call: FileAuditRoundCall,
  ) => Promise<FileAuditRoundOutcome>
  /** Optional message sink for chain ending lines. */
  readonly message?: (text: string) => Promise<void>
}

export type FileAuditChainResult =
  | {
      readonly status: "finished"
      readonly ending: "complete" | "limit"
      readonly rounds: number
      readonly record: FileAuditRecord
      readonly reason: string
    }
  | {
      readonly status: "stopped"
      readonly outcome: "failed" | "awaiting-ruling"
      readonly rounds: number
      readonly round: Exclude<RoundResult, { readonly status: "finished" }>
    }

/** Mark one file-audit round as ending its chain in `<file-label>-rounds.json`. */
export function markFileAuditChainEnded(
  evidenceRoot: string,
  source: string,
  entry: FileAuditRoundData,
): void {
  const path = join(
    fileAuditFolder(evidenceRoot, source),
    roundDataFilename(fileAuditLabel(source), "file"),
  )
  writeRoundData(path, { ...entry, chainEnded: true })
}

/**
 * Run one file target's automatic chain of rounds under `STOP-CONDITIONS.md`
 * using `fileAudit.auditors`. Before each round, look up stored seeds naming
 * the file (excluding the file's own previous finished record and including
 * earlier finished rounds of this chain) and hand them to the audit and vet.
 * When the chain ends (`stop` or `maximumAutomaticRounds`), write the file's
 * record to `plan-evidence/file-audits/records.json`. A chain that stops
 * midway writes no record so a later rerun continues it.
 */
export async function runFileAuditChain(
  input: FileAuditChainInput,
  dependencies: FileAuditChainDependencies,
): Promise<FileAuditChainResult> {
  const { source } = input.target
  const label = fileAuditLabel(source)
  const classAuditors = targetAuditors(input.target, input.settings)
  const pool: readonly AuditorSeat[] = classAuditors.map(listedSeat)
  const poolAuditors = pool.map((seat) =>
    auditorSetting(seat, input.releases, input.settings),
  )
  const fixer = roundFixer(input.target, null, input.settings)
  const coin =
    input.coin ?? ((count: number) => Math.floor(Math.random() * count))
  const settingsOpener = (): AuditorSeat =>
    listedSeat(
      classAuditors[
        input.settings.defaultAuditor === "random"
          ? coin(classAuditors.length)
          : 0
      ],
    )
  const seatFor = (chosen: Auditor): AuditorSeat => {
    const index = poolAuditors.findIndex(
      (auditor) => auditorText(auditor) === auditorText(chosen),
    )
    if (index === -1)
      throw new Error(
        `The series rules chose ${auditorText(chosen)}, which fileAudit.auditors does not hold`,
      )
    return pool[index]
  }

  const initialRounds = await dependencies.readRounds(
    input.evidenceRoot,
    source,
  )
  const active = activeFileAuditChain(initialRounds)
  const chainStart = active.chainStart
  let chainRounds: readonly FileAuditRoundData[] = active.rounds
  let decisionReason: string | null = null
  let seat: AuditorSeat
  if (chainRounds.length > 0) {
    const shas = chainRounds.flatMap((entry) =>
      entry.commits
        .filter((commit) => commit.repository === "repo-edu")
        .map((commit) => commit.sha),
    )
    const times = await dependencies.readCommitTimes(input.repoEduRoot, shas)
    const roundCommitTimes = new Map(
      [...times].map(
        ([sha, committedAt]) =>
          [roundCommitKey("repo-edu", sha), timestamp(committedAt)] as const,
      ),
    )
    const opening = openingAuditor(
      fileAuditSeriesEvidence({ label, rounds: chainRounds, roundCommitTimes }),
      label,
      poolAuditors,
    )
    if (opening !== null) {
      decisionReason = opening.reason
      seat = seatFor(opening.answer)
    } else {
      seat = settingsOpener()
    }
  } else {
    seat = settingsOpener()
  }

  const finishChain = async (
    ending: "complete" | "limit",
    completed: number,
    reason: string,
  ): Promise<FileAuditChainResult> => {
    if (ending === "limit") {
      const last = chainRounds.at(-1)
      if (last !== undefined) {
        await dependencies.markChainEnded(input.evidenceRoot, source, last)
        chainRounds = [
          ...chainRounds.slice(0, -1),
          { ...last, chainEnded: true },
        ]
      }
    }
    const [head, lines] = await Promise.all([
      dependencies.readHead(input.repoEduRoot),
      dependencies.countLines(input.repoEduRoot, source),
    ])
    const record = buildFileAuditRecord({ head, lines, rounds: chainRounds })
    await dependencies.writeRecord(input.evidenceRoot, source, record)
    await dependencies.message?.(
      ending === "limit"
        ? reason
        : `File audit of ${source}: automatic auditor series stopped after ${completed} round${completed === 1 ? "" : "s"}. ${reason}`,
    )
    return {
      status: "finished",
      ending,
      rounds: chainRounds.filter((entry) => entry.status === "finished").length,
      record,
      reason,
    }
  }

  let completed = 0
  for (;;) {
    const records = await dependencies.readRecords(input.evidenceRoot)
    const knownSeeds = lookupKnownSeeds(records, source, chainRounds)
    const { round } = await dependencies.runRound({
      target: input.target,
      seat,
      pool: poolAuditors,
      fixer,
      knownSeeds,
      chainStart,
      decisionReason,
      completed,
      maximumAutomaticRounds: input.settings.maximumAutomaticRounds,
    })
    completed += 1
    if (round.status !== "finished") {
      await dependencies.message?.(
        round.status === "failed"
          ? `File audit of ${source}: chain stopped because this round failed.`
          : `File audit of ${source}: chain stopped because this round required your ruling.`,
      )
      return {
        status: "stopped",
        outcome: round.status,
        rounds: completed,
        round,
      }
    }
    const latestRounds = await dependencies.readRounds(
      input.evidenceRoot,
      source,
    )
    chainRounds = latestRounds
      .filter((entry) => (entry.chainStart ?? 1) === chainStart)
      .toSorted((left, right) => left.round - right.round)
    const decision = round.decision
    if (decision === null)
      throw new Error(
        `File audit of ${source} finished without a series answer`,
      )
    if (decision.answer === "settle" || decision.answer === "ready")
      throw new Error(
        `File audit of ${source} returned the plan-only ${decision.answer} answer`,
      )
    if (decision.answer === "stop")
      return finishChain("complete", completed, decision.reason)
    if (completed >= input.settings.maximumAutomaticRounds)
      return finishChain(
        "limit",
        completed,
        `File audit of ${source}: automatic auditor series reached its maximum of ${input.settings.maximumAutomaticRounds} round${input.settings.maximumAutomaticRounds === 1 ? "" : "s"}.`,
      )
    seat = seatFor(decision.answer)
    decisionReason = decision.reason
  }
}
