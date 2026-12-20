import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { it } from "node:test"
import { fileURLToPath } from "node:url"
import type { SyntaxThemeId } from "@repo-edu/domain/settings"
import { getTokenizerGrammarAsset } from "@repo-edu/tree-sitter-grammar-assets"
import { Window } from "happy-dom"
import React from "react"
import { createRoot } from "react-dom/client"
import { Language, Parser } from "web-tree-sitter"
import { useBlameCommentClassification } from "../components/tabs/analysis/use-blame-comment-classification.js"
import { useBlameHighlightedLines } from "../components/tabs/analysis/use-blame-highlighted-lines.js"
import {
  type BlameDisplaySource,
  buildBlameDisplaySource,
  ensureLanguage,
} from "../utils/blame-highlighter.js"
import { makeBlameForFiles } from "./analysis.test-support.js"

// Node loads the same grammar from disk in place of the desktop's WASM URL import.
let parser: Parser
export function loadRendererTokenizerLanguage() {
  return { language: "ts", parser }
}

function sourceFor(content: string) {
  const [file] = makeBlameForFiles([{ path: "main.ts", lines: 1 }]).fileBlames
  file.lines[0].content = content
  const source = buildBlameDisplaySource(file)
  assert.ok(source)
  return source
}

type Frame = { text: string | undefined; comment: boolean }

function ReadDisplay({
  source,
  syntax,
  theme,
  onFrame,
}: {
  source: BlameDisplaySource
  syntax: boolean
  theme: SyntaxThemeId
  onFrame: (frame: Frame) => void
}) {
  const tokens = useBlameHighlightedLines(source, syntax, theme)
  const comments = useBlameCommentClassification(source)
  React.useLayoutEffect(() => {
    onFrame({
      text: tokens
        ?.get(1)
        ?.map((token) => token.content)
        .join(""),
      comment: comments?.has(0) ?? false,
    })
  })
  return null
}

it("uses only the current file and syntax settings from the first render", async (t) => {
  await ensureLanguage("typescript")
  await Parser.init({
    locateFile: () =>
      fileURLToPath(
        import.meta.resolve("web-tree-sitter/web-tree-sitter.wasm"),
      ),
  })
  parser = new Parser()
  parser.setLanguage(
    await Language.load(fileURLToPath(getTokenizerGrammarAsset("ts").assetUrl)),
  )
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@repo-edu/renderer-app/source-tokenizer") {
        return { shortCircuit: true, url: import.meta.url }
      }
      return next(specifier, context)
    },
  })
  const window = new Window()
  Object.assign(globalThis, {
    window,
    document: window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const root = createRoot(document.createElement("div"))
  t.after(async () => {
    await React.act(async () => root.unmount())
    hooks.deregister()
    parser.delete()
    await window.happyDOM.close()
    for (const key of ["window", "document", "IS_REACT_ACT_ENVIRONMENT"]) {
      Reflect.deleteProperty(globalThis, key)
    }
  })

  const frames: Frame[] = []
  async function render(
    source: BlameDisplaySource,
    syntax = true,
    theme: SyntaxThemeId = "plus",
  ) {
    frames.length = 0
    await React.act(async () => {
      root.render(
        <ReadDisplay
          source={source}
          syntax={syntax}
          theme={theme}
          onFrame={(frame) => frames.push(frame)}
        />,
      )
    })
  }

  const first = sourceFor("// starter")
  const second = sourceFor("const n = 1")
  await render(first)
  assert.deepEqual(frames.at(-1), { text: first.text, comment: true })
  await render(second)
  assert.deepEqual(frames[0], { text: undefined, comment: false })
  assert.deepEqual(frames.at(-1), { text: second.text, comment: false })
  await render(second, true, "github")
  assert.equal(frames[0].text, undefined)
  assert.equal(frames.at(-1)?.text, second.text)
  await render(second, false, "github")
  assert.equal(frames[0].text, undefined)
  await render(first)
  assert.deepEqual(frames.at(-1), { text: first.text, comment: true })
})
