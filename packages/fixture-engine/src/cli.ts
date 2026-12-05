import { parseArgs as nodeParseArgs } from "node:util"
import {
  type FixtureModelSpec,
  ModelCodeError,
  type Phase,
  parseShortCode,
} from "@repo-edu/integrations-llm-catalog"
import { printFullHelp, printSubcommandHelp, printTopHelp } from "./cli-help"
import {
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
  STYLES,
  type Style,
} from "./constants"
import { SETTINGS } from "./defaults"
import { fail } from "./log"

export interface CommonOpts {
  verbosity: number
  help: boolean
}

export interface ProjectOpts extends CommonOpts {
  subcommand: "project"
  complexity: number
  plannerSpec: FixtureModelSpec
}

export interface PlanOpts extends CommonOpts {
  subcommand: "plan"
  fromPath: string
  rounds: number
  students: number
  coderInteraction: number
  reviews: number
  refactors: number
  style: Style
  plannerSpec: FixtureModelSpec
}

export interface SweepOpts extends CommonOpts {
  subcommand: "sweep"
  fromPath: string
  sweepPath: string
}

export interface InitOpts extends CommonOpts {
  subcommand: "init"
  force: boolean
  fromPath: string
}

export interface RepoOpts extends CommonOpts {
  subcommand: "repo"
  fromPath: string
  comments: number
  coderSpec: FixtureModelSpec
  reviewerSpec: FixtureModelSpec
}

export interface EvaluateOpts extends CommonOpts {
  subcommand: "evaluate"
  fromPath: string
  outPath: string
  evaluatorSpec: FixtureModelSpec
}

export type Opts =
  | ProjectOpts
  | PlanOpts
  | RepoOpts
  | SweepOpts
  | InitOpts
  | EvaluateOpts

function commonOptsFrom(
  v: Record<string, string | boolean | boolean[] | undefined>,
): CommonOpts {
  const count = Array.isArray(v.verbose) ? v.verbose.length : 0
  const verbosity = Math.min(count, 3)
  return { verbosity, help: v.help === true }
}

interface ParsedArgs {
  values: Record<string, string | boolean | boolean[] | undefined>
}

function runNodeParseArgs(
  argv: string[],
  options: NonNullable<Parameters<typeof nodeParseArgs>[0]>["options"],
): ParsedArgs {
  let extraV = 0
  const preprocessed = argv.filter((a) => {
    if (/^-v+$/.test(a) && a.length >= 3) {
      extraV += a.length - 1
      return false
    }
    return true
  })
  try {
    const parsed = nodeParseArgs({
      args: preprocessed,
      options,
      strict: true,
      tokens: true,
      allowPositionals: false,
    })
    const values = parsed.values as Record<
      string,
      string | boolean | boolean[] | undefined
    >
    if (extraV > 0) {
      const existing = Array.isArray(values.verbose) ? values.verbose.length : 0
      values.verbose = Array(existing + extraV).fill(true)
    }
    return { values }
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err))
  }
}

function parseModelOption(
  raw: string,
  flag: string,
  phase: Phase,
): FixtureModelSpec {
  try {
    return parseShortCode(raw, phase)
  } catch (err) {
    if (err instanceof ModelCodeError) fail(`${flag}: ${err.message}`)
    throw err
  }
}

function validateComplexity(n: number): void {
  if (!Number.isInteger(n) || n < MIN_COMPLEXITY || n > MAX_COMPLEXITY) {
    fail(
      `--complexity must be an integer ${MIN_COMPLEXITY}-${MAX_COMPLEXITY}, got "${n}"`,
    )
  }
}
function validateStudents(n: number): void {
  if (!Number.isInteger(n) || n < MIN_STUDENTS || n > MAX_STUDENTS) {
    fail(
      `--students must be an integer ${MIN_STUDENTS}-${MAX_STUDENTS}, got "${n}"`,
    )
  }
}
function validateRounds(n: number): void {
  if (!Number.isInteger(n) || n < 1) {
    fail(`--rounds must be a positive integer, got "${n}"`)
  }
}
function validateComments(n: number): void {
  if (!Number.isInteger(n) || n < MIN_COMMENTS || n > MAX_COMMENTS) {
    fail(
      `--comments must be an integer ${MIN_COMMENTS}-${MAX_COMMENTS}, got "${n}"`,
    )
  }
}
function validateCoderInteraction(n: number): void {
  if (
    !Number.isInteger(n) ||
    n < MIN_CODER_INTERACTION ||
    n > MAX_CODER_INTERACTION
  ) {
    fail(
      `--coder-interaction must be an integer ${MIN_CODER_INTERACTION}-${MAX_CODER_INTERACTION}, got "${n}"`,
    )
  }
}
function validateReviews(reviews: number, rounds: number): void {
  if (!Number.isInteger(reviews) || reviews < MIN_REVIEWS || reviews > rounds) {
    fail(
      `--reviews must be an integer ${MIN_REVIEWS}-${rounds} (≤ --rounds), got "${reviews}"`,
    )
  }
}
function validateRefactors(refactors: number, rounds: number): void {
  if (
    !Number.isInteger(refactors) ||
    refactors < MIN_REFACTORS ||
    refactors > rounds
  ) {
    fail(
      `--refactors must be an integer ${MIN_REFACTORS}-${rounds} (≤ --rounds), got "${refactors}"`,
    )
  }
}
function validateReviewsAndRefactors(
  reviews: number,
  refactors: number,
  rounds: number,
): void {
  if (reviews + refactors > rounds) {
    fail(
      `--reviews + --refactors (${reviews} + ${refactors}) must be ≤ --rounds (${rounds})`,
    )
  }
}
function validateStyle(s: string): void {
  if (!STYLES.includes(s as Style)) {
    fail(`--style must be one of ${STYLES.join(", ")}, got "${s}"`)
  }
}

function parseProject(argv: string[]): ProjectOpts {
  const { values: v } = runNodeParseArgs(argv, {
    complexity: { type: "string", short: "c" },
    model: { type: "string", short: "m" },
    verbose: { type: "boolean", short: "v", multiple: true },
    help: { type: "boolean", short: "h" },
  })
  const common = commonOptsFrom(v)
  const complexity =
    v.complexity !== undefined ? Number(v.complexity) : SETTINGS().complexity
  const plannerSpec = parseModelOption(
    (v.model as string | undefined) ?? SETTINGS().mp,
    "-m/--model",
    "mp",
  )
  if (!common.help) {
    validateComplexity(complexity)
  }
  return {
    ...common,
    subcommand: "project",
    complexity,
    plannerSpec,
  }
}

function parsePlan(argv: string[]): PlanOpts {
  const { values: v } = runNodeParseArgs(argv, {
    from: { type: "string" },
    rounds: { type: "string", short: "r" },
    students: { type: "string", short: "s" },
    "coder-interaction": { type: "string", short: "i" },
    reviews: { type: "string", short: "w" },
    refactors: { type: "string", short: "f" },
    style: { type: "string", short: "y" },
    model: { type: "string", short: "m" },
    verbose: { type: "boolean", short: "v", multiple: true },
    help: { type: "boolean", short: "h" },
  })
  const common = commonOptsFrom(v)
  const rounds = v.rounds !== undefined ? Number(v.rounds) : SETTINGS().rounds
  const students =
    v.students !== undefined ? Number(v.students) : SETTINGS().students
  const coderInteraction =
    v["coder-interaction"] !== undefined
      ? Number(v["coder-interaction"])
      : SETTINGS().coderInteraction
  const reviews =
    v.reviews !== undefined ? Number(v.reviews) : SETTINGS().reviews
  const refactors =
    v.refactors !== undefined ? Number(v.refactors) : SETTINGS().refactors
  const style = (v.style as string | undefined) ?? SETTINGS().style
  const plannerSpec = parseModelOption(
    (v.model as string | undefined) ?? SETTINGS().mp,
    "-m/--model",
    "mp",
  )
  if (!common.help) {
    validateRounds(rounds)
    validateStudents(students)
    validateCoderInteraction(coderInteraction)
    validateReviews(reviews, rounds)
    validateRefactors(refactors, rounds)
    validateReviewsAndRefactors(reviews, refactors, rounds)
    validateStyle(style)
  }
  return {
    ...common,
    subcommand: "plan",
    fromPath: (v.from as string | undefined) ?? "",
    rounds,
    students,
    coderInteraction,
    reviews,
    refactors,
    style: style as Style,
    plannerSpec,
  }
}

function parseRepo(argv: string[]): RepoOpts {
  const { values: v } = runNodeParseArgs(argv, {
    from: { type: "string" },
    comments: { type: "string", short: "o" },
    model: { type: "string", short: "m" },
    "review-model": { type: "string" },
    verbose: { type: "boolean", short: "v", multiple: true },
    help: { type: "boolean", short: "h" },
  })
  const common = commonOptsFrom(v)
  const comments =
    v.comments !== undefined ? Number(v.comments) : SETTINGS().comments
  const coderSpec = parseModelOption(
    (v.model as string | undefined) ?? SETTINGS().mc,
    "-m/--model",
    "mc",
  )
  const reviewerSpec = parseModelOption(
    (v["review-model"] as string | undefined) ?? SETTINGS().mr,
    "--review-model",
    "mc",
  )
  if (!common.help) {
    validateComments(comments)
  }
  return {
    ...common,
    subcommand: "repo",
    fromPath: (v.from as string | undefined) ?? "",
    comments,
    coderSpec,
    reviewerSpec,
  }
}

function parseInit(argv: string[]): InitOpts {
  const { values: v } = runNodeParseArgs(argv, {
    force: { type: "boolean", short: "f" },
    from: { type: "string" },
    verbose: { type: "boolean", short: "v", multiple: true },
    help: { type: "boolean", short: "h" },
  })
  const common = commonOptsFrom(v)
  return {
    ...common,
    subcommand: "init",
    force: v.force === true,
    fromPath: (v.from as string | undefined) ?? "",
  }
}

function parseSweep(argv: string[]): SweepOpts {
  const { values: v } = runNodeParseArgs(argv, {
    from: { type: "string" },
    sweep: { type: "string" },
    verbose: { type: "boolean", short: "v", multiple: true },
    help: { type: "boolean", short: "h" },
  })
  const common = commonOptsFrom(v)
  return {
    ...common,
    subcommand: "sweep",
    fromPath: (v.from as string | undefined) ?? "",
    sweepPath: (v.sweep as string | undefined) ?? "",
  }
}

function parseEvaluate(argv: string[]): EvaluateOpts {
  const { values: v } = runNodeParseArgs(argv, {
    from: { type: "string" },
    out: { type: "string" },
    model: { type: "string", short: "m" },
    verbose: { type: "boolean", short: "v", multiple: true },
    help: { type: "boolean", short: "h" },
  })
  const common = commonOptsFrom(v)
  const evaluatorSpec = parseModelOption(
    (v.model as string | undefined) ?? SETTINGS().me,
    "-m/--model",
    "mp",
  )
  return {
    ...common,
    subcommand: "evaluate",
    fromPath: (v.from as string | undefined) ?? "",
    outPath: (v.out as string | undefined) ?? "",
    evaluatorSpec,
  }
}

export function parseArgs(argv: string[]): Opts {
  const [sub, ...rest] = argv
  if (sub === "-hh") {
    printFullHelp()
    process.exit(0)
  }
  if (!sub || sub === "-h" || sub === "--help") {
    printTopHelp()
    process.exit(0)
  }
  if (
    sub !== "init" &&
    sub !== "project" &&
    sub !== "plan" &&
    sub !== "repo" &&
    sub !== "sweep" &&
    sub !== "evaluate"
  ) {
    fail(
      `unknown subcommand "${sub}"; expected init | project | plan | repo | sweep | evaluate`,
    )
  }
  const opts =
    sub === "init"
      ? parseInit(rest)
      : sub === "project"
        ? parseProject(rest)
        : sub === "plan"
          ? parsePlan(rest)
          : sub === "repo"
            ? parseRepo(rest)
            : sub === "sweep"
              ? parseSweep(rest)
              : parseEvaluate(rest)
  if (opts.help) {
    printSubcommandHelp(sub)
    process.exit(0)
  }
  return opts
}
