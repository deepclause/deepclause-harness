# Changelog

## 0.3.2 — 2026-12-02

- The repository is public: `curl | bash` is the primary install, clone uses
  HTTPS (SSH via `DEEPLCAUSE_REPO`), and the private-repository instructions are
  gone.

## 0.3.1 — 2026-12-02

- The launcher works with the published SDK 0.7.1: when `--harness-root` is not
  available it provisions the workspace itself and starts `serve` against it.
  SDK 0.7.2 uses the flag directly.
- CI installs the SDK locally from `package.json` instead of a pinned global
  0.7.0, so checks run against the version users get.
- Docs: `--sdk-path` is framed as unreleased-SDK development, not unpublished
  0.7.1.

## 0.3.0 — 2026-12-02

- **`deepclause-harness` command** (installed in `~/.local/bin`): `start` runs the
  harness from a **clean workspace** (`~/.deepclause/workspace`) instead of the
  source checkout, provisioning the managed `.pi/deepclause/` runtime tree,
  saving/validating the model, and execing the SDK's `serve`. Also `doctor`,
  `login`, `model show|set|adopt`, `workspace show|init|set`, `version`.
- **`serve --harness-root`**: a clean workspace can be provisioned from an
  external deployment directory; existing deployments and source serve state are
  never overwritten.
- Installer creates the workspace, saves the model (pi login when needed), and
  installs the `deepclause-harness` shim; `npm start`/`start:local` were removed
  in favour of the command.
- README/docs: curl install at the top, clean-workspace start, model precedence,
  Windows PowerShell equivalent.

## 0.2.0 — 2026-12-01

- **ShowMedia / ShowHtml tools.** The Agent can present an image/video
  (`display_media/2`) or a sandboxed workspace HTML miniapp
  (`display_html/2`) inline, with path validation and a `display` policy hook.
- **Image understanding workflow.** Attach one workspace image
  (`read_media/2` + `attach_media/1`) and run an ordinary typed task about it:
  describe, extract visible text, interpret a chart, check a UI. Needs an
  image-capable model; refuses non-image paths and traversal.
- Tool count 12 → 14; sample image at `examples/inputs/sample.png`.

## 0.1.0 — 2026-11-29

First release of the harness as a reusable package.

### Added

- **Work Agent** with 12 bounded tools (Shell, Preview, Skills, LoadSkill,
  Delegate, Tasks, Cancel, Watch, Schedule, ReceivingAgents, SendMessage,
  BroadcastMessage), hooks and a durable inbox.
- **14 workflows**, each with typed inputs/outputs, a `SKILL.md`, sample inputs
  and fixture tests:
  - documents: Summarize document, Extract actions and decisions;
  - data: CSV profile, Budget portfolio (CLP);
  - engineering: Release notes from git, Diff review;
  - composition: Weekly brief (reuses Summarize document through `run_workflow/3`);
  - retrieval: Summarize web page, News feed digest (bounded, cited, honest
    failures);
  - Agent messaging: Send Agent message, List receiving Agents, Broadcast
    message;
  - template: Uppercase text.
- **Python helpers** for exact document statistics, CSV profiling, portfolio
  normalization, file listing and bounded HTTP/RSS retrieval, all workspace
  guarded and argv-only.
- **Assembler and checks**: deterministic assembly, static Work validation,
  field metadata, and a guard against a predicate defined in two trusted library
  files (silent clause merging).
- **Package scripts**: `start` (AgentVM + network), `start:local`, `check`,
  `smoke:net`; MIT license; CI workflow; screenshot regeneration script.

### Notes

- Requires `deepclause-sdk >= 0.7.0` (serve protocol 7, Work contract 3).
- `npm start` enables outbound VM networking for the retrieval workflows; use
  `npm run start:local` to run without network.
- Bundled retrieval has no search connector and refuses private/loopback hosts
  unless a run sets `AllowPrivate`.
