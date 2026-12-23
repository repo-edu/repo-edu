import {
  type AnalysisResult,
  type AuthorStats,
  type BlameResult,
  type FileStats,
  type IdentityMatch,
  lookupPerson,
  type PersonDbSnapshot,
  type PersonRecord,
} from "@repo-edu/domain/analysis"
import { authorColorMap } from "../utils/author-colors.js"

export type AnalysisFileSelectionMode = "all" | "subset"

export type AuthorDisplayIdentity = {
  name: string
  email: string
  groupedByName: boolean
}

const EMPTY_AUTHOR_STATS: AuthorStats[] = []
const EMPTY_FILE_STATS: FileStats[] = []
const EMPTY_AUTHOR_COLORS_BY_PERSON_ID = new Map<string, string>()
const EMPTY_AUTHOR_DISPLAY_BY_PERSON_ID = new Map<
  string,
  AuthorDisplayIdentity
>()
const EMPTY_ROSTER_MATCH_BY_PERSON_ID = new Map<string, IdentityMatch>()

type BlameAuthorLineStats = {
  canonicalName: string
  canonicalEmail: string
  lines: number
  latestActivityTimestamp: number
}

type FileAuthorBreakdownEntry =
  FileStats["authorBreakdown"] extends Map<string, infer Entry> ? Entry : never

function buildBlameAuthorLineStats(
  blameResult: BlameResult,
  personDb: PersonDbSnapshot,
): {
  linesByPerson: Map<string, BlameAuthorLineStats>
  totalLines: number
} {
  const linesByPerson = new Map<string, BlameAuthorLineStats>()
  let totalLines = 0

  for (const summary of blameResult.authorSummaries) {
    if (!summary.personId) continue

    const existing = linesByPerson.get(summary.personId)
    if (existing) {
      existing.lines += summary.lines
    } else {
      linesByPerson.set(summary.personId, {
        canonicalName: summary.canonicalName,
        canonicalEmail: summary.canonicalEmail,
        lines: summary.lines,
        latestActivityTimestamp: 0,
      })
    }
    totalLines += summary.lines
  }

  for (const fileBlame of blameResult.fileBlames) {
    for (const line of fileBlame.lines) {
      const person = lookupPerson(personDb, line.authorName, line.authorEmail)
      if (!person) continue

      const lineStats = linesByPerson.get(person.id)
      if (!lineStats) continue
      lineStats.latestActivityTimestamp = Math.max(
        lineStats.latestActivityTimestamp,
        line.timestamp,
      )
    }
  }

  return { linesByPerson, totalLines }
}

function mergeBlameLinesIntoAuthorStats(
  stat: AuthorStats,
  blameLines: number,
  totalLines: number,
): AuthorStats {
  return {
    ...stat,
    lines: blameLines,
    linesPercent: totalLines > 0 ? (100 * blameLines) / totalLines : 0,
  }
}

function blameOnlyAuthorStats(
  personId: string,
  lineStats: BlameAuthorLineStats,
  totalLines: number,
): AuthorStats {
  return {
    personId,
    canonicalName: lineStats.canonicalName,
    canonicalEmail: lineStats.canonicalEmail,
    commits: 0,
    insertions: 0,
    deletions: 0,
    lines: lineStats.lines,
    linesPercent: totalLines > 0 ? (100 * lineStats.lines) / totalLines : 0,
    insertionsPercent: 0,
    weightedActivityTimestamp: lineStats.latestActivityTimestamp,
    commitShas: new Set<string>(),
  }
}

function blameOnlyFileAuthorBreakdown(lines: number): FileAuthorBreakdownEntry {
  return {
    insertions: 0,
    deletions: 0,
    commits: 0,
    lines,
    commitShas: new Set<string>(),
  }
}

export function mergeAuthorStats(params: {
  result: AnalysisResult | null
  blameResult: BlameResult | null
  partialAuthorLines: ReadonlyMap<string, number>
}): AuthorStats[] {
  const { result, blameResult, partialAuthorLines } = params
  if (!result) return EMPTY_AUTHOR_STATS

  if (!blameResult) {
    if (partialAuthorLines.size === 0) return result.authorStats
    let totalPartial = 0
    for (const lines of partialAuthorLines.values()) totalPartial += lines
    return result.authorStats.map((stat) => {
      const lines = partialAuthorLines.get(stat.personId) ?? 0
      const linesPercent = totalPartial > 0 ? (100 * lines) / totalPartial : 0
      return { ...stat, lines, linesPercent }
    })
  }

  const { linesByPerson, totalLines } = buildBlameAuthorLineStats(
    blameResult,
    result.personDbBaseline,
  )
  const mergedStats: AuthorStats[] = []

  for (const stat of result.authorStats) {
    const lineStats = linesByPerson.get(stat.personId)
    mergedStats.push(
      mergeBlameLinesIntoAuthorStats(stat, lineStats?.lines ?? 0, totalLines),
    )
    linesByPerson.delete(stat.personId)
  }

  for (const [personId, lineStats] of linesByPerson) {
    mergedStats.push(blameOnlyAuthorStats(personId, lineStats, totalLines))
  }

  return mergedStats
}

export function mergeFileStats(params: {
  result: AnalysisResult | null
  blameResult: BlameResult | null
}): FileStats[] {
  const { result, blameResult } = params
  if (!result) return EMPTY_FILE_STATS
  if (!blameResult) return result.fileStats

  const summaryByPath = new Map(
    blameResult.fileSummaries.map((summary) => [summary.path, summary]),
  )

  return result.fileStats.map((file) => {
    const summary = summaryByPath.get(file.path)
    const fileLines = summary?.lines ?? 0
    const authorLines = summary?.authorLines
    const clonedBreakdown = new Map<
      string,
      {
        insertions: number
        deletions: number
        commits: number
        lines: number
        commitShas: Set<string>
      }
    >()
    for (const [personId, breakdown] of file.authorBreakdown) {
      clonedBreakdown.set(personId, {
        ...breakdown,
        lines: authorLines?.get(personId) ?? 0,
      })
    }
    for (const [personId, lines] of authorLines ?? []) {
      if (clonedBreakdown.has(personId)) continue
      clonedBreakdown.set(personId, blameOnlyFileAuthorBreakdown(lines))
    }
    return { ...file, lines: fileLines, authorBreakdown: clonedBreakdown }
  })
}

export function filterAuthorStats(
  merged: readonly AuthorStats[],
  selectedAuthors: ReadonlySet<string>,
): AuthorStats[] {
  if (merged.length === 0) return EMPTY_AUTHOR_STATS
  if (selectedAuthors.size === 0) return [...merged]
  const filtered = merged.filter((author) =>
    selectedAuthors.has(author.personId),
  )
  return filtered.length > 0 ? filtered : [...merged]
}

export function filterFileStats(params: {
  merged: readonly FileStats[]
  fileSelectionMode: AnalysisFileSelectionMode
  selectedFiles: ReadonlySet<string>
}): FileStats[] {
  const { merged, fileSelectionMode, selectedFiles } = params
  if (merged.length === 0) return EMPTY_FILE_STATS
  if (fileSelectionMode === "all") return [...merged]
  const filtered = merged.filter((file) => selectedFiles.has(file.path))
  return filtered.length > 0 ? filtered : [...merged]
}

export function selectEffectiveFileSelection(params: {
  fileSelectionMode: AnalysisFileSelectionMode
  selectedFiles: ReadonlySet<string>
  filePaths: readonly string[]
}): ReadonlySet<string> {
  const { fileSelectionMode, selectedFiles, filePaths } = params
  if (fileSelectionMode === "all") return new Set(filePaths)
  const surviving = new Set<string>()
  for (const path of filePaths) {
    if (selectedFiles.has(path)) surviving.add(path)
  }
  return surviving.size > 0 ? surviving : new Set(filePaths)
}

export function selectEffectiveBlameVisibleAuthors(params: {
  storedVisibleAuthors: ReadonlySet<string> | null
  visibleAuthorIds: readonly string[]
}): ReadonlySet<string> | null {
  const { storedVisibleAuthors, visibleAuthorIds } = params
  if (storedVisibleAuthors === null) return null
  const visible = new Set<string>()
  for (const id of visibleAuthorIds) {
    if (storedVisibleAuthors.has(id)) visible.add(id)
  }
  return visible.size > 0 ? visible : null
}

export function selectEffectiveBlameFile(params: {
  storedPath: string | null
  mergedFileStats: readonly Pick<FileStats, "path" | "lines" | "bytes">[]
  hasBlame: boolean
}): string | null {
  const { storedPath, mergedFileStats, hasBlame } = params
  if (mergedFileStats.length === 0) return null

  let bestPath: string | null = null
  let bestMetric = -Infinity

  for (const file of mergedFileStats) {
    if (storedPath !== null && file.path === storedPath) {
      return storedPath
    }
    const metric = hasBlame ? file.lines : file.bytes
    if (
      bestPath === null ||
      metric > bestMetric ||
      (metric === bestMetric && file.path.localeCompare(bestPath) < 0)
    ) {
      bestPath = file.path
      bestMetric = metric
    }
  }

  return bestPath
}

export function buildAuthorColorsByPersonId(
  merged: readonly AuthorStats[],
): Map<string, string> {
  return merged.length === 0
    ? EMPTY_AUTHOR_COLORS_BY_PERSON_ID
    : authorColorMap(merged)
}

function uniqueNormalized(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (trimmed.length === 0) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function isGroupedByName(person: PersonRecord): boolean {
  const canonicalEmail = person.canonicalEmail.trim().toLowerCase()
  return person.aliases.some(
    (alias) => alias.email.trim().toLowerCase() !== canonicalEmail,
  )
}

export function buildAuthorDisplayByPersonId(params: {
  result: AnalysisResult | null
  showRenames: boolean
}): Map<string, AuthorDisplayIdentity> {
  const { result, showRenames } = params
  if (!result) return EMPTY_AUTHOR_DISPLAY_BY_PERSON_ID

  const displayById = new Map<string, AuthorDisplayIdentity>()
  for (const person of result.personDbBaseline.persons) {
    const groupedByName = isGroupedByName(person)
    if (!showRenames) {
      displayById.set(person.id, {
        name: person.canonicalName,
        email: person.canonicalEmail,
        groupedByName,
      })
      continue
    }

    const names = uniqueNormalized([
      person.canonicalName,
      ...person.aliases.map((alias) => alias.name),
    ])
    const emails = uniqueNormalized([
      person.canonicalEmail,
      ...person.aliases.map((alias) => alias.email),
    ])
    displayById.set(person.id, {
      name: names.join(" | "),
      email: emails.join(" | "),
      groupedByName,
    })
  }

  for (const stat of result.authorStats) {
    if (!displayById.has(stat.personId)) {
      displayById.set(stat.personId, {
        name: stat.canonicalName,
        email: stat.canonicalEmail,
        groupedByName: false,
      })
    }
  }

  return displayById
}

export function buildRosterMatchByPersonId(
  result: AnalysisResult | null,
): Map<string, IdentityMatch> {
  const rosterMatches = result?.rosterMatches
  if (!rosterMatches) return EMPTY_ROSTER_MATCH_BY_PERSON_ID
  const matchById = new Map<string, IdentityMatch>()
  for (const match of rosterMatches.matches) {
    matchById.set(match.personId, match)
  }
  return matchById
}
