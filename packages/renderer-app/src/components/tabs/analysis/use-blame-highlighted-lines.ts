import type { FileBlame } from "@repo-edu/domain/analysis"
import type { SyntaxThemeId } from "@repo-edu/domain/settings"
import { useEffect, useRef, useState } from "react"
import type { ThemedToken } from "shiki/types"
import {
  type BlameDisplaySource,
  ensureLanguage,
  tokenizeLines,
} from "../../../utils/blame-highlighter.js"
import {
  extensionToShikiLang,
  type ShikiLangId,
} from "../../../utils/blame-language-map.js"

function getFileExtension(path: string): string {
  const dot = path.lastIndexOf(".")
  return dot >= 0 ? path.slice(dot + 1) : ""
}

type CacheKey = `${ShikiLangId}:${SyntaxThemeId}`
export type HighlightedLineTokens = ReadonlyMap<number, ThemedToken[]>
type LangCache = Map<CacheKey, HighlightedLineTokens>

export function highlightBlameLines(
  source: BlameDisplaySource,
  langId: ShikiLangId,
  themeId: SyntaxThemeId,
): HighlightedLineTokens {
  const tokens = tokenizeLines(source.text, langId, themeId)
  const byLineNumber = new Map<number, ThemedToken[]>()
  for (const [row, index] of source.includedIndices.entries()) {
    const lineTokens = tokens[index]
    if (lineTokens)
      byLineNumber.set(source.file.lines[row].lineNumber, lineTokens)
  }
  return byLineNumber
}

export function useBlameHighlightedLines(
  source: BlameDisplaySource | null,
  syntaxColorize: boolean,
  themeId: SyntaxThemeId,
): HighlightedLineTokens | null {
  const cacheRef = useRef<WeakMap<FileBlame, LangCache>>(new WeakMap())
  const versionRef = useRef(0)
  const [tokens, setTokens] = useState<HighlightedLineTokens | null>(null)

  useEffect(() => {
    versionRef.current += 1
    const localVersion = versionRef.current

    if (!syntaxColorize || !source) {
      setTokens(null)
      return
    }

    const fileBlame = source.file
    const langId = extensionToShikiLang(getFileExtension(fileBlame.path))
    if (!langId) {
      setTokens(null)
      return
    }

    const cacheKey: CacheKey = `${langId}:${themeId}`
    const cached = cacheRef.current.get(fileBlame)?.get(cacheKey)
    if (cached) {
      setTokens(cached)
      return
    }

    setTokens(null)
    void (async () => {
      const ok = await ensureLanguage(langId)
      if (versionRef.current !== localVersion) return
      if (!ok) {
        setTokens(null)
        return
      }

      const result = highlightBlameLines(source, langId, themeId)
      if (versionRef.current !== localVersion) return

      let langCache = cacheRef.current.get(fileBlame)
      if (!langCache) {
        langCache = new Map()
        cacheRef.current.set(fileBlame, langCache)
      }
      langCache.set(cacheKey, result)
      setTokens(result)
    })()
  }, [source, syntaxColorize, themeId])

  return tokens
}
