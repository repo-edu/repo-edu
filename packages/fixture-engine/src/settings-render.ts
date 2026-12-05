import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  COMMENTS_FREE_TIER,
  MAX_CODER_INTERACTION,
  MAX_COMMENTS,
  MAX_COMPLEXITY,
  MAX_STUDENTS,
  MIN_CODER_INTERACTION,
  MIN_COMMENTS,
  MIN_COMPLEXITY,
  MIN_REFACTORS,
  MIN_REVIEWS,
  MIN_STUDENTS,
  SETTINGS_BASENAME,
  STYLES,
} from "./constants"
import type { Settings } from "./defaults"

export const SETTINGS_COMMENT_COL = 28

type SettingItem =
  | {
      kind: "row"
      key: keyof Settings
      value: (s: Settings) => string
      comment: string
      cont?: string[]
    }
  | { kind: "header"; text: string }

const SETTING_ITEMS: SettingItem[] = [
  {
    kind: "row",
    key: "mp",
    value: (s) => `"${s.mp}"`,
    comment: "project and planner model CODE; omit to track",
    cont: [`complexity (c1-c2 → "31", c3-c4 → "33")`],
  },
  {
    kind: "row",
    key: "mc",
    value: (s) => `"${s.mc}"`,
    comment: "coder (build round) model CODE",
  },
  {
    kind: "row",
    key: "mr",
    value: (s) => `"${s.mr}"`,
    comment: "reviewer (review round) model CODE",
  },
  {
    kind: "row",
    key: "me",
    value: (s) => `"${s.me}"`,
    comment: "evaluator model CODE",
  },
  { kind: "header", text: "fixture project" },
  {
    kind: "row",
    key: "complexity",
    value: (s) => String(s.complexity),
    comment: `integer ${MIN_COMPLEXITY}-${MAX_COMPLEXITY}, project tier`,
  },
  { kind: "header", text: "fixture plan" },
  {
    kind: "row",
    key: "coderInteraction",
    value: (s) => String(s.coderInteraction),
    comment: `integer ${MIN_CODER_INTERACTION}-${MAX_CODER_INTERACTION}, cross-module author mixing`,
  },
  {
    kind: "row",
    key: "style",
    value: (s) => `"${s.style}"`,
    comment: `one of: ${STYLES.slice(0, 3).join(" | ")} |`,
    cont: [
      `        ${STYLES.slice(3, 6).join(" | ")} |`,
      `        ${STYLES.slice(6).join(" | ")}`,
    ],
  },
  {
    kind: "row",
    key: "students",
    value: (s) => String(s.students),
    comment: `integer ${MIN_STUDENTS}-${MAX_STUDENTS}, team size`,
  },
  {
    kind: "row",
    key: "rounds",
    value: (s) => String(s.rounds),
    comment: "integer ≥1, build-commit count",
  },
  {
    kind: "row",
    key: "reviews",
    value: (s) => String(s.reviews),
    comment: `integer ${MIN_REVIEWS}..rounds, review-commit count`,
  },
  {
    kind: "row",
    key: "refactors",
    value: (s) => String(s.refactors),
    comment: `integer ${MIN_REFACTORS}..rounds, refactor-commit count`,
    cont: ["(reviews + refactors must be ≤ rounds)"],
  },
  { kind: "header", text: "fixture repo" },
  {
    kind: "row",
    key: "comments",
    value: (s) => String(s.comments),
    comment: `integer ${MIN_COMMENTS}-${MAX_COMMENTS}, ${COMMENTS_FREE_TIER}=leave to coder`,
  },
]

function row(prefix: string, comment: string): string {
  const pad = Math.max(1, SETTINGS_COMMENT_COL - prefix.length)
  return `${prefix}${" ".repeat(pad)}// ${comment}`
}

function continuation(comment: string): string {
  return `${" ".repeat(SETTINGS_COMMENT_COL)}// ${comment}`
}

export function settingsRowsForHelp(s: Settings): string[] {
  const lastRowIdx = SETTING_ITEMS.reduce(
    (acc, item, i) => (item.kind === "row" ? i : acc),
    -1,
  )
  const lines: string[] = []
  for (let i = 0; i < SETTING_ITEMS.length; i++) {
    const item = SETTING_ITEMS[i]
    if (item.kind === "header") {
      lines.push("")
      lines.push(`    // ${item.text}`)
      continue
    }
    const isLast = i === lastRowIdx
    const prefix = `    "${item.key}": ${item.value(s)}${isLast ? "" : ","}`
    lines.push(row(prefix, item.comment))
    if (item.cont) for (const c of item.cont) lines.push(continuation(c))
  }
  return lines
}

export const SETTINGS_PREAMBLE = [
  "Holds the resolved values from the most recent run; supplies CLI",
  "defaults for the next run (CLI flags override file values). A frozen",
  "copy is also written into each plan folder. All keys optional;",
  "unknown keys or out-of-range values fail fast.",
]

export function settingsToJsonc(s: Settings): string {
  const lines = SETTINGS_PREAMBLE.map((l) => `// ${l}`)
  lines.push("", "{", ...settingsRowsForHelp(s), "}", "")
  return lines.join("\n")
}

export function writeSettings(dir: string, settings: Settings): void {
  writeFileSync(resolve(dir, SETTINGS_BASENAME), settingsToJsonc(settings))
}
