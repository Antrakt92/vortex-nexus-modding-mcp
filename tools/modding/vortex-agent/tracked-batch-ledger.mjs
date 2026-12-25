// The CLI and inspectTrackedBatchLedger read only the launch and its sibling
// records. The trusted disk SDKs below additionally use approved local roots
// and a separately verified Python interpreter.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {pathToFileURL} from 'node:url';
import {parseStrictJSON} from './strict-json.cjs';
import {matchesCustodyStop} from './tracked-owner-custody.mjs';
import {matchesRegistrationReceipt,observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {checkOwnerEvidencePlan,inspectRecoveryDisk,prepareStageTree,diagnoseTrackedOwnerProgress,inspectHeldPrefix,
  validIdentity} from './tracked-owner-persisted-readback.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {updateReviewLimit,verifyRetainedUpdateReview} from './tracked-prestart-review.mjs';
import {inputLoaderProjection,verifyInputLoaderReceipt} from './tracked-native-payload.mjs';
import {ownerKey} from './owner-context.mjs';

const check=(condition,reason='CHAIN')=>{if(!condition)throw Error('TRACKED_BATCH_'+reason);};
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const operation=id=>typeof id==='string' && /^op_[a-f0-9]{32}$/.test(id);
const relevant=/^(op_|command-|window-|renderer-ready\.|start-observed\.|update-review\.)/i;
const limit=2*1024*1024;

async function capture(root,update) {
  const stat=await fs.lstat(root,{bigint:true});
  check(stat.isDirectory() && !stat.isSymbolicLink() && path.relative(await fs.realpath(root),root)==='','ROOT');
  const files=(await fs.readdir(root)).filter(name=>relevant.test(name)).sort();
  check(files.length<=100,'COUNT');
  const records=new Map();
  let total=0;
  for(const name of files){
    if(name==='UPDATE-REVIEW.json'){
      check(update,'UNEXPECTED');
      records.set(name,await observeOrdinary(path.join(root,name),updateReviewLimit));
      continue;
    }
    check(/^(?:op_[a-f0-9]{32}\.(?:intent|held|dispatch-intent|renderer|custody-stop|registration|release-intent|released|archive-proof)|command-[0-7]|window-(?:intent|dispatched|lock-held)|renderer-ready|start-observed)\.json(?:\.ready)?$/.test(name),'UNEXPECTED');
    const data=await observeOrdinary(path.join(root,name),name.endsWith('.ready')?0:limit);
    check((total+=data.buffer.length)<=32*1024*1024,'SIZE');
    records.set(name,data);
  }
  const stamp=hash([String(stat.dev),String(stat.ino),String(stat.ctimeNs),
    [...records].map(([key,value])=>[key,value.generation,value.sha256])]);
  return {records,stamp,rootGeneration:[stat.dev,stat.ino,stat.birthtimeNs,stat.ctimeNs].join(':')};
}

function inspect(plan,launchSHA256,records,paths){
  const {sessionId,rows,profileId,stage}=plan;
  if(plan.schema===updateSchema){
    const review=records.get('UPDATE-REVIEW.json');
    check(review,'GAP');
    verifyRetainedUpdateReview(plan,review.buffer);
    records.delete('UPDATE-REVIEW.json');
  }
  check(plan.approved===true && plan.exclusiveWindow===true && plan.gameId==='cyberpunk2077'
    && [stage,plan.runtimeWorkspace].every(p=>typeof p==='string' && paths.isAbsolute(p)
      && (paths!==path.win32 || /^[a-z]:\\/i.test(p)) && paths.normalize(p)===p)
    && plan.appVersion==='2.12.0' && typeof profileId==='string' && profileId.length>0
    && typeof sessionId==='string' && /^[a-f0-9]{32}$/.test(sessionId)
    && Array.isArray(rows) && rows.length>=1 && rows.length<=8
    && rows.every(r=>sha(r.requestSHA256) && r.selection.profileId===profileId
      && Number.isSafeInteger(r.selection.nexusFileId) && r.selection.nexusFileId>0
      && Number.isSafeInteger(r.selection.nexusModId) && r.selection.nexusModId>0
      && typeof r.selection.downloadId==='string' && r.selection.downloadId.length>0)
    && [r=>r.requestSHA256,r=>r.selection.downloadId,r=>r.selection.nexusFileId,
      r=>ownerKey(r.selection.ownerId)].every(key=>new Set(rows.map(key)).size===rows.length),'PLAN');
  const take=name=>{
    const value=records.get(name);
    check(value,'GAP');
    records.delete(name);
    return name.endsWith('.ready')?{}:parseStrictJSON(value.buffer,{maxBytes:limit,maxTokens:500000});
  };
  const startSHA256=records.get('start-observed.json')?.sha256;
  const start=take('start-observed.json'), window=take('window-intent.json');
  check(start.sessionId===sessionId && start.launchSHA256===launchSHA256
    && window.schema==='tracked-owner-window-intent/1' && window.startSHA256===startSHA256
    && window.launchSHA256===launchSHA256 && window.sessionId===sessionId,'WINDOW');
  const lanes=paths.join(plan.runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  const ordinaryLock=paths.join(lanes,'mutation.lock');
  const dialogLock=paths.join(lanes,'native-dialog-control','mutation.lock');
  check(window.ordinaryLock===ordinaryLock && window.dialogLock===dialogLock
    && start.mainPid!==window.rendererPid
    && [start.mainPid,window.rendererPid].every(pid=>Number.isSafeInteger(pid) && pid>0)
    && [start.mainGeneration,window.rendererGeneration].every(g=>typeof g==='string' && /^\d{17,20}$/.test(g)),'HOST');
  // A command cannot predate the sealed renderer handshake, even when the
  // controller lost the final response and never wrote window-dispatched.
  if(records.has('window-dispatched.json') || records.has('renderer-ready.json') || records.has('renderer-ready.json.ready')
    || [...records.keys()].some(name=>name.startsWith('command-'))){
    check(records.has('renderer-ready.json') && records.has('renderer-ready.json.ready')
      && same(take('renderer-ready.json'),{sessionId,pid:window.rendererPid,count:rows.length}),'RENDERER');
    take('renderer-ready.json.ready');
  }
  const ids=new Map(),proofs=new Map(),operations=new Map(),results=[];
  for(const [name,data] of records){
    const proof=name.endsWith('.archive-proof.json');
    if(!proof && !name.endsWith('.intent.json'))continue;
    const intent=parseStrictJSON(data.buffer,{maxBytes:limit,maxTokens:500000});
    const map=proof?proofs:ids;
    check(operation(intent.operationId) && name===intent.operationId+(proof?'.archive-proof.json':'.intent.json')
      && !map.has(intent.requestSHA256),'INTENT');
    check(sha(intent.requestSHA256) && (!operations.has(intent.operationId)
      || operations.get(intent.operationId)===intent.requestSHA256),'OPERATION');
    operations.set(intent.operationId,intent.requestSHA256);
    map.set(intent.requestSHA256,intent.operationId);
  }
  const heldReceipts=[],parentPins=[],patchSources=new Set();
  let custodyStopSHA256;
  const member=i=>'member-'+String(i).padStart(4,'0');
  function trace({selection:s,requestSHA256,files,collectionInstallSpec},index){
    const operationId=ids.get(requestSHA256);
    const proofId=proofs.get(requestSHA256);
    if(proofId){
      const receipt=take(proofId+'.archive-proof.json');
      check(receipt.schema==='tracked-input-loader-projection/1' && receipt.launchSHA256===launchSHA256
        && (!operationId || operationId===proofId) && plan.schema==='tracked-owner-launch/1','PROJECTION');
      verifyInputLoaderReceipt(rows[index],receipt);
      if(!operationId)return 'archive_proof';
    }
    if(!operationId)return 'no_intent_observed';
    if(plan.schema==='tracked-owner-launch/1' && inputLoaderProjection(plan.appVersion,rows[index]))check(proofId,'PROJECTION');
    const prefix=operationId+'.', binding={operationId,requestSHA256};
    const intent=take(prefix+'intent.json');
    check(intent.schema==='tracked-owner-custody/1' && intent.destinationParent===stage && intent.ownerId===s.ownerId);
    if(plan.schema===updateSchema && collectionInstallSpec){
      // The compiler numbers only patched packages. UPDATE-REVIEW.json has
      // already bound their ordered files, including every postimage.
      const {sourceIdentity,parentIdentity}=intent;
      const patchIndex=patchSources.size;
      const sourceRoot=path.join(path.dirname(plan.patchedPayloadFile),'payload-'+patchIndex);
      check(intent.sourceRoot===sourceRoot && validIdentity(sourceIdentity) && validIdentity(parentIdentity)
        && !same(sourceIdentity,parentIdentity)
        && same(intent.files,files.map((f,i)=>({...f,sourceRelative:member(i)}))),'PATCH_CUSTODY');
      patchSources.add(sourceIdentity.volumeSerialNumber+':'+sourceIdentity.fileId);
      check(patchSources.size===patchIndex+1,'PATCH_CUSTODY');
    }else{
      const sorted=list=>list.map(({path,bytes,sha256})=>[path,bytes,sha256]).sort(([a],[b])=>a<b?-1:Number(a>b));
      check(intent.files.every((x,i)=>x.sourceRelative===member(i))
        && new Set(files.map(x=>x.path.toLowerCase())).size===files.length
        && same(sorted(intent.files),sorted(files)));
    }
    parentPins.push(intent.parentIdentity);
    const heldReceiptSHA256=records.get(prefix+'held.json')?.sha256;
    if(!heldReceiptSHA256)return 'custody_intent';
    const held=take(prefix+'held.json');
    check(held.operationId===operationId && same(intent.parentIdentity,held.destination?.parentIdentity));
    prepareStageTree(stage,rows[index],held);
    heldReceipts.push(held);
    const command='command-'+index+'.json';
    if(!records.has(command))return 'held';
    const expected={sessionId,index,...binding,heldReceiptSHA256};
    check(same(take(command),expected));
    if(!records.has(command+'.ready'))return 'command_unsealed';
    take(command+'.ready');
    if(!records.has(prefix+'dispatch-intent.json'))return 'command_sealed';
    check(same(take(prefix+'dispatch-intent.json'),expected));
    const nativeReceiptSHA256=records.get(prefix+'renderer.json')?.sha256;
    if(!nativeReceiptSHA256)return 'dispatch_intent';
    const {ownerId,nexusFileId}=s;
    const observed=take(prefix+'renderer.json');
    check(matchesRegistrationReceipt(observed,s,profileId,operationId,requestSHA256,heldReceiptSHA256));
    if(!records.has(prefix+'renderer.json.ready'))return 'renderer_unsealed';
    take(prefix+'renderer.json.ready');
    const registrationReceiptSHA256=records.get(prefix+'registration.json')?.sha256;
    if(!registrationReceiptSHA256){
      const name=prefix+'custody-stop.json';
      if(records.has(name)){
        custodyStopSHA256=records.get(name).sha256;
        // All three processes coexist at registration. A later stock restart can reuse a PID.
        const stop=take(name);
        check(plan.schema===updateSchema && matchesCustodyStop(stop,expected,nativeReceiptSHA256)
          && stop.workerPid<=0xffffffff && stop.workerPid!==start.mainPid && stop.workerPid!==window.rendererPid,'CUSTODY_STOP');
      }
      return 'renderer_sealed';
    }
    check(same(take(prefix+'registration.json'),{...binding,nativeReceiptSHA256,ownerId,
      disabled:true,archiveMarkerMatched:true}));
    if(!records.has(prefix+'release-intent.json'))return 'registration';
    const control={...binding,action:'release',registrationReceiptSHA256};
    check(same(take(prefix+'release-intent.json'),control));
    if(!records.has(prefix+'released.json'))return 'release_intent';
    const terminal=take(prefix+'released.json');
    check(same(terminal,{phase:'released',...control}));
    results.push({fileId:nexusFileId,operationId,terminal});
    return 'released';
  }
  let stopped=false;
  const items=rows.map((row,index)=>{
    const phase=trace(row,index);
    check(!stopped || phase==='no_intent_observed','ORDER');
    stopped=phase!=='released';
    return {index,nexusModId:row.selection.nexusModId,nexusFileId:row.selection.nexusFileId,
      phase,heldFileCount:heldReceipts[index]?.files.length??null};
  });
  let windowPhase='intent';
  if(records.has('window-lock-held.json')){
    const lock=take('window-lock-held.json');
    check(items.every(x=>x.phase==='no_intent_observed') && ['busy','uncertain'].includes(lock.ordinaryLane)
      && same(lock,{schema:'tracked-owner-window-lock-held/1',launchSHA256,sessionId,dialogLock,ordinaryLock,
        ordinaryLane:lock.ordinaryLane,dispatchAttempted:false,inspectBeforeRetry:true}),'LOCK');
    windowPhase='lock_held';
  }
  if(records.has('window-dispatched.json')){
    const dispatched=take('window-dispatched.json');
    check(!stopped && dispatched.schema==='tracked-owner-window-dispatched/1' && dispatched.launchSHA256===launchSHA256
      && dispatched.sessionId===sessionId && dispatched.persistenceVerified===false
      && dispatched.retainedMutationLock===ordinaryLock && dispatched.retainedDialogLock===dialogLock
      && same(dispatched.results,results),'DISPATCHED');
    windowPhase='dispatched';
  }
  check(records.size===0,'UNCONSUMED');
  return {heldReceipts,parentPins,items,windowPhase,custodyStopSHA256};
}

export async function inspectTrackedBatchLedger(file,launchSHA256,packet) {
  const {heldReceipts,report}=await readLedger(file,launchSHA256,packet);
  return {heldReceipts,report};
}

// Retain the exact read set for the private archive worker. Never include
// paths or raw journal generations in the ordinary CLI report.
export async function inspectTrackedArchiveLedger(file,launchSHA256){
  const {heldReceipts,report,journal}=await readLedger(file,launchSHA256,undefined,true);
  return {heldReceipts,report,journal};
}

async function verifyChain(root,plan,launchSHA256,closeReview,retainPins){
  checkOwnerEvidencePlan(plan,'TRACKED_BATCH_PLAN');
  const update=plan.schema===updateSchema;
  const {records,stamp}=await capture(root,update);
  if(closeReview){
    check(records.get('start-observed.json')?.sha256===closeReview.trackedOwnerStartSHA256
      && records.get('window-intent.json')?.sha256===closeReview.trackedOwnerWindowIntentSHA256
      && records.get('window-dispatched.json')?.sha256===closeReview.trackedOwnerWindowDispatchedSHA256,'REVIEW');
  }
  const chain=inspect(plan,launchSHA256,records,closeReview?path:path.win32);
  const last=await capture(root,update);
  check(last.stamp===stamp,'CHANGED');
  const journal=retainPins?{root,rootGeneration:last.rootGeneration,
    pins:[...last.records].map(([name,value])=>[path.join(root,name),value.sha256,value.generation])}:undefined;
  return {...chain,stamp,journal};
}

// Called only after the close controller has pinned the launch, review and both locks.
export async function verifyDispatchedChain(root,plan,review){
  const chain=await verifyChain(root,plan,review.trackedOwnerLaunchSHA256,review);
  check(chain.windowPhase==='dispatched','DISPATCHED');
}

async function readLedger(file,launchSHA256,packet,retainPins=false) {
  check(sha(launchSHA256) && path.isAbsolute(file) && path.resolve(file)===file
    && /^launch\.json$/i.test(path.basename(file)),'INPUT');
  const launch=await observeOrdinary(file,16*1024*1024);
  check(launch.sha256===launchSHA256,'PIN');
  const plan=parseStrictJSON(launch.buffer,{maxBytes:16*1024*1024,maxTokens:1000000});
  const root=path.dirname(file);
  const {heldReceipts,parentPins,items,windowPhase,stamp,custodyStopSHA256,journal}=
    await verifyChain(root,plan,launchSHA256,undefined,retainPins);
  const end=await observeOrdinary(file,16*1024*1024);
  check(end.generation===launch.generation && end.sha256===launchSHA256,'CHANGED');
  let progress;
  if(packet!==undefined){
    check(same(packet.plan,plan),'PLAN_CHANGED');
    progress=diagnoseTrackedOwnerProgress(packet);
    for(const item of items)item.projection=progress.items[item.index].projection;
  }
  return {heldReceipts,parentPins,journal,report:{status:'held',code:'TRACKED_BATCH_EVIDENCE_ONLY',launchSHA256,
    ledgerSHA256:stamp,windowPhase,items,...(custodyStopSHA256?{custodyStopSHA256}:{}),
    projectionSHA256:progress?.projectionSHA256??null,
    filesVerified:false,persistenceVerified:false,retryAllowed:false,settlementAllowed:false,nativeEffects:false}};
}

// SDK only. The caller must independently approve the exact plan including
// the pinned Python interpreter and staging root. Never run from a CLI packet.
export async function inspectHeldStaging(file,launchSHA256,approvedPlan,packet){
  return inspectDisk(file,launchSHA256,approvedPlan,packet,false);
}

// Same trusted boundary, additionally requires approved game and download roots.
export async function inspectBatchRecovery(file,launchSHA256,approvedPlan,packet,verifySnapshot){
  return inspectDisk(file,launchSHA256,approvedPlan,packet,true,verifySnapshot);
}

async function inspectDisk(file,launchSHA256,approvedPlan,packet,full,verifySnapshot){
  const plan=structuredClone(approvedPlan);
  const first=await readLedger(file,launchSHA256,packet);
  const launch=await observeOrdinary(file,16*1024*1024);
  check(launch.sha256===launchSHA256 && same(plan,parseStrictJSON(launch.buffer,
    {maxBytes:16*1024*1024,maxTokens:1000000})),'PLAN_CHANGED');
  const {heldReceipts,report}=first;
  check(full || heldReceipts.length>0,'NO_HELD');
  if(full && packet)check(same(plan.filesystemIds,packet.after.context.filesystemIds),'ROOTS');
  const observed=full?await inspectRecoveryDisk(plan,heldReceipts,first.parentPins):await inspectHeldPrefix({plan,heldReceipts});
  // Keep the disk generation check outside the final asynchronous host reads.
  if(verifySnapshot!==undefined)await verifySnapshot();
  const last=await readLedger(file,launchSHA256,packet);
  check(same(first,last),'CHANGED');
  if(full)await observed.recheck();
  return {...report,...(full?{diskGenerationSHA256:observed.diskGenerationSHA256,
    protectedDiskSHA256:observed.protectedDiskSHA256,
    originalArchivesVerified:plan.rows.length,absentDestinationsObserved:plan.rows.length-heldReceipts.length,
    deploymentManifestVerified:true}:{}),heldTreesVerified:observed.owners.length,
    heldFilesVerified:observed.owners.reduce((total,x)=>total+x.files,0),
    heldTreesSHA256:hash(observed.owners)};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    check(process.argv.length===4,'INPUT');
    const {report}=await inspectTrackedBatchLedger(process.argv[2],process.argv[3]);
    console.log(JSON.stringify(report));
    process.exitCode=2;
  }catch(error){
    const code=/^TRACKED_(BATCH|CLOSE|READBACK)_[A-Z_]+$/.test(error?.message)?error.message:'TRACKED_BATCH_INVALID';
    console.log(JSON.stringify({status:'held',code}));
    process.exitCode=1;
  }
}
