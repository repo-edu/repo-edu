# Plan document grammar

This reference owns the plan forms the audit-round runner reads: the
implementation-plan step and the audit-range sentence. The
[round document grammar](round-grammar.md) owns the
[notation](round-grammar.md#notation), the
[common terminals](round-grammar.md#common-terminals) and the commit record
bullet. The [runner grammar](runner-grammar.md) owns the watch record, move
list and split result.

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
