import type {
  FileBlame,
  LoadedTokenizerLanguage,
  TokenizerSupportedLanguage,
} from "@repo-edu/domain/analysis"
import {
  classifyCommentLines,
  extensionToTokenizerLanguage,
} from "@repo-edu/domain/analysis"
import { useEffect, useRef, useState } from "react"
import type { BlameDisplaySource } from "../../../utils/blame-highlighter.js"

function getFileExtension(path: string): string {
  const dot = path.lastIndexOf(".")
  return dot >= 0 ? path.slice(dot + 1) : ""
}

async function loadBlameTokenizerLanguage(
  language: TokenizerSupportedLanguage,
) {
  const { loadRendererTokenizerLanguage } = await import(
    "@repo-edu/renderer-app/source-tokenizer"
  )
  return await loadRendererTokenizerLanguage(language)
}

export function classifyBlameComments(
  source: BlameDisplaySource,
  loaded: LoadedTokenizerLanguage,
): Set<number> {
  const comments = classifyCommentLines(source.lines, loaded)
  const included = new Set<number>()
  for (const [row, index] of source.includedIndices.entries()) {
    if (comments.has(index)) included.add(row)
  }
  return included
}

type Classification = { file: FileBlame; lines: Set<number> }

export function useBlameCommentClassification(
  source: BlameDisplaySource | null,
): Set<number> | null {
  const cacheRef = useRef<WeakMap<FileBlame, Classification>>(new WeakMap())
  const [classification, setClassification] = useState<Classification | null>(
    null,
  )

  useEffect(() => {
    if (!source) {
      setClassification(null)
      return
    }

    const { file } = source
    const cached = cacheRef.current.get(file)
    setClassification(cached ?? null)
    if (cached) return

    const language = extensionToTokenizerLanguage(getFileExtension(file.path))
    if (!language) return
    let active = true
    void (async () => {
      try {
        const loaded = await loadBlameTokenizerLanguage(language)
        if (!active) return
        const result = { file, lines: classifyBlameComments(source, loaded) }
        cacheRef.current.set(file, result)
        setClassification(result)
      } catch {
        // Keep the unfiltered lines when the grammar cannot load.
      }
    })()
    return () => {
      active = false
    }
  }, [source])

  return classification && classification.file === source?.file
    ? classification.lines
    : null
}
