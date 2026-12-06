import { z } from "zod"

// ---------------------------------------------------------------------------
// Tabular import row schemas (consumed at parse boundary by application workflows)
// ---------------------------------------------------------------------------

export const groupSetImportRowSchema = z.object({
  group_name: z.string().min(1),
  name: z.string().optional(),
  email: z.string().optional(),
  git_username: z.string().optional(),
})

export const groupSetExportRowSchema = z.object({
  group_name: z.string(),
  name: z.string(),
  email: z.string(),
})

export const studentImportRowSchema = z.object({
  name: z.string().min(1),
  id: z.string().optional(),
  email: z.string().optional(),
  student_number: z.string().optional(),
  git_username: z.string().optional(),
  status: z.string().optional(),
  role: z.string().optional(),
})

export type StudentImportRow = z.infer<typeof studentImportRowSchema>

export const gitUsernameImportRowSchema = z.object({
  email: z.string().min(1),
  git_username: z.string().min(1),
})

export type GitUsernameImportRow = z.infer<typeof gitUsernameImportRowSchema>

export const groupEditImportRowSchema = z
  .object({
    group_name: z.string().min(1),
    group_id: z.string().optional(),
    student_id: z.string().optional(),
    student_email: z.string().optional(),
  })
  .refine(
    (row) =>
      (row.student_id !== undefined && row.student_id !== "") ||
      (row.student_email !== undefined && row.student_email !== ""),
    { message: "Either student_id or student_email must be provided." },
  )

export type GroupEditImportRow = z.infer<typeof groupEditImportRowSchema>
