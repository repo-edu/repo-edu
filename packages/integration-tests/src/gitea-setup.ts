import { basicAuthHeader, giteaFetch, tokenAuthHeader } from "./gitea-api.js"

const ADMIN_USERNAME = "test-admin"
const ADMIN_PASSWORD = "test-admin-pw"
const TEACHER = {
  username: "integration-teacher",
  password: "test-user-pw-00",
} as const

export async function ensureGiteaReady(baseUrl: string): Promise<void> {
  const maxAttempts = 30
  const intervalMs = 1000

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(`${baseUrl}/api/v1/version`)
      if (response.status === 200) {
        return
      }
    } catch {
      // Connection refused — retry.
    }
    if (attempt === maxAttempts) {
      throw new Error(
        `Gitea at ${baseUrl} did not become ready within ${maxAttempts}s.`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

export async function createAdminToken(baseUrl: string): Promise<string> {
  const tokenName = `integration-admin-${Date.now()}`
  const { status, data } = await giteaFetch(
    baseUrl,
    `/users/${ADMIN_USERNAME}/tokens`,
    {
      method: "POST",
      auth: basicAuthHeader(ADMIN_USERNAME, ADMIN_PASSWORD),
      body: {
        name: tokenName,
        scopes: [
          "read:admin",
          "write:admin",
          "read:organization",
          "write:organization",
          "read:repository",
          "write:repository",
          "read:user",
          "write:user",
        ],
      },
    },
  )

  if (status !== 201) {
    throw new Error(
      `Failed to create admin token (${status}): ${JSON.stringify(data)}`,
    )
  }

  const token = (data as { sha1?: string }).sha1
  if (!token) {
    throw new Error("Admin token response did not contain sha1 field.")
  }
  return token
}

export async function createTeacher(
  baseUrl: string,
  adminToken: string,
): Promise<void> {
  const { status, data } = await giteaFetch(baseUrl, "/admin/users", {
    method: "POST",
    auth: tokenAuthHeader(adminToken),
    body: {
      username: TEACHER.username,
      email: `${TEACHER.username}@test.local`,
      password: TEACHER.password,
      must_change_password: false,
    },
  })

  if (status !== 201 && status !== 422) {
    throw new Error(
      `Failed to create Gitea teacher (${status}): ${JSON.stringify(data)}`,
    )
  }
}

export async function createTeacherToken(baseUrl: string): Promise<string> {
  const { status, data } = await giteaFetch(
    baseUrl,
    `/users/${TEACHER.username}/tokens`,
    {
      method: "POST",
      auth: basicAuthHeader(TEACHER.username, TEACHER.password),
      body: {
        name: `integration-teacher-${Date.now()}`,
        scopes: [
          "read:organization",
          "write:organization",
          "read:repository",
          "write:repository",
          "read:user",
          "write:user",
        ],
      },
    },
  )

  if (status !== 201) {
    throw new Error(
      `Failed to create Gitea teacher token (${status}): ${JSON.stringify(data)}`,
    )
  }

  const token = (data as { sha1?: string }).sha1
  if (!token) {
    throw new Error("Gitea teacher token response did not contain sha1 field.")
  }
  return token
}
