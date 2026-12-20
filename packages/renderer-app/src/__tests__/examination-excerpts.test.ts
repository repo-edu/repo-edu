import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type {
  BlameLine,
  BlameResult,
  PersonDbSnapshot,
} from "@repo-edu/domain/analysis"
import {
  buildExcerptFileSources,
  buildMemberExcerpts,
} from "../components/tabs/examination/build-excerpts.js"

function excerptsForRuns(lengths: number[]) {
  const lines: BlameLine[] = []
  const excludedLines = []
  let lineNumber = 1
  for (const length of lengths) {
    if (lines.length > 0) {
      excludedLines.push({ lineNumber: lineNumber++, content: "// starter" })
    }
    for (let i = 0; i < length; i++) {
      lines.push({
        sha: "b",
        authorName: "Bob",
        authorEmail: "bob@example.com",
        timestamp: 1,
        message: "Student work",
        content: `line ${lineNumber}`,
        lineNumber: lineNumber++,
      })
    }
  }
  const blame: BlameResult = {
    delta: { newPersons: [], newAliases: [], relinkedIdentities: [] },
    authorSummaries: [],
    fileSummaries: [],
    personDbOverlay: {
      persons: [],
      identityIndex: new Map([["bob@example.com\0bob", "p_1"]]),
    },
    fileBlames: [{ path: "main.ts", lines, excludedLines }],
  }
  return buildMemberExcerpts(blame, blame.personDbOverlay, "p_1")
}

describe("examination excerpt selection", () => {
  it("keeps only the remaining 23 lines of the last excerpt", () => {
    const excerpts = excerptsForRuns([...Array(29).fill(13), 40, 1])
    assert.equal(excerpts.length, 30)
    assert.equal(excerpts.flatMap((excerpt) => excerpt.lines).length, 400)
    assert.equal(excerpts[29].lines.length, 23)
    assert.equal(excerpts[29].lines.at(-1), "line 429")
  })

  it("finishes excerpt 30 but skips the run after the next gap", () => {
    const excerpts = excerptsForRuns([...Array(29).fill(1), 3, 1])
    assert.equal(excerpts.length, 30)
    assert.deepEqual(excerpts[29].lines, ["line 59", "line 60", "line 61"])
  })

  it("takes the first 40 lines of a long run and resumes after a gap", () => {
    const excerpts = excerptsForRuns([45, 1])
    assert.deepEqual(
      excerpts.map((excerpt) => excerpt.lines.length),
      [40, 1],
    )
    assert.equal(excerpts[1].startLine, 47)
  })

  it("restores excluded lines only in the local source and keeps excerpt positions", () => {
    const filePath = "src/main.ts"
    const bob = {
      sha: "b",
      authorName: "Bob",
      authorEmail: "bob@example.com",
      timestamp: 1,
      message: "Student work",
    }
    const first = "const n = 1 // my extension was granted"
    const second = "notes */ const y = 2"
    const blame: BlameResult = {
      delta: { newPersons: [], newAliases: [], relinkedIdentities: [] },
      authorSummaries: [],
      fileSummaries: [],
      personDbOverlay: {
        persons: [],
        identityIndex: new Map([["bob@example.com\0bob", "p_1"]]),
      },
      fileBlames: [
        {
          path: filePath,
          lines: [
            { ...bob, lineNumber: 2, content: first },
            { ...bob, lineNumber: 4, content: second },
          ],
          excludedLines: [
            { lineNumber: 1, content: "const x = 1" },
            { lineNumber: 3, content: "/* private" },
          ],
        },
      ],
    }

    const excerpts = buildMemberExcerpts(blame, blame.personDbOverlay, "p_1")

    assert.deepEqual(excerpts, [
      { filePath, startLine: 2, lines: [first] },
      { filePath, startLine: 4, lines: [second] },
    ])
    assert.deepEqual(buildExcerptFileSources(blame, excerpts), {
      [filePath]: ["const x = 1", first, "/* private", second].join("\n"),
    })
  })

  it("includes blame lines from all aliases of a merged author", () => {
    const personDb: PersonDbSnapshot = {
      persons: [
        {
          id: "p_1",
          canonicalName: "Alice",
          canonicalEmail: "alice@example.com",
          aliases: [
            {
              name: "Alice S.",
              email: "alice@example.com",
              evidence: "email-link",
            },
          ],
          commitCount: 0,
        },
      ],
      identityIndex: new Map([
        ["alice@example.com\0alice", "p_1"],
        ["alice@example.com\0alice s.", "p_1"],
      ]),
    }
    const blameResult: BlameResult = {
      personDbOverlay: personDb,
      delta: { newPersons: [], newAliases: [], relinkedIdentities: [] },
      authorSummaries: [],
      fileSummaries: [],
      fileBlames: [
        {
          path: "src/a.ts",
          excludedLines: [],
          lines: [
            {
              sha: "a",
              authorName: "Alice",
              authorEmail: "alice@example.com",
              timestamp: 1,
              lineNumber: 1,
              content: "const one = 1",
              message: "one",
            },
            {
              sha: "b",
              authorName: "Alice S.",
              authorEmail: "alice@example.com",
              timestamp: 2,
              lineNumber: 2,
              content: "const two = 2",
              message: "two",
            },
          ],
        },
      ],
    }

    const excerpts = buildMemberExcerpts(blameResult, personDb, "p_1")

    assert.deepStrictEqual(excerpts, [
      {
        filePath: "src/a.ts",
        startLine: 1,
        lines: ["const one = 1", "const two = 2"],
      },
    ])
  })
})
