import type { ReportedDiagnostic } from "./diagnostics.js"
import type { ImportEnding } from "./import-ending.js"
import type { SelectedStatement } from "./statement-selection.js"

/** One engine move: a line range of the source and the file it goes to. */
export interface MoveRange {
  readonly targetPath: string
  /**
   * One-based and inclusive, in the lines of the source as it is saved before
   * the request's first move.
   */
  readonly startLine: number
  readonly endLine: number
}

export interface MovesRequest {
  readonly root: string
  readonly configPath: string
  readonly sourcePath: string
  readonly isPublicEntry?: boolean
  readonly enforcePublicEntryBoundary?: boolean
  /** Carried out in this order. */
  readonly moves: readonly MoveRange[]
}

export interface CandidateFile {
  readonly path: string
  readonly text: string
  readonly isNew: boolean
}

/** One move the engine carried out into the overlay. */
export interface MoveRecord {
  readonly statements: readonly SelectedStatement[]
  readonly fixes: readonly string[]
}

/**
 * Why the move at `index` of the request was refused: its range or the
 * engine could not carry it out, or its candidate added project diagnostics.
 */
export type MoveRefusal =
  | {
      readonly kind: "input"
      readonly index: number
      readonly message: string
    }
  | {
      readonly kind: "diagnostics"
      readonly index: number
      readonly diagnostics: readonly ReportedDiagnostic[]
    }

/**
 * The outcome of a whole request. `moves` holds a record for each move the
 * engine carried out, a move its diagnostics refused included. The first
 * refused move ends the request, because each later range is followed through
 * the moves before it.
 */
export type MovesCandidate =
  | {
      readonly kind: "accepted"
      readonly importEnding: ImportEnding
      readonly moves: readonly MoveRecord[]
      readonly files: readonly CandidateFile[]
    }
  | {
      readonly kind: "refused"
      readonly importEnding: ImportEnding
      readonly moves: readonly MoveRecord[]
      readonly refusal: MoveRefusal
    }
