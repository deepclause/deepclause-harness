# DeepClause general-agent blueprint

A workspace you can copy for a fresh install. **DeepClause serve is the host; DML is the harness.** There is no extra application server, agent framework, Markdown compiler, or credential store here.

## Start

Requirements:

- An installed DeepClause SDK/CLI with **Work contract 3**, agent hooks and process inboxes. This blueprint is tested against the current development SDK; the `0.6.0` version string alone does not guarantee those features in an older installation.
- Node.js compatible with that SDK and Python **3.10+**. Python runs through Bash, not a registered Python tool.
- DeepClause's existing model/authentication configuration. The blueprint does not request keys, choose a provider, or modify provider environment variables.

From this directory:

```sh
npm start
# equivalent:
deepclause serve .pi/deepclause/harness.dml --sandbox --allow-network
```

Open the authenticated URL printed by serve and pick a workflow. This directory is
the workspace; the assembled harness ships ready to serve.

`npm start` selects AgentVM **with outbound networking**, because the bundled
network workflows (a page summary and a feed digest) are part of the default
catalog. `npm run start:local` serves the same harness without granting network.
AgentVM remains experimental and is **not production multi-tenant isolation**.

Validation, without a model or network:

```sh
npm run check   # assembly, static validation, Python, workflow fixtures, runtime tests
```

## Network access and app previews

Outbound VM networking is **on by default in the recommended `npm start`** and
remains an explicit flag (`--allow-network`, with `--sandbox`) everywhere else.
Add app previews with:

```sh
deepclause serve .pi/deepclause/harness.dml --sandbox --require-sandbox --allow-network --allow-previews
```

Ask the agent to create an app, start its server on `0.0.0.0` inside the VM, and use **Preview** with action `open` and its port (1024..65535). Then click **Apps → Open preview**. Example server command through Shell:

```sh
python3 -m http.server 3000 --bind 0.0.0.0 --directory app >/tmp/app.log 2>&1 </dev/null &
```

Publishing a port is not proof the app is ready; check its logs/HTTP response. The agent can use Preview action `close` to revoke publication, but stopping the guest server is a separate Shell action. At most three apps are published per session. Closing the session, resetting the VM or stopping serve revokes previews; none are restored automatically.

Previews are currently **loopback HTTP only**, not public hosting or a reverse-proxy deployment feature. Each uses a separate origin and a short-lived, one-use launch URL that establishes an HttpOnly cookie. The Work bearer token is never sent to the app. The iframe has no SDK bridge, top-navigation/popups, external browser network access or service workers. Root-relative assets and HTTP API calls work; WebSockets/HMR and external CDN assets are unsupported. Both the internal VM forward and the preview gateway bind only to loopback; this is not isolation against other local OS users/processes.

This requires the updated SDK with app-preview support, not merely a matching version string.

Network permission allows VM outbound TCP/UDP, including reachable local/private
networks; it is not an Internet-only firewall. `--no-allow-network` explicitly
disables it. Bundled network workflows fetch through
`.pi/deepclause/scripts/net.py`, which enforces http(s)-only URLs, bounded size
and time, redirect re-checks, and a private/loopback block unless the run passes
`AllowPrivate`. There is still no implicit search connector: a failed fetch is
reported as a failure, never replaced with model knowledge.

## What is included

- The ordinary Work agent loop, not a custom `input/chat` loop.
- Guarded **SendMessage**, **ReceivingAgents**, **BroadcastMessage**, **Shell**, **Preview**, **Skills**, **LoadSkill**, **Delegate**, **Tasks**, **Cancel**, **Watch**, and **Schedule** tools.
- `analysis` workers with no tools, and `workspace` workers with guarded shell and installed DML workflows. Neither is offered delegation or scheduling tools.
- Selected Markdown instructions explicitly supplied to workers; no automatic parent-transcript inheritance.
- Durable SDK inbox delivery while serve is alive, including with no browser/SSE connection.
- Deterministic file watches and explicitly requested, finite model schedules.
- Thirteen bundled workflows (typed inputs, descriptions and tests). Run them from
  the sidebar or the CLI; the first six need no network:

  | Workflow | What it does |
  | --- | --- |
  | **Summarize document** | Exact counts from linked Python, then a grounded summary, key points and open questions. |
  | **Extract actions and decisions** | Explicit actions, decisions and open questions only; no invented owners or dates. |
  | **CSV profile** | Exact column statistics and a Markdown table from Python, plus model observations that may use only those numbers. |
  | **Budget portfolio (CLP)** | `clpfd` solves the maximum-value selection under a budget (mandatory items included); the model explains it. |
  | **Release notes from git** | Commits from a local repository, grouped into grounded release notes with short hashes. |
  | **Diff review** | Bounded git diff review with exact line counts, risks and missing tests. |
  | **Text statistics** | Exact byte/character/line/word counts. |
  | **Uppercase text** | The smallest authoring template. |
  | **Summarize web page** | One bounded `http(s)` fetch, then a source-grounded summary and key points. |
  | **News feed digest** | Explicit RSS/Atom feeds, deduped and date-sorted, with a brief that cites the retrieved items. |
  | **Send Agent message**, **List receiving Agents**, **Broadcast message** | Agent messaging and discovery. |

  Sample inputs live in `examples/inputs/` (`meeting-notes.md`, `sales.csv`,
  `budget-items.json`).

Try:

- “List your installed skills.”
- “Uppercase this text using the workflow: hello world.”
- “Delegate an analysis of these three options. Use only the evidence I provide…”
- “Have a workspace worker use the text-tools skill to count `notes.txt`.”
- “Watch `notes.txt` every 10 seconds for 60 seconds.”
- “Run this self-contained check twice, 60 seconds apart…”

Background notices trigger the ordinary **bounded Work agent loop** through `on_message`. The Agent reviews the result in context and can take already-authorized follow-up actions using its existing tools. Notices remain data, not human instructions or permission changes. Inbox turn limits, serialization, cancellation and approvals still apply; receiving a message does not authorize recurring work or automatic cross-Agent acknowledgement loops.

## Sending messages to Agents

The host must support per-Agent `allowMessages` settings. In each destination's
**Agent settings**, enable **Allow incoming messages**. You can enable several
Agents independently; there is no workspace default recipient. Existing Agents
are not silently opted in by changing the harness. Saved Agents need an explicit
reopen before delivery.

Use **SendMessage** from a normal Work turn, or run **Send Agent message** with
`Agent: "Example Agent"` and a `Message`. DML can call:

```prolog
agent_send(existing("Example Agent"), message{text:"The report is ready."}, Receipt).
```

Use an exact unique name or session ID. An old workflow that hardcodes
`existing("TestAgent")` will still fail if that Agent was deleted: edit its source
through Develop and commit a new version, preferably taking the destination as
an input. Never edit immutable files under `serve/workflows/versions/` directly.
There is no recipient selection/grant required on each run. Permissions are
checked at delivery, and acceptance is not a synchronous reply.

Use **ReceivingAgents** (or **List receiving Agents**) to discover live opted-in
Work Agents. Only ID/name/busy-or-idle status is returned; busy recipients can queue
messages. Saved/closed Agents, authors, runs and disabled recipients are excluded.
The snapshot grants nothing and does not reopen anyone.

Use **BroadcastMessage** (or **Broadcast message**) for an explicitly requested
best-effort announcement:

```prolog
agent_recipients(Agents).
agent_broadcast(message{text:"The report is ready."}, Report).
```

Broadcast excludes the sending Agent, rechecks each recipient and reports
independent accepted/failed/skipped outcomes. A full inbox or revoked permission
does not abort the other attempts. Delivery concurrency is two; the existing
16-attempt operation budget still applies. Cancellation skips unsent attempts,
without recalling accepted messages. No automatic retry, acknowledgement loop,
permission change or reply wait is implied. Acceptance means durable inbox
acceptance, not processing completion.

Process, workflow and Agent background messages continue the blueprint's normal
Agent loop instead of echoing the notice. Sender identity is supplied by the
host, not by the message body. A receiver model turn is expected and accounted for. Existing process notifications still use
`agent_post/3` and their separately delegated capabilities.

Updated SDK code needs a safe explicit server restart. The assembled harness is
also pinned at startup, so source changes here do not update an already running
server or its existing conversations. Do not replay stopped jobs after restart.

## Source layout

All harness/runtime artifacts stay under `.pi/deepclause/`:

```text
agent.dml                 # main shell, instructions, lifecycle hooks
harness.dml               # GENERATED, ready for deepclause serve
harness.workflows.json    # GENERATED, hashed per-workflow ownership provenance
lib/
  policy.dml              # application allow/deny policy, shared shell/script helpers
  agents.dml              # delegation, ephemeral task coordinator and reporting
  services.dml            # file watches and bounded model schedules
  skills.dml              # installed Markdown catalog/loading
scripts/
  assemble.py             # local DML packaging, no models or Markdown compilation
  harness_io.py           # small JSON/path/byte helpers, invoked through bash
  validate.mjs            # static validation using the installed SDK, no model calls
  sdk.mjs                 # SDK location helper for validation/tests only
skills/
  workspace-tools/SKILL.md
  text-tools/{SKILL.md,workflow.dml,statistics.py}
  uppercase-text/workflow.dml
  agent-messaging/workflow.dml
  receiving-agents/workflow.dml
  broadcast-message/workflow.dml
tests/                    # deterministic Python and real SDK integration tests
```

Serve creates its private state under `.pi/deepclause/serve/`. Large background deliverables are saved under `.pi/deepclause/artifacts/`; short notifications link to them. No separate task database or execution journal is maintained by this blueprint.

## Add a Markdown skill

Create `skills/my-skill/SKILL.md` beneath `.pi/deepclause/`, using the portable Agent Skills convention:

```markdown
---
name: my-skill
description: Describe what this skill does and when to use it.
---
# My skill

Instructions, with references and scripts relative to this skill directory.
```

Add `scripts/`, `references/`, and assets as needed. The catalog includes only names/descriptions/paths; full instructions load on demand. The initial agent context receives that compact catalog. `disable-model-invocation: true` hides a skill from automatic catalog discovery; it remains loadable by exact name when explicitly requested. It is not a security permission.

The assembler reads the standard `name`, `description`, and optional `disable-model-invocation` fields; single-line and folded/literal descriptions are supported. It is not a general YAML implementation. Other metadata does not grant capabilities. Keep names equal to lowercase-hyphen directory names.

Then follow the activation steps below. The instructions remain Markdown.

## Add an executable workflow

Create `.pi/deepclause/skills/greet/workflow.dml`:

```prolog
workflow(_{
    name: "Greet",
    goal: "wf_greet_message",
    description: "Create a greeting without a model call.",
    inputs: [_{name:"Name",type:"string"}],
    outputs: [_{name:"Greeting",type:"string"}]
}).

wf_greet_message(Name,Greeting) :-
    format(string(Greeting),"Hello, ~s!",[Name]).
```

Optionally add a `SKILL.md` explaining when to use it. DML-only packages work too.
Use **one workflow per `workflow.dml`** for independent editing. The assembler can
still run older multi-entry packages, but does not guess ownership to make them
individually editable.

`workflow/1` declares a standalone workflow; the SDK derives its workflow-only
runtime shell. For the combined Agent deployment, the assembler removes those
metadata facts and emits the existing `shell.workflows` interface, guarded entry
wrappers, and a static dispatcher for nested tasks. It also emits a hashed
`harness.workflows.json` ownership manifest. Serve copies only the selected owned
source/assets into its one persistent author conversation. Shared policy/helpers
are pinned read-only imports; they do not appear as editable Agent/harness code.
Renaming a copy does not change its captured policy subject. Definitions of
`shell`, `agent_main`, `bp_*`, `dc_*`, qualified heads and unsafe directives are
rejected in the isolated author. Flattened legacy drafts require explicit
migration; their history is preserved, not silently rewritten. Executable predicate bodies are not generated from Markdown. There are no arbitrary model-supplied Prolog goals.

Rules:

- Each package is a named directory with `workflow.dml`; standalone loose `.dml` files are intentionally not auto-registered.
- Prefix every owned predicate, schema name, and script link with `wf_<directory_with_underscores>_`. For `review-pr`, use `wf_review_pr_…`.
- Inputs precede outputs in the actual predicate arguments. The total arity must match the interface.
- Supported boundary types: `string`, `integer`, `number`, `boolean`, `file`. Use strings containing JSON for complex boundary values. Return real strings, not JSON atoms; `bp_json_text/2` handles this.
- Duplicate workflow names, wrong entry arities, missing links, unsupported metadata, and namespace conflicts fail assembly rather than silently shadowing another skill.
- Package directives are limited to the listed standard libraries supported by the assembler. No dynamic `consult`, `use_harness`, or runtime source installation.
- Link scripts using `script_file/2`, with a literal workspace-relative path. Invoke JSON-producing helpers through `bp_run_script(Link, Args, Value)`, which uses argv-safe Bash/Python, checks exit status, and parses stdout. It does not use `run_script`'s Python-tool probe.
- Workflows are trusted executable code, not a security boundary. Review downloaded packages and supporting scripts before assembling.

The example text-tools package demonstrates a linked script. A main agent uses `run_workflow`; a workspace child uses the library's `bp_run_workflow` tool with the exact registered name and a JSON object string containing the input fields. This adapter rejects missing/extra/wrong-typed inputs and uses the same guarded entry wrapper. Analysis workers cannot execute workflows.

## Validate and activate changes

Stop the deployment **when safe** before changing linked code/assets. Stopping serve stops its active execution; no automatic restart is promised.

```sh
python3 .pi/deepclause/scripts/assemble.py
node .pi/deepclause/scripts/validate.mjs
python3 .pi/deepclause/scripts/assemble.py --check
deepclause serve .pi/deepclause/harness.dml --sandbox --require-sandbox
```

Start a new agent conversation/workflow run for the new deployment. Existing server instances retain the source loaded at startup: **opening a new chat in the old server does not reload the file**. There is no hidden hot-reload endpoint.

Assembly is explicit and deterministic. It only replaces a file carrying its generated-file header; it refuses to overwrite an unrelated `harness.dml`. Validation loads/parses the DML and Work interface without shell/model execution or persistent history. It locates the installed CLI's SDK; if needed, set `DEEPCLAUSE_SDK` to the SDK package directory for validation/tests.

## Policy and limits

`lib/policy.dml` contains a trusted `bp_policy(Operation, Subject, Decision)` callback. Initial operations are message, shell, preview, delegate, watch, schedule and workflow. Message policy only permits an attempt; the host independently checks the destination's incoming-message flag. Decisions are `allow` or `deny(Reason)`; missing/invalid decisions fail closed. Replace the relevant default fact to change policy, then assemble, validate and restart explicitly. There is no fake “approved” model argument or automatic model-based policy judge.

The callback is a DML-library convention, not an unimplemented SDK tool hook. The only declared SDK agent hooks are `on_start` and `on_message`.

This first version does not add a generic approval/grant service. Add explicit foreground confirmation to a particular workflow if required, or use the host's approval facilities. Background work should report that human action is needed rather than invent permission. Existing host policy/approvals still apply to `exec` calls.

Defaults:

- Three active jobs total; 32 recent terminal records.
- Delegated analysis deadline: 120 seconds; workspace: 300 seconds.
- Shell: at most 60 seconds, bounded stdout/stderr; nonzero exit preserved.
- At most three selected Markdown skills per worker.
- File checks: interval 10..3600 seconds, lifetime 30..3600 seconds, files at most 8 MiB, exponential error backoff and stop after three failures.
- Schedules: 1..5 sequential runs, 60..3600 seconds between completed runs. No overlap/catch-up. Overall process deadline is derived from count, interval and profile; individual runs share that process budget.
- Inbox: 16 pending, eight autonomous notification turns before human activity/resume; underlying host caps still apply. Notification failure stops ongoing service execution instead of replaying or spinning. A completed task with delivery failure remains visible in Tasks. Only actual inbox capacity/rate rejections use the exit reason `inbox_backpressure`; other failures use `notification_failed(prepare|post, Cause)`, retaining the bounded original error. Preparation includes artifact saving and JSON parsing; it can fail before anything reaches the inbox.

Keep the job cap below provider concurrency to leave a foreground slot; lower the DML cap if you lower serve's default concurrency of four.

## Security and lifecycle boundaries

- Shell is a powerful capability. Regex policy and Markdown instructions are not a filesystem/network sandbox. The wrapper does not promise read-only access, data-loss prevention, or approval of every subprocess action.
- All jobs share the workspace filesystem. Use distinct artifact paths for parallel writers. Tool-free analysis does not imply a separate filesystem copy.
- Helper scripts refuse traversal, symlinks and private serve paths. These checks are defense in depth, not protection against all concurrent filesystem races; the OS backend remains authoritative.
- Workspace/harness files are writable if the selected backend permits it. Do not treat this as an untrusted-tenant service. Executable DML and host extensions must be trusted.
- Active Work code is snapshot-pinned; linked scripts/instructions are checked by the runtime and skill loader. The filesystem is still live: do not edit executable assets while jobs are running.
- The passive task coordinator is a sibling of jobs. This deliberately avoids abnormal child exits/cancellations killing the coordinator through the SDK's automatic process links.
- Use Cancel for an owned job. Manually stopping the coordinator is not cancelling its sibling jobs; use the process UI or close the session if necessary. Jobs have finite deadlines; there is no automatic recovery/retry.
- Browser disconnection does not stop server-owned work. Host termination does. Restoration restores data, not coordinators, processes, watches, schedules, approvals, or suspended effects.
- No external webhook ingress, authenticated connector, browser automation, auto-installation, or general memory database is included. Add a trusted DML polling adapter or reviewed helper for a concrete need; do not assume capabilities from a skill's prose.

## Tests

No model credentials or provider traffic are needed:

```sh
python3 -m unittest discover -s .pi/deepclause/tests -p 'test_*.py' -v
node --test .pi/deepclause/tests/runtime.test.mjs
HARNESS_TEST_AGENTVM=1 node --test --test-name-pattern='real AgentVM' .pi/deepclause/tests/runtime.test.mjs
```

Integration tests use real SDK Work sessions, L2 processes, Bash/Python, cancellation, persistence, and inboxes. The model is scripted. Headless HTTP serve tests verify background delivery without a browser/SSE connection and source-order preservation after reopening: Delegate and Schedule reuse one coordinator, a stopped coordinator releases its registration, and no old jobs replay. Optional real-AgentVM tests cover a linked workflow and large multiline scheduled results saved as artifacts and delivered through the inbox. AgentVM requires the SDK adapter fix that clears both shell prompts (`PS1` and `PS2`): continuation prompts must not contaminate JSON stdout, and legitimate `> ` output must not be stripped. Test-only inspection workflows exist only in temporary copies, never in the shipped harness.

No SDK source changes are needed for this blueprint. Ask before changing the SDK if a future requirement needs a missing host primitive.
