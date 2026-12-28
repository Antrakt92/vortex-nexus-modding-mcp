import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {retireReviewedDevs,validateDevPlan,devGroupRequest} from './dev-retirement-batch.mjs';
import {compareLocalDownloadFingerprints} from './tracked-download-reconciliation.mjs';
import {cleanUnusedReceipt,withAgentQueue} from './session.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Compare trusted MCP reads only. An initial cache must reproduce the exact
// previous digest, with separate evidence for the original ZIP and owner.
// Routine expiry refreshes use field fingerprints. Never settle an operation.
export function compareCleanupSnapshots(before,after,{inventory,verifiedLocal=[]}={}){
  const copy=structuredClone(after), refreshed=[];
  const old=new Map(before.raw.downloads.map(row=>[row.id,row]));
  for(const row of copy.raw.downloads){
    const previous=old.get(row.id);
    assert(previous,'DOWNLOAD_ADDED');
    if(previous.recordSHA256===row.recordSHA256)continue;
    if(!before.localDownloadFingerprints && !after.localDownloadFingerprints && inventory){
      assert(inventory.gameId===before.gameId && inventory.profileId===before.profileId);
      const owners=inventory.rows.filter(r=>r.downloadId===row.id);
      assert.equal(owners.length,1);
      const {initialCacheProof:proof,modId}=owners[0];
      const verified=verifiedLocal.filter(v=>v.downloadId===row.id && v.modId===modId);
      assert(verified.length===1 && verified[0].archiveVerified===true && verified[0].stagingVerified===true
        && verified[0].receiptVerified===true && verified[0].lookupVerified===true
        && verified[0].beforeSHA256===previous.recordSHA256 && verified[0].afterSHA256===row.recordSHA256);
      assert(before.raw.mods.some(m=>m.id===modId && m.archiveId===row.id));
      assert(proof && proof.recordSHA256===row.recordSHA256 && /^[a-f0-9]{64}$/.test(previous.recordSHA256)
        && [proof.initialSHA256,proof.unknownSHA256].includes(previous.recordSHA256),'UNREVIEWED_INITIAL_CACHE');
      refreshed.push({downloadId:row.id,beforeSHA256:previous.recordSHA256,afterSHA256:row.recordSHA256,
        changedFields:previous.recordSHA256===proof.initialSHA256?['modInfo.source','modInfo.meta']:['modInfo.meta']});
      row.recordSHA256=previous.recordSHA256;
      continue;
    }
    const change=compareLocalDownloadFingerprints({before,after,downloadId:row.id});
    assert(change.metadataOnly,'UNREVIEWED_METADATA');
    const index=before.localDownloadFingerprints.rows.findIndex(f=>f.downloadId===row.id);
    copy.localDownloadFingerprints.rows[index]=before.localDownloadFingerprints.rows[index];
    row.recordSHA256=previous.recordSHA256;
    refreshed.push(change);
  }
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
  const {gameId,profileId}=context;
  assert(devs.length<=200 && archives.length<=32 && devs.length+archives.length>0);
  const groups=devs.length?validateDevPlan(devs,8):[];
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
    for(const key of Object.keys(context))assert.deepEqual(d[key],context[key]);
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
    assert(result.status==='reviewed' && /^[a-f0-9]{64}$/.test(result.reviewSHA256));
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
    assert(result.status==='completed' && result.results.length===archives.length
      && result.results.every((r,i)=>r.status==='verified' && r.downloadId===archives[i].downloadId
        && r.requestId===archives[i].requestId),'CHECK_ARCHIVE_RECEIPTS');
    recycled=result.results;
  }
  const groups=devs.length?await retireReviewedDevs(devs,{call,record,verify,groupSize:8}):[];
  if(!devs.length)assert.equal(await verify([],null),context.manifestSHA256);
  return {recycled,groups,retired:groups.flatMap(g=>(g.modIds??[g.modId]).map(modId=>({
    modId,requestId:g.requestId,downloadId:devs.find(d=>d.modId===modId).downloadId,zipRetained:true})))};
}
