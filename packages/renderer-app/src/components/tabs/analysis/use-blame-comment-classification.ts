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

export function useBlameCommentClassification(
  source: BlameDisplaySource | null,
): Set<number> | null {
  const cacheRef = useRef<WeakMap<FileBlame, Set<number>>>(new WeakMap())
  const versionRef = useRef(0)
  const [commentLines, setCommentLines] = useState<Set<number> | null>(null)

  useEffect(() => {
    versionRef.current += 1
    const localVersion = versionRef.current

    if (!source) {
      setCommentLines(null)
      return
    }

    const fileBlame = source.file
    const language = extensionToTokenizerLanguage(
      getFileExtension(fileBlame.path),
    )
    if (!language) {
      setCommentLines(null)
      return
    }

    const cached = cacheRef.current.get(fileBlame)
    if (cached) {
      setCommentLines(cached)
      return
    }

    setCommentLines(null)
    void (async () => {
      try {
        const loaded = await loadBlameTokenizerLanguage(language)
        if (versionRef.current !== localVersion) return

        const result = classifyBlameComments(source, loaded)
        if (versionRef.current !== localVersion) return

        cacheRef.current.set(fileBlame, result)
        setCommentLines(result)
      } catch {
        if (versionRef.current === localVersion) {
          setCommentLines(null)
        }
      }
    })()
  }, [source])

  return commentLines
}
