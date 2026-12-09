import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { InvalidArgumentError } from "commander"
import ts from "typescript"
import {
  type CompiledAreaModel,
  compileAreaModel,
  loadAreaModel,
  matcherMatchesFile,
} from "../../architecture-check/src/area-model.js"
import {
  type ReconciliationResult,
  reconcileAreaModel,
} from "../../architecture-check/src/area-model-reconciliation.js"
import { runDependencyCruiserAnalysis } from "../../architecture-check/src/dependency-cruiser-runner.js"
import type { DependencyGraph } from "../../architecture-check/src/dependency-graph.js"
import {
  readSourceInventory,
  type SourceInventory,
} from "../../architecture-check/src/inventory.js"
import { isProductionSource } from "../../architecture-check/src/runtime-source-closure.js"
import type { ExecutionContext } from "./context.js"
import { formatFileAuditAuditorSection } from "./file-audit-auditors.js"
import {
  type FileAuditRecords,
  hasStoppedFileAudit,
  readFileAuditRecords,
  type StoredFileAuditSeed,
} from "./file-audit-records.js"
import type { FileAuditRoundData } from "./round-data.js"
import { readFileAuditRoundData } from "./round-data-files.js"
import {
  keptChainOf,
  readAllSeedTryRecords,
  type SeedTryRecord,
} from "./seed-try-records.js"
import { formatSeedTryPrintSections } from "./seed-try-report.js"
import { countLines } from "./split-source.js"

type DueListContext = Pick<ExecutionContext, "repoEduRoot" | "evidenceRoot">

export type ReExportOnlyInfo = {
  readonly reExportOnly: boolean
  /**
   * Module specifiers imported only for package metadata constants
   * (`workspaceDependencies`) and never re-exported, excluded from graph
   * pass-through.
   */
  readonly metadataOnlyModules: ReadonlySet<string>
}

export type RankedFileAuditFile = {
  readonly path: string
  readonly primaryArea: string
  readonly lines: number
  readonly coordinator: boolean
  /** One-based rank inside its ranking area among all eligible files, read or not. */
  readonly place: number
}

export type DueFileAuditFile = RankedFileAuditFile & {
  /** True when the source has a stopped file audit that should continue first. */
  readonly continuing: boolean
}

export type FileAuditDueDependencies = {
  readonly readInventory?: (repoEduRoot: string) => SourceInventory
  readonly readAreaModel?: (repoEduRoot: string) => CompiledAreaModel
  readonly readGraph?: (
    repoEduRoot: string,
    inventory: SourceInventory,
  ) => Promise<DependencyGraph>
  readonly readSource?: (repoEduRoot: string, source: string) => Promise<string>
  readonly countLines?: (repoEduRoot: string, source: string) => Promise<number>
  readonly readRecords?: (evidenceRoot: string) => Promise<FileAuditRecords>
  readonly readRounds?: (
    evidenceRoot: string,
    source: string,
  ) => Promise<readonly FileAuditRoundData[]>
  readonly readTries?: (
    evidenceRoot: string,
  ) => Promise<ReadonlyMap<string, SeedTryRecord>>
}

const packageMetadataNames = new Set(["packageId", "workspaceDependencies"])

function unwrapConstExpression(expression: ts.Expression): ts.Expression {
  let current = expression
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function isExportedConst(statement: ts.VariableStatement): boolean {
  const exported =
    statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    ) ?? false
  const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
  return exported && isConst
}

function collectMetadataIdentifiers(
  statement: ts.VariableStatement,
  referenced: Set<string>,
): boolean {
  if (!isExportedConst(statement)) return false
  for (const declaration of statement.declarationList.declarations) {
    if (
      !ts.isIdentifier(declaration.name) ||
      !packageMetadataNames.has(declaration.name.text) ||
      declaration.initializer === undefined
    ) {
      return false
    }
    const value = unwrapConstExpression(declaration.initializer)
    if (declaration.name.text === "packageId") {
      if (!ts.isStringLiteralLike(value)) return false
      continue
    }
    if (!ts.isArrayLiteralExpression(value)) return false
    for (const element of value.elements) {
      if (ts.isStringLiteralLike(element)) continue
      if (ts.isIdentifier(element)) {
        referenced.add(element.text)
        continue
      }
      return false
    }
  }
  return true
}

function collectImportBindings(
  clause: ts.ImportClause,
  specifier: string,
  importedFrom: Map<string, string>,
): void {
  if (clause.name !== undefined) importedFrom.set(clause.name.text, specifier)
  const bindings = clause.namedBindings
  if (bindings === undefined) return
  if (ts.isNamespaceImport(bindings)) {
    importedFrom.set(bindings.name.text, specifier)
    return
  }
  for (const element of bindings.elements) {
    importedFrom.set(element.name.text, specifier)
  }
}

/**
 * Inspect whether a TypeScript or TSX file only passes on other modules'
 * exports (allowing Repo Edu's static `packageId` and `workspaceDependencies`
 * barrel metadata).
 */
export function inspectReExportOnlySource(
  content: string,
  fileName: string,
): ReExportOnlyInfo {
  const empty: ReExportOnlyInfo = {
    reExportOnly: false,
    metadataOnlyModules: new Set(),
  }
  const sourceFile = ts.createSourceFile(
    fileName,
    content,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  if (sourceFile.statements.length === 0) return empty

  let hasReExport = false
  const reExportedModules = new Set<string>()
  const importedFrom = new Map<string, string>()
  const reExportedLocals = new Set<string>()
  const metadataRefs = new Set<string>()

  for (const statement of sourceFile.statements) {
    if (ts.isEmptyStatement(statement)) continue
    if (ts.isExportDeclaration(statement)) {
      if (
        statement.moduleSpecifier !== undefined &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        hasReExport = true
        reExportedModules.add(statement.moduleSpecifier.text)
        continue
      }
      if (
        statement.exportClause !== undefined &&
        ts.isNamedExports(statement.exportClause) &&
        statement.exportClause.elements.length > 0
      ) {
        for (const element of statement.exportClause.elements) {
          reExportedLocals.add(element.propertyName?.text ?? element.name.text)
        }
        continue
      }
      return empty
    }
    if (ts.isImportDeclaration(statement)) {
      if (
        statement.importClause === undefined ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        return empty
      }
      collectImportBindings(
        statement.importClause,
        statement.moduleSpecifier.text,
        importedFrom,
      )
      continue
    }
    if (ts.isVariableStatement(statement)) {
      if (!collectMetadataIdentifiers(statement, metadataRefs)) return empty
      continue
    }
    return empty
  }

  for (const name of reExportedLocals) {
    const specifier = importedFrom.get(name)
    if (specifier === undefined) return empty
    hasReExport = true
    reExportedModules.add(specifier)
  }

  const metadataOnlyModules = new Set<string>()
  for (const [name, specifier] of importedFrom) {
    if (reExportedLocals.has(name)) continue
    if (!metadataRefs.has(name)) return empty
    if (!reExportedModules.has(specifier)) metadataOnlyModules.add(specifier)
  }

  return hasReExport ? { reExportOnly: true, metadataOnlyModules } : empty
}

/** Whether a source file holds no code beyond re-exports and package metadata. */
export function isReExportOnlySource(
  content: string,
  fileName: string,
): boolean {
  return inspectReExportOnlySource(content, fileName).reExportOnly
}

/** Refuse an `--area` value not present in the area model, naming all valid IDs. */
export function validateFileAuditArea(
  model: CompiledAreaModel,
  area: string,
): void {
  if (model.byId.has(area)) return
  const primaryIds = model.partitions.map((entry) => entry.id).sort()
  const coverIds = model.covers.map((entry) => entry.id).sort()
  const parts = [`Primary areas: ${primaryIds.join(", ")}.`]
  if (coverIds.length > 0) parts.push(`Cover areas: ${coverIds.join(", ")}.`)
  throw new InvalidArgumentError(`Unknown area "${area}". ${parts.join(" ")}`)
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * Rank one area's eligible files: coordinators first (files importing more
 * files of the area than import them, passing re-export-only files through),
 * then the rest, each group biggest first and tie-broken by path.
 */
export function rankAreaFiles(input: {
  readonly areaFiles: readonly {
    readonly path: string
    readonly primaryArea: string
    readonly lines: number
  }[]
  readonly graph: DependencyGraph
  readonly reExportOnly: ReadonlyMap<string, ReadonlySet<string>>
}): RankedFileAuditFile[] {
  const areaSet = new Set(input.areaFiles.map((file) => file.path))
  const outgoing = new Map<string, Set<string>>()
  const incoming = new Map<string, Set<string>>()
  for (const file of input.areaFiles) {
    outgoing.set(file.path, new Set())
    incoming.set(file.path, new Set())
  }

  for (const file of input.areaFiles) {
    const visited = new Set<string>([file.path])
    const pending: string[] = []
    for (const edge of input.graph.get(file.path) ?? []) {
      if (edge.resolved !== undefined) pending.push(edge.resolved)
    }
    while (pending.length > 0) {
      const target = pending.pop() as string
      if (visited.has(target)) continue
      visited.add(target)
      const metadataOnly = input.reExportOnly.get(target)
      if (metadataOnly !== undefined) {
        for (const edge of input.graph.get(target) ?? []) {
          if (
            edge.resolved !== undefined &&
            !metadataOnly.has(edge.module) &&
            !visited.has(edge.resolved)
          ) {
            pending.push(edge.resolved)
          }
        }
        continue
      }
      if (areaSet.has(target)) {
        outgoing.get(file.path)?.add(target)
        incoming.get(target)?.add(file.path)
      }
    }
  }

  const sorted = input.areaFiles
    .map((file) => ({
      ...file,
      coordinator:
        (outgoing.get(file.path)?.size ?? 0) >
        (incoming.get(file.path)?.size ?? 0),
    }))
    .sort(
      (left, right) =>
        Number(right.coordinator) - Number(left.coordinator) ||
        right.lines - left.lines ||
        comparePaths(left.path, right.path),
    )

  return sorted.map((file, index) => ({ ...file, place: index + 1 }))
}

/**
 * Build the complete ranked list of eligible non-test, non-re-export-only
 * files for width order (all primary areas) or depth order (`--area` naming a
 * primary area or a cover area). Places are fixed over all eligible files in
 * the area, read or not.
 */
export async function rankFileAuditFiles(
  repoEduRoot: string,
  options: { readonly area?: string } = {},
  dependencies: FileAuditDueDependencies = {},
): Promise<readonly RankedFileAuditFile[]> {
  const model =
    dependencies.readAreaModel?.(repoEduRoot) ??
    compileAreaModel(loadAreaModel(repoEduRoot))
  if (options.area !== undefined) validateFileAuditArea(model, options.area)

  const inventory =
    dependencies.readInventory?.(repoEduRoot) ??
    readSourceInventory(repoEduRoot)
  const reconciliation = reconcileAreaModel(model, inventory)
  const readSource =
    dependencies.readSource ??
    ((root: string, file: string) => readFile(join(root, file), "utf8"))

  const productionFiles = inventory.files.filter(isProductionSource)
  const reExportOnly = new Map<string, ReadonlySet<string>>()
  const eligible: {
    readonly path: string
    readonly primaryArea: string
    readonly lines: number
  }[] = []

  await Promise.all(
    productionFiles.map(async (path) => {
      const content = await readSource(repoEduRoot, path)
      const inspected = inspectReExportOnlySource(content, path)
      if (inspected.reExportOnly) {
        reExportOnly.set(path, inspected.metadataOnlyModules)
        return
      }
      const primaryArea = reconciliation.primaryByFile.get(path)
      if (primaryArea === undefined) return
      const lines =
        dependencies.countLines !== undefined
          ? await dependencies.countLines(repoEduRoot, path)
          : countLines(content)
      eligible.push({ path, primaryArea, lines })
    }),
  )

  const graph =
    dependencies.readGraph !== undefined
      ? await dependencies.readGraph(repoEduRoot, inventory)
      : (
          await runDependencyCruiserAnalysis(repoEduRoot, inventory, {
            forbidden: [],
          })
        ).graph

  if (options.area !== undefined) {
    const selected = model.byId.get(options.area)
    if (selected === undefined) {
      validateFileAuditArea(model, options.area)
      return []
    }
    const areaFiles =
      selected.kind === "partition"
        ? eligible.filter((file) => file.primaryArea === selected.id)
        : eligible.filter((file) =>
            (reconciliation.coversByFile.get(file.path) ?? []).includes(
              selected.id,
            ),
          )
    return rankAreaFiles({ areaFiles, graph, reExportOnly })
  }

  const byPrimary = new Map<string, (typeof eligible)[number][]>()
  for (const file of eligible) {
    const list = byPrimary.get(file.primaryArea) ?? []
    list.push(file)
    byPrimary.set(file.primaryArea, list)
  }

  const ranked: RankedFileAuditFile[] = []
  for (const areaFiles of byPrimary.values()) {
    ranked.push(...rankAreaFiles({ areaFiles, graph, reExportOnly }))
  }

  return ranked.sort(
    (left, right) =>
      left.place - right.place ||
      right.lines - left.lines ||
      comparePaths(left.path, right.path),
  )
}

/**
 * Filter a ranked file-audit list down to unrecorded files and place any file
 * whose file audit stopped early first so `next` continues it before opening a
 * new file.
 */
export async function selectDueFileAuditFiles(
  evidenceRoot: string,
  ranked: readonly RankedFileAuditFile[],
  options: {
    readonly depth: boolean
    readonly exclude?: ReadonlySet<string>
  },
  dependencies: Pick<
    FileAuditDueDependencies,
    "readRecords" | "readRounds"
  > = {},
): Promise<DueFileAuditFile[]> {
  const readRecords = dependencies.readRecords ?? readFileAuditRecords
  const readRounds = dependencies.readRounds ?? readFileAuditRoundData
  const records = await readRecords(evidenceRoot)
  const unrecorded = ranked.filter(
    (file) =>
      records[file.path] === undefined && !options.exclude?.has(file.path),
  )
  const annotated = await Promise.all(
    unrecorded.map(async (file): Promise<DueFileAuditFile> => {
      const rounds = await readRounds(evidenceRoot, file.path)
      return {
        ...file,
        continuing: hasStoppedFileAudit(rounds),
      }
    }),
  )
  return annotated.sort(
    (left, right) =>
      Number(right.continuing) - Number(left.continuing) ||
      left.place - right.place ||
      (options.depth
        ? 0
        : right.lines - left.lines || comparePaths(left.path, right.path)),
  )
}

/**
 * List the due files for `file-audit run next` and `file-audit print next`,
 * in width order by default or depth order when `area` names a primary or
 * cover area. Files with a stopped file audit come first.
 */
export async function listDueFileAuditFiles(
  context: DueListContext,
  options: {
    readonly area?: string
    readonly exclude?: ReadonlySet<string>
  } = {},
  dependencies: FileAuditDueDependencies = {},
): Promise<DueFileAuditFile[]> {
  const ranked = await rankFileAuditFiles(
    context.repoEduRoot,
    { area: options.area },
    dependencies,
  )
  return selectDueFileAuditFiles(
    context.evidenceRoot,
    ranked,
    { depth: options.area !== undefined, exclude: options.exclude },
    dependencies,
  )
}

export function fileAuditEmptyText(area?: string): string {
  return area === undefined
    ? "No source files are due for a file audit."
    : `No source files in ${area} are due for a file audit.`
}

export function fileAuditExhaustedText(area?: string): string {
  return area === undefined
    ? "No more source files are due."
    : `No more source files in ${area} are due.`
}

/** Format `file-audit print next [n] [--area <area>]`, or report none due. */
export function formatDueFileAuditFiles(
  files: readonly DueFileAuditFile[],
  area?: string,
): string {
  if (files.length === 0) return fileAuditEmptyText(area)
  const pathWidth = Math.max(...files.map((file) => file.path.length))
  const areaWidth = Math.max(...files.map((file) => file.primaryArea.length))
  const roleLabel = (file: DueFileAuditFile) =>
    file.coordinator ? "coordinator" : "other"
  const roleWidth = Math.max(...files.map((file) => roleLabel(file).length))
  const lineWidth = Math.max(...files.map((file) => String(file.lines).length))
  return files
    .map((file) => {
      const lines = `${String(file.lines).padStart(lineWidth)} ${file.lines === 1 ? "line" : "lines"}`
      const suffix = file.continuing ? "  continuing" : ""
      return `${file.path.padEnd(pathWidth)}  ${file.primaryArea.padEnd(areaWidth)}  ${roleLabel(file).padEnd(roleWidth)}  ${lines}${suffix}`
    })
    .join("\n")
}

const tierOrder = { A: 0, B: 1, C: 2, D: 3 } as const
const rarityOrder = {
  ordinary: 0,
  rare: 1,
  "very-rare": 2,
  "extremely-rare": 3,
} as const

function primaryAreaForFile(
  file: string,
  model: CompiledAreaModel,
  reconciliation: ReconciliationResult,
): string | undefined {
  const reconciled = reconciliation.primaryByFile.get(file)
  if (reconciled !== undefined) return reconciled
  for (const partition of model.partitions) {
    const matcher = model.partitionMatchers.get(partition.id)
    if (matcher !== undefined && matcherMatchesFile(matcher, file)) {
      return partition.id
    }
  }
  return undefined
}

type AreaCounts = {
  read: number
  sound: number
  fixed: number
  seeds: number
}

function seedStateText(tryRecord: SeedTryRecord | undefined): {
  readonly label: string
  readonly fixed: boolean
} {
  if (tryRecord === undefined) return { label: "not tried", fixed: false }
  const kept = keptChainOf(tryRecord)
  if (kept !== null && kept.keptCommits !== null) {
    const coder = `${kept.coder.assistant} ${kept.release} ${kept.coder.effort}`
    const count = kept.keptCommits.length
    return {
      label: `fixed by a kept build (chain ${kept.index}: ${coder}, ${count} ${count === 1 ? "commit" : "commits"})`,
      fixed: true,
    }
  }
  return {
    label:
      tryRecord.status === "finished"
        ? "tried with no chain kept"
        : `tried with no chain kept (${tryRecord.status})`,
    fixed: false,
  }
}

/**
 * Format `file-audit print`: every stored seed once (with tier, rarity, harm,
 * state, name, scope and files), per-primary-area counts (no cover areas; each
 * seed counts once per distinct primary area it names), the closing total with
 * open and fixed seed counts, the per-auditor table with any two-auditor
 * missed-faults estimate, each stored try's report and the per-coder table.
 */
export function formatFileAuditSummary(
  records: FileAuditRecords,
  model: CompiledAreaModel,
  reconciliation: ReconciliationResult,
  tries: ReadonlyMap<string, SeedTryRecord> = new Map(),
): string {
  const entries = Object.entries(records).sort(([left], [right]) =>
    comparePaths(left, right),
  )
  if (entries.length === 0 && tries.size === 0)
    return "No file audits have been recorded yet."

  const seeds: {
    readonly source: string
    readonly seed: StoredFileAuditSeed
  }[] = []
  const areaCounts = new Map<string, AreaCounts>()
  const countsFor = (area: string): AreaCounts => {
    let counts = areaCounts.get(area)
    if (counts === undefined) {
      counts = { read: 0, sound: 0, fixed: 0, seeds: 0 }
      areaCounts.set(area, counts)
    }
    return counts
  }

  let soundTotal = 0
  let fixedTotal = 0

  for (const [source, record] of entries) {
    const sourceArea =
      primaryAreaForFile(source, model, reconciliation) ?? "(unassigned)"
    const counts = countsFor(sourceArea)
    counts.read += 1
    if (record.result === "sound") {
      counts.sound += 1
      soundTotal += 1
    }
    counts.fixed += record.fixedFindings
    fixedTotal += record.fixedFindings

    for (const seed of record.seeds) {
      seeds.push({ source, seed })
      const seedAreas = new Set<string>()
      for (const file of seed.files) {
        const area =
          primaryAreaForFile(file, model, reconciliation) ?? "(unassigned)"
        seedAreas.add(area)
      }
      for (const area of seedAreas) {
        countsFor(area).seeds += 1
      }
    }
  }

  seeds.sort(
    (left, right) =>
      tierOrder[left.seed.tier] - tierOrder[right.seed.tier] ||
      rarityOrder[left.seed.rarity] - rarityOrder[right.seed.rarity] ||
      comparePaths(left.seed.name, right.seed.name) ||
      comparePaths(left.source, right.source),
  )

  let fixedSeedTotal = 0
  const seedLines =
    seeds.length === 0
      ? ["No seeds recorded."]
      : seeds.map(({ source, seed }, index) => {
          const rating =
            seed.harm === undefined
              ? `\`${seed.tier}\`, \`${seed.rarity}\``
              : `\`${seed.tier}\`, \`${seed.rarity}\`, \`${seed.harm}\` harm`
          const matchedTry = tries.get(seed.name)
          const state = seedStateText(
            matchedTry?.seed.source === source ? matchedTry : undefined,
          )
          if (state.fixed) fixedSeedTotal += 1
          const files = seed.files.map((file) => `\`${file}\``).join(", ")
          return `${index + 1}. **${seed.name}** (${rating})\n   - State: ${state.label}\n   - Scope: ${seed.scope}\n   - Files: ${files}`
        })

  const rows = [...areaCounts.entries()]
    .sort(
      ([leftArea, left], [rightArea, right]) =>
        right.seeds - left.seeds ||
        right.fixed - left.fixed ||
        right.read - left.read ||
        comparePaths(leftArea, rightArea),
    )
    .map(
      ([area, counts]) =>
        `| \`${area}\` | ${counts.read} | ${counts.sound} | ${counts.fixed} | ${counts.seeds} |`,
    )

  const totalRead = entries.length
  const totalSeeds = seeds.length
  const openSeedTotal = totalSeeds - fixedSeedTotal
  const seedCounts = `${totalSeeds} ${totalSeeds === 1 ? "seed" : "seeds"} (${openSeedTotal} open, ${fixedSeedTotal} fixed by a kept build)`
  const closing = `Total: ${totalRead} ${totalRead === 1 ? "file" : "files"} read, ${soundTotal} sound, ${fixedTotal} ${fixedTotal === 1 ? "finding" : "findings"} fixed, ${seedCounts}.`

  return [
    "## Seeds",
    "",
    ...seedLines,
    "",
    "## Per primary area",
    "",
    "| Primary area | Read | Sound | Fixed | Seeds |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...rows,
    "",
    closing,
    ...formatFileAuditAuditorSection(records),
    ...formatSeedTryPrintSections(tries),
  ].join("\n")
}

/** Read stored file-audit records and try records and format the `file-audit print` summary. */
export async function readFileAuditSummary(
  context: DueListContext,
  dependencies: Pick<
    FileAuditDueDependencies,
    "readInventory" | "readAreaModel" | "readRecords" | "readTries"
  > = {},
): Promise<string> {
  const [records, tries] = await Promise.all([
    (dependencies.readRecords ?? readFileAuditRecords)(context.evidenceRoot),
    (dependencies.readTries ?? readAllSeedTryRecords)(context.evidenceRoot),
  ])
  if (Object.keys(records).length === 0 && tries.size === 0)
    return "No file audits have been recorded yet."
  const model =
    dependencies.readAreaModel?.(context.repoEduRoot) ??
    compileAreaModel(loadAreaModel(context.repoEduRoot))
  const inventory =
    dependencies.readInventory?.(context.repoEduRoot) ??
    readSourceInventory(context.repoEduRoot)
  const reconciliation = reconcileAreaModel(model, inventory)
  return formatFileAuditSummary(records, model, reconciliation, tries)
}
