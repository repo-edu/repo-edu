import path from "node:path"
import ts from "typescript"

// The ending a `.js`-style import names each TypeScript source ending by.
const SCRIPT_ENDINGS = new Map([
  [".ts", ".js"],
  [".tsx", ".js"],
  [".mts", ".mjs"],
  [".cts", ".cjs"],
])

export type ImportEnding = "js" | "minimal"

/**
 * The relative module specifier that names one file from another, with the
 * ending the request's imports take. Both names use forward slashes, as the
 * language service spells them.
 */
export function relativeSpecifier(
  fromFileName: string,
  toFileName: string,
  ending: ImportEnding,
): string {
  const relative = path.posix.relative(
    path.posix.dirname(fromFileName),
    toFileName,
  )
  const extension = path.posix.extname(relative)
  const bare = relative.slice(0, relative.length - extension.length)
  const prefixed = bare.startsWith("../") ? bare : `./${bare}`
  return ending === "js"
    ? `${prefixed}${SCRIPT_ENDINGS.get(extension) ?? ".js"}`
    : prefixed
}

/**
 * The first relative import that ends in `.js` or has no extension decides
 * the ending. Every other ending, such as `.json`, `.css` or a dotted name,
 * says nothing about how the file writes code imports and is skipped. A file
 * without a deciding import takes `.js`, the style of most of the workspace.
 * Without this preference a new target file gets no extension whatever its
 * package writes.
 */
export function sourceImportEnding(sourceFile: ts.SourceFile): ImportEnding {
  for (const statement of sourceFile.statements) {
    if (
      (ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const specifier = statement.moduleSpecifier.text
      if (!(specifier.startsWith("./") || specifier.startsWith("../"))) {
        continue
      }
      const lastPart = specifier.slice(specifier.lastIndexOf("/") + 1)
      if (lastPart.endsWith(".js")) {
        return "js"
      }
      if (!lastPart.includes(".")) {
        return "minimal"
      }
    }
  }
  return "js"
}
