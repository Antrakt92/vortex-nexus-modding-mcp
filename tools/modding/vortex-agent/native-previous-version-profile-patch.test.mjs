import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { applyExact } from './native-patch-test-fixture.mjs';

const base = new URL('./native-patches/vortex-2.11.0/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('previous-version-profile.json', base)));
const patch = readFileSync(new URL('previous-version-profile.patch', base), 'utf8');
const repo = process.env.VORTEX_EXTENSION_ADMISSION_REPO;
const hash = value => createHash('sha256').update(value).digest('hex');
const options = { skip: repo ? false : 'Pinned Vortex checkout required' };

function source(file) {
  return execFileSync('git', ['-C', repo, 'show', manifest.upstreamCommit + ':' + file], { encoding: 'utf8' });
}

function between(value, start, end) {
  const offset = value.indexOf(start);
  assert.ok(offset >= 0, start);
  const limit = value.indexOf(end, offset + start.length);
  assert.ok(limit > offset, end);
  return value.slice(offset, limit);
}

function patchedSources() {
  const diffs = patch.split(/^diff --git .+\n/gm).slice(1);
  assert.equal(diffs.length, manifest.files.length);
  return manifest.files.map(({ upstreamPath, inputSHA256, outputSHA256 }, index) => {
    const input = source(upstreamPath);
    assert.equal(hash(input), inputSHA256);
    const output = applyExact(input, diffs[index], upstreamPath);
    assert.equal(hash(output), outputSHA256);
    return output;
  });
}

test('the 2.11.0 witness is pinned and source-only', () => {
  assert.equal(hash(patch), manifest.patchSHA256);
  assert.equal(manifest.preparedOnly, true);
  assert.equal(manifest.nativeAcceptanceVerified, false);
});

function fixture() {
  const [installer, registration] = patchedSources();
  assert.match(registration, /installManager\?\.readPreviousVersionPromptBinding\(dialogId\)/);
  const notifications = source('src/renderer/src/actions/notifications.ts');
  assert.equal(hash(notifications), '7682acf28337ae7f7b7e978e9b504117bcb7f65565fc70ca9795634955bdea8d');
  const program = [
    between(notifications, 'export function showDialog(', 'export function closeDialog(').replace('export ', ''),
    between(notifications, 'export function closeDialog(', 'export function closeDialogs(').replace('export ', ''),
    'class Manager {',
    'mPreviousVersionPrompts = new Map();',
    between(installer, 'public readPreviousVersionPromptBinding(', 'private queryUserReplace('),
    'open(installProfile, installInfo, existingMod, modId) {',
    'const { installId, archiveId } = installInfo;',
    'const { gameId: installGameId, sourceModId } = installInfo;',
    'const api = this.mApi, allowAutoDeploy = false;',
    'const cancelDependency = this.mDependencyInstalls[sourceModId];',
    'let enable = false, rules, overrides; const fullInfo = {};',
    between(installer, 'const wasEnabled = getSafe(', '} else if (action === REPLACE_ACTION)'),
    '} }); } }',
    '({Manager, closeDialog})',
  ].join('\n');
  const dialogs = [], callbacks = Object.create(null), writes = [];
  let id = 0;
  const { Manager, closeDialog } = runInNewContext(stripTypeScriptTypes(program), {
    PromiseBB: Promise, shortid: () => 'dialog-' + ++id, DialogCallbacks: { instance: () => callbacks },
    addDialog: (dialogId) => ({ op: 'add', id: dialogId }),
    dismissDialog: (dialogId) => ({ op: 'remove', id: dialogId }),
    modName: mod => mod.id, getSafe: (obj, [key, prop], fallback) => obj[key]?.[prop] ?? fallback,
    setModsEnabled: (_api, profile, [mod], enabled) => writes.push({profile, mod, enabled}),
    getBatchContext: () => undefined, UserCanceled: class UserCanceled extends Error {},
    INSTALL_ACTION: 'Update current profile', REPLACE_ACTION: 'Update all profiles',
  }, { filename: 'previous-version-native-source.ts', timeout: 1000 });
  const state = { session: { notifications: { dialogs } }, activeProfileId: 'live' };
  const dispatch = action => {
    if (typeof action === 'function') return action(dispatch);
    if (action.op === 'add') dialogs.unshift({ id: action.id });
    else dialogs.splice(dialogs.findIndex(row => row.id === action.id), 1);
  };
  const manager = new Manager();
  manager.queryProfileCount = () => 3;
  manager.mActiveInstalls = new Map();
  manager.mDependencyInstalls = { collection: () => {} };
  manager.mApi = { store: { dispatch }, getState: () => state };
  const profiles = {
    live: { id: 'live', modState: {} },
    dev: { id: 'dev', modState: { previous: { enabled: true } } },
  };
  function open(profile, archive) {
    const install = { gameId: 'cyberpunk2077', sourceModId: 'collection', archiveId: archive, installId: 'collection:' + archive };
    manager.mActiveInstalls.set(install.installId, install);
    const pending = manager.open(profile, install, { id: 'previous' }, 'candidate-' + archive);
    return { install, pending, id: dialogs[0].id };
  }
  return { manager, state, profiles, writes, open, answer: (dialogId, choice) =>
    dispatch(closeDialog(dialogId, choice, { remember: false })) };
}

test('a competing DEV install and a UI switch cannot relabel the first install or expose its hidden prompt', options, async () => {
  const f = fixture();
  const live = f.open(f.profiles.live, 'TWR-312');
  assert.equal(f.manager.readPreviousVersionPromptBinding(live.id).profileId, 'live');
  const dev = f.open(f.profiles.dev, 'other');
  f.state.activeProfileId = 'dev';
  assert.equal(f.manager.readPreviousVersionPromptBinding(live.id), undefined);
  const observed = f.manager.readPreviousVersionPromptBinding(dev.id);
  assert.equal(observed.profileId, 'dev');
  observed.profileId = 'live';
  assert.equal(f.manager.readPreviousVersionPromptBinding(dev.id).profileId, 'dev');
  const cancelled = assert.rejects(dev.pending, { name: 'Error' });
  f.answer(dev.id, 'Cancel');
  await cancelled;
  assert.equal(f.manager.readPreviousVersionPromptBinding(dev.id), undefined);
  const actual = f.manager.readPreviousVersionPromptBinding(live.id);
  assert.equal(actual.profileId, 'live');
  assert.equal(actual.archiveId, 'TWR-312');
  assert.equal(actual.oldModId, 'previous');
  assert.equal(actual.candidateModId, 'candidate-TWR-312');
  f.answer(live.id, 'Update current profile');
  await live.pending;
  assert.equal(f.manager.readPreviousVersionPromptBinding(live.id), undefined);
  assert.deepEqual(f.writes, []);
  assert.equal(f.profiles.dev.modState.previous.enabled, true);
});

test('a retired dependency or replaced install generation cannot expose a stale native witness', options, async () => {
  const f = fixture();
  const install = f.open(f.profiles.dev, 'TWR-312');
  assert.equal(f.manager.readPreviousVersionPromptBinding(install.id).profileId, 'dev');
  f.manager.mActiveInstalls.set(install.install.installId, { ...install.install });
  assert.equal(f.manager.readPreviousVersionPromptBinding(install.id), undefined);
  f.manager.mActiveInstalls.set(install.install.installId, install.install);
  install.install.abandoned = true;
  assert.equal(f.manager.readPreviousVersionPromptBinding(install.id), undefined);
  install.install.abandoned = false;
  f.manager.mDependencyInstalls.collection = () => {};
  assert.equal(f.manager.readPreviousVersionPromptBinding(install.id), undefined);
  const cancelled = assert.rejects(install.pending, { name: 'Error' });
  f.answer(install.id, 'Cancel');
  await cancelled;
  assert.deepEqual(f.writes, []);
});

test('the stock action uses the bound install profile even when the visible profile is different', options, async () => {
  const f = fixture();
  const dev = f.open(f.profiles.dev, 'TWR-312');
  assert.equal(f.state.activeProfileId, 'live');
  assert.equal(f.manager.readPreviousVersionPromptBinding(dev.id).profileId, 'dev');
  f.answer(dev.id, 'Update current profile');
  await dev.pending;
  assert.deepEqual(f.writes.map(({profile, mod, enabled}) => [profile, mod, enabled]),
    [['dev', 'previous', false]]);
  assert.equal(f.manager.readPreviousVersionPromptBinding(dev.id), undefined);
});

test('stock dependency teardown untracks the install but leaves its open version question and callback pending', options, async () => {
  const { upstreamPath, inputSHA256 } = manifest.files[0];
  const installer = source(upstreamPath);
  assert.equal(hash(installer), inputSHA256);
  const cleanup = between(installer, 'private cleanupPendingInstalls(', '  /**\n   * Queue an installation');
  const clearQueued = between(installer, 'const clearQueued = () => {', '    const queueDownload');
  const stock = runInNewContext(stripTypeScriptTypes([
    'class Manager {', cleanup,
    'teardown(api, sourceModId) { let queuedDownloads = [];', clearQueued,
    'clearQueued(); } }',
    'new Manager()',
  ].join('\n')), { getCollectionActiveSession: () => undefined }, {
    filename: 'stock-dependency-teardown.ts',
    timeout: 1000,
  });

  const dialog = fixture();
  const waiting = dialog.open(dialog.profiles.live, 'TWR-312');
  let outcome = 'pending';
  waiting.pending.then(() => { outcome = 'resolved'; }, () => { outcome = 'rejected'; });
  const unrelated = { installId: 'other:archive' };
  const sharedQueueClears = [];
  Object.assign(stock, {
    mApi: dialog.manager.mApi,
    mPendingInstalls: new Map(),
    mActiveInstalls: dialog.manager.mActiveInstalls,
    mDependencyInstalls: dialog.manager.mDependencyInstalls,
    mDependencyRetryCount: new Map(),
    mInstallLimit: { clearQueue: () => sharedQueueClears.push('install') },
    mDependencyPipelineLimit: { clearQueue: () => sharedQueueClears.push('dependency') },
    mPhaseTracker: new Map(),
  });
  stock.mActiveInstalls.set(unrelated.installId, unrelated);
  dialog.state.persistent = { downloads: { files: {} } };
  stock.teardown(dialog.manager.mApi, 'collection');
  await Promise.resolve();
  assert.equal(outcome, 'pending');
  assert.equal(dialog.state.session.notifications.dialogs[0].id, waiting.id);
  assert.equal(stock.mActiveInstalls.has(waiting.install.installId), false);
  assert.equal(stock.mActiveInstalls.get(unrelated.installId), unrelated);
  assert.deepEqual(sharedQueueClears, ['install', 'dependency']);
  assert.equal(dialog.manager.readPreviousVersionPromptBinding(waiting.id), undefined);
  const cancelled = assert.rejects(waiting.pending);
  dialog.answer(waiting.id, 'Cancel');
  await cancelled;
});
