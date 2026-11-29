---
name: diff-review
description: Review a local git diff for risks and missing tests using only the shown change.
---
# Diff review

Workflow **Diff review** reads `git diff --numstat` and a bounded unified diff
between two refs (50..2000 lines) and returns a summary, risks, missing tests and
per-file line counts.

- Counts (`Added`, `Deleted`, `Files`) come from git; the model reviews only the
  shown hunks and must say when the diff was truncated.
- Empty ranges are reported without a model call.
- Risks and tests must be tied to the shown change; no invented files or
  behaviour.
- Requires `git` in the execution backend and a repository inside the workspace.
