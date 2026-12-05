import assert from "node:assert/strict"
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { cleanupMacosSigning } from "./macos-signing.js"
import type { MacosSigningSessionManifest } from "./macos-signing-manifest.js"
import type { ProcessRunner } from "./macos-signing-process.js"
import type { RecordedCommand } from "./macos-signing-test-support.js"

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

describe("macOS signing cleanup", () => {
  it("treats absent, empty and partial manifests as idempotent", async () => {
    const root = await mkdtemp(join(tmpdir(), "repo-edu-signing-test-"))
    const commands: RecordedCommand[] = []
    const runner: ProcessRunner = async (command, args) => {
      commands.push({ command, args })
      return { stdout: "", stderr: "" }
    }
    try {
      await cleanupMacosSigning({
        manifestPath: join(root, "missing.json"),
        runner,
      })

      const emptyManifest = join(root, "empty.json")
      await writeFile(emptyManifest, "", "utf8")
      await cleanupMacosSigning({ manifestPath: emptyManifest, runner })

      const partialManifest = join(root, "partial.json")
      await writeFile(partialManifest, "{", "utf8")
      await cleanupMacosSigning({ manifestPath: partialManifest, runner })

      assert.deepEqual(commands, [])
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("restores keychain search list, deletes the keychain and removes files", async () => {
    const root = await mkdtemp(join(tmpdir(), "repo-edu-signing-test-"))
    const commands: RecordedCommand[] = []
    const runner: ProcessRunner = async (command, args) => {
      commands.push({ command, args })
      return { stdout: "", stderr: "" }
    }
    try {
      const sessionDir = join(root, "session")
      await mkdir(sessionDir)
      const certificatePath = join(sessionDir, "certificate.p12")
      const appleApiKeyPath = join(sessionDir, "AuthKey.p8")
      const keychainPath = join(sessionDir, "repo-edu-signing.keychain-db")
      await writeFile(certificatePath, "cert", "utf8")
      await writeFile(appleApiKeyPath, "key", "utf8")
      await writeFile(keychainPath, "keychain", "utf8")

      const manifest: MacosSigningSessionManifest = {
        version: 1,
        initialUserKeychains: ["/Users/aivm/login.keychain-db"],
        resources: [
          { type: "temporary-directory", path: sessionDir },
          { type: "certificate", path: certificatePath },
          { type: "apple-api-key", path: appleApiKeyPath },
          { type: "keychain", path: keychainPath },
          {
            type: "notarytool-profile",
            keychainPath,
            name: "repo-edu-notary-profile",
          },
        ],
      }
      await writeFile(
        join(root, "signing-session.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8",
      )

      await cleanupMacosSigning({
        manifestPath: join(root, "signing-session.json"),
        runner,
      })

      assert.deepEqual(commands, [
        {
          command: "security",
          args: [
            "list-keychains",
            "-d",
            "user",
            "-s",
            "/Users/aivm/login.keychain-db",
          ],
        },
        {
          command: "security",
          args: ["delete-keychain", keychainPath],
        },
      ])
      assert.equal(await pathExists(sessionDir), false)
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("does not clear the search list when no initial keychains were recorded", async () => {
    const root = await mkdtemp(join(tmpdir(), "repo-edu-signing-test-"))
    const commands: RecordedCommand[] = []
    const runner: ProcessRunner = async (command, args) => {
      commands.push({ command, args })
      return { stdout: "", stderr: "" }
    }
    try {
      const sessionDir = join(root, "session")
      await mkdir(sessionDir)
      const keychainPath = join(sessionDir, "repo-edu-signing.keychain-db")
      await writeFile(keychainPath, "keychain", "utf8")

      const manifest: MacosSigningSessionManifest = {
        version: 1,
        initialUserKeychains: [],
        resources: [
          { type: "temporary-directory", path: sessionDir },
          { type: "keychain", path: keychainPath },
        ],
      }
      await writeFile(
        join(root, "signing-session.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8",
      )

      await cleanupMacosSigning({
        manifestPath: join(root, "signing-session.json"),
        runner,
      })

      assert.deepEqual(commands, [
        {
          command: "security",
          args: ["delete-keychain", keychainPath],
        },
      ])
      assert.equal(await pathExists(sessionDir), false)
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("continues cleanup after command failures and reports all failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "repo-edu-signing-test-"))
    const commands: RecordedCommand[] = []
    const runner: ProcessRunner = async (command, args) => {
      commands.push({ command, args })
      if (args[0] === "list-keychains" || args[0] === "delete-keychain") {
        throw Object.assign(
          new Error(`Command failed: ${command} ${args.join(" ")}`),
          {
            stderr: "cleanup command failed",
            stdout: "",
          },
        )
      }
      return { stdout: "", stderr: "" }
    }

    try {
      const sessionDir = join(root, "session")
      await mkdir(sessionDir)
      const certificatePath = join(sessionDir, "certificate.p12")
      const appleApiKeyPath = join(sessionDir, "AuthKey.p8")
      const keychainPath = join(sessionDir, "repo-edu-signing.keychain-db")
      await writeFile(certificatePath, "cert", "utf8")
      await writeFile(appleApiKeyPath, "key", "utf8")
      await writeFile(keychainPath, "keychain", "utf8")

      const manifest: MacosSigningSessionManifest = {
        version: 1,
        initialUserKeychains: ["/Users/aivm/login.keychain-db"],
        resources: [
          { type: "temporary-directory", path: sessionDir },
          { type: "certificate", path: certificatePath },
          { type: "apple-api-key", path: appleApiKeyPath },
          { type: "keychain", path: keychainPath },
        ],
      }
      await writeFile(
        join(root, "signing-session.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8",
      )

      await assert.rejects(
        () =>
          cleanupMacosSigning({
            manifestPath: join(root, "signing-session.json"),
            runner,
          }),
        (error) => {
          assert.ok(error instanceof AggregateError)
          assert.equal(error.errors.length, 2)
          assert.match(error.message, /2 failure/)
          return true
        },
      )

      assert.deepEqual(
        commands.map((entry) => entry.args[0]),
        ["list-keychains", "delete-keychain"],
      )
      assert.equal(await pathExists(sessionDir), false)
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})
