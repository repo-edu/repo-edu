# Sessions

This file describes how the runner picks who runs a phase and how it starts and reads one assistant
session. Read [`glossaries/audit-round.md`](../../../glossaries/audit-round.md) and the runner's
[CLAUDE.md](../CLAUDE.md) first. See [Ownership](ownership.md) for the source files.

## Selections

`phase-runs.ts` selects the assistant, model and effort for each round phase. `settings.ts` loads
and validates `settings.json` once at command entry, independently of the working directory, and
that configuration is passed through routing, output naming and commit stamps.
[Model settings](commands.md#model-settings) describes the file's fields and which target takes
which fixer.

**One owner each.**

- `roundPhases` is the one owner of the round's phases. It resolves the assistant's selection once
  for audit and rebuttal and gets the panel through `panelPhases`. A file target leaves `rule` and
  `watch` null; a seed-try chain borrows `implementationAudit.ruler` and
  `implementationAudit.watch`. The runner invokes from the value it returns and the run's settings
  header prints the same value, so what a round says it ran on is what it ran with.
- `panelPhases` is the one owner of a round's or file-round slot's vetter panel. It reads the
  target's `vetters` list (`fileAudit.vetters` for a file target, `fileAudit.seedTry.vetters` for
  a seed-try chain or the work class's `vetters` list otherwise). Outside `planning`, when
  `implementationSelfVetExclusions` names the auditing assistant, it removes every vetter of that
  assistant while keeping panel order and throws before round startup if no vetter remains.
  With `--fast`, it selects the first eligible vetter after this check.
- `targetWorkClass` is the one owner of the target classification, as the glossary's
  **Work class** entry states it; file targets and seed-try chains classify as `implementation`.
- `targetAuditLevel` and `targetAuditors` route a file target to `file-audit`, a seed-try chain to
  `seed-try` and plan or ordinary commit targets to `auditRoles`. With `--fast`, `targetAuditors`
  returns only the first auditor of the work class.
- `auditRoles` is the one reader of each audit level's auditors, vetters, ruler and merger:
  `planningAudit` for planning, `implementationAudit` for implementation, `fileAudit` (with no
  ruler) for a file target and `fileAudit.seedTry` auditors and vetters with
  `implementationAudit.ruler` and `implementationAudit.merger` for a seed-try chain.
- `roundFixer` is the one owner of who fixes a round. `command.ts` reads a ready assignment only
  for an implementation plan target and passes it in. Seed-try chains use their own coder from
  `fileAudit.seedTry.coders`. File targets and ordinary Repo Edu commit targets use the first coder
  of `coders`.
- `mergerPhase` selects the target audit level's `merger` (`planningAudit.merger`,
  `implementationAudit.merger` or `fileAudit.merger`; seed-try chains borrow
  `implementationAudit.merger`) for the merge phase of a multi-auditor round.
- `seedTryReportPhase` selects `fileAudit.seedTry.auditors[0]` for a try's single read-only report
  session.
- `rulerPhase` names the ruler on the work class's `ruler` selection, and `watchPhase` the watch
  writer under [Watch](watch.md#watch).
- `closePhase` names the loop-close on its own settings, because the close belongs to no auditor.
- `planDesignRoles` is the one owner of who runs the `plan-design` designers and `plan-pick`
  picker, reading `planDesign.designers` and `planDesign.picker`.
- `splitRoles` is the one owner of who designs and who picks in a split call. It reads
  `split.designers` and `split.picker`, or the entries of `split design --models` and
  `split pick --model` in their place. A command-line designer designs at `normal` density because
  a tag spells none.

**The capability tag.** `selection.ts` owns the tag's whole vocabulary in both directions. It
defines the letter tables and `selectionTag` for spelling a phase, and `parseAuditor` for reading
an assistant name or partial tag in `--auditor` and in a split call's `--models` and `--model`.
The three alphabets share no letter, so a partial tag says which fields it named.

**Overrides.** `--auditor` overrides each field it names, using the configured tier
table for its model, and a field nothing names reads the assistant's defaults. An assistant name
selects the assistant's default selection. Listed auditors and command-line overrides bind the
audit and the rebuttal together, because the rebuttal answers for the audit report. Each named
field carries what named it, including which option a tag came from, so the settings header shows
the source of each field. `--models` and `--model` override a split call's designers and picker
field by field in the same way.

**Transcript.** `transcribed` in `phase.ts` includes audit, vet, rebuttal, merge, ruler and fix
text in the round transcript and implement text in the step transcript. The fix writes its ruling
and the watch writes its own document.

**Workflows.** `phase.ts` owns workflow selection, and `phaseSkills` names each phase's skill
folder. It also defines the private inputs and results for assistant invocations and the shared
workflow selector.

- The workflow of audit, vet, rebuttal, ruler and fix follows the round's kind, except that a file
  round's audit loads Repo Edu's `.agents/skills/audit/references/file-audit.md`. A merge loads
  `.agents/skills/audit/references/file-audit-merge.md` (which reads `round-merge.md`) on file
  rounds and `.agents/skills/audit/references/round-merge.md` on plan and commit rounds.
- The watch uses Repo Edu's workflow (loading `.agents/skills/watch/references/workflow.md` and
  its `reads` from the runner installation on seed-try build chains, even when the worktree copy
  predates the workflow, while keeping working directory, code, Git history and area model in the
  copy), implement uses Repo Edu's implementer-only workflow (with
  `.agents/skills/implement/references/seed-build.md` for a seed-try build) and the seed-try
  report session loads `tools/audit-round/references/seed-try-report.md` outside `.agents/skills/`.
- The close's workflow and the `plan-design` and `plan-pick` workflows live in the plan checkout
  (`.agents/skills/close/references/workflow.md`,
  `.agents/skills/plan-design/references/workflow.md` and
  `.agents/skills/plan-pick/references/workflow.md`).

## Assistant sessions

Assistant boundaries own processes, stream validation, session observations and phase output. They
return only after accounting for the process, the streams and the required record writes. A failure
retains the known session identity, including a resumed session whose new assistant invocation
reported no identity.

### Startup

`startup.ts` owns where the `audit-round` cache lives, through `resolveCacheRoot`, and holds its
update dates. The first startup each day checks all three assistants before resolving releases,
even when a role uses only one assistant.

- Codex compares its installed version with the standalone installer's release channel before
  running its updater. A current or newer installation is kept.
- A Codex update succeeds only when a fresh version read reaches the checked release or a newer
  one. Installer output is retained for failure diagnostics, since its success banner does not
  prove a version change.
- Claude and Gemini run `claude update` and `agy update` respectively. A failed update,
  including a missing executable, prints a warning and leaves that assistant due on the next run.

Release resolution asks Claude for the release of each model a round's phases may pin, as
`namedModels` derives them from `roundPhases`, because a family alias names whichever release is
current. Codex and Gemini run the configured model names directly. Claude control requests
start no LLM turn.

### Arguments and prompts

`requests.ts` owns the headless and manual recovery arguments.

- Every Codex phase and resume command carries `--approve-for-me`.
- Every phase carries its model and reasoning effort. `codex exec` takes `-m` and `--effort` before
  the optional `resume` subcommand. Interactive recovery uses `-c model_reasoning_effort=<level>`
  because `codex resume` rejects `--effort`. Claude takes `--model` and `--effort`.
- Claude uses `--permission-mode auto` in release resolution and every session entry.
- Gemini puts the effort in the model name, for example `--model gemini-4-neon-high`.
  Its unattended invocations use `--dangerously-skip-permissions` and disable slash commands.
  A resume uses `--conversation <id>`. Interactive recovery uses normal permission prompts.
- A fix awaiting a ruling and a failure both carry their phase, so continuation and recovery use
  the model the round ran that phase on.

`requests.ts` also supplies each fresh phase's selected workflow and the whole files listed by the
workflow's `reads` header.

- Header paths resolve from the workflow file. `vfile-matter` parses the header and `zod` checks
  its shape.
- Listed workflows supply their own reads recursively, with each source included once. The entry
  workflow's `reads` header is always parsed (even when its filename is not `workflow.md`, as for
  `file-audit.md`), along with any routed `workflow.md`.
- No phase receives a launcher: the audit, vet, rebuttal, ruler, fix and watch workflow headers
  list the `simple` definition directly. The close's prompt names a loop-close rather than a round
  phase.
- Root instructions are not listed.
- Resumed sessions receive no files again.

All three assistants receive their phase prompts on standard input. Gemini reads one
`stream-json` user message and writes events in the same format. Codex command-line arguments
contain no prompt text, including on resume, so joined evidence is not limited by the operating
system's per-argument size. The same collected file list produces a separate log prompt, which
holds source paths with an omission notice in place of file contents.

### One invocation

`assistant.ts` owns one assistant invocation's session identity, final text and turn evidence.

An assistant process runs one or more turns of its session and then exits. Claude's print mode emits
one result per turn, a background task or subagent wakes the session for a further turn, and while a
subagent is pending the assistant process defers the results and flushes them at exit behind an
empty result of no turns. The phase's response comes from the last completed turn.

A result that Claude marks as an error fails the phase. The failure names the result's subtype,
stop reason, terminal reason and API error ahead of its text. Claude copies a structured answer
into that text when the turn ends without prose, so the text alone can read as the answer.

One marked result still completes its turn. Claude marks a result when auto mode could not check a
call, so the call did not run, and its print mode then exits with code 1. Such a result lists each
of these calls in `permission_denials` with the `auto_mode_unchecked` mark. When it also has the
subtype `success` and a structured answer, `claude.ts` returns one diagnostic line per unchecked
call and completes the turn, which names that exit code. The session saw each refusal as a failed
tool call and answered after it, as after any other failed call, so this holds in every phase.
`assistant-process.ts` takes an exit with the named code as the turn's own ending only when the
last completed turn named it. Any other failed exit fails the phase, including that code after a
later clean turn.

**Structured results.** Every phase uses Zod to
send a JSON Schema and validate the result. Claude and Gemini take it inline through
`--json-schema`. Codex takes it through `--output-schema`, which points at a file that lives
until the invocation ends. Each assistant receives the schema again on resume. Claude and Gemini
supply `structured_output` in the final result. Gemini can emit several attempts as text before
that result arrives. The decoder keeps those JSON objects out of the live prose.
Codex supplies JSON in its last message. A missing or invalid object fails the phase.
Codex can also send a message that fits the schema before its last message. The runner logs it
[like the final result](output.md#what-reaches-the-terminal-the-log-and-the-transcript).
The terminal still shows ordinary commentary and any closing note carried by the message.
The runner reads a blank `reason` as none on every status, because an empty string states no
failure.

**Saving.** After the process ends with at least one turn, the invocation saves audit, vet,
rebuttal, merge and ruler reports from the checked result. A failed write fails the phase before
progression. The runner saves the results of the other document phases under
[Watch](watch.md#watch) and [split](commands.md#split). `plan-design` returns its four checked
Markdown answers (`structure`, `behaviour`, `choices` and `feasibility`) in memory so the caller
can save every design together once all designers have ended; `plan-pick` writes and commits the
plan directly (returning `finished` with its closing note, or `failed` with the question as its
reason on an unresolved product choice).

**Measurements.** Each decoder validates the fields it consumes and passes context and token
measurements to the output observer. The newest session total replaces the earlier reading.

### Cache lifetime

A Claude child of the audit, vet, rebuttal, merge, ruler, watch or try-report phase receives
`CLAUDE_CODE_PROMPT_CACHE_TTL=5m`, on a fresh run and on each automatic continuation of the same
phase. Every other launch inherits the caller's cache setting, including Codex and Gemini
invocations. `assistant.ts` sets the value per invocation, so
concurrent vetters and the parent environment never share it.

- **Why five minutes.** Claude's print mode otherwise writes a one-hour cache on a subscription's
  included allowance. Five-minute writes cost 37.5% less, and each cache hit restarts the five
  minutes. Across a measured week of 307 sessions in audit, vet, rebuttal, ruler and watch, no
  follow-up request came five or more minutes after the one before it, so no hit inside a session is
  lost. The read-only try-report phase takes the same setting.
- **What it costs.** A later session that reuses the same prompt between five minutes and an hour
  later misses the cache and Claude processes that input again. The session's conversation and
  evidence stay the same.
- **Why not the fix or the implementation.** Fix and plan-step sessions each had many gaps of five
  minutes or more, so a shorter cache would lose hits inside the session. They keep the caller's
  setting.

### Assistant readings

- `claude.ts` reads `modelUsage` from each turn's result. Its input is
  `inputTokens + cacheReadInputTokens + cacheCreationInputTokens`, its cached input is
  `cacheReadInputTokens` and its output is `outputTokens`.
- `codex.ts` reads a top-level Codex `error` event as a notice, such as a reconnect, and returns it
  as a diagnostic line of the phase, because Codex keeps running after it. Only `turn.failed` ends
  a Codex turn with a failure, and it repeats the last notice when the turn has no error of its
  own.
- `codex-session.ts` reads the current session's appended records. A resumed fix starts at the end
  the file had before the assistant invocation. An incomplete record stays with the reader until
  more bytes arrive; a final incomplete record fails the invocation.
- The Codex token reading uses `total_token_usage`: input already includes cached input, cached
  remains separate and output already includes reasoning.
- `gemini.ts` reads the conversation ID and the model with its effort suffix from the
  `init` event. Each agent response with usage reports the current context as input plus cache
  reads. The final `result.usage` gives the cumulative session totals, including after resume.
  Input is `input_tokens + cache_read_tokens`, cached input is `cache_read_tokens` and output
  is `output_tokens`. The current decoder reports no context window or compaction event.

### Child process

`assistant-process.ts` owns the child's environment, built on the one the assistant invocation
passes it, which carries the [Cache lifetime](#cache-lifetime). It stops the child before unwinding
a failed line consumer, because Execa's iterator return awaits the child. It then awaits all readers
and the process. Process output is never accumulated by Execa. The child's commit stamps are
described under [Commit hooks](commit-hooks.md#commit-hooks), and its stop signals under
[Invocation](../CLAUDE.md#invocation).
