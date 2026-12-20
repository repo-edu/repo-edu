import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import type { FileBlame, PersonDbSnapshot } from "@repo-edu/domain/analysis"
import { getTokenizerGrammarAsset } from "@repo-edu/tree-sitter-grammar-assets"
import { Language, Parser } from "web-tree-sitter"
import { processBlameLines } from "../components/tabs/analysis/process-blame-lines.js"
import { classifyBlameComments } from "../components/tabs/analysis/use-blame-comment-classification.js"
import { highlightBlameLines } from "../components/tabs/analysis/use-blame-highlighted-lines.js"
import {
  buildBlameDisplaySource,
  ensureLanguage,
  MAX_HIGHLIGHT_BYTES,
  MAX_HIGHLIGHT_LINES,
} from "../utils/blame-highlighter.js"

const personDb: PersonDbSnapshot = {
  persons: [
    {
      id: "p1",
      canonicalName: "Ada",
      canonicalEmail: "ada@example.test",
      aliases: [],
      commitCount: 2,
    },
    {
      id: "p2",
      canonicalName: "Bob",
      canonicalEmail: "bob@example.test",
      aliases: [],
      commitCount: 1,
    },
  ],
  identityIndex: new Map([
    ["ada@example.test\0ada", "p1"],
    ["bob@example.test\0bob", "p2"],
  ]),
}

function line(
  lineNumber: number,
  content: string,
  authorName = "Ada",
  authorEmail = "ada@example.test",
) {
  return {
    sha: `sha-${lineNumber}`,
    authorName,
    authorEmail,
    timestamp: 1_700_000_000,
    lineNumber,
    content,
    message: "message",
  }
}

describe("processBlameLines", () => {
  it("does not derive comment classification from line numbers", () => {
    const fileBlame: FileBlame = {
      path: "src/example.ts",
      lines: [
        line(10, "const value = 1"),
        line(20, "// comment"),
        line(30, "const next = 2"),
      ],
    }

    const processed = processBlameLines(
      fileBlame,
      personDb,
      new Map(),
      new Set([1]),
    )

    assert.deepEqual(
      processed.map((entry) => [entry.line.lineNumber, entry.isComment]),
      [
        [10, false],
        [20, true],
        [30, false],
      ],
    )
  })

  it("marks every rendered line as non-comment without classification", () => {
    const fileBlame: FileBlame = {
      path: "src/example.ts",
      lines: [line(1, "// comment")],
    }

    const processed = processBlameLines(fileBlame, personDb, new Map(), null)

    assert.equal(processed[0].isComment, false)
  })

  it("indexes highlighted tokens by original line number", async () => {
    const source = buildBlameDisplaySource({
      path: "src/example.ts",
      excludedLines: [],
      lines: [
        line(10, "const value = 1"),
        line(20, "// comment"),
        line(30, "const next = 2"),
      ],
    })
    assert.ok(source)
    await ensureLanguage("typescript")
    const indexed = highlightBlameLines(source, "typescript", "plus")

    assert.deepEqual([...indexed.keys()], [10, 20, 30])
    for (const row of source.file.lines) {
      assert.equal(
        indexed
          .get(row.lineNumber)
          ?.map((token) => token.content)
          .join(""),
        row.content,
      )
    }
  })

  it("uses excluded delimiters to classify and colour only the included rows", async (t) => {
    const content = "const n = 1"
    const file = {
      path: "src/example.ts",
      lines: [line(2, content), line(4, content)],
      excludedLines: [
        { lineNumber: 1, content: "/*" },
        { lineNumber: 3, content: "*/" },
      ],
    }
    const source = buildBlameDisplaySource(file)
    assert.ok(source)
    await Parser.init({
      locateFile: () =>
        fileURLToPath(
          import.meta.resolve("web-tree-sitter/web-tree-sitter.wasm"),
        ),
    })
    const parser = new Parser()
    t.after(() => parser.delete())
    parser.setLanguage(
      await Language.load(
        fileURLToPath(getTokenizerGrammarAsset("ts").assetUrl),
      ),
    )
    const comments = classifyBlameComments(source, { language: "ts", parser })
    const processed = processBlameLines(file, personDb, new Map(), comments)
    assert.deepEqual(
      processed
        .filter((row) => !row.isComment)
        .map((row) => row.line.lineNumber),
      [4],
    )

    await ensureLanguage("typescript")
    const indexed = highlightBlameLines(source, "typescript", "plus")
    assert.deepEqual([...indexed.keys()], [2, 4])
    for (const tokens of indexed.values()) {
      assert.equal(tokens.map((token) => token.content).join(""), content)
    }
    assert.notDeepEqual(
      indexed.get(2)?.[0].htmlStyle,
      indexed.get(4)?.[0].htmlStyle,
    )
  })

  it("counts excluded source against both display limits", () => {
    const file = { path: "src/example.ts", lines: [line(1, "x")] }
    const excludedLines = Array.from(
      { length: MAX_HIGHLIGHT_LINES },
      (_, i) => ({
        lineNumber: i + 2,
        content: "",
      }),
    )
    assert.equal(buildBlameDisplaySource({ ...file, excludedLines }), null)
    assert.equal(
      buildBlameDisplaySource({
        ...file,
        excludedLines: [
          { lineNumber: 2, content: "x".repeat(MAX_HIGHLIGHT_BYTES) },
        ],
      }),
      null,
    )
  })
})
