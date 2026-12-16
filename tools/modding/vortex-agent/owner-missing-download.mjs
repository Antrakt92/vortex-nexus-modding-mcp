// Compare two independently reviewed captures. No filesystem or event-log access.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {win32} from 'node:path';
import {reviewContext,ownerKey,safeComponent} from './owner-context.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const digest = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const utc = value => typeof value==='string' && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString()===value;
function need(ok,reason) { if(!ok) throw Error('OWNER_MISSING_'+reason); }

function inspect(snapshot,disk) {
  const {context,state,atUTC}=snapshot;
  reviewContext(context,'OWNER_MISSING_CONTEXT');
  const raw=state?.raw;
  need(snapshot.schema==='collection-release-state-and-disk/1' && snapshot.nativeEffects===false
    && context.gameId==='cyberpunk2077' && state?.gameId===context.gameId && state.profileId===context.profileId
    && state.nativeEffects===false && state.diskDeploymentVerified===false
    && raw?.serializationSchema==='sorted-object-keys-arrays-ordered-Date-ISO-v1'
    && snapshot.stateSHA256===hash(JSON.stringify(state)), 'STATE');
  need(utc(atUTC) && utc(disk.atUTC) && disk.atUTC<=atUTC && same(context,disk.health)
    && disk.schema==='root-current-physical-ledger/1' && disk.noManagedWrites===true && disk.effectsAllowed===false
    && digest(disk.manifestSHA256) && snapshot.disk?.manifestSHA256===disk.manifestSHA256
    && snapshot.disk.sha256===hash(JSON.stringify(disk,null,2)+'\n')
    && Array.isArray(disk.records) && disk.records.length>0 && Array.isArray(disk.settings)
    && disk.preferenceDiscovery?.schema==='read-capture-preference-discovery/1'
    && disk.records.every(row=>digest(row.sha256) && typeof row.game==='string' && typeof row.stage==='string'
      && Number.isSafeInteger(row.links) && row.links>=2 && /^\d+:\d+$/.test(row.nodeId)
      && Number.isSafeInteger(row.bytes) && row.bytes>=0 && typeof row.generation==='string'
      && /^\d+:\d+:\d+:\d+:-?\d+:-?\d+$/.test(row.generation)
      && row.generation.startsWith([row.nodeId,row.bytes,row.links,''].join(':'))),'DISK');
  for(const rows of [raw.profiles,raw.mods,raw.downloads]) {
    need(Array.isArray(rows) && rows.every(r=>typeof r.id==='string' && r.id && digest(r.recordSHA256))
      && new Set(rows.map(r=>ownerKey(r.id))).size===rows.length,'INVENTORY');
  }
  need(raw.profiles.some(p=>p.id===context.profileId && p.gameId===context.gameId && p.modState)
    && raw.mods.length>0 && raw.mods.every(m=>m.archiveId===null
      || typeof m.archiveId==='string' && m.archiveId.length>0)
    && Array.isArray(state.tags) && same(state.tags.map(t=>t.id),raw.mods.map(m=>m.id))
    && ['deploy','install','enable','start','minimized'].every(k=>typeof state.automation?.[k]==='boolean')
    && state.otherGames && typeof state.otherGames==='object' && !Array.isArray(state.otherGames)
    && Object.values(state.otherGames).every(digest)
    && Number.isSafeInteger(raw.gameDownloads) && raw.gameDownloads>=0
    && raw.gameDownloads<=raw.downloads.length,'INVENTORY');
  return raw;
}

export function diagnoseMissingDownload({before,after,beforeDisk,afterDisk,downloadId}) {
  need(typeof downloadId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(downloadId),'ID');
  const old=inspect(before,beforeDisk), current=inspect(after,afterDisk);
  const row=old.downloads.find(d=>d.id===downloadId);
  need(row?.state==='finished' && current.downloads.every(d=>d.id!==downloadId),'TRANSITION');
  need(before.atUTC<afterDisk.atUTC && same(before.context,after.context)
    && beforeDisk.manifestSHA256===afterDisk.manifestSHA256
    && ['records','settings','preferenceDiscovery'].every(k=>same(beforeDisk[k],afterDisk[k])),'DEPLOYMENT_CHANGED');
  need(same({...before.state,raw:{...old,downloads:old.downloads.filter(d=>d!==row),
    gameDownloads:old.gameDownloads-1}},after.state),'OTHER_CHANGE');
  return {status:'held',code:'OWNER_MISSING_FINISHED_RECORD',downloadId,recordSHA256:row.recordSHA256,
    manifestSHA256:beforeDisk.manifestSHA256,matchingLedgerRows:beforeDisk.records.length,
    otherGameReferences:'unknown',targetGameArchiveIdMatches:current.mods.filter(m=>m.archiveId===downloadId).length,
    archiveOnDisk:'unknown',cause:'unknown',nativeEffects:false,retryAllowed:false};
}

// A Defender resource identifies a pathname, not a file generation or a
// Vortex state transition. Preserve unknown cause and the no-retry hold.
export function correlateDefenderDetection(input) {
  const result=diagnoseMissingDownload(input);
  const {before,afterDisk,archive:a,detection:d}=input;
  const {context}=before;
  const positive=v=>Number.isSafeInteger(v) && v>0;
  need(a && Object.keys(a).length===17 && a.gameId===context.gameId && a.profileId===context.profileId && a.downloadId===result.downloadId
    && positive(a.nexusModId) && positive(a.nexusFileId) && positive(a.size) && a.size<=16*1024**3
    && a.trackedMD5Verified===true && typeof a.md5==='string' && /^[a-f0-9]{32}$/.test(a.md5)
    && a.archiveSha256Verified===true && digest(a.sha256) && digest(a.archiveGenerationSHA256)
    && typeof a.archiveFilesystemId==='string' && /^\d+:[1-9]\d*$/.test(a.archiveFilesystemId)
    && a.archiveFilesystemId.split(':')[0]===context.filesystemIds.downloadPath.split(':')[0]
    && !Object.values(context.filesystemIds).includes(a.archiveFilesystemId)
    && a.nativeEffects===false && a.installSupported===false && a.archivePayloadVerified===false,'ARCHIVE');
  for (const {archiveId,attributes:m} of before.state.raw.mods) {
    if (!archiveId || ownerKey(archiveId)!==ownerKey(result.downloadId)) continue;
    need(archiveId===result.downloadId && m?.source==='nexus' && m.downloadGame===a.gameId
      && m.modId===a.nexusModId && m.fileId===a.nexusFileId
      && (m.fileMD5===undefined || m.fileMD5===a.md5),'CONSUMER');
  }
  const observed=afterDisk.observedAtUTC;
  need(typeof observed==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(observed)
    && Number.isFinite(Date.parse(observed)) && new Date(observed).toISOString().slice(0,19)===observed.slice(0,19)
    && Date.parse(observed)<=Date.parse(afterDisk.atUTC),'OBSERVATION');
  need(d && Object.keys(d).length===6 && d.ActionSuccess===true && d.ThreatStatusID===3
    && d.ThreatStatusErrorCode===0 && Array.isArray(d.Resources) && d.Resources.length===1
    && typeof d.Resources[0]==='string' && utc(d.InitialDetectionTime) && utc(d.RemediationTime)
    && before.atUTC<d.InitialDetectionTime && d.InitialDetectionTime<=d.RemediationTime
    && Date.parse(d.RemediationTime)<Date.parse(observed),'DETECTION');
  const name=win32.basename(d.Resources[0]);
  need(safeComponent(name) && name.isWellFormed() && name===name.trim() && !name.startsWith('.')
    && name.length-win32.extname(name).length<=193 && !/^(?:com|lpt)[0-9\u00b9\u00b2\u00b3]\s*\./i.test(name)
    && ['zip','7z','rar4','rar5'].includes(a.format) && a.size>=({zip:4,'7z':6,rar4:7,rar5:8})[a.format]
    && win32.extname(name).toLowerCase()==='.'+a.format.slice(0,3)
    && hash(name)===a.archiveFilenameSHA256
    && d.Resources[0]==='file:_'+win32.join(context.downloadPath,name),'RESOURCE');
  return {...result,defender:{status:'quarantined_at_archive_path',remediationUTC:d.RemediationTime,
    fileGenerationMatched:false,reviewedArchiveSHA256:a.sha256,detectionSHA256:hash(JSON.stringify(d))}};
}
