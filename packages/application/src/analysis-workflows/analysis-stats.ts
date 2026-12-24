import type {
  AuthorDailyActivity,
  AuthorStats,
  CalendarDay,
  FileStats,
  PersonDbSnapshot,
} from "@repo-edu/domain/analysis"
import {
  compareCalendarDays,
  formatCalendarDay,
  getLocalCalendarDay,
} from "@repo-edu/domain/analysis"
import type { ResolvedAuthorCommit } from "./analysis-scope.js"

// ---------------------------------------------------------------------------
// Author stats aggregation (repo-wide, single pass per person)
// ---------------------------------------------------------------------------

/**
 * Aggregates author-level stats from filtered, author-resolved repo-wide
 * commits. Independent of the `nFiles` cap so commit/insertion/deletion counts
 * and daily activity reflect every file that matches the path filters, not
 * only the top-N.
 */
export function aggregateAuthorStats(
  commits: readonly ResolvedAuthorCommit[],
  personDb: PersonDbSnapshot,
): AuthorStats[] {
  const personById = new Map(
    personDb.persons.map((person) => [person.id, person]),
  )
  const authorMap = new Map<
    string,
    {
      personId: string
      canonicalName: string
      canonicalEmail: string
      insertions: number
      deletions: number
      dateSum: number
      latestTimestamp: number
      commitShas: Set<string>
    }
  >()

  for (const { commit, personId } of commits) {
    let stat = authorMap.get(personId)
    if (!stat) {
      const person = personById.get(personId)
      stat = {
        personId,
        canonicalName: person?.canonicalName ?? commit.authorName,
        canonicalEmail: person?.canonicalEmail ?? commit.authorEmail,
        insertions: 0,
        deletions: 0,
        dateSum: 0,
        latestTimestamp: commit.timestamp,
        commitShas: new Set(),
      }
      authorMap.set(personId, stat)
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
    (sum, stat) => sum + stat.insertions,
    0,
  )

  return [...authorMap.values()].map((stat) => ({
    personId: stat.personId,
    canonicalName: stat.canonicalName,
    canonicalEmail: stat.canonicalEmail,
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
// File stats aggregation (per-file, single pass from commits)
// ---------------------------------------------------------------------------

export type FileCommitHistory = {
  readonly displayPath: string
  readonly bytes: number
  readonly commits: readonly ResolvedAuthorCommit[]
}

/**
 * Aggregates file-level stats directly from each selected file's filtered,
 * author-resolved commits. Every metric of a file, including `lastModified`,
 * comes from the same remaining commits in one pass.
 */
export function aggregateFileStats(
  fileHistories: readonly FileCommitHistory[],
): FileStats[] {
  const fileStats: FileStats[] = []

  for (const { displayPath, bytes, commits } of fileHistories) {
    if (commits.length === 0) continue

    let insertions = 0
    let deletions = 0
    let lastModified = commits[0].commit.timestamp
    const commitShas = new Set<string>()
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

    for (const { commit, personId } of commits) {
      let commitInsertions = 0
      let commitDeletions = 0
      for (const file of commit.files) {
        commitInsertions += file.insertions
        commitDeletions += file.deletions
      }

      insertions += commitInsertions
      deletions += commitDeletions
      lastModified = Math.max(lastModified, commit.timestamp)
      commitShas.add(commit.sha)

      let breakdown = authorBreakdown.get(personId)
      if (!breakdown) {
        breakdown = {
          insertions: 0,
          deletions: 0,
          commits: 0,
          lines: 0,
          commitShas: new Set(),
        }
        authorBreakdown.set(personId, breakdown)
      }
      breakdown.insertions += commitInsertions
      breakdown.deletions += commitDeletions
      breakdown.commitShas.add(commit.sha)
    }

    for (const breakdown of authorBreakdown.values()) {
      breakdown.commits = breakdown.commitShas.size
    }

    fileStats.push({
      path: displayPath,
      bytes,
      commits: commitShas.size,
      insertions,
      deletions,
      lines: 0,
      lastModified,
      commitShas,
      authorBreakdown,
    })
  }

  return fileStats
}

// ---------------------------------------------------------------------------
// Daily activity aggregation (local calendar day)
// ---------------------------------------------------------------------------

export function buildAuthorDailyActivity(
  commits: readonly ResolvedAuthorCommit[],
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

  for (const { commit, personId } of commits) {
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
