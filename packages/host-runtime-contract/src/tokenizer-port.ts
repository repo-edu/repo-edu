import type {
  LoadedTokenizerLanguage,
  TokenizerSupportedLanguage,
} from "@repo-edu/domain/analysis"

// TokenizerPort prepares live tree-sitter parser handles for application code
// running in the same process as the host implementation. Unsupported-language
// decisions belong at the caller boundary via domain tokenizer helpers; load
// rejection here is an environment or asset failure.

export type TokenizerPort = {
  loadTokenizerLanguage(
    id: TokenizerSupportedLanguage,
  ): Promise<LoadedTokenizerLanguage>
}
