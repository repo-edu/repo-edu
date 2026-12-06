import { InvalidArgumentError } from "commander"
import { execa } from "execa"
import { shortSha } from "./episode-log.js"
import {
  type CommitGroup,
  type CommitGroupRequest,
  headOffset,
  unprefixedCommitReference,
} from "./target.js"

/**
 * A group's starting HEAD is captured once, and every typed reference is
 * resolved against it, so the filename names the commits the round judges
 * even when the repo moves before the audit starts. A reference that names no
 * commit is refused here, before any round file is claimed. Groups, references
 * and endpoints resolve one at a time in typed order, so a refusal names the
 * first bad reference and leaves no Git read running in the checkout.
 */
export async function resolveCommitGroup(
  group: CommitGroupRequest,
  cwd: string,
): Promise<CommitGroup> {
  const startingHead = shortSha(
    (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout,
  )
  const fullCommit = async (endpoint: string): Promise<string> => {
    const offset = headOffset(endpoint)
    const revision = offset === null ? endpoint : `${startingHead}~${offset}`
    const resolved = await execa(
      "git",
      ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`],
      { cwd, reject: false },
    )
    if (resolved.exitCode !== 0)
      throw new InvalidArgumentError(
        `${endpoint} names no commit in the ${group.repository} checkout.`,
      )
    return resolved.stdout
  }
  const resolvedReferences: string[][] = []
  for (const reference of group.references) {
    const endpoints: string[] = []
    for (const endpoint of unprefixedCommitReference(reference).split(".."))
      endpoints.push(await fullCommit(endpoint))
    resolvedReferences.push(endpoints)
  }
  const shortReferences = resolvedReferences.map((reference) =>
    reference.map(shortSha).join(".."),
  )
  const commits =
    resolvedReferences.length === 1 && resolvedReferences[0].length === 2
      ? await inclusiveRange(
          cwd,
          resolvedReferences[0][0],
          resolvedReferences[0][1],
        )
      : await orderedCommits(cwd, resolvedReferences.flat())
  return {
    ...group,
    startingHead,
    commits: commits as [string, ...string[]],
    shortReferences: shortReferences as [string, ...string[]],
  }
}

/** Expand an inclusive ancestry range in repository order. */
async function inclusiveRange(
  cwd: string,
  first: string,
  last: string,
): Promise<string[]> {
  const ancestry = await execa(
    "git",
    ["merge-base", "--is-ancestor", first, last],
    { cwd, reject: false },
  )
  if (ancestry.exitCode !== 0)
    throw new InvalidArgumentError(
      `${shortSha(first)}..${shortSha(last)} is not an increasing ancestry range.`,
    )
  const afterFirst = await execa(
    "git",
    ["rev-list", "--reverse", "--ancestry-path", `${first}..${last}`],
    { cwd },
  )
  return [first, ...afterFirst.stdout.split("\n").filter(Boolean)]
}

/** Put an exact commit list in repository order, independent of typed order. */
async function orderedCommits(
  cwd: string,
  commits: readonly string[],
): Promise<string[]> {
  if (commits.length === 1) return [...commits]
  const wanted = new Set(commits)
  const ordered = (
    await execa("git", ["rev-list", "--reverse", "--topo-order", ...commits], {
      cwd,
    })
  ).stdout
    .split("\n")
    .filter((commit) => wanted.has(commit))
  if (ordered.length !== wanted.size)
    throw new Error("Git did not return every resolved commit in the group")
  return ordered
}
