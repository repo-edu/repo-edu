import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildPersonDbIdentityKey } from "@repo-edu/domain/analysis"
import {
  buildAuthorColorsByPersonId,
  buildAuthorDisplayByPersonId,
  buildRosterMatchByPersonId,
  filterAuthorStats,
  filterFileStats,
  mergeAuthorStats,
  mergeFileStats,
  selectEffectiveBlameFile,
  selectEffectiveBlameVisibleAuthors,
  selectEffectiveFileSelection,
} from "../analysis/analysis-view-models.js"
import { authorColor } from "../utils/author-colors.js"
import {
  makeBaseResult,
  makeBlameResult,
  makeFileStatsWithBreakdown,
} from "./analysis.test-support.js"

describe("analysis view models", () => {
  it("passes raw stats through when blameResult is null", () => {
    const result = makeBaseResult()
    result.fileStats = makeFileStatsWithBreakdown()

    assert.equal(
      mergeAuthorStats({
        result,
        blameResult: null,
        partialAuthorLines: new Map(),
      }),
      result.authorStats,
    )
    assert.equal(
      mergeFileStats({ result, blameResult: null }),
      result.fileStats,
    )
  })

  it("fills author and file LOC from blame summaries", () => {
    const result = makeBaseResult()
    result.fileStats = makeFileStatsWithBreakdown()
    const blameResult = makeBlameResult()

    const authors = mergeAuthorStats({
      result,
      blameResult,
      partialAuthorLines: new Map(),
    })
    const files = mergeFileStats({ result, blameResult })

    const alice = authors.find((a) => a.personId === "p_0000")
    const bob = authors.find((a) => a.personId === "p_0001")
    assert.equal(alice?.lines, 60)
    assert.equal(alice?.linesPercent, 75)
    assert.equal(bob?.lines, 20)
    assert.equal(bob?.linesPercent, 25)

    const file = files[0]
    assert.equal(file.lines, 80)
    assert.equal(file.authorBreakdown.get("p_0000")?.lines, 60)
    assert.equal(file.authorBreakdown.get("p_0001")?.lines, 20)
  })

  it("does not mutate source file stats while merging blame summaries", () => {
    const result = makeBaseResult()
    const sourceFiles = makeFileStatsWithBreakdown()
    const retainedFile = sourceFiles[0]
    const retainedBreakdown = retainedFile.authorBreakdown
    const retainedEntry = retainedBreakdown.get("p_0000")
    result.fileStats = sourceFiles

    const files = mergeFileStats({ result, blameResult: makeBlameResult() })

    assert.notEqual(files[0], retainedFile)
    assert.notEqual(files[0].authorBreakdown, retainedBreakdown)
    assert.notEqual(files[0].authorBreakdown.get("p_0000"), retainedEntry)
    assert.equal(retainedFile.lines, 0)
    assert.equal(retainedBreakdown.get("p_0000")?.lines, 0)
  })

  it("sums author lines across alias entries sharing one personId", () => {
    const result = makeBaseResult()
    result.fileStats = makeFileStatsWithBreakdown()
    const blameResult = {
      ...makeBlameResult(),
      authorSummaries: [
        {
          personId: "p_0000",
          canonicalName: "Alice",
          canonicalEmail: "alice@uni.example.com",
          lines: 40,
          linesPercent: 50,
        },
        {
          personId: "p_0000",
          canonicalName: "Alice Smith",
          canonicalEmail: "alice@work.example.com",
          lines: 20,
          linesPercent: 25,
        },
        {
          personId: "p_0001",
          canonicalName: "Bob",
          canonicalEmail: "bob@uni.example.com",
          lines: 20,
          linesPercent: 25,
        },
      ],
    }

    const authors = mergeAuthorStats({
      result,
      blameResult,
      partialAuthorLines: new Map(),
    })
    const alice = authors.find((a) => a.personId === "p_0000")
    const bob = authors.find((a) => a.personId === "p_0001")
    assert.equal(alice?.lines, 60)
    assert.equal(bob?.lines, 20)
    assert.equal(alice?.linesPercent, 75)
  })

  it("keeps blame-only authors in merged author and file LOC views", () => {
    const result = makeBaseResult()
    result.fileStats = makeFileStatsWithBreakdown()
    result.personDbBaseline = {
      persons: [
        ...result.personDbBaseline.persons,
        {
          id: "p_0002",
          canonicalName: "Carol",
          canonicalEmail: "carol@uni.example.com",
          aliases: [],
          commitCount: 0,
        },
      ],
      identityIndex: new Map([
        ...result.personDbBaseline.identityIndex,
        [buildPersonDbIdentityKey("Carol", "carol@uni.example.com"), "p_0002"],
      ]),
    }
    const blameResult = {
      ...makeBlameResult(),
      authorSummaries: [
        {
          personId: "p_0000",
          canonicalName: "Alice",
          canonicalEmail: "alice@uni.example.com",
          lines: 60,
          linesPercent: 60,
        },
        {
          personId: "p_0001",
          canonicalName: "Bob",
          canonicalEmail: "bob@uni.example.com",
          lines: 20,
          linesPercent: 20,
        },
        {
          personId: "p_0002",
          canonicalName: "Carol",
          canonicalEmail: "carol@uni.example.com",
          lines: 20,
          linesPercent: 20,
        },
      ],
      fileSummaries: [
        {
          path: "src/a.ts",
          lines: 100,
          authorLines: new Map([
            ["p_0000", 60],
            ["p_0001", 20],
            ["p_0002", 20],
          ]),
        },
      ],
      fileBlames: [
        {
          path: "src/a.ts",
          excludedLines: [],
          lines: [
            {
              sha: "sha-carol",
              authorName: "Carol",
              authorEmail: "carol@uni.example.com",
              timestamp: 1_700_000_030,
              lineNumber: 3,
              content: "export const carol = true",
              message: "Carol line",
            },
          ],
        },
      ],
    }

    const authors = mergeAuthorStats({
      result,
      blameResult,
      partialAuthorLines: new Map(),
    })
    const files = mergeFileStats({ result, blameResult })
    const carol = authors.find((author) => author.personId === "p_0002")
    const carolFileBreakdown = files[0].authorBreakdown.get("p_0002")

    assert.deepEqual(
      authors.map((author) => author.personId),
      ["p_0000", "p_0001", "p_0002"],
    )
    assert.equal(carol?.canonicalName, "Carol")
    assert.equal(carol?.commits, 0)
    assert.equal(carol?.lines, 20)
    assert.equal(carol?.linesPercent, 20)
    assert.equal(carol?.weightedActivityTimestamp, 1_700_000_030)
    assert.equal(carolFileBreakdown?.commits, 0)
    assert.equal(carolFileBreakdown?.lines, 20)
  })

  it("projects empty surviving author and file selections back to all", () => {
    const result = makeBaseResult()
    result.fileStats = makeFileStatsWithBreakdown()

    assert.deepEqual(
      filterAuthorStats(result.authorStats, new Set(["missing"])).map(
        (author) => author.personId,
      ),
      ["p_0000", "p_0001"],
    )
    assert.deepEqual(
      filterFileStats({
        merged: result.fileStats,
        fileSelectionMode: "subset",
        selectedFiles: new Set(["missing"]),
      }).map((file) => file.path),
      ["src/a.ts"],
    )
    assert.deepEqual(
      [
        ...selectEffectiveFileSelection({
          fileSelectionMode: "subset",
          selectedFiles: new Set(["missing"]),
          filePaths: result.fileStats.map((file) => file.path),
        }),
      ],
      ["src/a.ts"],
    )
  })

  it("projects stale blame visible authors back to all visible authors", () => {
    assert.equal(
      selectEffectiveBlameVisibleAuthors({
        storedVisibleAuthors: new Set(["missing"]),
        visibleAuthorIds: ["p_0000", "p_0001"],
      }),
      null,
    )
    assert.deepEqual(
      [
        ...(selectEffectiveBlameVisibleAuthors({
          storedVisibleAuthors: new Set(["p_0000", "missing"]),
          visibleAuthorIds: ["p_0000", "p_0001"],
        }) ?? []),
      ],
      ["p_0000"],
    )
  })

  it("derives the effective blame file from explicit choice or largest file", () => {
    const files = [
      { path: "src/alpha.ts", bytes: 100, lines: 10 },
      { path: "src/beta.ts", bytes: 500, lines: 20 },
      { path: "src/gamma.ts", bytes: 300, lines: 90 },
    ]

    assert.equal(
      selectEffectiveBlameFile({
        storedPath: "src/alpha.ts",
        mergedFileStats: [],
        hasBlame: false,
      }),
      null,
    )

    assert.equal(
      selectEffectiveBlameFile({
        storedPath: "src/alpha.ts",
        mergedFileStats: files,
        hasBlame: false,
      }),
      "src/alpha.ts",
    )
    assert.equal(
      selectEffectiveBlameFile({
        storedPath: "src/alpha.ts",
        mergedFileStats: files,
        hasBlame: true,
      }),
      "src/alpha.ts",
    )

    assert.equal(
      selectEffectiveBlameFile({
        storedPath: null,
        mergedFileStats: files,
        hasBlame: false,
      }),
      "src/beta.ts",
    )
    assert.equal(
      selectEffectiveBlameFile({
        storedPath: "src/deleted.ts",
        mergedFileStats: files,
        hasBlame: false,
      }),
      "src/beta.ts",
    )

    assert.equal(
      selectEffectiveBlameFile({
        storedPath: null,
        mergedFileStats: files,
        hasBlame: true,
      }),
      "src/gamma.ts",
    )
    assert.equal(
      selectEffectiveBlameFile({
        storedPath: "src/deleted.ts",
        mergedFileStats: files,
        hasBlame: true,
      }),
      "src/gamma.ts",
    )

    const tied = [
      { path: "src/zeta.ts", bytes: 400, lines: 50 },
      { path: "src/alpha.ts", bytes: 400, lines: 50 },
      { path: "src/middle.ts", bytes: 200, lines: 10 },
    ]
    assert.equal(
      selectEffectiveBlameFile({
        storedPath: null,
        mergedFileStats: tied,
        hasBlame: false,
      }),
      "src/alpha.ts",
    )
    assert.equal(
      selectEffectiveBlameFile({
        storedPath: null,
        mergedFileStats: tied,
        hasBlame: true,
      }),
      "src/alpha.ts",
    )

    const zeroMetric = [
      { path: "src/b.ts", bytes: 0, lines: 0 },
      { path: "src/a.ts", bytes: 0, lines: 0 },
    ]
    assert.equal(
      selectEffectiveBlameFile({
        storedPath: null,
        mergedFileStats: zeroMetric,
        hasBlame: true,
      }),
      "src/a.ts",
    )
  })

  it("indexes roster matches by personId", () => {
    const result = makeBaseResult()
    result.rosterMatches = {
      matches: [
        {
          personId: "p_0000",
          canonicalName: "Alice",
          canonicalEmail: "alice@uni.example.com",
          memberId: "m_001",
          memberName: "Alice Smith",
          confidence: "exact-email",
        },
      ],
      unmatchedPersonIds: ["p_0001"],
      unmatchedMemberIds: [],
    }

    const map = buildRosterMatchByPersonId(result)
    assert.equal(map.size, 1)
    assert.equal(map.get("p_0000")?.memberName, "Alice Smith")
    assert.equal(map.has("p_0001"), false)
  })

  it("assigns author colors by merged LOC ranking", () => {
    const result = makeBaseResult()
    const colors = buildAuthorColorsByPersonId(result.authorStats)
    assert.equal(colors.get("p_0000"), authorColor(0))
    assert.equal(colors.get("p_0001"), authorColor(1))
  })

  it("builds author display identities with rename aliases", () => {
    const result = makeBaseResult()
    result.personDbBaseline.persons[0] = {
      ...result.personDbBaseline.persons[0],
      aliases: [
        {
          name: "Alice Smith",
          email: "alice.smith@uni.example.com",
        },
      ],
    }

    const display = buildAuthorDisplayByPersonId({
      result,
      showRenames: true,
    })
    assert.equal(display.get("p_0000")?.name, "Alice | Alice Smith")
    assert.equal(
      display.get("p_0000")?.email,
      "alice@uni.example.com | alice.smith@uni.example.com",
    )
  })
})
