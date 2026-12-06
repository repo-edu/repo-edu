import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import type { TokenizerSupportedLanguage } from "@repo-edu/domain/analysis"
import type { TokenizerPort } from "@repo-edu/host-runtime-contract"
import { getTokenizerGrammarAsset } from "@repo-edu/tree-sitter-grammar-assets"
import {
  LANGUAGE_VERSION,
  Language,
  MIN_COMPATIBLE_VERSION,
  Parser,
} from "web-tree-sitter"
import { knownEffectFailure } from "./known-effect.js"

const tokenizerRequire = createRequire(import.meta.url)
let tokenizerRuntimeInit: Promise<void> | null = null
const tokenizerLanguageCache = new Map<
  TokenizerSupportedLanguage,
  Promise<Awaited<ReturnType<TokenizerPort["loadTokenizerLanguage"]>>>
>()

function resolveTokenizerEngineWasmPath(): string {
  const bundledPath = fileURLToPath(
    new URL("./web-tree-sitter.wasm", import.meta.url),
  )
  if (existsSync(bundledPath)) return bundledPath
  return tokenizerRequire.resolve("web-tree-sitter/web-tree-sitter.wasm")
}

function ensureTokenizerRuntime(): Promise<void> {
  if (tokenizerRuntimeInit === null) {
    const init = Parser.init({
      locateFile: resolveTokenizerEngineWasmPath,
    })
    init.catch(() => {
      if (tokenizerRuntimeInit === init) tokenizerRuntimeInit = null
    })
    tokenizerRuntimeInit = init
  }
  return tokenizerRuntimeInit
}

function assertCompatibleGrammar(
  language: Language,
  id: TokenizerSupportedLanguage,
) {
  if (
    language.abiVersion < MIN_COMPATIBLE_VERSION ||
    language.abiVersion > LANGUAGE_VERSION
  ) {
    throw new Error(
      `Tokenizer grammar ${id} ABI ${language.abiVersion} is outside supported range ${MIN_COMPATIBLE_VERSION}-${LANGUAGE_VERSION}.`,
    )
  }
}

async function loadNodeTokenizerLanguage(id: TokenizerSupportedLanguage) {
  await ensureTokenizerRuntime()

  const asset = getTokenizerGrammarAsset(id)
  const grammarPath = fileURLToPath(asset.assetUrl)
  const language = await Language.load(grammarPath)
  assertCompatibleGrammar(language, id)

  const parser = new Parser()
  parser.setLanguage(language)
  return { language: id, parser }
}

export function createNodeTokenizerPort(): TokenizerPort {
  return {
    async loadTokenizerLanguage(id) {
      let promise = tokenizerLanguageCache.get(id)
      if (!promise) {
        promise = loadNodeTokenizerLanguage(id)
        tokenizerLanguageCache.set(id, promise)
        promise.catch(() => {
          if (tokenizerLanguageCache.get(id) === promise) {
            tokenizerLanguageCache.delete(id)
          }
        })
      }
      // Loading reads bundled grammar files and changes nothing, so a failed
      // load is a known failure rather than a fault.
      try {
        return await promise
      } catch (error) {
        throw knownEffectFailure(error)
      }
    },
  }
}
