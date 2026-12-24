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

const FULL_COMMIT_OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const WHOLE_NUMBER_RE = /^\d+$/

const strictUtf8Decoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
})
const lenientUtf8Decoder = new TextDecoder("utf-8", {
  fatal: false,
  ignoreBOM: true,
})
const COMMIT_DELIMITER_BYTES = new TextEncoder().encode(COMMIT_DELIMITER)

export function splitNullBytes(bytes: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = []
  let start = 0
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index] === 0x00) {
      parts.push(bytes.subarray(start, index))
      start = index + 1
    }
  }
  parts.push(bytes.subarray(start))
  return parts
}

export function decodeStrictUtf8Path(bytes: Uint8Array): string {
  try {
    return strictUtf8Decoder.decode(bytes)
  } catch {
    throw new Error("File path contains bytes that are not valid UTF-8.")
  }
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function decodeStrictField(bytes: Uint8Array, label: string): string {
  try {
    return strictUtf8Decoder.decode(bytes)
  } catch {
    throw new Error(`Invalid UTF-8 in ${label} field of git log output.`)
  }
}

function parseWholeNumber(value: string, label: string): number {
  if (!WHOLE_NUMBER_RE.test(value)) {
    throw new Error(`Invalid ${label} '${value}' in git log output.`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Out-of-range ${label} '${value}' in git log output.`)
  }
  return parsed
}

/** Read Git's NUL-delimited headers and `--numstat -z` records in order. */
export function parseLogOutput(stdout: Uint8Array): AnalysisCommit[] {
  if (stdout.length === 0) return []

  const commits: AnalysisCommit[] = []
  const fields = splitNullBytes(stdout)
  let index = 0

  while (index < fields.length) {
    const boundary = fields[index++]
    if (!bytesEqual(boundary, COMMIT_DELIMITER_BYTES)) {
      throw new Error("Unexpected commit boundary marker in git log output.")
    }

    // Five header fields plus the field following the header's trailing NUL.
    if (index + 5 >= fields.length) {
      throw new Error("Truncated commit header in git log output.")
    }

    const sha = decodeStrictField(fields[index++], "commit OID")
    if (!FULL_COMMIT_OID_RE.test(sha)) {
      throw new Error(`Invalid commit OID '${sha}' in git log output.`)
    }
    const timestampRaw = decodeStrictField(fields[index++], "timestamp")
    const timestamp = parseWholeNumber(timestampRaw, "commit timestamp")
    const authorName = lenientUtf8Decoder.decode(fields[index++])
    const authorEmail = lenientUtf8Decoder.decode(fields[index++])
    const message = lenientUtf8Decoder.decode(fields[index++])

    const files: AnalysisCommit["files"] = []
    const nextField = fields[index]
    const hasNoNumstatEntries =
      nextField.length === 0 ||
      (nextField.length === 1 && nextField[0] === 0x0a)
    if (hasNoNumstatEntries) {
      // Commit has no numstat entries: an empty field for an empty commit, or
      // a lone LF when Git prints the diff separator before filtering every
      // entry out (for example, whitespace-only edits under `-w`).
      index++
    } else {
      let isFirstFile = true
      while (index < fields.length && fields[index].length > 0) {
        let entryBytes = fields[index++]
        if (isFirstFile) {
          if (entryBytes[0] !== 0x0a) {
            throw new Error(
              "Expected newline before first numstat entry in git log output.",
            )
          }
          entryBytes = entryBytes.subarray(1)
          isFirstFile = false
        }

        const firstTab = entryBytes.indexOf(0x09)
        if (firstTab === -1) {
          throw new Error("Missing first tab in git log numstat entry.")
        }
        const secondTab = entryBytes.indexOf(0x09, firstTab + 1)
        if (secondTab === -1) {
          throw new Error("Missing second tab in git log numstat entry.")
        }

        const addedRaw = decodeStrictField(
          entryBytes.subarray(0, firstTab),
          "insertions",
        )
        const removedRaw = decodeStrictField(
          entryBytes.subarray(firstTab + 1, secondTab),
          "deletions",
        )
        let insertions: number
        let deletions: number
        if (addedRaw === "-" && removedRaw === "-") {
          insertions = 0
          deletions = 0
        } else if (
          WHOLE_NUMBER_RE.test(addedRaw) &&
          WHOLE_NUMBER_RE.test(removedRaw)
        ) {
          insertions = parseWholeNumber(addedRaw, "insertions")
          deletions = parseWholeNumber(removedRaw, "deletions")
        } else {
          throw new Error(
            `Invalid numstat counts '${addedRaw}\t${removedRaw}' in git log output.`,
          )
        }

        const inlinePathBytes = entryBytes.subarray(secondTab + 1)
        let path: string
        if (inlinePathBytes.length > 0) {
          path = decodeStrictUtf8Path(inlinePathBytes)
        } else {
          // A rename or copy gives the old and new names in separate fields.
          if (index + 1 >= fields.length) {
            throw new Error("Truncated rename record in git log output.")
          }
          const oldPathBytes = fields[index++]
          const newPathBytes = fields[index++]
          if (oldPathBytes.length === 0 || newPathBytes.length === 0) {
            throw new Error("Empty file path in git log rename record.")
          }
          decodeStrictUtf8Path(oldPathBytes)
          path = decodeStrictUtf8Path(newPathBytes)
        }

        files.push({ path, insertions, deletions })
      }

      if (index >= fields.length) {
        throw new Error("Missing NUL terminator after git log numstat records.")
      }
      // Consume the empty field after the final numstat entry's trailing NUL.
      index++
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
