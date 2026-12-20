import type {
  AnalysisProgress,
  AnalysisRunInput,
  AppError,
  DiagnosticOutput,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import type {
  AnalysisCommit,
  AnalysisResult,
  AnalysisRosterContext,
  GitAuthorIdentity,
} from "@repo-edu/domain/analysis"
import {
  bridgeAuthorsToRoster,
  buildPersonDbIdentityKey,
  createPersonDbFromLog,
  validateAnalysisConfig,
} from "@repo-edu/domain/analysis"
import { createValidationAppError } from "../core.js"
import { normalizeProviderError, throwIfAborted } from "../workflow-helpers.js"
import { createCompiledAnalysisMatchers } from "./analysis-matchers.js"
import {
  applyCommitExclusions,
  buildPerFileLogArgs,
  buildRepoWideLogArgs,
  filterCommitsByPathScope,
  filterFileCandidates,
  listSnapshotFiles,
} from "./analysis-scope.js"
import {
  aggregateAuthorStatsFromCommits,
  aggregateFileStatsFromGroups,
  applyAuthorExclusions,
  buildAuthorDailyActivity,
  collapseStatsByPerson,
} from "./analysis-stats.js"
import {
  buildCommitGroups,
  type CommitGroup,
  reduceCommitGroupOverlap,
} from "./commit-groups.js"
import { parseLogOutput } from "./log-parser.js"
import type { AnalysisWorkflowPorts } from "./ports.js"
import { resolveAnalysisRepoRoot, validationError } from "./repo-root.js"
import { verifySnapshotCommitOid } from "./snapshot-engine.js"

// ---------------------------------------------------------------------------
// Bounded concurrent execution
// ---------------------------------------------------------------------------

async function mapBounded<T, R>(
  items: T[],
  maxConcurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let nextIndex = 0

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await fn(items[index])
    }
  }

  const workers = Array.from(
    { length: Math.min(maxConcurrency, items.length) },
    () => worker(),
  )
  await Promise.all(workers)
  return results
}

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

        // Verify git repo
        throwIfAborted(options?.signal)
        const gitCheckResult = await ports.gitCommand.run({
          args: ["rev-parse", "--git-dir"],
          cwd: repoRoot,
          signal: options?.signal,
        })
        if (gitCheckResult.exitCode !== 0) {
          throw {
            type: "provider",
            message: `'${repoRoot}' is not a git repository.`,
            provider: "git",
            operation: "rev-parse",
            retryable: false,
          } satisfies AppError
        }

        throwIfAborted(options?.signal)
        const snapshotCommitOid = await verifySnapshotCommitOid(
          ports.gitCommand,
          repoRoot,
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

        const treeEntries = await listSnapshotFiles(
          ports.gitCommand,
          repoRoot,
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
        throwIfAborted(options?.signal)

        const repoWideArgs = buildRepoWideLogArgs(snapshotCommitOid, config)
        const repoWideResult = await ports.gitCommand.run({
          args: repoWideArgs,
          cwd: repoRoot,
          signal: options?.signal,
        })
        if (repoWideResult.exitCode !== 0) {
          throw {
            type: "provider",
            message: `Repo-wide git log failed: ${repoWideResult.stderr.trim()}`,
            provider: "git",
            operation: "log",
            retryable: false,
          } satisfies AppError
        }

        const repoWideCommits = filterCommitsByPathScope(
          applyCommitExclusions(
            parseLogOutput(repoWideResult.stdout),
            config,
            matchers,
          ),
          config,
          matchers,
        )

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

          const maxConcurrency = config.maxConcurrency ?? 1
          let processedFiles = 0

          const perFileResults = await mapBounded(
            filePaths,
            maxConcurrency,
            async (filePath) => {
              throwIfAborted(options?.signal)

              const args = buildPerFileLogArgs(
                snapshotCommitOid,
                filePath,
                config,
              )

              const result = await ports.gitCommand.run({
                args,
                cwd: repoRoot,
                signal: options?.signal,
              })

              processedFiles++
              options?.onProgress?.({
                phase: "log",
                label: "Collecting per-file commit histories.",
                processedFiles,
                totalFiles,
                currentFile: filePath,
              })

              if (result.exitCode !== 0) {
                // Non-fatal: skip files that fail (may be deleted in history)
                options?.onOutput?.({
                  channel: "warn",
                  message: `git log failed for '${filePath}': ${result.stderr.trim()}`,
                })
                return { filePath, commits: [] as AnalysisCommit[] }
              }

              const commits = parseLogOutput(result.stdout)
              const filtered = applyCommitExclusions(commits, config, matchers)
              return { filePath, commits: filtered }
            },
          )

          for (const { filePath, commits } of perFileResults) {
            const groups = buildCommitGroups(commits, filePath)
            if (groups.length > 0) {
              fileCommitGroupsMap.set(filePath, groups)
            }
          }

          // Phase 5: Overlap reduction (per-file `--follow` rename tails)
          options?.onProgress?.({
            phase: "reduce",
            label: "Reducing commit history overlap.",
            processedFiles: totalFiles,
            totalFiles,
          })
          reduceCommitGroupOverlap(fileCommitGroupsMap)
        }

        // Phase 6: Aggregate stats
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

        // Phase 7: Build PersonDB from repo-wide log identities so that
        // person merging never depends on the nFiles cap.
        const identities: GitAuthorIdentity[] = []
        const commitCounts = new Map<string, number>()

        for (const stat of rawAuthorStats) {
          const key = buildPersonDbIdentityKey(
            stat.canonicalName,
            stat.canonicalEmail,
          )
          identities.push({
            name: stat.canonicalName,
            email: stat.canonicalEmail,
          })
          commitCounts.set(key, stat.commits)
        }

        const personDbBaseline = createPersonDbFromLog(identities, commitCounts)

        // Collapse per-identity author stats and file breakdowns into one row
        // per merged person, and re-key breakdowns by personId.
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

        // Phase 8: Optional roster bridging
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
