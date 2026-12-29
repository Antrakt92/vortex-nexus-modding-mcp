import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { ownerKey, reviewContext, persistentSegment, claimsName, discoveredLeaf, installedLinksCovered } from './owner-context.mjs';
import {indexReleaseRows} from './release-inventory.mjs';
import { validateContext } from './plan-contract.mjs';
import { releaseRulesSHA256 as canonicalSHA256 } from './collection-release-state.cjs';
import { assertUpdatePlan, updateSchema } from './tracked-update-212.mjs';
import { hasUpdateFields, isTrackedOwnerCandidate } from './tracked-owner-start.mjs';
import {checkUpdateCapacity,isUpdateRenderer} from './tracked-update-renderers.mjs';
import {verifyNexusMetadata,verifyRegistrationFingerprints} from './tracked-update-enrichment.mjs';

const gameId = 'cyberpunk2077';
const stateSchema = 'sorted-object-keys-arrays-ordered-Date-ISO-v1';
const emptyRulesSHA256 = createHash('sha256').update('[]').digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const name = value => typeof value === 'string' && value.length > 0 && value.length <= 204;
const hashState = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const need = (condition, code) => { if (!condition) throw Error(code); };

// Historical evidence has a different request hash and a different proof of
// registration. Do not reinterpret a reviewed update as a legacy launch.
export function checkOwnerEvidencePlan(plan,code='TRACKED_READBACK_PLAN') {
  if(plan?.schema===updateSchema){
    assertUpdatePlan(plan);
    need(isTrackedOwnerCandidate(plan),code);
    return;
  }
  need(['tracked-owner-launch/1','tracked-owner-patched-launch/1'].includes(plan?.schema)
    && !isUpdateRenderer(plan.appAsarSHA256)
    && !hasUpdateFields(plan)
    && (plan.schema!=='tracked-owner-launch/1' || (!Object.hasOwn(plan,'patchedPayloadFile')
      && !Object.hasOwn(plan,'patchedPayloadSHA256') && Array.isArray(plan.rows)
      && plan.rows.every(row=>record(row) && !Object.hasOwn(row,'collectionInstallSpec')))),code);
}

// The pinned baseline includes the selected local fingerprints only when the
// renderer was asked to read that exact set of companion downloads.
export function checkUpdateBaseline(plan,before) {
  checkUpdateCapacity(plan.appAsarSHA256,before.state);
  const selected=before.state.localDownloadFingerprints;
  need(before.stateSHA256===plan.updateBaselineSHA256
    && same(plan.filesystemIds,before.context.filesystemIds)
    && (plan.updateLocalDownloadIds ? Array.isArray(selected?.rows)
      && same(selected.rows.map(row=>row.downloadId),[...plan.updateLocalDownloadIds].sort()) : selected===undefined),
  'TRACKED_READBACK_UPDATE_BASELINE');
}

// The projection omits native patches, ordered fileList and some source
// attributes. Reconstruct the pinned renderer's entire newOwner and hash it
// with the same sorted-keys, arrays-in-order serializer as release state.
function updateOwnerRecord({selection,collectionInstallSpec}) {
  const {ownerId,downloadId,fileName,md5,size,nexusModId,nexusFileId,version,installTime}=selection;
  return {id:ownerId,archiveId:downloadId,type:'',installationPath:ownerId,state:'installed',
    attributes:{name:ownerId,source:'nexus',downloadGame:gameId,fileName,fileMD5:md5,fileSize:size,
      modId:nexusModId,fileId:nexusFileId,version,installTime,...collectionInstallSpec}};
}

export function updateOwnerRecordSHA256(row) {
  return canonicalSHA256(updateOwnerRecord(row));
}

function inventory(rows, key, valid) {
  need(Array.isArray(rows) && rows.length <= 12000 && rows.every(valid),
    'TRACKED_READBACK_PROJECTION');
  const index = new Map(rows.map(row => [key(row),row]));
  need(index.size === rows.length, 'TRACKED_READBACK_DUPLICATE');
  return index;
}

export function inspectObservation(value, profileId) {
  const context = validateContext(value?.context);
  const state = value.state, raw = state?.raw;
  need(context.gameId === gameId && context.profileId === profileId
    && state?.gameId === gameId && state.profileId === profileId
    && state.nativeEffects === false && state.diskDeploymentVerified === false
    && raw?.serializationSchema === stateSchema && state.automation?.deploy === false
    && sha(value.deploymentManifestSHA256) && sha(value.stateSHA256)
    && hashState(state) === value.stateSHA256, 'TRACKED_READBACK_OBSERVATION');
  const rows = indexReleaseRows(state, context, {
    validId:name, invalid:'TRACKED_READBACK_PROJECTION', duplicate:'TRACKED_READBACK_DUPLICATE',
    mismatch:'TRACKED_READBACK_PROFILE_OWNER_MISMATCH',
  });
  return {context,state,...rows};
}

function unchanged(before,after,expectedChanges,message) {
  need([...before.entries()].every(([id,row])=>expectedChanges.has(id) || same(row,after.get(id))),message);
}

// Preserve the refusal even when the only visible change is an opaque digest.
// Never emit state values, record keys, arbitrary property names or unsafe IDs.
function requireOtherDownloadsUnchanged(before,after,targets) {
  const rows=[];
  let count=0;
  function report(id,prior,current) {
    count++;
    if (rows.length >= 32) return;
    let changedFields;
    if (!prior || !current) {
      changedFields=[prior?'removed':'added'];
    } else {
      const fields=['state','recordKeys','recordSHA256'];
      changedFields=fields.filter(key=>Object.hasOwn(prior,key)!==Object.hasOwn(current,key)
        || !same(prior[key],current[key]));
      const other=row=>Object.fromEntries(Object.entries(row).filter(([key])=>!fields.includes(key)));
      if (!same(other(prior),other(current))) changedFields.push('other');
    }
    rows.push({downloadId:/^[A-Za-z0-9_-]{1,128}$/.test(id)?id:null,
      beforeSHA256:prior?.recordSHA256??null,afterSHA256:current?.recordSHA256??null,
      changedFields,opaqueOnly:same(changedFields,['recordSHA256'])});
  }
  for (const [id,row] of before) {
    if (!targets.has(id) && !same(row,after.get(id))) report(id,row,after.get(id));
  }
  for (const [id,row] of after) {
    if (!targets.has(id) && !before.has(id)) report(id,undefined,row);
  }
  if (count) {
    const error=Error('TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED');
    error.downloadDrift={count,truncated:count>rows.length,rows};
    throw error;
  }
}

function observations({plan,before,after}) {
  checkOwnerEvidencePlan(plan);
  need(plan.gameId === gameId && name(plan.profileId)
    && sha(plan.deploymentManifestSHA256) && Array.isArray(plan.rows) && plan.rows.length >= 1
    && plan.rows.length <= 8,'TRACKED_READBACK_PLAN');
  const rows = plan.rows.map(row=>row?.selection);
  need(rows.every(row=>row?.profileId === plan.profileId && name(row.ownerId) && name(row.downloadId)
    && positive(row.nexusModId) && positive(row.nexusFileId) && positive(row.size)
    && typeof row.md5 === 'string' && /^[a-f0-9]{32}$/.test(row.md5)
    && typeof row.version === 'string' && row.version.length > 0),'TRACKED_READBACK_PLAN');
  const targetOwners = new Set(rows.map(row=>row.ownerId));
  const targetDownloads = new Set(rows.map(row=>row.downloadId));
  const targetPairs = new Set(rows.map(row=>row.nexusModId+':'+row.nexusFileId));
  need([targetOwners,targetDownloads,targetPairs].every(set=>set.size === rows.length)
    && new Set(rows.map(row=>row.md5)).size === rows.length
    && rows.every(row=>!/.installing$/i.test(row.ownerId))
    && new Set(rows.map(row=>ownerKey(row.ownerId))).size === rows.length
    && new Set(rows.map(row=>row.ownerId.toLowerCase())).size === rows.length,'TRACKED_READBACK_PLAN');

  const initial = inspectObservation(before,plan.profileId);
  const persisted = inspectObservation(after,plan.profileId);
  if(plan.schema===updateSchema){
    checkUpdateBaseline(plan,before);
    checkUpdateCapacity(plan.appAsarSHA256,after.state);
  }
  need(same(initial.context,persisted.context) && same(plan.game,initial.context.gamePath)
    && same(plan.stage,initial.context.stagingPath) && same(plan.downloads,initial.context.downloadPath),
    'TRACKED_READBACK_CONTEXT_CHANGED');
  need(before.deploymentManifestSHA256 === plan.deploymentManifestSHA256
    && after.deploymentManifestSHA256 === plan.deploymentManifestSHA256,'TRACKED_READBACK_DEPLOYMENT_CHANGED');
  need(same(initial.state.raw.profiles,persisted.state.raw.profiles),'TRACKED_READBACK_PROFILES_CHANGED');
  need(same(initial.state.otherGames,persisted.state.otherGames)
    && same(initial.state.automation,persisted.state.automation),'TRACKED_READBACK_PROTECTED_STATE_CHANGED');
  return {initial,persisted,rows,targetOwners,targetDownloads};
}

function unclaimed(initial,persisted,{ownerId,downloadId,nexusModId,nexusFileId,md5}) {
  const competes=mod=>mod.state==='installing' || claimsName(mod.id,ownerId)
    || claimsName(mod.installationPath,ownerId) || mod.archiveId===downloadId
    || (mod.attributes?.fileMD5!==undefined && (typeof mod.attributes.fileMD5!=='string'
      || mod.attributes.fileMD5.toLowerCase()===md5))
    || Number(mod.attributes?.modId)===nexusModId && Number(mod.attributes?.fileId)===nexusFileId;
  return ![...initial.mods.values()].some(competes)
    && ![...persisted.mods.values()].some(mod=>mod.id!==ownerId && competes(mod))
    && ![...initial.profiles.values()].some(profile=>Object.keys(profile.modState).some(id=>claimsName(id,ownerId)));
}

function disabledOwnerMatches(initial,persisted,row,plan,index,metadata) {
  const {ownerId,downloadId,nexusModId,nexusFileId,md5,version}=row;
  const owner=persisted.mods.get(ownerId), tag=persisted.tags.get(ownerId);
  return unclaimed(initial,persisted,row)
    && owner?.archiveId===downloadId && owner.state==='installed' && owner.type===''
    && owner.installationPath===ownerId && owner.enabled===false
    && (plan.schema!==updateSchema || owner.recordSHA256===(metadata?.recordSHA256 ?? updateOwnerRecordSHA256(plan.rows[index])))
    && same(owner.attributes,{modId:nexusModId,fileId:nexusFileId,fileMD5:md5,version,source:'nexus',downloadGame:gameId})
    && same(owner.rules,[]) && owner.ruleHash===emptyRulesSHA256
    && same(owner.fileOverrides,[]) && owner.fileOverridesSHA256===emptyRulesSHA256
    && same(tag,{id:ownerId,referenceTag:null,referenceTags:[]});
}

// A failed registration can leave only the archive marker, only the
// owner, both or neither. No projection authorizes a retry or settlement.
export function diagnoseTrackedOwnerProgress(packet) {
  return progress(packet);
}

// Separate evidence only. Keep the original conflicting projection intact.
export function inspectEnrichedOwner(packet,fingerprints) {
  const {plan,after}=packet;
  const row=plan.rows[0];
  const owner=after.state.raw.mods.find(mod=>mod.id===row.selection.ownerId);
  const metadata=verifyNexusMetadata(plan,updateOwnerRecord(row),owner?.recordSHA256,fingerprints);
  const result=progress(packet,metadata);
  need(result.items.every((item,i)=>item.projection===(i===0?'both':'neither')),
    'TRACKED_READBACK_METADATA_CONFLICT');
  return metadata;
}

function progress({plan,before,after,inventoryPageSet},metadata) {
  const {initial,persisted,rows,targetOwners,targetDownloads}=observations({plan,before,after});
  const context=persisted.context;
  need(same(inventoryPageSet?.context,context) && inventoryPageSet.stateSHA256===after.stateSHA256
    && Array.isArray(inventoryPageSet.rows) && inventoryPageSet.rows.length<=10000
    && inventoryPageSet.rows.length===inventoryPageSet.total
    && inventoryPageSet.total>=persisted.state.raw.gameDownloads
    && sha(inventoryPageSet.generationSHA256)
    && inventoryPageSet.projectionSHA256===hashState([context,after.stateSHA256,
      inventoryPageSet.generationSHA256,inventoryPageSet.total,inventoryPageSet.rows]),
    'TRACKED_READBACK_PROGRESS_INVENTORY');
  const visible=inventory(inventoryPageSet.rows,x=>x.id,x=>name(x?.id)
    && persisted.downloads.has(x.id) && persisted.downloads.get(x.id).state===x.state);
  need(installedLinksCovered(persisted.state.raw,visible),'TRACKED_READBACK_PROGRESS_INVENTORY');
  need(persisted.downloads.size===initial.downloads.size
    && persisted.state.raw.gameDownloads===initial.state.raw.gameDownloads
    && [...persisted.mods.keys()].every(id=>initial.mods.has(id)||targetOwners.has(id)),
    'TRACKED_READBACK_INVENTORY_CHANGED');
  unchanged(initial.mods,persisted.mods,new Set(),'TRACKED_READBACK_OLD_MOD_CHANGED');
  unchanged(initial.tags,persisted.tags,new Set(),'TRACKED_READBACK_OLD_TAG_CHANGED');
  requireOtherDownloadsUnchanged(initial.downloads,persisted.downloads,targetDownloads);
  const items=rows.map((row,index)=>{
    const {downloadId,ownerId,nexusModId,nexusFileId,size}=row;
    const original=initial.downloads.get(downloadId), settled=persisted.downloads.get(downloadId);
    const item=visible.get(downloadId);
    const matches=inventoryPageSet.rows.filter(x=>x.nexusModId===nexusModId && x.nexusFileId===nexusFileId);
    need(original?.state==='finished' && original.installedForOtherGame!==true && !original.recordKeys.includes('installed')
      && settled?.state==='finished' && item?.gameId===gameId && item.size===size
      && item.identityVerified===true && item.identityAmbiguous===false
      && matches.length===1 && matches[0]===item,'TRACKED_READBACK_PROGRESS_TARGET');
    const hasOwner=persisted.mods.has(ownerId);
    const exactOwner=hasOwner && disabledOwnerMatches(initial,persisted,row,plan,index,index===0?metadata:undefined);
    const hasMarker=settled.recordKeys.includes('installed');
    const exactMarker=hasMarker && settled.installedForOtherGame!==true && item.installedModId===ownerId
      && original.recordSHA256!==settled.recordSHA256
      && same(settled.recordKeys,[...original.recordKeys,'installed'].sort());
    let projection='conflict';
    const competingMarker=inventoryPageSet.rows.some(x=>x.id!==downloadId && claimsName(x.installedModId,ownerId));
    if(!competingMarker && (hasOwner?exactOwner:unclaimed(initial,persisted,row))
      && (hasMarker?exactMarker:item.installedModId===undefined && same(original,settled))) {
      projection=hasOwner?(hasMarker?'both':'owner_only'):(hasMarker?'marker_only':'neither');
    }
    return {index,nexusModId,nexusFileId,projection};
  });
  return {status:'held',code:'TRACKED_READBACK_PROGRESS_ONLY',items,
    beforeStateSHA256:before.stateSHA256,afterStateSHA256:after.stateSHA256,
    generationSHA256:inventoryPageSet.generationSHA256,projectionSHA256:inventoryPageSet.projectionSHA256,
    planSHA256:hashState(plan),pageRows:inventoryPageSet.total,explicitGameRows:persisted.state.raw.gameDownloads,
    nativeEffects:false,persistenceVerified:false,filesVerified:false,retryAllowed:false,settlementAllowed:false};
}

/**
 * Compare the curated stock readback to a pinned, independently captured baseline.
 * The caller supplies the observed stock generation and disk proof outside this comparison.
 * It does not open a database, acquire files, authorize a retry or advance an interlock.
 */
export function compareTrackedOwnerPersistedState(input) {
  return verifyOwnerReadback(input,false);
}

// Supplementary SDK observation only. The strict result must be a refusal
// on a new owner. Run every comparison again, including all archive markers,
// after proving the complete tagged fingerprint for each selected owner.
export function inspectEnrichedRegistration(input,fingerprints){
  let strictCode;
  try{compareTrackedOwnerPersistedState(input);}
  catch(error){
    if(error.message!=='TRACKED_READBACK_DISABLED_OWNER_MISMATCH')throw error;
    strictCode=error.message;
  }
  const {plan,after,downloadMarkers}=input;
  need(strictCode && plan.schema===updateSchema
    && downloadMarkers.source==='release-state+reconcile_operation+tracked-original+installed-markers'
    && same(downloadMarkers.context,after.context),'TRACKED_READBACK_ENRICHMENT_SCOPE');
  const records=new Map(after.state.raw.mods.map(m=>[m.id,m.recordSHA256]));
  const metadata=verifyRegistrationFingerprints(plan,plan.rows.map(updateOwnerRecord),
    plan.rows.map(row=>records.get(row.selection.ownerId)),fingerprints);
  const enriched=metadata.flatMap((proof,index)=>proof?[{index,...proof}]:[]);
  need(enriched.length>0,'TRACKED_READBACK_ENRICHMENT_SCOPE');
  const comparison=verifyOwnerReadback(input,false,metadata);
  return {...comparison,schema:'tracked-update-enriched-observation/1',status:'evidence_only',
    strictReadbackRefused:true,strictCode,enriched,fingerprintsSHA256:canonicalSHA256(fingerprints),
    markersSHA256:canonicalSHA256(downloadMarkers),retryAllowed:false,settlementAllowed:false};
}

// Keep both real observations. Comparing only the seven added field names
// would miss a value changing between the candidate and the stock process.
export function inspectEnrichedRegistrationPair(plan,{candidate,stock}){
  const a=candidate.input,b=stock.input;
  need(same(plan,a.plan) && same(plan,b.plan),'TRACKED_READBACK_ENRICHMENT_PLAN');
  const first=inspectEnrichedRegistration(a,candidate.fingerprints);
  const second=inspectEnrichedRegistration(b,stock.fingerprints);
  need(same(first,second) && same(candidate.fingerprints,stock.fingerprints)
    && same(a.before,b.before) && same(a.after,b.after) && same(a.downloadMarkers,b.downloadMarkers),
  'TRACKED_READBACK_ENRICHMENT_CHANGED');
  return first;
}

// Do not normalize the baseline or issue a successful persisted-readback receipt.
// This secondary pass checks the selected owners and their real markers even
// when the strict comparison stopped earlier on other download records.
export function inspectDriftedRegistration(input) {
  return verifyOwnerReadback(input,true);
}

function compareChanges({plan,before,after,downloadMarkers},inspectDrift) {
  const {initial,persisted,rows,targetOwners,targetDownloads}=observations({plan,before,after});
  need(persisted.mods.size === initial.mods.size+rows.length && persisted.tags.size === initial.tags.size+rows.length
    && persisted.downloads.size === initial.downloads.size
    && persisted.state.raw.gameDownloads === initial.state.raw.gameDownloads,'TRACKED_READBACK_INVENTORY_CHANGED');
  unchanged(initial.mods,persisted.mods,targetOwners,'TRACKED_READBACK_OLD_MOD_CHANGED');
  unchanged(initial.tags,persisted.tags,targetOwners,'TRACKED_READBACK_OLD_TAG_CHANGED');
  let drift;
  try {
    requireOtherDownloadsUnchanged(initial.downloads,persisted.downloads,targetDownloads);
  } catch(error) {
    if(!inspectDrift || error.message!=='TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED')throw error;
    drift=error.downloadDrift;
  }
  if(inspectDrift)need(drift?.count>0 && !drift.truncated && drift.rows.every(r=>r.opaqueOnly && r.downloadId)
    && downloadMarkers?.source==='release-state+reconcile_operation+tracked-original+installed-markers',
    'TRACKED_READBACK_DRIFT_SCOPE');
  else need(same(before.state.localDownloadFingerprints,after.state.localDownloadFingerprints),
    'TRACKED_READBACK_FINGERPRINT_CHANGED');

  return {initial,persisted,rows,drift};
}

// Compare only the recorded state transitions. This cannot attest to a
// download marker. A separately verified strict readback remains mandatory.
export function checkRecordedRegistration({plan,before,after},comparison) {
  const {initial,persisted,rows}=compareChanges({plan,before,after},false);
  const installed=registeredOwners(plan,initial,persisted,rows);
  need(comparison.beforeStateSHA256===before.stateSHA256 && comparison.afterStateSHA256===after.stateSHA256
    && same(installed,comparison.installed),'TRACKED_READBACK_RECORDED_DELTA');
}

function registeredOwners(plan,initial,persisted,rows,metadata) {
  const installed = [];
  for (const [index,row] of rows.entries()) {
    const {ownerId,downloadId,nexusModId,nexusFileId} = row;
    need(disabledOwnerMatches(initial,persisted,row,plan,index,metadata?.[index]),'TRACKED_READBACK_DISABLED_OWNER_MISMATCH');
    const original = initial.downloads.get(downloadId), settled = persisted.downloads.get(downloadId);
    need(original?.state === 'finished' && original.installedForOtherGame!==true && !original.recordKeys.includes('installed')
      && settled?.state === 'finished' && settled.installedForOtherGame!==true
      && settled.recordSHA256 !== original.recordSHA256
      && same(settled.recordKeys,[...original.recordKeys,'installed'].sort()),
    'TRACKED_READBACK_ARCHIVE_MARKER_MISMATCH');
    const installedOwner={ownerId,downloadId,nexusModId,nexusFileId,enabled:false};
    if(plan.schema==='tracked-owner-patched-launch/1' || plan.schema===updateSchema)
      installedOwner.recordSHA256=persisted.mods.get(ownerId).recordSHA256;
    installed.push(installedOwner);
  }
  return installed;
}

function verifyOwnerReadback({plan,before,after,downloadMarkers},inspectDrift,metadata) {
  const {initial,persisted,rows,drift}=compareChanges({plan,before,after,downloadMarkers},inspectDrift);
  need(downloadMarkers?.status === 'ok' && downloadMarkers.observationComplete === true
    && same(downloadMarkers.errors,[]) && downloadMarkers.gameId === gameId
    && downloadMarkers.context?.profileId === plan.profileId
    && Object.keys(initial.context).every(key=>same(downloadMarkers.context[key],persisted.context[key])),
    'TRACKED_READBACK_DOWNLOAD_OBSERVATION');
  if (Object.hasOwn(downloadMarkers,'inventorySHA256') || Object.hasOwn(downloadMarkers,'inventoryCount')
    || downloadMarkers.source === 'release-state+reconcile_operation+tracked-original+installed-markers') {
    need(downloadMarkers.inventorySHA256 === after.stateSHA256
      && downloadMarkers.inventoryCount === persisted.downloads.size,'TRACKED_READBACK_MARKER_SNAPSHOT');
  }
  const markers = inventory(downloadMarkers.files,row=>row.nexusModId+':'+row.nexusFileId,
    row=>positive(row?.nexusModId) && positive(row.nexusFileId));
  need(markers.size === rows.length,'TRACKED_READBACK_DOWNLOAD_OBSERVATION');
  const installed=registeredOwners(plan,initial,persisted,rows,metadata);
  for (const {ownerId,downloadId,nexusModId,nexusFileId,size} of rows) {
    const marker = markers.get(nexusModId+':'+nexusFileId);
    need(marker?.availability === 'finished' && marker.duplicateCandidates === false
      && same(marker.candidates,[{downloadId,state:'finished',size,installedModId:ownerId}]),
    'TRACKED_READBACK_ARCHIVE_MARKER_MISMATCH');
  }
  if(inspectDrift)return {status:'held',strictReadbackRefused:true,downloadDrift:drift,installed,
    selectedMarkersVerified:installed.length,nativeEffects:false};
  return {schema:'tracked-owner-persisted-readback/1', gameId, profileId:plan.profileId,
    beforeStateSHA256:before.stateSHA256, afterStateSHA256:after.stateSHA256,
    deploymentManifestSHA256:after.deploymentManifestSHA256, installed, profilesUnchanged:true,
    existingModsAndRulesUnchanged:true, otherDownloadsUnchanged:true,
    selectedDownloadOpaqueFieldsVerified:false, deployedFilesVerified:false, nativeEffects:false};
}

const MAX_TREE_BYTES = 256 * 1024 ** 2;
const MAX_TREE_FILES = 4096;
const MAX_TREE_ENTRIES = 16384;
const safeComponent = value => /^[\x20-\x7e]{1,255}$/.test(value) && value === value.trim()
  && !/[~<>:"/\\|?*]/.test(value) && !value.endsWith('.')
  && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9]|lpt[0-9])\s*(?:\.|$)/i.test(value);
const identitySchema = 'win-file-id128/1';
export const validIdentity = value => record(value) && Object.keys(value).length === 3 && value.schema === identitySchema
  && typeof value.volumeSerialNumber === 'string' && /^[1-9]\d{0,19}$/.test(value.volumeSerialNumber)
  && BigInt(value.volumeSerialNumber) < 2n ** 64n && typeof value.fileId === 'string'
  && /^[1-9]\d{0,38}$/.test(value.fileId) && BigInt(value.fileId) < 2n ** 128n;
// Node's Windows stat uses the legacy volume DWORD. Compare it only inside
// the NTFS path scope that the full-width Python observations independently pin.
const sameNodeIdentity = (stat, pin) => stat.dev === (BigInt(pin.volumeSerialNumber) & 0xffffffffn)
  && stat.ino === BigInt(pin.fileId);
const stamp = stat => [stat.dev,stat.ino,stat.nlink,stat.size,stat.birthtimeNs,stat.mtimeNs,stat.ctimeNs].join(':');

async function ordinary(target, directory) {
  const stat = await fs.lstat(target,{bigint:true});
  need((directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n)
    && !stat.isSymbolicLink() && stat.ino > 0n
    && path.relative(target,await fs.realpath(target)) === '', 'TRACKED_READBACK_STAGE_PATH');
  return stat;
}

async function hashOrdinaryFile(target, stat, maxBytes) {
  need(stat.size <= BigInt(maxBytes), 'TRACKED_READBACK_STAGE_FILE_LIMIT');
  const file = await fs.open(target,'r');
  try {
    const generation = stamp(stat);
    need(stamp(await file.stat({bigint:true})) === generation,'TRACKED_READBACK_STAGE_GENERATION');
    const hash = createHash('sha256');
    let length = 0;
    for await (const chunk of file.createReadStream({autoClose:false})) {
      length += chunk.length;
      need(BigInt(length) <= stat.size,'TRACKED_READBACK_STAGE_BYTES_CHANGED');
      hash.update(chunk);
    }
    need(BigInt(length) === stat.size && stamp(await file.stat({bigint:true})) === generation
      && stamp(await ordinary(target,false)) === generation,'TRACKED_READBACK_STAGE_GENERATION');
    return hash.digest('hex');
  } finally { await file.close(); }
}

// Stream the launcher binaries instead of allocating an entire application
// bundle for every edge of a read-only observation.
export async function observeTrackedBinary(target) {
  return hashOrdinaryFile(target,await ordinary(target,false),512*1024**2);
}

// The approved launch pins inputs for every row, even if custody never
// produced a receipt. A missing ledger entry alone proves nothing on disk.
export async function inspectStageNames(stage,ids,heldCount){
  const found=new Set();
  let count=0;
  for await(const entry of await fs.opendir(stage)){
    need(++count<=20000 && entry.name.isWellFormed() && !entry.name.includes('\ufffd'),
      'TRACKED_READBACK_STAGE_LIST');
    // Match stock refreshMods, including its wildcard before "installing".
    const leaf=discoveredLeaf(entry.name);
    for(const [index,id] of ids.entries()){
      if(ownerKey(leaf)!==ownerKey(id) && leaf.toLowerCase()!==id.toLowerCase())continue;
      need(index<heldCount && entry.name===id && !found.has(id),'TRACKED_READBACK_STAGE_OCCUPIED');
      found.add(id);
    }
  }
  need(found.size===heldCount,'TRACKED_READBACK_STAGE_MISSING');
  for(const [index,id] of ids.entries()){
    for(const suffix of index<heldCount?['.installing']:['','.installing']){
      const absent=await fs.lstat(path.join(stage,id+suffix)).then(()=>false,e=>e.code==='ENOENT');
      need(absent,'TRACKED_READBACK_STAGE_OCCUPIED');
    }
  }
}

// Trusted SDK only. The caller must independently verify the interpreter,
// launch bytes and every root before calling. This never repairs a directory.
export async function inspectRecoveryDisk(plan,heldReceipts,parentPins){
  checkOwnerEvidencePlan(plan,'TRACKED_READBACK_DISK_PLAN');
  const {stage,downloads,game,profileId,filesystemIds,python,pythonSHA256,rows}=plan;
  need(process.platform==='win32' && plan.gameId===gameId && plan.approved===true && plan.exclusiveWindow===true
    && [stage,downloads,game,python].every(p=>typeof p==='string' && /^[a-z]:\\/i.test(p) && path.resolve(p)===p)
    && sha(pythonSHA256) && sha(plan.deploymentManifestSHA256) && Array.isArray(rows)
    && rows.length>=1 && rows.length<=8 && heldReceipts.length<=rows.length,'TRACKED_READBACK_DISK_PLAN');
  reviewContext({gameId,profileId,filesystemIds,gamePath:game,downloadPath:downloads,stagingPath:stage},
    'TRACKED_READBACK_DISK_ROOTS');
  const ids=rows.map(({selection:s,archiveSHA256,archiveGenerationSHA256})=>{
    need(name(s.ownerId) && persistentSegment(s.ownerId) && safeComponent(s.ownerId)
      && !s.ownerId.startsWith('.') && !/.installing$/i.test(s.ownerId)
      && ownerKey(s.ownerId)!=='__FOLDER_MANAGED_BY_VORTEX'
      && name(s.fileName) && safeComponent(s.fileName) && /\.(zip|rar|7z)$/i.test(s.fileName)
      && positive(s.size) && s.size<=MAX_TREE_BYTES && sha(archiveSHA256) && sha(archiveGenerationSHA256),
      'TRACKED_READBACK_DISK_ROW');
    return s.ownerId;
  });
  need(new Set(ids.map(ownerKey)).size===rows.length
    && new Set(rows.map(r=>ownerKey(r.selection.fileName))).size===rows.length,'TRACKED_READBACK_DISK_ALIAS');
  const stat=await ordinary(python,false);
  need(await hashOrdinaryFile(python,stat,64*1024**2)===pythonSHA256,'TRACKED_READBACK_PYTHON_CHANGED');
  const manifest=path.join(game,'vortex.deployment.json');
  const archives=rows.map(r=>path.join(downloads,r.selection.fileName));
  const roots=[stage,downloads,game];
  const paths=[...roots,manifest,...archives];
  const {assertTrackedOwnerRoots,assertTrackedArchiveGeneration}=await import('./tracked-owner-host.mjs');
  async function snapshot(){
    const pins=await nativePins(python,stamp(stat),paths);
    need(parentPins.every(pin=>same(pin,pins[0])),'TRACKED_READBACK_DISK_PARENT');
    assertTrackedOwnerRoots(plan);
    const stats=await Promise.all(paths.map((p,i)=>ordinary(p,i<roots.length)));
    need(stats.every((s,i)=>sameNodeIdentity(s,pins[i])),'TRACKED_READBACK_DISK_IDENTITY');
    await inspectStageNames(stage,ids,heldReceipts.length);
    for(const [i,file] of archives.entries()){
      assertTrackedArchiveGeneration(file,rows[i].archiveGenerationSHA256);
      need(stats[i+4].size===BigInt(rows[i].selection.size),'TRACKED_READBACK_DISK_SIZE');
    }
    need(stats[3].size>0n && await hashOrdinaryFile(manifest,stats[3],16*1024**2)===plan.deploymentManifestSHA256,
      'TRACKED_READBACK_DISK_MANIFEST');
    return {pins,stats};
  }
  const first=await snapshot();
  for(const [index,file] of archives.entries()){
    need(await hashOrdinaryFile(file,first.stats[index+4],MAX_TREE_BYTES)===rows[index].archiveSHA256,
      'TRACKED_READBACK_DISK_ARCHIVE');
  }
  const trees=[];
  const {owners}=heldReceipts.length?await inspectStaging({plan,heldReceipts},trees,true):{owners:[]};
  const last=await snapshot();
  const proof=({pins,stats})=>hashState([pins,stats.map(stamp)]);
  need(proof(first)===proof(last),'TRACKED_READBACK_DISK_CHANGED');
  async function recheck(){
    for(const tree of trees){
      for(const node of tree.nodes.values()){
        need(stamp(await ordinary(node.path,node.directory))===node.generation,'TRACKED_READBACK_STAGE_GENERATION');
      }
    }
    await inspectStageNames(stage,ids,heldReceipts.length);
    const stats=await Promise.all(paths.map((p,i)=>ordinary(p,i<roots.length)));
    need(proof({pins:last.pins,stats})===proof(first),'TRACKED_READBACK_DISK_CHANGED');
  }
  // Opening stock Vortex can update the three parent directory timestamps.
  // Keep the full generation for each read. A second digest isolates those
  // timestamps from the file identities and generations we compare across reads.
  const parents=last.stats.slice(0,roots.length).map(s=>[s.dev,s.ino,s.nlink,s.size,s.birthtimeNs].join(':'));
  const protectedDiskSHA256=hashState([last.pins,parents,last.stats.slice(roots.length).map(stamp),
    trees.map(tree=>[...tree.nodes.values()].map(node=>node.generation))]);
  return {owners,diskGenerationSHA256:proof(last),protectedDiskSHA256,recheck};
}

// Python 3.12+ exposes full-width FILE_ID_INFO on Windows. The pinned
// executable observes every admitted path and refuses reparse ancestry.
const nativePinScript = `
import json
import os
from pathlib import Path
import stat
import sys

if os.name != 'nt' or sys.version_info < (3, 12):
    raise ValueError('Windows file IDs unavailable')
paths = json.load(sys.stdin.buffer)
cache = {}
for entry in paths:
    target = Path(entry)
    for item in reversed((target, *target.parents)):
        if item not in cache:
            observed = item.lstat()
            if observed.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError('reparse path')
            cache[item] = observed
if sys.argv[1:] == ['retained']:
    import ctypes as c
    from ctypes import wintypes as w
    class Stream(c.Structure):
        _fields_ = [('size', c.c_int64), ('name', w.WCHAR * 296)]
    k = c.WinDLL('kernel32', use_last_error=True)
    k.FindFirstStreamW.argtypes = [w.LPCWSTR, w.DWORD, c.POINTER(Stream), w.DWORD]
    k.FindFirstStreamW.restype = w.HANDLE
    k.FindNextStreamW.argtypes = [w.HANDLE, c.POINTER(Stream)]
    k.FindClose.argtypes = [w.HANDLE]
    with os.scandir(paths[0]) as entries:
        for index, entry in enumerate(entries):
            if index >= 20000:
                raise ValueError('parent limit')
            if entry.name == Path(paths[1]).name:
                break
        else:
            raise ValueError('retained directory spelling')
    for target in paths[1:]:
        data = Stream()
        directory = stat.S_ISDIR(cache[Path(target)].st_mode)
        handle = k.FindFirstStreamW(target, 0, c.byref(data), 0)
        if handle == w.HANDLE(-1).value:
            if directory and c.get_last_error() == 38:
                continue
            raise ValueError('streams unavailable')
        try:
            if directory or data.name != '::$DATA' or k.FindNextStreamW(handle, c.byref(data)) or c.get_last_error() != 38:
                raise ValueError('unexpected stream')
        finally:
            if not k.FindClose(handle):
                raise ValueError('stream close')
print(json.dumps([{'schema': 'win-file-id128/1', 'volumeSerialNumber': str(cache[Path(target)].st_dev),
                   'fileId': str(cache[Path(target)].st_ino)} for target in paths]))
`;

async function nativePins(python, pythonStamp, paths, retained=false) {
  need(stamp(await ordinary(python,false)) === pythonStamp,'TRACKED_READBACK_PYTHON_CHANGED');
  let observed;
  try {
    const data = execFileSync(python,['-I','-S','-B','-c',nativePinScript,...(retained?['retained']:[])],{
      input:JSON.stringify(paths),encoding:'utf8',env:{SystemRoot:process.env.SystemRoot},
      timeout:15000,maxBuffer:4 * 1024 ** 2,windowsHide:true,stdio:['pipe','pipe','pipe'],
    });
    observed = JSON.parse(data);
  } catch { throw Error('TRACKED_READBACK_STAGE_NATIVE_PINS'); }
  need(stamp(await ordinary(python,false)) === pythonStamp,'TRACKED_READBACK_PYTHON_CHANGED');
  need(Array.isArray(observed) && observed.length === paths.length && observed.every(validIdentity),
    'TRACKED_READBACK_STAGE_NATIVE_PINS');
  return observed;
}

export function prepareStageTree(stage, row, held) {
  const ownerId = row?.selection?.ownerId, destination = held?.destination;
  need(name(ownerId) && safeComponent(ownerId) && !ownerId.startsWith('.') && !/\.installing$/i.test(ownerId)
    && sha(row.requestSHA256) && held?.phase === 'held' && /^op_[a-f0-9]{32}$/.test(held.operationId)
    && held.requestSHA256 === row.requestSHA256 && destination?.leaf === ownerId
    && destination.parent === stage && validIdentity(destination.parentIdentity)
    && validIdentity(destination.directoryIdentity) && Array.isArray(row.files)
    && row.files.length > 0 && row.files.length <= MAX_TREE_FILES && held.files?.length === row.files.length,
  'TRACKED_READBACK_STAGE_BINDING');
  const receipts = inventory(held.files,file=>file.path,file=>typeof file?.path === 'string'
    && validIdentity(file.destinationIdentity));
  const nodes = new Map([
    ['',{path:path.join(stage,ownerId),directory:true,id:destination.directoryIdentity}],
  ]);
  const folded = new Map();
  let bytes = 0;
  for (const file of row.files) {
    const parts = typeof file?.path === 'string' && file.path.length <= 512 ? file.path.split('/') : [];
    need(parts.length > 0 && parts.length <= 32 && parts.every(safeComponent)
      && Number.isSafeInteger(file.bytes) && file.bytes >= 0 && sha(file.sha256)
      && (bytes += file.bytes) <= MAX_TREE_BYTES,'TRACKED_READBACK_STAGE_PAYLOAD');
    const receipt = receipts.get(file.path);
    need(receipt?.bytes === file.bytes && receipt.sha256 === file.sha256,'TRACKED_READBACK_STAGE_BINDING');
    for (let count = 1; count <= parts.length; count++) {
      const local = parts.slice(0,count).join('/'), key = local.toLowerCase(), isFile = count === parts.length;
      const present = nodes.get(local);
      need((!folded.has(key) || folded.get(key) === local) && (!present || present.directory && !isFile),
        'TRACKED_READBACK_STAGE_ALIAS');
      folded.set(key,local);
      if (!present) nodes.set(local,{path:path.join(stage,ownerId,...parts.slice(0,count)),directory:!isFile,
        ...(isFile ? {id:receipt.destinationIdentity,bytes:file.bytes,sha256:file.sha256} : {})});
      need(nodes.size <= MAX_TREE_ENTRIES,'TRACKED_READBACK_STAGE_LIMIT');
    }
  }
  return {ownerId,nodes,bytes,parentId:destination.parentIdentity};
}

async function observeStageTree(tree,entries,before) {
  const {ownerId,nodes} = tree;
  for (const [index,node] of entries.entries()) {
    const stat = await ordinary(node.path,node.directory);
    need((!node.id || same(before[index],node.id)) && sameNodeIdentity(stat,before[index]),
      'TRACKED_READBACK_STAGE_GENERATION');
    node.generation = stamp(stat);
    if (!node.directory) {
      need(stat.size === BigInt(node.bytes) && await hashOrdinaryFile(node.path,stat,node.bytes) === node.sha256,
        'TRACKED_READBACK_STAGE_BYTES_CHANGED');
    }
  }
  let observed = 0;
  for (const [relative,node] of nodes) {
    if (!node.directory) continue;
    const directory = await fs.opendir(node.path);
    for await (const entry of directory) {
      const child = nodes.get(relative ? relative+'/'+entry.name : entry.name);
      need(child && (child.directory ? entry.isDirectory() : entry.isFile()) && ++observed < nodes.size,
        'TRACKED_READBACK_STAGE_UNEXPECTED_ENTRY');
    }
  }
  need(observed === nodes.size-1,'TRACKED_READBACK_STAGE_UNEXPECTED_ENTRY');
  return {ownerId,files:[...nodes.values()].filter(node=>!node.directory).length,bytes:tree.bytes,
    destinationIdentity:before[1]};
}

// Keep each native query within the existing per-tree bounds. The two
// observations bracket the entire batch, including enumeration of every tree.
async function observeBatch(stage,python,pythonStamp,trees,retained=false) {
  const entries = trees.flatMap(tree=>[
    {path:stage,directory:true,id:tree.parentId},...tree.nodes.values(),
  ]);
  const paths = entries.map(node=>node.path);
  const before = await nativePins(python,pythonStamp,paths,retained);
  let offset = 0;
  const owners = [];
  for (const tree of trees) {
    const end = offset + 1 + tree.nodes.size;
    owners.push(await observeStageTree(tree,entries.slice(offset,end),before.slice(offset,end)));
    offset = end;
  }
  const after = await nativePins(python,pythonStamp,paths,retained);
  for (const [index,node] of entries.entries()) {
    const stat = await ordinary(node.path,node.directory);
    need(same(before[index],after[index]) && sameNodeIdentity(stat,after[index]) && stamp(stat) === node.generation,
      'TRACKED_READBACK_STAGE_GENERATION');
  }
  return owners;
}

/**
 * Independently observe the exact disabled payload folders after stock restart.
 * The caller must bind each held record to the retained ledger bytes and the
 * corresponding renderer receipt before passing it here. No handles survive
 * the read and this does not prove that the restarted renderer hydrated.
 */
export async function verifyTrackedOwnerPersistedStaging(input) {
  return inspectStaging(input);
}

// A mixed plan may have held only its plain prefix. Authenticate the whole
// plan, including the outstanding patch group, without certifying a full run.
export async function inspectHeldPrefix(input) {
  const {owners}=await inspectStaging(input,undefined,true);
  return {owners};
}

async function inspectStaging({plan,heldReceipts},retain,prefix=false) {
  checkOwnerEvidencePlan(plan,'TRACKED_READBACK_STAGE_PLAN');
  const {stage,python,pythonSHA256} = plan ?? {};
  const absolute = value=>typeof value === 'string' && /^[a-z]:\\/i.test(value) && path.resolve(value) === value;
  need(process.platform === 'win32' && plan.gameId === gameId
    && plan.approved === true && plan.exclusiveWindow === true && absolute(stage) && absolute(python)
    && sha(pythonSHA256) && Array.isArray(plan.rows) && plan.rows.length >= 1 && plan.rows.length <= 8
    && Array.isArray(heldReceipts) && heldReceipts.length >= 1
    && (prefix ? heldReceipts.length <= plan.rows.length : heldReceipts.length === plan.rows.length),
  'TRACKED_READBACK_STAGE_PLAN');
  const byRequest = inventory(heldReceipts,row=>row.requestSHA256,row=>sha(row?.requestSHA256));
  const trees = plan.rows.slice(0,heldReceipts.length).map(row=>prepareStageTree(stage,row,byRequest.get(row?.requestSHA256)));
  need(new Set(trees.map(tree=>tree.ownerId.toLowerCase())).size === trees.length
    && new Set(heldReceipts.map(row=>row.operationId)).size === trees.length
    && new Set(plan.rows.map(row=>row.requestSHA256)).size === plan.rows.length,'TRACKED_READBACK_STAGE_BINDING');
  const stat = await ordinary(python,false);
  need(await hashOrdinaryFile(python,stat,64 * 1024 ** 2) === pythonSHA256,'TRACKED_READBACK_PYTHON_CHANGED');
  const pythonStamp = stamp(stat);
  const owners = [];
  let batch = [], size = 0;
  for (const tree of trees) {
    if (size + tree.nodes.size + 1 > MAX_TREE_ENTRIES + 1) {
      owners.push(...await observeBatch(stage,python,pythonStamp,batch));
      batch = [];
      size = 0;
    }
    batch.push(tree);
    size += 1 + tree.nodes.size;
  }
  owners.push(...await observeBatch(stage,python,pythonStamp,batch));
  retain?.push(...trees);
  return {schema:'tracked-owner-staging-readback/1',nativeIdentityDomain:identitySchema,
    nodeVolumeDomain:'win32-volume-dword',owners,stagedPayloadsVerified:true,nativeEffects:false};
}

// Trusted SDK only. The caller must independently approve the launch,
// interpreter and recovery root, and authenticate the quarantine intent.
export async function inspectRetainedPayload(approvedPlan,index,parent,approvedIntent){
  const plan=structuredClone(approvedPlan);
  checkOwnerEvidencePlan(plan,'TRACKED_READBACK_RETAINED_SCOPE');
  const {python,pythonSHA256}=plan;
  const {destination,targetParentIdentity,tree,held}=structuredClone(approvedIntent);
  const absolute=p=>typeof p==='string' && /^[a-z]:\\/i.test(p) && path.resolve(p)===p;
  need(process.platform==='win32' && ['tracked-owner-launch/1',updateSchema].includes(plan.schema)
    && plan.gameId===gameId
    && plan.approved===true && plan.exclusiveWindow===true && absolute(plan.stage)
    && absolute(parent) && absolute(python) && sha(pythonSHA256) && validIdentity(targetParentIdentity)
    && Number.isSafeInteger(index) && index>=0 && index<plan.rows.length && plan.rows.length<=8
    && destination===path.join(parent,'retained-'+held.operationId),'TRACKED_READBACK_RETAINED_SCOPE');
  const moved=prepareStageTree(plan.stage,plan.rows[index],held);
  moved.parentId=targetParentIdentity;
  need(record(tree) && Object.keys(tree).length===moved.nodes.size-1,'TRACKED_READBACK_RETAINED_TREE');
  for(const [relative,node] of moved.nodes){
    node.path=path.join(destination,relative);
    if(!relative)continue;
    const tuple=tree[relative];
    // Legacy FILETIME values can exceed Number.MAX_SAFE_INTEGER. Do not
    // use rounded timestamps as proof of the historical file generation.
    need(Object.hasOwn(tree,relative) && Array.isArray(tuple) && tuple.length===6
      && Number.isSafeInteger(tuple[1]) && tuple[1]>=0 && (node.directory || tuple[1]===node.bytes) && tuple[2]===1
      && tuple.slice(3,5).every(n=>Number.isInteger(n) && n>0)
      && Number.isSafeInteger(tuple[5]) && tuple[5]>=0 && tuple[5]<=0xffffffff
      && !(tuple[5]&0x400) && Boolean(tuple[5]&0x10)===node.directory && typeof tuple[0]==='string'
      && /^\d+:\d+$/.test(tuple[0]),'TRACKED_READBACK_RETAINED_TREE');
    const [volumeSerialNumber,fileId]=tuple[0].split(':');
    const pin={schema:identitySchema,volumeSerialNumber,fileId};
    need(validIdentity(pin) && (!node.id || same(node.id,pin)),'TRACKED_READBACK_RETAINED_TREE');
    node.id=pin;
  }
  const stat=await ordinary(python,false);
  need(await hashOrdinaryFile(python,stat,64*1024**2)===pythonSHA256,'TRACKED_READBACK_PYTHON_CHANGED');
  const [observed]=await observeBatch(parent,python,stamp(stat),[moved],true);
  const entries=[{path:parent,id:targetParentIdentity,directory:true},...moved.nodes.values()];
  async function recheck(){
    const pins=await nativePins(python,stamp(stat),entries.map(n=>n.path),true);
    for(const [i,node] of entries.entries()){
      const current=await ordinary(node.path,node.directory);
      need(same(pins[i],node.id) && sameNodeIdentity(current,pins[i])
        && (!i || node.generation===stamp(current)),'TRACKED_READBACK_STAGE_GENERATION');
    }
  }
  return {...observed,recheck};
}
