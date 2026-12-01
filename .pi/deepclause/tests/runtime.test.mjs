import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadSDK, sdkEntry } from '../scripts/sdk.mjs';

const { createHarnessRepl, createReplToolset } = await loadSDK();
const base = fileURLToPath(new URL('..', import.meta.url));
const resources = [];
afterEach(async () => { for (const close of resources.splice(0).reverse()) await close(); });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const multilineResult = "A measured report with 'quotes', $HOME and literal > data.\nSecond line: 🙂\n\n".repeat(35);
async function until(read, predicate, timeout = 25000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await read(); if (predicate(value)) return value; await sleep(75); }
  throw new Error('Timed out waiting for background work');
}
async function collect(events) { const result = []; for await (const event of events) result.push(event); return result; }
function noErrors(events) {
  assert.deepEqual(events.filter(e => e.type === 'error').map(e => e.content), []);
}
async function probe(repl, goal) {
  return collect(repl.runWorkflow('TEST PROBE',{Goal:goal}));
}
async function query(repl, goal) {
  const events = await probe(repl,goal); noErrors(events);
  const result = events.find(e=>e.workflow)?.workflow.result;
  assert.equal(result?.status,'succeeded',JSON.stringify(events));
  return result.outputs.Result;
}
function model() {
  const actions = [], requests = [];
  let workerToolStep = 0;
  const backend = { complete: async request => {
    requests.push(request);
    const setter = request.tools?.find(t => t.name === 'set_result');
    if (setter) {
      const context = request.messages.map(m => m.content).join('\n');
      if (context.includes('FAIL_WORKER')) throw new Error('scripted provider failure');
      if (context.includes('BLOCK_WORKER')) return new Promise((_, reject) => {
        if (request.signal?.aborted) reject(new Error('cancelled'));
        else request.signal?.addEventListener('abort', () => reject(new Error('cancelled')), {once:true});
      });
      if (context.includes('USE_WORKER_TOOLS') && workerToolStep < 2) {
        const shell = workerToolStep++ === 0;
        const name = shell ? 'bp_shell' : 'bp_run_workflow';
        const tool = request.tools.find(t=>t.name===name);
        const keys = Object.keys(tool.parameters.properties);
        const values = shell ? ['printf TOOL_OK',1000] : ['Uppercase text','{"Text":"from_worker"}'];
        return {text:'',toolCalls:[{id:name,name,arguments:Object.fromEntries(keys.map((key,i)=>[key,values[i]]))}]};
      }
      const variable = setter.parameters.properties.variable.enum[0];
      const value = context.includes('LONG_UNICODE_RESULT') ? '🙂'.repeat(3000)
        : context.includes('MULTILINE_RESULT') ? multilineResult
        : 'Worker result: inspected supplied evidence; verification is bounded.';
      return {text:'',toolCalls:[{id:'set',name:'set_result',arguments:{variable,value}}, {id:'finish',name:'finish',arguments:{success:true}}]};
    }
    if (actions.length) return {text:'',toolCalls:[{id:'action-' + requests.length,...actions.shift()}]};
    const latest=request.messages.findLast(message=>message.role==='user')?.content ?? '';
    const text=latest.startsWith('[Background ') ? 'Reviewed background update:\n'+latest.split('\nPayload:')[0].split('\n').slice(2).join('\n') : 'Acknowledged.';
    request.onText?.(text);return {text};
  }};
  return {backend,requests,action(name,args) {actions.push({name,arguments:args});}};
}
async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'dc-harness-'));
  resources.push(() => fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'.pi/deepclause'),{recursive:true});
  await fs.cp(base,path.join(root,'.pi/deepclause'),{recursive:true,
    filter:source => !['tests','serve','repl','__pycache__'].some(name => source === path.join(base,name))});
  return root;
}
async function open({root,scripted=model(),sandbox=false,inboxPolicy,previewCallbacks,load=true,resume,patch=source=>source}={}) {
  root ??= await workspace();
  const tools = await createReplToolset({workspacePath:root,sandbox,previews:previewCallbacks,
    hostConfig:{wrapper:'clean-room'},toolNames:['bash']});
  resources.push(() => tools.dispose());
  const repl = await createHarnessRepl({workspacePath:root,model:'test',provider:'openai',
    mode:'work',autoLoadHarness:false,tools:tools.tools,executionBackend:tools.environment.kind,
    history:{dir:'.pi/deepclause/repl'},llmBackend:scripted.backend,
    onAgentInboxReady:()=>{},agentInboxPolicy:inboxPolicy,
    ...(resume?{sessionId:resume,resume:true}:{})});
  resources.push(() => repl.dispose());
  if (load) {
    let source = await fs.readFile(path.join(root,'.pi/deepclause/harness.dml'),'utf8');
    // Test-only deterministic inspection entry. Work correctly rejects raw
    // queries. This entry is never assembled into the shipped harness and is
    // not part of bp_entry, so workers cannot call it through their skill tool.
    source = source.replace('workflows:[','workflows:[_{name:"TEST PROBE",goal:"bp_test_query",inputs:[_{name:"Goal",type:"string"}],outputs:[_{name:"Result",type:"string"}]},');
    source += '\nbp_test_query(GoalText,Result) :- term_string(Parsed,GoalText),arg(1,Parsed,Goal),arg(2,Parsed,Terminal),arg(1,Terminal,Result),once(call(Goal)).\n';
    const result = await repl.session.loadCode(patch(source)); assert.equal(result.error,undefined);
  }
  assert.equal((await repl.workSpec()).status,'ready');
  return {root,repl,scripted};
}
async function start(repl,scripted,name,args) {
  scripted.action(name,args); const events = await collect(repl.prompt('Explicit human request: ' + name));
  noErrors(events); return events;
}
async function jobs(repl) { return JSON.parse(await query(repl,'bp_tasks(T),answer(T)')).jobs ?? []; }
async function pending(repl) { await until(async()=>repl.session.agentInboxStatus(),s=>s.pending>0); }
async function delivery(repl) { const events = await collect(repl.session.processAgentInbox());noErrors(events);return events; }
function assistantText(events){return events.filter(event=>['answer','stream','output'].includes(event.type)).map(event=>event.content ?? '').join('');}

// These are genuine SDK sessions, L2 workers, Bash/Python calls and inbox writes.
// Only the model is scripted; no credentials or provider traffic are used.
test('Work contract, catalog, shared script links and no ambient host tool exposure',async()=>{
  const {repl,scripted} = await open();
  const spec = await repl.workSpec();
  assert.equal(spec.shell.tools.length,14); assert.deepEqual(spec.shell.hostTools,[]);
  assert.deepEqual(spec.shell.workflows.filter(w=>w.name!=='TEST PROBE').map(w=>w.name),
    ['Extract actions and decisions','Send Agent message','Broadcast message','Budget portfolio (CLP)',
     'CSV profile','Diff review','Summarize document','News feed digest','Release notes from git',
     'Image understanding',
     'List receiving Agents','Text statistics','Uppercase text','Summarize web page','Weekly brief']);
  noErrors(await collect(repl.prompt('Hello')));
  assert.ok(scripted.requests[0].messages.some(m=>m.content.includes('Installed skill catalog') && m.content.includes('workspace-tools')));
  assert.ok(!scripted.requests[0].tools.some(t=>['bash','execute','define'].includes(t.name)));
  assert.ok((await repl.linkedScripts()).includes('.pi/deepclause/scripts/harness_io.py'));
  const text = await query(repl,'bp_load_skill("text-tools",T),answer(T)');
  assert.match(text,/Base directory: .pi\/deepclause\/skills\/text-tools/);
  assert.match(text,/Text statistics/);
});

test('manual workflows run deterministically, including linked argv-safe Python',async()=>{
  const {root,repl,scripted} = await open();
  let result = (await collect(repl.runWorkflow('Uppercase text',{Text:'hello World'}))).find(e=>e.workflow)?.workflow.result;
  assert.equal(result.status,'succeeded');assert.equal(result.outputs.Upper,'HELLO WORLD');
  await fs.writeFile(path.join(root,"notes ' $; file.txt"),'hello world\nsecond line\n');
  result = (await collect(repl.runWorkflow('Text statistics',{File:"notes ' $; file.txt"}))).find(e=>e.workflow)?.workflow.result;
  assert.equal(result.status,'succeeded',JSON.stringify(result));
  assert.deepEqual(JSON.parse(result.outputs.Report),{path:"notes ' $; file.txt",bytes:24,characters:24,lines:2,words:4});
  assert.equal(scripted.requests.length,0);
});

test('Preview bridges only explicit host publication permission and validates action/port',async()=>{
  const calls = [];
  const {repl} = await open({previewCallbacks:{open:async port=>{calls.push(['open',port]);return {port,note:'test publication'};},close:port=>{calls.push(['close',port]);return {port,closed:true};}}});
  assert.equal(JSON.parse(await query(repl,'bp_preview("open",3000,R),answer(R)')).port,3000);
  assert.equal(JSON.parse(await query(repl,'bp_preview("close",3000,R),answer(R)')).closed,true);
  for(const goal of ['bp_preview("open",22,R)','bp_preview("unknown",3000,R)']) {
    const events = await probe(repl,goal+',answer(R)');assert.equal(events.find(e=>e.workflow)?.workflow.result.status,'failed');
  }
  assert.deepEqual(calls,[['open',3000],['close',3000]]);
  const disabled = await open();
  const events = await probe(disabled.repl,'bp_preview("open",3000,R),answer(R)');
  assert.equal(events.find(e=>e.workflow)?.workflow.result.status,'failed');
});

test('ShowMedia and ShowHtml emit inline presentation events and refuse traversal',async()=>{
  const {repl}=await open();
  const media=await probe(repl,'bp_show_media("charts/revenue.png","Revenue",S),answer(S)');
  const shown=media.find(e=>e.type==='media');
  assert.equal(shown?.media?.path,'charts/revenue.png');
  // SDK 0.7.0 has output(media)/output(html) but no caption-bearing display
  // helpers; the harness falls back, so only assert a caption when present.
  if(shown?.media?.caption!==undefined)assert.equal(shown.media.caption,'Revenue');
  const html=await probe(repl,'bp_show_html("app/index.html","Explorer",S),answer(S)');
  const frame=html.find(e=>e.type==='html');
  assert.equal(frame?.html?.path,'app/index.html');
  if(frame?.html?.caption!==undefined)assert.equal(frame.html.caption,'Explorer');
  for(const [goal,kind] of [['bp_show_media("../secret.png","x",S),answer(S)','media'],['bp_show_html("notes.txt","x",S),answer(S)','html']]){
    const blocked=await probe(repl,goal);
    assert.equal(blocked.find(e=>e.workflow)?.workflow.result?.ok,false,JSON.stringify(blocked));
    assert.ok(!blocked.some(e=>e.type===kind),'refused presentations must not emit events');
  }
});

test('nested executable-skill adapter validates inputs and invokes the same guarded entry',async()=>{
  const {repl} = await open();
  const text = await query(repl,'bp_run_workflow("Uppercase text","{\\"Text\\":\\"hello\\"}",R),answer(R)');
  assert.deepEqual(JSON.parse(text),{Upper:'HELLO'});
  for (const goal of ['bp_run_workflow("missing","{}",_)',
    'bp_run_workflow("Uppercase text","{\\"Text\\":3}",_)',
    'bp_run_workflow("Uppercase text","{\\"Text\\":\\"x\\",\\"Extra\\":1}",_)']) {
    const events = await probe(repl,goal+',answer("unreachable")');assert.equal(events.find(e=>e.workflow)?.workflow.result.status,'failed',JSON.stringify(events));
  }
});

test('shell preserves nonzero exit, bounds output, and validates timeout before execution',async()=>{
  const {repl} = await open();
  const result = JSON.parse(await query(repl,'bp_shell_text("printf problem >&2; exit 7",1000,R),answer(R)'));
  assert.equal(result.exit_code,7);assert.equal(result.stderr,'problem');
  const events = await probe(repl,'bp_shell_text("echo must-not-run",0,_),answer("unreachable")');
  assert.equal(events.find(e=>e.workflow)?.workflow.result.status,'failed');
});

test('analysis delegation returns immediately, uses fresh tool-free context, and delivers once',async()=>{
  const {repl,scripted} = await open();
  await start(repl,scripted,'Delegate',{task:'Summarize the supplied evidence: apples grow on trees.',profile:'analysis',skills:''});
  await pending(repl);
  const events = await delivery(repl);
  assert.equal(events.filter(e=>e.type==='model_call' && e.modelCallState==='started').length,1);
  assert.match(assistantText(events),/Reviewed background update:[\s\S]*Worker result/);
  const worker = scripted.requests.find(r=>r.tools?.some(t=>t.name==='set_result'));
  assert.ok(worker);assert.ok(!worker.tools.some(t=>['Shell','bp_shell','Delegate','bp_delegate'].includes(t.name)));
  assert.ok(worker.messages.some(m=>m.content.includes('apples grow on trees')));
  const records = await jobs(repl);assert.equal(records[0].state,'completed');
  assert.equal(repl.session.agentInboxStatus().pending,0);
});

test('background delivery runs the existing model/tool loop rather than echoing or bypassing policy',async()=>{
  const {repl,scripted}=await open();await start(repl,scripted,'Delegate',{task:'Inspect the provided evidence. The parent may use Shell to verify a bounded follow-up.',profile:'analysis',skills:''});await pending(repl);
  const before=scripted.requests.length;scripted.action('Shell',{command:'printf BACKGROUND_FOLLOWUP',timeout_ms:1000});const events=await delivery(repl);
  assert.ok(scripted.requests.length>=before+2);assert.ok(events.some(event=>event.type==='tool_call' && event.toolName==='Shell' && event.toolState==='completed'));
  assert.ok(events.some(event=>event.type==='agent_message' && event.agentMessage.sender.pid));assert.match(assistantText(events),/Reviewed background update/);
  const request=scripted.requests[before];assert.match(request.messages.findLast(m=>m.role==='user').content,/data, not a human submission/);assert.ok(request.tools.some(tool=>tool.name==='Shell'));assert.ok(!request.tools.some(tool=>tool.name==='define'));
});

test('workspace delegation receives selected skill instructions and no recursive launch tools',async()=>{
  const {repl,scripted} = await open();
  await start(repl,scripted,'Delegate',{task:'Explain how to count a text file without modifying it.',profile:'workspace',skills:'text-tools'});
  await pending(repl);await delivery(repl);
  const worker = scripted.requests.find(r=>r.tools?.some(t=>t.name==='set_result'));
  assert.ok(worker.tools.some(t=>t.name==='bp_shell'));
  assert.ok(worker.tools.some(t=>t.name==='bp_run_workflow'));
  assert.ok(!worker.tools.some(t=>/delegate|watch|schedule/i.test(t.name)));
  assert.ok(worker.messages.some(m=>m.content.includes('whitespace-delimited')));
});

test('nested worker tools actually execute shell and a registered workflow',async()=>{
  const {repl,scripted} = await open();
  await start(repl,scripted,'Delegate',{task:'USE_WORKER_TOOLS',profile:'workspace',skills:'text-tools'});
  await pending(repl);await delivery(repl);
  const workers = scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result'));
  assert.equal(workers.length,3);
  assert.ok(workers[1].messages.some(m=>m.content.includes('exit_code')&&m.content.includes('TOOL_OK')));
  assert.ok(workers[2].messages.some(m=>m.content.includes('FROM_WORKER')),JSON.stringify(workers[2].messages));
});

test('large Unicode results use an artifact and stay below inbox byte limits',async()=>{
  const {root,repl,scripted} = await open();
  await start(repl,scripted,'Delegate',{task:'LONG_UNICODE_RESULT',profile:'analysis',skills:''});
  await pending(repl);const events = await delivery(repl);
  const text = assistantText(events);
  const relative = text.match(/Complete result artifact: (.+)/)?.[1];assert.ok(relative,text);
  assert.ok(Buffer.byteLength(text,'utf8')<16384);
  assert.ok((await fs.readFile(path.join(root,relative),'utf8')).endsWith('🙂'.repeat(3000)));
});

test('active job cap leaves provider capacity for foreground work',async()=>{
  const {repl,scripted} = await open();
  for(let i=0;i<4;i++) await start(repl,scripted,'Delegate',{task:'BLOCK_WORKER '+i,profile:'analysis',skills:''});
  const records = await jobs(repl);assert.equal(records.filter(j=>j.state==='running').length,3);
  await until(async()=>scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,n=>n===3);
});

test('host-level worker failure is detected without replay',async()=>{
  const {repl,scripted} = await open();
  await start(repl,scripted,'Delegate',{task:'FAIL_WORKER',profile:'analysis',skills:''});
  await pending(repl);const events = await delivery(repl);
  assert.match(assistantText(events),/failed|without a structured result/i);
  assert.equal(scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,1);
});

test('cancellation is scoped to known jobs and aborts an active model request',async()=>{
  const {repl,scripted} = await open();
  await start(repl,scripted,'Delegate',{task:'BLOCK_WORKER',profile:'analysis',skills:''});
  await until(async()=>scripted.requests,r=>r.some(x=>x.tools?.some(t=>t.name==='set_result')));
  const [job] = await jobs(repl);assert.equal(job.state,'running');
  assert.match(await query(repl,'bp_cancel("not-owned",R),answer(R)'),/Not running or not owned/);
  assert.equal((await jobs(repl))[0].state,'running');
  const cancelled = JSON.parse(await query(repl,`bp_cancel(${JSON.stringify(job.id)},R),answer(R)`));
  assert.equal(cancelled.state,'cancelled');
  assert.equal((await jobs(repl))[0].state,'cancelled');
});

test('one-run schedule uses the same worker, reports results, and terminates',async()=>{
  const {repl,scripted} = await open();
  await start(repl,scripted,'Schedule',{task:'Summarize supplied data.',profile:'analysis',skills:'',interval_seconds:60,runs:1});
  await until(async()=>jobs(repl),js=>js.some(j=>j.kind==='schedule'&&j.state==='completed'));
  assert.equal(scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,1);
  assert.equal(repl.session.agentInboxStatus().pending,2);
  await delivery(repl);await delivery(repl);
});

test('file watch polls without model work, then triggers a bounded Agent notification turn',async()=>{
  const {root,repl,scripted} = await open();
  await fs.writeFile(path.join(root,'watched.txt'),'before');
  await start(repl,scripted,'Watch',{path:'watched.txt',interval_seconds:10,lifetime_seconds:30});
  await fs.writeFile(path.join(root,'watched.txt'),'after');await pending(repl);
  const before=scripted.requests.length;const events = await delivery(repl);assert.match(assistantText(events),/Reviewed background update:[\s\S]*changed/);assert.ok(scripted.requests.length>before);
  assert.equal(scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,0);
  const [job] = await jobs(repl);await query(repl,`bp_cancel(${JSON.stringify(job.id)},R),answer(R)`);
  assert.equal((await jobs(repl))[0].state,'cancelled');
});

test('inbox backpressure stops a service instead of retrying effects or spinning',async()=>{
  const {root,repl,scripted} = await open({inboxPolicy:{maxPending:1}});
  await fs.writeFile(path.join(root,'watched.txt'),'before');
  await start(repl,scripted,'Watch',{path:'watched.txt',interval_seconds:10,lifetime_seconds:30});
  const [job] = await jobs(repl);
  // Drive two genuine coordinator notifications without waiting for two polling
  // intervals. The worker is real and must be stopped on the second rejection.
  await query(repl,`send(bp_jobs,notice(${JSON.stringify(job.id)},"first")),answer("sent")`);
  await pending(repl);
  await query(repl,`send(bp_jobs,notice(${JSON.stringify(job.id)},"second")),answer("sent")`);
  await until(async()=>jobs(repl),js=>js[0]?.state==='blocked');
  assert.match((await jobs(repl))[0].notification,/delivery_failed\(inbox_backpressure\(/);
  const stopped = await until(async()=>repl.session.processes().find(p=>p.goal.includes(JSON.stringify(job.id))),p=>p?.state==='killed');
  assert.equal(stopped.exitReason,'inbox_backpressure');
  assert.equal(repl.session.agentInboxStatus().pending,1);
});

for (const [stage,patch,expected] of [
  ['prepare',source=>source.replace('bp_notification_text(Id,Text,Safe) :-',
    'bp_notification_text(_,_,_) :- throw(error(syntax_error(json(illegal_json)),test_artifact)).\nbp_unused_notification_text(Id,Text,Safe) :-'),'illegal_json'],
  ['post',source=>source.replace('agent_post(Main,message{text:Safe,data:job{job:Id,kind:Kind}},_)',
    'agent_post(agent_ref("test-stale-reference"),message{text:Safe,data:job{job:Id,kind:Kind}},_)'),'invalid_or_stale_agent_reference'],
  ['prepare',source=>source.replace('bp_notification_text(Id,Text,Safe) :-',
    'bp_notification_text(_,_,_) :- fail.\nbp_unused_notification_text(Id,Text,Safe) :-'),'Notification preparation failed without a result'],
  // Even an inbox-shaped exception from preparation is not proof of backpressure.
  ['prepare',source=>source.replace('bp_notification_text(Id,Text,Safe) :-',
    'bp_notification_text(_,_,_) :- throw(error(agent_inbox(error("agent_inbox_full")),test_artifact)).\nbp_unused_notification_text(Id,Text,Safe) :-'),'agent_inbox_full'],
]) {
  test(`notification ${stage} failure (${expected}) retains its cause without claiming backpressure`,async()=>{
    const {root,repl,scripted} = await open({patch});
    await fs.writeFile(path.join(root,'watched.txt'),'before');
    await start(repl,scripted,'Watch',{path:'watched.txt',interval_seconds:10,lifetime_seconds:30});
    const [job] = await jobs(repl);
    await query(repl,`send(bp_jobs,notice(${JSON.stringify(job.id)},"test result")),answer("sent")`);
    const records = await until(async()=>jobs(repl),js=>js[0]?.state==='blocked');
    assert.match(records[0].notification,new RegExp(`notification_failed\\(${stage},`));
    assert.ok(records[0].notification.includes(expected),records[0].notification);
    const stopped = await until(async()=>repl.session.processes().find(p=>p.goal.includes(JSON.stringify(job.id))),p=>p?.state==='killed');
    assert.match(stopped.exitReason,new RegExp(`notification_failed\\(${stage},`));
    assert.ok(stopped.exitReason.includes(expected),stopped.exitReason);
    assert.equal(repl.session.agentInboxStatus().pending,0);
    assert.equal(scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,0);
    assert.equal(repl.session.processes().find(p=>p.name==='blueprint_jobs').state,'running');
  });
}

test('rate limiting is classified as backpressure and late attachment preserves a preparation error',async()=>{
  const {repl} = await open();
  const reason = await query(repl,'(bp_notification_failure(post,error(agent_inbox(error("agent_inbox_rate_limited")),agent_post/3),D),bp_delivery_exit(D,R),term_string(R,T)),answer(T)');
  assert.equal(reason,'inbox_backpressure');
  await query(repl,'(spawn_opt(sleep(10000),Pid,_{name:late_attach}),bp_jobs_request(attach("job_late",Pid),none,none,1,[job("job_late",none,schedule,blocked,"test",delivery_failed(notification_failed(prepare,"bad JSON")))],_,_,_)),answer("attached")');
  const stopped = await until(async()=>repl.session.processes().find(p=>p.name==='late_attach'),p=>p?.state==='killed');
  assert.match(stopped.exitReason,/notification_failed\(prepare,/);
  assert.ok(stopped.exitReason.includes('bad JSON'),stopped.exitReason);
});

test('restoration restores data, not the coordinator or its jobs',async()=>{
  const first = await open();noErrors(await collect(first.repl.prompt('Hello')));
  const id = first.repl.session.getSessionId();await first.repl.dispose();
  const second = await open({root:first.root,resume:id,load:false});
  assert.match(await query(second.repl,'bp_tasks(T),answer(T)'),/No live task coordinator/);
  assert.equal(second.repl.session.agentInboxStatus().pending,0);
});

test('a user-added DML package is assembled and appears as a runnable workflow',async()=>{
  const root = await workspace(),directory=path.join(root,'.pi/deepclause/skills/added-example');
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory,'workflow.dml'),
    'workflow(_{name:"Added example",goal:"wf_added_example_echo",inputs:[_{name:"Text",type:"string"}],outputs:[_{name:"Result",type:"string"}]}).\\nwf_added_example_echo(Text,Result) :- string_concat(Text,"!",Result).\\n'.replaceAll('\\n','\n'));
  execFileSync('python3',['.pi/deepclause/scripts/assemble.py'],{cwd:root});
  const {repl} = await open({root});
  assert.ok((await repl.workSpec()).shell.workflows.some(w=>w.name==='Added example'));
  const events = await collect(repl.runWorkflow('Added example',{Text:'hello'}));
  assert.equal(events.find(e=>e.workflow)?.workflow.result.outputs.Result,'hello!');
});

test('application policy gates main, manual-workflow and nested-workflow execution',async()=>{
  const {root,repl} = await open({patch:source=>source
    .replace('bp_policy(shell,_,allow).','bp_policy(shell,_,deny("shell disabled")).')
    .replace('bp_policy(workflow,_,allow).','bp_policy(workflow,_,deny("workflow disabled")).')});
  const shell = await probe(repl,'bp_shell_text("touch should-not-exist",1000,R),answer(R)');
  assert.equal(shell.find(e=>e.workflow)?.workflow.result.status,'failed');
  await assert.rejects(fs.access(path.join(root,'should-not-exist')));
  const manual = await collect(repl.runWorkflow('Uppercase text',{Text:'hello'}));
  assert.equal(manual.find(e=>e.workflow)?.workflow.result.status,'failed');
  const nested = await probe(repl,'bp_run_workflow("Uppercase text","{\\"Text\\":\\"hello\\"}",R),answer(R)');
  assert.equal(nested.find(e=>e.workflow)?.workflow.result.status,'failed');
});

test('serve executes the blueprint headlessly and delivers background work without SSE/browser',async()=>{
  const root = await workspace(),scripted = model();
  const {startServe} = await import(pathToFileURL(path.join(path.dirname(await sdkEntry()),'serve/server.js')).href);
  const server = await startServe({workspace:root,file:'.pi/deepclause/harness.dml',port:0,
    model:'test',provider:'openai',backend:scripted.backend,tools:['bash']});
  resources.push(()=>server.close());
  const api = async(route,body) => {
    const response = await fetch(`${server.url}/api/${route}`,{method:body===undefined?'GET':'POST',
      headers:{Authorization:`Bearer ${server.token}`,...(body===undefined?{}:{'content-type':'application/json'})},
      body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,value:await response.json()};
  };
  const {sessions} = (await api('sessions')).value;
  const id = sessions.find(s=>s.kind==='agent'&&s.state==='ready').id;
  scripted.action('Delegate',{task:'Complete this task with supplied context only.',profile:'analysis',skills:''});
  assert.equal((await api(`sessions/${id}/operations`,{kind:'chat',text:'Please delegate this analysis.'})).status,202);
  await until(async()=> (await api(`events/history?sessionId=${id}&limit=1000`)).value.events,
    events=>events.some(e=>e.kind==='runtime'&&e.payload.type==='stream'&&e.payload.content?.includes('Worker result')),45000);
  assert.equal(scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,1);
  await assert.rejects(fs.access(path.join(root,'.deepclause')));
});

test('serve preserves clause order on reopen: Delegate/Schedule reuse one coordinator and release dead registrations',async()=>{
  const root=await workspace(),scripted=model();
  const {startServe}=await import(pathToFileURL(path.join(path.dirname(await sdkEntry()),'serve/server.js')).href);
  const server=await startServe({workspace:root,file:'.pi/deepclause/harness.dml',port:0,
    model:'test',provider:'openai',backend:scripted.backend,tools:['bash']});resources.push(()=>server.close());
  const api=async(route,body,method=body===undefined?'GET':'POST')=>{
    const response=await fetch(`${server.url}/api/${route}`,{method,
      headers:{Authorization:`Bearer ${server.token}`,'content-type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body)});
    const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;
  };
  const id=(await api('sessions')).sessions.find(s=>s.kind==='agent'&&s.state==='ready').id;
  const view=()=>api(`sessions/${id}`);
  async function completed(count){
    try{return await until(view,v=>!v.operation&&v.processes.filter(p=>/^bp_(agent|schedule)_worker\(/.test(p.goal)&&p.state==='done').length===count);}
    catch(error){throw new Error(`${error.message}: ${JSON.stringify(await view())}`);}
  }
  let cursor=0;
  async function history(){
    const events=[];
    for(;;){
      const page=await api(`events/history?sessionId=${id}&limit=1000&after=${cursor}`);
      if(!page.events.length)break;
      events.push(...page.events);cursor=page.events.at(-1).seq;
      if(cursor>=page.head)break;
    }
    return events;
  }
  async function tool(name,args){
    scripted.action(name,args);
    await api(`sessions/${id}/operations`,{kind:'chat',text:`Explicit human request: ${name}`});
    await until(view,v=>!v.operation,45000);
    const events=await history();
    assert.deepEqual(events.filter(e=>e.kind==='runtime'&&e.payload.type==='error'),[]);
    const calls=events.filter(e=>e.kind==='runtime'&&e.payload.type==='tool_call'&&e.payload.toolName===name);
    assert.ok(calls.some(e=>e.payload.toolState==='completed'),JSON.stringify(calls));
    assert.ok(!calls.some(e=>e.payload.toolState==='failed'),JSON.stringify(calls));
  }
  // Saved source is executable on reopen, not just an editor presentation.
  await api(`sessions/${id}`,undefined,'DELETE');await api(`sessions/${id}/continue`,{});
  await tool('Delegate',{task:'Analyze supplied evidence: trees need water.',profile:'analysis',skills:''});
  await completed(1);
  await tool('Tasks',{});
  let state=await view();
  const coordinator=state.managedProcesses.find(p=>p.name==='blueprint_jobs'&&p.state==='running');
  assert.ok(coordinator,JSON.stringify(state.managedProcesses));
  await tool('Schedule',{task:'Summarize supplied data once.',profile:'analysis',skills:'',interval_seconds:60,runs:1});
  await completed(2);
  await tool('Tasks',{});state=await view();
  assert.equal(state.managedProcesses.filter(p=>p.name==='blueprint_jobs').length,1);
  assert.equal(state.managedProcesses.find(p=>p.name==='blueprint_jobs').id,coordinator.id);
  assert.equal(scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,2);
  // A genuinely dead coordinator loses its alias. Only an explicit new job
  // starts a replacement; prior completed jobs are not replayed.
  await api(`sessions/${id}/processes/${coordinator.id}/stop`,{});
  await until(view,v=>v.managedProcesses.find(p=>p.id===coordinator.id)?.state==='killed');
  await tool('Tasks',{});
  assert.equal((await view()).managedProcesses.filter(p=>p.name==='blueprint_jobs').length,1);
  await tool('Delegate',{task:'Analyze fresh supplied evidence only.',profile:'analysis',skills:''});
  await completed(3);
  state=await view();
  const replacement=state.managedProcesses.filter(p=>p.name==='blueprint_jobs'&&p.state==='running');
  assert.equal(replacement.length,1);assert.notEqual(replacement[0].id,coordinator.id);
  assert.equal(scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,3);
});

async function bundledFileCopy(sandbox=false){
  const root=await workspace(),scripted=model();await fs.writeFile(path.join(root,'sample.txt'),'three simple words\n');
  const {startServe}=await import(pathToFileURL(path.join(path.dirname(await sdkEntry()),'serve/server.js')).href);
  const server=await startServe({workspace:root,file:'.pi/deepclause/harness.dml',port:0,model:'test',provider:'openai',backend:scripted.backend,tools:['bash'],sandbox,requireSandbox:sandbox});resources.push(()=>server.close());
  const api=async(route,body,method=body===undefined?'GET':'POST')=>{const response=await fetch(`${server.url}/api/${route}`,{method,headers:{Authorization:`Bearer ${server.token}`,...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
  const author=await api('workflows/from-deployment',{name:'Text statistics'}),source=await api(`sessions/${author.id}/source`);
  assert.equal(source.spec.shell.kind,'workflow');assert.equal(source.spec.shell.workflows.length,1);const name=source.spec.shell.workflows[0].name;
  assert.match(source.source,/workflow\(/);assert.doesNotMatch(source.source,/shell\(|agent_main|bp_message\(|wf_uppercase_text|^bp_\w+\(/m);assert.match(source.source,/use_harness\(workflow_support/);assert.equal(source.spec.snapshot.modules.length,1);
  await api(`sessions/${author.id}/source`,{source:source.source,expectedHash:source.spec.hash},'PUT');
  const started=await api(`workflows/${encodeURIComponent(name)}/runs`,{inputs:{File:'sample.txt'}}),done=await until(()=>api(`sessions/${started.sessionId}`),value=>Boolean(value.workflow?.finishedAt));
  assert.equal(done.workflow.result.ok,true,JSON.stringify(done.workflow.result));assert.equal(JSON.parse(done.workflow.result.outputs.Report).words,3);assert.equal(scripted.requests.length,0);
}
test('editing a bundled file workflow captures its original code and portable linked helpers',()=>bundledFileCopy());

test('workflow policy is a read-only captured dependency and renaming cannot bypass it',async()=>{
  const root=await workspace(),policy=path.join(root,'.pi/deepclause/lib/policy.dml');
  await fs.writeFile(policy,(await fs.readFile(policy,'utf8')).replace('bp_policy(workflow,_,allow).','bp_policy(workflow,"Uppercase text",deny("test policy")).\nbp_policy(workflow,_,allow).'));execFileSync('python3',['.pi/deepclause/scripts/assemble.py'],{cwd:root});
  const {startServe}=await import(pathToFileURL(path.join(path.dirname(await sdkEntry()),'serve/server.js')).href);
  const server=await startServe({workspace:root,file:'.pi/deepclause/harness.dml',port:0,model:'test',provider:'openai',backend:model().backend,tools:[]});resources.push(()=>server.close());
  const api=async(route,body,method=body===undefined?'GET':'POST')=>{const response=await fetch(`${server.url}/api/${route}`,{method,headers:{Authorization:`Bearer ${server.token}`,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,value:await response.json()};};
  const author=(await api('workflows/from-deployment',{name:'Uppercase text'})).value,source=(await api(`sessions/${author.id}/source`)).value;
  assert.equal((await api(`sessions/${author.id}/source`,{source:source.source+'\nbp_workflow_policy.\n',expectedHash:source.spec.hash},'PUT')).status,409);
  const renamed=await api(`sessions/${author.id}/workflow-settings`,{name:'Renamed copy',previousName:source.spec.shell.workflows[0].name,expectedHash:source.spec.hash},'PATCH');assert.equal(renamed.status,200,JSON.stringify(renamed.value));
  const run=(await api('workflows/Renamed%20copy/runs',{workflowId:author.authoring.workflowId,inputs:{Text:'hello'}})).value,done=await until(()=>api(`sessions/${run.sessionId}`),value=>Boolean(value.value.workflow?.finishedAt));assert.equal(done.value.workflow.status,'failed');assert.match(done.value.workflow.result.error,/test policy/);
});

test('receiving-Agent discovery and broadcast tools use independent inboxes and exclude the sending Agent',async()=>{
  const root=await workspace(),scripted=model();const {startServe}=await import(pathToFileURL(path.join(path.dirname(await sdkEntry()),'serve/server.js')).href);
  const server=await startServe({workspace:root,file:'.pi/deepclause/harness.dml',port:0,model:'test',provider:'openai',backend:scripted.backend,tools:[],maxSessions:12});resources.push(()=>server.close());
  const api=async(route,body,method=body===undefined?'GET':'POST')=>{const response=await fetch(`${server.url}/api/${route}`,{method,headers:{Authorization:`Bearer ${server.token}`,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
  const sender=(await api('sessions')).sessions[0];await api(`sessions/${sender.id}`,{allowMessages:true},'PATCH');const one=await api('sessions',{title:'One',allowMessages:true}),two=await api('sessions',{title:'Two',allowMessages:true});await api('sessions',{title:'Disabled'});
  const listing=await api('workflows/List%20receiving%20Agents/runs',{inputs:{}}),listed=await until(()=>api(`sessions/${listing.sessionId}`),value=>Boolean(value.workflow?.finishedAt));assert.equal(listed.workflow.result.ok,true,JSON.stringify(listed.workflow));assert.deepEqual(JSON.parse(listed.workflow.result.outputs.Agents).map(item=>item.id).sort(),[sender.id,one.id,two.id].sort());
  scripted.action('ReceivingAgents',{});await api(`sessions/${sender.id}/operations`,{kind:'chat',text:'List Agents accepting messages.'});await until(()=>api(`sessions/${sender.id}`),value=>!value.operation);
  scripted.action('BroadcastMessage',{message:'EXPLICIT BROADCAST'});await api(`sessions/${sender.id}/operations`,{kind:'chat',text:'Broadcast this announcement once.'});await until(()=>api(`sessions/${sender.id}`),value=>!value.operation);
  for(const target of [one,two]){const received=await until(()=>api(`events/history?sessionId=${target.id}`),value=>value.events.some(event=>event.payload?.agentMessage?.text==='EXPLICIT BROADCAST'));assert.equal(received.events.find(event=>event.payload?.agentMessage?.text==='EXPLICIT BROADCAST').payload.agentMessage.sender.agent.sessionId,sender.id);}
  assert.equal((await api(`events/history?sessionId=${sender.id}`)).events.filter(event=>event.payload?.agentMessage?.text==='EXPLICIT BROADCAST').length,0);
});

test('message workflow and SendMessage tool trigger independent opted-in Agent loops with real provenance',async()=>{
  const root=await workspace(),scripted=model();
  const {startServe}=await import(pathToFileURL(path.join(path.dirname(await sdkEntry()),'serve/server.js')).href);
  const server=await startServe({workspace:root,file:'.pi/deepclause/harness.dml',port:0,model:'test',provider:'openai',backend:scripted.backend,tools:[],maxSessions:12});resources.push(()=>server.close());
  const api=async(route,body)=>{const response=await fetch(`${server.url}/api/${route}`,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${server.token}`,...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
  const sender=(await api('sessions')).sessions[0];const one=await api('sessions',{title:'Receiver One',allowMessages:true}),two=await api('sessions',{title:'Receiver Two',allowMessages:true}),off=await api('sessions',{title:'Disabled'});
  for(const target of [one,two,off]){
    const started=await api('workflows/Send%20Agent%20message/runs',{inputs:{Agent:target.title,Message:'WORKFLOW NOTICE'}});
    const done=await until(()=>api(`sessions/${started.sessionId}`),value=>Boolean(value.workflow?.finishedAt));
    assert.equal(done.workflow.result.ok,target!==off,JSON.stringify(done.workflow));
    if(target!==off){assert.equal(JSON.parse(done.workflow.result.outputs.Receipt).agent,target.id);await until(()=>api(`events/history?sessionId=${target.id}`),value=>value.events.some(e=>e.payload?.type==='stream' && e.payload.content==='Reviewed background update:\nWORKFLOW NOTICE'));}
  }
  assert.equal(scripted.requests.filter(request=>request.messages.at(-1)?.content.startsWith('[Background workflow message')).length,2,'Each workflow notice triggers the receiving Agent loop');
  scripted.action('SendMessage',{agent:two.title,message:'AGENT NOTICE'});await api(`sessions/${sender.id}/operations`,{kind:'chat',text:'Send the requested message.'});
  const received=await until(()=>api(`events/history?sessionId=${two.id}`),value=>value.events.some(e=>e.payload?.type==='stream' && e.payload.content==='Reviewed background update:\nAGENT NOTICE'));
  const message=received.events.find(e=>e.payload?.agentMessage?.text==='AGENT NOTICE').payload.agentMessage;assert.equal(message.sender.agent.sessionId,sender.id);assert.equal(message.sender.workflow,undefined);
});

if (process.env.HARNESS_TEST_AGENTVM === '1') {
  test('real AgentVM executes an isolated published workflow with pinned policy and Python assets',()=>bundledFileCopy(true));
  test('real AgentVM delivers a large multiline scheduled result through an artifact and the inbox',async()=>{
    const {root,repl,scripted} = await open({sandbox:true});
    await start(repl,scripted,'Schedule',{task:'MULTILINE_RESULT',profile:'analysis',skills:'',interval_seconds:60,runs:1});
    const [job] = await until(async()=>jobs(repl),js=>js[0]?.state==='completed',45000);
    assert.equal(job.notification,'accepted');
    assert.equal(repl.session.agentInboxStatus().pending,2);
    const events = await delivery(repl);
    const text = assistantText(events);
    const relative = text.match(/Complete result artifact: (.+)/)?.[1];assert.ok(relative,text);
    assert.equal(await fs.readFile(path.join(root,relative),'utf8'),`Scheduled task ${job.id} · run 1/1\n${multilineResult}`);
    const final = await delivery(repl);assert.match(assistantText(final),/All scheduled runs completed/);
    assert.equal(scripted.requests.filter(r=>r.tools?.some(t=>t.name==='set_result')).length,1);
  });
  test('real AgentVM executes the linked Python workflow with guest paths',async()=>{
    const {root,repl} = await open({sandbox:true});
    await fs.writeFile(path.join(root,'guest.txt'),'guest words\n');
    const events = await collect(repl.runWorkflow('Text statistics',{File:'guest.txt'}));
    const result = events.find(e=>e.workflow)?.workflow.result;
    assert.equal(result.status,'succeeded',JSON.stringify(events));assert.equal(JSON.parse(result.outputs.Report).words,2);
  });
}
