import { mkdir, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { execa } from "execa"

const template = fileURLToPath(new URL("git-template", import.meta.url))

/**
 * Make a folder a Git repository with the test identity, no hooks and no
 * signing. Git copies the template's config during `init`, so the one process
 * also configures the repository: a process per key made a third of the
 * suite's child processes. A repository that already has a config keeps it.
 */
export async function fixtureRepository(cwd: string): Promise<void> {
  await execa("git", ["init", "--quiet", `--template=${template}`], { cwd })
}

/** Only fixtures running seed builds or keep need a fourth checkout. */
export async function fixtureTries(repoRoot: string): Promise<string> {
  const triesRoot = resolve(repoRoot, "../repo-edu-tries")
  await mkdir(triesRoot)
  await execa("git", ["init", "-q", "-b", "main", `--template=${template}`], {
    cwd: triesRoot,
  })
  await writeFile(resolve(triesRoot, "README.md"), "Seed tries\n")
  await execa("git", ["add", "README.md"], { cwd: triesRoot })
  await execa("git", ["commit", "-qm", "docs(tries): initialise archive"], {
    cwd: triesRoot,
  })
  return triesRoot
}

/** Set up an existing build for tests that start after a try has begun. */
export async function fixtureBuildCopy(
  repoRoot: string,
  copyPath: string,
  startCommit: string,
  branch: string,
): Promise<void> {
  const cwd = resolve(repoRoot, "../repo-edu-tries")
  await execa("git", ["fetch", repoRoot, startCommit], { cwd })
  await execa("git", ["worktree", "add", "-b", branch, copyPath, startCommit], {
    cwd,
  })
}

/** One empty commit under a stem, so the glance finds an episode and a head to count from. */
export async function commitFixture(
  cwd: string,
  subject = "example/init ath: fixture",
  committedAt?: string,
): Promise<string> {
  await fixtureRepository(cwd)
  await execa(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-q",
      "-m",
      subject,
    ],
    {
      cwd,
      env:
        committedAt === undefined
          ? undefined
          : { GIT_COMMITTER_DATE: committedAt },
    },
  )
  return shortCommit(cwd, "HEAD")
}

/** The six-character display form the doctrine fixes for names and reports. */
export async function shortCommit(
  cwd: string,
  revision: string,
): Promise<string> {
  return (
    await execa("git", ["rev-parse", "--verify", revision], { cwd })
  ).stdout.slice(0, 6)
}
