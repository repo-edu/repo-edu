import { CommandOutcomeError } from "@repo-edu/application-contract"
import type {
  GitCommandPort,
  ProcessOutputEncoding,
} from "@repo-edu/host-runtime-contract"

/** Only a completed exit 0 yields output; every other answer carries Git's
 * own reason, so no caller can read a failure as a value. */
export type GitRunResult =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly detail: string }

type GitRun = {
  readonly args: readonly string[]
  /** The folder Git works in. Git receives it as `-C`, so a missing folder is
   * Git's own reason instead of a failed start. */
  readonly folder?: string
  readonly stdoutEncoding?: ProcessOutputEncoding
  readonly signal?: AbortSignal
}

/** Every local Git command runs here. A read changes nothing outside the app,
 * so its lost result is a failed run. A write that loses its result stays
 * unknown, and confirmation expiry stays unknown for both. */
export async function runGit(
  gitCommand: GitCommandPort,
  effect: "read" | "write",
  run: GitRun,
): Promise<GitRunResult> {
  const args =
    run.folder === undefined ? [...run.args] : ["-C", run.folder, ...run.args]
  let result: Awaited<ReturnType<GitCommandPort["run"]>>
  try {
    result = await gitCommand.run({
      args,
      stdoutEncoding: run.stdoutEncoding,
      signal: run.signal,
    })
  } catch (error) {
    if (
      effect === "read" &&
      error instanceof CommandOutcomeError &&
      error.outcome.disposition === "uncertain" &&
      error.outcome.reason === "proof-lost"
    ) {
      return {
        ok: false,
        detail: `git ${run.args[0]} lost its result: ${error.message}`,
      }
    }
    throw error
  }
  if (result.exitCode === 0) return { ok: true, stdout: result.stdout }
  return {
    ok: false,
    detail:
      result.stderr.trim() ||
      `git ${run.args[0]} exited with ${result.exitCode ?? result.signal}.`,
  }
}

function stripCredentials(url: string): string {
  const parsed = new URL(url)
  parsed.username = ""
  parsed.password = ""
  return parsed.toString()
}

function isMissingRemoteHead(detail: string): boolean {
  const text = detail.toLowerCase()
  return (
    text.includes("couldn't find remote ref head") ||
    text.includes("could not find remote ref head")
  )
}

/** A folder holds an existing repository only at the top of its own work
 * tree. A folder inside another repository's work tree holds none. */
export async function checkRepositoryFolder(
  gitCommand: GitCommandPort,
  path: string,
  signal?: AbortSignal,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly detail: string }
> {
  const result = await runGit(gitCommand, "read", {
    args: ["rev-parse", "--is-inside-work-tree", "--show-prefix"],
    folder: path,
    signal,
  })
  if (!result.ok) return result
  const lineBreak = /\r?\n/.exec(result.stdout)
  const insideWorkTree =
    lineBreak === null ? result.stdout : result.stdout.slice(0, lineBreak.index)
  if (insideWorkTree !== "true") {
    return { ok: false, detail: "Git finds no work tree there." }
  }
  if (lineBreak === null) {
    return { ok: false, detail: "Git did not report a work-tree prefix." }
  }
  const prefix = result.stdout
    .slice(lineBreak.index + lineBreak[0].length)
    .replace(/\r?\n$/, "")
  if (prefix !== "") {
    return {
      ok: false,
      detail: `Git reads it as folder '${prefix}' of an enclosing repository.`,
    }
  }
  return { ok: true }
}

/** A failed probe means the path is not inside a readable work tree. */
export async function resolveGitRepositoryRoot(
  gitCommand: GitCommandPort,
  path: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const result = await runGit(gitCommand, "read", {
    args: ["rev-parse", "--show-toplevel"],
    folder: path,
    signal,
  })
  if (!result.ok) return null
  const root = result.stdout.replace(/\r?\n$/, "")
  return root.length > 0 ? root : null
}

/** An empty remote has no HEAD to pull, which still yields an empty clone. */
export async function initPullClone(
  gitCommand: GitCommandPort,
  authUrl: string,
  destPath: string,
  signal?: AbortSignal,
): Promise<GitRunResult> {
  const init = await runGit(gitCommand, "write", {
    args: ["init", destPath],
    signal,
  })
  if (!init.ok) return init

  const pull = await runGit(gitCommand, "write", {
    args: ["pull", authUrl],
    folder: destPath,
    signal,
  })
  if (!pull.ok && !isMissingRemoteHead(pull.detail)) return pull

  return runGit(gitCommand, "write", {
    args: ["remote", "add", "origin", stripCredentials(authUrl)],
    folder: destPath,
    signal,
  })
}

export async function pushTemplateToRepo(
  gitCommand: GitCommandPort,
  templateLocalPath: string,
  authUrl: string,
  template: LocalTemplateHead,
  signal?: AbortSignal,
): Promise<GitRunResult> {
  return runGit(gitCommand, "write", {
    args: [
      "push",
      authUrl,
      `${template.sha}:refs/heads/${template.branchName}`,
      "--force",
    ],
    folder: templateLocalPath,
    signal,
  })
}

export async function resolveLocalTemplateSha(
  gitCommand: GitCommandPort,
  templatePath: string,
  signal?: AbortSignal,
): Promise<GitRunResult> {
  const result = await runGit(gitCommand, "read", {
    args: ["rev-parse", "HEAD"],
    folder: templatePath,
    signal,
  })
  if (!result.ok) return result
  const sha = result.stdout.trim()
  return sha === ""
    ? { ok: false, detail: "git rev-parse answered no commit." }
    : { ok: true, stdout: sha }
}

export type LocalTemplateHead = {
  readonly sha: string
  readonly branchName: string
}

/** The pushed commit and the stored template commit are the same value, read
 * once before any push. A detached HEAD has no branch to push to. */
export async function resolveLocalTemplateHead(
  gitCommand: GitCommandPort,
  templatePath: string,
  signal?: AbortSignal,
): Promise<
  | { readonly ok: true; readonly head: LocalTemplateHead }
  | { readonly ok: false; readonly detail: string }
> {
  const sha = await resolveLocalTemplateSha(gitCommand, templatePath, signal)
  if (!sha.ok) return sha
  const branch = await runGit(gitCommand, "read", {
    args: ["symbolic-ref", "--short", "HEAD"],
    folder: templatePath,
    signal,
  })
  if (!branch.ok) return branch
  const branchName = branch.stdout.trim()
  if (branchName === "") {
    return { ok: false, detail: "git symbolic-ref answered no branch." }
  }
  return { ok: true, head: { sha: sha.stdout, branchName } }
}

export async function cloneRemoteTemplateToTmpdir(
  gitCommand: GitCommandPort,
  authUrl: string,
  destPath: string,
  signal?: AbortSignal,
): Promise<GitRunResult> {
  return runGit(gitCommand, "write", {
    args: ["clone", "--single-branch", authUrl, destPath],
    signal,
  })
}
