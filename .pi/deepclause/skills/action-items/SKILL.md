---
name: action-items
description: Extract only explicit actions, decisions and open questions from notes or a transcript.
---
# Extract actions and decisions

Workflow **Extract actions and decisions** reads one notes/transcript file and
returns three sections: actions, decisions and open questions, plus a short
summary and the exact word count.

- The model is instructed to list only what the document says. It must not infer
  owners, deadlines or decisions, and writes `None stated` for empty sections.
- `Focus` narrows the extraction but cannot add facts.
- No network access; the document is the only evidence.
