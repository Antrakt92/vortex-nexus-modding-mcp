import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
import downloadIdentity from './download-identity.cjs';
import {claimsName,installedLinksCovered} from './owner-context.mjs';
import {validateContext,groupedReviewReads} from './plan-contract.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const unique=values=>new Set(values).size===values.length;

export function verifyDownloadReceipt(rec,context,requestId,{downloadId,size,sha256,nexusModId,nexusFileId}) {
  assert(rec.terminalOperationVerified===true &&
    rec.adapterTerminalReceiptObserved===true &&
    rec.incompleteCompletionObserved===false);
  assert.deepEqual(rec.receiptIssues,[]);assert.equal(rec.failure,null);assert.equal(rec.interlock,null);
  assert.equal(rec.attempt.operation,'download_nexus');assert.equal(rec.attempt.requestId,requestId);
  assert(same(rec.attempt.parameters,{...context,requestId,size,sha256,
    nexusModId,nexusFileId,reuseOnly:false}),'TRACKED_MARKER_REQUEST_CHANGED');
  assert.equal(rec.completion.operation,'download_nexus');
  assert(rec.completion.operationCompleted===true &&
    rec.completion.downloadId===downloadId &&
    rec.completion.requestId===requestId &&
    rec.completion.archiveSha256Verified===true &&
    rec.completion.autoInstall===false);
  // guard.cjs resolves the original download_nexus pair over the full persistent inventory.
  assert.deepEqual(rec.download,[{id:downloadId,state:'finished',terminalObserved:true}]);
}

export async function verifyTrackedOriginal(read,context,row,requestId){
  const verify=await prepareTrackedOriginal(read,context,row,requestId);
  return verify();
}

export async function prepareTrackedOriginal(read,context,row,requestId){
  context=structuredClone(context);
  const {archiveSHA256,archiveGenerationSHA256,format}=row;
  const {downloadId,nexusModId,nexusFileId,ownerId,size,fileName,md5}=row.selection;
  const {gameId,profileId}=context;
  assert.equal(row.selection.profileId,profileId);
  assert(hash(archiveGenerationSHA256) && hash(archiveSHA256));
  assert([nexusModId,nexusFileId,size].every(n=>Number.isSafeInteger(n) && n>0));
  assert([ownerId,downloadId,fileName].every(v=>typeof v==='string' && v.length>0));
  assert(typeof md5==='string' && /^[0-9a-f]{32}$/.test(md5));
  assert(['zip','rar4','rar5','7z'].includes(format));
  const rec=structuredClone(await read('reconcile_operation',{requestId}));
  verifyDownloadReceipt(rec,context,requestId,{downloadId,size,sha256:archiveSHA256,nexusModId,nexusFileId});
  let started=false;
  return async()=>{
    assert(!started,'TRACKED_ORIGINAL_ALREADY_READ');
    started=true;
    const proof=structuredClone(await read('read_tracked_nexus_original',{
      ...context,downloadId,nexusModId,nexusFileId,size,sha256:archiveSHA256}));
    assert(proof.archiveSha256Verified===true &&
      proof.archiveGenerationSHA256===archiveGenerationSHA256 &&
      proof.archiveFilenameSHA256===digest(fileName));
    assert(proof.gameId===gameId &&
      proof.profileId===profileId &&
      proof.nexusFileId===nexusFileId &&
      proof.nexusModId===nexusModId &&
      proof.downloadId===downloadId &&
      proof.sha256===archiveSHA256 &&
      proof.size===size &&
      proof.format===format &&
      proof.md5===md5);
    return {attempt:rec.attempt,completion:rec.completion,download:rec.download,proof};
  };
}

export async function readTrackedContext(read,context){
  const h=await read('health',{});
  assert(same(Object.fromEntries(Object.keys(context).map(k=>[k,h[k]])),context),
    'TRACKED_MARKER_CONTEXT_CHANGED');
  return h;
}

// Opt-in selections are part of the pinned baseline, including across restart.
// Do not downgrade to a plain release snapshot if an older adapter ignores the IDs.
export function trackedSnapshotReader(read,{gameId,profileId},baseline){
  const selection=baseline.state.localDownloadFingerprints;
  if(selection===undefined)return ()=>read('read_collection_release_state',{gameId,profileId});
  const ids=selection.rows.map(row=>row.downloadId);
  return async()=>{
    const {validateLocalDownloadFingerprints}=await import('./tracked-download-reconciliation.mjs');
    validateLocalDownloadFingerprints(baseline.state,ids);
    const state=structuredClone(await read('read_collection_release_state',{gameId,profileId,localDownloadIds:ids.slice()}));
    validateLocalDownloadFingerprints(state,ids);
    return state;
  };
}

// Read only the installed-owner links exposed by Vortex. Never downgrade a
// failed page to the older capped listing or expose private inventory fields.
export async function visibleDownloadLinks(read,gameId,raw,pageVersion){
 // Keep the legacy standalone reader independent of the paged client modules.
 // Once paging is advertised, a failed page must never trigger a prefix read.
 const list=pageVersion.version===1
   ? await (await import('./session.mjs')).readInventoryPages(read,gameId,'list_downloads',pageVersion.maximum)
   : await read('list_downloads',{gameId,limit:500,states:[...downloadIdentity.INVENTORY_STATES]});
 assert(Array.isArray(list) && list.length<=(pageVersion.version===1 ? 10000 : 500)
   && list.every(x=>downloadIdentity.validInventoryRow(x,gameId)),'TRACKED_MARKER_INVENTORY_INVALID');
 const visibleIds=new Set(list.map(x=>x.id));
 assert(visibleIds.size===list.length,'TRACKED_MARKER_INVENTORY_INVALID');
 // Explicit game assignments are a lower bound. Hidden installed records
 // need their own proof, even below the limit or on an inferred game page.
 const minimum=pageVersion.version===1?raw.gameDownloads:Math.min(500,raw.gameDownloads);
 assert(list.length>=minimum && installedLinksCovered(raw,visibleIds),'TRACKED_MARKER_INVENTORY_INCOMPLETE');
 const states=new Map(raw.downloads.map(d=>[d.id,d.state]));
 assert(list.every(x=>states.has(x.id) && states.get(x.id)===x.state));
 return list;
}

export function assertNoCompetingMarker(list,ownerId,downloadId){
 assert(!list.some(row=>row.id!==downloadId && claimsName(row.installedModId,ownerId)),
   'TRACKED_MARKER_OWNER_CONFLICT');
}

// The list is only a positive marker witness. Full-pair uniqueness comes from
// reconciliation of each original download request, never from the capped list.
export async function readTrackedOwnerMarkers(read,plan,baseline,requestIds){
 const {gameId,profileId}=plan,context=structuredClone(validateContext(baseline.context));
 assert.equal(gameId,context.gameId);
 assert.equal(profileId,context.profileId);
 assert(Array.isArray(plan.rows) && plan.rows.length>=1 && plan.rows.length<=8);
 assert(Array.isArray(requestIds) && requestIds.length===plan.rows.length && unique(requestIds));
 for(let i=0;i<plan.rows.length;i++)assert(Object.hasOwn(plan.rows,i) && Object.hasOwn(requestIds,i),
   'TRACKED_MARKER_SPARSE_SELECTION');
 assert(requestIds.every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id)));
 for(const key of ['downloadId','ownerId','nexusFileId']) assert(unique(plan.rows.map(r=>r.selection[key])));
 const rows=plan.rows.map(({selection,archiveSHA256,archiveGenerationSHA256,format})=>({
   selection:structuredClone(selection),archiveSHA256,archiveGenerationSHA256,format,
 }));
 const requests=requestIds.slice();
 const {gameDownloads,mods,downloads}=baseline.state.raw;
 const expectedMods=mods.length+rows.length,expectedIds=downloads.map(d=>d.id).sort();
 const snapshot=trackedSnapshotReader(read,context,baseline);
 const health=async()=>{
  const h=await readTrackedContext(read,context);
  assert(downloadIdentity.validInventoryCapabilities(h),'TRACKED_MARKER_INVENTORY_CAPABILITIES');
  return {version:h.inventoryPageVersion,maximum:h.inventoryMaxPageSize};
 };
 const pageVersion=await health();
 const inventory=structuredClone(await snapshot()),raw=inventory.raw;
 assert(inventory.gameId===gameId && inventory.profileId===profileId && inventory.nativeEffects===false,
   'TRACKED_MARKER_SNAPSHOT_SCOPE');
 assert.equal(raw.gameDownloads,gameDownloads);
 assert.equal(raw.mods.length,expectedMods);
 const ids=raw.downloads.map(d=>d.id);
 assert(ids.every(id=>typeof id==='string' && id.length>0) && unique(ids));
 assert(same(ids.slice().sort(),expectedIds),
   'TRACKED_MARKER_INVENTORY_CHANGED');
 const list=await visibleDownloadLinks(read,gameId,raw,pageVersion);
 const files=rows.map(row=>{
  const {downloadId,nexusModId,nexusFileId,ownerId,size}=row.selection;
  const owners=raw.mods.filter(m=>m.id===ownerId || m.archiveId===downloadId ||
    (Number(m.attributes?.modId)===nexusModId && Number(m.attributes?.fileId)===nexusFileId));
  assert.equal(owners.length,1);
  const [owner]=owners;
  assert(owner.id===ownerId && owner.archiveId===downloadId && owner.state==='installed' &&
    owner.attributes?.modId===nexusModId && owner.attributes.fileId===nexusFileId,
    'TRACKED_MARKER_OWNER_CHANGED');
  assertNoCompetingMarker(list,ownerId,downloadId);
  const matched=list.filter(x=>x.id===downloadId||x.nexusModId===nexusModId &&
    x.nexusFileId===nexusFileId);
  assert.equal(matched.length,1,'TRACKED_VISIBLE_MARKER_REQUIRED');
  const x=matched[0];
  assert(x.id===downloadId &&
    x.gameId===gameId &&
    x.identityVerified===true &&
    x.identityAmbiguous===false &&
    x.nexusModId===nexusModId &&
    x.nexusFileId===nexusFileId &&
    x.size===size &&
    x.state==='finished' &&
    x.installedModId===ownerId);
  return {nexusModId,nexusFileId,availability:x.state,duplicateCandidates:false,
    candidates:[{downloadId:x.id,state:x.state,size:x.size,installedModId:x.installedModId}]};
 });
 await groupedReviewReads(rows,(row,index)=>prepareTrackedOriginal(read,context,row,requests[index]),
   async verify=>{await verify();});
 assert(same(await snapshot(),inventory),'TRACKED_MARKER_STATE_CHANGED');
 assert.deepEqual(await health(),pageVersion,'TRACKED_MARKER_CONTEXT_CHANGED');
 return {status:'ok',observationComplete:true,errors:[],gameId,context,files,
   inventorySHA256:digest(JSON.stringify(inventory)),inventoryCount:ids.length,
   source:'release-state+reconcile_operation+tracked-original+installed-markers'};
}

// Diagnostic only. Use complete pages even when the expected owner is
// missing. Never infer absence from the older capped download listing.
export async function readTrackedOwnerProgress(read,input) {
  const {plan,before,after}=structuredClone(input);
  assert(after && same(before.context,after.context) && digest(JSON.stringify(after.state))===after.stateSHA256,
    'TRACKED_READBACK_PROGRESS_CONTEXT');
  const {packet,review}=await observeProgress(read,plan,before,after);
  return {packet,review};
}

// A fresh recovery capture owns its first state sample. The standalone
// verifier above still requires and checks an independently retained "after".
export function captureTrackedOwnerProgress(read,{plan,before,expectedStateSHA256}){
  return observeProgress(read,plan,before,undefined,expectedStateSHA256);
}

async function observeProgress(read,plan,before,after,expectedStateSHA256){
  const {diagnoseTrackedOwnerProgress}=await import('./tracked-owner-persisted-readback.mjs');
  const {readInventoryPages}=await import('./session.mjs');
  // The persisted projection hash binds the original JSON key order.
  const context=structuredClone(validateContext(after ? after.context : before.context));
  const {gameId,profileId}=context;
  assert(gameId==='cyberpunk2077' && plan.gameId===gameId && plan.profileId===profileId,
    'TRACKED_READBACK_PROGRESS_CONTEXT');
  const health=async()=>{
    const h=await read('health',{});
    assert(h.inventoryPageVersion===1 && downloadIdentity.validInventoryCapabilities(h) && Object.keys(context).every(k=>same(h[k],context[k])),
      'TRACKED_READBACK_PROGRESS_CONTEXT');
    return h.inventoryMaxPageSize;
  };
  const observe=trackedSnapshotReader(read,context,before);
  const maximum=await health();
  const state=structuredClone(await observe());
  const stateSHA256=digest(JSON.stringify(state));
  if(after)assert(stateSHA256===after.stateSHA256,'TRACKED_READBACK_PROGRESS_CHANGED');
  else{
    assert(expectedStateSHA256===undefined || expectedStateSHA256===stateSHA256,'TRACKED_REMAINING_CURRENT_DRIFT');
    after={context,state,stateSHA256,deploymentManifestSHA256:plan.deploymentManifestSHA256};
  }
  let generationSHA256,total;
  const visible=await readInventoryPages(async(tool,args)=>{
    const page=structuredClone(await read(tool,args));
    if(args.offset===0)({generationSHA256,total}=page);
    return page;
  },gameId,'list_downloads',maximum);
  assert(digest(JSON.stringify(await observe()))===stateSHA256,'TRACKED_READBACK_PROGRESS_CHANGED');
  assert.equal(await health(),maximum,'TRACKED_READBACK_PROGRESS_CONTEXT');
  // The host cursor hashes pre-redaction names. Bind the exact private
  // operational projection separately, without retaining display names.
  const rows=visible.map(({id,state,gameId,nexusModId,nexusFileId,size,identityVerified,identityAmbiguous,installedModId})=>
    ({id,state,gameId,nexusModId,nexusFileId,size,identityVerified,identityAmbiguous,installedModId}));
  const projectionSHA256=digest(JSON.stringify([context,stateSHA256,generationSHA256,total,rows]));
  const packet={plan,before,after,inventoryPageSet:{context,stateSHA256,generationSHA256,total,rows,projectionSHA256}};
  return {packet,review:diagnoseTrackedOwnerProgress(packet),maximum};
}
