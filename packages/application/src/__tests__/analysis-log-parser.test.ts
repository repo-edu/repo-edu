import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  COMMIT_DELIMITER,
  parseLogOutput,
} from "../analysis-workflows/log-parser.js"

const sha = "a".repeat(40)

function logEntry(message: string, ...records: string[]): string {
  const header = [
    COMMIT_DELIMITER,
    sha,
    "1700000000",
    "Alice",
    "alice@example.com",
    message,
    "",
  ].join("\0")
  return records.length === 0 ? header : `${header}\n${records.join("\0")}\0`
}

describe("log-parser parseLogOutput", () => {
  it("returns empty array for empty output", () => {
    assert.deepEqual(parseLogOutput(""), [])
    assert.deepEqual(parseLogOutput("   "), [])
  })

  it("reads a full commit header and both text and binary changes", () => {
    const stdout = logEntry(
      "Initial commit\n",
      "10\t5\tsrc/main.ts",
      "-\t-\timage.png",
    )
    assert.deepEqual(parseLogOutput(stdout), [
      {
        sha,
        timestamp: 1700000000,
        authorName: "Alice",
        authorEmail: "alice@example.com",
        message: "Initial commit",
        files: [
          { path: "src/main.ts", insertions: 10, deletions: 5 },
          { path: "image.png", insertions: 0, deletions: 0 },
        ],
      },
    ])
  })

  it("separates commits even when one has no files", () => {
    const stdout = [
      logEntry("First", "5\t0\tfile1.ts"),
      logEntry("Empty commit"),
      logEntry("Last", "3\t1\tfile2.ts"),
    ].join("\0")
    assert.deepEqual(
      parseLogOutput(stdout).map(({ message, files }) => [
        message,
        files.map((file) => file.path),
      ]),
      [
        ["First", ["file1.ts"]],
        ["Empty commit", []],
        ["Last", ["file2.ts"]],
      ],
    )
  })

  it("preserves literal names including rename notation, whitespace and line breaks", () => {
    const paths = [
      "src/x => y.ts",
      "src/{old.ts => new.ts}",
      " main.ts ",
      "src/tab\tand\nnewline\r\n",
      `src/${COMMIT_DELIMITER}.ts`,
    ]
    const stdout = logEntry(
      "Add files",
      ...paths.map((path) => `1\t0\t${path}`),
    )
    const [commit] = parseLogOutput(stdout)
    assert.deepEqual(
      commit.files.map((file) => file.path),
      paths,
    )
  })

  it("uses the exact new name after an empty path and resumes at the next count", () => {
    const path = " src/new => file\n.ts "
    const stdout = logEntry(
      "Rename files",
      `8\t2\t\0src/old.ts\0${path}`,
      `0\t0\t\0other.ts\0${COMMIT_DELIMITER}`,
      "1\t0\tlast.ts",
    )
    const [commit] = parseLogOutput(stdout)
    assert.deepEqual(commit.files, [
      { path, insertions: 8, deletions: 2 },
      { path: COMMIT_DELIMITER, insertions: 0, deletions: 0 },
      { path: "last.ts", insertions: 1, deletions: 0 },
    ])
  })

  it("keeps pasted change counts and boundary text inside the message", () => {
    const message = `Summary\n\n8\t2\tmain.ts\n${COMMIT_DELIMITER}`
    const stdout = logEntry(`${message}\n`, "1\t0\tmain.ts")
    const [commit] = parseLogOutput(stdout)
    assert.equal(commit.message, message)
    assert.deepEqual(commit.files, [
      { path: "main.ts", insertions: 1, deletions: 0 },
    ])
  })
})
