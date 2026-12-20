import type { AnalysisCommit } from "@repo-edu/domain/analysis"

export type CommitGroup = {
  author: string
  insertions: number
  deletions: number
  dateSum: number
  shas: Set<string>
  latestTimestamp?: number
}

/**
 * Group consecutive commits by author in one filtered `git log --follow`.
 * Git lists only the followed file, even when its recorded name changes.
 */
export function buildCommitGroups(commits: AnalysisCommit[]): CommitGroup[] {
  const groups: CommitGroup[] = []

  for (const commit of commits) {
    const [fileEntry] = commit.files
    if (!fileEntry) continue

    const authorKey = `${commit.authorName}\0${commit.authorEmail}`
    const last = groups[groups.length - 1]

    if (last?.author === authorKey) {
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
