---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../../tools/statement-move/CLAUDE.md
  - ../../../../tools/architecture-check/src/area-model.json
---

# Split design workflow

The header's files are part of this workflow. Paths are relative to this file.
The runner supplies them whole. Read each file once. Apply the `simple`
requirement to the whole session and skip its confirm-and-wait step.

A design session reads one source file whole and gives one design of three
kinds: the file is fine, the file is blocked, or a move list. It changes no code and
writes no file. Other listed designers read the same source independently. The
runner saves each design. Any picker session belongs to the pick stage, and
the move trial belongs to the call that carries a design out or to a `split try` call.

The phase arguments are exactly:

1. the source file's path, relative to the Repo Edu root
2. the blob hash of the source's content, which the runner read before this
   session started
3. this designer's density, `normal` or `coarse`

The runner writes each saved design as Markdown. The statement move tool's
[documentation](../../../../tools/statement-move/CLAUDE.md) owns which ranges a
move admits and how the tool carries out a whole list.

## Read the file

Read the source file whole, numbering blank lines too. Search the workspace
for the files that import it and read them and the files it imports as far as
you need them to judge its seams.

## Judge whether to split

First judge whether the file should be split at all. Ask three questions:

1. Does the file hold more than one responsibility?
2. Does it have natural seams?
3. Would splitting the file improve AI efficiency?

A split saves reading when work on one responsibility can leave the others
unopened. It costs reading when one change needs several files and the reader
must find them and follow the names between them. Judge both costs by the
responsibilities in the source.

Size made the file a candidate, but size never decides the design. A large file
that holds one responsibility is fine. No line count, metric or other
mechanical rule decides the kind of design.

## Choose the design

Give exactly one design:

1. **The file is fine.** Your judgement on the three questions is that it
   should stay whole.
2. **The file is blocked.** Its division needs more than moves of complete
   top-level statements, so something must change before it can be split. A
   blocked design names that change under [Name the cure](#name-the-cure). This
   holds in three cases:
   1. A seam cuts through one function, class or hook.
   2. The split changes something other files rely on. For example, another
      package imports a statement that would move from a non-entry file. The
      statement move tool repoints imports only inside the source's package and
      preserves exports only when `exports` in the package manifest matches the
      source under `source` (exact or wildcard), so moving a cross-package
      import out of a non-entry file would fail the checks after the write.
      Files matched by manifest `exports` (`source`) are not blocked on
      cross-package imports because the tool re-exports moved public names at
      the entry. Inside the package the tool repoints imports and re-exports
      alike, so a file there that passes the source's names on is no such case.
   3. No target path keeps the source's area, under [Targets](#targets).
3. **A move list.** The file divides between complete top-level statements.

## Name the cure

A blocked design names the one change that would let the file be split. The
user acts on that word: a chat can make a lift, a redesign waits for a plan and
a tool fault waits for a fix. Give one of these cures:

1. **`lift`.** A hand edit that keeps behaviour makes each seam a complete
   top-level statement. The code moves as it stands into a named function, hook,
   component or test group. No state changes its owner, and no other file
   changes what it calls, passes or reads.
2. **`plan`.** Freeing a seam changes which part owns state or what other files
   call, pass or read. A split that needs a new area under [Targets](#targets)
   belongs here too. Each is a redesign, and a redesign needs a plan.
3. **`tool`.** The division lies between complete top-level statements and
   changes no behaviour, but the statement move tool cannot carry it out. A
   statement that another package imports from a non-entry file is one example:
   only its path would change, and the tool repoints imports inside the
   source's package alone while preserving exports only for manifest `exports`
   (`source`) entries.

Judge a lift by the file as it would stand after the edit. Ask the three
questions of [Judge whether to split](#judge-whether-to-split) again of the
parts the lift would free. A part that still passes many values to and from the
rest cannot be worked on alone, so lifting it only regroups the code. When no
lift frees a part worth moving, the file is `fine` if it holds one
responsibility and needs `plan` if its state has the wrong owner.

When the seams need different cures, name the cheapest cure that alone frees a
split worth making. A lift is the cheapest and a plan the dearest. The reason
then says which seam needs which cure. Case:
[`split-cure`](../../../../../plan/CASES.md#split-cure).

## Write the move list

Write the moves under these rules:

1. **Number of targets.** Add a target only where it improves AI efficiency.
   At `normal` density, weigh both costs and favour fewer targets when in doubt.
   At `coarse` density, move a group only where work on it almost never needs
   the rest of the file, accepting larger files.
2. **Ranges.** Every range names lines of the file as you read it, before any
   move. Do no arithmetic between moves: the tool follows each range through
   the moves before it. A range holds complete top-level statements: no
   statement may start or end outside it, it holds no import and it holds
   every declaration of an overloaded function. No statement sits in two
   ranges. A statement that no range names stays in the source.
3. **Order.** List the moves in the order the tool carries them out. In a test
   file, first move the shared helpers to a module that holds no tests, then
   move the tests. A test file that imports another test file runs that file's
   tests again.
4. **Responsibility.** Give each target one sentence that states the one
   responsibility it holds. The picker checks these sentences against the file.
5. **Names.** Name each target after what it holds, in the naming style of its
   folder.
6. **Public package entries.** When the source matches `exports` (`source`) in
   its package manifest, the entry re-exports moved public names from each
   target. Targets moved out of a public entry must therefore not depend on
   declarations left in that entry: move base declarations out or turn the
   entry into a re-export barrel, and keep no private helper exported on the
   entry. In `packages/domain`, also avoid moving into an existing later module
   in `DOMAIN_MODULE_ORDER` (`tools/architecture-check/src/graph-policy.ts`),
   because the entry's re-export reverses the allowed dependency order.

### Targets

Every target joins the source's primary area. Return that area's ID in the design.

The area model decides each file's area from its path alone. Each partition
area has member patterns, and some also have `exclude` patterns. Each pattern
is a regular expression that is matched against the path relative to the Repo
Edu root. A partition area owns a path when one of its member patterns matches
the path and none of its `exclude` patterns does. The source's area is the
partition area that owns the source's path. Choose each target path so that the
source's area owns it and no other partition area does. Several areas
match files by exact name or by name prefix, so a path without that name or
prefix lands in another area or in none. When no path fits a target, the file
is blocked, because a split that needs a new area needs a plan.

## Return the design

Return the design in the supplied schema with the primary area ID and one of
these results.

1. A move list gives each target, its responsibility and its inclusive line
   ranges in execution order.
2. A `fine` or `blocked` design gives its reason on one line. A `blocked`
   design also gives its cure, and its reason names what stands in the way and
   what the cure must change.

The runner writes the source path, hash and line count from the source snapshot.

Change no file and run no command that changes a tracked file. That includes
the statement move tool's single-range form, which writes, and every formatter.
Commit nothing.

End under the shared round protocol's
[Runner result](../../../references/round-protocol.md#runner-result): `finished`
when the design is complete, and `failed` with a short reason when it is not.
