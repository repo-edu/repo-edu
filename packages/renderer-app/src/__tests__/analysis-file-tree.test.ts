import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildFileTree,
  collectAncestorFolderPaths,
} from "../components/tabs/analysis/file-tree.js"

describe("collectAncestorFolderPaths", () => {
  it("returns an empty list for an empty tree or missing target", () => {
    assert.deepEqual(
      collectAncestorFolderPaths(buildFileTree([]), "src/a.ts"),
      [],
    )
    const treeWithRoot = buildFileTree(["README.md", "src/a/b/foo.ts"])
    assert.deepEqual(
      collectAncestorFolderPaths(treeWithRoot, "src/missing.ts"),
      [],
    )
  })

  it("includes (root) when root-level files exist", () => {
    const tree = buildFileTree(["README.md", "src/a/b/foo.ts", "lib/bar.ts"])
    assert.deepEqual(collectAncestorFolderPaths(tree, "README.md"), ["(root)"])
    assert.deepEqual(collectAncestorFolderPaths(tree, "src/a/b/foo.ts"), [
      "(root)",
      "src/a/b",
    ])
    assert.deepEqual(collectAncestorFolderPaths(tree, "lib/bar.ts"), [
      "(root)",
      "lib",
    ])
  })

  it("omits (root) when no root-level files exist and follows compacted paths", () => {
    const tree = buildFileTree([
      "src/a/b/foo.ts",
      "src/a/c/bar.ts",
      "src/d.ts",
      "pkg/sub/deep/baz.ts",
    ])
    assert.deepEqual(collectAncestorFolderPaths(tree, "src/a/b/foo.ts"), [
      "src",
      "src/a",
      "src/a/b",
    ])
    assert.deepEqual(collectAncestorFolderPaths(tree, "src/d.ts"), ["src"])
    assert.deepEqual(collectAncestorFolderPaths(tree, "pkg/sub/deep/baz.ts"), [
      "pkg/sub/deep",
    ])
  })
})
