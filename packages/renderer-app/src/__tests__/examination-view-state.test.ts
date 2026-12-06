import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  canShowExaminationView,
  resolveExaminationEmptyState,
  shouldShowUnmatchedRosterWarning,
} from "../components/tabs/examination/view-state.js"

describe("examination view state", () => {
  it("makes Examination available whenever blame is enabled", () => {
    assert.equal(canShowExaminationView(false), true)
    assert.equal(canShowExaminationView(true), false)
  })

  it("asks folder-mode users to select a repository before choosing an author", () => {
    assert.equal(
      resolveExaminationEmptyState({
        selectedRepositoryPath: null,
        hasBlameResult: false,
        authorCount: 0,
      }),
      "Select a repository to choose an author for examination questions.",
    )
  })

  it("shows unmatched-roster warnings only for populated course rosters", () => {
    assert.equal(
      shouldShowUnmatchedRosterWarning({
        analysisKind: "course",
        rosterPopulated: true,
        rosterMemberId: null,
      }),
      true,
    )
    assert.equal(
      shouldShowUnmatchedRosterWarning({
        analysisKind: "folder",
        rosterPopulated: true,
        rosterMemberId: null,
      }),
      false,
    )
  })

  it("names Analyse selected repository when line authorship is missing", () => {
    assert.equal(
      resolveExaminationEmptyState({
        selectedRepositoryPath: "/repos/project",
        hasBlameResult: false,
        authorCount: 0,
      }),
      "Press Analyse selected repository in the Analysis tab's sidebar to identify authors for examination questions.",
    )
    assert.equal(
      resolveExaminationEmptyState({
        selectedRepositoryPath: "/repos/project",
        hasBlameResult: true,
        authorCount: 1,
      }),
      null,
    )
  })
})
