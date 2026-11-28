# DeepClause harness blueprint

This directory is the workspace and fresh-install blueprint. Production is the installed `deepclause serve`, not a custom application host.

- Keep harness artifacts under `.pi/deepclause/`. Do not create or read legacy `.deepclause/` stores.
- Read `.pi/deepclause/AGENTS.md`, `DML_REFERENCE.md`, and `README.md` before changing DML.
- Focus implementation here on DML and linked scripts. **Ask the user before modifying the SDK.** Do not restart their servers or processes without permission.
- Edit `agent.dml`, `lib/*.dml`, and named `skills/` packages, not generated `harness.dml`.
- Assemble explicitly, validate with the installed SDK, and test. No Markdown-to-DML compiler, executable hot-loading, custom conversation loop, or new credential/provider logic.
- Work code is pinned. Source/script changes require a safe explicit deployment restart and a new conversation/run; never silently replay old effects.
- Library policy is not OS containment. Be precise about sandbox/backend limitations and what tests actually verify.
