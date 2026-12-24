export { classifyCommentLines } from "./comment-detector.js"
export type {
  AnalysisBlameConfig,
  AnalysisConfig,
} from "./config-types.js"
export { bridgeAuthorsToRoster } from "./identity-bridge.js"
export type { LanguageEntry } from "./language-catalog.js"
export {
  DEFAULT_EXTENSIONS,
  extensionToLanguage,
  LANGUAGE_CATALOG,
  normalizeExtension,
  SUPPORTED_LANGUAGES,
} from "./language-catalog.js"
export { tokenizeSource } from "./language-tokenizer.js"
export type { CalendarDay } from "./local-day.js"
export {
  compareCalendarDays,
  formatCalendarDay,
  getLocalCalendarDay,
  parseCalendarDay,
} from "./local-day.js"
export {
  createPersonDbFromLog,
  lookupPerson,
} from "./person-db.js"
export {
  buildPersonDbIdentityKey,
  mergePersonIdentities,
  normalizePersonEmail,
} from "./person-merge.js"
export { personDbSnapshotSchema } from "./person-schemas.js"
export {
  analysisBlameConfigSchema,
  analysisConfigSchema,
  MAX_ANALYSIS_WORKFLOW_CONCURRENCY,
  normalizeSubfolder,
  validateAnalysisBlameConfig,
  validateAnalysisConfig,
  yyyymmddSchema,
} from "./schemas.js"
export type {
  LoadedTokenizerLanguage,
  TokenizerSupportedLanguage,
} from "./tokenizer-language.js"
export {
  extensionToTokenizerLanguage,
  isTokenizerSupportedLanguage,
  TOKENIZER_SUPPORTED_LANGUAGES,
} from "./tokenizer-language.js"
export type { Token, TokenKind } from "./tokenizer-ranges.js"
export type {
  AnalysisCommit,
  AnalysisResult,
  AnalysisRosterContext,
  AuthorDailyActivity,
  AuthorStats,
  BlameAuthorSummary,
  BlameFileSummary,
  BlameLine,
  BlameResult,
  FileBlame,
  FileStats,
  GitAuthorIdentity,
  IdentityBridgeResult,
  IdentityConfidence,
  IdentityMatch,
  MergedPerson,
  PersonAlias,
  PersonDbSnapshot,
  PersonMergeResult,
  PersonRecord,
  SupportedLanguage,
} from "./types.js"
