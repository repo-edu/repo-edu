import type { HttpPort } from "@repo-edu/host-runtime-contract"
import type {
  LmsConnectionDraft,
  LmsGroupSetSummary,
  RemoteLmsGroup,
} from "@repo-edu/integrations-lms-contract"
import {
  canvasRequest,
  fetchPaginatedArray,
  isCanvasAuthStatusError,
} from "./canvas-http.js"

function toGroupSetSummary(groupSet: unknown): LmsGroupSetSummary {
  const record = (groupSet ?? {}) as {
    id?: unknown
    name?: unknown
    group_count?: unknown
    groups_count?: unknown
  }

  const groupCountValue =
    typeof record.group_count === "number"
      ? record.group_count
      : typeof record.groups_count === "number"
        ? record.groups_count
        : 0

  return {
    id: String(record.id ?? ""),
    name: typeof record.name === "string" ? record.name : "Untitled Group Set",
    groupCount: groupCountValue,
  }
}

function toGroup(group: unknown, memberIds: string[]): RemoteLmsGroup {
  const record = (group ?? {}) as {
    id?: unknown
    name?: unknown
  }

  const lmsGroupId = String(record.id ?? "")

  return {
    id: lmsGroupId,
    name: typeof record.name === "string" ? record.name : "Untitled Group",
    memberLmsUserIds: memberIds,
  }
}

function toGroupMemberIds(memberships: unknown[]): string[] {
  return memberships.flatMap((membership) => {
    const record = membership as { user_id?: unknown }
    if (record.user_id === undefined || record.user_id === null) {
      return []
    }

    return [String(record.user_id)]
  })
}

function parseGroupCategoryId(group: unknown): string | null {
  const record = (group ?? {}) as {
    group_category_id?: unknown
    group_category?: unknown
  }
  const category = (record.group_category ?? {}) as { id?: unknown }

  const candidate = record.group_category_id ?? category.id
  if (candidate === undefined || candidate === null) {
    return null
  }

  return String(candidate)
}

function parseGroupCategoryName(group: unknown, categoryId: string): string {
  const record = (group ?? {}) as { group_category?: unknown }
  const category = (record.group_category ?? {}) as { name?: unknown }
  return typeof category.name === "string"
    ? category.name
    : `Group Set ${categoryId}`
}

function deriveGroupSetSummariesFromCourseGroups(
  groups: unknown[],
): LmsGroupSetSummary[] {
  const byCategoryId = new Map<
    string,
    { id: string; name: string; groupCount: number }
  >()

  for (const group of groups) {
    const categoryId = parseGroupCategoryId(group)
    if (categoryId === null) {
      continue
    }

    const existing = byCategoryId.get(categoryId)
    if (existing) {
      existing.groupCount += 1
      continue
    }

    byCategoryId.set(categoryId, {
      id: categoryId,
      name: parseGroupCategoryName(group, categoryId),
      groupCount: 1,
    })
  }

  return [...byCategoryId.values()]
}

export async function fetchGroupSetSummaries(
  http: HttpPort,
  draft: LmsConnectionDraft,
  courseId: string,
  signal?: AbortSignal,
): Promise<LmsGroupSetSummary[]> {
  try {
    const groupSets = await fetchPaginatedArray(
      http,
      draft,
      `/courses/${encodeURIComponent(courseId)}/group_categories?per_page=100`,
      signal,
    )

    return groupSets.map(toGroupSetSummary)
  } catch (error) {
    if (!isCanvasAuthStatusError(error)) {
      throw error
    }

    const groups = await fetchPaginatedArray(
      http,
      draft,
      `/courses/${encodeURIComponent(
        courseId,
      )}/groups?include[]=group_category&per_page=100`,
      signal,
    )
    return deriveGroupSetSummariesFromCourseGroups(groups)
  }
}

export async function fetchGroupSetName(
  http: HttpPort,
  draft: LmsConnectionDraft,
  courseId: string,
  groupSetId: string,
  signal?: AbortSignal,
): Promise<string> {
  const response = await canvasRequest(
    http,
    draft,
    `/group_categories/${encodeURIComponent(groupSetId)}`,
    signal,
  )

  if (response.status < 200 || response.status >= 300) {
    try {
      const groupSets = await fetchGroupSetSummaries(
        http,
        draft,
        courseId,
        signal,
      )
      const matched = groupSets.find((entry) => entry.id === groupSetId)
      if (matched && matched.name.trim() !== "") {
        return matched.name
      }
    } catch {
      // Fall through to generic fallback name.
    }
    return `Group Set ${groupSetId}`
  }

  const record = (response.data ?? {}) as { name?: unknown }
  return typeof record.name === "string"
    ? record.name
    : `Group Set ${groupSetId}`
}

export async function fetchGroupsForSet(
  http: HttpPort,
  draft: LmsConnectionDraft,
  courseId: string,
  groupSetId: string,
  signal?: AbortSignal,
  onProgress?: (message: string) => void,
): Promise<RemoteLmsGroup[]> {
  let groups: unknown[]
  try {
    groups = await fetchPaginatedArray(
      http,
      draft,
      `/group_categories/${encodeURIComponent(groupSetId)}/groups?per_page=100`,
      signal,
      (page, loaded) => {
        onProgress?.(`Fetched group page ${page} (${loaded} groups loaded)`)
      },
    )
  } catch (error) {
    if (!isCanvasAuthStatusError(error)) {
      throw error
    }

    const courseGroups = await fetchPaginatedArray(
      http,
      draft,
      `/courses/${encodeURIComponent(courseId)}/groups?per_page=100`,
      signal,
      (page, loaded) => {
        onProgress?.(`Fetched group page ${page} (${loaded} groups loaded)`)
      },
    )
    groups = courseGroups.filter(
      (group) => parseGroupCategoryId(group) === groupSetId,
    )
  }

  const result: RemoteLmsGroup[] = []
  for (const group of groups) {
    const record = group as { id?: unknown; name?: unknown }
    const groupId = String(record.id ?? "")
    const groupName =
      typeof record.name === "string" ? record.name : `Group ${groupId}`
    const memberships = await fetchPaginatedArray(
      http,
      draft,
      `/groups/${encodeURIComponent(groupId)}/memberships?filter_states[]=accepted&per_page=100`,
      signal,
      (_page, loaded) => {
        onProgress?.(
          `Loading members for group ${groupName} (${loaded} loaded)`,
        )
      },
    )

    result.push(toGroup(group, toGroupMemberIds(memberships)))
  }

  return result
}
