# Commit subject grammar

This reference owns the shape of every commit subject and model record in Repo
Edu and the plan repo except merge commits. Ownership of meaning stays in
Repo Edu's `CLAUDE.md` (**Commit Capability Tag**, **Commit Model Record**),
[round-protocol.md](round-protocol.md#severity-sequence),
[implementation-protocol.md](implementation-protocol.md#shared-implementation-forms),
`../plan/.agents/references/commit-convention.md` and
[round-grammar.md](round-grammar.md#commit-record-bullet). Plan-repo readers
reach this file at `../repo-edu/.agents/references/subject-grammar.md`.

Repo Edu's `.husky/commit-msg`, the plan repo's `hooks/commit-msg` and the
runner's subject parser enforce this grammar. Change the shape, parser and
tests in one commit. Both hooks pass merge commits unchecked while `MERGE_HEAD`
exists because Git writes them without a tag; the parser refuses merge subjects
so history readers ignore them.

## Notation

`<x>` is a non-terminal. Double quotes enclose literal text (quotes omitted in
output). Outside quotes, `|` separates alternatives, `[ ]` marks optional parts
and `( )` groups. Postfixes are `?` (0 or 1), `*` (0 or more) and `+` (1 or
more). `;` starts a comment. All other text, including spaces, is literal.

## Frame

```text
<subject>   ::= <tags>: <sentence>
<tags>      ::= [<form> ][<tag>][ <growth>][ <severity>][ <kind>]
<sentence>  ::= free text on one line
```

Slots keep this order, with a colon after the last filled slot.
[Classes](#classes) sets which slots each class fills; P3 `settle`/`ready` and
P4 `disprove` omit `<tag>`.

## Commit model record

Every tagged commit body opens with one of these records (blank and Git comment
lines may precede it). P3 `settle`/`ready` and P4 `disprove` omit it: `ready`
carries `<ready-coder-record>`, `settle` carries no record and `disprove`
carries the user's non-empty reason.

```text
<model-record>       ::= <single-model-record> | <step-model-record> | <round-model-record>
<single-model-record> ::= <model>" "<effort-name>
<step-model-record>  ::= <single-model-record> NL
                         <implementation-time-line>
<round-model-record> ::= <phase-model-line>+
                         <time-line>

<phase-model-line>   ::= <phase-list>": "<model>" "<effort-name> NL
<phase-list>         ::= <phase> | <phase>(", "<phase>)+
<phase>              ::= audit | vet | rebut | fix
<model>              ::= a non-empty model release name without spaces
<effort-name>        ::= low | medium | high | xhigh
<time-line>          ::= "Audit took "<n>" min."
                       | "Audit and vet took "<n>" min."
                       | "Audit, vet and rebuttal took "<n>" min."
<implementation-time-line> ::= "Implementation took "<n>" min."

<ready-coder-record> ::= "Coder: "<assistant>" "<model>" "<effort-name>
<assistant>          ::= claude | codex | gemini
```

Hand-run commits use `<single-model-record>`. Implementation steps use
`<step-model-record>` with active implementation time. Automated rounds group
phases sharing a model and effort on one line, keeping round order within lines
and ordering lines by their first phase; the time line covers audit, vet and
rebuttal that finished before the commit (excluding the running fix).

### Model record examples

#### `model-record/single` — parsed

```text
gpt-6.1-sol low
```

#### `model-record/step` — parsed

```text
gpt-6.1-sol xhigh
Implementation took 17 min.
```

#### `model-record/round` — parsed

```text
audit, rebut, fix: gpt-6-astra medium
vet: claude-opus-5 xhigh
Audit, vet and rebuttal took 7 min.
```

## Terminals and small non-terminals

```text
<form>       ::= <stem>/<role> | <series>/commit-audit | <file-audit>/file-audit | <split>/split | <seed>/<try-role>
<stem>       ::= <stem-char>+                ; the plan file's name without .md and without a -widen postfix
<stem-char>  ::= any character except / and space
<role>       ::= init | plan-audit | settle | ready | disprove | chat | impl-<n> | impl-audit-<scope> | implemented | closed
<series>     ::= commit-<group>[+<group>]     ; a commit series' label
<group>      ::= <sha6> | <sha6>..<sha6>
<sha6>       ::= six lowercase hexadecimal characters ; a commit's first six
<seed>       ::= <word>(-<word>)*            ; the seed's name
<word>       ::= one or more lowercase ASCII letters or digits
<try-role>   ::= try-<n>-build-<n> | try-<n>-build-<n>-audit
<file-audit> ::= file-<file-name>-<hash5>    ; a source file's file-audit label
<split>      ::= split-<file-name>-<hash5>   ; a source file's split label
<file-name>  ::= the source file's name, percent-encoded
<hash5>      ::= five lowercase hexadecimal characters ; the first five of the source path's SHA-256
<scope>      ::= <n> | <n>-<n>
<n>          ::= <digit>+                    ; a positive integer without leading zeros
<digit>      ::= 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9

<tag>       ::= <vendor><tier><effort>
<vendor>    ::= a | o | g                   ; Claude | Codex | Gemini
<tier>      ::= b | t | u                   ; base | top | unlisted
<effort>    ::= l | m | h | x               ; low | medium | high | xhigh

<growth>    ::= growth-<level> | pruning-<size>
<level>     ::= none | <size>
<size>      ::= low | medium | high

<severity>  ::= <sequence> | clean
<sequence>  ::= !?<upper>?<lower>?          ; at least one run present; ! requires <upper>
<upper>     ::= (<uppercase><n>)+           ; letters strictly ascending, A before D
<uppercase> ::= A | B | C | D
<lower>     ::= (<lowercase><n>)+           ; letters strictly ascending, a before d
<lowercase> ::= a | b | c | d

<kind>      ::= <conventional>"("<kind-scope>")"
<conventional> ::= build | chore | ci | docs | feat | fix | perf | refactor | revert | style | test | redesign
<kind-scope>   ::= <scope-char>+            ; the package or area the commit primarily belongs to, or repo
<scope-char>   ::= a lowercase letter, a digit or -
```

A slash ends `<stem>` and hyphens stay inside `<role>` so scope numbers cannot
look like addresses. Step scope names one step or an inclusive range without the
word `step`. Each step is one commit and `implemented` marks completion, so
there is no whole-plan step role.

Outside a seed try, commit audits open with their series label
([Names](../../tools/audit-round/references/targets-and-files.md#names)).
In a seed try, the build and its audit records open with the seed's name.
The first number names the try and the second names the build.

The role tells a plan form from other forms. The parser skips both try roles
as well as `commit-audit`, `file-audit`, `split` and `chat` when grouping commits
by plan. A plan can therefore share its name with a seed or a label.

File-audit fix commits open with `file-` and split commits open with `split-`,
each followed by the percent-encoded file name (as JavaScript's
`encodeURIComponent` writes it), a hyphen and the first five SHA-256 characters
of the source path, such as `file-roster.ts-58b58` and `split-roster.ts-58b58`
for `packages/domain/src/roster.ts`. Percent-encoding keeps the label one token,
omitting folders keeps roles and tags visible in one-line logs and the hash
separates same-named files (`plan-evidence/` holds each file's full path under
its command folder).

The three `<tag>` alphabets share no letter, so each position reads alone.
`<conventional>` is the Angular list plus `redesign`; add new kinds by editing
this production. `clean` fills `<severity>` for rounds with no accepted findings
and is never a `<role>`.

## One sequence form

Both repos use the same `<sequence>`; the classes below place `<growth>`. See
[Severity sequence](round-protocol.md#severity-sequence) for derivation and
meaning.

## Classes

Each class fixes which slots of `<subject>` are filled; `<S>` stands for
`<sentence>`.

Plan-file commits, plan repo only. No `<kind>`:

```text
<P1 init>    ::= <stem>/init <tag>: <S>
<P2 audit>   ::= <stem>/plan-audit <tag> <growth> <sequence>: <S>
               | <stem>/plan-audit <tag> clean: <S>
<P3 marker>  ::= <stem>/settle: <S>
               | <stem>/ready: <S>
               | <stem>/closed <tag>: <S>
<P4 ruling>  ::= <stem>/disprove: <target>" round "<n>" finding "<n>
               | <stem>/disprove: <target>" round "<n>" vet finding "<n>
               | <stem>/disprove: <target>" by "<model>" "<effort-name>
<target>     ::= non-empty text without spaces
<P5 chat>    ::= <stem>/chat <tag>[ <growth> <sequence>]: <S>
```

Implementation commits, either repo. A commit lands in the repo whose files it
changes:

```text
<I1 step>            ::= <stem>/impl-<n> <tag> <kind>: <S>
<I2 fix>             ::= <stem>/impl-audit-<scope> <tag> <growth> <sequence> <kind>: <S>
<I3 deferral record> ::= <stem>/impl-audit-<scope> <tag> <sequence>: <S>
<I4 clean record>    ::= <stem>/impl-audit-<scope> <tag> clean: <S>
<I5 marker>          ::= <stem>/implemented <tag>: <S>
                       | <stem>/closed <tag>: <S> ; Repo Edu only
```

Commit-audit records outside a seed try, either repo. A record lands in the
repo whose files it changes:

```text
<C1 fix>          ::= <series>/commit-audit <tag> <growth> <sequence> <kind>: <S>
<C2 clean record> ::= <series>/commit-audit <tag> clean: <S>
```

Seed try commits, Repo Edu only:

```text
<T1 build>        ::= <seed>/try-<n>-build-<n> <tag> <growth> <sequence> <kind>: <S>
<T2 audit fix>    ::= <seed>/try-<n>-build-<n>-audit <tag> <growth> <sequence> <kind>: <S>
<T3 clean record> ::= <seed>/try-<n>-build-<n>-audit <tag> clean: <S>
```

File-audit fix commits, Repo Edu only:

```text
<F1 fix>          ::= <file-audit>/file-audit <tag> <growth> <sequence> <kind>: <S>
```

File split commits, Repo Edu only:

```text
<S3 split>        ::= <split>/split <tag> <kind>: <S>
```

Off-plan commits, no `<form>`:

```text
<O1 Repo Edu> ::= <tag> <growth> <sequence> <kind>: <S>
<O2 plan>     ::= <tag>[ <growth> <sequence>] <kind>: <S>
```

Rules across classes:

- Every class except P3 `settle`/`ready` and P4 `disprove` carries one `<tag>`
  under Repo Edu's **Commit Capability Tag**.
- P3 `ready` carries `<ready-coder-record>`; P3 `settle` carries no record; P4
  `disprove` carries the user's non-empty reason and no model record.
- I1 carries no `<severity>` (**Shared implementation forms**) and opens with
  `<step-model-record>`. Other independently written tagged commits use
  `<single-model-record>`. S3 credits the chosen design's writer and carries no
  `<severity>` (**Severity sequence**).
- Every file-changing Repo Edu commit except I1 and S3 carries `<sequence>`. O2
  and P5 carry one only when closing a graded concern.
- T1 carries the coder's tag and `<single-model-record>`. T2 and T3 carry
  the audit tag and `<round-model-record>` like C1 and C2.
- P1, P3, I3, I4, I5, C2 and T3 change no graded file (I3 changes no file in its
  own repo). Body placement follows **Shared implementation forms**.

## Roles

| Role | Repo | Meaning |
| --- | --- | --- |
| `init` | plan | first commit recording the plan's initial solution |
| `plan-audit` | plan | one planning round; its name pairs it with `impl-audit-<scope>`, so a record says which audit it was |
| `settle` | plan | rename onto the bare topic name without changing text |
| `ready` | plan | plan declared ready for implementation, no file change |
| `disprove` | plan | user's later ruling on an audit finding or a new implementation finding against a named coder |
| `chat` | plan | a chat's commit on one active plan's file outside a round |
| `impl-<n>` | either | one implementation step, exactly one step per commit |
| `impl-audit-<scope>` | either | an implementation-audit fix commit or record |
| `implemented` | either | every step this repo hosts has landed |
| `closed` | either | Repo Edu: its audit rounds have settled; plan: the loop-close move to `archive/` |
| `commit-audit` | either | a commit audit's fix commit or clean record outside a seed try |
| `try-<n>-build-<n>` | Repo Edu | one coder's build of a seed |
| `try-<n>-build-<n>-audit` | Repo Edu | a fix commit or clean record from that build's audit rounds |
| `file-audit` | Repo Edu | a file round's fix commit, stamped with the source file's label by the commit hook; its name pairs it with `plan-audit`, `impl-audit-<scope>` and `commit-audit`, so a record says which audit it was |
| `split` | Repo Edu | the split commit that carries out a move list, written by the runner |

## Subject examples

Every line below parses under one class (verified by tests). Examples stop at
the colon because the grammar ignores the free-text sentence.

Plan repo:

```text
P1        planning-rounds/init ath:
P1        gemini-support/init gbx:
P2        planning-rounds/plan-audit ath growth-none B2C2:
P2        planning-rounds/plan-audit ath pruning-low c2d1:
P2        round-file-naming/plan-audit ath clean:
P3        planning-rounds/settle:
P3        planning-rounds/ready:
P3        planning-rounds/closed oth:
P4        planning-rounds/disprove: planning-rounds-plan-audit round 2 finding 1
P4        planning-rounds/disprove: planning-rounds-plan-audit round 2 vet finding 1
P4        planning-rounds/disprove: planning-rounds-plan-audit by gpt-5.6-sol xhigh
P5        planning-rounds/chat ath:
P5        planning-rounds/chat ath growth-low b1:
I1        planning-rounds/impl-3 oth feat(audit-round):
I2        round-file-naming/impl-audit-1-4 oth growth-none d1 docs(vet):
I2        round-file-naming/impl-audit-2-3 oth pruning-low c3 docs(audit):
I3        planning-rounds/impl-audit-1-6 oth B1:
I4        planning-rounds/impl-audit-1-6 otm clean:
I5        planning-rounds/implemented oth:
C1        commit-e8128b/commit-audit abx growth-none c1 docs(claude):
C2        commit-e8128b/commit-audit obx clean:
O2        ath chore(repo):
O2        ath growth-none c1 docs(claude):
O2        ath growth-low B1c1 docs(claude):
```

Repo Edu:

```text
I1           planning-rounds/impl-4 oth test(audit-round):
I1           gemini-support/impl-1 gbx feat(audit-round):
I2           round-file-naming/impl-audit-1-4 oth growth-medium c1 fix(audit-round):
I3           planning-rounds/impl-audit-1-6 oth B1:
I4           planning-rounds/impl-audit-1-6 ath clean:
I5           planning-rounds/closed oth:
C1           commit-804833/commit-audit abx pruning-low c3 docs(audit-round):
C1           commit-733686..d081b7/commit-audit abx growth-none c1 fix(audit-round):
C2           commit-83bde0+3095d1/commit-audit obx clean:
T1           roster-match/try-2-build-1 otx growth-low !B1 fix(application):
T2           roster-match/try-2-build-1-audit abx pruning-low c1 fix(application):
T3           roster-match/try-2-build-1-audit abx clean:
F1           file-roster.ts-58b58/file-audit abx growth-none !B1 fix(pkg-domain):
S3           split-roster.ts-58b58/split abx refactor(pkg-domain):
O1           ath growth-medium c1 feat(audit-round):
O1           abx pruning-low c1 redesign(audit-round):
O1           abx growth-low c1d1 fix(repo):
O1           ath growth-none !B1C1c2d1 fix(renderer-app):
```

## Settled questions

1. Off-plan plan-repo commits may carry `<sequence>` because they can close a
   graded concern that belongs in the trajectory.
2. `<growth>` appears beside every `<sequence>` except deferral records, and
   nowhere else. Steps grow by design, deferral records change no code and
   explicit `growth-none` keeps the floor countable and distinct from omission.
3. `<conventional>` is a closed list (Angular plus `redesign`) so scans by kind
   can count reliably.
