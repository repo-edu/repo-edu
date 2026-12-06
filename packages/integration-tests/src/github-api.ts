import { fetchGitHubIntegration } from "./github-request-admission.js"

export function resolveApiBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/, "")
  if (normalized === "" || normalized === "https://github.com") {
    return "https://api.github.com"
  }
  if (normalized === "http://github.com") {
    return "https://api.github.com"
  }
  return `${normalized}/api/v3`
}

type GitHubResponse = {
  status: number
  data: unknown
}

export async function githubFetch(
  apiBase: string,
  token: string,
  path: string,
  options?: {
    method?: string
    body?: unknown
  },
): Promise<GitHubResponse> {
  const response = await fetchGitHubIntegration(`${apiBase}${path}`, {
    method: options?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body:
      options?.body === undefined ? undefined : JSON.stringify(options.body),
  })

  const text = await response.text()
  if (text === "") {
    return {
      status: response.status,
      data: null,
    }
  }
  try {
    return {
      status: response.status,
      data: JSON.parse(text),
    }
  } catch {
    return {
      status: response.status,
      data: text,
    }
  }
}

export async function githubFetchPages(
  apiBase: string,
  token: string,
  path: string,
): Promise<unknown[]> {
  const entries: unknown[] = []
  for (let page = 1; page <= 100; page += 1) {
    const separator = path.includes("?") ? "&" : "?"
    const result = await githubFetch(
      apiBase,
      token,
      `${path}${separator}per_page=100&page=${page}`,
    )
    if (result.status !== 200 || !Array.isArray(result.data)) {
      throw new Error(
        `Failed to list GitHub resources at '${path}' (${result.status}): ${JSON.stringify(result.data)}`,
      )
    }
    entries.push(...result.data)
    if (result.data.length < 100) {
      return entries
    }
  }
  throw new Error(`GitHub pagination exceeded 100 pages at '${path}'.`)
}
