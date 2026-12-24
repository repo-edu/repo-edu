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
  filterExcludedAuthorCommits,
  filterFileCandidates,
  getExcludedPersonIds,
} from "./analysis-scope.js"
import {
  aggregateAuthorStats,
  aggregateFileStats,
  buildAuthorDailyActivity,
  type FileCommitHistory,
} from "./analysis-stats.js"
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

        const selectedFiles = filterFileCandidates(
          treeEntries,
          config,
          matchers,
        )
        const totalFiles = selectedFiles.length

        const personDbBaseline = input.personDbBaseline
        const excludedPersonIds = getExcludedPersonIds(
          personDbBaseline,
          matchers,
        )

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
        const repoWideCommits = filterExcludedAuthorCommits(
          await readLog(),
          personDbBaseline,
          excludedPersonIds,
        )

        // Phase 4b: Per-file git log --follow with bounded concurrency.
        // Drives only fileStats and per-file author breakdowns (which are
        // by definition top-N scoped). Skipped when nFiles selects nothing.
        const fileHistories: FileCommitHistory[] = []

        if (totalFiles > 0) {
          options?.onProgress?.({
            phase: "log",
            label: "Collecting per-file commit histories.",
            processedFiles: 0,
            totalFiles,
          })

          let processedFiles = 0

          const perFileResults = await mapConcurrent(
            selectedFiles,
            async (candidate) => {
              const commits = await readLog(candidate.repoPath)
              processedFiles++
              options?.onProgress?.({
                phase: "log",
                label: "Collecting per-file commit histories.",
                processedFiles,
                totalFiles,
                currentFile: candidate.repoPath,
              })

              return { candidate, commits }
            },
            config.maxConcurrency ?? 1,
          )

          for (const { candidate, commits } of perFileResults) {
            const remainingCommits = filterExcludedAuthorCommits(
              commits,
              personDbBaseline,
              excludedPersonIds,
            )
            if (remainingCommits.length > 0) {
              fileHistories.push({
                displayPath: candidate.displayPath,
                bytes: candidate.size,
                commits: remainingCommits,
              })
            }
          }
        }

        // Phase 5: Aggregate stats in one pass from author-resolved commits
        throwIfAborted(options?.signal)
        options?.onProgress?.({
          phase: "aggregate",
          label: "Aggregating statistics.",
          processedFiles: totalFiles,
          totalFiles,
        })

        const authorStats = aggregateAuthorStats(
          repoWideCommits,
          personDbBaseline,
        )
        const fileStats = aggregateFileStats(fileHistories)
        const authorDailyActivity = buildAuthorDailyActivity(repoWideCommits)

        // Phase 6: Optional roster bridging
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
          authorStats,
          fileStats,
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
