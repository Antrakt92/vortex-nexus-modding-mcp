import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import installer from './local-archive-install.cjs';
import guard from './guard.cjs';
import receipts from './receipts.cjs';
import diagnostics from './install-diagnostics.cjs';

const { installLocalArchive } = installer;
const G = 'cyberpunk2077', P = 'active', ID = 'Own-Test';
const payloadPath = 'archive/pc/mod/own_test.archive';
const payload = Buffer.from('own bounded synthetic mod payload\n');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function zip(...paths) {
  const packed = deflateRawSync(payload), crc = crc32(payload);
  const blocks = [], records = [];
  let offset = 0;
  for (const entryPath of paths) {
    const name = Buffer.from(entryPath), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(payload.length, 22); local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(payload.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    if (paths.length > 1) central.writeUInt32LE(0o644 << 16, 38);
    blocks.push(local, name, packed);
    records.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const end = Buffer.alloc(22), directory = Buffer.concat(records);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(paths.length, 8); end.writeUInt16LE(paths.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...blocks, directory, end]);
}

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-archive-install-test-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const archivePath = path.join(root, ID + '.zip'), stagingPath = path.join(root, 'staging');
  const downloadPath = path.join(root, 'downloads'), gamePath = path.join(root, 'game');
  for (const dir of [stagingPath, downloadPath, gamePath]) fs.mkdirSync(dir);
  const entryPath = options.payloadPath ?? payloadPath;
  const bytes = zip(entryPath); fs.writeFileSync(archivePath, bytes);
  const oldPath = path.join(stagingPath, 'previous', 'old.txt');
  fs.mkdirSync(path.dirname(oldPath)); fs.writeFileSync(oldPath, 'preserved staging');
  const gameFile = path.join(gamePath, 'old.txt'); fs.writeFileSync(gameFile, 'preserved game');
  const state = { session: { activeProfileId: P }, persistent: {
    mods: { [G]: { previous: { id: 'previous', state: 'installed', installationPath: 'previous' } },
      othergame: { separate: { id: 'separate', installationPath: 'separate' } } },
    profiles: {
      [P]: { id: P, gameId: G, modState: { previous: { enabled: true } } },
      other: { id: 'other', gameId: G, modState: { previous: { enabled: false } } },
    },
    downloads: { files: { older: { state: 'finished', game: [G], localPath: 'previous.zip' } } },
  } };
  const baseline = structuredClone(state.persistent), hooks = new Map(), calls = [], guards = new EventEmitter();
  let effectCount = 0, checkCount = 0, hostChecks = 0, nativeError, replacementReached = false;
  let started; const installationStarted = new Promise(resolve => { started = resolve; });
  const api = {
    getState: () => state,
    onAsync: (name, handler) => hooks.set(name, handler),
    lookupModMeta: async () => options.metadata ?? [],
    events: {
      prependListener: (...args) => guards.prependListener(...args),
      removeListener: (...args) => guards.removeListener(...args),
      emit(name, ...args) {
      guards.emit(name, ...args);
      calls.push({ name, args });
      if (options.missingListener === name) return false;
      if (name === 'import-downloads') {
        const [[archive], callback] = args;
        const id = options.importId ?? 'newdownload';
        fs.copyFileSync(archive, path.join(downloadPath, path.basename(archive)));
        state.persistent.downloads.files[id] = { state: options.importState ?? 'finished', game: [G], localPath: path.basename(archive) };
        queueMicrotask(() => callback([id]));
      } else if (name === 'start-install-download') {
        const [downloadId, installOptions, callback] = args;
        started();
        if (options.timeout) return true;
        void (async () => {
          const imported = path.join(downloadPath, ID + '.zip');
          if (options.changedImport === 'mutate') fs.writeFileSync(imported, 'changed after initial proof');
          if (options.changedImport === 'swap') {
            fs.renameSync(imported, imported + '.retained');
            fs.copyFileSync(archivePath, imported);
          }
          if (options.contextDrift) state.session.activeProfileId = 'other';
          const download = state.persistent.downloads.files[downloadId];
          const info = { download: options.alternateHookPath ? { ...download, localPath: 'alternate/' + download.localPath } : download };
          await hooks.get('will-install-mod')(G, downloadId, ID, info);
          if (options.lateMetadata) info.meta = { fileId: 123 };
          if (info.meta) {
            replacementReached = true;
            state.persistent.profiles[P].modState.previous.enabled = false;
            fs.writeFileSync(oldPath, 'replacement reached');
          }
          const staged = path.join(stagingPath, ID, entryPath);
          fs.mkdirSync(path.dirname(staged), { recursive: true }); fs.writeFileSync(staged, payload);
          if (options.extraStagedFile) fs.writeFileSync(path.join(path.dirname(staged), 'unexpected.txt'), 'fixture extra');
          state.persistent.mods[G][ID] = { id: ID, state: 'installed', installationPath: ID, archiveId: downloadId };
          if (options.installedLink !== undefined) download.installed = options.installedLink;
          state.persistent.profiles[installOptions.profileId].modState[ID] ??= { enabled: false };
          if (options.mutatePrevious) state.persistent.mods[G].previous.installationPath = 'changed';
          callback(null, options.wrongId ? 'different-mod' : ID);
        })().catch(error => { nativeError = error; callback(error); });
      } else throw Error('UNEXPECTED_NATIVE_EVENT');
      return true;
    } },
  };
  const args = { gameId: G, profileId: P, archivePath, stagingPath, downloadPath, gamePath,
    size: bytes.length, sha256: sha(bytes) };
  const services = {
    check() {
      checkCount++;
      if (state.session.activeProfileId !== P) throw Error('ACTIVE_PROFILE_CHANGED');
    },
    async effect(operation, verify) { verify(); effectCount++; return operation(); },
    async admitHost() { hostChecks++; options.onHostAdmission?.(hostChecks, state); },
    timeoutMs: options.timeout ? 30 : 1000,
  };
  return { api, args, services, state, baseline, hooks, calls, guards, root, oldPath, gameFile,
    installationStarted, nativeFailure: () => nativeError,
    counts: () => ({ effectCount, checkCount, hostChecks, replacementReached }) };
}

function trackedFixture(t, onAdmission) {
  const f = fixture(t);
  const { gamePath, stagingPath, downloadPath, size, sha256 } = f.args;
  const filename = 'Tracked Nearby fixture.zip';
  const file = path.join(downloadPath, filename);
  fs.copyFileSync(f.args.archivePath, file);
  const args = { gameId: G, profileId: P, gamePath, stagingPath, downloadPath, size, sha256,
    filesystemIds: Object.fromEntries(Object.entries({ gamePath, stagingPath, downloadPath })
      .map(([key, directory]) => [key, guard.identity(directory)])),
    downloadId: 'original-id', nexusModId: 34650, nexusFileId: 185286 };
  f.state.settings = { gameMode: { discovered: { [G]: { path: gamePath } } } };
  const record = { state: 'finished', localPath: filename, game: [G], size,
    modInfo: { source: 'nexus', nexus: { ids: { gameId: G, modId: 34650, fileId: 185286 } } } };
  f.state.persistent.downloads.files[args.downloadId] = record;
  f.state.persistent.mods[G].previous.attributes = { modId: 34650, fileId: 172143 };
  f.state.persistent.profiles[P].modState.previous.enabled = false;
  f.state.persistent.profiles.other.modState.previous.enabled = true;
  const selectors = { activeGameId: () => G, activeProfileId: () => P,
    installPathForGame: () => stagingPath, downloadPathForGame: () => downloadPath };
  const ops = guard.createOperations(f.api, {}, selectors, {
    admitLocalInstallHost: async () => onAdmission?.(record, f.state, file),
  });
  return { ...f, ops, args, record, file, selectors };
}

test('tracked Nexus ZIP read counts other profiles without dispatch or state changes', async t => {
  const f = trackedFixture(t);
  const before = structuredClone(f.state);
  const result = await f.ops.read_tracked_nexus_install_readiness(f.args);
  assert.deepEqual(guard.safe(result, f.api, 'read_tracked_nexus_install_readiness'), {
    archiveSha256Verified: true, archiveCRCVerified: true, payloadFilesVerified: 1,
    previousProviderCandidates: 1, otherProfilesUsingPrevious: 1, alreadyAssociated: false,
    stockHostVerified: true, nativeInstallSupported: false, effectsAllowed: false });
  assert.deepEqual(f.state, before);
  assert.deepEqual(f.calls, []);
});

test('tracked Nexus ZIP read retains the original download and host checks', async t => {
  const f = trackedFixture(t);
  const read = f.ops.read_tracked_nexus_install_readiness;
  await assert.rejects(read({ ...f.args, nexusFileId: 185285 }), /TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
  await assert.rejects(read({ ...f.args, sha256: '0'.repeat(64) }), /PACKAGE_PIN_MISMATCH/);
  await assert.rejects(read(f.args, AbortSignal.abort()), /TRACKED_ORIGINAL_READ_CANCELLED/);
  await assert.rejects(read({ ...f.args, size: 64 * 1024 ** 2 + 1 }), /TRACKED_NEXUS_ZIP_LIMIT/);
  const missing = guard.createOperations(f.api, {}, f.selectors);
  await assert.rejects(missing.read_tracked_nexus_install_readiness(f.args), /TRACKED_NEXUS_HOST_PROOF_REQUIRED/);
  f.record.modInfo.ids = { fileId: 1 };
  await assert.rejects(read(f.args), /TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
  delete f.record.modInfo.ids;
  f.record.fileMD5 = '0'.repeat(32);
  await assert.rejects(read(f.args), /TRACKED_ORIGINAL_MD5_MISMATCH/);
  assert.deepEqual(f.calls, []);
});

test('tracked Nexus ZIP read rejects drift during host admission', async t => {
  for (const [change, error] of [
    [record => { record.localPath = 'other.zip'; }, /DOWNLOAD_RECORD_CHANGED|TRACKED_NEXUS_DOWNLOAD_CHANGED/],
    [(_, state) => { state.settings.profiles = { nextProfileId: 'other' }; }, /PROFILE_TRANSITION_PENDING/],
    [(_, state) => { state.persistent.downloads.files['original-id'] = structuredClone(state.persistent.downloads.files['original-id']); },
      /TRACKED_NEXUS_DOWNLOAD_CHANGED/],
    [(_, _state, file) => fs.writeFileSync(file, 'changed'), /DOWNLOAD_ARCHIVE_CHANGED/],
    [() => { throw Error('LOCAL_INSTALL_HOST_UNREVIEWED_VERSION'); }, /LOCAL_INSTALL_HOST_UNREVIEWED_VERSION/],
  ]) {
    const f = trackedFixture(t, change);
    await assert.rejects(f.ops.read_tracked_nexus_install_readiness(f.args), error);
    assert.deepEqual(f.calls, []);
  }
});

test('tracked readiness verifies a root readme separately without extending own-local installation', async t => {
  const f = trackedFixture(t);
  const scripts = Array.from({ length: 34 }, (_, n) => 'r6/scripts/mod/test' + n + '.reds');
  const bytes = zip(...scripts, 'ReadMe.txt');
  fs.writeFileSync(f.file, bytes);
  f.record.size = bytes.length;
  const args = { ...f.args, size: bytes.length, sha256: sha(bytes) };
  const before = structuredClone(f.state);
  const result = guard.safe(await f.ops.read_tracked_nexus_install_readiness(args), f.api,
    'read_tracked_nexus_install_readiness');
  assert.deepEqual(result, { archiveSha256Verified: true, archiveCRCVerified: true, payloadFilesVerified: 35,
    rootReadmeVerified: true, layoutReviewRequired: true, previousProviderCandidates: 1, otherProfilesUsingPrevious: 1,
    alreadyAssociated: false, stockHostVerified: true, nativeInstallSupported: false, effectsAllowed: false });
  assert.throws(() => installer.packageProof({ ...args, archivePath: f.file }), /LOCAL_ARCHIVE_PAYLOAD_SCOPE_UNSUPPORTED/);
  assert.deepEqual(f.state, before);
  assert.deepEqual(f.calls, []);
});

test('tracked readme cannot hide bad CRCs, duplicate paths or unsupported content', async t => {
  const f = trackedFixture(t);
  const read = bytes => {
    fs.writeFileSync(f.file, bytes);
    f.record.size = bytes.length;
    return f.ops.read_tracked_nexus_install_readiness({ ...f.args, size: bytes.length, sha256: sha(bytes) });
  };
  for (const names of [['readme.txt'], [payloadPath, 'readme.txt.exe'], [payloadPath, 'docs/Readme.txt'],
    [payloadPath, 'README.txt', 'autorun.cmd']])
    await assert.rejects(read(zip(...names)), /LOCAL_ARCHIVE_PAYLOAD_SCOPE_UNSUPPORTED/);
  await assert.rejects(read(zip(payloadPath, 'readme.txt', 'ReadMe.txt')), /OWN_BINDER_DUPLICATE_ZIP_PATH/);
  const bytes = zip(payloadPath, 'README.TXT');
  const central = bytes.lastIndexOf(Buffer.from('504b0102', 'hex'));
  bytes[bytes.readUInt32LE(central + 42) + 14] ^= 1;
  bytes[central + 16] ^= 1;
  await assert.rejects(read(bytes), /OWN_BINDER_ZIP_CONTENT_INVALID/);
  assert.deepEqual(f.calls, []);
});

test('tracked Nexus ZIP read rejects matching hashes with an incorrect CRC', async t => {
  const f = trackedFixture(t);
  const broken = fs.readFileSync(f.file);
  const central = broken.indexOf(Buffer.from('504b0102', 'hex'));
  broken[14] ^= 1;
  broken[central + 16] ^= 1;
  fs.writeFileSync(f.file, broken);
  const args = { ...f.args, sha256: sha(broken) };
  assert.equal((await f.ops.read_tracked_nexus_original(args)).archivePayloadVerified, false);
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(args), /OWN_BINDER_ZIP_CONTENT_INVALID/);
  assert.deepEqual(f.calls, []);
});

test('tracked Nexus readiness refuses non-ZIP originals and payloads outside the local scope', async t => {
  const f = trackedFixture(t);
  const bytes = zip('unrelated/file.txt');
  fs.writeFileSync(f.file, bytes);
  f.record.size = bytes.length;
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness({ ...f.args, size: bytes.length, sha256: sha(bytes) }),
    /LOCAL_ARCHIVE_PAYLOAD_SCOPE_UNSUPPORTED/);
  const nonZip = Buffer.from('377abcaf271c0000', 'hex');
  f.record.localPath = 'fixture.7z';
  fs.writeFileSync(path.join(f.args.downloadPath, f.record.localPath), nonZip);
  f.record.size = nonZip.length;
  const args = { ...f.args, size: nonZip.length, sha256: sha(nonZip) };
  assert.equal((await f.ops.read_tracked_nexus_original(args)).format, '7z');
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(args), /TRACKED_NEXUS_ZIP_REQUIRED/);
  assert.deepEqual(f.calls, []);
});

test('tracked readiness excludes non-ZIPs before file access and admits the host before payload reads', async t => {
  const f = trackedFixture(t, () => { throw Error('HOST_DENIED'); });
  f.record.localPath = 'absent.7z';
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(f.args), /TRACKED_NEXUS_ZIP_REQUIRED/);
  f.record.localPath = path.basename(f.file);
  const bytes = fs.readFileSync(f.file);
  bytes[0] = 0;
  fs.writeFileSync(f.file, bytes);
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(f.args), /HOST_DENIED/);
  assert.deepEqual(f.calls, []);
});

test('tracked readiness distinguishes a missing game inventory from an empty one', async t => {
  const f = trackedFixture(t);
  delete f.state.persistent.mods[G];
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(f.args), /TRACKED_NEXUS_INVENTORY_UNVERIFIED/);
  f.state.persistent.mods[G] = {};
  const result = await f.ops.read_tracked_nexus_install_readiness(f.args);
  assert.equal(result.previousProviderCandidates, 0);
  assert.equal(result.effectsAllowed, false);
  assert.deepEqual(f.calls, []);
});

test('tracked Nexus ZIP read fails closed on missing or oversized inventories', async t => {
  const f = trackedFixture(t);
  const { persistent } = f.state;
  for (let i = 0; i < 1999; i++) persistent.profiles['fixture' + i] = { gameId: G };
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(f.args), /TRACKED_NEXUS_INVENTORY_LIMIT/);
  delete persistent.mods;
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(f.args), /TRACKED_NEXUS_INVENTORY_UNVERIFIED/);
  assert.deepEqual(f.calls, []);
});

test('tracked Nexus ZIP read counts a profile once and refuses ambiguous enabled flags', async t => {
  const f = trackedFixture(t);
  const { mods, profiles } = f.state.persistent;
  mods[G].other = { attributes: { newestFileId: String(f.args.nexusFileId) } };
  mods[G].collection = { type: 'collection', attributes: { modId: f.args.nexusModId } };
  profiles.other.modState.other = { enabled: true };
  profiles[P].modState.previous.enabled = true;
  const result = await f.ops.read_tracked_nexus_install_readiness(f.args);
  assert.equal(result.previousProviderCandidates, 2);
  assert.equal(result.otherProfilesUsingPrevious, 1);
  profiles.other.modState.previous.enabled = 'false';
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(f.args), /ENABLED_FLAGS_UNVERIFIED/);
  assert.deepEqual(f.calls, []);
});

test('tracked Nexus ZIP read never grants installation even without a prior provider', async t => {
  const f = trackedFixture(t);
  delete f.state.persistent.mods[G].previous.attributes;
  f.state.persistent.mods.othergame.separate.archiveId = f.args.downloadId;
  const result = await f.ops.read_tracked_nexus_install_readiness(f.args);
  assert.equal(result.previousProviderCandidates, 0);
  assert.equal(result.otherProfilesUsingPrevious, 0);
  assert.equal(result.alreadyAssociated, true);
  assert.equal(result.nativeInstallSupported, false);
  assert.equal(result.effectsAllowed, false);
  f.record.localPath = '../different.zip';
  await assert.rejects(f.ops.read_tracked_nexus_install_readiness(f.args), /TRACKED_ORIGINAL_ARCHIVE_NAME_UNSUPPORTED/);
  assert.deepEqual(f.calls, []);
});

test('completion accepts only the exact stock local download installation link', async t => {
  const link = {gameId: G, modId: ID};
  const accepted = fixture(t, {installedLink: link});
  const result = await installLocalArchive(accepted.api, accepted.args, accepted.services);
  assert.equal(result.installedRecordVerified, true);
  for (const installedLink of [{...link, modId: 'other'}, {...link, gameId: 'other'},
    {...link, fileId: 123}, null]) {
    const refused = fixture(t, {installedLink});
    await assert.rejects(installLocalArchive(refused.api, refused.args, refused.services),
      /LOCAL_ARCHIVE_METADATA_UNSAFE/);
  }
});

test('own-local install preserves retained disabled flags in both profiles', async t => {
  const f = fixture(t);
  for (const [id, enabledTime] of [[P, 12], ['other', 18]]) {
    f.state.persistent.profiles[id].modState[ID] = { enabled: false, enabledTime };
  }
  let verifyCompletion;
  const result = await installLocalArchive(f.api, f.args, { ...f.services,
    beforeCompletion: verify => { verifyCompletion = verify; } });
  assert.equal(result.enabled, false);
  assert.doesNotThrow(verifyCompletion);
  f.state.persistent.profiles.other.modState[ID].enabledTime++;
  assert.throws(verifyCompletion, /LOCAL_ARCHIVE_EXISTING_STATE_CHANGED/);
});

test('own-local install refuses malformed retained flags before native effects', async t => {
  for (const [profileId, flag] of [[P, { enabled: 'false' }], ['other', {}], [P, null], ['other', undefined]]) {
    const f = fixture(t);
    f.state.persistent.profiles[profileId].modState[ID] = flag;
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_TARGET_FLAG_UNVERIFIABLE/);
    assert.deepEqual(f.calls, []);
  }
});

test('own-local install refuses enabled flags for its new owner before native effects', async t => {
  for (const profileId of [P, 'other']) {
    const f = fixture(t);
    f.state.persistent.profiles[profileId].modState[ID] = { enabled: true };
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_TARGET_ALREADY_ENABLED/);
    assert.deepEqual(f.calls, []);
  }
  const f = fixture(t);
  await assert.rejects(installLocalArchive(f.api, f.args, { ...f.services, effect(run, eligible) {
    f.state.persistent.profiles.other.modState[ID] = { enabled: true };
    eligible();
    return run();
  } }), /LOCAL_ARCHIVE_TARGET_ALREADY_ENABLED/);
  assert.deepEqual(f.calls, []);
  const duringNativeAdmission = fixture(t, {onHostAdmission(count, state) {
    if (count === 3) state.persistent.profiles.other.modState[ID] = { enabled: true };
  }});
  await assert.rejects(installLocalArchive(duringNativeAdmission.api, duringNativeAdmission.args,
    duringNativeAdmission.services), /LOCAL_ARCHIVE_NATIVE_FAILED_RECONCILE/);
  assert.match(duringNativeAdmission.nativeFailure()?.message ?? '', /LOCAL_ARCHIVE_TARGET_ALREADY_ENABLED/);
  assert.equal(duringNativeAdmission.state.persistent.mods[G][ID], undefined);
  assert.equal(fs.existsSync(path.join(duringNativeAdmission.args.stagingPath, ID)), false);
});

test('installs verified archive disabled while preserving existing mods, profiles and files', async t => {
  const f = fixture(t), unrelated = () => {};
  f.guards.on('remove-mods', unrelated);
  const result = await installLocalArchive(f.api, f.args, f.services);
  assert.deepEqual(result, { modId: ID, downloadId: 'newdownload', installedRecordVerified: true,
    enabled: false, archiveSha256Verified: true, payloadFilesVerified: 1 });
  assert.deepEqual(f.state.persistent.mods[G].previous, f.baseline.mods[G].previous);
  assert.deepEqual(f.state.persistent.mods.othergame, f.baseline.mods.othergame);
  assert.deepEqual(f.state.persistent.profiles.other, f.baseline.profiles.other);
  assert.deepEqual(f.state.persistent.profiles[P].modState.previous, f.baseline.profiles[P].modState.previous);
  assert.equal(fs.readFileSync(f.oldPath, 'utf8'), 'preserved staging');
  assert.equal(fs.readFileSync(f.gameFile, 'utf8'), 'preserved game');
  assert.deepEqual(f.calls.map(call => call.name), ['import-downloads', 'start-install-download']);
  assert.deepEqual(f.calls[1].args[1], { allowAutoEnable: false, profileId: P });
  assert.equal(f.counts().effectCount, 2); assert.ok(f.counts().hostChecks >= 3);
  assert.deepEqual(f.guards.eventNames(), ['remove-mods']);
  assert.deepEqual(f.guards.listeners('remove-mods'), [unrelated]);
  await f.hooks.get('will-install-mod')(G, 'later-download', 'later-mod', {});
  await f.hooks.get('will-remove-mods')();
});

test('rejects archive hash mismatch before any native effect', async t => {
  const f = fixture(t); f.args.sha256 = '0'.repeat(64);
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_HASH_MISMATCH/);
  assert.equal(f.counts().effectCount, 0); assert.deepEqual(f.calls, []);
  assert.deepEqual(f.state.persistent, f.baseline);
});

test('archive growth after descriptor admission refuses after reading only the pinned bytes', async t => {
  const f = fixture(t);
  const fstat = fs.fstatSync, readFile = fs.readFileSync, read = fs.readSync;
  let target, positionedBytes = 0, wholeFileBytes = 0;
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (filename, ...options) => {
    const descriptor = open(filename, ...options);
    if (filename === f.args.archivePath && options[0] === 'r') target = descriptor;
    return descriptor;
  });
  let grew = false;
  t.mock.method(fs, 'fstatSync', (descriptor, ...options) => {
    const stat = fstat(descriptor, ...options);
    if (descriptor === target && !grew) {
      grew = true;
      fs.appendFileSync(f.args.archivePath, Buffer.alloc(8192));
    }
    return stat;
  });
  t.mock.method(fs, 'readSync', (descriptor, ...options) => {
    const count = read(descriptor, ...options);
    if (descriptor === target) positionedBytes += count;
    return count;
  });
  t.mock.method(fs, 'readFileSync', (filename, ...options) => {
    const data = readFile(filename, ...options);
    if (filename === target) wholeFileBytes += data.length;
    return data;
  });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_CHANGED/);
  assert.equal(grew, true);
  assert.equal(wholeFileBytes, 0);
  assert.equal(positionedBytes, f.args.size);
  assert.equal(f.counts().effectCount, 0);
});

for (const timing of ['before', 'after']) {
  test(`oversized staged payload is refused when its size grows ${timing} admission`, async t => {
    const f = fixture(t);
    const staged = path.join(f.args.stagingPath, ID, payloadPath);
    const write = fs.writeFileSync, readFile = fs.readFileSync, open = fs.openSync, fstat = fs.fstatSync, read = fs.readSync;
    const extra = Buffer.alloc(8192);
    let descriptor, positionedBytes = 0, wholeFileBytes = 0, grew = false;
    if (timing === 'before') t.mock.method(fs, 'writeFileSync', (filename, data, ...options) =>
      write(filename, filename === staged ? Buffer.concat([data, extra]) : data, ...options));
    t.mock.method(fs, 'openSync', (filename, ...options) => {
      const handle = open(filename, ...options);
      if (filename === staged && options[0] === 'r') descriptor = handle;
      return handle;
    });
    if (timing === 'after') t.mock.method(fs, 'fstatSync', (handle, ...options) => {
      const stat = fstat(handle, ...options);
      if (handle === descriptor && !grew) {
        grew = true;
        fs.appendFileSync(staged, extra);
      }
      return stat;
    });
    t.mock.method(fs, 'readSync', (handle, ...options) => {
      const count = read(handle, ...options);
      if (handle === descriptor) positionedBytes += count;
      return count;
    });
    t.mock.method(fs, 'readFileSync', (filename, ...options) => {
      const data = readFile(filename, ...options);
      if (filename === staged || filename === descriptor) wholeFileBytes += data.length;
      return data;
    });
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_STAGED_BYTES_UNVERIFIED/);
    assert.equal(wholeFileBytes, 0);
    assert.equal(positionedBytes, timing === 'before' ? 0 : payload.length);
  });
}

test('the staged inventory walk stops on the existing install deadline', async t => {
  const f = fixture(t), stage = path.join(f.args.stagingPath, ID);
  const staged = path.join(stage, payloadPath), opendir = fs.opendirSync, open = fs.openSync;
  let time = 0, stagedOpens = 0;
  f.services.diagnostics = diagnostics.createInstallDiagnostics({budgetMs: 10000, now: () => time});
  t.mock.method(fs, 'opendirSync', (...args) => {
    const directory = opendir(...args);
    if (args[0] === path.dirname(staged)) time = 10000;
    return directory;
  });
  t.mock.method(fs, 'openSync', (...args) => {
    if (args[0] === staged && args[1] === 'r') stagedOpens++;
    return open(...args);
  });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_DEADLINE_EXCEEDED/);
  assert.equal(stagedOpens, 0);
  assert.equal(f.services.diagnostics.snapshot().reason, 'deadline');
});

test('installed file inventory must match the authored package', async t => {
  const f = fixture(t, { extraStagedFile: true });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_STAGED_BYTES_UNVERIFIED/);
});

test('Nexus archive hashing reads at most the admitted size and refuses growth', async t => {
  const f = fixture(t);
  const localPath = 'tracked.zip', file = path.join(f.args.downloadPath, localPath);
  const bytes = Buffer.from('synthetic tracked archive');
  fs.writeFileSync(file, bytes);
  f.state.settings = {gameMode: {discovered: {[G]: {path: f.args.gamePath}}}};
  f.state.persistent.downloads.files.tracked = {
    state: 'finished', game: [G], localPath, modInfo: {modId: 42, fileId: 43},
  };
  const selectors = {
    activeGameId: () => G, activeProfileId: () => P,
    downloadPathForGame: () => f.args.downloadPath, installPathForGame: () => f.args.stagingPath,
  };
  f.api.store = {getState: f.api.getState};
  const ops = guard.createOperations(f.api, {}, selectors, {receipts: path.join(f.root, 'receipts'), stopped: () => {}});
  const open = fsPromises.open;
  let total = 0;
  t.mock.method(fsPromises, 'open', async (filename, ...options) => {
    const handle = await open(filename, ...options);
    if (filename !== file) return handle;
    return {
      stat: (...args) => handle.stat(...args), close: () => handle.close(),
      async *createReadStream(...args) {
        fs.appendFileSync(file, Buffer.alloc(8192));
        for await (const chunk of handle.createReadStream(...args)) {
          total += chunk.length;
          yield chunk;
        }
      },
    };
  });
  await assert.rejects(ops.download_nexus({ ...f.args, requestId: 'growth-proof-01',
    filesystemIds: Object.fromEntries(['gamePath', 'stagingPath', 'downloadPath'].map(key => [key, guard.identity(f.args[key])])),
    nexusModId: 42, nexusFileId: 43, size: bytes.length, sha256: sha(bytes), reuseOnly: true,
  }), /DOWNLOAD_ARCHIVE_CHANGED/);
  assert.equal(total, bytes.length);
});

test('rejects existing owner and staging collisions before any native effect', async t => {
  for (const kind of ['key', 'id', 'installationPath', 'directory', 'installing']) {
    const f = fixture(t);
    if (kind === 'key') f.state.persistent.mods[G][ID.toUpperCase()] = {};
    else if (['id', 'installationPath'].includes(kind)) f.state.persistent.mods[G].previous[kind] = ID.toUpperCase();
    else fs.mkdirSync(path.join(f.args.stagingPath, ID + (kind === 'installing' ? '.installing' : '')));
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_(?:MOD|DIRECTORY)_COLLISION/);
    assert.equal(f.counts().effectCount, 0); assert.deepEqual(f.calls, []);
  }
});

test('rejects native metadata matches before import or installation', async t => {
  const f = fixture(t, { metadata: [{ value: { source: 'nexus', modId: 123 } }] });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_METADATA_UNSAFE/);
  assert.equal(f.counts().effectCount, 0); assert.deepEqual(f.calls, []);
});

test('an untracked file at the import destination is never offered for replacement', async t => {
  const f = fixture(t), existing = path.join(f.args.downloadPath, ID + '.zip');
  fs.writeFileSync(existing, 'untracked original');
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_DOWNLOAD_PATH_COLLISION/);
  assert.equal(f.counts().effectCount, 0);
  assert.deepEqual(f.calls, []);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'untracked original');
});

test('reports a terminal import state without dispatching installation', async t => {
  for (const importState of ['failed', 'paused', 'cancelled']) {
    const f = fixture(t, { importState });
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_IMPORT_REQUIRES_USER_ATTENTION/);
    assert.deepEqual(f.calls.map(call => call.name), ['import-downloads']);
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_OPERATION_HELD/);
  }
});

test('an invalid native import ID holds the original effect before installation', async t => {
  for (const importId of ['x'.repeat(513), 'tracked\x7f']) {
    const f = fixture(t, { importId });
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_IMPORT_RESULT_INVALID/);
    assert.deepEqual(f.calls.map(call => call.name), ['import-downloads']);
    assert.equal(f.counts().effectCount, 1);
    assert.equal(f.state.persistent.downloads.files[importId]?.state, 'finished');
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_OPERATION_HELD/);
    assert.equal(f.counts().effectCount, 1);
  }
});

test('rejects native wrong returned ID and keeps operation held against replay', async t => {
  const f = fixture(t, { wrongId: true });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_INSTALLED_IDENTITY_MISMATCH/);
  const effects = f.counts().effectCount;
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_OPERATION_HELD/);
  assert.equal(f.counts().effectCount, effects);
});

test('a late import can time out before the install event is ever emitted', {timeout:5000}, async t => {
  const f = fixture(t, {timeout: true});
  let time = 0;
  f.services.diagnostics = diagnostics.createInstallDiagnostics({now: () => time});
  const emit = f.api.events.emit;
  f.api.events.emit = (name, ...args) => {
    const result = emit(name, ...args);
    if (name === 'import-downloads') time += f.services.timeoutMs + 1;
    return result;
  };
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_TIMEOUT_RECONCILE/);
  assert.deepEqual(f.calls.map(row => row.name), ['import-downloads']);
  assert.equal(f.counts().effectCount, 1);
  assert.equal(f.services.diagnostics.snapshot().phase, 'import');
  await assert.rejects(installLocalArchive(f.api, f.args, {...f.services, diagnostics: undefined}),
    /LOCAL_ARCHIVE_NATIVE_OPERATION_HELD/);
  assert.equal(f.counts().effectCount, 1);
});

test('native timeout holds API against retry and late unowned hook calls', {timeout:5000}, async t => {
  const f = fixture(t, { timeout: true });
  // Keep the import independent of physical disk latency. Advance the clock
  // only after the native installation has actually started.
  t.mock.timers.enable({apis: ['setTimeout']});
  let time = 0;
  f.services.diagnostics = diagnostics.createInstallDiagnostics({now: () => time});
  const outcome = assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_TIMEOUT_RECONCILE/);
  await Promise.race([f.installationStarted, outcome.then(() => assert.fail('Timed out before install'))]);
  assert.throws(() => f.api.events.emit('start-install', 'unowned.zip', () => {}), /LOCAL_ARCHIVE_UNOWNED_INSTALL/);
  assert.throws(() => f.api.events.emit('start-install-download', 'newdownload',
    { allowAutoEnable: false, profileId: P }, () => {}), /LOCAL_ARCHIVE_UNOWNED_INSTALL/);
  assert.throws(() => f.api.events.emit('remove-mods', ['previous']), /LOCAL_ARCHIVE_REPLACEMENT_REFUSED/);
  await assert.rejects(f.hooks.get('will-install-mod')(G, 'foreign-download', 'foreign-mod', {}), /LOCAL_ARCHIVE_UNOWNED_INSTALL/);
  await assert.rejects(f.hooks.get('will-remove-mods')(), /LOCAL_ARCHIVE_REPLACEMENT_REFUSED/);
  time += f.services.timeoutMs;
  t.mock.timers.tick(f.services.timeoutMs);
  await outcome;
  assert.equal(f.services.diagnostics.snapshot().phase, 'install');
  await assert.rejects(f.hooks.get('will-install-mod')(G, 'newdownload', ID, {}), /LOCAL_ARCHIVE_UNOWNED_INSTALL/);
  await assert.rejects(installLocalArchive(f.api, f.args, {...f.services, diagnostics: undefined}),
    /LOCAL_ARCHIVE_NATIVE_OPERATION_HELD/);
  assert.equal(f.counts().effectCount, 2);
});

test('detects an existing mod changed during native installation instead of claiming success', async t => {
  const f = fixture(t, { mutatePrevious: true });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_EXISTING_STATE_CHANGED/);
});

test('a denied host admission cannot start native import', async t => {
  const f = fixture(t); f.services.admitHost = async () => { throw Error('HOST_SOURCE_REFUSED'); };
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /HOST_SOURCE_REFUSED/);
  assert.equal(f.counts().effectCount, 0); assert.deepEqual(f.calls, []);
});

test('late native metadata assignment cannot reach replacement or profile disabling', async t => {
  const f = fixture(t, { lateMetadata: true });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_FAILED_RECONCILE/);
  assert.match(f.nativeFailure().message, /LOCAL_ARCHIVE_METADATA_CHANGED/);
  assert.equal(f.counts().replacementReached, false);
  assert.equal(f.state.persistent.profiles[P].modState.previous.enabled, true);
  assert.equal(fs.readFileSync(f.oldPath, 'utf8'), 'preserved staging');
  assert.equal(fs.readFileSync(f.gameFile, 'utf8'), 'preserved game');
  assert.equal(f.state.persistent.mods[G][ID], undefined);
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_OPERATION_HELD/);
  assert.equal(f.counts().effectCount, 2);
});

test('rejects imported archive mutation or identical-byte replacement before will-install', async t => {
  for (const changedImport of ['mutate', 'swap']) {
    const f = fixture(t, { changedImport });
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_FAILED_RECONCILE/);
    assert.match(f.nativeFailure().message, /LOCAL_ARCHIVE_CHANGED/);
    assert.equal(f.state.persistent.mods[G][ID], undefined);
    assert.deepEqual(f.state.persistent.profiles, f.baseline.profiles);
    assert.equal(fs.readFileSync(f.oldPath, 'utf8'), 'preserved staging');
    assert.equal(fs.readFileSync(f.gameFile, 'utf8'), 'preserved game');
    assert.equal(fs.existsSync(path.join(f.args.stagingPath, ID)), false);
    await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_OPERATION_HELD/);
  }
});

test('a different imported record path cannot dispatch a native install after metadata admission', async t => {
  const f = fixture(t, { onHostAdmission(count, state) {
    if (count === 2) state.persistent.downloads.files.newdownload.localPath = 'alternate/' + ID + '.zip';
  } });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_IMPORTED_IDENTITY_MISMATCH/);
  assert.deepEqual(f.calls.map(call => call.name), ['import-downloads']);
  assert.equal(f.state.persistent.mods[G][ID], undefined);
});

test('a native capture of a different same-basename download path refuses even when Redux is restored', async t => {
  const f = fixture(t, { alternateHookPath: true });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_FAILED_RECONCILE/);
  assert.match(f.nativeFailure().message, /LOCAL_ARCHIVE_IMPORTED_IDENTITY_MISMATCH/);
  assert.equal(f.state.persistent.downloads.files.newdownload.localPath, ID + '.zip');
  assert.equal(f.state.persistent.mods[G][ID], undefined);
  assert.equal(fs.existsSync(path.join(f.args.stagingPath, ID)), false);
});

test('active profile drift before will-install aborts before staging files', async t => {
  const f = fixture(t, { contextDrift: true });
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), /LOCAL_ARCHIVE_NATIVE_FAILED_RECONCILE/);
  assert.match(f.nativeFailure().message, /ACTIVE_PROFILE_CHANGED/);
  assert.deepEqual(f.state.persistent.profiles, f.baseline.profiles);
  assert.equal(fs.readFileSync(f.oldPath, 'utf8'), 'preserved staging');
  assert.equal(fs.existsSync(path.join(f.args.stagingPath, ID)), false);
});

function guardedFixture(t, options) {
  const f = fixture(t, options), dir = path.join(f.root, 'receipts');
  for (const key of ['gamePath', 'stagingPath', 'downloadPath']) f.args[key] = fs.realpathSync(f.args[key]);
  f.state.settings = { gameMode: { discovered: { [G]: { path: f.args.gamePath } } } };
  const selectors = {
    activeGameId: () => G,
    activeProfileId: state => state.session.activeProfileId,
    installPathForGame: () => f.args.stagingPath,
    downloadPathForGame: () => f.args.downloadPath,
  };
  f.args.filesystemIds = Object.fromEntries(['gamePath', 'stagingPath', 'downloadPath']
    .map(key => [key, guard.identity(f.args[key])]));
  f.args.requestId = 'local_archive_multistage_001';
  const operations = guard.createOperations(f.api, {}, selectors, {
    receipts: dir, stopped: () => {}, admitLocalInstallHost: async () => {},
  });
  return { ...f, dir, operations };
}

test('reconciliation keeps local install evidence and all valid observations when a stored ID is malformed', async t => {
  const bad = 'download\x7f', f = guardedFixture(t, {importId: bad});
  await assert.rejects(f.operations.install_local_archive(f.args), /LOCAL_ARCHIVE_IMPORT_RESULT_INVALID/);
  const record = f.state.persistent.downloads.files[bad];
  f.state.persistent.downloads.files['retained-a'] = {...record};
  f.state.persistent.downloads.files['retained-b'] = {...record};
  f.state.persistent.mods[G][ID] = {state: 'installed', installationPath: ID, archiveId: bad};
  const result = guard.safe(await f.operations.reconcile_operation({requestId: f.args.requestId}), f.api, 'reconcile_operation');
  assert.equal(result.attempt.requestId, f.args.requestId);
  assert.equal(result.failure.requestId, f.args.requestId);
  assert.equal(result.interlock.requestId, f.args.requestId);
  assert.equal(result.terminalOperationVerified, false);
  assert.equal(result.localInstall.downloadId, null);
  assert.equal(result.localInstall.replayAllowed, false);
  assert.deepEqual(result.download.map(row => row.id), ['retained-a', 'retained-b']);
  assert.deepEqual(result.receiptIssues, ['DOWNLOAD_IDENTITY_UNVERIFIABLE']);
});

function afterPendingSync(t, change) {
  const open = fsPromises.open;
  t.mock.method(fsPromises, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (String(file).includes('.completion.json.pending-')) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { await sync(); change(file); };
    }
    return handle;
  });
}

for (const [label, change, error] of [
  ['installed record ID', state => { state.persistent.mods[G][ID].id = 'different-mod'; },
    /LOCAL_ARCHIVE_INSTALLED_RECORD_UNVERIFIED/],
  ['installed flags', state => { state.persistent.profiles[P].modState[ID] = { enabled: true }; },
    /LOCAL_ARCHIVE_INSTALLED_RECORD_UNVERIFIED/],
  ['malformed installed flags', state => { state.persistent.profiles[P].modState[ID] = { enabled: 'false' }; },
    /LOCAL_ARCHIVE_TARGET_FLAG_UNVERIFIABLE/],
  ['imported record', state => { state.persistent.downloads.files.newdownload.state = 'removed'; },
    /LOCAL_ARCHIVE_IMPORTED_IDENTITY_MISMATCH/],
  ['source ZIP', (_, _stagingPath, args) => {
    fs.writeFileSync(args.archivePath, Buffer.alloc(args.size, 65));
  }, /LOCAL_ARCHIVE_CHANGED/],
  ['imported ZIP', (_, _stagingPath, args) => {
    fs.writeFileSync(path.join(args.downloadPath, path.basename(args.archivePath)), Buffer.alloc(args.size, 65));
  }, /LOCAL_ARCHIVE_CHANGED/],
  ['unrelated records', state => { state.persistent.mods[G].previous.state = 'removed'; },
    /LOCAL_ARCHIVE_EXISTING_STATE_CHANGED/],
  ['staged bytes', (_, stagingPath) => {
    fs.writeFileSync(path.join(stagingPath, ID, payloadPath), Buffer.alloc(payload.length, 65));
  }, /LOCAL_ARCHIVE_STAGED_BYTES_UNVERIFIED/],
  ['missing staged member', (_, stagingPath) => {
    fs.unlinkSync(path.join(stagingPath, ID, payloadPath));
  }, /LOCAL_ARCHIVE_STAGED_BYTES_UNVERIFIED/],
  ['staged inventory', (_, stagingPath) => {
    fs.writeFileSync(path.join(stagingPath, ID, path.dirname(payloadPath), 'unexpected.txt'), 'fixture extra');
  }, /LOCAL_ARCHIVE_STAGED_BYTES_UNVERIFIED/],
]) {
  test(`completion receipt rejects changed ${label} after syncing its pending record`, async t => {
    const f = guardedFixture(t);
    afterPendingSync(t, () => change(f.state, f.args.stagingPath, f.args));
    await assert.rejects(f.operations.install_local_archive(f.args), error);
    assert.deepEqual(f.calls.map(call => call.name), ['import-downloads', 'start-install-download']);
    assert.equal(fs.existsSync(path.join(f.dir, 'unresolved.json')), true);
    assert.equal(fs.existsSync(path.join(f.dir, f.args.requestId + '.completion.json')), false);
  });
}

function freezeGenerationClock(t,file) {
  const before = fs.lstatSync(file, {bigint:true});
  for (const method of ['lstatSync','fstatSync']) {
    const stat = fs[method];
    t.mock.method(fs, method, (...args) => {
      const current = stat(...args);
      if (current?.dev === before.dev && current.ino === before.ino) {
        current.mtimeNs = before.mtimeNs;
        current.ctimeNs = before.ctimeNs;
        if (before.isDirectory()) current.size = before.size;
      }
      return current;
    });
  }
  return before;
}

// On Windows a write within one tick can preserve the entire observed stamp.
// Simulate that deterministically while mutating real bytes and directory entries.
for (const [label, target, error] of [
  ['source ZIP', args => args.archivePath, /LOCAL_ARCHIVE_CHANGED/],
  ['imported ZIP', args => path.join(args.downloadPath, ID + '.zip'), /LOCAL_ARCHIVE_CHANGED/],
  ['staged member', args => path.join(args.stagingPath, ID, payloadPath), /LOCAL_ARCHIVE_STAGED_BYTES_UNVERIFIED/],
  ['staged directory', args => path.join(args.stagingPath, ID, path.dirname(payloadPath)), /LOCAL_ARCHIVE_STAGED_BYTES_UNVERIFIED/],
]) {
  test(`receipt refuses same-tick changes to ${label} after pending sync`, async t => {
    const f = guardedFixture(t);
    let changed = false;
    afterPendingSync(t, () => {
      const file = target(f.args), before = freezeGenerationClock(t,file);
      if (before.isDirectory()) fs.writeFileSync(path.join(file, 'extra.txt'), 'unexpected');
      else fs.writeFileSync(file, Buffer.alloc(Number(before.size), 65));
      changed = true;
    });
    await assert.rejects(f.operations.install_local_archive(f.args), error);
    assert.equal(changed, true);
    const rec = await f.operations.reconcile_operation({requestId:f.args.requestId});
    assert.equal(rec.terminalOperationVerified, false);
    assert.equal(rec.completion, null);
    assert.equal(rec.interlock?.requestId, f.args.requestId);
    assert.equal(rec.failure?.effectsMayHaveOccurred, true);
    assert.deepEqual(f.calls.map(call=>call.name), ['import-downloads','start-install-download']);
  });
}

test('after pending sync the final digest reads at most the pinned size of a growing ZIP', async t => {
  const f = guardedFixture(t);
  let grew = false, consumed = 0;
  afterPendingSync(t, () => {
    const {openSync, fstatSync, readSync, closeSync} = fs;
    let target;
    t.mock.method(fs, 'openSync', (file, ...args) => {
      const fd = openSync(file, ...args);
      if (file === f.args.archivePath && args[0] === 'r') target = fd;
      return fd;
    });
    t.mock.method(fs, 'fstatSync', (fd, ...args) => {
      const stat = fstatSync(fd, ...args);
      if (fd === target && !grew) {
        grew = true;
        fs.appendFileSync(f.args.archivePath, Buffer.alloc(8192));
      }
      return stat;
    });
    t.mock.method(fs, 'readSync', (fd, ...args) => {
      const count = readSync(fd, ...args);
      if (fd === target) consumed += count;
      return count;
    });
    t.mock.method(fs, 'closeSync', fd => {
      if (fd === target) target = undefined;
      closeSync(fd);
    });
  });
  await assert.rejects(f.operations.install_local_archive(f.args), /LOCAL_ARCHIVE_CHANGED/);
  assert.equal(grew, true);
  assert.equal(consumed, f.args.size);
  assert.equal(fs.existsSync(path.join(f.dir, f.args.requestId + '.completion.json')), false);
});

test('local install reconciliation keeps historical completion separate from current enablement', async t => {
  const {args, operations, state} = guardedFixture(t);
  await operations.install_local_archive(args);
  const inspect = () => operations.reconcile_operation({requestId: args.requestId});
  assert.equal((await inspect()).localInstall.enabled, false);
  state.persistent.profiles[P].modState[ID] = {enabled: true};
  assert.equal((await inspect()).localInstall.enabled, true);
  state.persistent.profiles[P].modState[ID] = {enabled: 'false'};
  const malformed = await inspect();
  assert.equal(malformed.terminalOperationVerified, true);
  assert.equal(malformed.localInstall.enabled, null);
  delete state.persistent.profiles[P];
  assert.equal((await inspect()).localInstall.enabled, null);
});

test('real operation guard retains one durable intent across import and install, then refuses replay', async t => {
  const f = guardedFixture(t), {dir, operations} = f;
  const snapshots = [], unresolved = path.join(dir, 'unresolved.json');
  const emit = f.api.events.emit.bind(f.api.events);
  f.api.events.emit = (name, ...args) => {
    if (['import-downloads', 'start-install-download'].includes(name)) {
      const stat = fs.statSync(unresolved, { bigint: true });
      snapshots.push({ name, bytes: fs.readFileSync(unresolved, 'utf8'),
        generation: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') });
    }
    return emit(name, ...args);
  };
  const result = await operations.install_local_archive(f.args);
  assert.equal(result.operationCompleted, true);
  assert.equal(result.modId, ID); assert.equal(result.downloadId, 'newdownload');
  assert.deepEqual(snapshots.map(item => item.name), ['import-downloads', 'start-install-download']);
  assert.equal(snapshots[0].bytes, snapshots[1].bytes, 'Original intent bytes retained across native stages');
  assert.equal(snapshots[0].generation, snapshots[1].generation, 'Original durable intent file retained');
  const attemptPath = path.join(dir, f.args.requestId + '.attempt.json');
  const completionPath = path.join(dir, f.args.requestId + '.completion.json');
  const attemptBytes = fs.readFileSync(attemptPath, 'utf8'), completionBytes = fs.readFileSync(completionPath, 'utf8');
  const attempt = JSON.parse(attemptBytes), completion = JSON.parse(completionBytes);
  assert.equal(receipts.validAttempt(attempt), true);
  assert.equal(receipts.validCompletion(completion, attempt), true);
  assert.deepEqual(JSON.parse(snapshots[0].bytes), attempt);
  assert.equal(fs.existsSync(unresolved), false);
  assert.equal(fs.existsSync(path.join(dir, 'mutation.lock')), false);
  await assert.rejects(operations.install_local_archive(f.args), error => error.code === 'EEXIST');
  assert.equal(snapshots.length, 2, 'Same request cannot invoke another native stage');
  assert.equal(fs.readFileSync(attemptPath, 'utf8'), attemptBytes);
  assert.equal(fs.readFileSync(completionPath, 'utf8'), completionBytes);
  assert.equal(fs.existsSync(unresolved), false);
  const inspect = () => operations.reconcile_operation({requestId: f.args.requestId});
  assert.equal((await inspect()).terminalOperationVerified, true);

  const alias = path.join(f.root, 'foreign-completion.json');
  fs.linkSync(completionPath, alias);
  const linked = await inspect();
  assert.equal(linked.terminalOperationVerified, false);
  assert.equal(linked.completion, null);
  assert(linked.receiptIssues.includes('INVALID_RECEIPT'));
  fs.unlinkSync(alias);
  assert.equal((await inspect()).terminalOperationVerified, true);

  const relocated = path.join(f.root, 'relocated-receipts');
  fs.renameSync(dir, relocated);
  fs.symlinkSync(relocated, dir, 'junction');
  await assert.rejects(inspect(), /RECEIPT_DIRECTORY_UNVERIFIABLE/);
});

for (const entry of ['r6/input/NearbyAutoLoot.xml', 'r6/input/Controller bindings.xml']) {
  test('installs a direct Input Loader XML disabled: ' + entry, async t => {
    const f = fixture(t, {payloadPath: entry});
    const result = await installLocalArchive(f.api, f.args, f.services);
    assert.equal(result.enabled, false);
    assert.equal(result.payloadFilesVerified, 1);
    assert.deepEqual(f.calls.map(call => call.name), ['import-downloads','start-install-download']);
    assert.deepEqual(fs.readFileSync(path.join(f.args.stagingPath, ID, entry)), payload);
    assert.equal(fs.existsSync(path.join(f.args.gamePath, entry)), false);
  });
}
for (const [entry, why] of [
  ['r6/input/guide.txt', /LOCAL_ARCHIVE_PAYLOAD_SCOPE_UNSUPPORTED/],
  ['r6/input/nested/bindings.xml', /LOCAL_ARCHIVE_PAYLOAD_SCOPE_UNSUPPORTED/],
  ['r6/config/bindings.xml', /LOCAL_ARCHIVE_PAYLOAD_SCOPE_UNSUPPORTED/],
  ['r6/input/../bindings.xml', /OWN_BINDER_UNSAFE_PAYLOAD_PATH/],
]) test('rejects unsupported input archive path before any import: ' + entry, async t => {
  const f = fixture(t, {payloadPath: entry});
  await assert.rejects(installLocalArchive(f.api, f.args, f.services), why);
  assert.deepEqual(f.calls, []);
});

async function localAfterFixture(t, { failAfterDispatch = false } = {}) {
  const { reviewedAfterRule } = await import('./reviewed-after.cjs');
  const f = guardedFixture(t);
  const { api, state, args, dir } = f;
  const { gamePath, stagingPath, downloadPath, filesystemIds } = args;
  const mods = state.persistent.mods[G];
  const rule = { type: 'after', reference: { id: 'target', idHint: 'target', archiveId: 'target-archive' } };
  mods.target = { id: 'target', state: 'installed', installationPath: 'target', archiveId: 'target-archive' };
  Object.assign(mods.previous, { archiveId: 'older', rules: [structuredClone(rule)] });
  state.persistent.profiles[P].modState.target = { enabled: true };
  for (const id of ['previous', 'target']) {
    const file = path.join(stagingPath, id, payloadPath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, id);
  }
  const gameFile = path.join(gamePath, payloadPath);
  fs.mkdirSync(path.dirname(gameFile), { recursive: true });
  fs.linkSync(path.join(stagingPath, 'previous', payloadPath), gameFile);
  const manifest = path.join(gamePath, 'vortex.deployment.json');
  fs.writeFileSync(manifest, JSON.stringify({ gameId: G, targetPath: gamePath, stagingPath,
    deploymentMethod: 'hardlink_activator', files: [{ relPath: payloadPath, source: 'previous' }] }));
  await f.operations.install_local_archive(args);
  Object.assign(state.settings, { automation: { deploy: false }, profiles: { nextProfileId: P } });
  Object.assign(state.session, { base: { activity: {}, toolsRunning: {} }, collections: {}, notifications: { dialogs: [] } });
  state.persistent.deployment = { needToDeploy: { [G]: false } };
  const actions = { addModRule: (gameId, modId, rule) => ({ type: 'ADD_MOD_RULE', payload: { gameId, modId, rule } }) };
  const selectors = { activeGameId: () => G, activeProfileId: s => s.session.activeProfileId,
    installPathForGame: () => stagingPath, downloadPathForGame: () => downloadPath };
  const util = { getVortexPath: () => gamePath, testModReference: (mod, ref) => mod.id === ref.id };
  const admit = async () => ({ hostVersion: '2.12.0', sourceAdmitted: true });
  admit.revalidate = () => {};
  const dispatched = [];
  api.store = { dispatch(action) {
    dispatched.push(action);
    const { persistent } = state;
    const updated = { ...persistent.mods[G][ID], rules: [action.payload.rule] };
    state.persistent = { ...persistent, mods: { ...persistent.mods, [G]: { ...persistent.mods[G], [ID]: updated } },
      deployment: { needToDeploy: { [G]: true } } };
    if (failAfterDispatch) throw Error('SYNTHETIC_REPLY_LOST');
  } };
  const ops = guard.createOperations(api, actions, selectors, {
    receipts: dir, stopped: () => {},
    reviewedAfterRule: (input, original, effect, beforeCompletion) =>
      reviewedAfterRule(api, actions, selectors, util, input, original, admit, effect, beforeCompletion),
  });
  const readArgs = { gameId: G, profileId: P, gamePath, stagingPath, downloadPath, filesystemIds,
    installRequestId: args.requestId, priorId: 'previous', ruleOwnerId: ID, targetId: 'target', conflictPath: payloadPath };
  const review = guard.safe(await ops.read_reviewed_after_rule(readArgs), api, 'read_reviewed_after_rule');
  assert.match(review.reviewSHA256, /^[a-f0-9]{64}$/);
  assert.equal(dispatched.length, 0);
  const requestId = 'local_after_test_001';
  const write = (extra = {}) => ops.add_reviewed_after_rule({ ...readArgs, requestId, reviewSHA256: review.reviewSHA256, ...extra });
  return { ...f, ops, dispatched, rule, requestId, write, manifest, gameFile, readArgs };
}

function atAfterRuleSync(t, f, change) {
  const open = fsPromises.open;
  t.mock.method(fsPromises, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (String(file).includes(f.requestId + '.completion.json.pending-')) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { await sync(); change(file); };
    }
    return handle;
  });
}

for (const timing of ['dispatch', 'pending sync']) {
  test('reviewed rule waits for conflicts at ' + timing + ' without redispatch', async t => {
    const f = await localAfterFixture(t);
    const activity = f.state.session.base.activity;
    const start = () => {
      activity.mods = ['conflicts'];
      setTimeout(() => { activity.mods = []; }, 30);
    };
    if (timing === 'dispatch') {
      const dispatch = f.api.store.dispatch;
      f.api.store.dispatch = action => { dispatch(action); start(); };
    } else atAfterRuleSync(t, f, start);
    assert.equal((await f.write()).addedCount, 1);
    assert.deepEqual(activity.mods, []);
    assert.equal(f.dispatched.length, 1);
    const result = await f.ops.reconcile_operation({requestId:f.requestId});
    assert.equal(result.terminalOperationVerified, true);
    assert.equal(result.interlock, null);
  });
}

for (const [label, change, error] of [
  ['persistent conflicts', () => {}, /CONFLICTS_TIMEOUT/],
  ['unrelated task', f => { f.state.session.base.activity.other = ['busy']; }, /BUSY_OR_AUTOMATION/],
  ['competing tool', f => { f.state.session.base.toolsRunning.tool = {}; }, /BUSY_OR_AUTOMATION/],
  ['competing collection', f => { f.state.session.collections.activeSession = {}; }, /BUSY_OR_AUTOMATION/],
  ['duplicate activity', f => { f.state.session.base.activity.mods.push('conflicts'); }, /BUSY_OR_AUTOMATION/],
  ['other activity', f => { f.state.session.base.activity.mods.push('deployment'); }, /BUSY_OR_AUTOMATION/],
  ['auto deploy', f => { f.state.settings.automation.deploy = true; }, /BUSY_OR_AUTOMATION/],
  ['dialog', f => { f.state.session.notifications.dialogs.push({}); }, /BUSY_OR_AUTOMATION/],
  ['profile', f => { f.state.settings.profiles.nextProfileId = 'other'; }, /PROFILE_TRANSITION_PENDING/],
  ['drift during wait', f => setTimeout(() => {
    f.state.persistent.mods[G][ID].rules = [];
    f.state.session.base.activity.mods = [];
  }, 10), /MOD_STATE_CHANGED/],
]) {
  test('reviewed rule holds after pending sync on ' + label, async t => {
    const f = await localAfterFixture(t);
    atAfterRuleSync(t, f, () => {
      f.state.session.base.activity.mods = ['conflicts'];
      change(f);
    });
    await assert.rejects(f.write(), error);
    assert.equal(f.dispatched.length, 1);
    assert(fs.existsSync(path.join(f.dir, 'unresolved.json')));
    assert(!fs.existsSync(path.join(f.dir, f.requestId + '.completion.json')));
  });
}

test('conflicts before dispatch do not authorize a wait or a write', async t => {
  const f = await localAfterFixture(t);
  f.state.session.base.activity.mods = ['conflicts'];
  await assert.rejects(f.write(), /BUSY_OR_AUTOMATION/);
  assert.equal(f.dispatched.length, 0);
});

test('pending receipt changed during conflict settlement remains unresolved', async t => {
  const f = await localAfterFixture(t);
  atAfterRuleSync(t, f, file => {
    f.state.session.base.activity.mods = ['conflicts'];
    setTimeout(() => {
      fs.appendFileSync(file, ' ');
      f.state.session.base.activity.mods = [];
    }, 15);
  });
  await assert.rejects(f.write(), /PENDING_RECEIPT_CHANGED/);
  assert.equal(f.dispatched.length, 1);
  assert(fs.existsSync(path.join(f.dir, 'unresolved.json')));
  assert(!fs.existsSync(path.join(f.dir, f.requestId + '.completion.json')));
});

test('local ZIP receipt authorizes only one after rule on the disabled replacement', async t => {
  const f = await localAfterFixture(t);
  const expected = structuredClone(f.state.persistent);
  expected.mods[G][ID].rules = [f.rule];
  expected.deployment.needToDeploy[G] = true;
  const before = fs.readFileSync(f.manifest);
  const done = guard.safe(await f.write(), f.api, 'add_reviewed_after_rule');
  assert.equal(done.operationCompleted, true);
  assert.equal(done.addedCount, 1);
  assert.equal(done.enabled, false);
  assert.deepEqual(f.dispatched, [{ type: 'ADD_MOD_RULE', payload: { gameId: G, modId: ID, rule: f.rule } }]);
  assert.deepEqual(f.state.persistent, expected);
  assert.deepEqual(fs.readFileSync(f.manifest), before);
  assert.equal(fs.readFileSync(f.gameFile, 'utf8'), 'previous');
  await assert.rejects(f.write(), error => error.code === 'EEXIST');
  const replay = await f.ops.reconcile_operation({ requestId: f.requestId });
  assert.equal(replay.terminalOperationVerified, true);
  await assert.rejects(f.write({ requestId: 'local_after_another_001' }));
  assert.equal(f.dispatched.length, 1);
});

for (const [label, change] of [
  ['wrong review', () => ({ reviewSHA256: '0'.repeat(64) })],
  ['alias of owner stage', f => { f.state.persistent.mods[G].alias = { installationPath: ID.toUpperCase() }; }],
  ['another record for ZIP', f => { f.state.persistent.mods[G].alias = { archiveId: 'newdownload' }; }],
  ['missing install receipt', () => ({ installRequestId: 'no_such_install_001' })],
  ['newly pending deployment', f => { f.state.persistent.deployment.needToDeploy[G] = true; }],
  ['auto deploy enabled', f => { f.state.settings.automation.deploy = true; }],
  ['manifest bytes changed', f => { fs.appendFileSync(f.manifest, ' '); }],
  ['postimage changed', f => { fs.appendFileSync(path.join(f.args.stagingPath, ID, payloadPath), '!'); }],
  ['target record changed', f => { f.state.persistent.mods[G].target.customName = 'new name'; }],
  ['prior rule removed', f => { f.state.persistent.mods[G].previous.rules = []; }],
  ['another profile enables new owner', f => { f.state.persistent.profiles.other.modState[ID] = { enabled: true }; }],
  ['imported ZIP changed', f => { fs.appendFileSync(path.join(f.args.downloadPath, ID + '.zip'), '!'); }],
  ['active profile changed', f => { f.state.session.activeProfileId = 'other'; }],
]) {
  test('local after refuses before dispatch on ' + label, async t => {
    const f = await localAfterFixture(t);
    await assert.rejects(f.write(change(f)));
    assert.equal(f.dispatched.length, 0);
    assert.equal(fs.existsSync(path.join(f.dir, 'unresolved.json')), false);
  });
}

test('local after loses a native reply and reconciles without replay', async t => {
  const f = await localAfterFixture(t, { failAfterDispatch: true });
  await assert.rejects(f.write());
  const result = await f.ops.reconcile_operation({ requestId: f.requestId });
  assert.equal(result.terminalOperationVerified, false);
  assert.equal(result.interlock.requestId, f.requestId);
  await assert.rejects(f.write({ requestId: 'local_after_test_002' }), /UNRESOLVED_OPERATION_INTERLOCK/);
  assert.equal(f.dispatched.length, 1);
});

test('local after sees an indirect cycle in native lookup rules before checking a stale review', async t => {
  const f = await localAfterFixture(t);
  const md5 = 'b'.repeat(32);
  f.state.persistent.mods[G].middle = { id: 'middle', state: 'installed', installationPath: 'middle',
    attributes: { fileMD5: md5 } };
  f.state.persistent.profiles[P].modState.middle = { enabled: true };
  f.api.lookupModMeta = async ({ fileMD5 }) => fileMD5 === md5 ? [{ value: { rules: [
    { type: 'after', reference: { id: ID } }, { type: 'before', reference: { id: 'target' } },
  ] } }] : [];
  await assert.rejects(f.write(), /REVIEWED_AFTER_CYCLE/);
  assert.equal(f.dispatched.length, 0);
  assert.equal(fs.existsSync(path.join(f.dir, 'unresolved.json')), false);
});

test('after review never requests a native file hash, which would update the download', async t => {
  const f = await localAfterFixture(t);
  f.state.persistent.mods[G].target.attributes = {fileName:'target.zip'};
  let calls = 0;
  f.api.lookupModMeta = async () => { calls++; return []; };
  await assert.rejects(f.ops.read_reviewed_after_rule(f.readArgs), /METADATA_HASH_REQUIRED/);
  assert.equal(calls,0);
  assert.equal(f.dispatched.length,0);
});

test('after review bounds stuck metadata and a late response cannot write', {timeout:5000}, async t => {
  const f = await localAfterFixture(t);
  f.state.persistent.mods[G].target.attributes = {fileMD5:'a'.repeat(32)};
  let release, signal;
  const observed = new Promise(resolve=>{ release=resolve; });
  const started = new Promise(resolve=>{ signal=resolve; });
  f.api.lookupModMeta = () => { signal(); return observed; };
  t.mock.timers.enable({apis:['setTimeout']});
  const rejected = assert.rejects(f.write(),/REVIEWED_AFTER_DEADLINE/);
  await started;
  t.mock.timers.tick(30000);
  await rejected;
  release([]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.dispatched.length,0);
  assert.equal(fs.existsSync(path.join(f.dir,'unresolved.json')),false);
});

test('Jinguji RAR5 readiness checks provider profiles, authenticates both host reads and hashes both members',
  {skip:process.platform!=='win32'||!process.env.VORTEX_JINGUJI_RAR5_FIXTURE},async t=>{
    const {row}=await import('./jinguji-test-fixture.mjs');
    const {clientRemote}=await import('./bridge.mjs');
    const {selection:s}=row;
    const f=trackedFixture(t);
    const args={...f.args,nexusModId:s.nexusModId,nexusFileId:s.nexusFileId,size:s.size,sha256:row.archiveSHA256};
    const file=path.join(args.downloadPath,s.fileName);
    fs.copyFileSync(process.env.VORTEX_JINGUJI_RAR5_FIXTURE,file,fs.constants.COPYFILE_EXCL);
    Object.assign(f.record,{localPath:s.fileName,size:s.size,fileMD5:s.md5});
    Object.assign(f.record.modInfo.nexus.ids,{modId:s.nexusModId,fileId:s.nexusFileId});
    f.state.persistent.mods[G].previous.attributes.modId=s.nexusModId;
    const name='read_tracked_nexus_install_readiness';
    const host=hostVersion=>guard.createOperations(f.api,{},f.selectors,{
      admitLocalInstallHost:async()=>({hostVersion})})[name];
    const current=host('2.12.0');
    const before=structuredClone(f.state);
    const raw=await current(args);
    assert.equal(raw.payloadFilesVerified,0);
    assert.equal(raw.archiveCRCVerified,false);
    assert.equal(raw.clientPayloadCheckRequired,true);
    assert.equal(raw.nativeInstallSupported,false);
    assert.equal(raw.effectsAllowed,false);
    await assert.rejects(host('2.11.0')(args),/TRACKED_NEXUS_RAR5_HOST/);
    await assert.rejects(current({...args,sha256:'0'.repeat(64)}),/ZIP_REQUIRED/);
    const invoke=async(edit=()=>{})=>{
      let calls=0;
      const result=await clientRemote('tools/call',{name,arguments:args},async(method,params)=>{
        assert.equal(method,'tools/call');
        assert.equal(params.name,name);
        assert.deepEqual(params.arguments,args);
        const value=guard.safe(await current(params.arguments),f.api,name);
        edit(value,++calls);
        return {content:[{type:'text',text:JSON.stringify(value)}]};
      });
      return {result,calls};
    };
    const {result,calls}=await invoke();
    assert.equal(calls,2);
    assert.equal(result.isError,undefined);
    const proof=JSON.parse(result.content[0].text);
    assert.equal(proof.payloadFilesVerified,2);
    assert.equal(proof.archivePayloadVerified,true);
    assert.equal(proof.clientPayloadCheckRequired,false);
    assert.equal(proof.otherProfilesUsingPrevious,1);
    assert.equal(proof.previousProviderCandidates,1);
    assert.equal(proof.nativeInstallSupported,false);
    assert.equal(proof.effectsAllowed,false);
    assert.equal(proof.alreadyAssociated,false);
    assert.ok(!JSON.stringify(result).includes(args.downloadPath));
    for(const edit of [
      (r,i)=>{if(i===2)r.alreadyAssociated=true;},
      r=>r.archiveGenerationSHA256='0'.repeat(64),
      r=>r.stockHostVerified=false,
      r=>r.payloadFilesVerified=2,
      r=>r.downloadId='wrong',
      r=>r.effectsAllowed=true,
    ])assert.equal((await invoke(edit)).result.isError,true);
    assert.deepEqual(f.state,before);
    assert.deepEqual(f.calls,[]);
  });

test('Jinguji review pins, host refusals and cancellation require no private archive',async()=>{
  const {row}=await import('./jinguji-test-fixture.mjs');
  const {default:pins}=await import('./tracked-jinguji.cjs');
  const {clientRemote}=await import('./bridge.mjs');
  const {proveTrackedPayload212}=await import('./tracked-native-payload.mjs');
  assert.deepEqual(pins.members,row.files);
  assert.equal(pins.filename,row.selection.fileName);
  assert.equal(pins.md5,row.selection.md5);
  const args={...row.selection,gameId:'cyberpunk2077',sha256:row.archiveSHA256,downloadId:'fixture',downloadPath:'C:\\test'};
  assert.ok(pins.matches(args));
  const read=(transport,readSignal)=>clientRemote('tools/call',
    {name:'read_tracked_nexus_install_readiness',arguments:args},transport,{readSignal});
  const cancelled=AbortSignal.abort(new Error('cancelled'));
  await assert.rejects(proveTrackedPayload212('unused.rar',{format:'rar5',sha256:row.archiveSHA256},row.files,cancelled),/cancelled/);
  if(process.platform!=='win32')return;
  let calls=0;
  await assert.rejects(read(()=>calls++,cancelled),/cancelled/);
  assert.equal(calls,0);
  for(const code of ['STALE_ACTIVE_CONTEXT','TRACKED_NEXUS_RAR5_HOST','TRACKED_NEXUS_ZIP_REQUIRED','PRIVATE_HOST_MESSAGE']){
    const result=await read(async()=>({isError:true,content:[{type:'text',text:JSON.stringify({error:code})}]}));
    assert.equal(result.isError,true);
    assert.deepEqual(JSON.parse(result.content[0].text),{error:code.startsWith('PRIVATE')?'TRACKED_RAR5_REVIEW_HOST':code});
  }
  const bad=await read(async()=>({structuredContent:{effectsAllowed:true}}));
  assert.deepEqual(JSON.parse(bad.content[0].text),{error:'TRACKED_RAR5_REVIEW_RESPONSE'});
});

test('cancellation stops only the private decoder and waits for close before cleanup',
  {skip:process.platform!=='win32'||!process.env.VORTEX_JINGUJI_RAR5_FIXTURE},async t=>{
    const {ChildProcess}=await import('node:child_process');
    const {row}=await import('./jinguji-test-fixture.mjs');
    const {proveTrackedPayload212}=await import('./tracked-native-payload.mjs');
    const original=ChildProcess.prototype.spawn;
    let active;
    t.mock.method(ChildProcess.prototype,'spawn',function(options){
      const result=original.call(this,options);
      if(path.basename(options.file)==='7z.exe' && options.cwd && path.basename(options.cwd).startsWith('vortex-tracked-payload-')){
        const record={cwd:options.cwd,closed:false,proc:this};
        active.list.push(record);
        if(active.refused) t.mock.method(this,'kill',function(){
          this.emit('error',new Error('synthetic stop refused'));
          return false;
        });
        else t.mock.method(this,'kill');
        this.once('close',()=>{record.closed=true;});
        if(active.list.length===active.stop)queueMicrotask(()=>active.abort.abort(new Error('cancelled')));
      }
      return result;
    });
    for(const [stop,refused] of [[1,false],[2,false],[1,true]]){
      active={stop,refused,list:[],abort:new AbortController()};
      await assert.rejects(proveTrackedPayload212(process.env.VORTEX_JINGUJI_RAR5_FIXTURE,
        {format:'rar5',bytes:row.selection.size,sha256:row.archiveSHA256},row.files,active.abort.signal),/cancelled/);
      assert.equal(active.list.length,stop);
      assert.ok(active.list.at(-1).proc.kill.mock.callCount()>0);
      for(const item of active.list){
        assert.ok(item.closed);
        assert.equal(fs.existsSync(item.cwd),false);
      }
    }
  });

test('cancelling while copying the tracked ZIP stops at the current block and closes both handles',
  {skip:process.platform!=='win32'},async t=>{
    const {proveTrackedPayload212}=await import('./tracked-native-payload.mjs');
    const source=await fsPromises.mkdtemp(path.join(os.tmpdir(),'tracked-copy-test-'));
    const archive=path.join(source,'review.zip');
    const bytes=Buffer.concat([zip(payloadPath),Buffer.alloc(512*1024)]);
    await fsPromises.writeFile(archive,bytes,{flag:'wx'});
    t.after(async()=>{await fsPromises.unlink(archive);await fsPromises.rmdir(source);});
    const controller=new AbortController();
    const open=fsPromises.open;
    let writes=0,privateDir;
    const handles=[];
    t.mock.method(fsPromises,'open',async function(file,flags,...rest){
      const handle=await open(file,flags,...rest);
      if(file===archive)handles.push(handle);
      if(flags==='wx' && path.basename(file)==='original.zip'){
        handles.push(handle);
        privateDir=path.dirname(file);
        const write=handle.write.bind(handle);
        t.mock.method(handle,'write',async function(...args){
          const result=await write(...args);
          writes++;
          controller.abort(new Error('cancel during copy'));
          return result;
        });
      }
      return handle;
    });
    await assert.rejects(proveTrackedPayload212(archive,{format:'zip',bytes:bytes.length,sha256:sha(bytes)},
      [{path:payloadPath,bytes:payload.length,sha256:sha(payload)}],controller.signal),/cancel during copy/);
    assert.equal(writes,1);
    assert.deepEqual(handles.map(handle=>handle.fd),[-1,-1]);
    assert.equal(fs.existsSync(privateDir),false);
    assert.equal(sha(await fsPromises.readFile(archive)),sha(bytes));
  });

test('cancellation during final cleanup suppresses even a completed RAR5 proof',
  {skip:process.platform!=='win32'||!process.env.VORTEX_JINGUJI_RAR5_FIXTURE},async t=>{
    const {row}=await import('./jinguji-test-fixture.mjs');
    const {proveTrackedPayload212}=await import('./tracked-native-payload.mjs');
    const controller=new AbortController();
    const rmdir=fsPromises.rmdir;
    t.mock.method(fsPromises,'rmdir',async function(dir,...args){
      await rmdir(dir,...args);
      if(path.basename(dir).startsWith('vortex-tracked-payload-'))
        controller.abort(new Error('cancel during cleanup'));
    });
    await assert.rejects(proveTrackedPayload212(process.env.VORTEX_JINGUJI_RAR5_FIXTURE,
      {format:'rar5',bytes:row.selection.size,sha256:row.archiveSHA256},row.files,controller.signal),
      /cancel during cleanup/);
  });

test('a same-size edit to pending completion cannot change the published install result', async t => {
  const f = guardedFixture(t);
  afterPendingSync(t, file => {
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /"enabled":false/);
    freezeGenerationClock(t,file);
    fs.writeFileSync(file,text.replace('"enabled":false','"enabled":true '));
  });
  await assert.rejects(f.operations.install_local_archive(f.args), /PENDING_RECEIPT_CHANGED/);
  assert.equal(fs.existsSync(path.join(f.dir, f.args.requestId + '.completion.json')),false);
  assert.equal(fs.existsSync(path.join(f.dir,'unresolved.json')),true);
});

for (const step of [1,2,3]) test('same-tick ZIP change blocks native boundary '+step, async t => {
  const f=fixture(t,{onHostAdmission: n=>{
    if (n!==step) return;
    const file=step===1 ? f.args.archivePath : path.join(f.args.downloadPath,ID+'.zip');
    freezeGenerationClock(t,file);
    fs.writeFileSync(file, Buffer.alloc(f.args.size,65));
  }});
  await assert.rejects(installLocalArchive(f.api,f.args,f.services),step===3
    ? /LOCAL_ARCHIVE_NATIVE_FAILED_RECONCILE/ : /LOCAL_ARCHIVE_CHANGED/);
  if (step===3) assert.match(f.nativeFailure().message,/LOCAL_ARCHIVE_CHANGED/);
  assert.equal(f.calls.length,step-1);
  assert.equal(fs.existsSync(path.join(f.args.stagingPath,ID)),false);
});

test('both retained ZIP handles and listeners are released if the first close throws', async t => {
  const f=guardedFixture(t);
  const {openSync,closeSync}=fs, handles=new Map();
  let first, closed=false;
  t.mock.method(fs,'openSync',(file, ...args)=>{
    const fd=openSync(file,...args);
    if (file===f.args.archivePath && args[0]==='r' && first===undefined) first=fd;
    if (typeof file==='string' && file.endsWith(ID+'.zip')) handles.set(fd,file);
    return fd;
  });
  t.mock.method(fs,'closeSync',fd=>{
    closeSync(fd);
    if (handles.delete(fd) && fd===first && !closed) {closed=true;throw Error('ZIP_CLOSE_FAILED');}
  });
  try {
    await assert.rejects(f.operations.install_local_archive(f.args), /ZIP_CLOSE_FAILED/);
    assert.ok(closed);
    assert.equal(handles.size,0);
    assert.deepEqual(f.guards.eventNames(),[]);
    assert.ok(fs.existsSync(path.join(f.dir,'unresolved.json')));
  } finally {for(const fd of handles.keys()) closeSync(fd);}
});
