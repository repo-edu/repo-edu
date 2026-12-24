import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { parseBlameOutput } from "../analysis-workflows/blame-parser.js"

describe("blame-parser parseBlameOutput", () => {
  it("returns empty lines for empty output", () => {
    const result = parseBlameOutput("test.ts", "")
    assert.equal(result.path, "test.ts")
    assert.equal(result.lines.length, 0)
  })

  it("parses a single blame entry", () => {
    const stdout = [
      "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2 1 1 1",
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Alice",
      "committer-mail <alice@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary Initial commit",
      "filename test.ts",
      "\tconst x = 1",
    ].join("\n")

    const result = parseBlameOutput("test.ts", stdout)
    assert.equal(result.lines.length, 1)
    assert.equal(
      result.lines[0].sha,
      "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
    )
    assert.equal(result.lines[0].authorName, "Alice")
    assert.equal(result.lines[0].authorEmail, "alice@example.com")
    assert.equal(result.lines[0].timestamp, 1700000000)
    assert.equal(result.lines[0].lineNumber, 1)
    assert.equal(result.lines[0].content, "const x = 1")
    assert.equal(result.lines[0].message, "Initial commit")
  })

  it("handles multiple lines from same commit (metadata reuse)", () => {
    const oid = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2"
    const stdout = [
      `${oid} 1 1 2`,
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Alice",
      "committer-mail <alice@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary Initial",
      "filename test.ts",
      "\tline one",
      `${oid} 2 2`,
      "filename test.ts",
      "\tline two",
    ].join("\n")

    const result = parseBlameOutput("test.ts", stdout)
    assert.equal(result.lines.length, 2)
    assert.equal(result.lines[0].content, "line one")
    assert.equal(result.lines[0].lineNumber, 1)
    assert.equal(result.lines[1].content, "line two")
    assert.equal(result.lines[1].lineNumber, 2)
    // Both should share the same author metadata
    assert.equal(result.lines[1].authorName, "Alice")
  })

  it("handles multiple commits in one file", () => {
    const oid1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const oid2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    const stdout = [
      `${oid1} 1 1 1`,
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Alice",
      "committer-mail <alice@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary First",
      "filename test.ts",
      "\tline from alice",
      `${oid2} 2 2 1`,
      "author Bob",
      "author-mail <bob@example.com>",
      "author-time 1700000100",
      "author-tz +0000",
      "committer Bob",
      "committer-mail <bob@example.com>",
      "committer-time 1700000100",
      "committer-tz +0000",
      "summary Second",
      "filename test.ts",
      "\tline from bob",
    ].join("\n")

    const result = parseBlameOutput("test.ts", stdout)
    assert.equal(result.lines.length, 2)
    assert.equal(result.lines[0].authorName, "Alice")
    assert.equal(result.lines[1].authorName, "Bob")
  })

  it("keeps line numbers and returning authors for 64-character commit IDs", () => {
    const alice = "a".repeat(64)
    const bob = "b".repeat(64)
    const stdout = [
      `${alice} 11 1 1`,
      "author Alice",
      "author-mail <alice@example.com>",
      "author-time 1700000000",
      "filename test.ts",
      "\tfirst",
      `${bob} 1 2 1`,
      "author Bob",
      "author-mail <bob@example.com>",
      "author-time 1700000100",
      "filename test.ts",
      "\tsecond",
      `${alice} 12 3 1`,
      "\tthird",
    ].join("\n")

    const { lines } = parseBlameOutput("test.ts", stdout)
    assert.deepEqual(
      lines.map((line) => [line.lineNumber, line.sha, line.authorName]),
      [
        [1, alice, "Alice"],
        [2, bob, "Bob"],
        [3, alice, "Alice"],
      ],
    )
  })

  it("strips angle brackets from email", () => {
    const oid = "cccccccccccccccccccccccccccccccccccccccc"
    const stdout = [
      `${oid} 1 1 1`,
      "author Carol",
      "author-mail <carol@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "committer Carol",
      "committer-mail <carol@example.com>",
      "committer-time 1700000000",
      "committer-tz +0000",
      "summary Commit",
      "filename test.ts",
      "\tcode",
    ].join("\n")

    const result = parseBlameOutput("test.ts", stdout)
    assert.equal(result.lines[0].authorEmail, "carol@example.com")
  })

  it("uses final line number from porcelain header rather than original line number", () => {
    const oid = "dddddddddddddddddddddddddddddddddddddddd"
    const stdout = [
      `${oid} 50 1 2`,
      "author Dana",
      "author-mail <dana@example.com>",
      "author-time 1700000000",
      "summary Move line",
      "filename test.ts",
      "\tconst moved = true",
      `${oid} 51 2`,
      "\tconst next = false",
    ].join("\n")

    const result = parseBlameOutput("test.ts", stdout)
    assert.deepEqual(
      result.lines.map((line) => line.lineNumber),
      [1, 2],
    )
  })

  it("allows unknown header lines, empty author fields and keeps CRLF line endings", () => {
    const oid = "e".repeat(40)
    const stdout = [
      `${oid} 1 1 2`,
      "author ",
      "author-mail <>",
      "author-time 0",
      "boundary",
      "future-flag",
      "future-metadata some value",
      "filename test.ts",
      "\tconst a = 1\r",
      `${oid} 2 2`,
      "ignored",
      "\tconst b = 2",
      "",
    ].join("\n")

    const result = parseBlameOutput("test.ts", stdout)
    assert.deepEqual(result.lines, [
      {
        sha: oid,
        authorName: "",
        authorEmail: "",
        timestamp: 0,
        lineNumber: 1,
        content: "const a = 1\r",
        message: "",
      },
      {
        sha: oid,
        authorName: "",
        authorEmail: "",
        timestamp: 0,
        lineNumber: 2,
        content: "const b = 2",
        message: "",
      },
    ])
  })

  it("refuses malformed blocks, line-number gaps and missing author fields", () => {
    const oid1 = "a".repeat(40)
    const oid2 = "b".repeat(40)
    const validBlock = (oid: string, finalLine: number, code: string) =>
      [
        `${oid} ${finalLine} ${finalLine} 1`,
        "author Alice",
        "author-mail <alice@example.com>",
        "author-time 1700000000",
        "filename test.ts",
        `\t${code}`,
      ].join("\n")

    const invalidInputs: [string, string][] = [
      ["whitespace-only output", "   "],
      ["single newline", "\n"],
      ["trailing blank line", `${validBlock(oid1, 1, "x")}\n\n`],
      ["orphan content line", "\tconst x = 1\n"],
      [
        "two content lines without header",
        `${validBlock(oid1, 1, "x")}\n\ty\n`,
      ],
      [
        "abbreviated commit OID",
        [
          "abc1234 1 1 1",
          "author Alice",
          "author-mail <alice@example.com>",
          "author-time 1700000000",
          "\tconst x = 1",
        ].join("\n"),
      ],
      [
        "trailing garbage on OID line",
        [
          `${oid1} 1 1 1 extra`,
          "author Alice",
          "author-mail <alice@example.com>",
          "author-time 1700000000",
          "\tconst x = 1",
        ].join("\n"),
      ],
      ["starts at line 7 instead of line 1", validBlock(oid1, 7, "x")],
      [
        "gap in line numbers (1 then 3)",
        `${validBlock(oid1, 1, "x")}\n${validBlock(oid2, 3, "y")}`,
      ],
      [
        "duplicate line number (1 then 1)",
        `${validBlock(oid1, 1, "x")}\n${validBlock(oid2, 1, "y")}`,
      ],
      [
        "missing author name on first block",
        [
          `${oid1} 1 1 1`,
          "author-mail <alice@example.com>",
          "author-time 1700000000",
          "\tconst x = 1",
        ].join("\n"),
      ],
      [
        "missing author-mail on first block",
        [
          `${oid1} 1 1 1`,
          "author Alice",
          "author-time 1700000000",
          "\tconst x = 1",
        ].join("\n"),
      ],
      [
        "missing author-time on first block",
        [
          `${oid1} 1 1 1`,
          "author Alice",
          "author-mail <alice@example.com>",
          "\tconst x = 1",
        ].join("\n"),
      ],
      [
        "malformed author-mail without angle brackets",
        [
          `${oid1} 1 1 1`,
          "author Alice",
          "author-mail alice@example.com",
          "author-time 1700000000",
          "\tconst x = 1",
        ].join("\n"),
      ],
      [
        "non-numeric author-time",
        [
          `${oid1} 1 1 1`,
          "author Alice",
          "author-mail <alice@example.com>",
          "author-time not-a-number",
          "\tconst x = 1",
        ].join("\n"),
      ],
      [
        "truncated block missing content line at EOF",
        [
          `${oid1} 1 1 1`,
          "author Alice",
          "author-mail <alice@example.com>",
          "author-time 1700000000",
          "filename test.ts",
        ].join("\n"),
      ],
      [
        "missing content line before next OID header",
        [
          `${oid1} 1 1 1`,
          "author Alice",
          "author-mail <alice@example.com>",
          "author-time 1700000000",
          validBlock(oid2, 2, "y"),
        ].join("\n"),
      ],
      [
        "unexpected non-header line inside block",
        [
          `${oid1} 1 1 1`,
          "gpg: Signature made",
          "author Alice",
          "author-mail <alice@example.com>",
          "author-time 1700000000",
          "\tconst x = 1",
        ].join("\n"),
      ],
    ]

    for (const [label, stdout] of invalidInputs) {
      assert.throws(() => parseBlameOutput("test.ts", stdout), Error, label)
    }
  })
})
