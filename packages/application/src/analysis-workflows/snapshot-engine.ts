import type { AppError, DiagnosticOutput } from "@repo-edu/application-contract"
import {
  compareCalendarDays,
  getLocalCalendarDay,
  parseCalendarDay,
} from "@repo-edu/domain/analysis"
import { throwIfAborted } from "../workflow-helpers.js"
import type { AnalysisGitReader } from "./git-reader.js"
import { validationError } from "./repo-root.js"

const FULL_COMMIT_OID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/**
 * Resolves the commit OID to use as the analysis snapshot head.
 *
 * Priority:
 * 1. Explicit `asOfCommit` — resolve it in the repo.
 * 2. `until` — find the top commit at or before that date.
 * 3. Repository HEAD.
 */
export async function resolveSnapshotHead(
  gitReader: AnalysisGitReader,
  asOfCommit: string | undefined,
  until: string | undefined,
  signal: AbortSignal | undefined,
  onOutput?: (event: DiagnosticOutput) => void,
): Promise<string> {
  if (asOfCommit) {
    return await gitReader.resolveCommitRef(asOfCommit, signal)
  }

  if (until !== undefined) {
    const untilDay = parseCalendarDay(until)
    if (untilDay === null) {
      throw validationError("Must be a valid YYYY-MM-DD date", "until")
    }
    const commits = await gitReader.readHeadCommitTimestamps(signal)
    for (const commit of commits) {
      if (
        compareCalendarDays(getLocalCalendarDay(commit.timestamp), untilDay) <=
        0
      ) {
        return commit.sha
      }
    }
    // Fallback to HEAD with diagnostic when no commit qualifies.
    onOutput?.({
      channel: "warn",
      message: `No commits found before ${until}, using repository HEAD.`,
    })
  }

  throwIfAborted(signal)
  return await gitReader.resolveCommitRef("HEAD", signal)
}

export async function verifySnapshotCommitOid(
  gitReader: AnalysisGitReader,
  snapshotCommitOid: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  if (!FULL_COMMIT_OID_PATTERN.test(snapshotCommitOid)) {
    throw {
      type: "validation",
      message:
        "snapshotCommitOid must be a full lowercase commit OID, not a ref.",
      issues: [
        {
          path: "snapshotCommitOid",
          message:
            "Expected a 40- or 64-character lowercase hexadecimal commit OID.",
        },
      ],
    } satisfies AppError
  }

  const resolvedOid = await gitReader.resolveCommitRef(
    snapshotCommitOid,
    signal,
  )
  if (resolvedOid !== snapshotCommitOid) {
    throw {
      type: "validation",
      message: `snapshotCommitOid '${snapshotCommitOid}' does not resolve to a valid commit.`,
      issues: [
        {
          path: "snapshotCommitOid",
          message:
            "Refs, annotated tag object ids and abbreviated object ids are not accepted.",
        },
      ],
    } satisfies AppError
  }
  return resolvedOid
}
