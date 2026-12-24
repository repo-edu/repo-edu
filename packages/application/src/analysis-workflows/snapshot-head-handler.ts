import type {
  AnalysisResolveSnapshotHeadInput,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import { normalizeProviderError, throwIfAborted } from "../workflow-helpers.js"
import { createAnalysisGitReader } from "./git-reader.js"
import type { AnalysisWorkflowPorts } from "./ports.js"
import { resolveAnalysisRepoRoot } from "./repo-root.js"
import { resolveSnapshotHead } from "./snapshot-engine.js"

export function createAnalysisSnapshotHeadHandler(
  ports: AnalysisWorkflowPorts,
): Pick<
  WorkflowHandlerMap<"analysis.resolveSnapshotHead">,
  "analysis.resolveSnapshotHead"
> {
  return {
    "analysis.resolveSnapshotHead": async (
      input: AnalysisResolveSnapshotHeadInput,
      options?: WorkflowCallOptions<never, never>,
    ): Promise<string> => {
      try {
        throwIfAborted(options?.signal)
        const repoRoot = resolveAnalysisRepoRoot(input)
        const gitReader = createAnalysisGitReader(ports.gitCommand, repoRoot)

        throwIfAborted(options?.signal)
        await gitReader.ensureRepositoryTop(options?.signal)

        throwIfAborted(options?.signal)
        return await resolveSnapshotHead(
          gitReader,
          input.asOfCommit,
          input.until,
          options?.signal,
        )
      } catch (error) {
        if (typeof error === "object" && error !== null && "type" in error) {
          throw error
        }
        throw normalizeProviderError(
          error,
          "git",
          "analysis.resolveSnapshotHead",
        )
      }
    },
  }
}
