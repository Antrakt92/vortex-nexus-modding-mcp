// Offline reconstruction. No dispatch, caller-supplied actions or filesystem access.
import {createHash} from 'node:crypto';
import {isProxy} from 'node:util/types';
import {isDeepStrictEqual as same} from 'node:util';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModRecordFingerprints} from './mod-record-fingerprints.cjs';
import {previewOwnerRemoval} from './owner-removal-review.mjs';
import {safeComponent} from './owner-context.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const digest=value=>hash(JSON.stringify(value));
const need=(ok,code)=>{if(!ok)throw Error('OWNER_RECORD_'+code);};
const fields=['profileId','downloadId','ownerId','fileName','nexusModId','nexusFileId','size','md5','version','installTime'].sort();
function validSelection(s) {
  if(!s || typeof s!=='object' || isProxy(s) || Array.isArray(s)
    || ![Object.prototype,null].includes(Object.getPrototypeOf(s)) || Reflect.ownKeys(s).length!==fields.length
    || !fields.every(k=>{
      const d=Object.getOwnPropertyDescriptor(s,k);
      return d?.enumerable && Object.hasOwn(d,'value');
    })) return false;
  return [s.profileId,s.downloadId].every(v=>typeof v==='string' && /^[a-z0-9_-]{1,128}$/i.test(v)
      && !['__proto__','constructor','prototype'].includes(v.toLowerCase()))
    && validName(s.ownerId) && !(/^(?:0|[1-9]\d{0,9})$/.test(s.ownerId) && Number(s.ownerId)<0xffffffff)
    && !/\.installing$/i.test(s.ownerId) && validName(s.fileName);
}

function validName(value) {
  return safeComponent(value) && value.length<=204 && value===value.trim() && !value.startsWith('.')
    && !/[~\p{C}]/u.test(value) && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(?:\.|$)/i.test(value)
    && !['__proto__','constructor','prototype','__folder_managed_by_vortex'].includes(value.toLowerCase());
}

// Reuse the two production readers on a private object. The first projects the
// complete owner hash. The second distinguishes dates, omitted fields and undefined.
function project(owner,gameId,profileId) {
  const state={persistent:{profiles:{[profileId]:{gameId,modState:{}}},downloads:{files:{}},
    mods:{[gameId]:{[owner.id]:owner}}},settings:{profiles:{nextProfileId:profileId},
      automation:{install:false,deploy:false,enable:false,start:false,minimized:false}}};
  const api={getState:()=>state},selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  return {
    row:readCollectionReleaseState(api,selectors,{gameId,profileId}).raw.mods[0],
    fingerprints:readModRecordFingerprints(api,selectors,{gameId,profileId,modIds:[owner.id]}),
  };
}

function verifyInventory({ownerOrder,marker,state},archive,modId) {
  need(Array.isArray(ownerOrder) && ownerOrder.every(id=>typeof id==='string')
    && same([...ownerOrder].sort(),state.raw.mods.map(m=>m.id)),'ORDER');
  const keys=state.raw.downloads.find(d=>d.id===archive.downloadId)?.recordKeys;
  need(Array.isArray(keys) && keys.every(k=>typeof k==='string') && same(keys,[...new Set(keys)].sort())
    && ['installed','fileMD5','localPath','game','size','state'].every(k=>keys.includes(k))
    && marker?.id===archive.downloadId && marker.gameId===archive.gameId && marker.state==='finished'
    && marker.installedModId===modId && marker.identityVerified===true && marker.identityAmbiguous===false
    && marker.nexusModId===archive.nexusModId && marker.nexusFileId===archive.nexusFileId
    && marker.size===archive.size,'MARKER');
}

export function reconstructPlainOwner(input,selection,fingerprints) {
  const {gameId,profileId,modId,downloadId}=previewOwnerRemoval(input);
  const {before,archive}=input;
  need(validSelection(selection),'SELECTION');
  const {ownerId,fileName,nexusModId,nexusFileId,size,md5,version,installTime}=selection;
  need(selection.profileId===profileId && ownerId===modId && selection.downloadId===downloadId
    && nexusModId===archive.nexusModId && nexusFileId===archive.nexusFileId && size===archive.size
    && md5===archive.md5
    && hash(fileName)===archive.archiveFilenameSHA256
    && fileName.toLowerCase().endsWith({zip:'.zip','7z':'.7z',rar4:'.rar',rar5:'.rar'}[archive.format]),
  'ARCHIVE');
  need(typeof version==='string' && version.length>0 && version.length<=80 && !/\p{C}/u.test(version)
    && version===version.trim() && typeof installTime==='string' && installTime.length===24
    && Number.isFinite(Date.parse(installTime)) && new Date(installTime).toISOString()===installTime,'ATTRIBUTES');
  const owner={id:ownerId,archiveId:downloadId,type:'',installationPath:ownerId,state:'installed',
    attributes:{name:ownerId,source:'nexus',downloadGame:gameId,fileName,fileMD5:md5,fileSize:size,
      modId:nexusModId,fileId:nexusFileId,version,installTime}};
  verifyInventory(before,archive,modId);
  const expected=project(owner,gameId,profileId);
  need(same(expected.row,before.state.raw.mods.find(row=>row.id===modId)),'PROJECTION');
  need(same(expected.fingerprints,fingerprints),'FINGERPRINTS');
  return owner;
}

export function reviewRecordInput({input,selection,fingerprints}) {
  reconstructPlainOwner(input,selection,fingerprints);
  return {schema:'owner-record-review/1',status:'review_required',modId:input.modId,
    appendPreservesOrder:input.before.ownerOrder.at(-1)===input.modId,
    inventorySHA256:digest([input.before.ownerOrder,input.before.marker]),
    selectionSHA256:digest(selection),reviewSHA256:digest(previewOwnerRemoval(input)),
    recordDigest:fingerprints.records[0].recordDigest,recordReconstructable:true,
    nativeEffects:false,removalSupported:false,nativeRestorationVerified:false,diskDeploymentVerified:false};
}

// Compare retained snapshots only. Absence of the mod is not authority to
// create it, and matching metadata does not establish a successful disk restore.
export function reviewRecordRoundtrip({input,selection,fingerprints,removed,restored}) {
  reconstructPlainOwner(input,selection,fingerprints);
  const {before,modId,archive}=input;
  const {state}=before;
  const without=rows=>rows.filter(row=>row.id!==modId);
  const absent={...state,tags:without(state.tags),raw:{...state.raw,mods:without(state.raw.mods)}};
  for(const [sample,expected] of [[removed,absent],[restored,state]]) {
    need(same(sample.context,before.context) && same(sample.archive,archive)
      && sample.deploymentManifestSHA256===before.deploymentManifestSHA256,'BOUNDARY');
    need(sample.stateSHA256===digest(sample.state) && same(sample.state,expected),'DRIFT');
    verifyInventory(sample,archive,modId);
    need(same(sample.marker,before.marker),'MARKER');
  }
  need(same(restored.fingerprints,fingerprints) && same(restored.lifecycle,before.lifecycle),'RESTORED');
  const orderPreserved=same(removed.ownerOrder,before.ownerOrder.filter(id=>id!==modId))
    && same(restored.ownerOrder,before.ownerOrder);
  return {status:orderPreserved?'review_required':'held',schema:'owner-record-comparison/1',
    ...(orderPreserved?{}:{code:'OWNER_RECORD_ORDER_CHANGED'}),orderPreserved,
    modId,recordDigest:fingerprints.records[0].recordDigest,
    beforeSHA256:before.stateSHA256,absentSHA256:removed.stateSHA256,restoredSHA256:restored.stateSHA256,
    metadataMatched:true,removalSupported:false,nativeEffects:false,nativeRestorationVerified:false,
    diskDeploymentVerified:false,retryAllowed:false};
}

// Keep both observations. A later load can reorder the same set of keys
// and must never erase the earlier evidence of a transient ordering change.
export function reviewRecordReopen({input,selection,fingerprints,removed,restored,reopened}) {
  const base={input,selection,fingerprints,removed};
  const immediate=reviewRecordRoundtrip({...base,restored});
  const later=reviewRecordRoundtrip({...base,restored:reopened});
  const removedOrderPreserved=same(removed.ownerOrder,input.before.ownerOrder.filter(id=>id!==input.modId));
  const immediateOrderPreserved=same(restored.ownerOrder,input.before.ownerOrder);
  const reopenedOrderPreserved=same(reopened.ownerOrder,input.before.ownerOrder);
  const held=!immediate.orderPreserved || !later.orderPreserved;
  return {schema:'owner-record-reopen/1',status:held?'held':'review_required',
    ...(held && {code:'OWNER_RECORD_ORDER_CHANGED'}),modId:input.modId,
    recordDigest:immediate.recordDigest,beforeSHA256:immediate.beforeSHA256,
    absentSHA256:immediate.absentSHA256,restoredSHA256:immediate.restoredSHA256,
    reopenedSHA256:later.restoredSHA256,metadataMatched:true,
    removedOrderPreserved,immediateOrderPreserved,reopenedOrderPreserved,
    observedOrderSHA256:[input.before,removed,restored,reopened].map(s=>digest(s.ownerOrder)),
    nativeEffects:false,removalSupported:false,nativeRestorationVerified:false,
    diskDeploymentVerified:false,retryAllowed:false};
}
