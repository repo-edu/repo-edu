import type {
  CommandFailure,
  ExaminationArchivedProvenance,
  ExaminationArchiveRecord,
  ExaminationGenerateOutput,
  ExaminationGenerateQuestionsInput,
  ExaminationGenerateQuestionsResult,
  MilestoneProgress,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import { CommandOutcomeError, isAppError } from "@repo-edu/application-contract"
import type { LlmUsage } from "@repo-edu/host-runtime-contract"
import {
  commandCompletedFailure,
  commandPreparation,
  commandThrowIfAborted,
  commandValidationError as createValidationAppError,
} from "../command-outcomes.js"
import {
  normalizeLlmProviderError,
  rethrowLlmOutcome,
} from "../llm-error-normalization.js"
import {
  admitRecordForCurrentContext,
  archiveStoppedQuestions,
  assertOutputAllowedForCurrentContext,
  assertRecordAllowedForPrivacy,
  createPrivacyWarningEmitter,
  putSupersedingArchiveRecord,
  resolveArchiveContext,
  toResult,
} from "./archive-results.js"
import { validateGenerateInput } from "./input-validation.js"
import { llmRuntimeConfigFromConnection } from "./model-resolution.js"
import type { ExaminationWorkflowPorts } from "./ports.js"
import {
  assertExaminationPromptPrivacy,
  prepareExaminationPromptSeedQuestions,
} from "./privacy-policy.js"
import {
  buildExaminationPrompt,
  EXAMINATION_PROMPT_TEMPLATE_VERSION,
} from "./prompt-builder.js"
import { prepareExaminationProviderExcerpts } from "./provider-excerpts.js"
import { createLookupQuestionHandlers } from "./question-lookup.js"
import {
  buildPromptSourceLineRanges,
  maybeEmitPartial,
  normalizeQuestionAnchors,
  type PartialQuestionEmissionState,
  parseQuestions,
} from "./question-parser.js"
import { createPrepareSubmissionSourceHandler } from "./submission-source.js"

type ExaminationWorkflowId =
  | "examination.generateQuestions"
  | "examination.lookupQuestions"
  | "examination.prepareSubmissionSource"
  | "examination.lookupQuestionSummaries"

/** The run ended with its final event, so a reply that fails a check is a
 * known failed completion without a result. */
function checkFinishedReply<T>(check: () => T): T {
  try {
    return check()
  } catch (error) {
    if (
      isAppError(error) &&
      (error.type === "provider" || error.type === "validation")
    )
      throw commandCompletedFailure(error)
    throw error
  }
}

function createGenerateQuestionsHandler(
  ports: ExaminationWorkflowPorts,
): Pick<
  WorkflowHandlerMap<"examination.generateQuestions">,
  "examination.generateQuestions"
> {
  return {
    "examination.generateQuestions": async (
      input: ExaminationGenerateQuestionsInput,
      options?: WorkflowCallOptions<
        MilestoneProgress,
        ExaminationGenerateOutput
      >,
    ): Promise<ExaminationGenerateQuestionsResult> => {
      await commandPreparation(() => validateGenerateInput(input))
      const emitPrivacyWarnings = createPrivacyWarningEmitter((message) =>
        options?.onOutput?.({ kind: "warn", message }),
      )

      commandThrowIfAborted(options?.signal)
      options?.onProgress?.({
        step: 1,
        totalSteps: 3,
        label: "Preparing redacted excerpts.",
      })

      const prepared = await commandPreparation(() =>
        prepareExaminationProviderExcerpts({
          excerpts: input.excerpts,
          excerptFileSources: input.excerptFileSources,
          localIdentityContext: input.localIdentityContext,
          tokenizer: ports.tokenizer,
          questionCount: input.questionCount,
        }),
      )
      const { archiveKey, resolution } = await commandPreparation(() =>
        resolveArchiveContext(
          input,
          prepared.providerPayloadFingerprint,
          prepared.privacyContext,
        ),
      )
      const sourceLineRanges = buildPromptSourceLineRanges(
        prepared.promptPayload.excerpts,
      )
      const seedQuestions =
        input.seedQuestions === undefined
          ? []
          : normalizeQuestionAnchors(input.seedQuestions, sourceLineRanges)
      emitPrivacyWarnings(
        assertOutputAllowedForCurrentContext(
          seedQuestions,
          prepared.privacyContext,
        ),
      )
      const promptSeedQuestions = prepareExaminationPromptSeedQuestions({
        questions: seedQuestions,
        context: prepared.privacyContext,
      })
      const requestedGeneratedQuestionCount =
        input.questionCount - seedQuestions.length

      if (!input.regenerate) {
        const hit = ports.archive.get(archiveKey)
        const admission =
          hit === undefined
            ? null
            : admitRecordForCurrentContext(hit, prepared.privacyContext)
        if (hit !== undefined && admission?.ok) {
          emitPrivacyWarnings(admission.warnings)
          options?.onProgress?.({
            step: 3,
            totalSteps: 3,
            label: "Returning archived questions.",
          })
          return toResult(hit, {
            fromArchive: true,
            sourceReferences: prepared.sourceReferences,
            requestedQuestionCount: input.questionCount,
          })
        }
      }

      commandThrowIfAborted(options?.signal)
      options?.onProgress?.({
        step: 2,
        totalSteps: 3,
        label: "Building prompt.",
      })

      const prompt = buildExaminationPrompt(
        {
          ...prepared.promptPayload,
          questionCount: requestedGeneratedQuestionCount,
        },
        { seedQuestions: promptSeedQuestions },
      )
      try {
        assertExaminationPromptPrivacy({
          renderedPrompt: prompt,
          context: prepared.privacyContext,
        })
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Prompt redaction failed."
        throw createValidationAppError(message, [{ path: "prompt", message }])
      }

      commandThrowIfAborted(options?.signal)
      options?.onProgress?.({
        step: 3,
        totalSteps: 3,
        label: "Waiting for LLM response.",
      })

      const partialState: PartialQuestionEmissionState = {
        acceptedQuestions: seedQuestions,
        emittedQuestionCount: seedQuestions.length,
        warnedOverQuota: false,
      }
      const warnOverQuota = (actualCount: number): void => {
        if (partialState.warnedOverQuota) return
        partialState.warnedOverQuota = true
        options?.onOutput?.({
          kind: "warn",
          message:
            seedQuestions.length === 0
              ? `Provider returned ${actualCount} of ${input.questionCount} requested examination questions. Extra questions were ignored.`
              : `Provider returned ${actualCount} of ${requestedGeneratedQuestionCount} requested additional examination questions. Extra questions were ignored.`,
        })
      }
      let buffer = ""
      let finalUsage: LlmUsage | null = null
      // A reply the privacy check rejects while streaming stops the run
      // through the adapter, and the adapter's ending decides the outcome.
      const replyStop = new AbortController()
      let rejectedReply: CommandFailure | null = null

      try {
        const stream = ports.llm.stream({
          spec: {
            provider: resolution.spec.provider,
            family: resolution.spec.family,
            modelId: resolution.spec.modelId,
            effort: resolution.spec.effort,
          },
          prompt,
          runtimeConfig: llmRuntimeConfigFromConnection(resolution.connection),
          signal:
            options?.signal === undefined
              ? replyStop.signal
              : AbortSignal.any([options.signal, replyStop.signal]),
        })

        try {
          for await (const event of stream) {
            if (event.kind === "text-delta") {
              if (rejectedReply !== null) continue
              buffer += event.text
              options?.onOutput?.({
                kind: "stream-progress",
                streamedCharacterCount: buffer.length,
                activityLabel: "Receiving model response.",
              })
              try {
                maybeEmitPartial({
                  buffer,
                  emittedQuestionCount: partialState,
                  onOutput: options?.onOutput,
                  seedQuestions,
                  sourceLineRanges,
                  sourceReferences: prepared.sourceReferences,
                  requestedQuestionCount: requestedGeneratedQuestionCount,
                  onOverQuota: warnOverQuota,
                  assertOutputAllowed: (questions) => {
                    emitPrivacyWarnings(
                      assertOutputAllowedForCurrentContext(
                        questions,
                        prepared.privacyContext,
                      ),
                    )
                  },
                })
              } catch (error) {
                if (!isAppError(error) || error.type !== "validation")
                  throw error
                rejectedReply = error
                replyStop.abort()
              }
            } else if (event.kind === "activity") {
              options?.onOutput?.({
                kind: "stream-progress",
                streamedCharacterCount: buffer.length,
                activityLabel: "LLM is working.",
              })
            } else {
              finalUsage = event.usage
            }
          }
        } catch (error) {
          // Preserve an effect owner's outcome before considering local stop intent.
          rethrowLlmOutcome(error)
          // The adapter emits AbortError only before launch or after proven stop.
          // A category-only cancelled AppError supplies no such proof.
          const stopped =
            error instanceof DOMException && error.name === "AbortError"
          if (!stopped)
            throw normalizeLlmProviderError(
              error,
              "examination.generateQuestions",
            )
          // A plain stop would tell the teacher they had cancelled.
          if (rejectedReply !== null)
            throw commandCompletedFailure(rejectedReply)
          // The caller's abort is the one stop. A proven stop keeps the
          // questions accepted so far as the command's partial result.
          if (options?.signal?.aborted) {
            archiveStoppedQuestions({
              acceptedQuestions: partialState.acceptedQuestions,
              archiveKey,
              input,
              minimumAcceptedQuestionCount: seedQuestions.length,
              ports,
              resolution,
              sourceReferences: prepared.sourceReferences,
              privacyContext: prepared.privacyContext,
              onPrivacyWarnings: emitPrivacyWarnings,
            })
          }
          throw new CommandOutcomeError({
            disposition: "stopped",
            result: null,
          })
        }
      } catch (error) {
        throw normalizeLlmProviderError(error, "examination.generateQuestions")
      }

      // The stream ended, so the run is over and its outcome is known.
      if (finalUsage === null) {
        throw commandCompletedFailure({
          type: "effect",
          message: "LLM stream ended without a terminal usage event.",
        })
      }
      if (rejectedReply !== null) throw commandCompletedFailure(rejectedReply)

      const generatedQuestions = checkFinishedReply(() =>
        parseQuestions(
          buffer,
          requestedGeneratedQuestionCount,
          sourceLineRanges,
          { onOverQuota: warnOverQuota },
        ),
      )
      const questions = [...seedQuestions, ...generatedQuestions]
      emitPrivacyWarnings(
        checkFinishedReply(() =>
          assertOutputAllowedForCurrentContext(
            questions,
            prepared.privacyContext,
          ),
        ),
      )
      const acceptedQuestionCount = questions.length
      if (generatedQuestions.length < requestedGeneratedQuestionCount) {
        options?.onOutput?.({
          kind: "warn",
          message:
            seedQuestions.length === 0
              ? `Provider returned ${acceptedQuestionCount} of ${input.questionCount} requested examination questions. The partial set was stored under its actual question count.`
              : `Provider returned ${generatedQuestions.length} of ${requestedGeneratedQuestionCount} requested additional examination questions. The partial set was stored under its actual question count.`,
        })
      }
      const resultArchiveKey =
        acceptedQuestionCount === archiveKey.questionCount
          ? archiveKey
          : { ...archiveKey, questionCount: acceptedQuestionCount }

      const provenance: ExaminationArchivedProvenance = {
        model: resolution.code,
        effort: resolution.spec.effort,
        questionCount: acceptedQuestionCount,
        usage: finalUsage,
        createdAtMs: Date.now(),
        redactionPolicyVersion: prepared.privacyContext.redactionPolicyVersion,
        promptTemplateVersion: EXAMINATION_PROMPT_TEMPLATE_VERSION,
      }

      const record: ExaminationArchiveRecord = {
        key: resultArchiveKey,
        questions,
        provenance,
      }

      emitPrivacyWarnings(
        checkFinishedReply(() =>
          assertRecordAllowedForPrivacy(record, prepared.privacyContext),
        ),
      )
      putSupersedingArchiveRecord(ports.archive, record)

      return toResult(record, {
        fromArchive: false,
        sourceReferences: prepared.sourceReferences,
        requestedQuestionCount: input.questionCount,
      })
    },
  }
}

export function createExaminationWorkflowHandlers(
  ports: ExaminationWorkflowPorts,
): Pick<WorkflowHandlerMap<ExaminationWorkflowId>, ExaminationWorkflowId> {
  return {
    ...createPrepareSubmissionSourceHandler(ports),
    ...createGenerateQuestionsHandler(ports),
    ...createLookupQuestionHandlers(ports),
  }
}
