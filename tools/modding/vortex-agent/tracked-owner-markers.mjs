import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
import {validateContext} from './plan-contract.mjs';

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
  const {downloadId,nexusModId,nexusFileId,ownerId,size,fileName,md5}=row.selection;
  const {gameId,profileId}=context;
  assert.equal(row.selection.profileId,profileId);
  assert(hash(row.archiveGenerationSHA256) && hash(row.archiveSHA256));
  assert([nexusModId,nexusFileId,size].every(n=>Number.isSafeInteger(n) && n>0));
  assert([ownerId,downloadId,fileName].every(v=>typeof v==='string' && v.length>0));
  assert(typeof md5==='string' && /^[0-9a-f]{32}$/.test(md5));
  assert(['zip','rar4','rar5','7z'].includes(row.format));
  const rec=await read('reconcile_operation',{requestId});
  verifyDownloadReceipt(rec,context,requestId,{downloadId,size,sha256:row.archiveSHA256,nexusModId,nexusFileId});
  const proof=await read('read_tracked_nexus_original',{...context,downloadId,nexusModId,nexusFileId,size,sha256:row.archiveSHA256});
  assert(proof.archiveSha256Verified===true &&
    proof.archiveGenerationSHA256===row.archiveGenerationSHA256 &&
    proof.archiveFilenameSHA256===digest(fileName));
  assert(proof.gameId===gameId &&
    proof.profileId===profileId &&
    proof.nexusFileId===nexusFileId &&
    proof.nexusModId===nexusModId &&
    proof.downloadId===downloadId &&
    proof.sha256===row.archiveSHA256 &&
    proof.size===size &&
    proof.format===row.format &&
    proof.md5===md5);
  return {attempt:rec.attempt,completion:rec.completion,download:rec.download,proof};
}

// The list is only a positive marker witness. Full-pair uniqueness comes from
// reconciliation of each original download request, never from the capped list.
export async function readTrackedOwnerMarkers(read,plan,baseline,requestIds){
 const {gameId,profileId}=plan,context=validateContext(baseline.context);
 assert.equal(gameId,context.gameId);
 assert.equal(profileId,context.profileId);
 assert(Array.isArray(plan.rows) && plan.rows.length>=1 && plan.rows.length<=8);
 assert(Array.isArray(requestIds) && requestIds.length===plan.rows.length && unique(requestIds));
 assert(requestIds.every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id)));
 for(const key of ['downloadId','ownerId','nexusFileId']) assert(unique(plan.rows.map(r=>r.selection[key])));
 const scope={gameId,profileId};
 const snapshot=()=>read('read_collection_release_state',scope);
 const health=async()=>{
  const h=await read('health',{});
  assert(same(Object.fromEntries(Object.keys(context).map(k=>[k,h[k]])),context),
    'TRACKED_MARKER_CONTEXT_CHANGED');
  return h.inventoryPageVersion;
 };
 const pageVersion=await health();
 const inventory=await snapshot(),raw=inventory.raw;
 assert(inventory.gameId===gameId && inventory.profileId===profileId && inventory.nativeEffects===false,
   'TRACKED_MARKER_SNAPSHOT_SCOPE');
 assert.equal(raw.gameDownloads,baseline.state.raw.gameDownloads);
 assert.equal(raw.mods.length,baseline.state.raw.mods.length+plan.rows.length);
 const ids=raw.downloads.map(d=>d.id);
 assert(ids.every(id=>typeof id==='string' && id.length>0) && unique(ids));
 assert(same(ids.slice().sort(),baseline.state.raw.downloads.map(d=>d.id).sort()),
   'TRACKED_MARKER_INVENTORY_CHANGED');
 // Keep the legacy standalone reader independent of the paged client modules.
 // Once paging is advertised, a failed page must never trigger a prefix read.
 const list=pageVersion===1
   ? await (await import('./session.mjs')).readInventoryPages(read,gameId,'list_downloads')
   : await read('list_downloads',{gameId,limit:500});
 assert(Array.isArray(list) && list.length<=(pageVersion===1 ? 10000 : 500) && new Set(list.map(x=>x.id)).size===list.length);
 const states=new Map(raw.downloads.map(d=>[d.id,d.state]));
 assert(list.every(x=>states.has(x.id) && states.get(x.id)===x.state));
 const files=[];
 for(const [index,row] of plan.rows.entries()){
  const {downloadId,nexusModId,nexusFileId,ownerId,size}=row.selection;
  await verifyTrackedOriginal(read,context,row,requestIds[index]);
  const owners=raw.mods.filter(m=>m.id===ownerId || m.archiveId===downloadId ||
    (Number(m.attributes?.modId)===nexusModId && Number(m.attributes?.fileId)===nexusFileId));
  assert.equal(owners.length,1);
  const [owner]=owners;
  assert(owner.id===ownerId && owner.archiveId===downloadId && owner.state==='installed' &&
    owner.attributes?.modId===nexusModId && owner.attributes.fileId===nexusFileId,
    'TRACKED_MARKER_OWNER_CHANGED');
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
  files.push({nexusModId,nexusFileId,availability:x.state,duplicateCandidates:false,
    candidates:[{downloadId:x.id,state:x.state,size:x.size,installedModId:x.installedModId}]});
 }
 assert(same(await snapshot(),inventory),'TRACKED_MARKER_STATE_CHANGED');
 assert.equal(await health(),pageVersion,'TRACKED_MARKER_CONTEXT_CHANGED');
 return {status:'ok',observationComplete:true,errors:[],gameId,context,files,
   inventorySHA256:digest(JSON.stringify(inventory)),inventoryCount:ids.length,
   source:'release-state+reconcile_operation+tracked-original+installed-markers'};
}

// Diagnostic only. Use complete pages even when the expected owner is
// missing. Never infer absence from the older capped download listing.
export async function readTrackedOwnerProgress(read,{plan,before,after}) {
  const {diagnoseTrackedOwnerProgress}=await import('./tracked-owner-persisted-readback.mjs');
  const {readInventoryPages}=await import('./session.mjs');
  const context=structuredClone(validateContext(after.context));
  const {gameId,profileId}=context;
  assert(gameId==='cyberpunk2077' && plan.gameId===gameId && plan.profileId===profileId
    && same(before.context,context) && digest(JSON.stringify(after.state))===after.stateSHA256,
    'TRACKED_READBACK_PROGRESS_CONTEXT');
  const health=async()=>{
    const h=await read('health',{});
    assert(h.inventoryPageVersion===1 && Object.keys(context).every(k=>same(h[k],context[k])),
      'TRACKED_READBACK_PROGRESS_CONTEXT');
  };
  const snapshot=async()=>{
    const state=await read('read_collection_release_state',{gameId,profileId});
    assert(digest(JSON.stringify(state))===after.stateSHA256,'TRACKED_READBACK_PROGRESS_CHANGED');
  };
  await health();
  await snapshot();
  let generationSHA256,total;
  const visible=await readInventoryPages(async(tool,args)=>{
    const page=structuredClone(await read(tool,args));
    if(args.offset===0)({generationSHA256,total}=page);
    return page;
  },gameId,'list_downloads');
  await snapshot();
  await health();
  // The host cursor hashes pre-redaction names. Bind the exact private
  // operational projection separately, without retaining display names.
  const rows=visible.map(({id,state,gameId,nexusModId,nexusFileId,size,identityVerified,identityAmbiguous,installedModId})=>
    ({id,state,gameId,nexusModId,nexusFileId,size,identityVerified,identityAmbiguous,installedModId}));
  const stateSHA256=after.stateSHA256;
  const projectionSHA256=digest(JSON.stringify([context,stateSHA256,generationSHA256,total,rows]));
  const packet={plan,before,after,inventoryPageSet:{context,stateSHA256,generationSHA256,total,rows,projectionSHA256}};
  return {packet,review:diagnoseTrackedOwnerProgress(packet)};
}
