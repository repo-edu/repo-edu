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

export type HighlightedLineTokens = ReadonlyMap<number, ThemedToken[]>
type Highlight = {
  file: FileBlame
  themeId: SyntaxThemeId
  tokens: HighlightedLineTokens
}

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
  const cacheRef = useRef<WeakMap<FileBlame, Map<SyntaxThemeId, Highlight>>>(
    new WeakMap(),
  )
  const [highlight, setHighlight] = useState<Highlight | null>(null)

  useEffect(() => {
    if (!syntaxColorize || !source) {
      setHighlight(null)
      return
    }

    const { file } = source
    const cached = cacheRef.current.get(file)?.get(themeId)
    setHighlight(cached ?? null)
    if (cached) return

    const langId = extensionToShikiLang(getFileExtension(file.path))
    if (!langId) return
    let active = true
    void (async () => {
      const ok = await ensureLanguage(langId)
      if (!active || !ok) return
      const tokens = highlightBlameLines(source, langId, themeId)
      const result = { file, themeId, tokens }
      const themes =
        cacheRef.current.get(file) ?? new Map<SyntaxThemeId, Highlight>()
      themes.set(themeId, result)
      cacheRef.current.set(file, themes)
      setHighlight(result)
    })()
    return () => {
      active = false
    }
  }, [source, syntaxColorize, themeId])

  return syntaxColorize &&
    highlight &&
    highlight.file === source?.file &&
    highlight.themeId === themeId
    ? highlight.tokens
    : null
}
