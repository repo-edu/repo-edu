import { join } from "node:path"
import { execa } from "execa"
import { lock } from "proper-lockfile"

/**
 * Hold the split lock while `work` runs. Two calls never change files at the
 * same time, so a second call waits for the lock. The lock lives in the Repo
 * Edu checkout's Git folder, beside the working tree it guards, and frees
 * itself 10 seconds after a killed holder stops refreshing it. A call that
 * finds the lock held hands its wait to `waiting`, so the caller can show it.
 */
export async function withSplitLock<T>(
  repoEduRoot: string,
  work: () => Promise<T>,
  waiting: (
    acquire: () => Promise<() => Promise<void>>,
  ) => Promise<() => Promise<void>> = (acquire) => acquire(),
): Promise<T> {
  const gitDir = (
    await execa("git", ["rev-parse", "--absolute-git-dir"], {
      cwd: repoEduRoot,
    })
  ).stdout.trim()
  const options = {
    lockfilePath: join(gitDir, "audit-round-split.lock"),
    realpath: false,
  }
  let release: () => Promise<void>
  try {
    release = await lock(gitDir, options)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ELOCKED") throw error
    release = await waiting(() =>
      lock(gitDir, {
        ...options,
        retries: { forever: true, minTimeout: 200, maxTimeout: 1000 },
      }),
    )
  }
  try {
    return await work()
  } finally {
    await release()
  }
}
