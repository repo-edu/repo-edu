import type {
  AppValidationIssue,
  UserFileRef,
} from "@repo-edu/application-contract"
import {
  type GitUsernameImportRow,
  gitUsernameImportRowSchema,
  groupSetImportRowSchema,
  type StudentImportRow,
  studentImportRowSchema,
} from "@repo-edu/domain/schemas"
import type {
  GroupSetImportFormat,
  GroupSetImportRow,
} from "@repo-edu/domain/types"
import type { TabularRow } from "./adapters/tabular/types.js"
import { createValidationAppError } from "./core.js"

export function inferFileFormat(file: UserFileRef): "csv" | "xlsx" | null {
  const loweredName = file.displayName.toLowerCase()
  if (loweredName.endsWith(".csv") || file.mediaType === "text/csv") {
    return "csv"
  }
  if (
    loweredName.endsWith(".xlsx") ||
    file.mediaType ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return "xlsx"
  }
  return null
}

export function inferGroupSetImportFormat(
  file: UserFileRef,
): GroupSetImportFormat | null {
  const loweredName = file.displayName.toLowerCase()
  if (loweredName.endsWith(".csv") || file.mediaType === "text/csv") {
    return "group-set-csv"
  }
  if (loweredName.endsWith(".txt") || file.mediaType === "text/plain") {
    return "repobee-students"
  }
  return null
}

function toStudentImportRow(row: TabularRow): StudentImportRow {
  return {
    name:
      row.name ??
      row.display_name ??
      row.student_name ??
      row.full_name ??
      row.id ??
      row.student_id ??
      "",
    id: row.id ?? row.student_id,
    email: row.email ?? row.student_email,
    student_number: row.student_number,
    git_username: row.git_username,
    status: row.status,
    role: row.role ?? row.type ?? row.enrollment_type ?? row.member_type,
  }
}

export function parseStudentRows(
  rows: readonly TabularRow[],
): StudentImportRow[] {
  const normalizedRows: StudentImportRow[] = []
  const issues: AppValidationIssue[] = []

  for (const [index, row] of rows.entries()) {
    const candidate = toStudentImportRow(row)
    const parsed = studentImportRowSchema.safeParse(candidate)
    if (parsed.success) {
      normalizedRows.push(parsed.data)
      continue
    }

    for (const issue of parsed.error.issues) {
      const issuePath = issue.path.length > 0 ? issue.path.join(".") : "row"
      issues.push({
        path: `rows.${index}.${issuePath}`,
        message: issue.message,
      })
    }
  }

  if (issues.length > 0) {
    throw createValidationAppError("Student import rows are invalid.", issues)
  }

  return normalizedRows
}

export function parseGitUsernameRows(
  rows: readonly TabularRow[],
): GitUsernameImportRow[] {
  const normalizedRows: GitUsernameImportRow[] = []
  const issues: AppValidationIssue[] = []

  for (const [index, row] of rows.entries()) {
    const candidate = {
      email: row.email ?? row.student_email ?? "",
      git_username: row.git_username ?? row.username ?? "",
    }
    const parsed = gitUsernameImportRowSchema.safeParse(candidate)
    if (parsed.success) {
      normalizedRows.push(parsed.data)
      continue
    }

    for (const issue of parsed.error.issues) {
      const issuePath = issue.path.length > 0 ? issue.path.join(".") : "row"
      issues.push({
        path: `rows.${index}.${issuePath}`,
        message: issue.message,
      })
    }
  }

  if (issues.length > 0) {
    throw createValidationAppError(
      "Git username import rows are invalid.",
      issues,
    )
  }

  return normalizedRows
}

function toGroupSetImportRow(row: TabularRow): GroupSetImportRow {
  return {
    group_name: row.group_name ?? row.group ?? row.team ?? "",
    name: row.name ?? row.member_name ?? row.student_name,
    email: row.email ?? row.student_email,
    git_username: row.git_username ?? row.username,
  }
}

export function parseGroupSetImportRows(
  rows: readonly TabularRow[],
): GroupSetImportRow[] {
  const normalizedRows: GroupSetImportRow[] = []
  const issues: AppValidationIssue[] = []

  for (const [index, row] of rows.entries()) {
    const candidate = toGroupSetImportRow(row)
    const parsed = groupSetImportRowSchema.safeParse(candidate)
    if (parsed.success) {
      normalizedRows.push(parsed.data)
      continue
    }

    for (const issue of parsed.error.issues) {
      const issuePath = issue.path.length > 0 ? issue.path.join(".") : "row"
      issues.push({
        path: `rows.${index}.${issuePath}`,
        message: issue.message,
      })
    }
  }

  if (issues.length > 0) {
    throw createValidationAppError("Group-set import rows are invalid.", issues)
  }

  return normalizedRows
}
