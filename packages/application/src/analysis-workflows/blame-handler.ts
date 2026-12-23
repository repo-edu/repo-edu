import type {
  AnalysisBlameInput,
  AnalysisProgress,
  AppError,
  DiagnosticOutput,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import type {
  AnalysisBlameConfig,
  BlameAuthorSummary,
  BlameFileSummary,
  BlameLine,
  BlameResult,
} from "@repo-edu/domain/analysis"
import {
  buildPersonDbIdentityKey,
  validateAnalysisBlameConfig,
} from "@repo-edu/domain/analysis"
import { mapConcurrent } from "../command-outcomes.js"
import { createValidationAppError } from "../core.js"
import { normalizeProviderError, throwIfAborted } from "../workflow-helpers.js"
import { createCompiledAnalysisMatchers } from "./analysis-matchers.js"
import { getExcludedPersonIds } from "./analysis-stats.js"
import { parseBlameOutput } from "./blame-parser.js"
import { buildBlameTargets } from "./blame-targets.js"
import type { AnalysisWorkflowPorts } from "./ports.js"
import { resolveAnalysisRepoRoot, validationError } from "./repo-root.js"
import { verifySnapshotCommitOid } from "./snapshot-engine.js"

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

// Minimum gap between progress events that carry the running per-author
// line tally. Per-file progress (counters + current path) still fires on
// every file; only the heavier `partialAuthorLines` payload is throttled,
// so the renderer re-renders the Authors table at a bounded rate
// regardless of cohort size.
const PARTIAL_AUTHOR_LINES_EMIT_INTERVAL_MS = 250

// ---------------------------------------------------------------------------
// git blame argv
// ---------------------------------------------------------------------------

// Copy-move flag mapping (Python parity):
// 0 = no detection, 1 = -M, 2 = -C, 3 = -C -C, 4 = -C -C -C
const BLAME_COPY_MOVE_FLAGS: Record<number, string[]> = {
  0: [],
  1: ["-M"],
  2: ["-C"],
  3: ["-C", "-C"],
  4: ["-C", "-C", "-C"],
}

function buildBlameArgs(
  commitOid: string,
  filePath: string,
  config: AnalysisBlameConfig,
): string[] {
  const args = ["blame", "--follow", "--porcelain"]
  const copyMoveLevel = config.copyMove ?? 1
  const flags = BLAME_COPY_MOVE_FLAGS[copyMoveLevel] ?? BLAME_COPY_MOVE_FLAGS[1]
  args.push(...flags)
  if (!config.whitespace) args.push("-w")
  args.push(commitOid, "--", filePath)
  return args
}

function formatBlameAuthor(name: string, email: string): string {
  const trimmedName = name.trim()
  const trimmedEmail = email.trim()
  if (trimmedName && trimmedEmail) return `${trimmedName} <${trimmedEmail}>`
  if (trimmedName) return trimmedName
  if (trimmedEmail) return `<${trimmedEmail}>`
  return "(blank author)"
}

function unknownBlameAuthorError(name: string, email: string): AppError {
  return {
    type: "provider",
    message: `Line history found author ${formatBlameAuthor(name, email)}, who is missing from the repository author list. Run the analysis again.`,
    provider: "git",
    operation: "blame",
    retryable: true,
  }
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export function createAnalysisBlameHandler(
  ports: AnalysisWorkflowPorts,
): Pick<WorkflowHandlerMap<"analysis.blame">, "analysis.blame"> {
  return {
    "analysis.blame": async (
      input: AnalysisBlameInput,
      options?: WorkflowCallOptions<AnalysisProgress, DiagnosticOutput>,
    ): Promise<BlameResult> => {
      try {
        const raw = input as AnalysisBlameInput & Record<string, unknown>
        if ("rosterContext" in raw) {
          throw validationError(
            "Blame analysis must not carry roster context.",
            "rosterContext",
          )
        }
        if ("analysisSource" in raw) {
          throw validationError(
            "Blame analysis must not carry analysis source enrichment.",
            "analysisSource",
          )
        }

        // Phase 1: Validate config
        throwIfAborted(options?.signal)
        const validation = validateAnalysisBlameConfig(input.config)
        if (!validation.ok) {
          throw createValidationAppError(
            "Blame config validation failed.",
            validation.issues,
          )
        }
        const config = validation.value
        const matcherValidation = createCompiledAnalysisMatchers(config)
        if (!matcherValidation.ok) {
          throw createValidationAppError(
            "Blame pattern validation failed.",
            matcherValidation.issues,
          )
        }
        const matchers = matcherValidation.value

        const repoRoot = resolveAnalysisRepoRoot(input)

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
        const commitOid = await verifySnapshotCommitOid(
          ports.gitCommand,
          repoRoot,
          input.snapshotCommitOid,
          options?.signal,
        )

        const targets = buildBlameTargets(input.files, config, matchers)

        if (targets.length === 0) {
          return {
            fileBlames: [],
            authorSummaries: [],
            fileSummaries: [],
          }
        }

        options?.onProgress?.({
          phase: "init",
          label: "Preparing blame analysis.",
          processedFiles: 0,
          totalFiles: targets.length,
        })

        // Phase 2: Per-file blame with bounded concurrency
        options?.onProgress?.({
          phase: "blame",
          label: "Running per-file blame.",
          processedFiles: 0,
          totalFiles: targets.length,
        })

        let processedFiles = 0

        // Live partial author-line tally streamed via progress so the UI can
        // update Lines of Code while blame is still running. Identities are
        // resolved against the repository author list baseline; a missing
        // author fails the run immediately. Emission cadence is governed by
        // PARTIAL_AUTHOR_LINES_EMIT_INTERVAL_MS — emitting on every file
        // produced enough cross-IPC + React work to roughly double total
        // blame time for large cohorts.
        const personDb = input.personDbBaseline
        const personById = new Map(
          personDb.persons.map((person) => [person.id, person]),
        )
        const resolvePersonId = (name: string, email: string): string => {
          const personId = personDb.identityIndex.get(
            buildPersonDbIdentityKey(name, email),
          )
          if (personId === undefined || !personById.has(personId)) {
            throw unknownBlameAuthorError(name, email)
          }
          return personId
        }
        const excludedPersonIds = getExcludedPersonIds(personDb, matchers)
        const partialLinesByPerson = new Map<string, number>()
        let lastPartialEmitMs = 0
        let partialsDirty = false
        const buildPartialAuthorLines = () =>
          [...partialLinesByPerson.entries()].map(([personId, lines]) => ({
            personId,
            lines,
          }))

        const rawBlames = await mapConcurrent(
          targets,
          async ({ repoPath, displayPath }) => {
            throwIfAborted(options?.signal)

            const result = await ports.gitCommand.run({
              args: buildBlameArgs(commitOid, repoPath, config),
              cwd: repoRoot,
              signal: options?.signal,
            })

            if (result.exitCode !== 0) {
              throw {
                type: "provider",
                message: `git blame failed for '${repoPath}': ${result.stderr.trim()}`,
                provider: "git",
                operation: "blame",
                retryable: false,
              } satisfies AppError
            }

            const parsed = parseBlameOutput(displayPath, result.stdout)
            for (const line of parsed.lines) {
              const personId = resolvePersonId(
                line.authorName,
                line.authorEmail,
              )
              if (excludedPersonIds.has(personId)) continue
              partialLinesByPerson.set(
                personId,
                (partialLinesByPerson.get(personId) ?? 0) + 1,
              )
              partialsDirty = true
            }

            processedFiles++
            const nowMs = Date.now()
            const isFinalFile = processedFiles === targets.length
            const includePartial =
              partialsDirty &&
              (isFinalFile ||
                nowMs - lastPartialEmitMs >=
                  PARTIAL_AUTHOR_LINES_EMIT_INTERVAL_MS)
            if (includePartial) {
              lastPartialEmitMs = nowMs
              partialsDirty = false
            }
            options?.onProgress?.({
              phase: "blame",
              label: "Running per-file blame.",
              processedFiles,
              totalFiles: targets.length,
              currentFile: displayPath,
              partialAuthorLines: includePartial
                ? buildPartialAuthorLines()
                : undefined,
            })

            return parsed
          },
          config.maxConcurrency ?? 1,
        )

        throwIfAborted(options?.signal)

        const fileBlames: BlameResult["fileBlames"] = []
        const fileSummaries: BlameFileSummary[] = []
        const authorLinesByPerson = new Map<string, number>()
        let totalLines = 0

        for (const { path, lines: candidates } of rawBlames) {
          const lines: BlameLine[] = []
          const excludedLines: Pick<BlameLine, "lineNumber" | "content">[] = []
          const authorLines = new Map<string, number>()
          for (const line of candidates) {
            const personId = resolvePersonId(line.authorName, line.authorEmail)
            if (excludedPersonIds.has(personId)) {
              excludedLines.push({
                lineNumber: line.lineNumber,
                content: line.content,
              })
              continue
            }
            lines.push(line)
            authorLines.set(personId, (authorLines.get(personId) ?? 0) + 1)
            authorLinesByPerson.set(
              personId,
              (authorLinesByPerson.get(personId) ?? 0) + 1,
            )
          }
          totalLines += lines.length
          fileBlames.push({
            path,
            lines,
            excludedLines: lines.length === 0 ? [] : excludedLines,
          })
          fileSummaries.push({ path, lines: lines.length, authorLines })
        }

        const authorSummaries: BlameAuthorSummary[] = [
          ...authorLinesByPerson.entries(),
        ].map(([personId, lines]) => {
          const person = personById.get(personId)
          return {
            personId,
            canonicalName: person?.canonicalName ?? "",
            canonicalEmail: person?.canonicalEmail ?? "",
            lines,
            linesPercent: totalLines > 0 ? (100 * lines) / totalLines : 0,
          }
        })

        options?.onProgress?.({
          phase: "done",
          label: "Blame analysis complete.",
          processedFiles: targets.length,
          totalFiles: targets.length,
        })

        return {
          fileBlames,
          authorSummaries,
          fileSummaries,
        }
      } catch (error) {
        if (typeof error === "object" && error !== null && "type" in error) {
          throw error
        }
        throw normalizeProviderError(error, "git", "analysis.blame")
      }
    },
  }
}
