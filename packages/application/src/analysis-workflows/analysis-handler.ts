import type {
  AnalysisProgress,
  AnalysisRunInput,
  DiagnosticOutput,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import type {
  AnalysisResult,
  AnalysisRosterContext,
} from "@repo-edu/domain/analysis"
import {
  bridgeAuthorsToRoster,
  validateAnalysisConfig,
} from "@repo-edu/domain/analysis"
import { mapConcurrent } from "../command-outcomes.js"
import { createValidationAppError } from "../core.js"
import { normalizeProviderError, throwIfAborted } from "../workflow-helpers.js"
import { createCompiledAnalysisMatchers } from "./analysis-matchers.js"
import {
  filterCommitsByPathScope,
  filterCountedCommits,
  filterFileCandidates,
} from "./analysis-scope.js"
import {
  aggregateAuthorStatsFromCommits,
  aggregateFileStatsFromGroups,
  applyAuthorExclusions,
  buildAuthorDailyActivity,
  collapseStatsByPerson,
} from "./analysis-stats.js"
import { buildCommitGroups, type CommitGroup } from "./commit-groups.js"
import { createAnalysisGitReader } from "./git-reader.js"
import type { AnalysisWorkflowPorts } from "./ports.js"
import { resolveAnalysisRepoRoot, validationError } from "./repo-root.js"
import { verifySnapshotCommitOid } from "./snapshot-engine.js"

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

function resolveRunRosterContext(
  input: AnalysisRunInput,
): AnalysisRosterContext | undefined {
  const raw = input as AnalysisRunInput & Record<string, unknown>
  if ("rosterContext" in raw) {
    throw validationError(
      "Roster context must be nested under analysisSource.",
      "rosterContext",
    )
  }

  const source = raw.analysisSource
  if (source === undefined) {
    return undefined
  }
  if (typeof source !== "object" || source === null || !("kind" in source)) {
    throw validationError("Analysis source is invalid.", "analysisSource")
  }

  const sourceRecord = source as Record<string, unknown>
  if (sourceRecord.kind === "folder") {
    if ("rosterContext" in sourceRecord) {
      throw validationError(
        "Folder analysis source must not carry roster context.",
        "analysisSource.rosterContext",
      )
    }
    return undefined
  }

  if (sourceRecord.kind !== "course") {
    throw validationError(
      "Analysis source kind is invalid.",
      "analysisSource.kind",
    )
  }

  const rosterContext = sourceRecord.rosterContext
  if (rosterContext === undefined) {
    return undefined
  }
  if (
    typeof rosterContext !== "object" ||
    rosterContext === null ||
    Array.isArray(rosterContext) ||
    !Array.isArray((rosterContext as Record<string, unknown>).members)
  ) {
    throw validationError(
      "Course analysis source roster context is invalid.",
      "analysisSource.rosterContext",
    )
  }

  return rosterContext as AnalysisRosterContext
}

export function createAnalysisRunHandler(
  ports: AnalysisWorkflowPorts,
): Pick<WorkflowHandlerMap<"analysis.run">, "analysis.run"> {
  return {
    "analysis.run": async (
      input: AnalysisRunInput,
      options?: WorkflowCallOptions<AnalysisProgress, DiagnosticOutput>,
    ): Promise<AnalysisResult> => {
      try {
        const rosterContext = resolveRunRosterContext(input)

        // Phase 1: Validate config
        throwIfAborted(options?.signal)
        const validation = validateAnalysisConfig(input.config)
        if (!validation.ok) {
          throw createValidationAppError(
            "Analysis config validation failed.",
            validation.issues,
          )
        }
        const config = validation.value
        const matcherValidation = createCompiledAnalysisMatchers(config)
        if (!matcherValidation.ok) {
          throw createValidationAppError(
            "Analysis pattern validation failed.",
            matcherValidation.issues,
          )
        }
        const matchers = matcherValidation.value

        options?.onProgress?.({
          phase: "init",
          label: "Validating snapshot head.",
          processedFiles: 0,
          totalFiles: 0,
        })

        // Phase 2: Resolve repo root and validate snapshot head
        const repoRoot = resolveAnalysisRepoRoot(input)
        const gitReader = createAnalysisGitReader(ports.gitCommand, repoRoot)

        // Verify git repo top folder
        throwIfAborted(options?.signal)
        await gitReader.ensureRepositoryTop(options?.signal)

        throwIfAborted(options?.signal)
        const snapshotCommitOid = await verifySnapshotCommitOid(
          gitReader,
          input.snapshotCommitOid,
          options?.signal,
        )

        // Phase 3: List and filter file candidates
        throwIfAborted(options?.signal)
        options?.onProgress?.({
          phase: "listing",
          label: "Listing files in snapshot tree.",
          processedFiles: 0,
          totalFiles: 0,
        })

        const treeEntries = await gitReader.listSnapshotFiles(
          snapshotCommitOid,
          options?.signal,
        )

        const filePaths = filterFileCandidates(treeEntries, config, matchers)
        const totalFiles = filePaths.length

        const subfolder = config.subfolder
        const subfolderPrefix = subfolder
          ? subfolder.endsWith("/")
            ? subfolder
            : `${subfolder}/`
          : ""

        const fileToSubfolderedPath = (path: string): string =>
          subfolderPrefix && path.startsWith(subfolderPrefix)
            ? path.slice(subfolderPrefix.length)
            : path

        const selectedFilePathSet = new Set(filePaths)
        const fileBytes = new Map<string, number>()
        for (const entry of treeEntries) {
          if (!selectedFilePathSet.has(entry.path)) continue
          fileBytes.set(fileToSubfolderedPath(entry.path), entry.size)
        }

        const historyReadOptions = { whitespace: config.whitespace }
        const readLog = async (filePath?: string) => {
          throwIfAborted(options?.signal)
          const rawCommits =
            filePath === undefined
              ? await gitReader.readRepoWideHistory(
                  snapshotCommitOid,
                  historyReadOptions,
                  options?.signal,
                )
              : await gitReader.readFileHistory(
                  snapshotCommitOid,
                  filePath,
                  historyReadOptions,
                  options?.signal,
                )
          const commits = filterCountedCommits(rawCommits, config, matchers)
          // Both logs must use the name recorded at each commit, including
          // earlier names that Git finds when following a rename.
          return filterCommitsByPathScope(commits, config, matchers)
        }

        // Phase 4a: Repo-wide git log for author-level aggregates. Path
        // filters (subfolder/extensions/include/exclude) apply, but the
        // `nFiles` cap intentionally does not — author commits/insertions/
        // deletions/recency and daily activity must reflect every matching file.
        options?.onProgress?.({
          phase: "log",
          label: "Collecting repo-wide commit history.",
          processedFiles: 0,
          totalFiles,
        })
        const repoWideCommits = await readLog()

        // Phase 4b: Per-file git log --follow with bounded concurrency.
        // Drives only fileStats and per-file author breakdowns (which are
        // by definition top-N scoped). Skipped when nFiles selects nothing.
        const fileCommitGroupsMap = new Map<string, CommitGroup[]>()

        if (totalFiles > 0) {
          options?.onProgress?.({
            phase: "log",
            label: "Collecting per-file commit histories.",
            processedFiles: 0,
            totalFiles,
          })

          let processedFiles = 0

          const perFileResults = await mapConcurrent(
            filePaths,
            async (filePath) => {
              const commits = await readLog(filePath)
              processedFiles++
              options?.onProgress?.({
                phase: "log",
                label: "Collecting per-file commit histories.",
                processedFiles,
                totalFiles,
                currentFile: filePath,
              })

              return { filePath, commits }
            },
            config.maxConcurrency ?? 1,
          )

          for (const { filePath, commits } of perFileResults) {
            const groups = buildCommitGroups(commits)
            if (groups.length > 0) {
              fileCommitGroupsMap.set(filePath, groups)
            }
          }
        }

        // Phase 5: Aggregate stats
        throwIfAborted(options?.signal)
        options?.onProgress?.({
          phase: "aggregate",
          label: "Aggregating statistics.",
          processedFiles: totalFiles,
          totalFiles,
        })

        const rawAuthorStats = aggregateAuthorStatsFromCommits(repoWideCommits)
        const rawFileStats = aggregateFileStatsFromGroups(
          fileCommitGroupsMap,
          fileToSubfolderedPath,
          fileBytes,
        )

        // Phase 6: Collapse per-identity author stats and file breakdowns into
        // one row per person from the repository author baseline, and re-key
        // breakdowns by personId.
        const personDbBaseline = input.personDbBaseline
        const { authorStats, fileStats } = collapseStatsByPerson(
          rawAuthorStats,
          rawFileStats,
          personDbBaseline,
        )

        // Apply author exclusions after merge using canonical + alias matching.
        const filteredStats = applyAuthorExclusions(
          authorStats,
          fileStats,
          personDbBaseline,
          matchers,
        )
        const visibleAuthorIds = new Set(
          filteredStats.authorStats.map((author) => author.personId),
        )
        const authorDailyActivity = buildAuthorDailyActivity(
          repoWideCommits,
          personDbBaseline,
        ).filter((row) => visibleAuthorIds.has(row.personId))

        // Phase 7: Optional roster bridging
        let rosterMatches: AnalysisResult["rosterMatches"]
        if (rosterContext) {
          rosterMatches = bridgeAuthorsToRoster(
            personDbBaseline,
            rosterContext.members,
          )
        }

        options?.onProgress?.({
          phase: "done",
          label: "Analysis complete.",
          processedFiles: totalFiles,
          totalFiles,
        })

        const result: AnalysisResult = {
          authorStats: filteredStats.authorStats,
          fileStats: filteredStats.fileStats,
          authorDailyActivity,
          personDbBaseline,
          rosterMatches,
        }

        return result
      } catch (error) {
        if (typeof error === "object" && error !== null && "type" in error) {
          throw error
        }
        throw normalizeProviderError(error, "git", "analysis.run")
      }
    },
  }
}
