// Private read-only SDK. The caller owns normal close, authenticated host
// selection, physical deployment checks and the separate lock archive. This
// reader neither authorizes those effects nor completes the original window.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {interruptedLog} from './tracked-persistence-ready.mjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {isTrackedOwnerRuntime} from './tracked-owner-start.mjs';
import {inspectTrackedArchiveLedger,inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';
import {checkArchivedLanes,checkIntentStartup} from './tracked-switch-review.mjs';
import {checkCandidateSnapshot,checkTrackedSnapshots,checkTrackedDeployment} from './tracked-window-counts.mjs';
import {retainedUtcNs,updateReviewLimit} from './tracked-prestart-review.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {verifyReviewedUpdateWindow} from './tracked-update-materials.mjs';
import {prepareConfirmedRemainder} from './tracked-update-remainder.mjs';
import {beginCompiledReview,inspectPreparedWindow,prepareTrackedUpdate} from './tracked-update-plan.mjs';
import {bindRecoveryBaseline} from './tracked-recovery-capture.mjs';
import {captureSealedUpdatePrefix,sealedObservation} from './tracked-remaining-review.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_INTERRUPTED_'+code);};
const sha=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const utc=s=>retainedUtcNs(s,'TRACKED_INTERRUPTED_TIME');
const fileTime=s=>(BigInt(s)-116444736000000000n)*100n;
const limits={approved:false,nativeEffects:false,retryAllowed:false,settlementAllowed:false};
const parse=(data,maxBytes)=>parseStrictJSON(data,{maxBytes,maxTokens:2000000,maxDepth:64});

async function absent(file,reason='ACTIVE_LANE'){
  try{await fs.lstat(file);}
  catch(error){if(error.code==='ENOENT')return;throw error;}
  throw Error('TRACKED_INTERRUPTED_'+reason);
}

function checkReturn(plan,start,intent,proof,first){
  const {before,after,exit,stock,baseline,deployment}=proof;
  const count=first.heldReceipts.length;
  const prior=before.comparison,current=after.comparison;
  check(stock.stockExeSHA256===start.stockExeSHA256
    && stock.stockAppAsarSHA256===start.stockAppAsarSHA256 && path.isAbsolute(stock.stockExecutable)
    && path.resolve(stock.stockExecutable)===stock.stockExecutable && path.relative(plan.exe,stock.stockExecutable)!==''
    && stock.previousMainPid===start.mainPid && stock.previousMainGeneration===start.mainGeneration,'HOST');
  checkTrackedSnapshots(plan,before,after,start,stock);
  check(exit.mainPid===start.mainPid && exit.mainGeneration===start.mainGeneration
    && exit.exitCode===0 && exit.exitSignal===null && exit.forceUsed===false && same(exit.remainingPids,[])
    && utc(intent.atUTC)<=utc(exit.cleanEndUTC)
    && utc(exit.cleanEndUTC)<=utc(exit.databaseClosedUTC) && utc(exit.databaseClosedUTC)<=utc(exit.observedAtUTC)
    && utc(exit.observedAtUTC)<fileTime(stock.mainGeneration) && fileTime(stock.mainGeneration)<=BigInt(Date.now())*1000000n,
  'EXIT');
  check(sha(prior.prefixSHA256) && sha(prior.diskGenerationSHA256) && sha(current.diskGenerationSHA256)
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

// Read only the original controller's fixed paths, including when a second
// read sees a different intent. Never follow a lock path from that record.
async function windowInputs(input,archived=false,transition=false){
  const {file,launchSHA256,approvedPlan:plan}=input;
  check(plan.schema===updateSchema,'SCOPE');
  const inspect=transition?inspectTrackedArchiveLedger:inspectTrackedBatchLedger;
  const first=await inspect(file,launchSHA256);
  const {report,heldReceipts}=first;
  const count=heldReceipts.length;
  check(report.windowPhase==='intent' && sha(report.custodyStopSHA256) && count>0
    && report.items.every(({phase},i)=>phase===(i<count-1?'released':i===count-1?'renderer_sealed':'no_intent_observed')),'PHASE');
  const root=path.dirname(file),seen=[];
  async function load(file,pin,max=16384){
    const data=await observeOrdinary(file,max);
    check(pin===undefined || (sha(pin) && data.sha256===pin),'PIN');
    seen.push([file,data.sha256,data.generation]);
    return {row:parse(data.buffer,max),generation:data.generation,sha256:data.sha256};
  }
  check(same((await load(file,launchSHA256,16*1024**2)).row,plan),'PLAN');
  const {sessionId}=plan;
  const base=path.join(plan.runtimeWorkspace,'local-state','vortex-agent-build');
  const dir=path.join(base,'tracked-owners-interrupted-'+sessionId);
  const settled=path.join(base,'tracked-owners-settled-'+sessionId);
  const receipts=path.join(base,'receipts');
  const startRecord=await load(path.join(root,'start-observed.json'));
  const intentRecord=await load(path.join(root,'window-intent.json'));
  const {row:start,sha256:startSHA256}=startRecord;
  const {row:intent,sha256:windowIntentSHA256}=intentRecord;
  check(intent.startSHA256===startSHA256 && intent.launchSHA256===launchSHA256 && start.launchSHA256===launchSHA256
    && start.sessionId===sessionId && intent.sessionId===sessionId && isTrackedOwnerRuntime(plan,start),'HOST');
  checkIntentStartup({start,intent,plan});
  check(fileTime(start.mainGeneration)<fileTime(intent.rendererGeneration)
    && fileTime(intent.rendererGeneration)<=utc(intent.atUTC),'RENDERER');
  const window={retainedMutationLock:path.join(receipts,'mutation.lock'),
    retainedDialogLock:path.join(receipts,'native-dialog-control','mutation.lock')};
  check(intent.ordinaryLock===window.retainedMutationLock && intent.dialogLock===window.retainedDialogLock,'LANES');
  const {row:original}=await load(path.join(root,'UPDATE-REVIEW.json'),undefined,updateReviewLimit);
  check(same(original.sources.flatMap(s=>s.packages.map(p=>p.requestId)),input.requestIds),'REQUESTS');
  const lockPins={},review={};
  if(!archived && !transition)await absent(settled,'ARCHIVE_STARTED');
  for(const ordinary of [true,false]){
    const target=ordinary?window.retainedMutationLock:window.retainedDialogLock;
    await absent(path.join(path.dirname(target),'unresolved.json'));
    if(transition)continue; // Both source and destination are inspected together below.
    if(archived)await absent(target);
    else{
      const lock=await load(target);
      check(same(lock.row,{schema:'tracked-owner-window-lock/1',sessionId,launchSHA256,
        ledger:root,lane:ordinary?'ordinary':'native-dialog'}),'LOCK');
      lockPins[ordinary?'heldLockSHA256':'heldDialogLockSHA256']=lock.sha256;
      review[ordinary?'trackedOwnerOrdinaryLockGeneration':'trackedOwnerDialogLockGeneration']=lock.generation;
    }
  }
  const header={sessionId,launchSHA256,startSHA256,windowIntentSHA256,
    custodyStopSHA256:report.custodyStopSHA256,ledgerSHA256:report.ledgerSHA256};
  return {root,first,count,original,load,seen,start,intent,window,settled,header,review,lockPins,
    returnFile:path.join(dir,'RETURN.json')};
}

function checkedCapture(plan,data,{snapshot,capture},prefix){
  const {packet,report,observation}=capture;
  const {header}=data;
  check(same(packet.plan,plan) && report.ledgerSHA256===header.ledgerSHA256
    && report.custodyStopSHA256===header.custodyStopSHA256 && report.launchSHA256===header.launchSHA256
    && report.preflightSHA256===plan.preflightSHA256 && same(packet.before,data.baseline)
    && same(snapshot.context,packet.after.context) && same(snapshot.context,packet.before.context)
    && snapshot.inventoryCount===packet.after.state.raw.downloads.length
    && same(sealedObservation(packet,report,prefix),observation),'CAPTURE');
  return {snapshot,comparison:observation};
}

// Keep the full captures with the launcher. Only compact verified snapshots
// go into RETURN.json. A digest alone is never permission to close a process.
export async function captureInterruptedCheckpoint(input,prior){
  const source=structuredClone(input),capture=structuredClone(prior);
  return (await openCheckpoint(source,capture)).checkpoint;
}

async function checkpointInputs(source){
  check(Object.keys(source).every(k=>['approvedPlan','file','launchSHA256','requestIds'].includes(k)),'INPUT');
  const data=await windowInputs(source);
  const {root,seen}=data;
  const plan=source.approvedPlan;
  const file=path.join(root,'baseline.json');
  const baseline=await observeOrdinary(file,64*1024**2);
  data.baseline=bindRecoveryBaseline(plan,baseline.buffer,source.requestIds);
  seen.push([file,baseline.sha256,baseline.generation]);
  await absent(data.returnFile,'RETURN_EXISTS');
  return data;
}

async function openCheckpoint(source,prior){
  const data=await checkpointInputs(source);
  const {start,header,count,seen}=data;
  const plan=source.approvedPlan;
  const before=checkedCapture(plan,data,prior);
  checkCandidateSnapshot(plan,before,start);
  check(before.comparison.phase==='renderer_sealed' && before.comparison.registeredDisabled===count,'BEFORE');
  return {data,before,checkpoint:digest({header,seen,before})};
}

// Read-only handoff for the original launch controller. Neither a capture
// nor a supplied exit receipt authorizes a close, startup or lock move.
async function observeInterruptedWindow(input,records,services,resume){
  check(process.platform==='win32' && Object.keys(services).every(k=>
    ['signal','observeHost','transport'].includes(k)),'INPUT');
  const source=structuredClone(input),physical=structuredClone(records);
  const {approvedPlan:plan}=source;
  const {signal,observeHost,transport}=services;
  signal?.throwIfAborted();
  const data=await checkpointInputs(source);
  const target=path.dirname(data.returnFile);
  await absent(target,'RETURN_EXISTS');
  const {start,intent,header,seen,baseline:{context}}=data;
  const {handoff,handoffSHA256,stock,exit}=resume??{};
  const logFile=path.join(data.root,'host-start.log');
  const observeLog=async prior=>{
    const log=await observeOrdinary(logFile,8*1024**2);
    check(log.generation.split(':').slice(0,3).join(':')===start.hostLogIdentity,'LOG');
    return interruptedLog(log.buffer,prior,intent.atUTC,exit);
  };
  let log,closed;
  if(resume){
    check(handoff?.schema==='tracked-interrupted-handoff/1' && digest(handoff)===handoffSHA256
      && handoff.checkpointSHA256===await captureInterruptedCheckpoint(source,handoff.prior),'HANDOFF');
    check(exit?.mainPid===start.mainPid && exit.mainGeneration===start.mainGeneration
      && exit.forceUsed===false && exit.exitCode===0 && exit.exitSignal===null && same(exit.remainingPids,[])
      && Object.keys(exit).length===7 && utc(exit.observedAtUTC)<fileTime(stock.mainGeneration)
      && fileTime(stock.mainGeneration)<=BigInt(Date.now())*1000000n,'EXIT');
    closed=await observeLog(handoff.log);
  }else log=await observeLog(intent.persistenceStartup);

  const {stockSession}=await import('./tracked-stock-session.mjs');
  const {captureInterruptedDeployment}=await import('./tracked-archive-observation.mjs');
  const session=stockSession({signal,transport,observeHost});
  const edge=await session.captureWindow(plan,context,start,resume?{process:stock}:{process:start,intent});
  const {baseline,deployment,recheck}=await captureInterruptedDeployment(plan,context,physical);
  if(resume)check(handoff.deploymentSHA256===digest(deployment),'PHYSICAL');
  await verifyReviewedUpdateWindow(plan,data.root,signal);
  const compiled=plan.patchedPayloadFile && await beginCompiledReview(
    prepareTrackedUpdate(data.original).windows[0].patched,context,{signal});
  const capture=await captureSealedUpdatePrefix(session.read,source,
    handoff?.prior.capture.observation.prefixSHA256,edge.finish);
  const sample={snapshot:edge.snapshot,capture};
  let result;
  if(!resume){
    const {checkpoint}=await openCheckpoint(source,sample);
    check(checkpoint===digest({header,seen,before:{snapshot:sample.snapshot,comparison:capture.observation}}),'CHANGED');
    const retained={schema:'tracked-interrupted-handoff/1',prior:sample,checkpointSHA256:checkpoint,
      deploymentSHA256:digest(deployment),log:await observeLog(log)};
    result={status:'candidate_observed',handoff:retained,handoffSHA256:digest(retained),...limits};
  }else{
    const {prior,checkpointSHA256}=handoff;
    const facts={prior,current:sample,exit:closed.exit,baseline,deployment,
      stockExeSHA256:start.stockExeSHA256,stockAppAsarSHA256:start.stockAppAsarSHA256};
    const draft=await prepareInterruptedReturn(source,checkpointSHA256,facts);
    check(same(await observeLog(handoff.log),closed),'LOG');
    result={status:'return_captured',workflow:{...source,returnReview:{checkpointSHA256,facts}},
      returnSHA256:draft.returnSHA256,...limits};
  }
  if(compiled)await compiled.finish();
  await recheck();
  await absent(target,'RETURN_EXISTS');
  signal?.throwIfAborted();
  return result;
}

export function captureInterruptedCandidate(input,records,services={}){
  return observeInterruptedWindow(input,records,services);
}

export async function captureInterruptedStock(input,records,resume,services={}){
  check(resume && Object.keys(resume).length===4 && ['handoff','handoffSHA256','stock','exit']
    .every(k=>Object.hasOwn(resume,k)),'INPUT');
  return observeInterruptedWindow(input,records,services,structuredClone(resume));
}

// The caller still owns the exit, stock binary and physical deployment
// checks. Bind their results without authorizing a close, write or move.
export async function prepareInterruptedReturn(input,checkpointSHA256,facts){
  const source=structuredClone(input);
  const {prior,current,exit,stockExeSHA256,stockAppAsarSHA256,baseline,deployment}=structuredClone(facts);
  const {data,before,checkpoint}=await openCheckpoint(source,prior);
  check(sha(checkpointSHA256) && checkpoint===checkpointSHA256,'CHECKPOINT');
  const {header,start,intent,first,lockPins,review}=data;
  const after=checkedCapture(source.approvedPlan,data,current,before.comparison.prefixSHA256);
  const {main}=after.snapshot;
  const stock={stockExecutable:main.exe,stockExeSHA256,stockAppAsarSHA256,
    previousMainPid:start.mainPid,previousMainGeneration:start.mainGeneration,
    mainPid:main.pid,mainGeneration:main.generation,mainCreationCim:main.creationCim,...lockPins};
  const proof={schema:'tracked-interrupted-return/1',...header,before,after,exit,stock,review,baseline,deployment};
  const bytes=Buffer.from(JSON.stringify(proof)+'\n');
  check(same(parse(bytes,48*1024**2),proof),'SERIALIZATION');
  checkReturn(source.approvedPlan,start,intent,proof,first);
  check((await openCheckpoint(source,prior)).checkpoint===checkpointSHA256,'CHANGED');
  return {status:'return_review_required',bytes,returnSHA256:createHash('sha256').update(bytes).digest('hex'),...limits};
}

// Read only the original interrupted ledger and fixed siblings in the
// operator-supplied runtime. The old host has gone and the remaining owners
// may now exist. Recheck the retained inventories, never replay the window.
export async function inspectSettledPrefix(locations,captures){
  const {file,runtime,launchSHA256,returnSHA256,bindingSHA256,settledSHA256}=locations;
  const retained=structuredClone(captures);
  const plan=retained?.candidate?.packet?.plan;
  check(process.platform==='win32' && [file,runtime].every(p=>typeof p==='string'
    && path.isAbsolute(p) && path.resolve(p)===p) && /^launch\.json$/i.test(path.basename(file))
    && plan?.runtimeWorkspace===runtime && plan.schema===updateSchema
    && [launchSHA256,returnSHA256,bindingSHA256,settledSHA256].every(sha)
    && same(Object.keys(retained).sort(),['candidate','stock']),'HISTORY_INPUT');
  const root=path.dirname(file);
  const review=await observeOrdinary(path.join(root,'UPDATE-REVIEW.json'),updateReviewLimit);
  const requestIds=parse(review.buffer,updateReviewLimit).sources.flatMap(s=>s.packages.map(p=>p.requestId));
  const source={file,launchSHA256,approvedPlan:plan,requestIds,returnSHA256};
  const inspect=async()=>{
    const result=await evidence(source,true,undefined,retained);
    const {progress,history,first,original,after,count,stamp}=result;
    const {binding}=progress;
    check(progress.settledSHA256===settledSHA256 && binding && digest(binding)===bindingSHA256
      && binding.sessionId===plan.sessionId && binding.launchSHA256===launchSHA256
      && binding.returnSHA256===returnSHA256 && binding.originalSHA256===progress.originalSHA256
      && sha(binding.controlsSHA256) && sha(binding.hostSHA256)
      && sha(binding.physicalSHA256) && binding.physicalSHA256===progress.baseline.physicalSHA256,'HISTORY_BINDING');
    return {...history,original,after,count,first,stamp,physicalSHA256:binding.physicalSHA256,
      deployment:progress.baseline.files,archiveId:progress.directoryId};
  };
  const initial=await inspect();
  return {...structuredClone(initial),plan:structuredClone(plan),afterState:structuredClone(retained.stock.packet.after),
    async revalidate(){check(same(initial,await inspect()),'CHANGED');}};
}

async function checkHistory(plan,data,proof,retained,at){
  const {root,seen,start,intent}=data;
  const before=checkedCapture(plan,data,{snapshot:proof.before.snapshot,capture:retained.candidate});
  const after=checkedCapture(plan,data,{snapshot:proof.after.snapshot,capture:retained.stock},before.comparison.prefixSHA256);
  check(same(before,proof.before) && same(after,proof.after)
    && same(retained.candidate.packet.after,retained.stock.packet.after),'HISTORY_CAPTURE');
  const log=await observeOrdinary(path.join(root,'host-start.log'),8*1024**2);
  check(log.generation.split(':',3).join(':')===start.hostLogIdentity,'LOG');
  const {exit}=interruptedLog(log.buffer,intent.persistenceStartup,intent.atUTC,proof.exit);
  check(same(exit,proof.exit),'LOG');
  seen.push([path.join(root,'host-start.log'),log.sha256,log.generation]);
  return {start,stock:proof.stock,at};
}

async function evidence(input,transition,draft,retained){
  const {launchSHA256,approvedPlan:plan,returnSHA256,settledSHA256}=input;
  let archived=settledSHA256!==undefined;
  check(sha(returnSHA256) && (!archived||sha(settledSHA256)),'SCOPE');
  const {sessionId}=plan;
  check(!transition || !archived,'INPUT');
  const data=await windowInputs(input,archived,transition);
  const {root,first,count,original,load,seen,start,intent,window,settled,header}=data;
  let proof;
  if(draft){
    check(transition && !archived && returnSHA256===draft.returnSHA256,'SCOPE');
    await absent(path.dirname(data.returnFile),'RETURN_EXISTS');
    await absent(settled,'ARCHIVE_STARTED');
    proof=parse(draft.bytes,48*1024**2);
  }else{
    proof=(await load(data.returnFile,returnSHA256,48*1024**2)).row;
  }
  check(proof.schema==='tracked-interrupted-return/1'
    && Object.keys(header).every(key=>header[key]===proof[key]),'RETURN');
  checkReturn(plan,start,intent,proof,first);
  const {stock,review,after,deployment}=proof;
  const readbackSHA256=digest(after),deploymentSHA256=digest(deployment);
  for(const ordinary of [true,false]){
    const generation=ordinary?review.trackedOwnerOrdinaryLockGeneration:review.trackedOwnerDialogLockGeneration;
    const pin=ordinary?stock.heldLockSHA256:stock.heldDialogLockSHA256;
    check(sha(pin) && typeof generation==='string' && /^\d+:[1-9]\d*:[1-9]\d*:[1-9]\d*$/.test(generation),'LOCK_PIN');
  }
  const terminal={schema:'tracked-interrupted-settlement/1',sessionId,launchSHA256,returnSHA256,
    readbackSHA256,deploymentSHA256,ordinaryLockArchived:true,dialogLockArchived:true,
    installedDisabled:count,released:count-1,windowCompleted:false};
  const context={root,settled,sessionId,stock,review,window,launchSHA256,readbackSHA256,deploymentSHA256};
  let progress,history;
  if(transition){
    const {inspectArchiveProgress}=await import('./tracked-archive-observation.mjs');
    const {journal}=first;
    const known=new Map(seen.map(pin=>[pin[0],pin]));
    for(const entry of journal.pins){
      if(known.has(entry[0]))check(same(known.get(entry[0]),entry),'CHANGED');
      else seen.push(entry);
    }
    const baseline=path.join(root,'baseline.json');
    const captured=await observeOrdinary(baseline,64*1024**2);
    check(captured.sha256===plan.preflightSHA256,'PIN');
    if(retained)data.baseline=bindRecoveryBaseline(plan,captured.buffer,input.requestIds);
    seen.push([baseline,captured.sha256,captured.generation]);
    const originalSHA256=digest([journal.rootGeneration,seen]);
    progress=await inspectArchiveProgress(context,proof,load,terminal);
    progress.journal={root,rootGeneration:journal.rootGeneration};
    progress.originalSHA256=originalSHA256;
    progress.pins=seen;
    archived=progress.settledSHA256!==undefined;
  }
  if(!archived && !transition){
    check(same(data.review,review) && stock.heldLockSHA256===data.lockPins.heldLockSHA256
      && stock.heldDialogLockSHA256===data.lockPins.heldDialogLockSHA256,'LOCK');
  }else if(archived){
    const read=(name,pin)=>load(path.join(settled,name),pin);
    const {row:done}=await read('INTERRUPTED.json',settledSHA256??progress.settledSHA256);
    check(same(done,progress?.terminal??terminal),'SETTLEMENT');
    if(!transition)await absent(path.join(settled,'BINDING.json'),'ARCHIVE_STARTED');
    await absent(path.join(settled,'COMPLETE.json'));
    const at=await checkArchivedLanes({...context,read});
    if(retained)history=await checkHistory(plan,data,proof,retained,at);
  }
  return {original,after,count,archived,readbackSHA256,deploymentSHA256,stamp:digest(seen),first,progress,history};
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
  return presentReview(source,await review(session.read,source,session));
}

function presentReview(source,{input:remaining,draft,observation,patchDownloadIds,...result}){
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

// The private controller can observe an in-progress archive, but cannot
// substitute a callback for verification of the deployed hardlinks.
export async function openInterruptedArchive(input,records,services={}){
  const {returnReview,...source}=structuredClone(input);
  const physical=structuredClone(records);
  let draft;
  if(returnReview!==undefined){
    check(returnReview && Object.keys(returnReview).every(k=>k==='checkpointSHA256'||k==='facts')
      && !Object.hasOwn(source,'returnSHA256') && !Object.hasOwn(source,'recompiled'),'SESSION_INPUT');
    draft=await prepareInterruptedReturn(source,returnReview.checkpointSHA256,returnReview.facts);
    source.returnSHA256=draft.returnSHA256;
  }
  const {bindingSHA256,signal,transport,observeHost}=services;
  check(Object.keys(source).every(k=>['approvedPlan','file','launchSHA256','requestIds','returnSHA256',
    'recompiled'].includes(k)),'SESSION_INPUT');
  const {stockSession}=await import('./tracked-stock-session.mjs');
  const {createArchiveGuard}=await import('./tracked-archive-observation.mjs');
  const session=stockSession({signal,transport,observeHost});
  const guard=createArchiveGuard(physical,bindingSHA256);
  return async()=>{
    const result=await review(session.read,source,session,guard.verifyPhysical,draft);
    if(draft){
      const {returnSHA256,...original}=source;
      const again=await prepareInterruptedReturn(original,returnReview.checkpointSHA256,returnReview.facts);
      check(again.returnSHA256===returnSHA256,'CHANGED');
    }
    const binding=await guard.verify(result.progress,result.host);
    signal?.throwIfAborted();
    return {...result,binding,returnBytes:draft && Buffer.from(draft.bytes)};
  };
}

async function review(read,input,session,verifyPhysical,draftReturn){
  const transition=verifyPhysical!==undefined;
  const source=structuredClone(input);
  session?.signal?.throwIfAborted();
  const {approvedPlan:plan,file,returnSHA256,recompiled}=source;
  const prior=await evidence(source,transition,draftReturn);
  const {original,after,count,archived,readbackSHA256,deploymentSHA256}=prior;
  check(typeof read==='function' && (recompiled===undefined || archived && count<plan.rows.length),'INPUT');
  const before=await session?.checkSession(plan,after.snapshot);
  // Long disk reads belong between the two independent session samples.
  if(transition)await verifyPhysical(prior.progress);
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
  check(same(prior,await evidence(source,transition,draftReturn)),'CHANGED');
  for(const review of compiled)await review.finish();
  session?.signal?.throwIfAborted();
  if(transition){
    const {progress,stamp}=prior;
    const complete=archived?presentReview({...source,settledSHA256:progress.settledSHA256},result):undefined;
    return {summary:complete?.summary??result,progress,host:before.host,stamp,complete};
  }
  return result;
}
