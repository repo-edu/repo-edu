import { z } from "zod"
import type { ValidationResult } from "../types.js"
import type { AnalysisBlameConfig, AnalysisConfig } from "./config-types.js"
import { DEFAULT_EXTENSIONS, normalizeExtension } from "./language-catalog.js"
import { compareCalendarDays, parseCalendarDay } from "./local-day.js"

export { DEFAULT_EXTENSIONS, normalizeExtension }

const WINDOWS_DRIVE_RE = /^[A-Za-z]:(?:\/|$)/

export const MAX_ANALYSIS_WORKFLOW_CONCURRENCY = 16

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export const yyyymmddSchema = z
  .string()
  .check(
    z.refine(
      (v) => parseCalendarDay(v) !== null,
      "Must be a valid YYYY-MM-DD date",
    ),
  )

export function patternArraySchema() {
  return z
    .array(
      z
        .string()
        .transform((p) => p.trim())
        .check(
          z.refine((p) => p.length > 0, "Pattern entry must not be empty"),
        ),
    )
    .transform((patterns) => [...new Set(patterns)])
}

export function extensionsSchema() {
  return z.array(z.string()).transform((exts) => {
    const normalized = exts
      .map((e) => normalizeExtension(e))
      .filter((e) => e.length > 0)
    return [...new Set(normalized)]
  })
}

export function normalizeSubfolder(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.length === 0) return ""

  const unified = trimmed.replace(/\\/g, "/")
  if (unified.startsWith("/") || WINDOWS_DRIVE_RE.test(unified)) {
    return null
  }

  const collapsed = unified.replace(/\/+/g, "/")
  const withoutTrailing = collapsed.replace(/\/$/, "")
  const withoutLeading = withoutTrailing.replace(/^(?:\.\/)+/, "")

  if (
    withoutLeading.length === 0 ||
    withoutLeading !== withoutLeading.trim() ||
    withoutLeading.startsWith("/") ||
    WINDOWS_DRIVE_RE.test(withoutLeading)
  ) {
    return null
  }

  const segments = withoutLeading.split("/")
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return null
  }

  return withoutLeading
}

export function subfolderSchema() {
  return z.string().transform((v, context) => {
    const normalized = normalizeSubfolder(v)
    if (normalized === null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Subfolder must be a relative POSIX path without '.' or '..' segments",
      })
      return z.NEVER
    }
    return normalized
  })
}

// ---------------------------------------------------------------------------
// AnalysisConfig schema
// ---------------------------------------------------------------------------

export function analysisConfigFieldSchemas() {
  return {
    since: yyyymmddSchema.optional(),
    until: yyyymmddSchema.optional(),
    subfolder: subfolderSchema().optional(),
    extensions: extensionsSchema().optional(),
    includeFiles: patternArraySchema().optional(),
    excludeFiles: patternArraySchema().optional(),
    excludeAuthors: patternArraySchema().optional(),
    excludeEmails: patternArraySchema().optional(),
    excludeRevisions: patternArraySchema().optional(),
    excludeMessages: patternArraySchema().optional(),
    nFiles: z.number().int().min(1).optional(),
    whitespace: z.boolean().optional(),
    maxConcurrency: z
      .number()
      .int()
      .min(1)
      .max(MAX_ANALYSIS_WORKFLOW_CONCURRENCY)
      .optional(),
    blameSkip: z.boolean().optional(),
  }
}

const analysisConfigFields = analysisConfigFieldSchemas()

export const analysisConfigSchema = z
  .object({
    ...analysisConfigFields,
    includeFiles: analysisConfigFields.includeFiles.transform(
      (v) => v ?? ["*"],
    ),
    whitespace: analysisConfigFields.whitespace.default(false),
    maxConcurrency: analysisConfigFields.maxConcurrency.default(1),
    blameSkip: analysisConfigFields.blameSkip.default(false),
  })
  .check(
    z.refine((data) => {
      if (data.since !== undefined && data.until !== undefined) {
        const sinceDay = parseCalendarDay(data.since)
        const untilDay = parseCalendarDay(data.until)
        if (sinceDay !== null && untilDay !== null) {
          return compareCalendarDays(sinceDay, untilDay) <= 0
        }
      }
      return true
    }, "since must be <= until"),
  )

// ---------------------------------------------------------------------------
// AnalysisBlameConfig schema
// ---------------------------------------------------------------------------

const FORBIDDEN_BLAME_KEYS = [
  "since",
  "until",
  "excludeRevisions",
  "excludeMessages",
] as const

export function analysisBlameConfigFieldSchemas() {
  return {
    subfolder: subfolderSchema().optional(),
    extensions: extensionsSchema().optional(),
    includeFiles: patternArraySchema().optional(),
    excludeFiles: patternArraySchema().optional(),
    excludeAuthors: patternArraySchema().optional(),
    excludeEmails: patternArraySchema().optional(),
    whitespace: z.boolean().optional(),
    maxConcurrency: z
      .number()
      .int()
      .min(1)
      .max(MAX_ANALYSIS_WORKFLOW_CONCURRENCY)
      .optional(),
    copyMove: z.number().int().min(0).max(4).optional(),
  }
}

const analysisBlameConfigFields = analysisBlameConfigFieldSchemas()

const analysisBlameConfigInnerSchema = z.object({
  ...analysisBlameConfigFields,
  includeFiles: analysisBlameConfigFields.includeFiles.transform(
    (v) => v ?? ["*"],
  ),
  whitespace: analysisBlameConfigFields.whitespace.default(false),
  maxConcurrency: analysisBlameConfigFields.maxConcurrency.default(1),
  copyMove: z.number().int().min(0).max(4).optional().default(1),
})

export const analysisBlameConfigSchema = z.pipe(
  z.record(z.string(), z.unknown()).check(
    z.refine((raw) => {
      return FORBIDDEN_BLAME_KEYS.every((key) => !(key in raw))
    }, "AnalysisBlameConfig must not contain date-range or log-only keys (since, until, excludeRevisions, excludeMessages)"),
  ),
  analysisBlameConfigInnerSchema,
)

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

export function validateAnalysisConfig(
  input: unknown,
): ValidationResult<AnalysisConfig> {
  const result = analysisConfigSchema.safeParse(input)
  if (result.success) {
    return { ok: true, value: result.data }
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  }
}

export function validateAnalysisBlameConfig(
  input: unknown,
): ValidationResult<AnalysisBlameConfig> {
  const result = analysisBlameConfigSchema.safeParse(input)
  if (result.success) {
    return { ok: true, value: result.data }
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  }
}
