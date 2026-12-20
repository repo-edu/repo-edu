import type { AnalysisCommit } from "@repo-edu/domain/analysis"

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
 * Group consecutive commits by author for this path alone. One commit can
 * make the same number of changes to several unrelated files.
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
