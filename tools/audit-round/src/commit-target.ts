import { InvalidArgumentError } from "commander"
import { execa } from "execa"
import type { ExecutionContext } from "./context.js"
import { splitEntries } from "./entries.js"
import { shortSha } from "./episode-log.js"
import type { LandedCommit } from "./round-data.js"
import type { Coder } from "./settings.js"
import { parseSubject, type Repository } from "./subject.js"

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

export type CommitGroupRequest = {
  readonly repository: Repository
  readonly references: readonly [string, ...string[]]
}

export type CommitGroup = CommitGroupRequest & {
  readonly startingHead: string
  /** The exact commits this group audits, resolved once against the starting head. */
  readonly commits: readonly [string, ...string[]]
  /**
   * Each typed reference with every commit at the six-character length the
   * plan doctrine fixes for commit names, so one scope keeps one filename and
   * one round sequence however its commits were spelled.
   */
  readonly shortReferences: readonly [string, ...string[]]
}

type CommitTargetWith<Group> = {
  readonly roundKind: "implementation"
  readonly groups: readonly [Group, ...Group[]]
}

/**
 * Routing metadata for a commit series that a seed try starts: keeps round
 * files and round data in the try's folder outside `active/` and `commits/`,
 * routes its auditor and vetter lists to `fileAudit.seedTry`, fixes on the
 * chain's own coder and supplies seed and build identity to the chain's watch.
 */
export type SeedTryCommitContext = {
  readonly roundFolder: string
  readonly coder: Coder
  readonly seed: {
    readonly name: string
    readonly scope: string
  }
  readonly build: number
}

export type CommitTarget = CommitTargetWith<CommitGroup> & {
  /** The immutable scope that owns this commit series' label and evidence. */
  readonly originalGroups: readonly [CommitGroup, ...CommitGroup[]]
  /** Present only for a commit series started by a seed try. */
  readonly seedTry?: SeedTryCommitContext
}
export type CommitAuditGroup = CommitGroup & {
  /** The immutable commits whose plan-stem gate the first round passed. */
  readonly originalCommits: CommitGroup["commits"]
}
export type CommitTargetRequest = CommitTargetWith<CommitGroupRequest>

/** Pair every advancing group with the original commits its workflow gates. */
export function commitAuditGroups(
  target: CommitTarget,
): readonly [CommitAuditGroup, ...CommitAuditGroup[]] {
  const groups = target.groups.map((group) => {
    const original = target.originalGroups.find(
      (candidate) => candidate.repository === group.repository,
    )
    if (original === undefined)
      throw new Error(`Commit group ${group.repository} has no original scope`)
    return { ...group, originalCommits: original.commits }
  })
  return groups as [CommitAuditGroup, ...CommitAuditGroup[]]
}

async function gitHead(cwd: string): Promise<string> {
  return (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout
}

async function gitSubject(cwd: string, sha: string): Promise<string> {
  return (await execa("git", ["show", "-s", "--format=%s", sha], { cwd }))
    .stdout
}

/**
 * Rebuild a commit target's advancing groups from its current groups and any
 * newly landed round commits, omitting clean records (`C2`) because they change
 * no file and refreshing each repository's `startingHead`.
 */
export async function advanceCommitTarget(
  target: CommitTarget,
  landed: readonly LandedCommit[],
  roots: Pick<ExecutionContext, "repoEduRoot" | "planRoot">,
  git: {
    readonly readHead?: (cwd: string) => Promise<string>
    readonly readSubject?: (cwd: string, sha: string) => Promise<string>
  } = {},
): Promise<CommitTarget> {
  const readHead = git.readHead ?? gitHead
  const readSubject = git.readSubject ?? gitSubject
  const repositories = new Set(target.groups.map((group) => group.repository))
  const unexpected = landed.find(
    (commit) => !repositories.has(commit.repository),
  )
  if (unexpected !== undefined)
    throw new Error(
      `Commit round landed ${unexpected.repository}@${unexpected.sha} outside its original repository groups`,
    )
  const root = (repository: LandedCommit["repository"]): string =>
    repository === "plan" ? roots.planRoot : roots.repoEduRoot
  // A clean record changes no file, so the next auditor has nothing to read in
  // it. The round data still keeps it among the landed commits.
  const fixes = (
    await Promise.all(
      landed.map(async (commit) => {
        const subject = await readSubject(root(commit.repository), commit.sha)
        return parseSubject(subject, commit.repository).class === "C2"
          ? []
          : [commit]
      }),
    )
  ).flat()
  const rebuilt = await Promise.all(
    target.groups.map(async (group) => {
      const groupFixes = fixes
        .filter((commit) => commit.repository === group.repository)
        .map((commit) => commit.sha)
      const commits = [...new Set([...group.commits, ...groupFixes])] as [
        string,
        ...string[],
      ]
      const startingHead = await readHead(root(group.repository))
      const references = commits.map((commit, index) =>
        group.repository === "plan" && index === 0
          ? `${planRepositoryPrefix}${commit}`
          : commit,
      ) as [string, ...string[]]
      return {
        repository: group.repository,
        references,
        startingHead,
        commits,
        shortReferences: commits.map((commit) => commit.slice(0, 6)) as [
          string,
          ...string[],
        ],
      }
    }),
  )
  const first = rebuilt[0]
  if (first === undefined)
    throw new Error("Commit target lost its required repository group")
  const groups: [CommitGroup, ...CommitGroup[]] = [first, ...rebuilt.slice(1)]
  return { ...target, groups }
}

/** The first-parent distance a `HEAD` or `HEAD-<n>` reference names, or null for any other form. */
export function headOffset(value: string): number | null {
  const head = /^HEAD(?:-(0|[1-9]\d*))?$/.exec(value)
  if (head === null) return null
  const offset = Number(head[1] ?? 0)
  return Number.isSafeInteger(offset) ? offset : null
}

function commitReference(value: string): boolean {
  return /^[a-fA-F0-9]{4,40}$/.test(value) || headOffset(value) !== null
}

export const planRepositoryPrefix = "plan@"

export function unprefixedCommitReference(value: string): string {
  return value.startsWith(planRepositoryPrefix)
    ? value.slice(planRepositoryPrefix.length)
    : value
}

/**
 * The episode command accepts either a stem or a commit anchor. An unresolved
 * anchor-shaped argument reports a missing commit.
 */
export function commitShaped(value: string): boolean {
  const reference = unprefixedCommitReference(value)
  return (
    !reference.endsWith(".md") &&
    (reference.includes("..") ||
      reference.startsWith("HEAD") ||
      /^[a-fA-F0-9]+$/.test(reference))
  )
}

function commitGroup(
  repository: Repository,
  references: readonly [string, ...string[]],
): CommitGroupRequest {
  const values = references.map((reference, index) =>
    repository === "plan" && index === 0
      ? unprefixedCommitReference(reference)
      : reference,
  )
  const endpoints = values[0].split("..")
  if (
    !(
      values.every(commitReference) ||
      (values.length === 1 &&
        endpoints.length === 2 &&
        endpoints.every(commitReference))
    )
  )
    throw new InvalidArgumentError(
      "Name a commit ID, HEAD, HEAD-<n>, a list of commit references or one inclusive <from>..<to> range per repository.",
    )
  return { repository, references }
}

/** Keep typed references for the runner's Git resolution and range admission. */
export function commitTargetRequest(
  values: readonly string[],
): CommitTargetRequest {
  const references = splitEntries(values.join(" "))
  if (references.length === 0)
    throw new InvalidArgumentError("Name at least one commit reference.")
  const planIndex = references.findIndex((reference) =>
    reference.startsWith(planRepositoryPrefix),
  )
  const groups: CommitGroupRequest[] = []
  if (planIndex !== 0) {
    const repoEduReferences = references.slice(
      0,
      planIndex === -1 ? references.length : planIndex,
    ) as [string, ...string[]]
    groups.push(commitGroup("repo-edu", repoEduReferences))
  }
  if (planIndex !== -1) {
    const planReferences = references.slice(planIndex) as [string, ...string[]]
    groups.push(commitGroup("plan", planReferences))
  }
  return {
    groups: groups as [CommitGroupRequest, ...CommitGroupRequest[]],
    roundKind: "implementation",
  }
}
