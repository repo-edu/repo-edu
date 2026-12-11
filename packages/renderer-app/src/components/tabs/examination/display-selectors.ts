import type { LlmProviderKind } from "@repo-edu/domain/connection"
import { getSpecByCode } from "@repo-edu/integrations-llm-catalog"
import type { LlmEffort } from "@repo-edu/integrations-llm-contract"
import type {
  ExaminationDisplayedEntryState,
  ExaminationEntry,
} from "../../../stores/examination-store-types.js"
import { formatSpecLabel, PROVIDER_LABEL } from "./llm-models.js"
import type { AvailableArchiveEntry } from "./types.js"

export type ExaminationLiveSelection = {
  modelCode: string | null
  effort: LlmEffort | null
  connections: readonly { provider: LlmProviderKind }[]
}

export type ExaminationDisplaySelection = {
  entry: ExaminationEntry | null
  archiveEntry: AvailableArchiveEntry | null
  displayEntry: ExaminationEntry | null
  isLoading: boolean
  hasDisplayResults: boolean
  hasPartialQuestions: boolean
  canRegenerate: boolean
  regenerateBlocker: string | null
  canToggleAnswers: boolean
  canCopyMarkdown: boolean
}

export function selectExaminationDisplay(params: {
  displayedState: ExaminationDisplayedEntryState
  entriesByKey: ReadonlyMap<string, ExaminationEntry>
  archiveEntries: readonly AvailableArchiveEntry[]
  blocker: string | null
  liveSelection?: ExaminationLiveSelection
}): ExaminationDisplaySelection {
  const entryKey =
    params.displayedState.kind === "idle"
      ? null
      : params.displayedState.entryKey
  const entry =
    entryKey === null ? null : (params.entriesByKey.get(entryKey) ?? null)
  const archiveEntry =
    entryKey === null
      ? null
      : (params.archiveEntries.find(
          (candidate) => candidate.key === entryKey,
        ) ?? null)
  const isLoading = entry?.status === "loading"
  const hasPartialQuestions =
    isLoading && entry !== null && entry.questions.length > 0
  const displayEntry =
    hasPartialQuestions && entry !== null
      ? entry
      : (archiveEntry?.entry ?? (entry?.status === "loaded" ? entry : null))
  const hasDisplayResults =
    displayEntry !== null && displayEntry.questions.length > 0
  const regenerateBlocker = resolveRegenerateBlocker({
    displayEntry,
    archiveEntry,
    blocker: params.blocker,
    isLoading,
    liveSelection: params.liveSelection,
  })
  return {
    entry,
    archiveEntry,
    displayEntry,
    isLoading,
    hasDisplayResults,
    hasPartialQuestions,
    canRegenerate:
      !isLoading &&
      displayEntry?.status === "loaded" &&
      params.blocker === null &&
      regenerateBlocker === null,
    regenerateBlocker,
    canToggleAnswers: hasDisplayResults,
    canCopyMarkdown: displayEntry?.status === "loaded",
  }
}

function resolveRegenerateBlocker(params: {
  displayEntry: ExaminationEntry | null
  archiveEntry: AvailableArchiveEntry | null
  blocker: string | null
  isLoading: boolean
  liveSelection?: ExaminationLiveSelection
}): string | null {
  if (
    params.isLoading ||
    params.blocker !== null ||
    params.displayEntry?.status !== "loaded" ||
    params.liveSelection === undefined
  ) {
    return null
  }
  const displayedModel =
    params.displayEntry.archivedModel ?? params.archiveEntry?.model ?? null
  const displayedEffort =
    params.displayEntry.archivedEffort ?? params.archiveEntry?.effort ?? null
  if (
    displayedModel === params.liveSelection.modelCode &&
    displayedEffort === params.liveSelection.effort
  ) {
    return null
  }
  const displayedSpec =
    displayedModel === null ? null : (getSpecByCode(displayedModel) ?? null)
  if (displayedSpec === null || displayedSpec.effort !== displayedEffort) {
    return "The selected model does not match this archived set."
  }
  const hasProviderConnection = params.liveSelection.connections.some(
    (connection) => connection.provider === displayedSpec.provider,
  )
  if (!hasProviderConnection) {
    return `Configure a ${PROVIDER_LABEL[displayedSpec.provider]} connection in Settings to regenerate this set.`
  }
  return `Select ${formatSpecLabel(displayedSpec)} to regenerate this set.`
}
