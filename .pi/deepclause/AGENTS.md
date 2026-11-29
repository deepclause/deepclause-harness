# Authoring this harness

Read the bundled `DML_REFERENCE.md` and the root README before editing executable DML. Programs are authored directly; Markdown compilation is unavailable.

## Ordinary agent versus workflow

`agent.dml` declares a normal `shell(kind: agent, …)` with existing SDK hooks. Do not add an `input/chat` loop or infer an `agent_main`. `agent_main/N` is only needed for positional one-shot run programs, with all arguments treated as inputs.

Create workflows in `skills/<lowercase-hyphen-name>/workflow.dml`. Declare literal `workflow(_{name:…,goal:…,inputs:[…],outputs:[…]}).` metadata, plus the backing predicate. The SDK can derive a standalone workflow shell from this declaration; assembly also emits ordinary `shell.workflows` entries for the combined Agent harness. Use one workflow per source file for independent editing. Assembly preserves hashed ownership in `harness.workflows.json`; editors expose only that workflow's own code/assets, with shared policy/helpers pinned read-only. Do not hand-edit the generated manifest or copy flattened harness code into a workflow author. Prefix owned predicates/schema/script link names with `wf_<name_with_underscores>_`. Actual predicate arguments are inputs then outputs. Bind all outputs and return normally, not through `answer/1`.

Keep `SKILL.md` portable: name, description, instructions and relative resource paths. It may describe a DML workflow but never becomes executable code itself. Treat installed DML/scripts as trusted reviewed code; do not auto-install or activate downloaded content.

## Model operations and tools

- `prompt` is an isolated tool-free typed model step.
- `task` uses DML memory and explicitly scoped nested tools; `llm` uses explicit messages and no tools.
- Use typed variables (`string`, `integer`, `list`, `schema`) and pass actual data between steps.
- `with_fresh_memory` plus `with_tools` defines worker context/tool boundaries. Do not offer workers Delegate/Watch/Schedule.
- Main Work tools and nested `tool/3` annotations are separate declarations; use one backing implementation and thin adapters.
- Python runs via registered Bash and argv-safe `bp_run_script`, not a Python tool or `run_script` probe. Link helper files with `script_file(Name,"workspace/relative/path")`.
- Use `bp_json_text` for JSON returned across a Work string boundary. `json_text` alone may yield an atom.
- Only the host provides models, authentication, cancellation and actual execution capabilities. Never infer providers or ask for API keys.

## Logic and effects

Prefer small deterministic orchestration. Use one successful solution for tasks, commands, files and process launches. Backtracking does not undo external effects. Use explicit branches and failure handling; do not retry effects after cancellation or restoration.

Use CLP only for real bounded constraints, with domains established before labeling. No infinite polling in native pure predicates. Service loops must yield through receive/sleep and have explicit limits. The task coordinator is passive and deliberately does not spawn its tracked workers: parent/child links would propagate abnormal exits back into it.

## Paths, state and policy

Use workspace-relative paths, explicit inputs and unique output paths for parallel writers. Session transcripts, hook state, process state and deliverables have different lifetimes. Do not persist agent references or claim saved running records mean live execution.

Policy callbacks allow/deny operations; they cannot expand host/sandbox authority. A broad shell can bypass application-specific semantic wrappers unless the actual backend/network/credentials restrict that path. Never describe a tool list as filesystem isolation.

## Conservative changes and validation

Inspect an existing skill and its callers first. Preserve its interface and user files unless the requested change requires otherwise. Do not modify the SDK without asking the user.

From the workspace root:

1. `python3 .pi/deepclause/scripts/assemble.py`
2. `node .pi/deepclause/scripts/validate.mjs`
3. Run the Python and SDK integration tests documented in README.
4. Explain exactly what changed, how users invoke it, and any unverified behavior.

Users run workflows from serve's chooser or ask the agent to use `run_workflow`. Adding files requires explicit assembly and safe server restart; the running server does not hot-reload.

## Effects inside branches

Host effects (`exec/2`, `run_script/3`, `prompt/N`, `task/N`, `agent_send/3`,
workflow calls) belong at the **top level of a clause body**. When such a call
sits inside the branch of an `-> ;` construct, bindings made after the effect
can be lost even though the goal "succeeds". This is why the bundled network
workflows fetch first, then branch in a separate pure predicate:

```prolog
fetch_one(URL, Items, Failure) :-
    authorize(URL),
    fetch(URL, Result),          % effect, top level
    classify(Result, Items, Failure).   % pure; may use -> ; freely

classify(Result, Items, []) :- get_dict(ok, Result, true), !, ...
classify(Result, [], [Note]) :- ...
```

Prefer two clauses (or a pure helper) over wrapping an effect in a branch.
