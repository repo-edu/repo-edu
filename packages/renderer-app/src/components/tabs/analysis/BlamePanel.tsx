import { EmptyState } from "@repo-edu/ui"
import { BlameTab } from "./BlameTab.js"
import { useEffectiveBlameFile } from "./use-effective-blame-file.js"

export function BlamePanel() {
  const effectiveBlameFile = useEffectiveBlameFile()

  return (
    <div className="flex h-full min-h-0 flex-col">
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
