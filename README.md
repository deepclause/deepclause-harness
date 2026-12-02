# DeepClause Harness

A working general-purpose agent and a pack of reusable workflows for
[DeepClause](https://github.com/deepclause/deepclause-sdk). Everything is one
inspectable **DML** program: typed model calls, Prolog logic, Python and CLP
constraints, executed by `deepclause serve` with forms, history, schedules,
cancellation and an optional Agent inbox. No extra framework, queue or compiler.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/deepclause/deepclause-harness/main/scripts/install.sh | bash
```

The repository is **private today**, so until it is public use the authenticated
variant (or clone and run `./scripts/install.sh`):

```sh
gh api repos/deepclause/deepclause-harness/contents/scripts/install.sh \
  -H 'Accept: application/vnd.github.raw' | bash
```

The installer puts the harness source in **`~/.deepclause/harness`**, installs a
local `deepclause-sdk` (`^0.7.1`), prepares a **clean Agent workspace** in
`~/.deepclause/workspace`, saves the model (pi login when needed), validates the
assembly and installs the `deepclause-harness` command in `~/.local/bin`. Then:

```sh
deepclause-harness start          # sandboxed AgentVM + network
# deepclause-harness start --local   no sandbox, no network
```

Open the authenticated URL it prints (`http://127.0.0.1:8080/#token=…`). The
Agent sees only the workspace and its `.pi/deepclause/` runtime tree, not the
harness source checkout. `deepclause-harness doctor`, `workspace`, `model`,
`login` and `--help` cover the rest. Sandbox, Python, WSL and Windows details are
in [docs/INSTALL.md](docs/INSTALL.md). For local development against an
unreleased SDK checkout, add `--sdk-path ../deepclause-sdk`.

![A finished workflow run with typed outputs](docs/images/run-result.png)

## Why DML

A prompt can summarise, but it cannot compute reliably. DML keeps the two apart:

- **Deterministic work is code.** Word counts, CSV statistics and the CLP optimum
  come from Python and `clpfd`. The model never reports those numbers.
- **Judgement is a typed call.** Each `task/N`/`prompt/N` has declared, validated
  outputs — no brittle text scraping, no silent fallback to model knowledge.
- **The programme is the artifact.** Inspect it, diff it, version it, test it and
  schedule it. The same file runs from the CLI, the REPL or the web UI.

From **Budget portfolio (CLP)** — a real constrained solution, not an estimate:

```prolog
wf_budget_portfolio_run(Items, Budget, Currency, Selection, TotalCost, TotalValue, Report, Count) :-
    bp_run_script(wf_budget_portfolio_docs, ["portfolio", Items], Parsed),
    bp_ok(Parsed),
    get_dict(items, Parsed, ItemList),
    wf_budget_portfolio_vectors(ItemList, Names, Costs, Values, Flags),
    Flags ins 0..1,
    scalar_product(Costs, Flags, #=<, Budget),
    scalar_product(Values, Flags, #=, TotalValue),
    once(labeling([max(TotalValue)], Flags)),          % exact optimum
    scalar_product(Costs, Flags, #=, TotalCost),
    wf_budget_portfolio_partition(Names, Costs, Values, Flags, Selected, Excluded),
    wf_budget_portfolio_selected_text(Selected, Currency, Selection),
    wf_budget_portfolio_prompt(/* facts only */ Prompt),
    prompt(Prompt, string(Report)).
```

## First run

Requirements: Node.js 22+, Python 3.10+ (workflow helpers), and model access
through pi or `--backend env`. The installer handles the SDK and the harness;
the harness never asks for keys or chooses a provider.

Open the authenticated URL, click a workflow, and use a file from
`~/.deepclause/workspace/examples/inputs/` (meeting notes, a sales CSV, a budget
list, a sample image). The workspace is `~/.deepclause/workspace` by default.

![The Work home with the bundled workflow catalog](docs/images/work-home.png)

From the CLI or REPL (the SDK is local to the install, the harness runs in the
same clean workspace):

```sh
~/.deepclause/harness/node_modules/.bin/deepclause repl --mode work \
  --harness ~/.deepclause/workspace/.pi/deepclause/harness.dml
```

## Included workflows

Run from the sidebar, the API or (as a tool) the agent. Only the two retrieval
workflows need network access.

| Workflow | Inputs | What it returns |
| --- | --- | --- |
| **Summarize document** | File, Style, MaxWords | Exact counts + grounded summary, key points, open questions |
| **Extract actions and decisions** | File, Focus | Only explicit actions, decisions and questions |
| **CSV profile** | File, MaxRows, TopN | Python-computed table/profile + observations using only those numbers |
| **Budget portfolio (CLP)** | Items, Budget, Currency | Exact `clpfd` optimum + a grounded explanation |
| **Release notes from git** | Repo, Since, Version, MaxCommits | Grouped notes citing real commits |
| **Diff review** | Repo, Base, Head, MaxLines | Exact line counts + risks and missing tests from the shown diff |
| **Image understanding** | File, Question, Detail | Attach one image and answer a focused question about it; needs an image-capable model |
| **Weekly brief** | Directory, MaxFiles | Per-file summaries (via **Summarize document**) combined into one brief |
| **Text statistics** | File | Exact bytes/characters/lines/words |
| **Uppercase text** | Text | The smallest authoring template |
| **Send Agent message / List receiving Agents / Broadcast message** | — | Agent messaging and discovery |
| **Summarize web page** | URL, Question, AllowPrivate | One bounded fetch + grounded summary with source and retrieval time |
| **News feed digest** | Feeds, Topic, MaxItems, AllowPrivate | Deduped, date-sorted feed items + a brief citing outlets and links |

Sample inputs live in [`examples/inputs`](examples/inputs). Each bundle has a
`SKILL.md` with its contract and limits.

![A typed workflow form](docs/images/workflow-form.png)

## How it runs

`deepclause serve` hosts one Work Agent and the workflow catalogue.

- The **Agent** gets 14 bounded tools: Shell, Delegate, Tasks, Cancel, Watch,
  Schedule, Skills, LoadSkill, Preview, ShowMedia, ShowHtml, ReceivingAgents,
  SendMessage, BroadcastMessage. Workers are tool-free analysis or guarded workspace
  profiles; neither can delegate or schedule.
- **Workflows** are typed entry points with declarations, descriptions and
  defaults. A run pins its code, linked assets and inputs, so later edits cannot
  change a finished result.
- The **author view** is a normal conversation next to the code, with diffs,
  history restore and linked-file previews. Commits publish; they do not run.
- **Drafts** execute with the server's real host tools, so tests are real.
  Transactions undo DML edits, not external effects.

![The workflow author beside editable DML](docs/images/author.png)

## Extend it

1. Create `.pi/deepclause/skills/<slug>/workflow.dml` with one `workflow/1`
   declaration and its implementation (prefix package predicates `wf_<slug>_`).
2. Add linked helpers with `script_file(Name, "path")`; they are captured with the
   workflow and resolved at run time.
3. Write `SKILL.md` describing inputs, outputs and limits.
4. `npm run check` — assembles, statically validates, and runs the test suites.
5. Open the UI, use **Workflow settings** to name it, then **Test draft**.

Or ask the Work Agent to edit a workflow: it uses the same authoring path, and
you review the diff before publishing. Shared policy in
`lib/policy.dml` is host-pinned and read-only to authors.

## Network and safety

`deepclause-harness start` enables AgentVM networking because two bundled workflows retrieve
public data. Network access is otherwise an explicit flag
(`--sandbox --allow-network`).

- `scripts/net.py` enforces `http(s)` only, bounded size/time, redirect
  re-checks, and refuses loopback/private/link-local hosts unless a run sets
  `AllowPrivate`. There is **no implicit search connector**; a failed fetch is
  reported, never replaced by model knowledge.
- Shell runs in the selected backend; without a sandbox it is the host user.
  AgentVM is experimental and not multi-tenant isolation.
- Messages are data, not authorisation. Receiving is opt-in per Agent; a
  receipt means accepted, not processed.
- The harness never alters approve/reject rules, credentials or environment
  variables.

## Validate

```sh
npm run check        # assembly, static validation, Python, workflow and runtime tests
npm run smoke:net    # opt-in live retrieval check (needs network)
```

`npm run check` needs no model and no network. The AgentVM tests run separately:

```sh
HARNESS_TEST_AGENTVM=1 node --test .pi/deepclause/tests/runtime.test.mjs
```

## Layout

```text
.pi/deepclause/
  agent.dml              Work agent: tools, hooks, inbox
  lib/                   pinned policy, delegation, schedules, helpers
  skills/<slug>/         one workflow bundle per directory (+ SKILL.md)
  scripts/               assembler, validation, Python helpers
  tests/                 packaging, helper, workflow-fixture and runtime tests
  harness.dml            generated by scripts/assemble.py (ship this)
examples/inputs/         sample documents, CSV and budget data
docs/images/             screenshots (regenerate: node scripts/screenshots.mjs)
```

Requirements: Node.js 22+, Python 3.10+, `deepclause-sdk >= 0.7.0`. MIT licensed
(see `LICENSE`).
