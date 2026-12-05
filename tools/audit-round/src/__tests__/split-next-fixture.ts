import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { TestContext } from "node:test"
import { execa } from "execa"
import type { SplitDependencies } from "../split.js"
import type { Cure } from "../split-result.js"
import type { DesignResult, PickResult } from "../split-result-schema.js"
import { runCommand, testSettings } from "./configured-runner.js"
import { roundFixture } from "./round-fixture.js"

export function linesOf(count: number, prefix = "export const v"): string {
  return Array.from({ length: count }, (_, i) => `${prefix}${i} = ${i}\n`).join(
    "",
  )
}

export function moveDesign(
  target: string,
  responsibility = "Holds moved lines.",
) {
  return {
    area: "pkg-demo",
    kind: "moves" as const,
    moves: [{ target, responsibility, ranges: [{ start: 2, end: 2 }] }],
  }
}

export function noSplitDesign(
  result: "fine" | "blocked",
  reason = "The file holds one responsibility.",
  cure: Cure = "lift",
) {
  const stays = { area: "pkg-demo", kind: "no-split" as const, reason }
  return result === "fine"
    ? { ...stays, result: "fine" as const }
    : { ...stays, result: "blocked" as const, cure }
}

export function picked(number: number): PickResult {
  return {
    reason: "The choice follows the source.",
    repairs: [],
    judgements: { [number]: "The moves separate one group." },
    number,
    replacement: null,
  }
}

export function completed(result: DesignResult | PickResult) {
  return { status: "finished", reason: null, result }
}

/**
 * A call's summary without the time line that ends it, which differs from run
 * to run. Fails when the summary does not end with that line.
 */
export function withoutRunTime(summary: string | undefined): string {
  const time = String.raw`(?:\d+:\d\d (?:h|min)|\d+ s)`
  const match = new RegExp(
    `^([\\s\\S]*)\\nRun time ${time}, average ${time} per file\\.$`,
  ).exec(summary ?? "")
  assert.ok(match, summary)
  return match[1]
}

export async function writeSources(
  repoRoot: string,
  files: Readonly<Record<string, string>>,
  message = "add sources",
): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    const full = join(repoRoot, path)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, text)
  }
  await execa("git", ["add", "--all"], { cwd: repoRoot })
  await execa("git", ["commit", "--quiet", "-m", message], { cwd: repoRoot })
}

export async function splitNextFixture(
  t: TestContext,
  files: Readonly<Record<string, string>>,
  bounds = { lineFloor: 3, growthBound: 3 },
) {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
  )
  if (Object.keys(files).length > 0) await writeSources(f.repoRoot, files)
  const cli = testSettings.split.picker
  const config = {
    ...testSettings,
    split: {
      designers: [{ ...cli, density: "normal" as const }],
      picker: cli,
      lineFloor: bounds.lineFloor,
      growthBound: bounds.growthBound,
    },
  }
  const command = (
    args: readonly string[],
    split?: Partial<Pick<SplitDependencies, "attempt" | "check">>,
    settings = config,
  ) =>
    runCommand(["split", ...args], f.runtime, {
      ...f.options,
      settings,
      split,
    })
  return { f, config, command }
}
