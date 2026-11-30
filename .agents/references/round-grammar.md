# Round document grammar

This reference owns the text forms the audit-round runner reads or writes. The
[shared round protocol](round-protocol.md) owns what the forms mean and why
they exist. The [subject grammar](subject-grammar.md) owns commit subjects and
commit model records.

The three forms here are the commit record bullet, implementation-plan step
and audit-range sentence. The [runner grammar](runner-grammar.md) owns the
watch record, move list and split result, which only runner code reads or
writes. The runner's
[phase result schemas](../../tools/audit-round/references/sessions.md#one-invocation)
own the shape of unattended results.

## Notation

`<x>` is a non-terminal. Double quotes enclose literal text, including spaces
and punctuation. The quotes themselves are not part of the document. Outside
quotes, `|` separates alternatives, `[ ]` encloses an optional part and `( )`
groups. The postfix operators are `?` for zero or one, `*` for zero or more
and `+` for one or more. A comment follows `;`. All other text is literal.

`NL` is one line break and `BLANK` is one empty line. Free Markdown may span
lines unless its production says otherwise.

Every example case has a level-four heading in one of these forms:

```text
#### `<case-id>` — parsed
#### `<case-id>` — refused

Refusal: `<refusal name>`
```

Exactly one fenced example follows each case heading. The parser tests read
the case ID, outcome and fenced content from this reference. A refused case
names the parser refusal it demonstrates.

## Common terminals

```text
<n>                  ::= <non-zero-digit><digit>*
<comma>              ::= "," followed by zero or more spaces or tabs
<digit>              ::= 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
<non-zero-digit>     ::= 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
<tier>               ::= A | B | C | D
<full-sha>           ::= forty <lower-hex> characters
<blob-hash>          ::= forty <lower-hex> characters
<lower-hex>          ::= <digit> | a | b | c | d | e | f
<label>              ::= <label-part>("-"<label-part>)*
<label-part>         ::= one or more lowercase ASCII letters or digits
<title>              ::= non-empty text on one line without ": "
<prose>              ::= non-empty free text
<plan-target>        ::= non-empty text without "]" or a line break

<growth-pattern>     ::= <label>(","<label>)*
<reach>              ::= end-user | developer
<unusual-rarity>     ::= rare | very-rare | extremely-rare
<harm>               ::= low | medium | high
<complexity>         ::= minus-high | minus-medium | minus-low | none | low | medium | high

<growth-token>       ::= "[growth-pattern:"<growth-pattern>"]"
<reach-token>        ::= "[reach:"<reach>"]"
<rarity-tokens>      ::= "[rarity:ordinary]"
                       | "[rarity:"<unusual-rarity>"] [harm:"<harm>"]"
<complexity-token>   ::= "[complexity:"<complexity>"]"
<rating-tokens>      ::= <growth-token>" "<reach-token>" "<rarity-tokens>" "<complexity-token>

<field-token>        ::= "[field:"<field>"]"
<field>              ::= excess | missing
<section-token>      ::= "[section:"<label>"]"
<area-token>         ::= "[area:"<label>"]"
<cover-token>        ::= "[cover:"<label>"]"
<plan-token>         ::= "[plan:"<plan-target>"]"
<applies-token>      ::= "[applies:"<full-sha>"/"<n>"]"
```

The growth-pattern syntax is open. `GROWTH-PATTERNS.md` in the plan repo owns
the admitted labels and their order. Reach, rarity, harm and complexity are the
closed sets above. A harm token follows the rarity exactly when the rarity is
not `ordinary`, so a reader refuses a rarity other than `ordinary` without one
and a harm token after `[rarity:ordinary]`.

An `<applies-token>` keeps the full commit ID and resolves it exactly, so one
citation cannot close two deferrals whose short IDs collide.

A `<blob-hash>` is Git's blob hash of one source file's content, as
`git hash-object <path>` prints it in the Repo Edu checkout. Git hashes the
file after the line-ending normalisation of the repository's attributes, so a
hash of the raw bytes can differ.

## Commit record bullet

### Productions

```text
<record-bullet>          ::= <graded-record-bullet> | <citation-bullet>
<graded-record-bullet>   ::= <repo-edu-bullet> | <plan-bullet>
<applies-prefix>         ::= (<applies-token>" ")*

<repo-edu-bullet>        ::= "- ["<tier>"] "<finding-number>?<repo-edu-record-location>" "
                             <applies-prefix><rating-tokens>" "<title>": "<prose>
<repo-edu-record-location> ::= <area-token>(" "<cover-token>)* | <plan-token>

<plan-bullet>            ::= "- "<tier>" "<finding-number>?<plan-record-location>" "
                             <applies-prefix><rating-tokens>" "<title>": "<prose>
<finding-number>         ::= "[finding:"<n>"] "
<plan-record-location>   ::= <planning-record-location>
                           | <planning-deferral-location>
                           | <section-token>
                           | <area-token>(" "<cover-token>)*
<planning-record-location> ::= <field-token>" "<section-token>
<planning-deferral-location> ::= <field-token>" "<area-token>(" "<cover-token>)*
<citation-bullet>        ::= "- "<applies-token>(" "<applies-token>)*" The plan stands."
```

A bullet that lands an audit report's finding opens its tokens with that
finding's number from the audit report. The round data joins the bullet to the finding by this
number, so the bullet's title may say the correction in its own words. A bullet
without a number records work no audit report finding asked for; the round data keeps
it as unmatched. A number the audit report does not have is refused when the round
data settles.

A Repo Edu record uses the bracketed tier. Its local location is one area and
any cover areas. A plan deferral replaces all area and cover tokens with one
plan token.

A plan-repo record uses the unbracketed tier. A `plan-audit` record has one
field followed by its section or its deferred Repo Edu area. Other local
records have one section without a field. A Repo Edu deferral in any other
record replaces the section with one area and any cover areas.

A graded bullet carries each deferral it applies after its location and before
its rating tokens. An untiered citation bullet records that the plan needs no
change. Each citation names the deferring commit by its full commit ID and that
commit's deferral position into the destination repo, counted from one in body
order. The commit ID uses lowercase hexadecimal and the position is always
present, including for the first and only deferral.

### Examples

#### `record/repo-edu-local` — parsed

```text
- [B] [finding:2] [area:pkg-application] [cover:cover-analysis-workflow] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:low] Shared token owner: the audit report and record readers use one definition.
```

#### `record/repo-edu-plan-deferral` — parsed

```text
- [C] [plan:../plan/example.md#decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Doctrine correction: the plan records the missing decision.
```

#### `record/repo-edu-applies` — parsed

```text
- [C] [area:tool-audit-round] [applies:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/1] [applies:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/2] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Reader correction: the cited deferrals are applied.
```

#### `record/plan-audit` — parsed

```text
- B [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:low] [complexity:minus-low] Parser ownership: the decision names the one owner.
```

#### `record/plan-audit-applies` — parsed

```text
- B [finding:1] [field:missing] [section:decisions] [applies:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/1] [growth-pattern:none] [reach:end-user] [rarity:rare] [harm:low] [complexity:minus-low] Parser ownership: the cited deferral is applied.
```

#### `record/plan-local` — parsed

```text
- C [section:implementation-plan] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Step scope: the step names its hosting repo.
```

#### `record/plan-audit-deferral` — parsed

```text
- B [field:excess] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Parser correction: Repo Edu owns the parser change.
```

#### `record/plan-repo-edu-deferral` — parsed

```text
- B [area:pkg-application] [cover:cover-analysis-workflow] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:medium] Reader correction: Repo Edu owns the parser change.
```

#### `record/plan-stands` — parsed

```text
- [applies:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/1] The plan stands.
```

#### `record/repo-edu-plan-stands` — parsed

```text
- [applies:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/1] [applies:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/2] The plan stands.
```

## Implementation-plan step

### Production

```text
<implementation-plan> ::= "## Implementation plan" BLANK <step-preface>?<step-list>
<step-preface>        ::= free Markdown without an ordered list
<step-list>           ::= <step>+
<step>                ::= <n>". **"<step-title>"**"["."]" "<host-sentence><step-detail>
<step-title>          ::= non-empty text
<host-sentence>       ::= Hosted in Repo Edu.
                        | Hosted in the plan repo.
                        | Hosted in both repos.
<step-detail>         ::= optional free Markdown in the same list item
```

The first ordered list below the single depth-2 `Implementation plan` heading
is the step list. Its items are numbered by list order. The bold title and host
sentence open each item. A title's optional full stop can sit inside or just after the bold text.

### Examples

#### `plan-step/repo-edu` — parsed

```markdown
# Example

## Implementation plan

1. **Write the parser.** Hosted in Repo Edu. Add the shared reader.
```

#### `plan-step/plan` — parsed

```markdown
# Example

## Implementation plan

1. **Update the doctrine**. Hosted in the plan repo. Link the grammar.
```

#### `plan-step/both` — parsed

```markdown
# Example

## Implementation plan

1. **Route both workflows.** Hosted in both repos. Update each owning file.
```

## Audit ranges

### Production

```text
<execution-and-audits> ::= "### Execution and audits" BLANK <audit-prose>
<audit-prose>          ::= free Markdown containing exactly one <audit-ranges>
<audit-ranges>         ::= "Audit ranges: "<step-scope>(<comma><step-scope>)*"."
```

The audit-range sentence sits in the depth-3 `Execution and audits` subsection
inside the Implementation plan section. Its ranges start at step 1, follow each
other without a gap or overlap and end at the last listed step. Prose may
precede or follow the sentence in the same paragraph.

### Examples

#### `audit-ranges/multiple` — parsed

```markdown
# Example

## Implementation plan

1. **Write the reader.** Hosted in Repo Edu.
2. **Add its fixtures.** Hosted in Repo Edu.
3. **Use the range.** Hosted in Repo Edu.
4. **Update the doctrine.** Hosted in the plan repo.
5. **Update its mirrors.** Hosted in the plan repo.

### Execution and audits

The first three steps change the runner. Audit ranges: 1-2,3, 4-5.
```

#### `audit-ranges/full` — parsed

```markdown
# Example

## Implementation plan

1. **Write the reader.** Hosted in Repo Edu.
2. **Use the range.** Hosted in Repo Edu.
3. **Update the doctrine.** Hosted in the plan repo.

### Execution and audits

Audit ranges: 1-3.
```
