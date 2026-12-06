import { gitConnectionDisplayLabel } from "@repo-edu/domain/connection"
import {
  gitNamespaceTerminology,
  normalizeGitNamespaceInput,
} from "@repo-edu/domain/repository-namespace"
import {
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@repo-edu/ui"
import type { RepoOperations } from "./use-repo-operations.js"

type SharedRepositoryFieldsProps = {
  readonly groupSetId: string
  readonly operations: RepoOperations
  readonly onNamespaceSearch?: () => void
}

export function SharedRepositoryFields({
  groupSetId,
  operations,
  onNamespaceSearch,
}: SharedRepositoryFieldsProps) {
  const rawNamespace = operations.organization ?? ""
  const baseUrl = (operations.activeGitConnection?.baseUrl ?? "").replace(
    /\/+$/,
    "",
  )
  const inputRevealsConnection =
    operations.gitConnections.length === 1 &&
    baseUrl.length > 0 &&
    rawNamespace.includes(baseUrl)

  return (
    <div className="grid gap-3 md:grid-cols-[1fr_auto]">
      <NamespaceField
        groupSetId={groupSetId}
        operations={operations}
        onNamespaceSearch={onNamespaceSearch}
      />
      {!inputRevealsConnection && (
        <GitConnectionField groupSetId={groupSetId} operations={operations} />
      )}
    </div>
  )
}

function NamespaceField({
  groupSetId,
  operations,
  onNamespaceSearch,
}: SharedRepositoryFieldsProps) {
  const id = `group-set-${groupSetId}-namespace`
  const connection = operations.activeGitConnection
  const { label, sampleSlug } = gitNamespaceTerminology(connection?.provider)
  const baseUrl = (connection?.baseUrl ?? "").replace(/\/+$/, "")
  const placeholder = baseUrl
    ? `${sampleSlug} or ${baseUrl}/${sampleSlug}`
    : sampleSlug
  const raw = operations.organization ?? ""
  const normalized = normalizeGitNamespaceInput(raw)
  const showPreview = raw.length > 0 && raw !== normalized

  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={raw}
        onChange={(event) =>
          operations.setOrganization(event.target.value || null)
        }
        onKeyDown={(event) => {
          if (event.key !== "Enter" || onNamespaceSearch === undefined) return
          event.preventDefault()
          onNamespaceSearch()
        }}
        placeholder={placeholder}
      />
      {onNamespaceSearch && (
        <p className="text-xs text-muted-foreground">Press Enter to search.</p>
      )}
      {showPreview && (
        <p className="text-xs text-muted-foreground">
          → {normalized === "" ? "(no namespace found)" : normalized}
        </p>
      )}
    </div>
  )
}

function GitConnectionField({
  groupSetId,
  operations,
}: SharedRepositoryFieldsProps) {
  const id = `git-connection-${groupSetId}`
  if (operations.gitConnections.length === 0) {
    return (
      <div className="space-y-1">
        <Label>Git connection</Label>
        <p className="text-sm text-destructive">
          Add a Git connection in Settings before running repository operations.
        </p>
      </div>
    )
  }
  if (operations.gitConnections.length === 1) {
    const connection = operations.gitConnections[0]
    const host = connection.baseUrl
      .replace(/^https?:\/\//, "")
      .replace(/\/+$/, "")
    return (
      <div className="space-y-1">
        <Label>Git connection</Label>
        <p className="text-sm text-muted-foreground">{host}</p>
      </div>
    )
  }
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Git connection</Label>
      <Select
        value={operations.activeGitConnection?.id ?? ""}
        onValueChange={(value) => {
          operations.handleSelectActiveGitConnection(value || null)
        }}
      >
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operations.gitConnections.map((connection) => (
            <SelectItem key={connection.id} value={connection.id}>
              {gitConnectionDisplayLabel(connection)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {operations.activeGitConnectionId === null &&
        operations.activeGitConnection && (
          <p className="text-xs text-muted-foreground">
            Using {gitConnectionDisplayLabel(operations.activeGitConnection)} by
            default.
          </p>
        )}
    </div>
  )
}
