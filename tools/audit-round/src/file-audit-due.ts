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
import { shortSha } from "./episode-log.js"
import {
  formatFileAuditAuditorSection,
  latestFileAuditRound,
} from "./file-audit-auditors.js"
import {
  type FileAuditRecords,
  hasStoppedFileAudit,
  readFileAuditRecords,
  type StoredFileAuditSeed,
} from "./file-audit-records.js"
import { fileAuditFolder, fileAuditLabel } from "./file-target.js"
import type { FileAuditRoundData } from "./round-data.js"
import {
  readFileAuditRoundData,
  type StoredFileAuditRound,
} from "./round-data-files.js"
import { phaseFilename } from "./round-paths.js"
import {
  isContinuingSeedTry,
  keptChainOf,
  readCurrentSeedTryRecords,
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
  ) => Promise<readonly StoredFileAuditRound[]>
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

/** Area discovery is independent of settings, source files and audit history. */
export function fileAuditAreaIds(repoEduRoot: string): string[] {
  return loadAreaModel(repoEduRoot)
    .areas.map((area) => area.id)
    .sort()
}

type FileAuditAreaSelection = {
  readonly area?: string
  readonly excludedAreas?: readonly string[]
}

/** Both filters name an exact ID or a literal prefix with one trailing star. */
function matchingAreaIds(
  model: CompiledAreaModel,
  area: string,
  source: "--area" | "fileAudit.excludedAreas",
): string[] {
  if (model.byId.has(area)) return [area]
  if (area.endsWith("*")) {
    const prefix = area.slice(0, -1)
    const matches = model.areas.filter(({ id }) => id.startsWith(prefix))
    if (matches.length > 0) return matches.map(({ id }) => id)
  }
  const primaryIds = model.partitions.map((entry) => entry.id).sort()
  const coverIds = model.covers.map((entry) => entry.id).sort()
  const parts = [`Primary areas: ${primaryIds.join(", ")}.`]
  if (coverIds.length > 0) parts.push(`Cover areas: ${coverIds.join(", ")}.`)
  throw new InvalidArgumentError(
    `Unknown area "${area}" in ${source}. ${parts.join(" ")}`,
  )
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
 * Rank one selected area in depth order. For several matches, take turns
 * across primary areas so each file has one place even when covers overlap.
 * Places are fixed across all eligible files in scope, read or not.
 */
export async function rankFileAuditFiles(
  repoEduRoot: string,
  options: FileAuditAreaSelection = {},
  dependencies: FileAuditDueDependencies = {},
): Promise<readonly RankedFileAuditFile[]> {
  const model =
    dependencies.readAreaModel?.(repoEduRoot) ??
    compileAreaModel(loadAreaModel(repoEduRoot))
  const selected =
    options.area === undefined
      ? undefined
      : matchingAreaIds(model, options.area, "--area")
  const excluded = new Set(
    (options.excludedAreas ?? []).flatMap((area) =>
      matchingAreaIds(model, area, "fileAudit.excludedAreas"),
    ),
  )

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
      const areas = [
        primaryArea,
        ...(reconciliation.coversByFile.get(path) ?? []),
      ]
      if (areas.some((id) => excluded.has(id))) return
      if (selected && !areas.some((id) => selected.includes(id))) return
      const lines =
        dependencies.countLines !== undefined
          ? await dependencies.countLines(repoEduRoot, path)
          : countLines(content)
      eligible.push({ path, primaryArea, lines })
    }),
  )

  if (eligible.length === 0) return []
  const graph =
    dependencies.readGraph !== undefined
      ? await dependencies.readGraph(repoEduRoot, inventory)
      : (
          await runDependencyCruiserAnalysis(repoEduRoot, inventory, {
            forbidden: [],
          })
        ).graph

  if (selected?.length === 1)
    return rankAreaFiles({ areaFiles: eligible, graph, reExportOnly })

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
  dependencies: Pick<
    FileAuditDueDependencies,
    "readRecords" | "readRounds"
  > = {},
  takenPaths?: ReadonlySet<string>,
): Promise<DueFileAuditFile[]> {
  const readRecords = dependencies.readRecords ?? readFileAuditRecords
  const readRounds = dependencies.readRounds ?? readFileAuditRoundData
  const records = await readRecords(evidenceRoot)
  const unrecorded = ranked.filter(
    (file) => records[file.path] === undefined && !takenPaths?.has(file.path),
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
  // A stable sort keeps the ranking within each group.
  return annotated.sort(
    (left, right) => Number(right.continuing) - Number(left.continuing),
  )
}

/** Preview the due files with the same ranking and priority as `run next`. */
export async function listDueFileAuditFiles(
  context: DueListContext,
  options: FileAuditAreaSelection = {},
  dependencies: FileAuditDueDependencies = {},
): Promise<DueFileAuditFile[]> {
  const ranked = await rankFileAuditFiles(
    context.repoEduRoot,
    options,
    dependencies,
  )
  return selectDueFileAuditFiles(context.evidenceRoot, ranked, dependencies)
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

/**
 * A seed's state in `file-audit print`. Commits named by `file-audit fixed`
 * win over any try state, because the user named them as the fix.
 */
function seedStateText(
  seed: StoredFileAuditSeed,
  tryRecord: SeedTryRecord | undefined,
): {
  readonly label: string
  readonly fixed: boolean
} {
  if (seed.fixedBy !== undefined)
    return {
      label: `fixed by ${seed.fixedBy.length === 1 ? "commit" : "commits"} ${seed.fixedBy.map(shortSha).join(", ")}`,
      fixed: true,
    }
  if (tryRecord === undefined) return { label: "not tried", fixed: false }
  if (tryRecord.status === "passed") return { label: "passed", fixed: false }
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
        ? "tried with no chain kept (awaiting a keep decision)"
        : `tried with no chain kept (${tryRecord.status})`,
    fixed: false,
  }
}

export type FileAuditReportView =
  | { readonly mode: "summary" }
  | { readonly mode: "seeds"; readonly all: boolean; readonly count?: number }

type SeedRow = {
  readonly source: string
  readonly seed: StoredFileAuditSeed
  readonly state: ReturnType<typeof seedStateText>
}

function sortedSeedRows(
  records: FileAuditRecords,
  tries: ReadonlyMap<string, SeedTryRecord>,
): SeedRow[] {
  const rows: SeedRow[] = []
  for (const [source, record] of Object.entries(records)) {
    for (const seed of record.seeds) {
      const matchedTry = tries.get(seed.name)
      const state = seedStateText(
        seed,
        matchedTry?.seed.source === source ? matchedTry : undefined,
      )
      rows.push({ source, seed, state })
    }
  }
  return rows.sort(
    (left, right) =>
      tierOrder[left.seed.tier] - tierOrder[right.seed.tier] ||
      rarityOrder[left.seed.rarity] - rarityOrder[right.seed.rarity] ||
      comparePaths(left.seed.name, right.seed.name) ||
      comparePaths(left.source, right.source),
  )
}

/** Only a named build may start another try, even if a different source now uses the name. */
export async function nextSeedBuilds(
  evidenceRoot: string,
  count: number,
): Promise<string[]> {
  const [records, tries] = await Promise.all([
    readFileAuditRecords(evidenceRoot),
    readCurrentSeedTryRecords(evidenceRoot),
  ])
  const continuing: string[] = []
  const untried: string[] = []
  for (const { source, seed, state } of sortedSeedRows(records, tries)) {
    if (state.fixed) continue
    const record = tries.get(seed.name)
    if (record === undefined) untried.push(seed.name)
    else if (record.seed.source === source && isContinuingSeedTry(record))
      continuing.push(seed.name)
  }
  return [...continuing, ...untried].slice(0, count)
}

type SeedAuditReportRef = {
  readonly auditorIndex?: number
  readonly finding: number
  readonly auditFile: string
  readonly vetFiles: readonly string[]
  readonly rebutFile: string | null
}

type SeedRoundDetails = {
  readonly round: number
  readonly title: string
  readonly merge?: {
    readonly finding: number
    readonly file: string
  }
  readonly reports: readonly SeedAuditReportRef[]
}

/**
 * Strip a redundant leading tier-dash prefix (such as `"B — "`) that some
 * auditors include in a finding's title, keeping ordinary sentences intact.
 */
function cleanSeedFindingTitle(title: string): string {
  const trimmed = title.trim()
  const stripped = trimmed.replace(/^[ABCD]\s+[—–-]\s+/, "")
  return stripped.length > 0 ? stripped : trimmed
}

function resolveAuditReportRef(
  nameStart: string,
  entry: FileAuditRoundData,
  findingNumber: number,
): SeedAuditReportRef {
  const auditFile = `${phaseFilename(nameStart, "audit", entry.tag, entry.auditorIndex)}.md`
  const sourceFinding = entry.findings.find(
    (candidate) => candidate.number === findingNumber,
  )
  const storedVets = entry.reports?.vets ?? []
  const reviewTags =
    sourceFinding !== undefined && sourceFinding.reviews.length > 0
      ? new Set(sourceFinding.reviews.map((review) => review.vet))
      : null
  const matchingVets =
    reviewTags === null
      ? storedVets
      : storedVets.filter((tag) => reviewTags.has(tag))
  const vetTags = matchingVets.length > 0 ? matchingVets : storedVets
  const vetFiles = vetTags.map(
    (vetTag) =>
      `${phaseFilename(nameStart, "vet", vetTag, entry.auditorIndex)}.md`,
  )
  const hadRebuttal =
    entry.reports?.rebut === true &&
    (sourceFinding === undefined ||
      sourceFinding.reviews.some((review) => review.verdict !== "accept"))
  const rebutFile = hadRebuttal
    ? `${phaseFilename(nameStart, "rebut", entry.tag, entry.auditorIndex)}.md`
    : null
  return {
    ...(entry.auditorIndex === undefined
      ? {}
      : { auditorIndex: entry.auditorIndex }),
    finding: findingNumber,
    auditFile,
    vetFiles,
    rebutFile,
  }
}

function resolveSeedRoundDetails(
  source: string,
  seedName: string,
  rounds: readonly StoredFileAuditRound[],
): SeedRoundDetails | undefined {
  const latest = latestFileAuditRound(
    rounds.filter((round) => round.status === "finished"),
  )
  if (latest === undefined) return undefined
  const nameStart = `${fileAuditLabel(source)}-${String(latest.round).padStart(2, "0")}`

  if (latest.merge.kind === "finished") {
    const mergeEntry = latest.merge.entry
    const finding = mergeEntry.findings.find(
      (candidate) =>
        candidate.outcome === "seed" &&
        candidate.seed?.name === seedName &&
        candidate.number !== null,
    )
    if (finding === undefined || finding.number === null) return undefined
    const group = mergeEntry.groups.find(
      (candidate) => candidate.number === finding.number,
    )
    const reportsByAuditor = new Map<number, FileAuditRoundData>()
    for (const lane of latest.lanes) {
      if (lane.auditorIndex !== undefined) {
        reportsByAuditor.set(lane.auditorIndex, lane)
      }
    }
    const seen = new Set<string>()
    const reports: SeedAuditReportRef[] = []
    for (const sourceRef of group?.sources ?? []) {
      const key = `${sourceRef.auditor}:${sourceRef.finding}`
      if (seen.has(key)) continue
      seen.add(key)
      const reportEntry = reportsByAuditor.get(sourceRef.auditor)
      if (reportEntry === undefined) continue
      reports.push(
        resolveAuditReportRef(nameStart, reportEntry, sourceRef.finding),
      )
    }
    return {
      round: latest.round,
      title: cleanSeedFindingTitle(finding.title),
      merge: {
        finding: finding.number,
        file: `${phaseFilename(nameStart, "merge", mergeEntry.tag)}.md`,
      },
      reports,
    }
  }
  if (latest.merge.kind === "failed") return undefined

  for (const lane of latest.lanes) {
    const finding = lane.findings.find(
      (candidate) =>
        candidate.outcome === "seed" &&
        candidate.seed?.name === seedName &&
        candidate.number !== null,
    )
    if (finding === undefined || finding.number === null) continue
    return {
      round: latest.round,
      title: cleanSeedFindingTitle(finding.title),
      reports: [resolveAuditReportRef(nameStart, lane, finding.number)],
    }
  }
  return undefined
}

function formatSeedRoundReportLine(report: SeedAuditReportRef): string {
  const label =
    report.auditorIndex === undefined
      ? `Audit #${report.finding}`
      : `Audit ${report.auditorIndex} #${report.finding}`
  const details: string[] = []
  if (report.vetFiles.length > 0) {
    const prefix = report.vetFiles.length === 1 ? "vet" : "vets"
    details.push(
      `${prefix}: ${report.vetFiles.map((file) => `\`${file}\``).join(", ")}`,
    )
  }
  if (report.rebutFile !== null) {
    details.push(`rebut: \`${report.rebutFile}\``)
  }
  const suffix = details.length === 0 ? "" : ` (${details.join("; ")})`
  return `     - ${label}: \`${report.auditFile}\`${suffix}`
}

function formatSeed(
  { source, seed, state }: SeedRow,
  number: number,
  evidenceRoot: string,
  rounds: readonly StoredFileAuditRound[],
): string {
  const rating =
    seed.harm === undefined
      ? `\`${seed.tier}\`, \`${seed.rarity}\``
      : `\`${seed.tier}\`, \`${seed.rarity}\`, \`${seed.harm}\` harm`
  const files = seed.files.map((file) => `\`${file}\``).join(", ")
  const details = resolveSeedRoundDetails(source, seed.name, rounds)
  const folder = fileAuditFolder(evidenceRoot, source)
  const round = details === undefined ? "" : ` (round ${details.round})`
  const lines = [
    `${number}. **${seed.name}** (${rating})`,
    `   - State: ${state.label}`,
    ...(details === undefined ? [] : [`   - Finding: ${details.title}`]),
    `   - Scope: ${seed.scope}`,
    `   - Files: ${files}`,
    `   - Round files: \`${folder}\`${round}`,
  ]
  if (details?.merge !== undefined) {
    lines.push(
      `     - Merge #${details.merge.finding}: \`${details.merge.file}\``,
    )
  }
  for (const report of details?.reports ?? []) {
    lines.push(formatSeedRoundReportLine(report))
  }
  return lines.join("\n")
}

async function readSeedSection(
  seeds: readonly SeedRow[],
  evidenceRoot: string,
  readRounds = readFileAuditRoundData,
): Promise<string> {
  const sources = new Set(seeds.map(({ source }) => source))
  const roundsBySource = new Map(
    await Promise.all(
      Array.from(
        sources,
        async (source) =>
          [source, await readRounds(evidenceRoot, source)] as const,
      ),
    ),
  )
  const lines = ["## Seeds", ""]
  if (seeds.length === 0) lines.push("No seeds recorded.")
  for (const [index, row] of seeds.entries()) {
    lines.push(
      formatSeed(
        row,
        index + 1,
        evidenceRoot,
        roundsBySource.get(row.source) ?? [],
      ),
    )
  }
  return lines.join("\n")
}

/** The full report counts every seed once per distinct primary area it names. */
function formatFileAuditOverview(
  records: FileAuditRecords,
  model: CompiledAreaModel,
  reconciliation: ReconciliationResult,
  tries: ReadonlyMap<string, SeedTryRecord>,
  seeds: readonly SeedRow[],
): string {
  const entries = Object.entries(records)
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
  }

  let fixedSeedTotal = 0
  for (const { seed, state } of seeds) {
    if (state.fixed) fixedSeedTotal += 1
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
  const seedCounts = `${totalSeeds} ${totalSeeds === 1 ? "seed" : "seeds"} (${openSeedTotal} open, ${fixedSeedTotal} fixed)`
  const closing = `Total: ${totalRead} ${totalRead === 1 ? "file" : "files"} read, ${soundTotal} sound, ${fixedTotal} ${fixedTotal === 1 ? "finding" : "findings"} fixed, ${seedCounts}.`

  return [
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

/** Select seeds before reading round details. Only the full report needs areas. */
export async function readFileAuditSummary(
  context: DueListContext,
  view: FileAuditReportView = { mode: "summary" },
  dependencies: Pick<
    FileAuditDueDependencies,
    | "readInventory"
    | "readAreaModel"
    | "readRecords"
    | "readRounds"
    | "readTries"
  > = {},
): Promise<string> {
  const [records, tries] = await Promise.all([
    (dependencies.readRecords ?? readFileAuditRecords)(context.evidenceRoot),
    (dependencies.readTries ?? readCurrentSeedTryRecords)(context.evidenceRoot),
  ])
  const seeds = sortedSeedRows(records, tries)
  if (view.mode === "seeds") {
    const matching = view.all
      ? seeds
      : seeds.filter(({ state }) => !state.fixed)
    if (matching.length === 0)
      return view.all ? "No seeds recorded." : "No open seeds."
    const shown = matching.slice(0, view.count)
    const section = await readSeedSection(
      shown,
      context.evidenceRoot,
      dependencies.readRounds,
    )
    const noun = matching.length === 1 ? "seed" : "seeds"
    return `${section}\n\nShowing ${shown.length} of ${matching.length} ${view.all ? "" : "open "}${noun}.`
  }

  if (Object.keys(records).length === 0 && tries.size === 0)
    return "No file audits have been recorded yet."
  const section = await readSeedSection(
    seeds,
    context.evidenceRoot,
    dependencies.readRounds,
  )
  const model =
    dependencies.readAreaModel?.(context.repoEduRoot) ??
    compileAreaModel(loadAreaModel(context.repoEduRoot))
  const inventory =
    dependencies.readInventory?.(context.repoEduRoot) ??
    readSourceInventory(context.repoEduRoot)
  const reconciliation = reconcileAreaModel(model, inventory)
  const overview = formatFileAuditOverview(
    records,
    model,
    reconciliation,
    tries,
    seeds,
  )
  return `${section}\n\n${overview}`
}
