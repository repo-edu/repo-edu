---
title: Plan lifecycle
description: Follow one plan from its first open shape through implementation audits and close
---

A plan stays in one file while it widens, settles, gains implementation detail and is carried into
the archive after the code is finished, so every later stage works from the decisions the earlier
stages made.

| Fact | Detail |
| --- | --- |
| Owners | `../plan/.agents/references/lifecycle.md` owns the plan phases and ready marker. `../plan/.agents/references/requirements-contract.md`, `../plan/.agents/skills/plan-design/references/workflow.md` and `../plan/.agents/skills/plan-pick/references/workflow.md` own requirements files and the plan-design and plan-pick phases. `../plan/.agents/references/planning-rules.md` owns how rounds act on a settle and a reopen. **Shared implementation forms** in `.agents/references/implementation-protocol.md` owns implementation records. `../plan/.agents/skills/close/references/workflow.md` owns the archive move |

## Why one file

The plan's phase is written in its filename, so a fresh assistant session knows whether the shape is
still open by reading the name, without chat memory or a search through Git history. The same body
carries the shape decisions and the implementation detail, so no transfer document sits between
them and nothing is lost in a conversion.

The stem is the plan's identity. It is the filename without `.md` or `-widen`, and it ties the
plan, step commits, audit targets and closing records together. It stays the same when the plan
settles or reopens. A chat that commits a change to the plan's file outside a round opens the
subject with `<stem>/chat`, so the commit stands beside the plan's rounds in the commit graph. The
runner still reads such a commit as an edit of the plan file, not as one of the plan's records.

The plan's product constraints and settled decisions continue to govern later stages. A later audit
may correct a decision when new correctness or quality evidence proves it wrong, but it records why
the direction changed. A finding that changes or removes something the plan holds states what you
get from it and whether you still get it afterwards. When you would lose something the plan says you
get, you choose. The fix records your ruling in a paragraph of the decision it answers. It files
a numbered product constraint only when you explicitly call your ruling a product constraint.
A reversal is cheapest while the shape is open, before detail stacks on top of it.

## Stages

| Stage | What changes | What ends the stage |
| --- | --- | --- |
| Init | A chat writes the initial plan, or [`pnpm audit-round init <stem>`](/repo-edu/tooling/init/) runs `planDesign.designers` for independent four-question designs from requirements files and `planDesign.picker` (both in `tools/audit-round/settings.json`) to choose, complete and outline the plan | The `init` commit lands as `<stem>-widen.md` or `<stem>.md` (or the picker stops with a product question before writing any plan) |
| Widen | Audits challenge the problem, scope and load-bearing decisions while the filename ends in `-widen.md` | You run [`pnpm audit-round settle [stem]`](/repo-edu/tooling/settle/) or grant settle through the [full-plan run](/repo-edu/tooling/full-plan-run/) |
| Settle | The runner renames the committed plan onto `<stem>.md` and records the phase marker | The rename commit lands |
| Detail | Audits complete the decisions, implementation steps and checks | You run [`pnpm audit-round ready [stem]`](/repo-edu/tooling/ready/) or grant ready through the full-plan run |
| Ready | The runner records the assigned coder without starting implementation | The ready marker lands |
| Implement | [One fresh worker](/repo-edu/tooling/implement/) implements and commits each remaining step share in order | Every hosting repository has every step share and a current `implemented` marker |
| Audit implementation | [Series](/repo-edu/tooling/runner-round/) inspect the plan's listed audit ranges, then the full step range | The fixed series rules stop after every available assistant has a current read and the user accepts that state |
| Close | [Loop-close](/repo-edu/tooling/runner-close/) moves the plan from `active/` and its retained round data from `../plan-evidence/active/` into an archive folder | Each hosting repository and the plan repository carry their closing record |

A detailing finding that undermines a settled decision may reopen the shape when you agree. The fix
that applies it renames the file back onto `<stem>-widen.md` and writes a reopen marker; a later
settle closes the shape again.

## Two ways to start

Both starts end at the same `<stem>/init` commit in the plan checkout. They differ in the file you
begin with, the folder it lives in and who commits it.

| Start | First file | Folder | Who commits it | Next command |
| --- | --- | --- | --- | --- |
| A plan written in a chat | The plan, `<stem>-widen.md` or `<stem>.md` | `active/` in the plan checkout, `../plan/` | The chat, as `<stem>/init`, before any round | `pnpm audit-round round <stem>` or `pnpm audit-round run <stem>` |
| Requirements files | One `<stem>.requirements.<chat>.md` per contributing chat | `active/` in the evidence repo, `../plan-evidence/` | Nobody beforehand. The runner commits them when `init` ends | [`pnpm audit-round init <stem>`](/repo-edu/tooling/init/), which writes the plan and commits `<stem>/init` |

A planning round refuses a plan file that no commit holds, because its fix lands the round's
record after the plan's `init` commit. `round` and `run` therefore need that commit first.
Requirements files need no commit. No round judges them, and only the runner commits the
evidence repo.

## Your calls

You decide when to start from requirements, settle the shape, declare the plan ready and close the
loop. `settle` and `ready` record your call without starting an assistant; `init` runs independent
designers and a picker, and `close` starts the one close session:

```text
pnpm audit-round init <stem>
pnpm audit-round settle [stem]
pnpm audit-round ready [stem]
pnpm audit-round close [stem]
```

Running `pnpm audit-round run <stem>` grants settle, ready and close in advance for an active plan.
It still stops when a ruling, failure, red watch or open close decision needs you. Run the stage
commands instead when you want to read the plan between stages.

## Steps and audit ranges

The plan's first ordered list under **Implementation plan** defines the steps and their hosting
repositories. The fixed `Audit ranges:` sentence defines the implementation scopes to inspect.
Implementation starts one fresh worker per pending step and never combines the commits of two
hosting repositories.

After the shares and markers land, the runner audits each listed range in order and then the full
range. Audit reports judge shipped code first: a correct departure from the plan is recorded as a
departure, while defective code remains a finding even when it followed the plan exactly.

## Reading the stage

The active filename and Git history are the state:

1. `active/<stem>-widen.md` means widening.
2. `active/<stem>.md` without a ready marker means detailing.
3. A `ready` marker followed by missing step shares means implementation.
4. Current `implemented` markers mean the plan is ready for its implementation audit ranges.
5. A plan under `archive/<name>/` is closed and no longer a round target.

[`pnpm audit-round plan`](/repo-edu/tooling/plan/) prints the active plan selected when a command
omits its stem. It writes nothing.
