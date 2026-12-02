#!/usr/bin/env node
/**
 * deepclause-harness — start and inspect this harness.
 *
 * The harness source lives in ~/.deepclause/harness; the Agent works in a clean
 * workspace (~/.deepclause/workspace) that only contains the managed
 * .pi/deepclause runtime tree plus the user's files. This launcher provisions
 * that workspace, resolves the model without a model call, and execs the SDK's
 * `serve`. It does not reimplement the runtime.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEPLOYMENT = path.join(REPO, '.pi', 'deepclause');
const CONFIG_DIR = process.env.DEEPLCAUSE_CONFIG_DIR || path.join(os.homedir(), '.deepclause');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const DEFAULT_WORKSPACE = path.join(CONFIG_DIR, 'workspace');
const SKIP = new Set(['serve', 'repl', 'artifacts', 'uploads', 'tests', '__pycache__', '.git', 'node_modules', '.deepclause', 'agent.dml']);
const VERSION = JSON.parse(await fs.readFile(path.join(REPO, 'package.json'), 'utf8')).version;

const green = s => process.stdout.isTTY && !process.env.NO_COLOR ? `\u001b[38;5;35m${s}\u001b[0m` : s;
const dim = s => process.stdout.isTTY && !process.env.NO_COLOR ? `\u001b[2m${s}\u001b[0m` : s;
const red = s => process.stdout.isTTY && !process.env.NO_COLOR ? `\u001b[38;5;203m${s}\u001b[0m` : s;
const say = s => console.log(s);
const fail = s => { console.error(red(`✖ ${s}`)); process.exit(1); };

function usage() {
  console.log(`deepclause-harness ${VERSION}

Usage:
  deepclause-harness start [options]        Start the harness (clean workspace)
  deepclause-harness doctor [--json]        Check node/python/sdk/model/workspace
  deepclause-harness login                  Sign in through pi and save the model
  deepclause-harness model [show|set <provider/model>] [--thinking <level>]
  deepclause-harness workspace [show|init [dir]|set <dir>]
  deepclause-harness version | help

Start options:
  --workspace <dir>     Workspace (default: ${DEFAULT_WORKSPACE})
  --harness-root <dir>  Harness deployment (default: ${DEPLOYMENT})
  --model <name>        Model override (saved only with 'model set')
  --thinking <level>    pi reasoning level
  --backend pi|env      Model backend (default: pi)
  --local               No sandbox, no network (trusted host shell)
  --offline             Sandbox, no network (retrieval workflows fail)
  --port <n> --host <h> --public-url <url> --token-env <name>
  --no-host-check --no-origin-check
  --dry-run             Print the serve command and exit
  --no-provision        Do not sync the workspace from the harness root
  -- <args>             Pass remaining arguments to 'deepclause serve'

Config: ${CONFIG_FILE} (model/thinking/workspace; never tokens)`);
}

function parse(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { flags.passthrough = argv.slice(i + 1); break; }
    if (!arg.startsWith('-')) { flags._.push(arg); continue; }
    const [name, inline] = arg.split('=', 2);
    const value = () => inline ?? argv[++i];
    switch (name) {
      case '--workspace': flags.workspace = value(); break;
      case '--harness-root': flags.harnessRoot = value(); break;
      case '--model': flags.model = value(); break;
      case '--thinking': flags.thinking = value(); break;
      case '--backend': flags.backend = value(); break;
      case '--port': flags.port = value(); break;
      case '--host': flags.host = value(); break;
      case '--public-url': flags.publicUrl = value(); break;
      case '--token-env': flags.tokenEnv = value(); break;
      case '--local': flags.local = true; break;
      case '--offline': flags.offline = true; break;
      case '--dry-run': flags.dryRun = true; break;
      case '--no-provision': flags.noProvision = true; break;
      case '--no-host-check': flags.noHostCheck = true; break;
      case '--no-origin-check': flags.noOriginCheck = true; break;
      case '--no-login': flags.noLogin = true; break;
      case '--json': flags.json = true; break;
      case '--help': case '-h': flags.help = true; break;
      default: fail(`Unknown option: ${arg} (see --help)`);
    }
  }
  return flags;
}

async function readConfig() {
  try { return JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}
async function writeConfig(patch) {
  const config = { ...(await readConfig()), ...patch };
  await fs.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const temporary = `${CONFIG_FILE}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, CONFIG_FILE);
  return config;
}

function sdkDir() {
  const candidates = [process.env.DEEPCLAUSE_SDK, path.join(REPO, 'node_modules', 'deepclause-sdk')].filter(Boolean);
  for (const directory of candidates) {
    try { requireLike(directory); return directory; } catch { /* next */ }
  }
  return undefined;
}
function requireLike(directory) {
  const marker = path.join(directory, 'dist', 'index.js');
  if (!existsSync(marker)) throw new Error('missing');
}
function sdkCli() {
  const directory = sdkDir();
  if (!directory) fail('DeepClause SDK is not installed locally. Run scripts/install.sh or npm install.');
  return path.join(directory, 'dist', 'cli', 'index.js');
}
async function sdkVersion() {
  const directory = sdkDir();
  if (!directory) return undefined;
  try { return JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8')).version; }
  catch { return undefined; }
}

async function resolveHarnessRoot(flags) {
  const root = path.resolve(flags.harnessRoot || (await readConfig()).harnessRoot || DEPLOYMENT);
  if (await fs.access(path.join(root, 'harness.dml')).then(() => true, () => false)) return root;
  const nested = path.join(root, '.pi', 'deepclause');
  if (await fs.access(path.join(nested, 'harness.dml')).then(() => true, () => false)) return nested;
  fail(`No harness.dml in ${root} (or .pi/deepclause/harness.dml)`);
}
async function workspacePath(flags) {
  return path.resolve(flags.workspace || (await readConfig()).workspace || DEFAULT_WORKSPACE);
}

const hash = text => createHash('sha256').update(text).digest('hex');
async function walk(root, relative = '', out = []) {
  for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.endsWith('.pyc')) continue;
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await walk(root, rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/** Sync the managed runtime tree into the workspace, preserving user edits. */
async function provision(workspace, harnessRoot) {
  const destination = path.join(workspace, '.pi', 'deepclause');
  const manifestFile = path.join(destination, '.deployment.json');
  const previous = await fs.readFile(manifestFile, 'utf8').then(JSON.parse).catch(() => ({ files: {} }));
  const files = await walk(harnessRoot);
  if (!files.includes('harness.dml')) fail(`Harness root ${harnessRoot} has no harness.dml`);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const managed = {};
  let written = 0, kept = 0, backups = 0;
  for (const rel of files) {
    const source = path.join(harnessRoot, rel), target = path.join(destination, rel);
    const content = await fs.readFile(source);
    managed[rel] = hash(content);
    const current = await fs.readFile(target).catch(() => undefined);
    if (current && hash(current) === managed[rel]) { kept++; continue; }
    if (current) {
      const priorManaged = previous.files?.[rel];
      if ((priorManaged && hash(current) !== priorManaged) || (!priorManaged && hash(current) !== managed[rel])) {
        // A local edit: keep it as a visible backup before updating.
        await fs.rename(target, `${target}.user-${stamp}`);
        backups++;
      }
    }
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, content, { mode: 0o600 });
    written++;
  }
  await fs.writeFile(manifestFile, `${JSON.stringify({ v: 1, harnessVersion: VERSION, harnessRoot, files: managed, provisionedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  // Seed the example inputs once; never overwrite user files.
  const examples = path.join(workspace, 'examples', 'inputs');
  if (!(await fs.access(examples).then(() => true, () => false))) {
    await fs.cp(path.join(REPO, 'examples', 'inputs'), examples, { recursive: true, errorOnExist: false });
  }
  return { destination, written, kept, backups };
}

async function modelInfo(model, thinking) {
  const directory = sdkDir();
  if (!directory) throw new Error('SDK not installed locally');
  const { createPiBackend } = await import(pathToFileURL(path.join(directory, 'dist', 'repl', 'backend.js')).href);
  const info = await createPiBackend({ model, thinkingLevel: thinking });
  return {
    model: `${info.provider}/${String(info.modelId).split('/').slice(1).join('/') || info.modelId}`,
    provider: info.provider,
    reasoning: info.reasoning,
    contextWindow: info.contextWindow,
    thinking: info.thinkingLevel,
    supported: info.supportedThinkingLevels,
    warning: info.warning,
  };
}

function tty() { return process.stdin.isTTY && process.stdout.isTTY; }
function versionAtLeast(value, minimum) {
  if (!value) return false;
  const a = String(value).replace(/^v/, '').split('.').map(Number);
  const b = String(minimum).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return true;
}

async function login() {
  const cli = sdkCli();
  say('Signing in through pi (credentials stay in pi’s store)…');
  const child = spawn(process.execPath, [cli, 'login', '--json'], { cwd: REPO, stdio: ['inherit', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; process.stdout.write(chunk); });
  const code = await new Promise(resolve => child.on('exit', resolve));
  if (code !== 0) fail('Login did not complete');
  const line = output.split('\n').filter(item => item.trim().startsWith('{')).at(-1);
  if (!line) fail('Login finished but reported no model');
  const result = JSON.parse(line);
  if (result.model) {
    await writeConfig({ model: result.model });
    say(green(`Saved model ${result.model}`));
  }
  return result;
}

async function ensureModel(flags, config) {
  const backend = flags.backend || config.backend || 'pi';
  if (backend === 'env') {
    const model = flags.model || config.model;
    if (!model) throw new Error('The env backend needs --model provider:model (or model set)');
    return { model, backend };
  }
  const auth = path.join(os.homedir(), '.pi', 'agent', 'auth.json');
  const hasAuth = await fs.access(auth).then(() => true, () => false);
  if (!hasAuth && !flags.noLogin) {
    if (!tty()) throw new Error(`No pi credentials. Run 'deepclause-harness login' or 'deepclause login', then retry.`);
    await login();
    return ensureModel({ ...flags, noLogin: true }, await readConfig());
  }
  const model = flags.model || config.model;
  const thinking = flags.thinking ?? (flags.model ? undefined : config.thinking);
  try {
    const info = await modelInfo(model, thinking);
    if (info.warning) say(dim(`! ${info.warning}`));
    return { ...info, backend: 'pi' };
  } catch (error) {
    throw new Error(`${error.message}\n  Run 'deepclause-harness login' to sign in and choose a model, or 'deepclause-harness model set <provider/model>'`);
  }
}

async function doctor(flags) {
  const workspace = await workspacePath(flags);
  const harnessRoot = await resolveHarnessRoot(flags);
  const config = await readConfig();
  const sdk = await sdkVersion();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check('sdk', Boolean(sdk), sdk ? `${sdk} (local)` : 'missing (run scripts/install.sh)');
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  check('node', nodeMajor >= 22, process.version);
  const python = await runCapture(process.platform === 'win32' ? 'python' : 'python3', ['--version']).catch(() => '');
  check('python', /3\.(1[0-9]|[2-9][0-9])/.test(python), python.trim() || 'missing (Python-backed workflows fail)');
  const manifest = await fs.readFile(path.join(workspace, '.pi', 'deepclause', '.deployment.json'), 'utf8').then(JSON.parse).catch(() => undefined);
  check('workspace', Boolean(manifest), manifest ? `${workspace} (${Object.keys(manifest.files).length} managed files)` : `${workspace} (not provisioned; run workspace init)`);
  let model;
  try { model = await ensureModel({ ...flags, noLogin: true }, config); check('model', true, `${model.model}${model.thinking ? ` (thinking ${model.thinking})` : ''}${model.reasoning ? ' · reasoning' : ''}`); }
  catch (error) { check('model', false, String(error.message).split('\n')[0]); }
  const auth = path.join(os.homedir(), '.pi', 'agent', 'auth.json');
  check('auth', await fs.access(auth).then(() => true, () => false), 'pi credentials in ~/.pi/agent/auth.json');
  if (flags.json) { console.log(JSON.stringify({ version: VERSION, harnessRoot, workspace, sdk, checks }, null, 2)); return checks.every(item => item.ok) ? 0 : 1; }
  say(`\n${green('deepclause-harness')} ${VERSION}`);
  say(`harness    ${REPO}`);
  say(`deployment ${harnessRoot}`);
  say(`workspace  ${workspace}`);
  for (const item of checks) say(`  ${item.ok ? green('✔') : red('✖')} ${item.name.padEnd(10)} ${item.detail}`);
  return checks.every(item => item.ok) ? 0 : 1;
}

function runCapture(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve(output) : reject(new Error(output)));
  });
}

async function start(flags) {
  const workspace = await workspacePath(flags);
  const harnessRoot = await resolveHarnessRoot(flags);
  await fs.mkdir(workspace, { recursive: true, mode: 0o700 });
  if (!flags.noProvision) {
    const result = await provision(workspace, harnessRoot);
    if (result.written || result.backups) say(dim(`workspace synced: ${result.written} written, ${result.kept} unchanged${result.backups ? `, ${result.backups} local edits backed up` : ''}`));
  }
  const config = await readConfig();
  let model;
  try { model = await ensureModel(flags, config); }
  catch (error) { fail(error.message); }
  const cli = sdkCli();
  const args = [cli, 'serve', '.pi/deepclause/harness.dml', '--workspace', workspace];
  // SDK 0.7.2+ can provision from an external root itself; 0.7.1 relies on the
  // launcher's provisioning above (the workspace already has .pi/deepclause).
  const sdk = await sdkVersion();
  if (versionAtLeast(sdk, '0.7.2')) args.push('--harness-root', harnessRoot);
  else say(dim(`  sdk ${sdk ?? '?'} predates --harness-root; using the launcher-provisioned workspace`));
  args.push('--backend', model.backend || 'pi');
  if (model.model) args.push('--model', model.model);
  if (model.thinking) args.push('--thinking', model.thinking);
  if (!flags.local) { args.push('--sandbox'); if (!flags.offline) args.push('--allow-network'); }
  for (const [flag, value] of [['--port', flags.port], ['--host', flags.host], ['--public-url', flags.publicUrl], ['--token-env', flags.tokenEnv]]) if (value) args.push(flag, value);
  if (flags.noHostCheck) args.push('--no-host-check');
  if (flags.noOriginCheck) args.push('--no-origin-check');
  if (flags.passthrough) args.push(...flags.passthrough);
  say(`\n${green('DeepClause Harness')} ${VERSION}`);
  say(`  workspace ${workspace}`);
  say(`  model     ${model.model || '(env backend)'}`);
  say(`  mode      ${flags.local ? 'local (no sandbox, no network)' : flags.offline ? 'sandbox (no network)' : 'sandbox + network'}`);
  say(dim(`  state     ${path.join(workspace, '.pi', 'deepclause', 'serve')}`));
  if (flags.dryRun) { say(`\n  ${dim('$')} node ${args.map(a => /\s/.test(a) ? JSON.stringify(a) : a).join(' ')}`); return 0; }
  const child = spawn(process.execPath, args, { cwd: workspace, stdio: 'inherit', env: process.env });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  return new Promise(resolve => child.on('exit', code => resolve(code ?? 0)));
}

const flags = parse(process.argv.slice(2));
if (flags.help || flags._.length === 0) { usage(); process.exit(0); }
const command = flags._[0];

if (command === 'version') { console.log(`deepclause-harness ${VERSION} · sdk ${(await sdkVersion()) ?? 'missing'}`); process.exit(0); }
if (command === 'start') process.exit(await start(flags));
if (command === 'doctor') process.exit(await doctor(flags));
if (command === 'login') { await login(); process.exit(0); }
if (command === 'model') {
  const sub = flags._[1];
  if (!sub || sub === 'show') { const config = await readConfig(); let model; try { model = await ensureModel({ ...flags, noLogin: true }, config); } catch (error) { fail(error.message); } console.log(`${model.model}${model.thinking ? ` (thinking ${model.thinking})` : ''}${model.reasoning ? ' · reasoning' : ''}`); process.exit(0); }
  if (sub === 'set') {
    const spec = flags._[2]; if (!spec) fail('model set needs provider/model');
    const info = await modelInfo(spec, flags.thinking);
    if (info.warning) say(dim(`! ${info.warning}`));
    await writeConfig({ model: info.model, ...(info.thinking ? { thinking: info.thinking } : {}) });
    say(green(`Saved model ${info.model}${info.thinking ? ` (thinking ${info.thinking})` : ''}`));
    process.exit(0);
  }
  if (sub === 'adopt') {
    const config = await readConfig(); const info = await modelInfo(config.model, config.thinking);
    await writeConfig({ model: info.model, ...(info.thinking ? { thinking: info.thinking } : {}) });
    say(green(`Saved model ${info.model}`)); process.exit(0);
  }
  fail(`Unknown model command: ${sub}`);
}
if (command === 'workspace') {
  const sub = flags._[1] || 'show';
  const workspace = await workspacePath(flags);
  if (sub === 'show') { const config = await readConfig(); console.log(workspace); console.log(dim(`manifest ${path.join(workspace, '.pi', 'deepclause', '.deployment.json')}`)); process.exit(0); }
  if (sub === 'set' || sub === 'init') {
    const target = path.resolve(flags._[2] || workspace);
    await fs.mkdir(target, { recursive: true, mode: 0o700 });
    const harnessRoot = await resolveHarnessRoot(flags);
    const result = await provision(target, harnessRoot);
    await writeConfig({ workspace: target });
    say(green(`Workspace ${target} ready (${result.written} files written, ${result.kept} unchanged)`));
    process.exit(0);
  }
  fail(`Unknown workspace command: ${sub}`);
}
fail(`Unknown command: ${command} (see --help)`);
