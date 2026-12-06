import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildExaminationGenerationContextFingerprint,
  type ExaminationArchiveRecord,
  type ExaminationLookupQuestionsInput,
} from "@repo-edu/application-contract"
import { prepareExaminationPrivacy } from "../examination-workflows/privacy-policy.js"
import { EXAMINATION_PROMPT_TEMPLATE_VERSION } from "../examination-workflows/prompt-builder.js"
import { bytes, handlers } from "./helpers/examination-workflow-harness.js"

const EXAMINATION_REDACTION_POLICY_VERSION = prepareExaminationPrivacy({
  sources: [],
  localIdentityContext: {
    names: [],
    emails: [],
    opaqueIdentifiers: [],
    gitUsernames: [],
  },
}).context.redactionPolicyVersion

function archivedQuestions(
  count: number,
): ExaminationArchiveRecord["questions"] {
  return Array.from({ length: count }, (_, index) => ({
    question: `Q${index + 1}?`,
    answer: `A${index + 1}.`,
    anchor: { sourceId: "E1", lineRange: { start: 1, end: 1 } },
  }))
}

describe("examination.lookupQuestionSummaries", () => {
  it("returns current-policy summaries across generation contexts", async () => {
    const { archive, handlers: workflowHandlers } = handlers({
      "src/main.ts": bytes("const answer = 42\n"),
    })
    const lookupInput: ExaminationLookupQuestionsInput = {
      personId: "p_1",
      contentScopeId: "a".repeat(40),
      localIdentityContext: {
        names: [],
        emails: [],
        opaqueIdentifiers: [],
        gitUsernames: [],
      },
      excerpts: [
        {
          filePath: "src/main.ts",
          startLine: 1,
          lines: ["const answer = 42"],
        },
      ],
      excerptFileSources: { "src/main.ts": "const answer = 42\n" },
      questionCount: 2,
      llmSettings: {
        llmConnections: [
          {
            id: "llm-1",
            name: "Claude",
            provider: "claude",
            authMode: "subscription",
            apiKey: "",
          },
        ],
        activeLlmConnectionId: "llm-1",
        examinationModelsByProvider: { claude: "22" },
      },
    }
    const lookup =
      await workflowHandlers["examination.lookupQuestions"](lookupInput)
    const baseRecord: ExaminationArchiveRecord = {
      key: lookup.requestedKey,
      questions: archivedQuestions(2),
      provenance: {
        model: "22",
        effort: "medium",
        questionCount: 2,
        usage: null,
        createdAtMs: 1,
        redactionPolicyVersion: EXAMINATION_REDACTION_POLICY_VERSION,
        promptTemplateVersion: EXAMINATION_PROMPT_TEMPLATE_VERSION,
      },
    }
    archive.put(baseRecord)
    archive.put({
      ...baseRecord,
      key: {
        ...baseRecord.key,
        questionCount: 4,
        generationContextFingerprint:
          buildExaminationGenerationContextFingerprint({
            model: "33",
            effort: "high",
            promptTemplateVersion: EXAMINATION_PROMPT_TEMPLATE_VERSION,
            redactionPolicyVersion: EXAMINATION_REDACTION_POLICY_VERSION,
          }),
      },
      questions: archivedQuestions(4),
      provenance: {
        ...baseRecord.provenance,
        model: "33",
        effort: "high",
        questionCount: 4,
      },
    })
    const stalePromptTemplateVersion = EXAMINATION_PROMPT_TEMPLATE_VERSION - 1
    archive.put({
      ...baseRecord,
      key: {
        ...baseRecord.key,
        questionCount: 6,
        generationContextFingerprint:
          buildExaminationGenerationContextFingerprint({
            model: baseRecord.provenance.model,
            effort: baseRecord.provenance.effort,
            promptTemplateVersion: stalePromptTemplateVersion,
            redactionPolicyVersion: EXAMINATION_REDACTION_POLICY_VERSION,
          }),
      },
      questions: archivedQuestions(6),
      provenance: {
        ...baseRecord.provenance,
        questionCount: 6,
        promptTemplateVersion: stalePromptTemplateVersion,
      },
    })
    archive.put({
      ...baseRecord,
      key: {
        ...baseRecord.key,
        questionCount: 8,
        generationContextFingerprint:
          buildExaminationGenerationContextFingerprint({
            model: baseRecord.provenance.model,
            effort: baseRecord.provenance.effort,
            promptTemplateVersion: EXAMINATION_PROMPT_TEMPLATE_VERSION,
            redactionPolicyVersion: 0,
          }),
      },
      questions: archivedQuestions(8),
      provenance: {
        ...baseRecord.provenance,
        questionCount: 8,
        redactionPolicyVersion: 0,
      },
    })

    const summaries = await workflowHandlers[
      "examination.lookupQuestionSummaries"
    ]({
      subjects: [
        {
          subjectId: "p_1",
          personId: "p_1",
          contentScopeId: lookupInput.contentScopeId,
          localIdentityContext: lookupInput.localIdentityContext,
          excerpts: lookupInput.excerpts,
          excerptFileSources: lookupInput.excerptFileSources,
        },
      ],
    })

    assert.deepEqual(
      summaries.summaries[0]?.sets
        .map((set) => set.provenance.questionCount)
        .toSorted((left, right) => left - right),
      [2, 4],
    )
  })
})
