import { EmptyState } from "@repo-edu/ui"
import { useAnalysisBlameStatus } from "../../../analysis/analysis-contexts.js"
import { BlameTab } from "./BlameTab.js"
import { useEffectiveBlameFile } from "./use-effective-blame-file.js"

export function BlamePanel() {
  const { blameErrorMessage } = useAnalysisBlameStatus()
  const effectiveBlameFile = useEffectiveBlameFile()

  return (
    <div className="flex h-full min-h-0 flex-col">
      {blameErrorMessage && (
        <div className="border-b border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {blameErrorMessage}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-auto">
        {effectiveBlameFile ? (
          <BlameTab filePath={effectiveBlameFile} />
        ) : (
          <div className="flex h-full items-center justify-center">
            <EmptyState message="Select a file in the sidebar." />
          </div>
        )}
      </div>
    </div>
  )
}
