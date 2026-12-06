import type { Parser } from "web-tree-sitter"
import {
  extensionToLanguage,
  type SupportedLanguage,
} from "./language-catalog.js"

export const TOKENIZER_SUPPORTED_LANGUAGES = [
  "c",
  "cpp",
  "cs",
  "go",
  "haskell",
  "java",
  "js",
  "jsx",
  "kotlin",
  "matlab",
  "php",
  "py",
  "r",
  "rb",
  "robot",
  "rs",
  "shell",
  "sql",
  "toml",
  "ts",
  "tsx",
  "xml",
] as const

export type TokenizerSupportedLanguage =
  (typeof TOKENIZER_SUPPORTED_LANGUAGES)[number]

/**
 * Loader-owned parser handle. `tokenizeSource` mutates the parser
 * synchronously with `reset()` and `parse()`, so callers must finish each
 * tokenization call before reusing the same handle in another flow.
 */
export type LoadedTokenizerLanguage = {
  readonly language: TokenizerSupportedLanguage
  readonly parser: Parser
}

const TOKENIZER_SUPPORTED_LANGUAGE_SET = new Set<SupportedLanguage>(
  TOKENIZER_SUPPORTED_LANGUAGES,
)

const TOKENIZER_EXTENSION_EXCLUSIONS = new Set([
  "htm",
  "html",
  "lhs",
  "rlib",
  "xhtml",
  "jspx",
])

export function isTokenizerSupportedLanguage(
  language: SupportedLanguage,
): language is TokenizerSupportedLanguage {
  return TOKENIZER_SUPPORTED_LANGUAGE_SET.has(language)
}

export function extensionToTokenizerLanguage(
  extension: string,
): TokenizerSupportedLanguage | undefined {
  const normalized = extension.trim().toLowerCase().replace(/^\./, "")
  if (TOKENIZER_EXTENSION_EXCLUSIONS.has(normalized)) return undefined

  const language = extensionToLanguage(normalized)
  if (!language || !isTokenizerSupportedLanguage(language)) return undefined
  return language
}
