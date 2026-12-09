import type { ExecutionContext } from "./context.js"
import {
  buildFileAuditRecord,
  type FileAuditRecord,
  type FileAuditRecords,
  type KnownFileAuditSeed,
  lookupKnownSeeds,
} from "./file-audit-records.js"
import type { FileTarget } from "./file-target.js"
import { type RoundFixer, roundFixer, targetAuditors } from "./phase-runs.js"
import type { FileAuditRoundEntry } from "./round-data.js"
import type { RoundFinding } from "./round-data-findings.js"
import type { RoundResult } from "./round-setup.js"
import type { Auditor, RoundSettings } from "./settings.js"

/** Everything the file-audit runner passes to its round executor for one file round. */
export type FileAuditRoundCall = {
  readonly target: FileTarget
  readonly auditors: readonly Auditor[]
  readonly fixer: RoundFixer
  /** Stored seeds naming this file from other files' records. */
  readonly knownSeeds: readonly KnownFileAuditSeed[]
}

export type FileAuditRoundOutcome = {
  readonly round: RoundResult
}

/** One finding applied by a direct fix commit, for the direct-fix notice. */
export type AppliedFileAuditFinding = {
  readonly tier: RoundFinding["tier"]
  readonly title: string
}

export type FileAuditInput = ExecutionContext & {
  readonly target: FileTarget
  readonly settings: RoundSettings
}

export type FileAuditDependencies = {
  /** Read the shared file-audit record file for cross-file seed lookup. */
  readonly readRecords: (evidenceRoot: string) => Promise<FileAuditRecords>
  /** Read this source file's round data so per-auditor counts come from the finished round. */
  readonly readRounds: (
    evidenceRoot: string,
    source: string,
  ) => Promise<readonly FileAuditRoundEntry[]>
  /** Atomically write this source file's record when its round finishes. */
  readonly writeRecord: (
    evidenceRoot: string,
    source: string,
    record: FileAuditRecord,
  ) => Promise<void>
  /** Read Repo Edu's current HEAD commit SHA for the final record. */
  readonly readHead: (repoEduRoot: string) => Promise<string>
  /** Read the source file's line count for the final record. */
  readonly countLines: (repoEduRoot: string, source: string) => Promise<number>
  /** Allocate and execute one file-audit round, continuing a stopped one when kept. */
  readonly runRound: (
    call: FileAuditRoundCall,
  ) => Promise<FileAuditRoundOutcome>
}

export type FileAuditResult =
  | {
      readonly status: "finished"
      readonly record: FileAuditRecord
      readonly appliedFindings: readonly AppliedFileAuditFinding[]
    }
  | {
      readonly status: "stopped"
      readonly outcome: "failed" | "awaiting-ruling"
      readonly round: Exclude<RoundResult, { readonly status: "finished" }>
    }

/** Extract each finding applied by the fix, with its final tier and title. */
export function appliedFileAuditFindings(
  findings: readonly RoundFinding[],
): readonly AppliedFileAuditFinding[] {
  return findings
    .filter(
      (finding) =>
        finding.outcome === "kept" || finding.outcome === "unmatched",
    )
    .map((finding) => ({
      tier: finding.finalTier ?? finding.tier,
      title: finding.title,
    }))
}

/**
 * Run one file target's single-round audit. Look up stored seeds naming the
 * file from other files' records (excluding the file's own previous record so
 * a named re-read starts fresh) and hand them to the audit and vet. When the
 * round finishes, write the file's record to `plan-evidence/file-audits/records.json`.
 * A stopped round writes no record so a later rerun continues it.
 */
export async function runFileAudit(
  input: FileAuditInput,
  dependencies: FileAuditDependencies,
): Promise<FileAuditResult> {
  const { source } = input.target
  const auditors = targetAuditors(input.target, input.settings)
  const fixer = roundFixer(input.target, null, input.settings)
  const records = await dependencies.readRecords(input.evidenceRoot)
  const knownSeeds = lookupKnownSeeds(records, source)
  const { round } = await dependencies.runRound({
    target: input.target,
    auditors,
    fixer,
    knownSeeds,
  })
  if (round.status !== "finished") {
    return {
      status: "stopped",
      outcome: round.status,
      round,
    }
  }
  const [head, lines, roundEntries] = await Promise.all([
    dependencies.readHead(input.repoEduRoot),
    dependencies.countLines(input.repoEduRoot, source),
    dependencies.readRounds(input.evidenceRoot, source),
  ])
  const record = buildFileAuditRecord({
    head,
    lines,
    commits: round.commits,
    findings: round.account.findings,
    roundEntries,
  })
  await dependencies.writeRecord(input.evidenceRoot, source, record)
  return {
    status: "finished",
    record,
    appliedFindings: appliedFileAuditFindings(round.account.findings),
  }
}
