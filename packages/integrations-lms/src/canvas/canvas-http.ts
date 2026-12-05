import { resolveUserAgent } from "@repo-edu/domain/connection"
import type { HttpPort, HttpResponse } from "@repo-edu/host-runtime-contract"
import type { LmsConnectionDraft } from "@repo-edu/integrations-lms-contract"

class CanvasRequestStatusError extends Error {
  readonly status: number

  constructor(status: number) {
    super(`Canvas request failed with status ${status}.`)
    this.name = "CanvasRequestStatusError"
    this.status = status
  }
}

function resolveApiBase(draft: LmsConnectionDraft): string {
  const base = draft.baseUrl.replace(/\/+$/, "")
  return base.endsWith("/api/v1") ? base : `${base}/api/v1`
}

function createHeaders(draft: LmsConnectionDraft): Record<string, string> {
  return {
    Authorization: `Bearer ${draft.token}`,
    Accept: "application/json",
    "User-Agent": resolveUserAgent(draft),
  }
}

function resolveUrl(draft: LmsConnectionDraft, pathOrUrl: string): string {
  if (/^https?:\/\//.test(pathOrUrl)) {
    return pathOrUrl
  }

  return `${resolveApiBase(draft)}${pathOrUrl}`
}

export async function canvasRequest(
  http: HttpPort,
  draft: LmsConnectionDraft,
  pathOrUrl: string,
  signal?: AbortSignal,
): Promise<{ status: number; headers: Record<string, string>; data: unknown }> {
  const response = await http.fetch({
    url: resolveUrl(draft, pathOrUrl),
    method: "GET",
    headers: createHeaders(draft),
    signal,
  })

  return {
    status: response.status,
    headers: response.headers,
    data: parseJsonBody(response),
  }
}

function parseJsonBody(response: HttpResponse): unknown {
  if (response.body === "") {
    return null
  }

  try {
    return JSON.parse(response.body)
  } catch {
    return response.body
  }
}

function extractNextLink(linkHeader: string | undefined): string | null {
  if (!linkHeader) {
    return null
  }

  const parts = linkHeader.split(",")
  for (const part of parts) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/)
    if (match?.[2] === "next") {
      return match[1]
    }
  }

  return null
}

export async function fetchPaginatedArray(
  http: HttpPort,
  draft: LmsConnectionDraft,
  initialPath: string,
  signal?: AbortSignal,
  onPage?: (page: number, loaded: number) => void,
): Promise<unknown[]> {
  const items: unknown[] = []
  let nextUrl: string | null = initialPath
  let page = 0

  while (nextUrl) {
    page += 1
    const response = await canvasRequest(http, draft, nextUrl, signal)
    if (response.status < 200 || response.status >= 300) {
      throw new CanvasRequestStatusError(response.status)
    }

    if (Array.isArray(response.data)) {
      items.push(...response.data)
    }

    onPage?.(page, items.length)
    nextUrl = extractNextLink(response.headers.link)
  }

  return items
}

export function isCanvasAuthStatusError(error: unknown): boolean {
  return (
    error instanceof CanvasRequestStatusError &&
    (error.status === 401 || error.status === 403)
  )
}
