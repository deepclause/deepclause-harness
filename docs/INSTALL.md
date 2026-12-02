# Installing the harness

The installer checks the machine, puts the harness in **`~/.deepclause/harness`**,
installs a **local** DeepClause SDK into it, verifies what it can without a
model, and prints how to start the server. It never uses `sudo`, never starts a
server unless asked, and never overwrites an existing installation without
`--force`.

```sh
curl -fsSL https://raw.githubusercontent.com/deepclause/deepclause-harness/main/scripts/install.sh | bash
```

The repository is private today. Use the authenticated fetcher, or clone and run
the script from a checkout (all three forms run the same installer):

```sh
gh api repos/deepclause/deepclause-harness/contents/scripts/install.sh \
  -H 'Accept: application/vnd.github.raw' | bash

git clone git@github.com:deepclause/deepclause-harness.git
cd deepclause-harness && ./scripts/install.sh
```

A checkout needs your SSH key or `gh auth login`; the same applies to the
clone the installer performs into `~/.deepclause/harness`.

## What it checks

| Step | Behaviour |
| --- | --- |
| Platform | Linux, macOS, WSL; prints OS/arch |
| git | required (clone + the git workflows); prints install hints |
| Node.js | 22+ (`.nvmrc`); with `--yes` it can install via nvm/fnm if present, otherwise prints exact commands |
| Python | 3.10+ for workflow helpers; warns and continues (use `--skip-python` to silence) |
| Harness | clones the requested tag (default: latest tag) into `--dir`; `--upgrade` updates a clean tree |
| SDK | installs `deepclause-sdk@^0.7.1` **locally** (`node_modules/.bin/deepclause`), never globally |
| Model | checks pi credentials (`~/.pi/agent/auth.json`); offers `deepclause login`, or prints instructions with `--no-login` |
| Validation | `assemble.py --check`, `validate.mjs`; `--verify` also runs `npm run check` |
| Start | installs `deepclause-harness` in `~/.local/bin` and prints `start` / `start --local` |

## Start it

```sh
deepclause-harness start          # sandboxed AgentVM + network (retrieval workflows)
# open the authenticated URL the server prints
deepclause-harness start --local  # same harness without sandbox or network
```

The harness source lives in `~/.deepclause/harness`; the Agent works in
`~/.deepclause/workspace`, which contains only the managed `.pi/deepclause/`
runtime tree, `examples/inputs/` and your files. Serve state and history stay in
that workspace.

Add a model override only if you do not want pi's default:

```sh
deepclause-harness model set deepseek/deepseek-flash --thinking high
deepclause-harness model show
```

Remote hosting:

```sh
deepclause-harness start -- --host 0.0.0.0 --public-url https://your-host --token-env DC_SERVE_TOKEN
```

## Options

| Flag | Meaning |
| --- | --- |
| `--dir <path>` | install directory (default `~/.deepclause/harness`) |
| `--workspace <path>` | Agent workspace (default `~/.deepclause/workspace`) |
| `--ref <git-ref>` | harness tag/branch (default: latest tag) |
| `--sdk-version <v>` | SDK semver (default `^0.7.1`) |
| `--sdk-path <path>` | install the SDK from a local checkout (development) |
| `--model`, `--thinking` | shown in the printed start command; not persisted |
| `--no-login` | do not run `deepclause login` |
| `--skip-python` | only warn about Python |
| `--verify` | also run the full `npm run check` |
| `--upgrade` | update an existing installation (clean tree required) |
| `--force` | back up and replace a non-harness directory |
| `--start` | run `deepclause-harness start` in the foreground when done |
| `--dry-run` | print every action, change nothing |
| `-y`, `--yes` | non-interactive |
| `--no-animation`, `--quiet`, `--verbose` | output control |

## Windows

```powershell
git clone git@github.com:deepclause/deepclause-harness.git
cd deepclause-harness
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

The PowerShell installer mirrors the checks and uses
`node_modules\.bin\deepclause.cmd`. Git Bash can run the POSIX script, but
AgentVM sandboxing, app previews and WSL networking depend on the host setup;
`deepclause-harness start --local` is the simplest fallback when `--sandbox` is unavailable.

## Updates and removal

```sh
~/.deepclause/harness/scripts/install.sh --upgrade   # clean tree required
deepclause-harness workspace show                    # workspace + manifest
rm -rf ~/.deepclause/harness ~/.deepclause/workspace # remove both
rm ~/.local/bin/deepclause-harness                   # remove the command
```

The SDK is local to that directory; removing the directory removes it. Your
serve state (`~/.deepclause/harness/.pi/deepclause/serve/`) lives inside it —
back it up first if you keep Agents and runs.

## Troubleshooting

- **Using an unreleased SDK** — install from a checkout:
  `./scripts/install.sh --sdk-path ../deepclause-sdk`. SDK 0.7.2+ adds
  `serve --harness-root`; on 0.7.1 the launcher provisions the workspace itself.
- **Clone denied** — the repository is private: set up an SSH key or
  `gh auth login`, or set `DEEPLCAUSE_REPO` to a reachable URL.
- **Node too old** — `nvm install 22 && nvm use 22`, or `brew install node@22`.
- **Python missing** — Python-backed workflows fail; install 3.10+ and re-run.
- **Port 8080 busy** — `deepclause-harness start -- --port 8081`.
- **No model** — `deepclause login` (pi credentials), or use `--backend env` with
  provider credentials in the environment. The installer never asks for keys.
- **Image workflow fails** — the active model must accept images.
