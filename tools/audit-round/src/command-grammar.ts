import {
  Command,
  CommanderError,
  InvalidArgumentError,
  Option,
} from "commander"
import { format, isValid, parse } from "date-fns"
import { planRepositoryPrefix } from "./commit-target.js"
import {
  type AuditorEntry,
  type EntryRole,
  parseEntries,
  splitEntries,
} from "./entries.js"
import { errorMessage } from "./feedback.js"
import type { FileAuditReportView } from "./file-audit-due.js"
import { findingLabelSchema } from "./finding-tokens.js"
import type { ImplementerResume } from "./implement.js"
import type { ModelsReportOptions } from "./models.js"
import type { OutputOptions } from "./output.js"
import type { DisprovedFinding } from "./round-data.js"
import type { MarkerKind } from "./round-paths.js"
import type { SelectionOption, SplitOption } from "./selection.js"
import { planStem, refusePath } from "./target.js"
import { VIEWER_URL } from "./viewer-protocol.js"

/** Both round commands use these options. The full plan run supplies the defaults. */
export type SeriesOptions = {
  readonly auditor?: AuditorEntry
  readonly fast?: boolean
  readonly watch: boolean
  readonly verbose?: boolean
  readonly plain?: boolean
}

export type LineRange = {
  readonly first: number
  readonly last: number
}

/** A run and a standalone init select the same topic and input filenames. */
function topicStem(value: string): string {
  refusePath(value)
  const stem = planStem(value).trim()
  if (stem.length === 0 || /\s/.test(stem))
    throw new InvalidArgumentError("Name a plan stem.")
  return stem
}

type RulingModel = Extract<DisprovedFinding, { auditor: unknown }>["auditor"]

function rulingModel(value: string): RulingModel {
  const match = /^(\S+) (low|medium|high|xhigh)$/.exec(value)
  if (match === null)
    throw new InvalidArgumentError(
      'Expected "<model> <effort>", with effort low, medium, high or xhigh.',
    )
  return {
    model: match[1],
    effort: match[2] as RulingModel["effort"],
  }
}

function positiveInteger(value: string, name: string): number {
  if (!/^[1-9]\d*$/.test(value))
    throw new InvalidArgumentError(`Expected a positive ${name} number.`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed))
    throw new InvalidArgumentError(`Expected a safe positive ${name} number.`)
  return parsed
}

type DisproveOptions = {
  by?: RulingModel
  vet?: boolean
  revision?: string
  vetters?: string[]
  implementation?: "A" | "B" | "C" | "D"
}

/** The vetter tags of one option, in the shared entry grammar. */
function vetterTags(value: string): string[] {
  const tags = splitEntries(value)
  if (tags.length === 0)
    throw new InvalidArgumentError("Expected at least one vetter tag.")
  return tags
}

/** What the command line selected, captured by the subcommand actions. */
export type Invocation =
  | {
      readonly kind: "episode"
      readonly target?: string
      readonly lines: LineRange
    }
  | (ModelsReportOptions & { readonly kind: "models" })
  | { readonly kind: "replay" }
  | {
      readonly kind: "disprove"
      readonly stem: string
      readonly target: string
      readonly reason: string
      readonly finding:
        | {
            readonly round: number
            readonly number: number
            readonly statement:
              | { side: "finding" | "vet" }
              | { revision: string }
              | { vetters: string[] }
          }
        | {
            readonly auditor: {
              readonly model: string
              readonly effort: "low" | "medium" | "high" | "xhigh"
            }
          }
        | Pick<Extract<DisprovedFinding, { coder: unknown }>, "coder" | "tier">
    }
  | { readonly kind: "plan" }
  | {
      readonly kind: "ruling"
      /** Absent when the command takes the one run that waits. */
      readonly target?: string
    }
  | {
      readonly kind: "answer"
      /** Absent when the command takes the one run that waits. */
      readonly target?: string
      readonly file: string
    }
  | {
      readonly kind: "init"
      readonly stem: string
      readonly verbose?: boolean
      readonly plain?: boolean
    }
  | {
      readonly kind: "settle"
      /** Absent when the lifecycle command takes the plan `plan` prints. */
      readonly stem?: string
    }
  | {
      readonly kind: "ready"
      /** Absent when the lifecycle command takes the plan `plan` prints. */
      readonly stem?: string
    }
  | {
      readonly kind: "implement"
      readonly stem: string
      readonly scope?: string
      readonly verbose?: boolean
      readonly plain?: boolean
      /** A failed implementer's step and session, which this entry resumes. */
      readonly resume?: ImplementerResume
    }
  | {
      readonly kind: "mark"
      readonly marker: MarkerKind
      /** Absent when the marker takes the plan `plan` prints. */
      readonly stem?: string
    }
  | (SeriesOptions & {
      readonly kind: "round"
      readonly stem?: string
      readonly scopes: readonly string[]
    })
  | (SeriesOptions & {
      readonly kind: "round-commits"
      readonly commits: readonly string[]
    })
  | {
      readonly kind: "close"
      /** Absent when the close takes the plan `plan` prints. */
      readonly stem?: string
      /** Present when the episode never shipped, carrying why. */
      readonly aborted?: string
      readonly verbose?: boolean
      readonly plain?: boolean
    }
  | {
      readonly kind: "run"
      readonly stem: string
      readonly fast?: boolean
      readonly verbose?: boolean
      readonly plain?: boolean
      /** A failed implementer's step and session, which this entry resumes. */
      readonly resume?: ImplementerResume
    }
  | {
      readonly kind: "split-print"
      readonly selector: SplitSelector
      readonly count: number
    }
  | ({ readonly kind: "file-audit-print" } & FileAuditReportView)
  | { readonly kind: "file-audit-print"; readonly mode: "areas" }
  | { readonly kind: "file-audit-print"; readonly mode: "pending" }
  | {
      readonly kind: "file-audit-print"
      readonly mode: "next"
      readonly count: number
      readonly area?: string
    }
  | ({
      readonly kind: "file-audit"
      readonly verbose?: boolean
      readonly plain?: boolean
    } & (
      | { readonly mode: "run"; readonly path: string }
      | {
          readonly mode: "run-next"
          readonly count: number
          readonly area?: string
        }
      | { readonly mode: "build"; readonly seed: string }
      | { readonly mode: "build-next"; readonly count: number }
      | { readonly mode: "keep"; readonly seed: string; readonly coder: string }
      | { readonly mode: "pass"; readonly seed: string }
      | {
          readonly mode: "fixed"
          readonly seed: string
          readonly commits: readonly string[]
        }
    ))
  | ({
      readonly kind: "split"
      readonly verbose?: boolean
      readonly plain?: boolean
    } & (
      | { readonly mode: "run"; readonly path: string }
      | {
          readonly mode: "apply" | "try"
          readonly source: SplitSourceOperand
          readonly number: number
        }
      | {
          readonly mode: "design"
          readonly source: SplitSourceOperand
          /** The `--models` designers, which replace the settings list. */
          readonly models?: readonly AuditorEntry<SplitOption>[]
        }
      | {
          readonly mode: "pick"
          readonly source: SplitSourceOperand
          readonly numbers: readonly number[]
          /** The `--model` picker, which replaces the settings picker. */
          readonly model?: AuditorEntry<SplitOption>
        }
      | {
          readonly mode: "run-next"
          readonly selector: SplitSelector
          readonly count: number
        }
    ))

/**
 * The words that stand in for a source path and take a file from a list:
 * `next` from the due files and `next-retry` from the files whose split
 * record says blocked or checks-failed.
 */
const splitSelectors = ["next", "next-retry"] as const

export type SplitSelector = (typeof splitSelectors)[number]

/** The selector a word names, or nothing when the word is a source path. */
function splitSelector(value: string): SplitSelector | undefined {
  return splitSelectors.find((word) => word === value)
}

/**
 * The `<source>` operand of a design, pick, try or apply: a path, or a
 * selector for the biggest file of its list. A `split run` with a selector
 * takes a count and loops, so it keeps its own mode.
 */
type SplitSourceOperand = SplitSelector | { readonly path: string }

function splitSourceOperand(value: string): SplitSourceOperand {
  return splitSelector(value) ?? { path: value }
}

/** A design number as typed, which may carry the filename's leading zeros. */
function designNumber(value: string): number {
  return positiveInteger(value.replace(/^0+(?=\d)/, ""), "design")
}

function disproveInvocation(
  value: string,
  target: string,
  details: readonly string[],
  { by: author, vet, revision, vetters, implementation }: DisproveOptions,
): Extract<Invocation, { kind: "disprove" }> {
  if (/[\\/]/.test(value))
    throw new InvalidArgumentError("Name the plan by its stem, without a path.")
  const stem = planStem(value)
  if (!target.startsWith(`${stem}-`) || /[\\/\s]/.test(target))
    throw new InvalidArgumentError(
      `Expected the stored round target to start with ${stem}-.`,
    )
  if (implementation !== undefined && author === undefined)
    throw new InvalidArgumentError(
      '--implementation requires --by "<model> <effort>" to name the coder.',
    )
  const reasonAt = author === undefined ? 2 : 0
  const reason = details.slice(reasonAt).join(" ").trim()
  if (reason.length === 0)
    throw new InvalidArgumentError("Expected the full reason for the ruling.")
  if (author !== undefined)
    return {
      kind: "disprove",
      stem,
      target,
      reason,
      finding:
        implementation === undefined
          ? { auditor: author }
          : { coder: author, tier: implementation },
    }
  if (details.length < 3)
    throw new InvalidArgumentError(
      'Expected <round> <finding> <reason>, or --by "<model> <effort>" <reason>.',
    )
  return {
    kind: "disprove",
    stem,
    target,
    reason,
    finding: {
      round: positiveInteger(details[0], "round"),
      number: positiveInteger(details[1], "finding"),
      statement:
        revision !== undefined
          ? { revision }
          : vetters !== undefined
            ? { vetters }
            : { side: vet ? "vet" : "finding" },
    },
  }
}

function lineRange(value: string): LineRange {
  const match = /^([1-9]\d*)-([1-9]\d*)$/.exec(value)
  const first = Number(match?.[1])
  const last = Number(match?.[2])
  if (
    match === null ||
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(last) ||
    first > last
  )
    throw new InvalidArgumentError(
      "Expected an increasing one-based line range, such as 1-200.",
    )
  return { first, last }
}

/** One value keeps a session with the step it served; a session ID holds no colon. */
function implementerResume(value: string): ImplementerResume {
  const match = /^([1-9]\d*):([^:\s]+)$/.exec(value)
  const step = Number(match?.[1])
  if (match === null || !Number.isSafeInteger(step))
    throw new InvalidArgumentError(
      "Expected <step>:<session-id>, as a failed implementer prints it.",
    )
  return { step, sessionId: match[2] }
}

const resumeOption = () =>
  new Option(
    "--resume <step:session-id>",
    "resume a failed implementer's session on its step",
  ).argParser(implementerResume)

const plainOption = [
  "--plain",
  "keep full terminal output instead of attaching to the viewer (pnpm audit-round:ui)",
] as const

const fastOption = [
  "--fast",
  "use only the first listed auditor and first eligible vetter",
] as const

/** The overview's closing block, the one place the help introduces the viewer. */
const viewerHelp = `
Viewer:
  pnpm audit-round:ui starts the standing local web viewer at
  ${VIEWER_URL}. Leave it running in its own terminal tab and open
  that address in a browser. While it runs, every command that takes --plain
  attaches on its own: it prints its viewer address, shows each parallel thread
  in its own pane there and keeps only milestone lines in the terminal. With
  --plain, or with no viewer running, a command prints its full output to the
  terminal.`

/** One option's entries in the shared entry grammar; an empty list is refused. */
function optionEntries<Option extends SelectionOption>(
  value: string,
  option: Option,
  role: EntryRole,
): [AuditorEntry<Option>, ...AuditorEntry<Option>[]] {
  let entries: AuditorEntry<Option>[]
  try {
    entries = parseEntries(value, option, role)
  } catch (error) {
    throw new InvalidArgumentError(errorMessage(error))
  }
  const [first, ...rest] = entries
  if (first === undefined)
    throw new InvalidArgumentError(
      `Expected at least one ${role.toLowerCase()}.`,
    )
  return [first, ...rest]
}

/** An option that takes one entry. */
function optionEntry<Option extends SelectionOption>(
  value: string,
  option: Option,
  role: EntryRole,
): AuditorEntry<Option> {
  const [entry, ...more] = optionEntries(value, option, role)
  if (more.length > 0)
    throw new InvalidArgumentError(`Expected one ${role.toLowerCase()}.`)
  return entry
}

const roundUsage = `[options]
       audit-round round [options] <stem>
       audit-round round [options] <stem> plan
       audit-round round [options] <stem> <step-scope>...`

const commitRoundUsage = `[options] <commits>
       audit-round round-commits [options] [<commits>] ${planRepositoryPrefix}<commits>`

type SplitFormName = "run" | "design" | "pick" | "try" | "apply" | "print"

/** How a form line writes the selector words, so the syntax shows them. */
const selectorWords = splitSelectors.join(" | ")
const sourceOperand = `(<source> | ${selectorWords})`

/**
 * The split forms in help order. Each form's text appears in the `split`
 * overview and in its own subcommand's help.
 */
const splitForms: readonly {
  readonly name: SplitFormName
  readonly operands: string
  readonly text: string
}[] = [
  {
    name: "run",
    operands: "<source>",
    text: `Design, pick and carry out the chosen moves for one source file.
Changes code and commits when moves pass checks.`,
  },
  {
    name: "run",
    operands: `(${selectorWords}) [n]`,
    text: `Take the n biggest due files one by one (default 1), or with
next-retry the n biggest files that wait for a retry, and run the whole
split on each. Changes code and commits as splits succeed. Takes no file
twice. Stops on checks-failed or a failed session. Ends with one entry
per file that reached a result, a line that counts the files taken by
result and a line with the run time and its average per file. After a
failed session, all three follow that split's failure lines.`,
  },
  {
    name: "design",
    operands: sourceOperand,
    text: `Run the designers and save each design under the source's next number.
Prints the design paths and the pick command. Changes no code.
--models names this call's designers in place of split.designers.`,
  },
  {
    name: "pick",
    operands: `${sourceOperand} <number>...`,
    text: `Compare the saved designs of <source> that have these numbers. Each
source numbers its own designs from 1. A number comes from the design's
filename, plan-evidence/splits/<source>/design-<number>.<tag>.md. Prints
the choice, the paths of the pick report and the chosen design, and its
apply command. The picker can repair the design it chooses or write a
no-split result of its own, saved as a new numbered design. Tries no
design with the move tool: split apply does that when it carries one
out, and split try does it alone. Changes no code and writes no record.
--model names this call's picker in place of split.picker.`,
  },
  {
    name: "try",
    operands: `${sourceOperand} <number>`,
    text: `Try the saved design of <source> that has this number with the move
tool, without starting an assistant. Ends with clean when the tool
accepts the moves, refused with the tool's reason, or changed when the
source no longer holds the content the design names. Refuses a no-split
design, which holds no moves. Changes no code, writes no record and
prints no split result.`,
  },
  {
    name: "apply",
    operands: `${sourceOperand} <number>`,
    text: `Carry out the saved design of <source> that has this number without
starting an assistant. A design with moves changes code and commits
when the moves pass the checks. A no-split design changes no code and
records its fine or blocked result for the file, a blocked one with its
cure.`,
  },
  {
    name: "print",
    operands: `(${selectorWords}) [n]`,
    text: `Print the n biggest due files with their line counts (default 1), or
with next-retry the n biggest files that wait for a retry, each with
its recorded result and a blocked file's cure, or report that the list
holds none. A print of the
due files ends with a count of the files that wait for a retry, when
there are any. Starts no session and writes nothing.`,
  },
]

/** A form's usage after its name. Only print takes no option. */
function splitFormOperands(form: (typeof splitForms)[number]): string {
  return form.name === "print" ? form.operands : `[options] ${form.operands}`
}

/** Usage lines for one command. Commander prints the prefix before the first. */
function usageLines(prefix: string, lines: readonly string[]): string {
  return lines
    .map((line, index) =>
      index === 0 ? line : line.length === 0 ? prefix : `${prefix} ${line}`,
    )
    .join("\n       ")
}

const splitUsage = usageLines(
  "audit-round split",
  splitForms.map((form) => `${form.name} ${splitFormOperands(form)}`),
)

function splitFormsHelp(forms: typeof splitForms): string {
  const entries = forms.map(
    (form) =>
      `  split ${form.name} ${form.operands}\n${form.text.replace(/^/gm, "    ")}`,
  )
  return `\nForms:\n${entries.join("\n\n")}`
}

const splitSelectionHelp = `
Selections (--models <selections>, --model <selection>):
  Names or tags in the grammar of round --auditor: claude, codex, gemini or
  a capability tag such as atx or gbx. --models takes a list separated by
  commas or spaces and runs one designer per entry at normal density, in
  the order written. --model takes one entry. A field the tag leaves out
  uses the assistant's default selection. That selection, split.designers
  and split.picker live in tools/audit-round/settings.json.`

/** What `<source>` names. The overview and each form that takes one print it. */
const splitSourceText = `  <source> is a path relative to the Repo Edu root, inside a package under
  apps/, packages/ or tools/. The word next in its place takes the biggest
  due file. The word next-retry takes the biggest file that waits for a
  retry. A design, pick or try writes no record, so that file keeps its
  place and a later call with the same word takes it again.`

const splitSourceHelp = `
Source:
${splitSourceText}`

/** The line a form's own help ends with, since only `split -h` explains these. */
const splitOverviewPointer = `
Run audit-round split -h for saved files, results and due files.`

const splitHelp = `${splitFormsHelp(splitForms)}
${splitSelectionHelp}

Sources and saved files:
${splitSourceText}

  A source keeps its split files in plan-evidence/splits/<source>/: designs
  as design-<number>.<tag>.md, such as design-01.gbx.md, pick reports as
  pick-<number>.<tag>.md and each call's log as call-<number>-<form>.log,
  such as call-03-pick.log. A saved design holds for the source content it
  was designed from. Once the source changes, picking or applying that
  design ends as skipped.

Results:
  A run, design, pick or apply call that finishes ends with the line
  Split result: <word> and its message below it. The words are:

  designs-saved  The designs are saved. The message gives the pick command.
  designed       The pick chose a design. The message names its path.
  made           The split passed pnpm check and pnpm test <package> and
                 was committed.
  fine           No split: the file should stay whole.
  blocked        No split: moves of whole statements cannot divide the file
                 as it stands, or the move tool refused the moves. The
                 word carries its cure, as blocked (lift), and the message
                 says what stands in the way.
  skipped        No split: the source changed since it was designed, or a
                 file the split would write has uncommitted changes.
  checks-failed  No split: pnpm check or pnpm test <package> failed and the
                 files are back as they were. The message names the log
                 that holds the failed command's output.

Cures:
  A blocked result names the one change that would let the file be split:

  lift  A hand edit that keeps behaviour makes the seams whole top-level
        statements. No state changes its owner. A chat can make the edit.
  plan  Freeing the seams changes who owns state or what other files rely
        on, or the split needs a new area. That redesign needs a plan.
  tool  The move tool refused the moves or cannot carry them out. The tool
        needs a fix, or the next run needs another design.

Due files and records:
  A source file in apps/, packages/ or tools/ is due when its line count is
  greater than split.lineFloor and either it has no record or it has grown
  by at least split.growthBound lines since its recorded count. Both
  settings live in tools/audit-round/settings.json.

  A source file waits for a retry while its record says blocked or
  checks-failed, whatever its size. It is not due again until it grows, so
  next passes it by. next-retry takes the biggest such file by its current
  line count, once what stood in the way is gone. split print next-retry
  shows each blocked file's cure. A call that finds no file due says how
  many files wait for a retry. When a shipped redesign settles the split,
  its plan's close records fine at the file's current line count.

  split run and split apply calls ending as made, fine, blocked or
  checks-failed write the result, a blocked result's cure, the line count
  and the message to plan-evidence/splits/records.json. split design,
  split pick and split try write no record, and neither does a call
  ending as skipped or a failed session.

Notes:
  Run one split run next or next-retry call at a time: two calls at once
  take the same files and repeat each other's work.

  split run <source> and split run with next or next-retry
  always make fresh designs, even when saved designs for the file exist.
  Use split apply with a saved design's number to carry out one of them.`

type FileAuditFormName = "run" | "build" | "keep" | "pass" | "fixed" | "print"

/**
 * The file-audit forms in help order. Each form's text appears in the
 * `file-audit` overview and in its own subcommand's help.
 */
const fileAuditForms: readonly {
  readonly name: FileAuditFormName
  readonly operands: string
  readonly text: string
}[] = [
  {
    name: "run",
    operands: "<source>",
    text: `Run one file audit on one source file, also when it has a record.
The new record replaces the old one. A stopped file audit continues
only when every auditor finished its audit and kept its audit report
on disk, and opens a new round on that file otherwise. On a stopped
parallel round that already landed a fix commit, the runner instead
refuses the rerun if a required report is missing or the vet panel
changed. Applies findings that need no plan in Repo Edu (printing a
direct-fix notice) and stores findings that need a plan as seeds
(printing a seed notice).`,
  },
  {
    name: "run",
    operands: "next [n] [--area <area>]",
    text: `Run one file audit on up to n due source files one after another
(default 1). By default, walk primary areas in turn, taking
coordinators first and biggest first inside each area. --area limits
the list to matching areas. Run next and print next skip files in
fileAudit.excludedAreas. Stopped files still in scope come first.
Stops when a round fails, a ruling goes unanswered or no files are
due. Ends with a count of its results, each direct-fix commit and
its audit command, each file's seeds and the run time.`,
  },
  {
    name: "build",
    operands: "<seed>",
    text: `Start or continue a try of one stored seed. Each coder in
fileAudit.seedTry.coders builds from Repo Edu's HEAD on a branch
<seed>/try-<n>/build-<i> in the sibling checkout repo-edu-tries.
Run builds and their commit series side by side, then run one report
session and print the report and pending decisions. Each chain runs
its own glance and watch after a settled fix on implementationAudit.watch.
A file audit runs one round with no glance or watch. A red watch
pauses only that chain while siblings finish. Land nothing in the main
checkout. An unfinished try stays local until you resume it or keep
a chain. After the report, push main in repo-edu-tries in GitKraken
to include every archived build in future clones. If archiving failed,
repeat the named build to finish it. A new try takes the next number.`,
  },
  {
    name: "build",
    operands: "next [n]",
    text: `Try up to n open seeds one at a time (default 1). Continue unfinished
tries first, then take untried seeds in print seeds order. Skip fixed
seeds and completed tries. Stop on failure, interruption, a red watch
or an unanswered ruling. End with the pending decisions.`,
  },
  {
    name: "keep",
    operands: "<seed> <coder>",
    text: `Fetch the last recorded fix by full ID from repo-edu-tries.
If there are no fixes, fetch the chosen build. Apply the build
and its fixes in order to Repo Edu's HEAD, skipping clean audits.
Keep their messages and record the kept commits. Archive all builds
on main in repo-edu-tries before removing the working folders and
local branches. Push just main. <coder> names a chain by assistant, tag, model,
release or 1-based build number. The try must have stopped. The chain
may have stopped before finishing its rounds, as after a red watch.
If Git refuses a commit, undo any earlier picks. Warn if Git cannot
restore the checkout. End with the pending decisions.`,
  },
  {
    name: "pass",
    operands: "<seed>",
    text: `Pass on the seed's current completed try. Leave the seed
open and keep the report and copies for a later named keep or rebuild.`,
  },
  {
    name: "fixed",
    operands: "<seed> <commit>...",
    text: `Mark one stored seed as fixed by the named Repo Edu commits, for a seed
fixed outside a try: by a hand commit, a plan or a commit audit. Each
<commit> must name a commit in Repo Edu. Running it again on the same
seed replaces the list. Starts no session and runs no checks.`,
  },
  {
    name: "print",
    operands: "next [n] [--area <area>]",
    text: `List the n due source files that file-audit run next would take
(default 1), with each file's primary area, role and line count, or
report that none are due. Starts no session and writes nothing.`,
  },
  {
    name: "print",
    operands: "areas",
    text: `List all primary and cover area IDs in alphabetical order, one per
line, including excluded areas and areas with no files due.`,
  },
  {
    name: "print",
    operands: "pending",
    text: `List completed tries awaiting a decision, oldest first, with each
report path and the keep and pass commands. Write nothing.`,
  },
  {
    name: "print",
    operands: "seeds [n] [--all]",
    text: `List open seeds by tier, rarity and name without tables or try reports.
--all includes fixed seeds. Give n to show the first n matches.
Each seed keeps the full report's details. Starts no session and
writes nothing.`,
  },
  {
    name: "print",
    operands: "",
    text: `List every stored seed once with its tier, rarity, state, name, finding
title, scope, files and round files, followed by counts per primary
area, a closing total of files read, sound files, findings fixed and
open/fixed seeds, one table per auditor with a two-auditor
missed-faults estimate, try reports and a table comparing coders.
Only the current try of each seed counts. Starts no session and
writes nothing.`,
  },
]

function fileAuditFormOperands(form: (typeof fileAuditForms)[number]): string {
  return form.name === "run" || form.name === "build"
    ? `[options] ${form.operands}`
    : form.operands
}

function fileAuditUsageEntry(form: (typeof fileAuditForms)[number]): string {
  const operands = fileAuditFormOperands(form)
  return operands.length === 0 ? form.name : `${form.name} ${operands}`
}

const fileAuditUsage = usageLines(
  "audit-round file-audit",
  fileAuditForms.map(fileAuditUsageEntry),
)

function fileAuditFormsHelp(forms: typeof fileAuditForms): string {
  const entries = forms.map((form) => {
    const heading =
      form.operands.length === 0
        ? `  file-audit ${form.name}`
        : `  file-audit ${form.name} ${form.operands}`
    return `${heading}\n${form.text.replace(/^/gm, "    ")}`
  })
  return `\nForms:\n${entries.join("\n\n")}`
}

const fileAuditSourceText = `  <source> is a path relative to the Repo Edu root, inside a package under
  apps/, packages/ or tools/. The source file must be committed at HEAD.`

const fileAuditSourceHelp = `
Source:
${fileAuditSourceText}`

const fileAuditOverviewPointer = `
Run audit-round file-audit -h for the steps after a file audit, due rules,
records and saved files.`

const fileAuditHelp = `${fileAuditFormsHelp(fileAuditForms)}

After a file audit:
  A file audit ends after its one round and the runner starts nothing
  more. A sound result needs no step. A result with findings leaves up to
  three steps, and each is yours to start.

  1. Audit the fix. When findings were fixed, the direct-fix notice names
     the commit, which no audit has read, and prints its command:
     audit-round round-commits <commit>
  2. Decide on each seed. A finding that needs a plan changes no code and
     is stored as a seed. The seed notice names each one. Try it with
     file-audit build <seed> or try several with file-audit build next [n].
     Use file-audit print pending to see which tries still need a
     keep or pass decision. You can also open a plan from a seed
     or leave it stored. file-audit print seeds shows open seeds. Once
     commits outside a try fix a seed, name them with file-audit fixed
     <seed> <commit>... so that print stops listing it as open.
  3. Read the next file with file-audit run next.

Sources and due list:
${fileAuditSourceText}

  The due list reads the architecture check's source inventory and area
  model, leaving out test files and files that only pass on other files'
  exports. Inside an area, coordinators (files importing more files of
  that area than import them, passing re-export-only files through) come
  before other files, each group biggest first.

  Use an exact ID or a prefix with a trailing * for --area and for each
  entry in fileAudit.excludedAreas. Quote wildcards in the shell, as in
  --area 'pkg-renderer-*'. Exclusions win even with --area. You can still
  name a file directly with file-audit run <source>.

  When --area matches one ID, rank that area's files together (depth).
  Otherwise take turns across primary areas (width). Each file has a
  fixed place in its primary area among eligible files, read or not.
  Unrecorded files sort by place first and size second. A file in
  several matching covers appears once. Stopped files in scope come first.

Records and saved files:
  Each source keeps its round files and <file-label>-rounds.json in
  plan-evidence/file-audits/<source>/, never in active/. When a file audit
  finishes, the runner writes its result (sound or findings), head, line
  count, fixed-finding count, commits, seeds and each auditor's counts to
  plan-evidence/file-audits/records.json. file-audit fixed adds the
  fixing commits to a stored seed there.

  Each fix commit in Repo Edu opens with <file-label>/file-audit and prints
  a direct-fix notice with the round-commits command that audits it. Sound
  and seed-only rounds land no commit. File-audit auditors, vetters and
  merger come from fileAudit (with no ruler or watch), and seed-try coders,
  auditors and vetters come from fileAudit.seedTry (borrowing
  implementationAudit ruler, merger and watch) in
  tools/audit-round/settings.json.

  Each seed try keeps its record (try.json), report (report.md), build
  logs and each chain's commit-series files (including any -9-watch.<tag>.md
  documents) in plan-evidence/file-audits/tries/<seed>/try-<n>/.
  Numbering starts at 1 for each seed. The current try is the highest
  numbered folder with a try.json file. Only build and keep need the
  sibling checkout repo-edu-tries. Each build has a worktree beside
  repo-edu on <seed>/try-<n>/build-<i>. While a try can continue,
  its builds stay local. The report or an early keep links them under
  <seed>/try-<n>: on main. Keep or a new try then removes the old
  worktrees and branches. Push only main in GitKraken. The runner never pushes.

Notes:
  Run one batch of files or seeds at a time. Two calls can take the
  same files or seeds and repeat each other's work.`

const areaOption = [
  "--area <area>",
  "select an area ID or a quoted prefix such as 'pkg-renderer-*' (only with next)",
  (value: string) => {
    const trimmed = value.trim()
    if (trimmed.length === 0)
      throw new InvalidArgumentError(
        "Expected an area ID or a prefix ending in *.",
      )
    return trimmed
  },
] as const

function seedNameOperand(value: string): string {
  if (!findingLabelSchema.safeParse(value).success)
    throw new InvalidArgumentError(
      "Name the seed by its kebab-case label from file-audit print.",
    )
  return value
}

/** Collect the commits of `file-audit fixed`, one call per typed commit. */
function fixingCommitOperand(
  value: string,
  previous: readonly string[] | undefined,
): readonly string[] {
  const trimmed = value.trim()
  if (trimmed.length === 0)
    throw new InvalidArgumentError("Name each commit that fixed the seed.")
  return [...(previous ?? []), trimmed]
}

function coderOperand(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0)
    throw new InvalidArgumentError(
      "Name the chain's coder by assistant, tag, model, release or build number.",
    )
  return trimmed
}

function withAuditorOptions(command: Command): Command {
  return command
    .addOption(
      new Option(
        "--auditor <selection>",
        "one auditor for one round (see below)",
      ).argParser((value) => optionEntry(value, "--auditor", "Auditor")),
    )
    .option(...fastOption)
    .option("-v, --verbose", "show tool calls as well as assistant text")
    .option(...plainOption)
}

const auditorSelectionHelp = `Auditor selection (--auditor <selection>):
  <selection> names one auditor and runs one round. It is one of:

    claude | codex | gemini
      Use that assistant's default selection in settings.json.

    <assistant>[<tier>][<effort>]
      A capability tag, written without spaces. Brackets mark optional fields.
      <assistant>  a = Claude, o = Codex, g = Gemini
      <tier>       b = base model, t = top model
      <effort>     l = low, m = medium, h = high, x = xhigh
      Omitted fields use the assistant's default selection in settings.json.

  The selection applies to both audit and rebuttal. Other phases keep their settings.
  If the target's newest round stopped early with kept audit reports, --auditor
  finishes that saved round as its one round instead of running the chosen auditor.
  Without --auditor, the runner starts an automatic series over the target work
  class's auditor list in settings.json. It opens with every listed auditor
  without a current read, side by side, or every listed auditor when all are
  already current.
  With --fast, an automatic series reads only the first listed auditor, and
  both modes use the first eligible vetter per round.
  Settings file: tools/audit-round/settings.json in the Repo Edu checkout.`

/** Resolve a yearless local date backwards, including 29 February across non-leap years. */
function modelsFromDate(value: string, now: number): Date {
  const inYear = (year: number) => parse(value, "dd-MM", new Date(year, 0, 1))
  const leapYearDate = inYear(2000)
  if (!isValid(leapYearDate) || format(leapYearDate, "dd-MM") !== value)
    throw new InvalidArgumentError("Expected a calendar date in DD-MM format.")
  for (let year = new Date(now).getFullYear(); ; year--) {
    const date = inYear(year)
    if (date.getTime() <= now) return date
  }
}

export function parseInvocation(
  argv: readonly string[],
  started: number,
  options: Pick<OutputOptions, "terminal"> & {
    readonly emergency: (text: string) => void
  },
): Invocation | number {
  let invocation: Invocation | undefined
  const command = new Command("audit-round")
    .enablePositionalOptions()
    .helpCommand(false)
    .description(
      "Run a plan through its close, run one of its stages or audit Git commits.\nArguments have the same meaning from either checkout.",
    )
    .configureHelp({
      helpWidth: 88,
      subcommandTerm: (subcommand) => subcommand.name(),
    })
    .usage(
      `run [options] <stem>
       audit-round round ${roundUsage}
       audit-round round-commits ${commitRoundUsage}
       audit-round models [options]
       audit-round replay
       audit-round disprove [options] <stem> <target> <round> <finding> <reason>
       audit-round init [options] <stem>
       audit-round settle [stem]
       audit-round ready [stem]
       audit-round implement [options] <stem> [scope]
       audit-round close [options] [stem]
       audit-round split ${splitUsage}
       audit-round file-audit ${fileAuditUsage}
       audit-round plan`,
    )
    .addHelpText("after", viewerHelp)
    .configureOutput({
      writeOut: (text) => options.terminal.write(text.trimEnd()),
      writeErr: (text) => options.emergency(text.trimEnd()),
    })
    .exitOverride()
  command
    .command("run")
    .description(
      "Start from requirements or an active plan and run through close.",
    )
    .argument("<stem>", "the topic to design or the active plan to continue")
    .option(...fastOption)
    .option("-v, --verbose", "show tool calls as well as assistant text")
    .option(...plainOption)
    .addOption(resumeOption())
    .addHelpText(
      "after",
      `
An active plan takes precedence over its requirements. A chat that wrote the
plan commits it as <stem>/init before the first audit. For a new topic, supply
one or more plan-evidence/active/<stem>.requirements.<chat>.md files. The run
starts all configured designers, even with --fast. The picker commits the plan
and its filename determines whether widening or detailing starts. To stop
after the commit, use audit-round init <stem>. Archived plans stay closed.

The run takes the plan from its current stage through close, including any
remaining widening rounds, settle, the detailing series, ready, the
implementation, the audit range series and the close. Invoking it is your settle,
ready and close call. Any other ending stops the run with the stage's own lines,
and the same command continues from where the plan stands. Once the full step
range's newest series has ended on stop and no plan commit has changed a
file since, the run goes straight to the close. Each series opens with every
listed auditor without a current read, side by side, or every listed auditor
when all are already current. With --fast, each series uses its first listed
auditor and first eligible vetter. It runs the glance and the watch.
A failed implementer prints this command with --resume, which resumes
that implementer's session on its step before the run continues.`,
    )
    .action(
      (
        stem: string,
        flags: Omit<Extract<Invocation, { kind: "run" }>, "kind" | "stem">,
      ) => {
        invocation = { kind: "run", stem: topicStem(stem), ...flags }
      },
    )
  withAuditorOptions(command.command("round"))
    .description("Audit a plan document or the implementation of its steps.")
    .usage(roundUsage)
    .argument("[stem]")
    .argument("[scope...]")
    .option(
      "--no-watch",
      "skip the trajectory glance and watch after every round",
    )
    .addHelpText(
      "after",
      `
Notation:
  <name>      Supply a value.
  [item]      The item is optional.
  <item>...   Supply one or more items.
  Type round and plan exactly as shown.

Arguments:
  <stem>
    The name of an active plan in the sibling plan repo. Supply the name
    without a directory path. You may omit the -widen and .md suffixes.

  <step-scope>
    One positive step number or an inclusive range in ascending order,
    such as 2 or 3-5. Separate multiple scopes with spaces or commas.
    The runner audits each scope separately, in the order given. At least
    one step of the plan must have landed. With --auditor, supply one scope.

Choosing the audit:
  With no positional arguments
    Select the active plan whose latest plan commit is the newest across
    both repos. The command audit-round plan prints the selected path.
    Continue as if that plan's <stem> had been supplied alone.

  <stem> alone
    Before any step has landed, audit the plan document. The plan file must
    already be committed in the plan repo: a chat commits a plan it wrote as
    <stem>/init, and audit-round init <stem> writes and commits a plan from
    requirements files.

    Once every listed step has landed in every repo that hosts it, and each
    such repo has an implemented marker newer than its last step for this
    plan, audit the ranges listed under "Audit ranges:" in order. Then
    audit all steps together. If the plan lists only the full range,
    audit it once.

    Otherwise, stop and report the pending steps and missing or stale
    markers by repo.

  <stem> plan
    Audit the plan document regardless of which steps have landed.

  <stem> <step-scope>...
    Audit the implementation of the specified steps.

${auditorSelectionHelp}

Round sequence:

  Automatic series (without --auditor):
    - Each series opens with every listed auditor without a current read, side
      by side, or every listed auditor when all already have a current read.
    - After each non-red round, the runner applies fixed rules unless a request
      from the viewer to stop after the round prevents a post-round planning
      round for an open plan correction. In that case the correction waits for
      the rerun and the implementation round receives no series answer. A listed
      auditor's read is current when it started after the latest init, settle,
      reopen, plan step or outside plan edit, and after that auditor's own
      latest real-bug fix on the scope (a kept merged real bug counts for every
      auditor joined in it). When every listed auditor has a current read,
      widening follows the fix's recommendation after a fix and settles on a
      clean round only when every report recommends settling; detailing answers
      ready before its marker and every other case stops. Otherwise rule 3 sends
      every listed auditor without a current read side by side in the next round.
    - settings.json sets the maximum round count, including the first round.
    - A plan phase change ends the series.

  Scope list (2,3-5,6-7):
    - Each scope runs its own series on its own target and files, in list order.
      The due auditors are chosen again for each scope.
    - A stop answer or the maximum ends only that scope.
    - A failure, an unanswered ruling, a red watch or a plan phase change
      ends the whole list and names the scopes that did not run.
    - A scope list is refused beside --auditor, which runs one round on one scope.

  Explicit auditor (--auditor):
    - Runs one round on the named plan scope (on the chosen auditor, or
      finishing a stopped round as above) and applies no automatic decision.

  Phases within a round:
    1. Audit     Each due auditor runs its lane (audit, vet, rebuttal, ruler)
                 side by side.
    2. Vet       Every vetter listed for the work class reviews that report
                 side by side. On implementation targets, an assistant listed
                 in implementationSelfVetExclusions is removed when it audited.
                 With --fast, only the first eligible vetter runs.
    3. Rebuttal  A new session on the auditor's model answers each vetter's
                 revisions, drops or ruling items. Skipped if every vetter
                 accepts every finding.
    4. Ruler     A new session on the work class's ruler names the winner of
                 each C or D contest or split. Skipped if none exists.
    5. Merge     When two or more reports hold findings, a fresh read-only
                 session joins shared-cause items without dropping any.
    6. Fix       The assistant set in settings.json fixes the accepted findings.
    7. Watch     The trajectory watch runs when its glance says it is due.

  Skipping rounds and stopping:
    - If every audit finds nothing, the round skips vet, rebuttal, ruler, merge,
      fix and watch. The automatic series still applies the runner rules.
    - The runner's answer and reason print after the round, stay in its retained
      data and repeat in the line that stops the series or opens the next round.
      A settle or ready answer ends the series with that command to run.
    - A failure stops the series. A decision asks for your reply in the runner.
      A submitted reply resumes the fix and series. Leaving without a reply
      stops both.

  Trajectory watch:
    - After a completed plan round with findings, the glance decides if a watch is due.
    - A red watch stops the series, so you act on it before more rounds run.
    - --no-watch skips both the glance and the watch.

Examples (from either checkout):

  1. Run one round on step 3 with Claude's top model at xhigh effort (atx).

     $ pnpm audit-round round example 3 --auditor atx

  2. Run one round on the audit the newest plan calls for with Codex.

     $ pnpm audit-round round --auditor codex

  3. Run an automatic series on step 2, then on steps 3-5, then on steps 6-7.

     $ pnpm audit-round round example 2,3-5,6-7

Use pnpm audit-round run <stem> to take a plan from its current stage through its close.`,
    )
    .action(
      (stem: string | undefined, scopes: string[], flags: SeriesOptions) => {
        invocation = { kind: "round", stem, scopes, ...flags }
      },
    )
  withAuditorOptions(command.command("round-commits"))
    .description(
      "Audit a set of Git commits from Repo Edu, the plan repo or both.",
    )
    .usage(commitRoundUsage)
    .argument("<commits...>")
    .option(
      "--no-watch",
      "ordinary commit audits always skip the trajectory glance and watch",
    )
    .addHelpText(
      "after",
      `
Notation:
  <name>      Supply a value.
  [item]      The item is optional.
  Type round-commits and the prefix ${planRepositoryPrefix} exactly as shown.

Arguments:
  <commits>
    Supply a single commit reference, a list of references separated by
    spaces or commas, or one inclusive range written <from>..<to>.
    Both endpoints are commit references in the same repo. The first must
    be an ancestor of the last or the same commit.

    A commit reference is a 4- to 40-digit hexadecimal commit ID, HEAD or
    HEAD-<n>, where <n> is a non-negative first-parent distance from HEAD.

    References before ${planRepositoryPrefix} belong to Repo Edu. Put ${planRepositoryPrefix} directly before
    the first reference in the plan repo. All following references belong
    to that repo. The runner audits the selected commits together.

${auditorSelectionHelp}

Round sequence:
  Each round audits the selected commits together. Later rounds in the same series
  also audit fixes landed by earlier rounds. With --auditor, one round runs on the
  chosen auditor (or finishes a stopped round as above) and completes the series.
  Without it, the automatic series ends when every listed auditor has a current
  read or the configured round limit is reached.

Examples (from either checkout):

  1. Audit both repo shares of one change as one round.

     $ pnpm audit-round round-commits HEAD ${planRepositoryPrefix}HEAD

  2. Audit one Repo Edu commit and one plan repo commit by ID as one round.

     $ pnpm audit-round round-commits 3f2a1c9 ${planRepositoryPrefix}5c71e0a

  3. Audit an inclusive commit range in the plan repo.

     $ pnpm audit-round round-commits ${planRepositoryPrefix}HEAD-2..HEAD`,
    )
    .action((commits: string[], flags: SeriesOptions) => {
      invocation = { kind: "round-commits", commits, ...flags }
    })
  command
    .command("episode", { hidden: true })
    .description(
      "Print a line range of joined Git and round data evidence for a hand-run watch without writing files.",
    )
    .argument(
      "[stem-or-commit]",
      "topic or anchor commit; defaults to the newest topic across both repos; HEAD means Repo Edu",
    )
    .requiredOption(
      "--lines <start-end>",
      "one-based inclusive evidence lines, such as 1-200",
      lineRange,
    )
    .action((target: string | undefined, flags: { lines: LineRange }) => {
      invocation = { kind: "episode", target, lines: flags.lines }
    })
  command
    .command("ruling", { hidden: true })
    .description(
      "Print what the run that waits for a ruling asks, for the ruling chat.",
    )
    .argument(
      "[target]",
      "the plan stem, commit label or file-audit label of the waiting run; defaults to the one run that waits",
    )
    .action((target: string | undefined) => {
      invocation = { kind: "ruling", target }
    })
  command
    .command("answer", { hidden: true })
    .description(
      "Send one answer document to the run that waits for a ruling and print the waiting run's response.",
    )
    .argument(
      "<target-and-file...>",
      "an optional plan stem, commit label or file-audit label, then the answer file",
    )
    .action((parts: string[]) => {
      if (parts.length > 2)
        throw new InvalidArgumentError(
          "Expected an optional target and one answer file.",
        )
      const file = parts.at(-1) as string
      invocation =
        parts.length === 2
          ? { kind: "answer", target: parts[0], file }
          : { kind: "answer", file }
    })
  command
    .command("implement")
    .description(
      "Implement a ready plan's remaining shares, one fresh assigned-coder implementer per step.",
    )
    .argument("<stem>", "the active ready plan to implement")
    .argument("[scope]", "one step or an inclusive increasing step range")
    .option("-v, --verbose", "show tool calls as well as assistant text")
    .option(...plainOption)
    .addOption(resumeOption())
    .action(
      (
        stem: string,
        scope: string | undefined,
        flags: {
          verbose?: boolean
          plain?: boolean
          resume?: ImplementerResume
        },
      ) => {
        invocation = { kind: "implement", stem, scope, ...flags }
      },
    )
  command
    .command("models")
    .description(
      "Read auditor, vetter and coder results and later rulings from retained records without starting assistants.",
    )
    .option(
      "--from <DD-MM>",
      "include runs starting at local midnight on the most recent matching date or later",
      (value) => modelsFromDate(value, started),
    )
    .option(
      "--all-models",
      "include excluded models and all reasoning efforts instead of keeping only xhigh",
    )
    .option("--winners", "include the ruling and ruler winner tables")
    .option(
      "--all",
      "include the winner tables, C vetters by auditor and judge, per-plan round data and excluded plans",
    )
    .action((flags: ModelsReportOptions) => {
      invocation = { kind: "models", ...flags }
    })
  command
    .command("replay")
    .description(
      "Replay retained automatic-series answers through the fixed runner rules.",
    )
    .action(() => {
      invocation = { kind: "replay" }
    })
  command
    .command("disprove")
    .description("Record a later ruling on an audit finding or implementation.")
    .argument("<stem>", "the active or archived plan")
    .argument("<target>", "the round-data target exactly as stored")
    .argument(
      "<details...>",
      "<round> <finding> <reason>, or the reason when --by names the model",
    )
    .option(
      "--by <model-effort>",
      "record a finding absent from retained round data",
      rulingModel,
    )
    .addOption(
      new Option(
        "--implementation <tier>",
        "record an implementation finding against the coder named by --by",
      )
        .choices(["A", "B", "C", "D"])
        .conflicts(["vet", "revision", "vetters"]),
    )
    .addOption(
      new Option("--vet", "record that the finding stood as written").conflicts(
        "by",
      ),
    )
    .addOption(
      new Option(
        "--revision <tag>",
        "credit this vetter's revision of the finding",
      ).conflicts(["by", "vet"]),
    )
    .addOption(
      new Option(
        "--vetters <tags>",
        "credit these vetters' verdicts on the finding",
      )
        .argParser(vetterTags)
        .conflicts(["by", "vet", "revision"]),
    )
    .action(
      (
        stem: string,
        target: string,
        details: string[],
        flags: DisproveOptions,
      ) => {
        invocation = disproveInvocation(stem, target, details, flags)
      },
    )
  const split = command
    .command("split")
    .description("Design, pick, try, apply or list file splits.")
    .usage(splitUsage)
    // The forms section names every subcommand with its text.
    .configureHelp({ ...command.configureHelp(), visibleCommands: () => [] })
    .addHelpText("after", splitHelp)
  const splitForm = (name: SplitFormName) => {
    const forms = splitForms.filter((form) => form.name === name)
    const takesSource = forms.some((form) => form.operands.includes("<source>"))
    const takesSelection = name === "design" || name === "pick"
    return split
      .command(name)
      .usage(
        usageLines(`audit-round split ${name}`, forms.map(splitFormOperands)),
      )
      .addHelpText(
        "after",
        [
          splitFormsHelp(forms),
          ...(takesSource ? [splitSourceHelp] : []),
          ...(takesSelection ? [splitSelectionHelp] : []),
          splitOverviewPointer,
        ].join("\n"),
      )
  }
  const verbose = [
    "-v, --verbose",
    "show tool calls as well as assistant text",
  ] as const
  splitForm("run")
    .argument("<source>")
    .argument("[n]")
    .option(...verbose)
    .option(...plainOption)
    .action(
      (
        source: string,
        n: string | undefined,
        flags: { verbose?: boolean; plain?: boolean },
      ) => {
        const selector = splitSelector(source)
        if (selector !== undefined) {
          const count = n === undefined ? 1 : positiveInteger(n, "file count")
          invocation = {
            kind: "split",
            mode: "run-next",
            selector,
            count,
            ...flags,
          }
        } else {
          if (n !== undefined)
            throw new InvalidArgumentError(
              "split run takes one source path, or next or next-retry with an optional count.",
            )
          invocation = { kind: "split", mode: "run", path: source, ...flags }
        }
      },
    )
  splitForm("design")
    .argument("<source>")
    .addOption(
      new Option(
        "--models <selections>",
        "designers for this call, in design order (see below)",
      ).argParser((value) => optionEntries(value, "--models", "Designer")),
    )
    .option(...verbose)
    .option(...plainOption)
    .action(
      (
        source: string,
        flags: {
          verbose?: boolean
          plain?: boolean
          models?: AuditorEntry<SplitOption>[]
        },
      ) => {
        invocation = {
          kind: "split",
          mode: "design",
          source: splitSourceOperand(source),
          ...flags,
        }
      },
    )
  splitForm("pick")
    .argument("<source>")
    .argument("<number...>")
    .addOption(
      new Option(
        "--model <selection>",
        "picker for this call (see below)",
      ).argParser((value) => optionEntry(value, "--model", "Picker")),
    )
    .option(...verbose)
    .option(...plainOption)
    .action(
      (
        source: string,
        designs: string[],
        flags: {
          verbose?: boolean
          plain?: boolean
          model?: AuditorEntry<SplitOption>
        },
      ) => {
        invocation = {
          kind: "split",
          mode: "pick",
          source: splitSourceOperand(source),
          numbers: designs.map(designNumber),
          ...flags,
        }
      },
    )
  for (const mode of ["try", "apply"] as const)
    splitForm(mode)
      .argument("<source>")
      .argument("<number>")
      .option(...verbose)
      .option(...plainOption)
      .action(
        (
          source: string,
          design: string,
          flags: { verbose?: boolean; plain?: boolean },
        ) => {
          invocation = {
            kind: "split",
            mode,
            source: splitSourceOperand(source),
            number: designNumber(design),
            ...flags,
          }
        },
      )
  splitForm("print")
    .argument("<selector>")
    .argument("[n]")
    .action((word: string, n: string | undefined) => {
      const selector = splitSelector(word)
      if (selector === undefined)
        throw new InvalidArgumentError(
          "split print takes next or next-retry, with an optional count.",
        )
      const count = n === undefined ? 1 : positiveInteger(n, "file count")
      invocation = { kind: "split-print", selector, count }
    })
  const fileAudit = command
    .command("file-audit")
    .description(
      "Audit source files, manage seeds, list areas or due files and print reports.",
    )
    .usage(fileAuditUsage)
    .configureHelp({ ...command.configureHelp(), visibleCommands: () => [] })
    .addHelpText("after", fileAuditHelp)
  const fileAuditForm = (name: FileAuditFormName) => {
    const forms = fileAuditForms.filter((form) => form.name === name)
    const takesSource = forms.some((form) => form.operands.includes("<source>"))
    return fileAudit
      .command(name)
      .usage(
        usageLines(
          `audit-round file-audit ${name}`,
          forms.map(fileAuditFormOperands),
        ),
      )
      .addHelpText(
        "after",
        [
          fileAuditFormsHelp(forms),
          ...(takesSource ? [fileAuditSourceHelp] : []),
          fileAuditOverviewPointer,
        ].join("\n"),
      )
  }
  fileAuditForm("run")
    .argument("<source>")
    .argument("[n]")
    .option(...areaOption)
    .option(...verbose)
    .option(...plainOption)
    .action(
      (
        source: string,
        n: string | undefined,
        flags: { area?: string; verbose?: boolean; plain?: boolean },
      ) => {
        if (source === "next") {
          const count = n === undefined ? 1 : positiveInteger(n, "file count")
          invocation = {
            kind: "file-audit",
            mode: "run-next",
            count,
            ...(flags.area === undefined ? {} : { area: flags.area }),
            ...(flags.verbose ? { verbose: true } : {}),
            ...(flags.plain ? { plain: true } : {}),
          }
          return
        }
        if (n !== undefined)
          throw new InvalidArgumentError(
            "file-audit run takes one source path, or next with an optional count.",
          )
        if (flags.area !== undefined)
          throw new InvalidArgumentError(
            "--area applies only to file-audit run next.",
          )
        invocation = {
          kind: "file-audit",
          mode: "run",
          path: source,
          ...(flags.verbose ? { verbose: true } : {}),
          ...(flags.plain ? { plain: true } : {}),
        }
      },
    )
  fileAuditForm("build")
    .argument("<seed>")
    .argument("[n]")
    .option(...verbose)
    .option(...plainOption)
    .action(
      (
        seed: string,
        n: string | undefined,
        flags: { verbose?: boolean; plain?: boolean },
      ) => {
        if (seed !== "next" && n !== undefined)
          throw new InvalidArgumentError(
            "file-audit build takes one seed name or next with an optional count.",
          )
        invocation = {
          kind: "file-audit",
          ...(seed !== "next"
            ? { mode: "build" as const, seed: seedNameOperand(seed) }
            : {
                mode: "build-next" as const,
                count: n === undefined ? 1 : positiveInteger(n, "seed count"),
              }),
          ...(flags.verbose ? { verbose: true } : {}),
          ...(flags.plain ? { plain: true } : {}),
        }
      },
    )
  fileAuditForm("keep")
    .argument(
      "<seed>",
      "the stored seed name from file-audit print",
      seedNameOperand,
    )
    .argument(
      "<coder>",
      "the chain's assistant, tag, model, release or 1-based build number",
      coderOperand,
    )
    .action((seed: string, coder: string) => {
      invocation = {
        kind: "file-audit",
        mode: "keep",
        seed,
        coder,
      }
    })
  fileAuditForm("pass")
    .argument(
      "<seed>",
      "the seed name from file-audit print pending",
      seedNameOperand,
    )
    .action((seed: string) => {
      invocation = { kind: "file-audit", mode: "pass", seed }
    })
  fileAuditForm("fixed")
    .argument(
      "<seed>",
      "the stored seed name from file-audit print",
      seedNameOperand,
    )
    .argument(
      "<commit...>",
      "each Repo Edu commit that fixed the seed",
      fixingCommitOperand,
    )
    .action((seed: string, commits: readonly string[]) => {
      invocation = {
        kind: "file-audit",
        mode: "fixed",
        seed,
        commits,
      }
    })
  fileAuditForm("print")
    .argument("[selector]")
    .argument("[n]")
    .option("--all", "include fixed seeds (only with seeds)")
    .option(...areaOption)
    .action(
      (
        selector: string | undefined,
        n: string | undefined,
        flags: { area?: string; all?: boolean },
      ) => {
        if (selector !== "next" && flags.area !== undefined)
          throw new InvalidArgumentError(
            "--area applies only to file-audit print next.",
          )
        if (selector !== "seeds" && flags.all)
          throw new InvalidArgumentError(
            "--all applies only to file-audit print seeds.",
          )
        if (selector === undefined) {
          invocation = { kind: "file-audit-print", mode: "summary" }
          return
        }
        if (selector === "areas" || selector === "pending") {
          if (n !== undefined)
            throw new InvalidArgumentError(
              `file-audit print ${selector} takes no count.`,
            )
          invocation = { kind: "file-audit-print", mode: selector }
          return
        }
        if (selector === "seeds") {
          invocation = {
            kind: "file-audit-print",
            mode: "seeds",
            all: flags.all ?? false,
            count:
              n === undefined ? undefined : positiveInteger(n, "seed count"),
          }
          return
        }
        if (selector !== "next")
          throw new InvalidArgumentError(
            "Use file-audit print for the summary, print areas for area IDs, print next [n] for files, print pending for keep decisions or print seeds [n] [--all] for seeds.",
          )
        const count = n === undefined ? 1 : positiveInteger(n, "file count")
        invocation = {
          kind: "file-audit-print",
          mode: "next",
          count,
          ...(flags.area === undefined ? {} : { area: flags.area }),
        }
      },
    )
  command
    .command("plan")
    .description(
      "Print the plan a round or close given no stem takes: the active plan with the newest stem commit.",
    )
    .action(() => {
      invocation = { kind: "plan" }
    })
  command
    .command("mark", { hidden: true })
    .description(
      "Claim the plan's next round number for an empty reopen marker and print its path.",
    )
    .argument(
      "<marker>",
      "reopen, the phase change the marker records",
      (value: string) => {
        if (value !== "reopen")
          throw new InvalidArgumentError("Expected reopen.")
        return value as MarkerKind
      },
    )
    .argument("[stem]", "an active plan, or none for the newest plan")
    .action((marker: MarkerKind, stem: string | undefined) => {
      invocation = { kind: "mark", marker, stem }
    })
  command
    .command("init")
    .description(
      "Turn a topic's requirements files into one committed init plan.",
    )
    .argument("<stem>", "the bare plan stem (without -widen or .md)")
    .option("-v, --verbose", "show tool calls as well as assistant text")
    .option(...plainOption)
    .addHelpText(
      "after",
      `
Repos (sibling checkouts beside repo-edu):
  plan-evidence  The evidence repo. Its active/ folder holds the requirements
                 files, statements files, saved designs and call logs.
  plan           The plan repo. Its active/ folder holds the plan that init
                 writes and commits.

Inputs (evidence repo, plan-evidence/active/):
  <stem>.requirements.<chat>.md  Current requirements files, read by every
                                 designer and the picker.
  <stem>.statements.<chat>.md    Optional original-statements files holding
                                 solution-naming statements or evidence,
                                 read by the picker alone.

  Chats write these files and leave them uncommitted. Only the runner commits
  the evidence repo, and init does so when its call ends.

Sequence:
  1. Plan design  Each designer in planDesign.designers runs side by side in
                  a fresh read-only session from the requirements files alone.
                  Once all designers have ended, their designs save together
                  in the evidence repo as
                  plan-evidence/active/<stem>-init-<call>-design-<n>.<tag>.md.
                  If any designer fails, the run stops before the picker.
  2. Plan pick    One fresh session on planDesign.picker compares only this
                  call's designs alongside the requirements and statements
                  files, completes the initial plan and commits it in the
                  plan repo as <stem>/init, at plan/active/<stem>-widen.md
                  or plan/active/<stem>.md.

  If the picker meets an unresolved product choice, it stops before writing
  any plan and prints the question. Answer in a contributing chat, then run
  audit-round init <stem> again. Every call runs all designers from scratch;
  earlier calls' designs remain in plan-evidence/active/ as evidence only.

  This command stops after the commit. To continue automatically through
  close, use audit-round run <stem> from the start.`,
    )
    .action((stem: string, flags: { verbose?: boolean; plain?: boolean }) => {
      invocation = { kind: "init", stem: topicStem(stem), ...flags }
    })
  for (const kind of ["settle", "ready"] as const) {
    command
      .command(kind)
      .description(
        kind === "settle"
          ? "Rename a widening plan onto its settled name, commit the rename and leave its marker."
          : "Record that a settled plan is ready for implementation with an empty commit.",
      )
      .argument(
        "[stem]",
        `the active plan to ${kind}; defaults to the plan audit-round plan prints`,
      )
      .action((stem: string | undefined) => {
        invocation = { kind, stem }
      })
  }
  command
    .command("close")
    .description(
      "Close a plan's loop: archive the plan, write each repo's closed commit and delete its sidecars.",
    )
    .argument(
      "[stem]",
      "the active plan to close; defaults to the plan audit-round plan prints",
    )
    .option(
      "--aborted <reason>",
      "archive an episode that never shipped under archive/aborted/, recording why",
      (value: string) => {
        if (value.trim().length === 0)
          throw new InvalidArgumentError("Expected the reason for the abort.")
        return value
      },
    )
    .option("-v, --verbose", "show tool calls as well as assistant text")
    .option(...plainOption)
    .action(
      (
        stem: string | undefined,
        flags: { aborted?: string; verbose?: boolean; plain?: boolean },
      ) => {
        invocation = { kind: "close", stem, ...flags }
      },
    )
  try {
    // A bare command line, a bare split and a bare file-audit print their help
    // and exit successfully.
    const bare =
      argv.length === 0 ||
      (argv.length === 1 && (argv[0] === "split" || argv[0] === "file-audit"))
    command.parse(bare ? [...argv, "--help"] : [...argv], { from: "user" })
  } catch (error) {
    // Commander reports its own refusals before its exit override throws a
    // plain CommanderError. A refusal thrown from an action reaches here
    // unreported, so it takes the runner's prefix like a later refusal.
    if (error instanceof InvalidArgumentError) {
      options.emergency(`audit-round: ${error.message}`)
      return 2
    }
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2
    throw error
  }
  if (invocation === undefined) return 0
  return invocation
}
