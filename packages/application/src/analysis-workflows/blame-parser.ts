import type { BlameLine, FileBlame } from "@repo-edu/domain/analysis"

// ---------------------------------------------------------------------------
// Porcelain blame parsing
// ---------------------------------------------------------------------------

const OID_LINE_RE =
  /^([0-9a-f]{40}|[0-9a-f]{64}) ([1-9]\d*) ([1-9]\d*)(?: ([1-9]\d*))?$/
const WHOLE_NUMBER_RE = /^\d+$/
const HEADER_LINE_RE = /^[a-z][a-z0-9_-]*(?: .*)?$/s

type CommitBlameMeta = {
  authorName: string
  authorEmail: string
  timestamp: number
  message: string
}

function parseWholeNumber(value: string, label: string): number {
  if (!WHOLE_NUMBER_RE.test(value)) {
    throw new Error(`Invalid ${label} '${value}' in git blame output.`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Out-of-range ${label} '${value}' in git blame output.`)
  }
  return parsed
}

/**
 * Parses `git blame --porcelain` output into a {@link FileBlame}.
 *
 * Porcelain format emits blocks per source line:
 * ```
 * <full-commit-oid> <orig-line> <final-line> [<group-count>]
 * author <name>
 * author-mail <<email>>
 * author-time <unix-timestamp>
 * ...
 * summary <message>
 * filename <path>
 * \t<code-line>
 * ```
 *
 * For subsequent lines from the same commit, only the OID line and code
 * line are emitted (no metadata block). Unknown header lines stay allowed
 * because Git's porcelain specification reserves them for future additions.
 */
export function parseBlameOutput(filePath: string, stdout: string): FileBlame {
  const lines: BlameLine[] = []

  if (stdout.length === 0) {
    return { path: filePath, lines }
  }

  const body = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout
  if (body.length === 0) {
    throw new Error("Unexpected empty line in git blame output.")
  }

  // Split strictly on LF so CRLF/CR line endings in source lines stay intact.
  const rawLines = body.split("\n")
  const oidMeta = new Map<string, CommitBlameMeta>()
  let index = 0
  let expectedLineNumber = 1

  while (index < rawLines.length) {
    const headerLine = rawLines[index++]
    const oidMatch = OID_LINE_RE.exec(headerLine)
    if (!oidMatch) {
      throw new Error(
        `Expected commit header for line ${expectedLineNumber} in git blame output.`,
      )
    }

    const currentOid = oidMatch[1]
    parseWholeNumber(oidMatch[2], "original line number")
    const finalLine = parseWholeNumber(oidMatch[3], "final line number")
    if (oidMatch[4] !== undefined) {
      parseWholeNumber(oidMatch[4], "group line count")
    }
    if (finalLine !== expectedLineNumber) {
      throw new Error(
        `Expected blame line ${expectedLineNumber}, found ${finalLine}.`,
      )
    }

    const cached = oidMeta.get(currentOid)
    const meta: CommitBlameMeta = cached ?? {
      authorName: "",
      authorEmail: "",
      timestamp: 0,
      message: "",
    }
    let hasAuthorName = cached !== undefined
    let hasAuthorEmail = cached !== undefined
    let hasAuthorTime = cached !== undefined
    let content: string | undefined

    while (index < rawLines.length) {
      const line = rawLines[index++]
      if (line.startsWith("\t")) {
        content = line.slice(1)
        break
      }

      if (OID_LINE_RE.test(line)) {
        throw new Error(
          `Unexpected commit header before content of line ${expectedLineNumber} in git blame output.`,
        )
      }

      if (line.startsWith("author ")) {
        if (!cached) {
          meta.authorName = line.slice(7)
          hasAuthorName = true
        }
        continue
      }

      if (line.startsWith("author-mail ")) {
        const rawMail = line.slice(12)
        if (!rawMail.startsWith("<") || !rawMail.endsWith(">")) {
          throw new Error(
            `Malformed author-mail header '${line}' in git blame output.`,
          )
        }
        if (!cached) {
          meta.authorEmail = rawMail.slice(1, -1)
          hasAuthorEmail = true
        }
        continue
      }

      if (line.startsWith("author-time ")) {
        const timestamp = parseWholeNumber(line.slice(12), "author-time")
        if (!cached) {
          meta.timestamp = timestamp
          hasAuthorTime = true
        }
        continue
      }

      if (line.startsWith("summary ")) {
        if (!cached) {
          meta.message = line.slice(8)
        }
        continue
      }

      if (
        line === "author" ||
        line === "author-mail" ||
        line === "author-time"
      ) {
        throw new Error(
          `Malformed '${line}' header without value in git blame output.`,
        )
      }

      if (!HEADER_LINE_RE.test(line)) {
        throw new Error(
          `Unexpected header line '${line}' for line ${expectedLineNumber} in git blame output.`,
        )
      }
    }

    if (content === undefined) {
      throw new Error(
        `Truncated git blame block for line ${expectedLineNumber}: missing content line.`,
      )
    }

    if (!cached) {
      const missing: string[] = []
      if (!hasAuthorName) missing.push("author")
      if (!hasAuthorEmail) missing.push("author-mail")
      if (!hasAuthorTime) missing.push("author-time")
      if (missing.length > 0) {
        throw new Error(
          `Missing ${missing.join(", ")} for commit ${currentOid} in git blame output.`,
        )
      }
      oidMeta.set(currentOid, meta)
    }

    lines.push({
      sha: currentOid,
      authorName: meta.authorName,
      authorEmail: meta.authorEmail,
      timestamp: meta.timestamp,
      lineNumber: finalLine,
      content,
      message: meta.message,
    })
    expectedLineNumber++
  }

  return { path: filePath, lines }
}
