import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { formatNoticeManifest } from "./notices.js"
import { resolveCliRuntimeNoticeEntries } from "./runtime-assets.js"
import {
  currentCliReleasePlatform,
  repoRoot,
  writePackage,
} from "./test-support.js"

describe("CLI runtime notice records", () => {
  it("resolves explicit CLI runtime records", async () => {
    const cliPlatform = currentCliReleasePlatform()
    if (!cliPlatform) {
      return
    }

    const cliEntries = await resolveCliRuntimeNoticeEntries(
      repoRoot,
      cliPlatform,
    )
    assert.ok(cliEntries.some((entry) => entry.name === "bun"))
    assert.ok(cliEntries.some((entry) => /^@oven\/bun-/.test(entry.name)))

    const linkedSubjects = cliEntries.filter(
      (entry) =>
        entry.name.includes("JavaScriptCore") || entry.name.includes("tinycc"),
    )
    assert.equal(linkedSubjects.length, 2)
    for (const subject of linkedSubjects) {
      assert.equal(subject.licenseExpression, "LGPL-2.1-only")
      assert.match(subject.licenseText ?? "", /Lesser General Public License/i)
    }

    const cliRuntimeManifest = formatNoticeManifest({
      app: "cli",
      platform: cliPlatform,
      artifactTargets: ["binary"],
      runtimeDecisions: [],
      entries: cliEntries,
    })
    assert.match(cliRuntimeManifest, /License Text:/)
    assert.match(cliRuntimeManifest, /License Evidence:/)
    assert.doesNotMatch(cliRuntimeManifest, /<year>|<copyright holders>/)
  })

  it("records the Bun optional package that supplied the installed binary", async () => {
    const root = await mkdtemp(join(tmpdir(), "repo-edu-license-test-"))
    try {
      await writePackage(root, "", {
        name: "@repo-edu/bun-runtime-fixture",
        version: "1.0.0",
      })
      await writePackage(
        root,
        "node_modules/bun",
        {
          name: "bun",
          version: "1.3.11",
        },
        {
          "bin/bun.exe": "baseline binary\n",
        },
      )
      await writePackage(
        root,
        "node_modules/bun/node_modules/@oven/bun-linux-x64",
        {
          name: "@oven/bun-linux-x64",
          version: "1.3.11",
        },
        {
          "bin/bun": "avx2 binary\n",
        },
      )
      await writePackage(
        root,
        "node_modules/bun/node_modules/@oven/bun-linux-x64-baseline",
        {
          name: "@oven/bun-linux-x64-baseline",
          version: "1.3.11",
        },
        {
          "bin/bun": "baseline binary\n",
        },
      )

      const cliEntries = await resolveCliRuntimeNoticeEntries(root, "linux-x64")
      assert.ok(
        cliEntries.some(
          (entry) => entry.name === "@oven/bun-linux-x64-baseline",
        ),
      )
      assert.equal(
        cliEntries.some((entry) => entry.name === "@oven/bun-linux-x64"),
        false,
      )
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("records the Bun optional package whose binary was moved into bun/bin", async () => {
    const root = await mkdtemp(join(tmpdir(), "repo-edu-license-test-"))
    try {
      await writePackage(root, "", {
        name: "@repo-edu/bun-runtime-fixture",
        version: "1.0.0",
      })
      await writePackage(
        root,
        "node_modules/bun",
        {
          name: "bun",
          version: "1.3.11",
        },
        {
          "bin/bun.exe": "baseline binary\n",
        },
      )
      await writePackage(
        root,
        "node_modules/bun/node_modules/@oven/bun-linux-x64",
        {
          name: "@oven/bun-linux-x64",
          version: "1.3.11",
        },
        {
          "bin/bun": "avx2 binary\n",
        },
      )
      await writePackage(
        root,
        "node_modules/bun/node_modules/@oven/bun-linux-x64-baseline",
        {
          name: "@oven/bun-linux-x64-baseline",
          version: "1.3.11",
        },
      )

      const cliEntries = await resolveCliRuntimeNoticeEntries(root, "linux-x64")
      assert.ok(
        cliEntries.some(
          (entry) => entry.name === "@oven/bun-linux-x64-baseline",
        ),
      )
      assert.equal(
        cliEntries.some((entry) => entry.name === "@oven/bun-linux-x64"),
        false,
      )
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("fails closed when the installed Bun version is not attested", async () => {
    const root = await mkdtemp(join(tmpdir(), "repo-edu-license-test-"))
    try {
      await writePackage(root, "", {
        name: "@repo-edu/bun-unattested-fixture",
        version: "1.0.0",
      })
      await writePackage(root, "node_modules/bun", {
        name: "bun",
        version: "9.9.9",
      })

      await assert.rejects(
        () => resolveCliRuntimeNoticeEntries(root, "linux-x64"),
        /Bun runtime version 9\.9\.9 is not attested/,
      )
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})
