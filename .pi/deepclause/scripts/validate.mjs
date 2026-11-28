#!/usr/bin/env node
// Parse and statically validate with the installed SDK. No model or shell calls.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadSDK } from './sdk.mjs';

const workspace = fileURLToPath(new URL('../../..', import.meta.url));
const { createHarnessRepl } = await loadSDK();
let repl;
try {
  repl = await createHarnessRepl({workspacePath:workspace,model:'validation',provider:'openai',
    mode:'work',autoLoadHarness:false,tools:new Map(),
    llmBackend:{complete:async()=>{throw new Error('Validation must not call a model');}}});
  const source = await readFile(new URL('../harness.dml', import.meta.url), 'utf8');
  const loaded = await repl.session.loadCode(source);
  if (loaded.error) throw new Error(loaded.error);
  const spec = await repl.workSpec();
  if (spec.status !== 'ready') throw new Error(spec.diagnostics.join('\n'));
  console.log(`Valid Work harness: ${spec.shell.tools.length} tools, ${spec.shell.workflows.length} workflows`);
  for (const item of spec.shell.workflows) console.log(`  ${item.name}`);
} catch (error) {
  console.error(String(error)); process.exitCode = 1;
} finally { await repl?.dispose(); }
