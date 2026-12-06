import type { RepositoryListNamespaceResult } from "@repo-edu/application-contract"
import {
  defaultAppCredentials,
  type PersistedAppCredentials,
} from "@repo-edu/domain/settings"
import type {
  CloneAllListingResult,
  CloneAllPublishedListingInput,
  CloneAllSafeListingInput,
} from "../components/tabs/groups-assignments/GroupSetGroupsTable/clone-all-repositories.js"

export const firstCredentials: PersistedAppCredentials = {
  ...defaultAppCredentials,
  gitConnections: [
    {
      id: "connection-1",
      provider: "github",
      baseUrl: "https://github.com",
      token: "secret-token-1",
    },
  ],
}

export const secondCredentials: PersistedAppCredentials = {
  ...firstCredentials,
  gitConnections: [
    {
      ...firstCredentials.gitConnections[0],
      token: "secret-token-2",
    },
  ],
}

export const initialInput: CloneAllSafeListingInput = {
  connectionId: "connection-1",
  namespace: "course-org",
  filter: "lab-*",
  includeArchived: false,
}

export const initialPublishedInput: CloneAllPublishedListingInput = {
  admissionId: initialInput,
  credentials: firstCredentials,
}

export const listingResult: RepositoryListNamespaceResult = {
  repositories: [
    {
      name: "lab-1",
      identifier: "team-a/lab-1",
      archived: false,
    },
  ],
}

export const cachedListingResult: CloneAllListingResult = {
  credentials: firstCredentials,
  result: listingResult,
}
