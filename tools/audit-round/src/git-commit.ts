import { stat } from "node:fs/promises"
import { join } from "node:path"
import { execa } from "execa"
import type { CommitStamps } from "./commit-msg.js"

type CommitOnlyInput = {
  readonly cwd: string
  readonly subject: string
  readonly body?: string
  readonly paths?: readonly string[]
  readonly stamps?: CommitStamps
}

export type LifecycleCommit = {
  readonly sha: string
  readonly subject: string
}

/**
 * Commit only the named paths, or HEAD's tree when there are none. Existing
 * staged work remains staged, and Git runs the repository's normal hooks.
 */
export async function commitOnly(
  input: CommitOnlyInput,
): Promise<LifecycleCommit> {
  for (const path of input.paths ?? []) {
    const tracked = await execa(
      "git",
      ["ls-files", "--error-unmatch", "--", path],
      { cwd: input.cwd, reject: false },
    )
    if (tracked.exitCode === 0) continue
    try {
      await stat(join(input.cwd, path))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw error
    }
    await execa("git", ["add", "--intent-to-add", "--", path], {
      cwd: input.cwd,
    })
  }
  const args = [
    "commit",
    "--only",
    "--allow-empty",
    "-m",
    input.subject,
    ...(input.body === undefined ? [] : ["-m", input.body]),
    ...(input.paths === undefined || input.paths.length === 0
      ? []
      : ["--", ...input.paths]),
  ]
  await execa("git", args, {
    cwd: input.cwd,
    env:
      input.stamps === undefined
        ? undefined
        : {
            COMMIT_AUDITOR: input.stamps.auditor ?? undefined,
            COMMIT_PHASES: input.stamps.phases ?? undefined,
            COMMIT_SERIES: input.stamps.series ?? "",
          },
  })
  const sha = (await execa("git", ["rev-parse", "HEAD"], { cwd: input.cwd }))
    .stdout
  return { sha, subject: input.subject }
}
