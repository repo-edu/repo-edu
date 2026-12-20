import type { AnalysisCommit } from "@repo-edu/domain/analysis"

// Read this marker only in the field where a commit can begin. Its text
// can also occur in a message or filename.
export const COMMIT_DELIMITER = "---commit-boundary---"

/**
 * Both histories request the full commit ID for revision exclusions,
 * the committer timestamp, the author name and email and the full message.
 * Each field ends with NUL, including the message.
 */
export const LOG_PRETTY_FORMAT = `${COMMIT_DELIMITER}%x00%H%x00%ct%x00%aN%x00%aE%x00%B%x00`

/** Read Git's NUL-delimited headers and `--numstat -z` records in order. */
export function parseLogOutput(stdout: string): AnalysisCommit[] {
  const commits: AnalysisCommit[] = []
  const fields = stdout.split("\0")
  let index = 0

  while (index < fields.length) {
    if (fields[index++] !== COMMIT_DELIMITER) continue
    const sha = fields[index++]
    const timestamp = Number.parseInt(fields[index++], 10)
    const authorName = fields[index++]
    const authorEmail = fields[index++]
    const message = fields[index++]
    if (!sha || Number.isNaN(timestamp) || message === undefined) continue

    const files: AnalysisCommit["files"] = []
    while (index < fields.length && fields[index] !== COMMIT_DELIMITER) {
      // Git adds a newline before the first count. Everything after
      // the second tab belongs to the path, including tabs and newlines.
      const match = /^\n?(\d+|-)\t(\d+|-)\t(.*)$/s.exec(fields[index++])
      if (!match) continue
      const [, added, removed, inlinePath] = match
      let path = inlinePath
      if (path === "") {
        // A rename or copy gives the old and new names in separate fields.
        index++
        path = fields[index++]
      }
      if (!path) continue
      files.push({
        path,
        insertions: added === "-" ? 0 : Number(added),
        deletions: removed === "-" ? 0 : Number(removed),
      })
    }

    commits.push({
      sha,
      authorName,
      authorEmail,
      timestamp,
      message: message.replace(/\n+$/, ""),
      files,
    })
  }
  return commits
}
