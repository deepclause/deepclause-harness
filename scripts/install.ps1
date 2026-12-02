<#
DeepClause Harness installer (Windows PowerShell 5.1+ / PowerShell 7).

Checks Node.js, Python and git, installs the harness and a local DeepClause SDK,
validates it, and prints how to start the server. Never uses elevation, never
starts the server unless -Start is given.

  .\scripts\install.ps1
  .\scripts\install.ps1 -Help
#>
[CmdletBinding()]
param(
  [string]$Dir = (Join-Path $HOME '.deepclause\harness'),
  [string]$Workspace = (Join-Path $HOME '.deepclause\workspace'),
  [string]$Ref = '',
  [string]$SdkVersion = '^0.7.1',
  [string]$SdkPath = '',
  [string]$Model = '',
  [string]$Thinking = '',
  [switch]$NoLogin,
  [switch]$SkipPython,
  [switch]$Verify,
  [switch]$Upgrade,
  [switch]$Force,
  [switch]$Start,
  [switch]$DryRun,
  [switch]$Yes,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
$MinSdk = '0.7.1'
$NodeMin = 22
$Repo = if ($env:DEEPLCAUSE_REPO) { $env:DEEPLCAUSE_REPO } else { 'https://github.com/deepclause/deepclause-harness.git' }
$LogDir = Join-Path $HOME '.deepclause'
$LogFile = Join-Path $LogDir 'install.log'

function Write-Step([string]$Text) { Write-Host "[*] $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host "  [ok] $Text" -ForegroundColor Green }
function Write-Warn([string]$Text) { Write-Host "  [!] $Text" -ForegroundColor Yellow }
function Fail([string]$Text) { Write-Host "  [x] $Text" -ForegroundColor Red; exit 1 }
function Invoke-Step([scriptblock]$Action, [string]$Display) {
  if ($DryRun) { Write-Host "  `$ $Display" -ForegroundColor DarkGray; return }
  & $Action
  if ($LASTEXITCODE -ne 0) { Fail "Command failed: $Display" }
}
function Version-Ge([string]$A, [string]$B) {
  $a = ($A -replace '^v', '') -split '\.'; $b = ($B -replace '^v', '') -split '\.'
  for ($i = 0; $i -lt 3; $i++) {
    $x = if ($i -lt $a.Count) { [int]($a[$i] -replace '\D.*$', '') } else { 0 }
    $y = if ($i -lt $b.Count) { [int]($b[$i] -replace '\D.*$', '') } else { 0 }
    if ($x -gt $y) { return $true }; if ($x -lt $y) { return $false }
  }
  return $true
}

if ($Help) {
  @'
DeepClause Harness installer (Windows)

  -Dir <path>          Install directory (default: ~\.deepclause\harness)
  -Workspace <path>    Agent workspace (default: ~\.deepclause\workspace)
  -Ref <git-ref>       Harness tag/branch (default: latest tag, fallback main)
  -SdkVersion <v>      Local SDK semver (default: ^0.7.1)
  -SdkPath <path>      Install the SDK from a local checkout
  -Model <name>        Model shown in the start command (not persisted)
  -Thinking <level>    pi reasoning level shown in the start command
  -NoLogin             Do not run `deepclause login`
  -SkipPython          Only warn about a missing/old Python
  -Verify              Also run `npm run check`
  -Upgrade             Update an existing clean installation
  -Force               Back up and replace a non-harness directory
  -Start               Start `deepclause-harness start` when done
  -DryRun              Print actions without changes
  -Yes                 Non-interactive
  -Help                This help
'@ | Write-Host
  exit 0
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
Write-Host ''
Write-Host '  DeepClause Harness - installer' -ForegroundColor Cyan
Write-Host "  Install directory: $Dir"
Write-Host ''

# 1. tools
Write-Step 'Checking tools'
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git is required: winget install Git.Git' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js 22+ is required: winget install OpenJS.NodeJS.LTS' }
$nodeMajor = [int]((node -v) -replace '^v', '' -split '\.')[0]
if ($nodeMajor -lt $NodeMin) { Fail "Node.js $NodeMin+ is required (found $(node -v)): winget install OpenJS.NodeJS.LTS" }
Write-Ok (node -v)
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail 'npm is required (it ships with Node.js)' }
Write-Ok "npm $(npm -v)"

# 2. python
Write-Step 'Checking Python (workflow helpers)'
$python = $null
foreach ($candidate in @('python3', 'python', 'py')) {
  if (Get-Command $candidate -ErrorAction SilentlyContinue) { $python = $candidate; break }
}
if ($python) {
  $pyVersion = & $python -c 'import sys;print("%d.%d"%sys.version_info[:2])' 2>$null
  if ($pyVersion -and (Version-Ge $pyVersion '3.10')) { Write-Ok "$python $pyVersion" }
  else { Write-Warn "Python 3.10+ is recommended; Python-backed workflows may fail (winget install Python.Python.3.12)" }
} else {
  Write-Warn 'python3 not found; Python-backed workflows will fail (winget install Python.Python.3.12)'
  if (-not $SkipPython) { Write-Host '  Install Python 3.10+ and re-run, or pass -SkipPython.' }
}

# 3. harness
Write-Step 'Installing the harness'
if (-not $Ref) {
  $tags = @()
  try {
    $tags = (git ls-remote --tags --refs $Repo) | ForEach-Object { ($_ -split 'refs/tags/')[-1] } |
      Where-Object { $_ -match '^v?\d+(\.\d+)*$' } | ForEach-Object { $_ -replace '^v', '' } |
      Sort-Object { [version]$_ } -ErrorAction SilentlyContinue
  } catch { }
  $latest = if ($tags) { $tags[-1] } else { $null }
  $Ref = if ($latest) { "v$latest" } else { 'main' }
}
Write-Ok "ref $Ref"

$isHarness = (Test-Path (Join-Path $Dir 'package.json')) -and ((Get-Content (Join-Path $Dir 'package.json') -Raw) -match '"deepclause-harness"')
if ($isHarness) {
  if ($Upgrade) {
    if ((git -C $Dir status --porcelain)) { Fail "Refusing to upgrade: $Dir has uncommitted changes" }
    Invoke-Step { git -C $Dir fetch --tags --prune origin } "git -C $Dir fetch --tags origin"
    if ($Ref -eq 'main') { Invoke-Step { git -C $Dir pull --ff-only origin main } "git -C $Dir pull" }
    else { Invoke-Step { git -C $Dir checkout $Ref } "git -C $Dir checkout $Ref" }
  } else { Write-Ok 'Using existing installation' }
}
elseif ((Test-Path $Dir) -and (Get-ChildItem -Force $Dir | Select-Object -First 1)) {
  if (-not $Force) { Fail "$Dir is not empty and is not a harness checkout. Use -Force to back it up and replace it." }
  $backup = "$Dir.bak.$(Get-Date -Format yyyyMMddHHmmss)"
  Write-Warn "Backing up $Dir to $backup"
  Invoke-Step { Move-Item $Dir $backup } "Move-Item $Dir $backup"
  Invoke-Step { git clone --depth 1 --branch $Ref $Repo $Dir } "git clone --branch $Ref $Repo $Dir"
}
else {
  if (-not (Test-Path (Split-Path $Dir -Parent))) { New-Item -ItemType Directory -Force (Split-Path $Dir -Parent) | Out-Null }
  Write-Host "  Cloning $Repo ($Ref) to $Dir"
  Invoke-Step { git clone --depth 1 --branch $Ref $Repo $Dir } "git clone --branch $Ref $Repo $Dir"
}
Write-Ok 'harness ready'

# 4. local SDK
Write-Step 'Installing the DeepClause SDK locally'
$cli = Join-Path $Dir 'node_modules\.bin\deepclause.cmd'
$sdkOk = $false
if (Test-Path $cli) {
  $current = (& $cli --version 2>$null | Select-Object -First 1) -replace '^v', ''
  if ($current -and (Version-Ge $current $MinSdk)) { Write-Ok "deepclause-sdk $current (local)"; $sdkOk = $true }
}
if (-not $sdkOk) {
  Push-Location $Dir
  try {
    if ($SdkPath) { Invoke-Step { npm install --no-save --no-audit --no-fund $SdkPath } "npm install $SdkPath" }
    else {
      Invoke-Step { npm install --no-audit --no-fund } 'npm install'
      $current = if (Test-Path $cli) { (& $cli --version 2>$null | Select-Object -First 1) -replace '^v', '' } else { '' }
      if (-not $current -or -not (Version-Ge $current $MinSdk)) {
        Invoke-Step { npm install --no-save --no-audit --no-fund "deepclause-sdk@$SdkVersion" } "npm install deepclause-sdk@$SdkVersion"
      }
    }
  } finally { Pop-Location }
  if (-not $DryRun) {
    if (-not (Test-Path $cli)) { Fail 'SDK install failed. If the version is not published yet, use -SdkPath <checkout>.' }
    Write-Ok "deepclause-sdk $((& $cli --version) -replace '^v', '') (local)"
  }
}

# 5. workspace
Write-Step 'Preparing the clean workspace'
$launcher = Join-Path $Dir 'bin\deepclause-harness.mjs'
if (-not (Test-Path $launcher)) { Fail 'The harness has no bin/deepclause-harness.mjs (ref too old?)' }
Invoke-Step { node $launcher workspace init $Workspace --harness-root (Join-Path $Dir '.pi\deepclause') } 'node bin/deepclause-harness.mjs workspace init'
Write-Ok "workspace $Workspace"

# 6. model
Write-Step 'Checking model access'
$auth = Join-Path $HOME '.pi\agent\auth.json'
if ($Model) {
  if ($Thinking) { Invoke-Step { node $launcher model set $Model --thinking $Thinking } "node bin/deepclause-harness.mjs model set $Model" }
  else { Invoke-Step { node $launcher model set $Model } "node bin/deepclause-harness.mjs model set $Model" }
  Write-Ok "model: $Model (saved)"
} elseif ((Test-Path $auth) -and ((Get-Item $auth).Length -gt 0)) {
  Invoke-Step { node $launcher model adopt } 'node bin/deepclause-harness.mjs model adopt'
  Write-Ok "model: pi's default (saved for serve)"
} elseif (-not $NoLogin -and -not $DryRun) {
  Write-Host '  No pi credentials yet; starting the pi-backed login...'
  node $launcher login
} else {
  Write-Warn "No pi credentials found; run 'deepclause-harness login' (or use --no-login and the env backend)"
}
Write-Host '  Note: the Image understanding workflow needs a model that accepts images.'

# 7. validate
# 7. validate
Write-Step 'Validating the harness (no model, no network)'
Push-Location $Dir
try {
  Invoke-Step { python .pi\deepclause\scripts\assemble.py --check } 'python .pi\deepclause\scripts\assemble.py --check'
  Invoke-Step { node .pi\deepclause\scripts\validate.mjs } 'node .pi\deepclause\scripts\validate.mjs'
  Write-Ok 'assembly and Work contract valid'
  if ($Verify) { Invoke-Step { npm run check } 'npm run check'; Write-Ok 'check suite passed' }
} finally { Pop-Location }

# 8. start
Write-Step 'Ready'
$flags = @()
$binDir = Join-Path $HOME '.deepclause\bin'
$shim = Join-Path $binDir 'deepclause-harness.cmd'
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
if (-not $DryRun) {
  "@echo off`r`nnode `"$launcher`" %*" | Set-Content -Path $shim -Encoding ASCII
}
Write-Host ''
Write-Host '  Start the harness:' -ForegroundColor Green
Write-Host '    deepclause-harness start          # sandboxed AgentVM + network'
Write-Host '    deepclause-harness start --local  # no sandbox or network'
Write-Host ''
Write-Host "  Workspace: $Workspace"
Write-Host '  Open the authenticated URL the server prints (http://127.0.0.1:8080/#token=...).'
Write-Host "  Examples: $Workspace\examples\inputs\ (meeting notes, CSV, budget JSON, sample.png)."
Write-Host '  Remote: deepclause-harness start -- --host 0.0.0.0 --public-url https://... --token-env DC_SERVE_TOKEN'
Write-Host ''
if (-not (($env:PATH -split ';') -contains $binDir)) { Write-Host "  Add $binDir to PATH to use the command from any shell." -ForegroundColor Yellow }
Write-Host ''
if ($DryRun) { Write-Host 'Dry run only: nothing was installed.' -ForegroundColor DarkGray }
if ($Start -and -not $DryRun) {
  & node $launcher start
}
