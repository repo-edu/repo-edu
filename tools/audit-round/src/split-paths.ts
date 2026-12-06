import { createHash } from "node:crypto"
import { basename, join } from "node:path"
import { tagPatternSource } from "./subject.js"

/** Each source numbers its designs across all designers and calls. */
export function splitFileNumber(number: number): string {
  return String(number).padStart(2, "0")
}

/**
 * The log one split call keeps inside its source's split folder. The number
 * orders the source's calls across all forms and the form is the call's
 * subcommand word. It carries no tag, because a run has several writers, an
 * apply or a try has none and each call's opening records its models.
 */
export function callLogFilename(number: number, form: string): string {
  return `call-${splitFileNumber(number)}-${form}.log`
}

export function designFilename(number: number, tag: string): string {
  return `design-${splitFileNumber(number)}.${tag}.md`
}

/** The numbered files of one source's split folder. */
export type SplitFileKind = "design" | "pick" | "call"

/** The number a design, pick report or call log carries, or null for any other name. */
export function readSplitNumber(
  name: string,
  kind: SplitFileKind,
): number | null {
  const rest =
    kind === "call" ? "-[a-z]+\\.log" : `\\.(?:${tagPatternSource})\\.md`
  const match = new RegExp(`^${kind}-(\\d{2,})${rest}$`).exec(name)
  return match === null ? null : Number(match[1])
}

export function designsFilename(): string {
  return "designs.json"
}

export function pickFilename(number: number, tag: string): string {
  return `pick-${splitFileNumber(number)}.${tag}.md`
}

/**
 * The label that identifies a source file in split commit subjects: `split-`,
 * the source file's percent-encoded name and the first five characters of the
 * SHA-256 of its path. It leaves the folders out, so a commit subject reaches
 * its role and tags early in a one-line log. The hash tells same-named files
 * apart: two paths share a label only when the name and the five characters
 * both agree. The encoding keeps the label one token with no path separator.
 */
export function splitLabel(source: string): string {
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 5)
  return `split-${encodeURIComponent(basename(source))}-${hash}`
}

/** The evidence folder that holds per-source split folders and the shared record file. */
function splitRoot(evidenceRoot: string): string {
  return join(evidenceRoot, "splits")
}

/** The folder in the evidence checkout that holds one source file's split files. */
export function splitFolder(evidenceRoot: string, source: string): string {
  return join(splitRoot(evidenceRoot), source)
}

/** The shared record file in the evidence checkout holding every judged source's latest split result. */
export function splitRecordsPath(evidenceRoot: string): string {
  return join(splitRoot(evidenceRoot), "records.json")
}
