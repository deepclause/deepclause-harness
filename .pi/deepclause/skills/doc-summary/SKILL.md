---
name: doc-summary
description: Summarize a workspace document with exact word counts, key points and open questions.
---
# Summarize document

Workflow **Summarize document** reads one workspace text/Markdown file (max 8
MiB), reports exact counts from `docs.py`, and asks the model for a summary in
the requested style plus key points and open questions.

- No network access and no outside knowledge: the prompt contains the document
  text only (bounded to 2,000–20,000 characters).
- `Words` and `ReadingMinutes` are measured, not estimated by the model.
- `MaxWords` only guides the summary length; it is not a hard truncation.
- Invalid UTF-8 is decoded with replacement; the source file is never modified.
