import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { BlameResult, FileStats } from "@repo-edu/domain/analysis"
import React from "react"
import { selectAnalysisSidebar } from "../session/selectors.js"
import {
  selectActiveBlameFileForScope,
  useAnalysisStore,
} from "../stores/analysis-store.js"
import { makeBaseResult } from "./analysis.test-support.js"
import {
  flushQueries,
  mountCoordinator,
} from "./analysis-query-coordinator.test-support.js"
import { deferred } from "./session-controller.test-support.js"

const FILE_PATHS = ["src/alpha.txt", "src/beta.txt", "src/gamma.txt"] as const

function makeMultiFileStats(): FileStats[] {
  const makeFile = (path: string, bytes: number): FileStats => ({
    path,
    bytes,
    commits: 1,
    insertions: 10,
    deletions: 0,
    lines: 0,
    lastModified: 1_700_000_000,
    commitShas: new Set([`sha-${path}`]),
    authorBreakdown: new Map([
      [
        "p_0000",
        {
          insertions: 10,
          deletions: 0,
          commits: 1,
          lines: 0,
          commitShas: new Set([`sha-${path}`]),
        },
      ],
    ]),
  })
  return [
    makeFile("src/alpha.txt", 100),
    makeFile("src/beta.txt", 500),
    makeFile("src/gamma.txt", 300),
  ]
}

function makeMultiFileBlameResult(): BlameResult {
  const makeLine = (content: string) => [
    {
      sha: "sha1",
      authorName: "Alice",
      authorEmail: "alice@uni.example.com",
      timestamp: 1_700_000_000,
      lineNumber: 1,
      content,
      message: "commit",
    },
  ]
  return {
    fileBlames: [
      { path: "src/alpha.txt", lines: makeLine("alpha-blame-content") },
      { path: "src/beta.txt", lines: makeLine("beta-blame-content") },
      { path: "src/gamma.txt", lines: makeLine("gamma-blame-content") },
    ],
    authorSummaries: [
      {
        personId: "p_0000",
        canonicalName: "Alice",
        canonicalEmail: "alice@uni.example.com",
        lines: 120,
        linesPercent: 100,
      },
    ],
    fileSummaries: [
      {
        path: "src/alpha.txt",
        lines: 10,
        authorLines: new Map([["p_0000", 10]]),
      },
      {
        path: "src/beta.txt",
        lines: 20,
        authorLines: new Map([["p_0000", 20]]),
      },
      {
        path: "src/gamma.txt",
        lines: 90,
        authorLines: new Map([["p_0000", 90]]),
      },
    ],
    personDbOverlay: { persons: [], identityIndex: new Map() },
    delta: { newPersons: [], newAliases: [], relinkedIdentities: [] },
  }
}

function findHighlightedFileTitles(container: HTMLElement): string[] {
  return FILE_PATHS.filter((path) => {
    const button = container.querySelector(`button[title="${path}"]`)
    return button?.className.includes("bg-selection") ?? false
  })
}

describe("effective blame file derivation", () => {
  it("derives the largest file without writing activeBlameFiles and stays independent of fileSortMode", {
    timeout: 5000,
  }, async (t) => {
    const blameEntered = deferred<void>()
    const releaseBlame = deferred<void>()
    t.after(() => releaseBlame.resolve())

    const { controller, container, read } = await mountCoordinator(
      t,
      async () => ({
        ...makeBaseResult(),
        fileStats: makeMultiFileStats(),
      }),
      async () => {
        blameEntered.resolve()
        await releaseBlame.promise
        return makeMultiFileBlameResult()
      },
      { sidebar: true, blamePanel: true },
    )

    await blameEntered.promise
    await React.act(flushQueries)

    assert.equal(useAnalysisStore.getState().activeBlameFiles.size, 0)
    assert.deepEqual(findHighlightedFileTitles(container), [])

    await React.act(async () => {
      useAnalysisStore.getState().setActiveView("blame")
      await flushQueries()
    })

    // Before blame loads, the largest file by bytes (src/beta.txt) is active.
    assert.equal(useAnalysisStore.getState().activeBlameFiles.size, 0)
    assert.deepEqual(findHighlightedFileTitles(container), ["src/beta.txt"])
    assert.match(container.textContent ?? "", /Loading blame data/)

    // Once blame loads with no explicit choice, both sidebar and BlamePanel
    // switch to the largest file by lines (src/gamma.txt).
    await React.act(async () => {
      releaseBlame.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })

    assert.equal(useAnalysisStore.getState().activeBlameFiles.size, 0)
    assert.deepEqual(findHighlightedFileTitles(container), ["src/gamma.txt"])
    assert.match(container.textContent ?? "", /gamma-blame-content/)
    assert.doesNotMatch(container.textContent ?? "", /beta-blame-content/)

    // Changing fileSortMode must not switch the derived blame file.
    await React.act(async () => {
      controller.setAnalysisSidebarFileSortMode("lines-asc")
      await flushQueries()
    })
    assert.equal(
      selectAnalysisSidebar(controller.getSnapshot()).fileSortMode,
      "lines-asc",
    )
    assert.deepEqual(findHighlightedFileTitles(container), ["src/gamma.txt"])
    assert.match(container.textContent ?? "", /gamma-blame-content/)

    await React.act(async () => {
      controller.setAnalysisSidebarFileSortMode("alpha")
      await flushQueries()
    })
    assert.equal(
      selectAnalysisSidebar(controller.getSnapshot()).fileSortMode,
      "alpha",
    )
    assert.deepEqual(findHighlightedFileTitles(container), ["src/gamma.txt"])
    assert.match(container.textContent ?? "", /gamma-blame-content/)

    // Clicking a file records an explicit active blame choice shared by both.
    const alphaButton = container.querySelector<HTMLButtonElement>(
      'button[title="src/alpha.txt"]',
    )
    assert.ok(alphaButton)
    await React.act(async () => {
      alphaButton.click()
      await flushQueries()
    })

    const scopeKey = read().analysisScopeKey
    assert.ok(scopeKey)
    assert.equal(
      selectActiveBlameFileForScope(useAnalysisStore.getState(), scopeKey),
      "src/alpha.txt",
    )
    assert.deepEqual(findHighlightedFileTitles(container), ["src/alpha.txt"])
    assert.match(container.textContent ?? "", /alpha-blame-content/)
  })

  it("keeps a surviving explicit choice across blame load and falls back when stale", {
    timeout: 5000,
  }, async (t) => {
    const { controller, container, read } = await mountCoordinator(
      t,
      async () => ({
        ...makeBaseResult(),
        fileStats: makeMultiFileStats(),
      }),
      async () => makeMultiFileBlameResult(),
      { sidebar: true, blamePanel: true },
    )

    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })

    // Invalidate blame while keeping cached analysis result so blameResult is null
    // in an idle session, then click src/alpha.txt before re-running blame.
    await React.act(async () => {
      controller.setAnalysisSidebarBlameCopyMove(3)
      useAnalysisStore.getState().setActiveView("blame")
      await flushQueries()
    })
    assert.equal(read().blameResult, null)
    assert.deepEqual(findHighlightedFileTitles(container), ["src/beta.txt"])

    const alphaButton = container.querySelector<HTMLButtonElement>(
      'button[title="src/alpha.txt"]',
    )
    assert.ok(alphaButton)
    await React.act(async () => {
      alphaButton.click()
      await flushQueries()
    })
    assert.deepEqual(findHighlightedFileTitles(container), ["src/alpha.txt"])

    await React.act(async () => {
      read().analyseSelectedRepository()
      await controller.waitForIdle()
      await flushQueries()
    })

    // Surviving explicit choice wins over larger src/gamma.txt after blame loads.
    assert.deepEqual(findHighlightedFileTitles(container), ["src/alpha.txt"])
    assert.match(container.textContent ?? "", /alpha-blame-content/)

    // A stale explicit choice falls back to the largest file by lines.
    const scopeKey = read().analysisScopeKey
    assert.ok(scopeKey)
    await React.act(async () => {
      useAnalysisStore.getState().openFileForBlame(scopeKey, "src/removed.txt")
      await flushQueries()
    })

    assert.deepEqual(findHighlightedFileTitles(container), ["src/gamma.txt"])
    assert.match(container.textContent ?? "", /gamma-blame-content/)
  })
})
