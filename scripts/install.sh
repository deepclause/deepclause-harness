#!/usr/bin/env bash
# DeepClause Harness installer.
#
# Checks the machine, installs the harness and a local DeepClause SDK, verifies
# what it can without a model, and prints how to start the server.
# Never uses sudo, never starts a server unless --start is given, and never
# overwrites an existing installation without --force.
#
#   ./scripts/install.sh                 # install to ~/.deepclause/harness
#   ./scripts/install.sh --help
set -euo pipefail

VERSION="1.0"
DEFAULT_DIR="${DEEPLCAUSE_HOME:-$HOME/.deepclause/harness}"
DEFAULT_WORKSPACE="${DEEPLCAUSE_WORKSPACE:-$HOME/.deepclause/workspace}"
DEFAULT_SDK="^0.7.1"
MIN_SDK="0.7.1"
NODE_MIN=22
PYTHON_MIN="3.10"
REPO_DEFAULT="https://github.com/deepclause/deepclause-harness.git"

DIR="$DEFAULT_DIR"
WORKSPACE="$DEFAULT_WORKSPACE"
REF=""
SDK_VERSION="$DEFAULT_SDK"
SDK_PATH=""
MODEL=""
THINKING=""
DO_LOGIN=1
SKIP_PYTHON=0
DO_VERIFY=0
DO_UPGRADE=0
FORCE=0
DO_START=0
DRY=0
ASSUME_YES=0
ANIMATE=1
QUIET=0
VERBOSE=0
STEP=0
TOTAL=9
LOG_DIR="$HOME/.deepclause"
LOG_FILE="$LOG_DIR/install.log"

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  BOLD=$'\033[1m'; DIM=$'\033[2m'; BLUE=$'\033[38;5;39m'; GREEN=$'\033[38;5;35m'
  YELLOW=$'\033[38;5;214m'; RED=$'\033[38;5;203m'; TEAL=$'\033[38;5;37m'; RESET=$'\033[0m'
else
  BOLD=''; DIM=''; BLUE=''; GREEN=''; YELLOW=''; RED=''; TEAL=''; RESET=''
fi
if { [ ! -t 1 ] || [ -n "${CI:-}" ] || [ -n "${NO_COLOR:-}" ]; } && [ "$ANIMATE" -eq 1 ]; then ANIMATE=0; fi

usage() {
  cat <<'EOF'
DeepClause Harness installer

Usage: scripts/install.sh [options]

  --dir <path>         Install directory (default: ~/.deepclause/harness)
  --workspace <path>   Agent workspace (default: ~/.deepclause/workspace)
  --ref <git-ref>      Harness tag/branch to install (default: latest tag)
  --sdk-version <v>    Local SDK semver (default: ^0.7.1)
  --sdk-path <path>    Install the SDK from a local checkout (development)
  --model <name>       Model to show in the start command (not persisted)
  --thinking <level>   pi reasoning level to show in the start command
  --no-login           Do not run `deepclause login`; print instructions
  --skip-python        Do not fail on a missing/old python3 (workflows need it)
  --verify             Also run the full `npm run check` (needs python)
  --upgrade            Update an existing installation (clean tree required)
  --force              Re-install over a non-harness directory (backs it up)
  --start              Start `deepclause-harness start` in the foreground when done
  --dry-run            Print actions without changing anything
  -y, --yes            Non-interactive; accept safe defaults
  --no-animation       Disable the banner animation
  --quiet              Only warnings, errors and the final summary
  --verbose            Show command output
  -h, --help           This help

Environment: DEEPLCAUSE_HOME, DEEPLCAUSE_REPO, DEEPLCAUSE_SDK, NO_COLOR.
EOF
}

log() { mkdir -p "$LOG_DIR" 2>/dev/null || true; printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S')" "$*" >>"$LOG_FILE" 2>/dev/null || true; }
say() { [ "$QUIET" -eq 1 ] || printf '%s\n' "$*"; }
step() { STEP=$((STEP + 1)); [ "$QUIET" -eq 1 ] && return 0; printf '%s[%d/%d]%s %s\n' "$BLUE" "$STEP" "$TOTAL" "$RESET" "$*"; }
ok() { [ "$QUIET" -eq 1 ] && return 0; printf '  %s✔%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '  %s▲ %s%s\n' "$YELLOW" "$*" "$RESET"; log "WARN $*"; }
die() { printf '  %s✖ %s%s\n' "$RED" "$*" "$RESET"; log "ERROR $*"; exit 1; }
run() { if [ "$DRY" -eq 1 ]; then printf '  %s$ %s%s\n' "$DIM" "$*" "$RESET"; else log "RUN $*"; if [ "$VERBOSE" -eq 1 ] || [ "$QUIET" -eq 0 ]; then "$@"; else "$@" >/dev/null 2>>"$LOG_FILE" </dev/null; fi; fi; }
have() { command -v "$1" >/dev/null 2>&1; }

version_ge() {
  awk -v a="$1" -v b="$2" 'BEGIN{n=split(a,x,".");m=split(b,y,".");for(i=1;i<=3;i++){p=(i<=n)?x[i]+0:0;q=(i<=m)?y[i]+0:0;if(p>q){print "yes";exit}if(p<q){print "no";exit}}print "yes"}'
}

banner() {
  [ "$QUIET" -eq 1 ] && return 0
  printf '%s' "$TEAL"
  if [ "$ANIMATE" -eq 1 ]; then
    while IFS= read -r line; do printf '%s\n' "$line"; sleep 0.04; done <<'ART'
   ____                  ____ _
  |  _ \  ___  ___ _ __ / ___| | __ _ _   _  ___
  | | | |/ _ \/ _ \ '_ \ |   | |/ _` | | | |/ _ \
  | |_| |  __/  __/ |_) | |___| | (_| | |_| |  __/
  |____/ \___|\___| .__/ \____|_|\__,_|\__,_|\___|
                  |_|
ART
  else
    cat <<'ART'
   ____                  ____ _
  |  _ \  ___  ___ _ __ / ___| | __ _ _   _  ___
  | | | |/ _ \/ _ \ '_ \ |   | |/ _` | | | |/ _ \
  | |_| |  __/  __/ |_) | |___| | (_| | |_| |  __/
  |____/ \___|\___| .__/ \____|_|\__,_|\__,_|\___|
                  |_|
ART
  fi
  printf '%s' "$RESET"
  printf '  %sDeepClause Harness%s · installer %s\n\n' "$BOLD" "$RESET" "$VERSION"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="${2:?--dir needs a path}"; shift 2 ;;
    --workspace) WORKSPACE="${2:?--workspace needs a path}"; shift 2 ;;
    --ref) REF="${2:?--ref needs a value}"; shift 2 ;;
    --sdk-version) SDK_VERSION="${2:?--sdk-version needs a value}"; shift 2 ;;
    --sdk-path) SDK_PATH="${2:?--sdk-path needs a path}"; shift 2 ;;
    --model) MODEL="${2:?--model needs a value}"; shift 2 ;;
    --thinking) THINKING="${2:?--thinking needs a value}"; shift 2 ;;
    --no-login) DO_LOGIN=0; shift ;;
    --skip-python) SKIP_PYTHON=1; shift ;;
    --verify) DO_VERIFY=1; shift ;;
    --upgrade) DO_UPGRADE=1; shift ;;
    --force) FORCE=1; shift ;;
    --start) DO_START=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -y|--yes) ASSUME_YES=1; shift ;;
    --no-animation) ANIMATE=0; shift ;;
    --quiet) QUIET=1; shift ;;
    --verbose) VERBOSE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "Unknown option: $1" ;;
  esac
done

[ "$DRY" -eq 1 ] && ANIMATE=0
[ "$DO_VERIFY" -eq 1 ] && TOTAL=9
banner
say "${DIM}Install directory: $DIR${RESET}"
say "${DIM}Log: $LOG_FILE${RESET}"
say ""

# 1 ─ platform and basic tools ------------------------------------------------
step "Checking platform and tools"
OS="$(uname -s)"; ARCH="$(uname -m)"; WSL=0
[ -r /proc/version ] && grep -qi microsoft /proc/version 2>/dev/null && WSL=1
ok "$OS $ARCH$([ "$WSL" -eq 1 ] && printf ' (WSL)')"
have git || die "git is required. macOS: xcode-select --install · Debian/Ubuntu: sudo apt install git · Fedora: sudo dnf install git"
ok "git $(git --version | awk '{print $3}')"
if have curl; then ok "curl"; else warn "curl not found (not required once the harness is cloned)"; fi

# 2 ─ node -------------------------------------------------------------------
step "Checking Node.js"
NODE_MAJOR=0
if have node; then NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"; fi
if [ "${NODE_MAJOR:-0}" -lt "$NODE_MIN" ]; then
  warn "Node.js $NODE_MIN+ is required (found ${NODE_MAJOR:-none})"
  if [ "$ASSUME_YES" -eq 1 ] && [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
    say "  Installing Node $NODE_MIN via nvm…"
    # shellcheck disable=SC1090
    . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
    run nvm install "$NODE_MIN"
    run nvm use "$NODE_MIN"
    NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  elif [ "$ASSUME_YES" -eq 1 ] && have fnm; then
    eval "$(fnm env)" 2>/dev/null || true
    run fnm install "$NODE_MIN"
    run fnm use "$NODE_MIN"
    NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  fi
  [ "${NODE_MAJOR:-0}" -lt "$NODE_MIN" ] && die "Install Node.js $NODE_MIN+: https://nodejs.org · macOS: brew install node@22 · nvm: nvm install 22 · Windows: winget install OpenJS.NodeJS.LTS"
fi
ok "Node.js $(node -v)"
have npm || die "npm is required (it ships with Node.js)"
ok "npm $(npm -v)"

# 3 ─ python -----------------------------------------------------------------
step "Checking Python (workflow helpers)"
PYTHON=""
for candidate in python3 python; do
  if have "$candidate" && "$candidate" -c 'import sys' >/dev/null 2>&1; then PYTHON="$candidate"; break; fi
done
if [ -n "$PYTHON" ]; then
  PY_VERSION="$("$PYTHON" -c 'import sys;print("%d.%d"%sys.version_info[:2])')"
  if [ "$(version_ge "$PY_VERSION" "$PYTHON_MIN")" = "yes" ]; then
    ok "$PYTHON $PY_VERSION"
  else
    warn "$PYTHON $PY_VERSION is older than $PYTHON_MIN; Python-backed workflows will fail"
    [ "$SKIP_PYTHON" -eq 1 ] || say "  Install Python $PYTHON_MIN+: macOS brew install python · Debian/Ubuntu sudo apt install python3 · Windows winget install Python.Python.3.12"
  fi
else
  warn "python3 not found; Python-backed workflows (CSV profile, document stats, retrieval) will fail"
  [ "$SKIP_PYTHON" -eq 1 ] || say "  Install Python $PYTHON_MIN+: macOS brew install python · Debian/Ubuntu sudo apt install python3 · Windows winget install Python.Python.3.12"
fi

# 4 ─ harness checkout -------------------------------------------------------
step "Installing the harness"
REPO="${DEEPLCAUSE_REPO:-}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -z "$REPO" ] && git -C "$SCRIPT_DIR/.." remote get-url origin >/dev/null 2>&1; then
  REPO="$(git -C "$SCRIPT_DIR/.." remote get-url origin)"
fi
[ -n "$REPO" ] || REPO="$REPO_DEFAULT"
if [ -z "$REF" ]; then
  REF="$(git ls-remote --tags --refs "$REPO" 2>/dev/null | sed 's#.*refs/tags/##' | sed 's/^v//' | grep -E '^[0-9]+(\.[0-9]+)*$' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1 || true)"
  [ -n "$REF" ] && REF="v$REF" || REF="main"
fi
ok "ref $REF"

if [ -d "$DIR" ] && [ -f "$DIR/package.json" ] && grep -q '"name": *"deepclause-harness"' "$DIR/package.json"; then
  if [ "$DO_UPGRADE" -eq 1 ]; then
    if [ -n "$(git -C "$DIR" status --porcelain 2>/dev/null)" ]; then die "Refusing to upgrade: $DIR has uncommitted changes"; fi
    say "  Updating $DIR to $REF…"
    run git -C "$DIR" fetch --tags --prune origin
    if [ "$REF" = "main" ]; then run git -C "$DIR" checkout main; run git -C "$DIR" pull --ff-only origin main
    else run git -C "$DIR" checkout "$REF"; fi
  else
    ok "Using existing installation"
  fi
elif [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
  if [ "$FORCE" -ne 1 ]; then die "$DIR is not empty and is not a harness checkout. Use --force to back it up and replace it."; fi
  BACKUP="$DIR.bak.$(date +%Y%m%d%H%M%S)"
  warn "Backing up $DIR → $BACKUP"
  run mv "$DIR" "$BACKUP"
  run git clone --depth 1 --branch "$REF" "$REPO" "$DIR"
else
  run mkdir -p "$(dirname "$DIR")"
  say "  Cloning $REPO ($REF) → $DIR"
  run git clone --depth 1 --branch "$REF" "$REPO" "$DIR"
fi
[ "$DRY" -eq 1 ] || [ -f "$DIR/package.json" ] || die "Clone failed; check network/proxy access or set DEEPLCAUSE_REPO to a reachable URL."
ok "harness ready"

# 5 ─ local SDK --------------------------------------------------------------
step "Installing the DeepClause SDK locally"
CLI="$DIR/node_modules/.bin/deepclause"
SDK_OK=0
if [ -x "$CLI" ]; then
  CURRENT_SDK="$("$CLI" --version 2>/dev/null | head -1 | tr -d 'v')"
  if [ -n "$CURRENT_SDK" ] && [ "$(version_ge "$CURRENT_SDK" "$MIN_SDK")" = "yes" ]; then SDK_OK=1; fi
fi
if [ "$SDK_OK" -eq 1 ]; then
  ok "deepclause-sdk $CURRENT_SDK (local)"
else
  if [ -n "$SDK_PATH" ]; then
    say "  Installing SDK from $SDK_PATH"
    if [ "$DRY" -eq 1 ]; then say "  \$ (cd $DIR && npm install --no-save $SDK_PATH)"; else ( cd "$DIR" && run npm install --no-save --no-audit --no-fund "$SDK_PATH" ); fi
  else
    say "  Installing deepclause-sdk@$SDK_VERSION (this can take a minute)"
    if [ "$DRY" -eq 1 ]; then say "  \$ (cd $DIR && npm install)"; else ( cd "$DIR" && run npm install --no-audit --no-fund ); fi
    if [ "$DRY" -ne 1 ]; then
      INSTALLED="$("$CLI" --version 2>/dev/null | head -1 | tr -d 'v' || true)"
      if [ ! -x "$CLI" ] || [ "$(version_ge "${INSTALLED:-0}" "$MIN_SDK")" != "yes" ]; then
        say "  package.json pin is not usable yet; installing $SDK_VERSION explicitly"
        ( cd "$DIR" && run npm install --no-save --no-audit --no-fund "deepclause-sdk@$SDK_VERSION" )
      fi
    fi
  fi
  if [ "$DRY" -ne 1 ]; then
    [ -x "$CLI" ] || die "SDK install failed. For an unreleased SDK, install from a checkout with --sdk-path <deepclause-sdk>."
    CURRENT_SDK="$("$CLI" --version 2>/dev/null | head -1 | tr -d 'v')"
    [ "$(version_ge "$CURRENT_SDK" "$MIN_SDK")" = "yes" ] || die "Found deepclause-sdk $CURRENT_SDK, need $MIN_SDK or newer (--sdk-version/--sdk-path)."
    ok "deepclause-sdk $CURRENT_SDK (local)"
  fi
fi

# 6 ─ clean workspace ---------------------------------------------------------
step "Preparing the clean workspace"
LAUNCHER="$DIR/bin/deepclause-harness.mjs"
if [ "$DRY" -eq 1 ]; then
  say "  \$ node $LAUNCHER workspace init $WORKSPACE"
else
  [ -f "$LAUNCHER" ] || die "The harness has no bin/deepclause-harness.mjs (ref too old?)"
  run node "$LAUNCHER" workspace init "$WORKSPACE" --harness-root "$DIR/.pi/deepclause" >/dev/null || die "Workspace provisioning failed"
fi
ok "workspace $WORKSPACE"

# 7 ─ model access -----------------------------------------------------------
step "Checking model access"
PI_AUTH="$HOME/.pi/agent/auth.json"
if [ -n "$MODEL" ]; then
  if [ "$DRY" -eq 1 ]; then say "  \$ node $LAUNCHER model set $MODEL"; else
    run node "$LAUNCHER" model set "$MODEL" ${THINKING:+--thinking "$THINKING"} >/dev/null || die "Model '$MODEL' could not be resolved"
  fi
  ok "model: $MODEL${THINKING:+ (thinking $THINKING)} (saved)"
elif [ -s "$PI_AUTH" ]; then
  if [ "$DRY" -eq 1 ]; then say "  \$ node $LAUNCHER model adopt"; else
    run node "$LAUNCHER" model adopt >/dev/null || die "Could not resolve a pi model"
  fi
  ok "model: pi's default (saved for serve)"
elif [ "$DO_LOGIN" -eq 1 ] && [ -t 0 ] && [ "$DRY" -eq 0 ]; then
  say "  No pi credentials yet; starting the pi-backed login…"
  node "$LAUNCHER" login || warn "Login did not complete; run 'deepclause-harness login' later"
else
  warn "No pi credentials found; run 'deepclause-harness login' (or use --no-login and the env backend)"
fi
say "  ${DIM}Note: the Image understanding workflow needs a model that accepts images.${RESET}"

# 8 ─ validate ---------------------------------------------------------------
step "Validating the harness (no model, no network)"
if [ "$DRY" -eq 1 ]; then
  say "  \$ python3 .pi/deepclause/scripts/assemble.py --check"
  say "  \$ node .pi/deepclause/scripts/validate.mjs"
  say "  (would validate assembly and Work contract)"
else
  ( cd "$DIR" && run "$PYTHON" .pi/deepclause/scripts/assemble.py --check )
  ( cd "$DIR" && run node .pi/deepclause/scripts/validate.mjs )
  ok "assembly and Work contract valid"
fi
if [ "$DO_VERIFY" -eq 1 ]; then
  step "Running the full check suite"
  ( cd "$DIR" && run npm run check )
  ok "check suite passed"
fi

# 9 ─ start instructions -----------------------------------------------------
step "Ready"
PORT_BUSY=0
if have lsof && lsof -nP -iTCP:8080 -sTCP:LISTEN >/dev/null 2>&1; then PORT_BUSY=1; fi
if [ "$PORT_BUSY" -eq 1 ]; then warn "Port 8080 already has a listener; serve will fail unless you pass --port."; fi
BIN_DIR="$HOME/.local/bin"
SHIM="$BIN_DIR/deepclause-harness"
if [ "$DRY" -eq 0 ]; then
  mkdir -p "$BIN_DIR"
  if [ -f "$SHIM" ] && ! grep -q "$LAUNCHER" "$SHIM" 2>/dev/null; then
    cp "$SHIM" "$SHIM.bak.$(date +%Y%m%d%H%M%S)"
  fi
  printf '#!/bin/sh\nexec node "%s" "$@"\n' "$LAUNCHER" > "$SHIM"
  chmod +x "$SHIM"
fi
PATH_NOTE=""
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) PATH_NOTE="export PATH=\"$BIN_DIR:\$PATH\"" ;; esac

if [ "$QUIET" -eq 0 ]; then
  printf '\n%s┌─ Start the harness ─────────────────────────────────────────────┐%s\n' "$GREEN" "$RESET"
  printf '%s│%s  deepclause-harness start\n' "$GREEN" "$RESET"
  printf '%s│%s     sandboxed AgentVM + network (needed by retrieval workflows)\n' "$GREEN" "$RESET"
  printf '%s│%s  deepclause-harness start --local\n' "$GREEN" "$RESET"
  printf '%s│%s     same harness without sandbox or network\n' "$GREEN" "$RESET"
  printf '%s│%s\n' "$GREEN" "$RESET"
  printf '%s│%s  Workspace: %s\n' "$GREEN" "$RESET" "$WORKSPACE"
  printf '%s│%s  Open the authenticated URL the server prints (http://127.0.0.1:8080/#token=…).\n' "$GREEN" "$RESET"
  printf '%s│%s  Examples: %s/examples/inputs/ (meeting notes, CSV, budget JSON, sample.png).\n' "$GREEN" "$RESET" "$WORKSPACE"
  printf '%s│%s  Remote:  deepclause-harness start -- --host 0.0.0.0 --public-url https://… --token-env DC_SERVE_TOKEN\n' "$GREEN" "$RESET"
  printf '%s│%s  Docs:    README.md · docs/INSTALL.md · deepclause-harness --help\n' "$GREEN" "$RESET"
  printf '%s└─────────────────────────────────────────────────────────────────┘%s\n' "$GREEN" "$RESET"
  if [ -n "$PATH_NOTE" ]; then printf '  %sAdd %s to PATH:%s  %s\n\n' "$YELLOW" "$BIN_DIR" "$RESET" "$PATH_NOTE"; else printf '\n'; fi
fi

if [ "$DRY" -eq 1 ]; then say "${DIM}Dry run only: nothing was installed.${RESET}"; fi
if [ "$DO_START" -eq 1 ]; then
  [ "$DRY" -eq 1 ] && { say "Would start: node $LAUNCHER start"; exit 0; }
  say "Starting the harness (Ctrl-C stops it)…"
  exec node "$LAUNCHER" start
fi
