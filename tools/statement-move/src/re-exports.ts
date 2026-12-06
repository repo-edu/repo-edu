import ts from "typescript"

/**
 * The engine repoints the imports of a moved statement and leaves every
 * re-export as it was. A file that passes a moved name on with
 * `export { name } from` then names an export the source no longer has, and a
 * name behind `export * from` is lost to that file's importers. These
 * functions read the re-exports of a source before a move and give the
 * changes that repoint the moved names after it.
 */

/** What a source exports and which files re-export from it, before a move. */
export interface SourceReExports {
  /** Every name the source's module exports. */
  readonly exported: ReadonlySet<string>
  /**
   * For each file that re-exports from the source, the module specifiers its
   * re-exports name the source by. The engine leaves a re-export's specifier
   * as it is, so the text finds the same statements after the move.
   */
  readonly specifiers: ReadonlyMap<string, ReadonlySet<string>>
}

type ReExport = ts.ExportDeclaration & {
  readonly moduleSpecifier: ts.StringLiteral
}

/** One file's share of a move's repointing. */
interface Repoint {
  readonly file: ts.SourceFile
  /** The names the move took from the source's exports into the target's. */
  readonly moved: ReadonlySet<string>
  /** The module specifier that names the target from the file. */
  readonly specifier: string
  /** The names the file exports as the move left it. */
  readonly ownExports: ReadonlySet<string>
  /** Whether the target exports the name as a type alone. */
  readonly isType: (name: string) => boolean
}

export function sourceReExports(
  program: ts.Program,
  source: ts.SourceFile,
): SourceReExports {
  const checker = program.getTypeChecker()
  const sourceSymbol = checker.getSymbolAtLocation(source)
  const specifiers = new Map<string, Set<string>>()
  if (sourceSymbol !== undefined) {
    for (const file of program.getSourceFiles()) {
      if (
        file === source ||
        file.isDeclarationFile ||
        program.isSourceFileFromExternalLibrary(file)
      ) {
        continue
      }
      for (const statement of file.statements) {
        if (
          isReExport(statement) &&
          checker.getSymbolAtLocation(statement.moduleSpecifier) ===
            sourceSymbol
        ) {
          const known = specifiers.get(file.fileName) ?? new Set<string>()
          known.add(statement.moduleSpecifier.text)
          specifiers.set(file.fileName, known)
        }
      }
    }
  }
  return {
    exported: new Set(moduleExports(checker, source).keys()),
    specifiers,
  }
}

/**
 * The changes that repoint each re-export of a name the move took from the
 * source into the target. `before` is the source as it was before the move;
 * the program holds the files as the move left them. `specifierFrom` gives the
 * module specifier that names the target from a file.
 *
 * A named re-export loses the moved names and the file gets the same
 * re-export from the target. Behind `export * from` the file gets a named
 * re-export of each moved name it no longer exports, so a name the file
 * declares itself stays its own. That leaves the target as it is: it declares
 * the moved names, and the engine takes them out of its named re-exports.
 * `export * as name from` is left as it is.
 */
export function reExportChanges(
  program: ts.Program,
  before: SourceReExports,
  source: ts.SourceFile,
  target: ts.SourceFile,
  specifierFrom: (fileName: string) => string,
): ts.FileTextChanges[] {
  const checker = program.getTypeChecker()
  const stillExported = moduleExports(checker, source)
  const targetExports = moduleExports(checker, target)
  const moved = new Set(
    [...before.exported].filter(
      (name) => !stillExported.has(name) && targetExports.has(name),
    ),
  )
  if (moved.size === 0) {
    return []
  }
  const isType = (name: string): boolean => {
    const symbol = targetExports.get(name)
    return symbol !== undefined && isTypeOnlyExport(checker, symbol)
  }

  const changes: ts.FileTextChanges[] = []
  for (const [fileName, specifiers] of before.specifiers) {
    const file = program.getSourceFile(fileName)
    if (file === undefined) {
      continue
    }
    const repoint: Repoint = {
      file,
      moved,
      specifier: specifierFrom(file.fileName),
      ownExports: new Set(moduleExports(checker, file).keys()),
      isType,
    }
    const textChanges = file.statements.flatMap((statement) =>
      isReExport(statement) && specifiers.has(statement.moduleSpecifier.text)
        ? statementChanges(statement, repoint)
        : [],
    )
    if (textChanges.length > 0) {
      changes.push({ fileName: file.fileName, textChanges })
    }
  }
  return changes
}

function statementChanges(
  statement: ReExport,
  repoint: Repoint,
): ts.TextChange[] {
  const clause = statement.exportClause
  if (clause === undefined) {
    return starChanges(statement, repoint)
  }
  return ts.isNamedExports(clause)
    ? namedChanges(statement, clause, repoint)
    : []
}

/**
 * `export * from` passes on no default export, and a name the file still
 * exports is its own declaration or another re-export.
 */
function starChanges(
  statement: ReExport,
  { moved, specifier, ownExports, isType }: Repoint,
): ts.TextChange[] {
  const names = [...moved].filter(
    (name) => name !== "default" && !ownExports.has(name),
  )
  if (names.length === 0) {
    return []
  }
  const listed = names.map((name) =>
    !statement.isTypeOnly && isType(name) ? `type ${name}` : name,
  )
  return [
    insertionAfter(
      statement,
      reExport(statement, listed.join(", "), specifier),
    ),
  ]
}

function namedChanges(
  statement: ReExport,
  clause: ts.NamedExports,
  { file, moved, specifier }: Repoint,
): ts.TextChange[] {
  const going = clause.elements.filter((element) =>
    moved.has((element.propertyName ?? element.name).text),
  )
  if (going.length === 0) {
    return []
  }
  const listed = (elements: readonly ts.ExportSpecifier[]): string =>
    elements.map((element) => element.getText(file)).join(", ")
  const repointed = reExport(statement, listed(going), specifier)
  const staying = clause.elements.filter((element) => !going.includes(element))
  if (staying.length === 0) {
    const start = statement.getStart(file)
    return [
      { span: { start, length: statement.end - start }, newText: repointed },
    ]
  }
  const start = clause.getStart(file)
  return [
    {
      span: { start, length: clause.end - start },
      newText: `{ ${listed(staying)} }`,
    },
    insertionAfter(statement, repointed),
  ]
}

/** A re-export of `names` from `specifier`, type-only when `statement` is. */
function reExport(
  statement: ReExport,
  names: string,
  specifier: string,
): string {
  const kind = statement.isTypeOnly ? "type " : ""
  return `export ${kind}{ ${names} } from "${specifier}"`
}

function insertionAfter(statement: ts.Statement, text: string): ts.TextChange {
  return { span: { start: statement.end, length: 0 }, newText: `\n${text}` }
}

function isReExport(statement: ts.Statement): statement is ReExport {
  return (
    ts.isExportDeclaration(statement) &&
    statement.moduleSpecifier !== undefined &&
    ts.isStringLiteral(statement.moduleSpecifier)
  )
}

/** Whether a module export resolves only as a type or was exported type-only. */
export function isTypeOnlyExport(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
): boolean {
  const seen = new Set<ts.Symbol>()
  let current: ts.Symbol | undefined = symbol
  while (
    current !== undefined &&
    (current.flags & ts.SymbolFlags.Alias) !== 0 &&
    !seen.has(current)
  ) {
    seen.add(current)
    const declarations = current.declarations
    if (
      declarations !== undefined &&
      declarations.length > 0 &&
      declarations.every(
        (declaration) =>
          ts.isTypeOnlyImportOrExportDeclaration(declaration) ||
          ts.isPartOfTypeOnlyImportOrExportDeclaration(declaration),
      )
    ) {
      return true
    }
    current = checker.getImmediateAliasedSymbol(current)
  }
  const declared =
    symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol
  return (declared.flags & ts.SymbolFlags.Value) === 0
}

/** The exports of a file's module by name; none when the file is no module. */
export function moduleExports(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
): Map<string, ts.Symbol> {
  const symbol = checker.getSymbolAtLocation(file)
  return new Map(
    symbol === undefined
      ? []
      : checker.getExportsOfModule(symbol).map((entry) => [entry.name, entry]),
  )
}
