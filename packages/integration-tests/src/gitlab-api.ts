export function resolveHost(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/, "")
  return normalized.endsWith("/api/v4")
    ? normalized.slice(0, -"/api/v4".length)
    : normalized
}

type GitLabResponse = {
  status: number
  data: unknown
}

export async function gitLabFetch(
  host: string,
  token: string,
  path: string,
  options?: {
    method?: string
    body?: unknown
  },
): Promise<GitLabResponse> {
  const response = await fetch(`${host}/api/v4${path}`, {
    method: options?.method ?? "GET",
    headers: {
      "private-token": token,
      Accept: "application/json",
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

export async function gitLabFetchPages(
  host: string,
  token: string,
  path: string,
): Promise<unknown[]> {
  const entries: unknown[] = []
  for (let page = 1; page <= 100; page += 1) {
    const separator = path.includes("?") ? "&" : "?"
    const result = await gitLabFetch(
      host,
      token,
      `${path}${separator}per_page=100&page=${page}`,
    )
    if (result.status !== 200 || !Array.isArray(result.data)) {
      throw new Error(
        `Failed to list GitLab resources at '${path}' (${result.status}): ${JSON.stringify(result.data)}`,
      )
    }
    entries.push(...result.data)
    if (result.data.length < 100) {
      return entries
    }
  }
  throw new Error(`GitLab pagination exceeded 100 pages at '${path}'.`)
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function resolveGroupId(
  host: string,
  token: string,
  groupPath: string,
): Promise<number | null> {
  const result = await gitLabFetch(
    host,
    token,
    `/groups/${encodeURIComponent(groupPath)}`,
  )
  if (result.status === 404) {
    return null
  }
  if (result.status !== 200) {
    throw new Error(
      `Failed to resolve group '${groupPath}' (${result.status}): ${JSON.stringify(result.data)}`,
    )
  }
  const id = (result.data as { id?: unknown }).id
  return typeof id === "number" ? id : null
}

export async function findUserId(
  host: string,
  adminToken: string,
  username: string,
): Promise<number | null> {
  const users = await gitLabFetchPages(
    host,
    adminToken,
    `/users?username=${encodeURIComponent(username)}`,
  )
  const match = users.find(
    (entry) => (entry as { username?: unknown }).username === username,
  ) as { id?: unknown } | undefined
  return typeof match?.id === "number" ? match.id : null
}
