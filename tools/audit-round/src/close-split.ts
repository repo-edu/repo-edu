import { createHash } from "node:crypto"
import { execa } from "execa"
import type { ExecutionContext } from "./context.js"
import { withSplitLock } from "./split-lock.js"
import {
  readSplitRecords,
  type SplitRecord,
  writeSplitRecords,
} from "./split-records.js"
import { sourceSnapshot } from "./split-source.js"

type Roots = Pick<ExecutionContext, "repoEduRoot" | "evidenceRoot">

export type PlanBlockedSplit = {
  readonly source: string
  readonly message: string
  readonly key: string
}

async function planBlock(
  repoEduRoot: string,
  source: string,
  record?: SplitRecord,
) {
  if (record?.result !== "blocked" || record.cure !== "plan") return null
  try {
    const snapshot = await sourceSnapshot(repoEduRoot, source)
    // Bind the judgement to this file and blocker. Unrelated edits to the
    // checkout or to another file's split record can proceed during a close.
    const key = createHash("sha256")
      .update(
        JSON.stringify([source, record.lines, record.message, snapshot.hash]),
      )
      .digest("hex")
    return { source, message: record.message, key, snapshot }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

/** The close session judges which of these blockers its own plan resolved. */
export async function planBlockedSplits(
  context: Roots,
): Promise<PlanBlockedSplit[]> {
  const records = await readSplitRecords(context.evidenceRoot)
  const blocked: PlanBlockedSplit[] = []
  for (const [source, record] of Object.entries(records)) {
    const block = await planBlock(context.repoEduRoot, source, record)
    if (block) blocked.push({ source, message: block.message, key: block.key })
  }
  return blocked
}

/** Apply one close judgement while the reviewed source and blocker still match. */
export async function recordResolvedSplit(
  context: Roots,
  source: string,
  key: string,
  message: string,
): Promise<string> {
  return withSplitLock(context.repoEduRoot, async () => {
    const records = await readSplitRecords(context.evidenceRoot)
    const block = await planBlock(context.repoEduRoot, source, records[source])
    if (!block || block.key !== key)
      return `Skipped ${source}: its source or split record has changed.`
    const committed = await execa(
      "git",
      ["rev-parse", "--verify", `HEAD:${source}`],
      {
        cwd: context.repoEduRoot,
        reject: false,
      },
    )
    if (committed.exitCode !== 0 || committed.stdout !== block.snapshot.hash)
      return `Skipped ${source}: its reviewed contents have not landed.`
    await writeSplitRecords(context.evidenceRoot, {
      [source]: { result: "fine", lines: block.snapshot.size, message },
    })
    return `Recorded fine for ${source} at ${block.snapshot.size} lines.`
  })
}
