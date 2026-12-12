import {
  EXAMINATION_ARCHIVE_BUNDLE_FORMAT,
  EXAMINATION_ARCHIVE_BUNDLE_VERSION,
  type ExaminationArchiveBundle,
  type ExaminationArchiveImportSummary,
  type ExaminationArchiveKey,
  type ExaminationArchiveRecord,
  serializeExaminationArchiveStorageKey,
} from "@repo-edu/application-contract"
import type {
  ExaminationArchiveStoragePort,
  ExaminationArchiveStoredEntry,
} from "@repo-edu/host-runtime-contract"
import { commandValidationError } from "../command-outcomes.js"
import { parseBundleRecords, validateRecord } from "./archive-validation.js"

export type ExaminationArchivePort = {
  get(key: ExaminationArchiveKey): ExaminationArchiveRecord | undefined
  listForGenerationContext(
    key: ExaminationArchiveKey,
  ): ExaminationArchiveRecord[]
  listForExcerpts(scope: {
    personId: string
    contentScopeId: string
    providerPayloadFingerprint: string
  }): ExaminationArchiveRecord[]
  put(record: ExaminationArchiveRecord): void
  remove(key: ExaminationArchiveKey): void
  exportBundle(): ExaminationArchiveBundle
  /** Refuses a value that is not a current bundle before any write. Records
   * that fail validation are rejected one by one and named in the summary. */
  importBundle(bundle: unknown): ExaminationArchiveImportSummary
}

/** Bootstrap rejects invalid saved records without deleting or repairing them. */
export function validateExaminationArchiveStorage(
  storage: Pick<ExaminationArchiveStoragePort, "exportAll">,
): void {
  for (const entry of storage.exportAll()) readStoredRecord(entry)
}

/** Bootstrap proved every saved record and every write stores a validated
 * one, so a record that no longer reads breaks that invariant. It never reads
 * as absent or drops out of a listing. */
function readStoredRecord(
  entry: ExaminationArchiveStoredEntry,
): ExaminationArchiveRecord {
  const record = tryParseRecord(entry)
  if (record === null || record.provenance.createdAtMs !== entry.createdAtMs) {
    throw new Error(
      `Invalid examination data for archive entry ${entry.storageKey}.`,
    )
  }
  return record
}

export function createExaminationArchive(
  storage: ExaminationArchiveStoragePort,
): ExaminationArchivePort {
  return {
    get(key) {
      const entry = storage.get(serializeExaminationArchiveStorageKey(key))
      return entry === undefined ? undefined : readStoredRecord(entry)
    },
    listForGenerationContext(key) {
      const records: ExaminationArchiveRecord[] = []
      for (const entry of storage.exportAll()) {
        const record = readStoredRecord(entry)
        if (!sameGenerationContext(record.key, key)) continue
        records.push(record)
      }
      return records.sort(compareRecordsNewestFirst)
    },
    listForExcerpts(scope) {
      const records: ExaminationArchiveRecord[] = []
      for (const entry of storage.exportAll()) {
        const record = readStoredRecord(entry)
        if (
          record.key.personId !== scope.personId ||
          record.key.contentScopeId !== scope.contentScopeId ||
          record.key.providerPayloadFingerprint !==
            scope.providerPayloadFingerprint
        ) {
          continue
        }
        records.push(record)
      }
      return records.sort(compareRecordsNewestFirst)
    },
    put(record) {
      const storageKey = serializeExaminationArchiveStorageKey(record.key)
      const validated = validateRecord(record, storageKey)
      if (validated === null) {
        throw new Error(
          `Invalid examination data for archive entry ${storageKey}.`,
        )
      }
      storage.put(toStoredEntry(validated))
    },
    remove(key) {
      storage.remove(serializeExaminationArchiveStorageKey(key))
    },
    exportBundle() {
      return {
        format: EXAMINATION_ARCHIVE_BUNDLE_FORMAT,
        bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
        exportedAt: new Date().toISOString(),
        records: storage.exportAll().map(readStoredRecord),
      }
    },
    importBundle(raw) {
      const parsedRecords = parseBundleRecords(raw)
      if (parsedRecords === null) {
        throw commandValidationError(
          "The file is not an examination archive bundle of the current version.",
          [
            {
              path: "bundle",
              message:
                "Expected the current format and bundleVersion and a records array.",
            },
          ],
        )
      }
      const { records, rejections, total } = parsedRecords
      const stored = storage.importAll(records.map(toStoredEntry))
      return {
        totalInBundle: total,
        inserted: stored.inserted,
        updated: stored.updated,
        skipped: stored.skipped,
        rejected: rejections.length + stored.rejected,
        rejections: [...rejections, ...stored.rejections],
      }
    },
  }
}

function sameGenerationContext(
  a: ExaminationArchiveKey,
  b: ExaminationArchiveKey,
): boolean {
  return (
    a.personId === b.personId &&
    a.contentScopeId === b.contentScopeId &&
    a.providerPayloadFingerprint === b.providerPayloadFingerprint &&
    a.generationContextFingerprint === b.generationContextFingerprint
  )
}

function compareRecordsNewestFirst(
  a: ExaminationArchiveRecord,
  b: ExaminationArchiveRecord,
): number {
  if (a.provenance.createdAtMs !== b.provenance.createdAtMs) {
    return b.provenance.createdAtMs - a.provenance.createdAtMs
  }
  return a.key.questionCount - b.key.questionCount
}

function toStoredEntry(
  record: ExaminationArchiveRecord,
): ExaminationArchiveStoredEntry {
  return {
    storageKey: serializeExaminationArchiveStorageKey(record.key),
    createdAtMs: record.provenance.createdAtMs,
    payloadJson: JSON.stringify(record),
  }
}

function tryParseRecord(
  entry: ExaminationArchiveStoredEntry,
): ExaminationArchiveRecord | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(entry.payloadJson)
  } catch {
    return null
  }
  return validateRecord(parsed, entry.storageKey)
}
