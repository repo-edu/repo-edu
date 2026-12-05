import assert from "node:assert/strict"
import fs from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { describe, it } from "node:test"
import { LlmError } from "@repo-edu/integrations-llm-contract"
import { findClaudeCliExecutable } from "../cli-executable"
import { ioError } from "./cli-runner-test-helpers"

const executableFileStat = {
  isFile: () => true,
  mode: 0o755,
} as fs.Stats

const claudeExecutableName =
  process.platform === "win32" ? "claude.exe" : "claude"

describe("findClaudeCliExecutable", () => {
  it("returns null when PATH and fallback locations do not contain claude", () => {
    assert.equal(
      findClaudeCliExecutable({
        PATH: "",
        HOME: "/definitely/not/repo-edu-home",
      }),
      null,
    )
  })

  it("continues after a candidate inspection failure and finds a later executable", (t) => {
    const home = join(tmpdir(), "repo-edu-claude-home")
    const blockedDirectory = join(tmpdir(), "repo-edu-claude-blocked")
    const foundDirectory = join(tmpdir(), "repo-edu-claude-found")
    const blockedCandidate = join(blockedDirectory, claudeExecutableName)
    const foundCandidate = join(foundDirectory, claudeExecutableName)
    t.mock.method(fs, "readdirSync", (() => {
      throw ioError("ENOENT", "versions folder is absent")
    }) as typeof fs.readdirSync)
    t.mock.method(fs, "statSync", ((path: fs.PathLike) => {
      if (String(path) === blockedCandidate) {
        throw ioError("EACCES", "candidate access denied")
      }
      if (String(path) === foundCandidate) return executableFileStat
      throw ioError("ENOENT", "candidate is absent")
    }) as typeof fs.statSync)

    assert.equal(
      findClaudeCliExecutable({
        PATH: `${blockedDirectory}${delimiter}${foundDirectory}`,
        HOME: home,
      }),
      foundCandidate,
    )
  })

  it("refuses when a candidate inspection fails and no executable is found", (t) => {
    const home = join(tmpdir(), "repo-edu-claude-home")
    const blockedDirectory = join(tmpdir(), "repo-edu-claude-blocked")
    const blockedCandidate = join(blockedDirectory, claudeExecutableName)
    t.mock.method(fs, "readdirSync", (() => {
      throw ioError("ENOENT", "versions folder is absent")
    }) as typeof fs.readdirSync)
    t.mock.method(fs, "statSync", ((path: fs.PathLike) => {
      if (String(path) === blockedCandidate) {
        throw ioError("EACCES", "candidate access denied")
      }
      throw ioError("ENOENT", "candidate is absent")
    }) as typeof fs.statSync)

    assert.throws(
      () => findClaudeCliExecutable({ PATH: blockedDirectory, HOME: home }),
      (error: unknown) =>
        error instanceof LlmError &&
        error.context.outcome === "refused" &&
        error.message ===
          `Could not inspect the Claude CLI path "${blockedCandidate}": candidate access denied`,
    )
  })

  it("keeps searching when the versions folder cannot be inspected", (t) => {
    const home = join(tmpdir(), "repo-edu-claude-home")
    const foundDirectory = join(tmpdir(), "repo-edu-claude-found")
    const foundCandidate = join(foundDirectory, claudeExecutableName)
    const versions = join(home, ".local", "share", "claude", "versions")
    t.mock.method(fs, "readdirSync", ((path: fs.PathLike) => {
      assert.equal(String(path), versions)
      throw ioError("EACCES", "versions access denied")
    }) as typeof fs.readdirSync)
    t.mock.method(fs, "statSync", ((path: fs.PathLike) => {
      if (String(path) === foundCandidate) return executableFileStat
      throw ioError("ENOENT", "candidate is absent")
    }) as typeof fs.statSync)

    assert.equal(
      findClaudeCliExecutable({ PATH: foundDirectory, HOME: home }),
      foundCandidate,
    )
  })

  it("refuses when the versions folder cannot be inspected and no executable is found", (t) => {
    const home = join(tmpdir(), "repo-edu-claude-home")
    const versions = join(home, ".local", "share", "claude", "versions")
    t.mock.method(fs, "readdirSync", ((path: fs.PathLike) => {
      assert.equal(String(path), versions)
      throw ioError("EACCES", "versions access denied")
    }) as typeof fs.readdirSync)
    t.mock.method(fs, "statSync", (() => {
      throw ioError("ENOENT", "candidate is absent")
    }) as typeof fs.statSync)

    assert.throws(
      () => findClaudeCliExecutable({ PATH: "", HOME: home }),
      (error: unknown) =>
        error instanceof LlmError &&
        error.context.outcome === "refused" &&
        error.message ===
          `Could not inspect the Claude CLI path "${versions}": versions access denied`,
    )
  })
})
