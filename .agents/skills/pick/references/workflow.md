---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../design/references/workflow.md
  - ../../../../tools/statement-move/CLAUDE.md
  - ../../../../tools/architecture-check/src/area-model.json
---

# Choose a split design

Apply the simple-words requirement throughout and skip its confirm-and-wait step. This fresh session
chooses among the saved designs named for the pick. Read the source whole and every supplied design
in design number order. The phase arguments give the source path, its Git blob hash and the designs.
Each design has a number and an absolute path. The arguments carry no result of a trial with the
statement move tool: the runner tries a design when it is carried out or when the user asks.

## Judge the designs

Use the [design workflow](../../design/references/workflow.md) for the division rules. Apply the
same measure to every design. A separate responsibility can save a later session reading unrelated
code. A change crossing several files costs time finding them and following names between them.

1. Should the file be split at all?
2. Does each target hold one responsibility?
3. Does a cut divide code that belongs together?
4. Are statements in the right places, and do the target names and areas fit?

Choose one whole design, including a designer's no-split design when it fits. When lists are equal,
choose the one with fewer targets. You may give your own no-split design only when every move list
fails the first question.

A blocked design names its cure under the design workflow's
[Name the cure](../../design/references/workflow.md#name-the-cure). Judge that word by the same
tests, because the user acts on it. When the designs agree that the file is blocked and name
different cures, choose the design whose cure fits the source. Your own blocked design names its
cure the same way.

## Repair a fault

A repair needs a fact visible in the source, the target's responsibility sentence or the area model.
A target may contain a statement outside its stated responsibility. Its path may leave the source's
primary area. A test target may import another test target and run its tests twice.

You may move statements between the chosen targets or back to the source, remove a target or change
a path. Keep to the chosen division. A preference for another cut belongs in the choice. A repair
adds no target and takes nothing from a competing design.

## Return the pick

Use the supplied schema. Give one or two sentences about each design's strengths
and faults in its judgement field. Give the main reason for the choice and state
each repair with the fact that requires it. Case:
[`pick-report`](../../../../../plan/CASES.md#pick-report).

1. For an unchanged design, return its number and a null replacement.
2. For a repair, return the original design's number and the complete repaired move list.
3. For your own no-split result, return a null number and the complete no-split design.

The runner writes the pick report and any new design. Make no file changes,
commits or ruling requests. End under the shared
[Runner result](../../../references/round-protocol.md#runner-result).
