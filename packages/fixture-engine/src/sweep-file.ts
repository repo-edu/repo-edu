import { existsSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { FIXTURES_DIR, SWEEP_BASENAME } from "./constants"
import {
  KNOWN_KEYS,
  readJsoncObject,
  SETTINGS,
  type Settings,
  validateValue,
} from "./defaults"
import { fail } from "./log"

export function FIXTURE_SWEEP_FILE(): string {
  return resolve(FIXTURES_DIR(), SWEEP_BASENAME)
}

export const PLAN_PHASE_KEYS = new Set<keyof Settings>([
  "mp",
  "complexity",
  "coderInteraction",
  "style",
  "students",
  "rounds",
  "reviews",
  "refactors",
])

export const REPO_PHASE_KEYS = new Set<keyof Settings>(["mc", "mr", "comments"])

export const EVALUATE_PHASE_KEYS = new Set<keyof Settings>(["me"])

export type SweepPhase = "plan" | "repo"

export interface SweepFile {
  sweptKeys: (keyof Settings)[]
  variants: Partial<Settings>[]
  phase: SweepPhase
  baseSettings: Settings
}

export function loadSweepFile(path: string): SweepFile {
  if (!existsSync(path)) fail(`sweep file not found: ${path}`)
  const obj = readJsoncObject(path)
  const arrayKeys = (Object.keys(obj) as (keyof Settings)[]).filter((k) =>
    Array.isArray(obj[k]),
  )
  if (arrayKeys.length === 0) {
    fail(
      `${path}: sweep file must have at least one list-valued key; found none`,
    )
  }
  for (const key of arrayKeys) {
    if (EVALUATE_PHASE_KEYS.has(key)) {
      fail(
        `${path}: cannot sweep on "${key}" — evaluate-phase keys are not part of plan/repo runs`,
      )
    }
    const list = obj[key] as unknown[]
    if (list.length === 0) {
      fail(`${path}: list for "${key}" must be non-empty`)
    }
  }
  const lengths = arrayKeys.map((k) => (obj[k] as unknown[]).length)
  const first = lengths[0]
  if (lengths.some((l) => l !== first)) {
    const detail = arrayKeys.map((k, i) => `${k}=${lengths[i]}`).join(", ")
    fail(
      `${path}: all list-valued keys must have the same length; got ${detail}`,
    )
  }
  const validatedLists = new Map<keyof Settings, Settings[keyof Settings][]>()
  for (const key of arrayKeys) {
    const validated = (obj[key] as unknown[]).map((v, i) =>
      validateValue(`${path}[${key}][${i}]`, key, v),
    )
    validatedLists.set(key, validated)
  }
  const variants: Partial<Settings>[] = []
  for (let i = 0; i < first; i++) {
    const variant: Partial<Settings> = {}
    for (const key of arrayKeys) {
      ;(variant as Record<string, unknown>)[key] = validatedLists.get(key)?.[i]
    }
    variants.push(variant)
  }
  const overrides: Partial<Settings> = {}
  for (const key of KNOWN_KEYS) {
    if (arrayKeys.includes(key)) continue
    const v = obj[key]
    if (v === undefined) continue
    if (Array.isArray(v)) continue // unreachable, guarded above
    ;(overrides as Record<string, unknown>)[key] = validateValue(path, key, v)
  }
  const baseSettings: Settings = { ...SETTINGS(), ...overrides }
  const phase: SweepPhase = arrayKeys.some((k) => PLAN_PHASE_KEYS.has(k))
    ? "plan"
    : "repo"
  if (
    phase === "repo" &&
    baseSettings.reviews + baseSettings.refactors > baseSettings.rounds
  ) {
    fail(
      `${path}: reviews + refactors (${baseSettings.reviews} + ${baseSettings.refactors}) must be ≤ rounds (${baseSettings.rounds})`,
    )
  }
  return { sweptKeys: arrayKeys, variants, phase, baseSettings }
}

export function materializeSettings(
  base: Settings,
  overrides: Partial<Settings>,
  ref: string,
): Settings {
  const next: Settings = { ...base, ...overrides }
  if (next.reviews + next.refactors > next.rounds) {
    fail(
      `${ref}: reviews + refactors (${next.reviews} + ${next.refactors}) must be ≤ rounds (${next.rounds})`,
    )
  }
  return next
}

export const SWEEP_PREAMBLE = [
  "Sweep file — overrides .fixture-settings.jsonc for `fixture sweep`.",
  "One or more keys may hold an array; lists are zipped index-wise into",
  "variants and must therefore share the same length. Any non-array key",
  "is a scalar override applied to every variant (or absent, in which",
  "case it falls back to .fixture-settings.jsonc).",
  "",
  "Plan-phase keys (mp, complexity, coderInteraction, style, students,",
  "rounds, reviews, refactors): --from=<project>; iterates plan+repo per",
  "variant (N plan dirs, one repo each).",
  "Repo-phase keys (mc, mr, comments): --from=<project> plans once and",
  "iterates repos, or --from=<plan> reuses an existing plan and skips",
  "planning. A sweep mixing plan-phase and repo-phase keys is treated",
  "as plan-phase (re-plans for every variant).",
  "Evaluate-phase keys (me) cannot be swept.",
]

const DEFAULT_SWEEP_BODY = [
  "{",
  `    "style": ["incremental", "vertical-slice"]`,
  "}",
  "",
]

export function writeSweep(dir: string): void {
  const lines = SWEEP_PREAMBLE.map((l) => (l.length === 0 ? "//" : `// ${l}`))
  lines.push("", ...DEFAULT_SWEEP_BODY)
  writeFileSync(resolve(dir, SWEEP_BASENAME), lines.join("\n"))
}
