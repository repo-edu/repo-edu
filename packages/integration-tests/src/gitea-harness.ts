import type { GitConnectionDraft } from "@repo-edu/integrations-git-contract"
import type {
  GitProviderHarness,
  IntegrationPullRequest,
  IntegrationTeam,
} from "./git-provider-harness.js"
import { giteaFetch, giteaFetchPages, tokenAuthHeader } from "./gitea-api.js"
import {
  createAdminToken,
  createTeacher,
  createTeacherToken,
  ensureGiteaReady,
} from "./gitea-setup.js"

export function createGiteaHarness(): GitProviderHarness {
  const baseUrl = process.env.INTEGRATION_GITEA_URL ?? ""
  let adminToken: string | null = null
  let teacherToken: string | null = null

  const getAdminToken = (): string => {
    if (adminToken === null) {
      throw new Error("Gitea admin token is not initialized.")
    }
    return adminToken
  }

  const getTeacherToken = (): string => {
    if (teacherToken === null) {
      throw new Error("Gitea teacher token is not initialized.")
    }
    return teacherToken
  }

  const getAdminAuth = (): string => tokenAuthHeader(getAdminToken())
  const getTeacherAuth = (): string => tokenAuthHeader(getTeacherToken())

  const getConnectionDraft = (): GitConnectionDraft => ({
    provider: "gitea",
    baseUrl,
    token: getTeacherToken(),
  })

  return {
    label: "Gitea",
    missingConfiguration: baseUrl === "" ? ["INTEGRATION_GITEA_URL"] : [],
    supportsUserProvisioning: true,
    fixtureGitUsernames: [],
    async ensureReady() {
      await ensureGiteaReady(baseUrl)
      adminToken = await createAdminToken(baseUrl)
      await createTeacher(baseUrl, adminToken)
      teacherToken = await createTeacherToken(baseUrl)
    },
    getConnectionDraft,
    async createOrganization(orgName: string): Promise<string> {
      const { status } = await giteaFetch(baseUrl, "/orgs", {
        method: "POST",
        auth: getTeacherAuth(),
        body: { username: orgName, visibility: "private" },
      })

      if (status !== 201 && status !== 422) {
        throw new Error(`Failed to create org '${orgName}' (${status}).`)
      }
      return orgName
    },
    async cleanupOrganization(
      orgName: string,
      _resourcePrefix: string,
    ): Promise<void> {
      const auth = getAdminAuth()

      const repositories = await giteaFetchPages(
        baseUrl,
        `/orgs/${orgName}/repos`,
        auth,
      )
      for (const repo of repositories as Array<{ name: string }>) {
        const remove = await giteaFetch(
          baseUrl,
          `/repos/${orgName}/${repo.name}`,
          {
            method: "DELETE",
            auth,
          },
        )
        if (remove.status !== 204 && remove.status !== 404) {
          throw new Error(
            `Failed to delete Gitea repository '${orgName}/${repo.name}' (${remove.status}): ${JSON.stringify(remove.data)}`,
          )
        }
      }

      const teams = await giteaFetchPages(
        baseUrl,
        `/orgs/${orgName}/teams`,
        auth,
      )
      for (const team of teams as Array<{ id: number; name: string }>) {
        if (team.name === "Owners") {
          continue
        }
        const remove = await giteaFetch(baseUrl, `/teams/${team.id}`, {
          method: "DELETE",
          auth,
        })
        if (remove.status !== 204 && remove.status !== 404) {
          throw new Error(
            `Failed to delete Gitea team '${team.name}' (${remove.status}): ${JSON.stringify(remove.data)}`,
          )
        }
      }

      const removeOrganization = await giteaFetch(baseUrl, `/orgs/${orgName}`, {
        method: "DELETE",
        auth,
      })
      if (
        removeOrganization.status !== 204 &&
        removeOrganization.status !== 404
      ) {
        throw new Error(
          `Failed to delete Gitea organization '${orgName}' (${removeOrganization.status}): ${JSON.stringify(removeOrganization.data)}`,
        )
      }
    },
    async seedUsers(usernames: string[]): Promise<void> {
      for (const username of usernames) {
        const { status } = await giteaFetch(baseUrl, "/admin/users", {
          method: "POST",
          auth: getAdminAuth(),
          body: {
            username,
            email: `${username}@test.local`,
            password: "test-user-pw-00",
            must_change_password: false,
          },
        })

        if (status !== 201 && status !== 422) {
          throw new Error(`Failed to create user '${username}' (${status}).`)
        }
      }
    },
    async seedTemplateRepository(orgName: string, repoName: string) {
      const createResult = await giteaFetch(baseUrl, `/orgs/${orgName}/repos`, {
        method: "POST",
        auth: getAdminAuth(),
        body: {
          name: repoName,
          auto_init: true,
          private: true,
          template: false,
        },
      })

      if (createResult.status !== 201 && createResult.status !== 409) {
        throw new Error(
          `Failed to create template repo '${orgName}/${repoName}' (${createResult.status}).`,
        )
      }

      const patchResult = await giteaFetch(
        baseUrl,
        `/repos/${orgName}/${repoName}`,
        {
          method: "PATCH",
          auth: getAdminAuth(),
          body: { template: true },
        },
      )

      if (patchResult.status !== 200) {
        throw new Error(
          `Failed to mark '${orgName}/${repoName}' as template (${patchResult.status}).`,
        )
      }
    },
    async seedOrganizationRepository(
      orgName: string,
      repoName: string,
      options?: { autoInit?: boolean },
    ): Promise<void> {
      const createResult = await giteaFetch(baseUrl, `/orgs/${orgName}/repos`, {
        method: "POST",
        auth: getAdminAuth(),
        body: {
          name: repoName,
          auto_init: options?.autoInit ?? true,
          private: true,
          template: false,
        },
      })

      if (createResult.status !== 201 && createResult.status !== 409) {
        throw new Error(
          `Failed to create repo '${orgName}/${repoName}' (${createResult.status}).`,
        )
      }
    },
    async readRepositoryFile(
      orgName: string,
      repoName: string,
      branchName: string,
      path: string,
    ): Promise<string | null> {
      const result = await giteaFetch(
        baseUrl,
        `/repos/${orgName}/${repoName}/contents/${encodeURIComponent(path)}?ref=${encodeURIComponent(branchName)}`,
        { auth: getTeacherAuth() },
      )
      if (result.status === 404) {
        return null
      }
      const file = result.data as {
        type?: unknown
        content?: unknown
        encoding?: unknown
      } | null
      if (
        result.status !== 200 ||
        file?.type !== "file" ||
        typeof file.content !== "string" ||
        file.encoding !== "base64"
      ) {
        throw new Error(
          `Failed to read Gitea file '${orgName}/${repoName}:${branchName}:${path}' (${result.status}): ${JSON.stringify(result.data)}`,
        )
      }
      return Buffer.from(file.content, "base64").toString("utf8")
    },
    async listPullRequests(
      orgName: string,
      repoName: string,
    ): Promise<IntegrationPullRequest[]> {
      const pulls = await giteaFetchPages(
        baseUrl,
        `/repos/${orgName}/${repoName}/pulls?state=open`,
        getTeacherAuth(),
      )
      return pulls.map((entry) => {
        const pull = entry as {
          head?: { ref?: unknown } | null
          base?: { ref?: unknown } | null
          html_url?: unknown
        }
        if (
          typeof pull.head?.ref !== "string" ||
          typeof pull.base?.ref !== "string" ||
          typeof pull.html_url !== "string"
        ) {
          throw new Error(
            `Gitea answered an unreadable pull request for '${orgName}/${repoName}'.`,
          )
        }
        return {
          headBranch: pull.head.ref,
          baseBranch: pull.base.ref,
          url: pull.html_url,
        }
      })
    },
    async verifyRepositoriesExist(
      orgName: string,
      names: string[],
    ): Promise<string[]> {
      const existing: string[] = []
      for (const name of names) {
        const { status } = await giteaFetch(
          baseUrl,
          `/repos/${orgName}/${name}`,
          {
            auth: getTeacherAuth(),
          },
        )
        if (status === 200) {
          existing.push(name)
        }
      }
      return existing
    },
    async verifyTeams(orgName: string): Promise<IntegrationTeam[]> {
      const teams = await giteaFetchPages(
        baseUrl,
        `/orgs/${orgName}/teams`,
        getTeacherAuth(),
      )

      return (teams as Array<{ id: number; name: string }>).map((team) => ({
        id: team.id,
        name: team.name,
      }))
    },
    async verifyTeamMembers(
      _orgName: string,
      team: IntegrationTeam,
    ): Promise<string[]> {
      const teamId =
        typeof team.id === "number" ? team.id : Number.parseInt(team.id, 10)
      if (!Number.isFinite(teamId)) {
        throw new Error(`Invalid Gitea team id '${String(team.id)}'.`)
      }

      const { status, data } = await giteaFetch(
        baseUrl,
        `/teams/${teamId}/members`,
        { auth: getTeacherAuth() },
      )

      if (status !== 200) {
        throw new Error(
          `Failed to list members for team ${teamId} (${status}).`,
        )
      }

      return (data as Array<{ login: string }>).map((member) => member.login)
    },
    async verifyTeamRepos(
      _orgName: string,
      team: IntegrationTeam,
    ): Promise<string[]> {
      const teamId =
        typeof team.id === "number" ? team.id : Number.parseInt(team.id, 10)
      if (!Number.isFinite(teamId)) {
        throw new Error(`Invalid Gitea team id '${String(team.id)}'.`)
      }

      const { status, data } = await giteaFetch(
        baseUrl,
        `/teams/${teamId}/repos`,
        {
          auth: getTeacherAuth(),
        },
      )

      if (status !== 200) {
        throw new Error(`Failed to list repos for team ${teamId} (${status}).`)
      }

      return (data as Array<{ name: string }>).map((repo) => repo.name)
    },
  }
}
