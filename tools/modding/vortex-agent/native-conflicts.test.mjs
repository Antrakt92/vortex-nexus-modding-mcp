import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { unresolvedConflicts, collectionHealth, conflicts, waitForCollectionActivity } = require('./inspection.cjs');
const { safe } = require('./serialization.cjs');

function fixture(count = 0) {
  const base = { id: 'base', state: 'installed', attributes: { name: 'Base', referenceTag: 'ncr-base', fileMD5: 'md5-base' } };
  const addon = { id: 'addon', state: 'installed', attributes: { name: 'Addon' }, rules: [{ type: 'after',
    reference: { tag: 'ncr-base', fileMD5: 'md5-base' }, extra: { fromCollection: 'old-revision' } }] };
  const overlap = { otherMod: { id: base.id, name: 'Base', referenceTag: 'ncr-base', fileMD5: 'md5-base' },
    files: ['example.reds'], suggestion: null };
  const state = { persistent: { profiles: { p: { gameId: 'game', modState: {
    base: { enabled: true }, addon: { enabled: true } } } }, mods: { game: { base, addon } } },
    session: { dependencies: { conflicts: { addon: [overlap] }, unsolvedConflictsCount: count, hasUnsolvedConflicts: count > 0 },
      collections: { activeSession: undefined } } };
  const calls = [];
  // Contract double, deliberately NOT a replacement implementation of Vortex's
  // matcher. It recognizes only these fixtures; production receives native util.
  const util = { renderModName: mod => mod.attributes.name, testModReference: (target, reference) => {
    calls.push({ target, reference });
    const lookup = target.attributes || target;
    return (reference.tag !== undefined && reference.tag === lookup.referenceTag)
      || (reference.fileMD5 !== undefined && reference.fileMD5 === lookup.fileMD5)
      || (reference.id !== undefined && reference.id === target.id);
  } };
  return { state, base, addon, overlap, calls, util, api: { getState: () => state },
    selectors: { activeGameId: () => 'game', activeProfileId: () => 'p' } };
}

test('raw staging scan refuses a pending switch before walking the outgoing profile', async () => {
  const f = fixture();
  f.state.settings = { profiles: { nextProfileId: 'other' } };
  const selectors = { ...f.selectors,
    installPathForGame: () => assert.fail('Pending switch should refuse before inspecting staging') };
  await assert.rejects(conflicts(f.api, selectors, {}), /STALE_SCAN_CONTEXT/);
});

test('raw staging scan refuses a result after the final context read exhausts the elapsed budget', async t => {
  const f = fixture();
  f.state.persistent.profiles.p.modState = {};
  let time = 0, reads = 0;
  t.mock.method(performance, 'now', () => time);
  f.api.getState = () => {
    if (++reads === 2) time = 10_000;
    return f.state;
  };
  const selectors = { ...f.selectors, installPathForGame: () => fs.realpathSync('.') };
  await assert.rejects(conflicts(f.api, selectors, {}), /CONFLICT_SCAN_LIMIT/);
});

test('tag/MD5 portable rule delegates to native predicate rather than ID-only lookup', () => {
  const f = fixture();
  assert.equal(f.addon.rules.some(r => r.reference.id === f.base.id || r.reference.idHint === f.base.id), false);
  assert.deepEqual(unresolvedConflicts(f.api, f.selectors, f.util), []);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].target, f.overlap.otherMod);
  assert.equal(f.calls[0].reference, f.addon.rules[0].reference);
  assert.equal(f.calls[0].reference.tag, 'ncr-base');
  assert.equal(f.calls[0].reference.fileMD5, 'md5-base');
});
test('reverse rule passes the complete installed source mod to native matcher', () => {
  const f = fixture(); f.addon.rules = [];
  f.base.rules = [{ type: 'before', reference: { id: 'addon' } }];
  assert.deepEqual(unresolvedConflicts(f.api, f.selectors, f.util), []);
  assert.equal(f.calls[0].target, f.addon);
});
test('positive native count returns complete compatible array with safe projection and deduplication', () => {
  const f = fixture(1); f.addon.rules = [];
  f.overlap.otherMod.password = 'never-copy'; f.overlap.otherMod.account = { private: true };
  f.state.session.dependencies.conflicts.base = [{ ...f.overlap, otherMod: { id: 'addon' } }];
  assert.deepEqual(unresolvedConflicts(f.api, f.selectors, f.util), [{ modId: 'addon', modName: 'Addon',
    otherModId: 'base', otherModName: 'Base', files: ['example.reds'], suggestion: null }]);
});
test('global fallback: native zero is authoritative even without a direct rule', () => {
  const f = fixture(); f.addon.rules = [];
  assert.deepEqual(unresolvedConflicts(f.api, f.selectors, f.util), []);
});
test('global fallback cannot silently emit partial or stale conflicting details', () => {
  const f = fixture(1); f.addon.rules = [];
  f.state.persistent.mods.game.third = { id: 'third', state: 'installed' };
  f.state.persistent.profiles.p.modState.third = { enabled: true };
  f.state.session.dependencies.conflicts.addon.push({ ...f.overlap, otherMod: { id: 'third' } });
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_DETAILS_UNAVAILABLE/);
  f.state.session.dependencies.conflicts.addon = [];
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_DETAILS_UNAVAILABLE/);
});
test('same-game profile switches do not relabel a settled old pair as a current conflict', () => {
  const f = fixture(1); f.addon.rules = [];
  f.state.persistent.profiles.next = { gameId: 'game', modState: { base: { enabled: true }, addon: { enabled: false } } };
  const selectors = { ...f.selectors, activeProfileId: () => 'next' };
  f.state.settings = { profiles: { nextProfileId: 'next' } };
  assert.throws(() => unresolvedConflicts(f.api, selectors, f.util), /NATIVE_CONFLICT_DETAILS_UNAVAILABLE/);
  const health = collectionHealth(f.api, selectors);
  assert.equal(health.nativeConflicts.count, 1);
  assert.equal(health.recalculationVerified, false);
});

test('native conflict details refuse before a queued profile switch settles', () => {
  const f = fixture(1); f.addon.rules = [];
  f.state.settings = { profiles: { nextProfileId: 'next' } };
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_CONTEXT_UNSETTLED/);
  assert.equal(f.calls.length, 0);
});

test('native pair endpoints must still be installed and enabled before zero or positive details', () => {
  for (const count of [0, 1]) {
    const f = fixture(count); f.addon.rules = [];
    f.base.state = 'installing';
    assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_DETAILS_UNAVAILABLE/);
    delete f.state.persistent.mods.game.base;
    assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_DETAILS_UNAVAILABLE/);
  }
});

test('filename reference budget includes mirrored rows before cloning the complete successful pair', () => {
  const f = fixture(1); f.addon.rules = [];
  const files = Array.from({length: 25_000}, (_, i) => `r6/scripts/mod-${i}.reds`);
  f.overlap.files = files;
  f.state.session.dependencies.conflicts.base = [{ ...f.overlap, otherMod: { id: 'addon' } }];
  const [result] = unresolvedConflicts(f.api, f.selectors, f.util);
  assert.notEqual(result.files, files);
  assert.deepEqual(result.files, files);
  files.push('r6/scripts/extra.reds');
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_READ_LIMIT/);
});

test('aggregated UTF-8 filename bytes stay bounded even for native zero', () => {
  const f = fixture(0);
  const file = 'é'.repeat(128);
  const files = Array(16_384).fill(file);
  f.overlap.files = files;
  assert.deepEqual(unresolvedConflicts(f.api, f.selectors, f.util), []);
  files.push('a');
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_READ_LIMIT/);
});

test('conflict rule scan bounds both directions and counts irrelevant rules', () => {
  const f = fixture(1);
  let matcherCalls = 0;
  f.util.testModReference = () => { matcherCalls++; return false; };
  const rule = {type: 'after', reference: {id: 'unrelated'}};
  f.addon.rules = Array(199_999).fill(rule);
  f.base.rules = [{type: 'requires'}, rule];
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_READ_LIMIT/);
  assert.equal(matcherCalls, 199_999);
  f.addon.rules = [{type: 'requires'}, rule];
  f.base.rules = [{type: 'requires'}, rule];
  assert.equal(unresolvedConflicts(f.api, f.selectors, f.util).length, 1);
});

test('conflict rule matching requires a boolean and sanitizes failures', () => {
  const f = fixture(1);
  for (const value of [undefined, null, '', 0, 'true', {}]) {
    f.util.testModReference = () => value;
    assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_MATCHER_INVALID/);
  }
  f.util.testModReference = () => { throw Error('private native diagnostic'); };
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util),
    error => error.message === 'NATIVE_CONFLICT_MATCHER_FAILED');
});

test('raw conflict map groups and row counts remain bounded even without new pairs', () => {
  const f = fixture(0);
  f.state.session.dependencies.conflicts = Object.fromEntries(Array.from({length: 20_000}, (_, i) => [`mod-${i}`, []]));
  assert.deepEqual(unresolvedConflicts(f.api, f.selectors, f.util), []);
  f.state.session.dependencies.conflicts.extra = [];
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_READ_LIMIT/);
  f.state.session.dependencies.conflicts = { addon: Array(20_001).fill(f.overlap) };
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_READ_LIMIT/);
});

for (const count of [undefined, null, '0', -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  test(`invalid native count ${String(count)} is unavailable, never healthy zero`, () => {
    const f = fixture(); f.state.session.dependencies.unsolvedConflictsCount = count;
    assert.equal(collectionHealth(f.api, f.selectors).nativeConflicts.available, false);
    assert.equal(collectionHealth(f.api, f.selectors).nativeConflicts.count, null);
    assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_STATE_UNAVAILABLE/);
  });
}
test('missing/wrong-type/inconsistent native flag and uncalculated conflicts fail closed', () => {
  for (const flag of [undefined, 'false', true]) {
    const f = fixture(); f.state.session.dependencies.hasUnsolvedConflicts = flag;
    assert.equal(collectionHealth(f.api, f.selectors).nativeConflicts.consistent, false);
    assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_STATE_UNAVAILABLE/);
  }
  const f = fixture(); delete f.state.session.dependencies.conflicts;
  assert.equal(collectionHealth(f.api, f.selectors).nativeConflicts.conflictsCalculated, false);
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_STATE_UNAVAILABLE/);
});
test('malformed state, wrong context or absent native matcher cannot produce a success', () => {
  const f = fixture(); f.state.session.dependencies.conflicts.addon[0].files = ['ok', { secret: 'not-a-path' }];
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_STATE_INVALID/);
  delete f.util.testModReference;
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /NATIVE_CONFLICT_MATCHER_UNAVAILABLE/);
  f.state.persistent.profiles.p.gameId = 'different';
  assert.throws(() => collectionHealth(f.api, f.selectors), /CONFLICT_READ_REQUIRES_ACTIVE_GAME/);
  assert.throws(() => unresolvedConflicts(f.api, f.selectors, f.util), /CONFLICT_READ_REQUIRES_ACTIVE_GAME/);
});
test('health only projects safe numeric/boolean session observations, never infers completion', () => {
  const f = fixture(); f.state.session.collections.activeSession = { gameId: 'game', profileId: 'p', stalled: false, totalRequired: 2,
    installedCount: 2, failedCount: '0', mods: { private: 'never-copy' }, token: 'never-copy', status: 'private://value' };
  const result = collectionHealth(f.api, f.selectors);
  assert.equal(result.collectionSession.present, true);
  assert.equal(result.collectionSession.counters.failedCount, null);
  assert.equal(result.recalculationVerified, false);
  assert.equal(result.diskDeploymentVerified, false);
  assert.equal(JSON.stringify(result).includes('never-copy'), false);
  assert.equal('isComplete' in result.collectionSession, false);
  delete f.state.session.collections;
  assert.equal(collectionHealth(f.api, f.selectors).collectionSession.present, null);
});
test('collection health waits for a queued profile transition to settle', () => {
  const f = fixture();
  f.state.settings = {...f.state.settings, profiles: {nextProfileId: 'other'}};
  assert.throws(() => collectionHealth(f.api, f.selectors), /NATIVE_CONFLICT_CONTEXT_UNSETTLED/);
  f.state.settings.profiles.nextProfileId = 'p';
  assert.equal(collectionHealth(f.api, f.selectors).nativeConflicts.conflictsCalculated, true);
});

test('collection health attributes native counters to the active profile only', () => {
  const f = fixture(), collections = f.state.session.collections;
  const observe = () => collectionHealth(f.api, f.selectors).collectionSession;
  assert.equal(observe().present, false);
  const active = {gameId: 'game', profileId: 'p', totalRequired: 2, installedCount: 1};
  collections.activeSession = active;
  assert.equal(observe().present, true);
  assert.equal(observe().stalled, false);
  assert.equal(observe().counters.installedCount, 1);
  for (const invalid of [{...active, profileId: 'previous'}, {...active, gameId: 'other'}, []]) {
    collections.activeSession = invalid;
    const result = observe();
    assert.equal(result.available, false);
    assert.equal(result.present, null);
    assert.equal(result.stalled, null);
    assert.ok(Object.values(result.counters).every(value => value === null));
  }
  collections.activeSession = {...active, stalled: true};
  assert.equal(observe().stalled, true);
  collections.activeSession = {...active, stalled: 'unknown'};
  assert.equal(observe().stalled, null);
});
test('existing serializer still redacts credentials, account strings and URI display fields', () => {
  const f = fixture(1); f.addon.rules = [];
  f.state.confidential = { token: 'secret-value' }; f.state.persistent.nexus = { userInfo: { username: 'private-person' } };
  f.addon.attributes.name = 'private-person secret-value nxm://private';
  f.overlap.files = ['secret-value private-person https://private'];
  const result = safe(unresolvedConflicts(f.api, f.selectors, f.util), f.api, 'list_unsolved_conflicts');
  const text = JSON.stringify(result);
  assert.equal(text.includes('secret-value'), false); assert.equal(text.includes('private-person'), false);
  assert.equal(text.includes('nxm://'), false); assert.equal(text.includes('https://'), false);
  assert.equal(result[0].modId, 'addon');
});
test('registration uses curated replacement and exposes narrow health read', () => {
  const text = fs.readFileSync(new URL('./extension.cjs', import.meta.url), 'utf8');
  assert.match(text, /add\('list_unsolved_conflicts', \{\}, \(\) => unresolvedConflicts\(api, selectors, util\)\)/);
  assert.match(text, /add\('read_collection_health', \{\}, \(\) => collectionHealth\(api, selectors\)\)/);
  assert.doesNotMatch(text, /control\.listUnsolvedConflicts\(api\)/);
});

function watchFixture() {
  const f = fixture(), subscribers = new Set();
  f.state.session.notifications = {dialogs:[]};
  f.api.store = {subscribe(listener) {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }};
  const args = {gameId:'game', profileId:'p', timeoutMs:50};
  const wait = (afterCursor, signal) => waitForCollectionActivity(f.api, f.selectors, {...args, afterCursor}, signal);
  return {...f, subscribers, wait, notify:() => [...subscribers].forEach(listener => listener())};
}

test('collection observation wakes on progress and a replaced native dialog without disclosing contents', async () => {
  const f = watchFixture();
  const initial = f.wait();
  assert.equal(initial.status, 'snapshot');
  assert.equal(initial.collectionSession.present, false);
  const next = f.wait(initial.cursor);
  f.state.session.collections.activeSession = {gameId:'game', profileId:'p', sessionId:'bound', totalRequired:3, installedCount:1};
  f.state.session.notifications.dialogs = [{id:'front-a', type:'question', content:{message:'secret contents'}}];
  f.notify();
  const changed = await next;
  assert.equal(changed.status, 'changed');
  assert.equal(changed.collectionSession.counters.installedCount, 1);
  assert.equal(changed.nativeDialog.count, 1);
  assert.equal(changed.nativeEffects, false);
  assert.doesNotMatch(JSON.stringify(changed), /secret contents|front-a/);
  const replace = f.wait(changed.cursor);
  f.state.session.notifications.dialogs[0].id = 'front-b';
  f.notify();
  assert.equal((await replace).status, 'changed');
  assert.equal(f.subscribers.size, 0);
});

test('collection observation returns stale cursors immediately and releases on timeout, abort or profile switch', async () => {
  const f = watchFixture();
  assert.equal(f.wait('f'.repeat(64)).status, 'changed');
  const initial = f.wait();
  assert.equal((await f.wait(initial.cursor)).status, 'timeout');
  assert.equal(f.subscribers.size, 0);
  const controller = new AbortController();
  const cancelled = f.wait(initial.cursor, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, /COLLECTION_ACTIVITY_CANCELLED/);
  assert.equal(f.subscribers.size, 0);
  const switching = f.wait(initial.cursor);
  f.state.settings = {profiles:{nextProfileId:'other'}};
  f.notify();
  await assert.rejects(switching, /COLLECTION_ACTIVITY_CONTEXT_CHANGED/);
  assert.equal(f.subscribers.size, 0);
});

test('collection observers leave capacity for guarded native operations', async () => {
  const f = watchFixture(), initial = f.wait(), controller = new AbortController();
  const pending = Array.from({length:4}, () => f.wait(initial.cursor, controller.signal));
  const rejected = pending.map(wait => assert.rejects(wait, /COLLECTION_ACTIVITY_CANCELLED/));
  assert.throws(() => f.wait(initial.cursor), /COLLECTION_ACTIVITY_WAIT_LIMIT/);
  controller.abort();
  await Promise.all(rejected);
  assert.equal(f.subscribers.size, 0);
  assert.equal((await f.wait(initial.cursor)).status, 'timeout');
});

test('collection observation settles and releases the subscription when observer cleanup throws', { timeout: 500 }, async () => {
  const f = watchFixture();
  class MutationObserver {
    observe() {}
    disconnect() { throw Error('observer cleanup failed'); }
  }
  const document = {documentElement:{}, defaultView:{MutationObserver}, querySelector:() => null};
  const args = {gameId:'game',profileId:'p',timeoutMs:100};
  const initial = waitForCollectionActivity(f.api, f.selectors, args, undefined, document);
  const waiting = waitForCollectionActivity(f.api, f.selectors, {...args,afterCursor:initial.cursor}, undefined, document);
  f.state.session.notifications.dialogs = [{id:'new-dialog'}];
  f.notify();
  await assert.rejects(waiting, /COLLECTION_ACTIVITY_CLEANUP_FAILED/);
  assert.equal(f.subscribers.size, 0);
});

test('collection observation retains a cancellation when cleanup also fails', { timeout: 500 }, async () => {
  const f = watchFixture();
  const subscribe = f.api.store.subscribe;
  f.api.store.subscribe = listener => {
    const unsubscribe = subscribe(listener);
    return () => { unsubscribe(); throw Error('subscription cleanup failed'); };
  };
  const controller = new AbortController();
  const waiting = f.wait(f.wait().cursor, controller.signal);
  controller.abort();
  await assert.rejects(waiting, /COLLECTION_ACTIVITY_CANCELLED/);
  assert.equal(f.subscribers.size, 0);
});
test('collection observation wakes on renderer-only mount and replacement, then disconnects', async () => {
  const f = watchFixture(), observers = new Set(), nodes = new Map();
  class MutationObserver {
    constructor(wake) { this.wake = wake; }
    observe() { observers.add(this.wake); }
    disconnect() { observers.delete(this.wake); }
  }
  const document = {documentElement:{}, defaultView:{MutationObserver}, querySelector:selector => nodes.get(selector)};
  const args = {gameId:'game',profileId:'p',timeoutMs:100};
  const snapshot = waitForCollectionActivity(f.api, f.selectors, args, undefined, document);
  assert.deepEqual(snapshot.renderer, {available:true, prompts:{installNow:false,done:false,downloadUpdate:false}});
  let cursor = snapshot.cursor;
  for (const [key, selector] of [
    ['installNow', '.collections-instructions-canbereviewed'], ['done', '#install-finished-dialog'],
    ['downloadUpdate', '#install-changelog-dialog'], ['downloadUpdate', '#install-changelog-dialog'],
  ]) {
    const waiting = waitForCollectionActivity(f.api, f.selectors, {...args,afterCursor:cursor}, undefined, document);
    nodes.set(selector, {});
    for (const wake of [...observers]) wake();
    const observed = await waiting;
    assert.equal(observed.status, 'changed');
    assert.equal(observed.renderer.prompts[key], true);
    assert.notEqual(observed.cursor, cursor);
    assert.equal(observers.size, 0);
    assert.equal(f.subscribers.size, 0);
    cursor = observed.cursor;
  }
  const controller = new AbortController();
  const pending = waitForCollectionActivity(f.api, f.selectors, {...args,afterCursor:cursor}, controller.signal, document);
  controller.abort();
  await assert.rejects(pending, /COLLECTION_ACTIVITY_CANCELLED/);
  assert.equal(observers.size, 0);
  assert.equal(f.subscribers.size, 0);
});
