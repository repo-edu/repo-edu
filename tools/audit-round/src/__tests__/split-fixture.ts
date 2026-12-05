import { execa } from "execa"
import type { AttemptReply } from "../split-attempt.js"
import type { Cure } from "../split-result.js"
import type { DesignResult, PickResult } from "../split-result-schema.js"

export const source = "packages/demo/src/source.ts"
export const target = "packages/demo/src/target.ts"

export async function commitAll(root: string, subject: string): Promise<void> {
  await execa("git", ["add", "--all"], { cwd: root })
  await execa("git", ["commit", "--quiet", "--allow-empty", "-m", subject], {
    cwd: root,
  })
}

export const git = async (root: string, ...args: string[]) =>
  (await execa("git", args, { cwd: root })).stdout

export const clean: AttemptReply = {
  outcome: "clean",
  files: [
    { path: source, text: "export const a = 1\n", isNew: false },
    { path: target, text: "export const b = 2\n", isNew: true },
  ],
}

export function moveDesign(responsibility = "Holds b.") {
  return {
    area: "pkg-demo",
    kind: "moves" as const,
    moves: [{ target, responsibility, ranges: [{ start: 2, end: 2 }] }],
  }
}

export function noSplitDesign(result: "fine" | "blocked", cure: Cure = "lift") {
  const stays = {
    area: "pkg-demo",
    kind: "no-split" as const,
    reason: "The file holds one responsibility.",
  }
  return result === "fine"
    ? { ...stays, result: "fine" as const }
    : { ...stays, result: "blocked" as const, cure }
}

export function picked(
  ...[number, replacement]:
    | [number: number, replacement?: ReturnType<typeof moveDesign>]
    | [number: null, replacement: ReturnType<typeof noSplitDesign>]
): PickResult {
  const details = {
    reason: "The choice follows the source.",
    repairs: replacement?.kind === "moves" ? ["The target holds b."] : [],
    judgements: {},
  }
  return number === null
    ? { ...details, number, replacement }
    : { ...details, number, replacement: replacement ?? null }
}

export function completed(result: DesignResult | PickResult) {
  return { status: "finished", reason: null, result }
}
