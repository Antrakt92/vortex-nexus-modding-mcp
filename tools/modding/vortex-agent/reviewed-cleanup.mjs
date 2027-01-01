import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {retireReviewedDevs,validateDevPlan,devGroupRequest,devContext} from './dev-retirement-batch.mjs';
import {compareLocalDownloadSelection,initialCacheFields} from './tracked-download-reconciliation.mjs';
import {cleanUnusedReceipt,withAgentQueue} from './session.mjs';
import {matchesCleanupReport} from './receipts.cjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Compare trusted MCP reads only. An initial cache must reproduce the exact
// previous digest, with separate evidence for the original ZIP and owner.
// Routine expiry refreshes use field fingerprints. Never settle an operation.
export function compareCleanupSnapshots(before,after,{inventory,verifiedLocal=[]}={}){
  const copy=structuredClone(after), refreshed=[];
  const old=new Map(before.raw.downloads.map(row=>[row.id,row]));
  assert(old.size===before.raw.downloads.length,'DUPLICATE_DOWNLOAD');
  const pending=new Map(verifiedLocal.map(row=>[row.downloadId,row]));
  assert(pending.size===verifiedLocal.length,'CACHE_EVIDENCE');
  const fingerprints=before.localDownloadFingerprints || after.localDownloadFingerprints;
  const selected=fingerprints?compareLocalDownloadSelection(before,after):null;
  const positions=new Map(before.localDownloadFingerprints?.rows.map((row,i)=>[row.downloadId,i]));
  for(const row of copy.raw.downloads){
    const previous=old.get(row.id);
    assert(previous && old.delete(row.id),'DOWNLOAD_ADDED_OR_DUPLICATED');
    if(previous.recordSHA256===row.recordSHA256)continue;
    if(!selected && inventory){
      assert(inventory.gameId===before.gameId && inventory.profileId===before.profileId);
      const owners=inventory.rows.filter(r=>r.downloadId===row.id);
      assert.equal(owners.length,1);
      const {initialCacheProof:proof,modId}=owners[0];
      const verified=pending.get(row.id);
      assert(verified?.modId===modId && pending.delete(row.id) && verified.archiveVerified===true
        && verified.stagingVerified===true && verified.receiptVerified===true && verified.lookupVerified===true
        && verified.beforeSHA256===previous.recordSHA256 && verified.afterSHA256===row.recordSHA256,'CACHE_EVIDENCE');
      const linked=before.raw.mods.filter(m=>m.archiveId===row.id);
      assert(linked.length===1 && linked[0].id===modId && linked[0].state==='installed'
        && linked[0].installationPath===modId,'CACHE_OWNER');
      refreshed.push({downloadId:row.id,beforeSHA256:previous.recordSHA256,afterSHA256:row.recordSHA256,
        changedFields:initialCacheFields(proof,previous.recordSHA256,row.recordSHA256)});
      row.recordSHA256=previous.recordSHA256;
      continue;
    }
    assert(selected,'UNREVIEWED_METADATA');
    const change=selected(row.id);
    assert(change.metadataOnly,'UNREVIEWED_METADATA');
    const index=positions.get(row.id);
    copy.localDownloadFingerprints.rows[index]=before.localDownloadFingerprints.rows[index];
    row.recordSHA256=previous.recordSHA256;
    refreshed.push(change);
  }
  assert(!pending.size,'CACHE_EVIDENCE');
  assert.equal(digest(copy),digest(before),'PROTECTED_STATE_CHANGED');
  return refreshed;
}

// Shortlist only. Human/project evidence must exclude source references and
// name the rollbacks before review. MD5 equality is only a duplicate hint.
export function shortlistCleanup(inventory,protectedIds=[]){
  const keep=new Set(protectedIds.map(id=>id.toLowerCase()));
  function classify(rows,status){
    return rows.map(row=>{
      const reasons=[...row.reasons];
      if([row.modId,row.downloadId].some(id=>id&&keep.has(id.toLowerCase())))reasons.push('PROTECTED_INPUT');
      return {...row,reasons,duplicateHint:row.sameMD5Count>1,
        reviewable:row.status===status && reasons.length===0};
    }).sort((a,b)=>Number(b.reviewable)-Number(a.reviewable)
      || Number(b.duplicateHint)-Number(a.duplicateHint) || (b.archiveBytes??0)-(a.archiveBytes??0));
  }
  return {owners:classify(inventory.rows,'needs_dev_review'),
    downloads:classify(inventory.archives,'needs_review'),families:inventory.families};
}

// No automatic target selection. Keep the two existing authority boundaries:
// unclaimed Nexus archives, and obsolete local installations with retained ZIPs.
export async function reviewCleanup(input,call){
  const {context,devs=[],archives=[],protectedIds=[]}=structuredClone(input);
  assert(devs.length<=200 && archives.length<=32 && devs.length+archives.length>0);
  const groups=devs.length?validateDevPlan(devs,8):[];
  if(groups.length)assert.deepEqual(context,devContext(groups[0][0]),'DEV_CONTEXT_MISMATCH');
  const {gameId,profileId}=context;
  const scope={gameId,profileId};
  const inv=await call('read_cleanup_inventory',scope);
  assert(inv.gameId===gameId && inv.profileId===profileId);
  const all=[...devs,...archives];
  for(const key of ['downloadId','requestId']){
    const ids=all.map(r=>r[key].toLowerCase());
    assert.equal(new Set(ids).size,ids.length);
  }
  const protect=new Set(protectedIds.map(id=>id.toLowerCase()));
  for(const item of all){
    assert(!protect.has(item.downloadId.toLowerCase()));
  }
  for(const d of devs){
    const row=inv.rows.find(r=>r.modId===d.modId);
    assert(row?.status==='needs_dev_review' && !row.reasons.length && row.downloadId===d.downloadId
      && row.archiveBytes===d.size && !protect.has(d.modId.toLowerCase()),'DEV_HELD');
  }
  for(const group of groups){
    const devReview=devGroupRequest(group);
    // Each group consumes exactly one request ID. Refuse prior attempts before recycling any ZIP.
    cleanUnusedReceipt(await call('reconcile_operation',{requestId:devReview.requestId}));
    const result=await call('read_cleanup_inventory',{...scope,devReview});
    assert(result.nativeEffects===false && result.verified===true
      && result.requestId===devReview.requestId,'DEV_PREFLIGHT_FAILED');
    assert.deepEqual(result.modIds,group.map(row=>row.modId));
  }
  let archiveReview=null;
  if(archives.length){
    for(const a of archives){
      const row=inv.archives.find(r=>r.downloadId===a.downloadId);
      assert(row?.status==='needs_review' && !row.reasons.length && row.nexusModId===a.nexusModId
        && row.nexusFileId===a.nexusFileId && row.archiveBytes===a.size,'ARCHIVE_HELD');
    }
    const result=await call('read_cleanup_batch',{context,targets:archives});
    assert(matchesCleanupReport(result,'read_cleanup_batch',archives),'ARCHIVE_PREFLIGHT_FAILED');
    if(result.status==='held'){
      const {stoppedAt,code}=result;
      const reason=/^[A-Z][A-Z_0-9]{1,149}$/.test(code)?code:'HELD';
      throw Object.assign(Error('ARCHIVE_PREFLIGHT_FAILED'),{stoppedAt,reason});
    }
    archiveReview=result.reviewSHA256;
  }
  const plan={context,devs,archives,protectedIds,archiveReview};
  return {plan,reviewSHA256:digest(plan)};
}

export async function applyReviewedCleanup(review,{call,record,verify,externalInputsAndRollbackExcluded}){
  assert(externalInputsAndRollbackExcluded===true);
  const {plan,reviewSHA256}=structuredClone(review);
  assert.equal(digest(plan),reviewSHA256);
  return withAgentQueue(call,'reviewed_cleanup',{targets:[...plan.archives,...plan.devs]},
    ()=>executeCleanup(plan,reviewSHA256,call,record,verify));
}

async function executeCleanup(plan,reviewSHA256,call,record,verify){
  const fresh=await reviewCleanup(plan,call);
  assert.equal(fresh.reviewSHA256,reviewSHA256);
  const {context,devs,archives,archiveReview}=plan;
  assert.equal(await verify([],null),context.manifestSHA256);
  await record('review',fresh);
  let recycled=[];
  if(archives.length){
    const args={context,targets:archives,reviewSHA256:archiveReview,externalInputsAndRollbackExcluded:true};
    await record('archive-intent',structuredClone(args));
    const result=await call('apply_cleanup_batch',args);
    await record('archive-result',structuredClone(result));
    assert(matchesCleanupReport(result,'apply_cleanup_batch',archives) && result.status==='completed'
      && result.results.every(r=>r.status==='verified'),'CHECK_ARCHIVE_RECEIPTS');
    recycled=result.results;
  }
  const groups=devs.length?await retireReviewedDevs(devs,{call,record,verify,groupSize:8}):[];
  if(!devs.length)assert.equal(await verify([],null),context.manifestSHA256);
  return {recycled,groups,retired:groups.flatMap(g=>(g.modIds??[g.modId]).map(modId=>({
    modId,requestId:g.requestId,downloadId:devs.find(d=>d.modId===modId).downloadId,zipRetained:true})))};
}
