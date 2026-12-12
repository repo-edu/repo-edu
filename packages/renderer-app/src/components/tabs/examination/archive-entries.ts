import type { ExaminationGenerateQuestionsResult } from "@repo-edu/application-contract"
import { serializeExaminationArchiveStorageKey } from "@repo-edu/application-contract"
import type { ExaminationEntry } from "../../../stores/examination-store-types.js"
import type { AvailableArchiveEntry } from "./types.js"

export function toAvailableArchiveEntry(
  result: ExaminationGenerateQuestionsResult,
): AvailableArchiveEntry {
  return {
    key: serializeExaminationArchiveStorageKey(result.key),
    questionCount: result.archivedProvenance.questionCount,
    model: result.archivedProvenance.model,
    effort: result.archivedProvenance.effort,
    entry: toExaminationEntry(result),
  }
}

function toExaminationEntry(
  result: ExaminationGenerateQuestionsResult,
): ExaminationEntry {
  return {
    status: "loaded",
    questions: result.questions,
    errorMessage: null,
    generatedAt: new Date(result.archivedProvenance.createdAtMs).toISOString(),
    sourceReferences: result.sourceReferences,
    partialQuestionCount:
      result.requestedQuestionCount > result.archivedProvenance.questionCount
        ? {
            requested: result.requestedQuestionCount,
            accepted: result.archivedProvenance.questionCount,
          }
        : null,
    generationProgressLabel: null,
    streamedResponseCharacterCount: 0,
  }
}
