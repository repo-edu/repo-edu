import type { AppError } from "@repo-edu/application-contract"
import type {
  AnalysisBlameConfig,
  AnalysisCommit,
  AnalysisConfig,
  FileBlame,
} from "@repo-edu/domain/analysis"
import type { GitCommandPort } from "@repo-edu/host-runtime-contract"
import {
  checkRepositoryFolder,
  runGit,
} from "../repository-workflows/git-helpers.js"
import { parseBlameOutput } from "./blame-parser.js"
import { LOG_PRETTY_FORMAT, parseLogOutput } from "./log-parser.js"

const REPOSITORY_AUTHORS_LOG_FORMAT = "%H%x00%ct%x00%aN%x00%aE"

// Copy-move flag mapping (Python parity):
// 0 = no detection, 1 = -M, 2 = -C, 3 = -C -C, 4 = -C -C -C
const BLAME_COPY_MOVE_FLAGS: Record<number, readonly string[]> = {
  0: [],
  1: ["-M"],
  2: ["-C"],
  3: ["-C", "-C"],
  4: ["-C", "-C", "-C"],
}

export type SnapshotTreeEntry = {
  path: string
  size: number
}

export type RepositoryAuthorCommit = {
  sha: string
  timestamp: number
  authorName: string
  authorEmail: string
}

export type AnalysisHistoryReadOptions = Pick<
  AnalysisConfig,
  "since" | "until" | "whitespace"
>

export type AnalysisBlameReadOptions = Pick<
  AnalysisBlameConfig,
  "copyMove" | "whitespace"
>

export type AnalysisGitReader = {
  ensureRepositoryTop(signal?: AbortSignal): Promise<void>
  resolveCommitRef(ref: string, signal?: AbortSignal): Promise<string>
  resolveHead(signal?: AbortSignal): Promise<string>
  findCommitUntil(until: string, signal?: AbortSignal): Promise<string | null>
  readRepositoryAuthors(
    snapshotCommitOid: string,
    signal?: AbortSignal,
  ): Promise<RepositoryAuthorCommit[]>
  listSnapshotFiles(
    commitOid: string,
    signal?: AbortSignal,
  ): Promise<SnapshotTreeEntry[]>
  readRepoWideHistory(
    commitOid: string,
    options: AnalysisHistoryReadOptions,
    signal?: AbortSignal,
  ): Promise<AnalysisCommit[]>
  readFileHistory(
    commitOid: string,
    filePath: string,
    options: AnalysisHistoryReadOptions,
    signal?: AbortSignal,
  ): Promise<AnalysisCommit[]>
  readFileBlame(
    commitOid: string,
    repoPath: string,
    displayPath: string,
    options: AnalysisBlameReadOptions,
    signal?: AbortSignal,
  ): Promise<FileBlame>
}

function gitReadError(operation: string, message: string): AppError {
  return {
    type: "provider",
    message,
    provider: "git",
    operation,
    retryable: false,
  }
}

// Git fills in the current local time for a bare date. Include both
// endpoints of the selected days in the snapshot and both histories.
export function gitDateArgs({
  since,
  until,
}: Pick<AnalysisConfig, "since" | "until">): string[] {
  const args: string[] = []
  if (since) args.push(`--since=${since} 00:00:00`)
  if (until) args.push(`--until=${until} 23:59:59`)
  return args
}

export function buildRepoWideLogArgs(
  commitOid: string,
  config: AnalysisHistoryReadOptions,
): string[] {
  const args = [
    "--no-replace-objects",
    `--attr-source=${commitOid}`,
    "-c",
    "core.ignoreCase=false",
    "-c",
    "log.showSignature=false",
    "log",
    "--root",
    "-M",
    "--encoding=UTF-8",
    "--ignore-submodules=none",
    ...gitDateArgs(config),
  ]
  if (!config.whitespace) args.push("-w")
  args.push(
    commitOid,
    "--numstat",
    "-z",
    `--pretty=format:${LOG_PRETTY_FORMAT}`,
  )
  return args
}

export function buildPerFileLogArgs(
  commitOid: string,
  filePath: string,
  config: AnalysisHistoryReadOptions,
): string[] {
  const args = [
    "--no-replace-objects",
    "--literal-pathspecs",
    `--attr-source=${commitOid}`,
    "-c",
    "core.ignoreCase=false",
    "-c",
    "core.precomposeUnicode=false",
    "-c",
    "diff.ignoreSubmodules=none",
    "-c",
    "log.showSignature=false",
    "log",
    "--root",
    "-M",
    "--encoding=UTF-8",
    ...gitDateArgs(config),
  ]
  if (!config.whitespace) args.push("-w")
  args.push(
    commitOid,
    "--follow",
    "--numstat",
    "-z",
    `--pretty=format:${LOG_PRETTY_FORMAT}`,
    "--",
    filePath,
  )
  return args
}

export function buildBlameArgs(
  commitOid: string,
  filePath: string,
  config: AnalysisBlameReadOptions,
): string[] {
  const args = [
    "--no-replace-objects",
    "-c",
    "core.precomposeUnicode=false",
    "blame",
    "--follow",
    "--porcelain",
    "--encoding=UTF-8",
    "--no-textconv",
    "--ignore-revs-file=",
  ]
  const copyMoveLevel = config.copyMove ?? 1
  const flags = BLAME_COPY_MOVE_FLAGS[copyMoveLevel] ?? BLAME_COPY_MOVE_FLAGS[1]
  args.push(...flags)
  if (!config.whitespace) args.push("-w")
  args.push(commitOid, "--", filePath)
  return args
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

function parseSnapshotTreeOutput(stdout: string): SnapshotTreeEntry[] {
  const entries: SnapshotTreeEntry[] = []
  // With -z Git leaves the path after the first tab unquoted.
  for (const record of stdout.split("\0")) {
    const tabIndex = record.indexOf("\t")
    if (tabIndex === -1) continue
    const metaParts = record.slice(0, tabIndex).split(/\s+/)
    const path = record.slice(tabIndex + 1)
    if (metaParts[1] !== "blob") continue
    const size = Number.parseInt(metaParts[3], 10)
    entries.push({ path, size: Number.isNaN(size) ? 0 : size })
  }
  return entries
}

export function createAnalysisGitReader(
  gitCommand: GitCommandPort,
  repoRoot: string,
): AnalysisGitReader {
  return {
    async ensureRepositoryTop(signal?: AbortSignal): Promise<void> {
      const check = await checkRepositoryFolder(gitCommand, repoRoot, signal)
      if (!check.ok) {
        throw gitReadError(
          "rev-parse",
          `'${repoRoot}' is not a git repository top folder: ${check.detail}`,
        )
      }
    },

    async resolveCommitRef(ref: string, signal?: AbortSignal): Promise<string> {
      const result = await runGit(gitCommand, "read", {
        args: [
          "--no-replace-objects",
          "rev-parse",
          "--verify",
          `${ref}^{commit}`,
        ],
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "rev-parse",
          `Failed to resolve commit '${ref}': ${result.detail}`,
        )
      }
      const resolvedOid = result.stdout.trim()
      if (resolvedOid.length === 0) {
        throw gitReadError(
          "rev-parse",
          `Failed to resolve commit '${ref}': git returned an empty oid.`,
        )
      }
      return resolvedOid
    },

    async resolveHead(signal?: AbortSignal): Promise<string> {
      const result = await runGit(gitCommand, "read", {
        args: ["--no-replace-objects", "rev-parse", "HEAD"],
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "rev-parse",
          `Failed to resolve repository HEAD: ${result.detail}`,
        )
      }
      const headOid = result.stdout.trim()
      if (headOid.length === 0) {
        throw gitReadError(
          "rev-parse",
          "Failed to resolve repository HEAD: git returned an empty oid.",
        )
      }
      return headOid
    },

    async findCommitUntil(
      until: string,
      signal?: AbortSignal,
    ): Promise<string | null> {
      const result = await runGit(gitCommand, "read", {
        args: [
          "--no-replace-objects",
          "rev-list",
          "-1",
          ...gitDateArgs({ until }),
          "HEAD",
        ],
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "rev-list",
          `Failed to resolve commit on or before '${until}': ${result.detail}`,
        )
      }
      const oid = result.stdout.trim()
      return oid.length > 0 ? oid : null
    },

    async readRepositoryAuthors(
      snapshotCommitOid: string,
      signal?: AbortSignal,
    ): Promise<RepositoryAuthorCommit[]> {
      const result = await runGit(gitCommand, "read", {
        args: [
          "--no-replace-objects",
          "-c",
          "log.showSignature=false",
          "log",
          "--branches",
          "--tags",
          "--remotes",
          "--encoding=UTF-8",
          "-z",
          `--pretty=format:${REPOSITORY_AUTHORS_LOG_FORMAT}`,
          "HEAD",
          snapshotCommitOid,
          "--",
        ],
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "log",
          `Repository author git log failed: ${result.detail}`,
        )
      }
      return parseRepositoryAuthorsLogOutput(result.stdout)
    },

    async listSnapshotFiles(
      commitOid: string,
      signal?: AbortSignal,
    ): Promise<SnapshotTreeEntry[]> {
      const result = await runGit(gitCommand, "read", {
        args: [
          "--no-replace-objects",
          "ls-tree",
          "-r",
          "-l",
          "-z",
          "--full-name",
          commitOid,
        ],
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "ls-tree",
          `Failed to list tree for ${commitOid}: ${result.detail}`,
        )
      }
      return parseSnapshotTreeOutput(result.stdout)
    },

    async readRepoWideHistory(
      commitOid: string,
      options: AnalysisHistoryReadOptions,
      signal?: AbortSignal,
    ): Promise<AnalysisCommit[]> {
      const result = await runGit(gitCommand, "read", {
        args: buildRepoWideLogArgs(commitOid, options),
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError("log", `Repo-wide git log failed: ${result.detail}`)
      }
      return parseLogOutput(result.stdout)
    },

    async readFileHistory(
      commitOid: string,
      filePath: string,
      options: AnalysisHistoryReadOptions,
      signal?: AbortSignal,
    ): Promise<AnalysisCommit[]> {
      const result = await runGit(gitCommand, "read", {
        args: buildPerFileLogArgs(commitOid, filePath, options),
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "log",
          `git log failed for '${filePath}': ${result.detail}`,
        )
      }
      return parseLogOutput(result.stdout)
    },

    async readFileBlame(
      commitOid: string,
      repoPath: string,
      displayPath: string,
      options: AnalysisBlameReadOptions,
      signal?: AbortSignal,
    ): Promise<FileBlame> {
      const result = await runGit(gitCommand, "read", {
        args: buildBlameArgs(commitOid, repoPath, options),
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "blame",
          `git blame failed for '${repoPath}': ${result.detail}`,
        )
      }
      return parseBlameOutput(displayPath, result.stdout)
    },
  }
}
