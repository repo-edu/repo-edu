import { createHash } from "node:crypto"
import type {
  AnalysisReadRepositoryAuthorsInput,
  AnalysisReadRepositoryAuthorsResult,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import type { GitAuthorIdentity } from "@repo-edu/domain/analysis"
import {
  buildPersonDbIdentityKey,
  createPersonDbFromLog,
} from "@repo-edu/domain/analysis"
import { normalizeProviderError, throwIfAborted } from "../workflow-helpers.js"
import {
  createAnalysisGitReader,
  type RepositoryAuthorCommit,
} from "./git-reader.js"
import type { AnalysisWorkflowPorts } from "./ports.js"
import { resolveAnalysisRepoRoot } from "./repo-root.js"
import { verifySnapshotCommitOid } from "./snapshot-engine.js"

function orderRepositoryAuthorCommits(
  commits: readonly RepositoryAuthorCommit[],
): RepositoryAuthorCommit[] {
  return [...commits].sort((left, right) =>
    left.timestamp !== right.timestamp
      ? left.timestamp - right.timestamp
      : left.sha < right.sha
        ? -1
        : left.sha > right.sha
          ? 1
          : 0,
  )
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
        const gitReader = createAnalysisGitReader(ports.gitCommand, repoRoot)

        throwIfAborted(options?.signal)
        await gitReader.ensureRepositoryTop(options?.signal)

        throwIfAborted(options?.signal)
        const snapshotCommitOid = await verifySnapshotCommitOid(
          gitReader,
          input.snapshotCommitOid,
          options?.signal,
        )

        throwIfAborted(options?.signal)
        const rawAuthorCommits = await gitReader.readRepositoryAuthors(
          snapshotCommitOid,
          options?.signal,
        )

        const orderedCommits = orderRepositoryAuthorCommits(rawAuthorCommits)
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
