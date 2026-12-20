import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  TOKENIZER_SUPPORTED_LANGUAGES,
  type Token,
  type TokenKind,
  tokenizeSource,
} from "@repo-edu/domain/analysis"
import { Query } from "web-tree-sitter"
import { TOKENIZER_LANGUAGE_MAPPINGS } from "../../../domain/src/analysis/tokenizer-language-mappings.js"
import { loadGrammarForTests } from "./helpers/load-tokenizer-language.js"

function assertExhaustiveCoverage(source: string, tokens: readonly Token[]) {
  let cursor = 0
  for (const token of tokens) {
    assert.equal(token.start, cursor)
    assert.equal(token.end > token.start, true)
    cursor = token.end
  }
  assert.equal(cursor, source.length)
}

function tokenContaining(
  source: string,
  tokens: readonly Token[],
  needle: string,
): Token {
  const start = source.indexOf(needle)
  assert.notEqual(start, -1, `Missing fixture substring ${needle}`)
  const end = start + needle.length
  const token = tokens.find((candidate) => {
    return candidate.start <= start && candidate.end >= end
  })
  if (token === undefined) {
    assert.fail(`No token contains ${needle}`)
  }
  return token
}

function assertSubstringKind(
  source: string,
  tokens: readonly Token[],
  needle: string,
  kind: TokenKind,
) {
  assert.equal(tokenContaining(source, tokens, needle).kind, kind)
}

describe("tokenizeSource", () => {
  it("keeps every literal and joins adjacent comments in a large TypeScript array", async () => {
    const loaded = await loadGrammarForTests("ts")
    const values = Array.from({ length: 5_000 }, (_, i) => `"// ${i}"`)
    const source = `const values = [${values.join(",")}]/* first *//* second */`
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assert.deepEqual(
      tokens
        .filter((token) => token.kind === "string-literal")
        .map((token) => source.slice(token.start, token.end)),
      values,
    )
    assertSubstringKind(source, tokens, "/* first *//* second */", "comment")
  })

  it("covers JavaScript source and keeps template substitutions executable", async () => {
    const loaded = await loadGrammarForTests("js")
    const source = [
      "#!/usr/bin/env node",
      'const marker = "// not comment 🚀";',
      "const message = `a $" + "{1 /* real */} b`;",
      "// line",
      "",
    ].join("\n")
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, "#!/usr/bin/env node", "comment")
    assertSubstringKind(source, tokens, '"// not comment 🚀"', "string-literal")
    assertSubstringKind(source, tokens, "1", "code")
    assertSubstringKind(source, tokens, "/* real */", "comment")
    assertSubstringKind(source, tokens, "// line", "comment")
  })

  it("emits Python documentation only in documentation positions", async () => {
    const loaded = await loadGrammarForTests("py")
    const source = [
      "# header",
      '"""module docs"""',
      'assigned = """not docs"""',
      "def f():",
      "    # header",
      '    r"""function docs"""',
      "def g():",
      '    f"""not docs {1}"""',
      "class Grouped:",
      '    (("class docs"))',
      '    ("later string")',
      "def adjacent():",
      '    "first " u"second"',
      "def wrapped():",
      "    (  # header",
      '        "part one "  # continued',
      '        r"part two"',
      "    )",
      "def formatted():",
      '    ("prefix " f"{value}")',
      "def binary():",
      '    (b"bytes" b" data")',
      "def addition():",
      '    ("left" + "right")',
      "def singleton():",
      '    "tuple",',
      "# line",
      "",
    ].join("\n")
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, '"""module docs"""', "documentation")
    assertSubstringKind(source, tokens, '"""not docs"""', "string-literal")
    assertSubstringKind(source, tokens, 'r"""function docs"""', "documentation")
    assertSubstringKind(source, tokens, "not docs ", "string-literal")
    assertSubstringKind(source, tokens, "1", "code")
    assertSubstringKind(source, tokens, '(("class docs"))', "documentation")
    assertSubstringKind(source, tokens, '"later string"', "string-literal")
    assertSubstringKind(source, tokens, '"first " u"second"', "documentation")
    assertSubstringKind(source, tokens, '"part one "', "documentation")
    assertSubstringKind(source, tokens, 'r"part two"', "documentation")
    assertSubstringKind(source, tokens, '"prefix "', "string-literal")
    assertSubstringKind(source, tokens, "value", "code")
    assertSubstringKind(source, tokens, 'b"bytes"', "string-literal")
    assertSubstringKind(source, tokens, '"left"', "string-literal")
    assertSubstringKind(source, tokens, '"tuple"', "string-literal")
    assertSubstringKind(source, tokens, "# line", "comment")
  })

  it("classifies JSX text content as string literal spans", async () => {
    const loaded = await loadGrammarForTests("tsx")
    const source =
      'const view = <p title="Will">Hello Will{/* strip */}{name}</p>'
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, '"Will"', "string-literal")
    assertSubstringKind(source, tokens, "Hello Will", "string-literal")
    assertSubstringKind(source, tokens, "/* strip */", "comment")
    assertSubstringKind(source, tokens, "name", "code")
  })

  for (const [name, language, source, comment] of [
    [
      "Ruby chained strings",
      "rb",
      'text = "prefix " "#{\n  # private\n  value\n} suffix"',
      "# private",
    ],
    [
      "Ruby string arrays",
      "rb",
      "words = %W[prefix#{ # private\n  value} suffix]",
      "# private",
    ],
    [
      "Java string templates",
      "java",
      'class C { String s = STR."prefix \\{ // private\n  value} suffix"; }',
      "// private",
    ],
    [
      "shell translated strings",
      "shell",
      'text=$"prefix $(echo value # private\n) suffix"',
      "# private",
    ],
    [
      "PHP subscripts in quoted strings",
      "php",
      '<?php $text = "prefix {$value[ /* private */ 0 ]} suffix";',
      "/* private */",
    ],
    [
      "PHP subscripts in heredocs",
      "php",
      "<?php\n$text = <<<TEXT\nprefix {$value[ /* private */ 0 ]} suffix\nTEXT;",
      "/* private */",
    ],
  ] as const) {
    it(`recognises comments inside expressions in ${name}`, async () => {
      const loaded = await loadGrammarForTests(language)
      const tokens = tokenizeSource(source, loaded)

      assertExhaustiveCoverage(source, tokens)
      assertSubstringKind(source, tokens, "prefix", "string-literal")
      assertSubstringKind(source, tokens, comment, "comment")
      assertSubstringKind(source, tokens, "value", "code")
      assertSubstringKind(source, tokens, "suffix", "string-literal")
    })
  }

  it("classifies Ruby heredocs as string literal spans", async () => {
    const loaded = await loadGrammarForTests("rb")
    const source = [
      "value = <<~TEXT",
      "hello # not comment",
      "TEXT",
      "# line",
    ].join("\n")
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, "hello # not comment", "string-literal")
    assertSubstringKind(source, tokens, "# line", "comment")
  })

  it("emits Rust doc comments as documentation", async () => {
    const loaded = await loadGrammarForTests("rs")
    const source = [
      "/// docs",
      'let value = "// not comment";',
      "// line",
    ].join("\n")
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, "/// docs", "documentation")
    assertSubstringKind(source, tokens, '"// not comment"', "string-literal")
    assertSubstringKind(source, tokens, "// line", "comment")
  })

  it("keeps PHP embedded code and comments out of string literal spans", async () => {
    const loaded = await loadGrammarForTests("php")
    const source = [
      "<?php",
      '$message = "hello {$name /* strip */}";',
      '$literal = "plain /* not a comment */ text";',
    ].join("\n")
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, "$name", "code")
    assertSubstringKind(source, tokens, "/* strip */", "comment")
    assertSubstringKind(
      source,
      tokens,
      "plain /* not a comment */ text",
      "string-literal",
    )
  })

  it("classifies XML data values as string literals", async () => {
    const loaded = await loadGrammarForTests("xml")
    const source =
      '<node label="Alice">Plain Will<![CDATA[CDATA Will]]><!-- strip --></node>'
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, '"Alice"', "string-literal")
    assertSubstringKind(source, tokens, "Plain Will", "string-literal")
    assertSubstringKind(
      source,
      tokens,
      "<![CDATA[CDATA Will]]>",
      "string-literal",
    )
    assertSubstringKind(source, tokens, "<!-- strip -->", "comment")
  })

  it("classifies SQL comments and string literals", async () => {
    const loaded = await loadGrammarForTests("sql")
    const source = [
      "-- strip Will",
      "SELECT 'not -- a comment' /* strip Ada */;",
      "",
    ].join("\n")
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, "-- strip Will", "comment")
    assertSubstringKind(source, tokens, "'not -- a comment'", "string-literal")
    assertSubstringKind(source, tokens, "/* strip Ada */", "comment")
  })

  it("classifies MATLAB comments and string literal spans", async () => {
    const loaded = await loadGrammarForTests("matlab")
    const source = [
      "% strip Alice",
      "%{",
      "block Bob",
      "%}",
      "name = 'not % comment';",
      'message = "double % text";',
      "disp hello % trailing Carol",
      "... continuation",
      "",
    ].join("\n")
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, "% strip Alice", "comment")
    assertSubstringKind(source, tokens, "%{\nblock Bob\n%}", "comment")
    assertSubstringKind(source, tokens, "'not % comment'", "string-literal")
    assertSubstringKind(source, tokens, '"double % text"', "string-literal")
    assertSubstringKind(source, tokens, "hello", "string-literal")
    assertSubstringKind(source, tokens, "% trailing Carol", "comment")
    assertSubstringKind(source, tokens, "... continuation", "comment")
  })

  it("classifies comments between adjacent concatenated strings in C, C++ and Python", async () => {
    const cLoaded = await loadGrammarForTests("c")
    const cSource = 'const char *s = "/* not comment */" /* strip c */ "b";\n'
    const cTokens = tokenizeSource(cSource, cLoaded)

    assertExhaustiveCoverage(cSource, cTokens)
    assertSubstringKind(
      cSource,
      cTokens,
      '"/* not comment */"',
      "string-literal",
    )
    assertSubstringKind(cSource, cTokens, "/* strip c */", "comment")
    assertSubstringKind(cSource, cTokens, '"b"', "string-literal")

    const cppLoaded = await loadGrammarForTests("cpp")
    const cppSource =
      'const char *s = "/* not comment */" /* strip cpp */ R"(// still string)";\n'
    const cppTokens = tokenizeSource(cppSource, cppLoaded)

    assertExhaustiveCoverage(cppSource, cppTokens)
    assertSubstringKind(
      cppSource,
      cppTokens,
      '"/* not comment */"',
      "string-literal",
    )
    assertSubstringKind(cppSource, cppTokens, "/* strip cpp */", "comment")
    assertSubstringKind(
      cppSource,
      cppTokens,
      'R"(// still string)"',
      "string-literal",
    )

    const pyLoaded = await loadGrammarForTests("py")
    const pySource = [
      "value = (",
      '    "# not comment"  # strip py',
      '    "b"',
      ")",
      "",
    ].join("\n")
    const pyTokens = tokenizeSource(pySource, pyLoaded)

    assertExhaustiveCoverage(pySource, pyTokens)
    assertSubstringKind(pySource, pyTokens, '"# not comment"', "string-literal")
    assertSubstringKind(pySource, pyTokens, "# strip py", "comment")
    assertSubstringKind(pySource, pyTokens, '"b"', "string-literal")
  })

  it("keeps a TypeScript comment and string when a lone carriage return separates declarations", async () => {
    const loaded = await loadGrammarForTests("ts")
    const source = 'const n = "zero" // private\rconst m = 2'
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, '"zero"', "string-literal")
    assertSubstringKind(source, tokens, "// private", "comment")
    assertSubstringKind(source, tokens, "const m = 2", "code")
  })

  it("treats malformed source as code without throwing", async () => {
    const loaded = await loadGrammarForTests("js")
    const source = 'const value = "unterminated\n// recovery'
    const tokens = tokenizeSource(source, loaded)

    assertExhaustiveCoverage(source, tokens)
    assertSubstringKind(source, tokens, "unterminated", "code")
    assertSubstringKind(source, tokens, "// recovery", "comment")
  })
})

describe("tokenizer grammar mapping integrity", () => {
  it("matches every supported language to a loadable grammar mapping", async () => {
    assert.deepEqual(
      Object.keys(TOKENIZER_LANGUAGE_MAPPINGS),
      TOKENIZER_SUPPORTED_LANGUAGES,
    )

    for (const language of TOKENIZER_SUPPORTED_LANGUAGES) {
      const loaded = await loadGrammarForTests(language)
      const grammar = loaded.parser.language
      if (grammar === null) {
        assert.fail(`Missing loaded grammar for ${language}`)
      }
      const mapping = TOKENIZER_LANGUAGE_MAPPINGS[language]

      const mappedNodeKinds = [
        ...mapping.commentNodeKinds,
        ...mapping.documentationNodeKinds,
        ...mapping.stringNodeKinds,
        ...mapping.embeddedExpressionNodeKinds,
      ]
      for (const nodeKind of mappedNodeKinds) {
        assert.equal(
          grammar?.types.includes(nodeKind),
          true,
          `${language} missing node kind ${nodeKind}`,
        )
      }

      if (mapping.documentationQuerySource !== undefined) {
        const query = new Query(grammar, mapping.documentationQuerySource)
        query.delete()
      }
    }
  })
})
