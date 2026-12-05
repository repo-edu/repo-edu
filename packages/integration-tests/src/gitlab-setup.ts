import { findUserId, gitLabFetch, resolveGroupId, sleep } from "./gitlab-api.js"

const TEACHER = {
  username: "integration-teacher",
  password: "S9mR4tK8qP2vX7nL5dH1cB6wF3zJ",
} as const

export async function waitForGitLab(
  host: string,
  token: string,
): Promise<void> {
  const maxAttempts = 120
  const intervalMs = 2000

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const version = await gitLabFetch(host, token, "/version")
      if (version.status === 200) {
        return
      }
    } catch {
      // Retry while service starts.
    }

    if (attempt === maxAttempts) {
      throw new Error(
        `GitLab at ${host} did not become ready within ${(maxAttempts * intervalMs) / 1000}s.`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

export async function ensureParentGroup(
  host: string,
  token: string,
  groupPath: string,
): Promise<number> {
  const existing = await resolveGroupId(host, token, groupPath)
  if (existing !== null) {
    return existing
  }

  const segments = groupPath.split("/").filter(Boolean)
  if (segments.length !== 1) {
    throw new Error(
      `INTEGRATION_GITLAB_PARENT_GROUP must be a single segment when auto-creating. Received '${groupPath}'.`,
    )
  }

  const create = await gitLabFetch(host, token, "/groups", {
    method: "POST",
    body: {
      name: groupPath,
      path: groupPath,
      visibility: "private",
    },
  })

  if (create.status !== 201 && create.status !== 409 && create.status !== 400) {
    throw new Error(
      `Failed to create parent group '${groupPath}' (${create.status}): ${JSON.stringify(create.data)}`,
    )
  }

  const resolved = await resolveGroupId(host, token, groupPath)
  if (resolved === null) {
    throw new Error(`Failed to resolve parent group '${groupPath}'.`)
  }
  return resolved
}

export async function ensureTeacher(
  host: string,
  adminToken: string,
): Promise<number> {
  const existing = await findUserId(host, adminToken, TEACHER.username)
  if (existing !== null) {
    return existing
  }

  const create = await gitLabFetch(host, adminToken, "/users", {
    method: "POST",
    body: {
      email: `${TEACHER.username}@test.local`,
      username: TEACHER.username,
      name: "Integration Teacher",
      password: TEACHER.password,
      skip_confirmation: true,
    },
  })
  if (create.status === 201) {
    const teacherId = (create.data as { id?: unknown }).id
    if (typeof teacherId !== "number") {
      throw new Error("GitLab teacher response did not contain an id.")
    }
    return teacherId
  }

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const concurrent = await findUserId(host, adminToken, TEACHER.username)
    if (concurrent !== null) {
      return concurrent
    }
    await sleep(500)
  }

  throw new Error(
    `Failed to create GitLab teacher (${create.status}): ${JSON.stringify(create.data)}`,
  )
}

export async function ensureGroupOwner(
  host: string,
  adminToken: string,
  groupId: number,
  userId: number,
): Promise<void> {
  const create = await gitLabFetch(
    host,
    adminToken,
    `/groups/${groupId}/members`,
    {
      method: "POST",
      body: { user_id: userId, access_level: 50 },
    },
  )
  if (create.status === 201) {
    return
  }

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const membership = await gitLabFetch(
      host,
      adminToken,
      `/groups/${groupId}/members/${userId}`,
    )
    if (membership.status === 200) {
      if ((membership.data as { access_level?: unknown }).access_level === 50) {
        return
      }
      const update = await gitLabFetch(
        host,
        adminToken,
        `/groups/${groupId}/members/${userId}`,
        {
          method: "PUT",
          body: { access_level: 50 },
        },
      )
      if (update.status === 200) {
        return
      }
    }
    await sleep(500)
  }

  throw new Error(
    `Failed to add GitLab teacher to parent group (${create.status}): ${JSON.stringify(create.data)}`,
  )
}

export async function createTeacherToken(
  host: string,
  adminToken: string,
  teacherId: number,
): Promise<string> {
  const expiresAt = new Date()
  expiresAt.setUTCFullYear(expiresAt.getUTCFullYear() + 1)
  const create = await gitLabFetch(
    host,
    adminToken,
    `/users/${teacherId}/personal_access_tokens`,
    {
      method: "POST",
      body: {
        name: `integration-teacher-${Date.now()}`,
        scopes: ["api"],
        expires_at: expiresAt.toISOString().slice(0, 10),
      },
    },
  )
  if (create.status !== 201) {
    throw new Error(
      `Failed to create GitLab teacher token (${create.status}): ${JSON.stringify(create.data)}`,
    )
  }
  const token = (create.data as { token?: unknown }).token
  if (typeof token !== "string" || token === "") {
    throw new Error("GitLab teacher token response did not contain a token.")
  }
  return token
}
