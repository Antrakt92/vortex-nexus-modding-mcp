// Private, read-only SDK. This derives review inputs, never a launch or a retry.
import path from 'node:path';
import {inspectRetainedPayload,inspectRecoveryDisk,updateOwnerRecordSHA256,
  checkUpdateBaseline,diagnoseTrackedOwnerProgress,inspectEnrichedOwner} from './tracked-owner-persisted-readback.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';
import {bindRecoveryBaseline,captureBatchRecovery,checkRecoveryOriginal} from './tracked-recovery-capture.mjs';
import {bindZipReview} from './tracked-zip-review.mjs';
import {checkTrackedObservation,inspectTrackedOwnerWindow,matchesPlannedOwners} from './tracked-owner-preflight.mjs';
import {captureTrackedOwnerProgress,prepareTrackedOriginal} from './tracked-owner-markers.mjs';
import {groupedReviewReads} from './plan-contract.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {checkTrackedDeployment,checkTrackedSnapshots} from './tracked-window-counts.mjs';
import {updateReviewLimit} from './tracked-prestart-review.mjs';
import {isTrackedOwnerRuntime} from './tracked-owner-start.mjs';
import {checkUpdateRoute,matchUpdateReview,verifyReviewedUpdateWindow} from './tracked-update-materials.mjs';
import {inspectPreparedWindow} from './tracked-update-plan.mjs';
import {prepareTrackedUpdateRemainder} from './tracked-update-remainder.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_REMAINING_'+code);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const maxBytes=16*1024*1024;

function updateSource(plan,baseline,raw,requestIds){
  const review=parseStrictJSON(raw,{maxBytes:updateReviewLimit,maxTokens:2000000,maxDepth:64});
  check(digest(JSON.stringify(review))===plan.updateReviewSHA256,'REVIEW');
  const window=matchUpdateReview(plan,review);
  const doc=parseStrictJSON(baseline,{maxBytes:64*1024**2,maxTokens:2000000});
  checkUpdateBaseline(plan,doc.baseline);
  checkTrackedObservation(doc.context,doc.baseline.state,doc);
  checkUpdateRoute(doc.routeReview,window);
  check(same(window.packages.map(p=>p.requestId),requestIds)
    && matchesPlannedOwners(doc,window.packages) && doc.deploymentPending===plan.deploymentPending
    && doc.approved===false && doc.liveTransportVerified===false,'REVIEW');
  return review;
}

async function legacySource(bytes,root,baseline,rows,requestIds){
  const {planned}=parseStrictJSON(baseline,{maxBytes:64*1024*1024,maxTokens:2000000});
  const payloadBytes=await bytes(root,'PAYLOAD.json',planned[0].manifestSHA256);
  const originals=rows.map(({selection:s,archiveSHA256,format},i)=>({
    modId:s.nexusModId,fileId:s.nexusFileId,downloadId:s.downloadId,archiveFilename:s.fileName,
    format,bytes:s.size,sha256:archiveSHA256,manifestSHA256:planned[i].manifestSHA256,
    md5:s.md5,version:s.version,requestId:requestIds[i]}));
  const checked=bindZipReview(originals,payloadBytes);
  check(checked.every((row,i)=>same(row.files,rows[i].files)),'PAYLOAD');
  return {originals,payload:parseStrictJSON(payloadBytes,{maxBytes,maxTokens:1000000})};
}

function releasedCount(report){
  const count=report.items.findIndex(item=>item.phase!=='released');
  check(count>=1 && report.windowPhase==='intent' && report.items.every(({index,phase},i)=>
    index===i && phase===(i<count?'released':i===count?'command_sealed':'no_intent_observed')),'PHASE');
  return count;
}

function prefixEvidence(plan,count,beforeStateSHA256,afterStateSHA256,inventoryRows){
  const installed=plan.rows.slice(0,count).map((row)=>{
    const {ownerId,downloadId,nexusModId,nexusFileId}=row.selection;
    return {ownerId,downloadId,nexusModId,nexusFileId,enabled:false,recordSHA256:updateOwnerRecordSHA256(row)};
  });
  return {schema:'tracked-update-prefix-readback/1',status:'held',sessionId:plan.sessionId,
    gameId:plan.gameId,profileId:plan.profileId,beforeStateSHA256,afterStateSHA256,inventoryRows,
    deploymentManifestSHA256:plan.deploymentManifestSHA256,installed,profilesUnchanged:true,
    existingModsAndRulesUnchanged:true,otherDownloadsUnchanged:true,selectedDownloadOpaqueFieldsVerified:false,
    deployedFilesVerified:false,nativeEffects:false,persistenceVerified:false,retryAllowed:false,settlementAllowed:false};
}

// The last renderer registration is sealed, but the worker's terminal
// receipt is missing. This is a separate observation, never a release.
export async function captureSealedUpdatePrefix(read,input,expectedPrefixSHA256,verifySession){
  check(expectedPrefixSHA256===undefined || sha(expectedPrefixSHA256),'PREFIX_PIN');
  const {packet,report}=await captureBatchRecovery(read,input,{sealedOnly:true,verifySession});
  return {packet,report,observation:sealedObservation(packet,report,expectedPrefixSHA256)};
}

// Recompute the observation from a retained, complete capture. This does
// not read the host or substitute for a fresh read of a returned session.
export function sealedObservation(packet,report,expectedPrefixSHA256){
  const {plan}=packet;
  const stopped=report.items.findIndex(item=>item.phase!=='released');
  const phase=report.items[stopped].phase;
  const count=stopped+1;
  const evidence=compareCapturedPrefix(packet,report,count,count);
  // A fresh capture validates every disk generation within its own read.
  // Across processes, compare all file generations and root identities.
  const {diskGenerationSHA256,...stable}=report;
  check(sha(stable.protectedDiskSHA256),'CAPTURE');
  const prefixSHA256=digest(JSON.stringify(stable));
  check(expectedPrefixSHA256===undefined || prefixSHA256===expectedPrefixSHA256,'PREFIX_CHANGED');
  return {...evidence,schema:'tracked-sealed-update-observation/1',
    phase,released:stopped,registeredDisabled:count,unobserved:plan.rows.length-count,
    prefixSHA256,diskGenerationSHA256,priorMatched:expectedPrefixSHA256!==undefined};
}

// Compare a full inventory packet against the original ledger. Never trim a
// launch to its released rows or issue a successful window readback for it.
export function compareTrackedUpdatePrefix(packet,report){
  const count=releasedCount(report);
  return compareCapturedPrefix(packet,report,count,count+1);
}

// One released owner, one pre-dispatch command and an untouched suffix.
// The strict diagnostic must fail specifically at the owner comparison.
// The alternative proof never changes the source packet or its projection.
export function compareEnrichedUpdatePrefix(packet,report,fingerprints){
  check(sha(report.protectedDiskSHA256),'ENRICHED_DISK');
  try{
    compareTrackedUpdatePrefix(packet,report);
    throw Error('TRACKED_REMAINING_NOT_ENRICHED');
  }catch(error){
    if(error.message!=='TRACKED_REMAINING_OWNER_PREFIX')throw error;
  }
  return enrichedPrefix(packet,report,diagnoseTrackedOwnerProgress(packet),fingerprints);
}

function enrichedPrefix(packet,report,review,fingerprints){
  const {plan,before,after,inventoryPageSet}=packet;
  check(plan.schema===updateSchema && releasedCount(report)===1 && sha(report.launchSHA256)
    && sha(report.ledgerSHA256)
    && same(before.state.localDownloadFingerprints,after.state.localDownloadFingerprints)
    && review.items.length===report.items.length && review.items.every((r,i)=>
      r.nexusModId===report.items[i].nexusModId && r.nexusFileId===report.items[i].nexusFileId
      && r.projection===(i===0?'conflict':'neither')),'ENRICHED_SCOPE');
  const metadata=inspectEnrichedOwner(packet,fingerprints);
  const strict=prefixEvidence(plan,1,before.stateSHA256,after.stateSHA256,review.pageRows);
  return {...strict,schema:'tracked-enriched-update-prefix/1',
    strictComparison:'TRACKED_REMAINING_OWNER_PREFIX',originalProjection:'conflict',
    launchSHA256:report.launchSHA256,ledgerSHA256:report.ledgerSHA256,
    inventorySHA256:digest(JSON.stringify(inventoryPageSet.rows)),
    requestSHA256:plan.rows[0].requestSHA256,installed:[{...strict.installed[0],...metadata}]};
}

function pinnedPrefix(pin,plan,report){
  if(pin===undefined)return;
  const {packet,report:original,fingerprints,comparisonSHA256}=pin;
  check(same(packet.plan,plan) && sha(original.protectedDiskSHA256)
    && original.launchSHA256===report.launchSHA256 && original.ledgerSHA256===report.ledgerSHA256,'ENRICHED_BINDING');
  const comparison=compareEnrichedUpdatePrefix(packet,original,fingerprints);
  check(sha(comparisonSHA256) && digest(JSON.stringify(comparison))===comparisonSHA256,'ENRICHED_PIN');
  return comparison;
}

async function sampleFields(read,plan){
  const {gameId,profileId}=plan;
  return structuredClone(await read('read_mod_record_fingerprints',{gameId,profileId,modIds:[plan.rows[0].selection.ownerId]}));
}

export async function captureEnrichedUpdatePrefix(read,input,pin,verifySession){
  const approved=structuredClone(input);
  const reference=structuredClone(pin);
  check(typeof verifySession==='function' && reference!==undefined,'ENRICHED_SESSION');
  const prior=pinnedPrefix(reference,approved.approvedPlan,reference.report);
  check(prior.launchSHA256===approved.launchSHA256,'ENRICHED_BINDING');
  const guard=async()=>{
    const result=await verifySession();
    check(result===undefined || result===true,'ENRICHED_SESSION');
  };
  await guard();
  const fingerprints=await sampleFields(read,approved.approvedPlan);
  const {packet,report}=await captureBatchRecovery(read,approved,{verifySession:async()=>{
    check(same(fingerprints,await sampleFields(read,approved.approvedPlan)),'ENRICHED_CHANGED');
    await guard();
  }});
  const comparison=compareEnrichedUpdatePrefix(packet,report,fingerprints);
  check(same(comparison,prior) && report.protectedDiskSHA256===reference.report.protectedDiskSHA256
    && report.heldTreesSHA256===reference.report.heldTreesSHA256,'ENRICHED_CHANGED');
  return {packet,report,fingerprints,comparison};
}

function compareCapturedPrefix(packet,report,count,heldCount){
  const {plan}=packet;
  check(plan.schema===updateSchema && report.status==='held' && report.nativeEffects===false
    && report.settlementAllowed===false && report.retryAllowed===false,'SCOPE');
  const review=diagnoseTrackedOwnerProgress(packet),size=plan.rows.length;
  check(report.code==='TRACKED_BATCH_EVIDENCE_ONLY' && report.persistenceVerified===false
    && report.filesVerified===false && !Object.hasOwn(report,'strictReadbackRefused')
    && report.planSHA256===review.planSHA256 && report.preflightSHA256===plan.preflightSHA256
    && report.beforeStateSHA256===review.beforeStateSHA256 && report.afterStateSHA256===review.afterStateSHA256
    && report.projectionSHA256===review.projectionSHA256 && report.downloadReceiptsVerified===size
    && Array.isArray(report.downloadEvidenceSHA256) && report.downloadEvidenceSHA256.length===size
    && Array.from(report.downloadEvidenceSHA256).every(sha) && report.originalArchivesVerified===size
    && report.deploymentManifestVerified===true && report.heldTreesVerified===heldCount
    && report.absentDestinationsObserved===size-heldCount
    && [report.ledgerSHA256,report.launchSHA256,report.heldTreesSHA256,report.diskGenerationSHA256].every(sha)
    && report.heldFilesVerified===plan.rows.slice(0,heldCount).reduce((n,row)=>n+row.files.length,0)
    && report.items.length===size && report.items.every((item,i)=>item.projection===review.items[i].projection
      && item.heldFileCount===(i<heldCount?plan.rows[i].files.length:null)
      && item.destination===(i<heldCount?'verified_tree':'observed_absent')),'CAPTURE');
  return comparePrefix(packet,report,review,count);
}

function comparePrefix({plan,before,after},report,review,count){
  check(same(before.state.localDownloadFingerprints,after.state.localDownloadFingerprints),'FINGERPRINT');
  check(review.items.length===report.items.length && review.items.every(({nexusModId,nexusFileId,projection},i)=>
    nexusModId===report.items[i].nexusModId && nexusFileId===report.items[i].nexusFileId
    && projection===(i<count?'both':'neither')),'OWNER_PREFIX');
  return prefixEvidence(plan,count,before.stateSHA256,after.stateSHA256,review.pageRows);
}

// Only a contiguous released prefix, one quarantined pre-dispatch row and
// an untouched suffix match the existing partial settlement protocol.
export async function deriveRemainingReview(input){
  return (await settlement(input)).draft;
}

async function settlement(input){
  const {file,recovery,settled,launchSHA256,stockSHA256,quarantineSHA256,completeSHA256,requestIds,recompiled,enrichedPrefix:pin}=structuredClone(input);
  const root=path.dirname(file);
  check([file,recovery,settled].every(p=>path.isAbsolute(p) && path.resolve(p)===p)
    && [launchSHA256,stockSHA256,quarantineSHA256,completeSHA256].every(sha),'SCOPE');
  const first=await inspectTrackedBatchLedger(file,launchSHA256);
  const {report,heldReceipts}=first;
  const count=releasedCount(report);
  check(heldReceipts.length===count+1,'PHASE');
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
  const update=plan.schema===updateSchema;
  const qualified=pinnedPrefix(pin,plan,report);
  check(update || plan.schema==='tracked-owner-launch/1' && recompiled===undefined && rows.every(r=>r.format==='zip'
    && typeof r.selection.fileName==='string' && /\.zip$/i.test(r.selection.fileName)
    && r.selection.fileName.slice(0,-4)===r.selection.ownerId),'FORMAT');
  const bound=x=>x.sessionId===sessionId && x.launchSHA256===launchSHA256;
  const baseline=await bytes(root,'baseline.json',plan.preflightSHA256,64*1024*1024);
  const before=bindRecoveryBaseline(plan,baseline,requestIds);
  let review,legacy;
  if(update){
    const target=path.join(root,'UPDATE-REVIEW.json');
    const data=await observeOrdinary(target,updateReviewLimit);
    observed.set(target,[data.generation,data.sha256,updateReviewLimit]);
    review=updateSource(plan,baseline,data.buffer,requestIds);
  }else legacy=await legacySource(bytes,root,baseline,rows,requestIds);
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
  if(update)check(isTrackedOwnerRuntime(plan,start) && stock.approved===false && stock.persistenceVerified===false
    && plan.exe!==stock.stockExecutable && sha(start.retainedBundleSHA256),'HOST');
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
  if(update){
    const ready=await json(root,'renderer-ready.json',partial.hashes['renderer-ready.json']);
    const window=await json(root,'window-intent.json',partial.hashes['window-intent.json']);
    check(same(ready,{sessionId,pid:window.rendererPid,count:rows.length})
      && window.startSHA256===binding.startSHA256,'RENDERER');
  }
  for(const row of partial.results){
    const name=row.operationId+'.released.json';
    check(same(row.terminal,await json(root,name,partial.hashes[name])),'PARTIAL_TERMINAL');
  }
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
    && prior.heldUnregisteredFileId===fileId && (update || prior.staging.stagedPayloadsVerified===true)
    && same(prior.staging.owners,trees),'BEFORE_CLOSE');
  if(update){
    checkTrackedSnapshots(plan,prior,readback,start,stock);
    const {inventoryRows}=readback;
    check(snapshot.inventoryCount===before.state.raw.downloads.length
      && Number.isSafeInteger(inventoryRows) && inventoryRows>=Math.max(rows.length,before.state.raw.gameDownloads)
      && inventoryRows<=snapshot.inventoryCount
      && c.beforeStateSHA256===before.stateSHA256 && c.inventoryRows===inventoryRows
      && same(c,qualified??prefixEvidence(plan,count,before.stateSHA256,snapshot.stateSHA,inventoryRows))
      && same(prior.staging,{owners:trees}) && same(staging,{owners:trees.slice(0,count)})
      && !Object.hasOwn(readback,'strictReadbackRefused') && !Object.hasOwn(prior,'strictReadbackRefused'),
    'PREFIX_READBACK');
  }
  check(readback.heldUnregisteredFileId===fileId && same(snapshot.context,before.context)
    && snapshot.main.pid===stock.mainPid && snapshot.main.generation===stock.mainGeneration
    && snapshot.main.exe===stock.stockExecutable && snapshot.manifest===plan.deploymentManifestSHA256
    && sha(snapshot.stateSHA) && (update || staging.stagedPayloadsVerified===true)
    && same(staging.owners,trees.slice(0,count)),'READBACK');
  if(!update)check(c.schema==='tracked-owner-persisted-readback/1' && c.profileId===plan.profileId && c.gameId===plan.gameId
    && c.beforeStateSHA256===before.stateSHA256 && c.afterStateSHA256===snapshot.stateSHA && sha(snapshot.stateSHA)
    && c.deploymentManifestSHA256===snapshot.manifest && c.profilesUnchanged===true
    && c.existingModsAndRulesUnchanged===true && c.otherDownloadsUnchanged===true
    && same(c.installed,rows.slice(0,count).map(({selection:{ownerId,downloadId,nexusModId,nexusFileId}})=>
      ({ownerId,downloadId,nexusModId,nexusFileId,enabled:false}))), 'READBACK');
  check(deployed.schema==='tracked-owner-protected-deployment/1' && deployed.profileId===plan.profileId
    && deployed.manifestSHA256===snapshot.manifest && deployed.hardlinkIdentityAndBytesMatch===true
    && deployed.newOwnersDeployed===false && deployed.files>0,'DEPLOYMENT');
  const protectedDisk=await json(root,'PROTECTED-DEPLOY-BASELINE.json',deployed.baselineSHA256);
  if(update)checkTrackedDeployment(plan,deployed,protectedDisk);
  const files=Object.values(protectedDisk.files);
  check(protectedDisk.manifestSHA256===snapshot.manifest && !Array.isArray(protectedDisk.files)
    && files.length===deployed.files && files.every(f=>Number.isSafeInteger(f.bytes) && f.bytes>=0 && sha(f.sha256))
    && Number.isSafeInteger(deployed.bytes) && deployed.bytes===files.reduce((n,f)=>n+f.bytes,0),'DEPLOYMENT_TOTALS');
  for(const [target,[generation,pin,limit]] of observed){
    const now=await observeOrdinary(target,limit);
    check(now.generation===generation && now.sha256===pin,'CHANGED');
  }
  check(same(first,await inspectTrackedBatchLedger(file,launchSHA256)),'CHANGED');
  let proposal;
  if(update){
    proposal=prepareTrackedUpdateRemainder(review,{released:rows.slice(0,count).map(r=>r.selection.downloadId),recompiled});
    if(proposal.input)proposal.packages=proposal.input.sources.flatMap(s=>s.packages);
  }else{
    const payloadText=JSON.stringify({packages:legacy.payload.packages.slice(count)});
    const manifestSHA256=digest(payloadText);
    proposal={payloadText,packages:legacy.originals.slice(count).map(p=>({...p,manifestSHA256}))};
  }
  const draft={...proposal,context:before.context,stateSHA256:snapshot.stateSHA,manifest:snapshot.manifest,
    generations:rows.slice(count).map(r=>r.archiveGenerationSHA256),excluded:count,quarantinedFileId:fileId,
    retryAllowed:false,approved:false,nativeEffects:false};
  if(before.state.localDownloadFingerprints){
    draft.localDownloadIds=before.state.localDownloadFingerprints.rows.map(row=>row.downloadId);
  }
  return {draft,plan,intent,quarantine,heldReceipts,...(update?{before,report,comparison:c}:{}),
    parentPins:heldReceipts.map(h=>h.destination.parentIdentity),
    ledgerSHA256:report.ledgerSHA256};
}

// Trusted SDK. Use only after an independently verified normal close, retained
// move and stock start. A post-move observation is not settlement or permission
// to archive locks. Never reclassify the sealed command as a released owner.
export async function captureQuarantinedUpdatePrefix(read,input){
  const {file,launchSHA256,approvedPlan:plan,requestIds,quarantine,approvedIntent:intent,enrichedPrefix:pin}=structuredClone(input);
  const first=await inspectTrackedBatchLedger(file,launchSHA256);
  const {report,heldReceipts}=first;
  const count=releasedCount(report);
  const launch=await observeOrdinary(file,maxBytes);
  check(launch.sha256===launchSHA256 && plan.schema===updateSchema
    && same(plan,parseStrictJSON(launch.buffer,{maxBytes,maxTokens:1000000}))
    && intent.schema==='tracked-quarantine-intent/1' && intent.sessionId===plan.sessionId
    && intent.launchSHA256===launchSHA256 && same(intent.held,heldReceipts[count])
    && intent.operationId===intent.held.operationId && intent.nexusFileId===plan.rows[count].selection.nexusFileId,
  'PREFIX_SCOPE');
  const root=path.dirname(file);
  const baseline=await observeOrdinary(path.join(root,'baseline.json'),64*1024*1024);
  const before=bindRecoveryBaseline(plan,baseline.buffer,requestIds);
  checkUpdateBaseline(plan,before);
  const retained=await inspectRetainedPayload(plan,count,quarantine,intent);
  const disk=await inspectRecoveryDisk(plan,heldReceipts.slice(0,count),heldReceipts.map(h=>h.destination.parentIdentity));
  const prior=pinnedPrefix(pin,plan,report);
  const result=await readPrefixState(read,plan,before,report,requestIds,plan.rows.length,prior?.afterStateSHA256,prior);
  check(same(first,await inspectTrackedBatchLedger(file,launchSHA256)),'CHANGED');
  await disk.recheck();
  await retained.recheck();
  return {comparison:result.comparison,staging:{owners:disk.owners},inventoryRows:result.inventoryRows,
    heldUnregisteredFileId:intent.nexusFileId};
}

async function readPrefixState(read,plan,before,report,requestIds,verifyRows,expectedState,prior){
  const count=releasedCount(report);
  check(verifyRows===count || verifyRows===plan.rows.length,'PREFIX_SCOPE');
  await groupedReviewReads(plan.rows.slice(0,verifyRows),
    (row,i)=>prepareTrackedOriginal(read,before.context,row,requestIds[i]),
    async(verify,i)=>checkRecoveryOriginal(plan,before,i,(await verify()).proof));
  const fingerprints=prior && await sampleFields(read,plan);
  const {packet,review}=await captureTrackedOwnerProgress(read,{plan,before,expectedStateSHA256:expectedState});
  const {state}=packet.after;
  if(prior){
    check(same(fingerprints,await sampleFields(read,plan)),'ENRICHED_CHANGED');
    const comparison=enrichedPrefix(packet,report,review,fingerprints);
    check(same(comparison,prior),'ENRICHED_CHANGED');
    return {state,comparison,inventoryRows:review.pageRows};
  }
  return {state,comparison:comparePrefix(packet,report,review,count),inventoryRows:review.pageRows};
}

// A sealed command alone is not evidence of absence. Inspect the complete
// catalog and the original transfer receipts again after stock restoration.
// Only the unregistered suffix goes through the new install preflight.
async function reviewSettledUpdate(read,source,{plan,before,draft,report,comparison}){
  check(draft.status==='review_required','RECOMPILE_REQUIRED');
  await verifyReviewedUpdateWindow(plan,path.dirname(source.file));
  const {state,comparison:current,inventoryRows}=await readPrefixState(read,plan,before,report,
    source.requestIds,draft.excluded,draft.stateSHA256,source.enrichedPrefix===undefined?undefined:comparison);
  check(same(current,comparison),'CURRENT_DRIFT');
  const {observation,draft:windowDraft}=await inspectPreparedWindow(draft.input,'all',read,
    {localDownloadIds:plan.updateLocalDownloadIds});
  check(observation.deploymentPending===plan.deploymentPending && same(observation.baseline.state,state)
    && windowDraft.rows.length===plan.rows.length-draft.excluded
    && windowDraft.rows.every(row=>!plan.rows.some(r=>r.requestSHA256===row.requestSHA256)),'CURRENT_DRIFT');
  return {observation,windowDraft,inventoryRows};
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
  const {observation,windowDraft,inventoryRows}=plan.schema===updateSchema
    ? await reviewSettledUpdate(read,source,initial)
    : {observation:await inspectTrackedOwnerWindow(draft.packages,draft.context.profileId,read,
      {reviewRoute:true,includeBaseline:true,payloadBytes:Buffer.from(draft.payloadText),localDownloadIds:draft.localDownloadIds})};
  check(same(observation.context,draft.context) && observation.protectedStateSHA256===draft.stateSHA256
    && observation.deploymentManifestSHA256===draft.manifest
    && observation.planned.every((r,i)=>r.ownerId===draft.packages[i].archiveFilename.slice(0,-4)
      && r.archiveGenerationSHA256===draft.generations[i]),'CURRENT_DRIFT');
  check(same(initial,await settlement(source)),'CHANGED');
  await disk.recheck();
  await retained.recheck();
  return {draft,observation,...(windowDraft?{windowDraft}:{}),
    diskReview:{...(windowDraft?{inventoryRows}:{}),originalArchivesVerified:plan.rows.length,
    releasedOwnersVerified:disk.owners.length,absentDestinationsObserved:draft.packages.length,
    diskGenerationSHA256:disk.diskGenerationSHA256,quarantinedFilesVerified:retained.files,
    quarantinedBytes:retained.bytes,nativeEffects:false,retryAllowed:false}};
}
