# Runner document grammar

This reference owns the text forms that only the audit-round runner's code
reads or writes: the watch record, the move list and the split result. No
phase workflow lists it in a `reads` header. The
[round document grammar](round-grammar.md) owns the
[notation](round-grammar.md#notation), the
[common terminals](round-grammar.md#common-terminals) and the commit record
bullet, and the [plan grammar](plan-grammar.md) owns the implementation-plan
step and audit-range sentence.

## Watch record

### Production

```text
<watch-file>    ::= {<stem-string>:<watch-record>, ...}
<watch-record>  ::= {
                    "heads":{
                      "repo-edu":<sha-string>,
                      "plan":<sha-string>
                    },
                    "grade":<grade>,
                    "written":<date-string>
                  }
<grade>         ::= "green" | "amber" | "red"
<stem-string>   ::= a JSON string containing an episode stem
<sha-string>    ::= a JSON string containing a graded short commit sha
<date-string>   ::= a JSON string containing a local YYYY-MM-DD date
```

The file is a JSON object keyed by episode stem. Each entry has exactly the
three fields shown, and `heads` has both repository heads. Updating one entry
keeps the others unchanged.

### Examples

#### `watch/two-heads` — parsed

```json
{
  "example": {
    "heads": {
      "repo-edu": "def456",
      "plan": "abc123"
    },
    "grade": "amber",
    "written": "2026-10-12"
  }
}
```

#### `watch/missing-plan-head` — refused

Refusal: `Watch record is missing the plan head`

```json
{
  "example": {
    "heads": {
      "repo-edu": "def456"
    },
    "grade": "amber",
    "written": "2026-10-12"
  }
}
```

#### `watch/missing-repo-edu-head` — refused

Refusal: `Watch record is missing the repo-edu head`

```json
{
  "example": {
    "heads": {
      "plan": "abc123"
    },
    "grade": "amber",
    "written": "2026-10-12"
  }
}
```

## Move list

### Production

```text
<move-list>      ::= "# Move list" BLANK <source-line> NL <hash-line> NL <area-line>
                     NL <size-line> NL
                     (<moves-meta> BLANK <moves> | <no-split-meta> BLANK <no-split>)
<source-line>    ::= "Source: `"<repo-path>"`"["."]
<hash-line>      ::= "Hash: "<blob-hash>
<area-line>      ::= "Area: "<label>
<size-line>      ::= "Size: "(0 | <n>)" lines"
<moves-meta>     ::= <remaining-line> NL (<designer-line> | <repair-lines>)
<no-split-meta>  ::= <designer-line> | <picker-line> <unpicked-lines>
<remaining-line> ::= "Remaining: "(0 | <n>)" lines"
<designer-line>  ::= "Designer: "<writer>
<repair-lines>   ::= <picker-line> NL <picked-line> <unpicked-lines>
<picker-line>    ::= "Picker: "<writer>
<picked-line>    ::= "Picked: "<design-ref>
<unpicked-lines> ::= (NL "Not picked: "<design-ref>)*
<design-ref>     ::= <n>" "<writer>
<writer>         ::= <tag>" ("<model>" "<effort-name>")"
<moves>          ::= "## Moves" BLANK <move>(BLANK <move>)*
<move>           ::= "### "<n>". `"<repo-path>"`"["."] BLANK
                     "Responsibility: "<sentence> NL
                     "Ranges: "<line-range>(<comma><line-range>)* NL
                     "Size: "<n>" lines"
<line-range>     ::= <n> | <n>"-"<n>
<no-split>       ::= "## No split" BLANK "Result: "<list-result>". "<one-line-reason>
<list-result>    ::= fine | needs-plan
<repo-path>      ::= a path relative to the Repo Edu root, without "`" or a line break
<sentence>       ::= non-empty text on one line
```

A move list opens with the source path, its Git blob hash, its primary area ID
and its size in lines before any move. Count every source line, including blank
lines and a final line without a newline. An empty file has zero lines. Every
range uses the line numbers of that same content.

`<tag>`, `<model>` and `<effort-name>` follow the
[subject grammar](subject-grammar.md). A move list with moves gives the lines
left in the source as `Remaining:`. The remaining count is the source size minus
the lines moved across all targets, floored at zero.

A designer's own design names its designer as `Designer:`. A list the picker
repaired names the picker as `Picker:` instead and the design it repaired as
`Picked:`, with that design's number and its writer. A list the picker wrote
then gives one `Not picked:` line in the same form for each judged design the
picker did not pick, in number order. A repair of the only judged design has no
such line. A design picked unchanged keeps its text, so it stays in the
designer's form.

Each move names one target file and the ranges of complete top-level statements
that go there. The moves are numbered from 1 without gaps, in the order the
statement move tool carries them out, and no target appears twice. A target's
ranges go to it in the order given. A range is one line or two line numbers
whose second is not smaller than its first, and it includes both ends. The
responsibility line states in one sentence what the target holds. Each move ends
with `Size:`, the sum of lines across its ranges. Both `Remaining:` and each
target `Size:` count moved range lines only, without generated imports or
formatting changes.

The no-split form gives `Designer:` or `Picker:` (for the picker's own no-split
design) and no `Remaining:` line. The picker's own no-split design picks none,
so it has no `Picked:` line and gives a `Not picked:` line for every judged
design. The form gives the
result `fine` when the file should stay whole or `needs-plan` when its division
needs a plan. The reason follows the result on the same line.

The document holds nothing else. The reader ignores whitespace at either end of each line.
One or more empty lines count as one `BLANK`.

### Examples

#### `move-list/moves` — parsed

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
Area: pkg-domain
Size: 120 lines
Remaining: 21 lines
Designer: gbx (gemini-4-neon xhigh)

## Moves

### 1. `packages/domain/src/roster-names.ts`

Responsibility: Builds and compares the display names of roster members.
Ranges: 10-40, 52-60
Size: 40 lines

### 2. `packages/domain/src/roster-import.ts`

Responsibility: Reads a roster from an imported student list.
Ranges: 61-118, 120
Size: 59 lines
```

#### `move-list/repaired-moves` — parsed

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
Area: pkg-domain
Size: 120 lines
Remaining: 21 lines
Picker: abx (claude-opus-5-5 xhigh)
Picked: 1 gbx (gemini-4-neon xhigh)
Not picked: 2 obx (gpt-5.6-sol xhigh)

## Moves

### 1. `packages/domain/src/roster-names.ts`

Responsibility: Builds and compares the display names of roster members.
Ranges: 10-40, 52-60
Size: 40 lines

### 2. `packages/domain/src/roster-import.ts`

Responsibility: Reads a roster from an imported student list.
Ranges: 61-118, 120
Size: 59 lines
```

#### `move-list/no-split` — parsed

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
Area: pkg-domain
Size: 120 lines
Designer: obx (gpt-5.6-sol xhigh)

## No split

Result: needs-plan. The seam between names and imports cuts through one function.
```

#### `move-list/picker-no-split` — parsed

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
Area: pkg-domain
Size: 120 lines
Picker: abx (claude-opus-5-5 xhigh)
Not picked: 1 obx (gpt-5.6-sol xhigh)
Not picked: 2 gbx (gemini-4-neon xhigh)

## No split

Result: fine. The file holds one responsibility.
```

#### `move-list/short-hash` — refused

Refusal: `Move list hash must be forty lowercase hexadecimal characters`

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e5
Area: pkg-domain
Size: 120 lines
Designer: abx (claude-opus-5-5 xhigh)

## No split

Result: fine. The file holds one responsibility.
```

#### `move-list/numbering-gap` — refused

Refusal: `Move list move 2 is numbered 3`

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
Area: pkg-domain
Size: 120 lines
Remaining: 31 lines
Designer: abx (claude-opus-5-5 xhigh)

## Moves

### 1. `packages/domain/src/roster-names.ts`

Responsibility: Builds and compares the display names of roster members.
Ranges: 10-40
Size: 31 lines

### 3. `packages/domain/src/roster-import.ts`

Responsibility: Reads a roster from an imported student list.
Ranges: 61-118
Size: 58 lines
```

#### `move-list/reversed-range` — refused

Refusal: `Move list move 1 has the range 40-10, whose end comes before its start`

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
Area: pkg-domain
Size: 120 lines
Remaining: 89 lines
Designer: abx (claude-opus-5-5 xhigh)

## Moves

### 1. `packages/domain/src/roster-names.ts`

Responsibility: Builds and compares the display names of roster members.
Ranges: 40-10
Size: 31 lines
```

#### `move-list/repeated-target` — refused

Refusal: `Move list names the target packages/domain/src/roster-names.ts in moves 1 and 2`

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
Area: pkg-domain
Size: 120 lines
Remaining: 80 lines
Designer: abx (claude-opus-5-5 xhigh)

## Moves

### 1. `packages/domain/src/roster-names.ts`

Responsibility: Builds the display names of roster members.
Ranges: 10-40
Size: 31 lines

### 2. `packages/domain/src/roster-names.ts`

Responsibility: Compares the display names of roster members.
Ranges: 52-60
Size: 9 lines
```

#### `move-list/unknown-result` — refused

Refusal: `Move list result must be fine or needs-plan`

```markdown
# Move list

Source: `packages/domain/src/roster.ts`
Hash: 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
Area: pkg-domain
Size: 120 lines
Designer: abx (claude-opus-5-5 xhigh)

## No split

Result: skipped. Another run changed the file.
```

## Split result

### Production

```text
<split-result-line> ::= "SPLIT RESULT: "<split-result>
<split-result>      ::= {"result":<result-word>,"hash":<hash-string>,"message":<message-string>}
<result-word>       ::= "made" | "designs-saved" | "designed" | "fine" | "needs-plan" | "skipped" | "checks-failed"
<hash-string>       ::= a JSON string containing a <blob-hash>
<message-string>    ::= a JSON string containing non-whitespace text
```

A split call that finishes prints one split result line last. The JSON object
has exactly the three fields shown. `split try` and `split print-next` judge no
file and print no split result line.

1. `made`: the split was made and committed.
2. `designs-saved`: the designs were saved. The message gives the pick command.
3. `designed`: the pick chose a design. The message names its path.
4. `fine`: no split, because the file should stay whole.
5. `needs-plan`: no split, because the file needs a plan.
6. `skipped`: no split, because the call was skipped.
7. `checks-failed`: no split, because the checks or the tests failed and the
   files are back as they were. The message names the failed command and the
   log that holds its output.

The hash names the content of the source file that the design session read.
The message says why, and may span lines inside its JSON string. A move list's
no-split form uses the words `fine` and `needs-plan` with these meanings.

### Examples

#### `split-result/made` — parsed

```text
SPLIT RESULT: {"result":"made","hash":"3b18e512dba79e4c8300dd08aeb37f8e728b8dad","message":"packages/domain/src/roster.ts was split into 2 new files."}
```

#### `split-result/designed` — parsed

```text
SPLIT RESULT: {"result":"designed","hash":"3b18e512dba79e4c8300dd08aeb37f8e728b8dad","message":"/plan-evidence/splits/packages/domain/src/roster.ts/design-01.gbx.md"}
```

#### `split-result/designs-saved` — parsed

```text
SPLIT RESULT: {"result":"designs-saved","hash":"3b18e512dba79e4c8300dd08aeb37f8e728b8dad","message":"pnpm audit-round split pick packages/domain/src/roster.ts 1 2"}
```

#### `split-result/checks-failed` — parsed

```text
SPLIT RESULT: {"result":"checks-failed","hash":"3b18e512dba79e4c8300dd08aeb37f8e728b8dad","message":"pnpm check failed. Output: /plan-evidence/splits/packages/domain/src/roster.ts/call-02-run.log"}
```

#### `split-result/unknown-result` — refused

Refusal: `Expected made, designs-saved, designed, fine, needs-plan, skipped or checks-failed`

```text
SPLIT RESULT: {"result":"split","hash":"3b18e512dba79e4c8300dd08aeb37f8e728b8dad","message":"The split was made."}
```

#### `split-result/short-hash` — refused

Refusal: `Split result hash must be forty lowercase hexadecimal characters`

```text
SPLIT RESULT: {"result":"fine","hash":"3b18e5","message":"The file holds one responsibility."}
```

#### `split-result/empty-message` — refused

Refusal: `Split result needs a message`

```text
SPLIT RESULT: {"result":"skipped","hash":"3b18e512dba79e4c8300dd08aeb37f8e728b8dad","message":" "}
```
