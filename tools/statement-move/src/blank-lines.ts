import ts from "typescript"

/**
 * The engine does not keep the blank lines around the statements it moves,
 * and the later `pnpm fix` run adds none. It prints a statement that carries
 * `export` or another modifier with the blank line that stood before it, but
 * after the statement's leading comments. It prints every other statement
 * without that line. These functions read the blank lines from the saved
 * source and put them back into the text the engine inserts into the target.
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
 * Gives each moved statement the blank lines the saved source held at it.
 * `changes` are the engine's changes to the target, whose text before them is
 * `targetText`. `blankLines` has one entry per moved statement, in the order
 * moved.
 *
 * The engine inserts the moved statements as one run in that order, each as
 * one statement, and as the last statements of the text it inserts. Every
 * other change to the target holds imports only or replaces existing text. A
 * statement that starts the target gets no line before it.
 */
export function restoreBlankLines(
  fileName: string,
  targetText: string,
  changes: readonly ts.TextChange[],
  blankLines: readonly BlankLines[],
): ts.TextChange[] {
  let restored = false
  const result = changes.map((change) => {
    if (change.span.length > 0) {
      return change
    }
    const inserted = ts.createSourceFile(
      fileName,
      change.newText,
      ts.ScriptTarget.Latest,
    )
    const statements = inserted.statements.filter(
      (statement) =>
        !ts.isImportDeclaration(statement) &&
        !ts.isImportEqualsDeclaration(statement),
    )
    if (statements.length === 0) {
      return change
    }
    const first = statements.length - blankLines.length
    if (restored || first < 0) {
      throw new Error(
        "the language service did not insert the moved statements as one run",
      )
    }
    restored = true

    const targetBefore = targetText.slice(0, change.span.start)
    const codeBefore = targetBefore.trimEnd()
    // In ascending order, so the last applies first and no position shifts.
    const edits: ts.TextChange[] = []
    for (const [index, wanted] of blankLines.entries()) {
      const { before, afterComments } = gapsAt(
        inserted,
        statements[first + index],
      )
      // The gap of a statement that starts the inserted text goes on into
      // the target's text before the insertion.
      const startsInsertion = before.start === 0
      const outside = startsInsertion
        ? lineBreaks(targetBefore.slice(codeBefore.length))
        : 0
      const startsTarget = startsInsertion && codeBefore.length === 0
      if (
        wanted.before &&
        !startsTarget &&
        lineBreaks(before.text) + outside === 1
      ) {
        // Beside the gap's own line break, or first when that break is the
        // target's.
        const lineBreak = Math.max(before.text.lastIndexOf("\n"), 0)
        edits.push({
          span: { start: before.start + lineBreak, length: 0 },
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
          edits.push({
            span: { start: gap.start, length: gap.text.length },
            newText: blank ? "\n\n" : "\n",
          })
        }
      }
    }
    let newText = change.newText
    for (const { span, newText: text } of edits.reverse()) {
      newText = `${newText.slice(0, span.start)}${text}${newText.slice(span.start + span.length)}`
    }
    return { ...change, newText }
  })
  if (!restored) {
    throw new Error(
      "the language service inserted no moved statement into the target",
    )
  }
  return result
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
