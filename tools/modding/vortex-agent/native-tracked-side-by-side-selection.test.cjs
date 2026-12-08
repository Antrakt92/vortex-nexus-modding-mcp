'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  prepareTrackedNexusSideBySideSelection: prepare,
  verifyTrackedNexusSideBySideSelection: verify,
} = require('./native-tracked-side-by-side-selection.cjs');

const sha = value => value.repeat(64);
const md5 = value => value.repeat(32);
const failure = code => ({message: 'TRACKED_SIDE_BY_SIDE_' + code});

function fixture(extension = 'rar') {
  const gameId = 'cyberpunk2077';
  const scope = {
    gameId, profileId: 'live-profile', appAsarSha256: sha('a'),
    gameFilesystemId: '2:10', stagingFilesystemId: '2:11', downloadFilesystemId: '3:12',
  };
  const original = {
    downloadId: 'new-download', nexusModId: 128, nexusFileId: 758,
    fileName: 'Audio Update.' + extension, size: 4096, sha256: sha('b'), md5: md5('c'),
    filesystemId: '3:22', generationSha256: sha('d'),
  };
  const plan = {
    context: scope, original, newOwnerId: 'Audio Update + Reviewed',
    expectedPayloadSha256: sha('e'), expectedRulesSha256: sha('f'),
  };
  const older = {
    gameId, id: 'Audio Update Legacy', installationPath: 'Audio Update Legacy', stagingFilesystemId: '2:13',
    archiveId: 'old-download', archiveMd5: md5('a'), nexusModId: 128, nexusFileId: 757,
    state: 'installed', recordSha256: sha('1'), rulesSha256: sha('2'),
  };
  const before = structuredClone({
    context: scope,
    archive: {original, state: 'finished', protectedMetadataSha256: sha('c'), installedOwner: null},
    owners: [
      older,
      {...older, id: 'Rollback Collection', installationPath: 'Rollback Collection', stagingFilesystemId: '2:14',
        archiveId: 'root-download', archiveMd5: md5('d'), nexusModId: null, nexusFileId: null},
    ],
    profiles: [
      {gameId, id: 'live-profile', protectedStateSha256: sha('5'), targetEntry: 'absent'},
      {gameId, id: 'rollback-profile', protectedStateSha256: sha('6'), targetEntry: 'absent'},
      {gameId: 'skyrimse', id: 'skyrim-profile', protectedStateSha256: sha('7'), targetEntry: 'enabled'},
    ],
    protected: {deployedBytesSha256: sha('8'), deploymentManifestSha256: sha('9'),
      retainedStagingSha256: sha('0'), settingsSha256: sha('1'), otherDownloadsSha256: sha('2')},
    destination: {name: plan.newOwnerId, state: 'absent', tempAbsent: true, physicalId: null, payloadSha256: null},
  });
  const after = structuredClone(before);
  after.owners.push({
    ...older, id: plan.newOwnerId, installationPath: plan.newOwnerId, stagingFilesystemId: '2:42',
    archiveId: original.downloadId, archiveMd5: original.md5, nexusFileId: original.nexusFileId,
    recordSha256: sha('3'), rulesSha256: plan.expectedRulesSha256,
  });
  after.archive.installedOwner = plan.newOwnerId;
  after.destination = {name: plan.newOwnerId, state: 'installed', tempAbsent: true,
    physicalId: '2:42', payloadSha256: plan.expectedPayloadSha256};
  return {plan, before, after};
}

for (const extension of ['zip', 'rar', '7z']) {
  test(`matches a fresh disabled ${extension.toUpperCase()} owner without changing old requires or profiles`, () => {
    const {plan, before, after} = fixture(extension);
    after.profiles[0].targetEntry = 'disabled';
    const prepared = prepare(plan, before);
    before.profiles.reverse();
    assert.deepEqual(verify(prepared, before, 'before'), {
      phase: 'before', modelVerified: true, nativeInstallationVerified: false, effectsAllowed: false,
    });
    assert.equal(verify(prepared, after, 'after').effectsAllowed, false);
    after.profiles[0].targetEntry = 'absent';
    assert.equal(verify(prepared, after, 'after').modelVerified, true);
  });
}

test('preserves frozen plan and observations without retaining caller objects or accepting forged preparation', () => {
  const {plan, before, after} = fixture();
  const prepared = prepare(plan, before);
  plan.original.fileName = 'Changed.rar';
  before.owners[1].rulesSha256 = sha('e');
  assert.equal(prepared.plan.original.fileName, 'Audio Update.rar');
  assert(Object.isFrozen(prepared.plan.original));
  assert.throws(() => verify(prepared, before, 'before'), failure('PRE_EFFECT_DRIFT'));
  assert(verify(prepared, after, 'after').modelVerified);
  assert.throws(() => verify({...prepared}, after, 'after'), failure('UNRECOGNIZED_PREPARATION'));
  assert.throws(() => verify(prepared, after), failure('UNRECOGNIZED_PREPARATION'));
});

test('refuses original drift, active-profile ambiguity, unowned stage and old aliases before an executor proceeds', () => {
  const cases = [
    ['ORIGINAL_CHANGED', ({before}) => {before.archive.original.nexusFileId = 759;}],
    ['ORIGINAL_CHANGED', ({before}) => {before.archive.original.generationSha256 = sha('e');}],
    ['ORIGINAL_CHANGED', ({before}) => {before.archive.installedOwner = 'Legacy';}],
    ['ARCHIVE', ({before}) => {before.archive.state = 'downloading';}],
    ['CONTEXT_CHANGED', ({before}) => {before.context.profileId = 'rollback-profile';}],
    ['ACTIVE_PROFILE_UNPROVEN', ({before}) => {before.profiles.shift();}],
    ['TARGET_PROFILE_ENTRY', ({before}) => {before.profiles[1].targetEntry = 'disabled';}],
    ['DESTINATION', ({before}) => {before.destination.tempAbsent = false;}],
    ['DESTINATION_OCCUPIED', ({after, before}) => {before.destination = after.destination;}],
    ['OWNER_COLLISION', ({before, plan}) => {before.owners[0].id = plan.newOwnerId.toUpperCase();}],
    ['OWNER_COLLISION', ({before, plan}) => {before.owners[0].installationPath = plan.newOwnerId + '.installing';}],
    ['ARCHIVE_ALREADY_OWNED', ({before, plan}) => {
      Object.assign(before.owners[0], {gameId: 'skyrimse', archiveId: plan.original.downloadId});
    }],
    ['ARCHIVE_ALREADY_OWNED', ({before, plan}) => {before.owners[0].archiveMd5 = plan.original.md5;}],
    ['ORIGINAL_ALREADY_OWNED', ({before, plan}) => {before.owners[0].nexusFileId = plan.original.nexusFileId;}],
    ['ORIGINAL_PHYSICAL_ALIAS', ({before, plan}) => {before.owners[0].stagingFilesystemId = plan.original.filesystemId;}],
    ['PLAN', ({plan}) => {plan.newOwnerId = 'CON .safe';}],
    ['PLAN', ({plan}) => {plan.newOwnerId = '0';}],
    ['PLAN', ({plan}) => {plan.newOwnerId = '123';}],
    ['PLAN', ({plan}) => {plan.newOwnerId = '4294967294';}],
    ['ORIGINAL', ({plan}) => {plan.original.fileName = 'COM².rar';}],
    ['ORIGINAL', ({plan}) => {plan.original.fileName = 'renamed.exe';}],
  ];
  for (const [code, change] of cases) {
    const input = fixture();
    change(input);
    assert.throws(() => prepare(input.plan, input.before), failure(code));
  }
});

test('preserves insertion order for valid non-index owner names', () => {
  for (const name of ['001','4294967295']) {
    const {plan, before, after} = fixture();
    plan.newOwnerId = before.destination.name = after.destination.name = name;
    after.archive.installedOwner = name;
    after.owners.at(-1).id = after.owners.at(-1).installationPath = name;
    assert.ok(verify(prepare(plan, before), after, 'after').modelVerified);
  }
});

test('refuses postflight dependency, profile, archive, staged payload and unrelated state drift', () => {
  const cases = [
    ['EXISTING_OWNERS_CHANGED', ({after}) => {after.owners[1].rulesSha256 = sha('e');}],
    ['EXISTING_OWNERS_CHANGED', ({after}) => {after.owners[0].recordSha256 = sha('b');}],
    ['EXISTING_OWNERS_CHANGED', ({after}) => {after.owners.shift();}],
    ['PROFILE_FLAGS_CHANGED', ({after}) => {after.profiles[0].targetEntry = 'enabled';}],
    ['PROFILE_FLAGS_CHANGED', ({after}) => {after.profiles[1].targetEntry = 'disabled';}],
    ['PROFILE_FLAGS_CHANGED', ({after}) => {after.profiles[2].protectedStateSha256 = sha('0');}],
    ['PROFILE_FLAGS_CHANGED', ({after}) => {after.profiles.pop();}],
    ['ORIGINAL_CHANGED', ({after}) => {after.archive.original.md5 = md5('0');}],
    ['ORIGINAL_CHANGED', ({after}) => {after.archive.protectedMetadataSha256 = sha('0');}],
    ['ORIGINAL_CHANGED', ({after}) => {after.archive.installedOwner = null;}],
    ['NEW_OWNER_UNVERIFIED', ({after}) => {after.owners.at(-1).rulesSha256 = sha('0');}],
    ['NEW_OWNER_UNVERIFIED', ({after}) => {after.owners.at(-1).nexusFileId = 757;}],
    ['DESTINATION_UNVERIFIED', ({after}) => {after.destination.payloadSha256 = sha('0');}],
    ['DESTINATION_UNVERIFIED', ({after}) => {
      after.owners.at(-1).stagingFilesystemId = after.destination.physicalId = after.owners[0].stagingFilesystemId;
    }],
    ['PROTECTED_STATE_CHANGED', ({after}) => {after.protected.deploymentManifestSha256 = sha('0');}],
    ['PROTECTED_STATE_CHANGED', ({after}) => {after.protected.otherDownloadsSha256 = sha('0');}],
  ];
  for (const [code, change] of cases) {
    const input = fixture();
    const prepared = prepare(input.plan, input.before);
    change(input);
    assert.throws(() => verify(prepared, input.after, 'after'), failure(code));
  }
});

test('rejects duplicate case aliases, sparse or oversized inventories and getters or proxies without executing them', () => {
  const {plan, before} = fixture();
  let getterCalls = 0;
  const target = new Proxy(plan.original, {ownKeys() { getterCalls++; return []; }});
  assert.throws(() => prepare({...plan, original: target}, before), failure('ORIGINAL'));
  const hostileArchive = Object.defineProperty({...before.archive}, 'state', {enumerable: true, get() {
    getterCalls++;
    return 'finished';
  }});
  assert.throws(() => prepare(plan, {...before, archive: hostileArchive}), failure('ARCHIVE'));
  const entries = [{...before.owners[0]}, {...before.owners[0], id: before.owners[0].id.toUpperCase()}];
  assert.throws(() => prepare(plan, {...before, owners: entries}), failure('OWNER_INVENTORY'));
  assert.throws(() => prepare(plan, {...before, profiles: new Array(1)}), failure('PROFILE_INVENTORY'));
  assert.throws(() => prepare(plan, {...before, profiles: new Array(2001)}), failure('PROFILE_INVENTORY'));
  assert.equal(getterCalls, 0);
});
