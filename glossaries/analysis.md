# Analysis

## Terms

- **Person database**: the analysis model that groups the Git author name and
  email pairs found across every commit in one repository into persons, each
  with one canonical name and email, its other pairs as aliases and a commit
  count. A run builds it once before any filter, and commit views, line
  history and examination all look authors up in it without adding entries.
