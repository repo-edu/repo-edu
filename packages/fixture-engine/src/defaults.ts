import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  DEFAULT_CODER_INTERACTION,
  DEFAULT_COMMENTS,
  DEFAULT_COMPLEXITY,
  DEFAULT_MC,
  DEFAULT_ME,
  DEFAULT_MR,
  DEFAULT_REFACTORS,
  DEFAULT_REVIEWS,
  DEFAULT_ROUNDS,
  DEFAULT_STUDENTS,
  DEFAULT_STYLE,
  defaultPlannerCodeForComplexity,
  FIXTURES_DIR,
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
  type Style,
} from "./constants"
import { fail } from "./log"

export function FIXTURE_SETTINGS_FILE(): string {
  return resolve(FIXTURES_DIR(), SETTINGS_BASENAME)
}
export interface Settings {
  mp: string
  mc: string
  mr: string
  me: string
  coderInteraction: number
  complexity: number
  students: number
  rounds: number
  comments: number
  reviews: number
  refactors: number
  style: Style
}

export const HARDCODED_SETTINGS: Settings = {
  mp: defaultPlannerCodeForComplexity(DEFAULT_COMPLEXITY),
  mc: DEFAULT_MC,
  mr: DEFAULT_MR,
  me: DEFAULT_ME,
  coderInteraction: DEFAULT_CODER_INTERACTION,
  complexity: DEFAULT_COMPLEXITY,
  students: DEFAULT_STUDENTS,
  rounds: DEFAULT_ROUNDS,
  comments: DEFAULT_COMMENTS,
  reviews: DEFAULT_REVIEWS,
  refactors: DEFAULT_REFACTORS,
  style: DEFAULT_STYLE,
}

interface Spec {
  min: number
  max: number
}

const NUMERIC_SPECS: Record<
  keyof Omit<Settings, "mp" | "mc" | "mr" | "me" | "style">,
  Spec
> = {
  coderInteraction: { min: MIN_CODER_INTERACTION, max: MAX_CODER_INTERACTION },
  complexity: { min: MIN_COMPLEXITY, max: MAX_COMPLEXITY },
  students: { min: MIN_STUDENTS, max: MAX_STUDENTS },
  rounds: { min: 1, max: Number.MAX_SAFE_INTEGER },
  comments: { min: MIN_COMMENTS, max: MAX_COMMENTS },
  reviews: { min: MIN_REVIEWS, max: Number.MAX_SAFE_INTEGER },
  refactors: { min: MIN_REFACTORS, max: Number.MAX_SAFE_INTEGER },
}

export const KNOWN_KEYS = new Set<keyof Settings>([
  "mp",
  "mc",
  "mr",
  "me",
  "style",
  ...(Object.keys(NUMERIC_SPECS) as (keyof Settings)[]),
])

function stripJsoncComments(text: string): string {
  let out = ""
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '"') {
      out += c
      i++
      while (i < text.length) {
        const ch = text[i]
        out += ch
        if (ch === "\\" && i + 1 < text.length) {
          out += text[i + 1]
          i += 2
          continue
        }
        i++
        if (ch === '"') break
      }
      continue
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
      continue
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++
      i += 2
      continue
    }
    out += c
    i++
  }
  return out
}

function parseJsonc(text: string): unknown {
  const stripped = stripJsoncComments(text).replace(/,(\s*[\]}])/g, "$1")
  return JSON.parse(stripped)
}

export function validateValue<K extends keyof Settings>(
  ref: string,
  key: K,
  v: unknown,
): Settings[K] {
  if (key === "mp" || key === "mc" || key === "mr" || key === "me") {
    if (typeof v !== "string" || v.length === 0) {
      fail(
        `${ref}: "${key}" must be a non-empty model-code string, got ${JSON.stringify(v)}`,
      )
    }
    return v as Settings[K]
  }
  if (key === "style") {
    if (typeof v !== "string" || !STYLES.includes(v as Style)) {
      fail(
        `${ref}: "style" must be one of ${STYLES.join(", ")}, got ${JSON.stringify(v)}`,
      )
    }
    return v as Settings[K]
  }
  const spec = NUMERIC_SPECS[key as keyof typeof NUMERIC_SPECS]
  if (
    typeof v !== "number" ||
    !Number.isInteger(v) ||
    v < spec.min ||
    v > spec.max
  ) {
    fail(
      `${ref}: "${key}" must be an integer ${spec.min}-${spec.max}, got ${JSON.stringify(v)}`,
    )
  }
  return v as Settings[K]
}

export function readJsoncObject(path: string): Record<string, unknown> {
  let raw: unknown
  try {
    raw = parseJsonc(readFileSync(path, "utf8"))
  } catch (err) {
    fail(
      `${path}: invalid JSONC (${err instanceof Error ? err.message : String(err)})`,
    )
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    fail(`${path}: must be a JSON object`)
  }
  const obj = raw as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.has(key as keyof Settings)) {
      fail(
        `${path}: unknown key "${key}"; expected one of ${[...KNOWN_KEYS].join(", ")}`,
      )
    }
  }
  return obj
}

function parseSettingsFile(path: string): Partial<Settings> {
  if (!existsSync(path)) return {}
  const obj = readJsoncObject(path)
  const out: Partial<Settings> = {}
  for (const key of KNOWN_KEYS) {
    const v = obj[key]
    if (v === undefined) continue
    ;(out as Record<string, unknown>)[key] = validateValue(path, key, v)
  }
  return out
}

// Lazy so importing this module does not trigger a runtime-roots read.
// Tests that exercise pure helpers (parsers, materializers) can import the
// module without configuring fixture roots; CLI entry points call
// `setFixtureRuntimeRoots` before consulting `SETTINGS`.
let cachedSettings: Settings | null = null
export function SETTINGS(): Settings {
  if (cachedSettings === null) {
    cachedSettings = mergeSettings(parseSettingsFile(FIXTURE_SETTINGS_FILE()))
  }
  return cachedSettings
}

// Merges a parsed settings file over the hardcoded defaults. When `mp` is
// absent from the file, falls back to the complexity-tracking default rather
// than the c1 hardcoded constant — so editing only `complexity` in the file
// shifts the planner default to match.
function mergeSettings(file: Partial<Settings>): Settings {
  const merged = { ...HARDCODED_SETTINGS, ...file }
  if (file.mp === undefined) {
    merged.mp = defaultPlannerCodeForComplexity(merged.complexity)
  }
  return merged
}

export function readSettings(dir: string): Settings {
  return mergeSettings(parseSettingsFile(resolve(dir, SETTINGS_BASENAME)))
}
