import { allocateMemberId } from "@repo-edu/domain/id-allocator"
import {
  normalizeEmail,
  normalizeMissingEmailStatus,
  normalizeOptionalString,
} from "@repo-edu/domain/roster"
import type { StudentImportRow } from "@repo-edu/domain/schemas"
import {
  type EnrollmentType,
  enrollmentTypeKinds,
  type IdSequences,
  type MemberStatus,
  memberStatusKinds,
  type Roster,
  type RosterMember,
} from "@repo-edu/domain/types"

const ROLE_SYNONYMS: Record<string, string> = {
  instructor: "teacher",
  faculty: "teacher",
  teaching_assistant: "ta",
  staff: "teacher",
}

const ENROLLMENT_TYPE_SET = new Set<string>(enrollmentTypeKinds)
const MEMBER_STATUS_SET = new Set<string>(memberStatusKinds)

function resolveEnrollmentType(
  role: string | undefined,
): EnrollmentType | undefined {
  if (role === undefined) return undefined
  const normalized = role.trim().toLowerCase()
  if (normalized === "") return undefined
  if (ENROLLMENT_TYPE_SET.has(normalized)) {
    return normalized as EnrollmentType
  }
  const synonym = ROLE_SYNONYMS[normalized]
  if (synonym === undefined) {
    return undefined
  }
  return synonym as EnrollmentType
}

type StudentImportPatch = {
  name: string
  email?: string
  studentNumber?: string | null
  gitUsername?: string | null
  status?: MemberStatus
  enrollmentType?: EnrollmentType
}

function normalizeMemberStatus(
  value: string | undefined,
): MemberStatus | undefined {
  const normalized = normalizeOptionalString(value)?.toLowerCase()
  if (!normalized || !MEMBER_STATUS_SET.has(normalized)) {
    return undefined
  }
  return normalized as MemberStatus
}

function toStudentImportPatch(row: StudentImportRow): StudentImportPatch {
  return {
    name: row.name.trim(),
    email: row.email === undefined ? undefined : row.email.trim(),
    studentNumber:
      row.student_number === undefined
        ? undefined
        : normalizeOptionalString(row.student_number),
    gitUsername:
      row.git_username === undefined
        ? undefined
        : normalizeOptionalString(row.git_username),
    status: normalizeMemberStatus(row.status),
    enrollmentType: resolveEnrollmentType(row.role),
  }
}

function upsertMemberIndex(
  index: Map<string, string | null>,
  key: string,
  memberId: string,
) {
  const existing = index.get(key)
  if (existing === undefined) {
    index.set(key, memberId)
    return
  }
  if (existing !== memberId) {
    index.set(key, null)
  }
}

function buildRosterEmailIndex(
  members: readonly RosterMember[],
): Map<string, string | null> {
  const index = new Map<string, string | null>()
  for (const member of members) {
    const key = normalizeEmail(member.email)
    if (key.length === 0) {
      continue
    }
    upsertMemberIndex(index, key, member.id)
  }
  return index
}

function buildRosterStudentNumberIndex(
  members: readonly RosterMember[],
): Map<string, string | null> {
  const index = new Map<string, string | null>()
  for (const member of members) {
    const key = normalizeOptionalString(member.studentNumber)
    if (key === null) {
      continue
    }
    upsertMemberIndex(index, key, member.id)
  }
  return index
}

function applyStudentImportPatch(
  member: RosterMember,
  patch: StudentImportPatch,
): RosterMember {
  const nextEmail = patch.email === undefined ? member.email : patch.email
  const nextStatus = normalizeMissingEmailStatus(
    nextEmail,
    patch.status ?? member.status,
  )
  const nextEnrollmentType = patch.enrollmentType ?? member.enrollmentType
  const nextGitUsername =
    patch.gitUsername === undefined ? member.gitUsername : patch.gitUsername

  return {
    ...member,
    name: patch.name,
    email: nextEmail,
    studentNumber:
      patch.studentNumber === undefined
        ? member.studentNumber
        : patch.studentNumber,
    gitUsername: nextGitUsername,
    gitUsernameStatus:
      patch.gitUsername === undefined ? member.gitUsernameStatus : "unknown",
    status: nextStatus,
    enrollmentType: nextEnrollmentType,
    enrollmentDisplay: member.enrollmentDisplay,
    source: "import",
  }
}

function createImportedMember(
  id: string,
  patch: StudentImportPatch,
): RosterMember {
  const email = patch.email ?? ""
  return {
    id,
    name: patch.name,
    email,
    studentNumber: patch.studentNumber ?? null,
    gitUsername: patch.gitUsername ?? null,
    gitUsernameStatus: "unknown",
    status: normalizeMissingEmailStatus(email, patch.status ?? "active"),
    lmsStatus: null,
    lmsUserId: null,
    enrollmentType: patch.enrollmentType ?? "student",
    enrollmentDisplay: null,
    department: null,
    institution: null,
    source: "import",
  }
}

function matchExistingMemberId(
  patch: StudentImportPatch,
  emailIndex: ReadonlyMap<string, string | null>,
  studentNumberIndex: ReadonlyMap<string, string | null>,
): string | null {
  if (patch.email !== undefined) {
    const byEmail = emailIndex.get(normalizeEmail(patch.email))
    if (byEmail !== undefined && byEmail !== null) {
      return byEmail
    }
  }

  if (patch.studentNumber !== undefined && patch.studentNumber !== null) {
    const byStudentNumber = studentNumberIndex.get(patch.studentNumber)
    if (byStudentNumber !== undefined && byStudentNumber !== null) {
      return byStudentNumber
    }
  }

  return null
}

export function upsertRosterFromStudentRows(
  roster: Roster,
  rows: readonly StudentImportRow[],
  sequences: IdSequences,
): { roster: Roster; idSequences: IdSequences } {
  const membersById = new Map(
    roster.students.concat(roster.staff).map((member) => [member.id, member]),
  )
  let emailIndex = buildRosterEmailIndex([...membersById.values()])
  let studentNumberIndex = buildRosterStudentNumberIndex([
    ...membersById.values(),
  ])
  let seq = sequences

  for (const row of rows) {
    const patch = toStudentImportPatch(row)
    const matchedMemberId = matchExistingMemberId(
      patch,
      emailIndex,
      studentNumberIndex,
    )

    if (matchedMemberId !== null) {
      const existing = membersById.get(matchedMemberId)
      if (existing !== undefined) {
        membersById.set(
          matchedMemberId,
          applyStudentImportPatch(existing, patch),
        )
      }
    } else {
      const alloc = allocateMemberId(seq)
      seq = alloc.sequences
      membersById.set(alloc.id, createImportedMember(alloc.id, patch))
    }

    const allMembers = [...membersById.values()]
    emailIndex = buildRosterEmailIndex(allMembers)
    studentNumberIndex = buildRosterStudentNumberIndex(allMembers)
  }

  const students: RosterMember[] = []
  const staff: RosterMember[] = []
  for (const member of membersById.values()) {
    if (member.enrollmentType === "student") {
      students.push(member)
    } else {
      staff.push(member)
    }
  }

  return {
    roster: {
      ...roster,
      students,
      staff,
    },
    idSequences: seq,
  }
}
