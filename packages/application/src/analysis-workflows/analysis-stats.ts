import type {
  AnalysisCommit,
  AnalysisResult,
  AuthorDailyActivity,
  AuthorStats,
  CalendarDay,
  FileStats,
  PersonDbSnapshot,
} from "@repo-edu/domain/analysis"
import {
  buildPersonDbIdentityKey,
  compareCalendarDays,
  formatCalendarDay,
  getLocalCalendarDay,
} from "@repo-edu/domain/analysis"
import type { CompiledAnalysisMatchers } from "./analysis-matchers.js"
import type { CommitGroup } from "./commit-groups.js"

// ---------------------------------------------------------------------------
// Author stats aggregation (repo-wide)
// ---------------------------------------------------------------------------

/**
 * Aggregates author-level stats from the repo-wide commit list. Independent
 * of the `nFiles` cap so commit/insertion/deletion counts and daily activity
 * reflect every file that matches the path filters, not only the top-N.
 *
 * Each commit's per-author totals are computed from its filtered numstat
 * file entries (so a commit that only touches files outside the filter
 * scope is excluded by the caller, see `filterCommitsByPathScope`).
 */
export function aggregateAuthorStatsFromCommits(
  commits: AnalysisCommit[],
): AuthorStats[] {
  const authorMap = new Map<
    string,
    {
      name: string
      email: string
      insertions: number
      deletions: number
      dateSum: number
      latestTimestamp: number
      commitShas: Set<string>
    }
  >()

  for (const commit of commits) {
    const authorKey = buildPersonDbIdentityKey(
      commit.authorName,
      commit.authorEmail,
    )
    let stat = authorMap.get(authorKey)
    if (!stat) {
      stat = {
        name: commit.authorName,
        email: commit.authorEmail,
        insertions: 0,
        deletions: 0,
        dateSum: 0,
        latestTimestamp: 0,
        commitShas: new Set(),
      }
      authorMap.set(authorKey, stat)
    }

    let commitInsertions = 0
    let commitDeletions = 0
    for (const file of commit.files) {
      commitInsertions += file.insertions
      commitDeletions += file.deletions
    }

    stat.insertions += commitInsertions
    stat.deletions += commitDeletions
    stat.dateSum += commit.timestamp * commitInsertions
    stat.latestTimestamp = Math.max(stat.latestTimestamp, commit.timestamp)
    stat.commitShas.add(commit.sha)
  }

  const totalInsertions = [...authorMap.values()].reduce(
    (sum, a) => sum + a.insertions,
    0,
  )

  return [...authorMap.values()].map((stat) => ({
    personId: "", // filled after PersonDB construction
    canonicalName: stat.name,
    canonicalEmail: stat.email,
    commits: stat.commitShas.size,
    insertions: stat.insertions,
    deletions: stat.deletions,
    lines: 0,
    linesPercent: 0,
    insertionsPercent:
      totalInsertions > 0 ? (100 * stat.insertions) / totalInsertions : 0,
    weightedActivityTimestamp:
      stat.insertions > 0
        ? stat.dateSum / stat.insertions
        : stat.latestTimestamp,
    commitShas: stat.commitShas,
  }))
}

// ---------------------------------------------------------------------------
// File stats aggregation (per-file)
// ---------------------------------------------------------------------------

/**
 * Aggregates file-level stats from the per-file `--follow` commit groups.
 * Always scoped to the top-N file selection — `fileStats` and per-file
 * author breakdowns are by definition per-file metrics.
 */
export function aggregateFileStatsFromGroups(
  fileGroupsMap: Map<string, CommitGroup[]>,
  fileToSubfolderedPath: (path: string) => string,
  fileBytes: Map<string, number>,
): FileStats[] {
  const fileMap = new Map<
    string,
    {
      insertions: number
      deletions: number
      lastModified: number
      commitShas: Set<string>
      authorBreakdown: Map<
        string,
        {
          insertions: number
          deletions: number
          commits: number
          lines: number
          commitShas: Set<string>
        }
      >
    }
  >()

  const sortedFiles = [...fileGroupsMap.keys()].sort()

  for (const filePath of sortedFiles) {
    const groups = fileGroupsMap.get(filePath)
    if (!groups) continue
    const displayPath = fileToSubfolderedPath(filePath)

    if (!fileMap.has(displayPath)) {
      fileMap.set(displayPath, {
        insertions: 0,
        deletions: 0,
        lastModified: 0,
        commitShas: new Set(),
        authorBreakdown: new Map(),
      })
    }
    const fileStat = fileMap.get(displayPath)
    if (!fileStat) continue

    for (const group of groups) {
      const [authorName, authorEmail] = group.author.split("\0")
      const authorKey = `${authorName}\0${authorEmail}`

      fileStat.insertions += group.insertions
      fileStat.deletions += group.deletions
      fileStat.lastModified = Math.max(
        fileStat.lastModified,
        group.latestTimestamp ?? 0,
      )
      for (const sha of group.shas) {
        fileStat.commitShas.add(sha)
      }

      if (!fileStat.authorBreakdown.has(authorKey)) {
        fileStat.authorBreakdown.set(authorKey, {
          insertions: 0,
          deletions: 0,
          commits: 0,
          lines: 0,
          commitShas: new Set(),
        })
      }
      const breakdown = fileStat.authorBreakdown.get(authorKey)
      if (breakdown) {
        breakdown.insertions += group.insertions
        breakdown.deletions += group.deletions
        for (const sha of group.shas) breakdown.commitShas.add(sha)
      }
    }
  }

  return [...fileMap.entries()].map(([path, stat]) => {
    for (const breakdown of stat.authorBreakdown.values()) {
      breakdown.commits = breakdown.commitShas.size
    }

    return {
      path,
      bytes: fileBytes.get(path) ?? 0,
      commits: stat.commitShas.size,
      insertions: stat.insertions,
      deletions: stat.deletions,
      lines: 0,
      lastModified: stat.lastModified,
      commitShas: stat.commitShas,
      authorBreakdown: stat.authorBreakdown,
    }
  })
}

// ---------------------------------------------------------------------------
// Collapse per-identity stats by personId (after PersonDB merge)
// ---------------------------------------------------------------------------

export function formatGitAuthor(name: string, email: string): string {
  const trimmedName = name.trim()
  const trimmedEmail = email.trim()
  if (trimmedName && trimmedEmail) return `${trimmedName} <${trimmedEmail}>`
  if (trimmedName) return trimmedName
  if (trimmedEmail) return `<${trimmedEmail}>`
  return "(blank author)"
}

export function collapseStatsByPerson(
  rawAuthorStats: AuthorStats[],
  rawFileStats: FileStats[],
  personDb: PersonDbSnapshot,
): { authorStats: AuthorStats[]; fileStats: FileStats[] } {
  const personById = new Map(personDb.persons.map((p) => [p.id, p]))

  const resolvePersonId = (name: string, email: string): string => {
    const id = personDb.identityIndex.get(buildPersonDbIdentityKey(name, email))
    if (!id) {
      throw new Error(
        `Commit history found author ${formatGitAuthor(name, email)}, who is missing from the repository author list. Run the analysis again.`,
      )
    }
    return id
  }

  const mergedAuthors = new Map<
    string,
    {
      personId: string
      canonicalName: string
      canonicalEmail: string
      commitShas: Set<string>
      insertions: number
      deletions: number
      weightedActivityTimestampSum: number
      latestActivityTimestamp: number
    }
  >()

  for (const stat of rawAuthorStats) {
    const personId = resolvePersonId(stat.canonicalName, stat.canonicalEmail)
    const person = personById.get(personId)
    const existing = mergedAuthors.get(personId)
    if (existing) {
      for (const sha of stat.commitShas) existing.commitShas.add(sha)
      existing.insertions += stat.insertions
      existing.deletions += stat.deletions
      existing.weightedActivityTimestampSum +=
        stat.weightedActivityTimestamp * stat.insertions
      existing.latestActivityTimestamp = Math.max(
        existing.latestActivityTimestamp,
        stat.weightedActivityTimestamp,
      )
      continue
    }
    mergedAuthors.set(personId, {
      personId,
      canonicalName: person?.canonicalName ?? stat.canonicalName,
      canonicalEmail: person?.canonicalEmail ?? stat.canonicalEmail,
      commitShas: new Set(stat.commitShas),
      insertions: stat.insertions,
      deletions: stat.deletions,
      weightedActivityTimestampSum:
        stat.weightedActivityTimestamp * stat.insertions,
      latestActivityTimestamp: stat.weightedActivityTimestamp,
    })
  }

  const totalInsertions = [...mergedAuthors.values()].reduce(
    (sum, a) => sum + a.insertions,
    0,
  )

  const authorStats: AuthorStats[] = [...mergedAuthors.values()].map((a) => ({
    personId: a.personId,
    canonicalName: a.canonicalName,
    canonicalEmail: a.canonicalEmail,
    commits: a.commitShas.size,
    insertions: a.insertions,
    deletions: a.deletions,
    lines: 0,
    linesPercent: 0,
    insertionsPercent:
      totalInsertions > 0 ? (100 * a.insertions) / totalInsertions : 0,
    weightedActivityTimestamp:
      a.insertions > 0
        ? a.weightedActivityTimestampSum / a.insertions
        : a.latestActivityTimestamp,
    commitShas: a.commitShas,
  }))

  const fileStats: FileStats[] = rawFileStats.map((file) => {
    const collapsed = new Map<
      string,
      {
        insertions: number
        deletions: number
        commits: number
        lines: number
        commitShas: Set<string>
      }
    >()
    for (const [rawKey, breakdown] of file.authorBreakdown) {
      const [name = "", email = ""] = rawKey.split("\0")
      const personId = resolvePersonId(name, email)
      const existing = collapsed.get(personId)
      if (existing) {
        existing.insertions += breakdown.insertions
        existing.deletions += breakdown.deletions
        for (const sha of breakdown.commitShas) existing.commitShas.add(sha)
        existing.commits = existing.commitShas.size
        continue
      }
      collapsed.set(personId, {
        insertions: breakdown.insertions,
        deletions: breakdown.deletions,
        commits: breakdown.commitShas.size,
        lines: 0,
        commitShas: new Set(breakdown.commitShas),
      })
    }
    return { ...file, authorBreakdown: collapsed }
  })

  return { authorStats, fileStats }
}

// ---------------------------------------------------------------------------
// Author exclusion (post-merge, Python parity)
// ---------------------------------------------------------------------------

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

export function applyAuthorExclusions(
  authorStats: AuthorStats[],
  fileStats: FileStats[],
  personDb: AnalysisResult["personDbBaseline"],
  matchers: CompiledAnalysisMatchers,
): { authorStats: AuthorStats[]; fileStats: FileStats[] } {
  const excludedPersonIds = getExcludedPersonIds(personDb, matchers)
  const filteredAuthorStats = authorStats.filter(
    (stat) => !excludedPersonIds.has(stat.personId),
  )
  const totalInsertions = filteredAuthorStats.reduce(
    (sum, stat) => sum + stat.insertions,
    0,
  )
  for (const stat of filteredAuthorStats) {
    stat.insertionsPercent =
      totalInsertions > 0 ? (100 * stat.insertions) / totalInsertions : 0
  }

  const filteredFileStats: FileStats[] = []
  for (const fileStat of fileStats) {
    const authorBreakdown = new Map<
      string,
      {
        insertions: number
        deletions: number
        commits: number
        lines: number
        commitShas: Set<string>
      }
    >()
    const fileCommitShas = new Set<string>()
    let insertions = 0
    let deletions = 0

    for (const [personId, breakdown] of fileStat.authorBreakdown) {
      if (excludedPersonIds.has(personId)) {
        continue
      }

      const nextBreakdown = {
        insertions: breakdown.insertions,
        deletions: breakdown.deletions,
        commits: breakdown.commitShas.size,
        lines: 0,
        commitShas: new Set(breakdown.commitShas),
      }
      authorBreakdown.set(personId, nextBreakdown)
      insertions += nextBreakdown.insertions
      deletions += nextBreakdown.deletions
      for (const sha of nextBreakdown.commitShas) {
        fileCommitShas.add(sha)
      }
    }

    if (authorBreakdown.size === 0) {
      continue
    }

    filteredFileStats.push({
      ...fileStat,
      commits: fileCommitShas.size,
      insertions,
      deletions,
      commitShas: fileCommitShas,
      authorBreakdown,
    })
  }

  return { authorStats: filteredAuthorStats, fileStats: filteredFileStats }
}

export function buildAuthorDailyActivity(
  commits: AnalysisCommit[],
  personDb: AnalysisResult["personDbBaseline"],
): AuthorDailyActivity[] {
  const rowsByKey = new Map<
    string,
    {
      day: CalendarDay
      date: string
      personId: string
      commits: Set<string>
      insertions: number
      deletions: number
    }
  >()

  for (const commit of commits) {
    const personId = personDb.identityIndex.get(
      buildPersonDbIdentityKey(commit.authorName, commit.authorEmail),
    )
    if (!personId) continue

    let insertions = 0
    let deletions = 0
    for (const file of commit.files) {
      insertions += file.insertions
      deletions += file.deletions
    }

    const day = getLocalCalendarDay(commit.timestamp)
    const date = formatCalendarDay(day)
    const key = `${date}\0${personId}`
    const existing = rowsByKey.get(key)
    if (existing) {
      existing.commits.add(commit.sha)
      existing.insertions += insertions
      existing.deletions += deletions
      continue
    }
    rowsByKey.set(key, {
      day,
      date,
      personId,
      commits: new Set([commit.sha]),
      insertions,
      deletions,
    })
  }

  return [...rowsByKey.values()]
    .sort(
      (a, b) =>
        compareCalendarDays(a.day, b.day) ||
        a.personId.localeCompare(b.personId),
    )
    .map((row) => ({
      date: row.date,
      personId: row.personId,
      commits: row.commits.size,
      insertions: row.insertions,
      deletions: row.deletions,
    }))
}
