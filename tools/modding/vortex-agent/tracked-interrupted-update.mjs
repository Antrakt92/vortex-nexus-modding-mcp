// Private read-only SDK. The caller owns normal close, authenticated host
// selection, physical deployment checks and the separate lock archive. This
// reader neither authorizes those effects nor completes the original window.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {isTrackedOwnerRuntime} from './tracked-owner-start.mjs';
import {inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';
import {checkArchivedLanes} from './tracked-switch-review.mjs';
import {checkTrackedSnapshots,checkTrackedDeployment} from './tracked-window-counts.mjs';
import {retainedUtcNs,updateReviewLimit} from './tracked-prestart-review.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {verifyReviewedUpdateWindow} from './tracked-update-materials.mjs';
import {prepareConfirmedRemainder} from './tracked-update-remainder.mjs';
import {beginCompiledReview,inspectPreparedWindow,prepareTrackedUpdate} from './tracked-update-plan.mjs';
import {captureSealedUpdatePrefix} from './tracked-remaining-review.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_INTERRUPTED_'+code);};
const sha=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const utc=s=>retainedUtcNs(s,'TRACKED_INTERRUPTED_TIME');
const fileTime=s=>(BigInt(s)-116444736000000000n)*100n;
const limits={approved:false,nativeEffects:false,retryAllowed:false,settlementAllowed:false};
const parse=(data,maxBytes)=>parseStrictJSON(data,{maxBytes,maxTokens:2000000,maxDepth:64});

async function absent(file){
  try{await fs.lstat(file);}
  catch(error){if(error.code==='ENOENT')return;throw error;}
  throw Error('TRACKED_INTERRUPTED_ACTIVE_LANE');
}

function checkReturn(plan,start,intent,proof,first){
  const {before,after,exit,stock,baseline,deployment}=proof;
  const {report,heldReceipts}=first;
  const count=heldReceipts.length;
  const prior=before.comparison,current=after.comparison;
  check(isTrackedOwnerRuntime(plan,start) && stock.stockExeSHA256===start.stockExeSHA256
    && stock.stockAppAsarSHA256===start.stockAppAsarSHA256 && path.isAbsolute(stock.stockExecutable)
    && path.resolve(stock.stockExecutable)===stock.stockExecutable && path.relative(plan.exe,stock.stockExecutable)!==''
    && stock.previousMainPid===start.mainPid && stock.previousMainGeneration===start.mainGeneration,'HOST');
  checkTrackedSnapshots(plan,before,after,start,stock);
  check(exit.mainPid===start.mainPid && exit.mainGeneration===start.mainGeneration
    && exit.exitCode===0 && exit.exitSignal===null && exit.forceUsed===false && same(exit.remainingPids,[])
    && fileTime(start.mainGeneration)<=fileTime(intent.rendererGeneration)
    && fileTime(intent.rendererGeneration)/1000000n<=utc(intent.atUTC)/1000000n
    && utc(intent.atUTC)<=utc(exit.cleanEndUTC)
    && utc(exit.cleanEndUTC)<=utc(exit.databaseClosedUTC) && utc(exit.databaseClosedUTC)<=utc(exit.observedAtUTC)
    && utc(exit.observedAtUTC)<fileTime(stock.mainGeneration) && fileTime(stock.mainGeneration)<=BigInt(Date.now())*1000000n,
  'EXIT');
  check(proof.custodyStopSHA256===report.custodyStopSHA256 && proof.ledgerSHA256===report.ledgerSHA256
    && sha(prior.prefixSHA256) && sha(prior.diskGenerationSHA256) && sha(current.diskGenerationSHA256)
    && prior.priorMatched===false && same(current,{...prior,priorMatched:true,diskGenerationSHA256:current.diskGenerationSHA256})
    && prior.schema==='tracked-sealed-update-observation/1' && prior.status==='held' && prior.phase==='renderer_sealed'
    && prior.registeredDisabled===count && prior.released===count-1 && prior.unobserved===plan.rows.length-count
    && prior.sessionId===plan.sessionId && prior.retryAllowed===false && prior.settlementAllowed===false,'OBSERVATIONS');
  const context={gameId:plan.gameId,profileId:plan.profileId,gamePath:plan.game,
    stagingPath:plan.stage,downloadPath:plan.downloads,filesystemIds:plan.filesystemIds};
  check(same(before.snapshot.context,context) && same(after.snapshot.context,context)
    && deployment.baselineSHA256===digest(baseline),'BINDING');
  checkTrackedDeployment(plan,deployment,baseline);
}

async function evidence(input){
  const {file,launchSHA256,approvedPlan:plan,returnSHA256,settledSHA256}=input;
  const archived=settledSHA256!==undefined;
  check(plan.schema===updateSchema && sha(returnSHA256) && (!archived||sha(settledSHA256)),'SCOPE');
  const first=await inspectTrackedBatchLedger(file,launchSHA256);
  const {report,heldReceipts}=first;
  const count=heldReceipts.length;
  check(report.windowPhase==='intent' && sha(report.custodyStopSHA256) && count>0
    && report.items.every(({phase},i)=>phase===(i<count-1?'released':i===count-1?'renderer_sealed':'no_intent_observed')),'PHASE');
  const root=path.dirname(file),seen=[];
  async function load(file,pin,max=16384){
    const data=await observeOrdinary(file,max);
    check(pin===undefined || (sha(pin) && data.sha256===pin),'PIN');
    seen.push([file,data.sha256,data.generation]);
    return {row:parse(data.buffer,max),generation:data.generation};
  }
  check(same((await load(file,launchSHA256,16*1024**2)).row,plan),'PLAN');
  const {sessionId}=plan;
  const base=path.join(plan.runtimeWorkspace,'local-state','vortex-agent-build');
  const dir=path.join(base,'tracked-owners-interrupted-'+sessionId);
  const {row:proof}=await load(path.join(dir,'RETURN.json'),returnSHA256,48*1024**2);
  check(proof.schema==='tracked-interrupted-return/1' && proof.sessionId===sessionId && proof.launchSHA256===launchSHA256
    && sha(proof.startSHA256) && sha(proof.windowIntentSHA256),'RETURN');
  const {row:start}=await load(path.join(root,'start-observed.json'),proof.startSHA256);
  const {row:intent}=await load(path.join(root,'window-intent.json'),proof.windowIntentSHA256);
  checkReturn(plan,start,intent,proof,first);
  const {stock,review,after,deployment}=proof;
  const readbackSHA256=digest(after),deploymentSHA256=digest(deployment);
  const window={retainedMutationLock:intent.ordinaryLock,retainedDialogLock:intent.dialogLock};
  for(const ordinary of [true,false]){
    const target=ordinary?intent.ordinaryLock:intent.dialogLock;
    const generation=ordinary?review.trackedOwnerOrdinaryLockGeneration:review.trackedOwnerDialogLockGeneration;
    const pin=ordinary?stock.heldLockSHA256:stock.heldDialogLockSHA256;
    check(sha(pin) && typeof generation==='string' && /^\d+:[1-9]\d*:[1-9]\d*:[1-9]\d*$/.test(generation),'LOCK_PIN');
    await absent(path.join(path.dirname(target),'unresolved.json'));
    if(archived)await absent(target);
    else{
      const lock=await load(target,pin);
      check(lock.generation===generation && same(lock.row,{schema:'tracked-owner-window-lock/1',
        sessionId,launchSHA256,ledger:root,lane:ordinary?'ordinary':'native-dialog'}),'LOCK');
    }
  }
  if(archived){
    const settled=path.join(base,'tracked-owners-settled-'+sessionId);
    const read=(name,pin)=>load(path.join(settled,name),pin);
    const {row:done}=await read('INTERRUPTED.json',settledSHA256);
    check(same(done,{schema:'tracked-interrupted-settlement/1',sessionId,launchSHA256,returnSHA256,
      readbackSHA256,deploymentSHA256,ordinaryLockArchived:true,dialogLockArchived:true,
      installedDisabled:count,released:count-1,windowCompleted:false}),'SETTLEMENT');
    await absent(path.join(settled,'COMPLETE.json'));
    await checkArchivedLanes({root,settled,read,sessionId,stock,review,window,launchSHA256,readbackSHA256,deploymentSHA256});
  }
  const {row:original}=await load(path.join(root,'UPDATE-REVIEW.json'),undefined,updateReviewLimit);
  check(same(original.sources.flatMap(s=>s.packages.map(p=>p.requestId)),input.requestIds),'REQUESTS');
  return {original,after,count,archived,readbackSHA256,deploymentSHA256,stamp:digest(seen),first};
}

// A matching worker exit by itself grants nothing. Re-open the full original
// batch on the independently verified stock host even for a four-row suffix.
export function reviewInterruptedUpdate(read,input){
  return review(read,input);
}

// In-memory controller entry. Only the original trusted launcher can supply
// the approved roots, interpreter and request IDs. No MCP request supplies a
// filename, a command or a replacement for the independent return evidence.
export async function reviewInterruptedSession(input,services){
  check(input && Object.keys(input).every(k=>['approvedPlan','file','launchSHA256','requestIds',
    'returnSHA256','settledSHA256','recompiled'].includes(k)),'SESSION_INPUT');
  services?.signal?.throwIfAborted();
  const source=structuredClone(input);
  const {stockSession}=await import('./tracked-stock-session.mjs');
  const session=stockSession(services);
  const {input:remaining,draft,observation,patchDownloadIds,...result}=await review(session.read,source,session);
  const {status}=result;
  const summary={...result,launchSHA256:source.launchSHA256,requestCount:source.requestIds.length,
    ...(source.settledSHA256?{settledSHA256:source.settledSHA256}:{})};
  if(status==='review_required'){
    const nextWindow={input:remaining,observation,draft};
    Object.assign(summary,{nextInputSHA256:digest(remaining),nextObservationSHA256:digest(observation),
      nextDraftSHA256:digest(draft)});
    return {status,summary,nextWindow};
  }
  return {status,summary,...(patchDownloadIds?{patchDownloadIds}:{})};
}

async function review(read,input,session){
  const source=structuredClone(input);
  session?.signal?.throwIfAborted();
  const {approvedPlan:plan,file,returnSHA256,recompiled}=source;
  const prior=await evidence(source);
  const {original,after,count,archived,readbackSHA256,deploymentSHA256}=prior;
  check(typeof read==='function' && (recompiled===undefined || archived && count<plan.rows.length),'INPUT');
  const before=await session?.checkSession(plan,after.snapshot);
  await verifyReviewedUpdateWindow(plan,path.dirname(file),session?.signal);
  const proposal=archived && count<plan.rows.length
    ?prepareConfirmedRemainder(original,plan.rows.slice(0,count).map(r=>r.selection.downloadId),recompiled):undefined;
  // The registration ledger covers the staged prefix and the empty suffix.
  // Keep the separate compiler inputs pinned through the last host reads,
  // including a newly compiled subset after a partially installed group.
  const compiled=[];
  if(plan.patchedPayloadFile){
    for(const input of recompiled?[original,proposal.input]:[original]){
      const {windows:[{patched}]}=prepareTrackedUpdate(input);
      compiled.push(await beginCompiledReview(patched,after.snapshot.context,{signal:session?.signal}));
    }
  }
  const verifySession=session && (()=>session.checkSession(plan,after.snapshot,before));
  const {packet,observation:current}=await captureSealedUpdatePrefix(read,source,after.comparison.prefixSHA256,
    proposal?.status==='review_required'?undefined:verifySession);
  check(same(current,{...after.comparison,diskGenerationSHA256:current.diskGenerationSHA256})
    && same(after.snapshot.context,packet.after.context) && same(after.snapshot.context,packet.before.context)
    && after.snapshot.inventoryCount===packet.after.state.raw.downloads.length,'STATE');
  const summary={returnSHA256,readbackSHA256,deploymentSHA256,registeredDisabled:count,released:count-1,
    remaining:plan.rows.length-count,...limits};
  let result={...summary,status:archived?'no_remaining_rows':'lock_review_required'};
  if(proposal){
    result={...proposal,...summary};
    if(proposal.status==='review_required'){
      const {observation,draft}=await inspectPreparedWindow(proposal.input,'all',read,
        {localDownloadIds:plan.updateLocalDownloadIds,signal:session?.signal});
      check(same(observation.context,packet.after.context) && same(observation.baseline.state,packet.after.state)
        && observation.deploymentPending===plan.deploymentPending && observation.protectedStateSHA256===current.afterStateSHA256
        && observation.deploymentManifestSHA256===plan.deploymentManifestSHA256
        && draft.rows.length===summary.remaining && draft.rows.every((row,i)=>{
          const previous=plan.rows[count+i];
          return row.selection.downloadId===previous.selection.downloadId && row.selection.ownerId===previous.selection.ownerId
            && row.archiveGenerationSHA256===previous.archiveGenerationSHA256
            && !plan.rows.some(r=>r.requestSHA256===row.requestSHA256);
        }),'SUFFIX');
      result={...result,observation,draft};
      const final=await captureSealedUpdatePrefix(read,source,current.prefixSHA256,verifySession);
      check(same(current,final.observation),'CHANGED');
    }
  }
  check(same(prior,await evidence(source)),'CHANGED');
  for(const review of compiled)await review.finish();
  session?.signal?.throwIfAborted();
  return result;
}
