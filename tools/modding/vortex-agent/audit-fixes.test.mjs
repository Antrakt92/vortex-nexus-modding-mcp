import paths from './paths.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import disk from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {waitForServerListening, closeOwnedTestServer} from './http-startup-test-support.mjs';
import fixtureDirectories from './test-fixture-directory.cjs';
const require = createRequire(import.meta.url);
const guard = require('./guard.cjs');
const inspection = require('./inspection.cjs');
const ROOT = paths.build + '/tests';

test('audit: HTTP parser rejects malformed UTF-8 instead of altering tool arguments', async () => {
  const ingress = require('./http-ingress.cjs');
  for (const bytes of [Buffer.from([0xff]), Buffer.from([0xc3])]) {
    const input = new PassThrough();
    const parsed = ingress.body(input, new AbortController().signal);
    input.end(Buffer.concat([Buffer.from('{"modId":"'), bytes, Buffer.from('"}') ]));
    await assert.rejects(parsed, error => error.message === 'HTTP_BODY_INVALID' && error.status === 400);
  }
  const input = new PassThrough(), parsed = ingress.body(input, new AbortController().signal);
  for (const byte of Buffer.from('{"modId":"проверка"}')) input.write(Buffer.from([byte]));
  input.end();
  assert.deepEqual(await parsed, { modId: 'проверка' });
});
test('audit: direct HTTP rejects ambiguous arguments before dispatch', async () => {
  const ingress = require('./http-ingress.cjs');
  for (const json of [
    '{"jsonrpc":"2.0","method":"tools/call","params":{"arguments":{"apply":false,"apply":true}}}',
    '[{"jsonrpc":"2.0","method":"tools/call","params":{"arguments":{"apply":false,"appl\\u0079":true}}}]',
  ]) {
    const input = new PassThrough();
    const parsed = ingress.body(input, new AbortController().signal);
    input.end(Buffer.from(json));
    await assert.rejects(parsed, error => error.message === 'HTTP_BODY_INVALID' && error.status === 400);
  }
});
test('HTTP upload buffers an ordinary fragmented body without retaining every chunk', async t => {
  const ingress = require('./http-ingress.cjs');
  const value = { description: 'profile inventory '.repeat(2048) };
  const encoded = Buffer.from(JSON.stringify(value));
  let concatInputs = 0;
  const original = Buffer.concat;
  t.mock.method(Buffer, 'concat', (parts, length) => {
    concatInputs = Math.max(concatInputs, parts.length);
    return original(parts, length);
  });
  const input = new PassThrough(), parsed = ingress.body(input, new AbortController().signal);
  for (let offset = 0; offset < encoded.length; offset += 512) {
    input.write(encoded.subarray(offset, offset + 512));
  }
  input.end();
  assert.deepEqual(await parsed, value);
  assert.ok(concatInputs <= 8);
});
async function fixture(t, hook = async () => {}) {
  const dir = fixtureDirectories.fixtureDirectory(t, ROOT, 'audit-');
  const state = { settings: { gameMode: { discovered: { cyberpunk2077: { path: dir } } } }, persistent: {
    profiles: { p: { gameId: 'cyberpunk2077', modState: {} } },
    mods: { cyberpunk2077: { m: { id: 'm', state: 'installed', installationPath: 'm', archiveId: 'original' } } }, downloads: { files: {} } } };
  const api = { getState: () => state, store: { getState: () => state }, ext: {}, events: new EventEmitter() };
  const selectors = { activeGameId: () => 'cyberpunk2077', activeProfileId: () => 'p',
    knownGames: () => [{ id: 'cyberpunk2077' }, { id: 'skyrimse', details: { nexusPageId: 'skyrimspecialedition' } }, { id: 'skyrimvr', details: { nexusPageId: 'skyrimspecialedition' } }],
    installPathForGame: () => dir, downloadPathForGame: () => dir };
  let calls = 0, abort = false;
  const actions = { setModsEnabled: async () => { calls++; state.persistent.profiles.p.modState.m = { enabled: true }; } };
  const monitored = { ...fs, open: async (...a) => { const h = await fs.open(...a); return {
    stat: (...args) => h.stat(...args), createReadStream: (...args) => h.createReadStream(...args),
    writeFile: (...args) => h.writeFile(...args), read: (...args) => h.read(...args), close: () => h.close(), sync: async () => { await hook(a[0], state); await h.sync(); } }; } };
  const module = { exports: {} };
  vm.runInThisContext('(function(require,module,exports){' + await fs.readFile(new URL('./guard.cjs', import.meta.url), 'utf8') + '\n})')(
    id => id === 'node:fs/promises' ? monitored : require(id), module, module.exports);
  const options = { receipts: path.join(dir, 'receipts'), stopped: () => { if (abort) throw Error('PROBE_CLEANUP'); }, pollIntervalMs: 5, initializationGraceMs: 15,
    catalog: () => [{ id: 3333, domain_name: 'cyberpunk2077' }, { id: 1704, domain_name: 'skyrimspecialedition' }] };
  const ops = module.exports.createOperations(api, actions, selectors, options);
  const args = { gameId: 'cyberpunk2077', profileId: 'p', requestId: crypto.randomUUID(), gamePath: dir, stagingPath: dir, downloadPath: dir,
    filesystemIds: { gamePath: guard.identity(dir), stagingPath: guard.identity(dir), downloadPath: guard.identity(dir) } };
  return { dir, state, api, selectors, actions, options, ops, args, calls: () => calls, abort: () => { abort = true; } };
}
async function pinned(f, record = {}) {
  const bytes = Buffer.from('original synthetic archive'); await fs.writeFile(path.join(f.dir, 'a.zip'), bytes);
  f.state.persistent.downloads.files.d = { game: ['cyberpunk2077'], state: 'finished', localPath: 'a.zip',
    modInfo: { nexus: { ids: { gameId: 'cyberpunk2077', modId: 42, fileId: 43 } } }, ...record };
  return { ...f.args, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), nexusModId: 42, nexusFileId: 43 };
}
for (const terminal of ['missing', 'cancelled', 'canceled', 'removed', 'unknown', 'paused', 'failed', 'redirect']) {
  test(`audit: download ${terminal} settles and retains uncertain interlock`, { timeout: 5000 }, async t => {
    const f = await fixture(t); const args = await pinned(f); delete f.state.persistent.downloads.files.d;
    f.api.ext.nexusDownload = async () => { if (terminal !== 'missing') f.state.persistent.downloads.files.d = { state: terminal }; return 'd'; };
    // The operation includes real fsynced receipts. Bound hangs with the test
    // runner, not a 150ms race that mistakes slow disk I/O for a guard failure.
    t.signal.addEventListener('abort', f.abort, { once: true });
    const pending = f.ops.download_nexus(args);
    try { await assert.rejects(pending, e => /DOWNLOAD/.test(e.message)); }
    finally { t.signal.removeEventListener('abort', f.abort); f.abort(); await pending.catch(() => {}); }
    const failed = JSON.parse(await fs.readFile(path.join(f.dir, 'receipts', args.requestId + '.failed.json')));
    assert.equal(failed.effectsMayHaveOccurred, true); await fs.access(path.join(f.dir, 'receipts/unresolved.json'));
    await assert.rejects(fs.access(path.join(f.dir, 'receipts/mutation.lock')));
  });
}
test('audit: invalid native download ID cannot produce completion or a second dispatch', async t => {
  const f = await fixture(t), args = await pinned(f), record = f.state.persistent.downloads.files.d;
  delete f.state.persistent.downloads.files.d;
  const id = 'tracked\x7f';
  let dispatches = 0;
  f.api.ext.nexusDownload = async () => {
    dispatches++;
    f.state.persistent.downloads.files[id] = record;
    return id;
  };
  await assert.rejects(f.ops.download_nexus(args), /DOWNLOAD_ID_INVALID/);
  const dir = path.join(f.dir, 'receipts');
  const failure = JSON.parse(await fs.readFile(path.join(dir, args.requestId + '.failed.json')));
  assert.equal(failure.effectsMayHaveOccurred, true);
  assert.equal(failure.inspectBeforeRetry, true);
  await fs.access(path.join(dir, 'unresolved.json'));
  await assert.rejects(fs.access(path.join(dir, args.requestId + '.completion.json')), {code: 'ENOENT'});
  const result = guard.safe(await f.ops.reconcile_operation({requestId: args.requestId}), f.api, 'reconcile_operation');
  assert.equal(result.attempt.requestId, args.requestId);
  assert.equal(result.failure.requestId, args.requestId);
  assert.equal(result.interlock.requestId, args.requestId);
  assert.equal(result.terminalOperationVerified, false);
  assert.deepEqual(result.download, []);
  assert(result.receiptIssues.includes('DOWNLOAD_IDENTITY_UNVERIFIABLE'));
  await assert.rejects(f.ops.download_nexus({...args, requestId: crypto.randomUUID()}), /UNRESOLVED_OPERATION_INTERLOCK/);
  assert.equal(dispatches, 1);
});
test('audit: target removed or replaced during durable await prevents enable', async t => {
  for (const replacement of [null, 'replacement']) {
    const f = await fixture(t, async (file, state) => { if (file.endsWith('unresolved.json')) {
      if (replacement === null) delete state.persistent.mods.cyberpunk2077.m; else state.persistent.mods.cyberpunk2077.m.archiveId = replacement;
    } });
    await assert.rejects(f.ops.set_mods_enabled({ ...f.args, modIds: ['m'], enabled: true }), /MOD_NOT_INSTALLED|MOD_RECORD_CHANGED/);
    assert.equal(f.calls(), 0);
  }
});
test('audit: target identity change during action cannot complete', async t => {
  const f = await fixture(t); f.actions.setModsEnabled = async () => {
    f.state.persistent.profiles.p.modState.m = { enabled: true }; f.state.persistent.mods.cyberpunk2077.m.archiveId = 'replacement';
  };
  await assert.rejects(f.ops.set_mods_enabled({ ...f.args, modIds: ['m'], enabled: true }), /MOD_RECORD_CHANGED/);
  await fs.access(path.join(f.dir, 'receipts/unresolved.json'));
});
function seedFlagBatch(f) {
  f.state.app = {appVersion: '2.12.0'};
  const {profiles, mods} = f.state.persistent;
  profiles.p.modState = {m: {enabled: false, disabledTime: 123}, other: {enabled: true}};
  profiles.dev = {gameId: f.args.gameId, modState: {m: {enabled: true}}};
  profiles.foreign = {gameId: 'skyrimse', modState: {}};
  mods.cyberpunk2077.m.rules = [{type: 'after', reference: {id: 'other'}}];
  mods.cyberpunk2077.other = {id: 'other', state: 'installed'};
  const native = f.actions.setModsEnabled;
  f.actions.setModsEnabled = async (...args) => {
    const before = profiles.p.modState.m;
    await native(...args);
    profiles.p.modState.m = {...before, enabled: true, enabledTime: Date.now()};
  };
}
for (const [label, change, error] of [
  ['selected flag', p => { p.profiles.p.modState.m.enabled = true; }, /FLAGS/],
  ['absent to false', p => { p.profiles.p.modState.new = {enabled: false}; }, /FLAGS/],
  ['unrelated flag', p => { p.profiles.p.modState.other.enabled = false; }, /FLAGS/],
  ['inactive flag', p => { p.profiles.dev.modState.m.enabled = false; }, /FLAGS/],
  ['another game', p => { delete p.profiles.foreign; }, /FLAGS/],
  ['owner rule', p => { p.mods.cyberpunk2077.m.rules[0].reference.id = 'changed'; }, /MOD_RECORD_CHANGED/],
]) test('ordinary flags: refuse pre-dispatch drift of ' + label, async t => {
  for (const suffix of ['.attempt.json', 'unresolved.json']) {
    const f = await fixture(t, async (file, state) => {
      if (file.endsWith(suffix)) change(state.persistent);
    });
    seedFlagBatch(f);
    const args = {...f.args, modIds: ['m'], enabled: true};
    await assert.rejects(f.ops.set_mods_enabled(args), error);
    assert.equal(f.calls(), 0);
    const result = await f.ops.reconcile_operation({requestId: args.requestId});
    assert.equal(result.completion, null);
    assert.equal(result.failure.effectsMayHaveOccurred, false);
    assert.equal(result.interlock, null);
  }
});
test('ordinary flags: keep the original interlock on collateral changes during completion', async t => {
  for (const change of [
    p => { delete p.profiles.dev.modState.m; },
    p => { p.profiles.p.modState.m.disabledTime++; },
    p => { p.profiles.p.modState.m.enabledTime++; },
    p => { p.profiles.p.modState.other.enabledTime = Date.now(); },
    p => { p.mods.cyberpunk2077.m.rules = []; },
  ]) {
    const f = await fixture(t, async (file, state) => {
      if (file.includes('.completion.json.pending-')) change(state.persistent);
    });
    seedFlagBatch(f);
    const args = {...f.args, modIds: ['m', 'other'], enabled: true};
    await assert.rejects(f.ops.set_mods_enabled(args), /FLAGS|MOD_RECORD_CHANGED/);
    assert.equal(f.calls(), 1);
    const result = await f.ops.reconcile_operation({requestId: args.requestId});
    assert.equal(result.completion, null);
    assert.equal(result.failure.effectsMayHaveOccurred, true);
    assert.equal(result.interlock.requestId, args.requestId);
  }
});
test('ordinary flags: refuse an inconsistent native owner or profile identity', async t => {
  for (const target of ['mod', 'profile']) {
    const f = await fixture(t);
    const {profiles, mods} = f.state.persistent;
    if (target === 'mod') mods.cyberpunk2077.m.id = 'other';
    else profiles.p.id = 'other';
    await assert.rejects(f.ops.set_mods_enabled({...f.args, modIds: ['m'], enabled: true}),
      target === 'mod' ? /MOD_RECORD_CHANGED/ : /STALE_ACTIVE_CONTEXT/);
    assert.equal(f.calls(), 0);
    const receipt = await f.ops.reconcile_operation({requestId: f.args.requestId});
    assert.equal(receipt.failure.effectsMayHaveOccurred, false);
    assert.equal(receipt.interlock, null);
  }
});
test('ordinary flags: a real enable preserves alternate timestamps, other profiles and explicit false entries', async t => {
  const f = await fixture(t);
  seedFlagBatch(f);
  const {profiles} = f.state.persistent;
  profiles.p.modState.untouched = {enabled: false};
  profiles.dev.modState = profiles.p.modState;
  const original = structuredClone(profiles);
  f.actions.setModsEnabled = (_, profileId, changed, enabled) => {
    assert.equal(profileId, 'p');
    assert.deepEqual(changed, ['m']);
    const {modState} = profiles.p;
    profiles.p = {...profiles.p, modState: {...modState, m: {...modState.m, enabled, enabledTime: Date.now()}}};
  };
  const result = await f.ops.set_mods_enabled({...f.args, modIds: ['other', 'm'], enabled: true});
  assert.equal(result.enabledFlagsVerified, true);
  assert.deepEqual(profiles.dev, original.dev);
  assert.equal(profiles.p.modState.m.disabledTime, 123);
  assert.deepEqual(profiles.p.modState.untouched, {enabled: false});
});
test('ordinary flags: preserve missing no-ops and require a real disabled entry for a changed owner', async t => {
  for (const mode of ['stock', 'removed', 'extra']) {
    const f = await fixture(t);
    seedFlagBatch(f);
    const flags = f.state.persistent.profiles.p.modState;
    delete flags.m;
    let calls = 0;
    f.actions.setModsEnabled = async (_, id, changed, enabled) => {
      calls++;
      assert.equal(id, 'p');
      assert.deepEqual(changed, ['other']);
      assert.equal(enabled, false);
      flags.other = {enabled: false, disabledTime: Date.now()};
      if (mode === 'removed') delete flags.other;
      if (mode === 'extra') flags.m = {enabled: false};
    };
    const args = {...f.args, modIds: ['m', 'other'], enabled: false};
    const request = f.ops.set_mods_enabled(args);
    if (mode === 'stock') assert.equal((await request).enabledFlagsVerified, true);
    else await assert.rejects(request, /FLAGS/);
    assert.equal(calls, 1);
    const result = await f.ops.reconcile_operation({requestId: args.requestId});
    assert.equal(result.terminalOperationVerified, mode === 'stock');
    assert.equal(result.interlock?.requestId, mode === 'stock' ? undefined : args.requestId);
  }
});
test('audit: enable cannot publish success after the final flag changes during receipt sync', async t => {
  const f = await fixture(t, async (file, state) => {
    if (file.includes('.completion.json.pending-')) state.persistent.profiles.p.modState.m = { enabled: false };
  });
  await assert.rejects(f.ops.set_mods_enabled({ ...f.args, modIds: ['m'], enabled: true }), /ENABLED_FLAGS_UNVERIFIED/);
  assert.equal(f.calls(), 1);
  await fs.access(path.join(f.dir, 'receipts/unresolved.json'));
  await assert.rejects(fs.access(path.join(f.dir, 'receipts', f.args.requestId + '.completion.json')), { code: 'ENOENT' });
});
function deploymentFixture(f, { initial = false, final = false, profile = 'p', skips = false, running = true,
  settled = true, otherGameOnly = false } = {}) {
  const gameId = f.args.gameId;
  f.api.events.on('deploy-mods', () => {});
  f.state.persistent.deployment = { needToDeploy: { [gameId]: initial } };
  let args;
  f.api.ext.awaitModsDeployment = async (...call) => {
    args = call;
    if (skips) return;
    if (running) call[1]?.('Loading deployment manifest', 0);
    f.api.events.emit('mods-did-deploy', profile, {});
    if (settled) f.state.persistent.deployment.needToDeploy = otherGameOnly
      ? { ...f.state.persistent.deployment.needToDeploy, otherGame: true } : { [gameId]: final };
  };
  return () => args;
}

for (const removedDuringIntent of [false, true]) test('audit: deploy refuses an absent native listener ' +
  (removedDuringIntent ? 'at dispatch' : 'at preflight'), async t => {
  let f;
  const handler = () => {};
  f = await fixture(t, async file => {
    if (removedDuringIntent && file.endsWith('unresolved.json')) f.api.events.removeListener('deploy-mods', handler);
  });
  if (removedDuringIntent) f.api.events.on('deploy-mods', handler);
  let calls = 0;
  f.api.ext.awaitModsDeployment = async () => {
    calls++;
    throw Error('TEST_NATIVE_CALLBACK_WOULD_NEVER_SETTLE');
  };
  await assert.rejects(f.ops.deploy_mods(f.args), /DEPLOY_NATIVE_LISTENER_UNAVAILABLE/);
  assert.equal(calls, 0);
  const receipts = path.join(f.dir, 'receipts');
  const failure = JSON.parse(await fs.readFile(path.join(receipts, f.args.requestId + '.failed.json')));
  assert.equal(failure.effectsMayHaveOccurred, false);
  assert.equal(failure.inspectBeforeRetry, false);
  for (const name of ['unresolved.json', 'mutation.lock', f.args.requestId + '.completion.json']) {
    await assert.rejects(fs.access(path.join(receipts, name)), {code:'ENOENT'});
  }
});

test('audit: deployment verifies requested native progress and a clean empty result', async t => {
  const f = await fixture(t);
  const args = deploymentFixture(f);
  const result = await f.ops.deploy_mods(f.args);
  assert.equal(args()[0], f.args.profileId);
  assert.equal(typeof args()[1], 'function');
  assert.deepEqual(args()[2], { failOnError: true });
  assert.equal(result.deploymentPromiseResolved, true);
  assert.equal(result.diskDeploymentVerified, false);
  assert.equal(f.api.events.listenerCount('mods-did-deploy'), 0);
});

for (const [label, evidence] of [
  ['a skipped deployment with old clean state', { skips: true }],
  ['an activity for another profile', { profile: 'other' }],
  ['a coalesced call without its own progress', { running: false }],
  ['a post-event interruption on legacy Vortex with old clean state', { settled: false }],
  ['recorded partial deployment failures', { initial: true, final: true }],
  ['an unrelated game changing the formerly clean snapshot', { otherGameOnly: true }],
  ['a missing settled flag', { final: null }],
]) test(`audit: deploy holds ${label}`, async t => {
  const f = await fixture(t);
  deploymentFixture(f, evidence);
  await assert.rejects(f.ops.deploy_mods(f.args), /DEPLOYMENT_UNVERIFIED/);
  const receiptDir = path.join(f.dir, 'receipts');
  const failure = JSON.parse(await fs.readFile(path.join(receiptDir, f.args.requestId + '.failed.json')));
  assert.equal(failure.effectsMayHaveOccurred, true);
  await fs.access(path.join(receiptDir, 'unresolved.json'));
  await assert.rejects(fs.access(path.join(receiptDir, f.args.requestId + '.completion.json')), { code: 'ENOENT' });
  assert.equal(f.api.events.listenerCount('mods-did-deploy'), 0);
});

test('audit: deploy preserves native rejection and releases its observation', async t => {
  const f = await fixture(t);
  f.api.events.on('deploy-mods', () => {});
  f.api.ext.awaitModsDeployment = async () => { throw Error('NATIVE_DEPLOYMENT_CANCELLED'); };
  await assert.rejects(f.ops.deploy_mods(f.args), /NATIVE_DEPLOYMENT_CANCELLED/);
  assert.equal(f.api.events.listenerCount('mods-did-deploy'), 0);
});

test('audit: deploy cannot publish success after a flag changes during receipt sync', async t => {
  const f = await fixture(t, async (file, state) => {
    if (file.includes('.completion.json.pending-')) state.persistent.profiles.p.modState.m = { enabled: true };
  });
  deploymentFixture(f);
  await assert.rejects(f.ops.deploy_mods(f.args), /OTHER_ENABLED_FLAGS_CHANGED/);
  await fs.access(path.join(f.dir, 'receipts/unresolved.json'));
});

test('audit: deploy cannot publish success after becoming dirty during receipt sync', async t => {
  const f = await fixture(t, async (file, state) => {
    if (file.includes('.completion.json.pending-')) state.persistent.deployment.needToDeploy = { cyberpunk2077: true };
  });
  deploymentFixture(f, { initial: true });
  await assert.rejects(f.ops.deploy_mods(f.args), /DEPLOYMENT_UNVERIFIED/);
  await fs.access(path.join(f.dir, 'receipts/unresolved.json'));
});
test('audit: flags changed while saving deploy intent stop before native invocation', async t => {
  const f = await fixture(t, async (file, state) => {
    if (file.endsWith('unresolved.json')) state.persistent.profiles.p.modState.m = { enabled: true };
  });
  const invocation = deploymentFixture(f);
  await assert.rejects(f.ops.deploy_mods(f.args), /OTHER_ENABLED_FLAGS_CHANGED/);
  assert.equal(invocation(), undefined);
  const receipts = path.join(f.dir, 'receipts');
  const failure = JSON.parse(await fs.readFile(path.join(receipts, f.args.requestId + '.failed.json')));
  assert.equal(failure.effectsMayHaveOccurred, false);
  await assert.rejects(fs.access(path.join(receipts, 'unresolved.json')), { code: 'ENOENT' });
  assert.equal(f.api.events.listenerCount('mods-did-deploy'), 0);
});

for (const stage of ['progress', 'event']) test('audit: transient wrong profile at deployment ' + stage, async t => {
  const f = await fixture(t);
  deploymentFixture(f, { initial: true });
  const native = f.api.ext.awaitModsDeployment;
  f.state.persistent.profiles.dev = { gameId: f.args.gameId, modState: {} };
  let drifted = false;
  f.selectors.activeProfileId = () => drifted ? 'dev' : f.args.profileId;
  f.api.ext.awaitModsDeployment = async (id, progress, options) => {
    drifted = stage === 'event';
    await native(id, (...args) => {
      drifted = stage === 'progress';
      progress(...args);
      drifted = stage === 'event';
    }, options);
    drifted = false;
  };
  await assert.rejects(f.ops.deploy_mods(f.args), /DEPLOYMENT_UNVERIFIED/);
  assert.equal(drifted, false);
  await fs.access(path.join(f.dir, 'receipts/unresolved.json'));
  assert.equal(f.api.events.listenerCount('mods-did-deploy'), 0);
});

test('audit: subscribing for deployment must not leave the active profile unchecked at dispatch', async t => {
  const f = await fixture(t);
  const invocation = deploymentFixture(f);
  f.state.persistent.profiles.dev = { gameId: f.args.gameId, modState: {} };
  f.api.events.once('newListener', name => {
    if (name === 'mods-did-deploy') f.selectors.activeProfileId = () => 'dev';
  });
  await assert.rejects(f.ops.deploy_mods(f.args), /STALE_ACTIVE_CONTEXT/);
  assert.equal(invocation(), undefined);
  const receipts = path.join(f.dir, 'receipts');
  const failure = JSON.parse(await fs.readFile(path.join(receipts, f.args.requestId + '.failed.json')));
  assert.equal(failure.effectsMayHaveOccurred, false);
  await assert.rejects(fs.access(path.join(receipts, 'unresolved.json')), { code: 'ENOENT' });
  assert.equal(f.api.events.listenerCount('mods-did-deploy'), 0);
});

for (const otherGame of [true, false]) test('audit: a second profile deployment during receipt sync, other game = ' + otherGame, async t => {
  const f = await fixture(t, async file => {
    if (file.includes('.completion.json.pending-')) f.api.events.emit('mods-did-deploy', 'dev', {});
  });
  f.state.persistent.profiles.dev = { gameId: otherGame ? 'skyrimse' : f.args.gameId, modState: {} };
  deploymentFixture(f);
  if (otherGame) assert.equal((await f.ops.deploy_mods(f.args)).operationCompleted, true);
  else {
    await assert.rejects(f.ops.deploy_mods(f.args), /DEPLOYMENT_UNVERIFIED/);
    const receipts = path.join(f.dir, 'receipts');
    await fs.access(path.join(receipts, 'unresolved.json'));
    await assert.rejects(fs.access(path.join(receipts, f.args.requestId + '.completion.json')), { code: 'ENOENT' });
  }
  assert.equal(f.api.events.listenerCount('mods-did-deploy'), 0);
});

test('audit: deploy cannot publish success after a second deployment during receipt sync', async t => {
  const f = await fixture(t, async file => {
    if (file.includes('.completion.json.pending-')) f.api.events.emit('mods-did-deploy', f.args.profileId, {});
  });
  deploymentFixture(f);
  await assert.rejects(f.ops.deploy_mods(f.args), /DEPLOYMENT_UNVERIFIED/);
  const receipts = path.join(f.dir, 'receipts');
  await fs.access(path.join(receipts, 'unresolved.json'));
  await assert.rejects(fs.access(path.join(receipts, f.args.requestId + '.completion.json')), { code: 'ENOENT' });
  assert.equal(f.api.events.listenerCount('mods-did-deploy'), 0);
});
test('audit: download cannot publish success after an installed record changes during receipt sync', async t => {
  const f = await fixture(t, async (file, state) => {
    if (file.includes('.completion.json.pending-')) state.persistent.mods.cyberpunk2077.m.archiveId = 'updated';
  });
  await assert.rejects(f.ops.download_nexus(await pinned(f)), /DOWNLOAD_INSTALLED_RECORDS_CHANGED/);
});
test('audit: nested domain identity without game is reused without network', async t => {
  const f = await fixture(t); const args = await pinned(f, { game: undefined });
  f.api.ext.nexusDownload = async () => { throw Error('NETWORK_WOULD_BE_CALLED'); };
  const result = await f.ops.download_nexus({ ...args, reuseOnly: true }); assert.equal(result.reused, true);
});
test('audit: reuseOnly missing candidate never invokes acquisition', async t => {
  const f = await fixture(t); const args = await pinned(f); delete f.state.persistent.downloads.files.d;
  let calls = 0; f.api.ext.nexusDownload = async () => { calls++; throw Error('NETWORK_WOULD_BE_CALLED'); };
  await assert.rejects(f.ops.download_nexus({ ...args, reuseOnly: true }), /REUSE_ONLY_DOWNLOAD_NOT_FOUND/); assert.equal(calls, 0);
});
test('audit: inconsistent nested/fallback IDs or numeric/domain game fail closed', async t => {
  for (const info of [ { nexus: { ids: { gameId: 'cyberpunk2077', modId: 42, fileId: 43 } }, modId: 99 },
    { nexus: { ids: { gameId: 'cyberpunk2077', modId: 42, fileId: 43 } }, meta: { gameId: 1704 } } ]) {
    const f = await fixture(t); const args = await pinned(f, { modInfo: info }); let calls = 0;
    f.api.ext.nexusDownload = async () => { calls++; throw Error('NETWORK_WOULD_BE_CALLED'); };
    await assert.rejects(f.ops.download_nexus(args), /AMBIGUOUS_DOWNLOAD_IDENTITY/); assert.equal(calls, 0);
  }
});
test('audit: acquisition dedup is revalidated immediately before effect', async t => {
  let saved;
  const f = await fixture(t, async (file, state) => { if (file.endsWith('unresolved.json')) state.persistent.downloads.files.other = saved; });
  const args = await pinned(f); saved = f.state.persistent.downloads.files.d; delete f.state.persistent.downloads.files.d;
  let calls = 0; f.api.ext.nexusDownload = async () => { calls++; throw Error('NETWORK_WOULD_BE_CALLED'); };
  await assert.rejects(f.ops.download_nexus(args), /DOWNLOAD_PREFLIGHT_CHANGED/); assert.equal(calls, 0);
});
test('audit: reconcile uses fallback IDs and refuses wrong game attribution', async t => {
  const f = await fixture(t); const args = await pinned(f, { modInfo: { modId: 42, fileId: 43 } });
  await f.ops.download_nexus(args);
  f.state.persistent.downloads.files.wrong = { game: ['skyrimse'], state: 'finished', modInfo: { nexus: { ids: { gameId: 'skyrimspecialedition', modId: 42, fileId: 43 } } } };
  const result = await f.ops.reconcile_operation({ requestId: args.requestId }); assert.deepEqual(result.download.map(d => d.id), ['d']);
});
test('audit: foreign, scalar, unsuccessful and conflicting receipts never verify completion', async t => {
  for (const corrupt of ['foreign', 'scalar', 'unsuccessful', 'conflict', 'truncated']) {
    const f = await fixture(t); await f.ops.set_mods_enabled({ ...f.args, modIds: ['m'], enabled: true });
    const file = path.join(f.dir, 'receipts', f.args.requestId + '.completion.json'); const good = JSON.parse(await fs.readFile(file));
    if (corrupt === 'conflict') await fs.writeFile(path.join(f.dir, 'receipts', f.args.requestId + '.failed.json'), JSON.stringify({ ...good, operationCompleted: false }));
    else await fs.writeFile(file, corrupt === 'truncated' ? '{' : JSON.stringify(corrupt === 'scalar' ? true : { ...good,
      ...(corrupt === 'foreign' ? { requestId: 'different-request' } : { operationCompleted: false }) }));
    const result = await f.ops.reconcile_operation({ requestId: f.args.requestId }); assert.equal(result.terminalOperationVerified, false, corrupt);
  }
});
test('audit: malformed UTF-8 in an otherwise matching receipt cannot verify completion', async t => {
  const f = await fixture(t);
  await f.ops.set_mods_enabled({ ...f.args, modIds: ['m'], enabled: true });
  const file = path.join(f.dir, 'receipts', f.args.requestId + '.attempt.json');
  const bytes = await fs.readFile(file);
  const field = Buffer.from('"gamePath":"');
  const start = bytes.indexOf(field);
  assert.ok(start >= 0);
  const end = bytes.indexOf(34, start + field.length);
  assert.ok(end > start + field.length);
  bytes[end - 1] = 0xff;
  await fs.writeFile(file, bytes);
  const result = await f.ops.reconcile_operation({requestId: f.args.requestId});
  assert.equal(result.terminalOperationVerified, false);
  assert.equal(result.attempt, null);
  assert.ok(result.receiptIssues.includes('INVALID_RECEIPT'));
});

test('audit: failed completion fsync never publishes a completion', async t => {
  const f = await fixture(t, async file => { if (file.includes('.completion.json')) throw Error('SYNTHETIC_FSYNC_FAILURE'); });
  await assert.rejects(f.ops.set_mods_enabled({ ...f.args, modIds: ['m'], enabled: true }));
  await assert.rejects(fs.access(path.join(f.dir, 'receipts', f.args.requestId + '.completion.json')));
  const result = await f.ops.reconcile_operation({ requestId: f.args.requestId }); assert.equal(result.terminalOperationVerified, false);
});
test('audit: secret property names fail closed', () => {
  const api = { getState: () => ({ confidential: { apiKey: 'synthetic-secret' } }) };
  assert.throws(() => guard.safe({ nested: { 'synthetic-secret': 'display' } }, api), /PROPERTY_KEY_NOT_CURATED/);
});
test('audit: changed enabled/path scope invalidates conflict scan', async t => {
  const f = await fixture(t); f.state.persistent.profiles.p.modState.m = { enabled: true }; await fs.mkdir(path.join(f.dir, 'm'));
  const monitored = { ...fs, opendir: async (...args) => { const h = await fs.opendir(...args); f.state.persistent.profiles.p.modState.new = { enabled: true };
    f.state.persistent.mods.cyberpunk2077.new = { state: 'installed', installationPath: 'new' }; return h; } };
  const module = { exports: {} }; vm.runInThisContext('(function(require,module,exports){' + await fs.readFile(new URL('./inspection.cjs', import.meta.url), 'utf8') + '\n})')(
    id => id === 'node:fs/promises' ? monitored : require(id), module, module.exports);
  await assert.rejects(module.exports.conflicts(f.api, f.selectors, {}), /STALE_SCAN_SCOPE/);
});
async function server(t, options = {}) {
  const upstream = createRequire(process.env.VORTEX_ADAPTER_TEST_VENDOR
    || path.join(paths.build, 'upstream/package.json'));
  const f = await fixture(t);
  f.state.session = { mods: { changes: [{ filePath: path.join(f.dir, 'file'), source: 'm', extra: { private: 'not-curated' } }] } };
  const control = { listExternalChanges: () => f.state.session.mods.changes };
  const module = { exports: {} }; vm.runInThisContext('(function(require,module,exports){' + await fs.readFile(new URL('./extension.cjs', import.meta.url), 'utf8') + '\n})')(
    id => id === '@nexusmods/vortex-api' ? { actions: {}, selectors: f.selectors, util: {}, log: () => {} } : id === './vortexControl' ? control
      // HTTP-only fixture has no native UI epoch; wizard behavior is tested separately.
      : id === './collection-wizard-controller.cjs' ? {getCollectionWizardController: () => ({
        readiness: async () => { throw Error('COLLECTION_WIZARD_CONTROLLER_UNAVAILABLE'); },
      })} : id === './collection-dialog-controller.cjs' ? {createCollectionDialogController: () => ({readiness:async()=>({status:'held',sourceAdmitted:false})})}
      : id === './collection-update-prompt.cjs' ? {getCollectionUpdatePromptController: () => ({readiness:async()=>({status:'held',sourceAdmitted:false})})}
      : id.startsWith('./') ? require(id) : upstream(id), module, module.exports);
  const listener = module.exports.start(f.api, 0, { tokenProvider: async () => '7'.repeat(64), ...options });
  try { await waitForServerListening(listener); }
  catch (error) {
    try { await closeOwnedTestServer(listener); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'AUDIT_SERVER_START_CLEANUP_FAILED', {cause: error}); }
    throw error;
  }
  const endpoint = `http://127.0.0.1:${listener.address().port}/mcp`, headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + '7'.repeat(64) };
  return { listener, endpoint, headers, state: f.state };
}
const HTTP_PHASE_MS = 5000;
async function closeServer(listener) {
  await closeOwnedTestServer(listener, {timeoutMs: HTTP_PHASE_MS});
}
async function fetchText(s, body, phase) {
  const signal = AbortSignal.timeout(HTTP_PHASE_MS);
  try {
    const response = await fetch(s.endpoint, { method: 'POST', headers: s.headers, body, signal });
    return { status: response.status, text: await response.text() };
  } catch (error) { throw new Error(`AUDIT_${phase}_${signal.aborted ? 'TIMEOUT' : 'FAILED'}`, { cause: error }); }
}
async function chunkedStatus(s, body) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, status) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (error) { req.destroy(); reject(error); } else resolve(status);
    };
    const req = http.request(s.endpoint, { method: 'POST', headers: { ...s.headers, 'transfer-encoding': 'chunked' } }, res => {
      res.on('error', error => finish(new Error('AUDIT_CHUNKED_RESPONSE_FAILED', { cause: error })));
      res.on('aborted', () => finish(new Error('AUDIT_CHUNKED_RESPONSE_ABORTED')));
      res.on('close', () => { if (!res.complete) finish(new Error('AUDIT_CHUNKED_RESPONSE_INCOMPLETE')); });
      res.on('end', () => finish(null, res.statusCode)); res.resume();
    });
    const timer = setTimeout(() => finish(new Error('AUDIT_CHUNKED_RESPONSE_TIMEOUT')), HTTP_PHASE_MS);
    req.on('error', error => finish(new Error('AUDIT_CHUNKED_REQUEST_FAILED', { cause: error })));
    req.end(body);
  });
}
test('audit: HTTP preparse byte/batch limits and explicit external-change projection', async t => {
  const s = await server(t); try {
    const big = await fetchText(s, ' '.repeat(1024 * 1024 + 1), 'OVERSIZED_BODY'); assert.equal(big.status, 413);
    const batch = await fetchText(s, JSON.stringify(Array.from({ length: 17 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/list' }))), 'OVERSIZED_BATCH'); assert.equal(batch.status, 413);
    const result = await fetchText(s, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_external_changes', arguments: {} } }), 'EXTERNAL_CHANGES');
    assert.ok(!result.text.includes('not-curated'));
  } finally { await closeServer(s.listener); }
});
function diagnosisSession() {
  const member = (status, type, extra = {}) => ({status, type, ...extra});
  return {gameId: 'cyberpunk2077', profileId: 'p', collectionId: 'collection-r14', sessionId: 'active-install',
    totalRequired: 5, totalOptional: 2, installedCount: 2, downloadedCount: 6, stalled: true,
    mods: {
      failed: member('failed', 'requires', {rule: {type: 'requires', extra: {name: 'Missing Framework', private: 'hidden-rule'},
        reference: {repo: {repository: 'nexus', gameId: 'cyberpunk2077', modId: '42', fileId: 77}}}}),
      installing: member('installing', 'requires'),
      downloaded: member('downloaded', 'requires'),
      disabled: member('installed', 'requires', {modId: 'm'}),
      wrongOwner: member('installed', 'requires', {modId: 'missing'}),
      recommended: member('ignored', 'recommends'),
      optionalFailed: member('failed', 'recommends'),
    }};
}

test('private collection diagnosis identifies the exact reviewed archive mismatch before Done', async t => {
  const f = await fixture(t);
  const raw = {...diagnosisSession(), totalRequired: 1, totalOptional: 0, installedCount: 1,
    mods: {requires_myTag: {status:'installed', type:'requires', modId:'m'}}};
  f.state.session = {collections: {activeSession: raw}, notifications: {dialogs: []}};
  f.state.persistent.mods.cyberpunk2077.m.archiveId = 'historical-archive';
  f.state.persistent.profiles.p.modState.m = {enabled: true};
  const review = {};
  const binding = {requestId:'private-start', committed:true, matchesActiveSession: active => active === raw,
    prepared:{review}, plan:{bindings:[{tag:'myTag', downloadId:'planned-archive'}]}};
  const diagnose = () => inspection.diagnoseCollectionInstall(f.api, f.selectors,
    {gameId:'cyberpunk2077',profileId:'p'}, null, binding);
  const first = diagnose();
  assert.equal(first.next.reason, 'private_archive_bindings_need_review');
  assert.equal(first.privateReview.postprocessRequired, false);
  assert.deepEqual(first.privateReview.archiveMismatches, [{
    tag:'myTag', installedModId:'m', expectedArchiveId:'planned-archive', actualArchiveId:'historical-archive',
  }]);
  assert.equal(first.installationCompleted, false);
  review.reusedOwners = [{tag:'myTag', modId:'m', archiveId:'historical-archive'}];
  assert.equal(diagnose().privateReview.archiveMismatchCount, 0);
  binding.prepared.variantMigration = {ownerIds:['old-owner']};
  assert.equal(diagnose().privateReview.postprocessRequired, true);
  assert.equal(diagnose().privateReview.postprocessVerified, false);
  f.state.session.collections.activeSession = structuredClone(raw);
  assert.equal(diagnose().privateReview, undefined);
});

test('collection diagnosis serves bounded native member and dialog metadata over authenticated MCP', async t => {
  const s = await server(t);
  try {
    s.state.session.collections = {activeSession: diagnosisSession()};
    s.state.session.notifications = {dialogs: [{title: 'Updating may break dependencies',
      content: {message: 'hidden-dialog-text', input: [{value: 'hidden-input'}]}}]};
    s.state.persistent.profiles.p.modState.m = {enabled: false};
    const before = structuredClone(s.state);
    async function read(args = {}) {
      const result = await fetchText(s, JSON.stringify({jsonrpc:'2.0', id: 1, method: 'tools/call',
        params: {name:'diagnose_collection_install', arguments:{gameId:'cyberpunk2077',profileId:'p',...args}}}), 'DIAGNOSIS');
      assert.equal(result.status, 200);
      assert.doesNotMatch(result.text, /hidden-(?:dialog-text|input|rule)/);
      const payload = result.text.split(/\r?\n/).find(line => line.startsWith('data: '));
      return JSON.parse(payload ? payload.slice(6) : result.text).result;
    }
    const result = await read({collectionModId: 'collection-r14', limit: 3});
    assert.notEqual(result.isError, true);
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.memberCounts, {installed: 2, failed: 2, ignored: 1, pending: 2, total: 7});
    assert.deepEqual(data.issues.map(row => row.issue), ['failed', 'required_owner_unverified', 'required_disabled']);
    assert.equal(data.issues[0].label, 'Missing Framework');
    assert.deepEqual(data.issues[0].nexus, {nexusModId:42, nexusFileId:77});
    assert.equal(data.requiredIssueCount, 5);
    assert.equal(data.issueCount, 6);
    assert.equal(data.issuesTruncated, true);
    assert.deepEqual(data.dialogQueue, {count: 1, frontTitle: 'Updating may break dependencies'});
    assert.deepEqual(data.next.readTools, ['read_collection_dialog', 'read_native_dialog']);
    assert.equal(data.nativeEffects, false);
    assert.equal(data.installationCompleted, false);
    assert.equal(data.diskDeploymentVerified, false);
    assert.deepEqual(s.state, before);
    assert.equal((await read({limit: 101})).isError, true);
    assert.equal((await read({profileId: 'other'})).isError, true);
    const wrong = JSON.parse((await read({collectionModId:'other'})).content[0].text);
    assert.equal(wrong.next.reason, 'collection_mismatch');
    assert.equal('issues' in wrong || 'dialogQueue' in wrong, false);
  } finally { await closeServer(s.listener); }
});

test('collection diagnosis separates idle, malformed, stalled and exact Done observations', async t => {
  const f = await fixture(t);
  const marker = '#install-finished-dialog';
  const document = {documentElement: {}, querySelector: selector => selector === marker ? {} : null,
    defaultView: {MutationObserver: function () {}}};
  const diagnose = () => inspection.diagnoseCollectionInstall(f.api, f.selectors,
    {gameId:'cyberpunk2077',profileId:'p'}, document);
  const raw = diagnosisSession();
  f.state.session = {collections: {}, notifications: {dialogs: []}};
  assert.equal(diagnose().status, 'idle');
  assert.equal(diagnose().installationCompleted, false);
  f.state.session.collections.activeSession = raw;
  raw.totalRequired++;
  assert.equal(diagnose().next.reason, 'member_metadata_unavailable');
  raw.totalRequired = 1025;
  assert.equal(diagnose().next.reason, 'member_inventory_limit_or_unknown');
  raw.totalRequired = 1;
  raw.totalOptional = 0;
  raw.mods = {pending: raw.mods.installing};
  assert.equal(diagnose().next.reason, 'native_stall_observed');
  raw.mods = {required: {status:'installed',type:'requires',modId:'m'}};
  f.state.persistent.profiles.p.modState.m = {enabled: true};
  assert.equal(diagnose().next.reason, 'done_prompt_observed');
  delete f.state.session.notifications;
  assert.equal(diagnose().dialogQueue.count, null);
  assert.notEqual(diagnose().next.reason, 'done_prompt_observed');
  raw.profileId = 'other';
  assert.equal(diagnose().next.reason, 'session_unavailable');
});

test('audit: process-wide ingress concurrency and abort release', async t => {
  const a = await server(t), requests = [];
  let b;
  try {
    b = await server(t);
    for (let i = 0; i < 16; i++) requests.push(http.request(a.endpoint, { method: 'POST', headers: { ...a.headers, 'transfer-encoding': 'chunked' } }));
    for (const req of requests) { req.on('error', () => {}); req.flushHeaders(); req.write('{'); }
    const until = Date.now() + 3000;
    while (require('./http-ingress.cjs').activity().requests < 16 && Date.now() < until) await new Promise(r => setTimeout(r, 10));
    assert.equal(require('./http-ingress.cjs').activity().requests, 16);
    const overloaded = await fetchText(b, '{}', 'CONCURRENCY_OVERLOAD'); assert.equal(overloaded.status, 503);
    for (const req of requests) req.destroy(); await new Promise(r => setTimeout(r, 100));
    const released = await fetchText(b, '{bad', 'CONCURRENCY_RELEASE'); assert.equal(released.status, 400);
  } finally {
    for (const req of requests) req.destroy();
    await Promise.all([closeServer(a.listener), ...(b ? [closeServer(b.listener)] : [])]);
  }
});
test('audit: initialization grace allows a delayed record, then disappearance settles', async t => {
  const f = await fixture(t); const args = await pinned(f); const record = f.state.persistent.downloads.files.d; delete f.state.persistent.downloads.files.d;
  f.api.ext.nexusDownload = async () => { setTimeout(() => { f.state.persistent.downloads.files.d = record; }, 5); return 'd'; };
  assert.equal((await f.ops.download_nexus(args)).reused, false);
  const g = await fixture(t); const next = await pinned(g); delete g.state.persistent.downloads.files.d;
  g.api.ext.nexusDownload = async () => { g.state.persistent.downloads.files.d = { state: 'started' }; setTimeout(() => { delete g.state.persistent.downloads.files.d; }, 5); return 'd'; };
  await assert.rejects(g.ops.download_nexus(next), /DOWNLOAD_RECORD_MISSING/);
});
test('audit: missing native download record expires even when wall time stops', {timeout: 4000}, async t => {
  const f = await fixture(t);
  const args = await pinned(f);
  delete f.state.persistent.downloads.files.d;
  f.api.ext.nexusDownload = async () => 'd';
  const originalNow = Date.now, rescue = setTimeout(f.abort, 1000);
  try {
    Date.now = () => 0;
    await assert.rejects(f.ops.download_nexus(args), /DOWNLOAD_RECORD_MISSING/);
  } finally {
    clearTimeout(rescue);
    Date.now = originalNow;
  }
  await fs.access(path.join(f.dir, 'receipts/unresolved.json'));
});

test('audit: numeric/domain consistency, unavailable catalogue and shared-domain ambiguity', () => {
  const { resolveDownload, matchingDownloads, catalogSnapshot } = require('./download-identity.cjs');
  const selectors = { knownGames: () => [{ id: 'cyberpunk2077' }, { id: 'skyrimse' }, { id: 'skyrimvr' }] };
  const record = { modInfo: { nexus: { ids: { gameId: 'cyberpunk2077', modId: '42', fileId: '43' } }, meta: { gameId: '3333' } } };
  const catalog = () => [{ id: 3333, domain_name: 'cyberpunk2077' }];
  assert.equal(resolveDownload(record, {}, selectors, catalogSnapshot(catalog)).complete, true);
  assert.equal(resolveDownload(record, {}, selectors).ambiguous, true);
  const imported = structuredClone(record);
  imported.game = ['cyberpunk2077'];
  imported.modInfo.meta.gameId = 'cyberpunk2077';
  assert.equal(resolveDownload(imported, {}, selectors).complete, true);
  imported.modInfo.meta.gameId = 'skyrimspecialedition';
  assert.equal(resolveDownload(imported, {}, selectors).ambiguous, true);
  assert.equal(resolveDownload({modInfo:{modId:42,fileId:43,meta:{gameId:'cyberpunk2077'}}}, {}, selectors).ambiguous, true);
  assert.equal(resolveDownload({ modInfo: { nexus: { ids: { gameId: 'skyrimspecialedition', modId: 42, fileId: 43 } } } }, {}, selectors).complete, false);
  assert.throws(() => matchingDownloads({ old: { game: ['skyrimse'], modInfo: { nexus: { ids: { gameId: 'skyrimspecialedition', modId: 42, fileId: 43 } } } } },
    { gameId: 'skyrimvr', nexusModId: 42, nexusFileId: 43 }, {}, selectors), /AMBIGUOUS_DOWNLOAD_IDENTITY/);
});
test('audit: curated downloads tolerate missing game and expose only verified IDs', async t => {
  const f = await fixture(t); await pinned(f, { game: undefined });
  const result = inspection.listDownloads(f.api, f.selectors, { states: ['finished'], limit: 100 }, f.options.catalog);
  assert.equal(result.length, 1); assert.equal(result[0].nexusModId, 42); assert.equal(result[0].nexusFileId, 43); assert.equal(result[0].identityVerified, true);
  assert.equal(Object.hasOwn(result[0], 'modInfo'), false);
});
test('audit: malformed Windows process output fails closed', async () => {
  const module = { exports: {} };
  vm.runInNewContext('(function(require,module,exports){' + await fs.readFile(new URL('./guard.cjs', import.meta.url), 'utf8') + '\n})', { process: { platform: 'win32', env: {SystemRoot: 'C:\\Windows'} }, Buffer })(
    id => id === 'node:child_process' ? { spawnSync: () => ({status: 0, stderr: '', stdout: 'INFO: Unable to enumerate processes'}) } : require(id), module, module.exports);
  assert.throws(() => module.exports.stopped({}, 'cyberpunk2077'), /PROCESS_LIST_UNVERIFIABLE/);
});
test('audit: chunked oversized body and invalid batch cannot bypass ingress limits', async t => {
  const s = await server(t); try {
    const status = await chunkedStatus(s, Buffer.alloc(1024 * 1024 + 1, 32)); assert.equal(status, 413);
    const empty = await fetchText(s, '[]', 'EMPTY_BATCH'); assert.equal(empty.status, 413);
  } finally { await closeServer(s.listener); }
});
test('audit: receipt publication is no-overwrite and pending crash phases are inconclusive', async t => {
  const f = await fixture(t); const args = { ...f.args, modIds: ['m'], enabled: true }; await f.ops.set_mods_enabled(args);
  const final = path.join(f.dir, 'receipts', args.requestId + '.completion.json'); const original = await fs.readFile(final);
  await assert.rejects(guard.commitCompletion(final, { bad: true }), /EEXIST/); assert.deepEqual(await fs.readFile(final), original);
  const reconciled = await f.ops.reconcile_operation({ requestId: args.requestId }); assert.equal(reconciled.terminalOperationVerified, false);
  assert.ok(reconciled.receiptIssues.includes('INCOMPLETE_COMPLETION_COMMIT'));
});
test('audit: completion is published in the same renderer turn as the final flag proof', async t => {
  const f = await fixture(t);
  const final = path.join(f.dir, 'enable.completion.json');
  const flags = f.state.persistent.profiles.p.modState;
  flags.m = { enabled: true };
  const link = fs.link;
  t.mock.method(fs, 'link', async (...args) => {
    // Model an async filesystem link that has been queued but has not run yet.
    await Promise.resolve();
    return link(...args);
  });
  await guard.commitCompletion(final, { enabledFlagsVerified: true }, () => {
    assert.equal(flags.m.enabled, true);
    queueMicrotask(() => { flags.m = { enabled: false }; });
  }, () => {
    assert.equal(disk.existsSync(final), true);
    assert.equal(flags.m.enabled, true);
  });
  assert.equal(flags.m.enabled, false);
});
for (const timing of ['before', 'after']) test('ordinary flags: a backwards wall-clock correction ' + timing
  + ' the stock stamp preserves the exact completion receipt', async t => {
  const f = await fixture(t);
  seedFlagBatch(f);
  const attemptTime = Date.parse('2026-11-28T13:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: attemptTime });
  let monotonic = 100;
  t.mock.method(performance, 'now', () => monotonic);
  const setModsEnabled = f.actions.setModsEnabled;
  f.actions.setModsEnabled = async (...args) => {
    // Both samples lie on a boundary of the 1.2 ms operation, rounded up.
    t.mock.timers.setTime(attemptTime + (timing === 'before' ? -1000 : 2));
    await setModsEnabled(...args);
    monotonic += 1.2;
    t.mock.timers.setTime(attemptTime - 998);
  };
  const args = { ...f.args, modIds: ['m'], enabled: true };
  const result = await f.ops.set_mods_enabled(args);

  assert.equal(f.calls(), 1);
  assert.equal(result.enabledFlagsVerified, true);
  const receipts = await f.ops.reconcile_operation({ requestId: args.requestId });
  assert.equal(receipts.failure, null);
  assert.equal(receipts.interlock, null);
  assert.equal(receipts.terminalOperationVerified, true);
  assert.equal(receipts.attempt.at, new Date(attemptTime).toISOString());
  assert.equal(receipts.completion.at, receipts.attempt.at);
  assert.deepEqual(receipts.receiptIssues, []);
});
for (const enabled of [true, false]) test('ordinary flags: require a current directional stamp on 2.12 for '
  + (enabled ? 'enable' : 'disable'), async t => {
  const start = Date.parse('2026-11-28T13:00:00.000Z');
  const key = enabled ? 'enabledTime' : 'disabledTime';
  const opposite = enabled ? 'disabledTime' : 'enabledTime';
  t.mock.timers.enable({apis: ['Date'], now: start});
  let monotonic = 100;
  t.mock.method(performance, 'now', () => monotonic);
  for (const [mode, endOffset, stampOffset, ok] of [
    ['same millisecond', 0, 0, true], ['missing', 0, undefined, false], ['stale unchanged', 0, -60000, false],
    ['before start', 2, -1, false], ['after end', 2, 3, false],
    ['gap', -998, -500, false], ['outside start edge', -998, 3, false], ['outside end edge', -998, -1001, false],
    ['forward gap', 10000, 5000, false], ['forward start', 10000, 1, true], ['forward end', 10000, 9999, true],
  ]) {
    const f = await fixture(t);
    t.mock.timers.setTime(start);
    f.state.app = {appVersion: '2.12.0'};
    const flags = f.state.persistent.profiles.p.modState;
    flags.m = {enabled: !enabled, [opposite]: start - 100};
    if (mode === 'same millisecond' || mode === 'stale unchanged') flags.m[key] = start + stampOffset;
    f.actions.setModsEnabled = async () => {
      flags.m = {...flags.m, enabled};
      if (stampOffset !== undefined) flags.m[key] = start + stampOffset;
      monotonic += 1.2;
      t.mock.timers.setTime(start + endOffset);
    };
    const args = {...f.args, modIds: ['m'], enabled};
    const result = f.ops.set_mods_enabled(args);
    if (ok) assert.equal((await result).enabledFlagsVerified, true, mode);
    else await assert.rejects(result, /ENABLED_FLAGS_UNVERIFIED/, mode);
    const receipts = await f.ops.reconcile_operation({requestId: args.requestId});
    assert.equal(receipts.terminalOperationVerified, ok, mode);
    assert.equal(receipts.interlock?.requestId, ok ? undefined : args.requestId, mode);
    if (!ok) assert.equal(receipts.failure.effectsMayHaveOccurred, true, mode);
  }
});
test('ordinary flags: preserve legacy writes without a stamp, refuse a live version change', async t => {
  const legacy = await fixture(t);
  legacy.state.app = {appVersion: '2.11.0'};
  const result = await legacy.ops.set_mods_enabled({...legacy.args, modIds: ['m'], enabled: true});
  assert.equal(result.enabledFlagsVerified, true);
  const f = await fixture(t, async (file, state) => {
    if (file.endsWith('unresolved.json')) state.app.appVersion = '2.11.0';
  });
  seedFlagBatch(f);
  await assert.rejects(f.ops.set_mods_enabled({...f.args, modIds: ['m'], enabled: true}), /STALE_ACTIVE_CONTEXT/);
  assert.equal(f.calls(), 0);
});
test('ordinary flags: mutating the caller list cannot redirect the receipt during the wait', async t => {
  const f = await fixture(t);
  const args = {...f.args, modIds: ['m'], enabled: true};
  const pending = f.ops.set_mods_enabled(args);
  args.modIds[0] = 'other';
  const result = await pending;
  assert.equal(f.state.persistent.profiles.p.modState.m.enabled, true);
  assert.deepEqual(result.modIds, ['m']);
  const receipt = await f.ops.reconcile_operation({requestId: f.args.requestId});
  assert.equal(receipt.terminalOperationVerified, true);
  assert.deepEqual(receipt.attempt.parameters.modIds, ['m']);
  assert.deepEqual(receipt.completion.modIds, ['m']);
});
test('audit: repeated mod IDs produce one native enable while preserving the exact receipt', async t => {
  const f = await fixture(t), batches = [];
  const nativeEnable = f.actions.setModsEnabled;
  f.actions.setModsEnabled = async (api, profileId, modIds, enabled, options) => {
    batches.push(modIds);
    await nativeEnable(api, profileId, modIds, enabled, options);
  };
  const args = { ...f.args, modIds: ['m', 'm'], enabled: true };
  const result = await f.ops.set_mods_enabled(args);
  assert.deepEqual(batches, [['m']]);
  assert.deepEqual(result.modIds, args.modIds);
  const receipt = await f.ops.reconcile_operation({ requestId: args.requestId });
  assert.equal(receipt.terminalOperationVerified, true);
  assert.deepEqual(receipt.attempt.parameters.modIds, args.modIds);
  assert.deepEqual(receipt.completion.modIds, args.modIds);
});
test('audit: a disable flag is only observed for an installed mod in the recorded profile', async t => {
  const f = await fixture(t);
  f.actions.setModsEnabled = async () => {
    f.state.persistent.profiles.p.modState.m = { enabled: false };
  };
  const args = { ...f.args, modIds: ['m'], enabled: false };
  await f.ops.set_mods_enabled(args);
  const read = async () => (await f.ops.reconcile_operation({ requestId: args.requestId })).enabledFlags[0];
  assert.equal((await read()).requestedFlagObserved, true);

  const profile = f.state.persistent.profiles.p;
  delete f.state.persistent.profiles.p;
  assert.equal((await read()).requestedFlagObserved, false);
  f.state.persistent.profiles.p = { ...profile, gameId: 'skyrimse' };
  assert.equal((await read()).requestedFlagObserved, false);
  f.state.persistent.profiles.p = profile;
  f.state.persistent.mods.cyberpunk2077.m.state = 'downloaded';
  assert.equal((await read()).requestedFlagObserved, false);
});
test('audit: guard rejects malformed enable flags before dispatch', async t => {
  for (const invalid of [{enabled: 'true'}, {}, null]) {
    const f = await fixture(t);
    f.state.persistent.profiles.p.modState.m = invalid;
    const args = {...f.args, modIds: ['m'], enabled: false};
    await assert.rejects(f.ops.set_mods_enabled(args), /ENABLED_FLAGS_UNVERIFIED/);
    const observed = await f.ops.reconcile_operation({requestId: args.requestId});
    assert.equal(f.calls(), 0);
    assert.equal(observed.completion, null);
    assert.equal(observed.failure.effectsMayHaveOccurred, false);
    assert.equal(observed.interlock, null);
    assert.equal(observed.enabledFlags[0].enabled, null);
    assert.equal(observed.enabledFlags[0].requestedFlagObserved, false);
  }
});

test('audit: guard retains the interlock if disable readback becomes malformed', async t => {
  const f = await fixture(t);
  f.state.persistent.profiles.p.modState.m = {enabled: true};
  f.actions.setModsEnabled = async () => {
    f.state.persistent.profiles.p.modState.m = {enabled: 'false'};
  };
  const args = {...f.args, modIds: ['m'], enabled: false};
  await assert.rejects(f.ops.set_mods_enabled(args), /ENABLED_FLAGS_UNVERIFIED/);
  const observed = await f.ops.reconcile_operation({requestId: args.requestId});
  assert.equal(observed.completion, null);
  assert.equal(observed.failure.effectsMayHaveOccurred, true);
  assert.equal(observed.interlock.requestId, args.requestId);
  assert.equal(observed.enabledFlags[0].enabled, null);
  assert.equal(observed.enabledFlags[0].requestedFlagObserved, false);
});

test('audit: a failure receipt cannot predate its attempt', async t => {
  const f = await fixture(t);
  f.actions.setModsEnabled = async () => { throw Error('WRITE_FAILED'); };
  const args = {...f.args, modIds: ['m'], enabled: true};
  await assert.rejects(f.ops.set_mods_enabled(args), /WRITE_FAILED/);
  const observed = await f.ops.reconcile_operation({requestId: args.requestId});
  assert.equal(observed.failure.errorCode, 'WRITE_FAILED');
  const failurePath = path.join(f.dir, 'receipts', args.requestId + '.failed.json');
  const earlier = new Date(Date.parse(observed.attempt.at) - 1).toISOString();
  await fs.writeFile(failurePath, JSON.stringify({...observed.failure, at: earlier}));
  const inconsistent = await f.ops.reconcile_operation({requestId: args.requestId});
  assert.equal(inconsistent.failure, null);
  assert.equal(inconsistent.adapterTerminalReceiptObserved, true);
  assert.deepEqual(inconsistent.receiptIssues, ['RECEIPT_SCHEMA_OR_IDENTITY_INVALID']);
});

test('audit: reconciliation inspects a request after a large unrelated receipt history', async t => {
  const f = await fixture(t);
  const args = {...f.args, modIds: ['m'], enabled: true};
  await f.ops.set_mods_enabled(args);
  const receiptDir = path.join(f.dir, 'receipts');
  const requestId = args.requestId;
  const final = path.join(receiptDir, requestId + '.completion.json');
  const read = guard.createOperations(f.api, f.actions, f.selectors, f.options).reconcile_operation;
  const openDir = fs.opendir;
  t.mock.method(fs, 'opendir', async (dir, options) => {
    const entries = await openDir(dir, options);
    return (async function* () {
      try {
        // Model the listing order of an accumulated receipt directory without creating thousands of files.
        for (let i = 0; i < 10001; i++) yield {name: 'older-request-' + i + '.completion.json'};
        yield* entries;
      } finally {
        try { await entries.close(); } catch (error) { if (error.code !== 'ERR_DIR_CLOSED') throw error; }
      }
    })();
  });
  const completed = await read({requestId});
  assert.equal(completed.terminalOperationVerified, true);
  assert.deepEqual(completed.receiptIssues, []);
  const unused = await read({requestId: 'unused-new-request'});
  assert.equal(unused.attempt, null);
  assert.deepEqual(unused.receiptIssues, []);

  // A fully written pending receipt linked to final still requires cleanup when found late in the listing.
  const pending = final + '.pending-7c6adf51-24f9-478b-bd01-665d0053850d';
  await fs.link(final, pending);
  const linked = await read({requestId});
  assert.equal(linked.completion?.requestId, requestId);
  assert.equal(linked.terminalOperationVerified, false);
  assert.deepEqual(linked.receiptIssues, ['INCOMPLETE_COMPLETION_COMMIT']);

  // If the final link was never published, pending is the only evidence of the incomplete commit.
  await fs.unlink(final);
  const incomplete = await read({requestId});
  assert.equal(incomplete.completion, null);
  assert.equal(incomplete.terminalOperationVerified, false);
  assert.deepEqual(incomplete.receiptIssues, ['INCOMPLETE_COMPLETION_COMMIT']);
});
test('audit: exhausted receipt scan budget never proves a clean history', async t => {
  const f = await fixture(t);
  const args = {...f.args, modIds: ['m'], enabled: true};
  await f.ops.set_mods_enabled(args);
  const read = guard.createOperations(f.api, f.actions, f.selectors, f.options).reconcile_operation;
  const {performance} = require('node:perf_hooks');
  const openDir = fs.opendir;
  let elapsed = 0, listingClosed = false;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(fs, 'opendir', async (dir, options) => {
    const entries = await openDir(dir, options);
    return (async function* () {
      try {
        yield {name: 'older-request.completion.json'};
        elapsed = 60_000;
        yield {name: 'another-request.completion.json'};
        yield* entries;
      } finally {
        await entries.close();
        listingClosed = true;
      }
    })();
  });
  const result = await read({requestId: args.requestId});
  assert.equal(result.completion?.requestId, args.requestId);
  assert.equal(result.terminalOperationVerified, false);
  assert.deepEqual(result.receiptIssues, ['RECEIPT_DIRECTORY_UNVERIFIABLE']);
  assert.equal(listingClosed, true);
});
test('audit: stalled auth and ingress timeout release process-wide admission', async t => {
  const s = await server(t, { tokenProvider: () => new Promise(() => {}), bodyTimeoutMs: 50 });
  try {
    const res = await fetchText(s, '{}', 'AUTH_DEADLINE'); assert.equal(res.status, 408);
    await new Promise(r => setTimeout(r, 10)); assert.equal(require('./http-ingress.cjs').activity().requests, 0);
  } finally { await closeServer(s.listener); }
});

test('audit: server cleanup closes an admitted unfinished upload', { timeout: 10000 }, async t => {
  const s = await server(t), req = http.request(s.endpoint, { method: 'POST', headers: { ...s.headers, 'transfer-encoding': 'chunked' } });
  req.on('error', () => {});
  const closed = new Promise(resolve => req.once('close', resolve));
  try {
    req.flushHeaders(); req.write('{');
    const until = Date.now() + 3000;
    while (require('./http-ingress.cjs').activity().requests === 0 && Date.now() < until) await new Promise(r => setTimeout(r, 10));
    assert.equal(require('./http-ingress.cjs').activity().requests, 1, 'unfinished upload must reach admission');
    await closeServer(s.listener);
    let timer;
    try { await Promise.race([closed, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('AUDIT_UPLOAD_CLOSE_TIMEOUT')), 1000); })]); }
    finally { clearTimeout(timer); }
    assert.equal(s.listener.listening, false); assert.equal(req.destroyed, true);
  } finally { req.destroy(); if (s.listener.listening) await closeServer(s.listener); }
});
