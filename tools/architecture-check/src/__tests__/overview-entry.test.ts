import assert from "node:assert/strict"
import * as fs from "node:fs"
import { describe, it } from "node:test"

import { readAreaOverviewOptions } from "../overview.js"
import { ROOT, repoPathToAbsolute } from "../repo-paths.js"

describe("overview entry script", () => {
  it("includes test code unless --no-tests is passed", () => {
    assert.deepEqual(readAreaOverviewOptions([]), { includeTests: true })
    assert.deepEqual(readAreaOverviewOptions(["--no-tests"]), {
      includeTests: false,
    })
    assert.throws(() => readAreaOverviewOptions(["--unknown"]))
  })

  it("keeps overview independent from the CI check path", () => {
    const packageJson = JSON.parse(
      fs.readFileSync(
        repoPathToAbsolute(ROOT, "tools/architecture-check/package.json"),
        "utf8",
      ),
    ) as { scripts: Record<string, string> }

    assert.equal(packageJson.scripts.overview, "tsx src/overview.ts")
    assert.equal(packageJson.scripts.start, "pnpm run check && tsx src/main.ts")
  })
})
