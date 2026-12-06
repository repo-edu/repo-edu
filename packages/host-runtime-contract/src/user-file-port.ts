import type { FileFormat } from "@repo-edu/domain/types"

export type UserFileRef = {
  kind: "user-file-ref"
  referenceId: string
  displayName: string
  mediaType: string | null
  byteLength: number | null
}

export type UserSaveTargetRef = {
  kind: "user-save-target-ref"
  referenceId: string
  displayName: string
  suggestedFormat: FileFormat | null
}

export type UserFileReadRef = UserFileRef
export type UserSaveTargetWriteRef = UserSaveTargetRef

export type UserFileText = {
  displayName: string
  mediaType: string | null
  text: string
  byteLength: number
}

export type UserFileWriteReceipt = {
  displayName: string
  mediaType: string | null
  byteLength: number
  savedAt: string
}

export type UserFilePort = {
  /** Refuses a file whose bytes are not UTF-8 text. */
  readText(
    reference: UserFileReadRef,
    signal?: AbortSignal,
  ): Promise<UserFileText>
  writeText(
    reference: UserSaveTargetWriteRef,
    text: string,
    signal?: AbortSignal,
  ): Promise<UserFileWriteReceipt>
}
