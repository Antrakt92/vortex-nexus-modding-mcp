'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { inspectOwnZip, inspectTrackedArchiveZip, inspectTrackedZip, plainCyberpunkPath, LIMITS } = require('./own-zip.cjs');
const { validateLocalArchiveName, assertLocalArchiveAdmission } = require('./local-archive-policy.cjs');
const { createInstallDiagnostics } = require('./install-diagnostics.cjs');
const { TERMINAL, validDownloadId } = require('./download-identity.cjs');
const need = (ok, code) => { if (!ok) throw Error(code); };
const stamp = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.nlink].join(':');
const hooks = new WeakMap();
function ordinary(file, missingCode) {
  need(path.isAbsolute(file), 'LOCAL_ARCHIVE_ABSOLUTE_PATH_REQUIRED');
  for (let p = file; ; p = path.dirname(p)) {
    const stat = fs.lstatSync(p, {throwIfNoEntry:missingCode === undefined});
    need(stat, missingCode);
    need(!stat.isSymbolicLink(), 'LOCAL_ARCHIVE_REPARSE_PATH');
    if (p === path.dirname(p)) break;
  }
}
function verifyPathGeneration(file, generation, code) {
  ordinary(file, code);
  need(stamp(fs.lstatSync(file, { bigint: true })) === generation, code);
}
function verifyGeneration(file, fd, generation, code) {
  verifyPathGeneration(file, generation, code);
  need(stamp(fs.fstatSync(fd, { bigint: true })) === generation, code);
}
function readExact(fd, buffer, length, code) {
  for (let offset = 0; offset < length;) {
    const count = fs.readSync(fd, buffer, offset, length - offset, null);
    need(count > 0, code);
    offset += count;
  }
}

// Each read is capped by the already admitted ZIP or member size, even if a
// concurrent writer grows the file. Reopening must preserve the original inode.
function verifyFileBytes(file, size, sha256, code, block, {assertWork, expectedGeneration, singleLink} = {}) {
  ordinary(file, code);
  const fd = fs.openSync(file, 'r');
  try {
    const before = fs.fstatSync(fd, {bigint:true});
    const generation = stamp(before);
    need(before.isFile() && before.size === BigInt(size) && (!singleLink || before.nlink === 1n)
      && (expectedGeneration === undefined || generation === expectedGeneration), code);
    const hash = crypto.createHash('sha256');
    for (let left = size; left > 0;) {
      assertWork?.();
      const length = Math.min(left, block.length);
      readExact(fd, block, length, code);
      hash.update(block.subarray(0, length));
      left -= length;
    }
    verifyGeneration(file, fd, generation, code);
    need(hash.digest('hex') === sha256, code);
    return generation;
  } finally { fs.closeSync(fd); }
}

// The install entry point never accepts read-only layout exceptions from callers.
const packageProof = args => verifyPackage(args, inspectOwnZip);
const trackedZipProof = args => verifyPackage(args, inspectTrackedArchiveZip, {allowRootReadme:true});
const trackedInstallProof = args => verifyPackage(args, inspectTrackedZip);

function verifyPackage(args, inspect, {allowRootReadme = false} = {}) {
  const proof=openPackage(args,inspect);
  try {
    // CRC and hash checks cover every member. A root ReadMe.txt is evidence
    // for a tracked download only. Never discard it or authorize deployment.
    const extra = Object.keys(proof.payload).filter(name => !plainCyberpunkPath(name));
    const readme = allowRootReadme && extra.length === 1 && proof.payloadFiles > 1
      && extra[0].toLowerCase() === 'readme.txt';
    need(extra.length === 0 || readme, 'LOCAL_ARCHIVE_PAYLOAD_SCOPE_UNSUPPORTED');
    if (readme) proof.rootReadmeVerified = true;
    return proof;
  } catch (error) {proof.close();throw error;}
}

async function trackedRar5Proof(args,signal) {
  const {inspectRar5Index,rar5Layout}=require('./tracked-rar5.cjs');
  const source=openPackage(args,inspectRar5Index);
  try {
    const {verify,verifyPath,close,...index}=source;
    const layout=await rar5Layout(args.archivePath,index,signal);
    verify();
    return {...layout,verify,verifyPath,close};
  } catch (error) {source.close();throw error;}
}

function openPackage(args,inspect) {
  const file = args.archivePath;
  ordinary(file);
  const fd = fs.openSync(file, 'r');
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    need(before.isFile() && before.size > 0n && before.size <= BigInt(LIMITS.archiveBytes)
      && before.size === BigInt(args.size), 'LOCAL_ARCHIVE_SIZE_MISMATCH');
    const generation = stamp(before);
    const verify = () => {
      need(args.archivePath === file, 'LOCAL_ARCHIVE_CHANGED');
      verifyGeneration(file, fd, generation, 'LOCAL_ARCHIVE_CHANGED');
    };
    // File length was checked above. Never read to EOF from a growing archive.
    const bytes = Buffer.allocUnsafe(Number(before.size));
    readExact(fd, bytes, bytes.length, 'LOCAL_ARCHIVE_CHANGED');
    verify();
    const proof = inspect(bytes);
    need(proof.sha256 === args.sha256, 'LOCAL_ARCHIVE_HASH_MISMATCH');
    verify();
    const verifyPath = (afterSync = false) => {
      need(args.archivePath === file, 'LOCAL_ARCHIVE_CHANGED');
      verifyPathGeneration(file, generation, 'LOCAL_ARCHIVE_CHANGED');
      if (afterSync) verifyFileBytes(file, proof.bytes, proof.sha256, 'LOCAL_ARCHIVE_CHANGED',
        Buffer.allocUnsafe(64 * 1024), {expectedGeneration:generation});
    };
    return { ...proof, verify, verifyPath, close: () => fs.closeSync(fd) };
  } catch (error) { fs.closeSync(fd); throw error; }
}
function verifyStagedPayload(root, pkg, assertWork) {
  return verifyTree(root, pkg, {assertWork, code:'LOCAL_ARCHIVE_STAGED_BYTES_UNVERIFIED'});
}

function verifyTrackedStagedPayload(root, pkg) {
  return verifyTree(root, pkg, {singleLink:true, code:'TRACKED_ZIP_STAGED_BYTES_UNVERIFIED'});
}

function verifyTree(root, pkg, {assertWork, code, singleLink}) {
  const block = Buffer.allocUnsafe(64 * 1024);
  const remaining = new Map(Object.keys(pkg.payload).map(name => [name.toLowerCase(), name]));
  const dirs = new Set(pkg.payloadDirectories.map(name => name.toLowerCase()));
  const files = new Map(), directories = new Map();

  function verifyDirectory(dir, prefix) {
    const before = fs.lstatSync(dir, { bigint: true });
    need(before.isDirectory() && !before.isSymbolicLink(), code);
    const generation = stamp(before);
    const names = new Set();
    directories.set(dir, {generation, names});
    const entries = fs.opendirSync(dir);
    try {
      for (let entry; (entry = entries.readSync()) !== null;) {
        assertWork?.();
        const file = path.join(dir, entry.name), relative = prefix + entry.name;
        const key = relative.toLowerCase();
        names.add(entry.name);
        if (entry.isDirectory()) {
          need(dirs.delete(key), code);
          verifyDirectory(file, relative + '/');
        } else {
          const expected = remaining.get(key);
          need(entry.isFile() && expected !== undefined, code);
          remaining.delete(key);
          const size = pkg.payloadSizes[expected], sha256 = pkg.payload[expected];
          const generation = verifyFileBytes(file, size, sha256, code, block, {assertWork, singleLink});
          files.set(file, {generation, size, sha256});
        }
      }
    } finally { entries.closeSync(); }
    need(stamp(fs.lstatSync(dir, { bigint: true })) === generation, code);
  }

  ordinary(root, code);
  verifyDirectory(root, '');
  need(remaining.size === 0, code);
  // Windows can coalesce timestamps across writes. Pin actual names including
  // case, and stop on the first new/duplicate name instead of reading to EOF
  // from a directory that could be growing.
  return (afterSync = false) => {
    ordinary(root, code);
    if (afterSync) for (const [file, {generation, size, sha256}] of files)
      verifyFileBytes(file, size, sha256, code, block, {expectedGeneration:generation, singleLink});
    for (const [dir, {generation, names}] of directories) {
      const stat = fs.lstatSync(dir, {bigint:true, throwIfNoEntry:false});
      need(stat?.isDirectory() && !stat.isSymbolicLink() && stamp(stat) === generation, code);
      const unseen = new Set(names);
      const entries = fs.opendirSync(dir);
      try {
        for (let entry; (entry = entries.readSync()) !== null;) need(unseen.delete(entry.name), code);
      } finally { entries.closeSync(); }
      need(unseen.size === 0 && stamp(fs.lstatSync(dir, {bigint:true})) === generation, code);
    }
    for (const [file, {generation}] of files) {
      const stat = fs.lstatSync(file, {bigint:true, throwIfNoEntry:false});
      need(stat?.isFile() && stamp(stat) === generation, code);
    }
  };
}
function noNexus(value, depth = 0) {
  need(depth <= 12, 'LOCAL_ARCHIVE_METADATA_UNSAFE');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (/^(?:modId|fileId|revisionId|collectionId|nexusModId|nexusFileId)$/i.test(key))
      need(child === undefined || child === null, 'LOCAL_ARCHIVE_METADATA_UNSAFE');
    if (/^(?:source|repository)$/i.test(key)) need(!/^nexus(?:mods)?$/i.test(String(child)), 'LOCAL_ARCHIVE_METADATA_UNSAFE');
    if (child && typeof child === 'object') noNexus(child, depth + 1);
  }
}
function boundaryHooks(api) {
  if (hooks.has(api)) return hooks.get(api);
  need(typeof api.onAsync === 'function', 'LOCAL_ARCHIVE_NATIVE_HOOK_UNAVAILABLE');
  const state = { active: null };
  api.onAsync('will-install-mod', async (game, downloadId, modId, info) => {
    const active = state.active;
    if (!active) return;
    try {
    need(!active.uncertain && game === active.gameId && downloadId === active.downloadId
      && modId === active.modId && !active.hookSeen, 'LOCAL_ARCHIVE_UNOWNED_INSTALL');
    active.diagnostics.assertWork();
    const leave = active.diagnostics.enter('native_hook');
    let permitted = false;
    try {
    active.hookSeen = true;
    noNexus(info);
    // Native captures the download when it accepts start-install-download.
    // Rechecking Redux alone would miss an alternate path that was restored
    // before this hook ran.
    active.verifyDownload(info?.download);
    await active.check();
    active.permit();
    active.diagnostics.assertWork();
    need(!active.uncertain && !active.violation, 'LOCAL_ARCHIVE_NATIVE_OPERATION_HELD');
    // The stock manager assigns a later lookup match to this hook payload before
    // previous-version detection. A newly appearing match must fail, not replace.
    need(info && info.meta === undefined, 'LOCAL_ARCHIVE_METADATA_UNSAFE');
    Object.defineProperty(info, 'meta', { enumerable: true, configurable: false,
      get: () => undefined, set: () => { throw Error('LOCAL_ARCHIVE_METADATA_CHANGED'); } });
    permitted = true;
    } finally { if (permitted) leave(); }
    } catch (error) { active.violation = true; throw error; }
  });
  api.onAsync('will-remove-mods', async () => {
    if (state.active) state.active.violation = true;
    need(!state.active, 'LOCAL_ARCHIVE_REPLACEMENT_REFUSED');
  });
  hooks.set(api, state); return state;
}
function native(api, event, args, timeoutMs, active) {
  let settled = false;
  return active.diagnostics.wait(event === 'import-downloads' ? 'native_import' : 'native_install', () => new Promise((resolve, reject) => {
    const callback = (error, result) => {
      if (settled) return;
      settled = true;
      if (error) { active.uncertain = true; reject(Error('LOCAL_ARCHIVE_NATIVE_FAILED_RECONCILE')); }
      else resolve(result);
    };
    try { need(api.events.emit(event, ...args(callback)), 'LOCAL_ARCHIVE_NATIVE_LISTENER_MISSING'); }
    catch (error) { settled = true; reject(error); }
  }), timeoutMs, {onTimeout: () => { settled = true; active.uncertain = true; }}).catch(error => {
    // Keep the existing native-stage timeout code; the new diagnostics identify
    // its exact phase. The overall operation cutoff has its own explicit code.
    if (error?.code === 'LOCAL_ARCHIVE_STAGE_TIMEOUT') throw Error('LOCAL_ARCHIVE_NATIVE_TIMEOUT_RECONCILE');
    throw error;
  });
}
async function installLocalArchive(api, args, { check, checkContext = check, effect, beforeCompletion, admitHost, timeoutMs = 120000, diagnostics = createInstallDiagnostics() }) {
  diagnostics.assertWork();
  need(args.gameId === 'cyberpunk2077', 'LOCAL_ARCHIVE_GAME_UNSUPPORTED');
  need(typeof admitHost === 'function', 'LOCAL_ARCHIVE_SOURCE_ADMISSION_REQUIRED');
  const name = path.basename(args.archivePath), modId = validateLocalArchiveName(name);
  const holder = boundaryHooks(api);
  need(!holder.active, 'LOCAL_ARCHIVE_NATIVE_OPERATION_HELD');
  const baseline = structuredClone(api.getState().persistent.mods || {});
  baseline[args.gameId] ||= {};
  const profiles = structuredClone(api.getState().persistent.profiles || {});
  const baselineDownloadIds = new Set(Object.keys(api.getState().persistent.downloads?.files || {}));
  const verifyTargetDisabled = (state = api.getState(), enabledCode = 'LOCAL_ARCHIVE_TARGET_ALREADY_ENABLED') => {
    const invalid = 'LOCAL_ARCHIVE_TARGET_FLAG_UNVERIFIABLE';
    for (const profile of Object.values(state.persistent.profiles ?? {})) {
      if (profile.gameId !== args.gameId || profile.modState === undefined) continue;
      const { modState } = profile;
      need(modState && typeof modState === 'object' && !Array.isArray(modState), invalid);
      if (!Object.hasOwn(modState, modId)) continue;
      const flag = modState[modId];
      need(flag && typeof flag === 'object' && !Array.isArray(flag)
        && Object.hasOwn(flag, 'enabled') && typeof flag.enabled === 'boolean', invalid);
      need(flag.enabled === false, enabledCode);
    }
  };
  verifyTargetDisabled();
  diagnostics.phase('package');
  let pkg;
  const active = { gameId: args.gameId, modId, downloadId: null, hookSeen: false, uncertain: false, diagnostics };
  diagnostics.onTrip(() => { active.uncertain = true; });
  let completed = false, nativeStarted = false, importedProof;
  const currentDownload = (state = api.getState()) => state.persistent.downloads?.files?.[active.downloadId];
  active.verifyDownload = record => {
    need(!baselineDownloadIds.has(active.downloadId) && record?.state === 'finished'
      && Array.isArray(record.game) && record.game.length === 1 && record.game[0] === args.gameId
      && record.localPath === name, 'LOCAL_ARCHIVE_IMPORTED_IDENTITY_MISMATCH');
  };
  const verifyImportedDownload = (state, installedLocalMod = false) => {
    const record = currentDownload(state);
    active.verifyDownload(record);
    if (installedLocalMod && Object.hasOwn(record, 'installed')) {
      // Stock Vortex writes this local archive-to-mod association on completion.
      const { installed, ...metadata } = record;
      need(installed && typeof installed === 'object' && Object.keys(installed).length === 2
        && Object.hasOwn(installed, 'gameId') && Object.hasOwn(installed, 'modId')
        && installed.gameId === args.gameId && installed.modId === modId, 'LOCAL_ARCHIVE_METADATA_UNSAFE');
      noNexus(metadata);
    } else {
      noNexus(record);
    }
  };
  const verifyArchives = () => { pkg.verify(); importedProof?.verify(); };
  const importDestination = path.join(args.downloadPath, name);
  const verifyImportDestination = () => {
    need(!Object.values(api.getState().persistent.downloads?.files || {}).some(d =>
      typeof d.localPath === 'string' && path.basename(d.localPath).toLowerCase() === name.toLowerCase()), 'LOCAL_ARCHIVE_ALREADY_TRACKED');
    // Vortex prompts to replace an existing destination even when no Redux
    // download record owns it. Refuse that path before starting native import.
    need(!fs.lstatSync(importDestination, {throwIfNoEntry: false}), 'LOCAL_ARCHIVE_DOWNLOAD_PATH_COLLISION');
  };
  const listeners = [];
  function arm(event, fn) {
    need(typeof api.events.prependListener === 'function' && typeof api.events.removeListener === 'function', 'LOCAL_ARCHIVE_NATIVE_GUARD_UNAVAILABLE');
    api.events.prependListener(event, fn); listeners.push([event, fn]);
  }
  async function admission() {
    diagnostics.assertWork();
    need(!active.uncertain && !active.violation, 'LOCAL_ARCHIVE_NATIVE_OPERATION_HELD');
    checkContext(); verifyArchives();
    await diagnostics.wait('host_admission', admitHost, 30000);
    diagnostics.assertWork(); checkContext(); verifyArchives();
    const metadata = await diagnostics.wait('metadata', () => api.lookupModMeta({ fileMD5: pkg.md5, fileSize: pkg.bytes, gameId: args.gameId }), 30000);
    diagnostics.assertWork();
    checkContext(); verifyArchives();
    assertLocalArchiveAdmission({ archiveName: name, mods: api.getState().persistent.mods?.[args.gameId] || {},
      existingDirectories: fs.readdirSync(args.stagingPath), metadata, autoEnable: false, autoDeploy: false });
    need(!active.uncertain && !active.violation, 'LOCAL_ARCHIVE_NATIVE_OPERATION_HELD');
  }
  active.check = admission;
  // The awaited admission returns through another microtask. Rescan immediately
  // at the final synchronous hook permission rather than reusing earlier absence.
  // A generation can be unchanged across an in-place write on Windows.
  // Read only the ZIP consumed by the next native step at its final boundary.
  const permitInstall = () => {
    verifyTargetDisabled(); verifyArchives(); verifyImportedDownload();
    importedProof.verifyPath(true);
    diagnostics.assertWork();
  };
  active.permit = () => { diagnostics.assertWork(); check(); permitInstall(); };
  try {
    pkg = diagnostics.measureSync('archive_proof', () => packageProof(args));
    holder.active = active;
    diagnostics.assertWork(); diagnostics.phase('preflight');
    await admission();
    verifyImportDestination();
    arm('start-install', () => { active.violation = true; throw Error('LOCAL_ARCHIVE_UNOWNED_INSTALL'); });
    arm('start-install-download', (id, options) => {
      if (!(active.dispatching && id === active.downloadId && options?.allowAutoEnable === false
        && options?.profileId === args.profileId)) { active.violation = true; throw Error('LOCAL_ARCHIVE_UNOWNED_INSTALL'); }
      active.dispatching = false;
    });
    for (const event of ['remove-mod', 'remove-mods']) arm(event, () => { active.violation = true; throw Error('LOCAL_ARCHIVE_REPLACEMENT_REFUSED'); });
    diagnostics.phase('import');
    const ids = await effect(() => {
      nativeStarted = true;
      return native(api, 'import-downloads', cb => [[args.archivePath], values => cb(null, values), true], timeoutMs, active);
    }, () => { verifyTargetDisabled(); pkg.verifyPath(true); verifyImportDestination(); diagnostics.assertWork(); });
    need(Array.isArray(ids) && ids.length === 1 && validDownloadId(ids[0]), 'LOCAL_ARCHIVE_IMPORT_RESULT_INVALID');
    active.downloadId = ids[0];
    diagnostics.phase('import_settle');
    await diagnostics.wait('import_settle', async () => {
      while (true) {
        diagnostics.assertWork();
        const state = currentDownload()?.state;
        if (state === 'finished') break;
        need(!TERMINAL.has(state), 'LOCAL_ARCHIVE_IMPORT_REQUIRES_USER_ATTENTION');
        checkContext();
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }, timeoutMs);
    diagnostics.assertWork();
    verifyImportedDownload();
    importedProof = diagnostics.measureSync('archive_proof', () => packageProof({ ...args, archivePath: importDestination }));
    await admission();
    diagnostics.phase('install');
    const installed = await effect(() => {
      active.dispatching = true;
      return native(api, 'start-install-download', cb => [active.downloadId,
        { allowAutoEnable: false, profileId: args.profileId }, cb], timeoutMs, active);
    }, permitInstall);
    check(); verifyArchives(); need(!active.violation && !active.uncertain, 'LOCAL_ARCHIVE_NATIVE_OPERATION_HELD');
    diagnostics.assertWork(); diagnostics.phase('staged_proof');
    need(installed === modId && active.hookSeen, 'LOCAL_ARCHIVE_INSTALLED_IDENTITY_MISMATCH');
    const verifiedInstalledState = () => {
      const state = api.getState(), mod = state.persistent.mods?.[args.gameId]?.[modId];
      need(mod?.state === 'installed' && mod.id === modId && mod.installationPath === modId && mod.archiveId === active.downloadId,
        'LOCAL_ARCHIVE_INSTALLED_RECORD_UNVERIFIED');
      verifyTargetDisabled(state, 'LOCAL_ARCHIVE_INSTALLED_RECORD_UNVERIFIED');
      return state;
    };
    const verifyRecords = () => {
      const state = verifiedInstalledState();
      verifyImportedDownload(state, true);
      const afterMods = structuredClone(state.persistent.mods || {}); delete afterMods[args.gameId][modId];
      const afterProfiles = structuredClone(state.persistent.profiles || {});
      for (const [profileId, profile] of Object.entries(afterProfiles)) {
        if (profile.modState && Object.hasOwn(profile.modState, modId)
          && !Object.hasOwn(profiles[profileId]?.modState ?? {}, modId)) {
          need(profileId === args.profileId && profile.modState[modId]?.enabled === false, 'LOCAL_ARCHIVE_OTHER_PROFILE_CHANGED');
          delete profile.modState[modId];
        }
      }
      need(JSON.stringify(afterMods) === JSON.stringify(baseline)
        && JSON.stringify(afterProfiles) === JSON.stringify(profiles), 'LOCAL_ARCHIVE_EXISTING_STATE_CHANGED');
    };
    verifiedInstalledState();
    const verifyStage = diagnostics.measureSync('staged_proof',
      () => verifyStagedPayload(path.join(args.stagingPath, modId), pkg, diagnostics.assertWork));
    const verifyCompletion = (afterSync = false) => {
      verifyRecords();
      // Receipt publication is non-cancelable. Recheck the bounded inputs after
      // fsync without starting native work or reopening diagnostics admission.
      pkg.verifyPath(afterSync); importedProof.verifyPath(afterSync);
      verifyStage(afterSync);
      if (afterSync) { pkg.verifyPath(); importedProof.verifyPath(); }
    };
    if (beforeCompletion) beforeCompletion(verifyCompletion); else verifyCompletion(true);
    diagnostics.assertWork();
    completed = true;
    return { modId, downloadId: active.downloadId, installedRecordVerified: true, enabled: false,
      archiveSha256Verified: true, payloadFilesVerified: pkg.payloadFiles };
  } finally {
    try { pkg?.close(); }
    finally {
      try { importedProof?.close(); }
      finally {
        // An unknown native outcome remains guarded until reconciliation.
        if (completed || !nativeStarted) {
          for (const [event, fn] of listeners) api.events.removeListener(event, fn);
          holder.active = null;
        } else active.uncertain = true;
      }
    }
  }
}
module.exports = { installLocalArchive, packageProof, trackedZipProof, trackedInstallProof, trackedRar5Proof, noNexus, verifyStagedPayload, verifyTrackedStagedPayload };
