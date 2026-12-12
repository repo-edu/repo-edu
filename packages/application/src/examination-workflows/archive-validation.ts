import {
  buildExaminationGenerationContextFingerprint,
  EXAMINATION_ARCHIVE_BUNDLE_FORMAT,
  EXAMINATION_ARCHIVE_BUNDLE_VERSION,
  EXAMINATION_QUESTION_COUNT_MAX,
  EXAMINATION_QUESTION_COUNT_MIN,
  type ExaminationArchivedProvenance,
  type ExaminationArchiveKey,
  type ExaminationArchiveRecord,
  type ExaminationLineRange,
  type ExaminationQuestion,
  type ExaminationSourceAnchor,
  isExaminationSourceId,
  serializeExaminationArchiveStorageKey,
  validateExaminationArchiveKey,
} from "@repo-edu/application-contract"
import type {
  LlmAuthMode,
  LlmEffort,
} from "@repo-edu/integrations-llm-contract"
import { admitExaminationRecordWithoutContext } from "./privacy-policy.js"

export function validateRecord(
  raw: unknown,
  storageKey: string,
): ExaminationArchiveRecord | null {
  if (!isRecord(raw)) return null
  const keyResult = parseKey(raw.key)
  if (!keyResult.ok) return null
  if (serializeExaminationArchiveStorageKey(keyResult.key) !== storageKey) {
    return null
  }
  const questions = validateQuestions(raw.questions)
  if (questions === null) return null
  const provenance = validateProvenance(raw.provenance)
  if (provenance === null) return null
  if (!generationContextMatchesProvenance(keyResult.key, provenance)) {
    return null
  }
  if (
    questions.length === 0 ||
    questions.length !== provenance.questionCount ||
    keyResult.key.questionCount !== provenance.questionCount
  ) {
    return null
  }
  return { key: keyResult.key, questions, provenance }
}

function generationContextMatchesProvenance(
  key: ExaminationArchiveKey,
  provenance: ExaminationArchivedProvenance,
): boolean {
  return (
    key.generationContextFingerprint ===
    buildExaminationGenerationContextFingerprint({
      model: provenance.model,
      effort: provenance.effort,
      promptTemplateVersion: provenance.promptTemplateVersion,
      redactionPolicyVersion: provenance.redactionPolicyVersion,
    })
  )
}

type KeyValidationResult =
  | { ok: true; key: ExaminationArchiveKey }
  | { ok: false; reason: string }

function parseKey(raw: unknown): KeyValidationResult {
  if (!isRecord(raw)) {
    return { ok: false, reason: "missing or malformed key" }
  }
  if ("groupSetId" in raw) {
    return {
      ok: false,
      reason: "old group-set scoped archive keys are unsupported",
    }
  }
  const key = validateExaminationArchiveKey(raw)
  if (key === null) {
    return { ok: false, reason: "missing or malformed key" }
  }
  return { ok: true, key }
}

// A single malformed question rejects the whole record. Partial imports are
// deliberately disallowed: an exam record with some questions dropped would
// silently degrade what the user sees on re-open, without a way to notice.
function validateQuestions(raw: unknown): ExaminationQuestion[] | null {
  if (!Array.isArray(raw)) return null
  const out: ExaminationQuestion[] = []
  for (const item of raw) {
    if (!isRecord(item)) return null
    const allowedFields = new Set(["question", "answer", "anchor"])
    if (Object.keys(item).some((field) => !allowedFields.has(field))) {
      return null
    }
    const question = item.question
    const answer = item.answer
    if (typeof question !== "string" || typeof answer !== "string") return null
    const anchor = validateAnchor(item.anchor)
    if (anchor === null) return null
    out.push({ question, answer, anchor })
  }
  return out
}

function validateLineRange(raw: unknown): ExaminationLineRange | null {
  if (raw === null || raw === undefined) return null
  if (!isRecord(raw)) return null
  const { start, end } = raw
  if (typeof start !== "number" || typeof end !== "number") return null
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null
  if (start < 1 || end < start) return null
  return { start, end }
}

function validateAnchor(raw: unknown): ExaminationSourceAnchor | null {
  if (!isRecord(raw)) return null
  const sourceId =
    typeof raw.sourceId === "string" && isExaminationSourceId(raw.sourceId)
      ? raw.sourceId
      : raw.sourceId === null
        ? null
        : undefined
  if (sourceId === undefined) return null
  const lineRange = validateLineRange(raw.lineRange)
  if (
    raw.lineRange !== null &&
    raw.lineRange !== undefined &&
    lineRange === null
  ) {
    return null
  }
  return { sourceId, lineRange }
}

function validateProvenance(
  raw: unknown,
): ExaminationArchivedProvenance | null {
  if (!isRecord(raw)) return null
  const allowedFields = new Set([
    "model",
    "effort",
    "questionCount",
    "usage",
    "createdAtMs",
    "redactionPolicyVersion",
    "promptTemplateVersion",
  ])
  if (Object.keys(raw).some((field) => !allowedFields.has(field))) {
    return null
  }
  const {
    model,
    effort,
    questionCount,
    usage,
    createdAtMs,
    redactionPolicyVersion,
    promptTemplateVersion,
  } = raw
  if (
    typeof questionCount !== "number" ||
    typeof createdAtMs !== "number" ||
    !isNonNegativeSafeInteger(redactionPolicyVersion) ||
    !isNonNegativeSafeInteger(promptTemplateVersion)
  ) {
    return null
  }
  if (
    !Number.isFinite(createdAtMs) ||
    Number.isNaN(new Date(createdAtMs).getTime())
  ) {
    return null
  }
  if (
    !Number.isInteger(questionCount) ||
    questionCount < EXAMINATION_QUESTION_COUNT_MIN ||
    questionCount > EXAMINATION_QUESTION_COUNT_MAX
  ) {
    return null
  }
  if (typeof model !== "string" || model.length === 0) return null
  const validatedEffort = validateEffort(effort)
  if (validatedEffort === null) return null
  const validatedUsage = validateUsage(usage)
  if (!validatedUsage.ok) return null
  return {
    model,
    effort: validatedEffort,
    questionCount,
    usage: validatedUsage.usage,
    createdAtMs,
    redactionPolicyVersion,
    promptTemplateVersion,
  }
}

const LLM_EFFORTS: readonly LlmEffort[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]
const LLM_AUTH_MODES: readonly LlmAuthMode[] = ["subscription", "api"]

function validateEffort(raw: unknown): LlmEffort | null {
  if (typeof raw !== "string") return null
  return LLM_EFFORTS.includes(raw as LlmEffort) ? (raw as LlmEffort) : null
}

function validateAuthMode(raw: unknown): LlmAuthMode | null {
  if (typeof raw !== "string") return null
  return LLM_AUTH_MODES.includes(raw as LlmAuthMode)
    ? (raw as LlmAuthMode)
    : null
}

function validateUsage(
  raw: unknown,
): { ok: true; usage: ExaminationArchivedProvenance["usage"] } | { ok: false } {
  if (raw === null) return { ok: true, usage: null }
  if (!isRecord(raw)) return { ok: false }
  const {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    wallMs,
    authMode,
  } = raw
  if (
    !isNonNegativeSafeInteger(inputTokens) ||
    !isNonNegativeSafeInteger(cachedInputTokens) ||
    !isNonNegativeSafeInteger(outputTokens) ||
    !isNonNegativeSafeInteger(reasoningOutputTokens) ||
    typeof wallMs !== "number" ||
    !Number.isFinite(wallMs) ||
    wallMs < 0
  ) {
    return { ok: false }
  }
  const validatedAuthMode = validateAuthMode(authMode)
  if (validatedAuthMode === null) return { ok: false }
  return {
    ok: true,
    usage: {
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens,
      wallMs,
      authMode: validatedAuthMode,
    },
  }
}

export function parseBundleRecords(raw: unknown): {
  records: ExaminationArchiveRecord[]
  rejections: string[]
  total: number
} | null {
  if (!isRecord(raw)) return null
  if (
    raw.format !== EXAMINATION_ARCHIVE_BUNDLE_FORMAT ||
    raw.bundleVersion !== EXAMINATION_ARCHIVE_BUNDLE_VERSION
  ) {
    return null
  }
  if (!Array.isArray(raw.records)) return null
  const records: ExaminationArchiveRecord[] = []
  const rejections: string[] = []
  for (const [index, item] of raw.records.entries()) {
    const rawKey = isRecord(item) ? item.key : undefined
    const keyResult = parseKey(rawKey)
    if (!keyResult.ok) {
      rejections.push(`record ${index}: ${keyResult.reason}`)
      continue
    }
    const storageKey = serializeExaminationArchiveStorageKey(keyResult.key)
    const record = validateRecord(item, storageKey)
    if (!record) {
      rejections.push(
        `${describeKey(keyResult.key)}: record failed validation (questions or provenance)`,
      )
      continue
    }
    const admission = admitExaminationRecordWithoutContext(record)
    if (!admission.ok) {
      rejections.push(
        `${describeKey(keyResult.key)}: privacy admission failed (${admission.reason})`,
      )
      continue
    }
    records.push(record)
  }
  return { records, rejections, total: raw.records.length }
}

function describeKey(key: ExaminationArchiveKey): string {
  return `person=${key.personId} scope=${key.contentScopeId.slice(0, 8)} q=${key.questionCount}`
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
