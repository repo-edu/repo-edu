export const SUBMISSION_SELECTION_MAX_FILES = 50
export const SUBMISSION_SELECTION_MAX_BYTES = 512 * 1024

export const EXAMINATION_QUESTION_COUNT_MIN = 1
export const EXAMINATION_QUESTION_COUNT_MAX = 20

// Per-file sanity guard for submission inputs. Raised well above realistic
// source-file sizes so the guard only fires on accidental blobs (vendored
// libraries, build artefacts) rather than ordinary student code.
export const SUBMISSION_FILE_MAX_BYTES = 1 * 1024 * 1024
export const SUBMISSION_FILE_MAX_LINES = 20000

/**
 * Constant personId used for folder-submission examinations. Submission
 * archives are partitioned by the file-set content hash (contentScopeId),
 * not by any per-student identity, so all submission entries share this
 * placeholder. The literal is deliberately not a 64-char hex digest so it
 * cannot collide with blame-derived personIds, which are sha256 hex.
 */
export const SUBMISSION_FOLDER_PERSON_ID = "submission"
