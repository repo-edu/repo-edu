import type {
  AnalysisCommit,
  AnalysisConfig,
  CalendarDay,
} from "@repo-edu/domain/analysis"
import {
  compareCalendarDays,
  getLocalCalendarDay,
  parseCalendarDay,
} from "@repo-edu/domain/analysis"
import type { CompiledAnalysisMatchers } from "./analysis-matchers.js"
import type { SnapshotTreeEntry } from "./git-reader.js"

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
  entries: SnapshotTreeEntry[],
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
// Commit rule (local days and exclusions)
// ---------------------------------------------------------------------------

function parseConfiguredDay(
  value: string | undefined,
  field: "since" | "until",
): CalendarDay | undefined {
  if (value === undefined) return undefined
  const parsed = parseCalendarDay(value)
  if (parsed === null) {
    throw new Error(`Invalid ${field} date '${value}'.`)
  }
  return parsed
}

/**
 * Decides which commits count for both history reads:
 * - local day of commit timestamp is not before `since` and not after `until`
 * - `excludeRevisions`: case-insensitive prefix match against the full commit ID
 * - `excludeMessages`: case-insensitive fnmatch on full message
 */
export function filterCountedCommits(
  commits: AnalysisCommit[],
  config: AnalysisConfig,
  matchers: CompiledAnalysisMatchers,
): AnalysisCommit[] {
  const sinceDay = parseConfiguredDay(config.since, "since")
  const untilDay = parseConfiguredDay(config.until, "until")
  const excludeRevisions = (config.excludeRevisions ?? []).map((prefix) =>
    prefix.toLowerCase(),
  )
  const excludeMessages = config.excludeMessages ?? []

  if (
    sinceDay === undefined &&
    untilDay === undefined &&
    excludeRevisions.length === 0 &&
    excludeMessages.length === 0
  ) {
    return commits
  }

  return commits.filter((commit) => {
    if (sinceDay !== undefined || untilDay !== undefined) {
      const commitDay = getLocalCalendarDay(commit.timestamp)
      if (
        sinceDay !== undefined &&
        compareCalendarDays(commitDay, sinceDay) < 0
      ) {
        return false
      }
      if (
        untilDay !== undefined &&
        compareCalendarDays(commitDay, untilDay) > 0
      ) {
        return false
      }
    }

    // Case-insensitive SHA prefix matching for revision exclusion
    if (excludeRevisions.length > 0) {
      const commitShaLower = commit.sha.toLowerCase()
      if (
        excludeRevisions.some((prefix) => commitShaLower.startsWith(prefix))
      ) {
        return false
      }
    }

    // Case-insensitive fnmatch for message exclusion
    if (
      excludeMessages.length > 0 &&
      matchers.excludeMessages(commit.message)
    ) {
      return false
    }

    return true
  })
}
