import { createHash } from "node:crypto"
import { basename, join } from "node:path"
import { uncommittedStates } from "./lifecycle.js"
import { splitSource } from "./split-source.js"

/** One standing Repo Edu source file audited outside any plan or commit range. */
export type FileTarget = {
  readonly roundKind: "implementation"
  /** Source path relative to the Repo Edu root with `/` separators. */
  readonly source: string
}

/**
 * The label that identifies one source file in file-audit round files, round
 * data and Repo Edu fix commit subjects: `file-`, the percent-encoded filename
 * and the first five characters of the SHA-256 of its Repo Edu-relative path.
 */
export function fileAuditLabel(source: string): string {
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 5)
  return `file-${encodeURIComponent(basename(source))}-${hash}`
}

/** The evidence folder that holds per-source file-audit folders and records. */
export function fileAuditRoot(evidenceRoot: string): string {
  return join(evidenceRoot, "file-audits")
}

/** The folder in the evidence checkout that holds one source file's file-audit round files. */
export function fileAuditFolder(evidenceRoot: string, source: string): string {
  return join(fileAuditRoot(evidenceRoot), source)
}

/** The shared record file in the evidence checkout holding every read source's latest file-audit result. */
export function fileAuditRecordsPath(evidenceRoot: string): string {
  return join(fileAuditRoot(evidenceRoot), "records.json")
}

/**
 * Refuse to start a file round while the audited source file differs from
 * HEAD. Dirty untouched files elsewhere in the checkout do not block.
 */
export async function requireCommittedFile(
  repoEduRoot: string,
  source: string,
): Promise<void> {
  const states = await uncommittedStates(repoEduRoot, source)
  if (states.length === 0) return
  throw new Error(
    `${source} is not committed as it stands (${states.join(" and ")}), so a file audit cannot start.`,
  )
}

/** Resolve one Repo Edu source file into a file target after its committed-file gate. */
export async function resolveFileTarget(
  repoEduRoot: string,
  value: string,
): Promise<FileTarget> {
  const source = await splitSource(repoEduRoot, value)
  await requireCommittedFile(repoEduRoot, source)
  return { roundKind: "implementation", source }
}
