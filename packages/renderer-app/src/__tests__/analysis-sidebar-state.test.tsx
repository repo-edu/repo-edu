import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { BlameResult, FileStats } from "@repo-edu/domain/analysis"
import React from "react"
import { selectAnalysisSidebar } from "../session/selectors.js"
import { useAnalysisStore } from "../stores/analysis-store.js"
import { makeBaseResult } from "./analysis.test-support.js"
import {
  flushQueries,
  mountCoordinator,
  repos,
} from "./analysis-query-coordinator.test-support.js"

function makeFileStat(path: string, bytes: number): FileStats {
  return {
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
  }
}

function makeBlameForFiles(
  entries: readonly { path: string; lines: number }[],
): BlameResult {
  const totalLines = entries.reduce((sum, entry) => sum + entry.lines, 0)
  return {
    fileBlames: entries.map(({ path }) => ({
      path,
      lines: [
        {
          sha: "sha1",
          authorName: "Alice",
          authorEmail: "alice@uni.example.com",
          timestamp: 1_700_000_000,
          lineNumber: 1,
          content: `content-${path}`,
          message: "commit",
        },
      ],
    })),
    authorSummaries: [
      {
        personId: "p_0000",
        canonicalName: "Alice",
        canonicalEmail: "alice@uni.example.com",
        lines: totalLines,
        linesPercent: 100,
      },
    ],
    fileSummaries: entries.map(({ path, lines }) => ({
      path,
      lines,
      authorLines: new Map([["p_0000", lines]]),
    })),
    personDbOverlay: { persons: [], identityIndex: new Map() },
    delta: { newPersons: [], newAliases: [], relinkedIdentities: [] },
  }
}

function findSection(container: HTMLElement, title: string): HTMLElement {
  const trigger = Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="collapsible-trigger"]',
    ),
  ).find((button) => button.textContent?.trim() === title)
  assert.ok(trigger, `Missing section trigger "${title}"`)
  const section = trigger.closest<HTMLElement>('[data-slot="collapsible"]')
  assert.ok(section, `Missing collapsible container for "${title}"`)
  return section
}

function findSectionTrigger(
  container: HTMLElement,
  title: string,
): HTMLButtonElement {
  const trigger = Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="collapsible-trigger"]',
    ),
  ).find((button) => button.textContent?.trim() === title)
  assert.ok(trigger, `Missing section trigger "${title}"`)
  return trigger
}

function findFolderButton(
  section: HTMLElement,
  folderLabel: string,
): HTMLButtonElement {
  const button = Array.from(
    section.querySelectorAll<HTMLButtonElement>("button"),
  ).find((entry) => {
    const label = entry.querySelector("span.truncate.font-medium")
    return label?.textContent?.trim() === folderLabel
  })
  assert.ok(button, `Missing folder button "${folderLabel}"`)
  return button
}

function visibleFilePathsInTree(filesSection: HTMLElement): string[] {
  return Array.from(
    filesSection.querySelectorAll<HTMLSpanElement>("button > span[title]"),
  ).map((span) => span.getAttribute("title") ?? "")
}

function visibleRepoRelativePaths(reposSection: HTMLElement): string[] {
  return Array.from(
    reposSection.querySelectorAll<HTMLButtonElement>("button[title]"),
  )
    .filter((button) => button.querySelector(".lucide-git-branch") !== null)
    .map((button) => button.getAttribute("title") ?? "")
}

describe("analysis sidebar section ownership and folder overrides", () => {
  it("reads and writes section open state per key and via Expand/Collapse all", {
    timeout: 5000,
  }, async (t) => {
    const { controller, container } = await mountCoordinator(
      t,
      async () => makeBaseResult(),
      undefined,
      { sidebar: true },
    )
    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })

    assert.equal(
      selectAnalysisSidebar(controller.getSnapshot()).sectionState.files,
      true,
    )

    await React.act(async () => {
      findSectionTrigger(container, "Files").click()
      await flushQueries()
    })
    assert.equal(
      selectAnalysisSidebar(controller.getSnapshot()).sectionState.files,
      false,
    )
    assert.equal(
      selectAnalysisSidebar(controller.getSnapshot()).sectionState.repositories,
      true,
    )

    const topCollapseAll = container
      .querySelector(".lucide-chevrons-down-up")
      ?.closest("button")
    assert.ok(topCollapseAll)
    await React.act(async () => {
      topCollapseAll.click()
      await flushQueries()
    })
    assert.deepEqual(
      Object.values(
        selectAnalysisSidebar(controller.getSnapshot()).sectionState,
      ),
      [false, false, false, false, false, false, false],
    )

    const topExpandAll = container
      .querySelector(".lucide-chevrons-up-down")
      ?.closest("button")
    assert.ok(topExpandAll)
    await React.act(async () => {
      topExpandAll.click()
      await flushQueries()
    })
    assert.deepEqual(
      Object.values(
        selectAnalysisSidebar(controller.getSnapshot()).sectionState,
      ),
      [true, true, true, true, true, true, true],
    )
  })

  it("handles file tree folder overrides, Blame ancestor auto-open with (root) and per-scope isolation", {
    timeout: 5000,
  }, async (t) => {
    const firstRepoFiles = [
      makeFileStat("README.md", 50),
      makeFileStat("src/a/b/big.ts", 500),
      makeFileStat("lib/other.ts", 100),
    ]
    const secondRepoFiles = [
      makeFileStat("pkg/one.ts", 200),
      makeFileStat("pkg/two.ts", 100),
    ]

    const { controller, container, read } = await mountCoordinator(
      t,
      async (_signal, input) => ({
        ...makeBaseResult(),
        fileStats:
          input.repositoryAbsolutePath === repos[0]
            ? firstRepoFiles
            : secondRepoFiles,
      }),
      async (_signal, input) => {
        if (input.repositoryAbsolutePath === repos[0]) {
          return makeBlameForFiles([
            { path: "README.md", lines: 10 },
            { path: "src/a/b/big.ts", lines: 80 },
            { path: "lib/other.ts", lines: 20 },
          ])
        }
        return makeBlameForFiles([
          { path: "pkg/one.ts", lines: 40 },
          { path: "pkg/two.ts", lines: 15 },
        ])
      },
      { sidebar: true },
    )

    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })

    // Invalidate blame while idle so blameResult is null before testing
    // blame-load persistence of manual folder collapses.
    await React.act(async () => {
      controller.setAnalysisSidebarBlameCopyMove(3)
      controller.setAnalysisSidebarFileViewMode("tree")
      await flushQueries()
    })
    assert.equal(read().blameResult, null)

    const filesSection = () => findSection(container, "Files")

    // Non-Blame view starts with all folders collapsed.
    assert.deepEqual(visibleFilePathsInTree(filesSection()), [])

    // Switching to Blame auto-opens only active blame file's ancestors:
    // (root) + src/a/b (not lib).
    await React.act(async () => {
      useAnalysisStore.getState().setActiveView("blame")
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), [
      "src/a/b/big.ts",
      "README.md",
    ])

    // Toggling an auto-opened ancestor collapses it and keeps it collapsed
    // across blame load, file clicks and fileSortMode changes.
    await React.act(async () => {
      findFolderButton(filesSection(), "src/a/b").click()
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), ["README.md"])

    await React.act(async () => {
      read().analyseSelectedRepository()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.ok(read().blameResult)
    assert.deepEqual(visibleFilePathsInTree(filesSection()), ["README.md"])

    const readmeButton = filesSection()
      .querySelector('span[title="README.md"]')
      ?.closest("button")
    assert.ok(readmeButton)
    await React.act(async () => {
      readmeButton.click()
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), ["README.md"])

    await React.act(async () => {
      controller.setAnalysisSidebarFileSortMode("alpha")
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), ["README.md"])

    // Expand all opens every folder including lib.
    const filesExpandAll = filesSection()
      .querySelector(".lucide-chevrons-up-down")
      ?.closest("button")
    assert.ok(filesExpandAll)
    await React.act(async () => {
      filesExpandAll.click()
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), [
      "lib/other.ts",
      "src/a/b/big.ts",
      "README.md",
    ])

    // Collapse all in Blame writes false overrides for every folder.
    const filesCollapseAll = filesSection()
      .querySelector(".lucide-chevrons-down-up")
      ?.closest("button")
    assert.ok(filesCollapseAll)
    await React.act(async () => {
      filesCollapseAll.click()
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), [])

    // Switching to non-Blame and clicking Collapse all clears overrides so
    // switching back to Blame auto-opens the active blame file's ancestors
    // again (README.md was explicitly selected above, so only (root) opens).
    await React.act(async () => {
      useAnalysisStore.getState().setActiveView("authors")
      await flushQueries()
    })
    const nonBlameCollapseAll = filesSection()
      .querySelector(".lucide-chevrons-down-up")
      ?.closest("button")
    assert.ok(nonBlameCollapseAll)
    await React.act(async () => {
      nonBlameCollapseAll.click()
      await flushQueries()
    })
    await React.act(async () => {
      useAnalysisStore.getState().setActiveView("blame")
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), ["README.md"])

    // Selecting src/a/b/big.ts again auto-opens (root) and src/a/b after
    // clearing overrides from non-Blame Collapse all.
    const scopeKey = read().analysisScopeKey
    assert.ok(scopeKey)
    await React.act(async () => {
      useAnalysisStore.getState().openFileForBlame(scopeKey, "src/a/b/big.ts")
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), [
      "src/a/b/big.ts",
      "README.md",
    ])

    // Switching to another repository starts with clean overrides for the new scope.
    await React.act(async () => {
      findFolderButton(filesSection(), "(root)").click()
      await flushQueries()
    })
    assert.deepEqual(visibleFilePathsInTree(filesSection()), [])

    await React.act(async () => {
      read().selectRepository(repos[1])
      await flushQueries()
    })
    // In repos[1], no root files exist so "pkg" auto-opens directly without (root).
    assert.deepEqual(visibleFilePathsInTree(filesSection()), [
      "pkg/one.ts",
      "pkg/two.ts",
    ])
  })

  it("opens nested repository folders after first search, clears overrides on Expand all and isolates per searchFolder", {
    timeout: 5000,
  }, async (t) => {
    const deepRepos = [
      { name: "hw1", path: "/repos/cohort-a/team-1/hw1" },
      { name: "hw1", path: "/repos/cohort-b/team-2/hw1" },
    ]
    const shallowRepos = [{ name: "root-repo", path: "/repos/root-repo" }]
    const otherFolderRepos = [
      { name: "lab", path: "/other/section-1/student-1/lab" },
    ]
    let currentDepth = 5

    const { controller, container } = await mountCoordinator(
      t,
      async () => makeBaseResult(),
      undefined,
      {
        sidebar: true,
        startDiscovery: false,
        pickDirectory: async () => "/other",
        discover: async (_signal, input) => {
          if (input.searchFolder === "/other") {
            return { repos: otherFolderRepos }
          }
          return {
            repos:
              input.maxDepth !== undefined && input.maxDepth <= 1
                ? shallowRepos
                : deepRepos,
          }
        },
      },
    )

    const reposSection = () => findSection(container, "Repos")
    assert.deepEqual(visibleRepoRelativePaths(reposSection()), [])

    // First search fills discoveredRepos after launch: nested folders must open.
    const searchButton = reposSection()
      .querySelector(".lucide-refresh-cw")
      ?.closest("button")
    assert.ok(searchButton)
    await React.act(async () => {
      searchButton.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(visibleRepoRelativePaths(reposSection()), [
      "cohort-a/team-1/hw1",
      "cohort-b/team-2/hw1",
    ])

    // Toggling a nested folder collapses only that folder.
    await React.act(async () => {
      findFolderButton(reposSection(), "cohort-a/team-1").click()
      await flushQueries()
    })
    assert.deepEqual(visibleRepoRelativePaths(reposSection()), [
      "cohort-b/team-2/hw1",
    ])

    // Shallower re-search hides cohort-a/team-1; Expand all clears overrides
    // for /repos so raising depth again opens cohort-a/team-1 with no stale false.
    currentDepth = 1
    await React.act(async () => {
      controller.setAnalysisSidebarSearchDepth(currentDepth)
      await flushQueries()
    })
    await React.act(async () => {
      searchButton.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(visibleRepoRelativePaths(reposSection()), ["root-repo"])

    const reposExpandAll = reposSection()
      .querySelector(".lucide-chevrons-up-down")
      ?.closest("button")
    assert.ok(reposExpandAll)
    await React.act(async () => {
      reposExpandAll.click()
      await flushQueries()
    })

    currentDepth = 5
    await React.act(async () => {
      controller.setAnalysisSidebarSearchDepth(currentDepth)
      await flushQueries()
    })
    await React.act(async () => {
      searchButton.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(visibleRepoRelativePaths(reposSection()), [
      "cohort-a/team-1/hw1",
      "cohort-b/team-2/hw1",
    ])

    // Collapse all collapses every repo folder.
    const reposCollapseAll = reposSection()
      .querySelector(".lucide-chevrons-down-up")
      ?.closest("button")
    assert.ok(reposCollapseAll)
    await React.act(async () => {
      reposCollapseAll.click()
      await flushQueries()
    })
    assert.deepEqual(visibleRepoRelativePaths(reposSection()), [])

    // Switching searchFolder via Browse starts clean for the new folder.
    const browseButton = reposSection()
      .querySelector(".lucide-folder-open")
      ?.closest("button")
    assert.ok(browseButton)
    await React.act(async () => {
      browseButton.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    await React.act(async () => {
      const researchButton = reposSection()
        .querySelector(".lucide-refresh-cw")
        ?.closest("button")
      assert.ok(researchButton)
      researchButton.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(visibleRepoRelativePaths(reposSection()), [
      "section-1/student-1/lab",
    ])
  })

  it("commits clamped copy/move draft from the Blame section into session preferences", {
    timeout: 5000,
  }, async (t) => {
    const { controller, container } = await mountCoordinator(
      t,
      async () => makeBaseResult(),
      async () => makeBlameForFiles([]),
      { sidebar: true },
    )
    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })

    const blameSection = findSection(container, "Blame")
    const input = blameSection.querySelector<HTMLInputElement>(
      'input[type="number"]',
    )
    assert.ok(input)
    assert.equal(input.value, "1")

    const view = container.ownerDocument.defaultView
    assert.ok(view)
    const setNativeValue = Object.getOwnPropertyDescriptor(
      view.HTMLInputElement.prototype,
      "value",
    )?.set
    assert.ok(setNativeValue)

    await React.act(async () => {
      setNativeValue.call(input, "9")
      input.dispatchEvent(
        new view.Event("input", {
          bubbles: true,
        }),
      )
      await flushQueries()
    })
    assert.equal(input.value, "9")
    await React.act(async () => {
      input.dispatchEvent(
        new view.FocusEvent("focusout", {
          bubbles: true,
        }),
      )
      await flushQueries()
    })

    assert.equal(
      selectAnalysisSidebar(controller.getSnapshot()).blameConfig.copyMove,
      4,
    )
    assert.equal(input.value, "4")
  })
})
