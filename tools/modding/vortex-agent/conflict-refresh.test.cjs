'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { refreshPrivateCollectionConflicts } = require('./conflict-refresh.cjs');
const { createConflictRefreshWitness } = require('./conflict-refresh-witness.cjs');

const sha256 = value => createHash('sha256').update(value).digest('hex');
const gameId = 'cyberpunk2077', profileId = 'fixture-profile', modId = 'FixtureRoot', downloadId = 'fixture-download';

function fixture(t, completionTime, { nativeActivity = {}, duringScan = false, hostVersion = '2.11.0' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-conflict-refresh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gamePath = path.join(root, 'game'), stagingPath = path.join(root, 'staging'), reviewRoot = path.join(root, 'review');
  fs.mkdirSync(gamePath);
  fs.mkdirSync(path.join(stagingPath, modId), { recursive: true });
  fs.mkdirSync(reviewRoot);
  const manifest = JSON.stringify({ gameId, targetPath: gamePath, stagingPath });
  fs.writeFileSync(path.join(gamePath, 'vortex.deployment.json'), manifest);
  const recipe = '{}', recipeSHA256 = sha256(recipe), originalMD5 = 'a'.repeat(32);
  fs.writeFileSync(path.join(stagingPath, modId, 'collection.json'), recipe);
  const review = JSON.stringify({
    schema: 'required-nexus-collection-review/1', candidateArchiveSHA256: 'b'.repeat(64), candidateArchiveBytes: 42,
    recipeSHA256, stagedRootFiles: { 'collection.json': recipeSHA256 }, patches: [], required: [
      { index: 0, tag: 'tracked', modId: 100, fileId: 200, archiveBytes: 42, originalMD5,
        originalSHA256: 'c'.repeat(64), fileList: [] },
    ],
  });
  const trackedReviewSHA256 = sha256(review);
  fs.writeFileSync(path.join(reviewRoot, trackedReviewSHA256 + '.json'), review);
  const rules = [{ type: 'requires', phase: 0,
    reference: { gameId, tag: 'tracked', versionMatch: '1.2.3', fileMD5: originalMD5, fileSize: 42,
      repo: { repository: 'nexus', gameId, campaign: 'collection', modId: '100', fileId: '200' } },
    extra: { fileName: 'reviewed.zip' } }];
  const state = {
    settings: { profiles: { nextProfileId: profileId }, mods: {} },
    persistent: {
      profiles: { [profileId]: { gameId, modState: { [modId]: { enabled: true } } } },
      mods: { [gameId]: { [modId]: { state: 'installed', type: 'collection', archiveId: downloadId, installationPath: modId, rules } } },
      downloads: { files: { [downloadId]: { state: 'finished', localPath: modId + '.zip', game: [gameId] } } },
    },
    session: { base: { activity: { mods: [], ...nativeActivity } }, collections: {}, notifications: { dialogs: [], notifications: [] },
      dependencies: { unsolvedConflictsCount: 0, hasUnsolvedConflicts: false, conflicts: {} } },
  };
  const handlers = new Map(), events = new EventEmitter();
  let time = 0, release, verify, subscriber, nativeCalls = 0;
  const witness = createConflictRefreshWitness({ registerActionCheck(type, check) { handlers.set(type, check); } });
  function act(type, payload, mutate) {
    handlers.get(type)(state, { type, payload });
    mutate();
    subscriber();
  }
  const activity = { group: 'mods', activityId: 'conflicts' };
  const event = 'update-conflicts-and-rules';
  events.on(event, () => {
    act('START_ACTIVITY', activity, () => state.session.base.activity.mods.push('conflicts'));
    if (duringScan) {
      state.session.base.activity.dependencies = ['gathering'];
      subscriber();
      // This operation is no longer visible by the terminal read.
      state.session.base.activity.dependencies = [];
      subscriber();
    }
    act('SET_UNSOLVED_CONFLICTS_COUNT', { count: 0 }, () => {});
    act('STOP_ACTIVITY', activity, () => state.session.base.activity.mods.pop());
  });
  const api = {
    getState: () => state, events,
    store: { subscribe(listener) { subscriber = listener; return () => { subscriber = null; }; } },
    async emitAndAwait(name, force) {
      assert.equal(name, event);
      assert.equal(force, false);
      nativeCalls++;
      events.emit(name);
      time = completionTime;
      return [];
    },
  };
  const selectors = { activeGameId: () => gameId, activeProfileId: () => profileId };
  const admit = Object.assign(async () => ({ hostVersion }), { revalidate() {} });
  const args = { gameId, profileId, modId, downloadId, gamePath, stagingPath, trackedReviewSHA256, manifestSHA256: sha256(manifest) };
  return {
    refresh: () => refreshPrivateCollectionConflicts(api, selectors, args, admit, witness,
      async (run, check) => { check(); return run(); },
      check => { verify = check; }, cleanup => { release = cleanup; }, { reviewRoot, timeoutMs: 20, now: () => time }),
    get nativeCalls() { return nativeCalls; },
    get subscribed() { return subscriber != null; },
    get verifier() { return verify; },
    release: () => release?.(),
  };
}

for (const hostVersion of ['2.11.0','2.12.0']) test(hostVersion+' conflict refresh accepts a witnessed native result within its deadline and verifies until release', async t => {
  const f = fixture(t, 19, { hostVersion, nativeActivity: {dependencies: [], 'mods-uninstalling': []} });
  try {
    assert.equal((await f.refresh()).recalculationVerified, true);
    assert.equal(f.nativeCalls, 1);
    assert.equal(f.subscribed, true);
    assert.equal(f.verifier().count, 0);
  } finally { f.release(); }
  assert.equal(f.subscribed, false);
});

test('a fulfilled native result at the deadline cannot bypass a delayed timeout callback', async t => {
  const f = fixture(t, 20);
  try {
    await assert.rejects(f.refresh(), /CONFLICT_REFRESH_NATIVE_TIMEOUT/);
    assert.equal(f.nativeCalls, 1);
    assert.equal(f.verifier, undefined);
  } finally { f.release(); }
  assert.equal(f.subscribed, false);
});

test('conflict refresh refuses dispatch while a native uninstall is in flight', async t => {
  const f = fixture(t, 19, { nativeActivity: {'mods-uninstalling': ['member']} });
  try {
    await assert.rejects(f.refresh(), /CONFLICT_REFRESH_HOST_BUSY/);
    assert.equal(f.nativeCalls, 0);
    assert.equal(f.verifier, undefined);
  } finally { f.release(); }
});

test('transient native dependency gathering during a scan invalidates its result', async t => {
  const f = fixture(t, 19, { duringScan: true });
  try {
    await assert.rejects(f.refresh(), /CONFLICT_REFRESH_CONTEXT_CHANGED/);
    assert.equal(f.nativeCalls, 1);
    assert.equal(f.verifier, undefined);
  } finally { f.release(); }
  assert.equal(f.subscribed, false);
});
