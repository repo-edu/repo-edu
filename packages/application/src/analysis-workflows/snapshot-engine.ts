import type { AppError, DiagnosticOutput } from "@repo-edu/application-contract"
import type { GitCommandPort } from "@repo-edu/host-runtime-contract"
import { gitDateArgs } from "./analysis-scope.js"

const FULL_COMMIT_OID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

// ---------------------------------------------------------------------------
// Git helper commands
// ---------------------------------------------------------------------------

/**
 * Resolves the commit OID to use as the analysis snapshot head.
 *
 * Priority:
 * 1. Explicit `asOfCommit` — validate it resolves in the repo.
 * 2. `config.until` — find the top commit at or before that date.
 * 3. Repository HEAD.
 */
export async function resolveSnapshotHead(
  gitCommand: GitCommandPort,
  repoRoot: string,
  asOfCommit: string | undefined,
  until: string | undefined,
  signal: AbortSignal | undefined,
  onOutput?: (event: DiagnosticOutput) => void,
): Promise<string> {
  if (asOfCommit) {
    const result = await gitCommand.run({
      args: ["rev-parse", "--verify", `${asOfCommit}^{commit}`],
      cwd: repoRoot,
      signal,
    })
    if (result.exitCode !== 0) {
      throw {
        type: "validation",
        message: `asOfCommit '${asOfCommit}' does not resolve to a valid commit.`,
        issues: [
          {
            path: "asOfCommit",
            message: result.stderr.trim() || "Invalid commit reference",
          },
        ],
      } satisfies AppError
    }
    const resolvedOid = result.stdout.trim()
    if (resolvedOid.length === 0) {
      throw {
        type: "validation",
        message: `asOfCommit '${asOfCommit}' does not resolve to a valid commit.`,
        issues: [
          {
            path: "asOfCommit",
            message: "Git returned an empty commit oid.",
          },
        ],
      } satisfies AppError
    }
    return resolvedOid
  }

  if (until) {
    const result = await gitCommand.run({
      args: ["rev-list", "-1", ...gitDateArgs({ until }), "HEAD"],
      cwd: repoRoot,
      signal,
    })
    if (result.exitCode === 0 && result.stdout.trim().length > 0) {
      return result.stdout.trim()
    }
    // Fallback to HEAD with diagnostic
    onOutput?.({
      channel: "warn",
      message: `No commits found before ${until}, using repository HEAD.`,
    })
  }

  const result = await gitCommand.run({
    args: ["rev-parse", "HEAD"],
    cwd: repoRoot,
    signal,
  })
  if (result.exitCode !== 0) {
    throw {
      type: "provider",
      message: `Failed to resolve repository HEAD: ${result.stderr.trim()}`,
      provider: "git",
      operation: "rev-parse",
      retryable: false,
    } satisfies AppError
  }
  const headOid = result.stdout.trim()
  if (headOid.length === 0) {
    throw {
      type: "provider",
      message: "Failed to resolve repository HEAD: git returned an empty oid.",
      provider: "git",
      operation: "rev-parse",
      retryable: false,
    } satisfies AppError
  }
  return headOid
}

export async function verifySnapshotCommitOid(
  gitCommand: GitCommandPort,
  repoRoot: string,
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

  const result = await gitCommand.run({
    args: ["rev-parse", "--verify", `${snapshotCommitOid}^{commit}`],
    cwd: repoRoot,
    signal,
  })
  if (result.exitCode !== 0) {
    throw {
      type: "validation",
      message: `snapshotCommitOid '${snapshotCommitOid}' does not resolve to a valid commit.`,
      issues: [
        {
          path: "snapshotCommitOid",
          message: result.stderr.trim() || "Invalid commit reference",
        },
      ],
    } satisfies AppError
  }
  const resolvedOid = result.stdout.trim()
  if (resolvedOid.length === 0 || resolvedOid !== snapshotCommitOid) {
    throw {
      type: "validation",
      message: `snapshotCommitOid '${snapshotCommitOid}' does not resolve to a valid commit.`,
      issues: [
        {
          path: "snapshotCommitOid",
          message:
            resolvedOid.length === 0
              ? "Git returned an empty commit oid."
              : "Refs, annotated tag object ids and abbreviated object ids are not accepted.",
        },
      ],
    } satisfies AppError
  }
  return resolvedOid
}
