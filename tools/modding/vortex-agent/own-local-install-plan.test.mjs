import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {canonicalPlanId, createPlanJournal} from './plan-journal.mjs';
import {planQueue, validatePlan} from './plan-contract.mjs';
import {runPlan, inspectPlan} from './session.mjs';
import {RUN_PLAN_TOOL} from './plan-tool.mjs';
import receipts from './receipts.cjs';

const context = () => ({gameId: 'cyberpunk2077', profileId: 'profile', gamePath: 'F:/Game', stagingPath: 'F:/Stage',
  downloadPath: 'D:/Downloads', filesystemIds: {gamePath: '1:2', stagingPath: '1:3', downloadPath: '4:5'}});
const install = (name = 'Own-One', index = 1) => ({operation: 'install_local_archive', requestId: 'own_install_000' + index,
  archivePath: 'F:/OwnBuilds/' + name + '.zip', size: 1234, sha256: 'a'.repeat(64)});
const plan = () => ({version: 1, context: context(), steps: [install(),
  {operation: 'set_mods_enabled', requestId: 'own_enable_0001', modIds: ['Own-One'], enabled: true}],
deploy: {requestId: 'own_deploy_0001'}});
const unused = () => ({protocol: 'vortex-agent/1', receiptIssues: [], attempt: null, completion: null, failure: null,
  interlock: null, adapterTerminalReceiptObserved: false, terminalOperationVerified: false, incompleteCompletionObserved: false});
const readiness = () => ({localArchiveInstallSupported: true, sourceAdmissionVerified: true, hostVersion: '2.9.1',
  reviewedDynamicExtensions: 2, nativeEffects: false});
function fixture(t, hooks = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'own-install-plan-'));
  t.after(() => fs.rmSync(root, {recursive: true}));
  const journal = createPlanJournal({root: path.join(root, 'plans')}), calls = [], writes = [], stored = new Map();
  const call = async (name, args = {}) => {
    calls.push({name, args: structuredClone(args)});
    const overridden = await hooks.before?.(name, args, {calls, writes, stored});
    if (overridden !== undefined) return overridden;
    if (name === 'health') return {protocol: 'vortex-agent/1', ...context()};
    if (name === 'read_local_install_readiness') return readiness();
    if (name === 'reconcile_operation') return stored.get(args.requestId) ?? unused();
    assert(['install_local_archive', 'set_mods_enabled', 'deploy_mods'].includes(name));
    const at = new Date().toISOString();
    const result = {protocol: 'vortex-agent/1', requestId: args.requestId, operation: name,
      operationCompleted: true, diskDeploymentVerified: false, verificationRequired: receipts.VERIFICATION,
      ...(name === 'install_local_archive' ? {modId: path.win32.basename(args.archivePath, '.zip'), downloadId: 'download_' + writes.length,
        installedRecordVerified: true, enabled: false, archiveSha256Verified: true, payloadFilesVerified: 2}
        : name === 'deploy_mods' ? {deploymentPromiseResolved: true}
          : {modIds: args.modIds, enabled: args.enabled, enabledFlagsVerified: true})};
    const attempt = {protocol: 'vortex-agent/1', receiptVersion: receipts.VERSION, requestId: args.requestId, operation: name,
      gameId: args.gameId, profileId: args.profileId, at, parameters: structuredClone(args)};
    const completion = {...result, receiptVersion: receipts.VERSION, gameId: args.gameId, profileId: args.profileId, at};
    if (name === 'install_local_archive') result.installDiagnostics = {optional: 'not receipt authority'};
    writes.push({name, args: structuredClone(args)});
    const record = {...unused(), attempt, completion, adapterTerminalReceiptObserved: true, terminalOperationVerified: true};
    if (name === 'install_local_archive') {
      record.localInstall = {modId: result.modId, installed: true, enabled: false, downloadId: result.downloadId, replayAllowed: false};
      record.download = [{id: result.downloadId, state: 'finished', terminalObserved: true}];
    } else if (name === 'set_mods_enabled') {
      for (const prior of stored.values()) {
        if (prior.localInstall && args.modIds.includes(prior.localInstall.modId)) prior.localInstall.enabled = args.enabled;
        for (const flag of prior.enabledFlags ?? []) if (args.modIds.includes(flag.modId)) {
          flag.enabled = args.enabled;
          flag.requestedFlagObserved = flag.requested === args.enabled;
        }
      }
      record.enabledFlags = args.modIds.map(modId => ({modId, installed: true, enabled: args.enabled,
        requested: args.enabled, requestedFlagObserved: true}));
    } else record.deployment = {needToDeploy: false, diskDeploymentVerified: false};
    stored.set(args.requestId, record);
    return await hooks.after?.(name, args, {result, record, calls, writes, stored}) ?? result;
  };
  return {journal, calls, writes, stored, call, run: (value = plan(), options = {}) => runPlan(value, {apply: true, call, journal, ...options})};
}

test('a supported opaque download ID survives local install acknowledgement and durable receipt checks', async t => {
  const downloadId = 'd'.repeat(512);
  const mock = fixture(t, {after(name, args, {result, record}) {
    if (name === 'install_local_archive') {
      result.downloadId = downloadId;
      record.completion.downloadId = downloadId;
      record.localInstall.downloadId = downloadId;
      record.download[0].id = downloadId;
    }
  }});
  const result = await mock.run();
  assert.equal(result.status, 'completed');
  assert.equal(result.completed[0].downloadId, downloadId);
  const {attempt, completion} = mock.stored.get(install().requestId);
  assert.equal(receipts.validCompletion(completion, attempt), true);
  assert.equal(receipts.validCompletion({...completion, downloadId: downloadId + 'd'}, attempt), false);
});

test('direct session CLI validates a local-install reply and finishes its plan journal', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'own-install-cli-'));
  t.after(() => fs.rmSync(workspace, {recursive: true}));
  const value = {...plan(), steps: [install()], deploy: null};
  const [{args}] = planQueue(value);
  const mock = fixture(t);
  const acknowledgement = await mock.call('install_local_archive', args);
  delete acknowledgement.installDiagnostics;
  const completed = await mock.call('reconcile_operation', {requestId: args.requestId});
  const planFile = path.join(workspace, 'plan.json'), preload = path.join(workspace, 'preload.mjs');
  fs.writeFileSync(planFile, JSON.stringify(value));
  const script = new URL('./session.mjs', import.meta.url);
  const replies = [
    ['reconcile_operation', unused()],
    ['read_local_install_readiness', readiness()],
    ['reconcile_operation', unused()],
    ['health', {protocol: 'vortex-agent/1', ...context()}],
    ['install_local_archive', acknowledgement],
    ['reconcile_operation', completed],
    ['health', {protocol: 'vortex-agent/1', ...context()}],
  ];
  fs.writeFileSync(preload, `
    import assert from 'node:assert/strict';
    import credential from ${JSON.stringify(new URL('./credential.cjs', import.meta.url).href)};
    credential.readToken = async () => 'synthetic-test-token';
    const replies = ${JSON.stringify(replies)};
    process.on('exit', () => assert.equal(replies.length, 0));
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:3701/mcp');
      assert.equal(options.headers.Authorization, 'Bearer synthetic-test-token');
      const request = JSON.parse(options.body);
      const [name, value] = replies.shift();
      assert.equal(request.method, 'tools/call');
      assert.equal(request.params.name, name);
      if (name === 'install_local_archive') {
        assert.deepEqual(request.params.arguments, ${JSON.stringify(args)});
      }
      return Response.json({jsonrpc: '2.0', id: request.id, result: {
        structuredContent: value, content: [{type: 'text', text: JSON.stringify(value)}],
      }});
    };
  `);
  const child = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href,
    fileURLToPath(script), 'plan', planFile, '--apply'], {
    env: {...process.env, NEXUS_WORKSPACE: workspace}, encoding: 'utf8', timeout: 15_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.completed.map(item => [item.requestId, item.adapterReceiptVerified]), [[args.requestId, true]]);
  const store = createPlanJournal({root: path.join(workspace, 'local-state/vortex-agent-build/plan-journals')});
  assert.equal(store.read(result.planId).state, 'completed');
});

test('new local install step is strict, detached and advertised through the existing plan tool', async () => {
  const value = plan(), validated = validatePlan(value), queue = planQueue(value);
  assert.equal(validated.version, 1); assert.deepEqual(queue.map(r => r.operation), ['install_local_archive', 'set_mods_enabled', 'deploy_mods']);
  value.steps[0].sha256 = 'b'.repeat(64); assert.equal(validated.steps[0].sha256, 'a'.repeat(64));
  assert.equal(queue[0].args.archivePath, 'F:/OwnBuilds/Own-One.zip');
  const choices = RUN_PLAN_TOOL.inputSchema.properties.plan.properties.steps.items.oneOf;
  assert(choices.some(c => c.properties.operation.const === 'install_local_archive' && c.additionalProperties === false));
  let calls = 0;
  const result = await runPlan(validated, {call: async () => {calls++; throw Error('must not call');}});
  assert.equal(result.status, 'validated'); assert.equal(calls, 0);
});

test('local plan accepts reviewed 2.11.0 readiness and holds an unknown host before writes', async t => {
  for (const [hostVersion, expected] of [['2.11.0', 'completed'], ['2.11.1', 'stopped']]) {
    const f = fixture(t, {before(name) {
      if (name === 'read_local_install_readiness') return {...readiness(), hostVersion};
    }});
    const result = await f.run();
    assert.equal(result.status, expected);
    if (expected === 'completed') {
      assert.deepEqual(f.writes.map(item => item.name), ['install_local_archive', 'set_mods_enabled', 'deploy_mods']);
    } else {
      assert.equal(result.code, 'LOCAL_INSTALL_READINESS_UNCERTAIN');
      assert.equal(f.writes.length, 0);
    }
  }
});

test('unsafe pins, paths, filenames, options and unsupported games refuse offline', () => {
  for (const change of [s => {s.size = 0;}, s => {s.size = 64 * 1024 * 1024 + 1;}, s => {s.sha256 = 'A'.repeat(64);},
    s => {s.archivePath = 'Own-One.zip';}, s => {s.archivePath = 'F:Own-One.zip';}, s => {s.archivePath = '//server/share/Own-One.zip';},
    s => {s.archivePath = 'F:/OwnBuilds/Own One.zip';}, s => {s.archivePath = 'F:/OwnBuilds/Own-One.ZIP';},
    s => {s.archivePath = 'F:/OwnBuilds/CON.zip';}, s => {s.archivePath = 'F:/OwnBuilds/Own-One..zip';},
    s => {s.archivePath = 'F:/OwnBuilds/Own-One\n.zip';}, s => {s.archivePath = 'F:/' + 'a'.repeat(4096) + '/Own-One.zip';},
    s => {s.archivePath = 'F:/OwnBuilds/Own-One.zip/';}, s => {s.archivePath = 'F:\\OwnBuilds\\Own-One.zip\\';},
    s => {s.downloadId = 'tracked';}, s => {s.replace = true;}, s => {s.operation = 'install_download';}]) {
    const value = plan(); change(value.steps[0]); assert.throws(() => validatePlan(value), /INVALID_PLAN_STEP/);
  }
  const unsupported = plan(); unsupported.context.gameId = 'skyrimse';
  assert.throws(() => validatePlan(unsupported), /INVALID_PLAN_STEP/);
});

test('duplicate mod IDs including path and case aliases refuse, and installs precede all activation', () => {
  for (const archivePath of ['F:/OwnBuilds/Own-One.zip', 'D:/Elsewhere/own-one.zip', 'F:\\OwnBuilds\\child\\..\\OWN-ONE.zip']) {
    const value = plan(); value.steps.splice(1, 0, {...install('Other', 2), archivePath});
    assert.throws(() => validatePlan(value), /INVALID_PLAN_STEP/);
  }
  const reordered = plan(); reordered.steps.reverse(); assert.throws(() => validatePlan(reordered), /INVALID_PLAN_STEP/);
  const disableFirst = plan(); disableFirst.steps.unshift({operation: 'set_mods_enabled', requestId: 'disable_first_01', modIds: ['old'], enabled: false});
  assert.throws(() => validatePlan(disableFirst), /INVALID_PLAN_STEP/);
});

test('existing v1 plans and historical journals keep their semantic identity and remain readable', t => {
  const f = fixture(t), legacy = plan(); legacy.steps.shift();
  const expected = canonicalPlanId(legacy);
  assert.equal(expected, '87f460249f8016caebf9f781c9a0d1c39256c5adea35637d92230cfda83e6fc2');
  const reordered = {...legacy, context: Object.fromEntries(Object.entries(legacy.context).reverse())};
  assert.equal(canonicalPlanId(reordered), expected);
  const writer = f.journal.begin(legacy);
  for (const [index, item] of planQueue(legacy).entries()) {writer.intent(index, item.operation, item.args); writer.observed(index);}
  writer.finish('completed');
  assert.equal(f.journal.read(expected).state, 'completed'); assert.deepEqual(f.journal.read(expected).plan, legacy);
  assert.throws(() => f.journal.begin(legacy), /PLAN_JOURNAL_EXISTS_HOLD/);
});

test('installation plans refuse case-aliased receipt IDs offline across steps and final deploy', async () => {
  for (const target of ['install', 'activation', 'download', 'deploy']) {
    const value = plan(), alias = value.steps[0].requestId.toUpperCase();
    if (target === 'install') value.steps.splice(1, 0, {...install('Own-Two', 2), requestId: alias});
    else if (target === 'activation') value.steps[1].requestId = alias;
    else if (target === 'download') value.steps.unshift({operation: 'download_nexus', requestId: alias,
      nexusModId: 1, nexusFileId: 2, size: 123, sha256: 'b'.repeat(64), reuseOnly: true});
    else value.deploy.requestId = alias;
    let calls = 0;
    await assert.rejects(runPlan(value, {apply: true, call: async () => {calls++;}}), /DUPLICATE_REQUEST_ID/);
    assert.equal(calls, 0);
  }
});

test('non-install plans reject receipt aliases before journal creation or adapter calls', async t => {
  const f = fixture(t), value = plan(); value.steps.shift();
  const alias = value.steps[0].requestId.toUpperCase();
  for (const target of ['deploy', 'download']) {
    const candidate = structuredClone(value);
    if (target === 'deploy') candidate.deploy.requestId = alias;
    else candidate.steps.unshift({operation: 'download_nexus', requestId: alias,
      nexusModId: 1, nexusFileId: 2, size: 123, sha256: 'b'.repeat(64), reuseOnly: true});
    const opts = {call: () => assert.fail('adapter call'), journal: {begin: () => assert.fail('journal creation')}};
    await assert.rejects(runPlan(candidate, opts), /DUPLICATE_REQUEST_ID/);
    await assert.rejects(runPlan(candidate, {...opts, apply: true}), /DUPLICATE_REQUEST_ID/);
    assert.throws(() => f.journal.begin(candidate), /PLAN_JOURNAL_INVALID_PLAN/);
  }
});

test('historical non-install v1 plans with case-distinct IDs remain readable', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'historical-plan-'));
  t.after(() => fs.rmSync(root, {recursive: true}));
  const legacy = plan(); legacy.steps.shift();
  legacy.deploy.requestId = legacy.steps[0].requestId.toUpperCase();
  const expected = '63f2b9969562a767fededc743416132c41446485aba64c85696734eb8e488644';
  const dir = path.join(root, expected);
  fs.mkdirSync(dir);
  const identity = filename => {
    const stat = fs.statSync(filename, {bigint: true});
    return `${stat.dev}:${stat.ino}`;
  };
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({
    schema: 'mod-plan-journal/1', planId: expected, at: '2026-01-01T00:00:00.000Z',
    rootId: identity(root), directoryId: identity(dir), plan: legacy,
  }));
  const journal = createPlanJournal({root});
  assert.deepEqual(journal.read(expected).plan, legacy);
  assert.equal(canonicalPlanId(journal.read(expected).plan), expected);
  const result = await inspectPlan(expected, {journal, call: () => assert.fail('no intent recorded')});
  assert.equal(result.journalObserved, true);
  assert.equal(result.journalState, 'prepared');
  assert.deepEqual(result.steps.map(step => step.requestId), ['own_enable_0001', 'OWN_ENABLE_0001']);
});

test('two installs precede explicit flags and one deploy; diagnostics are not receipt authority', async t => {
  const f = fixture(t), value = plan(); value.steps.splice(1, 0, install('Own-Two', 2));
  const result = await f.run(value);
  assert.equal(result.status, 'completed');
  assert.deepEqual(f.writes.map(w => w.name), ['install_local_archive', 'install_local_archive', 'set_mods_enabled', 'deploy_mods']);
  assert.equal(f.calls.filter(c => c.name === 'read_local_install_readiness').length, 1);
  assert(f.calls.findIndex(c => c.name === 'read_local_install_readiness') < f.calls.findIndex(c => c.name === 'install_local_archive'));
  assert.deepEqual(result.completed[0], {operation: 'install_local_archive', requestId: 'own_install_0001', adapterReceiptVerified: true,
    modId: 'Own-One', downloadId: 'download_0', installedRecordVerified: true, enabled: false, archiveSha256Verified: true, payloadFilesVerified: 2});
  assert(!JSON.stringify(result.completed).includes('installDiagnostics'));
  const inspected = await inspectPlan(result.planId, {call: f.call, journal: f.journal});
  assert.equal(inspected.status, 'completed'); assert.equal(inspected.currentStateVerified, false);
  assert.equal(inspected.resumeSupported, false); assert.equal(inspected.retryAllowed, false);
  const before = f.writes.length; assert.equal((await f.run(value)).status, 'stopped'); assert.equal(f.writes.length, before);
});

test('deploy verifies an explicitly activated install and a second install left disabled', async t => {
  for (const drift of [false, true]) {
    const f = fixture(t, {before(name, args) {
      if (name === 'health') return {protocol: 'vortex-agent/1', ...context(), inventoryPageVersion: 1};
      if (name === 'read_inventory_page') return {...args, total: 2, generationSHA256: 'a'.repeat(64),
        rows: [{id: 'Own-One', installed: true, enabled: true}, {id: 'Own-Two', installed: true, enabled: drift}]};
    }});
    const p = plan();
    p.steps.splice(1, 0, install('Own-Two', 2));
    const result = await f.run(p);
    assert.equal(result.status, drift ? 'stopped' : 'completed');
    if (drift) assert.equal(result.code, 'PLAN_DEPLOY_OWNER_CHANGED');
    assert.equal(f.writes.filter(row => row.name === 'deploy_mods').length, drift ? 0 : 1);
  }
});

for (const paged of [true, false]) for (const stage of ['activation', 'before deploy', 'after deploy', 'no flags', 'no deploy']) {
  test('the original local download survives flag changes and deployment at ' + stage + ' paged=' + paged, async t => {
    for (const change of ['archive', 'download', 'none']) {
      const p = plan();
      if (stage === 'no flags') p.steps.pop();
      if (stage === 'no deploy') p.deploy = null;
      const stopAt = {'activation':1, 'before deploy':2, 'after deploy':3, 'no flags':1, 'no deploy':2}[stage];
      const f = fixture(t, {before(name, args, {writes, stored}) {
        if (name === 'health' && writes.length === stopAt) {
          const rec = stored.get('own_install_0001');
          if (change === 'archive') rec.localInstall.downloadId = 'replacement';
          if (change === 'download') rec.download = [];
        }
        if (name === 'health' && paged) return {protocol:'vortex-agent/1', ...context(), inventoryPageVersion:1};
        if (name === 'read_inventory_page') return {...args, total:1, generationSHA256:'a'.repeat(64),
          rows:[{id:'Own-One', installed:true, enabled:stage !== 'no flags' && writes.length>=2}]};
      }});
      const result = await f.run(p);
      const expected = change === 'none' ? planQueue(p).length : stopAt;
      assert.equal(result.status, change === 'none' ? 'completed' : 'stopped', change + ' ' + JSON.stringify(result));
      if (change !== 'none') assert.equal(result.code, 'PLAN_LOCAL_INSTALL_CHANGED');
      assert.equal(result.completed.length, expected);
      assert.equal(f.writes.length, expected);
      assert.equal(f.journal.read(result.planId).observed, expected);
      assert.equal((await f.run(p)).code, 'PLAN_JOURNAL_EXISTS_HOLD');
      assert.equal(f.writes.length, expected);
    }
  });
}

test('the first local installation must remain disabled after the last installation without Deploy', async t => {
  const f = fixture(t, {before(name, args, {stored}) {
    if (name === 'reconcile_operation' && stored.size === 2 && args.requestId === 'own_install_0001') {
      const current = structuredClone(stored.get(args.requestId));
      current.localInstall.enabled = true;
      return current;
    }
  }});
  const p = {...plan(), steps: [install(), install('Own-Two', 2)], deploy: null};
  const result = await f.run(p);
  assert.equal(result.code, 'PLAN_LOCAL_INSTALL_CHANGED');
  assert.equal(result.completed.length, 2);
  assert.equal(result.invocationAttempted, undefined);
  assert.equal(f.journal.read(result.planId).observed, 2);
  assert.equal(f.writes.length, 2);
});

test('readiness refusal stops before any installation plan effect, including an earlier download', async t => {
  const f = fixture(t, {before(name) {if (name === 'read_local_install_readiness') return {...readiness(), sourceAdmissionVerified: false};}});
  const value = plan(); value.steps.unshift({operation: 'download_nexus', requestId: 'download_first_01', nexusModId: 1, nexusFileId: 2,
    size: 123, sha256: 'b'.repeat(64), reuseOnly: true});
  const result = await f.run(value); assert.equal(result.code, 'LOCAL_INSTALL_READINESS_UNCERTAIN'); assert.equal(f.writes.length, 0);
});

test('late used request ID refuses before readiness or any first effect', async t => {
  const f = fixture(t, {before(name, args) {if (name === 'reconcile_operation' && args.requestId === 'own_deploy_0001')
    return {...unused(), attempt: {requestId: args.requestId}};}});
  const result = await f.run(); assert.equal(result.status, 'stopped'); assert.equal(f.writes.length, 0);
  assert.equal(f.calls.filter(c => c.name === 'read_local_install_readiness').length, 0);
});

test('wrong install acknowledgements and extraneous authority stop before activation/deploy', async t => {
  for (const change of [v => {v.modId = 'other';}, v => {v.downloadId = '';}, v => {v.enabled = true;},
    v => {v.installedRecordVerified = false;}, v => {v.archiveSha256Verified = false;}, v => {v.payloadFilesVerified = 0;},
    v => {v.payloadFilesVerified = 4097;}, v => {v.verificationRequired = 'unreviewed';}, v => {v.safeToMigrate = true;}]) {
    const f = fixture(t, {after(name, args, {result}) {if (name === 'install_local_archive') change(result);}});
    const result = await f.run(); assert.equal(result.status, 'stopped'); assert.equal(result.code, 'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
    assert.equal(f.writes.length, 1);
  }
});

test('receipt contradictions, wrong original parameters or extra authority stop and never deploy', async t => {
  for (const change of [r => {r.completion.downloadId = 'different';}, r => {r.completion.modId = 'other';},
    r => {r.attempt.parameters.sha256 = 'b'.repeat(64);}, r => {r.completion.enabled = true;},
    r => {r.completion.migrationReady = true;}, r => {r.completion.installDiagnostics = {};},
    r => {r.completion.at = '2000-01-01T00:00:00.000Z';}, r => {r.terminalOperationVerified = false;},
    r => {delete r.attempt.receiptVersion;}, r => {r.attempt.receiptVersion = -1;},
    r => {r.attempt.at = 'invalid';}, r => {r.attempt.protocol = 'unreviewed';}]) {
    const f = fixture(t, {after(name, args, {record}) {if (name === 'install_local_archive') change(record);}});
    const result = await f.run(); assert.equal(result.status, 'stopped'); assert.equal(f.writes.length, 1);
    assert(['ACK_RECEIPT_MISMATCH', 'WRITE_ACKNOWLEDGEMENT_UNCERTAIN', 'TERMINAL_RECEIPT_UNCERTAIN'].includes(result.code));
  }
});

test('a completed installation with a missing or changed owner or archive stops before enable', async t => {
  for (const change of [r => {delete r.localInstall;}, r => {r.localInstall.enabled = true;},
    r => {r.localInstall.installed = false;}, r => {r.localInstall.modId = 'other';},
    r => {r.localInstall.downloadId = 'other';}, r => {r.localInstall.replayAllowed = true;},
    r => {delete r.download;}, r => {r.download[0].id = 'other';}, r => {r.download[0].state = 'failed';}]) {
    const f = fixture(t, {after(name, args, {record}) {if (name === 'install_local_archive') change(record);}});
    const result = await f.run();
    assert.equal(result.status, 'stopped');
    assert.equal(result.code, 'PLAN_LOCAL_INSTALL_CHANGED');
    assert.equal(result.reconciliation.terminalOperationVerified, true);
    assert.equal(f.writes.length, 1);
    const history = await inspectPlan(result.planId, {call: f.call, journal: f.journal});
    assert.equal(history.steps[0].state, 'adapter_completed');
    assert.equal(history.currentStateVerified, false);
    assert.equal(history.retryAllowed, false);
    assert.equal((await f.run()).code, 'PLAN_JOURNAL_EXISTS_HOLD');
    assert.equal(f.writes.length, 1);
  }
});

test('historical install inspection also requires exact original parameters and native receipt envelopes', async t => {
  for (const mutate of [r => {r.attempt.parameters.archivePath = 'F:/Other/Own-One.zip';},
    r => {r.attempt.gameId = 'other';}, r => {r.completion.profileId = 'other';}, r => {delete r.attempt.receiptVersion;}]) {
    const f = fixture(t), result = await f.run(); assert.equal(result.status, 'completed');
    mutate(f.stored.get('own_install_0001'));
    const writes = f.writes.length, inspected = await inspectPlan(result.planId, {call: f.call, journal: f.journal});
    assert.equal(inspected.status, 'partial'); assert.equal(inspected.steps[0].state, 'uncertain');
    assert.equal(f.writes.length, writes); assert.equal(inspected.retryAllowed, false);
  }
});

test('A complete, B acknowledgement lost, C pending: reconcile original B and stop without replay/deploy', async t => {
  const f = fixture(t, {after(name, args) {if (name === 'install_local_archive' && args.requestId === 'own_install_0002') throw Error('TRANSPORT_LOST');}});
  const value = plan(); value.steps.splice(1, 0, install('Own-Two', 2), install('Own-Three', 3));
  const result = await f.run(value); assert.equal(result.status, 'stopped'); assert.equal(result.requestId, 'own_install_0002');
  assert.deepEqual(result.completed.map(v => v.requestId), ['own_install_0001']);
  assert.deepEqual(f.writes.map(v => v.args.requestId), ['own_install_0001', 'own_install_0002']);
  assert.equal(f.calls.at(-1).name, 'reconcile_operation'); assert.equal(f.calls.at(-1).args.requestId, 'own_install_0002');
  const inspected = await inspectPlan(result.planId, {call: f.call, journal: f.journal});
  assert.equal(inspected.status, 'partial'); assert.equal(inspected.steps[1].state, 'adapter_completed');
  assert.equal(inspected.steps[2].state, 'intent_not_recorded'); assert.equal(inspected.resumeSupported, false);
});

for (const [tool, lateReply] of [
  ['reconcile_operation', () => { throw Error('LATE_RECEIPT_FAILURE'); }],
  ['read_local_install_readiness', readiness],
  ['health', () => ({protocol: 'vortex-agent/1', ...context()})],
]) test(`cancellation settles before an outstanding ${tool} read and ignores its late result`, async t => {
  let release, entered, timer;
  const gate = new Promise(resolve => {release = resolve;});
  const started = new Promise(resolve => {entered = resolve;});
  const f = fixture(t, {async before(name, args) {
    if (name !== tool || name === 'reconcile_operation' && args.requestId !== 'own_install_0001') return;
    entered();
    await gate;
    return lateReply();
  }});
  const controller = new AbortController(), running = f.run(plan(), {signal: controller.signal});
  await started;
  controller.abort();
  let promptResult;
  try {
    promptResult = await Promise.race([running, new Promise(resolve => {timer = setTimeout(resolve, 500);})]);
  } finally {
    clearTimeout(timer);
    release();
  }
  const result = await running;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(promptResult?.code, 'PLAN_CANCELLED');
  assert.equal(result.diskDeploymentVerified, false);
  assert.equal(f.writes.length, 0);
  assert.equal(f.journal.read(result.planId), null);
});

test('cancellation during install waits for original receipt and stops later steps', async t => {
  let release, entered, releaseReceipt, enteredReceipt, settled = false;
  const gate = new Promise(resolve => {release = resolve;});
  const started = new Promise(resolve => {entered = resolve;});
  const receiptGate = new Promise(resolve => {releaseReceipt = resolve;});
  const receiptStarted = new Promise(resolve => {enteredReceipt = resolve;});
  const f = fixture(t, {
    async before(name, args, {stored}) {
      if (name === 'reconcile_operation' && stored.has(args.requestId)) {enteredReceipt(); await receiptGate;}
    },
    after: async name => {if (name === 'install_local_archive') {entered(); await gate;}},
  });
  const controller = new AbortController(), running = f.run(plan(), {signal: controller.signal});
  void running.then(() => {settled = true;});
  await started; controller.abort(); release();
  await receiptStarted;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  releaseReceipt();
  const result = await running; assert.equal(result.code, 'PLAN_CANCELLED'); assert.equal(f.writes.length, 1);
  assert.equal(result.completed.length, 1);
  assert.equal(f.calls.at(-1).name, 'reconcile_operation');
  assert.equal(f.calls.at(-1).args.requestId, 'own_install_0001');
  const journal = f.journal.read(result.planId);
  assert.deepEqual(journal.events.map(e => e.kind), ['intent', 'observed', 'terminal']);
});

test('plan accepts reviewed 2.10.1 readiness and rejects an unsupported host before effects', async t => {
  for (const [hostVersion, expected] of [['2.10.1', 'completed'], ['2.10.2', 'stopped']]) {
    const f = fixture(t, { before(name) {
      if (name === 'read_local_install_readiness') return { ...readiness(), hostVersion };
    } });
    const result = await f.run();
    assert.equal(result.status, expected);
    if (expected === 'stopped') assert.equal(f.writes.length, 0);
  }
});
