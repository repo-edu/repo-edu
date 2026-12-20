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
    args: ["ls-tree", "-r", "-l", "-z", "--full-name", commitOid],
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
  // With -z Git leaves the path after the first tab unquoted.
  for (const record of result.stdout.split("\0")) {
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

// ---------------------------------------------------------------------------
// File filtering pipeline
// ---------------------------------------------------------------------------

function subfolderPrefix(subfolder: string | undefined): string {
  if (!subfolder) return ""
  return subfolder.endsWith("/") ? subfolder : `${subfolder}/`
}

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
  const prefix = subfolderPrefix(config.subfolder)
  const extensions = config.extensions ?? []
  const nFiles = config.nFiles

  let filtered = entries

  // 1. Subfolder scope
  if (prefix) {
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

  // 3. Match file patterns relative to the selected subfolder.
  filtered = filtered.filter((entry) => {
    const path = entry.path.slice(prefix.length)
    return !matchers.excludeFiles(path) && matchers.includeFiles(path)
  })

  // Sort by size descending for nFiles selection, then by path for determinism
  filtered.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))

  // 4. nFiles truncation (undefined = all files)
  if (nFiles !== undefined) {
    filtered = filtered.slice(0, nFiles)
  }

  // Return in deterministic sorted path order for processing
  return filtered.map((e) => e.path).sort()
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

/**
 * Builds git log arguments for per-file `--follow` traversal.
 */
export function buildPerFileLogArgs(
  commitOid: string,
  filePath: string,
  config: AnalysisConfig,
): string[] {
  const args = ["--literal-pathspecs", "log", ...gitDateArgs(config)]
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
  const args = ["log", ...gitDateArgs(config)]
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
  const prefix = subfolderPrefix(config.subfolder)
  const extensions = config.extensions ?? []

  const extSet =
    extensions.length > 0 && !extensions.includes("*")
      ? new Set(extensions.map((e) => e.toLowerCase()))
      : undefined

  const matchesScope = (rawPath: string): boolean => {
    let path = rawPath
    if (prefix) {
      if (!path.startsWith(prefix)) return false
      path = path.slice(prefix.length)
    }
    if (extSet) {
      const dotIndex = path.lastIndexOf(".")
      if (dotIndex === -1) return false
      if (!extSet.has(path.slice(dotIndex + 1).toLowerCase())) return false
    }
    return !matchers.excludeFiles(path) && matchers.includeFiles(path)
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
