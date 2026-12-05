import type { AnalysisCommit } from "@repo-edu/domain/analysis"

// ---------------------------------------------------------------------------
// Overlap reduction (Python parity)
// ---------------------------------------------------------------------------

/**
 * Commit group representation for overlap reduction.
 * Groups consecutive commits with the same author + file combination.
 */
export type CommitGroup = {
  author: string
  path: string
  insertions: number
  deletions: number
  dateSum: number
  shas: Set<string>
  latestTimestamp?: number
}

/**
 * Converts a file's commit list into commit groups (Python parity).
 * Consecutive commits by the same author for the same file are grouped.
 */
export function buildCommitGroups(
  commits: AnalysisCommit[],
  filePath: string,
): CommitGroup[] {
  const groups: CommitGroup[] = []

  for (const commit of commits) {
    const fileEntry = commit.files.find((f) => f.path === filePath)
    if (!fileEntry) continue

    const authorKey = `${commit.authorName}\0${commit.authorEmail}`
    const last = groups[groups.length - 1]

    if (last && `${last.author}` === authorKey && last.path === filePath) {
      last.insertions += fileEntry.insertions
      last.deletions += fileEntry.deletions
      last.dateSum += commit.timestamp * fileEntry.insertions
      last.shas.add(commit.sha)
      last.latestTimestamp = Math.max(
        last.latestTimestamp ?? 0,
        commit.timestamp,
      )
    } else {
      groups.push({
        author: authorKey,
        path: filePath,
        insertions: fileEntry.insertions,
        deletions: fileEntry.deletions,
        dateSum: commit.timestamp * fileEntry.insertions,
        shas: new Set([commit.sha]),
        latestTimestamp: commit.timestamp,
      })
    }
  }

  return groups
}

/**
 * Reduces overlap across per-file commit group lists (Python parity).
 *
 * Algorithm: sort files ascending by commit-group count. Process from
 * longest to shortest — for each file's tail commit groups, remove matching
 * trailing groups from shorter files.
 *
 * This removes duplicate rename-history tails when `--follow` traces a
 * renamed file's history across two paths.
 */
export function reduceCommitGroupOverlap(
  fileGroupsMap: Map<string, CommitGroup[]>,
): void {
  const files = [...fileGroupsMap.keys()]
  files.sort(
    (a, b) =>
      (fileGroupsMap.get(a)?.length ?? 0) - (fileGroupsMap.get(b)?.length ?? 0),
  )

  while (files.length > 0) {
    const longest = files.pop()
    if (!longest) break
    const longestGroups = fileGroupsMap.get(longest)
    if (!longestGroups) continue

    for (const shorter of files) {
      const shorterGroups = fileGroupsMap.get(shorter)
      if (!shorterGroups) continue
      let i = -1
      while (
        shorterGroups.length > 0 &&
        Math.abs(i) <= longestGroups.length &&
        commitGroupsEqual(
          longestGroups[longestGroups.length + i],
          shorterGroups[shorterGroups.length - 1],
        )
      ) {
        shorterGroups.pop()
        i--
      }
    }
  }
}

function commitGroupsEqual(
  a: CommitGroup | undefined,
  b: CommitGroup | undefined,
): boolean {
  if (!a || !b) return false
  return (
    a.author === b.author &&
    a.insertions === b.insertions &&
    a.deletions === b.deletions &&
    a.shas.size === b.shas.size &&
    [...a.shas].every((sha) => b.shas.has(sha))
  )
}
