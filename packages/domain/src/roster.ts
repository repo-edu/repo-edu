import type { MemberStatus, Roster, RosterMember } from "./course.js"
import {
  enrollmentTypeKinds,
  gitUsernameStatusKinds,
  memberStatusKinds,
} from "./course.js"
import type { RosterMemberNormalizationInput } from "./types.js"

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

export function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null
  }

  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function normalizeEnumValue<const TAllowed extends readonly string[]>(
  value: unknown,
  allowed: TAllowed,
  fallback: TAllowed[number],
): TAllowed[number] {
  const normalized = normalizeOptionalString(value)
  if (normalized === null) {
    return fallback
  }

  return allowed.includes(normalized) ? normalized : fallback
}

export function normalizeMissingEmailStatus(
  email: string,
  status: MemberStatus,
): MemberStatus {
  return email === "" && status === "active" ? "incomplete" : status
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

// ---------------------------------------------------------------------------
// Roster normalization
// ---------------------------------------------------------------------------

export function normalizeRosterMember(
  input: RosterMemberNormalizationInput,
): RosterMember {
  const id =
    typeof input.id === "string"
      ? input.id.trim()
      : String(input.id ?? "").trim()
  const name =
    (input.nameCandidates ?? input.displayNameCandidates)
      ?.map(normalizeOptionalString)
      .find((value): value is string => value !== null) ?? id
  const email =
    input.emailCandidates
      ?.map(normalizeOptionalString)
      .find((value): value is string => value !== null) ?? ""
  const status = normalizeMissingEmailStatus(
    email,
    normalizeEnumValue(input.status, memberStatusKinds, "active"),
  )

  return {
    id,
    name,
    email,
    studentNumber: normalizeOptionalString(input.studentNumber),
    gitUsername: normalizeOptionalString(input.gitUsername),
    gitUsernameStatus: normalizeEnumValue(
      input.gitUsernameStatus,
      gitUsernameStatusKinds,
      "unknown",
    ),
    status,
    lmsStatus:
      input.lmsStatus === undefined || input.lmsStatus === null
        ? null
        : normalizeEnumValue(input.lmsStatus, memberStatusKinds, "active"),
    lmsUserId: normalizeOptionalString(input.lmsUserId),
    enrollmentType: normalizeEnumValue(
      input.enrollmentType,
      enrollmentTypeKinds,
      "student",
    ),
    enrollmentDisplay: normalizeOptionalString(input.enrollmentDisplay),
    department: normalizeOptionalString(input.department),
    institution: normalizeOptionalString(input.institution),
    source: normalizeOptionalString(input.source) ?? "local",
  }
}

export function normalizeRoster(
  students: readonly RosterMemberNormalizationInput[],
  staff: readonly RosterMemberNormalizationInput[] = [],
): Roster {
  return {
    connection: null,
    students: students.map((student) =>
      normalizeRosterMember({
        ...student,
        enrollmentType: normalizeEnumValue(
          student.enrollmentType,
          enrollmentTypeKinds,
          "student",
        ),
      }),
    ),
    staff: staff.map((member) =>
      normalizeRosterMember({
        ...member,
        enrollmentType: normalizeEnumValue(
          member.enrollmentType,
          enrollmentTypeKinds,
          "teacher",
        ),
      }),
    ),
    groups: [],
    groupSets: [],
    assignments: [],
  }
}

export {
  computeMembersSurnamesSlug,
  generateEntityId,
  generateGroupName,
  generateUniqueGroupName,
  parseName,
  resolveGroupNameCollision,
  slugifyToken,
  surnameSortKey,
} from "./group-naming.js"
