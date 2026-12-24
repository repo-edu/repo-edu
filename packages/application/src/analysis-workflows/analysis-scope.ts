import type {
  AnalysisCommit,
  AnalysisConfig,
  CalendarDay,
  PersonDbSnapshot,
} from "@repo-edu/domain/analysis"
import {
  buildPersonDbIdentityKey,
  compareCalendarDays,
  getLocalCalendarDay,
  normalizeExtension,
  normalizeSubfolder,
  parseCalendarDay,
} from "@repo-edu/domain/analysis"
import type { CompiledAnalysisMatchers } from "./analysis-matchers.js"
import type { SnapshotTreeEntry } from "./git-reader.js"

// ---------------------------------------------------------------------------
// File scope rules (single owner for file list, commit filter and Blame)
// ---------------------------------------------------------------------------

export type AnalysisFileScopeConfig = Pick<
  AnalysisConfig,
  "subfolder" | "extensions"
>

export type FilePathScopeMapper = (repoPath: string) => string | undefined

export type ScopedFileCandidate = {
  readonly repoPath: string
  readonly displayPath: string
  readonly size: number
}

export function resolveSubfolderPrefix(subfolder: string | undefined): string {
  if (subfolder === undefined) return ""
  const normalized = normalizeSubfolder(subfolder)
  if (normalized === null) {
    throw new Error(`Invalid subfolder '${subfolder}'.`)
  }
  return normalized.length === 0 ? "" : `${normalized}/`
}

/**
 * Returns one mapper that applies Subfolder, Extensions and File patterns
 * together, mapping a repository path to its displayed path or `undefined`
 * when the path is outside the configured scope.
 */
export function createFilePathScopeMapper(
  config: AnalysisFileScopeConfig,
  matchers: CompiledAnalysisMatchers,
): FilePathScopeMapper {
  const prefix = resolveSubfolderPrefix(config.subfolder)
  const normalizedExtensions = (config.extensions ?? [])
    .map((extension) => normalizeExtension(extension))
    .filter((extension) => extension.length > 0)
  const extSet =
    normalizedExtensions.length > 0 && !normalizedExtensions.includes("*")
      ? new Set(normalizedExtensions)
      : undefined

  return (repoPath: string): string | undefined => {
    let displayPath = repoPath
    if (prefix) {
      if (!displayPath.startsWith(prefix)) return undefined
      displayPath = displayPath.slice(prefix.length)
      if (displayPath.length === 0) return undefined
    }

    if (extSet) {
      const slashIndex = displayPath.lastIndexOf("/")
      const basename =
        slashIndex === -1 ? displayPath : displayPath.slice(slashIndex + 1)
      const dotIndex = basename.lastIndexOf(".")
      if (dotIndex === -1) return undefined
      if (!extSet.has(basename.slice(dotIndex + 1).toLowerCase())) {
        return undefined
      }
    }

    if (
      matchers.excludeFiles(displayPath) ||
      !matchers.includeFiles(displayPath)
    ) {
      return undefined
    }

    return displayPath
  }
}

/**
 * Applies the analysis file filtering pipeline:
 * subfolder → extensions → excludeFiles → includeFiles → nFiles
 *
 * Returns selected file candidates in deterministic sorted repository-path
 * order.
 */
export function filterFileCandidates(
  entries: SnapshotTreeEntry[],
  config: AnalysisConfig,
  matchers: CompiledAnalysisMatchers,
): ScopedFileCandidate[] {
  const mapPath = createFilePathScopeMapper(config, matchers)
  const filtered: ScopedFileCandidate[] = []

  for (const entry of entries) {
    const displayPath = mapPath(entry.path)
    if (displayPath === undefined) continue
    filtered.push({
      repoPath: entry.path,
      displayPath,
      size: entry.size,
    })
  }

  // Sort by size descending for nFiles selection, then by path for determinism
  filtered.sort(
    (a, b) => b.size - a.size || a.repoPath.localeCompare(b.repoPath),
  )

  // nFiles truncation (undefined = all files)
  const selected =
    config.nFiles !== undefined ? filtered.slice(0, config.nFiles) : filtered

  // Return in deterministic sorted repository-path order for processing
  return selected.sort((a, b) =>
    a.repoPath < b.repoPath ? -1 : a.repoPath > b.repoPath ? 1 : 0,
  )
}

/**
 * Filters per-commit numstat file entries against the same path rules used
 * for snapshot listing and Blame. Commits whose entire file list is filtered
 * out are dropped from the result.
 *
 * The `nFiles` cap is intentionally NOT applied here — repo-wide aggregates
 * must reflect every file that matches the filters, not only the top-N.
 */
export function filterCommitsByPathScope(
  commits: AnalysisCommit[],
  config: AnalysisConfig,
  matchers: CompiledAnalysisMatchers,
): AnalysisCommit[] {
  const mapPath = createFilePathScopeMapper(config, matchers)
  const filtered: AnalysisCommit[] = []

  for (const commit of commits) {
    const files = commit.files.filter(
      (file) => mapPath(file.path) !== undefined,
    )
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

// ---------------------------------------------------------------------------
// Author resolution and exclusion (post-PersonDB)
// ---------------------------------------------------------------------------

export type ResolvedAuthorCommit = {
  readonly commit: AnalysisCommit
  readonly personId: string
}

export function formatGitAuthor(name: string, email: string): string {
  const trimmedName = name.trim()
  const trimmedEmail = email.trim()
  if (trimmedName && trimmedEmail) return `${trimmedName} <${trimmedEmail}>`
  if (trimmedName) return trimmedName
  if (trimmedEmail) return `<${trimmedEmail}>`
  return "(blank author)"
}

function normalizeAuthorName(value: string): string {
  return value.trim().split(/\s+/).join(" ")
}

function normalizeAuthorEmail(value: string): string {
  return value.trim()
}

function shouldExcludeIdentity(
  name: string,
  email: string,
  matchers: CompiledAnalysisMatchers,
): boolean {
  const normalizedName = normalizeAuthorName(name)
  const normalizedEmail = normalizeAuthorEmail(email)

  if (matchers.excludeAuthors(normalizedName)) {
    return true
  }
  if (matchers.excludeEmails(normalizedEmail)) {
    return true
  }
  return false
}

export function getExcludedPersonIds(
  personDb: PersonDbSnapshot,
  matchers: CompiledAnalysisMatchers,
): ReadonlySet<string> {
  const excludedPersonIds = new Set<string>()
  for (const person of personDb.persons) {
    if (
      shouldExcludeIdentity(
        person.canonicalName,
        person.canonicalEmail,
        matchers,
      )
    ) {
      excludedPersonIds.add(person.id)
      continue
    }
    if (
      person.aliases.some((alias) =>
        shouldExcludeIdentity(alias.name, alias.email, matchers),
      )
    ) {
      excludedPersonIds.add(person.id)
    }
  }

  return excludedPersonIds
}

/**
 * Resolves each commit's author against the repository author list and drops
 * commits belonging to excluded persons before stats are aggregated. A commit
 * whose author is absent from the repository author list ends the run.
 */
export function filterExcludedAuthorCommits(
  commits: readonly AnalysisCommit[],
  personDb: PersonDbSnapshot,
  excludedPersonIds: ReadonlySet<string>,
): ResolvedAuthorCommit[] {
  const personIds = new Set(personDb.persons.map((person) => person.id))
  const kept: ResolvedAuthorCommit[] = []

  for (const commit of commits) {
    const personId = personDb.identityIndex.get(
      buildPersonDbIdentityKey(commit.authorName, commit.authorEmail),
    )
    if (personId === undefined || !personIds.has(personId)) {
      throw new Error(
        `Commit history found author ${formatGitAuthor(commit.authorName, commit.authorEmail)}, who is missing from the repository author list. Run the analysis again.`,
      )
    }
    if (excludedPersonIds.has(personId)) {
      continue
    }
    kept.push({ commit, personId })
  }

  return kept
}
