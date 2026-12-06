import type { z } from "zod"
import type { PersistedCourse } from "./course.js"
import { persistedCourseSchema } from "./course-schemas.js"
import {
  type PersistedAppCredentials,
  type PersistedAppPreferences,
  type PersistedAppSettings,
  persistedAppCredentialsSchema,
  persistedAppPreferencesSchema,
  persistedAppSettingsSchema,
} from "./settings.js"
import type { ValidationIssue, ValidationResult } from "./types.js"

// ---------------------------------------------------------------------------
// Boundary validation functions
// ---------------------------------------------------------------------------

function toValidationIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join(".") : "$",
    message: issue.message,
  }))
}

export function validatePersistedAppSettings(
  value: unknown,
): ValidationResult<PersistedAppSettings> {
  const result = persistedAppSettingsSchema.safeParse(value)
  if (result.success) {
    return { ok: true, value: result.data }
  }
  return { ok: false, issues: toValidationIssues(result.error) }
}

export function validatePersistedAppCredentials(
  value: unknown,
): ValidationResult<PersistedAppCredentials> {
  const result = persistedAppCredentialsSchema.safeParse(value)
  if (result.success) {
    return { ok: true, value: result.data }
  }
  return { ok: false, issues: toValidationIssues(result.error) }
}

export function validatePersistedAppPreferences(
  value: unknown,
): ValidationResult<PersistedAppPreferences> {
  const result = persistedAppPreferencesSchema.safeParse(value)
  if (result.success) {
    return { ok: true, value: result.data }
  }
  return { ok: false, issues: toValidationIssues(result.error) }
}

export function validatePersistedCourse(
  value: unknown,
): ValidationResult<PersistedCourse> {
  const result = persistedCourseSchema.safeParse(value)
  if (result.success) {
    return { ok: true, value: result.data }
  }
  return { ok: false, issues: toValidationIssues(result.error) }
}
export {
  persistedCourseSchema,
  repositoryTemplateSchema,
  rosterMemberSchema,
} from "./course-schemas.js"
export {
  type GitUsernameImportRow,
  type GroupEditImportRow,
  gitUsernameImportRowSchema,
  groupEditImportRowSchema,
  groupSetExportRowSchema,
  groupSetImportRowSchema,
  type StudentImportRow,
  studentImportRowSchema,
} from "./import-row-schemas.js"
