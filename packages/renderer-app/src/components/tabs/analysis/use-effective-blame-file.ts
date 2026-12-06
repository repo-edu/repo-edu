import { useMemo } from "react"
import {
  useAnalysisBlameResult,
  useAnalysisFileView,
  useAnalysisSelection,
} from "../../../analysis/analysis-contexts.js"
import { selectEffectiveBlameFile } from "../../../analysis/analysis-view-models.js"
import {
  selectActiveBlameFileForScope,
  useAnalysisStore,
} from "../../../stores/analysis-store.js"

export function useEffectiveBlameFile(): string | null {
  const { analysisScopeKey } = useAnalysisSelection()
  const { mergedFileStats } = useAnalysisFileView()
  const { blameResult } = useAnalysisBlameResult()
  const storedPath = useAnalysisStore((s) =>
    selectActiveBlameFileForScope(s, analysisScopeKey),
  )
  const hasBlame = blameResult !== null

  return useMemo(
    () =>
      selectEffectiveBlameFile({
        storedPath,
        mergedFileStats,
        hasBlame,
      }),
    [storedPath, mergedFileStats, hasBlame],
  )
}
