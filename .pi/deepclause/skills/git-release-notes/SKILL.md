---
name: git-release-notes
description: Write release notes from a local repository's commit history.
---
# Release notes from git

Workflow **Release notes from git** reads commits with `git log --since` (max
200) and asks the model to group them into Added/Changed/Fixed/Other, citing
short hashes.

- Only commits in the list may be used; no invented features, dates, authors or
  issue numbers. Breaking changes are mentioned only when a subject says so.
- `Since` is a git `--since` expression (`14 days ago`, `2026-11-01`).
- An empty range is reported as empty and skips the model call.
- Requires `git` in the execution backend and a repository inside the workspace.
