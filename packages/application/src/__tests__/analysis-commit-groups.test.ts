import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildCommitGroups,
  type CommitGroup,
  reduceCommitGroupOverlap,
} from "../analysis-workflows/commit-groups.js"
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

describe("snapshot-engine reduceCommitGroupOverlap", () => {
  it("removes trailing duplicate groups from shorter lists", () => {
    const sharedGroup: CommitGroup = {
      author: "Alice\0alice@example.com",
      path: "file.ts",
      insertions: 10,
      deletions: 0,
      dateSum: 1000,
      shas: new Set(["shared1"]),
    }

    const uniqueGroup: CommitGroup = {
      author: "Bob\0bob@example.com",
      path: "file.ts",
      insertions: 5,
      deletions: 0,
      dateSum: 500,
      shas: new Set(["unique1"]),
    }

    const fileGroupsMap = new Map<string, CommitGroup[]>()
    // Longer file has unique + shared
    fileGroupsMap.set("long.ts", [
      uniqueGroup,
      { ...sharedGroup, shas: new Set(sharedGroup.shas) },
    ])
    // Shorter file has only the shared tail
    fileGroupsMap.set("short.ts", [
      { ...sharedGroup, shas: new Set(sharedGroup.shas) },
    ])

    reduceCommitGroupOverlap(fileGroupsMap)

    assert.equal(fileGroupsMap.get("long.ts")?.length, 2)
    assert.equal(fileGroupsMap.get("short.ts")?.length, 0)
  })

  it("preserves groups when tails differ", () => {
    const group1: CommitGroup = {
      author: "Alice\0alice@example.com",
      path: "a.ts",
      insertions: 10,
      deletions: 0,
      dateSum: 1000,
      shas: new Set(["sha1"]),
    }

    const group2: CommitGroup = {
      author: "Bob\0bob@example.com",
      path: "b.ts",
      insertions: 5,
      deletions: 0,
      dateSum: 500,
      shas: new Set(["sha2"]),
    }

    const map = new Map<string, CommitGroup[]>()
    map.set("a.ts", [group1])
    map.set("b.ts", [group2])

    reduceCommitGroupOverlap(map)

    assert.equal(map.get("a.ts")?.length, 1)
    assert.equal(map.get("b.ts")?.length, 1)
  })
})
