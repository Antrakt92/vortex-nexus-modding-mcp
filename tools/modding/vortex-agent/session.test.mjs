import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {clientRemote as rawClientRemote, handler as rawHandler, runStdio} from './bridge.mjs';
import { createToolCaller, inspectSession, inspectPlan, main as rawMain, runPlan as rawRunPlan, validatePlan } from './session.mjs';
import {createPlanJournal} from './plan-journal.mjs';
import lifecycle from './lifecycle-inspection.cjs';
import serialization from './serialization.cjs';
import receiptSchema from './receipts.cjs';

const privateRoots = [];
function privateJournal() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-session-test-')); privateRoots.push(root);
  return createPlanJournal({root: path.join(root, 'plans')});
}
test.afterEach(() => {for (const root of privateRoots.splice(0)) fs.rmSync(root, {recursive: true});});
const runPlan = (plan, options = {}) => rawRunPlan(plan, {...options, journal: privateJournal()});
const main = (argv, options = {}) => rawMain(argv, {...options, journal: privateJournal()});
const clientRemote = (method, params, transport, options = {}) => rawClientRemote(method, params, transport, {...options, journal: privateJournal()});
const handler = call => rawHandler(call, {journal: privateJournal()});

const context = () => ({gameId: 'cyberpunk2077', profileId: 'test-profile', gamePath: 'F:/Games/Cyberpunk',
  stagingPath: 'F:/VortexMods/cyberpunk2077', downloadPath: 'D:/Downloads/cyberpunk2077',
  filesystemIds: {gamePath: '1:2', stagingPath: '1:3', downloadPath: '2:4'}});
const plan = () => ({version: 1, context: context(), steps: [
  {operation: 'set_mods_enabled', requestId: 'session_enable_0001', modIds: ['mod-one'], enabled: true},
  {operation: 'set_mods_enabled', requestId: 'session_disable_0002', modIds: ['mod-two'], enabled: false},
], deploy: {requestId: 'session_deploy_0003'}});
const unused = () => ({protocol: 'vortex-agent/1', attempt: null, completion: null, failure: null, interlock: null,
  receiptIssues: [], incompleteCompletionObserved: false, adapterTerminalReceiptObserved: false, terminalOperationVerified: false});
const health = () => ({protocol: 'vortex-agent/1', ...context()});
const download = () => ({operation: 'download_nexus', requestId: 'session_download_0000', nexusModId: 42,
  nexusFileId: 43, size: 123, sha256: 'a'.repeat(64), reuseOnly: true});
const acquisitionPlan = () => {const p = plan(); p.steps.unshift(download()); return p;};
const reply = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});
function deferred() {let resolve; const promise = new Promise(r => {resolve = r;}); return {promise, resolve};}
function server({beforeCall = () => {}, downloadId = 'tracked-download'} = {}) {
  const calls = [], writes = [], receipts = new Map(); let activeWrites = 0, maxWrites = 0;
  async function call(name, args = {}) {
    calls.push({name, args: structuredClone(args)});
    const overridden = await beforeCall(name, args, {calls, writes, receipts});
    if (overridden !== undefined) return overridden;
    if (name === 'health') return health();
    if (name === 'reconcile_operation') return receipts.get(args.requestId) ?? unused();
    if (['list_mods', 'list_downloads', 'list_dialogs', 'list_external_changes'].includes(name)) return [];
    assert.ok(['set_mods_enabled', 'deploy_mods', 'download_nexus'].includes(name), 'No arbitrary operation allowed: ' + name);
    maxWrites = Math.max(maxWrites, ++activeWrites);
    await new Promise(resolve => setTimeout(resolve, 2));
    const result = {protocol: 'vortex-agent/1', requestId: args.requestId, operation: name,
      operationCompleted: true, diskDeploymentVerified: false,
      ...(name === 'deploy_mods' ? {deploymentPromiseResolved: true} : name === 'download_nexus'
        ? {downloadId, reused: true, archiveSha256Verified: true, archiveCRCVerified: false, autoInstall: false, size: args.size}
        : {modIds: args.modIds, enabled: args.enabled, enabledFlagsVerified: true})};
    writes.push({name, args: structuredClone(args)});
    // Actual Zod/serializer output need not preserve the caller's object key order.
    const reversed = Object.fromEntries(Object.entries(args).reverse());
    const identity = {protocol: result.protocol, receiptVersion: receiptSchema.VERSION, operation: name,
      requestId: args.requestId, gameId: args.gameId, profileId: args.profileId, at: new Date().toISOString()};
    receipts.set(args.requestId, {...unused(), adapterTerminalReceiptObserved: true, terminalOperationVerified: true,
      attempt: {...identity, parameters: reversed},
      ...(name === 'set_mods_enabled' ? {enabledFlags: args.modIds.map(modId => ({modId, installed: true,
        enabled: args.enabled, requested: args.enabled, requestedFlagObserved: true}))}
        : name === 'download_nexus' ? {download: [{id: downloadId, state: 'finished', terminalObserved: true}]}
          : {deployment: {needToDeploy: false, diskDeploymentVerified: false}}),
      completion: {...result, ...identity, verificationRequired: receiptSchema.VERIFICATION}});
    --activeWrites;
    return result;
  }
  return {call, calls, writes, receipts, get maxWrites() {return maxWrites;}};
}

test('offline validation is the default and makes zero transport calls', async () => {
  let calls = 0;
  const result = await runPlan(plan(), {call: async () => {++calls; throw Error('must not call');}});
  assert.equal(result.status, 'validated'); assert.equal(result.applied, false); assert.equal(calls, 0);
  assert.deepEqual(result.requestIds, ['session_enable_0001', 'session_disable_0002', 'session_deploy_0003']);
});

test('malformed plans, duplicate IDs and generic/install operations are refused offline', () => {
  for (const mutate of [p => {p.extra = true;}, p => {p.steps[0].operation = 'install_download';},
    p => {p.steps[0].operation = 'deploy_mods';}, p => {p.steps[0].modIds = [];},
    p => {p.steps[0].modIds = ['mod-one', 'mod-one'];}, p => {p.steps[0].enabled = 'true';},
    p => {p.deploy.requestId = p.steps[0].requestId;}, p => {p.steps[1].requestId = p.steps[0].requestId;},
    p => {p.steps[0].requestId = 'new';}, p => {p.context.gamePath = 'relative';},
    p => {p.context.filesystemIds.stagingPath = 'unknown';}, p => {p.context.filesystemIds.extra = '1:2';},
    p => {p.steps = []; p.deploy = null;}]) {
    const p = plan(); mutate(p); assert.throws(() => validatePlan(p));
  }
});

test('applied writes are serial, use stable IDs/full pins, and deploy once at the end', async () => {
  const s = server(); const result = await runPlan(plan(), {apply: true, call: s.call});
  assert.equal(result.status, 'completed'); assert.equal(result.diskDeploymentVerified, false);
  assert.deepEqual(s.writes.map(item => item.name), ['set_mods_enabled', 'set_mods_enabled', 'deploy_mods']);
  assert.equal(s.maxWrites, 1); assert.equal(s.calls.filter(item => item.name === 'health').length, 6);
  assert.deepEqual(s.calls.slice(-2).map(item => item.name), ['reconcile_operation', 'health']);
  assert.deepEqual(s.writes.map(item => item.args.requestId), ['session_enable_0001', 'session_disable_0002', 'session_deploy_0003']);
  for (const {args} of s.writes) for (const [key, value] of Object.entries(context())) assert.deepEqual(args[key], value);
  assert.ok(s.calls.slice(0, 3).every(item => item.name === 'reconcile_operation'));
});

test('the client distinguishes completed deploy receipts from active context at the end of a plan', async () => {
  const p = plan();
  const s = server({beforeCall(name, _args, {receipts}) {
    if (name === 'health' && receipts.has(p.deploy.requestId)) return {...health(), profileId: 'dev'};
  }});
  const journal = privateJournal();
  const result = await rawRunPlan(p, {apply: true, call: s.call, journal});
  assert.equal(result.status, 'stopped');
  assert.equal(result.code, 'PLAN_CONTEXT_DRIFT');
  assert.equal(result.completed.at(-1).operation, 'deploy_mods');
  assert.equal(result.completed.at(-1).adapterReceiptVerified, true);
  assert.equal(result.diskDeploymentVerified, false);
  assert.equal(s.writes.length, 3);
  assert.equal(s.calls.at(-1).name, 'health');
  const history = await inspectPlan(result.planId, {call: s.call, journal});
  assert.equal(history.journalState, 'stopped');
  assert.equal(history.retryAllowed, false);
  assert.equal(history.currentStateVerified, false);
});

test('deployment is optional and is not inferred from enabling a mod', async () => {
  const s = server(); const p = plan(); p.deploy = null;
  const result = await runPlan(p, {apply: true, call: s.call});
  assert.equal(result.status, 'completed'); assert.equal(s.writes.filter(item => item.name === 'deploy_mods').length, 0);
});

test('a shared deploy refuses an earlier owner that changed after both flag receipts', async () => {
  for (const change of [rows => {rows[0].enabled = false;}, rows => {rows[1].installed = false;}, rows => rows.shift()]) {
    const journal = privateJournal(), first = plan(), second = plan();
    first.steps.pop(); second.steps.shift();
    const s = server({beforeCall(name, args, {writes}) {
      if (name === 'health') return {...health(), inventoryPageVersion: 1, inventoryMaxPageSize: 2000};
      if (name === 'read_inventory_page') {
        assert.equal(writes.length, 2);
        assert.deepEqual(args, {kind: 'list_mods', gameId: context().gameId, offset: 0, pageSize: 2000});
        const rows = [{id: 'mod-one', installed: true, enabled: true}, {id: 'mod-two', installed: true, enabled: false}];
        change(rows);
        return {...args, generationSHA256: 'a'.repeat(64), total: rows.length, rows};
      }
    }});
    const transport = async (_method, params) => reply(await s.call(params.name, params.arguments));
    const apply = async () => (await rawClientRemote('tools/call', {name: 'run_mod_plan',
      arguments: {plan: first, additionalPlans: [second], apply: true}}, transport, {journal})).structuredContent;
    const result = await apply();
    assert.equal(result.status, 'stopped');
    assert.equal(result.code, 'PLAN_DEPLOY_OWNER_CHANGED');
    assert.equal(result.requestId, first.deploy.requestId);
    assert.equal(result.invocationAttempted, false);
    assert.deepEqual(result.members.map(row => row.status), ['stopped', 'stopped']);
    assert.deepEqual(result.members.map(row => row.completedRequestIds), [[first.steps[0].requestId], [second.steps[0].requestId]]);
    const history = await inspectPlan(result.planId, {journal, call: s.call});
    assert.deepEqual(history.steps.map(step => step.state), ['adapter_completed', 'adapter_completed', 'intent_not_recorded']);
    assert.equal(history.journalStopCode, result.code);
    assert.equal((await apply()).code, 'PLAN_JOURNAL_EXISTS_HOLD');
    assert.equal(s.writes.length, 2);
  }
});

test('a late group change stops the final owner check without losing or replaying confirmed effects', async () => {
  for (const [mode, code] of [['deploy', 'PLAN_FINAL_OWNER_CHANGED'], ['flags', 'PLAN_FINAL_OWNER_CHANGED'],
    ['profile', 'PLAN_CONTEXT_DRIFT'], ['cancel', 'PLAN_CANCELLED']]) {
    const journal = privateJournal(), first = plan(), second = plan(), controller = new AbortController();
    first.steps.pop(); second.steps.shift();
    if (mode === 'flags') first.deploy = second.deploy = null;
    const count = first.deploy ? 3 : 2;
    let checked = false;
    const s = server({beforeCall(name, args, {writes}) {
      if (name === 'health') return {...health(), inventoryPageVersion: 1,
        ...(checked && mode === 'profile' ? {profileId: 'other'} : {})};
      if (name !== 'read_inventory_page') return;
      const rows = [{id: 'mod-one', installed: true, enabled: true}, {id: 'mod-two', installed: true, enabled: false}];
      if (writes.length === count) {
        checked = true;
        if (mode === 'cancel') controller.abort();
        if (mode === 'deploy') rows[0].enabled = false;
        if (mode === 'flags') rows[0].installed = false;
      }
      return {...args, generationSHA256: 'c'.repeat(64), total: rows.length, rows};
    }});
    const transport = async (_method, params) => reply(await s.call(params.name, params.arguments));
    const apply = async signal => (await rawClientRemote('tools/call', {name: 'run_mod_plan',
      arguments: {plan: first, additionalPlans: [second], apply: true}}, transport, {journal, signal})).structuredContent;
    const result = await apply(controller.signal);
    assert.equal(result.status, 'stopped');
    assert.equal(result.code, code);
    assert.equal(checked, true);
    assert.equal(result.invocationAttempted, undefined);
    assert.equal(result.reconciliation, undefined);
    assert.deepEqual(result.completed.map(row => row.requestId), s.writes.map(row => row.args.requestId));
    assert.ok(result.members.every(row => row.status === 'stopped' && row.completedRequestIds.length === count - 1));
    const stored = journal.read(result.planId);
    assert.equal(stored.pending, null);
    assert.equal(stored.observed, count);
    const history = await inspectPlan(result.planId, {journal, call: s.call});
    assert.equal(history.journalState, 'stopped');
    assert.equal(history.journalStopCode, code);
    assert.ok(history.steps.every(row => row.state === 'adapter_completed'));
    assert.equal((await apply()).code, 'PLAN_JOURNAL_EXISTS_HOLD');
    assert.equal(s.writes.length, count);
  }
});

test('no separate owner read is needed when the final flag receipt covers the complete selection', async () => {
  for (const repeated of [false, true]) {
    const p = plan();
    p.deploy = null;
    p.steps[1].modIds.push('mod-one');
    if (!repeated) p.steps.shift();
    const s = server({beforeCall(name) {
      if (name === 'health') return {...health(), inventoryPageVersion: 1};
    }});
    assert.equal((await runPlan(p, {apply: true, call: s.call})).status, 'completed');
    assert.equal(s.calls.filter(row => row.name === 'read_inventory_page').length, 0);
    assert.equal(s.calls.filter(row => row.name === 'reconcile_operation').length, p.steps.length * 3);
  }
});

test('deploy checks only the last confirmed flag of each owner across partially overlapping batches', async () => {
  const p = plan();
  p.steps[0].modIds.push('mod-two');
  for (const stale of [false, true]) {
    const s = server({beforeCall(name, args) {
      if (name === 'health') return {...health(), inventoryPageVersion: 1};
      if (name === 'read_inventory_page') {
        const rows = [{id: 'mod-two', installed: true, enabled: stale}, {id: 'mod-one', installed: true, enabled: true}];
        return {...args, generationSHA256: 'b'.repeat(64), total: rows.length, rows};
      }
    }});
    const result = await runPlan(p, {apply: true, call: s.call});
    assert.equal(result.status, stale ? 'stopped' : 'completed');
    assert.equal(s.calls.filter(row => row.name === 'read_inventory_page').length, stale ? 1 : 2);
    assert.equal(s.writes.length, stale ? 2 : 3);
  }
});

test('legacy deploy rechecks each surviving request once per boundary and retains the latest flag', async () => {
  const p = plan();
  p.steps[0].modIds.push('mod-two');
  p.steps.unshift({...p.steps[0], requestId: 'earlier_batch', enabled: false});
  for (const drift of ['none', 'flags', 'receipt']) {
    const checked = [];
    let checking = false;
    const s = server({beforeCall(name, {requestId}, {receipts}) {
      if (name === 'health' && receipts.size === 3) checking = true;
      if (name !== 'reconcile_operation' || !checking || receipts.get(requestId)?.attempt.operation !== 'set_mods_enabled') return;
      checked.push(requestId);
      if (requestId !== p.steps[1].requestId) return;
      const current = structuredClone(receipts.get(requestId));
      Object.assign(current.enabledFlags[1], {enabled: false, requestedFlagObserved: false});
      if (drift === 'flags') current.enabledFlags[0].installed = false;
      if (drift === 'receipt') current.attempt.parameters.profileId = 'other';
      return current;
    }});
    const result = await runPlan(p, {apply: true, call: s.call});
    const expected = p.steps.slice(1).map(row => row.requestId);
    assert.deepEqual(checked, drift === 'none' ? [...expected, ...expected] : expected);
    assert.equal(result.status, drift === 'none' ? 'completed' : 'stopped');
    assert.equal(s.writes.length, drift === 'none' ? 4 : 3);
  }
});

test('before deploy a second inventory page must match the first and cancellation leaves no deploy intent', async () => {
  const rows = Array.from({length: 500}, (_, i) => ({id: 'extra-' + i, installed: true, enabled: false}));
  const generationSHA256 = '1'.repeat(64), p = plan();
  for (const [mode, code] of [['normal'], ['changed', 'INVENTORY_GENERATION_CHANGED'],
    ['cancel', 'PLAN_CANCELLED'], ['profile', 'PLAN_CONTEXT_DRIFT']]) {
    const journal = privateJournal(), controller = new AbortController();
    let complete = false;
    const s = server({beforeCall(name, args) {
      if (name === 'health') return {...health(), inventoryPageVersion: 1,
        ...(complete && mode === 'profile' ? {profileId: 'changed'} : {})};
      if (name !== 'read_inventory_page') return;
      if (!args.offset) return {...args, total: 502, rows, generationSHA256};
      assert.equal(args.offset, 500);
      assert.equal(args.generationSHA256, generationSHA256);
      complete = true;
      if (mode === 'cancel') controller.abort();
      return {...args, total: 502, generationSHA256: mode === 'changed' ? '2'.repeat(64) : generationSHA256,
        rows: [{id: 'mod-one', installed: true, enabled: true}, {id: 'mod-two', installed: true, enabled: false}]};
    }});
    const result = await rawRunPlan(p, {apply: true, journal, call: s.call, signal: controller.signal});
    assert.equal(complete, true);
    assert.equal(result.code, code);
    assert.equal(result.status, code ? 'stopped' : 'completed');
    assert.equal(s.writes.length, code ? 2 : 3);
    const record = journal.read(result.planId);
    assert.equal(record.observed, code ? 2 : 3);
    assert.equal(record.pending, null);
    if (code) assert.equal(result.invocationAttempted, false);
  }
});

test('ordinary v1 steps require the current flags, exact finished download and settled deployment', async () => {
  for (const [operation, code, changes] of [
    ['set_mods_enabled', 'PLAN_ENABLED_FLAGS_CHANGED', [
      r => {delete r.enabledFlags;}, r => {r.enabledFlags.pop();}, r => {r.enabledFlags[0].installed = false;},
      r => {r.enabledFlags[0].enabled = false;}, r => {r.enabledFlags[0].requested = false;},
      r => {r.enabledFlags[0].requestedFlagObserved = false;}, r => {r.enabledFlags[0].modId = 'different';},
    ]],
    ['download_nexus', 'PLAN_DOWNLOAD_CHANGED', [
      r => {delete r.download;}, r => {r.download = [];}, r => {r.download[0].id = 'different';},
      r => {r.download[0].state = 'failed';}, r => {r.download[0].terminalObserved = false;},
      r => {r.download.push({...r.download[0]});},
    ]],
    ['deploy_mods', 'PLAN_DEPLOYMENT_UNCERTAIN', [
      r => {delete r.deployment;}, r => {r.deployment.needToDeploy = true;},
      r => {r.deployment.needToDeploy = null;}, r => {r.deployment.diskDeploymentVerified = true;},
    ]],
  ]) for (const change of changes) {
    const p = acquisitionPlan(), journal = privateJournal();
    p.steps[1].modIds.push('mod-three');
    const s = server({beforeCall(name, {requestId}, {receipts}) {
      if (name !== 'reconcile_operation' || receipts.get(requestId)?.attempt.operation !== operation) return;
      const current = structuredClone(receipts.get(requestId));
      change(current);
      return current;
    }});
    const result = await rawRunPlan(p, {apply: true, call: s.call, journal});
    assert.equal(result.status, 'stopped', operation);
    assert.equal(result.code, code);
    assert.equal(result.reconciliation.terminalOperationVerified, true);
    assert.equal(s.writes.at(-1).name, operation);
    assert.equal(result.completed.length, s.writes.length - 1);
    const history = await inspectPlan(result.planId, {call: s.call, journal});
    assert.equal(history.journalStopCode, code);
    assert.equal(history.steps[s.writes.length - 1].state, 'adapter_completed');
    assert.equal(history.currentStateVerified, false);
    assert.equal(history.retryAllowed, false);
  }
});

test('two clients that finish read-only checks can reserve only one first intent', async () => {
  const p = plan(), s = server(), entered = deferred(), release = deferred(), journal = privateJournal();
  const id = (await rawRunPlan(p)).planId;
  const first = rawRunPlan(p, {apply: true, journal, call: async (name, args) => {
    if (name === 'health') {entered.resolve(); await release.promise;}
    return s.call(name, args);
  }});
  await entered.promise;
  const before = journal.read(id);
  let second;
  try {second = await rawRunPlan(p, {apply: true, journal, call: s.call});}
  finally {release.resolve();}
  const held = await first;
  assert.equal(before, null);
  assert.equal(second.status, 'completed');
  assert.equal(held.code, 'PLAN_JOURNAL_EXISTS_HOLD');
  assert.equal(held.invocationAttempted, false);
  assert.equal(s.writes.length, 3);
  assert.deepEqual(journal.read(id).events.map(event => event.kind),
    ['intent', 'observed', 'intent', 'observed', 'intent', 'observed', 'terminal']);
});

test('replay and a used later request ID stop before the first new write', async () => {
  const s = server(); assert.equal((await runPlan(plan(), {apply: true, call: s.call})).status, 'completed');
  const count = s.writes.length;
  assert.equal((await runPlan(plan(), {apply: true, call: s.call})).status, 'stopped'); assert.equal(s.writes.length, count);
  const other = server(); other.receipts.set(plan().deploy.requestId, {...unused(), attempt: {requestId: plan().deploy.requestId}});
  const result = await runPlan(plan(), {apply: true, call: other.call});
  assert.equal(result.status, 'stopped'); assert.equal(result.requestId, plan().deploy.requestId); assert.equal(other.writes.length, 0);
});

test('a known failed preflight stops dispatching new receipt reads while settling the bounded in-flight pool', async () => {
  const p = plan();
  p.steps = Array.from({length: 100}, (_, n) => ({operation: 'set_mods_enabled',
    requestId: 'early_preflight_' + n, modIds: ['own-' + n], enabled: false}));
  const started = [], release = deferred(); let settled = 0;
  const s = server({beforeCall: async (name, args) => {
    if (name !== 'reconcile_operation') return;
    started.push(args.requestId);
    if (args.requestId === p.steps[0].requestId) {
      await release.promise;
      return {...unused(), attempt: {requestId: args.requestId}};
    }
    await release.promise;
    settled++;
    return unused();
  }});
  const work = runPlan(p, {apply: true, call: s.call});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.length, 4, 'the initial pool remains bounded');
  release.resolve();
  const result = await work;
  assert.equal(result.status, 'stopped');
  assert.equal(result.code, 'REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN');
  assert.equal(result.requestId, p.steps[0].requestId);
  assert.equal(result.invocationAttempted, false);
  assert.equal(started.length, 4, 'no remaining receipt calls after a failure already guarantees no effects');
  assert.equal(settled, 3, 'all already dispatched reads finish before returning');
  assert.equal(s.writes.length, 0);
  assert.equal(s.calls.some(c => c.name === 'health'), false);
});

test('context and inode drift before every write stop remaining operations', async () => {
  for (const mutate of [h => {h.profileId = 'different';}, h => {h.gamePath = 'F:/Other';}, h => {h.filesystemIds.gamePath = '9:9';}]) {
    let checks = 0;
    const s = server({beforeCall: name => {if (name === 'health' && ++checks === 2) {const h = health(); mutate(h); return h;}}});
    const result = await runPlan(plan(), {apply: true, call: s.call});
    assert.equal(result.status, 'stopped'); assert.equal(result.code, 'PLAN_CONTEXT_DRIFT');
    assert.equal(result.completed.length, 1); assert.equal(s.writes.length, 1); assert.equal(result.invocationAttempted, false);
  }
});

test('uncertain write acknowledgement stops and reconciles the same ID without retrying', async () => {
  let attempted = 0;
  const s = server({beforeCall: name => {if (name === 'set_mods_enabled') {++attempted; throw Error('network response lost');}}});
  const result = await runPlan(plan(), {apply: true, call: s.call});
  assert.equal(result.status, 'stopped'); assert.equal(result.invocationAttempted, true); assert.equal(attempted, 1);
  assert.equal(result.requestId, plan().steps[0].requestId); assert.ok(result.reconciliation);
  assert.equal(s.calls.at(-1).name, 'reconcile_operation'); assert.equal(s.calls.at(-1).args.requestId, result.requestId);
  assert.equal(s.calls.filter(item => item.name === 'deploy_mods').length, 0);
});

test('missing or contradictory terminal receipts never become completed', async () => {
  for (const field of ['terminalOperationVerified', 'interlock', 'receiptIssues']) {
    const s = server({beforeCall: (name, args, {receipts}) => {
      if (name === 'reconcile_operation' && receipts.has(args.requestId)) {
        const value = structuredClone(receipts.get(args.requestId));
        value[field] = field === 'terminalOperationVerified' ? false : field === 'interlock' ? {} : ['UNVERIFIABLE']; return value;
      }
    }});
    const result = await runPlan(plan(), {apply: true, call: s.call});
    assert.equal(result.status, 'stopped'); assert.equal(result.code, 'TERMINAL_RECEIPT_UNCERTAIN'); assert.equal(s.writes.length, 1);
  }
});

test('ordinary plan operations require canonical terminal receipt metadata before advancing', async () => {
  const cases = [
    ['set_mods_enabled', value => { delete value.attempt.receiptVersion; }],
    ['download_nexus', value => { value.completion.at = '2026-02-31T12:00:00.000Z'; }],
    ['deploy_mods', value => { value.attempt.at = '2999-01-01T00:00:00.000Z'; }],
  ];
  for (const [operation, change] of cases) {
    const p = acquisitionPlan();
    const s = server({beforeCall: (name, args, {receipts}) => {
      if (name !== 'reconcile_operation' || receipts.get(args.requestId)?.attempt.operation !== operation) return;
      const received = structuredClone(receipts.get(args.requestId));
      change(received);
      return received;
    }});
    const result = await runPlan(p, {apply: true, call: s.call});
    assert.equal(result.status, 'stopped', operation);
    assert.equal(result.code, 'TERMINAL_RECEIPT_UNCERTAIN');
    assert.equal(result.reconciliation.terminalOperationVerified, false);
    assert.equal(s.writes.at(-1).name, operation);
  }
});

test('failure reconciliation only verifies a terminal receipt for the exact attempted step', async () => {
  const s = server({beforeCall: (name, args, {receipts}) => {
    if (name !== 'reconcile_operation' || !receipts.has(args.requestId)) return;
    const receipt = structuredClone(receipts.get(args.requestId));
    receipt.attempt.parameters.stagingPath = 'F:/Different staging';
    return receipt;
  }});
  const result = await runPlan(plan(), {apply: true, call: s.call});
  assert.equal(result.status, 'stopped');
  assert.equal(result.code, 'TERMINAL_RECEIPT_UNCERTAIN');
  assert.equal(result.reconciliation.completionObserved, true);
  assert.equal(result.reconciliation.terminalOperationVerified, false);
  assert.deepEqual(result.reconciliation.receiptIssues, ['TERMINAL_RECEIPT_UNCERTAIN']);
  assert.deepEqual(s.writes.map(write => write.args.requestId), [plan().steps[0].requestId]);
});

test('a pre-existing unknown receipt or global interlock prevents every write', async () => {
  for (const change of [value => {value.receiptIssues = ['INCOMPLETE_COMPLETION_COMMIT'];},
    value => {value.interlock = {requestId: 'another_request'};}, value => {delete value.attempt;},
    value => {value.incompleteCompletionObserved = true;}]) {
    const s = server({beforeCall: name => {if (name === 'reconcile_operation') {const value = unused(); change(value); return value;}}});
    const result = await runPlan(plan(), {apply: true, call: s.call});
    assert.equal(result.status, 'stopped'); assert.equal(s.writes.length, 0);
    assert.equal(result.code, 'REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN');
  }
});

test('curated inspect reads overlap with a maximum of four and do not write', async () => {
  let active = 0, max = 0;
  const names = [];
  const result = await inspectSession({call: async name => {
    names.push(name); max = Math.max(max, ++active);
    await new Promise(resolve => setTimeout(resolve, 3)); --active;
    assert.ok(['health', 'list_mods', 'list_downloads', 'list_dialogs', 'list_external_changes'].includes(name));
    return name === 'health' ? health() : [];
  }});
  assert.equal(result.status, 'ok'); assert.equal(result.snapshotAtomic, false); assert.equal(max, 4);
  assert.equal(names.length, 6);
});

test('session help is offline and documents every command without accepting extra arguments', async () => {
  const output = [], calls = [];
  const unexpected = () => { calls.push('unexpected'); throw Error('UNEXPECTED'); };
  const options = {call: unexpected, read: unexpected, transport: unexpected, output: value => output.push(value)};
  assert.equal(await rawMain(['--help'], options), 0);
  for (const syntax of ['inspect [--diagnostics]', 'plan FILE [--apply]', 'plan-status FULL_PLAN_ID', 'plan-remaining FULL_PLAN_ID'])
    assert.ok(output[0].usage.some(line => line.includes(syntax)));
  assert.equal(await rawMain(['--help', '--apply'], options), 1);
  assert.deepEqual(calls, []);
});

test('inspection isolates malformed diagnostic rows and accepts older projections', async () => {
  const rows = {
    list_dialogs: [{id: 'dialog', actions: ['Wait', {label: 'Cancel'}], input: []}, {title: 'Question'}],
    list_external_changes: [{filePath: 'C:/Game/example', source: 'm', sourceModified: 1}],
    list_unsolved_conflicts: [{modId: 'm', otherModId: 'n', files: ['example'], suggestion: null}],
    read_collection_health: {
      nativeConflicts: {available: true, consistent: true, count: 1, hasUnsolvedConflicts: true, conflictsCalculated: true},
      collectionSession: {available: true, present: false, stalled: null, counters: {
        totalRequired: null, totalOptional: null, downloadedCount: null, installedCount: null, failedCount: null, ignoredCount: null}},
      recalculationVerified: false, diskDeploymentVerified: false,
    },
  };
  const inspect = (tool, value) => inspectSession({diagnostics: true, call: async name =>
    name === 'health' ? health() : name === tool ? value : rows[name] ?? []});
  assert.equal((await inspect()).status, 'ok');
  for (const [tool, bad, code] of [
    ['list_dialogs', [42], 'INVALID_DIALOGS_RESPONSE'],
    ['list_dialogs', [{id: 'dialog', actions: {}}], 'INVALID_DIALOGS_RESPONSE'],
    ['list_external_changes', [false], 'INVALID_EXTERNAL_CHANGES_RESPONSE'],
    ['list_external_changes', [{filePath: []}], 'INVALID_EXTERNAL_CHANGES_RESPONSE'],
    ['list_unsolved_conflicts', [null], 'INVALID_UNSOLVED_CONFLICTS_RESPONSE'],
    ['list_unsolved_conflicts', [{modId: 'a', otherModId: 'b', files: [42]}], 'INVALID_UNSOLVED_CONFLICTS_RESPONSE'],
  ]) {
    const snapshot = await inspect(tool, [...rows[tool], ...bad]);
    assert.equal(snapshot.status, 'partial');
    assert.deepEqual(snapshot.errors, [{tool, code}]);
    assert.equal(snapshot.results[tool], undefined);
    assert.deepEqual(snapshot.results.read_collection_health, rows.read_collection_health);
  }
});

test('inspection refuses missing or malformed initial context before reading inventory', async () => {
  for (const mutate of [value => {delete value.gameId;}, value => {delete value.profileId;},
    value => {value.gamePath = 'relative';}, value => {value.filesystemIds = {};},
    value => {value.filesystemIds.stagingPath = 'unknown';}]) {
    const initial = health(); mutate(initial);
    const calls = [];
    const result = await inspectSession({call: async name => {
      calls.push(name); return name === 'health' ? initial : [];
    }});
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.errors, [{tool: 'health', code: 'INVALID_PLAN_CONTEXT'}]);
    assert.deepEqual(result.results, {});
    assert.deepEqual(calls, ['health']);
  }
});

test('partial, capped and context-drift inspections never report all healthy', async () => {
  const failed = await inspectSession({call: async name => {if (name === 'list_downloads') throw Error('not available'); return name === 'health' ? health() : [];}});
  assert.equal(failed.status, 'partial'); assert.equal(failed.errors[0].tool, 'list_downloads'); assert.ok(failed.results.list_mods);
  const capped = await inspectSession({call: async name => name === 'health' ? health() : name === 'list_mods' ? new Array(500).fill({}) : []});
  assert.equal(capped.status, 'partial'); assert.equal(capped.errors[0].code, 'INVENTORY_LIMIT_REACHED');
  let checks = 0;
  const drift = await inspectSession({call: async name => name === 'health' ? {...health(), profileId: ++checks === 1 ? 'a' : 'b'} : []});
  assert.equal(drift.status, 'partial'); assert.equal(drift.errors[0].code, 'INSPECTION_CONTEXT_DRIFT');
  await assert.rejects(inspectSession({concurrency: 5, call: async () => health()}), /INVALID_READ_CONCURRENCY/);
});

test('one caller reuses the same transport and rejects MCP errors/malformed responses', async () => {
  const requests = [];
  const call = createToolCaller(async (method, value) => {requests.push({method, value}); return {content: [{type: 'text', text: '[]'}]};});
  await call('list_mods'); await call('list_downloads'); assert.equal(requests.length, 2);
  for (const response of [{isError: true, content: [{type: 'text', text: '{"error":"secret detail"}'}]}, {}, {content: [{type: 'text', text: 'bad'}]}])
    await assert.rejects(createToolCaller(async () => response)('health'), /REMOTE_TOOL_FAILED|INVALID_TOOL_RESPONSE/);
  await assert.rejects(createToolCaller(async () => ({isError: true, content: [{type: 'text', text: '{"error":"GAME_RUNNING"}'}]}))('set_mods_enabled'), /GAME_RUNNING/);
});

test('malformed MCP result metadata fails with a stable diagnostic', async () => {
  for (const response of [
    {isError: 'false', content: [{type: 'text', text: '{}'}]},
    {content: {}, structuredContent: {}},
    {content: null, structuredContent: {}},
  ]) {
    await assert.rejects(createToolCaller(async () => response)('health'), /^Error: INVALID_TOOL_RESPONSE$/);
  }
});

test('text fallback refuses a JSON number outside the finite range', async () => {
  const call = createToolCaller(async () => ({content: [{type: 'text', text: '{"count":1e400}'}]}));
  await assert.rejects(call('read_collection_health'), /^Error: INVALID_TOOL_RESPONSE$/);
});

test('text fallback accepts a large supported lifecycle projection', async () => {
  const gameId = 'cyberpunk2077';
  const ids = Array.from({length: 1000}, (_, i) => 'mod-' + i);
  const selected = ids.slice(0, 5);
  const mods = Object.fromEntries(ids.map(id => [id, {state: 'installed', type: '', archiveId: 'shared-archive',
    rules: [{type: 'requires', reference: {id: 'test-reference'}}]}]));
  const modState = Object.fromEntries(selected.map(id => [id, {enabled: true}]));
  const profiles = Object.fromEntries(ids.map((_, i) => ['profile-' + i, {gameId, modState}]));
  const api = {getState: () => ({persistent: {mods: {[gameId]: mods}, profiles}})};
  const selectors = {activeGameId: () => gameId, activeProfileId: () => 'profile-0'};
  const payload = lifecycle.readModLifecycle(api, selectors, {testModReference: () => true}, {modIds: selected});
  const expected = serialization.safe(payload, api, 'read_mod_lifecycle');
  assert.equal(expected.mods.reduce((n, mod) => n + mod.incomingRequires.length, 0), 5000);
  const call = createToolCaller(async () => ({content: [{type: 'text', text: JSON.stringify(expected)}]}));
  assert.deepEqual(await call('read_mod_lifecycle'), expected);
});

test('only release catalogs can use the larger JSON token budget, with the same byte limit', async () => {
  const release = 'read_collection_release_state';
  const response = {content:[{type:'text', text:''}]};
  const call = createToolCaller(async () => response);
  const text = response.content[0];
  // An array of n numbers has exactly 2n+1 tokens including commas and brackets.
  text.text = '[' + '0,'.repeat(499998) + '0]';
  assert.equal((await call('read_mod_lifecycle')).length, 499999);
  text.text = '[' + '0,'.repeat(499999) + '0]';
  await assert.rejects(call('read_mod_lifecycle'), /INVALID_TOOL_RESPONSE/);
  assert.equal((await call(release)).length, 500000);
  text.text = '[' + '0,'.repeat(999999) + '0]';
  await assert.rejects(call(release), /INVALID_TOOL_RESPONSE/);
  text.text = '{}'.padEnd(8 * 1024 ** 2);
  assert.deepEqual(await call(release), {});
  text.text += ' ';
  await assert.rejects(call(release), /INVALID_TOOL_RESPONSE/);
});

test('contradictory structured and text tool results are refused before being trusted', async () => {
  const response = {structuredContent: {operationCompleted: true}, content: [{type: 'text', text: '{"operationCompleted":false}'}]};
  await assert.rejects(createToolCaller(async () => response)('set_mods_enabled'), /CONTRADICTORY_TOOL_RESPONSE/);
  for (const structuredContent of [null, [], 'invalid']) {
    await assert.rejects(createToolCaller(async () => ({structuredContent, content: [{type: 'text', text: '{}'}]}))('health'), /INVALID_TOOL_RESPONSE/);
  }
  const structuredContent = {a: 1, b: 2};
  assert.deepEqual(await createToolCaller(async () => ({structuredContent, content: [{type: 'text', text: '{"b":2,"a":1}'}]}))('health'), structuredContent);
  assert.deepEqual(await createToolCaller(async () => ({structuredContent, content: []}))('health'), structuredContent);
});

test('CLI never applies without explicit --apply, has no restart/install/dispatch command', async () => {
  const s = server(); const outputs = [];
  const code = await main(['plan', 'reviewed.json'], {read: async () => plan(), call: s.call, output: value => outputs.push(value)});
  assert.equal(code, 0); assert.equal(s.calls.length, 0); assert.equal(outputs[0].status, 'validated');
  for (const argv of [[], ['restart'], ['install_download'], ['dispatch', 'anything'], ['plan', 'p', '--apply', '--apply']]) {
    assert.equal(await main(argv, {call: s.call, output: () => {}}), 1);
  }
  assert.equal(s.calls.length, 0);
  assert.equal(await main(['plan', 'p', '--apply'], {read: async () => plan(), call: s.call, output: () => {}}), 0);
  assert.equal(s.writes.length, 3);
});

test('CLI validates an ordinary plan and stops if an editor replaces it during the read', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-plan-file-test-'));
  privateRoots.push(root);
  const filename = path.join(root, 'reviewed.json'), updated = path.join(root, 'reviewed.new');
  const original = plan(), edited = plan();
  edited.steps[0].modIds = ['newly-edited-mod'];
  fs.writeFileSync(filename, JSON.stringify(original));
  fs.writeFileSync(updated, JSON.stringify(edited));
  const outputs = [];
  const options = {call: async () => assert.fail('unexpected Vortex call'), output: value => outputs.push(value)};
  assert.equal(await main(['plan', filename], options), 0);
  assert.equal(outputs.pop().status, 'validated');
  const open = fs.promises.open;
  const mocked = t.mock.method(fs.promises, 'open', async (name, ...args) => {
    const handle = await open(name, ...args);
    if (name === filename) {
      const read = handle.read.bind(handle);
      handle.read = async (...params) => {
        const result = await read(...params);
        if (fs.existsSync(updated)) {
          fs.renameSync(filename, path.join(root, 'reviewed.previous'));
          fs.renameSync(updated, filename);
        }
        return result;
      };
    }
    return handle;
  });
  assert.equal(await main(['plan', filename], options), 1);
  assert.equal(mocked.mock.callCount(), 1);
  assert.equal(outputs.pop().code, 'INVALID_PLAN_FILE');
  assert.deepEqual(JSON.parse(fs.readFileSync(filename)), edited);
  const oversized = path.join(root, 'large.json');
  fs.writeFileSync(oversized, Buffer.alloc(1024 * 1024 + 1));
  assert.equal(await main(['plan', oversized], options), 1);
  assert.equal(outputs.pop().code, 'PLAN_FILE_TOO_LARGE');
});

test('pinned download steps validate offline and execute serially before enable/deploy with exact receipts', async () => {
  const offline = await runPlan(acquisitionPlan(), {call: async () => assert.fail('offline transport')});
  assert.equal(offline.operationCount, 4);
  for (const mutate of [d => {d.size = 0;}, d => {d.sha256 = 'bad';}, d => {d.nexusFileId = '43';},
    d => {delete d.reuseOnly;}, d => {d.install = true;}, d => {d.nexusModId = Number.MAX_SAFE_INTEGER + 1;}]) {
    const p = acquisitionPlan(); mutate(p.steps[0]); assert.throws(() => validatePlan(p), /INVALID_PLAN_STEP/);
  }
  const s = server(); const result = await runPlan(acquisitionPlan(), {apply: true, call: s.call});
  assert.equal(result.status, 'completed'); assert.equal(s.maxWrites, 1);
  assert.deepEqual(s.writes.map(w => w.name), ['download_nexus', 'set_mods_enabled', 'set_mods_enabled', 'deploy_mods']);
  assert.equal(result.completed[0].downloadId, 'tracked-download');
  assert.equal(result.completed[0].archiveCRCVerified, false);
  assert.deepEqual(s.writes[0].args, {...context(), ...Object.fromEntries(Object.entries(download()).filter(([k]) => k !== 'operation'))});
});

test('download IDs use the same bounds in the resident receipt and plan acknowledgement', async () => {
  const downloadId = 'd'.repeat(512), s = server({downloadId});
  const result = await runPlan(acquisitionPlan(), {apply: true, call: s.call});
  assert.equal(result.status, 'completed');
  assert.equal(result.completed[0].downloadId, downloadId);
  const {attempt, completion} = s.receipts.get(download().requestId);
  assert.equal(receiptSchema.validCompletion(completion, attempt), true);
  for (const invalid of [downloadId + 'd', 'bad\x7f', '']) {
    assert.equal(receiptSchema.validCompletion({...completion, downloadId: invalid}, attempt), false);
    const bad = server({downloadId: invalid});
    const stopped = await runPlan(acquisitionPlan(), {apply: true, call: bad.call});
    assert.equal(stopped.code, 'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
    assert.equal(bad.writes.length, 1);
  }
});

test('initial receipt reads overlap at most four; all finish before the first write', async () => {
  let active = 0, maximum = 0;
  const s = server({beforeCall: async (name, args, {receipts, writes}) => {
    if (name === 'reconcile_operation' && !receipts.has(args.requestId) && writes.length === 0) {
      maximum = Math.max(maximum, ++active); await new Promise(r => setTimeout(r, 3)); --active;
    }
    if (name === 'set_mods_enabled') assert.equal(active, 0);
  }});
  const p = plan(); p.steps = Array.from({length: 8}, (_, i) => ({...p.steps[0], requestId: 'batch_request_' + i}));
  assert.equal((await runPlan(p, {apply: true, call: s.call})).status, 'completed');
  assert.equal(maximum, 4); assert.equal(s.maxWrites, 1);
  assert.deepEqual(s.calls.slice(0, 9).map(c => [c.name, c.args.requestId]),
    [...p.steps, p.deploy].map(step => ['reconcile_operation', step.requestId]));
});

test('inspection keeps collecting later read results after a failed read even with one worker', async () => {
  const calls = [];
  const result = await inspectSession({concurrency: 1, call: async name => {
    calls.push(name);
    if (name === 'health') return health();
    if (name === 'list_mods') throw Error('UNAVAILABLE');
    return [];
  }});
  assert.equal(result.status, 'partial');
  assert.deepEqual(calls, ['health', 'list_mods', 'list_downloads', 'list_dialogs', 'list_external_changes', 'health']);
  assert.deepEqual(result.results.list_external_changes, []);
});

test('unsafe download acknowledgements and acknowledgement/receipt ID disagreement stop later changes', async () => {
  for (const change of [v => {v.autoInstall = true;}, v => {v.archiveSha256Verified = false;},
    v => {v.archiveCRCVerified = true;}, v => {v.size++;}, v => {v.reused = false;}, v => {v.downloadId = 'different';}]) {
    const s = server();
    const result = await runPlan(acquisitionPlan(), {apply: true, call: async (name, args) => {
      const value = await s.call(name, args); if (name === 'download_nexus') change(value); return value;
    }});
    assert.equal(result.status, 'stopped'); assert.equal(s.writes.length, 1);
    assert.ok(['WRITE_ACKNOWLEDGEMENT_UNCERTAIN', 'ACK_RECEIPT_MISMATCH'].includes(result.code));
    assert.equal(result.requestId, download().requestId);
  }
});

test('cancellation before dispatch prevents every effect; cancellation during a write still verifies that receipt', async () => {
  const prior = new AbortController(); prior.abort(); const noCalls = server();
  const stopped = await runPlan(plan(), {apply: true, call: noCalls.call, signal: prior.signal});
  assert.equal(stopped.code, 'PLAN_CANCELLED'); assert.equal(noCalls.calls.length, 0);
  const controller = new AbortController(), s = server();
  const result = await runPlan(acquisitionPlan(), {apply: true, signal: controller.signal, call: async (name, args) => {
    const value = await s.call(name, args); if (name === 'download_nexus') controller.abort('private cancellation detail'); return value;
  }});
  assert.equal(result.status, 'stopped'); assert.equal(result.code, 'PLAN_CANCELLED');
  assert.equal(s.writes.length, 1); assert.equal(result.completed.length, 1);
  assert.equal(result.completed[0].adapterReceiptVerified, true);
  assert.equal(s.calls.at(-1).name, 'reconcile_operation');
  assert.ok(!JSON.stringify(result).includes('private cancellation detail'));
  const duringRead = new AbortController(), r = server({beforeCall: name => {if (name === 'health') duringRead.abort();}});
  assert.equal((await runPlan(plan(), {apply: true, signal: duringRead.signal, call: r.call})).code, 'PLAN_CANCELLED');
  assert.equal(r.writes.length, 0);
});

test('published plan schema describes drive paths, own ZIPs and deploy-only plans', async () => {
  const inventory = await clientRemote('tools/list', {}, async () => ({tools: []}));
  const definition = inventory.tools.find(tool => tool.name === 'run_mod_plan');
  const schema = definition.inputSchema.properties.plan;
  const fields = schema.properties.context.properties;
  for (const key of ['gamePath', 'stagingPath', 'downloadPath']) {
    assert.equal(typeof fields[key].pattern, 'string');
    const pattern = new RegExp(fields[key].pattern);
    for (const value of ['F:/Games/Cyberpunk', 'D:\\Mod Staging']) assert(pattern.test(value));
    for (const value of ['relative/mod', 'D:drive-relative', 'D:/line\n']) assert(!pattern.test(value));
  }
  const archive = schema.properties.steps.items.oneOf.find(it => it.properties.operation.const === 'install_local_archive');
  assert.equal(typeof archive.properties.archivePath.pattern, 'string');
  const zip = new RegExp(archive.properties.archivePath.pattern);
  for (const value of ['F:/Work/Fixture.zip', 'D:\\Mod Staging\\Fixture.zip']) assert(zip.test(value));
  for (const value of ['Fixture.zip', 'D:/Fixture.ZIP', 'D:/Fixture.tar', 'D:/Fixture.zip\r']) assert(!zip.test(value));
  assert.deepEqual(schema.anyOf.map(it => it.properties), [{steps: {minItems: 1}}, {deploy: {type: 'object'}}]);

  const deployOnly = {version: 1, context: context(), steps: [], deploy: {requestId: 'deploy-only-test'}};
  assert.deepEqual(validatePlan(deployOnly), deployOnly);
  assert.throws(() => validatePlan({...deployOnly, deploy: null}), /EMPTY_PLAN/);
});

test('MCP preflight checks live conditions without opening a journal or dispatching a write', async () => {
  const name = 'preflight_mod_plan', proposed = acquisitionPlan();
  const inventory = await clientRemote('tools/list', {}, async () => ({tools: []}));
  const definition = inventory.tools.find(tool => tool.name === name);
  assert.equal(definition.annotations.readOnlyHint, true);
  assert.deepEqual(definition.inputSchema.properties.plan,
    inventory.tools.find(tool => tool.name === 'run_mod_plan').inputSchema.properties.plan);

  const s = server(), journalReads = [];
  let existing = false;
  const journal = {read(id) {journalReads.push(id); return existing ? {} : null;}};
  const check = (args, transport = async (_method, params) => reply(await s.call(params.name, params.arguments))) =>
    rawClientRemote('tools/call', {name, arguments: args}, transport, {journal});
  const ready = (await check({plan: proposed})).structuredContent;
  assert.equal(ready.status, 'ready');
  assert.equal(ready.nativeEffects, false);
  assert.equal(ready.snapshotAtomic, false);
  assert.equal(ready.planId, (await runPlan(proposed)).planId);
  assert.deepEqual(journalReads, [ready.planId, ready.planId]);
  assert.deepEqual(s.calls.map(({name}) => name),
    ['health', ...Array(4).fill('reconcile_operation'), 'health']);

  s.receipts.set(proposed.deploy.requestId, {...unused(), interlock: {}});
  const blocked = (await check({plan: proposed})).structuredContent;
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.code, 'REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN');
  assert.equal(blocked.requestId, proposed.deploy.requestId);
  assert.equal(blocked.operation, 'deploy_mods');
  assert.deepEqual(s.writes, []);

  existing = true;
  const replay = (await check({plan: proposed}, () => assert.fail('journal hold must short circuit'))).structuredContent;
  assert.equal(replay.code, 'PLAN_JOURNAL_EXISTS_HOLD');
  assert.equal((await check({plan: proposed, apply: true}, () => assert.fail('invalid call'))).isError, true);
});

test('MCP preflight checks local install admission and rejects drift during reads', async () => {
  const proposed = plan();
  proposed.steps.unshift({operation: 'install_local_archive', requestId: 'preflight_local_install',
    archivePath: 'F:/Work/Fixture.zip', size: 123, sha256: 'a'.repeat(64)});
  let readings = 0, drift = false, admitted = false;
  const s = server({beforeCall(name) {
    if (name === 'health' && ++readings === 2 && drift) {
      return {...health(), filesystemIds: {...context().filesystemIds, gamePath: '1:8'}};
    }
    if (name === 'read_local_install_readiness') return {hostVersion: '2.11.0', localArchiveInstallSupported: admitted,
      sourceAdmissionVerified: true, reviewedDynamicExtensions: 0, nativeEffects: false};
  }});
  const check = async () => (await clientRemote('tools/call', {name: 'preflight_mod_plan', arguments: {plan: proposed}},
    async (_method, params) => reply(await s.call(params.name, params.arguments)))).structuredContent;
  assert.equal((await check()).code, 'LOCAL_INSTALL_READINESS_UNCERTAIN');
  admitted = true;
  const ready = await check();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.localInstallChecked, true);
  readings = 0;
  drift = true;
  assert.equal((await check()).code, 'PLAN_CONTEXT_DRIFT');
  assert.deepEqual(s.writes, []);
});

test('MCP plan validation is offline by default, and malformed/failed plans return tool errors', async () => {
  const inventory = await clientRemote('tools/list', {}, async () => ({tools: []}));
  const definition = inventory.tools.find(tool => tool.name === 'run_mod_plan');
  assert.equal(definition.annotations.readOnlyHint, false); assert.equal(definition.annotations.idempotentHint, false);
  assert.equal(definition.inputSchema.properties.apply.default, false);
  const result = await clientRemote('tools/call', {name: 'run_mod_plan', arguments: {plan: acquisitionPlan()}}, async () => assert.fail('offline call'));
  assert.equal(result.structuredContent.status, 'validated'); assert.equal(result.isError, undefined);
  for (const args of [undefined, null, {}, {plan: plan(), apply: 'true'}, {plan: plan(), dispatch: true},
    {plan: {...plan(), steps: [{operation: 'install_download'}]}}]) {
    const invalid = await clientRemote('tools/call', {name: 'run_mod_plan', arguments: args}, async () => assert.fail('invalid call'));
    assert.equal(invalid.isError, true);
  }
  const s = server();
  const applied = await clientRemote('tools/call', {name: 'run_mod_plan', arguments: {plan: acquisitionPlan(), apply: true}},
    async (_method, params) => reply(await s.call(params.name, params.arguments)));
  assert.equal(applied.structuredContent.status, 'completed'); assert.equal(s.writes.length, 4);
  const replay = await clientRemote('tools/call', {name: 'run_mod_plan', arguments: {plan: acquisitionPlan(), apply: true}},
    async (_method, params) => reply(await s.call(params.name, params.arguments)));
  assert.equal(replay.isError, true); assert.equal(s.writes.length, 4);
});

test('batching ten disables and ten enables preserves requested IDs while reducing native mutations from 21 to three', async () => {
  const disables = Array.from({length: 10}, (_, i) => 'old-' + i), enables = Array.from({length: 10}, (_, i) => 'new-' + i);
  const individual = plan(); individual.steps = [...disables.map((modId, i) => ({operation: 'set_mods_enabled', modIds: [modId], enabled: false, requestId: 'disable_request_' + i})),
    ...enables.map((modId, i) => ({operation: 'set_mods_enabled', modIds: [modId], enabled: true, requestId: 'enable_request_' + i}))];
  const grouped = plan(); grouped.steps = [{...grouped.steps[1], modIds: disables}, {...grouped.steps[0], modIds: enables}];
  const beforeCall = (name, args) => {
    if (name === 'health') return {...health(), inventoryPageVersion: 1};
    if (name === 'read_inventory_page') return {...args, total: 20, generationSHA256: 'c'.repeat(64),
      rows: [...disables, ...enables].map(id => ({id, installed: true, enabled: enables.includes(id)}))};
  };
  const a = server({beforeCall}), b = server({beforeCall});
  assert.equal((await runPlan(individual, {apply: true, call: a.call})).status, 'completed');
  assert.equal((await runPlan(grouped, {apply: true, call: b.call})).status, 'completed');
  assert.equal(a.writes.length, 21); assert.equal(b.writes.length, 3);
  assert.deepEqual(b.writes[0].args.modIds, disables); assert.deepEqual(b.writes[1].args.modIds, enables);
  // Both plans read one page and recheck context at each boundary, regardless of batch count.
  assert.equal(a.calls.length, 110); assert.equal(b.calls.length, 20);
  for (const client of [a, b]) assert.equal(client.calls.filter(row => row.name === 'read_inventory_page').length, 2);
  assert.equal(a.calls.at(-1).name, 'health'); assert.equal(b.calls.at(-1).name, 'health');
});

test('lost download acknowledgement is reconciled once and never followed by enable or deploy', async () => {
  const s = server();
  const result = await runPlan(acquisitionPlan(), {apply: true, call: async (name, args) => {
    const value = await s.call(name, args); if (name === 'download_nexus') throw Error('private lost response detail'); return value;
  }});
  assert.equal(result.status, 'stopped'); assert.equal(result.requestId, download().requestId);
  assert.equal(result.reconciliation.terminalOperationVerified, true); assert.equal(s.writes.length, 1);
  assert.equal(result.completed.length, 0); assert.ok(!JSON.stringify(result).includes('private lost response detail'));
});

test('CLI Ctrl+C drains the original write and suppresses all later plan effects', async () => {
  const entered = deferred(), release = deferred(), p = acquisitionPlan();
  const interrupts = new EventEmitter(), journal = privateJournal(), outputs = [];
  const s = server({beforeCall: async name => {if (name === 'download_nexus') {entered.resolve(); await release.promise;}}});
  const execution = rawMain(['plan', 'reviewed.json', '--apply'], {call: s.call, journal, interrupts,
    read: async () => p, output: value => outputs.push(value)});
  await entered.promise;
  const handled = [interrupts.emit('SIGINT'), interrupts.emit('SIGINT')];
  const earlyOutput = outputs.length;
  release.resolve();
  assert.equal(await execution, 1);
  assert.deepEqual(handled, [true, true]);
  assert.equal(earlyOutput, 0);
  assert.equal(interrupts.listenerCount('SIGINT'), 0);
  const [result] = outputs;
  assert.equal(result.code, 'PLAN_CANCELLED');
  assert.deepEqual(s.writes.map(write => write.name), ['download_nexus']);
  assert.deepEqual(result.completed.map(step => step.requestId), [download().requestId]);
  assert.equal(result.completed[0].adapterReceiptVerified, true);
  assert.deepEqual(journal.read(result.planId).events.map(event => event.kind), ['intent','observed','terminal']);
});

test('CLI Ctrl+C aborts the preflight transport while leaving mutation transport untouched', async () => {
  const entered = deferred(), release = deferred(), interrupts = new EventEmitter();
  let selectedTransport, transportAborted = false;
  const outputs = [];
  const execution = main(['plan', 'reviewed.json', '--apply'], {interrupts, read: async () => plan(),
    call: async () => {
      selectedTransport = 'mutation';
      entered.resolve();
      return release.promise;
    },
    makeRead: signal => async () => {
      selectedTransport = 'preflight';
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {transportAborted = true; reject(signal.reason);}, {once: true});
        entered.resolve();
      });
    },
    output: value => outputs.push(value)});
  await entered.promise;
  interrupts.emit('SIGINT');
  release.resolve(unused());
  assert.equal(await execution, 1);
  assert.equal(selectedTransport, 'preflight');
  assert.equal(transportAborted, true);
  assert.equal(outputs[0].code, 'PLAN_CANCELLED');
  assert.equal(interrupts.listenerCount('SIGINT'), 0);
});

test('an unrelated cancellation cannot stop another request', async () => {
  const entered = deferred(), release = deferred();
  const s = server({beforeCall: async name => {if (name === 'download_nexus') {entered.resolve(); await release.promise;}}});
  const handle = handler(async (_method, params) => reply(await s.call(params.name, params.arguments)));
  await handle({jsonrpc: '2.0', id: 1, method: 'initialize'});
  const work = handle({jsonrpc: '2.0', id: 'actual', method: 'tools/call', params: {name: 'run_mod_plan', arguments: {plan: acquisitionPlan(), apply: true}}});
  await entered.promise;
  await handle({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 'unrelated'}});
  release.resolve(); assert.equal((await work).result.structuredContent.status, 'completed');
});

test('MCP cancellation targets the original request; a duplicate active request is refused', async () => {
  const entered = deferred(), release = deferred();
  const s = server({beforeCall: async name => {if (name === 'download_nexus') {entered.resolve(); await release.promise;}}});
  const handle = handler(async (_method, params) => reply(await s.call(params.name, params.arguments)));
  await handle({jsonrpc: '2.0', id: 1, method: 'initialize'});
  const request = {jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'run_mod_plan', arguments: {plan: acquisitionPlan(), apply: true}}};
  const work = handle(request); await entered.promise;
  const duplicate = await handle(request);
  assert.equal(duplicate.id, null);
  assert.match(duplicate.error.message, /DUPLICATE_ACTIVE_PLAN_REQUEST/);
  const direct = await handle({...request, params: {name: 'download_nexus', arguments: {requestId: 'invalid-collision'}}});
  assert.equal(direct.id, null);
  assert.match(direct.error.message, /DUPLICATE_ACTIVE_REQUEST/);
  assert.equal(await handle({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 7, reason: 'private'}}), undefined);
  release.resolve(); const result = (await work).result.structuredContent;
  assert.equal(result.code, 'PLAN_CANCELLED'); assert.equal(result.completed.length, 1); assert.equal(s.writes.length, 1);
});

test('direct RPC ownership rejects outstanding direct and plan collisions without replay', async () => {
  const entered = deferred(), release = deferred(), dispatched = [];
  const handle = handler(async (_method, params) => {
    if (params.name === 'health') return reply(health());
    dispatched.push(params.arguments?.requestId);
    if (params.arguments?.requestId === 'original-download') { entered.resolve(); await release.promise; }
    return reply({synthetic: true});
  });
  await handle({jsonrpc: '2.0', id: 1, method: 'initialize'});
  const request = {jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: {name: 'download_nexus', arguments: {requestId: 'original-download'}}};
  const work = handle(request);
  await entered.promise;
  try {
    for (const malformed of [{...request, method: 42}, {...request, jsonrpc: '1.0'}, [request]]) {
      assert.deepEqual(await handle(malformed), {jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Invalid Request'}});
    }
    for (const params of [{name: 'download_nexus', arguments: {requestId: 'second-download'}},
      {name: 'run_mod_plan', arguments: {plan: acquisitionPlan(), apply: false}}]) {
      const duplicate = await handle({...request, params});
      assert.deepEqual(duplicate, {jsonrpc: '2.0', id: null, error: {code: -32600, message: 'DUPLICATE_ACTIVE_REQUEST'}});
    }
  } finally { release.resolve(); }
  assert.equal((await work).id, 7);
  assert.deepEqual(dispatched, ['original-download']);
  const next = await handle({...request, params: {name: 'download_nexus', arguments: {requestId: 'later-download'}}});
  assert.equal(next.id, 7);
  assert.deepEqual(dispatched, ['original-download', 'later-download']);
  assert.deepEqual(await handle({...request, method: 'unknown_method'}), {
    jsonrpc: '2.0', id: 7, error: {code: -32601, message: 'Method not found'},
  });
});

test('invalid RPC IDs cannot start a plan whose cancellation identity cannot be tracked', async () => {
  let calls = 0;
  const handle = handler(async (_method, params) => {calls++; return reply(params.name === 'health' ? health() : []);});
  await handle({jsonrpc: '2.0', id: 1, method: 'initialize'});
  for (const id of [null, {}, [], true, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const result = await handle({jsonrpc: '2.0', id, method: 'tools/call', params: {name: 'run_mod_plan', arguments: {plan: plan(), apply: true}}});
    assert.equal(result.error.code, -32600); assert.equal(result.id, null);
  }
  assert.equal(calls, 1);
});

test('stdio EOF or a closed output cancels future effects while settling the in-flight write', async () => {
  for (const closeOutput of [false, true]) {
    const entered = deferred(), release = deferred();
    const s = server({beforeCall: async name => {if (name === 'download_nexus') {entered.resolve(); await release.promise;}}});
    const handle = handler(async (_method, params) => reply(await s.call(params.name, params.arguments)));
    await handle({jsonrpc: '2.0', id: 1, method: 'initialize'});
    const input = new PassThrough(), output = new PassThrough(); let text = '';
    output.on('data', b => {text += b;});
    const work = runStdio(input, output, handle);
    const settled = work.then(() => null, e => e);
    input.write(JSON.stringify({jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'run_mod_plan', arguments: {plan: acquisitionPlan(), apply: true}}}) + '\n');
    await entered.promise;
    if (closeOutput) output.destroy(); else input.end();
    await new Promise(r => setImmediate(r)); release.resolve();
    if (closeOutput) input.end();
    const error = await settled;
    assert.equal(s.writes.length, 1); assert.equal(s.calls.at(-1).name, 'reconcile_operation');
    if (!closeOutput) {assert.equal(error, null); assert.equal(JSON.parse(text).result.structuredContent.code, 'PLAN_CANCELLED');}
    else assert.ok(error);
  }
});

test('large dual responses keep JSON number equivalence and detect late contradictions', async () => {
  const rows = Array.from({length: 598}, (_, id) => ({id, active: false}));
  const structuredContent = {rows};
  const text = JSON.stringify(structuredContent).replace('"id":0', '"id":-0');
  const read = createToolCaller(async () => ({structuredContent, content:[{type:'text', text}]}));
  assert.equal(await read('health'), structuredContent);
  rows.at(-1).active = true;
  await assert.rejects(read('health'), /CONTRADICTORY_TOOL_RESPONSE/);
});

test('two approved group members preflight and execute against one journal and one deploy',async()=>{
  const s=server();
  const transport=async (_method,{name,arguments:args})=>reply(await s.call(name,args));
  const a=plan(), b=plan();
  a.steps.pop(); b.steps.shift();
  const args={plan:a,additionalPlans:[b]};
  const perform=async(name,input)=>(await clientRemote('tools/call',{name,arguments:input},transport)).structuredContent;
  const dry=await perform('run_mod_plan',args);
  assert.equal(dry.status,'validated');
  assert.equal(s.calls.length,0);
  const review=await perform('preflight_mod_plan',args);
  assert.equal(review.status,'ready');
  assert.equal(review.planId,dry.planId);
  assert.equal(s.writes.length,0);
  const result=await perform('run_mod_plan',{...args,apply:true});
  assert.equal(result.status,'completed');
  assert.equal(result.planId,dry.planId);
  assert.deepEqual(result.members.map(row=>row.completedRequestIds),[
    ['session_enable_0001','session_deploy_0003'],['session_disable_0002','session_deploy_0003']]);
  assert.deepEqual(s.writes.map(row=>row.name),['set_mods_enabled','set_mods_enabled','deploy_mods']);
});
