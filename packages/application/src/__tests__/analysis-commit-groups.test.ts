import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildCommitGroups } from "../analysis-workflows/commit-groups.js"
import type { AnalysisCommit } from "./analysis-test-helpers.js"

describe("snapshot-engine buildCommitGroups", () => {
  it("groups consecutive commits by same author", () => {
    const commits: AnalysisCommit[] = [
      {
        sha: "a1",
        authorName: "Alice",
        authorEmail: "alice@example.com",
        timestamp: 100,
        message: "One",
        files: [{ path: "file.ts", insertions: 10, deletions: 2 }],
      },
      {
        sha: "a2",
        authorName: "Alice",
        authorEmail: "alice@example.com",
        timestamp: 200,
        message: "Two",
        files: [{ path: "file.ts", insertions: 5, deletions: 1 }],
      },
    ]

    const groups = buildCommitGroups(commits, "file.ts")
    assert.equal(groups.length, 1)
    assert.equal(groups[0].insertions, 15)
    assert.equal(groups[0].deletions, 3)
    assert.equal(groups[0].shas.size, 2)
  })

  it("separates commits by different authors", () => {
    const commits: AnalysisCommit[] = [
      {
        sha: "a1",
        authorName: "Alice",
        authorEmail: "alice@example.com",
        timestamp: 100,
        message: "One",
        files: [{ path: "file.ts", insertions: 10, deletions: 0 }],
      },
      {
        sha: "b1",
        authorName: "Bob",
        authorEmail: "bob@example.com",
        timestamp: 200,
        message: "Two",
        files: [{ path: "file.ts", insertions: 5, deletions: 0 }],
      },
    ]

    const groups = buildCommitGroups(commits, "file.ts")
    assert.equal(groups.length, 2)
  })
})
