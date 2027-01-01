import test from 'node:test';
import {createHook} from 'node:async_hooks';
import {getEventListeners} from 'node:events';
import assert from 'node:assert/strict';
import {PassThrough, Readable, Writable} from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import credential from './credential.cjs';
import receiptContract from './receipts.cjs';
import {handler, main, remote, runStdio} from './bridge.mjs';
import {createPlanJournal} from './plan-journal.mjs';
import {main as sessionMain} from './session.mjs';

const deferred = () => {let resolve; const promise = new Promise(r => {resolve = r;}); return {promise, resolve};};
const reply = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});
const context = {gameId: 'cyberpunk2077', profileId: 'test-profile', gamePath: 'F:/Game',
  stagingPath: 'F:/Stage', downloadPath: 'D:/Downloads',
  filesystemIds: {gamePath: '1:2', stagingPath: '1:3', downloadPath: '2:4'}};
const unused = () => ({protocol: 'vortex-agent/1', attempt: null, completion: null, failure: null, interlock: null,
  receiptIssues: [], incompleteCompletionObserved: false, adapterTerminalReceiptObserved: false, terminalOperationVerified: false});

test('malformed tool envelopes never enter the transport, and corrected requests can reuse the ID', async () => {
  const calls=[];
  const handle=handler(async (method,params)=>{
    calls.push(method);
    return method==='tools/list' ? {tools:[]} : reply({protocol:'vortex-agent/1'});
  });
  const request=(method,params)=>handle({jsonrpc:'2.0',id:1,method,params});
  assert.ok((await request('initialize')).result);
  for(const params of [undefined,null,[],{}, {name:42},{name:['deploy_mods']},{name:''},{name:'  '},
    {name:' deploy_mods'}, {name:'deploy_mods\n'}, {name:'health',arguments:[]},
    {name:'health',arguments:null},{name:'health',arguments:false},{name:'health',arguments:'{}'}]){
    const response=await request('tools/call',params);
    assert.equal(response.error?.code,-32602,JSON.stringify(params));
    assert.equal(response.id,1);
  }
  for(const params of [null,[],false,{cursor:42},{cursor:null}]){
    assert.equal((await request('tools/list',params)).error?.code,-32602);
  }
  assert.deepEqual(calls,['tools/call']);
  assert.ok((await request('tools/list')).result);
  assert.ok((await request('tools/call',{name:'health',_meta:{progressToken:1}})).result);
  assert.deepEqual(calls,['tools/call','tools/list','tools/call']);
});

test('bridge CLI rejects invalid arguments before reading the Vortex credential', async t => {
  const tokenReads = t.mock.method(credential, 'readToken', async () => {throw Error('unexpected credential read');});
  for (const argv of [['--health', 'extra'], ['--call', 'health', '{}', 'extra']]) {
    await assert.rejects(main(argv), /Usage: bridge/);
  }
  for (const args of ['', '{', 'null', '[]']) {
    await assert.rejects(main(['--call', 'health', args]), /Invalid MCP JSON payload|JSON object/);
  }
  assert.equal(tokenReads.mock.callCount(), 0);
});

test('initialization refuses malformed health results with a stable diagnostic', async () => {
  const accepted = reply({protocol: 'vortex-agent/1'});
  const other = reply({protocol: 'different-adapter'});
  for (const health of [null, 'upstream', {content: {}}, reply(null), {isError: 'false', ...accepted},
    {content: [...accepted.content, ...other.content]}, {...accepted, structuredContent: {protocol: 'different-adapter'}}]) {
    const handle = handler(async () => health);
    const init = await handle({jsonrpc: '2.0', id: 1, method: 'initialize'});
    assert.match(init.error.message, /Wrong server on port 3701/);
    const next = await handle({jsonrpc: '2.0', id: 2, method: 'tools/list'});
    assert.match(next.error.message, /Initialize the bridge first/);
  }
});

test('MCP tool calls refuse malformed results and preserve valid tool errors', async () => {
  let response;
  const handle = handler(async (_method, params) =>
    params.name === 'health' ? reply({protocol: 'vortex-agent/1'}) : response);
  const init = await handle({jsonrpc: '2.0', id: 1, method: 'initialize'});
  assert.equal(init.error, undefined);
  const request = {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'list_dialogs', arguments: {}}};
  for (response of [null, [], {content: null}, {isError: 'false', ...reply([])}]) {
    const rejected = await handle(request);
    assert.equal(rejected.error?.message, 'Invalid Vortex tool result');
    assert.equal(Object.hasOwn(rejected, 'result'), false);
  }
  response = {isError: true, ...reply({error: 'TOOL_CONCURRENCY_LIMIT'})};
  assert.deepEqual((await handle(request)).result, response);
});

test('bridge CLI refuses malformed tool results before stdout and preserves legitimate error status', async t => {
  let health = reply(null), response;
  const cliOutput = t.mock.method(process.stdout, 'write', () => true);
  t.mock.method(credential, 'readToken', async () => 'synthetic-token');
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const value = JSON.parse(request.body).params.name === 'health' ? health : response;
    return new Response(JSON.stringify({jsonrpc: '2.0', id: 1, result: value}));
  });
  const exit = process.exitCode;
  try {
    await assert.rejects(main(['--health']), /Wrong server on port 3701/);
    health = reply({protocol: 'vortex-agent/1'});
    for (response of [null, 1, [], {content: null}]) {
      await assert.rejects(main(['--call', 'list_dialogs']), /Invalid Vortex tool result/);
    }
    assert.equal(cliOutput.mock.callCount(), 0);
    response = {isError: true, ...reply({error: 'TOOL_CONCURRENCY_LIMIT'})};
    await main(['--call', 'list_dialogs']);
    assert.equal(cliOutput.mock.callCount(), 1);
    assert.equal(process.exitCode, 1);
  } finally { process.exitCode = exit; }
});

test('stdio refuses duplicate decoded apply keys before dispatch and accepts the next frame', async () => {
  const requests = [], responses = [];
  const ambiguous = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":'
    + '{"name":"run_mod_plan","arguments":{"apply":false,"\\u0061pply":true,"plan":{}}}}\n';
  const valid = '{"jsonrpc":"2.0","id":2,"method":"ping"}\n';
  await runStdio(Readable.from([ambiguous, valid]), new Writable({write(bytes, _, callback) {
    responses.push(JSON.parse(bytes)); callback();
  }}), async request => {requests.push(request); return {jsonrpc: '2.0', id: request.id, result: {}};});
  assert.deepEqual(requests, [{jsonrpc: '2.0', id: 2, method: 'ping'}]);
  assert.deepEqual(responses.map(r => [r.id, r.error?.code]), [[null, -32700], [2, undefined]]);
});

test('invalid RPC IDs cannot dispatch direct mutations, reads or initialization', async () => {
  let calls = 0;
  const handle = handler(async (_method, params) => {
    calls++; return reply(params.name === 'health' ? {protocol: 'vortex-agent/1'} : {});
  });
  await handle({jsonrpc: '2.0', id: 1, method: 'initialize'});
  for (const id of [null, {}, [], true, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    for (const method of ['initialize', 'tools/list', 'tools/call']) {
      const result = await handle({jsonrpc: '2.0', id, method,
        params: {name: 'set_mods_enabled', arguments: {...context, requestId: 'invalid_rpc_request', modIds: ['own'], enabled: true}}});
      assert.equal(result.error?.code, -32600);
      assert.equal(result.id, null);
    }
  }
  assert.equal(calls, 1);
});

test('a cancellation at pending capacity stops later plan steps after settling its invoked write', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-plan-test-'));
  t.after(() => fs.rmSync(root, {recursive: true}));
  const entered = deferred(), release = deferred(), answered = deferred();
  const receipts = new Map(), writes = [];
  const handle = handler(async (_method, params) => {
    const {name, arguments: args} = params;
    if (name === 'health') return reply({protocol: 'vortex-agent/1', ...context});
    if (name === 'reconcile_operation') return reply(receipts.get(args.requestId) || unused());
    assert.equal(name, 'set_mods_enabled');
    writes.push(args.requestId);
    if (writes.length === 1) {entered.resolve(); await release.promise;}
    const result = {protocol: 'vortex-agent/1', requestId: args.requestId, operation: name,
      operationCompleted: true, diskDeploymentVerified: false, modIds: args.modIds,
      enabled: args.enabled, enabledFlagsVerified: true};
    receipts.set(args.requestId, {...unused(), adapterTerminalReceiptObserved: true, terminalOperationVerified: true,
      enabledFlags: args.modIds.map(modId => ({modId, installed: true, requested: args.enabled,
        enabled: args.enabled, requestedFlagObserved: true})),
      attempt: {protocol: result.protocol, receiptVersion: receiptContract.VERSION, operation: name, requestId: args.requestId,
        gameId: args.gameId, profileId: args.profileId, at: '2026-01-01T12:00:00.000Z', parameters: args},
      completion: {...result, receiptVersion: receiptContract.VERSION, gameId: args.gameId, profileId: args.profileId,
        at: '2026-01-01T12:00:01.000Z', verificationRequired: receiptContract.VERIFICATION}});
    return reply(result);
  }, {journal: createPlanJournal({root: path.join(root, 'plans')})});
  await handle({jsonrpc: '2.0', id: 'init', method: 'initialize'});
  const input = new PassThrough(), output = new PassThrough();
  let text = '';
  output.on('data', chunk => {text += chunk; if (text.includes('\n')) answered.resolve();});
  const work = runStdio(input, output, handle, 1);
  const plan = {version: 1, context, steps: [0, 1].map(i => ({operation: 'set_mods_enabled',
    requestId: 'capacity_plan_step_' + i, modIds: ['own'], enabled: true})), deploy: null};
  input.write(JSON.stringify({jsonrpc: '2.0', id: 'plan', method: 'tools/call',
    params: {name: 'run_mod_plan', arguments: {plan, apply: true}}}) + '\n');
  await entered.promise;
  input.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 'plan'}}) + '\n');
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  await answered.promise;
  input.end();
  await work;
  assert.deepEqual(writes, ['capacity_plan_step_0']);
  const result = JSON.parse(text).result.structuredContent;
  assert.equal(result.code, 'PLAN_CANCELLED');
  assert.equal(result.completed.length, 1);
  assert.equal(result.completed[0].adapterReceiptVerified, true);
});

test('cancelling a plan before a write aborts its upstream preflight read', {timeout: 3000}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-plan-read-test-'));
  t.after(() => fs.rmSync(root, {recursive: true}));
  const entered = deferred(), release = deferred(), requests = [];
  const response = value => new Response(JSON.stringify({jsonrpc:'2.0', id:1, result: reply(value)}));
  t.mock.method(credential, 'readToken', async () => 'fixture-token');
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const {name} = JSON.parse(request.body).params;
    requests.push(name);
    if (name === 'health') return response({protocol: 'vortex-agent/1', ...context});
    assert.equal(name, 'reconcile_operation');
    entered.resolve(request.signal);
    await release.promise;
    return response(unused());
  });
  const handle = handler(undefined, {journal: createPlanJournal({root: path.join(root, 'plans')})});
  await handle({jsonrpc: '2.0', id: 'init', method: 'initialize'});
  const plan = {version: 1, context, steps: [{operation: 'set_mods_enabled',
    requestId: 'read_only_plan_step', modIds: ['own'], enabled: true}], deploy: null};
  const work = handle({jsonrpc: '2.0', id: 'plan', method: 'tools/call',
    params: {name: 'run_mod_plan', arguments: {plan, apply: true}}});
  try {
    const signal = await entered.promise;
    await handle({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 'plan'}});
    assert.equal((await work).result.structuredContent.code, 'PLAN_CANCELLED');
    assert.equal(signal.aborted, true);
    assert.deepEqual(requests, ['health', 'reconcile_operation']);
  } finally { release.resolve(); }
});

test('stdio EOF settles Install Now and cancels the remaining wizard workflow', {timeout: 3000}, async () => {
  const entered = deferred(), release = deferred();
  const collection = {modId: 'fixture-owner', archiveId: 'fixture-archive', collectionId: 1, revisionId: 2, revisionNumber: 3};
  const args = {context, ...collection, apply: true, startRequestId: 'eof_wizard_start', doneRequestId: 'eof_wizard_done'};
  const operation = 'advance_collection_wizard', writes = [], receipts = new Map();
  const handle = handler(async (_method, {name, arguments: input}) => {
    if (name === 'health') return reply({protocol: 'vortex-agent/1', ...context});
    if (name === 'reconcile_operation') return reply(receipts.get(input.requestId) ?? unused());
    const phase = writes.length ? 'done' : 'install_now';
    if (name === 'wait_for_collection_activity') return reply({status: 'snapshot', cursor: 'a'.repeat(64),
      nativeEffects: false, nativeDialog: {available: true, count: 0},
      renderer: {available: true, prompts: {installNow: phase === 'install_now', done: phase === 'done'}}});
    if (name === 'read_collection_wizard') return reply({status: 'ready', action: phase, ...context, ...collection});
    assert.equal(name, operation);
    assert.equal(input.action, phase);
    writes.push(input.requestId);
    if (phase === 'install_now') {entered.resolve(); await release.promise;}
    const common = {protocol: 'vortex-agent/1', receiptVersion: receiptContract.VERSION, operation, requestId: input.requestId,
      gameId: input.gameId, profileId: input.profileId, at: '2026-01-01T00:00:00.000Z'};
    const completion = {...common, ...collection, action: phase, nativeTransitionVerified: true,
      operationCompleted: true, diskDeploymentVerified: false, verificationRequired: receiptContract.VERIFICATION,
      transition: phase === 'install_now' ? 'started' : 'finished'};
    receipts.set(input.requestId, {...unused(), terminalOperationVerified: true, adapterTerminalReceiptObserved: true,
      attempt: {...common, parameters: input}, completion});
    return reply(completion);
  });
  await handle({jsonrpc: '2.0', id: 'init', method: 'initialize'});
  const input = new PassThrough(), output = new PassThrough();
  let response = '';
  output.on('data', chunk => {response += chunk;});
  const work = runStdio(input, output, handle);
  input.write(JSON.stringify({jsonrpc: '2.0', id: 'wizard', method: 'tools/call',
    params: {name: 'run_collection_wizard', arguments: args}}) + '\n');
  await entered.promise;
  input.end();
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  await work;
  assert.deepEqual(writes, [args.startRequestId]);
  const result = JSON.parse(response).result.structuredContent;
  assert.equal(result.code, 'WIZARD_CANCELLED');
  assert.deepEqual(result.verified, ['install_now']);
});

test('a queued parse error does not delay cancellation behind backpressured stdout', async () => {
  const entered = deferred(), settle = deferred(), blocked = deferred();
  const input = new PassThrough(), replies = [];
  let cancelled = false, finishWrite;
  const output = new Writable({write(bytes, _, callback) {
    const response = JSON.parse(bytes);
    replies.push(response);
    if (response.error?.code === -32700) {
      finishWrite = callback;
      blocked.resolve();
    } else callback();
  }});
  const work = runStdio(input, output, async request => {
    if (request.method === 'notifications/cancelled') {cancelled = true; return;}
    entered.resolve();
    await settle.promise;
    return {jsonrpc: '2.0', id: request.id, result: {cancelled}};
  }, 2);
  input.write('{"jsonrpc":"2.0","id":"plan","method":"tools/call"}\n');
  await entered.promise;
  input.write('{\n{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"plan"}}\n');
  await blocked.promise;
  await new Promise(resolve => setImmediate(resolve));
  const cancelledBeforeDrain = cancelled;
  finishWrite();
  settle.resolve();
  input.end();
  await work;
  assert.equal(cancelledBeforeDrain, true);
  assert.deepEqual(replies.map(reply => [reply.id, reply.error?.code, reply.result?.cancelled]),
    [[null, -32700, undefined], ['plan', undefined, true]]);
});

test('ordinary overload is bounded, cancels pending plans and never dispatches the excess request', async () => {
  const entered = deferred(), release = deferred();
  let calls = 0, cancelled = false;
  const handle = async request => {
    calls++; entered.resolve(); await release.promise;
    return {jsonrpc: '2.0', id: request.id, result: {}};
  };
  handle.cancelPendingPlans = () => {cancelled = true;};
  const input = new PassThrough(), output = new PassThrough(); output.resume();
  const work = runStdio(input, output, handle, 1).then(() => null, error => error);
  input.write('{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n');
  await entered.promise;
  input.write('{"jsonrpc":"2.0","id":2,"method":"tools/call"}\n');
  await new Promise(resolve => setImmediate(resolve));
  const cancelledBeforeSettlement = cancelled;
  release.resolve(); input.end();
  const error = await work;
  assert.equal(cancelledBeforeSettlement, true);
  assert.equal(calls, 1);
  assert.match(error?.message || '', /MCP request capacity exceeded/);
});

test('cancelling a composed read drops its response and stops further probes only for that request', {timeout: 2000}, async () => {
  const entered = deferred(), release = deferred(), calls = [];
  const handle = handler(async (_method, {name}) => {
    calls.push(name);
    if (name === 'health' && calls.length === 2) {
      entered.resolve();
      return release.promise.then(() => {throw new Error('late read failure');});
    }
    return reply({protocol: 'vortex-agent/1', ...context});
  });
  await handle({jsonrpc: '2.0', id: 'init', method: 'initialize'});
  const read = handle({jsonrpc: '2.0', id: 'inspection', method: 'tools/call', params: {name: 'inspect_session'}});
  await entered.promise;
  await handle({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 'inspection'}});
  assert.equal(await read, undefined);
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  const unrelated = await handle({jsonrpc: '2.0', id: 'health', method: 'tools/call', params: {name: 'health'}});
  assert.equal(unrelated.result.content[0].type, 'text');
  assert.deepEqual(calls, ['health', 'health', 'health']);
});

async function cancelPendingReadiness(tool) {
  const entered=deferred(), release=deferred();
  const handle=handler(async (_method,{name})=>{
    if(name==='health')return reply({protocol:'vortex-agent/1',...context});
    assert.equal(name,tool);
    entered.resolve();
    return release.promise;
  });
  await handle({jsonrpc:'2.0',id:'init',method:'initialize'});
  const pending=handle({jsonrpc:'2.0',id:'readiness',method:'tools/call',params:{name:tool}});
  await entered.promise;
  try {
    await handle({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'readiness'}});
    const sentinel=Symbol('still waiting');
    const observed=await Promise.race([pending,new Promise(resolve=>setImmediate(resolve,sentinel))]);
    assert.equal(observed,undefined);
  } finally {release.resolve(reply({ready:true})); await pending;}
}
for (const tool of ['read_download_retirement_readiness', 'read_tracked_nexus_original', 'read_tracked_nexus_install_readiness', 'read_reviewed_after_rule']) {
  test('cancelling ' + tool + ' settles while the read transport is still pending', {timeout: 2000},
    () => cancelPendingReadiness(tool));
}

test('cancellation settles a direct Vortex read before the transport responds', async t => {
  const entered = deferred(), release = deferred(), finished = deferred();
  const handle = handler(async (_method, {name}) => {
    if (name === 'health') return reply({protocol: 'vortex-agent/1'});
    assert.equal(name, 'read_mod_lifecycle');
    entered.resolve();
    return release.promise;
  });
  t.after(() => release.resolve(reply({mods: []})));
  await handle({jsonrpc: '2.0', id: 'init', method: 'initialize'});
  const pending = handle({jsonrpc: '2.0', id: 'lifecycle', method: 'tools/call',
    params: {name: 'read_mod_lifecycle', arguments: {modIds: ['fixture']}}});
  pending.then(finished.resolve);
  await entered.promise;
  await handle({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 'lifecycle'}});
  const stillPending = Symbol('still pending');
  assert.equal(await Promise.race([finished.promise, new Promise(resolve =>
    setImmediate(() => resolve(stillPending)))]), undefined);
});

test('broken output stops pending direct reads without waiting for Vortex', async t => {
  const entered = deferred(), release = deferred(), input = new PassThrough(), output = new PassThrough();
  const handle = handler(async (_method, {name}) => {
    if (name === 'health') return reply({protocol: 'vortex-agent/1'});
    assert.equal(name, 'read_local_install_readiness');
    entered.resolve();
    return release.promise;
  });
  t.after(() => release.resolve(reply({localArchiveInstallSupported: true})));
  await handle({jsonrpc: '2.0', id: 'init', method: 'initialize'});
  let outcome;
  const work = runStdio(input, output, handle).catch(error => {outcome = error;});
  input.write(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: 'read_local_install_readiness'}}) + '\n');
  await entered.promise;
  output.destroy();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.match(outcome?.message ?? '', /MCP output closed/);
  } finally {
    release.resolve(reply({localArchiveInstallSupported: true}));
    await work;
  }
});

test('cancellation keeps the original response of an invoked direct mutation', async t => {
  const entered = deferred(), release = deferred(), finished = deferred();
  const handle = handler(async (_method, {name}) => {
    if (name === 'health') return reply({protocol: 'vortex-agent/1'});
    assert.equal(name, 'deploy_mods');
    entered.resolve();
    return release.promise;
  });
  const expected = reply({operation: 'deploy_mods', operationCompleted: true});
  t.after(() => release.resolve(expected));
  await handle({jsonrpc: '2.0', id: 'init', method: 'initialize'});
  const pending = handle({jsonrpc: '2.0', id: 'deploy', method: 'tools/call',
    params: {name: 'deploy_mods'}});
  pending.then(finished.resolve);
  await entered.promise;
  await handle({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 'deploy'}});
  const stillPending = Symbol('still pending');
  assert.equal(await Promise.race([finished.promise, new Promise(resolve =>
    setImmediate(() => resolve(stillPending)))]), stillPending);
  release.resolve(expected);
  assert.deepEqual((await pending).result, expected);
});

test('cancelled read transport does not dispatch after credential lookup and aborts an active fetch', {timeout: 2000}, async () => {
  const token = deferred(), controller = new AbortController();
  const reading = remote('tools/list', {}, async () => assert.fail('request dispatched after cancellation'),
    () => token.promise, controller.signal);
  controller.abort();
  token.resolve('fixture-token');
  await assert.rejects(reading, {name: 'AbortError'});

  const entered = deferred(), active = new AbortController();
  const dispatched = remote('tools/list', {}, (_url, {signal}) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {once: true});
    entered.resolve();
  }), async () => 'fixture-token', active.signal);
  await entered.promise;
  active.abort();
  await assert.rejects(dispatched);
});

test('broken output cancels outstanding allowlisted reads without waiting for their transport', {timeout: 2000}, async () => {
  const entered = deferred(), release = deferred(), input = new PassThrough(), output = new PassThrough();
  const handle = handler(async method => {
    if (method !== 'tools/list') return reply({protocol: 'vortex-agent/1'});
    entered.resolve();
    return release.promise;
  });
  await handle({jsonrpc: '2.0', id: 'init', method: 'initialize'});
  const work = runStdio(input, output, handle);
  input.write(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'}) + '\n');
  await entered.promise;
  output.destroy();
  try {await assert.rejects(work, /MCP output closed/);}
  finally {release.resolve({tools: []});}
});

test('broken output cancels health during bridge initialization', {timeout: 2000}, async () => {
  const entered = deferred(), release = deferred(), input = new PassThrough(), output = new PassThrough();
  const handle = handler(async (_method, params) => {
    assert.equal(params.name, 'health');
    entered.resolve();
    return release.promise;
  });
  let settled;
  const work = runStdio(input, output, handle).catch(error => {settled = error;});
  input.write(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize'}) + '\n');
  await entered.promise;
  output.destroy();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.match(settled?.message || '', /MCP output closed/);
  } finally {
    release.resolve(reply({protocol: 'vortex-agent/1'}));
    await work;
  }
});

test('a client cancellation notification does not cancel bridge initialization', {timeout: 2000}, async () => {
  const entered = deferred(), release = deferred();
  const handle = handler(async () => {entered.resolve(); return release.promise;});
  const pending = handle({jsonrpc:'2.0', id:'init', method:'initialize'});
  await entered.promise;
  await handle({jsonrpc:'2.0', method:'notifications/cancelled', params:{requestId:'init'}});
  release.resolve(reply({protocol:'vortex-agent/1'}));
  assert.equal((await pending)?.result?.protocolVersion, '2025-11-25');
});

test('settled inspections and HTTP reads release their timers even while the client stays open', async () => {
  const deadlines = new Set();
  const hooks = createHook({
    init(id, kind) {if (kind === 'Timeout') deadlines.add(id);},
    destroy(id) {deadlines.delete(id);},
  });
  const session = handler(async (_method, {name}) => reply(name === 'health' ? {protocol: 'vortex-agent/1', ...context} : []));
  await session({jsonrpc:'2.0', id:0, method:'initialize'});
  const parent = new AbortController();
  const result = () => Response.json({jsonrpc:'2.0', id:1, result:reply({protocol:'vortex-agent/1'})});
  result(); // Load the platform's fetch primitives before observing this workload.
  hooks.enable();
  try {
    for (let id=1; id<=8; id++) {
      const row = await session({jsonrpc:'2.0', id, method:'tools/call', params:{name:'inspect_session'}});
      assert.equal(row.result.structuredContent.status,'ok');
      await remote('tools/call', {name:'health'}, result, async () => 'fixture', parent.signal);
      await assert.rejects(remote('tools/list', {}, () => { throw Error('offline'); }, async () => 'fixture', parent.signal));
    }
    // Timer destruction is reported on the next turn. Do not depend on GC or heap size.
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(deadlines.size, 0);
  } finally {hooks.disable(); parent.abort();}
});

test('the HTTP deadline remains active through a stalled response body', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const reading = deferred();
  let active;
  const response = remote('tools/call', {name:'health'}, (_url, {signal}) => {
    active = signal;
    return new Response(new ReadableStream({
      pull(controller) {
        signal.addEventListener('abort', () => controller.error(signal.reason), {once:true});
        reading.resolve();
      },
    }));
  }, async () => 'fixture');
  await reading.promise;
  t.mock.timers.tick(299999);
  assert.equal(active.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(active.aborted, true);
  assert.equal(active.reason.name, 'TimeoutError');
  await assert.rejects(response);
});

test('a timed-out transport releases the parent listener before a slow fetch settles', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const parent = new AbortController(), entered = deferred(), late = deferred();
  const response = remote('tools/list', {}, (_url,{signal}) => {
    entered.resolve(signal);
    return late.promise;
  }, async () => 'fixture', parent.signal);
  const signal = await entered.promise;
  try {
    t.mock.timers.tick(300000);
    assert.equal(signal.reason.name, 'TimeoutError');
    assert.equal(parent.signal.aborted, false);
    assert.equal(getEventListeners(parent.signal,'abort').length, 0);
  } finally {
    late.resolve(new Response(null, {status:503}));
    await assert.rejects(response);
  }
});

for (const waitAt of ['credential','last health']) {
  test('CLI inspection deadline also stops an unresponsive ' + waitAt, async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const entered = deferred(), release = deferred(), requests = [], output = [];
    t.mock.method(credential, 'readToken', async () => {
      if (waitAt === 'credential') {entered.resolve(); await release.promise;}
      return 'fixture';
    });
    t.mock.method(globalThis, 'fetch', async (_url, {body}) => {
      const {params:{name}} = JSON.parse(body);
      requests.push(name);
      if (requests.length === 6 && name === 'health') {entered.resolve(); await release.promise;}
      return Response.json({jsonrpc:'2.0', id:1,
        result:reply(name === 'health' ? {protocol:'vortex-agent/1', ...context} : [])});
    });
    const running = sessionMain(['inspect'], {output: result => output.push(result)});
    await entered.promise;
    t.mock.timers.tick(300000);
    await new Promise(resolve => setImmediate(resolve));
    const atDeadline = output[0]?.status;
    release.resolve();
    const status = await running;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(atDeadline, 'partial');
    assert.equal(status, 1);
    assert.deepEqual(output.map(x=>x.status), ['partial']);
    assert.equal(requests.length, waitAt === 'credential' ? 0 : 6);
  });
}
