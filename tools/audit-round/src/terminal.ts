import { stripVTControlCharacters, styleText } from "node:util"
import { Markdown, type MarkdownTheme } from "@earendil-works/pi-tui"
import { createLogUpdate } from "log-update"

export type TerminalLineKind = "milestone" | "detail"
export type TerminalGradeTone = "green" | "amber" | "red"
export type TerminalWriteMode =
  "markdown" | TerminalLineKind | `grade:${TerminalGradeTone}`

/** Resolve whether a terminal write is a milestone or detail line; Markdown is always detail. */
export function terminalLineKind(mode?: TerminalWriteMode): TerminalLineKind {
  return mode === "markdown" || mode === "detail" ? "detail" : "milestone"
}

function gradeToneAnsiColor(
  mode?: TerminalWriteMode,
): "green" | "yellow" | "red" | null {
  switch (mode) {
    case "grade:green":
      return "green"
    case "grade:amber":
      return "yellow"
    case "grade:red":
      return "red"
    default:
      return null
  }
}

export type Terminal = {
  readonly write: (text: string, mode?: TerminalWriteMode) => void
  readonly status: (text: string) => void
  readonly clear: () => void
}

/**
 * Attached terminal adapter for runs streaming to the standing local viewer:
 * prints `milestone` writes unchanged and drops `detail` writes (including
 * rendered Markdown), live status updates and clears.
 */
export function createAttachedTerminal(terminal: Terminal): Terminal {
  return {
    write(text, mode) {
      if (terminalLineKind(mode) === "milestone") terminal.write(text, mode)
    },
    status() {},
    clear() {},
  }
}

function trimRenderedPadding(text: string): string {
  const lines = text.split("\n")
  const hasContent = (line: string) =>
    stripVTControlCharacters(line).trim().length > 0
  return lines
    .slice(lines.findIndex(hasContent), lines.findLastIndex(hasContent) + 1)
    .join("\n")
}

/** Markdown owns document layout; log-update only owns the live status line. */
function renderMarkdown(
  text: string,
  width: number,
  stream: NodeJS.WriteStream,
): string {
  const style = (format: Parameters<typeof styleText>[0]) => (value: string) =>
    styleText(format, value, { stream })
  const theme: MarkdownTheme = {
    heading: style(["bold", "cyan"]),
    link: style("underline"),
    linkUrl: style("cyan"),
    code: style("cyan"),
    codeBlock: (value) => value,
    codeBlockBorder: style("dim"),
    quote: style("italic"),
    quoteBorder: style("dim"),
    hr: style("dim"),
    listBullet: (value) => value,
    bold: style("bold"),
    italic: style("italic"),
    strikethrough: style("strikethrough"),
    underline: style("underline"),
  }
  return new Markdown(text, 0, 0, theme, undefined, {
    preserveOrderedListMarkers: true,
    renderLatex: false,
  })
    .render(width)
    .join("\n")
}

/** The rendered document as terminal lines, without its outer blank lines. */
export function renderMarkdownLines(
  text: string,
  width: number,
  stream: NodeJS.WriteStream,
): string[] {
  return trimRenderedPadding(renderMarkdown(text, width, stream)).split("\n")
}

export function createTerminal(
  stream: NodeJS.WriteStream = process.stdout,
  render: (text: string, width: number) => string = (text, width) =>
    renderMarkdown(text, width, stream),
): Terminal {
  const update = stream.isTTY
    ? createLogUpdate(stream, { showCursor: true })
    : undefined
  return {
    write(text, mode) {
      const gradeColor = update !== undefined ? gradeToneAnsiColor(mode) : null
      const rendered =
        update !== undefined && mode === "markdown"
          ? trimRenderedPadding(
              render(text, stream.columns > 0 ? stream.columns : 80),
            )
          : gradeColor !== null
            ? styleText(["bold", gradeColor], text, { stream })
            : text
      update?.clear()
      // Do not pass permanent text through log-update's hard wrapping again.
      stream.write(`${rendered}\n`)
    },
    status(text) {
      update?.(text)
    },
    clear() {
      update?.clear()
    },
  }
}
