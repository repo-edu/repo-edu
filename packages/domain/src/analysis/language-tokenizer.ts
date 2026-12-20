import type { Node } from "web-tree-sitter"
import { Query } from "web-tree-sitter"
import type { LoadedTokenizerLanguage } from "./tokenizer-language.js"
import { TOKENIZER_LANGUAGE_MAPPINGS } from "./tokenizer-language-mappings.js"
import {
  type InternalKind,
  normaliseRanges,
  PRECEDENCE,
  type RawRange,
  type Token,
} from "./tokenizer-ranges.js"

export {
  type LoadedTokenizerLanguage,
  TOKENIZER_SUPPORTED_LANGUAGES,
  type TokenizerSupportedLanguage,
} from "./tokenizer-language.js"

const textEncoder = new TextEncoder()

function buildByteToUtf16Map(source: string): number[] {
  const map: number[] = [0]
  let byteOffset = 0

  for (let index = 0; index < source.length; ) {
    const codePoint = source.codePointAt(index)
    if (codePoint === undefined) break

    const character = String.fromCodePoint(codePoint)
    const byteLength = textEncoder.encode(character).byteLength
    const nextIndex = index + character.length

    for (let i = 0; i < byteLength; i++) {
      map[byteOffset + i] = index
    }
    byteOffset += byteLength
    map[byteOffset] = nextIndex
    index = nextIndex
  }

  return map
}

function buildParserIndexToUtf16Map(
  source: string,
  parserEndIndex: number,
): number[] {
  if (parserEndIndex === source.length) {
    return Array.from({ length: source.length + 1 }, (_, index) => index)
  }
  return buildByteToUtf16Map(source)
}

function utf16OffsetForByte(byteToUtf16: readonly number[], byte: number) {
  return byteToUtf16[byte] ?? byteToUtf16[byteToUtf16.length - 1] ?? 0
}

function pushRawRange(
  ranges: RawRange[],
  byteToUtf16: readonly number[],
  kind: InternalKind,
  startByte: number,
  endByte: number,
) {
  const start = utf16OffsetForByte(byteToUtf16, startByte)
  const end = utf16OffsetForByte(byteToUtf16, endByte)
  if (end <= start) return
  ranges.push({ kind, start, end, precedence: PRECEDENCE[kind] })
}

function isPythonPlainDocumentationString(node: Node): boolean {
  if (node.type !== "string") return false
  const text = node.text.trimStart()
  const quoteIndex = text.search(/["']/)
  if (quoteIndex < 0) return false

  const prefix = text.slice(0, quoteIndex).toLowerCase()
  if (prefix.includes("b") || prefix.includes("f")) return false
  return [...prefix].every((char) => char === "r" || char === "u")
}

function previousNonExtraNamedSibling(node: Node): Node | null {
  let sibling = node.previousNamedSibling
  while (sibling?.isExtra) {
    sibling = sibling.previousNamedSibling
  }
  return sibling
}

function isPythonDocumentationStatement(statement: Node): boolean {
  if (previousNonExtraNamedSibling(statement) !== null) return false
  // Even a single string followed by a comma is a tuple.
  if (statement.childCount !== 1) return false

  let value = statement.firstChild
  while (value?.type === "parenthesized_expression") {
    value = value.namedChildren.find((child) => !child.isExtra) ?? null
  }
  if (value?.type === "concatenated_string") {
    return value.namedChildren.every(
      (part) => part.isExtra || isPythonPlainDocumentationString(part),
    )
  }
  return value !== null && isPythonPlainDocumentationString(value)
}

function collectDocumentationRanges(
  loaded: LoadedTokenizerLanguage,
  rootNode: Node,
  byteToUtf16: readonly number[],
  ranges: RawRange[],
) {
  const mapping = TOKENIZER_LANGUAGE_MAPPINGS[loaded.language]

  if (mapping.documentationQuerySource === undefined) return
  const language = loaded.parser.language
  if (language === null) {
    throw new Error("tokenizeSource requires a parser with a loaded language.")
  }

  const query = new Query(language, mapping.documentationQuerySource)
  try {
    for (const capture of query.captures(rootNode)) {
      if (capture.name !== "documentation") continue
      if (
        loaded.language === "py" &&
        !isPythonDocumentationStatement(capture.node)
      ) {
        continue
      }
      pushRawRange(
        ranges,
        byteToUtf16,
        "documentation",
        capture.node.startIndex,
        capture.node.endIndex,
      )
    }
  } finally {
    query.delete()
  }
}

function collectNodeRanges(
  node: Node,
  loaded: LoadedTokenizerLanguage,
  byteToUtf16: readonly number[],
  ranges: RawRange[],
) {
  if (node.isMissing) return

  const mapping = TOKENIZER_LANGUAGE_MAPPINGS[loaded.language]
  const startByte = node.startIndex
  const endByte = node.endIndex
  const nodeType = node.type

  if (mapping.documentationNodeKinds.includes(nodeType)) {
    pushRawRange(ranges, byteToUtf16, "documentation", startByte, endByte)
    return
  }

  if (
    mapping.commentNodeKinds.includes(nodeType) &&
    node.children.some((child) =>
      mapping.documentationNodeKinds.includes(child.type),
    )
  ) {
    pushRawRange(ranges, byteToUtf16, "documentation", startByte, endByte)
    return
  }

  if (mapping.commentNodeKinds.includes(nodeType)) {
    pushRawRange(ranges, byteToUtf16, "comment", startByte, endByte)
    return
  }

  if (mapping.stringNodeKinds.includes(nodeType)) {
    collectStringNodeRanges(node, loaded, byteToUtf16, ranges)
    return
  }

  // An error node can still contain recognised comments and strings.
  // Unrecognised text keeps the default code classification.
  for (const child of node.children) {
    collectNodeRanges(child, loaded, byteToUtf16, ranges)
  }
}

function collectStringNodeRanges(
  node: Node,
  loaded: LoadedTokenizerLanguage,
  byteToUtf16: readonly number[],
  ranges: RawRange[],
) {
  const { embeddedExpressionNodeKinds } =
    TOKENIZER_LANGUAGE_MAPPINGS[loaded.language]
  let cursor = node.startIndex

  // A grammar can wrap an expression in several nodes. Visit them in
  // source order and let the normal traversal own each whole expression.
  function visit(parent: Node) {
    for (const child of parent.children) {
      if (!embeddedExpressionNodeKinds.includes(child.type)) {
        if (child.childCount > 0) visit(child)
        continue
      }
      pushRawRange(
        ranges,
        byteToUtf16,
        "string-literal",
        cursor,
        child.startIndex,
      )
      collectNodeRanges(child, loaded, byteToUtf16, ranges)
      cursor = child.endIndex
    }
  }

  if (embeddedExpressionNodeKinds.length > 0) visit(node)
  pushRawRange(ranges, byteToUtf16, "string-literal", cursor, node.endIndex)
}

export function tokenizeSource(
  source: string,
  loaded: LoadedTokenizerLanguage,
): Token[] {
  const mapping = TOKENIZER_LANGUAGE_MAPPINGS[loaded.language]
  if (!mapping) {
    throw new Error(`Unsupported tokenizer language: ${loaded.language}`)
  }

  loaded.parser.reset()
  const tree = loaded.parser.parse(source)
  if (tree === null) {
    return source.length === 0
      ? []
      : [{ kind: "code", start: 0, end: source.length }]
  }

  const ranges: RawRange[] = []

  try {
    const rootNode = tree.rootNode
    const byteToUtf16 = buildParserIndexToUtf16Map(source, rootNode.endIndex)
    collectDocumentationRanges(loaded, rootNode, byteToUtf16, ranges)
    collectNodeRanges(rootNode, loaded, byteToUtf16, ranges)
  } finally {
    tree.delete()
  }

  return normaliseRanges(source.length, ranges)
}
