import { execa } from "execa"

/** One empty commit under a stem, so the glance finds an episode and a head to count from. */
export async function commitFixture(
  cwd: string,
  subject = "example/init ath: fixture",
  committedAt?: string,
): Promise<string> {
  await execa("git", ["init", "--quiet"], { cwd })
  for (const [key, value] of Object.entries({
    "user.name": "Test",
    "user.email": "test@example.test",
    "core.hooksPath": "/dev/null",
    "commit.gpgsign": "false",
  }))
    await execa("git", ["config", key, value], { cwd })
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
