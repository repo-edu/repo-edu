import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  validateAnalysisBlameConfig,
  validateAnalysisConfig,
} from "../../analysis/schemas.js"

describe("validateAnalysisConfig", () => {
  it("accepts empty config with defaults", () => {
    const result = validateAnalysisConfig({})
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.value.nFiles, undefined)
    assert.equal(result.value.whitespace, false)
    assert.equal(result.value.maxConcurrency, 1)
    assert.equal(result.value.blameSkip, false)
    assert.deepStrictEqual(result.value.includeFiles, ["*"])
    assert.equal(result.value.extensions, undefined)
  })

  it("preserves an explicit empty extensions array as no filter", () => {
    const result = validateAnalysisConfig({ extensions: [] })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepStrictEqual(result.value.extensions, [])
  })

  it("accepts valid date range", () => {
    const result = validateAnalysisConfig({
      since: "2024-01-01",
      until: "2024-12-31",
    })
    assert.equal(result.ok, true)
  })

  it("accepts single-day range (since === until)", () => {
    const result = validateAnalysisConfig({
      since: "2024-06-15",
      until: "2024-06-15",
    })
    assert.equal(result.ok, true)
  })

  it("rejects since > until", () => {
    const result = validateAnalysisConfig({
      since: "2024-12-31",
      until: "2024-01-01",
    })
    assert.equal(result.ok, false)
  })

  it("rejects invalid calendar date", () => {
    const result = validateAnalysisConfig({ since: "2024-02-30" })
    assert.equal(result.ok, false)
  })

  it("rejects non-YYYY-MM-DD format", () => {
    const result = validateAnalysisConfig({ since: "01/15/2024" })
    assert.equal(result.ok, false)
  })

  it("normalizes extensions to lowercase with dedup", () => {
    const result = validateAnalysisConfig({
      extensions: [".TS", "ts", ".Js", "  py  "],
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepStrictEqual(result.value.extensions, ["ts", "js", "py"])
  })

  it("normalizes an all-empty extensions list to an empty array (no filter)", () => {
    const result = validateAnalysisConfig({
      extensions: ["", " . ", "..", "...", "   "],
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepStrictEqual(result.value.extensions, [])
  })

  it("normalizes pattern arrays with trim and dedup", () => {
    const result = validateAnalysisConfig({
      excludeAuthors: ["  Alice  ", "Bob", "Alice"],
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepStrictEqual(result.value.excludeAuthors, ["Alice", "Bob"])
  })

  it("rejects empty pattern entries after trim", () => {
    const result = validateAnalysisConfig({
      excludeFiles: ["*.log", "  ", "*.tmp"],
    })
    assert.equal(result.ok, false)
  })

  it("rejects fully empty pattern entries", () => {
    const result = validateAnalysisConfig({
      excludeFiles: ["*.log", "", "*.tmp"],
    })
    assert.equal(result.ok, false)
  })

  it("accepts valid fnmatch patterns that match nothing", () => {
    const result = validateAnalysisConfig({
      includeFiles: ["nonexistent-pattern-*"],
    })
    assert.equal(result.ok, true)
  })

  it("refuses absolute subfolder paths with forward slashes, backslashes or drive letters", () => {
    for (const subfolder of [
      "/absolute/path",
      "\\src",
      "/",
      "\\",
      "//server/share",
      "\\\\server\\share",
      "C:/src",
      "C:\\src",
      "C:",
    ]) {
      const result = validateAnalysisConfig({ subfolder })
      assert.equal(result.ok, false, `Expected '${subfolder}' to be refused`)
      const blameResult = validateAnalysisBlameConfig({ subfolder })
      assert.equal(
        blameResult.ok,
        false,
        `Expected blame config to refuse '${subfolder}'`,
      )
    }
  })

  it("refuses '.' and '..' as subfolder names and inputs that would change on re-check", () => {
    for (const subfolder of [
      ".",
      "..",
      "./",
      "./.",
      "./..",
      "src/../secret",
      "src/./lib",
      "src/.",
      "src/..",
      "../src",
      "./C:/src",
      "./ src",
      "src /",
    ]) {
      const result = validateAnalysisConfig({ subfolder })
      assert.equal(result.ok, false, `Expected '${subfolder}' to be refused`)
    }
  })

  it("cleans valid subfolders and accepts every cleaned value again unchanged", () => {
    const cases: [string, string][] = [
      ["  ", ""],
      ["src\\lib", "src/lib"],
      ["src\\lib\\", "src/lib"],
      ["./src", "src"],
      [".\\src\\lib\\", "src/lib"],
      [" ./src//lib/// ", "src/lib"],
      ["././src", "src"],
      [".github", ".github"],
      ["./.hidden", ".hidden"],
      ["src/v1..v2", "src/v1..v2"],
    ]

    for (const [input, expected] of cases) {
      const first = validateAnalysisConfig({ subfolder: input })
      assert.equal(first.ok, true, `Expected '${input}' to be accepted`)
      if (!first.ok) continue
      assert.equal(first.value.subfolder, expected)

      const second = validateAnalysisConfig({
        subfolder: first.value.subfolder,
      })
      assert.equal(
        second.ok,
        true,
        `Expected cleaned '${first.value.subfolder}' to pass again`,
      )
      if (!second.ok) continue
      assert.equal(second.value.subfolder, first.value.subfolder)

      const blameFirst = validateAnalysisBlameConfig({ subfolder: input })
      assert.equal(blameFirst.ok, true)
      if (!blameFirst.ok) continue
      assert.equal(blameFirst.value.subfolder, expected)

      const blameSecond = validateAnalysisBlameConfig({
        subfolder: blameFirst.value.subfolder,
      })
      assert.equal(blameSecond.ok, true)
      if (!blameSecond.ok) continue
      assert.equal(blameSecond.value.subfolder, blameFirst.value.subfolder)
    }
  })

  it("clamps maxConcurrency to [1, 16]", () => {
    const tooLow = validateAnalysisConfig({ maxConcurrency: 0 })
    assert.equal(tooLow.ok, false)

    const tooHigh = validateAnalysisConfig({ maxConcurrency: 100 })
    assert.equal(tooHigh.ok, false)

    const valid = validateAnalysisConfig({ maxConcurrency: 8 })
    assert.equal(valid.ok, true)
    if (!valid.ok) return
    assert.equal(valid.value.maxConcurrency, 8)
  })

  it("rejects non-integer maxConcurrency", () => {
    const result = validateAnalysisConfig({ maxConcurrency: 2.5 })
    assert.equal(result.ok, false)
  })

  it("treats omitted nFiles as undefined (all files)", () => {
    const result = validateAnalysisConfig({})
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.value.nFiles, undefined)
  })

  it("rejects nFiles = 0", () => {
    const result = validateAnalysisConfig({ nFiles: 0 })
    assert.equal(result.ok, false)
  })

  it("rejects negative nFiles", () => {
    const result = validateAnalysisConfig({ nFiles: -1 })
    assert.equal(result.ok, false)
  })

  it("rejects malformed subfolder shapes (array) with path-level issue", () => {
    const result = validateAnalysisConfig({ subfolder: ["src"] })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.ok(result.issues.some((i) => i.path.includes("subfolder")))
  })

  it("rejects malformed subfolder shapes (object) with path-level issue", () => {
    const result = validateAnalysisConfig({ subfolder: { path: "src" } })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.ok(result.issues.some((i) => i.path.includes("subfolder")))
  })
})

describe("validateAnalysisBlameConfig", () => {
  it("accepts empty config with defaults", () => {
    const result = validateAnalysisBlameConfig({})
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.value.copyMove, 1)
    assert.equal(result.value.whitespace, false)
    assert.equal(result.value.maxConcurrency, 1)
    assert.deepStrictEqual(result.value.includeFiles, ["*"])
    assert.equal(result.value.extensions, undefined)
  })

  it("preserves an explicit empty extensions array as no filter", () => {
    const result = validateAnalysisBlameConfig({ extensions: [] })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepStrictEqual(result.value.extensions, [])
  })

  it("rejects date-range keys (since)", () => {
    const result = validateAnalysisBlameConfig({ since: "2024-01-01" })
    assert.equal(result.ok, false)
  })

  it("rejects date-range keys (until)", () => {
    const result = validateAnalysisBlameConfig({ until: "2024-12-31" })
    assert.equal(result.ok, false)
  })

  it("rejects log-only keys (excludeRevisions)", () => {
    const result = validateAnalysisBlameConfig({ excludeRevisions: ["abc123"] })
    assert.equal(result.ok, false)
  })

  it("rejects log-only keys (excludeMessages)", () => {
    const result = validateAnalysisBlameConfig({ excludeMessages: ["*merge*"] })
    assert.equal(result.ok, false)
  })

  it("clamps copyMove to [0, 4]", () => {
    const tooLow = validateAnalysisBlameConfig({ copyMove: -1 })
    assert.equal(tooLow.ok, false)

    const tooHigh = validateAnalysisBlameConfig({ copyMove: 5 })
    assert.equal(tooHigh.ok, false)

    const valid = validateAnalysisBlameConfig({ copyMove: 3 })
    assert.equal(valid.ok, true)
    if (!valid.ok) return
    assert.equal(valid.value.copyMove, 3)
  })

  it("rejects non-integer copyMove", () => {
    const result = validateAnalysisBlameConfig({ copyMove: 1.5 })
    assert.equal(result.ok, false)
  })

  it("shares excludeAuthors/excludeEmails normalization with AnalysisConfig", () => {
    const result = validateAnalysisBlameConfig({
      excludeAuthors: ["  Alice  ", "Bob", "Alice"],
      excludeEmails: [" alice@example.com ", "alice@example.com"],
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepStrictEqual(result.value.excludeAuthors, ["Alice", "Bob"])
    assert.deepStrictEqual(result.value.excludeEmails, ["alice@example.com"])
  })
})
