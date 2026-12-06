import ts from "typescript"
import { isTypeOnlyExport, moduleExports } from "./re-exports.js"

/**
 * Every exported name of a public package entry before a move, mapped to
 * whether the entry exports it as a type alone.
 */
export type PublicExports = ReadonlyMap<string, boolean>

export interface PublicEntryBoundaryError {
  readonly targetFileName?: string
  readonly message: string
}

/**
 * Captures the public exports of a package entry before the first move, so
 * later moves preserve its public API without exposing private helpers that an
 * intermediate move temporarily exported.
 */
export function snapshotPublicExports(
  program: ts.Program,
  source: ts.SourceFile,
): PublicExports {
  const checker = program.getTypeChecker()
  const exports = new Map<string, boolean>()
  for (const [name, symbol] of moduleExports(checker, source)) {
    exports.set(name, isTypeOnlyExport(checker, symbol))
  }
  return exports
}

/**
 * Appends a named re-export at the end of a public package entry for each name
 * in `initial` that the last move took from `source` into `target`.
 */
export function publicExportChanges(
  program: ts.Program,
  initial: PublicExports,
  source: ts.SourceFile,
  target: ts.SourceFile,
  specifier: string,
): ts.FileTextChanges | undefined {
  const checker = program.getTypeChecker()
  const stillExported = moduleExports(checker, source)
  const targetExports = moduleExports(checker, target)
  const moved: { readonly name: string; readonly typeOnly: boolean }[] = []

  for (const [name, wasTypeOnly] of initial) {
    if (stillExported.has(name)) {
      continue
    }
    const targetSymbol = targetExports.get(name)
    if (targetSymbol === undefined) {
      continue
    }
    moved.push({
      name,
      typeOnly: wasTypeOnly || isTypeOnlyExport(checker, targetSymbol),
    })
  }

  if (moved.length === 0) {
    return undefined
  }

  const statement = moved.every((entry) => entry.typeOnly)
    ? `export type { ${moved.map((entry) => entry.name).join(", ")} } from "${specifier}"`
    : `export { ${moved.map((entry) => (entry.typeOnly ? `type ${entry.name}` : entry.name)).join(", ")} } from "${specifier}"`

  const prefix =
    source.text.length === 0 || source.text.endsWith("\n") ? "" : "\n"
  return {
    fileName: source.fileName,
    textChanges: [
      {
        span: { start: source.text.length, length: 0 },
        newText: `${prefix}${statement}\n`,
      },
    ],
  }
}

/**
 * Checks the final public-entry invariants after a move list: no private helper
 * may remain exported from the entry, and no re-exported target may reach the
 * entry through imports or re-exports.
 */
export function publicEntryBoundaryError(
  program: ts.Program,
  source: ts.SourceFile,
  initial: PublicExports,
  reExportedTargets: ReadonlySet<string>,
  display: (fileName: string) => string,
): PublicEntryBoundaryError | undefined {
  const checker = program.getTypeChecker()
  const finalExports = moduleExports(checker, source)
  const leaked = [...finalExports.keys()].filter((name) => !initial.has(name))
  if (leaked.length > 0) {
    return {
      message: `${display(source.fileName)} is a public package entry and the split would expose private export(s): ${leaked.join(", ")}`,
    }
  }

  const sourceSymbol = checker.getSymbolAtLocation(source)
  if (sourceSymbol === undefined) {
    return undefined
  }

  for (const targetFileName of reExportedTargets) {
    const startFile = program.getSourceFile(targetFileName)
    if (startFile === undefined) {
      continue
    }
    if (reachesSource(program, checker, startFile, sourceSymbol)) {
      return {
        targetFileName,
        message: `${display(source.fileName)} is a public package entry and re-exporting moved names from ${display(targetFileName)} creates a cycle back to ${display(source.fileName)}`,
      }
    }
  }

  return undefined
}

function reachesSource(
  program: ts.Program,
  checker: ts.TypeChecker,
  startFile: ts.SourceFile,
  sourceSymbol: ts.Symbol,
): boolean {
  const visited = new Set<string>([startFile.fileName])
  const queue: ts.SourceFile[] = [startFile]

  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined) {
      break
    }
    for (const specifier of moduleSpecifiers(current)) {
      const targetSymbol = checker.getSymbolAtLocation(specifier)
      if (targetSymbol === undefined) {
        continue
      }
      if (targetSymbol === sourceSymbol) {
        return true
      }
      const nextFile = targetSymbol.declarations?.find(ts.isSourceFile)
      if (
        nextFile === undefined ||
        nextFile.isDeclarationFile ||
        program.isSourceFileFromExternalLibrary(nextFile) ||
        visited.has(nextFile.fileName)
      ) {
        continue
      }
      visited.add(nextFile.fileName)
      queue.push(nextFile)
    }
  }

  return false
}

function moduleSpecifiers(file: ts.SourceFile): ts.StringLiteral[] {
  const specifiers: ts.StringLiteral[] = []
  for (const statement of file.statements) {
    if (
      (ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      specifiers.push(statement.moduleSpecifier)
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      ts.isStringLiteral(statement.moduleReference.expression)
    ) {
      specifiers.push(statement.moduleReference.expression)
    }
  }
  return specifiers
}
