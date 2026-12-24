// Private, read-only SDK. This derives review inputs, never a launch or a retry.
import path from 'node:path';
import {inspectRetainedPayload,inspectRecoveryDisk} from './tracked-owner-persisted-readback.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';
import {bindRecoveryBaseline} from './tracked-recovery-capture.mjs';
import {bindZipReview} from './tracked-zip-review.mjs';
import {inspectTrackedOwnerWindow} from './tracked-owner-preflight.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_REMAINING_'+code);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const maxBytes=16*1024*1024;

// Only a contiguous released prefix, one quarantined pre-dispatch row and
// an untouched suffix match the existing partial settlement protocol.
export async function deriveRemainingReview(input){
  return (await settlement(input)).draft;
}

async function settlement(input){
  const {file,recovery,settled,launchSHA256,stockSHA256,quarantineSHA256,completeSHA256,requestIds}=structuredClone(input);
  const root=path.dirname(file);
  check([file,recovery,settled].every(p=>path.isAbsolute(p) && path.resolve(p)===p)
    && [launchSHA256,stockSHA256,quarantineSHA256,completeSHA256].every(sha),'SCOPE');
  const first=await inspectTrackedBatchLedger(file,launchSHA256);
  const {report,heldReceipts}=first;
  const count=heldReceipts.length-1;
  check(count>=1 && report.windowPhase==='intent' && report.items.every(({phase},i)=>
    phase===(i<count?'released':i===count?'command_sealed':'no_intent_observed')),'PHASE');
  const observed=new Map();
  async function bytes(dir,name,pin,limit=maxBytes){
    const target=path.join(dir,name);
    const data=await observeOrdinary(target,limit);
    check(sha(pin) && data.sha256===pin,'PIN');
    observed.set(target,[data.generation,pin,limit]);
    return data.buffer;
  }
  async function auxiliary(dir,name){
    const target=path.join(dir,name);
    const data=await observeOrdinary(target,16384);
    observed.set(target,[data.generation,data.sha256,16384]);
    return parseStrictJSON(data.buffer);
  }
  const json=async(dir,name,pin)=>parseStrictJSON(await bytes(dir,name,pin),{maxBytes,maxTokens:1000000});
  const plan=await json(root,'LAUNCH.json',launchSHA256);
  const {sessionId,rows}=plan;
  check(plan.schema==='tracked-owner-launch/1' && rows.every(r=>r.format==='zip'
    && typeof r.selection.fileName==='string' && /\.zip$/i.test(r.selection.fileName)
    && r.selection.fileName.slice(0,-4)===r.selection.ownerId),'FORMAT');
  const bound=x=>x.sessionId===sessionId && x.launchSHA256===launchSHA256;
  const baseline=await bytes(root,'baseline.json',plan.preflightSHA256,64*1024*1024);
  const before=bindRecoveryBaseline(plan,baseline,requestIds);
  const {planned}=parseStrictJSON(baseline,{maxBytes:64*1024*1024,maxTokens:2000000});
  const payloadBytes=await bytes(root,'PAYLOAD.json',planned[0].manifestSHA256);
  const originals=rows.map(({selection:s,archiveSHA256,format},i)=>({
    modId:s.nexusModId,fileId:s.nexusFileId,downloadId:s.downloadId,archiveFilename:s.fileName,
    format,bytes:s.size,sha256:archiveSHA256,manifestSHA256:planned[i].manifestSHA256,
    md5:s.md5,version:s.version,requestId:requestIds[i]}));
  const checked=bindZipReview(originals,payloadBytes);
  check(checked.every((row,i)=>same(row.files,rows[i].files)),'PAYLOAD');
  const payload=parseStrictJSON(payloadBytes,{maxBytes,maxTokens:1000000});
  const restore=path.join(recovery,'restore'), quarantine=path.join(recovery,'quarantine');
  const done=await json(settled,'COMPLETE.json',completeSHA256);
  const stock=await json(restore,'stock-start-observed.json',stockSHA256);
  const result=await json(quarantine,'RESULT.json',quarantineSHA256);
  const partial=await json(recovery,'partial.json',result.partialSHA256);
  const binding=await json(restore,'close-binding.json',stock.closeBindingSHA256);
  const close=await json(restore,'RESTART-CLOSE-RESULT.json',binding.closeResultSHA256);
  const start=await json(root,'start-observed.json',binding.startSHA256);
  const held=heldReceipts[count],fileId=rows[count].selection.nexusFileId;
  check([done,stock,result,partial,binding,start].every(bound) && done.partialRecovery===true
    && done.ordinaryLockArchived===true && done.dialogLockArchived===true && done.installedDisabled===count
    && done.unregisteredQuarantined===fileId,'SETTLEMENT');
  check(binding.schema==='tracked-owner-close-binding/1' && binding.role==='candidate-to-stock'
    && binding.windowSHA256===result.partialSHA256 && result.closeSHA256===binding.closeResultSHA256
    && close.mode==='reviewed-native-normal-close' && close.allVortexProcessesExited===true && close.forceUsed===false
    && close.priorMainPid===start.mainPid && close.priorMainCreationTime===start.mainGeneration
    && stock.schema==='tracked-owner-stock-start-observed/1' && stock.previousMainPid===start.mainPid
    && stock.previousMainGeneration===start.mainGeneration && /^[0-9]{17,20}$/.test(stock.mainGeneration)
    && BigInt(stock.mainGeneration)>BigInt(start.mainGeneration),'RESTART');
  const intent=await json(quarantine,'INTENT.json',result.intentSHA256);
  const {tree,held:original,schema,...common}=intent;
  check(schema==='tracked-quarantine-intent/1' && same(original,held)
    && same(result,{...common,schema:'tracked-quarantine-result/1',status:'quarantined',intentSHA256:result.intentSHA256,
      destinationVerified:true,sourceAbsent:true}) && result.operationId===held.operationId
    && result.nexusFileId===fileId && result.files===held.files.length
    && result.source===path.win32.join(plan.stage,held.destination.leaf)
    && result.destination===path.join(quarantine,'retained-'+held.operationId)
    && same(result.directoryIdentity,held.destination.directoryIdentity)
    && result.beforeSHA256===close.beforeNativeSHA256
    && result.heldSHA256===partial.hashes[held.operationId+'.held.json'],'QUARANTINE');
  const prior=await json(restore,'before-native.json',result.beforeSHA256);
  check(partial.schema==='tracked-owner-partial-reconciliation/1' && partial.heldUnregisteredFileId===fileId
    && partial.results.length===count && partial.results.every((x,i)=>x.fileId===rows[i].selection.nexusFileId
      && x.operationId===heldReceipts[i].operationId && x.terminal.phase==='released')
    && same(partial.undispatched,rows.slice(count+1).map(r=>r.selection.nexusFileId)),'PARTIAL');
  const names=['start-observed.json','window-intent.json','renderer-ready.json','renderer-ready.json.ready'];
  for(const [i,h] of heldReceipts.entries()){
    names.push('command-'+i+'.json','command-'+i+'.json.ready');
    const phases=['intent','held'];
    if(i<count)phases.push('dispatch-intent','renderer','renderer.json.ready','registration','release-intent','released');
    for(const phase of phases)names.push(h.operationId+'.'+phase+(phase.endsWith('.ready')?'':'.json'));
  }
  check(same(Object.keys(partial.hashes).sort(),names.sort()),'RECORDS');
  for(const name of names)await bytes(root,name,partial.hashes[name]);
  for(const lane of ['ordinary','native-dialog']){
    const ordinary=lane==='ordinary';
    const pin=ordinary?binding.lockSHA256:binding.dialogLockSHA256;
    const lock=await json(settled,lane+'.mutation.lock',pin);
    const archived=await auxiliary(settled,lane+'.result.json');
    const move=await auxiliary(settled,lane+'.intent.json');
    const destination=path.join(settled,lane+'.mutation.lock');
    const source=ordinary?partial.retainedMutationLock:partial.retainedDialogLock;
    check(source===path.win32.join(plan.runtimeWorkspace,'local-state','vortex-agent-build','receipts',
      ...(ordinary?[]:['native-dialog-control']),'mutation.lock')
      && move.schema==='tracked-owner-lock-archive-intent/1' && move.source===source
      && move.destination===destination && move.sessionId===sessionId && move.lane===lane
      && move.readbackSHA256===done.readbackSHA256 && move.deploymentSHA256===done.deploymentSHA256
      && move.sha256===pin && same(archived,{lane,sessionId,path:destination,sha256:pin,confirmed:true}),'LOCK_ARCHIVE');
    check(pin===(ordinary?stock.heldLockSHA256:stock.heldDialogLockSHA256)
      && bound(lock) && lock.schema==='tracked-owner-window-lock/1' && lock.ledger===root && lock.lane===lane,'LOCK');
  }
  const readback=await json(restore,'PERSISTED-READBACK.json',done.readbackSHA256);
  const deployed=await json(restore,'PROTECTED-DEPLOYMENT-READBACK.json',done.deploymentSHA256);
  const {snapshot,comparison:c,staging}=readback;
  const trees=heldReceipts.map(h=>({ownerId:h.destination.leaf,files:h.files.length,
    bytes:h.files.reduce((n,f)=>n+f.bytes,0),destinationIdentity:h.destination.directoryIdentity}));
  check(prior.snapshot.main.pid===start.mainPid && prior.snapshot.main.generation===start.mainGeneration
    && same(prior.snapshot.context,before.context) && prior.snapshot.stateSHA===snapshot.stateSHA
    && prior.snapshot.manifest===snapshot.manifest && same(prior.comparison,c)
    && prior.heldUnregisteredFileId===fileId && prior.staging.stagedPayloadsVerified===true
    && same(prior.staging.owners,trees),'BEFORE_CLOSE');
  check(readback.heldUnregisteredFileId===fileId && same(snapshot.context,before.context)
    && snapshot.main.pid===stock.mainPid && snapshot.main.generation===stock.mainGeneration
    && snapshot.main.exe===stock.stockExecutable && snapshot.manifest===plan.deploymentManifestSHA256
    && c.schema==='tracked-owner-persisted-readback/1' && c.profileId===plan.profileId && c.gameId===plan.gameId
    && c.beforeStateSHA256===before.stateSHA256 && c.afterStateSHA256===snapshot.stateSHA && sha(snapshot.stateSHA)
    && c.deploymentManifestSHA256===snapshot.manifest && c.profilesUnchanged===true
    && c.existingModsAndRulesUnchanged===true && c.otherDownloadsUnchanged===true
    && same(c.installed,rows.slice(0,count).map(({selection:{ownerId,downloadId,nexusModId,nexusFileId}})=>
      ({ownerId,downloadId,nexusModId,nexusFileId,enabled:false})))
    && staging.stagedPayloadsVerified===true && same(staging.owners,trees.slice(0,count)), 'READBACK');
  check(deployed.schema==='tracked-owner-protected-deployment/1' && deployed.profileId===plan.profileId
    && deployed.manifestSHA256===snapshot.manifest && deployed.hardlinkIdentityAndBytesMatch===true
    && deployed.newOwnersDeployed===false && deployed.files>0,'DEPLOYMENT');
  const protectedDisk=await json(root,'PROTECTED-DEPLOY-BASELINE.json',deployed.baselineSHA256);
  const files=Object.values(protectedDisk.files);
  check(protectedDisk.manifestSHA256===snapshot.manifest && !Array.isArray(protectedDisk.files)
    && files.length===deployed.files && files.every(f=>Number.isSafeInteger(f.bytes) && f.bytes>=0 && sha(f.sha256))
    && Number.isSafeInteger(deployed.bytes) && deployed.bytes===files.reduce((n,f)=>n+f.bytes,0),'DEPLOYMENT_TOTALS');
  for(const [target,[generation,pin,limit]] of observed){
    const now=await observeOrdinary(target,limit);
    check(now.generation===generation && now.sha256===pin,'CHANGED');
  }
  check(same(first,await inspectTrackedBatchLedger(file,launchSHA256)),'CHANGED');
  const payloadText=JSON.stringify({packages:payload.packages.slice(count)});
  const manifestSHA256=digest(payloadText);
  const packages=originals.slice(count).map(p=>({...p,manifestSHA256}));
  const draft={payloadText,packages,context:before.context,stateSHA256:snapshot.stateSHA,manifest:snapshot.manifest,
    generations:rows.slice(count).map(r=>r.archiveGenerationSHA256),excluded:count,quarantinedFileId:fileId,
    retryAllowed:false,approved:false,nativeEffects:false};
  if(before.state.localDownloadFingerprints){
    draft.localDownloadIds=before.state.localDownloadFingerprints.rows.map(row=>row.downloadId);
  }
  return {draft,plan,intent,quarantine,heldReceipts,parentPins:heldReceipts.map(h=>h.destination.parentIdentity),
    ledgerSHA256:report.ledgerSHA256};
}

export async function reviewRemainingBatch(read,input){
  check(typeof read==='function','CLIENT');
  const source=structuredClone(input);
  const initial=await settlement(source);
  const {draft,plan,intent,quarantine,heldReceipts,parentPins}=initial;
  check(same(source.approvedPlan,plan),'APPROVED_PLAN');
  const health=await read('health',{});
  check(health?.profileId===draft.context.profileId && health.gameId===draft.context.gameId,'PROFILE_CHANGED');
  check(Object.keys(draft.context).every(k=>same(health[k],draft.context[k])),'CONTEXT_CHANGED');
  const retained=await inspectRetainedPayload(plan,draft.excluded,quarantine,intent);
  const disk=await inspectRecoveryDisk(plan,heldReceipts.slice(0,draft.excluded),parentPins);
  const observation=await inspectTrackedOwnerWindow(draft.packages,draft.context.profileId,read,
    {reviewRoute:true,includeBaseline:true,payloadBytes:Buffer.from(draft.payloadText),localDownloadIds:draft.localDownloadIds});
  check(same(observation.context,draft.context) && observation.protectedStateSHA256===draft.stateSHA256
    && observation.deploymentManifestSHA256===draft.manifest
    && observation.planned.every((r,i)=>r.ownerId===draft.packages[i].archiveFilename.slice(0,-4)
      && r.archiveGenerationSHA256===draft.generations[i]),'CURRENT_DRIFT');
  check(same(initial,await settlement(source)),'CHANGED');
  await disk.recheck();
  await retained.recheck();
  return {draft,observation,diskReview:{originalArchivesVerified:plan.rows.length,
    releasedOwnersVerified:disk.owners.length,absentDestinationsObserved:draft.packages.length,
    diskGenerationSHA256:disk.diskGenerationSHA256,quarantinedFilesVerified:retained.files,
    quarantinedBytes:retained.bytes,nativeEffects:false,retryAllowed:false}};
}
