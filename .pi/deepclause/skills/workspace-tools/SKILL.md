---
name: workspace-tools
description: Inspect, edit, and verify files in this workspace using sandboxed shell commands and Python. Use for general file-processing tasks.
---
# Workspace tools

Use Shell for filesystem work and computation. Run Python through Shell; there is no separate Python tool.

- Paths are relative to the active workspace; a sandbox may expose it as `/workspace`.
- Inspect files before editing, preserve existing user content, and make targeted changes.
- Pass data using argv or safely quoted literals. Do not interpolate untrusted data into executable shell syntax.
- Check exit codes and inspect the resulting file before claiming it was saved or changed correctly.
- Keep large output in an artifact; return a short summary and its relative path.
- Avoid concurrent writes to the same file. Give independent workers separate output paths.
- Do not read credentials, private serve state, or unrelated mounted files. Workspace helpers refuse traversal and symlinks; Shell's real boundary is the configured execution backend.
- A successful command is evidence only of what it actually checked. State verification limits.
- Do not edit or activate trusted harness, policy, or workflow code during ordinary Work. Propose an authoring change and ask the user to review it.
