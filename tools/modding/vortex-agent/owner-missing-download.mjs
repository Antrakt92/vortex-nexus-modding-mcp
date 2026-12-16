// Compare two independently reviewed captures. No filesystem or event-log access.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {reviewContext,ownerKey} from './owner-context.mjs';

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
