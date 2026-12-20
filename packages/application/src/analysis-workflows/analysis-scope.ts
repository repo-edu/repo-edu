import type { AppError } from "@repo-edu/application-contract"
import type { AnalysisCommit, AnalysisConfig } from "@repo-edu/domain/analysis"
import type { GitCommandPort } from "@repo-edu/host-runtime-contract"
import type { CompiledAnalysisMatchers } from "./analysis-matchers.js"
import { LOG_PRETTY_FORMAT } from "./log-parser.js"

// ---------------------------------------------------------------------------
// File candidate listing from snapshot tree
// ---------------------------------------------------------------------------

type TreeEntry = {
  path: string
  size: number
}

/**
 * Lists files present in the snapshot commit tree via `git ls-tree`.
 * Returns file paths and blob sizes for nFiles ranking.
 */
export async function listSnapshotFiles(
  gitCommand: GitCommandPort,
  repoRoot: string,
  commitOid: string,
  signal: AbortSignal | undefined,
): Promise<TreeEntry[]> {
  const result = await gitCommand.run({
    args: ["ls-tree", "-r", "-l", "--full-name", commitOid],
    cwd: repoRoot,
    signal,
  })
  if (result.exitCode !== 0) {
    throw {
      type: "provider",
      message: `Failed to list tree for ${commitOid}: ${result.stderr.trim()}`,
      provider: "git",
      operation: "ls-tree",
      retryable: false,
    } satisfies AppError
  }

  const entries: TreeEntry[] = []
  for (const line of result.stdout.split("\n")) {
    if (line.trim().length === 0) continue
    // Format: <mode> <type> <oid> <size>\t<path>
    const tabIndex = line.indexOf("\t")
    if (tabIndex === -1) continue
    const metaParts = line.slice(0, tabIndex).split(/\s+/)
    const path = line.slice(tabIndex + 1)
    if (metaParts[1] !== "blob") continue
    const size = Number.parseInt(metaParts[3], 10)
    entries.push({ path, size: Number.isNaN(size) ? 0 : size })
  }

  return entries
}

// ---------------------------------------------------------------------------
// File filtering pipeline
// ---------------------------------------------------------------------------

/**
 * Applies the analysis file filtering pipeline (Python parity):
 * subfolder → extensions → excludeFiles → includeFiles → nFiles
 *
 * Returns filtered file paths in deterministic sorted order.
 */
export function filterFileCandidates(
  entries: TreeEntry[],
  config: AnalysisConfig,
  matchers: CompiledAnalysisMatchers,
): string[] {
  const subfolder = config.subfolder
  const extensions = config.extensions ?? []
  const excludeFiles = config.excludeFiles ?? []
  const includeFiles = config.includeFiles ?? ["*"]
  const nFiles = config.nFiles

  let filtered = entries

  // 1. Subfolder scope
  if (subfolder) {
    const prefix = subfolder.endsWith("/") ? subfolder : `${subfolder}/`
    filtered = filtered.filter((e) => e.path.startsWith(prefix))
  }

  // 2. Extensions allowlist
  if (extensions.length > 0 && !extensions.includes("*")) {
    const extSet = new Set(extensions.map((e) => e.toLowerCase()))
    filtered = filtered.filter((e) => {
      const dotIndex = e.path.lastIndexOf(".")
      if (dotIndex === -1) return false
      return extSet.has(e.path.slice(dotIndex + 1).toLowerCase())
    })
  }

  // 3. Exclude files
  if (excludeFiles.length > 0) {
    filtered = filtered.filter((e) => {
      const relPath = subfolder
        ? e.path.slice(
            (subfolder.endsWith("/") ? subfolder : `${subfolder}/`).length,
          )
        : e.path
      return !matchers.excludeFiles(relPath)
    })
  }

  // 4. Include files
  if (
    includeFiles.length > 0 &&
    !(includeFiles.length === 1 && includeFiles[0] === "*")
  ) {
    filtered = filtered.filter((e) => {
      const relPath = subfolder
        ? e.path.slice(
            (subfolder.endsWith("/") ? subfolder : `${subfolder}/`).length,
          )
        : e.path
      return matchers.includeFiles(relPath)
    })
  }

  // Sort by size descending for nFiles selection, then by path for determinism
  filtered.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))

  // 5. nFiles truncation (undefined = all files)
  if (nFiles !== undefined) {
    filtered = filtered.slice(0, nFiles)
  }

  // Return in deterministic sorted path order for processing
  return filtered.map((e) => e.path).sort()
}

// ---------------------------------------------------------------------------
// Per-file git log --follow
// ---------------------------------------------------------------------------

/**
 * Builds git log arguments for per-file `--follow` traversal.
 */
export function buildPerFileLogArgs(
  commitOid: string,
  filePath: string,
  config: AnalysisConfig,
): string[] {
  const args = ["--literal-pathspecs", "log"]

  if (config.since) args.push(`--since=${config.since}`)
  if (config.until) args.push(`--until=${config.until}`)
  if (!config.whitespace) args.push("-w")

  args.push(
    commitOid,
    "--follow",
    "--numstat",
    `-z`,
    `--pretty=format:${LOG_PRETTY_FORMAT}`,
    "--",
    filePath,
  )

  return args
}

// ---------------------------------------------------------------------------
// Repo-wide git log
// ---------------------------------------------------------------------------

/**
 * Builds git log arguments for a single repo-wide traversal of the snapshot
 * head. Used to drive author-level aggregates that must not depend on the
 * `nFiles` cap (commits, insertions, deletions, recency and daily activity).
 *
 * Path filtering (subfolder/extensions/include/exclude) is applied later in
 * code on the parsed numstat output; this keeps the git invocation simple
 * and lets us reuse the same parser as the per-file pass.
 */
export function buildRepoWideLogArgs(
  commitOid: string,
  config: AnalysisConfig,
): string[] {
  const args = ["log"]

  if (config.since) args.push(`--since=${config.since}`)
  if (config.until) args.push(`--until=${config.until}`)
  if (!config.whitespace) args.push("-w")

  args.push(
    commitOid,
    "--numstat",
    `-z`,
    `--pretty=format:${LOG_PRETTY_FORMAT}`,
  )

  return args
}

/**
 * Filters per-commit numstat file entries against the same path filters used
 * for snapshot listing (subfolder, extensions, include, exclude). Commits
 * whose entire file list is filtered out are dropped from the result.
 *
 * The `nFiles` cap is intentionally NOT applied here — repo-wide aggregates
 * must reflect every file that matches the filters, not only the top-N.
 */
export function filterCommitsByPathScope(
  commits: AnalysisCommit[],
  config: AnalysisConfig,
  matchers: CompiledAnalysisMatchers,
): AnalysisCommit[] {
  const subfolder = config.subfolder
  const extensions = config.extensions ?? []
  const excludeFiles = config.excludeFiles ?? []
  const includeFiles = config.includeFiles ?? ["*"]

  const subfolderPrefix = subfolder
    ? subfolder.endsWith("/")
      ? subfolder
      : `${subfolder}/`
    : ""
  const extSet =
    extensions.length > 0 && !extensions.includes("*")
      ? new Set(extensions.map((e) => e.toLowerCase()))
      : undefined
  const includeAll =
    includeFiles.length === 0 ||
    (includeFiles.length === 1 && includeFiles[0] === "*")

  const matchesScope = (rawPath: string): boolean => {
    let path = rawPath
    if (subfolderPrefix) {
      if (!path.startsWith(subfolderPrefix)) return false
      path = path.slice(subfolderPrefix.length)
    }
    if (extSet) {
      const dotIndex = path.lastIndexOf(".")
      if (dotIndex === -1) return false
      if (!extSet.has(path.slice(dotIndex + 1).toLowerCase())) return false
    }
    if (excludeFiles.length > 0 && matchers.excludeFiles(path)) {
      return false
    }
    if (!includeAll && !matchers.includeFiles(path)) {
      return false
    }
    return true
  }

  const filtered: AnalysisCommit[] = []
  for (const commit of commits) {
    const files = commit.files.filter((f) => matchesScope(f.path))
    if (files.length === 0) continue
    filtered.push({ ...commit, files })
  }
  return filtered
}

// ---------------------------------------------------------------------------
// Commit-level exclusion (post-filter, Python parity)
// ---------------------------------------------------------------------------

/**
 * Applies post-parse commit-level exclusions:
 * - `excludeRevisions`: SHA prefix matching
 * - `excludeMessages`: case-insensitive fnmatch on full message
 */
export function applyCommitExclusions(
  commits: AnalysisCommit[],
  config: AnalysisConfig,
  matchers: CompiledAnalysisMatchers,
): AnalysisCommit[] {
  const excludeRevisions = config.excludeRevisions ?? []
  const excludeMessages = config.excludeMessages ?? []

  if (excludeRevisions.length === 0 && excludeMessages.length === 0) {
    return commits
  }

  return commits.filter((commit) => {
    // SHA prefix matching for revision exclusion
    if (excludeRevisions.some((prefix) => commit.sha.startsWith(prefix))) {
      return false
    }

    // Case-insensitive fnmatch for message exclusion
    if (matchers.excludeMessages(commit.message)) {
      return false
    }

    return true
  })
}
