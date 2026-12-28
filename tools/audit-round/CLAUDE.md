# CLAUDE.md

Read [`glossaries/audit-round.md`](../../glossaries/audit-round.md) first: it defines the words
of the rounds and of this runner.

This is the private planning and implementation-audit tool (`@repo-edu/audit-round`). Its
primary area is `tool-audit-round`. It targets macOS and Linux and has no product
consumers.

## Document layout

State each fact once in the section for the behaviour it describes. Link to that section wherever
else it is needed. Keeping detail in references means only sessions working on that subject
need to load it.

Keep the following headings in this file. Listed files in both repos link to them by name.
A change to a listed file that alters what a session does must land inside a plan.

1. **Plan targets**
2. **Round files**
3. **Report lifecycle**
4. **Phase routing**
5. **Invocation**

Before changing a file directly under `src/`, read the sections its row in the
[ownership table](references/ownership.md) names. Keep this as the only source-file map. Update
the section for the behaviour that changes and add a row only for a new file. A
[split](references/commands.md#split) adds each file it creates to its source's row.

| Reference | Subject |
| --- | --- |
| [Ownership](references/ownership.md) | Source files, their responsibilities and the sections that describe them |
| [Targets and round files](references/targets-and-files.md) | Plan, commit and file targets, filenames, round data, stopped rounds and archiving |
| [Commands](references/commands.md) | Command grammar, settings, examples and per-command behaviour |
| [Rounds](references/rounds.md) | One round's phase sequence, its report results, the winner rule and a ruling's wait |
| [Series](references/series.md) | The automatic series and its fixed rules, scope lists, open deferrals and `--auditor` |
| [Watch](references/watch.md) | The glance, the watch record and the episode evidence |
| [Sessions](references/sessions.md) | Who runs each phase, startup, prompts and one assistant invocation |
| [Commit hooks](references/commit-hooks.md) | The commit-message hook both repositories run |
| [Output](references/output.md) | The settings header, the status line, the log and the notices |
| [Model read-out](references/model-read-out.md) | The `models` command and its full-screen view |

## Plan targets

[Plan target resolution](references/targets-and-files.md#plan-targets) defines how a stem, a scope
or an omitted target selects an audit.

## Round files

See [Round files](references/targets-and-files.md#round-files) for filenames, allocation, round
data and step logs.

## Report lifecycle

[Report lifecycle](references/targets-and-files.md#report-lifecycle) covers evidence commits and
the moves after a close or completed commit series.

## Phase routing

Planning sessions work in the plan checkout. Implementation, commit and file sessions work in Repo
Edu. A seed try's build and commit-series sessions work in `repo-edu-try-<seed>-<i>` beside
Repo Edu. This is a worktree of `repo-edu-tries` on `<seed>/try-<n>/build-<i>`.
`executionContext` resolves the same sibling plan and evidence checkouts. Claude and Gemini
receive the peer and evidence checkouts as additional directories (and the report session also
receives every worktree copy). Gemini receives one `--add-dir` per directory. Recovery commands
restore the working directory. For workflow headers and the files `requests.ts` supplies whole, see
[Arguments and prompts](references/sessions.md#arguments-and-prompts).

`round-paths.ts` supplies the following arguments in order. File paths are absolute except for
the source paths specified relative to Repo Edu.

| Phase | Arguments in order |
| --- | --- |
| Design | Source path relative to Repo Edu, blob hash, designer entry's density |
| Pick | Source path relative to Repo Edu, current hash, designs in number order (each number and absolute design path) |
| Plan design | Bare plan stem, absolute paths of the topic's current requirements files |
| Plan pick | Bare plan stem, capability tag, model record, absolute paths of the topic's current requirements files, absolute paths of the topic's original-statements files, absolute paths of this call's saved independent designs |
| Audit | Audit report output, then the target described below |
| Vet | Audit report input, this vetter's report output, then the stored-seeds object on a file round when stored seeds name the file. A vetter sees no other vet report |
| Rebuttal | Audit report, all vet reports in panel order, rebuttal report output. Each answer names the finding number and vetter tag |
| Merge | Source path relative to Repo Edu (on file rounds) or audited target description (on plan and commit rounds), non-empty reviewed report bundles (`auditor`, `tag`, `audit`, `vets`, `rebut` and, on plan and commit rounds, `rule`), merge report output (`5-merge.<tag>.md`), optional stored-seeds object on a file round. Loads `.agents/skills/audit/references/file-audit-merge.md` on file rounds (which reads `round-merge.md`) and `.agents/skills/audit/references/round-merge.md` on plan and commit rounds. Schema holds no user questions |
| Rule | Audit report, all vet reports in panel order, rebuttal report, ruler report output, findings object. Each C or D contest or split carries its audit tier. The input supplies the panel separately |
| Fix | Audit report (or merge report first followed by every non-empty audit report with its vet, rebuttal and ruler reports on a merged round), all vet reports, rebuttal report if present, ruler report if present, then the applicable deferral, contest and choice objects described below |
| Implement | Plan, one-based step number, remaining hosting repo shares, resolved model release, launched effort (for a seed build under `seed-build.md`: seed name, resolved model release, launched effort; prompt supplies the seed brief) |
| Try report | Seed name, start commit, array of per-build objects (`build`, `copyPath`, `buildCommit`, `fixCommits`, `endCommit`, `keptFindings`); prompt supplies the seed brief and `tools/audit-round/references/seed-try-report.md` |
| Watch | No path arguments. The prompt supplies the evidence (plan episode view or seed-try chain view) and the runner owns [both writes](references/watch.md#watch). On a seed-try build chain, the watch workflow and its `reads` load from the runner installation while working directory, code, Git history and area model stay in the worktree copy |
| Close | Plan, capability tag, model record, object with open deferrals and any plan-blocked splits for review, optional abort reason |

The audit takes a plan with its implementation scope and open-deferral object for an implementation
audit, a plan with the open-deferral object for a chained planning audit, or the plan alone for an
ordinary planning audit. A commit audit takes one object per group with `repository`, carried
`references`, `startingHead`, advancing exact `commits`, `originalCommits` and resolved
`shortReferences`. A file audit takes the source path relative to Repo Edu, followed by a
stored-seeds object when stored seeds name the file, and loads
`.agents/skills/audit/references/file-audit.md`.

A chained planning or plan-scoped implementation fix receives the same open-deferral object as its
audit. When there are contests or splits, the contest object carries every one with its winner and
reason, whether the ruler or user decided it, omitting any lane ruler's winner superseded by a user
winner or keep-and-drop choice on a merged round. A choice object follows when the user gave a
choice.
The runner asks before starting the fix under
[Reconciliation](../../.agents/references/round-review.md#reconciliation).
The fix child's `COMMIT_OPEN_CONTESTS` names finding numbers still missing a winner. An empty value
lifts the commit block.

Each unattended phase receives its result schema. The runner writes the audit, vet, rebuttal,
merge and ruler reports from checked results to the output paths above. A report phase finishes
only when its output exists and is non-empty. The runner displays the report or closing note at
phase end. See [One invocation](references/sessions.md#one-invocation).

A fix or implementer gets its ruling path separately and reuses it on resume. An implement
resume carries the user's reply after a ruling or the generic continuation after failure. Neither
supplies a time value.

## Invocation

Run from either checkout. The runner invokes `claude` for Claude, `codex` for Codex and
`agy` for Gemini. Authenticate the assistants your selections use. The tracked roles use Claude
and Gemini.
`context.ts` resolves the installed Repo Edu checkout and its siblings, independently of the
invoking directory or round kind. The plan checkout's `active/` holds plans and briefs.
Every command requires the sibling `plan-evidence` Git checkout and its `active/` round folder.
See the [command examples](references/commands.md#examples). The runner bundles
[terminal Markdown rendering](references/output.md#terminal-rendering), including colour.

On macOS, `main.ts` starts `caffeinate -i -w <runner pid>` before any command to keep an
unattended run awake after the display sleeps on battery. The hold ends when the runner exits.
A failed start warns once and the command continues. Linux takes no hold.

**Viewer attachment.** Long-running commands attach to the standing local viewer at startup unless
`--plain` is passed; see [Viewer attachment](references/output.md#viewer-attachment) for the
command list, fallback rules and attached output.

**Stopping.** Interrupt, hang-up and termination signals abort the run as `Interrupted`.
`assistant-process.ts` cancels the child on those signals because a child sharing the terminal's
process group can exit successfully on them. The round stops its phase process, confirms it
has gone and records `interrupted`. Failed writes to standard output or error also abort the
run. Both streams need error listeners for the process lifetime so a closed terminal can still
leave the ending on disk. Killing the runner leaves no round entry. An attached `run`, `round` or
`round-commits` run also accepts `{"type":"stop-after-round"}` on its viewer socket
(`viewer-client.ts`): it confirms once with a `stop-requested` event and a notice, lets the
current round finish normally, ends before further work starts and reports `interrupted` with exit
code 0 when work was cut short. Immediate interruption stays with Ctrl-C.

**From a chat.** Claude and Antigravity use `/ruling` and `/watch`. Codex uses
`$ruling` and `$watch`. The ruling chat's Unix sockets require the bare commands
`pnpm audit-round ruling [target]` and `pnpm audit-round answer [target] <file>`
to run outside the chat sandbox.

- Claude Code needs `pnpm audit-round ruling`, `pnpm audit-round ruling *` and
  `pnpm audit-round answer *` in `sandbox.excludedCommands`. If they are missing, both commands
  fail with `EPERM`. Report the error, name the three entries and stop.
- Codex uses its command permissions. If the sandbox blocks the command, request permission for
  it. If refused, report the permission error and stop.
- Antigravity's single-workspace sandbox can block the socket or a sibling checkout. From the
  plan checkout, this can appear as `ERR_MODULE_NOT_FOUND` for
  `../repo-edu/node_modules/tsx/dist/loader.mjs` or as `Operation not permitted`. If the
  sandbox blocks either command, rerun that bare command with `BypassSandbox: true`. If the
  user refuses permission, report the permission error and stop.

## Verification

Verify under the root
[Build and Development Commands](../../CLAUDE.md#build-and-development-commands), which name the
tests a change runs. The whole suite takes about two minutes. The package uses Node's test runner
through `tsx`. Round tests use controlled assistant functions; boundary tests use child processes
and the recordings under `src/__tests__/fixtures`. Ordinary tests make no live model calls.

Tests that listen on a ruling or viewer socket skip with a stated reason where a socket cannot
listen, such as inside a chat sandbox. A refused listen would fail them or leave one waiting for a
child that never listens.
