import type {
  DiagnosticOutput,
  ExaminationLookupQuestionSummariesResult,
  ExaminationLookupQuestionsInput,
  ExaminationLookupQuestionsResult,
  MilestoneProgress,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import { throwIfAborted } from "../workflow-helpers.js"
import {
  admitRecordForCurrentContext,
  createPrivacyWarningEmitter,
  isRecordCurrentPromptTemplate,
  resolveArchiveContext,
  toResult,
} from "./archive-results.js"
import {
  validateLookupInput,
  validateLookupSummariesInput,
} from "./input-validation.js"
import type { ExaminationWorkflowPorts } from "./ports.js"
import { prepareExaminationProviderExcerpts } from "./provider-excerpts.js"

export function createLookupQuestionHandlers(
  ports: ExaminationWorkflowPorts,
): Pick<
  WorkflowHandlerMap<
    "examination.lookupQuestions" | "examination.lookupQuestionSummaries"
  >,
  "examination.lookupQuestions" | "examination.lookupQuestionSummaries"
> {
  return {
    "examination.lookupQuestions": async (
      input: ExaminationLookupQuestionsInput,
      options?: WorkflowCallOptions<MilestoneProgress, DiagnosticOutput>,
    ): Promise<ExaminationLookupQuestionsResult> => {
      validateLookupInput(input)
      const emitPrivacyWarnings = createPrivacyWarningEmitter((message) =>
        options?.onOutput?.({ channel: "warn", message }),
      )

      throwIfAborted(options?.signal)
      options?.onProgress?.({
        step: 1,
        totalSteps: 2,
        label: "Preparing redacted excerpts.",
      })

      const prepared = await prepareExaminationProviderExcerpts({
        excerpts: input.excerpts,
        excerptFileSources: input.excerptFileSources,
        localIdentityContext: input.localIdentityContext,
        tokenizer: ports.tokenizer,
        questionCount: input.questionCount,
      })
      const { archiveKey } = resolveArchiveContext(
        input,
        prepared.providerPayloadFingerprint,
        prepared.privacyContext,
      )

      throwIfAborted(options?.signal)
      options?.onProgress?.({
        step: 2,
        totalSteps: 2,
        label: "Checking archived questions.",
      })

      const exact = ports.archive.get(archiveKey)
      const exactAdmission =
        exact === undefined
          ? null
          : admitRecordForCurrentContext(exact, prepared.privacyContext)
      const availableSets = ports.archive
        .listForExcerpts({
          personId: archiveKey.personId,
          contentScopeId: archiveKey.contentScopeId,
          providerPayloadFingerprint: archiveKey.providerPayloadFingerprint,
        })
        .flatMap((record) => {
          if (!isRecordCurrentPromptTemplate(record)) return []
          const admission = admitRecordForCurrentContext(
            record,
            prepared.privacyContext,
          )
          if (!admission.ok) return []
          emitPrivacyWarnings(admission.warnings)
          return [
            toResult(record, {
              fromArchive: true,
              sourceReferences: prepared.sourceReferences,
              requestedQuestionCount: record.provenance.questionCount,
            }),
          ]
        })
      if (exactAdmission?.ok) emitPrivacyWarnings(exactAdmission.warnings)
      return {
        requestedKey: archiveKey,
        sourceReferences: prepared.sourceReferences,
        exact:
          exact === undefined || exactAdmission === null || !exactAdmission.ok
            ? null
            : toResult(exact, {
                fromArchive: true,
                sourceReferences: prepared.sourceReferences,
                requestedQuestionCount: input.questionCount,
              }),
        availableSets,
      }
    },
    "examination.lookupQuestionSummaries": async (
      input,
      options?: WorkflowCallOptions<MilestoneProgress, DiagnosticOutput>,
    ): Promise<ExaminationLookupQuestionSummariesResult> => {
      validateLookupSummariesInput(input)

      const summaries: ExaminationLookupQuestionSummariesResult["summaries"] =
        []
      let step = 0
      const totalSteps = Math.max(input.subjects.length, 1)
      for (const subject of input.subjects) {
        throwIfAborted(options?.signal)
        step += 1
        options?.onProgress?.({
          step,
          totalSteps,
          label: "Checking archived question summaries.",
        })

        const prepared = await prepareExaminationProviderExcerpts({
          excerpts: subject.excerpts,
          excerptFileSources: subject.excerptFileSources,
          localIdentityContext: subject.localIdentityContext,
          tokenizer: ports.tokenizer,
          questionCount: 1,
        })
        const sets = ports.archive
          .listForExcerpts({
            personId: subject.personId,
            contentScopeId: subject.contentScopeId,
            providerPayloadFingerprint: prepared.providerPayloadFingerprint,
          })
          .flatMap((record) => {
            if (!isRecordCurrentPromptTemplate(record)) return []
            const admission = admitRecordForCurrentContext(
              record,
              prepared.privacyContext,
            )
            return admission.ok
              ? [{ key: record.key, provenance: record.provenance }]
              : []
          })
        summaries.push({ subjectId: subject.subjectId, sets })
      }
      return { summaries }
    },
  }
}
