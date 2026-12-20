import type { ExaminationCodeExcerpt } from "@repo-edu/application-contract"
import type { BlameResult, PersonDbSnapshot } from "@repo-edu/domain/analysis"

// Per-member excerpt budget. Larger values give the LLM richer context but
// cost more tokens and wall time; the cap also protects against blame results
// dominated by a single author on a huge file.
const MAX_TOTAL_LINES = 400
const MAX_EXCERPTS = 30
const MAX_LINES_PER_EXCERPT = 40

function normalizeNameForKey(name: string): string {
  return name.trim().split(/\s+/).join(" ").toLowerCase()
}

function normalizeEmailForKey(email: string): string {
  return email.trim().toLowerCase()
}

function identityKey(name: string, email: string): string {
  return `${normalizeEmailForKey(email)}\0${normalizeNameForKey(name)}`
}

export function buildMemberExcerpts(
  blameResult: BlameResult,
  personDb: PersonDbSnapshot,
  personId: string,
): ExaminationCodeExcerpt[] {
  const excerpts: ExaminationCodeExcerpt[] = []
  let totalLines = 0

  for (const fileBlame of blameResult.fileBlames) {
    let current: ExaminationCodeExcerpt | undefined
    let previousLineNumber = 0
    for (const line of fileBlame.lines) {
      const key = identityKey(line.authorName, line.authorEmail)
      if (personDb.identityIndex.get(key) !== personId) continue

      if (!current || line.lineNumber !== previousLineNumber + 1) {
        if (excerpts.length === MAX_EXCERPTS) return excerpts
        current = {
          filePath: fileBlame.path,
          startLine: line.lineNumber,
          lines: [],
        }
        excerpts.push(current)
      }
      // A long run contributes only its first excerpt, even across the cap.
      previousLineNumber = line.lineNumber
      if (current.lines.length === MAX_LINES_PER_EXCERPT) continue
      current.lines.push(line.content)
      totalLines++
      if (totalLines === MAX_TOTAL_LINES) return excerpts
    }
  }

  return excerpts
}

export function buildExcerptFileSources(
  blameResult: BlameResult,
  excerpts: readonly ExaminationCodeExcerpt[],
): Record<string, string> {
  const requested = new Set(excerpts.map((excerpt) => excerpt.filePath))
  const sources: Record<string, string> = {}
  for (const fileBlame of blameResult.fileBlames) {
    if (!requested.has(fileBlame.path)) continue
    // A comment can start or end on an excluded line. Restore its context
    // only in the local source used to tokenise the selected excerpts.
    sources[fileBlame.path] = [...fileBlame.lines, ...fileBlame.excludedLines]
      .sort((a, b) => a.lineNumber - b.lineNumber)
      .map((line) => line.content)
      .join("\n")
  }
  return sources
}
