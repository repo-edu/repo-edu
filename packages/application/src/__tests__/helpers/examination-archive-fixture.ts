import {
  buildExaminationGenerationContextFingerprint,
  type ExaminationArchiveKey,
  type ExaminationArchiveRecord,
} from "@repo-edu/application-contract"
import { prepareExaminationPrivacy } from "../../examination-workflows/privacy-policy.js"
import { EXAMINATION_PROMPT_TEMPLATE_VERSION } from "../../examination-workflows/prompt-builder.js"

export const contentScopeId = "a".repeat(40)
export const EXAMINATION_REDACTION_POLICY_VERSION = prepareExaminationPrivacy({
  sources: [],
  localIdentityContext: {
    names: [],
    emails: [],
    opaqueIdentifiers: [],
    gitUsernames: [],
  },
}).context.redactionPolicyVersion

export const baseKey: ExaminationArchiveKey = {
  personId: "p_1",
  contentScopeId,
  questionCount: 1,
  providerPayloadFingerprint: "b".repeat(64),
  generationContextFingerprint: buildExaminationGenerationContextFingerprint({
    model: "22",
    effort: "medium",
    promptTemplateVersion: EXAMINATION_PROMPT_TEMPLATE_VERSION,
    redactionPolicyVersion: EXAMINATION_REDACTION_POLICY_VERSION,
  }),
}

export const baseRecord: ExaminationArchiveRecord = {
  key: baseKey,
  questions: [
    {
      question: "Why is this branch needed?",
      answer: "It handles the empty input case.",
      anchor: { sourceId: "E1", lineRange: { start: 1, end: 2 } },
    },
  ],
  provenance: {
    model: "22",
    effort: "medium",
    questionCount: 1,
    usage: {
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 50,
      reasoningOutputTokens: 0,
      wallMs: 500,
      authMode: "subscription",
    },
    createdAtMs: 1700000000000,
    redactionPolicyVersion: EXAMINATION_REDACTION_POLICY_VERSION,
    promptTemplateVersion: EXAMINATION_PROMPT_TEMPLATE_VERSION,
  },
}
