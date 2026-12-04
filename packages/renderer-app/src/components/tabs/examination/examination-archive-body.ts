import type {
  ExaminationLookupQuestionSummariesInput,
  ExaminationLookupQuestionSummariesResult,
  ExaminationLookupQuestionsInput,
  ExaminationLookupQuestionsResult,
} from "@repo-edu/application-contract"
import type { RendererHost } from "@repo-edu/renderer-host-contract"
import type { SessionOperationScope } from "../../../session/session-operations.js"
import { useExaminationStore } from "../../../stores/examination-store.js"
import { getErrorMessage } from "../../../utils/error-message.js"
import {
  type AddToast,
  applyLookupPublication,
  applySummaryPublication,
  type ExaminationLookupContext,
} from "./examination-lookup-body.js"
import type { SourceIdentity } from "./source.js"

/** The displayed source an archive import refreshes once the import lands. */
type ExaminationArchiveImportTarget = {
  readLookupInput: () => ExaminationLookupQuestionsInput | null
  summaryInput: ExaminationLookupQuestionSummariesInput | null
  sourceSessionKey: string | null
  sourceIdentity: SourceIdentity | null
  sourceSummaryKey: string | null
  analysisSourceKey: ExaminationLookupContext["analysisSourceKey"]
}

export async function exportExaminationArchive(
  scope: SessionOperationScope,
  rendererHost: RendererHost,
  addToast: AddToast,
): Promise<void> {
  try {
    const saveTarget = await scope.direct("pickSaveTarget", () =>
      rendererHost.pickSaveTarget({
        suggestedName: `examinations-${formatDateStamp()}.json`,
        defaultFormat: "json",
      }),
    )
    if (!saveTarget) return
    const summary = await scope.run("examination.archive.export", saveTarget)
    addToast(
      `Exported ${summary.recordCount} examination record${summary.recordCount === 1 ? "" : "s"}.`,
      { tone: "success" },
    )
  } catch (error) {
    addToast(`Export failed: ${getErrorMessage(error)}`, {
      tone: "error",
    })
  }
}

export async function importExaminationArchive(
  scope: SessionOperationScope,
  rendererHost: RendererHost,
  target: ExaminationArchiveImportTarget,
  addToast: AddToast,
): Promise<void> {
  const {
    summaryInput,
    sourceSessionKey,
    sourceIdentity,
    sourceSummaryKey,
    analysisSourceKey,
  } = target
  try {
    const file = await scope.direct("pickUserFile", () =>
      rendererHost.pickUserFile({ acceptFormats: ["json"] }),
    )
    if (!file) return
    const lookupInput = target.readLookupInput()
    const summary = await scope.run("examination.archive.import", file, {
      settlementInput: {
        summaries: summaryInput ?? { subjects: [] },
        questions: lookupInput === null ? [] : [lookupInput],
      },
      applyAuthoritative(values) {
        useExaminationStore.getState().archiveCatalogChanged()
        if (
          lookupInput !== null &&
          sourceSessionKey !== null &&
          sourceIdentity !== null
        ) {
          const result = values.questions[0]
          const started = useExaminationStore
            .getState()
            .startLookup(sourceSessionKey)
          if (!result || !started)
            throw new Error(
              "The archive lookup publication has no active owner.",
            )
          applyLookupPublication(
            structuredClone(result) as ExaminationLookupQuestionsResult,
            sourceSessionKey,
            sourceIdentity,
            analysisSourceKey,
            started,
          )
        }
        if (summaryInput !== null && sourceSummaryKey !== null) {
          const started = useExaminationStore
            .getState()
            .startSourceSummaryLookup(sourceSummaryKey)
          if (!started)
            throw new Error(
              "The archive summary publication has no active owner.",
            )
          applySummaryPublication(
            structuredClone(
              values.questionSummaries,
            ) as ExaminationLookupQuestionSummariesResult,
            sourceSummaryKey,
            started,
          )
        }
      },
    })
    addToast(
      `Imported: ${summary.inserted} new, ${summary.updated} updated, ${summary.skipped} skipped${summary.rejected > 0 ? `, ${summary.rejected} rejected` : ""}.`,
      { tone: "success" },
    )
  } catch (error) {
    addToast(`Import failed: ${getErrorMessage(error)}`, {
      tone: "error",
    })
  }
}

function formatDateStamp(): string {
  const date = new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}${month}${day}`
}
