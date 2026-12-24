'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {catalogSnapshot, downloadIdClaims, hasCollectionIdentity, matchingDownloads, resolveDownload, positiveId, TERMINAL} = require('./download-identity.cjs');
const {readNativeHostActivity} = require('./native-preflight.cjs');

const MAX_ARCHIVE_BYTES = 16 * 1024 ** 3;
// Match the fixed Windows backend's path cap, including the retained location.
const MAX_RETIREMENT_PATH_LENGTH = 248;
const need = (condition, reason) => { if (!condition) throw Error(`DOWNLOAD_RETIRE_${reason}`); };
const table = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stamp = stat => [stat.dev,stat.ino,stat.nlink,stat.size,stat.birthtimeNs,stat.mtimeNs,stat.ctimeNs].join(':');
const filenameOK = name => typeof name === 'string'
  && /^[^ .<>:"/\\|?*\x00-\x1f][^<>:"/\\|?*\x00-\x1f]{0,192}\.(?:zip|7z|rar)$/i.test(name)
  && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*(?:\.|$)/i.test(name);
const samePath = (a,b) => path.relative(a,b) === '';

function downloadRetirementPaths(downloadPath, archivePath, requestId) {
  const heldDirectory=path.join(downloadPath,`vortex-mcp-retained-${requestId.toLowerCase()}`);
  return {heldDirectory,heldArchivePath:path.join(heldDirectory,path.basename(archivePath))};
}

function assertDownloadRetirementPathLength(file) {
  need(typeof file==='string' && file.length>0 && file.length<=MAX_RETIREMENT_PATH_LENGTH, 'ARCHIVE_PATH_TOO_LONG');
}

function entries(value, limit) {
  need(table(value), 'STATE_UNAVAILABLE');
  const rows = Object.entries(value);
  need(rows.length <= limit, 'STATE_LIMIT');
  return rows;
}

function nativeIds(record, key) {
  return downloadIdClaims(record.modInfo,key).filter(value=>value!=null).map(positiveId);
}

// Nexus file numbers are scoped to a game. Only the reviewed install path
// distinguishes a fully identified unrelated download with the same pair.
// Retirement intentionally keeps its stricter historical policy.
function selectUnusedDownloadForInstall(state, selectors, util, args, catalog) {
  return select(state, selectors, util, args, catalog, true);
}

function select(state, selectors, util, args, catalog, forInstall=false) {
  const {gameId, profileId, downloadId, nexusModId, nexusFileId} = args;
  const {mods, profiles, downloads} = state.persistent ?? {};
  need(gameId === 'cyberpunk2077' && selectors.activeGameId(state) === gameId
    && selectors.activeProfileId(state) === profileId && profiles?.[profileId]?.gameId === gameId
    && [undefined,profileId].includes(state.settings?.profiles?.nextProfileId), 'CONTEXT_CHANGED');
  need(typeof downloadId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(downloadId) && Number.isSafeInteger(nexusModId) && nexusModId > 0
    && Number.isSafeInteger(nexusFileId) && nexusFileId > 0, 'INVALID_TARGET');
  const rows = entries(downloads?.files, 20000);
  const record = Object.hasOwn(downloads.files, downloadId) ? downloads.files[downloadId] : undefined;
  need(record?.state === 'finished', 'TARGET_NOT_FINISHED');
  need(!hasCollectionIdentity(record.modInfo),'TARGET_IN_USE');
  const identity = resolveDownload(record,state,selectors,catalogSnapshot(catalog));
  need(identity.complete && !identity.ambiguous && identity.gameId === gameId && identity.domain === gameId
    && identity.games.length === 1 && identity.modId === nexusModId && identity.fileId === nexusFileId, 'IDENTITY_CHANGED');
  need(nativeIds(record,'modId').every(id=>id===nexusModId)
    && nativeIds(record,'fileId').every(id=>id===nexusFileId), 'IDENTITY_CHANGED');
  // Preserve the retirement-specific hold for conflicting cached metadata
  // before the general acquisition matcher rejects the same ambiguous pair.
  const overlaps = [];
  for (const [id,row] of rows) {
    if (id===downloadId) continue;
    need(table(row),'IDENTITY_CHANGED');
    const page=nativeIds(row,'modId'),file=nativeIds(row,'fileId');
    if (!page.includes(nexusModId) || !file.includes(nexusFileId)) continue;
    const info = row.modInfo;
    need(page.every(n=>n===nexusModId) && file.every(n=>n===nexusFileId)
      && positiveId(info.nexus?.ids?.modId ?? info.modId) === nexusModId
      && positiveId(info.nexus?.ids?.fileId ?? info.fileId) === nexusFileId, 'IDENTITY_CHANGED');
    overlaps.push(row);
  }
  const matches = matchingDownloads(downloads.files,args,state,selectors,catalog);
  const lookupDomain=catalogSnapshot(catalog);
  need(matches.length === 1 && matches[0][0] === downloadId, 'IDENTITY_CHANGED');
  for (const row of overlaps) {
    need(forInstall,'IDENTITY_CHANGED');
    const other=resolveDownload(row,state,selectors,lookupDomain);
    need(other.complete && !other.ambiguous && other.games.length===1 && other.gameId!==gameId
      && other.domain && other.domain!==identity.domain && row.modInfo?.source==='nexus'
      && row.modInfo.nexus?.ids?.gameId===other.domain
      && other.modId===nexusModId && other.fileId===nexusFileId, 'IDENTITY_CHANGED');
  }
  need(table(downloads.checkpoints) && !Object.hasOwn(downloads.checkpoints,downloadId), 'CHECKPOINT_PRESENT_OR_UNAVAILABLE');
  need(record.installed == null, 'INSTALLED_LINK_PRESENT');
  need(filenameOK(record.localPath) && Number.isSafeInteger(record.size) && record.size > 0
    && record.size <= MAX_ARCHIVE_BYTES, 'ARCHIVE_UNSUPPORTED');
  // The stock watcher finds a download by basename across all games.
  const key = record.localPath.toLowerCase();
  need(rows.every(([id,row])=>id===downloadId || (table(row)
    && (typeof row.localPath!=='string' || row.localPath.toLowerCase()!==key))), 'ARCHIVE_NAME_SHARED');
  need(rows.every(([,row])=>TERMINAL.has(row.state)), 'DOWNLOAD_ACTIVITY');
  need(typeof util.findDownloadByRef === 'function', 'NATIVE_MATCHER_UNAVAILABLE');
  const tags=record.modInfo?.referenceTags ?? [];
  need(Array.isArray(tags) && tags.length<=512 && tags.every(tag=>typeof tag==='string'), 'STATE_UNAVAILABLE');
  const onlyTarget = {[downloadId]:record};
  let modCount=0,ruleCount=0;
  for (const [ownerGame,gameMods] of entries(mods, 500)) {
    for (const [,mod] of entries(gameMods,20000)) {
      need(++modCount<=20000, 'STATE_LIMIT');
      need(mod?.state === 'installed' && (mod.rules == null || Array.isArray(mod.rules)), 'MOD_ACTIVITY');
      need(mod.archiveId !== downloadId, 'TARGET_IN_USE');
      for (const rule of mod.rules ?? []) {
        need(++ruleCount<=50000, 'STATE_LIMIT');
        if (rule?.type !== 'requires' && rule?.type !== 'recommends') continue;
        const ref=rule.reference;
        need(table(ref), 'STATE_UNAVAILABLE');
        const nativeReference=ref.gameId == null ? {...ref,gameId:ownerGame} : ref;
        const info=record.modInfo;
        need(ref.archiveId!==downloadId && ref.id!==downloadId && ref.idHint!==downloadId
          && !(typeof ref.tag==='string' && (ref.tag===info?.referenceTag || tags.includes(ref.tag)))
          && !(typeof record.fileMD5==='string' && [ref.fileMD5,ref.md5Hint].includes(record.fileMD5))
          && util.findDownloadByRef(nativeReference,onlyTarget)!==downloadId, 'TARGET_IN_USE');
      }
    }
  }
  for (const [,profile] of entries(profiles,2000)) {
    need(table(profile) && (profile.modState == null || table(profile.modState)), 'STATE_UNAVAILABLE');
    need(!Object.hasOwn(profile.modState ?? {},downloadId), 'TARGET_IN_USE');
  }
  return record;
}

function assertQuiet(api,selectors,util,args,state) {
  const {activity}=readNativeHostActivity(api,selectors,util,args);
  need(activity.available && activity.runningToolCount===0 && activity.modActivityCount===0 && activity.otherActivityCount===0
    && state.session?.collections?.activeSession === undefined && Array.isArray(state.session?.notifications?.dialogs)
    && state.session.notifications.dialogs.length === 0, 'HOST_BUSY');
}

async function prepareDownloadRetirement(api, selectors, util, args, catalog, signal) {
  need(!signal?.aborted, 'READ_CANCELLED');
  const initial=api.getState();
  const item=select(initial,selectors,util,args,catalog);
  assertQuiet(api,selectors,util,args,initial);
  const root=selectors.downloadPathForGame(initial,args.gameId);
  const rootIdentity = () => {
    need(typeof root === 'string' && path.isAbsolute(root)
      && samePath(root,fs.realpathSync.native(root)), 'DOWNLOAD_ROOT_CHANGED');
    const stat=fs.lstatSync(root,{bigint:true});
    need(stat.isDirectory() && !stat.isSymbolicLink() && stat.ino>0n, 'DOWNLOAD_ROOT_CHANGED');
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  };
  const rootGeneration=rootIdentity();
  const {localPath,size}=item;
  const expectedMD5=item.fileMD5 || null;
  need(expectedMD5===null || (typeof expectedMD5==='string' && /^[a-f0-9]{32}$/i.test(expectedMD5)), 'ARCHIVE_MD5_INVALID');
  const file=path.join(root,localPath);
  assertDownloadRetirementPathLength(file);
  const {heldArchivePath}=downloadRetirementPaths(root,file,'');
  const maxRequestIdLength=Math.min(80,MAX_RETIREMENT_PATH_LENGTH-heldArchivePath.length);
  need(maxRequestIdLength>=8, 'ARCHIVE_PATH_TOO_LONG');
  const inspect=()=>{
    const stat=fs.lstatSync(file,{bigint:true});
    const resolved=fs.realpathSync.native(file);
    need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1n && stat.ino>0n
      && stat.size===BigInt(size) && samePath(file,resolved)
      && path.basename(resolved)===localPath, 'ARCHIVE_CHANGED');
    return stat;
  };
  const observed=inspect();
  const archiveGeneration=stamp(observed);
  const sourceNodeId=`${observed.dev}:${observed.ino}`;
  const sha=createHash('sha256');
  const md5=expectedMD5===null ? null : createHash('md5');
  const handle=await fs.promises.open(file,'r');
  try {
    need(!signal?.aborted, 'READ_CANCELLED');
    need(stamp(await handle.stat({bigint:true})) === archiveGeneration, 'ARCHIVE_CHANGED');
    const buffer=Buffer.alloc(Math.min(size,256*1024));
    for (let offset=0; offset<size;) {
      need(!signal?.aborted, 'READ_CANCELLED');
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-offset),offset);
      need(bytesRead>0, 'ARCHIVE_CHANGED');
      const chunk=buffer.subarray(0,bytesRead);
      sha.update(chunk);
      md5?.update(chunk);
      offset+=bytesRead;
    }
    need(stamp(await handle.stat({bigint:true})) === archiveGeneration, 'ARCHIVE_CHANGED');
  } finally { await handle.close(); }
  need(!signal?.aborted, 'READ_CANCELLED');
  need(md5===null || md5.digest('hex')===expectedMD5.toLowerCase(), 'ARCHIVE_TRACKED_HASH_MISMATCH');
  const verifyRoot=state=>need(selectors.downloadPathForGame(state,args.gameId)===root
    && rootIdentity()===rootGeneration, 'DOWNLOAD_ROOT_CHANGED');
  const verifyBefore=()=>{
    const current=api.getState();
    assertQuiet(api,selectors,util,args,current);
    verifyRoot(current);
    need(select(current,selectors,util,args,catalog)===item
      && item.localPath===localPath && item.size===size && (item.fileMD5||null)===expectedMD5
      && stamp(inspect())===archiveGeneration, 'TARGET_CHANGED');
  };
  verifyBefore();
  const readiness={gameId:args.gameId,profileId:args.profileId,downloadId:args.downloadId,nexusModId:args.nexusModId,
    nexusFileId:args.nexusFileId,file,size,sha256:sha.digest('hex'),trackedMD5Verified:md5!==null,
    archiveGenerationSHA256:createHash('sha256').update(archiveGeneration).digest('hex'),
    maxRequestIdLength,trackedConsumersAbsent:true,downloadNameUnique:true,nativeEffects:false,nativeRemovalSupported:false};
  return {readiness,verifyBefore,verifyRoot,sourceNodeId};
}

async function readDownloadRetirementReadiness(...args) {
  return (await prepareDownloadRetirement(...args)).readiness;
}

module.exports = {MAX_RETIREMENT_PATH_LENGTH,downloadRetirementPaths,assertDownloadRetirementPathLength,
  readDownloadRetirementReadiness,prepareDownloadRetirement,assertQuiet,selectUnusedDownloadForInstall};
