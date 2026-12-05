import type { HttpPort } from "@repo-edu/host-runtime-contract"
import type {
  LmsClient,
  LmsConnectionDraft,
  LmsCourseSummary,
  LmsFetchedGroupSet,
  LmsGroupSetSummary,
  RemoteLmsMember,
} from "@repo-edu/integrations-lms-contract"
import {
  fetchGroupSetName,
  fetchGroupSetSummaries,
  fetchGroupsForSet,
} from "./canvas-group-sets.js"
import { canvasRequest, fetchPaginatedArray } from "./canvas-http.js"

function toCourseSummary(course: unknown): LmsCourseSummary {
  const record = (course ?? {}) as {
    id?: unknown
    name?: unknown
    course_code?: unknown
  }

  return {
    id: String(record.id ?? ""),
    name: typeof record.name === "string" ? record.name : "Untitled Course",
    code: typeof record.course_code === "string" ? record.course_code : null,
  }
}

function resolveCanvasEnrollmentStatus(
  user: unknown,
): "active" | "dropped" | "incomplete" {
  const record = user as { enrollments?: unknown[] }
  if (!Array.isArray(record.enrollments) || record.enrollments.length === 0) {
    return "incomplete"
  }
  for (const enrollment of record.enrollments) {
    const e = enrollment as { enrollment_state?: unknown }
    if (e.enrollment_state === "active") return "active"
  }
  // Any non-active state (completed, inactive, deleted) → dropped
  const first = record.enrollments[0] as { enrollment_state?: unknown }
  const state = first.enrollment_state
  if (state === "completed" || state === "inactive" || state === "deleted") {
    return "dropped"
  }
  return "incomplete"
}

function toRemoteMember(user: unknown): RemoteLmsMember {
  const record = (user ?? {}) as {
    id?: unknown
    sis_user_id?: unknown
    sortable_name?: unknown
    name?: unknown
    short_name?: unknown
    email?: unknown
    login_id?: unknown
  }

  const loginId = typeof record.login_id === "string" ? record.login_id : null
  const email =
    typeof record.email === "string"
      ? record.email
      : loginId?.includes("@")
        ? loginId
        : null

  const lmsStatus = resolveCanvasEnrollmentStatus(user)
  const id = String(record.id ?? "")
  const name =
    typeof record.sortable_name === "string"
      ? record.sortable_name
      : typeof record.name === "string"
        ? record.name
        : typeof record.short_name === "string"
          ? record.short_name
          : id

  return {
    id: `remote-${id}`,
    lmsUserId: id,
    name,
    email,
    studentNumber:
      typeof record.sis_user_id === "string" ? record.sis_user_id : null,
    enrollmentType: "student",
    enrollmentDisplay: null,
    source: "canvas",
    status: lmsStatus,
    lmsStatus,
  }
}

export function createCanvasClient(http: HttpPort): LmsClient {
  return {
    async verifyConnection(
      draft: LmsConnectionDraft,
      signal?: AbortSignal,
    ): Promise<{ verified: boolean }> {
      try {
        const response = await canvasRequest(http, draft, "/users/self", signal)
        return { verified: response.status >= 200 && response.status < 300 }
      } catch {
        return { verified: false }
      }
    },

    async listCourses(
      draft: LmsConnectionDraft,
      signal?: AbortSignal,
    ): Promise<LmsCourseSummary[]> {
      const courses = await fetchPaginatedArray(
        http,
        draft,
        "/courses?enrollment_type=teacher&per_page=100",
        signal,
      )

      return courses.map(toCourseSummary)
    },

    async fetchRoster(
      draft: LmsConnectionDraft,
      courseId: string,
      signal?: AbortSignal,
      onProgress?: (message: string) => void,
    ): Promise<RemoteLmsMember[]> {
      const encodedCourseId = encodeURIComponent(courseId)
      const [students, teacherStaff, taStaff, designerStaff, observerStaff] =
        await Promise.all([
          fetchPaginatedArray(
            http,
            draft,
            `/courses/${encodedCourseId}/users?enrollment_type[]=student&include[]=enrollments&per_page=100`,
            signal,
            (page, loaded) => {
              onProgress?.(
                `Loading students from LMS (page ${page}, ${loaded} loaded)`,
              )
            },
          ),
          fetchPaginatedArray(
            http,
            draft,
            `/courses/${encodedCourseId}/users?enrollment_type[]=teacher&include[]=enrollments&per_page=100`,
            signal,
            (page, loaded) => {
              onProgress?.(
                `Loading teachers from LMS (page ${page}, ${loaded} loaded)`,
              )
            },
          ),
          fetchPaginatedArray(
            http,
            draft,
            `/courses/${encodedCourseId}/users?enrollment_type[]=ta&include[]=enrollments&per_page=100`,
            signal,
            (page, loaded) => {
              onProgress?.(
                `Loading teaching assistants from LMS (page ${page}, ${loaded} loaded)`,
              )
            },
          ),
          fetchPaginatedArray(
            http,
            draft,
            `/courses/${encodedCourseId}/users?enrollment_type[]=designer&include[]=enrollments&per_page=100`,
            signal,
            (page, loaded) => {
              onProgress?.(
                `Loading designers from LMS (page ${page}, ${loaded} loaded)`,
              )
            },
          ),
          fetchPaginatedArray(
            http,
            draft,
            `/courses/${encodedCourseId}/users?enrollment_type[]=observer&include[]=enrollments&per_page=100`,
            signal,
            (page, loaded) => {
              onProgress?.(
                `Loading observers from LMS (page ${page}, ${loaded} loaded)`,
              )
            },
          ),
        ])

      const studentMembers = students.map((user) => ({
        ...toRemoteMember(user),
        enrollmentType: "student",
      }))
      const staffMembers = [
        ...teacherStaff.map((user) => ({
          ...toRemoteMember(user),
          enrollmentType: "teacher",
        })),
        ...taStaff.map((user) => ({
          ...toRemoteMember(user),
          enrollmentType: "ta",
        })),
        ...designerStaff.map((user) => ({
          ...toRemoteMember(user),
          enrollmentType: "designer",
        })),
        ...observerStaff.map((user) => ({
          ...toRemoteMember(user),
          enrollmentType: "observer",
        })),
      ]
      onProgress?.(
        `Loaded ${studentMembers.length} students and ${staffMembers.length} staff from LMS.`,
      )
      return [...studentMembers, ...staffMembers]
    },

    async listGroupSets(
      draft: LmsConnectionDraft,
      courseId: string,
      signal?: AbortSignal,
    ): Promise<LmsGroupSetSummary[]> {
      return fetchGroupSetSummaries(http, draft, courseId, signal)
    },

    async fetchGroupSet(
      draft: LmsConnectionDraft,
      courseId: string,
      groupSetId: string,
      signal?: AbortSignal,
      onProgress?: (message: string) => void,
    ): Promise<LmsFetchedGroupSet> {
      const [name, groups] = await Promise.all([
        fetchGroupSetName(http, draft, courseId, groupSetId, signal),
        fetchGroupsForSet(
          http,
          draft,
          courseId,
          groupSetId,
          signal,
          onProgress,
        ),
      ])

      return {
        groupSet: {
          id: groupSetId,
          name,
        },
        groups,
      }
    },
  }
}
