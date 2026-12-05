export function basicAuthHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
}

export function tokenAuthHeader(token: string): string {
  return `token ${token}`
}

export async function giteaFetch(
  baseUrl: string,
  path: string,
  options: {
    method?: string
    auth: string
    body?: unknown
  },
): Promise<{ status: number; data: unknown }> {
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method: options.method ?? "GET",
    headers: {
      Authorization: options.auth,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  })

  let data: unknown = null
  const text = await response.text()
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }

  return { status: response.status, data }
}

export async function giteaFetchPages(
  baseUrl: string,
  path: string,
  auth: string,
): Promise<unknown[]> {
  const entries: unknown[] = []
  for (let page = 1; page <= 100; page += 1) {
    const separator = path.includes("?") ? "&" : "?"
    const result = await giteaFetch(
      baseUrl,
      `${path}${separator}limit=50&page=${page}`,
      { auth },
    )
    if (result.status !== 200 || !Array.isArray(result.data)) {
      throw new Error(
        `Failed to list Gitea resources at '${path}' (${result.status}): ${JSON.stringify(result.data)}`,
      )
    }
    entries.push(...result.data)
    if (result.data.length < 50) {
      return entries
    }
  }
  throw new Error(`Gitea pagination exceeded 100 pages at '${path}'.`)
}
