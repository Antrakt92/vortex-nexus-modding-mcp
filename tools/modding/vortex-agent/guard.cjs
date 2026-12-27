'use strict';
const fs = require('node:fs/promises');
const disk = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { execFile, spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { safe } = require('./serialization.cjs');
const downloads = require('./download-identity.cjs');
const receipts = require('./receipts.cjs');
const { installLocalArchive, trackedZipProof } = require('./local-archive-install.cjs');
const jinguji = require('./tracked-jinguji.cjs');
const { LIMITS: ZIP_LIMITS } = require('./own-zip.cjs');
const { privateRootDownloadProjection } = require('./private-collection-activation.cjs');
const { createInstallDiagnostics, validInstallDiagnostics } = require('./install-diagnostics.cjs');
const liveInstallDiagnostics = new Map();
const diagnosticKey = (dir, requestId) => path.resolve(dir) + '\0' + requestId;
const RECEIPTS = require('./paths.cjs').receipts;
const PROTOCOL = 'vortex-agent/1';
const processes = Object.freeze({
  cyberpunk2077: ['Cyberpunk2077.exe', 'REDprelauncher.exe'],
  assassinscreedunity: ['ACU.exe'],
  skyrimse: ['SkyrimSE.exe', 'skse64_loader.exe'],
  skyrimvr: ['SkyrimVR.exe', 'sksevr_loader.exe'],
  fallout4: ['Fallout4.exe', 'f4se_loader.exe'],
});
function insist(ok, code) { if (!ok) throw new Error(code); }
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function observedEnabled(modState, modId) {
  if (modState === undefined) return false;
  if (!isRecord(modState)) return null;
  if (!Object.hasOwn(modState, modId)) return false;
  const entry = modState[modId];
  return isRecord(entry) && Object.hasOwn(entry, 'enabled') && typeof entry.enabled === 'boolean'
    ? entry.enabled : null;
}
function observedProfileEnabled(state, {profileId, gameId}, modId) {
  const profile = state.persistent?.profiles?.[profileId];
  return profile?.gameId === gameId ? observedEnabled(profile.modState, modId) : null;
}
const PROCESS_SNAPSHOT_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  # Absolute built-in module path avoids inherited PowerShell 7 PSModulePath.
  Import-Module ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
  $items = [System.Diagnostics.Process]::GetProcesses()
  try {
    [string[]] $names = @(foreach ($item in $items) { $item.ProcessName + '.exe' })
  } finally { foreach ($item in $items) { $item.Dispose() } }
  @{schema=1; complete=$true; count=$names.Length; names=$names} | Microsoft.PowerShell.Utility\\ConvertTo-Json -Compress -Depth 3
  exit 0
} catch {
  [Console]::Error.WriteLine('PROCESS_ENUMERATION_FAILED')
  exit 1
}`;
function processProbe() {
  const windows = process.env.SystemRoot;
  insist(typeof windows === 'string' && /^[a-z]:\\[^<>:"|?*\x00-\x1f]+$/i.test(windows)
    && path.win32.normalize(windows) === windows, 'PROCESS_LIST_UNVERIFIABLE');
  const exe = path.win32.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PROCESS_SNAPSHOT_SCRIPT, 'utf16le').toString('base64')];
  const options = { encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true };
  return { exe, args, options };
}
function parseProcessNames(stdout, stderr) {
  insist(typeof stdout === 'string' && typeof stderr === 'string' && stderr.trim() === '', 'PROCESS_LIST_UNVERIFIABLE');
  const snapshot = JSON.parse(stdout);
  insist(snapshot && !Array.isArray(snapshot) && Object.keys(snapshot).sort().join(',') === 'complete,count,names,schema'
    && snapshot.schema === 1 && snapshot.complete === true && Array.isArray(snapshot.names)
    && Number.isInteger(snapshot.count) && snapshot.count > 0 && snapshot.count <= 65536
    && snapshot.names.length === snapshot.count
    && snapshot.names.every(name => typeof name === 'string' && name.length > 0 && name.length <= 260
      && !/[\\/\x00-\x1f\x7f]/.test(name)), 'PROCESS_LIST_UNVERIFIABLE');
  return snapshot.names.map(name => name.toLowerCase());
}
function processNames() {
  try {
    const { exe, args, options } = processProbe();
    const result = spawnSync(exe, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    insist(!result.error && result.status === 0 && !result.signal, 'PROCESS_LIST_UNVERIFIABLE');
    return parseProcessNames(result.stdout, result.stderr);
  } catch { throw new Error('PROCESS_LIST_UNVERIFIABLE'); }
}
async function processNamesAsync() {
  try {
    const { exe, args, options } = processProbe();
    return await new Promise((resolve, reject) => {
      execFile(exe, args, options, (error, stdout, stderr) => {
        if (error) return reject(error);
        try { resolve(parseProcessNames(stdout, stderr)); }
        catch (error) { reject(error); }
      });
    });
  } catch { throw new Error('PROCESS_LIST_UNVERIFIABLE'); }
}
function noRunningTools(state, gameId) {
  insist(process.platform === 'win32', 'WINDOWS_PROCESS_CHECK_REQUIRED');
  insist(processes[gameId], 'UNSUPPORTED_GAME_PROCESS_GUARD');
  insist(Object.keys(state.session?.base?.toolsRunning || {}).length === 0, 'GAME_OR_TOOL_RUNNING');
}
function stopped(state, gameId) {
  noRunningTools(state, gameId);
  const names = processNames();
  insist(!processes[gameId].some(name => names.includes(name.toLowerCase())), 'GAME_RUNNING');
}
async function stoppedAsync(state, gameId) {
  noRunningTools(state, gameId);
  const names = await processNamesAsync();
  insist(!processes[gameId].some(name => names.includes(name.toLowerCase())), 'GAME_RUNNING');
}
function context(api, selectors) {
  return contextFromState(api.getState(), selectors);
}
function contextFromState(state, selectors) {
  const profileId = selectors.activeProfileId(state);
  const gameId = selectors.activeGameId(state);
  const result = { gameId, profileId, gamePath: state.settings?.gameMode?.discovered?.[gameId]?.path,
    stagingPath: gameId ? selectors.installPathForGame(state, gameId) : undefined,
    downloadPath: gameId ? selectors.downloadPathForGame(state, gameId) : undefined };
  result.filesystemIds = {};
  for (const key of ['gamePath', 'stagingPath', 'downloadPath']) {
    if (result[key] !== undefined) {
      insist(path.isAbsolute(result[key]), 'ABSOLUTE_PATH_REQUIRED');
      result[key] = disk.realpathSync(result[key]);
      result.filesystemIds[key] = identity(result[key]);
    }
  }
  return result;
}
function identity(file) { const stat = disk.statSync(file, { bigint: true }); insist(stat.isDirectory(), 'PATH_NOT_DIRECTORY'); return `${stat.dev}:${stat.ino}`; }
function normalized(p) { return path.resolve(p).toLowerCase(); }
function assertContext(api, selectors, args, stop = stopped) {
  const state = api.getState();
  const live = contextFromState(state, selectors);
  insist(live.gameId === args.gameId && live.profileId === args.profileId
    && state.persistent?.profiles?.[args.profileId]?.gameId === args.gameId, 'STALE_ACTIVE_CONTEXT');
  const profileSettings = state.settings?.profiles;
  insist(!profileSettings || profileSettings.nextProfileId === args.profileId, 'PROFILE_TRANSITION_PENDING');
  for (const key of ['gamePath', 'stagingPath', 'downloadPath']) {
    insist(typeof live[key] === 'string' && typeof args[key] === 'string' && path.isAbsolute(args[key])
      && normalized(live[key]) === normalized(args[key])
      && normalized(disk.realpathSync(args[key])) === normalized(args[key]), 'PATH_PIN_MISMATCH');
    insist(args.filesystemIds?.[key] === live.filesystemIds[key], 'FILESYSTEM_IDENTITY_MISMATCH');
  }
  stop(state, args.gameId);
  return live;
}
async function digest(handle, size, original) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  for await (const chunk of handle.createReadStream({ autoClose: false, start: 0, end: size - 1 })) {
    insist(!original?.signal?.aborted, 'TRACKED_ORIGINAL_READ_CANCELLED');
    bytes += chunk.length;
    hash.update(chunk);
    original?.md5Hasher.update(chunk);
  }
  insist(bytes === size, 'DOWNLOAD_ARCHIVE_CHANGED');
  return hash.digest('hex');
}
function fileStamp(stat) { return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`; }
async function archive(api, args, id, selectors = {}, catalog, privateRoot = false, original, retain) {
  const projection = () => {
    const state = api.getState(), record = state.persistent?.downloads?.files?.[id];
    if (privateRoot) return privateRootDownloadProjection(state, args);
    const resolved = downloads.resolveDownload(record, state, selectors, downloads.catalogSnapshot(catalog));
    const projected = { state: record?.state, localPath: record?.localPath, ...resolved };
    if (original) {
      projected.fileMD5 = downloads.originalIdentity(record, projected, {...original, size:args.size});
    }
    return projected;
  };
  const pinned = projection();
  insist(pinned.state === 'finished' && !pinned.ambiguous && pinned.gameId === args.gameId, 'DOWNLOAD_NOT_SINGLE_GAME');
  insist(typeof pinned.localPath === 'string', 'DOWNLOAD_PATH_MISSING');
  if (original) {
    insist(!/[\x00-\x1f\x7f]/.test(pinned.localPath)
      && /^[^ .<>:"/\\|?*\x00-\x1f][^<>:"/\\|?*\x00-\x1f]{0,192}\.(?:zip|7z|rar)$/i.test(pinned.localPath)
      && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(?:\.|$)/i.test(pinned.localPath),
    'TRACKED_ORIGINAL_ARCHIVE_NAME_UNSUPPORTED');
    if (original.formatRequired==='rar5') insist(/\.rar$/i.test(pinned.localPath),'TRACKED_NEXUS_RAR5_REQUIRED');
    else if (original.admitArchive) insist(jinguji.matches(args) ? pinned.localPath === jinguji.filename
      : /\.zip$/i.test(pinned.localPath), 'TRACKED_NEXUS_ZIP_REQUIRED');
    original.filenameSHA256 = crypto.createHash('sha256').update(pinned.localPath).digest('hex');
  }
  const recordPin = JSON.stringify(pinned);
  const verifyRecord = () => insist(JSON.stringify(projection()) === recordPin, 'DOWNLOAD_RECORD_CHANGED');
  const file = path.resolve(args.downloadPath, pinned.localPath);
  const real = await fs.realpath(file), root = await fs.realpath(args.downloadPath);
  insist(path.dirname(normalized(real)) === normalized(root)
    && normalized(file) === normalized(real), 'DOWNLOAD_PATH_ESCAPE');
  verifyRecord();
  let beforeAdmission;
  if (original?.admitArchive) {
    beforeAdmission = fileStamp(await fs.lstat(real, { bigint: true }));
    verifyRecord();
    await original.admitArchive();
    verifyRecord();
  }
  const handle = await fs.open(real, 'r');
  let retained = false;
  try {
    const before = await handle.stat({ bigint: true });
    if (beforeAdmission) insist(fileStamp(before) === beforeAdmission, 'DOWNLOAD_ARCHIVE_CHANGED');
    insist(before.isFile() && before.size === BigInt(args.size), 'PACKAGE_PIN_MISMATCH');
    const stamp = fileStamp(before);
    if (original) {
      insist(before.nlink === 1n && before.ino > 0n, 'TRACKED_ORIGINAL_ARCHIVE_ALIAS');
      original.filesystemId = before.dev + ':' + before.ino;
      original.generationSHA256 = crypto.createHash('sha256').update(stamp).digest('hex');
      const header = Buffer.alloc(8);
      const {bytesRead} = await handle.read(header, 0, header.length, 0);
      const starts = hex => header.subarray(0,bytesRead).indexOf(Buffer.from(hex,'hex')) === 0;
      const extension = path.extname(pinned.localPath).toLowerCase();
      if (extension === '.zip' && starts('504b0304')) original.format = 'zip';
      if (extension === '.7z' && starts('377abcaf271c')) original.format = '7z';
      if (extension === '.rar' && starts('526172211a0700')) original.format = 'rar4';
      if (extension === '.rar' && starts('526172211a070100')) original.format = 'rar5';
      insist(original.format, 'TRACKED_ORIGINAL_ARCHIVE_FORMAT_MISMATCH');
    }
    // Pin the descriptor, not a name reopened after stat. Mutation of the tracked
    // record or of the path/file while hashing invalidates this proof.
    const sha256 = await digest(handle, args.size, original);
    if (original) {
      original.md5 = original.md5Hasher.digest('hex');
      insist(pinned.fileMD5 === null || pinned.fileMD5 === original.md5, 'TRACKED_ORIGINAL_MD5_MISMATCH');
      original.trackedMD5Verified = pinned.fileMD5 !== null;
    }
    verifyRecord();
    insist(fileStamp(await handle.stat({ bigint: true })) === stamp, 'DOWNLOAD_ARCHIVE_CHANGED');
    const verify = () => {
      verifyRecord();
      try {
        const current = disk.lstatSync(file, { bigint: true });
        insist(normalized(disk.realpathSync(file)) === normalized(real)
          && normalized(disk.realpathSync(args.downloadPath)) === normalized(root)
          && current.isFile() && fileStamp(current) === stamp
          && (!original || current.nlink === 1n), 'DOWNLOAD_ARCHIVE_CHANGED');
      } catch { throw Error('DOWNLOAD_ARCHIVE_CHANGED'); }
    };
    verify();
    insist(sha256 === args.sha256, 'PACKAGE_PIN_MISMATCH');
    if (original) original.archivePath = file;
    if (retain) {
      // A same-size edit within one filesystem clock tick can preserve the
      // complete stat tuple. Recheck bytes on this same handle after fsync.
      retain(() => handle.close(), async () => {
        verify();
        insist(await digest(handle, args.size) === sha256, 'DOWNLOAD_ARCHIVE_CHANGED');
        insist(fileStamp(await handle.stat({bigint:true})) === stamp, 'DOWNLOAD_ARCHIVE_CHANGED');
        verify();
      });
      retained = true;
    }
    return verify;
  } finally { if (!retained) await handle.close(); }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function durable(file, value, retainProof = false) {
  const handle = await fs.open(file, 'wx');
  try {
    const text = JSON.stringify(value);
    await handle.writeFile(text);
    await handle.sync();
    if (retainProof) return {stat: await handle.stat({bigint:true}), expected: Buffer.from(text)};
  } finally { await handle.close(); }
}

function verifyPendingReceipt(file, {stat: written, expected}) {
  const current = disk.lstatSync(file, {bigint:true});
  const valid = stat => stat.isFile() && stat.nlink === 1n && stat.ino === written.ino
    && stat.dev === written.dev && stat.size === BigInt(expected.length) && fileStamp(stat) === fileStamp(current);
  insist(valid(current), 'PENDING_RECEIPT_CHANGED');
  const fd = disk.openSync(file, 'r');
  try {
    insist(valid(disk.fstatSync(fd,{bigint:true})), 'PENDING_RECEIPT_CHANGED');
    const actual = Buffer.allocUnsafe(expected.length);
    for (let offset=0; offset<actual.length;) {
      const read = disk.readSync(fd,actual,offset,actual.length-offset,offset);
      insist(read>0,'PENDING_RECEIPT_CHANGED');
      offset += read;
    }
    insist(actual.equals(expected) && valid(disk.fstatSync(fd,{bigint:true}))
      && valid(disk.lstatSync(file,{bigint:true})), 'PENDING_RECEIPT_CHANGED');
  } finally { disk.closeSync(fd); }
}

async function commitCompletion(file, value, verify, published = () => {}, settle) {
  // A final name is never visible before the bytes are fsynced. Linking provides
  // atomic no-overwrite publication (rename() could overwrite an old request).
  const pending = file + '.pending-' + crypto.randomUUID();
  const proof = await durable(pending, value, true);
  const stamp = fileStamp(disk.lstatSync(pending, {bigint:true}));
  if (settle) await settle();
  // Revalidate after fsync and publish in the same renderer turn, without a
  // Redux change running in between. This does not lock files against other processes.
  if (verify) verify();
  insist(fileStamp(disk.lstatSync(pending, {bigint:true})) === stamp,'PENDING_RECEIPT_CHANGED');
  verifyPendingReceipt(pending, proof);
  disk.linkSync(pending, file);
  published();
  await fs.unlink(pending);
}
// The native registration reducer rejects consumers in any game, including
// aliases by MD5. Other game inventories are digest-only in release snapshots.
// Reconciliation may exclude only the already verified owner at its exact
// game and key. Pre-install callers always check the whole inventory.
function checkArchiveConsumers(state, args, md5, verifiedOwner, reservedOwners = 0) {
  const groups = state.persistent?.mods;
  insist(isRecord(groups) && Object.keys(groups).length <= 2000, 'TRACKED_ORIGINAL_INVENTORY');
  let count = 0;
  for (const [game, mods] of Object.entries(groups)) {
    insist(isRecord(mods) && (game === args.gameId || game.toLowerCase() !== args.gameId)
      && (count += Object.keys(mods).length) + reservedOwners <= 10000, 'TRACKED_ORIGINAL_INVENTORY');
    for (const [id,mod] of Object.entries(mods)) {
      if (verifiedOwner && mod === verifiedOwner && game === args.gameId && id === args.modId) continue;
      const digest = mod?.attributes?.fileMD5;
      insist(isRecord(mod) && mod.state !== 'installing' && mod.archiveId !== args.downloadId
        && (digest === undefined || (typeof digest === 'string' && digest.toLowerCase() !== md5)),
      'TRACKED_ORIGINAL_IN_USE');
    }
  }
}

function flagWriteView(state, gameId, modIds) {
  const mods = state.persistent?.mods?.[gameId] ?? {};
  return {appVersion: state.app?.appVersion, profiles: state.persistent?.profiles,
    owners: modIds.map(id => Object.hasOwn(mods, id) ? mods[id] : undefined)};
}

function validFlagStamp(stamp, {start, end, elapsed}) {
  if (!Number.isSafeInteger(stamp)) return false;
  if (end >= start && (stamp < start || stamp > end)) return false;
  // A wall-clock correction in either direction can leave a gap that the
  // operation never covered. Use the monotonic duration at each end.
  return (start <= stamp && stamp <= start + elapsed) || (end - elapsed <= stamp && stamp <= end);
}

// Only the changed entries may differ. Stock stamps the direction of the
// change. Preserve the opposite stamp, other fields and missing no-op entries.
function expectedFlags(profile, changed, enabled, current, timing, requireStamp) {
  const key = enabled ? 'enabledTime' : 'disabledTime';
  const modState = {...profile.modState};
  for (const id of changed) {
    const row = current?.modState?.[id];
    insist(row && Object.hasOwn(row, 'enabled') && row.enabled === enabled, 'ENABLED_FLAGS_UNVERIFIED');
    const flag = {...profile.modState?.[id], enabled};
    if (requireStamp || (Object.hasOwn(row, key) && row[key] !== flag[key])) {
      insist(Object.hasOwn(row, key) && validFlagStamp(row[key], timing), 'ENABLED_FLAGS_UNVERIFIED');
      flag[key] = row[key];
    }
    Object.defineProperty(modState, id, {value: flag, enumerable: true});
  }
  return {...profile, modState};
}
// Atomic filesystem exclusion spans renderer processes and all bridge clients. Never
// steal a stale lock: a missing callback may still represent an in-flight mutation.
async function exclusive(dir, fn) {
  await fs.mkdir(dir, { recursive: true });
  const lock = path.join(dir, 'mutation.lock');
  let handle;
  const deadline = performance.now() + 30000;
  while (!handle) {
    insist(performance.now() < deadline, 'MUTATION_BUSY_INSPECT_RECEIPTS');
    try { handle = await fs.open(lock, 'wx'); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const remaining = deadline - performance.now();
      insist(remaining > 0, 'MUTATION_BUSY_INSPECT_RECEIPTS');
      await sleep(Math.min(50, remaining));
    }
  }
  let owner, failed = false;
  try {
    const opened = await handle.stat({ bigint: true });
    insist(opened.isFile() && opened.ino > 0n, 'MUTATION_LOCK_IDENTITY_UNAVAILABLE');
    owner = opened;
    insist(performance.now() < deadline, 'MUTATION_BUSY_INSPECT_RECEIPTS');
    await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    return await fn();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    let cleanupError;
    try {
      if (owner) {
        const current = await fs.lstat(lock, { bigint: true });
        insist(current.isFile() && current.dev === owner.dev && current.ino === owner.ino, 'MUTATION_LOCK_CHANGED');
        await fs.unlink(lock);
      }
    } catch (error) { cleanupError = error; }
    try { await handle.close(); }
    catch (error) { cleanupError ??= error; }
    if (!failed && cleanupError) throw new Error('MUTATION_LOCK_CLEANUP_PENDING_RECONCILE', { cause: cleanupError });
  }
}
function trackedProviders(state, args, record) {
  const { mods, profiles } = state.persistent;
  const valid = value => insist(value, 'TRACKED_NEXUS_INVENTORY_UNVERIFIED');
  const bounded = value => insist(value, 'TRACKED_NEXUS_INVENTORY_LIMIT');
  valid(isRecord(mods) && Object.hasOwn(mods, args.gameId) && isRecord(mods[args.gameId])
    && isRecord(profiles));
  const previous = [];
  let total = 0, alreadyAssociated = record.installed !== undefined;
  for (const [game, owners] of Object.entries(mods)) {
    valid(isRecord(owners));
    const ids = Object.keys(owners);
    total += ids.length;
    bounded(total <= 20000 && (game !== args.gameId || ids.length <= 10000));
    for (const id of ids) {
      const mod = owners[id];
      valid(isRecord(mod));
      if (mod.archiveId === args.downloadId) alreadyAssociated = true;
      if (game !== args.gameId || mod.type === 'collection') continue;
      // Vortex can enrich logical names before choosing a previous owner.
      // A different local filename cannot rule out a same-page candidate.
      if (downloads.positiveId(mod.attributes?.modId) === args.nexusModId
        || downloads.positiveId(mod.attributes?.newestFileId) === args.nexusFileId) previous.push(id);
    }
  }
  const allProfiles = Object.entries(profiles);
  bounded(allProfiles.length <= 2000);
  let otherProfilesUsingPrevious = 0;
  for (const [id, profile] of allProfiles) {
    valid(isRecord(profile) && typeof profile.gameId === 'string');
    if (id === args.profileId || profile.gameId !== args.gameId) continue;
    let active = false;
    for (const owner of previous) {
      const enabled = observedEnabled(profile.modState, owner);
      insist(enabled !== null, 'ENABLED_FLAGS_UNVERIFIED');
      if (enabled) active = true;
    }
    if (active) otherProfilesUsingPrevious++;
  }
  return { previousProviderCandidates: previous.length, otherProfilesUsingPrevious, alreadyAssociated };
}
function createOperations(api, actions, selectors, options = {}) {
  const dir = options.receipts || RECEIPTS;
  const sanitize = (value, kind) => safe(value, api, kind, options.credentials || []);
  const check = args => assertContext(api, selectors, args, options.stopped || stopped);
  const checkWaitingDownload = async args => {
    if (options.stopped) return check(args);
    const checkContext = () => assertContext(api, selectors, args, noRunningTools);
    checkContext();
    await stoppedAsync(api.getState(), args.gameId);
    checkContext();
  };
  const catalog = options.catalog;
  async function trackedProof(args, signal, admitArchive, formatRequired) {
    insist(!signal?.aborted, 'TRACKED_ORIGINAL_READ_CANCELLED');
    insist(args.gameId === 'cyberpunk2077'
      && /^[A-Za-z0-9_-]{1,128}$/.test(args.downloadId || '')
      && [args.nexusModId,args.nexusFileId,args.size].every(value => Number.isSafeInteger(value) && value > 0)
      && args.size <= 16 * 1024 ** 3 && /^[a-f0-9]{64}$/.test(args.sha256 || ''),
    'TRACKED_ORIGINAL_INVALID_TARGET');
    assertContext(api, selectors, args, () => {});
    const original = {nexusModId:args.nexusModId,nexusFileId:args.nexusFileId,signal,admitArchive,formatRequired,
      md5Hasher:crypto.createHash('md5')};
    const verify = await archive(api,args,args.downloadId,selectors,catalog,false,original);
    const recheck = () => {
      assertContext(api, selectors, args, () => {});
      verify();
      insist(!signal?.aborted, 'TRACKED_ORIGINAL_READ_CANCELLED');
    };
    return { original, recheck };
  }
  const { trackedInstall, observeTrackedInstall, readTrackedBatch, trackedStateMatches } = require('./tracked-zip-install.cjs');
  const installContext=(format,operation)=>({operation,selectors,util:options.util,catalog,admit:options.admitLocalInstallHost,
    check,prove:(args,signal,admit)=>trackedProof(args,signal,admit,format),checkArchiveConsumers,format});
  const installs=new Map();
  const diagnostic=(context,error)=>context?.format==='rar5' && /^TRACKED_ZIP_[A-Z0-9_]+$/.test(error?.message)
    ? Error(error.message.replace('TRACKED_ZIP_','TRACKED_RAR5_')) : error;
  const installMethods={};
  for (const {plan,install:operation,format} of receipts.TRACKED_ARCHIVES) {
    const context=installContext(format.toLowerCase(),operation);
    installs.set(operation,context);
    installMethods[plan]=(args,signal)=>trackedInstall(api,args,context,signal)
      .catch(error=>{throw diagnostic(context,error);});
    installMethods[operation]=(args,signal)=>mutate(operation,args,
      (effect,beforeCompletion)=>trackedInstall(api,args,context,signal,effect,beforeCompletion));
  }
  // The facade captures this request's guard; its controller/observations are
  // retained per native API + receipts path inside native-dialog-operations.
  let nativeDialogs;
  const dialogs = () => nativeDialogs ||= require('./native-dialog-operations.cjs').createNativeDialogOperations(api, selectors, {
    receipts: dir, checkContext: check, commitCompletion,
    ordinaryMutation: (args, run) => mutate('respond_native_dialog', args, run), ...(options.nativeDialogOptions || {}),
  });
  const flags = (args, state = api.getState()) => {
    const modState = state.persistent?.profiles?.[args.profileId]?.modState;
    insist(modState === undefined || isRecord(modState), 'ENABLED_FLAGS_UNVERIFIED');
    return Object.fromEntries(Object.keys(modState ?? {}).map(id => {
      const enabled = observedEnabled(modState, id);
      insist(enabled !== null, 'ENABLED_FLAGS_UNVERIFIED');
      return [id, enabled];
    }));
  };
  const unchangedFlags = (args, before, allowed = [], after = flags(args)) => {
    insist([...new Set([...Object.keys(before), ...Object.keys(after)])].every(id => allowed.includes(id)
      || (before[id] === true) === (after[id] === true)), 'OTHER_ENABLED_FLAGS_CHANGED');
  };
  async function mutate(name, args, run) {
    return exclusive(dir, async () => {
      try { await fs.access(path.join(dir, 'unresolved.json')); throw new Error('UNRESOLVED_OPERATION_INTERLOCK'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const diagnostics = name === 'install_local_archive' ? createInstallDiagnostics(options.installDiagnosticsOptions) : null;
      const measuredCheck = () => diagnostics ? diagnostics.measureSync('context_checks', () => check(args)) : check(args);
      // Read-only preparation keeps live context/tools/path checks. Process absence
      // is never cached: dispatch, late native permission and completion rescan.
      const measuredContextCheck = () => diagnostics.measureSync('context_checks',
        () => assertContext(api, selectors, args, noRunningTools));
      measuredCheck();
      insist(/^[a-zA-Z0-9_-]{8,80}$/.test(args.requestId || ''), 'INVALID_REQUEST_ID');
      const attempt = path.join(dir, args.requestId + '.attempt.json');
      const receipt = sanitize({ protocol: PROTOCOL, receiptVersion: receipts.VERSION, operation: name,
        requestId: args.requestId, gameId: args.gameId, profileId: args.profileId,
        parameters: args, at: new Date().toISOString() }, 'receipt');
      insist(receipts.validAttempt(receipt), 'INVALID_ATTEMPT_RECEIPT');
      try { await durable(attempt, receipt); }
      catch (error) {
        if (error.code === 'EEXIST' && installs.has(name)) throw diagnostic(installs.get(name),Error('TRACKED_ZIP_REQUEST_EXISTS_RECONCILE'));
        throw error;
      }
      // Clock synchronization can move wall time backwards while a native operation runs.
      const terminalTime = () => new Date(Math.max(Date.now(), Date.parse(receipt.at))).toISOString();
      const key = diagnosticKey(dir, args.requestId);
      if (diagnostics) liveInstallDiagnostics.set(key, {attemptAt: receipt.at, diagnostics});
      let effects = false, armed = false, completionPublished = false, diagnosticFinished = false;
      let release;
      const releaseResources = () => {
        const cleanup = release;
        release = undefined;
        return cleanup?.();
      };
      const effect = async (fn, eligible = () => {}) => {
        diagnostics?.assertWork();
        // One operation can have several native stages (import, then install).
        // Retain the original interlock across all stages; never overwrite it.
        if (!armed) { await durable(path.join(dir, 'unresolved.json'), receipt); armed = true; }
        // Synchronous realpath/identity + active context + Windows process checks,
        // immediately followed by invocation: no further awaits before the effect.
        measuredCheck(); eligible(); diagnostics?.markEffects(); effects = true;
        return fn();
      };
      try {
        diagnostics?.assertWork();
        let verifyCompletion, settle;
        const result = await run(effect, (verify, wait) => {
          verifyCompletion = verify;
          if (wait && (name === 'add_reviewed_after_rule' || name === 'set_mods_enabled' && args.switchGuard))
            settle = () => wait(measuredCheck);
          if (name === 'download_nexus') {
            insist(typeof wait === 'function', 'DOWNLOAD_RECHECK_REQUIRED');
            settle = wait;
          }
        }, diagnostics, measuredCheck, measuredContextCheck,
          cleanup => { release = cleanup; });
        if (settle && name === 'add_reviewed_after_rule') await settle();
        if (diagnostics) measuredContextCheck(); else measuredCheck();
        if (verifyCompletion) verifyCompletion();
        const status = { protocol: PROTOCOL, requestId: args.requestId, operation: name,
          operationCompleted: true, diskDeploymentVerified: false,
          verificationRequired: receipts.VERIFICATION, ...result };
        const publicStatus = sanitize(status, 'operation_status');
        const completion = sanitize({ ...status, receiptVersion: receipts.VERSION, gameId: args.gameId, profileId: args.profileId, at: terminalTime() }, 'receipt');
        insist(receipts.validCompletion(completion, receipt), 'INVALID_COMPLETION_RECEIPT');
        diagnostics?.finalizing();
        const commit = async () => {
          await commitCompletion(path.join(dir, args.requestId + '.completion.json'), completion,
            verifyCompletion || diagnostics ? () => { measuredCheck(); if (name === 'install_local_archive' || installs.has(name)) verifyCompletion(true); else verifyCompletion?.(); } : undefined,
            () => { completionPublished = true; }, settle);
          // Hold the original interlock if controller cleanup fails after a
          // valid completion. A client must reconcile that exact receipt.
          if (release) await releaseResources();
          if (armed) await fs.unlink(path.join(dir, 'unresolved.json'));
        };
        if (diagnostics) await diagnostics.measure('receipt_commit', commit); else await commit();
        const snapshot = diagnostics?.finish('completed', 'none', true);
        diagnosticFinished = true;
        if (snapshot && validInstallDiagnostics(snapshot)) {
          try { return sanitize({...publicStatus, installDiagnostics: snapshot}, 'operation_status'); }
          catch { /* Optional observations cannot undo a committed operation. */ }
        }
        return publicStatus;
      } catch (error) {
        // Publication is irreversible. A cleanup error after link() must not
        // manufacture a conflicting failure next to a valid completion.
        if (completionPublished) {
          const cleanup = new Error('COMPLETION_PUBLISHED_CLEANUP_PENDING');
          if (diagnostics) cleanup.installDiagnostics = diagnostics.finish('held', 'receipt_cleanup', true);
          diagnosticFinished = true;
          throw cleanup;
        }
        error=diagnostic(installs.get(name),error);
        // Deliberately exclude upstream exception text (may contain authenticated URLs).
        const fail = () => durable(path.join(dir, args.requestId + '.failed.json'), sanitize({
          protocol: PROTOCOL, receiptVersion: receipts.VERSION, requestId: args.requestId, operation: name, gameId: args.gameId, profileId: args.profileId,
          operationCompleted: false, effectsMayHaveOccurred: effects, inspectBeforeRetry: effects,
          errorCode: /^[A-Z][A-Z0-9_]+$/.test(error?.message || '') ? error.message : 'UPSTREAM_FAILURE',
          at: terminalTime(),
        }, 'receipt'));
        if (diagnostics) await diagnostics.measure('receipt_commit', fail); else await fail();
        if (armed && !effects) await fs.unlink(path.join(dir, 'unresolved.json'));
        if (diagnostics) {
          const code = /^[A-Z][A-Z0-9_]+$/.test(error?.message || '') ? error.message : 'UPSTREAM_FAILURE';
          const outward = new Error(code);
          outward.code = code;
          outward.installDiagnostics = diagnostics.finish(effects ? 'held' : 'failed_before_effect', 'operation_error');
          diagnosticFinished = true;
          throw outward;
        }
        diagnosticFinished = true;
        throw error;
      } finally {
        try { if (release) await releaseResources(); }
        catch { /* Preserve the operation error and any retained interlock. */ }
        if (diagnostics) {
          try {
            const snapshot = diagnosticFinished ? diagnostics.snapshot()
              : diagnostics.finish(effects ? 'held' : 'failed_before_effect', 'operation_error', completionPublished);
            // Observations are optional and never authorize completion or retry.
            // One bounded final record avoids filesystem writes on every poll.
            const record = sanitize({schema:'install-diagnostic-record/1',operation:name,
              requestId:args.requestId,attemptAt:receipt.at,diagnostics:snapshot}, 'install_diagnostics');
            if (validInstallDiagnostics(record.diagnostics)) await durable(path.join(dir,args.requestId+'.diagnostics.json'),record);
          } catch { /* Receipt authority is independent of optional diagnostics. */ }
          finally { liveInstallDiagnostics.delete(key); }
        }
      }
    });
  }
  const respondBoundDialog = (name, dialog, args) => {
    insist(dialog && ['prepare','releasePrepared','validate','respond','waitForTransition','verifyTransition'].every(key => typeof dialog[key] === 'function'),
      'COLLECTION_DIALOG_CONTROLLER_UNAVAILABLE');
    return mutate(name,args,async (effect,beforeCompletion,_diagnostics,_check,_checkContext,onRelease) => {
      const sync = (fn,code) => {
        const value = fn();
        if (value && typeof value.then === 'function') {void Promise.resolve(value).catch(() => {});throw Error(code);}
        insist(value !== false,code);return value;
      };
      await dialog.prepare(args);
      onRelease(() => dialog.releasePrepared(args.requestId));
      check(args);
      await effect(() => sync(() => dialog.respond(args),'COLLECTION_DIALOG_RESPONSE_MUST_BE_SYNCHRONOUS'),
        () => sync(() => dialog.validate(args),'COLLECTION_DIALOG_VALIDATION_MUST_BE_SYNCHRONOUS'));
      const result = await dialog.waitForTransition(args);
      beforeCompletion(() => sync(() => dialog.verifyTransition(args,result),'COLLECTION_DIALOG_TRANSITION_MUST_BE_SYNCHRONOUS'));
      return {gameId:args.gameId,...result};
    });
  };
  async function afterRule(args,effect,verify) {
    check(args);
    insist(typeof options.reviewedAfterRule === 'function','REVIEWED_AFTER_UNAVAILABLE');
    const original = await operations.reconcile_operation({requestId:args.installRequestId});
    check(args);
    return options.reviewedAfterRule(args,original,effect,verify);
  }
  const {readSwitch,applySwitch}=require('./installed-switch.cjs');
  const switchHost=()=>({api,actions,selectors,catalog,util:options.util,admit:options.switchAdmission(),check,
    pin:args=>assertContext(api,selectors,args,noRunningTools),
    read:args=>operations.reconcile_operation(args)});
  const operations = {
    read_installed_switch_plan:args=>readSwitch(switchHost(),args),
    read_reviewed_after_rule: args => afterRule(args),
    add_reviewed_after_rule: args => mutate('add_reviewed_after_rule',args,(effect,verify)=>afterRule(args,effect,verify)),
    read_native_dialog: args => dialogs().read_native_dialog(args),
    respond_native_dialog: args => dialogs().respond_native_dialog(args),
    read_native_dialog_operation: args => dialogs().read_native_dialog_operation(args),
    health: () => ({ protocol: PROTOCOL, extensionVersion: '1.1.0', targetVortexVersion: '2.7.2.0', ...context(api, selectors),
      security: 'per-user-DPAPI-bearer', installSupported: false, diskDeploymentVerified: false }),
    advance_collection_wizard: args => {
      const wizard = options.wizard;
      insist(wizard && ['prepare', 'validate', 'click', 'waitForTransition', 'verifyTransition'].every(key => typeof wizard[key] === 'function'),
        'COLLECTION_WIZARD_CONTROLLER_UNAVAILABLE');
      return mutate('advance_collection_wizard', args, async (effect, beforeCompletion) => {
      const sync = (fn, code) => {
        const value = fn();
        if (value && typeof value.then === 'function') {
          void Promise.resolve(value).catch(() => {});
          throw Error(code);
        }
        insist(value !== false, code);
        return value;
      };
      await wizard.prepare(args, ({ downloadId, size, sha256 }) => archive(api, { ...args, size, sha256 }, downloadId, selectors, catalog));
      check(args);
      await effect(() => sync(() => wizard.click(args), 'COLLECTION_WIZARD_CLICK_MUST_BE_SYNCHRONOUS'),
        () => sync(() => wizard.validate(args), 'COLLECTION_WIZARD_VALIDATION_MUST_BE_SYNCHRONOUS'));
      const result = await wizard.waitForTransition(args);
      beforeCompletion(() => sync(() => wizard.verifyTransition(args, result), 'COLLECTION_WIZARD_TRANSITION_MUST_BE_SYNCHRONOUS'));
      return result;
      }).then(result => { wizard.committed?.(args); return result; });
    },
    set_deployment_automation: args => mutate('set_deployment_automation',args,(effect,beforeCompletion)=>{
      insist(typeof options.setDeploymentAutomation === 'function','DEPLOYMENT_AUTOMATION_CONTROLLER_UNAVAILABLE');
      return options.setDeploymentAutomation(args,effect,beforeCompletion);
    }),
    rebind_private_collection_ordering: args => mutate('rebind_private_collection_ordering',args,(effect,beforeCompletion)=>{
      insist(typeof options.rebindPrivateCollectionOrdering === 'function','COLLECTION_ORDER_REBIND_CONTROLLER_UNAVAILABLE');
      return options.rebindPrivateCollectionOrdering(args,effect,beforeCompletion);
    }),
    clone_active_cyberpunk_profile: args => mutate('clone_active_cyberpunk_profile',args,(effect,beforeCompletion)=>{
      insist(typeof options.cloneActiveProfile === 'function','PROFILE_CLONE_CONTROLLER_UNAVAILABLE');
      return options.cloneActiveProfile(args,effect,beforeCompletion);
    }),
    retire_local_dev: (args,signal) => mutate('retire_local_dev',args,(effect,beforeCompletion)=>
      options.retireLocalDev(args,effect,beforeCompletion,signal)),
    retire_download: (args, signal, verifyBatch) => mutate('retire_download',args,(effect,beforeCompletion)=>{
      insist(typeof options.retireDownload === 'function','DOWNLOAD_RETIRE_CONTROLLER_UNAVAILABLE');
      // Keep the batch baseline pinned through the async host and filesystem checks.
      const guardedEffect=verifyBatch ? (run,eligible)=>effect(run,()=>{
        verifyBatch();
        eligible();
      }) : effect;
      return options.retireDownload(args,guardedEffect,beforeCompletion,dir,signal);
    }),
    retire_reviewed_collection: args => mutate('retire_reviewed_collection', args, (effect, beforeCompletion) => {
      insist(typeof options.privateCollectionRetire === 'function', 'COLLECTION_RETIRE_CONTROLLER_UNAVAILABLE');
      return options.privateCollectionRetire(args, effect, beforeCompletion);
    }),
    stage_reviewed_collection: args => mutate('stage_reviewed_collection', args, (effect, beforeCompletion) => {
      insist(typeof options.privateCollectionStage === 'function', 'COLLECTION_WIZARD_PRIVATE_CONTROLLER_UNAVAILABLE');
      return options.privateCollectionStage(args, effect, beforeCompletion,
        ({ downloadId, size, sha256 }) => archive(api, { ...args, size, sha256 }, downloadId, selectors, catalog));
    }),
    start_reviewed_private_collection: args => mutate('start_reviewed_private_collection', args, (effect, beforeCompletion, _diagnostics, _check, _checkContext, onRelease) => {
      insist(typeof options.privateCollectionStart === 'function', 'COLLECTION_WIZARD_PRIVATE_CONTROLLER_UNAVAILABLE');
      return options.privateCollectionStart(args, effect, beforeCompletion,
        ({ downloadId, size, sha256 }) => archive(api, { ...args, size, sha256 }, downloadId, selectors, catalog,
          downloadId === args.downloadId), onRelease);
    }).then(result => { options.privateCollectionStartCommitted?.(args); return result; }),
    pause_collection_install: args => mutate('pause_collection_install', args,
      (effect, beforeCompletion, _diagnostics, _check, _checkContext, onRelease) => {
        insist(typeof options.privateCollectionPause === 'function', 'COLLECTION_PAUSE_CONTROLLER_UNAVAILABLE');
        return options.privateCollectionPause(args, effect, beforeCompletion, onRelease);
      }).then(result => { options.privateCollectionEndCommitted?.(args); return result; }),
    dismiss_incomplete_private_collection: args => mutate('dismiss_incomplete_private_collection', args,
      (effect, beforeCompletion, _diagnostics, _check, _checkContext, onRelease) => {
        insist(typeof options.privateCollectionDismissIncomplete === 'function', 'COLLECTION_INCOMPLETE_CONTROLLER_UNAVAILABLE');
        return options.privateCollectionDismissIncomplete(args, effect, beforeCompletion, onRelease);
      }).then(result => { options.privateCollectionEndCommitted?.(args); return result; }),
    finish_reviewed_private_collection: args => mutate('finish_reviewed_private_collection', args, (effect, beforeCompletion, _diagnostics, _check, _checkContext, onRelease) => {
      insist(typeof options.privateCollectionFinish === 'function', 'COLLECTION_WIZARD_PRIVATE_CONTROLLER_UNAVAILABLE');
      return options.privateCollectionFinish(args, effect, beforeCompletion, onRelease);
    }).then(result => { options.privateCollectionFinishCommitted?.(args); return result; }),
    refresh_private_collection_conflicts: args => mutate('refresh_private_collection_conflicts', args,
      (effect, beforeCompletion, _diagnostics, _check, _checkContext, onRelease) => {
        insist(typeof options.refreshPrivateCollectionConflicts === 'function', 'CONFLICT_REFRESH_WITNESS_UNAVAILABLE');
        return options.refreshPrivateCollectionConflicts(args, effect, beforeCompletion, onRelease);
      }),
    advance_collection_update_prompt: args => {
      const prompt = options.updatePrompt;
      insist(prompt && ['prepare','validate','click','waitForTransition','verifyTransition'].every(key=>typeof prompt[key] === 'function'),
        'COLLECTION_UPDATE_PROMPT_CONTROLLER_UNAVAILABLE');
      return mutate('advance_collection_update_prompt',args,async(effect,beforeCompletion)=>{
        const sync=(fn,code)=>{const value=fn();if(value&&typeof value.then==='function'){void Promise.resolve(value).catch(()=>{});throw Error(code);}insist(value!==false,code);return value;};
        await prompt.prepare(args);check(args);
        await effect(()=>sync(()=>prompt.click(args),'COLLECTION_UPDATE_PROMPT_CLICK_MUST_BE_SYNCHRONOUS'),
          ()=>sync(()=>prompt.validate(args),'COLLECTION_UPDATE_PROMPT_VALIDATION_MUST_BE_SYNCHRONOUS'));
        const result=await prompt.waitForTransition(args);
        beforeCompletion(()=>sync(()=>prompt.verifyTransition(args,result),'COLLECTION_UPDATE_PROMPT_TRANSITION_MUST_BE_SYNCHRONOUS'));
        return result;
      }).then(result=>{prompt.committed?.(args);return result;});
    },
    respond_collection_dialog: args => respondBoundDialog('respond_collection_dialog',options.dialog,args),
    respond_private_collection_dialog: args => respondBoundDialog('respond_private_collection_dialog',options.privateDialog,args),
    install_download: args => mutate('install_download', args, async () => {
      await archive(api, args, args.downloadId, selectors, catalog); check(args);
      // v2.7.2 InstallManager can silently replace by newestFileId/Nexus identity,
      // archive-derived ID, remembered choice, or one-profile auto-replace. There
      // is no verified nonreplacement install contract. Refuse ALL native installs
      // (including an empty inventory) instead of claiming preflight guarantees.
      insist(false, 'INSTALL_DISABLED_NONREPLACEMENT_NOT_PROVABLE');
    }),
    ...installMethods,
    read_tracked_nexus_batch_plan:(args,signal)=>readTrackedBatch(api,args,installs,signal),
    install_local_archive: args => mutate('install_local_archive', args, async (effect, beforeCompletion, diagnostics, measuredCheck, measuredContextCheck) =>
      installLocalArchive(api, args, { check: measuredCheck, checkContext: measuredContextCheck, effect, beforeCompletion, admitHost: options.admitLocalInstallHost, diagnostics })),
    set_mods_enabled: async request => {
      // The lock and receipt flushes yield to the caller. The dispatch and
      // both receipts must describe the very same request.
      const args = structuredClone(request);
      if (Object.hasOwn(args, 'switchGuard')) return mutate('set_mods_enabled', args,
        (effect, beforeCompletion) => applySwitch(switchHost(), args, effect, beforeCompletion));
      const {gameId, profileId, enabled} = args;
      const modIds = Array.isArray(args.modIds) ? [...new Set(args.modIds)] : [];
      // Capture before the first receipt write. A mutable Redux reference
      // could otherwise hide a change during either disk flush.
      const expected = structuredClone(flagWriteView(api.getState(), gameId, modIds));
      return mutate('set_mods_enabled', args, async (effect, beforeCompletion) => {
        let timing;
        const verify = (applied = false) => {
          const state = api.getState();
          const {appVersion, profiles, owners} = flagWriteView(state, gameId, modIds);
          insist(appVersion === expected.appVersion && isRecord(profiles) && Object.hasOwn(profiles, profileId)
            && (profiles[profileId].id === undefined || profiles[profileId].id === profileId), 'STALE_ACTIVE_CONTEXT');
          insist(owners.every(mod => mod?.state === 'installed'), 'MOD_NOT_INSTALLED');
          insist(owners.every((mod, i) => mod.id === undefined || mod.id === modIds[i])
            && isDeepStrictEqual(owners, expected.owners), 'MOD_RECORD_CHANGED');
          const current = flags(args, state);
          if (applied) {
            insist(modIds.every(id => (current[id] === true) === enabled), 'ENABLED_FLAGS_UNVERIFIED');
            // Pin the allowed transition once, after the active context is
            // rechecked. The receipt flush may not introduce a second stamp.
            if (timing) {
              expected.profiles[profileId] = expectedFlags(expected.profiles[profileId], changed, enabled,
                profiles[profileId], timing, appVersion === '2.12.0');
              timing = undefined;
            }
          }
          insist(isDeepStrictEqual(profiles, expected.profiles), 'OTHER_ENABLED_FLAGS_CHANGED');
          return current;
        };
        const before = verify();
        const changed = modIds.filter(id => (before[id] === true) !== enabled);
        if (changed.length) {
          await effect(async () => {
            const monotonic = performance.now(), start = Date.now();
            await actions.setModsEnabled(api, profileId, changed.slice(), enabled,
              {allowAutoDeploy: false, reason: 'user_manual', installed: true});
            timing = {start, end: Date.now(), elapsed: Math.ceil(performance.now() - monotonic)};
          }, verify);
        }
        beforeCompletion(() => verify(true));
        return {modIds: args.modIds, enabled, enabledFlagsVerified: true};
      });
    },
    deploy_mods: args => mutate('deploy_mods', args, async (effect, beforeCompletion, _diagnostics, _check, _checkContext, onRelease) => {
      const before = flags(args);
      const events = api.events;
      insist(typeof api.ext?.awaitModsDeployment === 'function' && typeof events?.on === 'function'
        && typeof events.removeListener === 'function' && typeof events.listenerCount === 'function', 'DEPLOY_API_UNAVAILABLE');
      // Stock awaits a native callback even when its emitter has no listener.
      const ensureNativeListener = () => insist(api.events === events && events.listenerCount('deploy-mods') > 0,
        'DEPLOY_NATIVE_LISTENER_UNAVAILABLE');
      ensureNativeListener();
      const pending = () => api.getState().persistent?.deployment?.needToDeploy;
      let started = false, observed = 0, beforeSettlement, ambiguous = false;
      // Remember transient changes even if the original profile is active again
      // by the time the native promise settles. Keep exceptions out of the emitter.
      const observeProfile = () => {
        try {
          const state = api.getState();
          if (selectors.activeProfileId(state) !== args.profileId || selectors.activeGameId(state) !== args.gameId
            || state.persistent?.profiles?.[args.profileId]?.gameId !== args.gameId
            || (state.settings?.profiles && state.settings.profiles.nextProfileId !== args.profileId)) ambiguous = true;
          return state;
        } catch { ambiguous = true; }
      };
      const deployed = profileId => {
        const state = observeProfile();
        if (profileId !== args.profileId) {
          const game = state?.persistent?.profiles?.[profileId]?.gameId;
          if (!game || game === args.gameId) ambiguous = true;
        } else if (!started) ambiguous = true;
        else {
          observed++;
          beforeSettlement = state?.persistent?.deployment?.needToDeploy;
        }
      };
      // EventEmitter can run synchronous newListener hooks. Subscribe before
      // the last context, process and native-listener checks.
      onRelease(() => events.removeListener('mods-did-deploy', deployed));
      events.on('mods-did-deploy', deployed);
      await effect(() => api.ext.awaitModsDeployment(args.profileId, () => {
        started = true;
        observeProfile();
      }, { failOnError: true }), () => {
        ensureNativeListener();
        unchangedFlags(args, before);
        insist(!ambiguous, 'DEPLOYMENT_UNVERIFIED');
      });
      // Stock Vortex publishes mods-did-deploy before baking settings, then replaces
      // needToDeploy even when it was already false. 2.9.1 may resolve after errors
      // during that interval, and all reviewed versions resolve some skipped runs.
      const settled = pending();
      insist(!ambiguous && observed === 1 && settled !== beforeSettlement && settled?.[args.gameId] === false, 'DEPLOYMENT_UNVERIFIED');
      if (beforeSettlement?.[args.gameId] === false) {
        // An unrelated state change alone is not evidence that this game settled.
        const keys = new Set([...Object.keys(beforeSettlement), ...Object.keys(settled)]);
        insist([...keys].every(id => id === args.gameId || beforeSettlement[id] === settled[id]), 'DEPLOYMENT_UNVERIFIED');
      }
      beforeCompletion(() => {
        unchangedFlags(args, before);
        insist(!ambiguous && observed === 1 && pending()?.[args.gameId] === false, 'DEPLOYMENT_UNVERIFIED');
      });
      return { deploymentPromiseResolved: true };
    }),
    read_tracked_nexus_original: async (args, signal) => {
      const { original, recheck } = await trackedProof(args, signal);
      recheck();
      if (args.requireUnclaimed === true) checkArchiveConsumers(api.getState(),args,original.md5);
      return {...(args.requireUnclaimed === true ? {unclaimedAcrossGames:true} : {}),gameId:args.gameId,profileId:args.profileId,downloadId:args.downloadId,
        nexusModId:args.nexusModId,nexusFileId:args.nexusFileId,size:args.size,sha256:args.sha256,
        format:original.format,md5:original.md5,trackedMD5Verified:original.trackedMD5Verified,
        archiveFilesystemId:original.filesystemId,archiveGenerationSHA256:original.generationSHA256,
        archiveFilenameSHA256:original.filenameSHA256,
        archiveSha256Verified:true,archivePayloadVerified:false,nativeEffects:false,
        installSupported:false};
    },
    read_tracked_nexus_install_readiness: async (args, signal) => {
      insist(typeof options.admitLocalInstallHost === 'function', 'TRACKED_NEXUS_HOST_PROOF_REQUIRED');
      insist(args.size <= ZIP_LIMITS.archiveBytes, 'TRACKED_NEXUS_ZIP_LIMIT');
      const record = api.getState().persistent?.downloads?.files?.[args.downloadId];
      insist(isRecord(record), 'TRACKED_NEXUS_DOWNLOAD_CHANGED');
      const current = () => {
        const state = api.getState();
        insist(state.persistent?.downloads?.files?.[args.downloadId] === record, 'TRACKED_NEXUS_DOWNLOAD_CHANGED');
        return state;
      };
      const rar = jinguji.matches(args);
      const { original, recheck } = await trackedProof(args, signal, async () => {
        current();
        const host = await options.admitLocalInstallHost();
        if (rar) insist(host?.hostVersion === '2.12.0', 'TRACKED_NEXUS_RAR5_HOST');
        current();
        assertContext(api, selectors, args, () => {});
        insist(!signal?.aborted, 'TRACKED_ORIGINAL_READ_CANCELLED');
      });
      recheck();
      current();
      if (rar) {
        insist(original.format === 'rar5' && original.md5 === jinguji.md5, 'TRACKED_NEXUS_RAR5_CHANGED');
        const providers = trackedProviders(current(), args, record);
        recheck();
        current();
        return { downloadId:args.downloadId, sha256:args.sha256, archiveGenerationSHA256:original.generationSHA256,
          archiveSha256Verified:true, archiveCRCVerified:false, payloadFilesVerified:0, archivePayloadVerified:false,
          clientPayloadCheckRequired:true, ...providers, stockHostVerified:true, nativeInstallSupported:false,
          effectsAllowed:false };
      }
      const pkg = trackedZipProof({ archivePath: original.archivePath, size: args.size, sha256: args.sha256 });
      try {
        const providers = trackedProviders(current(), args, record);
        pkg.verify();
        recheck();
        current();
        return { archiveSha256Verified: true, archiveCRCVerified: pkg.crcVerified,
          ...(pkg.rootReadmeVerified === true ? { rootReadmeVerified: true, layoutReviewRequired: true } : {}),
          payloadFilesVerified: pkg.payloadFiles, ...providers, stockHostVerified: true,
          nativeInstallSupported: false, effectsAllowed: false };
      } finally { pkg.close(); }
    },
    download_nexus: args => mutate('download_nexus', args, async (effect, beforeCompletion, _diagnostics, _check, _context, onRelease) => {
      const before = flags(args);
      const installedRecords = () => JSON.stringify(Object.entries(api.getState().persistent?.mods?.[args.gameId] || {})
        .map(([id, mod]) => [id, mod.state, mod.archiveId]).sort());
      const installedBefore = installedRecords();
      const matchesNow = () => { const state = api.getState(); return downloads.matchingDownloads(state.persistent?.downloads?.files || {}, args, state, selectors, catalog); };
      const matches = matchesNow();
      let id = matches[0]?.[0];
      const reused = !!id;
      if (!id) {
        insist(args.reuseOnly !== true, 'REUSE_ONLY_DOWNLOAD_NOT_FOUND');
        insist(typeof api.ext.nexusDownload === 'function', 'NEXUS_API_UNAVAILABLE');
        id = await effect(() => api.ext.nexusDownload(args.gameId, args.nexusModId, args.nexusFileId, undefined, false),
          () => insist(matchesNow().length === 0, 'DOWNLOAD_PREFLIGHT_CHANGED'));
        check(args);
      }
      insist(typeof id === 'string' && id.length > 0, 'DOWNLOAD_ID_MISSING');
      insist(downloads.validDownloadId(id), 'DOWNLOAD_ID_INVALID');
      const initializedBy = performance.now() + (options.initializationGraceMs ?? 5000);
      let observed = false;
      // No timeout releases the mutation lock while a download is still in progress.
      while (true) {
        // The renderer remains responsive while waiting for a fresh process census.
        // Native dispatch and receipt publication still use synchronous checks.
        await checkWaitingDownload(args);
        const item = api.getState().persistent?.downloads?.files?.[id];
        if (!item) {
          const remaining = initializedBy - performance.now();
          insist(!observed && remaining > 0, 'DOWNLOAD_RECORD_MISSING');
          await sleep(Math.min(options.pollIntervalMs ?? 500, remaining)); continue;
        }
        observed = true;
        insist(downloads.ACTIVE.has(item.state) || downloads.TERMINAL.has(item.state), 'DOWNLOAD_STATE_UNRECOGNIZED');
        insist(!downloads.TERMINAL.has(item.state) || item.state === 'finished', 'DOWNLOAD_REQUIRES_USER_ATTENTION');
        if (item?.state === 'finished') break;
        await sleep(options.pollIntervalMs ?? 500);
      }
      let checkBytes;
      const verifyArchive = await archive(api, args, id, selectors, catalog, false, undefined,
        (close, recheck) => { onRelease(close); checkBytes = recheck; });
      check(args);
      beforeCompletion(() => {
        verifyArchive();
        insist(matchesNow()[0]?.[0] === id, 'NEXUS_IDS_MISMATCH');
        unchangedFlags(args, before);
        insist(installedBefore === installedRecords(), 'DOWNLOAD_INSTALLED_RECORDS_CHANGED');
      }, checkBytes);
      return { downloadId: id, reused, archiveSha256Verified: true, size: args.size, autoInstall: false,
        archiveCRCVerified: false };
    }),
    reconcile_operation: async args => {
      insist(/^[a-zA-Z0-9_-]{8,80}$/.test(args.requestId || ''), 'INVALID_REQUEST_ID');
      const issues = [];
      const directoryIdentity = () => {
        let info;
        try { info = disk.lstatSync(dir, { bigint: true }); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        insist(info.isDirectory() && !info.isSymbolicLink()
          && normalized(disk.realpathSync(dir)) === normalized(dir), 'RECEIPT_DIRECTORY_UNVERIFIABLE');
        return `${info.dev}:${info.ino}`;
      };
      const originalDirectory = directoryIdentity();
      const completionName = args.requestId + '.completion.json';
      const receiptDecoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
      const generation = stat => `${fileStamp(stat)}:${stat.nlink}`;
      const read = async (name, readIssues = issues, limit = 1024 * 1024) => {
        if (originalDirectory === null) return { observed: false, value: null };
        const file = path.join(dir, name);
        let before, handle;
        try {
          before = await fs.lstat(file, { bigint: true });
          const linkedCompletion = name === completionName && before.nlink === 2n;
          insist(before.isFile() && !before.isSymbolicLink()
            && (before.nlink === 1n || linkedCompletion) && before.size <= BigInt(limit), 'INVALID_RECEIPT');
          const pin = generation(before);
          handle = await fs.open(file, 'r');
          insist(generation(await handle.stat({ bigint: true })) === pin, 'INVALID_RECEIPT');
          const bytes = Buffer.alloc(Number(before.size));
          for (let offset = 0; offset < bytes.length;) {
            const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
            insist(bytesRead > 0, 'INVALID_RECEIPT');
            offset += bytesRead;
          }
          insist(generation(await handle.stat({ bigint: true })) === pin
            && generation(await fs.lstat(file, { bigint: true })) === pin, 'INVALID_RECEIPT');
          return { observed:true,value:JSON.parse(receiptDecoder.decode(bytes)),sha256:crypto.createHash('sha256').update(bytes).digest('hex'),
            pendingPin:linkedCompletion ? pin : null };
        } catch (error) {
          if (!before && error.code === 'ENOENT') return { observed: false, value: null };
          readIssues.push('INVALID_RECEIPT'); return { observed: true, value: null };
        }
        finally { if (handle) await handle.close(); }
      };
      const a = await read(args.requestId + '.attempt.json'), c = await read(completionName), f = await read(args.requestId + '.failed.json'), u = await read('unresolved.json');
      let incomplete = false, pendingMatches = false;
      const pendingPrefix = completionName + '.pending-';
      // Legacy pending names contain a UUID. Stream the directory with a time
      // budget so unrelated retained receipts never consume a fixed entry quota.
      const scanDeadline = performance.now() + 5000;
      try {
        if (originalDirectory !== null) {
          for await (const entry of await fs.opendir(dir, { bufferSize: 256 })) {
            insist(performance.now() < scanDeadline, 'RECEIPT_DIRECTORY_UNVERIFIABLE');
            if (!entry.name.startsWith(pendingPrefix)) continue;
            incomplete = true;
            // commitCompletion publishes through exactly two names until the
            // pending link is cleaned up. Keep its diagnostic completion visible.
            if (!c.pendingPin || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entry.name.slice(pendingPrefix.length))) continue;
            const pending = await fs.lstat(path.join(dir, entry.name), { bigint: true });
            pendingMatches ||= pending.isFile() && generation(pending) === c.pendingPin;
          }
          insist(performance.now() < scanDeadline, 'RECEIPT_DIRECTORY_UNVERIFIABLE');
        }
      }
      catch (error) { if (error.code !== 'ENOENT') issues.push('RECEIPT_DIRECTORY_UNVERIFIABLE'); }
      if (c.pendingPin && !pendingMatches) { c.value = null; issues.push('INVALID_RECEIPT'); }
      if (incomplete) issues.push('INCOMPLETE_COMPLETION_COMMIT');
      const attempt = receipts.validAttempt(a.value) && a.value.requestId === args.requestId ? a.value : null;
      const completion = receipts.validCompletion(c.value, attempt) ? c.value : null;
      const failure = attempt && receipts.validFailure(f.value, attempt) ? f.value : null;
      const interlock = receipts.validAttempt(u.value) ? u.value : null;
      if (a.observed && !attempt || c.observed && !completion || f.observed && !failure || u.observed && !interlock) issues.push('RECEIPT_SCHEMA_OR_IDENTITY_INVALID');
      if (c.observed && f.observed) issues.push('CONFLICTING_TERMINAL_RECEIPTS');
      const state = api.getState();
      const enabledFlags = attempt?.operation === 'set_mods_enabled' ? (attempt.parameters.modIds || []).map(modId => {
        const installed = state.persistent?.mods?.[attempt.gameId]?.[modId]?.state === 'installed';
        const enabled = observedProfileEnabled(state, attempt, modId);
        const requested = attempt.parameters.enabled;
        return { modId, installed, enabled, requested,
          requestedFlagObserved: installed && enabled === requested };
      }) : [];
      const deployment = attempt?.operation === 'deploy_mods' ? {
        needToDeploy: state.persistent?.deployment?.needToDeploy?.[attempt.gameId] ?? null,
        diskDeploymentVerified: false,
      } : null;
      const observedDownloadId = id => {
        if (downloads.validDownloadId(id)) return id;
        issues.push('DOWNLOAD_IDENTITY_UNVERIFIABLE');
        return null;
      };
      const observedDownloads = entries => entries.flatMap(([id, item]) =>
        observedDownloadId(id) === null ? [] : [{ id, state: item.state, terminalObserved: downloads.TERMINAL.has(item.state) }]);
      let download = [];
      let localInstall = null;
      let installDiagnostics = null, installDiagnosticsSource = 'unavailable';
      const diagnosticsIssues = [];
      if (attempt?.operation === 'install_local_archive') {
        const live = liveInstallDiagnostics.get(diagnosticKey(dir, args.requestId));
        if (live && live.attemptAt === attempt.at) {
          installDiagnostics = live.diagnostics.snapshot(); installDiagnosticsSource = 'live';
        } else {
          const observed = await read(args.requestId+'.diagnostics.json', diagnosticsIssues, 32768);
          const record = observed.value;
          if (record && Object.keys(record).sort().join(',') === 'attemptAt,diagnostics,operation,requestId,schema'
            && record.schema === 'install-diagnostic-record/1' && record.operation === attempt.operation
            && record.requestId === attempt.requestId && record.attemptAt === attempt.at && validInstallDiagnostics(record.diagnostics)) {
            installDiagnostics = record.diagnostics; installDiagnosticsSource = 'retained';
          } else if (observed.observed) diagnosticsIssues.push('INVALID_INSTALL_DIAGNOSTICS');
        }
        const modId = path.basename(attempt.parameters.archivePath, '.zip');
        const mod = state.persistent?.mods?.[attempt.gameId]?.[modId];
        localInstall = { modId, installed: mod?.state === 'installed',
          enabled: observedProfileEnabled(state, attempt, modId),
          downloadId: mod?.archiveId == null ? null : observedDownloadId(mod.archiveId), replayAllowed: false };
        download = observedDownloads(Object.entries(state.persistent?.downloads?.files || {})
          .filter(([, d]) => d.localPath === path.basename(attempt.parameters.archivePath)));
      }
      if (attempt?.operation === 'download_nexus') {
        try { download = observedDownloads(downloads.matchingDownloads(state.persistent?.downloads?.files || {}, attempt.parameters, state, selectors, catalog)); }
        catch { issues.push('DOWNLOAD_IDENTITY_UNVERIFIABLE'); }
      }
      const context=installs.get(attempt?.operation);
      const trackedInstall=context ? await observeTrackedInstall(api,attempt.parameters,context,completion?.archiveGenerationSHA256) : undefined;
      if (trackedInstall?.archiveVerified && completion
        && (completion.payloadFilesVerified!==trackedInstall.payloadFiles || completion.documentFiles!==trackedInstall.documentFiles))
        issues.push('TRACKED_'+context.format.toUpperCase()+'_RECEIPT_COUNT_MISMATCH');
      let downloadRetirement;
      if (attempt?.operation==='retire_download') {
        const params=attempt.parameters;
        const {downloadRetirementPaths}=require('./download-retirement-readiness.cjs');
        const {heldArchivePath}=downloadRetirementPaths(params.downloadPath,params.archivePath,params.requestId);
        const observed=async file=>{
          try {await fs.lstat(file);return true;}
          catch (error) {return error.code==='ENOENT' ? false : null;}
        };
        const [archivePresent,heldArchivePresent]=await Promise.all([observed(params.archivePath),observed(heldArchivePath)]);
        const phases=['stage-intent','stage-result','recycle-intent','recycle-result'];
        const phaseRows=await Promise.all(phases.map(stage=>
          read(`${params.requestId}.retirement-${stage}.json`,issues,16384)));
        let sourceNodeId;
        let prefixVerified=true;
        const verified=phaseRows.map((row,index)=>{
          const stage=phases[index];
          const valid=prefixVerified && receipts.validDownloadRetirementPhase(row.value,attempt,heldArchivePath,stage)
            && (index===0 || row.value.sourceNodeId===sourceNodeId);
          if (index===0 && valid) sourceNodeId=row.value.sourceNodeId;
          if (!valid && row.observed) issues.push('DOWNLOAD_RETIRE_PHASE_EVIDENCE_INVALID');
          prefixVerified=valid;
          return valid;
        });
        const recycleProofVerified=verified[3] && (!completion || phaseRows[3].sha256===completion.recycleProofSHA256);
        if (completion && !recycleProofVerified) issues.push('DOWNLOAD_RETIRE_RECYCLE_PROOF_UNVERIFIED');
        const downloadFiles=state.persistent?.downloads?.files;
        downloadRetirement={archivePath:params.archivePath,heldArchivePath,archivePresent,heldArchivePresent,
          recordPresent:downloadFiles && typeof downloadFiles==='object' ? Object.hasOwn(downloadFiles,params.downloadId) : null,
          stageIntentPresent:phaseRows[0].observed,stageResultVerified:verified[1],recycleIntentPresent:phaseRows[2].observed,
          recycleProofPresent:phaseRows[3].observed,recycleProofVerified,replayAllowed:false};
      }
      insist(directoryIdentity() === originalDirectory, 'RECEIPT_DIRECTORY_UNVERIFIABLE');
      return { protocol: PROTOCOL, attempt, completion, failure, interlock, download, enabledFlags, deployment,
        ...(localInstall ? {localInstall,installDiagnostics,installDiagnosticsSource,
          diagnosticsIssues: diagnosticsIssues.length ? ['INVALID_INSTALL_DIAGNOSTICS'] : []} : {}),
        ...(trackedInstall ? {trackedInstall} : {}),
        ...(trackedInstall && completion?.stateSHA256
          ? {trackedStateMatchesCompletion:trackedStateMatches(api.getState(),completion.stateSHA256)} : {}),
        ...(downloadRetirement ? {downloadRetirement} : {}),
        receiptIssues: [...new Set(issues)], incompleteCompletionObserved: incomplete,
        adapterTerminalReceiptObserved: c.observed || f.observed,
        terminalOperationVerified: !!completion && issues.length === 0 && !f.observed, interlockCleared: false,
        instruction: 'Read-only reconciliation. An unresolved effect is never auto-cleared; primary must reconcile Vortex UI/log and disk evidence, stop Vortex, then explicitly archive the exact interlock with its receipts.' };
    },
  };
  return operations;
}
module.exports = { PROTOCOL, RECEIPTS, safe, processNames, stopped, stoppedAsync, context, assertContext, exclusive, createOperations, insist, normalized, identity, durable, commitCompletion };
