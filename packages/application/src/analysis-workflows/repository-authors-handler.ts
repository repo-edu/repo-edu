import { createHash } from "node:crypto"
import type {
  AnalysisReadRepositoryAuthorsInput,
  AnalysisReadRepositoryAuthorsResult,
  AppError,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import type { GitAuthorIdentity } from "@repo-edu/domain/analysis"
import {
  buildPersonDbIdentityKey,
  createPersonDbFromLog,
} from "@repo-edu/domain/analysis"
import { normalizeProviderError, throwIfAborted } from "../workflow-helpers.js"
import type { AnalysisWorkflowPorts } from "./ports.js"
import { resolveAnalysisRepoRoot } from "./repo-root.js"
import { verifySnapshotCommitOid } from "./snapshot-engine.js"

const REPOSITORY_AUTHORS_LOG_FORMAT = "%H%x00%ct%x00%aN%x00%aE"

type RepositoryAuthorCommit = {
  sha: string
  timestamp: number
  authorName: string
  authorEmail: string
}

function buildRepositoryAuthorsLogArgs(snapshotCommitOid: string): string[] {
  return [
    "log",
    "--branches",
    "--tags",
    "--remotes",
    "-z",
    `--pretty=format:${REPOSITORY_AUTHORS_LOG_FORMAT}`,
    "HEAD",
    snapshotCommitOid,
    "--",
  ]
}

function parseRepositoryAuthorsLogOutput(
  stdout: string,
): RepositoryAuthorCommit[] {
  if (stdout.length === 0) return []
  const fields = stdout.split("\0")
  const commits: RepositoryAuthorCommit[] = []
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const sha = fields[index]
    const timestamp = Number.parseInt(fields[index + 1], 10)
    const authorName = fields[index + 2]
    const authorEmail = fields[index + 3]
    if (!sha || Number.isNaN(timestamp)) continue
    commits.push({ sha, timestamp, authorName, authorEmail })
  }
  return commits
}

function orderRepositoryAuthorCommits(
  commits: readonly RepositoryAuthorCommit[],
): RepositoryAuthorCommit[] {
  const ordered = [...commits].sort((left, right) =>
    left.timestamp !== right.timestamp
      ? left.timestamp - right.timestamp
      : left.sha < right.sha
        ? -1
        : left.sha > right.sha
          ? 1
          : 0,
  )
  const unique: RepositoryAuthorCommit[] = []
  let previousSha: string | undefined
  for (const commit of ordered) {
    if (commit.sha === previousSha) continue
    previousSha = commit.sha
    unique.push(commit)
  }
  return unique
}

function computeRepositoryAuthorsChecksum(
  orderedCommits: readonly RepositoryAuthorCommit[],
): string {
  const hash = createHash("sha256")
  for (const commit of orderedCommits) {
    hash.update(commit.sha)
    hash.update("\0")
    hash.update(commit.authorName)
    hash.update("\0")
    hash.update(commit.authorEmail)
    hash.update("\0")
  }
  return hash.digest("hex")
}

export function createAnalysisRepositoryAuthorsHandler(
  ports: AnalysisWorkflowPorts,
): Pick<
  WorkflowHandlerMap<"analysis.readRepositoryAuthors">,
  "analysis.readRepositoryAuthors"
> {
  return {
    "analysis.readRepositoryAuthors": async (
      input: AnalysisReadRepositoryAuthorsInput,
      options?: WorkflowCallOptions<never, never>,
    ): Promise<AnalysisReadRepositoryAuthorsResult> => {
      try {
        throwIfAborted(options?.signal)
        const repoRoot = resolveAnalysisRepoRoot(input)

        throwIfAborted(options?.signal)
        const gitCheckResult = await ports.gitCommand.run({
          args: ["rev-parse", "--git-dir"],
          cwd: repoRoot,
          signal: options?.signal,
        })
        if (gitCheckResult.exitCode !== 0) {
          throw {
            type: "provider",
            message: `'${repoRoot}' is not a git repository.`,
            provider: "git",
            operation: "rev-parse",
            retryable: false,
          } satisfies AppError
        }

        throwIfAborted(options?.signal)
        const snapshotCommitOid = await verifySnapshotCommitOid(
          ports.gitCommand,
          repoRoot,
          input.snapshotCommitOid,
          options?.signal,
        )

        throwIfAborted(options?.signal)
        const logResult = await ports.gitCommand.run({
          args: buildRepositoryAuthorsLogArgs(snapshotCommitOid),
          cwd: repoRoot,
          signal: options?.signal,
        })
        if (logResult.exitCode !== 0) {
          throw {
            type: "provider",
            message: `Repository author git log failed: ${logResult.stderr.trim()}`,
            provider: "git",
            operation: "log",
            retryable: false,
          } satisfies AppError
        }

        const orderedCommits = orderRepositoryAuthorCommits(
          parseRepositoryAuthorsLogOutput(logResult.stdout),
        )
        const checksum = computeRepositoryAuthorsChecksum(orderedCommits)

        const identitiesByKey = new Map<string, GitAuthorIdentity>()
        const commitCounts = new Map<string, number>()

        for (const commit of orderedCommits) {
          const key = buildPersonDbIdentityKey(
            commit.authorName,
            commit.authorEmail,
          )
          if (!identitiesByKey.has(key)) {
            identitiesByKey.set(key, {
              name: commit.authorName,
              email: commit.authorEmail,
            })
          }
          commitCounts.set(key, (commitCounts.get(key) ?? 0) + 1)
        }

        const personDbBaseline = createPersonDbFromLog(
          [...identitiesByKey.values()],
          commitCounts,
        )

        return {
          personDbBaseline,
          checksum,
        }
      } catch (error) {
        if (typeof error === "object" && error !== null && "type" in error) {
          throw error
        }
        throw normalizeProviderError(
          error,
          "git",
          "analysis.readRepositoryAuthors",
        )
      }
    },
  }
}
