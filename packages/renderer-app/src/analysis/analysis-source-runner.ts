import type { WorkflowInput } from "@repo-edu/application-contract"
import type {
  AnalysisBlameConfig,
  AnalysisConfig,
  AnalysisRosterContext,
  BlameResult,
} from "@repo-edu/domain/analysis"
import type { QueryClient } from "@tanstack/react-query"
import { nanoid } from "nanoid"
import type {
  SessionOperationGateway,
  SessionOperationScope,
} from "../session/session-operations.js"
import { scopedSessionQueryOptions } from "../session/session-query.js"
import type { SessionStart } from "../session/session-start.js"
import {
  type AnalysisSourceKeyParts,
  analysisQueryKeys,
  analysisResultScopeKey,
  type BlameQueryIdentity,
  blameResultScopeKey,
  buildAnalysisQueryIdentity,
  buildBlameQueryIdentity,
} from "./analysis-query-keys.js"
import { useAnalysisTransientStore } from "./analysis-transient-store.js"

type AnalysisSourceInput = {
  source: AnalysisSourceKeyParts
  config: AnalysisConfig
  rosterContext: AnalysisRosterContext | undefined
  kind: "course" | "folder"
  repoParallelism: number
}

/** Owns every snapshot, analysis and blame fetch for one source and input set.
 * Selected-repository queries only observe the cache this body fills. */
export class AnalysisSourceRunner {
  constructor(
    private readonly operations: SessionOperationGateway,
    private readonly queryClient: QueryClient,
    private readonly input: AnalysisSourceInput,
  ) {}

  /** One body analyses the requested repositories and the selected repository's
   * line authorship. It keeps its turn until completion or an explicit stop;
   * later runs reuse matching cached results. */
  async run(
    start: SessionStart,
    repoPaths: readonly string[],
    selectedRepoPath: string | null,
    blameConfig: AnalysisBlameConfig | null,
  ): Promise<void> {
    if (repoPaths.length === 0) return
    // Start the selected repository first within the same parallel limit.
    const ordered =
      selectedRepoPath === null
        ? repoPaths
        : [
            selectedRepoPath,
            ...repoPaths.filter((path) => path !== selectedRepoPath),
          ]
    await this.operations.execute(start, "analysis.run", async (scope) => {
      await Promise.all(
        ordered.flatMap((repoPath) => [
          this.queryClient.invalidateQueries({
            queryKey: this.snapshotHeadQueryKey(repoPath),
            exact: true,
            refetchType: "none",
          }),
          this.queryClient.invalidateQueries({
            queryKey: this.repositoryAuthorsQueryKey(repoPath),
            exact: true,
            refetchType: "none",
          }),
        ]),
      )
      let nextIndex = 0
      const worker = async () => {
        while (!scope.signal.aborted && nextIndex < ordered.length) {
          try {
            const repoPath = ordered[nextIndex++]
            await this.fetchRepo(
              scope,
              repoPath,
              repoPath === selectedRepoPath ? blameConfig : null,
            )
          } catch {
            // Query publishes each repository's failure to its observers.
          }
        }
      }
      await Promise.all(
        Array.from(
          {
            length: Math.max(
              1,
              Math.min(this.input.repoParallelism, ordered.length),
            ),
          },
          worker,
        ),
      )
    })
  }

  private async fetchBlame(
    scope: SessionOperationScope,
    identity: BlameQueryIdentity,
    input: WorkflowInput<"analysis.blame">,
  ): Promise<BlameResult> {
    return await this.queryClient.fetchQuery({
      queryKey: analysisQueryKeys.blame(identity),
      ...scopedSessionQueryOptions(scope, async () => {
        const requestKey = blameResultScopeKey(identity)
        const requestId = nanoid()
        useAnalysisTransientStore.getState().startBlame(requestKey, requestId)
        try {
          return await scope.run("analysis.blame", input, {
            onProgress: (progress) => {
              const transient = useAnalysisTransientStore.getState()
              transient.setBlameProgress(requestKey, requestId, progress)
              if (progress.partialAuthorLines) {
                transient.setBlamePartialAuthorLines(
                  requestKey,
                  requestId,
                  new Map(
                    progress.partialAuthorLines.map((entry) => [
                      entry.personId,
                      entry.lines,
                    ]),
                  ),
                )
              }
            },
          })
        } finally {
          useAnalysisTransientStore
            .getState()
            .finishBlame(requestKey, requestId)
        }
      }),
    })
  }

  private async fetchRepo(
    scope: SessionOperationScope,
    repoPath: string,
    blameConfig: AnalysisBlameConfig | null,
  ): Promise<void> {
    const { source, config, rosterContext, kind } = this.input
    const snapshotCommitOid = await this.queryClient.fetchQuery({
      queryKey: this.snapshotHeadQueryKey(repoPath),
      ...scopedSessionQueryOptions(scope, () =>
        scope.run("analysis.resolveSnapshotHead", {
          repositoryAbsolutePath: repoPath,
          until: config.until,
        }),
      ),
    })
    const repositoryAuthors = await this.queryClient.fetchQuery({
      queryKey: this.repositoryAuthorsQueryKey(repoPath),
      ...scopedSessionQueryOptions(scope, () =>
        scope.run("analysis.readRepositoryAuthors", {
          repositoryAbsolutePath: repoPath,
          snapshotCommitOid,
        }),
      ),
    })
    const identity = buildAnalysisQueryIdentity({
      source,
      repoPath,
      snapshotCommitOid,
      authorsChecksum: repositoryAuthors.checksum,
      config,
      rosterContext,
    })
    const requestKey = analysisResultScopeKey(identity)
    const result = await this.queryClient.fetchQuery({
      queryKey: analysisQueryKeys.result(identity),
      ...scopedSessionQueryOptions(scope, async () => {
        const requestId = nanoid()
        useAnalysisTransientStore
          .getState()
          .startAnalysis(requestKey, requestId)
        try {
          return await scope.run(
            "analysis.run",
            {
              repositoryAbsolutePath: repoPath,
              config,
              personDbBaseline: repositoryAuthors.personDbBaseline,
              snapshotCommitOid,
              analysisSource:
                kind === "course"
                  ? {
                      kind: "course",
                      ...(rosterContext ? { rosterContext } : {}),
                    }
                  : { kind: "folder" },
            },
            {
              onProgress: (progress) => {
                useAnalysisTransientStore
                  .getState()
                  .setAnalysisProgress(requestKey, requestId, progress)
              },
            },
          )
        } finally {
          useAnalysisTransientStore
            .getState()
            .finishAnalysis(requestKey, requestId)
        }
      }),
    })
    if (blameConfig === null || result.fileStats.length === 0) return
    await this.fetchBlame(
      scope,
      buildBlameQueryIdentity({
        source,
        repoPath,
        analysis: identity,
        config: blameConfig,
      }),
      {
        repositoryAbsolutePath: repoPath,
        config: blameConfig,
        personDbBaseline: result.personDbBaseline,
        files: result.fileStats
          .map((file) => file.path)
          .sort((left, right) => left.localeCompare(right)),
        snapshotCommitOid,
      },
    )
  }

  private snapshotHeadQueryKey(repoPath: string) {
    return analysisQueryKeys.snapshotHead({
      source: this.input.source,
      repoPath,
      until: this.input.config.until ?? null,
    })
  }

  private repositoryAuthorsQueryKey(repoPath: string) {
    return analysisQueryKeys.repositoryAuthors({
      source: this.input.source,
      repoPath,
    })
  }
}
