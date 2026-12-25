// Trusted SDK only. Caller verifies the launch, roots, Python and exclusive
// quiescence. Never infer those approvals from a ledger or an MCP response.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {inspectBatchRecovery,inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';
import {groupedReviewReads} from './plan-contract.mjs';
import {readTrackedOwnerProgress,prepareTrackedOriginal,trackedSnapshotReader} from './tracked-owner-markers.mjs';
import {reviewContext} from './owner-context.mjs';
import {updateSchema} from './tracked-update-212.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_RECOVERY_'+code);};
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const maxBytes=64*1024*1024;

export function bindRecoveryBaseline(plan,bytes,requestIds){
  return inspectRecoveryBaseline(plan,bytes,requestIds).baseline;
}

export function inspectRecoveryBaseline(plan,bytes,requestIds){
  check(Buffer.isBuffer(bytes) && bytes.length<=maxBytes
    && createHash('sha256').update(bytes).digest('hex')===plan.preflightSHA256,'BASELINE_PIN');
  const doc=parseStrictJSON(bytes,{maxBytes,maxTokens:2000000});
  const before=doc.baseline;
  check(doc.schema==='tracked-side-by-side-window-observation/1' && doc.autoDeploy===false
    && doc.deploymentManifestSHA256===plan.deploymentManifestSHA256
    && before?.deploymentManifestSHA256===doc.deploymentManifestSHA256
    && doc.protectedStateSHA256===before.stateSHA256 && hash(before.state)===before.stateSHA256
    && same(doc.context,before.context) && same(before.context,{gameId:plan.gameId,profileId:plan.profileId,
      gamePath:plan.game,downloadPath:plan.downloads,stagingPath:plan.stage,filesystemIds:plan.filesystemIds}),'BASELINE');
  reviewContext(before.context,'TRACKED_RECOVERY_ROOTS');
  check(Array.isArray(requestIds) && requestIds.length===plan.rows.length
    && new Set(requestIds).size===requestIds.length
    && Array.from(requestIds).every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id))
    && (doc.routeReview===undefined || same(doc.routeReview?.requestIds,requestIds)),'REQUESTS');
  check(Array.isArray(doc.planned) && doc.planned.length===plan.rows.length && doc.planned.every((item,i)=>{
    const row=plan.rows[i],s=row.selection;
    return item.ownerId===s.ownerId && item.downloadId===s.downloadId
      && item.nexusModId===s.nexusModId && item.nexusFileId===s.nexusFileId
      && item.archiveName===s.fileName && item.archiveBytes===s.size
      && item.archiveSHA256===row.archiveSHA256 && item.archiveGenerationSHA256===row.archiveGenerationSHA256
      && item.occupied===false && item.expectedEnabled===false;
  }),'SELECTION');
  return doc;
}

// A matching disk hash alone cannot replace a tracked digest that was
// present at preflight, or the digest required by a patched install spec.
export function checkRecoveryOriginal(plan,before,index,proof){
  check(proof.nativeEffects===false && proof.installSupported===false,'ORIGINAL');
  if(plan.schema!==updateSchema)return;
  const row=plan.rows[index];
  const base=before.state.raw.downloads.find(item=>item.id===row.selection.downloadId);
  check(Array.isArray(base?.recordKeys) && ((!row.collectionInstallSpec && !base.recordKeys.includes('fileMD5'))
    || proof.trackedMD5Verified===true),'UNVERIFIED_MD5');
}

export async function captureBatchRecovery(read,{file,launchSHA256,approvedPlan,requestIds},{sealedOnly=false,verifySession}={}){
  const plan=structuredClone(approvedPlan),ids=structuredClone(requestIds);
  const initial=await inspectTrackedBatchLedger(file,launchSHA256);
  if(sealedOnly){
    // Validate the interrupted phase before any SDK read. The final ledger
    // check below binds this decision to the exact same receipt generations.
    const {windowPhase,items}=initial.report;
    const stopped=items.findIndex(item=>item.phase!=='released');
    check(plan.schema===updateSchema && windowPhase==='intent'
      && ['renderer_sealed','registration','release_intent'].includes(items[stopped]?.phase)
      && items.every((item,i)=>item.index===i && (i<=stopped || item.phase==='no_intent_observed')),'SEALED_PREFIX');
  }
  const launch=await observeOrdinary(file,16*1024*1024);
  check(launch.sha256===launchSHA256 && same(plan,parseStrictJSON(launch.buffer,
    {maxBytes:16*1024*1024,maxTokens:1000000})),'PLAN');
  const baseline=path.join(path.dirname(file),'baseline.json');
  const source=await observeOrdinary(baseline,maxBytes);
  const before=bindRecoveryBaseline(plan,source.buffer,ids);
  const {context}=before;
  const health=async()=>{
    const h=await read('health',{});
    check(h.inventoryPageVersion===1 && Object.keys(context).every(k=>same(h[k],context[k])),'CONTEXT');
    return h.inventoryMaxPageSize;
  };
  const maximum=await health();
  const snapshot=trackedSnapshotReader(read,context,before);
  const state=structuredClone(await snapshot());
  const manifest=path.join(plan.game,'vortex.deployment.json');
  const observed=await observeOrdinary(manifest,16*1024*1024);
  check(observed.sha256===plan.deploymentManifestSHA256,'MANIFEST');
  const after={context,state,stateSHA256:hash(state),deploymentManifestSHA256:observed.sha256};
  const {packet}=await readTrackedOwnerProgress(async(tool,args)=>{
    const value=await read(tool,args);
    if(tool==='health')check(value.inventoryMaxPageSize===maximum,'CONTEXT');
    return value;
  },{plan,before,after});
  const proofs=await groupedReviewReads(plan.rows,async(row,index)=>{
    let phase='SELECTION';
    const originalRead=async(tool,args)=>{
      if(tool==='reconcile_operation')phase='RECEIPT';
      const result=structuredClone(await read(tool,args));
      if(tool==='reconcile_operation' && result?.interlock!=null)phase='INTERLOCK';
      return result;
    };
    try{
      return await prepareTrackedOriginal(originalRead,context,row,ids[index]);
    }catch{throw Error('TRACKED_RECOVERY_'+phase+'_'+index);}
  },async(verify,index)=>{
    let data;
    try{data=await verify();}catch{throw Error('TRACKED_RECOVERY_ORIGINAL_'+index);}
    checkRecoveryOriginal(plan,before,index,data.proof);
    return hash(data);
  });
  const disk=await inspectBatchRecovery(file,launchSHA256,plan,packet,async()=>{
    check(hash(await snapshot())===after.stateSHA256,'STATE_CHANGED');
    check(await health()===maximum,'CONTEXT');
    // Keep the stock renderer check after all transport reads and before
    // the final disk and ledger checks, including still-empty destinations.
    if(verifySession)await verifySession();
    for(const [name,prior,limit] of [[manifest,observed,16*1024*1024],[baseline,source,maxBytes]]){
      const current=await observeOrdinary(name,limit);
      check(prior.sha256===current.sha256 && prior.generation===current.generation,'FILE_CHANGED');
    }
  });
  check(disk.ledgerSHA256===initial.report.ledgerSHA256,'LEDGER_CHANGED');
  return {packet,report:{...disk,planSHA256:hash(plan),preflightSHA256:source.sha256,beforeStateSHA256:before.stateSHA256,
    afterStateSHA256:after.stateSHA256,downloadEvidenceSHA256:proofs,downloadReceiptsVerified:proofs.length,
    items:disk.items.map(item=>({...item,destination:item.heldFileCount===null?'observed_absent':'verified_tree'}))}};
}
