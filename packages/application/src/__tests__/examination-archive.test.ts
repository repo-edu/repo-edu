import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildExaminationGenerationContextFingerprint,
  CommandOutcomeError,
  EXAMINATION_ARCHIVE_BUNDLE_VERSION,
  EXAMINATION_QUESTION_COUNT_MAX,
  type ExaminationArchiveRecord,
  serializeExaminationArchiveStorageKey,
} from "@repo-edu/application-contract"
import type {
  ExaminationArchiveStoragePort,
  UserFilePort,
} from "@repo-edu/host-runtime-contract"
import {
  createExaminationArchive,
  validateExaminationArchiveStorage,
} from "../examination-workflows/archive-port.js"
import { createExaminationArchiveWorkflowHandlers } from "../examination-workflows/archive-workflows.js"
import {
  baseKey,
  baseRecord,
  EXAMINATION_REDACTION_POLICY_VERSION,
} from "./helpers/examination-archive-fixture.js"
import { createInMemoryExaminationArchive } from "./helpers/in-memory-examination-archive.js"

it("validates saved examination records without changing them", () => {
  const entry = {
    storageKey: serializeExaminationArchiveStorageKey(baseRecord.key),
    createdAtMs: baseRecord.provenance.createdAtMs,
    payloadJson: JSON.stringify(baseRecord),
  }
  validateExaminationArchiveStorage({ exportAll: () => [entry] })
  for (const invalid of [
    { ...entry, payloadJson: "{" },
    { ...entry, payloadJson: "{}" },
    { ...entry, storageKey: "wrong-key" },
    { ...entry, createdAtMs: entry.createdAtMs + 1 },
    {
      ...entry,
      createdAtMs: 8_640_000_000_000_001,
      payloadJson: JSON.stringify({
        ...baseRecord,
        provenance: {
          ...baseRecord.provenance,
          createdAtMs: 8_640_000_000_000_001,
        },
      }),
    },
  ]) {
    const before = structuredClone(invalid)
    assert.throws(
      () => validateExaminationArchiveStorage({ exportAll: () => [invalid] }),
      /Invalid examination data/,
    )
    assert.deepEqual(invalid, before)
  }
})

it("fails loudly on a saved record that no longer reads", () => {
  const entry = {
    storageKey: serializeExaminationArchiveStorageKey(baseRecord.key),
    createdAtMs: baseRecord.provenance.createdAtMs,
    payloadJson: "{",
  }
  const archive = createExaminationArchive({
    get: () => entry,
    put() {},
    remove() {},
    exportAll: () => [entry],
    importAll: () => {
      throw new Error("importAll is not used here.")
    },
  })

  for (const read of [
    () => archive.get(baseRecord.key),
    () => archive.listForGenerationContext(baseRecord.key),
    () => archive.exportBundle(),
  ]) {
    assert.throws(read, /Invalid examination data/)
  }
})

function currentBundle(records: readonly unknown[]) {
  return {
    format: "repo-edu-examination-archive",
    bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
    exportedAt: "2026-05-25T00:00:00.000Z",
    records,
  }
}

describe("examination archive adapter", () => {
  it("put/get preserves current pathless records", () => {
    const archive = createInMemoryExaminationArchive()
    archive.put(baseRecord)

    const hit = archive.get(baseKey)
    assert.deepEqual(hit, baseRecord)
    assert.equal("repositoryKey" in baseRecord.key, false)
    assert.equal("authorName" in baseRecord.provenance, false)
  })

  it("removes records by archive key", () => {
    const archive = createInMemoryExaminationArchive()
    archive.put(baseRecord)

    archive.remove(baseKey)

    assert.equal(archive.get(baseKey), undefined)
  })

  it("exports and imports only current bundle version records", () => {
    const source = createInMemoryExaminationArchive()
    source.put(baseRecord)
    const bundle = source.exportBundle()

    assert.equal(bundle.bundleVersion, EXAMINATION_ARCHIVE_BUNDLE_VERSION)
    assert.equal(JSON.stringify(bundle).includes("ada@example.test"), false)
    assert.equal(JSON.stringify(bundle).includes("/repos/"), false)

    const target = createInMemoryExaminationArchive()
    const summary = target.importBundle(bundle)
    assert.equal(summary.inserted, 1)
    assert.deepEqual(target.get(baseKey), baseRecord)
  })

  it("refuses a value that is not a current bundle before any write", () => {
    let writes = 0
    const archive = createExaminationArchive({
      get: () => undefined,
      put() {},
      remove() {},
      exportAll: () => [],
      importAll: () => {
        writes += 1
        throw new Error("A refused bundle must not reach the store.")
      },
    })
    for (const value of [
      null,
      [],
      { records: [baseRecord] },
      {
        format: "repo-edu-examination-archive",
        bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION - 1,
        records: [baseRecord],
      },
      {
        format: "repo-edu-examination-archive",
        bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
        records: "none",
      },
    ]) {
      assert.throws(
        () => archive.importBundle(value),
        (error: unknown) =>
          error instanceof CommandOutcomeError &&
          error.outcome.disposition === "refused" &&
          error.outcome.error.type === "validation",
      )
    }
    assert.equal(writes, 0)
  })

  it("keeps the store's own rejections in the summary", () => {
    const archive = createExaminationArchive({
      get: () => undefined,
      put() {},
      remove() {},
      exportAll: () => [],
      importAll: (entries) => ({
        totalInBundle: entries.length,
        inserted: 0,
        updated: 0,
        skipped: 0,
        rejected: 1,
        rejections: ["store rejected the record"],
      }),
    })

    const summary = archive.importBundle(currentBundle([baseRecord, {}]))

    assert.equal(summary.totalInBundle, 2)
    assert.equal(summary.rejected, 2)
    assert.deepEqual(summary.rejections, [
      "record 1: missing or malformed key",
      "store rejected the record",
    ])
  })

  it("rejects unsafe output and superseded privacy policy record by record", () => {
    const archive = createInMemoryExaminationArchive()
    const outOfBoundsCount = EXAMINATION_QUESTION_COUNT_MAX + 1
    const outOfBoundsSummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          key: {
            ...baseRecord.key,
            questionCount: EXAMINATION_QUESTION_COUNT_MAX,
          },
          questions: Array.from({ length: outOfBoundsCount }, (_, index) => ({
            ...baseRecord.questions[0],
            question: `Q${index + 1}?`,
            answer: `A${index + 1}.`,
          })),
          provenance: {
            ...baseRecord.provenance,
            questionCount: outOfBoundsCount,
          },
        },
      ],
    })
    assert.equal(outOfBoundsSummary.rejected, 1)

    const emailSummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          questions: [
            {
              ...baseRecord.questions[0],
              answer: "Contact leaked@example.test.",
            },
          ],
        },
      ],
    })
    assert.equal(emailSummary.rejected, 1)

    const secretSummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          questions: [
            {
              ...baseRecord.questions[0],
              answer: `Use ghr_${"a".repeat(36)}.`,
            },
          ],
        },
      ],
    })
    assert.equal(secretSummary.rejected, 1)
    assert.match(secretSummary.rejections[0] ?? "", /secret/)

    const oldPrivacyVersion = EXAMINATION_REDACTION_POLICY_VERSION - 1
    const oldPrivacySummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          key: {
            ...baseRecord.key,
            generationContextFingerprint:
              buildExaminationGenerationContextFingerprint({
                model: baseRecord.provenance.model,
                effort: baseRecord.provenance.effort,
                promptTemplateVersion:
                  baseRecord.provenance.promptTemplateVersion,
                redactionPolicyVersion: oldPrivacyVersion,
              }),
          },
          provenance: {
            ...baseRecord.provenance,
            redactionPolicyVersion: oldPrivacyVersion,
          },
        },
      ],
    })
    assert.equal(oldPrivacySummary.rejected, 1)
    assert.match(
      oldPrivacySummary.rejections[0] ?? "",
      /redaction-policy-version/,
    )

    const inconsistentCountSummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          provenance: {
            ...baseRecord.provenance,
            questionCount: baseRecord.provenance.questionCount + 1,
          },
        },
      ],
    })
    assert.equal(inconsistentCountSummary.rejected, 1)

    const leadingZeroSourceIdSummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          questions: [
            {
              ...baseRecord.questions[0],
              anchor: { sourceId: "E01", lineRange: { start: 1, end: 2 } },
            },
          ],
        },
      ],
    })
    assert.equal(leadingZeroSourceIdSummary.rejected, 1)

    const leadingZeroSrcAttemptSummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          questions: [
            {
              ...baseRecord.questions[0],
              anchor: { sourceId: "SRC07_03", lineRange: { start: 1, end: 2 } },
            },
          ],
        },
      ],
    })
    assert.equal(leadingZeroSrcAttemptSummary.rejected, 1)

    const mismatchedGenerationContextSummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          provenance: {
            ...baseRecord.provenance,
            model: "33",
          },
        },
      ],
    })
    assert.equal(mismatchedGenerationContextSummary.rejected, 1)

    const outOfRangeDateSummary = archive.importBundle({
      format: "repo-edu-examination-archive",
      bundleVersion: EXAMINATION_ARCHIVE_BUNDLE_VERSION,
      exportedAt: "2026-05-25T00:00:00.000Z",
      records: [
        {
          ...baseRecord,
          provenance: {
            ...baseRecord.provenance,
            createdAtMs: 8_640_000_000_000_001,
          },
        },
        {
          ...baseRecord,
          provenance: {
            ...baseRecord.provenance,
            createdAtMs: -8_640_000_000_000_001,
          },
        },
        baseRecord,
      ],
    })
    assert.equal(outOfRangeDateSummary.rejected, 2)
    assert.equal(outOfRangeDateSummary.inserted, 1)
  })

  it("validates usage and version numbers across storage validation, importBundle and put", () => {
    const unsafeInteger = Number.MAX_SAFE_INTEGER + 1
    const rawBaseUsage = baseRecord.provenance.usage
    if (rawBaseUsage === null) throw new Error("Expected base usage fixture.")
    const baseUsage = rawBaseUsage

    function recordWithUsage(overrides: {
      inputTokens?: number
      cachedInputTokens?: number
      outputTokens?: number
      reasoningOutputTokens?: number
      wallMs?: number
    }): ExaminationArchiveRecord {
      return {
        ...baseRecord,
        provenance: {
          ...baseRecord.provenance,
          usage: {
            ...baseUsage,
            inputTokens: overrides.inputTokens ?? baseUsage.inputTokens,
            cachedInputTokens:
              overrides.cachedInputTokens ?? baseUsage.cachedInputTokens,
            outputTokens: overrides.outputTokens ?? baseUsage.outputTokens,
            reasoningOutputTokens:
              overrides.reasoningOutputTokens ??
              baseUsage.reasoningOutputTokens,
            wallMs: overrides.wallMs ?? baseUsage.wallMs,
          },
        },
      }
    }

    function recordWithVersions(overrides: {
      redactionPolicyVersion?: number
      promptTemplateVersion?: number
    }): ExaminationArchiveRecord {
      const redactionPolicyVersion =
        overrides.redactionPolicyVersion ??
        baseRecord.provenance.redactionPolicyVersion
      const promptTemplateVersion =
        overrides.promptTemplateVersion ??
        baseRecord.provenance.promptTemplateVersion
      return {
        ...baseRecord,
        key: {
          ...baseRecord.key,
          generationContextFingerprint:
            buildExaminationGenerationContextFingerprint({
              model: baseRecord.provenance.model,
              effort: baseRecord.provenance.effort,
              promptTemplateVersion,
              redactionPolicyVersion,
            }),
        },
        provenance: {
          ...baseRecord.provenance,
          redactionPolicyVersion,
          promptTemplateVersion,
        },
      }
    }

    const validFractionalWallMs = recordWithUsage({ wallMs: 12.5 })
    const validEntry = {
      storageKey: serializeExaminationArchiveStorageKey(
        validFractionalWallMs.key,
      ),
      createdAtMs: validFractionalWallMs.provenance.createdAtMs,
      payloadJson: JSON.stringify(validFractionalWallMs),
    }
    validateExaminationArchiveStorage({ exportAll: () => [validEntry] })

    const validPutArchive = createInMemoryExaminationArchive()
    validPutArchive.put(validFractionalWallMs)
    assert.deepEqual(
      validPutArchive.get(validFractionalWallMs.key),
      validFractionalWallMs,
    )

    const validImportArchive = createInMemoryExaminationArchive()
    const validImportSummary = validImportArchive.importBundle(
      currentBundle([validFractionalWallMs]),
    )
    assert.equal(validImportSummary.inserted, 1)
    assert.equal(validImportSummary.rejected, 0)
    assert.deepEqual(
      validImportArchive.get(validFractionalWallMs.key),
      validFractionalWallMs,
    )

    const invalidJsonSafeRecords: ExaminationArchiveRecord[] = [
      recordWithUsage({ inputTokens: -1 }),
      recordWithUsage({ inputTokens: 1.5 }),
      recordWithUsage({ inputTokens: unsafeInteger }),
      recordWithUsage({ cachedInputTokens: -1 }),
      recordWithUsage({ cachedInputTokens: 0.5 }),
      recordWithUsage({ cachedInputTokens: unsafeInteger }),
      recordWithUsage({ outputTokens: -1 }),
      recordWithUsage({ outputTokens: 2.25 }),
      recordWithUsage({ outputTokens: unsafeInteger }),
      recordWithUsage({ reasoningOutputTokens: -1 }),
      recordWithUsage({ reasoningOutputTokens: 3.75 }),
      recordWithUsage({ reasoningOutputTokens: unsafeInteger }),
      recordWithUsage({ wallMs: -1 }),
      recordWithUsage({ wallMs: -0.5 }),
      recordWithVersions({ redactionPolicyVersion: -1 }),
      recordWithVersions({ redactionPolicyVersion: 1.5 }),
      recordWithVersions({ redactionPolicyVersion: unsafeInteger }),
      recordWithVersions({ promptTemplateVersion: -1 }),
      recordWithVersions({ promptTemplateVersion: 2.5 }),
      recordWithVersions({ promptTemplateVersion: unsafeInteger }),
    ]

    for (const invalidRecord of invalidJsonSafeRecords) {
      const entry = {
        storageKey: serializeExaminationArchiveStorageKey(invalidRecord.key),
        createdAtMs: invalidRecord.provenance.createdAtMs,
        payloadJson: JSON.stringify(invalidRecord),
      }
      assert.throws(
        () => validateExaminationArchiveStorage({ exportAll: () => [entry] }),
        /Invalid examination data/,
      )
    }

    const nonFiniteWallMsRecords: ExaminationArchiveRecord[] = [
      recordWithUsage({ wallMs: Number.NaN }),
      recordWithUsage({ wallMs: Number.POSITIVE_INFINITY }),
      recordWithUsage({ wallMs: Number.NEGATIVE_INFINITY }),
    ]

    const allInvalidRecords = [
      ...invalidJsonSafeRecords,
      ...nonFiniteWallMsRecords,
    ]

    for (const invalidRecord of allInvalidRecords) {
      const importArchive = createInMemoryExaminationArchive()
      const summary = importArchive.importBundle(currentBundle([invalidRecord]))
      assert.equal(summary.inserted, 0)
      assert.equal(summary.rejected, 1)
      assert.match(summary.rejections[0] ?? "", /record failed validation/)

      let writes = 0
      const putArchive = createExaminationArchive({
        get: () => undefined,
        put() {
          writes += 1
        },
        remove() {},
        exportAll: () => [],
        importAll: () => {
          throw new Error("importAll is not used here.")
        },
      })
      assert.throws(
        () => putArchive.put(invalidRecord),
        /Invalid examination data/,
      )
      assert.equal(writes, 0)
    }
  })
})

describe("examination archive commands", () => {
  const bundleFile = {
    kind: "user-file-ref" as const,
    referenceId: "bundle-1",
    displayName: "archive.json",
    mediaType: "application/json",
    byteLength: null,
  }
  const bundleTarget = {
    kind: "user-save-target-ref" as const,
    referenceId: "bundle-target-1",
    displayName: "archive.json",
    suggestedFormat: "json" as const,
  }

  function userFileWith(text: string, written: string[] = []): UserFilePort {
    return {
      async readText() {
        return {
          displayName: "archive.json",
          mediaType: "application/json",
          text,
          byteLength: text.length,
        }
      },
      async writeText(reference, content) {
        written.push(content)
        return {
          displayName: reference.displayName,
          mediaType: "application/json",
          byteLength: content.length,
          savedAt: "2026-05-25T00:00:00.000Z",
        }
      },
    }
  }

  function archiveStore(
    overrides: Partial<ExaminationArchiveStoragePort>,
  ): ExaminationArchiveStoragePort {
    return {
      get: () => undefined,
      put() {},
      remove() {},
      exportAll: () => [],
      importAll: () => {
        throw new Error("The store is not reached.")
      },
      ...overrides,
    }
  }

  for (const [file, content] of [
    ["is not JSON", "{"],
    ["is not a current bundle", JSON.stringify({ records: [baseRecord] })],
  ] as const) {
    it(`refuses an import whose file ${file} before any write`, async () => {
      const handlers = createExaminationArchiveWorkflowHandlers({
        archive: createExaminationArchive(archiveStore({})),
        userFile: userFileWith(content),
      })

      await assert.rejects(
        handlers["examination.archive.import"](bundleFile),
        (error: unknown) =>
          error instanceof CommandOutcomeError &&
          error.outcome.disposition === "refused" &&
          error.outcome.error.type === "validation",
      )
    })
  }

  it("names each rejected record in a warning", async () => {
    const archive = createInMemoryExaminationArchive()
    const handlers = createExaminationArchiveWorkflowHandlers({
      archive,
      userFile: userFileWith(JSON.stringify(currentBundle([baseRecord, {}]))),
    })
    const warnings: string[] = []

    const summary = await handlers["examination.archive.import"](bundleFile, {
      onOutput: (output) => {
        if (output.channel === "warn") warnings.push(output.message)
      },
    })

    assert.equal(summary.inserted, 1)
    assert.equal(summary.rejected, 1)
    assert.deepEqual(warnings, [
      "Rejected archive record — record 1: missing or malformed key",
    ])
  })

  it("keeps an archive store failure on import terminal", async () => {
    const failure = new Error("database disk image is malformed")
    const handlers = createExaminationArchiveWorkflowHandlers({
      archive: createExaminationArchive(
        archiveStore({
          importAll: () => {
            throw failure
          },
        }),
      ),
      userFile: userFileWith(JSON.stringify(currentBundle([baseRecord]))),
    })

    await assert.rejects(
      handlers["examination.archive.import"](bundleFile),
      (error: unknown) => error === failure,
    )
  })

  it("keeps an archive store failure on export terminal and writes no file", async () => {
    const failure = new Error("database disk image is malformed")
    const written: string[] = []
    const handlers = createExaminationArchiveWorkflowHandlers({
      archive: createExaminationArchive(
        archiveStore({
          exportAll: () => {
            throw failure
          },
        }),
      ),
      userFile: userFileWith("", written),
    })

    await assert.rejects(
      handlers["examination.archive.export"](bundleTarget),
      (error: unknown) => error === failure,
    )
    assert.deepEqual(written, [])
  })
})
