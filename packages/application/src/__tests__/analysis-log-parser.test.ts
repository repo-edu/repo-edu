import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  COMMIT_DELIMITER,
  parseLogOutput,
} from "../analysis-workflows/log-parser.js"

const sha = "a".repeat(40)
const sha256 = "b".repeat(64)

function toBytes(text: string): Uint8Array {
  return Buffer.from(text, "utf8")
}

function logEntry(
  message: string,
  records: readonly string[] = [],
  oid: string = sha,
): string {
  const header = [
    COMMIT_DELIMITER,
    oid,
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
    assert.deepEqual(parseLogOutput(new Uint8Array(0)), [])
  })

  it("reads a full commit header and both text and binary changes", () => {
    const stdout = logEntry("Initial commit\n", [
      "10\t5\tsrc/main.ts",
      "-\t-\timage.png",
    ])
    assert.deepEqual(parseLogOutput(toBytes(stdout)), [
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

  it("accepts 64-character commit IDs and timestamp 0", () => {
    const stdout = [
      COMMIT_DELIMITER,
      sha256,
      "0",
      "",
      "",
      "",
      "\n1\t0\tmain.ts",
      "",
    ].join("\0")
    assert.deepEqual(parseLogOutput(toBytes(stdout)), [
      {
        sha: sha256,
        timestamp: 0,
        authorName: "",
        authorEmail: "",
        message: "",
        files: [{ path: "main.ts", insertions: 1, deletions: 0 }],
      },
    ])
  })

  it("separates commits even when one has no files", () => {
    const stdout = [
      logEntry("First", ["5\t0\tfile1.ts"]),
      logEntry("Empty commit"),
      logEntry("Last", ["3\t1\tfile2.ts"]),
    ].join("\0")
    assert.deepEqual(
      parseLogOutput(toBytes(stdout)).map(({ message, files }) => [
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

  it("accepts a lone newline after the header when a commit has no file counts", () => {
    const loneNewlineEntry = (message: string, oid: string) =>
      `${[
        COMMIT_DELIMITER,
        oid,
        "1700000000",
        "Alice",
        "alice@example.com",
        message,
      ].join("\0")}\0\n`

    const betweenCommits = [
      logEntry("First", ["5\t0\tfile1.ts"]),
      loneNewlineEntry("Indent only", "b".repeat(40)),
      logEntry("Last", ["3\t1\tfile2.ts"]),
    ].join("\0")
    assert.deepEqual(
      parseLogOutput(toBytes(betweenCommits)).map(({ message, files }) => [
        message,
        files.map((file) => file.path),
      ]),
      [
        ["First", ["file1.ts"]],
        ["Indent only", []],
        ["Last", ["file2.ts"]],
      ],
    )

    const trailingLoneNewline = [
      logEntry("First", ["5\t0\tfile1.ts"]),
      loneNewlineEntry("Final indent only", "c".repeat(40)),
    ].join("\0")
    assert.deepEqual(
      parseLogOutput(toBytes(trailingLoneNewline)).map(({ message, files }) => [
        message,
        files.map((file) => file.path),
      ]),
      [
        ["First", ["file1.ts"]],
        ["Final indent only", []],
      ],
    )
  })

  it("preserves literal names including rename notation, whitespace, line breaks, U+FFFD and leading U+FEFF", () => {
    const paths = [
      "src/x => y.ts",
      "src/{old.ts => new.ts}",
      " main.ts ",
      "src/tab\tand\nnewline\r\n",
      `src/${COMMIT_DELIMITER}.ts`,
      "src/bad\ufffd.ts",
      "\ufeffmain.ts",
    ]
    const stdout = logEntry(
      "Add files",
      paths.map((path) => `1\t0\t${path}`),
    )
    const [commit] = parseLogOutput(toBytes(stdout))
    assert.deepEqual(
      commit.files.map((file) => file.path),
      paths,
    )
  })

  it("uses the exact new name after an empty path and resumes at the next count", () => {
    const path = " src/new => file\n.ts "
    const stdout = logEntry("Rename files", [
      `8\t2\t\0src/old.ts\0${path}`,
      `0\t0\t\0other.ts\0${COMMIT_DELIMITER}`,
      "0\t0\t\0\ufeffold.ts\0\ufeffnew.ts",
      "1\t0\tlast.ts",
    ])
    const [commit] = parseLogOutput(toBytes(stdout))
    assert.deepEqual(commit.files, [
      { path, insertions: 8, deletions: 2 },
      { path: COMMIT_DELIMITER, insertions: 0, deletions: 0 },
      { path: "\ufeffnew.ts", insertions: 0, deletions: 0 },
      { path: "last.ts", insertions: 1, deletions: 0 },
    ])
  })

  it("keeps pasted change counts and boundary text inside the message", () => {
    const message = `Summary\n\n8\t2\tmain.ts\n${COMMIT_DELIMITER}`
    const stdout = logEntry(`${message}\n`, ["1\t0\tmain.ts"])
    const [commit] = parseLogOutput(toBytes(stdout))
    assert.equal(commit.message, message)
    assert.deepEqual(commit.files, [
      { path: "main.ts", insertions: 1, deletions: 0 },
    ])
  })

  it("decodes non-UTF-8 bytes in author text and commit messages leniently", () => {
    const bytes = Buffer.concat([
      Buffer.from(`${COMMIT_DELIMITER}\0${sha}\x001700000000\0Ren`),
      Buffer.from([0xe9]),
      Buffer.from("\0ren"),
      Buffer.from([0xe9]),
      Buffer.from("@example.test\0caf"),
      Buffer.from([0xe9]),
      Buffer.from("\0\n1\t0\tmain.ts\0"),
    ])
    const [commit] = parseLogOutput(bytes)
    assert.equal(commit.authorName, "Ren\ufffd")
    assert.equal(commit.authorEmail, "ren\ufffd@example.test")
    assert.equal(commit.message, "caf\ufffd")
    assert.deepEqual(commit.files, [
      { path: "main.ts", insertions: 1, deletions: 0 },
    ])
  })

  it("refuses malformed commit boundaries, headers, numstat entries and non-UTF-8 file paths", () => {
    const invalidInputs: [string, Uint8Array][] = [
      ["whitespace-only output", toBytes("   ")],
      [
        "leading signature text before commit",
        toBytes(`gpg: Signature made\n${logEntry("Signed", ["1\t0\ta.ts"])}`),
      ],
      [
        "unexpected text between commits",
        toBytes(
          `${logEntry("First", ["1\t0\ta.ts"])}\0gpg: Signature made\n${logEntry("Second", ["1\t0\tb.ts"])}`,
        ),
      ],
      ["extra trailing NUL", toBytes(`${logEntry("First", ["1\t0\ta.ts"])}\0`)],
      [
        "truncated header without trailing NUL",
        toBytes(
          [
            COMMIT_DELIMITER,
            sha,
            "1700000000",
            "Alice",
            "alice@example.com",
            "msg",
          ].join("\0"),
        ),
      ],
      [
        "abbreviated commit OID",
        toBytes(logEntry("Short OID", ["1\t0\ta.ts"], "abc1234")),
      ],
      [
        "uppercase commit OID",
        toBytes(logEntry("Upper OID", ["1\t0\ta.ts"], "A".repeat(40))),
      ],
      [
        "non-numeric timestamp",
        toBytes(
          [
            COMMIT_DELIMITER,
            sha,
            "not-a-ts",
            "Alice",
            "alice@example.com",
            "msg",
            "",
          ].join("\0"),
        ),
      ],
      [
        "negative timestamp",
        toBytes(
          [
            COMMIT_DELIMITER,
            sha,
            "-1",
            "Alice",
            "alice@example.com",
            "msg",
            "",
          ].join("\0"),
        ),
      ],
      [
        "missing newline before first numstat record",
        toBytes(
          [
            COMMIT_DELIMITER,
            sha,
            "1700000000",
            "Alice",
            "alice@example.com",
            "msg",
            "1\t0\ta.ts",
            "",
          ].join("\0"),
        ),
      ],
      [
        "double newline with no numstat entry",
        toBytes(
          [
            COMMIT_DELIMITER,
            sha,
            "1700000000",
            "Alice",
            "alice@example.com",
            "msg",
            "\n\n",
          ].join("\0"),
        ),
      ],
      [
        "extra trailing NUL after lone newline",
        toBytes(
          [
            COMMIT_DELIMITER,
            sha,
            "1700000000",
            "Alice",
            "alice@example.com",
            "msg",
            "\n",
            "",
          ].join("\0"),
        ),
      ],
      [
        "lone newline after a numstat entry",
        toBytes(logEntry("Bad trailing newline", ["1\t0\ta.ts", "\n"])),
      ],
      [
        "missing tab in numstat record",
        toBytes(logEntry("Bad numstat", ["1 0 a.ts"])),
      ],
      [
        "mixed binary and numeric counts",
        toBytes(logEntry("Mixed counts", ["-\t5\ta.ts"])),
      ],
      [
        "truncated rename record",
        toBytes(logEntry("Bad rename", ["0\t0\t\0old.ts"])),
      ],
      [
        "empty rename target path",
        toBytes(logEntry("Empty rename", ["0\t0\t\0old.ts\0"])),
      ],
      [
        "missing trailing NUL after last numstat entry",
        toBytes(
          [
            COMMIT_DELIMITER,
            sha,
            "1700000000",
            "Alice",
            "alice@example.com",
            "msg",
            "\n1\t0\ta.ts",
          ].join("\0"),
        ),
      ],
      [
        "non-UTF-8 byte in inline file path",
        Buffer.concat([
          Buffer.from(
            `${COMMIT_DELIMITER}\0${sha}\x001700000000\0Alice\0alice@example.com\0msg\0\n1\t0\tbad`,
          ),
          Buffer.from([0xe9]),
          Buffer.from(".ts\0"),
        ]),
      ],
      [
        "non-UTF-8 byte in rename old path",
        Buffer.concat([
          Buffer.from(
            `${COMMIT_DELIMITER}\0${sha}\x001700000000\0Alice\0alice@example.com\0msg\0\n0\t0\t\0old`,
          ),
          Buffer.from([0xe9]),
          Buffer.from(".ts\0new.ts\0"),
        ]),
      ],
      [
        "non-UTF-8 byte in rename new path",
        Buffer.concat([
          Buffer.from(
            `${COMMIT_DELIMITER}\0${sha}\x001700000000\0Alice\0alice@example.com\0msg\0\n0\t0\t\0old.ts\0new`,
          ),
          Buffer.from([0xe9]),
          Buffer.from(".ts\0"),
        ]),
      ],
    ]

    for (const [label, bytes] of invalidInputs) {
      assert.throws(() => parseLogOutput(bytes), Error, label)
    }
  })
})
