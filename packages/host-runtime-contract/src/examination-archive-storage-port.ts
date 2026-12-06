// ---------------------------------------------------------------------------
// ExaminationArchiveStoragePort — opaque JSON payload store for examination
// archives. The application archive adapter owns archive-key semantics,
// typed payload validation, and storage-key serialization; the host storage
// port owns persistence only, trusts that callers provide well-formed entries,
// and leaves database/handle lifecycle to the composition root.
// ---------------------------------------------------------------------------

export type ExaminationArchiveStoredEntry = {
  storageKey: string
  createdAtMs: number
  payloadJson: string
}

export type ExaminationArchiveImportSummary = {
  totalInBundle: number
  inserted: number
  updated: number
  skipped: number
  rejected: number
  /**
   * Human-readable reasons for each rejected record, in bundle order.
   * Length equals `rejected`. Surfaced through workflow diagnostics so the
   * user can tell which records failed without consulting logs.
   */
  rejections: string[]
}

export type ExaminationArchiveStoragePort = {
  get(storageKey: string): ExaminationArchiveStoredEntry | undefined
  put(entry: ExaminationArchiveStoredEntry): void
  remove(storageKey: string): void
  exportAll(): ExaminationArchiveStoredEntry[]
  importAll(
    entries: readonly ExaminationArchiveStoredEntry[],
  ): ExaminationArchiveImportSummary
}
