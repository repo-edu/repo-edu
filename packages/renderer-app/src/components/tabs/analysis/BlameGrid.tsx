import type { CSSProperties, ReactNode } from "react"
import type { ThemedToken } from "shiki"
import { splitOffLeading } from "../../../utils/blame-highlighter.js"
import type { ProcessedLine } from "./process-blame-lines.js"
import type { HighlightedLineTokens } from "./use-blame-highlighted-lines.js"

const TAB_WIDTH = 4

function countLeadingIndent(content: string): number {
  let i = 0
  while (i < content.length && (content[i] === " " || content[i] === "\t")) {
    i++
  }
  return i
}

function expandLeadingIndent(content: string, leadingCount: number): string {
  if (leadingCount === 0) return ""
  let expanded = ""
  for (let i = 0; i < leadingCount; i++) {
    expanded += content[i] === "\t" ? "\u00A0".repeat(TAB_WIDTH) : "\u00A0"
  }
  return expanded
}

function preserveLeadingIndent(content: string): string {
  const leadingCount = countLeadingIndent(content)
  if (leadingCount === 0) return content
  return (
    expandLeadingIndent(content, leadingCount) + content.slice(leadingCount)
  )
}

function renderCodeCell(
  p: ProcessedLine,
  lineTokens: ThemedToken[] | undefined,
): ReactNode {
  if (p.isEmpty) return "\u00A0"
  if (!lineTokens) return preserveLeadingIndent(p.line.content)

  const leadingCount = countLeadingIndent(p.line.content)
  const remaining = splitOffLeading(lineTokens, leadingCount)
  const indent = expandLeadingIndent(p.line.content, leadingCount)

  return (
    <>
      {indent && <span>{indent}</span>}
      {remaining.map((token, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: token order is stable per render
          key={i}
          className="shiki-token"
          style={token.htmlStyle as CSSProperties | undefined}
        >
          {token.content}
        </span>
      ))}
    </>
  )
}

// ---------------------------------------------------------------------------
// Blame grid
// ---------------------------------------------------------------------------

export function BlameGrid({
  processed,
  colorMap,
  showMetadata,
  colorize,
  tokens,
}: {
  processed: ProcessedLine[]
  colorMap: ReadonlyMap<string, string>
  showMetadata: boolean
  colorize: boolean
  tokens: HighlightedLineTokens | null
}) {
  return (
    <div
      className="grid text-xs font-mono min-w-max"
      style={{
        gridTemplateColumns: showMetadata
          ? "auto auto auto fit-content(12rem) auto auto auto 1fr"
          : "auto 1fr",
      }}
    >
      {/* Header */}
      {showMetadata ? (
        <>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground">
            ID
          </div>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground">
            Author
          </div>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground">
            Date
          </div>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground">
            Message
          </div>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground">
            SHA
          </div>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground">
            Commit#
          </div>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground text-right">
            Line#
          </div>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground">
            Code
          </div>
        </>
      ) : (
        <>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground text-right">
            Line#
          </div>
          <div className="sticky top-0 z-10 bg-background border-b px-2 py-1 font-sans font-medium text-muted-foreground">
            Code
          </div>
        </>
      )}

      {/* Rows */}
      {processed.map((p) => {
        const color = colorMap.get(p.personId) ?? "#888"
        const bgStyle = colorize ? { backgroundColor: `${color}59` } : undefined
        const borderStyle = colorize
          ? { borderLeft: `2px solid ${color}` }
          : { borderLeft: "2px solid transparent" }
        const date = new Date(p.line.timestamp * 1000)
          .toISOString()
          .slice(0, 10)

        if (showMetadata) {
          return (
            <div key={p.line.lineNumber} className="contents">
              <div
                className="px-2 py-px text-muted-foreground text-center"
                style={{ ...borderStyle, ...bgStyle }}
              >
                {p.isFirstInGroup ? p.authorRank : ""}
              </div>
              <div className="px-2 py-px truncate max-w-32" style={bgStyle}>
                {p.isFirstInGroup ? p.line.authorName : ""}
              </div>
              <div className="px-2 py-px text-muted-foreground" style={bgStyle}>
                {p.isFirstInGroup ? date : ""}
              </div>
              <div
                className="px-2 py-px max-w-48 text-muted-foreground truncate cursor-default hover:whitespace-normal"
                style={bgStyle}
              >
                {p.isFirstInGroup ? p.line.message : ""}
              </div>
              <div className="px-2 py-px text-muted-foreground" style={bgStyle}>
                {p.isFirstInGroup ? p.line.sha.slice(0, 7) : ""}
              </div>
              <div
                className="px-2 py-px text-muted-foreground text-center"
                style={bgStyle}
              >
                {p.isFirstInGroup ? p.commitNumber : ""}
              </div>
              <div
                className="px-2 py-px text-muted-foreground text-right"
                style={bgStyle}
              >
                {p.line.lineNumber}
              </div>
              <div
                className={`px-2 py-px whitespace-pre${p.isComment ? " italic" : ""}`}
                style={bgStyle}
              >
                {renderCodeCell(p, tokens?.get(p.line.lineNumber))}
              </div>
            </div>
          )
        }

        return (
          <div key={p.line.lineNumber} className="contents">
            <div
              className="px-2 py-px text-muted-foreground text-right"
              style={{ ...borderStyle, ...bgStyle }}
            >
              {p.line.lineNumber}
            </div>
            <div
              className={`px-2 py-px whitespace-pre${p.isComment ? " italic" : ""}`}
              style={bgStyle}
            >
              {renderCodeCell(p, tokens?.get(p.line.lineNumber))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
