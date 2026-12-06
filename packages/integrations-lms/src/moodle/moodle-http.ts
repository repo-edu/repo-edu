import { resolveUserAgent } from "@repo-edu/domain/connection"
import type { HttpPort, HttpResponse } from "@repo-edu/host-runtime-contract"
import type { LmsConnectionDraft } from "@repo-edu/integrations-lms-contract"

type MoodleFunction =
  | "core_webservice_get_site_info"
  | "core_course_get_courses"
  | "core_enrol_get_enrolled_users"
  | "core_group_get_course_groupings"
  | "core_group_get_course_groups"

function resolveEndpoint(draft: LmsConnectionDraft): string {
  const base = draft.baseUrl.replace(/\/+$/, "")
  return base.endsWith("/webservice/rest/server.php")
    ? base
    : `${base}/webservice/rest/server.php`
}

function buildMoodleUrl(
  draft: LmsConnectionDraft,
  fn: MoodleFunction,
  params: Record<string, string>,
): string {
  const search = new URLSearchParams({
    wstoken: draft.token,
    moodlewsrestformat: "json",
    wsfunction: fn,
    ...params,
  })

  return `${resolveEndpoint(draft)}?${search.toString()}`
}

function parseResponseBody(response: HttpResponse): unknown {
  if (response.body === "") {
    return null
  }

  try {
    return JSON.parse(response.body)
  } catch {
    return response.body
  }
}

function isMoodleException(data: unknown): boolean {
  if (typeof data !== "object" || data === null) {
    return false
  }

  return typeof (data as { exception?: unknown }).exception === "string"
}

export async function moodleRequest(
  http: HttpPort,
  draft: LmsConnectionDraft,
  fn: MoodleFunction,
  params: Record<string, string>,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await http.fetch({
    url: buildMoodleUrl(draft, fn, params),
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": resolveUserAgent(draft),
    },
    signal,
  })

  const data = parseResponseBody(response)
  if (
    response.status < 200 ||
    response.status >= 300 ||
    isMoodleException(data)
  ) {
    throw new Error(`Moodle request failed for ${fn}.`)
  }

  return data
}
