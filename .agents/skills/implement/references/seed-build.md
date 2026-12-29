---
reads:
  - workflow.md
  - ../../../references/subject-grammar.md
  - ../../../references/round-grammar.md
---

# Seed-build workflow

This workflow runs one coder building a fix for a file-audit seed in its own
copy of Repo Edu. Follow [the implement workflow](workflow.md) for everything
except the two differences below, which follow from having no plan.

The phase arguments are:

1. the seed name
2. the resolved model release this implementer runs
3. the launched effort this implementer runs

The prompt supplies the seed under `Seed (as given):`.

## Differences from a plan step

1. **Brief.** Fix the fault described in the supplied seed in this copy of Repo
   Edu instead of implementing a numbered plan step. Do not answer whether a
   plan is needed: the file audit already answered that when it wrote the seed.
2. **Commit.** Land exactly one build commit in this copy of Repo Edu. Write
   the subject from the tag onward under `T1` in `subject-grammar.md`. The
   hook supplies `<seed>/try-<n>-build-<i>` so the log identifies the build
   even after `keep`. See `seed-try-form` in `../plan/CASES.md`. Open the
   body with the single model record
   (`<resolved-model> <launched-effort>`) and no active-time line (the runner
   counts build time itself, so skip the implement workflow's clock readings).
   Include a graded Repo Edu commit record bullet for each concern the build
   closes, the seed's fault among them, followed by the untiered burden
   explanation bullet and the seed as given so a later commit audit can judge
   the build against it.
