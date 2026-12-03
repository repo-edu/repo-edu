import ts from "typescript"

/**
 * The engine adds `export` to a declaration when the other file of a move
 * uses it: to a moved statement the source still uses, and to a statement of
 * the source that moved code uses. A later move of the same request can take
 * the last such user along. The `export` then serves no file, and the engine
 * never takes one away. These functions find such an `export` so the request
 * can remove it.
 */

/**
 * The names a statement declares at the top level of its file, when it
 * carries no `export` of its own. An exported statement gives none, because
 * its `export` is the source's and stays.
 */
export function unexportedNames(statement: ts.Statement): string[] {
  return exportModifier(statement) === undefined
    ? declaredNames(statement).map((name) => name.text)
    : []
}

/** Every name the file's top-level statements declare. */
export function topLevelNames(file: ts.SourceFile): Set<string> {
  return new Set(
    file.statements.flatMap((statement) =>
      declaredNames(statement).map((name) => name.text),
    ),
  )
}

/**
 * The text changes that remove `export` from each statement of `file` that
 * declares one of `names`, unless `usedElsewhere` holds for a name it
 * declares. A statement with several names keeps its `export` while any of
 * them is used.
 */
export function unusedExportRemovals(
  file: ts.SourceFile,
  names: ReadonlySet<string>,
  usedElsewhere: (name: ts.Identifier) => boolean,
): ts.TextChange[] {
  const removals: ts.TextChange[] = []
  for (const statement of file.statements) {
    const modifier = exportModifier(statement)
    const declared = declaredNames(statement)
    if (
      modifier === undefined ||
      !declared.some((name) => names.has(name.text)) ||
      declared.some(usedElsewhere)
    ) {
      continue
    }
    const start = modifier.getStart(file)
    const spaceAfter = /^\s*/.exec(file.text.slice(modifier.end))?.[0] ?? ""
    removals.push({
      span: { start, length: modifier.end - start + spaceAfter.length },
      newText: "",
    })
  }
  return removals
}

function exportModifier(statement: ts.Statement): ts.Modifier | undefined {
  return ts.canHaveModifiers(statement)
    ? ts
        .getModifiers(statement)
        ?.find((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    : undefined
}

function declaredNames(statement: ts.Statement): ts.Identifier[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) =>
      bindingNames(declaration.name),
    )
  }
  if (
    (ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)) &&
    statement.name !== undefined &&
    ts.isIdentifier(statement.name)
  ) {
    return [statement.name]
  }
  return []
}

function bindingNames(name: ts.BindingName): ts.Identifier[] {
  return ts.isIdentifier(name)
    ? [name]
    : name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
      )
}
