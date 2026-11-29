---
name: weekly-brief
description: Compose per-file summaries into one weekly brief by reusing the Summarize document workflow.
---
# Weekly brief

Workflow **Weekly brief** lists Markdown files in a directory (up to 5), calls the
published **Summarize document** workflow for each one through
`run_workflow/3`, and combines those summaries into a single brief that cites
each file.

- Requires `serve`: `run_workflow/3` is a host capability in a user-started run
  (it is not available in a plain REPL or draft test).
- The root run pins the workflow catalog, so a publication during the brief
  cannot change the child workflow halfway through.
- Failed child summaries are reported as failures in `Summaries`; the model may
  not fill the gap from its own knowledge.
- No network access.
