---
name: csv-profile
description: Profile a CSV file with exact column statistics and grounded observations.
---
# CSV profile

Workflow **CSV profile** parses one CSV file (comma, semicolon, tab or pipe) and
returns a Markdown table, the full JSON profile, and model observations.

- Every number (rows, nulls, uniqueness, min/median/max/mean, top values) comes
  from linked Python; the model may only describe those numbers.
- `MaxRows` bounds the rows used for statistics; `TopN` bounds the value list.
  Truncation and malformed rows are stated explicitly.
- No network access. The file is read, never written.
