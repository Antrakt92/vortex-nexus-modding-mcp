import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deflateRawSync, crc32 } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectOwnZip, prepareOwnHelper, SUPPORTED_FAMILY, LIMITS } from './own-helper-binder.mjs';
import { verifyHelper, createHelperContents } from './prepare-native-helper.mjs';
import { inspectCollectionZip } from './own-zip.cjs';
import { createPrivateCollectionStage } from './private-collection-stage.cjs';
import { preparePrivateCollectionActivation } from './private-collection-activation.cjs';
import { fixtureDirectory } from './test-fixture-directory.cjs';
import { EventEmitter } from 'node:events';

const here = path.dirname(fileURLToPath(import.meta.url)), scratch = path.resolve(here, '../../../local-state');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const text = value => JSON.stringify(value, null, 2) + '\n';
function zip(entries) {
  const locals = [], centers = []; let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name), content = Buffer.from(entry.content ?? 'payload'), method = entry.method ?? 8;
    const compressed = method === 0 ? content : deflateRawSync(content);
    const packed = entry.tail ? Buffer.concat([compressed, Buffer.from(entry.tail)]) : compressed, flags = entry.flags ?? 0;
    const localExtra = entry.localExtra ?? Buffer.alloc(0), centralExtra = entry.centralExtra ?? Buffer.alloc(0);
    const local = Buffer.alloc(30), center = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(entry.localTimestamp ?? 0, 10);
    local.writeUInt32LE(crc32(content), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(content.length, 22); local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    center.writeUInt32LE(0x02014b50); center.writeUInt16LE(20, 4); center.writeUInt16LE(20, 6); center.writeUInt16LE(flags, 8); center.writeUInt16LE(method, 10);
    center.writeUInt32LE(entry.centralTimestamp ?? entry.localTimestamp ?? 0, 12);
    center.writeUInt32LE(crc32(content), 16); center.writeUInt32LE(packed.length, 20); center.writeUInt32LE(content.length, 24);
    center.writeUInt16LE(name.length, 28); center.writeUInt32LE(entry.attributes ?? 0, 38); center.writeUInt32LE(offset, 42);
    center.writeUInt16LE(centralExtra.length, 30);
    locals.push(local, name, localExtra, packed); centers.push(center, name, centralExtra); offset += local.length + name.length + localExtra.length + packed.length;
  }
  const central = Buffer.concat(centers), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(scratch, 'own-binder-test-'));
  t.after(() => { assert(root.startsWith(scratch + path.sep)); fs.rmSync(root, { recursive: true }); });
  const archive = path.join(root, 'Own-Example-LOCAL.zip'); fs.writeFileSync(archive, zip([{ name: 'r6/scripts/Own/Example.reds' }]));
  const proof = inspectOwnZip(fs.readFileSync(archive));
  const pkg = { key: 'own-Example', archive, fileName: path.basename(archive), expectedModId: 'Own-Example-LOCAL',
    bytes: proof.bytes, sha256: proof.sha256, md5: proof.md5, expectedUncompressedBytes: proof.expectedUncompressedBytes, payload: { ...proof.payload } };
  const source = path.join(root, 'variant.json');
  fs.writeFileSync(source, text({ schemaVersion: 1, variantKind: 'script-core', payloadSHA256: proof.payload }));
  const original = path.join(root, 'build-result.json'); fs.writeFileSync(original, text({ fixtureOnly: true }));
  const receipt = path.join(root, 'build-evidence.json'), receiptPackage = { ...pkg }; delete receiptPackage.archive;
  fs.writeFileSync(receipt, text({ schema: 'own-local-build-evidence/1', projectId: 'example/own', sourceCommit: 'a'.repeat(40),
    sourceManifestSHA256: sha(fs.readFileSync(source)), package: receiptPackage, retainedPayload: [],
    evidence: [{ path: original, sha256: sha(fs.readFileSync(original)) }] }));
  const plan = { schema: 'own-local-helper-plan/1', family: SUPPORTED_FAMILY.id, gameId: SUPPORTED_FAMILY.gameId,
    targetProfileId: SUPPORTED_FAMILY.profileId, expectedHostVersion: SUPPORTED_FAMILY.hostVersion,
    sourceHostSHA256: SUPPORTED_FAMILY.appAsarSHA256, package: pkg,
    provenance: { projectId: 'example/own', sourceCommit: 'a'.repeat(40), sourceManifest: { path: source, sha256: sha(fs.readFileSync(source)) },
      buildReceipt: { path: receipt, sha256: sha(fs.readFileSync(receipt)) } } };
  const planFile = path.join(root, 'plan.json'), output = path.join(root, 'held');
  const save = () => { const bytes = Buffer.from(text(plan)); fs.writeFileSync(planFile, bytes); return sha(bytes); };
  return { root, plan, planFile, output, save, original, receipt, source,
    args: () => ({ reference: process.env.VORTEX_OWN_HELPER_REFERENCE ?? path.join(root, 'no-reference'),
      planFile, output, planSHA256: save() }) };
}

test('reviewed collection ZIP accepts the exact root recipe and UTF-8 patches only', () => {
  const name = 'patches/Player Faces — selected textures/archive/pc/mod/face.archive.diff';
  const entries = [{ name: 'collection.json', content: '{}' }, { name, flags: 0x800 }];
  const { payload, crcVerified } = inspectCollectionZip(zip(entries));
  assert.deepEqual({ ...payload }, { 'collection.json': sha(Buffer.from('{}')), [name]: sha(Buffer.from('payload')) });
  assert.equal(crcVerified, true);
  assert.throws(() => inspectOwnZip(zip(entries)), /OWN_BINDER_UNSAFE_PAYLOAD_PATH/);
  assert.throws(() => inspectCollectionZip(zip([entries[1]])), /COLLECTION_ZIP_RECIPE_REQUIRED/);
});

test('reviewed collection ZIP refuses unexpected members, unsafe paths and unflagged Unicode', () => {
  const recipe = { name: 'collection.json' };
  for (const entry of [
    { name: 'r6/scripts/example.reds' },
    { name: 'patches/../elsewhere.diff' },
    { name: 'patches/bad:stream.diff' },
    { name: 'patches/Player Faces — selected textures/a.diff' },
  ]) assert.throws(() => inspectCollectionZip(zip([recipe, entry])), /COLLECTION_ZIP_|OWN_BINDER_UNSAFE_PAYLOAD_PATH/);
});

const privateStageCases = [
  { title: 'installs only its disabled root (new flag)' },
  { title: 'installs only its disabled root (retained flag)', retainFlag: true, importInfo: {meta:{gameId:3333}} },
  { title: 'does not install an import resolved to Nexus', importInfo: {source:'nexus'}, failure: 'IMPORTED_IDENTITY_CHANGED' },
  { title: 'does not install an import carrying a collection revision', importInfo: {ids:{revisionId:42}}, failure: 'IMPORTED_IDENTITY_CHANGED' },
  { title: 'does not install an import carrying a Nexus file ID', importInfo: {meta:{details:{fileId:42}}}, failure: 'IMPORTED_IDENTITY_CHANGED' },
  { title: 'stops polling an import reported failed by Vortex', importState: 'failed', failure: 'IMPORT_REQUIRES_USER_ATTENTION' },
  { title: 'refuses a concurrent uninstall immediately before import', busyAt: 'import' },
  { title: 'refuses concurrent dependency preparation immediately before install', busyAt: 'install' },
  { title: 'refuses a numeric string in the recipe before import', recipeSize: '8', badRecipe: true },
  { title: 'refuses a numeric size that differs from its review before import', recipeSize: 9, badRecipe: true },
  { title: 'refuses a different download checksum before import', recipeSource:{md5:'f'.repeat(32)}, badRecipe:true },
  { title: 'refuses an explicit tag different from its review before import', recipeSource:{tag:'wrong'}, badRecipe:true },
  { title: 'refuses an optional member before import', recipeMod:{optional:true}, badRecipe:true },
  { title: 'refuses a different install phase before import', recipeMod:{phase:1}, badRecipe:true },
  { title: 'refuses a non-exact update policy before import', recipeSource:{updatePolicy:'prefer'}, badRecipe:true },
  { title: 'refuses hardcoded installer choices before import', recipeMod:{choices:{}}, badRecipe:true },
  { title: 'refuses member file overrides before import', recipeMod:{fileOverrides:[]}, badRecipe:true },
  { title: 'refuses another game domain before import', recipeMod:{domainName:'skyrimspecialedition'}, badRecipe:true },
  { title: 'accepts a tagless recipe while leaving native tag binding to the post-check', recipeSource:{tag:undefined,md5:'A'.repeat(32)} },
  { title: 'refuses a successful callback past the native deadline', expireDuring: 'callback', failure: 'NATIVE_TIMEOUT' },
  { title: 'refuses a finished import first read past its settlement deadline', expireDuring: 'import-read', failure: 'IMPORT_NOT_SETTLED' },
];
for (const {title,retainFlag,importInfo,importState = 'finished',expireDuring,failure,
  recipeSize = 8,badRecipe,recipeMod,recipeSource,busyAt} of privateStageCases) test(`private native stage ${title}`, async t => {
  const root = fixtureDirectory(t, scratch, 'reviewed-stage-');
  const gamePath = path.join(root, 'game'), stagingPath = path.join(root, 'stage');
  const downloadPath = path.join(root, 'downloads'), inbox = path.join(root, 'collection-inbox');
  const reviewRoot = path.join(root, 'collection-review');
  for (const dir of [gamePath, stagingPath, downloadPath, inbox, reviewRoot]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(gamePath, 'vortex.deployment.json'), '{"files":[]}');
  const gameId = 'cyberpunk2077', profileId = 'active', modId = 'test-collection', downloadId = 'newDownload';
  const name = modId + '.zip';
  const md5 = 'a'.repeat(32);
  const recipe = JSON.stringify({mods:[{domainName:gameId, ...recipeMod,
    source:{type:'nexus',modId:1,fileId:2,fileSize:recipeSize,md5,tag:'one',...recipeSource}}]});
  const bytes = zip([{ name: 'collection.json', content: recipe }]);
  fs.writeFileSync(path.join(inbox, name), bytes);
  const recipeHash = sha(Buffer.from(recipe));
  const review = { schema: 'required-nexus-collection-review/1', candidateArchiveBytes: bytes.length,
    candidateArchiveSHA256: sha(bytes), recipeSHA256: recipeHash, stagedRootFiles: { 'collection.json': recipeHash },
    required: [{ index: 0, tag: 'one', modId: 1, fileId: 2, archiveBytes: 8, originalMD5: md5, originalSHA256: 'b'.repeat(64), fileList: [] }],
    patches: [] };
  const body = JSON.stringify(review), trackedReviewSHA256 = sha(Buffer.from(body));
  fs.writeFileSync(path.join(reviewRoot, trackedReviewSHA256 + '.json'), body);
  const state = { session: { base: {activity:{}}, collections: {}, notifications: { dialogs: [] } },
    settings: { profiles: { nextProfileId: profileId } },
    persistent: { mods: {}, downloads: { files: {} }, profiles: { active: { gameId, modState: {
      ...(retainFlag ? { [modId]: { enabled: false, enabledTime: 17 } } : {}),
    } }, dev: { gameId, modState: { keep: { enabled: true } } } } } };
  const events = new EventEmitter();
  let time = 0;
  if (expireDuring) t.mock.method(performance, 'now', () => time);
  events.on('import-downloads', ([file], cb, copy) => {
    assert.equal(file, path.join(inbox, name)); assert.equal(copy, true);
    state.persistent.downloads.files[downloadId] = { state: importState, game: [gameId], localPath: name, modInfo: importInfo };
    if (expireDuring === 'callback') time = 45000;
    cb([downloadId]);
  });
  events.on('start-install-download', (id, options, cb) => {
    assert.equal(id, downloadId); assert.deepEqual(options, { allowAutoEnable: false, profileId });
    const stage = path.join(stagingPath, modId);
    fs.mkdirSync(stage);
    fs.writeFileSync(path.join(stage, 'collection.json'), recipe);
    state.persistent.mods[gameId] = { [modId]: { state: 'installed', type: 'collection', archiveId: downloadId, installationPath: modId,
      rules: [{ type: 'requires', phase: 0, extra: {}, reference: { tag: 'one', gameId, fileSize: 8, fileMD5: md5,
        repo: { repository: 'nexus', campaign: 'collection', gameId, modId: 1, fileId: 2 } } }] } };
    if (!retainFlag) state.persistent.profiles.active.modState[modId] = { enabled: false };
    cb(null, modId);
  });
  const admit = async () => ({ hostVersion: '2.11.0' });
  admit.revalidate = () => {};
  let terminalReads = 0;
  const stage = createPrivateCollectionStage({ getState() {
    if (expireDuring === 'import-read' && state.persistent.downloads.files[downloadId]) time = 15000;
    if (state.persistent.downloads.files[downloadId]?.state === 'failed')
      assert.equal(++terminalReads, 1, 'a terminal transfer should not be polled again');
    return state;
  }, events }, admit, root);
  let effectCount = 0, completion;
  const args = { gameId, profileId, gamePath, stagingPath, downloadPath, modId, trackedReviewSHA256 };
  const proveArchive = async proof => {
    assert.deepEqual(proof, { downloadId, size: bytes.length, sha256: sha(bytes) });
    return () => {};
  };
  const apply = (beforeEffect = () => {}) => stage(args, (run, eligible) => {
    beforeEffect(); eligible(); effectCount++; return run();
  }, verify => { completion = verify; }, proveArchive);
  if (busyAt) {
    await assert.rejects(apply(() => {
      if (effectCount === 0 && busyAt === 'import') {
        state.session.base.activity['mods-uninstalling'] = ['other'];
      } else if (effectCount === 1 && busyAt === 'install') {
        state.session.base.activity.dependencies = ['gathering'];
      }
    }), /HOST_BUSY/);
    assert.equal(effectCount, busyAt === 'import' ? 0 : 1);
    assert.equal(completion, undefined);
    assert.deepEqual(state.persistent.mods, {});
    assert.deepEqual(Object.keys(state.persistent.downloads.files), busyAt === 'import' ? [] : [downloadId]);
    return;
  }
  if (badRecipe) {
    await assert.rejects(apply(), /COLLECTION_WIZARD_PRIVATE_RECIPE_SOURCE_CHANGED/);
    assert.equal(effectCount, 0);
    assert.deepEqual(state.persistent.downloads.files, {});
    assert.deepEqual(state.persistent.mods, {});
    return;
  }
  if (failure) {
    await assert.rejects(apply(), {message:'COLLECTION_WIZARD_PRIVATE_' + failure});
    assert.equal(effectCount, 1);
    assert.equal(completion, undefined);
    assert.equal(state.persistent.mods[gameId]?.[modId], undefined);
    return;
  }
  for (const transferState of ['init', 'started', 'finalizing', 'pending', 'queued']) {
    state.persistent.downloads.files.other = { state: transferState };
    await assert.rejects(apply(), /HOST_BUSY/);
    delete state.persistent.downloads.files.other;
  }
  state.persistent.mods[gameId] = { other: { state: 'installing' } };
  await assert.rejects(apply(), /HOST_BUSY/);
  delete state.persistent.mods[gameId];
  await assert.rejects(apply(() => {
    state.persistent.downloads.files.other = { state: 'started' };
  }), /HOST_BUSY/);
  delete state.persistent.downloads.files.other;
  state.persistent.profiles.dev.modState[modId] = { enabled: true };
  await assert.rejects(apply(), /ROOT_NOT_DISABLED/);
  delete state.persistent.profiles.dev.modState[modId];
  for (const [file, code] of [
    [path.join(stagingPath, modId + '.installing'), 'ROOT_COLLISION'],
    [path.join(downloadPath, name + '.part'), 'DOWNLOAD_COLLISION'],
  ]) {
    fs.mkdirSync(file);
    try { await assert.rejects(apply(), { message: 'COLLECTION_WIZARD_PRIVATE_' + code }); }
    finally { fs.rmdirSync(file); }
  }
  assert.equal(effectCount, 0);
  const result = await apply();
  assert.equal(result.enabled, false);
  assert.equal(effectCount, 2);
  assert.doesNotThrow(completion);
  const flag = state.persistent.profiles.active.modState[modId];
  assert.deepEqual(flag, retainFlag ? { enabled: false, enabledTime: 17 } : { enabled: false });
  if (retainFlag) {
    flag.enabledTime++;
    assert.throws(completion, /COLLATERAL_STATE_CHANGED/);
    flag.enabledTime--;
  }
  state.persistent.profiles.dev.modState.keep.enabled = false;
  assert.throws(completion, /COLLATERAL_STATE_CHANGED/);
  state.persistent.profiles.dev.modState.keep.enabled = true;
  const selectors = { activeGameId: () => gameId, activeProfileId: () => profileId };
  const prepare = () => preparePrivateCollectionActivation({ getState: () => state, events }, selectors,
    { ...args, downloadId }, admit, proveArchive, root);
  await assert.rejects(prepare, /NEXUS_AUTH_REQUIRED/);
  state.persistent.nexus = { userInfo: {} };
  const activation = await prepare();
  assert.equal(activation.targets.length, 1);
  assert.deepEqual(activation.validate(), activation.targets);
  state.persistent.mods[gameId].incumbent = { state: 'installed', type: 'collection' };
  state.persistent.profiles.active.modState.incumbent = { enabled: true };
  await assert.rejects(prepare, /COMPETING_COLLECTION_ENABLED/);
  delete state.persistent.profiles.active.modState.incumbent;
  delete state.persistent.mods[gameId].incumbent;
  state.session.collections.activeSession = { collectionId: 'another-collection' };
  assert.throws(activation.validate, /HOST_BUSY/);
  delete state.session.collections.activeSession;
  state.persistent.downloads.files[downloadId].modInfo = { ids: { revisionId: 42 } };
  assert.throws(activation.validate, /LOCAL_ORIGIN_CHANGED/);
  delete state.persistent.downloads.files[downloadId].modInfo;
  state.settings.profiles.nextProfileId = 'dev';
  assert.throws(activation.validate, /LOCAL_ORIGIN_CHANGED/);
  state.settings.profiles.nextProfileId = profileId;
  state.persistent.profiles.dev.modState.keep.enabled = false;
  assert.throws(activation.validate, /ACTIVATION_BASELINE_CHANGED/);
  state.persistent.profiles.dev.modState.keep.enabled = true;
  assert.equal(effectCount, 2);
  delete state.persistent.nexus;
  fs.writeFileSync(path.join(stagingPath, modId, 'extra.txt'), 'unexpected');
  assert.throws(completion, /STAGED_INVENTORY_CHANGED/);
  assert.throws(activation.validate, /STAGED_INVENTORY_CHANGED/);
});

test('bounded ZIP proof checks actual bytes, hashes, CRC and the complete payload without extraction', () => {
  const bytes = zip([{ name: 'r6/scripts/Own/a.reds', content: 'first' }, { name: 'bin/x64/Own.dll', content: 'second', method: 0 }]);
  const result = inspectOwnZip(bytes);
  assert.equal(result.sha256, sha(bytes)); assert.equal(result.bytes, bytes.length);
  assert.equal(result.expectedUncompressedBytes, 11); assert.equal(result.payloadFiles, 2); assert.equal(result.crcVerified, true);
  assert.deepEqual({ ...result.payload }, { 'r6/scripts/Own/a.reds': sha('first'), 'bin/x64/Own.dll': sha('second') });
  const reserved = inspectOwnZip(zip([{ name: '__proto__', content: 'retained' }]));
  assert.equal(Object.hasOwn(reserved.payload, '__proto__'), true); assert.equal(reserved.payload.__proto__, sha('retained'));
});
test('ZIP paths reject traversal, Windows aliases/devices, Unicode, FOMOD and override instructions', () => {
  for (const name of ['../escape', '/absolute', 'C:/absolute', 'r6/a:stream', 'r6/a\\b', 'r6/NUL.txt', 'r6/file.',
    'r6/file ', 'r6//a', 'r6/./a', 'r6/' + 'a'.repeat(256), 'r6/Ð¿ÑƒÑ‚ÑŒ', 'fomod/ModuleConfig.xml', 'r6/vortex_override_instructions.json'])
    assert.throws(() => inspectOwnZip(zip([{ name }])), /OWN_BINDER_UNSAFE_PAYLOAD_PATH|OWN_BINDER_UNSUPPORTED_INSTALLER/);
  for (const names of [['r6/a', 'R6/A'], ['r6/a', 'r6/a/b'], ['r6/a', 'r6/a']])
    assert.throws(() => inspectOwnZip(zip(names.map(name => ({ name })))), /OWN_BINDER_DUPLICATE_ZIP_PATH/);
  assert.throws(() => inspectOwnZip(zip([{ name: 'R6/a' }, { name: 'r6/b' }])), /OWN_BINDER_CASE_COLLISION/);
});
test('ZIP proof refuses encrypted/described/special/unsupported/corrupt or oversized archives', () => {
  for (const entry of [{ flags: 1 }, { flags: 8 }, { method: 12 }, { attributes: (0xa000 << 16) >>> 0 }])
    assert.throws(() => inspectOwnZip(zip([{ name: 'r6/file', ...entry }])), /OWN_BINDER_UNSUPPORTED_ZIP/);
  assert.throws(() => inspectOwnZip(zip([{ name: 'r6/file', attributes: 0x10 }])), /OWN_BINDER_UNSUPPORTED_ZIP/);
  const corrupt = zip([{ name: 'r6/file', method: 0 }]); corrupt[30 + 'r6/file'.length] ^= 1;
  assert.throws(() => inspectOwnZip(corrupt), /OWN_BINDER_ZIP_CONTENT_INVALID/);
  assert.throws(() => inspectOwnZip(zip([{ name: 'r6/file', tail: 'trailing data' }])), /OWN_BINDER_ZIP_CONTENT_INVALID/);
  const over = zip([{ name: 'r6/file' }]); const central = over.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  over.writeUInt32LE(LIMITS.entryBytes + 1, central + 24);
  assert.throws(() => inspectOwnZip(over), /OWN_BINDER_UNSUPPORTED_ZIP/);
  assert.throws(() => inspectOwnZip(Buffer.alloc(LIMITS.archiveBytes + 1)), /OWN_BINDER_ARCHIVE_LIMIT/);
});
test('stock-package proof accepts ordinary DOS timestamps without claiming worker admission', () => {
  const dosDate = (46 << 9) | (11 << 5) | 25, dosTime = (6 << 11) | (30 << 5) | 1;
  const localTimestamp = (dosDate << 16) | dosTime;
  for (const method of [0, 8]) {
    for (const centralTimestamp of [localTimestamp, localTimestamp + 1]) {
      const entry = {name: 'r6/scripts/Own.reds', content: 'ordinary own payload', method,
        localTimestamp, centralTimestamp};
      const verified = inspectOwnZip(zip([entry]));
      assert.equal(verified.payload[entry.name], sha(entry.content));
    }
  }
});
test('ZIP alternate-name/Unix and unreviewed timestamp extras cannot change the verified path projection', () => {
  for (const kind of [0x7075, 0x554e, 0x756e, 0x0001, 0x5455]) {
    const data = Buffer.from('fomod/ModuleConfig.xml'), extra = Buffer.alloc(4 + data.length);
    extra.writeUInt16LE(kind); extra.writeUInt16LE(data.length, 2); data.copy(extra, 4);
    for (const field of ['localExtra', 'centralExtra'])
      assert.throws(() => inspectOwnZip(zip([{ name: 'r6/visible.reds', [field]: extra }])), /OWN_BINDER_UNSUPPORTED_ZIP/);
  }
});
test('unknown plan fields, host/profile/family and duplicate JSON keys fail before reference preparation', t => {
  for (const patch of [{ targetProfileId: 'another' }, { expectedHostVersion: '2.9.2' }, { family: 'generic' }, { activationApproved: true }]) {
    const f = fixture(t); Object.assign(f.plan, patch);
    assert.throws(() => prepareOwnHelper(f.args()), /OWN_BINDER_PLAN_REQUIRED|OWN_BINDER_UNSUPPORTED_FAMILY/);
    assert(!fs.existsSync(f.output));
  }
  const f = fixture(t), args = f.args();
  const bytes = Buffer.from(text(f.plan).replace('"schema":', '"schema":"duplicate",\n  "schema":'));
  fs.writeFileSync(f.planFile, bytes); args.planSHA256 = sha(bytes);
  assert.throws(() => prepareOwnHelper(args), /OWN_BINDER_INVALID_JSON/);
});
test('plan pin, new output and ordinary path checks reject before any output write', t => {
  const f = fixture(t), args = f.args();
  assert.throws(() => prepareOwnHelper({ ...args, planSHA256: '0'.repeat(64) }), /OWN_BINDER_PLAN_PIN_MISMATCH/);
  fs.mkdirSync(f.output); assert.throws(() => prepareOwnHelper(args), /OWN_BINDER_NEW_OUTPUT_REQUIRED/);
  assert.deepEqual(fs.readdirSync(f.output), []);
});
test('binder rejects root proto payload unsupported by the pinned runtime tree', t => {
  const f = fixture(t); f.plan.package.payload = JSON.parse('{"__proto__":"' + 'a'.repeat(64) + '"}');
  assert.throws(() => prepareOwnHelper(f.args()), /OWN_BINDER_UNSUPPORTED_PAYLOAD/); assert(!fs.existsSync(f.output));
  f.plan.package.payload = { 'r6/__folder_managed_by_vortex': 'a'.repeat(64) };
  assert.throws(() => prepareOwnHelper(f.args()), /OWN_BINDER_UNSUPPORTED_PAYLOAD/); assert(!fs.existsSync(f.output));
});
test('even a coherent receipt cannot assign an owner different from pinned native archive-name derivation', t => {
  const f = fixture(t), receipt = JSON.parse(fs.readFileSync(f.receipt));
  f.plan.package.expectedModId = 'Different-owner'; receipt.package.expectedModId = 'Different-owner';
  fs.writeFileSync(f.receipt, text(receipt)); f.plan.provenance.buildReceipt.sha256 = sha(fs.readFileSync(f.receipt));
  assert.throws(() => prepareOwnHelper(f.args()), /OWN_BINDER_NATIVE_OWNER_DIFFERS/); assert(!fs.existsSync(f.output));
});

test('actual pinned own-local family retargets the whole verified package into an inert complete code kit',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE }, t => {
    const f = fixture(t), args = f.args(), before = fs.readdirSync(f.root).sort();
    const plan = prepareOwnHelper(args); assert.equal(plan.status, 'plan'); assert.equal(plan.installReady, false);
    assert.deepEqual(fs.readdirSync(f.root).sort(), before); assert(!fs.existsSync(f.output));
    if (process.platform !== 'win32') return;
    const result = prepareOwnHelper({ ...args, apply: true }); assert.equal(result.status, 'own-helper-held');
    assert.equal(verifyHelper(f.output).status, 'code-contract-verified');
    const cfg = JSON.parse(fs.readFileSync(path.join(f.output, 'reviewed.prepared.json')));
    assert.deepEqual(cfg.packages, [{ ...f.plan.package, expectedEnabled: false, oldEnabledModIds: [], expectedType: '' }]);
    assert.equal(cfg.health, null); assert.equal(cfg.pluginPath, null);
    for (const name of ['baselineFile', 'sourcePins', 'processGuard', 'interlocks', 'nativeTempPath', 'sourceParityPins', 'reviewedPeerExtensions'])
      assert.equal(cfg[name], null, name);
    for (const name of ['reviewed.json', 'READY.prepared.json', 'frozen.json', 'root-ready.json', 'host.prepared.ps1', 'test-engine.cjs'])
      assert(!fs.existsSync(path.join(f.output, name)), name);
    const map = JSON.parse(fs.readFileSync(path.join(f.output, 'COPY-MAP.prepared.json')));
    assert.equal(map.length, Object.keys(cfg.modulePins).length + 3);
    assert(map.some(r => r.source === 'info.prepared.json' && r.sha256 === null));
    const proof = JSON.parse(fs.readFileSync(path.join(f.output, 'BINDER-PROOF.json')));
    assert.equal(proof.sourceReferenceSHA256, SUPPORTED_FAMILY.entrySHA256); assert.equal(proof.planSHA256, args.planSHA256);
    assert.equal(proof.sourceBuildAcceptanceRequiresReview, true); assert.equal(proof.sourceBuildAcceptanceVerified, false);
    const scope = execFileSync(process.execPath, [path.join(f.output, 'test-package-scope.cjs')], { encoding: 'utf8' });
    assert.equal(JSON.parse(scope).actualPreparedPackageScopeVerified, true);
  });
test('reference drift, prior controls and old hidden bindings cannot be adopted',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE }, t => {
    const f = fixture(t), args = f.args(), reference = path.join(f.root, 'reference'); fs.mkdirSync(reference);
    for (const name of ['index.prepared.js', ...Object.keys(SUPPORTED_FAMILY.modules)])
      fs.copyFileSync(path.join(args.reference, name), path.join(reference, name));
    const local = { ...args, reference };
    for (const name of ['reviewed.json', 'READY.prepared.json', 'frozen.json', 'root-ready.json', 'capture-ready.json',
      'attempt.json.pending', 'preflight-failed.json', 'completed.json', 'HOST-start.json']) {
      const file = path.join(reference, name); fs.writeFileSync(file, '{}');
      assert.throws(() => prepareOwnHelper(local), /OWN_BINDER_ATTEMPTED_REFERENCE_REFUSED/); fs.unlinkSync(file);
    }
    fs.writeFileSync(path.join(reference, 'reviewed.prepared.json'), text({ oldLiveSentinel: 'must never be copied' }));
    if (process.platform === 'win32') {
      prepareOwnHelper({ ...local, apply: true });
      const config = JSON.parse(fs.readFileSync(path.join(f.output, 'reviewed.prepared.json')));
      assert(!Object.hasOwn(config, 'oldLiveSentinel'));
    }
    fs.appendFileSync(path.join(reference, 'engine.cjs'), '// changed');
    assert.throws(() => prepareOwnHelper({ ...local, output: path.join(f.root, 'drift') }), /OWN_BINDER_REFERENCE_DRIFT/);
  });
test('changed package/evidence/provenance are rejected before creating a kit',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE }, t => {
    for (const mode of ['md5', 'uncompressed', 'payload', 'receipt', 'original', 'archive']) {
      const f = fixture(t), args = f.args();
      if (mode === 'md5') f.plan.package.md5 = '0'.repeat(32);
      if (mode === 'uncompressed') f.plan.package.expectedUncompressedBytes++;
      if (mode === 'payload') f.plan.package.payload['r6/scripts/Own/Example.reds'] = '0'.repeat(64);
      if (mode === 'receipt') fs.appendFileSync(f.receipt, ' ');
      if (mode === 'original') fs.appendFileSync(f.original, ' ');
      if (mode === 'archive') fs.appendFileSync(f.plan.package.archive, ' ');
      args.planSHA256 = f.save();
      assert.throws(() => prepareOwnHelper(args), /OWN_BINDER_BUILD_RECEIPT_DIFFERS|OWN_BINDER_SOURCE_MANIFEST_DIFFERS|OWN_BINDER_EVIDENCE_CHANGED|OWN_BINDER_UNSUPPORTED_ZIP/);
      assert(!fs.existsSync(f.output));
    }
  });
test('ordinary JSON formatting and reordered receipt package fields preserve raw-pin validation',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE }, t => {
    const f = fixture(t), args = f.args(), receipt = JSON.parse(fs.readFileSync(f.receipt));
    receipt.package = Object.fromEntries(Object.entries(receipt.package).reverse());
    fs.writeFileSync(f.receipt, JSON.stringify(receipt).replace('example/own', 'ex\\u0061mple/own'));
    f.plan.provenance.buildReceipt.sha256 = sha(fs.readFileSync(f.receipt));
    fs.writeFileSync(f.planFile, text(f.plan).replaceAll('\n', '\r\n')); args.planSHA256 = sha(fs.readFileSync(f.planFile));
    assert.equal(prepareOwnHelper(args).status, 'plan'); assert(!fs.existsSync(f.output));
  });
test('explicit retained components must cover exactly the payload missing from the primary source manifest',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE }, t => {
    for (const mode of ['valid', 'missing', 'overlap', 'extra', 'changed', 'unused', 'duplicate']) {
      const f = fixture(t), args = f.args(), primary = JSON.parse(fs.readFileSync(f.source));
      const name = 'r6/scripts/Own/Example.reds';
      // Keep one primary source entry and add one independently retained file.
      fs.writeFileSync(f.plan.package.archive, zip([{ name }, { name: 'bin/x64/Keep.dll', content: 'native' }]));
      const proof = inspectOwnZip(fs.readFileSync(f.plan.package.archive));
      Object.assign(f.plan.package, { bytes: proof.bytes, sha256: proof.sha256, md5: proof.md5,
        expectedUncompressedBytes: proof.expectedUncompressedBytes, payload: { ...proof.payload } });
      const retainedFile = path.join(f.root, 'retained.json');
      fs.writeFileSync(retainedFile, text({ payloadSHA256: { 'bin/x64/Keep.dll': proof.payload['bin/x64/Keep.dll'] } }));
      const receipt = JSON.parse(fs.readFileSync(f.receipt)), receiptPackage = { ...f.plan.package }; delete receiptPackage.archive;
      receipt.package = receiptPackage;
      const component = { manifest: { path: retainedFile, sha256: sha(fs.readFileSync(retainedFile)) }, paths: ['bin/x64/Keep.dll'] };
      receipt.retainedPayload = [component];
      if (mode === 'missing') receipt.retainedPayload = [];
      if (mode === 'overlap') component.paths = [name];
      if (mode === 'extra') component.paths.push('bin/x64/Extra.dll');
      if (mode === 'changed') {
        fs.writeFileSync(retainedFile, text({ payloadSHA256: { 'bin/x64/Keep.dll': '0'.repeat(64) } }));
        component.manifest.sha256 = sha(fs.readFileSync(retainedFile));
      }
      if (mode === 'unused') component.paths = [];
      if (mode === 'duplicate') receipt.retainedPayload.push(structuredClone(component));
      fs.writeFileSync(f.receipt, text(receipt)); f.plan.provenance.buildReceipt.sha256 = sha(fs.readFileSync(f.receipt)); args.planSHA256 = f.save();
      assert.deepEqual(primary.payloadSHA256, { [name]: proof.payload[name] });
      if (mode === 'valid') assert.equal(prepareOwnHelper(args).status, 'plan');
      else assert.throws(() => prepareOwnHelper(args), /OWN_BINDER_RETAINED_PAYLOAD_DIFFERS|OWN_BINDER_SOURCE_COVERAGE_INCOMPLETE/);
      assert(!fs.existsSync(f.output));
    }
  });
test('shared content constructor has no filesystem reads and cannot mutate trusted maintained buffers',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE }, t => {
    const f = fixture(t), reference = process.env.VORTEX_OWN_HELPER_REFERENCE;
    const input = fs.readFileSync(path.join(reference, 'index.prepared.js'));
    const config = JSON.parse(fs.readFileSync(path.join(reference, 'reviewed.prepared.json')));
    const modules = new Map(Object.keys(config.modulePins).map(n => [n, fs.readFileSync(path.join(reference, n))]));
    const args = { input, config, modules, output: f.output, sourceSha256: sha(input) }, read = fs.readFileSync;
    let first, second;
    fs.readFileSync = () => { throw Error('CONSTRUCTOR_READ_FS'); };
    try {
      first = createHelperContents(args); first.get('physical-proof.cjs').fill(0); first.get('settlement.cjs').fill(0);
      second = createHelperContents(args);
    } finally { fs.readFileSync = read; }
    assert(!first.get('physical-proof.cjs').equals(second.get('physical-proof.cjs')));
    assert.equal(second.get('settlement.cjs').toString(), "'use strict';\nmodule.exports = require('./native-install-wait.cjs');\n");
    assert.equal(sha(second.get('physical-proof.cjs')), sha(fs.readFileSync(path.join(here, 'physical-proof.cjs'))));
  });
test('import-time maintained owner drift fails final verification before publication without refreshing pins',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE || process.platform !== 'win32' }, t => {
    const f = fixture(t), args = f.args(), read = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => path.resolve(file) === path.join(here, 'physical-proof.cjs')
      ? Buffer.from('simulated changed maintained source') : read(file, ...rest);
    try { assert.throws(() => prepareOwnHelper({ ...args, apply: true }), /STALE_HELPER_KIT/); }
    finally { fs.readFileSync = read; }
    assert(!fs.existsSync(f.output)); assert(!fs.readdirSync(f.root).some(n => n.startsWith('.own-helper-')));
  });
test('atomic publication preserves existing or concurrently created destinations and changed inputs',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE || process.platform !== 'win32' }, t => {
    const f = fixture(t), args = f.args(), rename = fs.renameSync;
    let racedIdentity;
    fs.renameSync = (source, target) => { fs.mkdirSync(target); racedIdentity = fs.statSync(target, { bigint: true }).ino; return rename(source, target); };
    try { assert.throws(() => prepareOwnHelper({ ...args, apply: true })); }
    finally { fs.renameSync = rename; }
    assert.equal(fs.statSync(f.output, { bigint: true }).ino, racedIdentity); assert.deepEqual(fs.readdirSync(f.output), []);
    assert(!fs.readdirSync(f.root).some(n => n.startsWith('.own-helper-')));
    const changed = fixture(t), input = changed.args(), mkdtemp = fs.mkdtempSync;
    fs.mkdtempSync = (...values) => { const temp = mkdtemp(...values); fs.appendFileSync(changed.plan.package.archive, 'changed'); return temp; };
    try { assert.throws(() => prepareOwnHelper({ ...input, apply: true }), /OWN_BINDER_INPUT_CHANGED/); }
    finally { fs.mkdtempSync = mkdtemp; }
    assert(!fs.existsSync(changed.output)); assert(!fs.readdirSync(changed.root).some(n => n.startsWith('.own-helper-')));
  });
test('partial owned writes can be cleaned but foreign replacements and packet additions are held',
  { skip: !process.env.VORTEX_OWN_HELPER_REFERENCE || process.platform !== 'win32' }, t => {
    const partial = fixture(t), write = fs.writeFileSync; let injected = false;
    fs.writeFileSync = (file, data, ...rest) => {
      if (typeof file === 'number' && !injected) {
        injected = true; write(file, data.subarray(0, 3)); throw Object.assign(Error('full fixture disk'), { code: 'ENOSPC' });
      }
      return write(file, data, ...rest);
    };
    try { assert.throws(() => prepareOwnHelper({ ...partial.args(), apply: true }), /full fixture disk/); }
    finally { fs.writeFileSync = write; }
    assert(!fs.existsSync(partial.output)); assert(!fs.readdirSync(partial.root).some(n => n.startsWith('.own-helper-')));
    for (const mode of ['replace-directory', 'replace-file', 'modify-file', 'add-file']) {
      const f = fixture(t), args = f.args(), read = fs.readFileSync; let temp;
      fs.readFileSync = (file, ...rest) => {
        if (!temp && path.basename(String(file)) === 'HELPER-KIT.json' && path.dirname(String(file)).includes('.own-helper-')) {
          temp = path.dirname(String(file));
          if (mode === 'replace-directory') {
            fs.renameSync(temp, temp + '-displaced'); fs.mkdirSync(temp); fs.writeFileSync(path.join(temp, 'engine.cjs'), 'foreign');
          } else if (mode === 'replace-file') {
            fs.unlinkSync(path.join(temp, 'engine.cjs')); fs.writeFileSync(path.join(temp, 'engine.cjs'), 'foreign');
          } else if (mode === 'modify-file') fs.appendFileSync(path.join(temp, 'engine.cjs'), 'foreign');
          else fs.writeFileSync(path.join(temp, 'foreign.txt'), 'foreign');
        }
        return read(file, ...rest);
      };
      try { assert.throws(() => prepareOwnHelper({ ...args, apply: true }), /OWN_BINDER_TEMP_CLEANUP_HELD/); }
      finally { fs.readFileSync = read; }
      assert(!fs.existsSync(f.output)); assert(temp && fs.existsSync(temp));
      if (mode === 'add-file') assert.equal(fs.readFileSync(path.join(temp, 'foreign.txt'), 'utf8'), 'foreign');
      else assert(fs.readFileSync(path.join(temp, 'engine.cjs'), 'utf8').includes('foreign'));
    }
  });
test('public CLI sanitizes filesystem failures without exposing local paths', t => {
  const f = fixture(t), args = f.args();
  assert.throws(() => execFileSync(process.execPath, [path.join(here, 'own-helper-binder.mjs'), '--reference', path.join(f.root, 'missing-reference'),
    '--plan', args.planFile, '--plan-sha256', args.planSHA256, '--output', args.output], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  error => { assert.equal(error.stderr, 'OWN_BINDER_PREPARATION_FAILED\n'); return true; });
});

test('worker own-local binder propagates explicit mode into held kit and complete copy map',
  {skip: !process.env.VORTEX_OWN_HELPER_REFERENCE || process.platform !== 'win32'}, t=>{
    const f=fixture(t),args={...f.args(),sourceProofMode:'worker'};
    const plan=prepareOwnHelper(args);assert.equal(plan.sourceProofMode,'worker');assert(!fs.existsSync(f.output));
    const result=prepareOwnHelper({...args,apply:true});assert.equal(result.installReady,false);assert.equal(result.activationGranted,false);
    assert.equal(verifyHelper(f.output).status,'code-contract-verified');
    const cfg=JSON.parse(fs.readFileSync(path.join(f.output,'reviewed.prepared.json'))), map=JSON.parse(fs.readFileSync(path.join(f.output,'COPY-MAP.prepared.json')));
    assert.equal(cfg.sourceProofMode,'worker');assert.equal(cfg.sourceProof,null);
    for(const name of ['helper-source-proof.cjs','helper-source-scope.cjs','guard-poller.cjs','file-proof-client.cjs','file-proof-worker.cjs','file-proof-backend.cjs','file-proof-child-client.cjs','file-proof-child.cjs']) {
      assert.equal(cfg.modulePins[name],sha(fs.readFileSync(path.join(f.output,name))));
      assert.equal(map.find(row=>row.destination===name).sha256,cfg.modulePins[name]);
    }
    assert(result.missingBindings.some(value=>value.includes('source-proof')));
    const index=fs.readFileSync(path.join(f.output,'index.prepared.js'),'utf8');new vm.Script(index);
    const proof=JSON.parse(fs.readFileSync(path.join(f.output,'BINDER-PROOF.json')));assert.equal(proof.sourceProof,null);assert.equal(proof.sourceProofMode,'worker');
    const file=path.join(f.output,'helper-source-scope.cjs');fs.appendFileSync(file,'\n// drift');assert.throws(()=>verifyHelper(f.output),/HELPER_KIT_DRIFT/);
  });
test('binder refuses invalid source proof modes before opening inputs or creating output',t=>{
  const f=fixture(t);assert.throws(()=>prepareOwnHelper({...f.args(),sourceProofMode:'auto'}),/OWN_BINDER_INVALID_SOURCE_PROOF_MODE/);assert(!fs.existsSync(f.output));
});

function completePlaceholderReference(f) {
  const reference = path.join(f.root, 'private-reference'); fs.mkdirSync(reference);
  for (const name of ['index.prepared.js', ...Object.keys(SUPPORTED_FAMILY.modules)])
    fs.writeFileSync(path.join(reference, name), 'PRIVATE_REFERENCE_CONTENT');
  return reference;
}
test('CLI reports missing mandatory reference entry or module before hash work without leaking private paths', t => {
  for (const missing of ['index.prepared.js', 'local-import-readiness.cjs']) {
    const f = fixture(t), args = f.args(), reference = completePlaceholderReference(f);
    fs.unlinkSync(path.join(reference, missing));
    assert.throws(() => execFileSync(process.execPath, [path.join(here, 'own-helper-binder.mjs'),
      '--reference', reference, '--plan', args.planFile, '--plan-sha256', args.planSHA256, '--output', args.output],
    {encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe']}), error => {
      assert.equal(error.status, 1); assert.equal(error.stdout, '');
      assert.equal(error.stderr, 'OWN_BINDER_REFERENCE_MISSING\n');
      assert(!error.stderr.includes(reference)); assert(!error.stderr.includes(missing));
      assert(!error.stderr.includes('PRIVATE_REFERENCE_CONTENT')); return true;
    });
    assert.equal(fs.existsSync(f.output), false);
  }
});

test('reference preflight preserves drift, reparse and permission refusal rather than mislabeling them missing', t => {
  const f = fixture(t), args = f.args(), reference = completePlaceholderReference(f);
  assert.throws(() => prepareOwnHelper({...args, reference}), /OWN_BINDER_REFERENCE_DRIFT/);
  const leaf = path.join(reference, 'local-import-readiness.cjs'), lstat = fs.lstatSync;
  const denied = Object.assign(Error('private permission detail'), {code: 'EACCES'});
  try {
    fs.lstatSync = (file, ...rest) => {if (path.resolve(file) === leaf) throw denied; return lstat(file, ...rest);};
    assert.throws(() => prepareOwnHelper({...args, reference}), error => error === denied);
  } finally {fs.lstatSync = lstat;}
  fs.unlinkSync(leaf); fs.symlinkSync(path.join(f.root, 'absent-link-target'), leaf, 'file');
  assert.throws(() => prepareOwnHelper({...args, reference}), /OWN_BINDER_REPARSE_PATH/);
  assert.equal(fs.existsSync(f.output), false);
});
