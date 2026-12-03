import ts from "typescript"
import { MoveInputError } from "./input-error.js"

/**
 * The engine does not keep the blank lines around the statements it moves,
 * and the later `pnpm fix` run adds none. It prints a statement that carries
 * `export` or another modifier with the blank line that stood before it, but
 * after the statement's leading comments. It prints every other statement
 * without that line. These functions read the blank lines from the saved
 * source and put them back into the target as the engine's changes left it.
 */

/** Where the saved source holds a blank line at one statement. */
export interface BlankLines {
  /**
   * Before the statement's first line, which is its first leading comment's
   * when it has one.
   */
  readonly before: boolean
  /**
   * After each of its leading comments: before the next comment, or before
   * the statement's code after the last one.
   */
  readonly afterComments: readonly boolean[]
}

export function blankLinesAt(
  file: ts.SourceFile,
  statement: ts.Statement,
): BlankLines {
  const { before, afterComments } = gapsAt(file, statement)
  return {
    before: lineBreaks(before.text) > 1,
    afterComments: afterComments.map((gap) => lineBreaks(gap.text) > 1),
  }
}

/**
 * The changes that give each moved statement the blank lines the saved source
 * held at it. `targetText` is the target after `changes`, the engine's changes
 * to it. `blankLines` has one entry per moved statement, in the order moved.
 *
 * The moved statements are the whole statements of the target, imports aside,
 * that lie inside the text one of the engine's changes wrote. A name the
 * engine adds to an import the target already held is no whole statement, so
 * it never counts. A statement that starts the target gets no line before it.
 */
export function blankLineChanges(
  fileName: string,
  targetText: string,
  changes: readonly ts.TextChange[],
  blankLines: readonly BlankLines[],
): ts.TextChange[] {
  const target = ts.createSourceFile(
    fileName,
    targetText,
    ts.ScriptTarget.Latest,
  )
  const written = writtenSpans(changes)
  const moved = target.statements.filter((statement) => {
    if (
      ts.isImportDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement)
    ) {
      return false
    }
    const start = statement.getStart(target)
    return written.some(
      (span) => span.start <= start && statement.end <= ts.textSpanEnd(span),
    )
  })
  if (moved.length !== blankLines.length) {
    throw new MoveInputError(
      `the language service wrote ${moved.length} whole statements into the target for the ${blankLines.length} moved, so their blank lines cannot be restored`,
    )
  }

  // In ascending order, as the statements and each one's gaps are.
  const result: ts.TextChange[] = []
  for (const [index, wanted] of blankLines.entries()) {
    const { before, afterComments } = gapsAt(target, moved[index])
    if (wanted.before && before.start > 0 && lineBreaks(before.text) === 1) {
      result.push({
        span: {
          start: before.start + before.text.lastIndexOf("\n"),
          length: 0,
        },
        newText: "\n",
      })
    }
    // The gaps after comments match the source's one for one only when the
    // engine printed as many comments as the source holds.
    if (afterComments.length !== wanted.afterComments.length) {
      continue
    }
    for (const [comment, gap] of afterComments.entries()) {
      const blank = wanted.afterComments[comment]
      if (blank !== lineBreaks(gap.text) > 1) {
        result.push({
          span: { start: gap.start, length: gap.text.length },
          newText: blank ? "\n\n" : "\n",
        })
      }
    }
  }
  return result
}

/**
 * Where each change's new text lies in the text after all of them. The
 * changes are ascending and refer to the text before any of them, and changes
 * at one position keep their given order.
 */
function writtenSpans(changes: readonly ts.TextChange[]): ts.TextSpan[] {
  let shift = 0
  return changes.map(({ span, newText }) => {
    const start = span.start + shift
    shift += newText.length - span.length
    return { start, length: newText.length }
  })
}

/** The text between two pieces of code or comment, and where it starts. */
interface Gap {
  readonly start: number
  readonly text: string
}

/**
 * The gap before a statement's first line and the gap after each of its
 * leading comments. A comment on the line of the code before the statement
 * belongs to that code and sits inside the first gap.
 */
function gapsAt(
  file: ts.SourceFile,
  statement: ts.Statement,
): { readonly before: Gap; readonly afterComments: readonly Gap[] } {
  const start = statement.getFullStart()
  const code = statement.getStart(file)
  const comments = ts.getLeadingCommentRanges(file.text, start) ?? []
  return {
    before: {
      start,
      text: file.text.slice(start, comments[0]?.pos ?? code),
    },
    afterComments: comments.map((comment, index) => ({
      start: comment.end,
      text: file.text.slice(comment.end, comments[index + 1]?.pos ?? code),
    })),
  }
}

function lineBreaks(text: string): number {
  return text.split("\n").length - 1
}
