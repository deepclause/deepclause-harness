#!/usr/bin/env node
/**
 * Regenerate the README screenshots against this harness.
 *
 * Starts the real server with a scripted model (no credentials, no network) and
 * drives headless Chrome. The images are therefore reproducible; run the same
 * steps interactively with a real model if you want release-quality prose.
 *
 *   node scripts/screenshots.mjs            # writes docs/images/*.png
 *   CHROME=/path/to/chrome node scripts/screenshots.mjs
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sdkEntry } from '../.pi/deepclause/scripts/sdk.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const images = path.join(repo, 'docs', 'images');
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-shots-'));
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-shots-ws-'));
let server, chrome, socket;

const summary = 'SUMMARY:\nThe team decided to ship the import fix this week and keep the legacy export until the migration guide lands.\nPOINTS:\n- Import fix ships in this release\n- Legacy export stays until the guide is published\nQUESTIONS:\n- Do we need an import preview step?';

function backend() {
  return { complete: async request => {
    const prompt = (request.messages ?? []).map(message => message.content).join('\n');
    const answer = prompt.includes('ACTIONS:')
      ? 'SUMMARY:\nWeekly product sync.\nACTIONS:\n- Ben profiles the importer\nDECISIONS:\n- Ship the import fix\nQUESTIONS:\n- Who owns customer communication?'
      : summary;
    const setter = request.tools?.find(tool => tool.name === 'set_result');
    if (setter) {
      const variable = setter.parameters.properties.variable.enum[0];
      return { text: '', toolCalls: [
        { id: 'set', name: 'set_result', arguments: { variable, value: answer } },
        { id: 'finish', name: 'finish', arguments: { success: true } },
      ] };
    }
    return { text: answer };
  } };
}

try {
  // A private copy of the harness keeps the live deployment's serve state alone.
  await fs.mkdir(path.join(workspace, '.pi/deepclause'), { recursive: true });
  await fs.cp(path.join(repo, '.pi/deepclause'), path.join(workspace, '.pi/deepclause'), { recursive: true,
    filter: source => !['tests', 'serve', 'repl', '__pycache__'].some(name => source === path.join(repo, '.pi/deepclause', name)) });
  await fs.cp(path.join(repo, 'examples'), path.join(workspace, 'examples'), { recursive: true });
  const { startServe } = await import(pathToFileURL(path.join(path.dirname(await sdkEntry()), 'serve/server.js')).href);
  server = await startServe({ workspace, file: '.pi/deepclause/harness.dml', port: 0,
    model: 'stub', provider: 'openai', backend: backend(), tools: ['bash'], maxSessions: 8, title: 'Screenshot' });
  const api = async (route, body) => {
    const response = await fetch(`${server.url}/api/${route}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${server.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json();
    if (!response.ok) throw new Error(`${route}: ${JSON.stringify(value)}`);
    return value;
  };
  const started = await api('workflows/Summarize%20document/runs',
    { inputs: { File: 'examples/inputs/meeting-notes.md', Style: 'executive', MaxWords: 0 } });
  for (let i = 0; i < 240; i++) {
    const view = await api(`sessions/${started.sessionId}`);
    if (view.workflow?.finishedAt) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  await fs.mkdir(images, { recursive: true });
  chrome = spawn(process.env.CHROME || 'google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu',
    '--disable-dev-shm-usage', '--hide-scrollbars', '--force-device-scale-factor=1',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', data => { stderr = (stderr + data).slice(-8000); });

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const waitFor = async (read, test, label, timeout = 40000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const value = await read().catch(() => undefined);
      if (test(value)) return value;
      await sleep(100);
    }
    throw new Error(`Timed out: ${label}\n${stderr}`);
  };

  const port = await waitFor(() => fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').then(text => text.split('\n')[0]), Boolean, 'Chrome port');
  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(String(event.data));
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result);
    }
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const shot = async (name, width = 1440, height = 1000) => {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await sleep(400);
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(images, name), Buffer.from(data, 'base64'));
    console.log(`wrote docs/images/${name}`);
  };

  await call('Runtime.enable');
  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: `${server.url}/#token=${encodeURIComponent(server.token)}` });
  await waitFor(() => evaluate(`document.querySelectorAll('#workflows .work-side-item').length`), count => count >= 10, 'workflows loaded');
  await shot('work-home.png');

  // Run result: open the finished run from the Runs dock.
  await evaluate(`document.querySelector('#runs-toggle').click()`);
  await waitFor(() => evaluate(`document.querySelectorAll('#workflow-run-pane .run-table tbody tr').length`), count => count > 0, 'runs listed');
  await evaluate(`document.querySelector('#workflow-run-pane .run-table tbody tr button').click()`);
  await waitFor(() => evaluate(`document.querySelector('#workflow-run-pane .run-details')?.textContent`), text => text?.includes('Summary'), 'run details');
  await shot('run-result.png');

  // Workflow form with typed fields, descriptions and defaults.
  await evaluate(`document.querySelector('#runs-toggle').click()`);
  await sleep(300);
  await evaluate(`document.querySelector('#workflows .work-side-item').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('#modal .workflow-form'))`), Boolean, 'workflow form');
  await shot('workflow-form.png');
  await evaluate(`document.querySelector('#modal-close').click()`);

  // Author: conversation plus code, the same published bundle.
  await evaluate(`document.querySelector('#workflows [aria-label^="Edit"]').click()`);
  await waitFor(() => evaluate(`document.querySelector('#author-code .source-editor')?.value`), text => text?.includes('workflow('), 'author code', 60000);
  await shot('author.png');
  await fs.writeFile(path.join(repo, 'docs', 'images', 'README.md'),
    '# Screenshots\n\nGenerated by `node scripts/screenshots.mjs` against this harness with a\nscripted model (no credentials, no network). Re-run it after UI or workflow\nchanges; for release images, run the same flows interactively with a real model\nand replace the files.\n');
} finally {
  socket?.close();
  chrome?.kill('SIGKILL');
  await server?.close();
  await fs.rm(profile, { recursive: true, force: true });
  await fs.rm(workspace, { recursive: true, force: true });
}
