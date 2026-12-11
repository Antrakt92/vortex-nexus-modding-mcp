'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { runOwnedOptionalMemberProbe } = require('./native-collection-optional-probe.cjs');

const gameId = 'cyberpunk2077', profileId = 'native-agent-fixture';
const modId = 'root-mod', archiveId = 'root-download';
const tag = 'private-optional-wizard-fixture', archiveName = 'native-optional.zip';
const payloadPath = 'archive/pc/mod/native_optional_probe.archive';
const member = { tag, archiveName, payloadPath, archiveSha256: 'a'.repeat(64), payloadSha256: 'b'.repeat(64) };

function fixture(t, change = () => {}) {
  const root = path.join(os.tmpdir(), 'uncreated-optional-probe-' + randomUUID());
  const stage = path.join(root, 'stage'), game = path.join(root, 'game'), downloads = path.join(root, 'downloads');
  const rules = [
    { type: 'requires', reference: { tag: 'required' } },
    { type: 'recommends', reference: { tag, fileExpression: archiveName },
      extra: { localPath: 'bundled\\' + archiveName }, ignored: true },
  ];
  const prepareSession = {
    sessionId: 'owned-session', profileId, gameId, collectionId: modId, totalRequired: 1, totalOptional: 1,
    mods: { requires_required: { rule: rules[0], type: 'requires', status: 'installed', modId: 'required' },
      ['recommends_' + tag]: { rule: { ...rules[1], ignored: undefined }, type: 'recommends', status: 'ignored', phase: 666 } },
  };
  const historical = structuredClone(prepareSession);
  const probe = { optionalMember: member, manualOptional: true, collectionPath: path.join(root, 'source.zip'),
    sha256: 'c'.repeat(64), recipeSha256: 'd'.repeat(64) };
  const input = { root, stage, game, downloads, hostVersion: '2.11.0', runId: 'owned-run', wizardProbe: probe };
  for (const [key, value] of Object.entries({ VORTEX_AGENT_NATIVE_FIXTURE: root, VORTEX_E2E: '1', VORTEX_E2E_HEADLESS: '1' })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const current = { type: 'collection', state: 'installed', archiveId, installationPath: 'collection-folder', rules,
    attributes: { collectionId: 1, revisionId: 2, version: '3' } };
  const mods = { [modId]: current, required: { state: 'installed' } };
  const downloadRows = { [archiveId]: { localPath: 'root.zip' } };
  const profile = { gameId, modState: { required: { enabled: true } } };
  const other = { gameId, modState: { required: { enabled: false } } };
  const state = { settings: { profiles: { nextProfileId: profileId } },
    session: { notifications: { dialogs: [] }, collections: { lastActiveSessionId: 'owned-session',
    sessionHistory: { 'owned-session': historical } } }, persistent: { mods: { [gameId]: mods },
    profiles: { [profileId]: profile, other }, downloads: { files: downloadRows } } };
  const files = new Map([
    [probe.collectionPath, { filesystemId: 'root', sha256: probe.sha256, links: 1, size: 20 }],
    [path.join(stage, current.installationPath, 'collection.json'), { filesystemId: 'recipe', sha256: probe.recipeSha256, links: 1, size: 10 }],
    [path.join(stage, current.installationPath, 'bundled', archiveName), { filesystemId: 'bundle', sha256: member.archiveSha256, links: 1, size: 5 }],
  ]);
  const log = [], emitted = [];
  const actions = { addModRule(game, id, rule) { return { game, id, rule }; } };
  const removedRule = rules[1];
  const diskProof = file => {
    assert.ok(files.has(file), file);
    return { path: file, ...files.get(file) };
  };
  const events = new EventEmitter();
  const api = { events, getState: () => state, store: { dispatch(action) {
    assert.equal(action.game, gameId); assert.equal(action.id, modId);
    assert.deepEqual(action.rule, { ...removedRule, ignored: false });
    current.rules = [rules[0], action.rule];
  } }, async emitAndAwait(...args) {
    emitted.push(args);
    assert.deepEqual(args, ['install-from-dependencies', modId, [current.rules[1]], true, profileId]);
    const control = { mods, other, events, files, profile, downloadRows, state };
    if (change('request', control) === false) {
      events.emit('did-install-dependencies', gameId, modId, true);
      return [];
    }
    mods.optional = { id: 'optional', state: 'installed', archiveId: 'member-download', installationPath: 'optional-folder',
      attributes: { referenceTags: [tag] } };
    downloadRows['member-download'] = { state: 'finished', localPath: archiveName, game: [gameId], modInfo: { referenceTag: tag } };
    profile.modState.optional = { enabled: true };
    files.set(path.join(downloads, archiveName), { filesystemId: 'import', sha256: member.archiveSha256, links: 1, size: 5 });
    files.set(path.join(stage, 'optional-folder', payloadPath), { filesystemId: 'payload', sha256: member.payloadSha256, links: 1, size: 2 });
    events.emit('did-install-mod', gameId, 'member-download', 'optional');
    events.emit('did-install-dependencies', gameId, modId, true);
    change('installed', control);
    return [];
  } };
  const ctx = { api, actions, input, probe, root, modId, archiveId, session: prepareSession,
    finished: { operation: 'advance_collection_wizard', operationCompleted: true, nativeTransitionVerified: true,
      action: 'finish_without_optionals', transition: 'finished',
      gameId, profileId, modId, archiveId, collectionId: 1, revisionId: 2, revisionNumber: 3,
      requestId: 'owned-run_wizard_finish_without_optionals' },
    boundary: () => {}, contained: file => file, diskProof, bounded: value => value,
    util: { findModByRef: () => undefined }, wait: (read, reason) => { if (!read()) throw Error(reason); },
    note: (name, data) => log.push([name, data]), verifyDeployment: evidence => {
      const existing = files.get(evidence.staged.path);
      const deployed = { ...existing, links: 2 };
      files.set(evidence.staged.path, deployed);
      files.set(evidence.target, deployed);
      return change('deployed', { evidence, files }) ?? { deployed: diskProof(evidence.target), manifestSource: 'optional-folder' };
    } };
  return { ctx, files, state, emitted, log, events };
}

test('manual optional probe binds exact live recommendation and verifies independent deploy evidence', async t => {
  const f = fixture(t);
  const result = await runOwnedOptionalMemberProbe(f.ctx);
  assert.equal(result.installedId, 'optional');
  assert.equal(result.importedId, 'member-download');
  assert.equal(result.staged.filesystemId, result.deployed.filesystemId);
  assert.equal(result.targetProfileEnabled, true);
  assert.equal(result.priorWizardHistoryVerified, true);
  assert.deepEqual(f.log.map(([phase]) => phase), ['manual-optional-attempt', 'manual-optional-verified']);
  assert.equal(f.emitted.length, 1);
  assert.equal(f.events.listenerCount('did-install-mod'), 0);
  await assert.rejects(runOwnedOptionalMemberProbe(f.ctx), /ATTEMPT_ALREADY_USED/);
});

test('manual optional probe supports reviewed 2.12.0 only within the isolated fixture', async t => {
  const f = fixture(t);
  f.ctx.input.hostVersion = '2.12.1';
  await assert.rejects(runOwnedOptionalMemberProbe(f.ctx), /FIXTURE_BOUNDARY/);
  assert.equal(f.emitted.length, 0);
  f.ctx.input.hostVersion = '2.12.0';
  assert.equal((await runOwnedOptionalMemberProbe(f.ctx)).installedId, 'optional');
});

test('manual optional probe refuses active session, stale receipt, or differing bundled bytes before effect', async t => {
  for (const [name, fail, reason] of [
    ['active', f => { f.state.session.collections.activeSession = {}; }, /SESSION_ACTIVE/],
    ['queued profile switch', f => { f.state.settings.profiles.nextProfileId = 'other'; }, /PROFILE_SWITCH_PENDING/],
    ['receipt', f => { f.ctx.finished.requestId = 'another-owner'; }, /CLOSE_RECEIPT/],
    ['revision', f => { f.ctx.finished.revisionId++; }, /REVISION_IDENTITY/],
    ['bytes', f => { for (const entry of f.files.values()) if (entry.filesystemId === 'bundle') entry.sha256 = '0'.repeat(64); }, /SOURCE_BYTES/],
  ]) {
    await t.test(name, async t => {
      const f = fixture(t);
      fail(f);
      await assert.rejects(runOwnedOptionalMemberProbe(f.ctx), reason);
      assert.deepEqual(f.emitted, []);
      assert.deepEqual(f.log, []);
    });
  }
});

test('recommendation loop completion, cross-profile changes and separate deployment mismatch stay unverified', async t => {
  for (const [name, change, reason] of [
    ['no install', phase => phase === 'request' ? false : undefined, /INSTALL_UNVERIFIED/],
    ['profile drift', (phase, c) => { if (phase === 'installed') c.other.modState.optional = { enabled: true }; }, /PROFILE_DRIFT/],
    ['invalid manifest', phase => phase === 'deployed' ? { manifestSource: 'wrong' } : undefined, /DEPLOYMENT_UNVERIFIED/],
  ]) {
    await t.test(name, async t => {
      const f = fixture(t, change);
      await assert.rejects(runOwnedOptionalMemberProbe(f.ctx), reason);
      assert.deepEqual(f.log.map(([phase]) => phase), ['manual-optional-attempt']);
      assert.equal(f.emitted.length, 1);
      assert.equal(f.events.listenerCount('did-install-mod'), 0);
    });
  }
});
