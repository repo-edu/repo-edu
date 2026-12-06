import { spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { GITIGNORE_LINES } from "./constants"
import { fail } from "./log"
import type { PlannedCommit } from "./plan-md"

export function shortLog(dir: string): string {
  const r = spawnSync(
    "git",
    ["-C", dir, "log", "--reverse", "--pretty=%h %s"],
    { stdio: ["ignore", "pipe", "ignore"] },
  )
  if (r.status !== 0) return "(no commits yet)"
  const out = r.stdout.toString().trim()
  return out.length > 0 ? out : "(no commits yet)"
}

export interface CoderTrailer {
  /**
   * `null` means no `COMMIT:` line found. `""` means `COMMIT: -` (explicit
   * skip). Anything else is the proposed subject.
   */
  commitSubject: string | null | ""
  deletes: string[]
}

const COMMIT_RE = /^COMMIT:\s*(.*)$/
const DELETE_RE = /^DELETE:\s*(.+)$/

export function parseCoderTrailer(reply: string): CoderTrailer {
  // Walk lines from the end so the *last* COMMIT: line wins (the model may
  // describe trailers earlier in its prose). DELETE: lines are collected in
  // forward order from the trailer block leading up to that COMMIT line.
  const lines = reply.split("\n")
  let commitIdx = -1
  let commitSubject: string | null | "" = null
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(COMMIT_RE)
    if (m) {
      commitIdx = i
      const raw = m[1].trim()
      commitSubject = raw === "-" || raw === "" ? "" : raw
      break
    }
  }
  const deletes: string[] = []
  if (commitIdx >= 0) {
    for (let i = 0; i < commitIdx; i++) {
      const m = lines[i].match(DELETE_RE)
      if (m) deletes.push(m[1].trim())
    }
  }
  return { commitSubject, deletes }
}

export function initRepo(dir: string): void {
  const gitInit = spawnSync("git", ["-C", dir, "init", "--template="], {
    stdio: "inherit",
  })
  if (gitInit.status !== 0) fail("git init failed")
  writeFileSync(resolve(dir, ".gitignore"), `${GITIGNORE_LINES.join("\n")}\n`)
}

export function headSha(dir: string): string | null {
  const result = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], {
    stdio: ["ignore", "pipe", "ignore"],
  })
  if (result.status !== 0) return null
  return result.stdout.toString().trim()
}

function gitRm(dir: string, path: string): void {
  // Use --ignore-unmatch so a path the model lists but that doesn't exist
  // (typo, already removed) doesn't blow up the round.
  spawnSync("git", ["-C", dir, "rm", "-rf", "--ignore-unmatch", "--", path], {
    stdio: ["ignore", "ignore", "pipe"],
  })
}

function gitAddAll(dir: string): void {
  spawnSync("git", ["-C", dir, "add", "-A"], {
    stdio: ["ignore", "ignore", "pipe"],
  })
}

function untrackedProjectFiles(dir: string): string[] {
  const result = spawnSync(
    "git",
    ["-C", dir, "ls-files", "--others", "--exclude-standard"],
    { stdio: ["ignore", "pipe", "ignore"] },
  )
  if (result.status !== 0) return []
  return result.stdout
    .toString()
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function gitResetHard(dir: string): void {
  // Discard working-tree edits and untracked files for a "no commit" round
  // so the next round starts from the last committed state.
  spawnSync("git", ["-C", dir, "reset", "--hard", "HEAD"], {
    stdio: ["ignore", "ignore", "ignore"],
  })
  spawnSync("git", ["-C", dir, "clean", "-fdx", "--", ":!.gitignore"], {
    stdio: ["ignore", "ignore", "ignore"],
  })
}

function gitCommit(
  dir: string,
  subject: string,
  persona: { name: string; email: string },
  date: string,
): boolean {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: persona.name,
    GIT_AUTHOR_EMAIL: persona.email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: persona.name,
    GIT_COMMITTER_EMAIL: persona.email,
    GIT_COMMITTER_DATE: date,
  }
  const r = spawnSync("git", ["-C", dir, "commit", "-m", subject], {
    stdio: ["ignore", "ignore", "pipe"],
    env,
  })
  return r.status === 0
}

export function applyTrailerAndCommit(
  dir: string,
  trailer: CoderTrailer,
  commit: PlannedCommit,
  persona: { name: string; email: string },
): { committed: boolean; reason: string } {
  if (commit.kind === "review") {
    const newFiles = untrackedProjectFiles(dir)
    if (newFiles.length > 0) {
      gitResetHard(dir)
      return {
        committed: false,
        reason: `review created new project file(s): ${newFiles.join(", ")}`,
      }
    }
  }

  // Resolve the subject: explicit COMMIT trailer wins; otherwise build and
  // refactor rounds fall back to the planner's `message`, review rounds skip.
  let subject: string | null
  if (trailer.commitSubject === null) {
    subject = commit.kind === "review" ? null : commit.message
  } else if (trailer.commitSubject === "") {
    subject = null
  } else {
    subject = trailer.commitSubject
  }

  for (const path of trailer.deletes) gitRm(dir, path)
  gitAddAll(dir)

  if (subject === null) {
    gitResetHard(dir)
    return {
      committed: false,
      reason: "no commit (trailer COMMIT: - or absent on review)",
    }
  }
  const ok = gitCommit(dir, subject, persona, commit.date)
  if (!ok) {
    gitResetHard(dir)
    return {
      committed: false,
      reason: "git commit failed (likely empty changeset)",
    }
  }
  return { committed: true, reason: "" }
}
