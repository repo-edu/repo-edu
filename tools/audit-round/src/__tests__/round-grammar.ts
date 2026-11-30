import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export type RoundGrammarExample = {
  readonly id: string
  readonly outcome: "parsed" | "refused"
  readonly refusal: string | null
  readonly source: string
}

const grammars = [
  "round-grammar.md",
  "plan-grammar.md",
  "runner-grammar.md",
] as const

const formPrefixes = [
  "record/",
  "plan-step/",
  "audit-ranges/",
  "watch/",
  "move-list/",
  "split-result/",
] as const

let cached: readonly RoundGrammarExample[] | null = null

/** Read every labelled fenced example from one grammar file. */
function grammarExamples(file: string): readonly RoundGrammarExample[] {
  const source = readFileSync(
    fileURLToPath(
      new URL(`../../../../.agents/references/${file}`, import.meta.url),
    ),
    "utf8",
  )
  const headings = [
    ...source.matchAll(/^#### `([^`]+)` — (parsed|refused)$/gm),
  ].filter((heading) => heading[1] !== "<case-id>")
  const cases = [
    ...source.matchAll(
      /^#### `([^`]+)` — (parsed|refused)\n\n(?:Refusal: `([^`]+)`\n\n)?```[^\n]*\n([\s\S]*?)\n```$/gm,
    ),
  ].filter((example) => example[1] !== "<case-id>")
  if (cases.length !== headings.length)
    throw new Error(
      `${file} has ${headings.length} case headings but ${cases.length} readable examples`,
    )
  const examples: RoundGrammarExample[] = []
  for (const example of cases) {
    const refusal = example[3] ?? null
    if ((example[2] === "refused") !== (refusal !== null))
      throw new Error(
        `${file} case ${example[1]} has inconsistent refusal metadata`,
      )
    examples.push({
      id: example[1],
      outcome: example[2] as "parsed" | "refused",
      refusal,
      source: example[4],
    })
  }
  if (examples.length === 0) throw new Error(`${file} has no labelled examples`)
  for (const example of examples) {
    if (!formPrefixes.some((prefix) => example.id.startsWith(prefix)))
      throw new Error(
        `${file} example ${example.id} does not belong to a tested form`,
      )
  }
  return examples
}

/** Read every labelled fenced example from the round, plan and runner grammars. */
export function roundGrammarExamples(
  prefix?: string,
): readonly RoundGrammarExample[] {
  cached ??= grammars.flatMap(grammarExamples)
  const selected =
    prefix === undefined
      ? cached
      : cached.filter((example) => example.id.startsWith(prefix))
  if (selected.length === 0)
    throw new Error(`The grammars have no ${prefix ?? ""} examples`)
  return selected
}

export function roundGrammarExample(id: string): RoundGrammarExample {
  const example = roundGrammarExamples().find(
    (candidate) => candidate.id === id,
  )
  if (example === undefined)
    throw new Error(`The grammars have no example ${id}`)
  return example
}
