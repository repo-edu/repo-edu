import assert from "node:assert/strict"
import { beforeEach, describe, it } from "node:test"
import { selectEffectiveBlameVisibleAuthors } from "../analysis/analysis-view-models.js"
import {
  selectActiveBlameFileForScope,
  selectBlameVisibleAuthorsForScope,
  selectEffectiveSelectedRepoPath,
  selectFileSelectionModeForScope,
  selectPendingRepoDiscoveryRequestForScope,
  selectSelectedAuthorsForScope,
  selectSelectedFilesForScope,
  selectSelectedRepoPathForScope,
  useAnalysisStore,
} from "../stores/analysis-store.js"

describe("analysis view state", () => {
  beforeEach(() => {
    useAnalysisStore.getState().reset()
  })

  it("opens blame by storing only view focus", () => {
    const store = useAnalysisStore.getState()
    store.openFileForBlame("analysis-a", "src/a.ts")

    const state = useAnalysisStore.getState()
    assert.equal(state.activeView, "blame")
    assert.equal(selectActiveBlameFileForScope(state, "analysis-a"), "src/a.ts")
    assert.equal(selectActiveBlameFileForScope(state, "analysis-b"), null)
  })

  it("scopes selected repositories by analysis source", () => {
    const store = useAnalysisStore.getState()
    store.setSelectedRepoPath("course-a", "/repo-a")

    let state = useAnalysisStore.getState()
    assert.equal(selectSelectedRepoPathForScope(state, "course-a"), "/repo-a")
    assert.equal(selectSelectedRepoPathForScope(state, "course-b"), null)

    store.setSelectedRepoPath("course-b", "/repo-b")
    state = useAnalysisStore.getState()
    assert.equal(selectSelectedRepoPathForScope(state, "course-a"), "/repo-a")
    assert.equal(selectSelectedRepoPathForScope(state, "course-b"), "/repo-b")

    store.setSelectedRepoPath("course-b", null)
    state = useAnalysisStore.getState()
    assert.equal(selectSelectedRepoPathForScope(state, "course-a"), "/repo-a")
    assert.equal(selectSelectedRepoPathForScope(state, "course-b"), null)
  })

  it("scopes discovery request state by analysis source", () => {
    const store = useAnalysisStore.getState()
    const courseARequest = { folder: "/courses/a", depth: 5 }
    const courseBRequest = { folder: "/courses/b", depth: 6 }

    store.setPendingRepoDiscoveryRequest("course-a", courseARequest)
    store.setPendingRepoDiscoveryRequest("course-b", courseBRequest)

    let state = useAnalysisStore.getState()
    assert.deepEqual(
      selectPendingRepoDiscoveryRequestForScope(state, "course-a"),
      courseARequest,
    )
    assert.deepEqual(
      selectPendingRepoDiscoveryRequestForScope(state, "course-b"),
      courseBRequest,
    )
    assert.equal(
      selectPendingRepoDiscoveryRequestForScope(state, "course-c"),
      null,
    )

    store.setPendingRepoDiscoveryRequest("course-a", null)

    state = useAnalysisStore.getState()
    assert.equal(
      selectPendingRepoDiscoveryRequestForScope(state, "course-a"),
      null,
    )
    assert.deepEqual(
      selectPendingRepoDiscoveryRequestForScope(state, "course-b"),
      courseBRequest,
    )
  })

  it("projects effective selected repository from discovery data", () => {
    const repos = [{ path: "/repo-a" }, { path: "/repo-b" }]

    assert.equal(
      selectEffectiveSelectedRepoPath({
        storedRepoPath: "/repo-b",
        discoveredRepos: repos,
      }),
      "/repo-b",
    )
    assert.equal(
      selectEffectiveSelectedRepoPath({
        storedRepoPath: "/repo-c",
        discoveredRepos: repos,
      }),
      "/repo-a",
    )
    assert.equal(
      selectEffectiveSelectedRepoPath({
        storedRepoPath: null,
        discoveredRepos: [],
      }),
      null,
    )
  })

  function blameSelection(resultAuthorIds: string[]) {
    const scopeKey = "analysis-a"
    const stored = () =>
      selectBlameVisibleAuthorsForScope(useAnalysisStore.getState(), scopeKey)
    return {
      stored,
      visible: (visibleAuthorIds: string[]) =>
        selectEffectiveBlameVisibleAuthors({
          storedVisibleAuthors: stored(),
          visibleAuthorIds,
        }),
      toggle: (fileAuthorIds: string[], personId: string) =>
        useAnalysisStore.getState().toggleBlameAuthorVisible({
          scopeKey,
          personId,
          fileAuthorIds,
          resultAuthorIds,
        }),
    }
  }

  it("keeps a hidden author when all authors in an overlapping file are checked", () => {
    const { visible, toggle, stored } = blameSelection([
      "Alice",
      "Bob",
      "Carol",
    ])
    const first = ["Alice", "Bob"]
    const second = ["Alice", "Carol"]

    toggle(first, "Bob")
    assert.deepEqual(visible(second), new Set(second))
    toggle(second, "Carol")
    assert.deepEqual(visible(second), new Set(["Alice"]))
    toggle(second, "Carol")
    assert.deepEqual(visible(first), new Set(["Alice"]))

    toggle(first, "Bob")
    assert.equal(stored(), null)
  })

  it("toggles the displayed blame authors and keeps choices for other files", () => {
    const first = ["Alice", "Bob"]
    const second = ["Carol", "David"]
    const { visible, toggle } = blameSelection([...first, ...second])

    toggle(first, "Bob")
    assert.deepEqual(visible(second), new Set(second))
    toggle(second, "Carol")
    assert.deepEqual(visible(second), new Set(["David"]))
    assert.deepEqual(visible(first), new Set(["Alice"]))

    toggle(second, "Carol")
    assert.deepEqual(visible(second), new Set(second))
    assert.deepEqual(visible(first), new Set(["Alice"]))
  })

  it("starts from the checked boxes when no stored author appears in a file", () => {
    const all = ["Alice", "Bob", "Carol", "David"]
    const { visible, toggle } = blameSelection(all)
    toggle(all, "Bob")
    toggle(all, "Carol")
    toggle(all, "David")

    const file = ["Bob", "Carol"]
    assert.equal(visible(file), null)
    toggle(file, "Carol")
    assert.deepEqual(visible(all), new Set(["Alice", "Bob"]))
  })

  it("scopes result-local filters and focus by analysis identity", () => {
    const store = useAnalysisStore.getState()
    store.setSelectedAuthors("analysis-a", new Set(["p_0000"]))
    store.setSelectedFiles("analysis-a", new Set(["src/main.ts"]))
    store.openFileForBlame("analysis-a", "src/main.ts")
    store.toggleBlameAuthorVisible({
      scopeKey: "analysis-a",
      personId: "p_0001",
      fileAuthorIds: ["p_0000", "p_0001"],
      resultAuthorIds: ["p_0000", "p_0001"],
    })

    let state = useAnalysisStore.getState()
    assert.deepEqual(
      [...selectSelectedAuthorsForScope(state, "analysis-a")],
      ["p_0000"],
    )
    assert.deepEqual(
      [...selectSelectedAuthorsForScope(state, "analysis-b")],
      [],
    )
    assert.equal(selectFileSelectionModeForScope(state, "analysis-a"), "subset")
    assert.equal(selectFileSelectionModeForScope(state, "analysis-b"), "all")
    assert.deepEqual(
      [...selectSelectedFilesForScope(state, "analysis-a")],
      ["src/main.ts"],
    )
    assert.deepEqual([...selectSelectedFilesForScope(state, "analysis-b")], [])
    assert.equal(
      selectActiveBlameFileForScope(state, "analysis-a"),
      "src/main.ts",
    )
    assert.equal(selectActiveBlameFileForScope(state, "analysis-b"), null)
    assert.deepEqual(
      [...(selectBlameVisibleAuthorsForScope(state, "analysis-a") ?? [])],
      ["p_0000"],
    )
    assert.equal(selectBlameVisibleAuthorsForScope(state, "analysis-b"), null)

    store.setSelectedAuthors("analysis-b", new Set(["p_0002"]))
    store.setSelectedFiles("analysis-b", new Set(["src/other.ts"]))
    store.openFileForBlame("analysis-b", "src/other.ts")
    store.toggleBlameAuthorVisible({
      scopeKey: "analysis-b",
      personId: "p_0003",
      fileAuthorIds: ["p_0002", "p_0003"],
      resultAuthorIds: ["p_0002", "p_0003"],
    })

    state = useAnalysisStore.getState()
    assert.deepEqual(
      [...selectSelectedAuthorsForScope(state, "analysis-a")],
      ["p_0000"],
    )
    assert.deepEqual(
      [...selectSelectedAuthorsForScope(state, "analysis-b")],
      ["p_0002"],
    )
    assert.deepEqual(
      [...selectSelectedFilesForScope(state, "analysis-a")],
      ["src/main.ts"],
    )
    assert.deepEqual(
      [...selectSelectedFilesForScope(state, "analysis-b")],
      ["src/other.ts"],
    )
    assert.equal(
      selectActiveBlameFileForScope(state, "analysis-a"),
      "src/main.ts",
    )
    assert.equal(
      selectActiveBlameFileForScope(state, "analysis-b"),
      "src/other.ts",
    )
    assert.deepEqual(
      [...(selectBlameVisibleAuthorsForScope(state, "analysis-a") ?? [])],
      ["p_0000"],
    )
    assert.deepEqual(
      [...(selectBlameVisibleAuthorsForScope(state, "analysis-b") ?? [])],
      ["p_0002"],
    )
  })
})
