import assert from "node:assert/strict"
import { Writable } from "node:stream"
import { test } from "node:test"
import { WriteStream } from "node:tty"
import { stripVTControlCharacters } from "node:util"
import { visibleWidth } from "@earendil-works/pi-tui"
import {
  createAttachedTerminal,
  createTerminal,
  terminalLineKind,
} from "../terminal.js"

function capture(tty: boolean) {
  const chunks: string[] = []
  const stream = Object.assign(
    new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString())
        callback()
      },
    }),
    {
      isTTY: tty,
      columns: 48,
      rows: 4,
      getColorDepth: WriteStream.prototype.getColorDepth,
    },
  )
  return { stream: stream as NodeJS.WriteStream, chunks }
}

test("Markdown is rendered at the current width without a second wrap or height clipping", () => {
  const { stream, chunks } = capture(true)
  const source = "9. **Finding**\n\n   Supporting evidence."
  const rendered = [
    "\u001b[1mFindings\u001b[0m",
    "",
    "  9. Finding",
    "     Supporting evidence.",
    "",
    "     if (ready) {",
    `       run('${"x".repeat(70)}')`,
    "     }",
  ].join("\n")
  const widths: number[] = []
  const terminal = createTerminal(stream, (text, width) => {
    assert.equal(text, source)
    widths.push(width)
    return rendered
  })
  terminal.status("[audit] working")
  terminal.write(source, "markdown")
  assert.equal(chunks.at(-1), `${rendered}\n`)
  terminal.status("[audit] still working")
  stream.columns = 100
  terminal.write(source, "markdown")
  assert.equal(chunks.at(-1), `${rendered}\n`)
  stream.columns = 0
  terminal.write(source, "markdown")
  assert.deepEqual(widths, [48, 100, 80])
  terminal.clear()
})

test("rendered messages lose outer padding but retain internal spacing and styles", () => {
  const content = [
    "  \u001b[1mReading the session code.\u001b[0m  ",
    "\u001b[0m   \u001b[0m",
    "    Indented supporting evidence.",
  ].join("\n")
  for (const padding of ["\n", "\n   \n", "\u001b[0m   \u001b[0m\n"]) {
    const { stream, chunks } = capture(true)
    const terminal = createTerminal(
      stream,
      () => `${padding}${content}\n${padding}`,
    )
    terminal.write("[audit] first")
    terminal.write("Reading the session code.", "markdown")
    terminal.write("[audit] next")
    assert.equal(chunks.join(""), `[audit] first\n${content}\n[audit] next\n`)
    terminal.clear()
  }
})

test("report rendering preserves finding numbers, paragraphs and nested list markers", () => {
  const { stream, chunks } = capture(true)
  const terminal = createTerminal(stream)
  terminal.write(
    [
      "## Findings",
      "",
      "9. **First finding**",
      "   Introductory evidence.",
      "",
      "   Separate paragraph with `source.ts`.",
      "",
      "   - A nested observation.",
      "   - Another observation.",
      "",
      "   Choices:",
      "",
      "   1. First choice.",
      "   2. Second choice.",
      "",
      "10. **Next finding**",
      "    More evidence.",
    ].join("\n"),
    "markdown",
  )
  const lines = stripVTControlCharacters(chunks.join(""))
    .split("\n")
    .map((line) => line.trimEnd())
  assert.deepEqual(lines, [
    "Findings",
    "",
    "9. First finding",
    "   Introductory evidence.",
    "",
    "   Separate paragraph with source.ts.",
    "",
    "    - A nested observation.",
    "    - Another observation.",
    "",
    "   Choices:",
    "",
    "    1. First choice.",
    "    2. Second choice.",
    "",
    "10. Next finding",
    "    More evidence.",
    "",
  ])
  terminal.clear()
})

test("rendered reports wrap nested evidence and long paths at the current width", () => {
  const { stream, chunks } = capture(true)
  const terminal = createTerminal(stream)
  const source = [
    "1. **Finding**",
    "",
    "   - Evidence with `packages/application/src/examination-workflows/examination-workflows.ts` followed by more evidence.",
    "",
    "   1. A nested choice with enough explanation to span several terminal lines.",
    "",
    "   ```ts",
    "   const answer = 42",
    "   ```",
  ].join("\n")
  for (const width of [40, 80]) {
    stream.columns = width
    terminal.write(source, "markdown")
    const rendered = chunks.at(-1) ?? ""
    assert.ok(rendered.split("\n").every((line) => visibleWidth(line) <= width))
    const words = stripVTControlCharacters(rendered).replace(/\s/g, "")
    assert.ok(words.includes("examination-workflows/examination-workflows.ts"))
    assert.ok(words.includes("spanseveralterminallines."))
    assert.ok(words.includes("constanswer=42"))
  }
  terminal.clear()
})

test("NO_COLOR removes styling while preserving report layout", (t) => {
  t.mock.property(process, "env", { TERM: "xterm-256color" })
  const renderReport = () => {
    const { stream, chunks } = capture(true)
    const terminal = createTerminal(stream)
    terminal.write("## Findings\n\nEvidence in `source.ts`.", "markdown")
    terminal.clear()
    return chunks.join("")
  }
  const styled = renderReport()
  const plain = stripVTControlCharacters(styled)
  assert.notEqual(styled, plain)
  assert.match(plain, /Findings\s*\n\s*\nEvidence in source\.ts\./)

  process.env.NO_COLOR = "1"
  assert.equal(renderReport(), plain)
})

test("redirected Markdown and plain status messages do not invoke the renderer", () => {
  const source = "## Findings\n\n9. **Title**\n\n   Indented evidence."
  for (const tty of [false, true]) {
    const { stream, chunks } = capture(tty)
    const terminal = createTerminal(stream, () => {
      assert.fail("Plain or redirected output must not invoke the renderer")
    })
    terminal.write(source, tty ? undefined : "markdown")
    terminal.clear()
    assert.equal(stripVTControlCharacters(chunks.join("")), `${source}\n`)
  }
})

test("a rendering failure leaves the error with the round instead of dumping raw Markdown", () => {
  const { stream, chunks } = capture(true)
  const failure = new Error("Markdown rendering failed")
  const terminal = createTerminal(stream, () => {
    throw failure
  })
  assert.throws(() => terminal.write("# Findings", "markdown"), failure)
  assert.deepEqual(chunks, [])
  terminal.clear()
})

test("terminal adapter uses replaceable output only on terminals and retains full permanent text", () => {
  for (const tty of [false, true]) {
    let text = ""
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        text += chunk.toString()
        callback()
      },
    })
    Object.assign(stream, { isTTY: tty, columns: 180, rows: 30 })
    const terminal = createTerminal(stream as NodeJS.WriteStream)
    terminal.status("[audit] 00:01")
    terminal.write("A permanent message")
    terminal.status("[audit] 00:02")
    terminal.clear()
    assert.ok(text.includes("A permanent message"))
    if (tty) {
      assert.ok(text.includes("[audit] 00:02"))
      assert.ok(text.includes("\u001b"))
    } else assert.equal(text, "A permanent message\n")
  }
})

test("attached terminal keeps milestone writes unchanged and drops detail, Markdown, status and clear", () => {
  const { stream, chunks } = capture(true)
  const base = createTerminal(stream, () => {
    assert.fail("Attached terminal must never render Markdown")
  })
  const terminal = createAttachedTerminal(base)
  terminal.status("[audit] 00:01")
  terminal.write("Opening milestone")
  terminal.write("Explicit milestone", "milestone")
  terminal.write("Models table row", "detail")
  terminal.write("# Assistant Markdown\n\nBody.", "markdown")
  terminal.status("[audit] 00:02")
  terminal.clear()
  assert.equal(chunks.join(""), "Opening milestone\nExplicit milestone\n")
})

test("grade modes are milestones, colour TTY output, honour NO_COLOR and stay plain when redirected", (t) => {
  t.mock.property(process, "env", { TERM: "xterm-256color" })

  for (const mode of ["grade:green", "grade:amber", "grade:red"] as const) {
    assert.equal(terminalLineKind(mode), "milestone")
  }

  const renderGrade = (tty: boolean) => {
    const { stream, chunks } = capture(tty)
    const terminal = createTerminal(stream)
    terminal.write("[watch] grade: green", "grade:green")
    terminal.write("[watch] grade: amber", "grade:amber")
    terminal.write("[watch] grade: red", "grade:red")
    terminal.clear()
    return chunks.join("")
  }

  const styled = renderGrade(true)
  const expectedPlain =
    "[watch] grade: green\n[watch] grade: amber\n[watch] grade: red\n"
  assert.equal(stripVTControlCharacters(styled), expectedPlain)
  assert.notEqual(styled, expectedPlain)
  assert.equal(renderGrade(false), expectedPlain)

  // Attached terminal preserves grade milestone lines without dropping them.
  const { stream: attachedStream, chunks: attachedChunks } = capture(false)
  const attached = createAttachedTerminal(createTerminal(attachedStream))
  attached.write("[watch] grade: red", "grade:red")
  assert.equal(attachedChunks.join(""), "[watch] grade: red\n")

  process.env.NO_COLOR = "1"
  assert.equal(renderGrade(true), expectedPlain)
})
