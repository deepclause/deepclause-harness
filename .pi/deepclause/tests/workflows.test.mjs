/**
 * Bundled-workflow fixtures: real DML sessions, real linked Python, scripted
 * model. Retrieval is exercised against a loopback fixture server (explicit
 * `AllowPrivate`), so the real fetch path runs without any external network.
 *
 * These tests prove the deterministic half of each workflow (parsing, dedupe,
 * sorting, limits, refusal) and that the model is handed bounded evidence. They
 * do not claim live retrieval; scripts/live-net.mjs covers that, opt-in.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadSDK, sdkEntry } from '../scripts/sdk.mjs';

const { createHarnessRepl, createReplToolset } = await loadSDK();
const base = fileURLToPath(new URL('..', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/feeds', import.meta.url));
const resources = [];
afterEach(async () => { for (const close of resources.splice(0).reverse()) await close(); });

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-workflows-'));
  resources.push(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, '.pi/deepclause'), { recursive: true });
  await fs.cp(base, path.join(root, '.pi/deepclause'), { recursive: true,
    filter: source => !['tests', 'serve', 'repl', '__pycache__'].some(name => source === path.join(base, name)) });
  await fs.cp(fileURLToPath(new URL('../../../examples', import.meta.url)), path.join(root, 'examples'), { recursive: true });
  return root;
}

async function gitFixture(root) {
  const dir = path.join(root, 'gitdemo');
  await fs.mkdir(dir, { recursive: true });
  const when = { GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' };
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, ...when } });
  git('init', '-q');
  git('config', 'user.email', 'harness@example.test');
  git('config', 'user.name', 'Harness Test');
  await fs.writeFile(path.join(dir, 'README.md'), '# Demo\n\nLine one.\nLine two.\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Initial import');
  await fs.writeFile(path.join(dir, 'report.py'), 'def total(rows):\n    return sum(rows)\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Add report generator');
  await fs.writeFile(path.join(dir, 'report.py'), 'def total(rows):\n    return round(sum(rows), 2)\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Fix report rounding');
  return dir;
}

async function fixtureServer() {
  const feed = await fs.readFile(path.join(fixtures, 'rss.xml'));
  const atom = await fs.readFile(path.join(fixtures, 'atom.xml'));
  const article = await fs.readFile(path.join(fixtures, 'article.html'));
  const server = http.createServer((request, response) => {
    const route = request.url ?? '/';
    const routes = {
      '/rss.xml': ['application/rss+xml', feed],
      '/atom.xml': ['application/atom+xml', atom],
      '/article': ['text/html; charset=utf-8', article],
    };
    if (route === '/gone.xml') { response.writeHead(404, { 'content-type': 'text/plain' }); response.end('gone'); return; }
    const entry = routes[route];
    if (!entry) { response.writeHead(404); response.end('missing'); return; }
    response.writeHead(200, { 'content-type': entry[0] });
    response.end(entry[1]);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  resources.push(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

/** Scripted model: records every prompt so tests can assert what it was shown. */
function model() {
  const prompts = [];
  const requests = [];
  const summaryAnswer = 'SUMMARY:\nGrounded two-sentence summary of the supplied text.\nPOINTS:\n- First point\n- Second point';
  const actionAnswer = 'SUMMARY:\nMeeting context.\nACTIONS:\n- Ben profiles the importer\nDECISIONS:\n- Ship the import fix\nQUESTIONS:\n- Who owns customer communication?';
  const diffAnswer = 'SUMMARY:\nChanges are small and focused.\nRISKS:\n- report.py rounding can still overflow\nTESTS:\n- Add a rounding test at 0.5';
  const notesAnswer = 'Added\n- Report generator (abc1234)\nFixed\n- Report rounding (def5678)';
  const imageAnswer = 'A blue square with a white diagonal band.';
  const backend = { complete: async request => {
    const prompt = (request.messages ?? []).map(message => message.content).join('\n');
    prompts.push(prompt); requests.push(request);
    const answer = prompt.includes('ACTIONS:') ? actionAnswer
      : prompt.includes('RISKS:') ? diffAnswer
      : prompt.includes('Write release notes') ? notesAnswer
      : prompt.includes('attached image') ? imageAnswer
      : summaryAnswer;
    // Typed DML outputs are bound through the host's set_result protocol, not
    // from free text; answer exactly like a cooperating model.
    const setter = request.tools?.find(tool => tool.name === 'set_result');
    if (setter) {
      const variable = setter.parameters.properties.variable.enum[0];
      return { text: '', toolCalls: [
        { id: 'set', name: 'set_result', arguments: { variable, value: answer } },
        { id: 'finish', name: 'finish', arguments: { success: true } },
      ] };
    }
    request.onText?.(answer);
    return { text: answer };
  } };
  return { backend, prompts, requests };
}

async function open({ root, scripted = model() } = {}) {
  root ??= await workspace();
  const tools = await createReplToolset({ workspacePath: root, toolNames: ['bash'], hostConfig: { wrapper: 'clean-room' } });
  resources.push(() => tools.dispose());
  const repl = await createHarnessRepl({ workspacePath: root, model: 'test', provider: 'openai',
    mode: 'work', autoLoadHarness: false, tools: tools.tools, maxModelCalls: 8,
    executionBackend: tools.environment.kind, llmBackend: scripted.backend });
  resources.push(() => repl.dispose());
  const source = await fs.readFile(path.join(root, '.pi/deepclause/harness.dml'), 'utf8');
  const loaded = await repl.session.loadCode(source);
  assert.equal(loaded.error, undefined);
  const spec = await repl.workSpec();
  assert.equal(spec.status, 'ready', JSON.stringify(spec.diagnostics));
  return { root, repl, scripted, spec };
}

async function until(read, predicate, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await read(); if (predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('Timed out waiting for serve work');
}

async function run(repl, name, inputs) {
  const events = [];
  for await (const event of repl.runWorkflow(name, inputs)) events.push(event);
  assert.deepEqual(events.filter(event => event.type === 'error').map(event => event.content), []);
  const result = events.find(event => event.workflow)?.workflow.result;
  assert.equal(result?.status, 'succeeded', JSON.stringify(events));
  return result.outputs;
}

test('the assembled catalog exposes the bundled workflows and their typed contracts', async () => {
  const { spec } = await open();
  const names = spec.shell.workflows.map(workflow => workflow.name);
  for (const expected of ['Summarize web page', 'News feed digest', 'Text statistics', 'Uppercase text',
    'Send Agent message', 'Broadcast message', 'List receiving Agents']) {
    assert.ok(names.includes(expected), `missing workflow ${expected}`);
  }
  const feed = spec.shell.workflows.find(workflow => workflow.name === 'News feed digest');
  assert.deepEqual(feed.inputs.map(field => field.name), ['Feeds', 'Topic', 'MaxItems', 'AllowPrivate']);
  assert.equal(feed.inputs.find(field => field.name === 'MaxItems').default, 10);
  assert.equal(feed.inputs.find(field => field.name === 'AllowPrivate').default, false);
  assert.ok(feed.inputs.find(field => field.name === 'Feeds').description.length > 20);
  const page = spec.shell.workflows.find(workflow => workflow.name === 'Summarize web page');
  assert.deepEqual(page.outputs.map(field => field.name), ['Title', 'Summary', 'KeyPoints', 'Source', 'FetchedAt']);
});

test('summarize document reports measured counts and splits a three-part reply', async () => {
  const { repl } = await open();
  const outputs = await run(repl, 'Summarize document', { File: 'examples/inputs/meeting-notes.md', Style: 'executive' });
  assert.equal(outputs.Title, 'Product weekly — 2026-11-24');
  assert.equal(outputs.Words, 146);
  assert.equal(outputs.ReadingMinutes, 1);
  assert.equal(outputs.Summary, 'Grounded two-sentence summary of the supplied text.');
  assert.equal(outputs.KeyPoints, '- First point\n- Second point');
  assert.equal(outputs.Questions, '');
});

test('summarize document refuses a missing file instead of inventing content', async () => {
  const { repl } = await open();
  await assert.rejects(run(repl, 'Summarize document', { File: 'examples/inputs/missing.md' }),
    /regular file|ENOENT|missing|Failed|script_failed/);
});

test('extract actions returns the three explicit sections and measured words', async () => {
  const { repl, scripted } = await open();
  const outputs = await run(repl, 'Extract actions and decisions', { File: 'examples/inputs/meeting-notes.md' });
  assert.equal(outputs.Words, 146);
  assert.match(outputs.Summary, /Meeting context/);
  assert.match(outputs.Actions, /Ben profiles the importer/);
  assert.match(outputs.Decisions, /Ship the import fix/);
  assert.match(outputs.OpenQuestions, /customer communication/);
  assert.match(scripted.prompts.at(-1), /never infer an owner, date or decision/);
});

test('csv profile keeps exact numbers in the table and model observations separate', async () => {
  const { repl } = await open();
  const outputs = await run(repl, 'CSV profile', { File: 'examples/inputs/sales.csv', MaxRows: 1000, TopN: 3 });
  assert.equal(outputs.Rows, 9);
  assert.match(outputs.Report, /\| column \| type \|/);
  assert.match(outputs.Report, /\| units \| integer \| 8 \| 1 \|/);
  assert.match(outputs.Report, /## Observations/);
  const profile = JSON.parse(outputs.Profile);
  assert.equal(profile.rowsScanned, 9);
  assert.equal(profile.columns.find(column => column.name === 'revenue').median, 10950);
});

test('csv profile rejects an empty file with a clear error', async () => {
  const { root, repl } = await open();
  await fs.writeFile(path.join(root, 'examples/inputs/empty.csv'), '');
  await assert.rejects(run(repl, 'CSV profile', { File: 'examples/inputs/empty.csv' }), /CSV file is empty|Failed/);
});

test('budget portfolio solves the exact optimum with mandatory items', async () => {
  const { repl } = await open();
  const outputs = await run(repl, 'Budget portfolio (CLP)', { Items: 'examples/inputs/budget-items.json', Budget: 100 });
  assert.equal(outputs.ItemsConsidered, 4);
  assert.equal(outputs.TotalCost, 100);
  assert.equal(outputs.TotalValue, 180);
  assert.match(outputs.Selection, /Onboarding rewrite/);
  assert.match(outputs.Selection, /Support tooling/);
  assert.match(outputs.Selection, /Security patch/);
  assert.doesNotMatch(outputs.Selection, /Import reliability/);
  assert.match(outputs.Report, /Grounded two-sentence summary|scripted/);
});

test('budget portfolio refuses an infeasible mandatory set and malformed items', async () => {
  const { repl } = await open();
  await assert.rejects(run(repl, 'Budget portfolio (CLP)', { Items: 'examples/inputs/budget-items.json', Budget: 5 }),
    /mandatory items already exceed the budget|Failed/);
  await assert.rejects(run(repl, 'Budget portfolio (CLP)', { Items: '[{"name":"x","cost":1.5,"value":2}]', Budget: 10 }),
    /integer|Failed/);
});

test('image understanding attaches the image and answers a focused question', async () => {
  const { repl, scripted } = await open();
  const outputs = await run(repl, 'Image understanding', {
    File: 'examples/inputs/sample.png',
    Question: 'What does this image show?',
    Detail: 'Answer in one sentence.',
  });
  assert.match(outputs.Answer, /blue square/i);
  assert.match(outputs.Notes, /sample\.png \(image\/png\)/);
  const attached = scripted.requests.some(request => request.messages.some(message => message.media?.some(media => media.mimeType === 'image/png')));
  assert.ok(attached, 'the model request carries the image reference');
  const prompt = scripted.prompts.at(-1);
  assert.match(prompt, /ONLY what is visible in the attached image/);
  assert.match(prompt, /Answer in one sentence/);
});

test('image understanding rejects non-image paths before calling the model', async () => {
  const { repl, scripted } = await open();
  const before = scripted.requests.length;
  await assert.rejects(run(repl, 'Image understanding', { File: 'examples/inputs/meeting-notes.md' }), /png|image|Failed/);
  assert.equal(scripted.requests.length, before);
});

test('release notes read commits from a local repository', async () => {
  const { root, repl } = await open();
  await gitFixture(root);
  const outputs = await run(repl, 'Release notes from git', { Repo: 'gitdemo', Since: '2000-01-01', MaxCommits: 10 });
  assert.equal(outputs.CommitCount, 3);
  assert.match(outputs.Commits, /Fix report rounding/);
  assert.match(outputs.Commits, /Add report generator/);
  assert.match(outputs.Notes, /Report generator/);
  assert.match(outputs.Range, /^since /);
});

test('release notes skip the model when the range is empty', async () => {
  const { root, repl, scripted } = await open();
  await gitFixture(root);
  const before = scripted.prompts.length;
  const outputs = await run(repl, 'Release notes from git', { Repo: 'gitdemo', Since: '2026-01-01', MaxCommits: 10 });
  assert.equal(outputs.CommitCount, 0);
  assert.equal(outputs.Commits, '');
  assert.match(outputs.Notes, /No commits matched/);
  assert.equal(scripted.prompts.length, before);
});

test('diff review reports exact line counts and parsed review sections', async () => {
  const { root, repl } = await open();
  await gitFixture(root);
  const outputs = await run(repl, 'Diff review', { Repo: 'gitdemo', Base: 'HEAD~1', Head: 'HEAD', MaxLines: 200 });
  assert.equal(outputs.Added, 1);
  assert.equal(outputs.Deleted, 1);
  assert.equal(outputs.Truncated, false);
  assert.match(outputs.Files, /report\.py \(\+1\/-1\)/);
  assert.equal(outputs.Summary, 'Changes are small and focused.');
  assert.match(outputs.Risks, /rounding/);
  assert.match(outputs.MissingTests, /rounding test/);
});

test('diff review reports an empty range without calling the model', async () => {
  const { root, repl, scripted } = await open();
  await gitFixture(root);
  const before = scripted.prompts.length;
  const outputs = await run(repl, 'Diff review', { Repo: 'gitdemo', Base: 'HEAD', Head: 'HEAD' });
  assert.equal(outputs.Added, 0);
  assert.equal(outputs.Deleted, 0);
  assert.equal(outputs.Truncated, false);
  assert.match(outputs.Summary, /No changes/);
  assert.equal(outputs.Risks, '');
  assert.equal(scripted.prompts.length, before);
});

test('weekly brief composes the published Summarize document workflow in serve', async () => {
  const root = await workspace();
  const prompts = [];
  const requests = [];
  const backend = { complete: async request => {
    const prompt = (request.messages ?? []).map(message => message.content).join('\n');
    prompts.push(prompt); requests.push(request);
    const answer = prompt.includes('Write a weekly brief')
      ? 'This week: meeting-notes.md records the import decision.'
      : 'SUMMARY:\nGrounded summary of meeting notes.\nPOINTS:\n- Import fix decided';
    const setter = request.tools?.find(tool => tool.name === 'set_result');
    if (setter) {
      const variable = setter.parameters.properties.variable.enum[0];
      return { text: '', toolCalls: [
        { id: `set-${prompts.length}`, name: 'set_result', arguments: { variable, value: answer } },
        { id: `finish-${prompts.length}`, name: 'finish', arguments: { success: true } },
      ] };
    }
    return { text: answer };
  } };
  const { startServe } = await import(pathToFileURL(path.join(path.dirname(await sdkEntry()), 'serve/server.js')).href);
  const server = await startServe({ workspace: root, file: '.pi/deepclause/harness.dml', port: 0,
    model: 'test', provider: 'openai', backend, tools: ['bash'] });
  resources.push(() => server.close());
  const api = async (route, body) => {
    const response = await fetch(`${server.url}/api/${route}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${server.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json();
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  };
  const started = await api('workflows/Weekly%20brief/runs', { inputs: { Directory: 'examples/inputs', MaxFiles: 2 } });
  const done = await until(() => api(`sessions/${started.sessionId}`), view => view.workflow?.finishedAt);
  assert.equal(done.workflow.result.ok, true, JSON.stringify(done.workflow.result));
  assert.equal(done.workflow.result.outputs.FileCount, 1);
  assert.match(done.workflow.result.outputs.Files, /meeting-notes\.md/);
  assert.match(done.workflow.result.outputs.Summaries, /Grounded summary/);
  assert.match(done.workflow.result.outputs.Brief, /meeting-notes\.md/);
  // One child summary prompt and one final brief prompt.
  assert.ok(prompts.some(prompt => prompt.includes('Summarize the document below')));
  assert.ok(prompts.some(prompt => prompt.includes('Write a weekly brief')));
}, 120000);

test('summarize web page sends bounded fixture text to the model and splits the reply', async () => {
  const origin = await fixtureServer();
  const { repl, scripted } = await open();
  {
    const outputs = await run(repl, 'Summarize web page', { URL: `${origin}/article`, AllowPrivate: true });
    assert.equal(outputs.Title, 'Prolog and Constraint Logic');
    assert.equal(outputs.Source, `${origin}/article`);
    assert.match(outputs.FetchedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(outputs.Summary, 'Grounded two-sentence summary of the supplied text.');
    assert.equal(outputs.KeyPoints, '- First point\n- Second point');
    const prompt = scripted.prompts.at(-1);
    assert.match(prompt, /Prolog is a logic programming language/);
    assert.match(prompt, /Use only facts present in the page text/);
    assert.ok(prompt.length < 20000, 'prompt must stay bounded');
  }
});

test('summarize web page refuses loopback targets without explicit consent and reports HTTP failures', async () => {
  const origin = await fixtureServer();
  const { repl } = await open();
  {
    await assert.rejects(run(repl, 'Summarize web page', { URL: `${origin}/article` }),
      /private\/loopback/);
    await assert.rejects(run(repl, 'Summarize web page', { URL: 'file:///etc/passwd' }),
      /http:\/\/ or https:\/\//);
    await assert.rejects(run(repl, 'Summarize web page', { URL: `${origin}/gone.xml`, AllowPrivate: true }),
      /HTTP status other than 2xx/);
  }
});

test('news feed digest merges, dedupes, date-sorts and filters fixture items', async () => {
  const origin = await fixtureServer();
  const { repl, scripted } = await open();
  {
    const outputs = await run(repl, 'News feed digest', {
      Feeds: `${origin}/rss.xml\n${origin}/atom.xml`, MaxItems: 10, AllowPrivate: true,
    });
    const lines = outputs.Items.split('\n').filter(line => /^\d+\. \[/.test(line));
    assert.equal(lines.length, 3, outputs.Items);
    assert.match(lines[0], /Atom entry/);          // 2026-11-04, newest first
    assert.match(lines[1], /Newer item/);          // 2026-11-03
    assert.match(lines[2], /Older item & context/);// 2026-11-02
    assert.ok(!outputs.Items.includes('duplicate'), 'duplicate URLs must be removed');
    assert.equal(outputs.Sources.split('\n').length, 3);
    assert.match(outputs.Brief, /Grounded two-sentence summary/);
    const prompt = scripted.prompts.at(-1);
    assert.match(prompt, /\/news\/newer/);
    assert.match(prompt, /items listed below/);
  }
});

test('news feed digest applies topic and item limits and reports unreachable feeds honestly', async () => {
  const origin = await fixtureServer();
  const { repl } = await open();
  {
    const filtered = await run(repl, 'News feed digest', {
      Feeds: `${origin}/rss.xml`, Topic: 'older', MaxItems: 10, AllowPrivate: true,
    });
    assert.equal(filtered.Items.split('\n').filter(line => /^\d+\. \[/.test(line)).length, 1);
    const limited = await run(repl, 'News feed digest', {
      Feeds: `${origin}/rss.xml`, MaxItems: 1, AllowPrivate: true,
    });
    assert.equal(limited.Items.split('\n').filter(line => /^\d+\. \[/.test(line)).length, 1);
    const empty = await run(repl, 'News feed digest', {
      Feeds: `${origin}/gone.xml`, MaxItems: 5, AllowPrivate: true,
    });
    assert.match(empty.Brief, /No items matched/);
    assert.match(empty.Brief, /HTTP 404/);
    assert.equal(empty.Items, '');
    assert.equal(empty.Sources, '');
  }
});
