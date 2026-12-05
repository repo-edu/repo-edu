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
    assert.equal(readAreaOverviewOptions(["--help"]), "help")
    assert.equal(readAreaOverviewOptions(["-h"]), "help")
    assert.throws(() => readAreaOverviewOptions(["--unknown"]), /--unknown/)
  })

  it("keeps overview independent from the CI check path", () => {
    const rootScripts = readScripts("package.json")
    const toolScripts = readScripts("tools/architecture-check/package.json")

    // A direct run spares a failing option pnpm's recursive-run error block.
    assert.equal(
      rootScripts["area-view"],
      "node --import tsx tools/architecture-check/src/overview.ts",
    )
    assert.equal(toolScripts.start, "pnpm run check && tsx src/main.ts")
  })
})

function readScripts(packageJsonPath: string): Record<string, string> {
  const packageJson = JSON.parse(
    fs.readFileSync(repoPathToAbsolute(ROOT, packageJsonPath), "utf8"),
  ) as { scripts: Record<string, string> }
  return packageJson.scripts
}
