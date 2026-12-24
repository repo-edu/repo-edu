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
import {
  decodeStrictUtf8Path,
  LOG_PRETTY_FORMAT,
  parseLogOutput,
  splitNullBytes,
} from "./log-parser.js"

const REPOSITORY_AUTHORS_LOG_FORMAT = "%H%x00%ct%x00%aN%x00%aE"
const FULL_COMMIT_OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const COMMIT_TIMESTAMP_LINE_RE = /^(\d+) ([0-9a-f]{40}|[0-9a-f]{64})$/
const WHOLE_NUMBER_RE = /^\d+$/
const LS_TREE_META_RE =
  /^([0-7]{6}) (blob|tree|commit) ([0-9a-f]{40}|[0-9a-f]{64}) +(\d+|-)$/
const BASE64_BODY_RE = /^[A-Za-z0-9+/]*={0,2}$/

const strictUtf8Decoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
})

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

export type CommitTimestampRecord = {
  sha: string
  timestamp: number
}

export type AnalysisHistoryReadOptions = Pick<AnalysisConfig, "whitespace">

export type AnalysisBlameReadOptions = Pick<
  AnalysisBlameConfig,
  "copyMove" | "whitespace"
>

export type AnalysisGitReader = {
  ensureRepositoryTop(signal?: AbortSignal): Promise<void>
  resolveCommitRef(ref: string, signal?: AbortSignal): Promise<string>
  resolveHead(signal?: AbortSignal): Promise<string>
  readHeadCommitTimestamps(
    signal?: AbortSignal,
  ): Promise<CommitTimestampRecord[]>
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
  ]
  if (!config.whitespace) args.push("-w")
  args.push(
    commitOid,
    "--numstat",
    "-z",
    `--pretty=format:${LOG_PRETTY_FORMAT}`,
    "--",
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function decodeBase64Stdout(stdout: string): Uint8Array {
  if (stdout.length === 0) return new Uint8Array(0)
  if (stdout.length % 4 !== 0 || !BASE64_BODY_RE.test(stdout)) {
    throw new Error("Git output is not valid base64.")
  }
  return Buffer.from(stdout, "base64")
}

function parseWholeNumber(value: string, label: string): number {
  if (!WHOLE_NUMBER_RE.test(value)) {
    throw new Error(`Invalid ${label} '${value}'.`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Out-of-range ${label} '${value}'.`)
  }
  return parsed
}

function parseCommitTimestampOutput(stdout: string): CommitTimestampRecord[] {
  if (stdout.length === 0) return []
  const body = stdout.replace(/\r?\n$/, "")
  if (body.length === 0) {
    throw new Error("Unexpected empty line in git rev-list output.")
  }
  const lines = body.split(/\r?\n/)
  const records: CommitTimestampRecord[] = []
  for (const line of lines) {
    const match = COMMIT_TIMESTAMP_LINE_RE.exec(line)
    if (!match) {
      throw new Error(`Malformed git rev-list record '${line}'.`)
    }
    const timestamp = parseWholeNumber(match[1], "commit timestamp")
    records.push({ timestamp, sha: match[2] })
  }
  return records
}

function parseRepositoryAuthorsLogOutput(
  stdout: string,
): RepositoryAuthorCommit[] {
  if (stdout.length === 0) return []
  const fields = stdout.split("\0")
  if (fields.length % 4 !== 0) {
    throw new Error(
      `Expected groups of 4 fields, found ${fields.length} fields.`,
    )
  }
  const commits: RepositoryAuthorCommit[] = []
  for (let index = 0; index < fields.length; index += 4) {
    const sha = fields[index]
    if (!FULL_COMMIT_OID_RE.test(sha)) {
      throw new Error(`Invalid commit OID '${sha}'.`)
    }
    const timestamp = parseWholeNumber(fields[index + 1], "commit timestamp")
    const authorName = fields[index + 2]
    const authorEmail = fields[index + 3]
    commits.push({ sha, timestamp, authorName, authorEmail })
  }
  return commits
}

function parseSnapshotTreeOutput(stdout: Uint8Array): SnapshotTreeEntry[] {
  if (stdout.length === 0) return []
  const records = splitNullBytes(stdout)
  if (records[records.length - 1].length !== 0) {
    throw new Error("Missing trailing NUL terminator in git ls-tree output.")
  }
  const entries: SnapshotTreeEntry[] = []
  // With -z Git leaves the path after the first tab unquoted.
  for (let index = 0; index < records.length - 1; index++) {
    const record = records[index]
    if (record.length === 0) {
      throw new Error("Empty record in git ls-tree output.")
    }
    const tabIndex = record.indexOf(0x09)
    if (tabIndex === -1) {
      throw new Error("Missing tab separator in git ls-tree record.")
    }
    let meta: string
    try {
      meta = strictUtf8Decoder.decode(record.subarray(0, tabIndex))
    } catch {
      throw new Error("Invalid UTF-8 in git ls-tree record metadata.")
    }
    const match = LS_TREE_META_RE.exec(meta)
    if (!match) {
      throw new Error(`Malformed git ls-tree metadata '${meta}'.`)
    }
    const pathBytes = record.subarray(tabIndex + 1)
    if (pathBytes.length === 0) {
      throw new Error("Empty path in git ls-tree record.")
    }
    const path = decodeStrictUtf8Path(pathBytes)
    const [, , type, , sizeText] = match
    if (type !== "blob") {
      if (sizeText !== "-") {
        throw new Error(
          `Expected '-' size for git ls-tree ${type} entry '${path}', found '${sizeText}'.`,
        )
      }
      continue
    }
    const size = parseWholeNumber(sizeText, "blob size")
    entries.push({ path, size })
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

    async readHeadCommitTimestamps(
      signal?: AbortSignal,
    ): Promise<CommitTimestampRecord[]> {
      const result = await runGit(gitCommand, "read", {
        args: ["--no-replace-objects", "rev-list", "--timestamp", "HEAD", "--"],
        folder: repoRoot,
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "rev-list",
          `Failed to read commit timestamps from HEAD: ${result.detail}`,
        )
      }
      try {
        return parseCommitTimestampOutput(result.stdout)
      } catch (error) {
        throw gitReadError(
          "rev-list",
          `Commit timestamp lookup returned an unreadable record: ${errorMessage(error)}`,
        )
      }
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
      try {
        return parseRepositoryAuthorsLogOutput(result.stdout)
      } catch (error) {
        throw gitReadError(
          "log",
          `Repository author git log returned an unreadable record: ${errorMessage(error)}`,
        )
      }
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
        stdoutEncoding: "base64",
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "ls-tree",
          `Failed to list tree for ${commitOid}: ${result.detail}`,
        )
      }
      try {
        return parseSnapshotTreeOutput(decodeBase64Stdout(result.stdout))
      } catch (error) {
        throw gitReadError(
          "ls-tree",
          `Tree listing for ${commitOid} returned an unreadable record: ${errorMessage(error)}`,
        )
      }
    },

    async readRepoWideHistory(
      commitOid: string,
      options: AnalysisHistoryReadOptions,
      signal?: AbortSignal,
    ): Promise<AnalysisCommit[]> {
      const result = await runGit(gitCommand, "read", {
        args: buildRepoWideLogArgs(commitOid, options),
        folder: repoRoot,
        stdoutEncoding: "base64",
        signal,
      })
      if (!result.ok) {
        throw gitReadError("log", `Repo-wide git log failed: ${result.detail}`)
      }
      try {
        return parseLogOutput(decodeBase64Stdout(result.stdout))
      } catch (error) {
        throw gitReadError(
          "log",
          `Repo-wide git log returned an unreadable record: ${errorMessage(error)}`,
        )
      }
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
        stdoutEncoding: "base64",
        signal,
      })
      if (!result.ok) {
        throw gitReadError(
          "log",
          `git log failed for '${filePath}': ${result.detail}`,
        )
      }
      try {
        return parseLogOutput(decodeBase64Stdout(result.stdout))
      } catch (error) {
        throw gitReadError(
          "log",
          `git log for '${filePath}' returned an unreadable record: ${errorMessage(error)}`,
        )
      }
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
      try {
        return parseBlameOutput(displayPath, result.stdout)
      } catch (error) {
        throw gitReadError(
          "blame",
          `git blame for '${repoPath}' returned an unreadable record: ${errorMessage(error)}`,
        )
      }
    },
  }
}
