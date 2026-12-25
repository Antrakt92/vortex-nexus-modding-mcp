// Synthetic stopped window for tracked-window-fixture. All paths used for
// writes come from its temporary roots, never from a captured host or record.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {inspectTrackedArchiveLedger} from './tracked-batch-ledger.mjs';
import {captureInterruptedCheckpoint,prepareInterruptedReturn} from './tracked-interrupted-update.mjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {diagnoseTrackedOwnerProgress} from './tracked-owner-persisted-readback.mjs';
import {sealedObservation} from './tracked-remaining-review.mjs';
import {trackedArchiveLane} from './tracked-switch-review.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>hash(JSON.stringify(value));
const identity=stat=>[stat.dev,stat.ino,stat.birthtimeNs].join(':');

export async function startupLog(root,time){
  const startup=[
    [5,'INFO','Vortex Version "2.12.0"'],[6,'DEBG','initializing main persistence system'],
    [7,'DEBG','persistence setup complete'],[8,'INFO','Query system initialized {"queryCount":2}'],
  ];
  const close=[[60,'INFO','Vortex closing'],[61,'INFO','clean application end'],[62,'DEBG','duckdb-singleton: closed']];
  const lines=events=>events.map(([s,level,text])=>time(s)+' ['+level+'] [MAIN] '+text+'\n').join('');
  const file=join(root,'host-start.log'),prefix=lines(startup);
  await fs.writeFile(file,prefix+lines(close),{flag:'wx'});
  const log=await observeOrdinary(file);
  return {hostLogIdentity:log.generation.split(':',3).join(':'),bytes:Buffer.byteLength(prefix),sha256:hash(prefix)};
}

// Reconstruct the visible page from the synthetic release projection. Use
// the production verifier to classify owners and markers independently.
function capture(ledger,plan,before,after,prior){
  const {context,stateSHA256,state:{raw}}=after;
  const rows=raw.downloads.map(({id,state,recordKeys})=>{
    const target=plan.rows.find(r=>r.selection.downloadId===id)?.selection;
    const owner=raw.mods.find(m=>m.archiveId===id);
    return {id,state,gameId:context.gameId,...(target?{nexusModId:target.nexusModId,
      nexusFileId:target.nexusFileId,size:target.size,identityVerified:true,identityAmbiguous:false}:{}),
      ...(recordKeys.includes('installed')?{installedModId:owner?.id}:{})};
  });
  const generationSHA256=digest(rows),total=rows.length;
  const projectionSHA256=digest([context,stateSHA256,generationSHA256,total,rows]);
  const packet=structuredClone({plan,before,after,inventoryPageSet:{context,stateSHA256,generationSHA256,total,rows,projectionSHA256}});
  const progress=diagnoseTrackedOwnerProgress(packet);
  const owners=ledger.heldReceipts.map(({destination,files})=>({ownerId:destination.leaf,files:files.length,
    bytes:files.reduce((sum,f)=>sum+f.bytes,0),destinationIdentity:destination.directoryIdentity}));
  const report={...ledger.report,projectionSHA256,diskGenerationSHA256:digest([prior?'stock':'candidate',owners]),
    protectedDiskSHA256:digest(ledger.heldReceipts),originalArchivesVerified:plan.rows.length,
    absentDestinationsObserved:plan.rows.length-owners.length,deploymentManifestVerified:true,
    heldTreesVerified:owners.length,heldFilesVerified:owners.reduce((n,r)=>n+r.files,0),heldTreesSHA256:digest(owners),
    planSHA256:progress.planSHA256,preflightSHA256:plan.preflightSHA256,beforeStateSHA256:before.stateSHA256,
    afterStateSHA256:stateSHA256,downloadEvidenceSHA256:plan.rows.map(r=>digest([r.archiveSHA256,r.archiveGenerationSHA256])),
    downloadReceiptsVerified:plan.rows.length,items:ledger.report.items.map((row,i)=>({...row,
      projection:progress.items[i].projection,destination:i<owners.length?'verified_tree':'observed_absent'}))};
  return {packet,report,observation:sealedObservation(packet,report,prior)};
}

function protectedDeployment(plan,files,records){
  const physicalSHA256=digest(records.map(({game,stage,nodeId,links,bytes,sha256})=>({game,stage,nodeId,links,bytes,sha256})));
  const manifestSHA256=plan.deploymentManifestSHA256;
  const baseline={manifestSHA256,files,physicalSHA256};
  const deployment={schema:'tracked-owner-protected-deployment/1',manifestSHA256,profileId:plan.profileId,
    baselineSHA256:digest(baseline),hardlinkIdentityAndBytesMatch:true,newOwnersDeployed:false,nativeEffects:false,
    files:records.length,bytes:records.reduce((n,row)=>n+row.bytes,0)};
  return {baseline,deployment};
}

// Mirror the private archive reader's read order. The journal includes the
// three named startup/review records, which must each appear only once.
async function originalPin(root,journal,returnFile){
  const pins=new Map();
  async function add(file){
    const {sha256,generation}=await observeOrdinary(file,64*1024**2);
    pins.set(file,[file,sha256,generation]);
  }
  for(const name of ['LAUNCH.json','start-observed.json','window-intent.json','UPDATE-REVIEW.json'])
    await add(join(root,name));
  await add(returnFile);
  for(const row of journal.pins)if(!pins.has(row[0]))pins.set(row[0],row);
  await add(join(root,'baseline.json'));
  return digest([journal.rootGeneration,[...pins.values()]]);
}

export async function finishInterruption({root,runtimeWorkspace,chain,launchSHA256,command,nativeReceiptSHA256,
  candidate,restored,time,emit,edit,write}){
  const {sessionId,index,...held}=command;
  const {after,input,records}=chain.interruption;
  const workerPid=412;
  await emit(held.operationId+'.custody-stop.json',{schema:'tracked-owner-custody-stop/1',sessionId,index,
    nativeReceiptSHA256,workerPid,exitCode:73,exitSignal:null,frame:{phase:'custody_closed_after_eof',...held,
      workerPid,closed:true,retainedHandles:0,poisoned:false,closeUncertain:false}});
  const file=join(root,'LAUNCH.json'),plan=JSON.parse((await observeOrdinary(file,16*1024**2)).buffer);
  assert.equal(plan.runtimeWorkspace,runtimeWorkspace);
  assert.equal(plan.sessionId,sessionId);
  const ledger=await inspectTrackedArchiveLedger(file,launchSHA256);
  const before=chain.baseline.baseline;
  const first=capture(ledger,plan,before,after);
  const second=capture(ledger,plan,before,after,first.observation.prefixSHA256);
  const start=JSON.parse((await observeOrdinary(join(root,'start-observed.json'))).buffer);
  const sample=(main,capture)=>({capture,snapshot:{main,bundle:start.retainedBundleSHA256,
    manifest:plan.deploymentManifestSHA256,context:after.context,stateSHA:after.stateSHA256,
    inventoryCount:after.state.raw.downloads.length}});
  const source={file,launchSHA256,approvedPlan:plan,requestIds:input.sources.flatMap(s=>s.packages.map(p=>p.requestId))};
  const base=join(runtimeWorkspace,'local-state','vortex-agent-build');
  const receipts=join(base,'receipts'),dialogs=join(receipts,'native-dialog-control');
  const settled=join(base,'tracked-owners-settled-'+sessionId);
  const returnDir=join(base,'tracked-owners-interrupted-'+sessionId);
  const lanes=[['native-dialog',join(dialogs,'mutation.lock')],['ordinary',join(receipts,'mutation.lock')]];
  await fs.mkdir(dialogs,{recursive:true});
  for(const [lane,lock] of lanes)await write(lock,JSON.stringify({schema:'tracked-owner-window-lock/1',
    launchSHA256,sessionId,ledger:root,lane})+'\n');

  const prior=sample(candidate,first),current=sample(restored,second);
  const checkpoint=await captureInterruptedCheckpoint(source,prior);
  const exit={mainPid:candidate.pid,mainGeneration:candidate.generation,forceUsed:false,exitCode:0,
    exitSignal:null,remainingPids:[],cleanEndUTC:time(61),databaseClosedUTC:time(62),observedAtUTC:time(63)};
  const {baseline,deployment}=protectedDeployment(plan,chain.deployment,records);
  const draft=await prepareInterruptedReturn(source,checkpoint,{prior,current,exit,baseline,deployment,
    stockExeSHA256:start.stockExeSHA256,stockAppAsarSHA256:start.stockAppAsarSHA256});
  await fs.mkdir(returnDir);
  const returnFile=join(returnDir,'RETURN.json');
  const proof=JSON.parse(draft.bytes);
  edit('RETURN.json',proof);
  const returnSHA256=await write(returnFile,JSON.stringify(proof)+'\n');
  const originalSHA256=await originalPin(root,ledger.journal,returnFile);
  const receiptId=identity(await fs.lstat(receipts,{bigint:true})),dialogId=identity(await fs.lstat(dialogs,{bigint:true}));
  const controlsSHA256=digest([[receiptId,[['native-dialog-control',dialogId,null]]],[dialogId,[]]]);
  const host={main:restored,renderer:{...restored,pid:restored.pid+1,parent:restored.pid,role:'renderer'},
    adapter:start.retainedBundleSHA256,generation:'10:23:456:678'};
  const binding={schema:'tracked-interrupted-archive/1',sessionId,launchSHA256,returnSHA256,
    physicalSHA256:baseline.physicalSHA256,originalSHA256,controlsSHA256,hostSHA256:digest(host)};
  const archive=(name,value)=>{
    edit('settled/'+name,value);
    return write(join(settled,name),JSON.stringify(value)+'\n');
  };
  await fs.mkdir(settled);
  await archive('BINDING.json',binding);
  const bindingSHA256=digest(binding);
  const readbackSHA256=digest(proof.after),deploymentSHA256=digest(proof.deployment);
  const context={root,settled,sessionId,stock:proof.stock,review:proof.review,
    window:{retainedMutationLock:lanes[1][1],retainedDialogLock:lanes[0][1]},launchSHA256,readbackSHA256,deploymentSHA256};
  for(const [lane,lock] of lanes){
    const {intent,result}=trackedArchiveLane(context,lane);
    await archive(lane+'.intent.json',{...intent,atUTC:time(lane==='ordinary'?81:80)});
    await fs.rename(lock,join(settled,lane+'.mutation.lock'));
    await archive(lane+'.result.json',result);
  }
  const settledSHA256=await archive('INTERRUPTED.json',{schema:'tracked-interrupted-settlement/2',
    sessionId,launchSHA256,returnSHA256,readbackSHA256,deploymentSHA256,ordinaryLockArchived:true,
    dialogLockArchived:true,installedDisabled:index+1,released:index,windowCompleted:false,bindingSHA256});
  return {file,runtimeWorkspace,settled,pins:{launchSHA256,returnSHA256,bindingSHA256,settledSHA256},
    recovery:{candidate:first,stock:second}};
}
