import type { GitCommandPort } from "@repo-edu/host-runtime-contract"
import type {
  PatchFile,
  PatchFileStatus,
} from "@repo-edu/integrations-git-contract"
import { commandRefusal, commandValidationError } from "../command-outcomes.js"
import { runGit } from "./git-helpers.js"

type TemplateChange = {
  readonly file: Omit<PatchFile, "contentBase64">
  readonly modes: readonly [before: string, after: string]
  readonly blob: string
}

// `git diff-tree -r -z` ends every field with NUL and leaves paths unquoted. A
// header reads `:<old mode> <new mode> <old blob> <new blob> <status>`. A
// rename status carries a score and is followed by both paths. Without `-C`
// and outside a merge, Git lists no other status.
const changeHeader = /^:(\d{6}) (\d{6}) [0-9a-f]+ ([0-9a-f]+) ([ADMRT])\d*$/
const changeStatus: Record<string, PatchFileStatus> = {
  A: "added",
  D: "removed",
  M: "modified",
  R: "renamed",
  T: "modified",
}

function parseTemplateChanges(output: string): TemplateChange[] | null {
  const fields = output.split("\0")
  const changes: TemplateChange[] = []
  let index = 0
  while (index < fields.length && fields[index] !== "") {
    const header = changeHeader.exec(fields[index])
    if (header === null) return null
    const [, before, after, blob, letter] = header
    const status = changeStatus[letter]
    const renamed = status === "renamed"
    const path = fields[index + (renamed ? 2 : 1)]
    if (path === undefined || path === "") return null
    changes.push({
      file: { status, path, previousPath: renamed ? fields[index + 1] : null },
      modes: [before, after],
      blob,
    })
    index += renamed ? 3 : 2
  }
  return changes
}

/** The kind of a side Git does not record as a plain file. An absent side
 * reads `000000`, and every plain file mode starts with `100`. */
function nonPlainKind(mode: string): string | null {
  if (mode === "000000" || mode.startsWith("100")) return null
  if (mode === "120000") return "symbolic link"
  if (mode === "160000") return "submodule"
  return `entry of mode ${mode}`
}

/** The update reads the template before it writes any repository, so a Git
 * failure here refuses the command instead of dropping changed files. Every
 * file mode is read before any content, and a changed symbolic link or
 * submodule refuses the whole update, because a template update carries plain
 * files only. File content is read as base64 so binary files reach the branch
 * intact. */
export async function computeLocalTemplateDiff(
  gitCommand: GitCommandPort,
  templatePath: string,
  fromSha: string,
  toSha: string,
  signal?: AbortSignal,
): Promise<PatchFile[]> {
  const range = `${fromSha.slice(0, 7)} to ${toSha.slice(0, 7)}`
  const listed = await runGit(gitCommand, "read", {
    args: ["diff-tree", "-r", "-z", "-M", fromSha, toSha],
    folder: templatePath,
    signal,
  })
  if (!listed.ok) {
    throw commandRefusal({
      type: "effect",
      message: `Template changes from ${range} could not be listed in '${templatePath}': ${listed.detail}`,
    })
  }
  const changes = parseTemplateChanges(listed.stdout)
  if (changes === null) {
    throw commandRefusal({
      type: "effect",
      message: `Git listed the template changes from ${range} in a form the update cannot read.`,
    })
  }

  const nonPlain = changes.flatMap((change) => {
    const kind = nonPlainKind(change.modes[1]) ?? nonPlainKind(change.modes[0])
    return kind === null
      ? []
      : [
          {
            path: "template",
            message: `Changed template entry '${change.file.path}' is a ${kind}.`,
          },
        ]
  })
  if (nonPlain.length > 0) {
    throw commandValidationError(
      `Template changes from ${range} include entries that are not plain files, and a template update carries plain files only.`,
      nonPlain,
    )
  }

  const files: PatchFile[] = []
  for (const { file, blob } of changes) {
    if (file.status === "removed") {
      files.push({ ...file, contentBase64: null })
      continue
    }
    const content = await runGit(gitCommand, "read", {
      args: ["cat-file", "blob", blob],
      folder: templatePath,
      stdoutEncoding: "base64",
      signal,
    })
    if (!content.ok) {
      throw commandRefusal({
        type: "effect",
        message: `Template file '${file.path}' could not be read in '${templatePath}': ${content.detail}`,
      })
    }
    files.push({ ...file, contentBase64: content.stdout })
  }

  return files
}
