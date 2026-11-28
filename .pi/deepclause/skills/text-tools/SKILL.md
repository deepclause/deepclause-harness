---
name: text-tools
description: Count words, lines, and characters in an existing UTF-8 text file, or uppercase supplied text using deterministic DML workflows.
---
# Text tools

Use the registered workflows:

- **Text statistics**: input `File`, an existing workspace-relative UTF-8 file. Returns `Report`, a JSON string with exact byte, character, line, and whitespace-delimited word counts. Files must be at most 8 MiB. Empty text has zero lines; a final newline does not add an extra empty line.
- **Uppercase text**: input `Text`, a string. Returns `Upper`, the uppercased text.

Use `run_workflow` in the main agent. A workspace subagent can use its `bp_run_workflow` tool with the exact workflow name and a JSON object string containing the declared input fields. An analysis subagent has no tools and cannot execute these workflows.

The linked `statistics.py` runs through Bash and Python. Its paths are relative to the workspace, not to the caller's home directory. It refuses symlinks, traversal, private serve state, invalid UTF-8, and oversized inputs. It never modifies the file.

These are deterministic utilities, not a semantic review. Do not infer that a document is correct merely because it has been counted.
