import type {
  PersistedGitConnection,
  PersistedLlmConnection,
  PersistedLmsConnection,
} from "@repo-edu/domain/connection"
import type { PersistedAppCredentials } from "@repo-edu/domain/settings"

export type CredentialEvent =
  | { type: "set-active-git-connection"; id: string | null }
  | { type: "add-lms-connection"; connection: PersistedLmsConnection }
  | {
      type: "update-lms-connection"
      id: string
      connection: PersistedLmsConnection
    }
  | { type: "remove-lms-connection"; id: string }
  | { type: "add-git-connection"; connection: PersistedGitConnection }
  | {
      type: "update-git-connection"
      id: string
      connection: PersistedGitConnection
    }
  | { type: "remove-git-connection"; id: string }
  | { type: "set-active-llm-connection"; id: string | null }
  | { type: "add-llm-connection"; connection: PersistedLlmConnection }
  | {
      type: "update-llm-connection"
      id: string
      connection: PersistedLlmConnection
    }
  | { type: "remove-llm-connection"; id: string }

export type RemovedCredential =
  | { kind: "lms"; id: string }
  | { kind: "git"; id: string }
  | { kind: "llm"; id: string }

export function credentialRemovalFromEvent(
  event: CredentialEvent,
): RemovedCredential | null {
  switch (event.type) {
    case "remove-lms-connection":
      return { kind: "lms", id: event.id }
    case "remove-git-connection":
      return { kind: "git", id: event.id }
    case "remove-llm-connection":
      return { kind: "llm", id: event.id }
    default:
      return null
  }
}

export function reduceCredentials(
  credentials: PersistedAppCredentials,
  event: CredentialEvent,
): PersistedAppCredentials {
  let next: PersistedAppCredentials
  switch (event.type) {
    case "set-active-git-connection":
      next = { ...credentials, activeGitConnectionId: event.id }
      break
    case "add-lms-connection":
      next = {
        ...credentials,
        lmsConnections: [...credentials.lmsConnections, event.connection],
      }
      break
    case "update-lms-connection":
      next = {
        ...credentials,
        lmsConnections: credentials.lmsConnections.map((value) =>
          value.id === event.id ? event.connection : value,
        ),
      }
      break
    case "remove-lms-connection":
      return {
        ...credentials,
        lmsConnections: credentials.lmsConnections.filter(
          (value) => value.id !== event.id,
        ),
      }
    case "add-git-connection":
      next = {
        ...credentials,
        gitConnections: [...credentials.gitConnections, event.connection],
      }
      break
    case "update-git-connection":
      next = {
        ...credentials,
        gitConnections: credentials.gitConnections.map((value) =>
          value.id === event.id ? event.connection : value,
        ),
      }
      break
    case "remove-git-connection":
      return {
        ...credentials,
        gitConnections: credentials.gitConnections.filter(
          (value) => value.id !== event.id,
        ),
        activeGitConnectionId:
          credentials.activeGitConnectionId === event.id
            ? null
            : credentials.activeGitConnectionId,
      }
    case "set-active-llm-connection":
      next = { ...credentials, activeLlmConnectionId: event.id }
      break
    case "add-llm-connection":
      next = {
        ...credentials,
        llmConnections: [...credentials.llmConnections, event.connection],
      }
      break
    case "update-llm-connection":
      next = {
        ...credentials,
        llmConnections: credentials.llmConnections.map((value) =>
          value.id === event.id ? event.connection : value,
        ),
      }
      break
    case "remove-llm-connection":
      return {
        ...credentials,
        llmConnections: credentials.llmConnections.filter(
          (value) => value.id !== event.id,
        ),
        activeLlmConnectionId:
          credentials.activeLlmConnectionId === event.id
            ? null
            : credentials.activeLlmConnectionId,
      }
  }
  return next
}
