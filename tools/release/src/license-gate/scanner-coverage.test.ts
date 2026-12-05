import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import {
  assertScannerParity,
  completeScannerPackageNotices,
} from "./scanner-coverage.js"
import { packageKey } from "./shared.js"
import { reachedPackage, writePackage } from "./test-support.js"

describe("scanner parity guard", () => {
  it("allows unique package identity matches when scanner and pnpm paths differ", () => {
    assert.doesNotThrow(() =>
      assertScannerParity({
        scannerPackages: [
          {
            id: packageKey("left", "1.0.0", "/scanner/left"),
            packageName: "left",
            packagePath: "/scanner/left",
            kind: "package",
            name: "left",
            version: "1.0.0",
            licenseExpression: "MIT",
            source: "scanner",
            licenseText: "MIT text",
          },
        ],
        thirdParty: [
          reachedPackage("left", {
            packagePath: "/pnpm/left",
          }),
        ],
      }),
    )
  })

  it("requires a path match only when duplicate name/version instances exist", () => {
    assert.throws(
      () =>
        assertScannerParity({
          scannerPackages: [
            {
              id: packageKey("left", "1.0.0", "/scanner/a"),
              packageName: "left",
              packagePath: "/scanner/a",
              kind: "package",
              name: "left",
              version: "1.0.0",
              licenseExpression: "MIT",
              source: "scanner",
              licenseText: "MIT text",
            },
          ],
          thirdParty: [
            reachedPackage("left", { packagePath: "/pnpm/a" }),
            reachedPackage("left", { packagePath: "/pnpm/b" }),
          ],
        }),
      /missed production package/,
    )
  })

  it("keeps Codex platform optional misses benign", () => {
    assert.doesNotThrow(() =>
      assertScannerParity({
        scannerPackages: [],
        thirdParty: [
          reachedPackage("@openai/codex-linux-x64", {
            packageName: "@openai/codex-linux-x64",
            version: "0.128.0-linux-x64",
            packageDirectoryExists: false,
          }),
        ],
      }),
    )
  })

  it("exempts only absent platform packages declared optional by their reached Koffi parent", async () => {
    const root = await mkdtemp(join(tmpdir(), "repo-edu-license-test-"))
    try {
      const koffiPath = await writePackage(
        root,
        "node_modules/koffi",
        {
          name: "koffi",
          version: "3.3.1",
          optionalDependencies: {
            "@koromix/koffi-android-arm64": "3.3.1",
            "@koromix/koffi-android-x64": "3.3.1",
            "@koromix/koffi-linux-x64": "3.3.1",
          },
        },
        { LICENSE: "Koffi fixture license text\n" },
      )
      const koffi = reachedPackage("koffi", {
        version: "3.3.1",
        packagePath: koffiPath,
        path: ["@repo-edu/host-node", "koffi"],
      })
      const absentPackages = [
        "@koromix/koffi-android-arm64",
        "@koromix/koffi-android-x64",
        "@koromix/koffi-linux-x64",
      ].map((name) =>
        reachedPackage(name, {
          version: "3.3.1",
          packageDirectoryExists: false,
          path: [...koffi.path, name],
        }),
      )
      const scannerPackages = await completeScannerPackageNotices({
        scannerPackages: [],
        thirdParty: [koffi, ...absentPackages],
        sourceRoot: root,
      })
      assert.deepEqual(
        scannerPackages.map((entry) => entry.name),
        ["koffi"],
      )

      const name = "@koromix/koffi-android-arm64"
      for (const unexpected of [
        reachedPackage(name, { path: [...koffi.path, name] }),
        reachedPackage("@koromix/koffi-undeclared-x64", {
          packageDirectoryExists: false,
          path: [...koffi.path, "@koromix/koffi-undeclared-x64"],
        }),
        reachedPackage(name, {
          packageDirectoryExists: false,
          path: ["other-runtime", name],
        }),
        reachedPackage(name, {
          packageDirectoryExists: false,
          paths: [
            [...koffi.path, name],
            ["other-runtime", name],
          ],
        }),
        reachedPackage(name, {
          packageDirectoryExists: false,
          path: ["unrelated-parent", "koffi", name],
        }),
      ]) {
        assert.throws(
          () =>
            assertScannerParity({
              scannerPackages,
              thirdParty: [koffi, unexpected],
            }),
          /missed production package/,
        )
      }
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("requires explicit runtime evidence for the installed Koffi package", () => {
    const packagePath = "/repo/node_modules/@koromix/koffi-win32-x64"
    const thirdParty = [
      reachedPackage("@koromix/koffi-win32-x64", {
        packagePath,
        path: ["@repo-edu/host-node", "koffi", "@koromix/koffi-win32-x64"],
      }),
    ]

    assert.throws(
      () => assertScannerParity({ scannerPackages: [], thirdParty }),
      /missed production package/,
    )
    assert.doesNotThrow(() =>
      assertScannerParity({
        scannerPackages: [],
        thirdParty,
        runtimePackages: [
          {
            id: packageKey("@koromix/koffi-win32-x64", "1.0.0", packagePath),
            kind: "runtime-asset",
            name: "@koromix/koffi-win32-x64",
            version: "1.0.0",
            licenseExpression: "MIT",
            source: "runtime",
            licenseEvidence: "metadata",
          },
        ],
      }),
    )
  })

  it("does not exempt a Koffi-named package outside Koffi", () => {
    assert.throws(
      () =>
        assertScannerParity({
          scannerPackages: [],
          thirdParty: [
            reachedPackage("@koromix/koffi-win32-x64", {
              packageDirectoryExists: false,
              path: ["other-runtime", "@koromix/koffi-win32-x64"],
            }),
          ],
        }),
      /missed production package/,
    )
  })

  it("does not exempt arbitrary scanner misses merely containing electron", () => {
    assert.throws(
      () =>
        assertScannerParity({
          scannerPackages: [],
          thirdParty: [
            reachedPackage("left-pad", {
              path: ["some-electron-wrapper", "left-pad"],
            }),
          ],
        }),
      /missed production package/,
    )
  })

  it("does not exempt a scanner miss that also reaches a shipped path", () => {
    assert.throws(
      () =>
        assertScannerParity({
          scannerPackages: [],
          thirdParty: [
            reachedPackage("gopd", {
              path: ["electron", "@electron/get", "global-agent", "gopd"],
              paths: [
                ["electron", "@electron/get", "global-agent", "gopd"],
                ["@repo-edu/integrations-git", "@gitbeaker/rest", "gopd"],
              ],
            }),
          ],
        }),
      /missed production package/,
    )
  })
})
