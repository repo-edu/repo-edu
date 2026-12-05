import { basename } from "node:path"
import type {
  ExaminationAttachedRosterIdentityInput,
  ExaminationPreparedSubmissionSource,
} from "@repo-edu/application-contract"

const GENERIC_FOLDER_LABELS = new Set([
  "code",
  "source",
  "src",
  "student",
  "submission",
  "submissions",
])

function normalizeIdentityText(value: string): string {
  return value.trim().split(/\s+/).join(" ")
}

function containsAsciiLetter(value: string): boolean {
  return /[A-Za-z]/.test(value)
}

function pushNormalized(values: string[], value: string | null): void {
  if (value === null) return
  const normalized = normalizeIdentityText(value)
  if (normalized.length > 0) {
    values.push(normalized)
  }
}

function dedupe(values: readonly string[], caseSensitive: boolean): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const key = caseSensitive ? value : value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(value)
  }
  return out
}

function addRosterIdentity(
  context: ExaminationPreparedSubmissionSource["localIdentityContext"],
  identity: ExaminationAttachedRosterIdentityInput,
): void {
  pushNormalized(context.names, identity.name)
  pushNormalized(context.emails, identity.email)

  for (const value of [
    identity.id,
    identity.lmsUserId,
    identity.studentNumber,
  ]) {
    const normalized = value === null ? "" : normalizeIdentityText(value)
    if (containsAsciiLetter(normalized)) {
      context.opaqueIdentifiers.push(normalized)
    }
  }
  pushNormalized(context.gitUsernames, identity.gitUsername)
}

function addFolderLabelIdentity(
  context: ExaminationPreparedSubmissionSource["localIdentityContext"],
  folderPath: string,
): void {
  const label = basename(folderPath)
  const decoded = (() => {
    try {
      return decodeURIComponent(label)
    } catch (_error) {
      return label
    }
  })()
  const normalizedLabel = normalizeIdentityText(decoded)
  const spacedLabel = normalizeIdentityText(
    normalizedLabel.replace(/[-_.]+/g, " "),
  )
  const labelKey = spacedLabel.toLowerCase()
  if (
    !containsAsciiLetter(spacedLabel) ||
    GENERIC_FOLDER_LABELS.has(labelKey)
  ) {
    return
  }

  context.opaqueIdentifiers.push(normalizedLabel)
  context.gitUsernames.push(normalizedLabel)
  if (spacedLabel !== normalizedLabel || /\s/.test(spacedLabel)) {
    context.names.push(spacedLabel)
  }
}

export function buildSubmissionLocalIdentityContext(params: {
  folderPath: string
  attachedRosterIdentities: readonly ExaminationAttachedRosterIdentityInput[]
}): ExaminationPreparedSubmissionSource["localIdentityContext"] {
  const context: ExaminationPreparedSubmissionSource["localIdentityContext"] = {
    names: [],
    emails: [],
    opaqueIdentifiers: [],
    gitUsernames: [],
  }
  for (const identity of params.attachedRosterIdentities) {
    addRosterIdentity(context, identity)
  }
  addFolderLabelIdentity(context, params.folderPath)
  return {
    names: dedupe(context.names, false),
    emails: dedupe(context.emails, false),
    opaqueIdentifiers: dedupe(context.opaqueIdentifiers, true),
    gitUsernames: dedupe(context.gitUsernames, false),
  }
}
