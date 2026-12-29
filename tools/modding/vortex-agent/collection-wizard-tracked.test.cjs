'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { fixtureDirectory } = require('./test-fixture-directory.cjs');
const { trackedDownloadReadiness, verifyTrackedSession, readTrackedReview, reviewedTrackedPins, proveStagedReview,
  proveTrackedPatchTargets } = require('./collection-wizard-tracked.cjs');

function fixture() {
  const gameId = 'cyberpunk2077', hash = 'a'.repeat(32);
  const rule = { type: 'requires', phase: 0,
    reference: { tag: 'ptn-fixture', gameId, versionMatch: '1.2.3', fileSize: 543, fileMD5: hash,
      repo: { repository: 'nexus', gameId, campaign: 'collection', modId: '19351', fileId: '99675' } },
    extra: {}, fileList: [{ path: 'r6/scripts/Enemy Aggro Improvements/GunshotReactions.reds', md5: hash }],
    patches: { 'r6/scripts/Enemy Aggro Improvements/GunshotReactions.reds': '0287A09A' } };
  const download = { state: 'finished', game: [gameId], size: 543, fileMD5: hash,
    modInfo: { nexus: { ids: { gameId, modId: 19351, fileId: 99675 } } } };
  const files = { exact: download };
  const state = { persistent: { downloads: { files } } };
  const selectors = {};
  return { rule, download, files, state,
    inspect: (rules = [rule]) => trackedDownloadReadiness(rules, state, selectors, {}) };
}

test('a complete tracked record still needs independent disk proof', () => {
  assert.equal(fixture().inspect(), 'REQUIRED_TRACKED_DISK_PROOF_REQUIRED');
});

test('stock non-semver versions still require the exact Nexus file and archive hash', () => {
  const f = fixture();
  delete f.rule.reference.versionMatch;
  f.rule.extra.version = '0.1a';
  assert.equal(f.inspect(), 'REQUIRED_TRACKED_DISK_PROOF_REQUIRED');
  delete f.rule.reference.fileMD5;
  assert.equal(f.inspect(), null);
});

test('accepts a stock trailing-dot version only with the exact matching normalization', () => {
  const f = fixture();
  f.rule.reference.versionMatch = '1.4.2-';
  f.rule.extra.version = '1.4.2.';
  assert.equal(f.inspect(), 'REQUIRED_TRACKED_DISK_PROOF_REQUIRED');
  f.rule.extra.version = '1.4.1.';
  assert.equal(f.inspect(), null);
  f.rule.extra.version = '1.4.2.';
  f.rule.reference.versionMatch = '>=1.4.2';
  assert.equal(f.inspect(), null);
});

test('a first-lookup cache cannot turn a local import into a Nexus original', () => {
  const f = fixture();
  f.download.modInfo.source = 'unknown';
  assert.equal(f.inspect(), 'REQUIRED_TRACKED_DOWNLOAD_AMBIGUOUS');
  f.download.modInfo.source = 'nexus';
  assert.equal(f.inspect(), 'REQUIRED_TRACKED_DISK_PROOF_REQUIRED');
});

test('distinguishes missing, non-final, conflicting and metadata-only records', () => {
  const cases = [
    [f => { delete f.files.exact; }, 'REQUIRED_TRACKED_DOWNLOAD_MISSING'],
    [f => { f.download.state = 'started'; }, 'REQUIRED_TRACKED_DOWNLOAD_NOT_FINISHED'],
    [f => { f.files.duplicate = structuredClone(f.download); }, 'REQUIRED_TRACKED_DOWNLOAD_AMBIGUOUS'],
    [f => { f.download.modInfo.meta = { details: { modId: 333 } }; }, 'REQUIRED_TRACKED_DOWNLOAD_AMBIGUOUS'],
    [f => { f.download.fileMD5 = undefined; }, 'REQUIRED_TRACKED_DOWNLOAD_RECORD_MISMATCH'],
    [f => { f.download.size += 1; }, 'REQUIRED_TRACKED_DOWNLOAD_RECORD_MISMATCH'],
  ];
  for (const [mutate, reason] of cases) {
    const f = fixture(); mutate(f); assert.equal(f.inspect(), reason);
  }
});

test('holds fuzzy, optional, custom and path-ambiguous rule shapes', () => {
  const unsupported = [
    r => { r.reference.versionMatch = '1.2.3+prefer'; },
    r => { r.type = 'recommends'; },
    r => { r.phase = 1; },
    r => { r.installerChoices = []; },
    r => { r.extra.fileOverrides = []; },
    r => { r.fileList[0].path = 'r6/scripts/../unsafe.reds'; },
    r => { r.fileList[0].path = 'r6/scripts/CON.reds'; },
    r => { r.fileList.push({ ...r.fileList[0], path: r.fileList[0].path.toUpperCase() }); },
    r => { r.patches['r6/scripts/test.reds:stream'] = 'ABCDEF01'; },
  ];
  for (const mutate of unsupported) {
    const f = fixture(); mutate(f.rule); assert.equal(f.inspect(), null);
  }
  const f = fixture();
  assert.equal(f.inspect([f.rule, structuredClone(f.rule)]), null);
});

function diskFixture() {
  const f = fixture();
  f.download.localPath = 'exact.7z';
  const localPin = { tag: 'ptn-fixture', modId: 19351, fileId: 99675, size: 543, sha256: 'b'.repeat(64) };
  const call = (pins, proveArchive) => require('./collection-wizard-tracked.cjs').proveTrackedDownloads({
    rules: [f.rule], pins, proveArchive, readState: () => f.state, selectors: {}, util: {},
  });
  return { ...f, localPin, call };
}

test('binds reviewed SHA-256 to the exact tracked record and revalidates the native observation', async () => {
  const f = diskFixture();
  let generationMatches = true;
  const proof = await f.call([f.localPin], async request => {
    assert.deepEqual(request, { downloadId: 'exact', size: 543, sha256: 'b'.repeat(64) });
    return () => generationMatches;
  });
  assert.equal(proof.bindings[0].downloadId, 'exact');
  assert.equal(proof.bindings[0].tag, 'ptn-fixture');
  assert.doesNotThrow(proof.revalidate);
  generationMatches = false;
  assert.throws(proof.revalidate, /REQUIRED_TRACKED_FILE_PROOF_INVALID/);
  generationMatches = true;
  f.download.localPath = 'moved.7z';
  assert.throws(proof.revalidate, /REQUIRED_TRACKED_BINDINGS_CHANGED/);
});

test('no disk reads happen for incomplete or differently identified pins', async () => {
  const f = diskFixture();
  const never = () => assert.fail('Unbound archive read');
  for (const pins of [[], [f.localPin, f.localPin], [{ ...f.localPin, sha256: 'abcd' }]]) {
    await assert.rejects(f.call(pins, never), /REQUIRED_TRACKED_PINS_INVALID/);
  }
  await assert.rejects(f.call([{ ...f.localPin, fileId: 999 }], never), /REQUIRED_TRACKED_PIN_IDENTITY_MISMATCH/);
});

test('metadata drift during asynchronous disk proof cannot authorize a subsequent phase', async () => {
  const f = diskFixture();
  await assert.rejects(f.call([f.localPin], async () => {
    f.download.modInfo.nexus.ids.fileId = 999;
    return () => {};
  }), /REQUIRED_TRACKED_BINDINGS_CHANGED/);
});

test('changing a file list after archive proof invalidates the captured rule set', async () => {
  const f = diskFixture();
  const proof = await f.call([f.localPin], async () => () => {});
  f.rule.fileList[0].md5 = 'c'.repeat(32);
  assert.throws(proof.revalidate, /REQUIRED_TRACKED_RULES_CHANGED/);
});

function sessionFixture() {
  const { rule } = fixture();
  const tag = rule.reference.tag;
  const augmented = { ...rule, extra: { fileName: 'reviewed-native-file.7z' } };
  const plan = {
    bindings: [{ tag, downloadId: 'exact' }],
    rules: new Map([[tag, structuredClone(rule)]]),
    augmentedRules: new Map([[tag, structuredClone(augmented)]]),
  };
  const member = { type: 'requires', status: 'installed', rule, modId: 'installed-owner' };
  const session = { totalRequired: 1, totalOptional: 0, mods: { ['requires_' + tag]: member } };
  const mods = { 'installed-owner': { state: 'installed', archiveId: 'exact' } };
  return { member, augmented, session, mods, plan, verify: complete => verifyTrackedSession(session, plan, mods, { complete }) };
}

test('patch targets use one owner snapshot per proof and keep file and owner checks', async t => {
  const f = sessionFixture();
  const stage = fixtureDirectory(t, path.join(require('./paths.cjs').workspace, 'local-state', 'vortex-agent-tests'), 'tracked-targets-');
  const ownerId = f.member.modId;
  f.mods[ownerId].installationPath = 'patch-owner';
  fs.mkdirSync(path.join(stage, 'patch-owner'));
  f.plan.patches = ['one.txt', 'two.txt'].map(destination => {
    fs.writeFileSync(path.join(stage, 'patch-owner', destination), destination);
    return {tag:f.member.rule.reference.tag, destination, targetSHA256:createHash('sha256').update(destination).digest('hex')};
  });
  let reads = 0;
  const revalidate = await proveTrackedPatchTargets(stage, f.session, f.plan, () => {reads++; return f.mods;});
  assert.equal(reads, 1);
  revalidate();
  assert.equal(reads, 2);
  f.mods[ownerId].installationPath = 'changed-owner';
  assert.throws(revalidate, /TRACKED_REVIEW_OWNER_PATH_CHANGED/);
  f.mods[ownerId].installationPath = 'patch-owner';
  fs.writeFileSync(path.join(stage, 'patch-owner', 'two.txt'), 'modified');
  assert.throws(revalidate, /TRACKED_REVIEW_STAGED_CHANGED/);
});

test('requires an exact installed archive owner before finishing a tracked session', () => {
  const f = sessionFixture();
  assert.equal(f.verify(true), true);
  f.member.rule = f.augmented;
  assert.equal(f.verify(true), true);
  f.mods['installed-owner'].archiveId = 'different';
  assert.equal(f.verify(true), false);
  f.member.status = 'downloaded';
  assert.equal(f.verify(false), true);
  assert.equal(f.verify(true), false);
});

test('rejects changed snapshots and unexpected native session members', () => {
  const f = sessionFixture();
  f.member.rule.extra.fileName = 'unreviewed.7z';
  assert.equal(f.verify(false), false);
  f.member.rule = f.augmented;
  f.session.mods.requires_other = { ...f.member };
  assert.equal(f.verify(true), false);
});

test('reads only a digest-named review and binds it to the exact native lists', t => {
  const root = fixtureDirectory(t, path.join(require('./paths.cjs').workspace, 'local-state', 'vortex-agent-tests'), 'tracked-review-');
  const f = diskFixture();
  const recipeSHA256 = 'c'.repeat(64);
  const [destination, originalCRC32] = Object.entries(f.rule.patches)[0];
  const assetPath = 'patches/Player Faces — selected male textures/' + destination + '.diff';
  const assetSHA256 = 'e'.repeat(64);
  const review = {
    schema: 'required-nexus-collection-review/1',
    candidateArchiveSHA256: 'd'.repeat(64),
    candidateArchiveBytes: 542,
    recipeSHA256,
    stagedRootFiles: { 'collection.json': recipeSHA256, [assetPath]: assetSHA256 },
    patches: [{ tag: f.localPin.tag, modId: f.localPin.modId, fileId: f.localPin.fileId,
      destination, originalCRC32, assetPath, assetSHA256, targetSHA256: 'f'.repeat(64) }],
    required: [{
      index: 0, tag: f.localPin.tag, modId: f.localPin.modId, fileId: f.localPin.fileId,
      archiveBytes: f.localPin.size, originalMD5: f.rule.reference.fileMD5,
      originalSHA256: f.localPin.sha256, fileList: f.rule.fileList,
    }],
  };
  const bytes = JSON.stringify(review);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const file = path.join(root, digest + '.json');
  fs.writeFileSync(file, bytes);
  const loaded = readTrackedReview(root, digest);
  assert.deepEqual(reviewedTrackedPins(loaded, [f.rule]), [f.localPin]);
  assert.throws(() => readTrackedReview(root, '../unreviewed'), /TRACKED_REVIEW_DIGEST_INVALID/);
  f.rule.fileList[0].md5 = 'd'.repeat(32);
  assert.throws(() => reviewedTrackedPins(loaded, [f.rule]), /TRACKED_REVIEW_FILE_LIST_CHANGED/);
  f.rule.fileList[0].md5 = loaded.required[0].fileList[0].md5;
  f.rule.patches[destination] = '12345678';
  assert.throws(() => reviewedTrackedPins(loaded, [f.rule]), /TRACKED_REVIEW_PATCHES_CHANGED/);
  fs.appendFileSync(file, ' ');
  assert.throws(() => readTrackedReview(root, digest), /TRACKED_REVIEW_CHANGED/);
});

test('pins the staged recipe and its patch bytes for the native effect', async t => {
  const root = fixtureDirectory(t, path.join(require('./paths.cjs').workspace, 'local-state', 'vortex-agent-tests'), 'tracked-stage-');
  const owner = 'reviewed-collection';
  const stage = path.join(root, owner);
  fs.mkdirSync(path.join(stage, 'patches'), { recursive: true });
  const files = { 'collection.json': '{}', 'patches/stock (v1).diff': 'delta' };
  for (const [file, bytes] of Object.entries(files)) fs.writeFileSync(path.join(stage, file), bytes);
  const stagedRootFiles = Object.fromEntries(Object.entries(files)
    .map(([file, bytes]) => [file, createHash('sha256').update(bytes).digest('hex')]));
  const verify = await proveStagedReview(root, owner, { stagedRootFiles });
  assert.doesNotThrow(verify);
  fs.writeFileSync(path.join(stage, 'patches/stock (v1).diff'), 'wrong');
  assert.throws(verify, /TRACKED_REVIEW_STAGED_CHANGED/);
  await assert.rejects(proveStagedReview(root, owner, { stagedRootFiles }), /TRACKED_REVIEW_STAGED_CHANGED/);
  await assert.rejects(proveStagedReview(root, '../other', { stagedRootFiles }), /TRACKED_REVIEW_OWNER_PATH_INVALID/);
});
