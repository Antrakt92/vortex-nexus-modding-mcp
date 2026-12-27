import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {win32,join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import {inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const identity=n=>({schema:'win-file-id128/1',volumeSerialNumber:'763',fileId:String(n)});
const sessionId='a'.repeat(32),profileId='profile-test';
const creation=value=>new Date(Number(BigInt(value)/10000n)-11644473600000).toISOString();
const stage='D:\\Synthetic\\Stage',runtimeWorkspace='D:\\Synthetic\\Workspace';
const receipts=win32.join(runtimeWorkspace,'local-state','vortex-agent-build','receipts');
const ordinaryLock=win32.join(receipts,'mutation.lock');
const dialogLock=win32.join(receipts,'native-dialog-control','mutation.lock');
const phases=['no_intent_observed','custody_intent','held','command_unsealed','command_sealed',
  'dispatch_intent','renderer_unsealed','renderer_sealed','registration','release_intent','released'];
function planned(index) {
  const name='Synthetic Owner '+index;
  const selection={profileId,ownerId:name,downloadId:'download-'+index,fileName:name+'.zip',
    nexusModId:101+index,nexusFileId:997+index,size:230,md5:hash(name).slice(0,32),
    version:'1.0',installTime:'2026-01-02T03:04:05.000Z'};
  const files=['one','two'].map(leaf=>({path:'r6/'+leaf+'.reds',bytes:3,sha256:hash(leaf)}));
  return {selection,files,format:'zip',archiveSHA256:hash(name),archiveGenerationSHA256:hash('gen'+name),
    requestSHA256:hash(JSON.stringify(selection))};
}

// Physical files below are just scratch protocol records. The Windows paths
// inside the JSON are deliberately fictional and must never be dereferenced.
async function fixture(t,states,{complete=false,locked=false,reverse=false,ready=true,patch={},prepare}={}) {
  const root=fixtures.fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'batch-ledger-');
  const file=name=>join(root,name);
  async function emit(name,record) {
    const data=record===undefined?'':JSON.stringify({...record,...patch[name]})+'\n';
    await fs.writeFile(file(name),data,{flag:'wx'});
    return hash(data);
  }
  const rows=states.map((_,i)=>planned(i));
  const plan={schema:'tracked-owner-launch/1',approved:true,exclusiveWindow:true,sessionId,
    gameId:'cyberpunk2077',appVersion:'2.12.0',stage,runtimeWorkspace,profileId,rows,
    exeSHA256:'835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae',
    appAsarSHA256:'c3aa3e5a144d2dc61162ac435ab12131b732b0673f56f23cd4350a96d2f3c3e9'};
  if(prepare)await prepare(plan,emit,file);
  const local=win32.join(plan.runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  const dialogLock=win32.join(local,'native-dialog-control','mutation.lock'),ordinaryLock=win32.join(local,'mutation.lock');
  const launchSHA256=await emit('LAUNCH.json',plan);
  const scope={launchSHA256,sessionId};
  const startSHA256=await emit('start-observed.json',{...scope,mainPid:325,mainGeneration:'134410176000000000',
    mainCreationCim:creation('134410176000000000'),closeBindingSHA256:hash('close'),stockExeSHA256:plan.exeSHA256,
    stockAppAsarSHA256:'3d28030c189c8b2d25c51bd7878dd18dceb21bd2aff124a0e3053771d160f15a',
    retainedBundleSHA256:hash('bundle')});
  await emit('window-intent.json',{schema:'tracked-owner-window-intent/1',...scope,startSHA256,ordinaryLock,
    dialogLock,rendererPid:321,rendererGeneration:'134410177000000000',atUTC:'2026-12-08T00:02:00.000Z'});
  if(locked)await emit('window-lock-held.json',{schema:'tracked-owner-window-lock-held/1',...scope,
    ordinaryLock,dialogLock,ordinaryLane:'busy',dispatchAttempted:false,inspectBeforeRetry:true});
  const results=[];
  for(const [index,row] of rows.entries()){
    const step=phases.indexOf(states[index]);
    assert.ok(step>=0);
    if(!step)continue;
    const {ownerId,downloadId,nexusModId,nexusFileId}=row.selection;
    const operationId='op_'+String(index+1).repeat(32);
    const binding={operationId,requestSHA256:row.requestSHA256};
    const files=reverse?[...row.files].reverse():row.files;
    const parentIdentity=identity(32),id=100+10*index;
    await emit(operationId+'.intent.json',{schema:'tracked-owner-custody/1',...binding,
      sourceRoot:win32.join('D:\\Synthetic','Source'+index),sourceIdentity:identity(id),destinationParent:stage,
      parentIdentity,ownerId,files:files.map((f,i)=>({...f,sourceRelative:'member-'+String(i).padStart(4,'0')}))});
    if(step===1)continue;
    const heldReceiptSHA256=await emit(operationId+'.held.json',{phase:'held',...binding,
      destination:{parent:stage,parentIdentity,directoryIdentity:identity(id+1),leaf:ownerId},
      files:files.map((f,i)=>({...f,destinationIdentity:identity(id+2+i)}))});
    if(step===2)continue;
    const command={sessionId,index,...binding,heldReceiptSHA256};
    await emit('command-'+index+'.json',command);
    if(step===3)continue;
    await emit('command-'+index+'.json.ready');
    if(step===4)continue;
    await emit(operationId+'.dispatch-intent.json',command);
    if(step===5)continue;
    const observation={...binding,ownerId,disabled:true,archiveMarkerMatched:true};
    const nativeReceiptSHA256=await emit(operationId+'.renderer.json',{schema:'tracked-owner-renderer-registration/1',
      ...observation,heldReceiptSHA256,downloadId,nexusModId,nexusFileId,profileId,
      protectedStateUnchanged:true,persistenceVerified:false});
    if(step===6)continue;
    await emit(operationId+'.renderer.json.ready');
    if(step===7)continue;
    const registrationReceiptSHA256=await emit(operationId+'.registration.json',{...observation,nativeReceiptSHA256});
    if(step===8)continue;
    const control={...binding,action:'release',registrationReceiptSHA256};
    await emit(operationId+'.release-intent.json',control);
    if(step===9)continue;
    const terminal={phase:'released',...control};
    await emit(operationId+'.released.json',terminal);
    results.push({fileId:nexusFileId,operationId,terminal});
  }
  if(ready){
    await emit('renderer-ready.json',{sessionId,pid:321,count:rows.length});
    await emit('renderer-ready.json.ready');
  }
  if(complete)await emit('window-dispatched.json',{schema:'tracked-owner-window-dispatched/1',...scope,results,
    persistenceVerified:false,retainedMutationLock:ordinaryLock,retainedDialogLock:dialogLock});
  return {root,plan,emit,results,launchSHA256,file,read:(pin=launchSHA256)=>inspectTrackedBatchLedger(file('LAUNCH.json'),pin)};
}

test('released prefix, sealed pending command and unobserved suffix stay distinct',async t=>{
  const states=['released','command_sealed','no_intent_observed'];
  const {read}=await fixture(t,states);
  const {report,heldReceipts}=await read();
  assert.deepEqual(report.items.map(r=>r.phase),states);
  assert.deepEqual(report.items.map(r=>r.heldFileCount),[2,2,null]);
  assert.equal(heldReceipts.length,2);
  assert.equal(report.windowPhase,'intent');
  assert.equal(report.status,'held');
  for(const key of ['filesVerified','persistenceVerified','retryAllowed','settlementAllowed','nativeEffects'])
    assert.equal(report[key],false,key);
  assert.doesNotMatch(JSON.stringify(report),/Synthetic|download-|member-|\.reds/);
  assert.deepEqual((await read()).report,report);
});

test('each interrupted checkpoint reports just the observed prefix',async t=>{
  for(const phase of phases){
    const {read}=await fixture(t,[phase]);
    assert.equal((await read()).report.items[0].phase,phase);
  }
});

test('even an interrupted command requires the renderer handshake and its seal',async t=>{
  for(const phase of phases.slice(phases.indexOf('command_unsealed'))){
    const {read}=await fixture(t,[phase],{ready:false});
    await assert.rejects(read(),/TRACKED_BATCH_RENDERER/,phase);
  }
  for(const name of ['renderer-ready.json','renderer-ready.json.ready']){
    const {read,emit}=await fixture(t,['renderer_sealed'],{ready:false});
    await emit(name,name.endsWith('.ready')?undefined:{sessionId,pid:321,count:1});
    await assert.rejects(read(),/TRACKED_BATCH_RENDERER/);
  }
});

test('complete window binds all eight releases even with reversed decoder order',async t=>{
  const states=Array(8).fill('released');
  const {read}=await fixture(t,states,{complete:true,reverse:true});
  const {report}=await read();
  assert.equal(report.windowPhase,'dispatched');
  assert.deepEqual(report.items.map(r=>r.phase),states);
  assert.equal(report.persistenceVerified,false);
  assert.equal(report.settlementAllowed,false);
});

test('busy ordinary lane is evidence of no custody intent',async t=>{
  const {read}=await fixture(t,['no_intent_observed'],{locked:true});
  const {report}=await read();
  assert.equal(report.windowPhase,'lock_held');
  assert.equal(report.items[0].phase,'no_intent_observed');
});

const first='op_'+'1'.repeat(32);
for(const [label,states,options] of [
  ['relative stage',['no_intent_observed'],{patch:{'LAUNCH.json':{stage:'relative'}}}],
  ['duplicate PID',['released'],{patch:{'window-intent.json':{rendererPid:325}}}],
  ['gap',['no_intent_observed','held']],
  ['later custody after unsealed command',['command_unsealed','custody_intent']],
  ['held lock and released row',['released'],{locked:true}],
  ['premature window terminal',['command_sealed'],{complete:true}],
  ['foreign window',['released'],{patch:{'window-intent.json':{sessionId:'b'.repeat(32)}}}],
  ['wrong lane',['released'],{patch:{'window-intent.json':{dialogLock:ordinaryLock}}}],
  ['wrong command index',['command_sealed'],{patch:{'command-0.json':{index:1}}}],
  ['swapped command digest',['command_sealed'],{patch:{'command-0.json':{heldReceiptSHA256:hash('wrong')}}}],
  ['foreign native receipt',['released'],{patch:{[first+'.renderer.json']:{profileId:'other'}}}],
  ['stale registration',['released'],{patch:{[first+'.registration.json']:{nativeReceiptSHA256:hash('wrong')}}}],
  ['wrong ready renderer',['released'],{complete:true,patch:{'renderer-ready.json':{pid:322}}}],
  ['wrong ready count',['released'],{complete:true,patch:{'renderer-ready.json':{count:2}}}],
  ['unrelated result',['released'],{complete:true,patch:{'window-dispatched.json':{results:[]}}}],
])test('rejects '+label,async t=>{
  const {read}=await fixture(t,states,options);
  await assert.rejects(read(),/TRACKED_BATCH_/);
});

test('rejects a stale launch digest or a hardlinked seal',async t=>{
  const {file,read}=await fixture(t,['command_sealed']);
  await assert.rejects(read(hash('stale')),/TRACKED_BATCH_PIN/);
  await fs.link(file('command-0.json.ready'),file('alias'));
  await assert.rejects(read(),/TRACKED_CLOSE_UNSAFE_FILE/);
});

test('archive-only evidence cannot borrow a released operation ID from another request',async t=>{
  const {file,read}=await fixture(t,['released','no_intent_observed']);
  await fs.writeFile(file(first+'.archive-proof.json'),JSON.stringify({
    operationId:first,requestSHA256:planned(1).requestSHA256,
  }),{flag:'wx'});
  await assert.rejects(read(),/TRACKED_BATCH_OPERATION/);
});

async function settledFixture(t,patch={},changePlan=()=>{},disk){
  const gameId='cyberpunk2077',manifest=hash('manifest');
  let stateSHA=hash('after');
  const context=disk?.context??{gameId,profileId,gamePath:'D:\\Synthetic\\Game',downloadPath:'D:\\Synthetic\\Downloads',stagingPath:stage,
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'}};
  const requestIds=['previous-0','previous-1','previous-2'];
  const state={automation:{deploy:false}},stateSHA256=hash(JSON.stringify(state));
  const baseline={state,stateSHA256,context,deploymentManifestSHA256:manifest};
  const {root,plan,emit,results,launchSHA256,file,read}=await fixture(t,
    ['released','command_sealed','no_intent_observed'],{patch,async prepare(p,write){
      changePlan(p);
      if(disk){
        const {before,after,update}=await disk.prepare(p,requestIds);
        if(update){
          const {observation,review}=update;
          await write('UPDATE-REVIEW.json',review);
          p.preflightSHA256=await write('baseline.json',observation);
          baseline.state=before;
          baseline.stateSHA256=observation.protectedStateSHA256;
          stateSHA=hash(JSON.stringify(after));
          return;
        }
        baseline.state=before;
        baseline.stateSHA256=hash(JSON.stringify(before));
        stateSHA=hash(JSON.stringify(after));
      }
      const manifestSHA256=await write('PAYLOAD.json',{packages:p.rows.map(r=>({
        nexusModId:r.selection.nexusModId,nexusFileId:r.selection.nexusFileId,archiveSHA256:r.archiveSHA256,
        archiveBytes:r.selection.size,archiveMD5:r.selection.md5,version:r.selection.version,files:r.files}))});
      const planned=p.rows.map(({selection:s,archiveSHA256,archiveGenerationSHA256})=>({
        ownerId:s.ownerId,nexusModId:s.nexusModId,nexusFileId:s.nexusFileId,archiveName:s.fileName,
        archiveBytes:s.size,downloadId:s.downloadId,archiveSHA256,archiveGenerationSHA256,
        manifestSHA256,occupied:false,expectedEnabled:false}));
      const preflightSHA256=await write('baseline.json',{schema:'tracked-side-by-side-window-observation/1',
        baseline,planned,context,autoDeploy:false,protectedStateSHA256:baseline.stateSHA256,deploymentManifestSHA256:manifest});
      Object.assign(p,{preflightSHA256,deploymentManifestSHA256:manifest,game:context.gamePath,
        downloads:context.downloadPath,filesystemIds:context.filesystemIds});
    }});
  const {heldReceipts:[released,held]}=await read();
  const scope={sessionId,launchSHA256};
  const recovery=file('recovery'),settled=file('settled');
  for(const name of ['recovery','settled','recovery/restore','recovery/quarantine'])await fs.mkdir(file(name));
  const restore=(name,value)=>emit('recovery/restore/'+name+'.json',value);
  const hashes={};
  for(const name of await fs.readdir(root)){
    if(/^(?:op_|command-|renderer-ready|start-observed|window-intent)/.test(name))
      hashes[name]=hash(await fs.readFile(file(name)));
  }
  const partialSHA256=await emit('recovery/partial.json',{schema:'tracked-owner-partial-reconciliation/1',
    ...scope,results,hashes,heldUnregisteredFileId:998,undispatched:[999],persistenceVerified:false,
    retainedMutationLock:ordinaryLock,retainedDialogLock:dialogLock});
  // The containing directory generation is part of the original evidence.
  const baselineSHA256=await emit('PROTECTED-DEPLOY-BASELINE.json',{manifestSHA256:manifest,
    files:{'existing.bin':{owner:'existing',device:1,fileIndex:2,bytes:7,sha256:hash('example')}}});
  const previousMainPid=325,previousMainGeneration='134410176000000000';
  const main={name:'Vortex.exe',parent:299,pid:301,generation:'134410186000000000',
    creationCim:creation('134410186000000000'),exe:'C:\\Program Files\\Vortex\\Vortex.exe',role:'main'};
  const snapshot={context,main,stateSHA,manifest,dialogs:[],bundle:hash('bundle')};
  let stagedBefore;
  const prior=plan.rows[0].selection;
  const readback={snapshot,comparison:{schema:'tracked-owner-persisted-readback/1',gameId,profileId,
    beforeStateSHA256:baseline.stateSHA256,afterStateSHA256:stateSHA,deploymentManifestSHA256:manifest,profilesUnchanged:true,
    existingModsAndRulesUnchanged:true,otherDownloadsUnchanged:true,installed:[{ownerId:prior.ownerId,
      downloadId:prior.downloadId,nexusModId:101,nexusFileId:997,enabled:false}]},
    staging:{schema:'tracked-owner-staging-readback/1',stagedPayloadsVerified:true,owners:[{ownerId:prior.ownerId,
      destinationIdentity:released.destination.directoryIdentity,bytes:6,files:2}]},heldUnregisteredFileId:998};
  if(disk?.update){
    const {captureBatchRecovery}=await import('./tracked-recovery-capture.mjs');
    const {compareTrackedUpdatePrefix}=await import('./tracked-remaining-review.mjs');
    const {packet,report}=await captureBatchRecovery(disk.read,{file:file('LAUNCH.json'),launchSHA256,approvedPlan:plan,requestIds});
    disk.update.capture={packet,report};
    if(disk.update.fields){
      const params={file:file('LAUNCH.json'),launchSHA256,approvedPlan:plan,requestIds};
      const {compareEnrichedUpdatePrefix,captureEnrichedUpdatePrefix}=await import('./tracked-remaining-review.mjs');
      const fieldsArgs={gameId,profileId,modIds:[prior.ownerId]};
      const fingerprints=await disk.read('read_mod_record_fingerprints',fieldsArgs);
      assert.throws(()=>compareTrackedUpdatePrefix(packet,report),/TRACKED_REMAINING_OWNER_PREFIX/);
      const comparison=compareEnrichedUpdatePrefix(packet,report,fingerprints);
      const pin={packet,report,fingerprints,comparisonSHA256:hash(JSON.stringify(comparison))};
      let sessions=0;
      const pre=await captureEnrichedUpdatePrefix(disk.read,params,pin,async()=>{sessions++;});
      assert.equal(sessions,2);
      assert.deepEqual(pre.comparison,comparison);
      assert.deepEqual(pre.fingerprints,fingerprints);
      Object.assign(disk.update,{fieldsArgs,pin,pre});
      readback.comparison=pre.comparison;
      if(disk.update.checkBeforeClose)await disk.update.checkBeforeClose(params,pin);
    }else{
      readback.comparison=compareTrackedUpdatePrefix(packet,report);
      assert.deepEqual(readback.comparison.installed,[{ownerId:prior.ownerId,downloadId:prior.downloadId,
        nexusModId:101,nexusFileId:997,enabled:false,recordSHA256:disk.update.recordSHA256}]);
    }
    const {inspectHeldPrefix}=await import('./tracked-owner-persisted-readback.mjs');
    stagedBefore=await inspectHeldPrefix({plan,heldReceipts:[released,held]});
    assert.equal(hash(JSON.stringify(stagedBefore.owners)),report.heldTreesSHA256);
    snapshot.inventoryCount=packet.after.state.raw.downloads.length;
  }
  const beforeSHA256=await restore('before-native',{...readback,snapshot:{...snapshot,
    main:{...main,pid:previousMainPid,generation:previousMainGeneration,exe:plan.exe??main.exe,
      creationCim:creation(previousMainGeneration)}},staging:stagedBefore??{...readback.staging,
      owners:[...readback.staging.owners,{ownerId:held.destination.leaf,destinationIdentity:held.destination.directoryIdentity,
        files:2,bytes:6}]}});
  const closeSHA256=await restore('RESTART-CLOSE-RESULT',{mode:'reviewed-native-normal-close',
    allVortexProcessesExited:true,forceUsed:false,beforeNativeSHA256:beforeSHA256,
    priorMainPid:previousMainPid,priorMainCreationTime:previousMainGeneration});
  const lock=lane=>emit('settled/'+lane+'.mutation.lock',{...scope,schema:'tracked-owner-window-lock/1',lane,ledger:root});
  const lockSHA256=await lock('ordinary'),dialogLockSHA256=await lock('native-dialog');
  const closeBindingSHA256=await restore('close-binding',{schema:'tracked-owner-close-binding/1',...scope,
    role:'candidate-to-stock',closeResultSHA256:closeSHA256,startSHA256:hashes['start-observed.json'],
    windowSHA256:partialSHA256,lockSHA256,dialogLockSHA256});
  const stockSHA256=await restore('stock-start-observed',{schema:'tracked-owner-stock-start-observed/1',
    ...scope,previousMainPid,previousMainGeneration,mainPid:main.pid,mainGeneration:main.generation,
    stockExecutable:main.exe,mainCreationCim:main.creationCim,approved:false,persistenceVerified:false,
    heldLockSHA256:lockSHA256,heldDialogLockSHA256:dialogLockSHA256,closeBindingSHA256});
  const q={...scope,operationId:held.operationId,nexusFileId:998,files:2,closeSHA256,beforeSHA256,partialSHA256,
    source:win32.join(plan.stage,held.destination.leaf),destination:join(recovery,'quarantine','retained-'+held.operationId),
    directoryIdentity:held.destination.directoryIdentity,heldSHA256:hashes[held.operationId+'.held.json']};
  const tree=disk?await disk.quarantine(q):{};
  const approvedIntent={...q,schema:'tracked-quarantine-intent/1',tree,held};
  const intentSHA256=await emit('recovery/quarantine/INTENT.json',approvedIntent);
  const quarantineSHA256=await emit('recovery/quarantine/RESULT.json',{...q,schema:'tracked-quarantine-result/1',
    status:'quarantined',intentSHA256,destinationVerified:true,sourceAbsent:true});
  if(disk?.update){
    const {captureQuarantinedUpdatePrefix}=await import('./tracked-remaining-review.mjs');
    const source={file:file('LAUNCH.json'),launchSHA256,approvedPlan:plan,requestIds,
      approvedIntent,quarantine:join(recovery,'quarantine'),
      ...(disk.update.pin?{enrichedPrefix:disk.update.pin}:{})};
    const post=await captureQuarantinedUpdatePrefix(disk.read,source);
    assert.deepEqual(post.comparison,readback.comparison);
    assert.equal(post.inventoryRows,snapshot.inventoryCount-1);
    Object.assign(readback,post);
    disk.update.post=source;
  }
  const readbackSHA256=await restore('PERSISTED-READBACK',readback);
  const deploymentSHA256=await restore('PROTECTED-DEPLOYMENT-READBACK',{schema:'tracked-owner-protected-deployment/1',
    profileId,manifestSHA256:manifest,hardlinkIdentityAndBytesMatch:true,newOwnersDeployed:false,
    nativeEffects:false,files:1,bytes:7,baselineSHA256});
  for(const [lane,sha256,source] of [['ordinary',lockSHA256,ordinaryLock],['native-dialog',dialogLockSHA256,dialogLock]]){
    const destination=join(settled,lane+'.mutation.lock');
    await emit('settled/'+lane+'.intent.json',{schema:'tracked-owner-lock-archive-intent/1',
      lane,sha256,source,destination,sessionId,readbackSHA256,deploymentSHA256});
    await emit('settled/'+lane+'.result.json',{lane,sha256,sessionId,path:destination,confirmed:true});
  }
  const completeSHA256=await emit('settled/COMPLETE.json',{...scope,partialRecovery:true,ordinaryLockArchived:true,
    dialogLockArchived:true,installedDisabled:1,unregisteredQuarantined:998,readbackSHA256,deploymentSHA256});
  return {file:file('LAUNCH.json'),launchSHA256,recovery,settled,stockSHA256,quarantineSHA256,completeSHA256,requestIds,
    ...(disk?{approvedPlan:plan}:{}),...(disk?.update?.pin?{enrichedPrefix:disk.update.pin}:{})};
}

test('remaining review requires an explicit client and the original directory name',async t=>{
  const {reviewRemainingBatch}=await import('./tracked-remaining-review.mjs');
  const wrong=await settledFixture(t,{},p=>p.rows[2].selection.fileName='different.zip');
  await assert.rejects(reviewRemainingBatch(undefined,wrong),/REMAINING_CLIENT/);
  await assert.rejects(reviewRemainingBatch(()=>assert.fail(),wrong),/REMAINING_FORMAT/);
  const input=await settledFixture(t);
  await assert.rejects(reviewRemainingBatch(()=>assert.fail(),input),/REMAINING_APPROVED_PLAN/);
  const plan=JSON.parse(await fs.readFile(input.file,'utf8'));
  input.approvedPlan={...plan,python:'unapproved'};
  await assert.rejects(reviewRemainingBatch(()=>assert.fail(),input),/REMAINING_APPROVED_PLAN/);
  input.approvedPlan=plan;
  await assert.rejects(reviewRemainingBatch(async()=>({gameId:plan.gameId,profileId}),input),/REMAINING_CONTEXT_CHANGED/);
  await assert.rejects(reviewRemainingBatch(async tool=>{
    assert.equal(tool,'health');
    return {gameId:'cyberpunk2077',profileId:'wrong'};
  },input),/PROFILE_CHANGED/);
});

test('rebuild only the quarantined and untouched payload after settlement',async t=>{
  const {deriveRemainingReview}=await import('./tracked-remaining-review.mjs');
  const input=await settledFixture(t);
  const draft=await deriveRemainingReview(input);
  assert.deepEqual(draft.packages.map(x=>x.fileId),[998,999]);
  assert.deepEqual(draft.packages.map(x=>x.requestId),input.requestIds.slice(1));
  assert.deepEqual(JSON.parse(draft.payloadText).packages.map(x=>x.nexusFileId),[998,999]);
  assert.ok(draft.packages.every(x=>x.manifestSHA256===hash(draft.payloadText)));
  assert.equal(draft.approved,false);
  assert.equal(draft.retryAllowed,false);
  await assert.rejects(deriveRemainingReview({...input,completeSHA256:hash('wrong')}),/REMAINING_PIN/);
});

for(const [file,change,reason] of [
  ['recovery/quarantine/RESULT.json',{sourceAbsent:false},/QUARANTINE/],
  ['recovery/partial.json',{undispatched:[998,999]},/PARTIAL/],
  ['settled/ordinary.result.json',{confirmed:false},/LOCK_ARCHIVE/],
  ['settled/native-dialog.intent.json',{source:'wrong'},/LOCK_ARCHIVE/],
  ['recovery/restore/PROTECTED-DEPLOYMENT-READBACK.json',{files:2},/DEPLOYMENT_TOTALS/],
  ['recovery/restore/PROTECTED-DEPLOYMENT-READBACK.json',{bytes:6},/DEPLOYMENT_TOTALS/],
  ['settled/COMPLETE.json',{dialogLockArchived:false},/SETTLEMENT/],
  ['recovery/restore/PERSISTED-READBACK.json',{heldUnregisteredFileId:999},/READBACK/],
  ['recovery/restore/PROTECTED-DEPLOYMENT-READBACK.json',{newOwnersDeployed:true},/DEPLOYMENT/],
  ['recovery/restore/RESTART-CLOSE-RESULT.json',{forceUsed:true},/RESTART/],
])test('decline a remaining batch for inconsistent '+file,async t=>{
  const {deriveRemainingReview}=await import('./tracked-remaining-review.mjs');
  await assert.rejects(deriveRemainingReview(await settledFixture(t,{[file]:change})),reason);
});

// Real files and download receipts in a private fixture, modeled renderer.
async function settledDisk(t,{overlap=false,update=false,second=false,enrichedVersion}={}){
  const enriched=enrichedVersion!==undefined;
  const {execFileSync}=await import('node:child_process');
  const {storedZip}=await import('./stored-zip-test-fixture.mjs');
  const {storedRar5}=await import('./stored-rar5-test-fixture.mjs');
  const {createOperations,identity:rootId}=await import('./guard.cjs');
  const {readCollectionReleaseState}=await import('./collection-release-state.cjs');
  const root=fixtures.fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'remaining-');
  const python=execFileSync('python',['-I','-S','-B','-c','import sys;print(sys.executable)'],{encoding:'utf8'}).trim();
  const pythonSHA256=hash(await fs.readFile(python));
  const pin=file=>JSON.parse(execFileSync(python,['-I','-S','-B','-c',
    'import sys,json,os;s=os.lstat(sys.argv[1]);print(json.dumps(dict(schema="win-file-id128/1",volumeSerialNumber=str(s.st_dev),fileId=str(s.st_ino))))',
    file],{encoding:'utf8'}));
  const gamePath=join(root,'game'),downloadPath=join(root,'downloads'),stagingPath=join(root,'stage');
  for(const name of [gamePath,downloadPath,stagingPath])await fs.mkdir(name);
  await fs.writeFile(join(gamePath,'vortex.deployment.json'),'manifest',{flag:'wx'});
  const scope={gameId:'cyberpunk2077',profileId};
  const context={...scope,gamePath,downloadPath,stagingPath,filesystemIds:{
    gamePath:rootId(gamePath),downloadPath:rootId(downloadPath),stagingPath:rootId(stagingPath)}};
  const {gameId}=scope;
  const files={},mods={existing:{id:'existing',state:'installed',attributes:{modId:101,fileId:100}}};
  if(update)files.foreign={game:['skyrimse'],state:'finished',size:10,localPath:'foreign.zip'};
  const api={getState:()=>state};
  const state={settings:{profiles:{nextProfileId:profileId},gameMode:{discovered:{[gameId]:{path:gamePath}}},
    automation:{deploy:false,enable:false,install:false,start:false,minimized:false}},
    persistent:{profiles:{[profileId]:{gameId,modState:{}}},mods:{[gameId]:mods},downloads:{files}}};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,discoveryByGame:()=>({path:gamePath}),
    installPathForGame:()=>stagingPath,downloadPathForGame:()=>downloadPath};
  const ops=createOperations(api,{},selectors,{receipts:join(root,'receipts'),stopped:()=>{}});
  const project=()=>readCollectionReleaseState(api,selectors,scope);
  const patches={};
  const updateProof=update?{}:null;
  if(enriched){
    assert.equal(update,true);
    const {readModRecordFingerprints}=await import('./mod-record-fingerprints.cjs');
    updateProof.fields=(args,mutate)=>{
      assert.deepEqual(args,{...scope,modIds:[planned(0).selection.ownerId]});
      const sample=structuredClone(state);
      mutate?.(sample.persistent.mods[gameId][args.modIds[0]]);
      return readModRecordFingerprints({getState:()=>sample},selectors,args);
    };
  }
  async function prepare(plan,requestIds){
    Object.assign(plan,{stage:stagingPath,python,pythonSHA256});
    for(const [index,row] of plan.rows.entries()){
      const s=row.selection;
      // A fresh two-archive proposal must not plan the same game path twice.
      const entries=['one','two'].map((key,i)=>[
        update?'r6/scripts/owner'+index+'-'+key+'.reds':index===2 && !overlap?'r6/new-'+key+'.reds':row.files[i].path,Buffer.from(key.slice(0,2)+index)]);
      if(update && index===1){
        row.format='rar5';
        s.fileName=s.ownerId+'.rar';
      }
      const zip=row.format==='rar5'?storedRar5(entries.map(([path,data])=>({path,data}))):storedZip(entries);
      row.files=entries.map(([path,data])=>({path,bytes:data.length,sha256:hash(data)}));
      s.size=zip.length;
      s.md5=createHash('md5').update(zip).digest('hex');
      const archive=join(downloadPath,s.fileName);
      await fs.writeFile(archive,zip,{flag:'wx'});
      const stat=await fs.lstat(archive,{bigint:true});
      row.archiveGenerationSHA256=hash([stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'));
      row.archiveSHA256=hash(zip);
      row.requestSHA256=hash(JSON.stringify(s));
      files[s.downloadId]={game:[gameId],state:'finished',size:s.size,localPath:s.fileName,fileMD5:s.md5,
        modInfo:{source:'nexus',nexus:{ids:{gameId,modId:s.nexusModId,fileId:s.nexusFileId}}}};
      const result=await ops.download_nexus({...context,requestId:'previous-'+index,nexusModId:s.nexusModId,
        nexusFileId:s.nexusFileId,size:s.size,sha256:row.archiveSHA256,reuseOnly:false});
      assert.equal(result.reused,true);
    }
    const before=project();
    if(update){
      const {inspectPreparedWindow}=await import('./tracked-update-plan.mjs');
      const {updateRenderer212}=await import('./tracked-owner-start.mjs');
      const payloadText=JSON.stringify({packages:plan.rows.map(r=>({
        nexusModId:r.selection.nexusModId,nexusFileId:r.selection.nexusFileId,archiveSHA256:r.archiveSHA256,
        archiveBytes:r.selection.size,archiveMD5:r.selection.md5,version:r.selection.version,files:r.files}))});
      const packages=plan.rows.map(({selection:s,archiveSHA256,format},i)=>({
        modId:s.nexusModId,fileId:s.nexusFileId,downloadId:s.downloadId,archiveFilename:s.fileName,
        format,bytes:s.size,sha256:archiveSHA256,manifestSHA256:hash(payloadText),
        md5:s.md5,version:s.version,requestId:requestIds[i]}));
      const review={schema:'tracked-single-window/'+(enrichedVersion??1),profileId,
        sources:[{kind:'original',payloadText,packages}]};
      const {observation,draft}=await inspectPreparedWindow(review,'all',read);
      Object.assign(updateProof,{review,observation});
      Object.assign(plan,{schema:'tracked-owner-update-launch/1',
        appAsarSHA256:enriched?observation.routeReview.candidateAsarSHA256:updateRenderer212,
        exe:'D:\\Synthetic\\Candidate\\Vortex.exe',
        deploymentPending:false,game:gamePath,downloads:downloadPath,filesystemIds:context.filesystemIds,
        updateReviewSHA256:draft.updateReviewSHA256,updateBaselineSHA256:draft.updateBaselineSHA256,
        deploymentManifestSHA256:draft.manifestSHA256});
      plan.rows.splice(0,plan.rows.length,...draft.rows);
    }
    for(const [index,row] of plan.rows.slice(0,2).entries()){
      const s=row.selection;
      const entries=row.files.map((file,i)=>[file.path,Buffer.from((i?'tw':'on')+index)]);
      const owner=join(stagingPath,s.ownerId);
      await fs.mkdir(update?join(owner,'r6','scripts'):join(owner,'r6'),{recursive:true});
      for(const [name,data] of entries)await fs.writeFile(join(owner,name),data,{flag:'wx'});
      const op='op_'+String(index+1).repeat(32);
      const parentIdentity=pin(stagingPath);
      patches[op+'.intent.json']={destinationParent:stagingPath,parentIdentity};
      patches[op+'.held.json']={destination:{parent:stagingPath,parentIdentity,directoryIdentity:pin(owner),leaf:s.ownerId},
        files:row.files.map(f=>({...f,destinationIdentity:pin(join(owner,f.path))}))};
    }
    for(const {selection:s} of plan.rows.slice(0,second?2:1)){
      mods[s.ownerId]={id:s.ownerId,state:'installed',installationPath:s.ownerId,archiveId:s.downloadId,
        attributes:{modId:s.nexusModId,fileId:s.nexusFileId,fileMD5:s.md5}};
      files[s.downloadId].installed={gameId,modId:s.ownerId};
      if(update){
        mods[s.ownerId].type='';
        Object.assign(mods[s.ownerId].attributes,{name:s.ownerId,source:'nexus',downloadGame:gameId,
          fileName:s.fileName,fileSize:s.size,version:s.version,installTime:s.installTime});
        updateProof.recordSHA256??=project().raw.mods.find(m=>m.id===s.ownerId).recordSHA256;
        if(enriched)Object.assign(mods[s.ownerId].attributes,{allowRating:true,author:'Synthetic',
          category:3,description:'Synthetic description',endorsed:'Undecided',
          pictureUrl:'https://synthetic.invalid/image.png',shortDescription:'Short synthetic description'});
      }
    }
    return {before,after:project(),update:updateProof};
  }
  async function quarantine(q){
    await fs.rename(q.source,q.destination);
    q.targetParentIdentity=pin(join(q.destination,'..'));
    const names=update?['r6','r6/scripts','r6/scripts/owner1-one.reds','r6/scripts/owner1-two.reds']:['r6','r6/one.reds','r6/two.reds'];
    return Object.fromEntries(names.map(name=>{
      const id=pin(join(q.destination,name)),file=name.endsWith('.reds');
      return [name,[id.volumeSerialNumber+':'+id.fileId,file?3:0,1,134417405212697500,134417405212697500,file?32:16]];
    }));
  }
  const fixed={health:update?{...context,inventoryPageVersion:1,inventoryMaxPageSize:500}:context,read_collection_health:{collectionSession:{present:false}},
    read_native_host_activity:{...scope,nativeEffects:false,activity:{available:true,runningToolCount:0,modActivityCount:0,otherActivityCount:0,
      deploymentPending:false,deploying:false,purging:false}},
    read_deployment_automation:{...scope,enabled:false,pendingDeployment:false,idle:true,nativeEffects:false,globalSetting:true},
    read_native_preflight:{context,nativeEffects:false,appVersion:{available:true,value:'2.12.0'},updater:{available:true,state:'idle',sequence:1}}};
  async function read(name,args){
    if(enriched && name==='read_mod_record_fingerprints')return updateProof.fields(args);
    if(name==='read_collection_release_state')return project();
    if(name==='read_inventory_page'){
      const {inventoryPage}=await import('./inspection.cjs');
      return inventoryPage(api,{...selectors,activeProfile:()=>({id:profileId}),knownGames:()=>[{id:gameId}]},{},args);
    }
    if(name==='list_downloads'){
      const {listDownloads}=await import('./inspection.cjs');
      return listDownloads(api,{...selectors,knownGames:()=>[{id:gameId}]},args);
    }
    if(name==='read_tracked_nexus_original'||name==='reconcile_operation')return ops[name](args);
    assert.ok(Object.hasOwn(fixed,name));
    return structuredClone(fixed[name]);
  }
  return {patches,context,prepare,quarantine,read,update:updateProof};
}

// End a standalone controller without returning through its promise. Only
// the parent has access to the fixture reader. Neither process uses live MCP.
async function interruptController({input,records,services,until,approvals}){
  const script=`
    import fs from 'node:fs';
    import {recoverInterruptedSession} from './tracked-interrupted-archive.mjs';
    const pending=new Map();
    let serial=0;
    function ask(args){
      const id=++serial;
      return new Promise(resolve=>{pending.set(id,resolve);process.send({id,args});});
    }
    process.once('message',async({input,records,until,approvals})=>{
      process.on('message',({id,result})=>{pending.get(id)(result);pending.delete(id);});
      try{
        await recoverInterruptedSession(input,records,{...approvals,
          transport:(method,params)=>ask([method,params]),
          observeHost:()=>{
            if(fs.existsSync(until))process.exit(79);
            return ask([]);
          }});
        process.exit(1);
      }catch(error){console.error(error.message);process.exit(2);}
    });
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{
    cwd:import.meta.dirname,windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],
    serialization:'advanced',timeout:60000,
  });
  let message='';
  child.stderr.setEncoding('utf8').on('data',chunk=>{message=(message+chunk).slice(-200);});
  const exit=new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',(code,signal)=>resolve({code,signal}));
    child.on('message',async({id,args})=>{
      try{
        const result=await (args.length?services.transport(...args):services.observeHost());
        child.send({id,result});
      }catch(e){reject(e);}
    });
  });
  child.send({input,records,until,approvals});
  assert.deepEqual(await exit,{code:79,signal:null},message);
}

const interruptionOptions={skip:process.platform!=='win32'||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR};
test('only a stopped, persisted, separately archived update can propose the untouched suffix',
  interruptionOptions,t=>stoppedWindow(t));

test('archive a verified interruption without replay after the first lane moved',interruptionOptions,
  t=>stoppedWindow(t,{archive:async({input,records,services,settled,intent,pin,reviewInterruptedSession})=>{
    const {recoverInterruptedSession}=await import('./tracked-interrupted-archive.mjs');
    let bindingSHA256;
    const run=(approval,extra={})=>recoverInterruptedSession(input,records,{...services,approval,bindingSHA256,...extra});
    const control=join(input.approvedPlan.runtimeWorkspace,'local-state','vortex-agent-build',
      'receipts','native-dialog-control','observed.completion.json');
    await fs.writeFile(control,'{}',{flag:'wx'});
    const dry=await run();
    bindingSHA256=dry.summary.bindingSHA256;
    assert.equal(dry.status,'archive_review_required');
    assert.equal(dry.summary.confirmedLanes,0);
    assert.equal(dry.summary.nativeEffects,false);
    assert.equal(dry.summary.approved,false);
    assert.equal(dry.nextWindow,undefined);
    assert(!JSON.stringify(dry).includes(input.approvedPlan.runtimeWorkspace));
    const first=dry.summary.archiveSHA256;
    // The old record hash alone is not evidence that the hardlink is intact.
    await fs.writeFile(records[0].stage,'new');
    await assert.rejects(run(first),/DISK_BASELINE_FILE_CHANGED/);
    await fs.writeFile(records[0].stage,'old');
    await assert.rejects(recoverInterruptedSession(input,[{...records[0],links:3}],services),/NOT_EXPECTED_HARDLINK/);
    await assert.rejects(recoverInterruptedSession(input,[{...records[0],nodeId:'1:1'}],services),/ARCHIVE_DEPLOYMENT/);
    await assert.rejects(run(hash('wrong')),/ARCHIVE_APPROVAL/);
    await assert.rejects(fs.stat(settled),{code:'ENOENT'});
    // Mere FILE_READ_ATTRIBUTES access does not make Windows enforce the
    // requested share mode against an already open writer.
    for(const held of [control,join(input.file,'..','command-1.json')]){
      const writer=await fs.open(held,'r+');
      try{await assert.rejects(run(first),/ARCHIVE_RECONCILE_ORIGINAL/);}
      finally{await writer.close();}
    }
    await assert.rejects(fs.stat(settled),{code:'ENOENT'});
    await assert.rejects(run(first,{bindingSHA256:undefined}),/ARCHIVE_BINDING/);
    await assert.rejects(run(first,{signal:AbortSignal.abort()}),{name:'AbortError'});
    const original=await fs.lstat(intent.dialogLock,{bigint:true});
    const dialog=join(settled,'native-dialog.mutation.lock');
    await interruptController({input,records,services,until:join(settled,'native-dialog.result.json'),
      approvals:{approval:first,bindingSHA256}});
    assert.equal((await fs.lstat(dialog,{bigint:true})).ino,original.ino);
    const dialogPin=await pin(dialog);
    await fs.stat(intent.ordinaryLock);
    await assert.rejects(fs.stat(intent.dialogLock),{code:'ENOENT'});
    await assert.rejects(fs.stat(join(settled,'INTERRUPTED.json')),{code:'ENOENT'});
    await assert.rejects(reviewInterruptedSession(input,services),/ARCHIVE_STARTED/);
    await assert.rejects(run(undefined,{bindingSHA256:undefined}),/ARCHIVE_BINDING/);
    const binding=join(settled,'BINDING.json');
    const originalBinding=await fs.readFile(binding);
    await fs.writeFile(binding,'null');
    await assert.rejects(run(),/ARCHIVE_BINDING/);
    const reordered=Object.fromEntries(Object.entries(JSON.parse(originalBinding)).reverse());
    await fs.writeFile(binding,JSON.stringify(reordered)+'\n');
    await assert.rejects(run(),/ARCHIVE_BINDING/);
    await fs.writeFile(binding,originalBinding);
    await assert.rejects(run(first),/ARCHIVE_APPROVAL/);
    const next=await run();
    assert.equal(next.status,'archive_review_required');
    assert.equal(next.summary.confirmedLanes,1);
    const foreign=join(input.approvedPlan.runtimeWorkspace,'local-state','vortex-agent-build',
      'receipts','native-dialog-control','cancel.completion.json');
    await fs.writeFile(foreign,'{}',{flag:'wx'});
    await assert.rejects(run(next.summary.archiveSHA256),/ARCHIVE_BINDING/);
    await fs.stat(intent.ordinaryLock);
    await fs.rename(foreign,join(input.approvedPlan.runtimeWorkspace,'preserved-cancel.json'));
    // Simulate process loss after the rename, before fsync of the result.
    await fs.rename(join(settled,'native-dialog.result.json'),join(input.approvedPlan.runtimeWorkspace,'preserved-result.json'));
    const unconfirmed=await run();
    assert.equal(unconfirmed.summary.movedLanes,1);
    assert.equal(unconfirmed.summary.confirmedLanes,0);
    const done=await run(unconfirmed.summary.archiveSHA256);
    assert.equal(done.status,'review_required');
    assert.equal(done.summary.registeredDisabled,2);
    assert.equal(done.summary.released,1);
    assert.equal(done.summary.remaining,1);
    assert.equal(done.summary.retryAllowed,false);
    assert.equal(done.summary.approved,false);
    assert.equal(done.summary.settledSHA256,await pin(join(settled,'INTERRUPTED.json')));
    assert.equal(await pin(dialog),dialogPin);
    await assert.rejects(fs.stat(intent.ordinaryLock),{code:'ENOENT'});
    await assert.rejects(fs.stat(join(settled,'COMPLETE.json')),{code:'ENOENT'});
    assert.deepEqual(done.nextWindow.input.sources.flatMap(s=>s.packages.map(p=>p.requestId)),['previous-2']);
    const again=await run();
    assert.equal(again.summary.settledSHA256,done.summary.settledSHA256);
    assert.equal(again.summary.archiveSteps,0);
    const terminal=JSON.parse(await fs.readFile(join(settled,'INTERRUPTED.json'),'utf8'));
    assert.equal(terminal.schema,'tracked-interrupted-settlement/2');
    assert.equal(terminal.bindingSHA256,bindingSHA256);
    await assert.rejects(reviewInterruptedSession({...input,settledSHA256:done.summary.settledSHA256},services),
      /INTERRUPTED_SETTLEMENT/);
    await assert.rejects(run(undefined,{bindingSHA256:hash('wrong')}),/ARCHIVE_BINDING/);
    // A replacement renderer or Cancel completing at the last host read
    // must not provide a usable draft to the controller.
    let samples=0;
    await assert.rejects(run(undefined,{observeHost:async()=>{
      const next=await services.observeHost();
      if(++samples===2)await fs.writeFile(foreign,'{}',{flag:'wx'});
      return next;
    }}),/INTERRUPTED_CHANGED/);
    await fs.writeFile(binding,'null');
    await assert.rejects(run(),/ARCHIVE_BINDING/);
  }}));

test('candidate and stock readers assemble the interrupted workflow from the original tracked window',interruptionOptions,
  t=>stoppedWindow(t,{paired:true,onReturn:async({original,records,services,dir,packet,intent,facts,
    candidate,appendExit,log,lines})=>{
    const {captureInterruptedCandidate,captureInterruptedStock}=await import('./tracked-interrupted-update.mjs');
    const {recoverInterruptedSession}=await import('./tracked-interrupted-archive.mjs');
    const {approvedPlan:plan}=original;
    const calls=[];
    const selected={...candidate,async transport(method,params){
      calls.push(params.name);
      return candidate.transport(method,params);
    }};
    const before=()=>captureInterruptedCandidate(original,records,selected);
    const first=await before();
    assert.equal(first.status,'candidate_observed');
    assert.deepEqual(first.handoff.prior,facts.prior);
    // The retained context is in baseline order. Recompute the checkpoint
    // using the independent packet and the exact serialized key order.
    const {captureInterruptedCheckpoint}=await import('./tracked-interrupted-update.mjs');
    assert.equal(first.handoff.checkpointSHA256,await captureInterruptedCheckpoint(original,{
      snapshot:first.handoff.prior.snapshot,capture:facts.prior.capture,
    }));
    assert.equal(first.handoffSHA256,hash(JSON.stringify(first.handoff)));
    assert.equal(calls.filter(n=>n==='read_deployment_automation').length,2);
    assert.equal(calls.includes('read_native_dialog'),false);
    assert.equal(calls.includes('read_local_install_readiness'),false);
    assert.equal(calls.filter(n=>n==='reconcile_operation').length,plan.rows.length);
    assert.equal(calls.filter(n=>n==='read_tracked_nexus_original').length,plan.rows.length);
    assert.equal(first.nativeEffects,false);
    await assert.rejects(fs.stat(dir),{code:'ENOENT'});
    for(const mutate of [
      h=>h.listenerPid++,h=>h.processes[0].pid++,h=>h.processes[1].parent++,
      h=>h.processes[1].generation=String(BigInt(intent.rendererGeneration)+1n),
      h=>h.adapterSHA256=hash('adapter'),h=>h.appAsarSHA256=hash('other'),
      h=>h.exeSHA256=hash('other'),h=>h.processes.push({pid:888,name:'Cyberpunk2077.exe'}),
    ])await assert.rejects(captureInterruptedCandidate(original,records,{...candidate,
      async observeHost(){const host=await candidate.observeHost();mutate(host);return host;}}),/INTERRUPTED_SESSION_|TRACKED_START_/);
    let edges=0;
    await assert.rejects(captureInterruptedCandidate(original,records,{...candidate,
      async observeHost(){const host=await candidate.observeHost();if(++edges===2)host.generation='10:23:456:679';return host;}
    }),/INTERRUPTED_SESSION_/);
    assert.equal(edges,2);
    for(const [name,mutate] of [
      ['read_deployment_automation',v=>v.idle=false],
      ['read_native_preflight',v=>v.updater.state='checking'],
      ['read_native_preflight',v=>v.extensions.loadedRows[0].path.value=plan.stage],
      ['read_native_preflight',v=>v.extensions.loadedRows.push(v.extensions.loadedRows[0])],
      ['read_native_preflight',v=>v.extensions.pendingRemovalCount=1],
      ['read_collection_health',v=>v.collectionSession.present=true],
    ]){
      let reads=0;
      await assert.rejects(captureInterruptedCandidate(original,records,{...candidate,async transport(method,args){
        const result=await candidate.transport(method,args);
        if(args.name===name && ++reads===2){
          const value=JSON.parse(result.content[0].text);mutate(value);result.content[0].text=JSON.stringify(value);
        }
        return result;
      }}),/TRACKED_WINDOW_(BUSY|UPDATER)|INTERRUPTED_SESSION_(DRIFT|EXTENSIONS)/);
      assert.equal(reads,2);
    }
    const {cleanEndUTC,databaseClosedUTC,...exit}=facts.exit;
    const {pid:mainPid,generation:mainGeneration,creationCim:mainCreationCim}=facts.current.snapshot.main;
    const resume={handoff:JSON.parse(JSON.stringify(first.handoff)),handoffSHA256:first.handoffSHA256,
      exit,stock:{mainPid,mainGeneration,mainCreationCim}};
    const post=(input=resume,source=records,options=services)=>captureInterruptedStock(original,source,input,options);
    const noHost={...services,observeHost:()=>assert.fail('read before trusted close')};
    for(const change of [x=>x.exit.forceUsed=true,x=>x.exit.exitCode=1,x=>x.exit.remainingPids=[mainPid],
      x=>x.exit.mainPid++,x=>x.handoff.prior.snapshot.context.profileId='other',x=>x.handoffSHA256=hash('other')]){
      const current=structuredClone(resume);change(current);
      await assert.rejects(post(current,records,noHost),/INTERRUPTED_(EXIT|HANDOFF)/);
    }
    await assert.rejects(post(resume,records,noHost),/INTERRUPTED_LOG/);
    await appendExit(lines.slice(0,2));
    await assert.rejects(post(resume,records,noHost),/INTERRUPTED_LOG/);
    await appendExit(lines.slice(2));
    await assert.rejects(before(),/INTERRUPTED_LOG/);
    await fs.mkdir(dir);
    await assert.rejects(post(),/INTERRUPTED_RETURN_EXISTS/);
    await fs.rmdir(dir);
    const altered=structuredClone(resume);altered.stock.mainPid++;
    await assert.rejects(post(altered),/INTERRUPTED_SESSION_/);
    await assert.rejects(post(resume,[{...records[0],links:3}]),/ARCHIVE_DEPLOYMENT|INTERRUPTED_PHYSICAL|NOT_EXPECTED_HARDLINK/);
    const other=join(plan.stage,'existing','third.reds');
    const changed=[{...records[0],links:3}];
    await fs.link(records[0].game,other);
    await assert.rejects(post(resume,changed),/INTERRUPTED_PHYSICAL/);
    await fs.unlink(other);
    await assert.rejects(post(resume,records,{...services,approval:hash('no')}),/INTERRUPTED_INPUT/);
    const {workflow,status,nativeEffects}=await post();
    assert.equal(status,'return_captured');
    assert.equal(nativeEffects,false);
    assert.deepEqual(workflow.returnReview.facts.exit,facts.exit);
    assert.deepEqual(workflow.returnReview.facts.current,facts.current);
    const {baseline,deployment}=workflow.returnReview.facts;
    assert.deepEqual(Object.values(baseline.files),Object.values(facts.baseline.files));
    const [{game,stage,nodeId,sha256}]=records;
    assert.equal(baseline.physicalSHA256,hash(JSON.stringify([{game,stage,nodeId,links:2,bytes:3,sha256}])));
    assert.equal(deployment.baselineSHA256,hash(JSON.stringify(baseline)));
    await assert.rejects(fs.stat(dir),{code:'ENOENT'});
    const draft=await recoverInterruptedSession(workflow,records,services);
    assert.equal(draft.status,'return_review_required');
    await assert.rejects(fs.stat(packet),{code:'ENOENT'});
    const {returnSHA256}=draft.summary;
    await fs.link(records[0].game,other);
    await fs.mkdir(dir);
    await fs.writeFile(packet,draft.returnBytes,{flag:'wx'});
    await assert.rejects(recoverInterruptedSession({...original,returnSHA256},changed,services),/ARCHIVE_DEPLOYMENT/);
    await fs.unlink(other);
    await fs.appendFile(log,lines[2]);
    await assert.rejects(post(),/INTERRUPTED_LOG|INTERRUPTED_RETURN_EXISTS/);
  }}));

test('recovered switch reads the exact candidate and stock captures after both archive moves',interruptionOptions,
  t=>stoppedWindow(t,{paired:true,onReturn:async({original,records,services,intent,facts,candidate,appendExit,lines})=>{
    const {captureInterruptedCandidate,captureInterruptedStock,inspectSettledPrefix}=
      await import('./tracked-interrupted-update.mjs');
    const {recoverInterruptedSession}=await import('./tracked-interrupted-archive.mjs');
    const first=await captureInterruptedCandidate(original,records,candidate);
    await appendExit(lines);
    const {cleanEndUTC,databaseClosedUTC,...exit}=facts.exit;
    const {pid:mainPid,generation:mainGeneration,creationCim:mainCreationCim}=facts.current.snapshot.main;
    const {workflow}=await captureInterruptedStock(original,records,{handoff:first.handoff,
      handoffSHA256:first.handoffSHA256,exit,stock:{mainPid,mainGeneration,mainCreationCim}},services);
    const draft=await recoverInterruptedSession(workflow,records,services);
    const review=await recoverInterruptedSession(workflow,records,{...services,returnApproval:draft.summary.returnApprovalSHA256});
    const {bindingSHA256,archiveSHA256:approval,returnSHA256}=review.summary;
    const done=await recoverInterruptedSession({...original,returnSHA256},records,{...services,approval,bindingSHA256});
    const {settledSHA256}=done.summary;
    const {prior,current}=workflow.returnReview.facts;
    const captures=JSON.parse(JSON.stringify({candidate:prior.capture,stock:current.capture}));
    const locations={file:original.file,runtime:original.approvedPlan.runtimeWorkspace,
      launchSHA256:original.launchSHA256,bindingSHA256,settledSHA256,returnSHA256};
    const proof=await inspectSettledPrefix(locations,captures);
    assert.deepEqual(proof.afterState,done.nextWindow.observation.baseline);
    assert.equal(proof.count,done.summary.registeredDisabled);
    assert.equal(proof.first.heldReceipts.length,done.summary.released+1);
    await proof.revalidate();
    await fs.writeFile(intent.dialogLock,'another session',{flag:'wx'});
    await assert.rejects(proof.revalidate(),/TRACKED_ARCHIVE_LOCATION/);
  }}));

test('review the stock return and publish it once before approving either lock',interruptionOptions,
  t=>stoppedWindow(t,{onReturn:async({original,records,services,settled,dir,packet,intent,pin,checkpointSHA256,facts,rebound})=>{
    const {recoverInterruptedSession}=await import('./tracked-interrupted-archive.mjs');
    const input={...original,returnReview:{checkpointSHA256,facts}};
    const run=(returnApproval,extras={})=>recoverInterruptedSession(input,records,{...services,returnApproval,...extras});
    const dry=await run();
    const {returnSHA256,returnApprovalSHA256}=dry.summary;
    assert.equal(dry.status,'return_review_required');
    assert.equal(returnSHA256,rebound.returnSHA256);
    assert.deepEqual(dry.returnBytes,rebound.bytes);
    assert.equal(dry.summary.settlementAllowed,false);
    assert.equal(dry.summary.archiveSteps,0);
    assert.equal(dry.summary.approved,false);
    assert.equal(dry.nextWindow,undefined);
    assert(!JSON.stringify(dry.summary).includes(original.approvedPlan.runtimeWorkspace));
    await assert.rejects(fs.stat(dir),{code:'ENOENT'});
    await assert.rejects(run(hash('stale')),/ARCHIVE_RETURN_APPROVAL/);
    await assert.rejects(run(returnApprovalSHA256,{approval:hash('wrong')}),/ARCHIVE_INPUT/);
    await assert.rejects(recoverInterruptedSession({...input,returnSHA256},records,services),/ARCHIVE_INPUT/);
    await assert.rejects(run(returnApprovalSHA256,{signal:AbortSignal.abort()}),{name:'AbortError'});
    const drift=structuredClone(input);
    drift.returnReview.facts.exit.forceUsed=true;
    await assert.rejects(recoverInterruptedSession(drift,records,services),/INTERRUPTED_EXIT/);
    drift.returnReview.facts.exit.forceUsed=false;
    drift.returnReview.checkpointSHA256=hash('replaced');
    await assert.rejects(recoverInterruptedSession(drift,records,services),/INTERRUPTED_CHECKPOINT/);
    const foreign=join(original.approvedPlan.runtimeWorkspace,'local-state','vortex-agent-build',
      'receipts','native-dialog-control','fresh.completion.json');
    await fs.writeFile(foreign,'{}',{flag:'wx'});
    await assert.rejects(run(returnApprovalSHA256),/ARCHIVE_RETURN_APPROVAL/);
    await fs.rename(foreign,join(original.approvedPlan.runtimeWorkspace,'retained-control.json'));
    await assert.rejects(fs.stat(dir),{code:'ENOENT'});
    await fs.mkdir(dir);
    await assert.rejects(run(returnApprovalSHA256),/INTERRUPTED_RETURN_EXISTS/);
    await fs.rmdir(dir);
    dry.returnBytes.fill(0);
    const archive=await run(returnApprovalSHA256);
    assert.equal(archive.status,'archive_review_required');
    assert.equal(archive.summary.returnSHA256,returnSHA256);
    assert.equal(archive.summary.archiveSteps,0);
    assert.deepEqual(await fs.readFile(packet),rebound.bytes);
    const generation=await fs.lstat(packet,{bigint:true});
    await assert.rejects(run(returnApprovalSHA256),/INTERRUPTED_RETURN_EXISTS/);
    const observed=await recoverInterruptedSession({...original,returnSHA256},records,services);
    assert.deepEqual(observed,archive);
    assert.equal((await fs.lstat(packet,{bigint:true})).ctimeNs,generation.ctimeNs);
    assert.equal(await pin(packet),returnSHA256);
    await fs.stat(intent.dialogLock);
    await fs.stat(intent.ordinaryLock);
    await assert.rejects(fs.stat(settled),{code:'ENOENT'});
  }}));

test('recover a durable return after controller exit without republishing it',interruptionOptions,
  t=>stoppedWindow(t,{onReturn:async({original,records,services,settled,packet,intent,pin,checkpointSHA256,facts})=>{
    const {recoverInterruptedSession}=await import('./tracked-interrupted-archive.mjs');
    const input={...original,returnReview:{checkpointSHA256,facts}};
    const {summary}=await recoverInterruptedSession(input,records,services);
    const {returnSHA256,returnApprovalSHA256:returnApproval}=summary;
    const locks=[intent.dialogLock,intent.ordinaryLock];
    const stamps=()=>Promise.all(locks.map(file=>fs.lstat(file,{bigint:true}).then(s=>[s.dev,s.ino,s.ctimeNs])));
    const before=await stamps();
    await interruptController({input,records,services,until:packet,approvals:{returnApproval}});
    assert.equal(await pin(packet),returnSHA256);
    const published=await fs.lstat(packet,{bigint:true});
    await assert.rejects(recoverInterruptedSession(input,records,{...services,returnApproval}),/RETURN_EXISTS/);
    const review=await recoverInterruptedSession({...original,returnSHA256},records,services);
    assert.equal(review.status,'archive_review_required');
    assert.equal(review.summary.movedLanes,0);
    assert.equal((await fs.lstat(packet,{bigint:true})).ctimeNs,published.ctimeNs);
    await assert.rejects(fs.stat(settled),{code:'ENOENT'});
    assert.deepEqual(await stamps(),before);
  }}));

async function stoppedWindow(t,{archive,onReturn,paired=false}={}){
    const {captureSealedUpdatePrefix}=await import('./tracked-remaining-review.mjs');
    const {reviewInterruptedUpdate,captureInterruptedCheckpoint,prepareInterruptedReturn}=
      await import('./tracked-interrupted-update.mjs');
    const {observeOrdinary}=await import('./tracked-owner-close-readiness.mjs');
    const requestIds=['previous-0','previous-1','previous-2'];
    const disk=await settledDisk(t,{update:true,second:true});
    const {gamePath,stagingPath}=disk.context;
    const game=join(gamePath,'r6','old.reds'),stage=join(stagingPath,'existing','r6','old.reds');
    await fs.mkdir(join(gamePath,'r6'));
    await fs.mkdir(join(stagingPath,'existing','r6'),{recursive:true});
    await fs.writeFile(stage,'old',{flag:'wx'});
    await fs.link(stage,game);
    const {dev,ino}=await fs.stat(game,{bigint:true});
    const records=[{game,stage,nodeId:dev+':'+ino,bytes:3,links:2,sha256:hash('old')}];
    await fs.writeFile(join(gamePath,'vortex.deployment.json'),JSON.stringify({
      gameId:disk.context.gameId,stagingPath,targetPath:gamePath,deploymentMethod:'hardlink_activator',
      files:[{source:'existing',relPath:'r6/old.reds'}]}));
    const runtime=fixtures.fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'interrupted-');
    const build=join(runtime,'local-state','vortex-agent-build');
    const dir=join(build,'tracked-owners-interrupted-'+sessionId);
    const settled=join(build,'tracked-owners-settled-'+sessionId);
    const hostLogIdentity='42:9:138134143434234321';
    const startup={mainPid:325,mainGeneration:'134410176000000000',hostLogIdentity,
      queryReadyUTC:'2026-12-06T08:00:02.321Z',setupCompleteUTC:'2026-12-06T08:00:03.321Z',
      persistenceVerified:false,bytes:3571,sha256:hash('startup')};
    disk.patches['start-observed.json']={hostLogIdentity};
    disk.patches['window-intent.json']={persistenceStartup:startup,atUTC:'2026-12-06T08:01:50.000Z'};
    const {file,launchSHA256,plan,emit,root}=await fixture(t,['released','renderer_sealed','no_intent_observed'],{
      patch:disk.patches,async prepare(p,write,locate){
        const {update}=await disk.prepare(p,requestIds);
        if(paired){
          const log=locate('host-start.log'),prefix='isolated startup evidence\n';
          await fs.writeFile(log,prefix,{flag:'wx'});
          const node=await fs.stat(log,{bigint:true});
          const identity=[node.dev,node.ino,node.birthtimeNs].join(':');
          disk.patches['start-observed.json'].hostLogIdentity=identity;
          Object.assign(startup,{hostLogIdentity:identity,bytes:Buffer.byteLength(prefix),sha256:hash(prefix)});
          p.resources=win32.join(win32.dirname(p.exe),'resources');
        }
        p.runtimeWorkspace=runtime;
        p.deadline=Date.parse('2026-12-06T08:02:00.000Z');
        p.userData=join(runtime,'test-data');
        await write('UPDATE-REVIEW.json',update.review);
        p.preflightSHA256=await write('baseline.json',update.observation);
      }});
    const local=join(build,'receipts');
    await fs.mkdir(join(local,'native-dialog-control'),{recursive:true});
    await fs.mkdir(dir);
    const send=(name,value)=>fs.writeFile(name,JSON.stringify(value),{flag:'wx'});
    const pin=async name=>hash(await fs.readFile(name));
    const read=async name=>JSON.parse(await fs.readFile(file(name)));
    const input={file:file('LAUNCH.json'),launchSHA256,approvedPlan:plan,requestIds};
    const {index,sessionId:session,...binding}=await read('command-1.json');
    const base=binding.operationId,workerPid=412;
    const custodyStopSHA256=await emit(base+'.custody-stop.json',{schema:'tracked-owner-custody-stop/1',sessionId:session,index,
      exitCode:73,exitSignal:null,workerPid,nativeReceiptSHA256:await pin(file(base+'.renderer.json')),
      frame:{phase:'custody_closed_after_eof',...binding,workerPid,closed:true,retainedHandles:0,poisoned:false,closeUncertain:false}});
    const start=await read('start-observed.json'),intent=await read('window-intent.json');
    const originalIntent=await fs.readFile(file('window-intent.json'));
    const lock=async(lane,target)=>{
      await send(target,{schema:'tracked-owner-window-lock/1',lane,ledger:root,sessionId,launchSHA256});
      return observeOrdinary(target);
    };
    const dialog=await lock('native-dialog',intent.dialogLock),ordinary=await lock('ordinary',intent.ordinaryLock);
    const snapshot=(host,exe,capture)=>({main:{name:'Vortex.exe',parent:520,pid:host.mainPid,generation:host.mainGeneration,
      role:'main',creationCim:host.mainCreationCim,exe},bundle:start.retainedBundleSHA256,manifest:plan.deploymentManifestSHA256,
      context:disk.context,stateSHA:capture.observation.afterStateSHA256,inventoryCount:capture.packet.after.state.raw.downloads.length});
    for(const [delta,code] of [
      [{persistenceStartup:undefined},/SWITCH_STARTUP/],
      [{persistenceStartup:{...startup,mainPid:321}},/SWITCH_STARTUP/],
      [{atUTC:new Date(plan.deadline).toISOString()},/SWITCH_STARTUP/],
      [{rendererGeneration:String(BigInt(start.mainGeneration)-1n)},/INTERRUPTED_RENDERER/],
      [{rendererGeneration:String(BigInt(start.mainGeneration)+1110000000n)},/INTERRUPTED_RENDERER/],
    ]){
      await fs.writeFile(file('window-intent.json'),JSON.stringify({...intent,...delta}));
      const capture=await captureSealedUpdatePrefix(disk.read,input);
      await assert.rejects(captureInterruptedCheckpoint(input,{snapshot:snapshot(start,plan.exe,capture),capture}),code);
    }
    await fs.writeFile(file('window-intent.json'),originalIntent);
    const stale=await captureSealedUpdatePrefix(disk.read,input);
    const heldFile=file('command-1.json');
    await fs.writeFile(heldFile,await fs.readFile(heldFile));
    const a=await captureSealedUpdatePrefix(disk.read,input);
    const b=await captureSealedUpdatePrefix(disk.read,input,a.observation.prefixSHA256);
    const manifestSHA256=plan.deploymentManifestSHA256;
    const generation=n=>String((BigInt(Date.parse(intent.atUTC))+11644473600000n)*10000n+BigInt(n)*10000000n);
    const stock={stockExecutable:win32.join(runtime,'official','Vortex.exe'),stockExeSHA256:start.stockExeSHA256,
      stockAppAsarSHA256:start.stockAppAsarSHA256,previousMainPid:start.mainPid,previousMainGeneration:start.mainGeneration,
      mainPid:521,mainGeneration:generation(5),mainCreationCim:creation(generation(5)),
      heldLockSHA256:ordinary.sha256,heldDialogLockSHA256:dialog.sha256};
    const baseline={manifestSHA256,files:{'r6/old.reds':{device:Number(dev),fileIndex:Number(ino),owner:'existing',sha256:hash('old'),bytes:3}}};
    const deployment={schema:'tracked-owner-protected-deployment/1',manifestSHA256,profileId,hardlinkIdentityAndBytesMatch:true,
      newOwnersDeployed:false,nativeEffects:false,bytes:3,files:1,baselineSHA256:hash(JSON.stringify(baseline))};
    const after={snapshot:snapshot(stock,stock.stockExecutable,b),comparison:b.observation};
    const proof={schema:'tracked-interrupted-return/1',sessionId,launchSHA256,custodyStopSHA256,ledgerSHA256:a.report.ledgerSHA256,
      startSHA256:await pin(file('start-observed.json')),windowIntentSHA256:await pin(file('window-intent.json')),
      before:{snapshot:snapshot(start,plan.exe,a),comparison:a.observation},after,stock,baseline,deployment,
      exit:{mainPid:start.mainPid,mainGeneration:start.mainGeneration,forceUsed:false,exitCode:0,exitSignal:null,remainingPids:[],
        cleanEndUTC:creation(generation(1)),databaseClosedUTC:creation(generation(2)),observedAtUTC:creation(generation(3))},
      review:{trackedOwnerOrdinaryLockGeneration:ordinary.generation,trackedOwnerDialogLockGeneration:dialog.generation}};
    const packet=join(dir,'RETURN.json');
    const prior={snapshot:proof.before.snapshot,capture:a},current={snapshot:after.snapshot,capture:b};
    const facts={prior,current,exit:proof.exit,baseline,deployment,
      stockExeSHA256:stock.stockExeSHA256,stockAppAsarSHA256:stock.stockAppAsarSHA256};
    // The full inventory includes another game's download.
    assert.equal(prior.snapshot.inventoryCount,a.observation.inventoryRows+1);
    await assert.rejects(captureInterruptedCheckpoint(input,{...prior,capture:stale}),/INTERRUPTED_CAPTURE/);
    const checkpoint=await captureInterruptedCheckpoint(input,prior);
    const names=await fs.readdir(root);
    const draft=await prepareInterruptedReturn(input,checkpoint,facts);
    assert.deepEqual(JSON.parse(draft.bytes),proof);
    assert.equal(draft.status,'return_review_required');
    assert.equal(draft.returnSHA256,hash(draft.bytes));
    assert.deepEqual(await fs.readdir(root),names);
    assert.deepEqual(await fs.readdir(dir),[]);
    for(const key of ['approved','settlementAllowed','retryAllowed','nativeEffects'])assert.equal(draft[key],false,key);
    await assert.rejects(prepareInterruptedReturn(input,hash('other'),facts),/INTERRUPTED_CHECKPOINT/);
    await assert.rejects(prepareInterruptedReturn({...input,apply:true},checkpoint,facts),/INTERRUPTED_INPUT/);
    await assert.rejects(prepareInterruptedReturn(input,checkpoint,{...facts,stockExeSHA256:hash('other')}),/INTERRUPTED_HOST/);
    await assert.rejects(prepareInterruptedReturn(input,checkpoint,{...facts,exit:{...proof.exit,forceUsed:true}}),
      /INTERRUPTED_EXIT/);
    for(const tamper of [
      x=>x.snapshot.manifest=hash('other'),x=>x.snapshot.context.profileId='other',x=>x.snapshot.main.exe=stock.stockExecutable,
      x=>x.snapshot.inventoryCount=a.observation.inventoryRows,x=>x.capture.observation.retryAllowed=true,
      x=>x.capture.report.ledgerSHA256=hash('other'),x=>x.capture.report.custodyStopSHA256=hash('other'),
      x=>x.capture.packet.after.state.raw.downloads.pop(),x=>x.capture.packet.plan.userData=runtime,
    ]){
      const changed=structuredClone(prior);
      tamper(changed);
      await assert.rejects(captureInterruptedCheckpoint(input,changed),/TRACKED_(INTERRUPTED|COUNTS|READBACK)/);
    }
    await assert.rejects(prepareInterruptedReturn(input,checkpoint,{...facts,current:prior}),/TRACKED_INTERRUPTED_CAPTURE/);
    const baselineBytes=await fs.readFile(file('baseline.json'));
    await fs.appendFile(file('baseline.json'),' ');
    await assert.rejects(captureInterruptedCheckpoint(input,prior),/RECOVERY_BASELINE_PIN/);
    await fs.writeFile(file('baseline.json'),baselineBytes);
    await assert.rejects(prepareInterruptedReturn(input,checkpoint,facts),/INTERRUPTED_CHECKPOINT/);
    const renewed=await captureInterruptedCheckpoint(input,prior);
    const lockBytes=await fs.readFile(intent.dialogLock);
    await fs.writeFile(intent.dialogLock,lockBytes);
    await assert.rejects(prepareInterruptedReturn(input,renewed,facts),/INTERRUPTED_CHECKPOINT/);
    // Refresh the separately produced test packet for all subsequent checks.
    proof.review.trackedOwnerDialogLockGeneration=(await observeOrdinary(intent.dialogLock)).generation;
    dialog.generation=proof.review.trackedOwnerDialogLockGeneration;
    const rebound=await prepareInterruptedReturn(input,await captureInterruptedCheckpoint(input,prior),facts);
    assert.deepEqual(JSON.parse(rebound.bytes),proof);
    const {reviewInterruptedSession}=await import('./tracked-interrupted-update.mjs');
    // Simulate only the outer host and authenticated transport. This test still
    // executes the ordinary file, inventory, archive, custody and NTFS checks.
    const host={runtimeWorkspace:runtime,userData:plan.userData,stockExecutable:stock.stockExecutable,
      adapterSHA256:start.retainedBundleSHA256,generation:'10:23:456:678',listenerPid:522,processes:[after.snapshot.main,
        {...after.snapshot.main,role:'renderer',pid:522,parent:stock.mainPid,generation:generation(6),creationCim:creation(generation(6))}]};
    const observed=[],tools=[];
    const quiet={
      read_local_install_readiness:{hostVersion:'2.12.0',sourceAdmissionVerified:true,nativeEffects:false,localArchiveInstallSupported:true},
      read_native_dialog:{schema:'native-dialog-readiness/1',status:'empty',queueSize:0,eligibleActions:[]},
    };
    const services={
      async observeHost(){observed.push('host');return structuredClone(host);},
      async transport(method,{name,arguments:args}){
        assert.equal(method,'tools/call');
        tools.push(name);
        const value=name==='health'?{...await disk.read(name,args),protocol:'vortex-agent/1',rendererAppVersion:'2.12.0'}
          :Object.hasOwn(quiet,name)?structuredClone(quiet[name]):await disk.read(name,args);
        if(paired && name==='read_native_preflight')value.extensions={available:true,complete:true,pendingRemovalCount:0,
          loadedRows:[{effectiveId:'vortex-agent',dynamic:{present:true,value:true},path:{present:true,
            value:join(plan.userData,'plugins','vortex-agent')}}]};
        return {content:[{type:'text',text:JSON.stringify(value)}]};
      },
    };
    if(onReturn){
      await fs.rmdir(dir);
      const log=file('host-start.log');
      const lines=[['INFO','Vortex closing',1],['INFO','clean application end',1],['DEBG','duckdb-singleton: closed',2]]
        .map(([level,text,seconds])=>creation(generation(seconds))+' ['+level+'] [MAIN] '+text+' \r\n');
      const appendExit=lines=>fs.appendFile(log,lines.join(''));
      const candidate={...services,async observeHost(){
        const main=prior.snapshot.main;
        return structuredClone({...host,listenerPid:intent.rendererPid,exeSHA256:plan.exeSHA256,
          appAsarSHA256:plan.appAsarSHA256,processes:[main,{...main,role:'renderer',pid:intent.rendererPid,
            parent:main.pid,generation:intent.rendererGeneration,creationCim:creation(intent.rendererGeneration)}]});
      }};
      return onReturn({original:input,records,services,settled,dir,packet,intent,pin,candidate,appendExit,log,lines,
        checkpointSHA256:await captureInterruptedCheckpoint(input,prior),facts,rebound});
    }
    await fs.writeFile(packet,rebound.bytes,{flag:'wx'});
    await assert.rejects(prepareInterruptedReturn(input,checkpoint,facts),/INTERRUPTED_RETURN_EXISTS/);
    const withoutReplay=await reviewInterruptedUpdate(disk.read,{...input,returnSHA256:rebound.returnSHA256});
    assert.equal(withoutReplay.status,'lock_review_required');
    for(const change of [
      d=>d.before.snapshot.context.profileId='other',d=>d.exit.forceUsed=true,d=>d.exit.remainingPids.push(325),
      d=>d.exit.cleanEndUTC=creation(generation(-1)),d=>d.exit.databaseClosedUTC=creation(generation(6)),d=>d.stock.stockAppAsarSHA256=hash('another'),
      d=>d.baseline.files['r6/old.reds'].sha256=hash('new'),d=>d.after.comparison.registeredDisabled=3,
      d=>d.review.trackedOwnerDialogLockGeneration=ordinary.generation,d=>d.custodyStopSHA256=hash('elsewhere'),
    ]){
      const clone=structuredClone(proof);
      change(clone);
      await fs.writeFile(packet,JSON.stringify(clone));
      await assert.rejects(reviewInterruptedUpdate(()=>assert.fail(),{...input,returnSHA256:await pin(packet)}),
        /TRACKED_(INTERRUPTED|COUNTS)/,String(change));
    }
    await fs.writeFile(packet,JSON.stringify(proof));
    const returnSHA256=input.returnSHA256=await pin(packet);
    // A previous attempt can stop after its intent, before either lock moves.
    // Do not mistake its journal (or a contradictory terminal) for a clean slate.
    await fs.mkdir(settled);
    for(const name of ['native-dialog.intent.json','INTERRUPTED.json','COMPLETE.json']){
      await send(join(settled,name),{sessionId});
      await assert.rejects(reviewInterruptedUpdate(()=>assert.fail(),input),/TRACKED_INTERRUPTED_ARCHIVE_STARTED/);
      await fs.unlink(join(settled,name));
    }
    await fs.rmdir(settled);
    const pending=await reviewInterruptedUpdate(disk.read,input);
    let checked=false;
    await assert.rejects(reviewInterruptedUpdate(async(name,args)=>{
      if(!checked){
        await fs.mkdir(settled);
        await send(join(settled,'native-dialog.intent.json'),{sessionId});
        checked=true;
      }
      return disk.read(name,args);
    },input),/TRACKED_INTERRUPTED_ARCHIVE_STARTED/);
    assert.equal(checked,true);
    await fs.unlink(join(settled,'native-dialog.intent.json'));
    await fs.rmdir(settled);
    assert.equal(pending.status,'lock_review_required');
    assert.equal(pending.input,undefined);
    assert.equal(pending.settlementAllowed,false);
    if(archive)return archive({input,records,services,settled,intent,pin,reviewInterruptedSession});
    const active=await reviewInterruptedSession(input,services);
    assert.equal(active.status,'lock_review_required');
    assert.equal(active.nextWindow,undefined);
    assert.equal(active.summary.remaining,1);
    assert.equal(active.summary.settlementAllowed,false);
    assert.equal(active.summary.retryAllowed,false);
    assert.equal(active.summary.registeredDisabled,2);
    assert.equal(active.summary.released,1);
    assert.equal(active.summary.returnSHA256,returnSHA256);
    assert.equal(active.summary.nativeEffects,false);
    assert.equal(active.summary.approved,false);
    assert(!JSON.stringify(active.summary).includes(runtime));
    assert(!JSON.stringify(active.summary).includes(profileId));
    assert.ok(observed.length>=2);
    assert.equal(tools.filter(k=>k==='read_native_dialog').length,2);
    assert.equal(tools.filter(k=>k==='read_local_install_readiness').length,2);
    assert.equal(tools.filter(k=>k==='read_tracked_nexus_original').length,3);
    const bad={...input,returnSHA256:hash('wrong proof')};
    const cancelledBeforeRead=AbortSignal.abort(Error('cancelled before evidence'));
    await assert.rejects(reviewInterruptedSession(bad,{...services,signal:cancelledBeforeRead}),
      /cancelled before evidence/);
    const beforeReads=tools.length;
    await assert.rejects(reviewInterruptedSession(bad,services),/INTERRUPTED_PIN/);
    await assert.rejects(reviewInterruptedSession({...input,apply:true},services),/INTERRUPTED_SESSION_INPUT/);
    await assert.rejects(reviewInterruptedSession({...input,approvedPlan:{...plan,python:join(runtime,'other.exe')}},services),
      /INTERRUPTED_PLAN/);
    for(const tamper of [
      h=>h.processes[0].pid++,h=>h.processes[0].generation=generation(7),
      h=>h.processes[0].exe=plan.exe,h=>h.stockExecutable=plan.exe,
      h=>h.listenerPid=stock.mainPid,h=>h.processes[1].parent=416,
      h=>h.processes.push({name:'Cyberpunk2077.exe',pid:100}),
      h=>h.processes.push({...h.processes[0],pid:911}),
      h=>h.runtimeWorkspace=join(runtime,'foreign'),h=>h.userData=join(runtime,'other'),
      h=>h.adapterSHA256=hash('mismatch'),
    ]){
      const changed=structuredClone(host);tamper(changed);
      await assert.rejects(reviewInterruptedSession(input,{...services,observeHost:async()=>changed}),
        /INTERRUPTED_SESSION_HOST/,String(tamper));
    }
    assert.equal(tools.length,beforeReads);
    for(const [name,mutate] of [
      ['health',r=>r.rendererAppVersion='2.11.0'],['health',r=>r.profileId='other'],
      ['read_native_dialog',r=>r.queueSize=1],['read_native_host_activity',r=>r.activity.otherActivityCount=1],
      ['read_local_install_readiness',r=>r.sourceAdmissionVerified=false],
      ['read_native_preflight',r=>r.updater.state='downloading'],
      ['read_deployment_automation',r=>r.enabled=true],
      ['read_collection_health',r=>r.collectionSession.present=true],
    ]){
      const transport=async(method,params)=>{
        const result=await services.transport(method,params);
        if(params.name===name){
          const value=JSON.parse(result.content[0].text);mutate(value);
          return {structuredContent:value};
        }
        return result;
      };
      await assert.rejects(reviewInterruptedSession(input,{...services,transport}),/TRACKED_(INTERRUPTED|WINDOW)_/,name);
    }
    const abort=new AbortController();
    const cancelled=async(method,params)=>{
      abort.abort(Error('stop read'));
      return services.transport(method,params);
    };
    await assert.rejects(reviewInterruptedSession(input,{...services,signal:abort.signal,transport:cancelled}),/stop read/);
    const {readbackSHA256,deploymentSHA256}=pending;
    await fs.mkdir(settled);
    const receipt=join(settled,'INTERRUPTED.json');
    const result={schema:'tracked-interrupted-settlement/1',sessionId,launchSHA256,returnSHA256,readbackSHA256,
      deploymentSHA256,ordinaryLockArchived:true,dialogLockArchived:true,installedDisabled:2,released:1,windowCompleted:false};
    await send(receipt,result);
    input.settledSHA256=await pin(receipt);
    await assert.rejects(reviewInterruptedUpdate(()=>assert.fail(),input),/ACTIVE_LANE/);
    for(const [lane,source,{generation,sha256}] of [['native-dialog',intent.dialogLock,dialog],['ordinary',intent.ordinaryLock,ordinary]]){
      const destination=join(settled,lane+'.mutation.lock');
      await send(join(settled,lane+'.intent.json'),{schema:'tracked-owner-lock-archive-intent/1',sessionId,lane,source,destination,
        sha256,generation,readbackSHA256,deploymentSHA256,atUTC:creation(stock.mainGeneration)});
      await fs.rename(source,destination);
      await send(join(settled,lane+'.result.json'),{sessionId,lane,path:destination,sha256,confirmed:true});
    }
    const strayBinding=join(settled,'BINDING.json');
    await fs.writeFile(strayBinding,'null',{flag:'wx'});
    await assert.rejects(reviewInterruptedSession(input,services),/INTERRUPTED_ARCHIVE_STARTED/);
    await fs.rename(strayBinding,join(runtime,'retained-stray-strayBinding.json'));
    const reviewed=await reviewInterruptedUpdate(disk.read,input);
    assert.equal(reviewed.status,'review_required');
    assert.equal(reviewed.approved,false);
    assert.equal(reviewed.retryAllowed,false);
    assert.deepEqual(reviewed.input.sources.flatMap(s=>s.packages.map(p=>p.requestId)),['previous-2']);
    assert.deepEqual(reviewed.draft.rows.map(r=>r.selection.downloadId),[plan.rows[2].selection.downloadId]);
    assert.notEqual(reviewed.draft.rows[0].requestSHA256,plan.rows[2].requestSHA256);
    const ready=await reviewInterruptedSession(input,services);
    assert.equal(ready.status,'review_required');
    assert.deepEqual(ready.nextWindow.input,reviewed.input);
    assert.equal(ready.nextWindow.draft.approved,false);
    assert.equal(ready.nextWindow.draft.nativeEffects,false);
    assert.equal(ready.summary.settledSHA256,input.settledSHA256);
    assert.deepEqual(ready.nextWindow.draft.rows.map(r=>r.selection.downloadId),[plan.rows[2].selection.downloadId]);
    assert.deepEqual(ready.nextWindow.observation.baseline,reviewed.observation.baseline);
    assert.equal(ready.summary.nextInputSHA256,hash(JSON.stringify(ready.nextWindow.input)));
    assert.equal(ready.summary.nextObservationSHA256,hash(JSON.stringify(ready.nextWindow.observation)));
    assert.equal(ready.summary.nextDraftSHA256,hash(JSON.stringify(ready.nextWindow.draft)));
    assert.equal(ready.summary.requestCount,3);
    assert.equal(ready.summary.launchSHA256,launchSHA256);
    assert(!JSON.stringify(ready.summary).includes(plan.rows[0].selection.downloadId));
    let samples=0;
    await assert.rejects(reviewInterruptedSession(input,{...services,observeHost:async()=>{
      const copy=structuredClone(host);
      if(++samples>1)copy.processes[1].generation=generation(7);
      return copy;
    }}),/INTERRUPTED_SESSION_HOST/);
    let observations=0;
    await assert.rejects(reviewInterruptedSession(input,{...services,transport:async(method,params)=>{
      if(params.name==='read_native_dialog'&&++observations===2)
        return {structuredContent:{schema:'native-dialog-readiness/1',status:'ready',queueSize:1}};
      return services.transport(method,params);
    }}),/INTERRUPTED_SESSION_DIALOG/);
    assert(tools.every(tool=>['health','read_collection_health','read_native_host_activity','read_inventory_page',
      'read_native_preflight','read_collection_release_state','read_tracked_nexus_original','read_deployment_automation',
      'read_native_dialog','read_local_install_readiness','reconcile_operation'].includes(tool)));
    for(const delta of [{profileId:'switched'},{rendererAppVersion:'2.11.0'},{protocol:'other'},{renderer:true}]){
      let activityChecks=0,switched=false,finalRead=false;
      await assert.rejects(reviewInterruptedSession(input,{...services,
        async observeHost(){
          const current=structuredClone(host);
          if(delta.renderer && finalRead)current.processes[1].generation=generation(7);
          return current;
        },
        async transport(method,params){
          if(params.name==='read_native_dialog')activityChecks++;
          const result=await services.transport(method,params);
          if(activityChecks===2 && params.name==='read_native_preflight')switched=true;
          if(switched && params.name==='health'){
            finalRead=true;
            if(!delta.renderer)return {structuredContent:{...JSON.parse(result.content[0].text),...delta}};
          }
          return result;
        },
      }),delta.renderer?/INTERRUPTED_SESSION_HOST/:/TRACKED_(RECOVERY|INTERRUPTED_SESSION)_CONTEXT/);
      assert(finalRead);
    }
    let dialogs=0;
    await assert.rejects(reviewInterruptedSession(input,{...services,transport:async(method,params)=>{
      if(params.name==='read_native_dialog'&&++dialogs===2){
        // The would-be destination appears while stock activity is rechecked.
        await fs.mkdir(join(plan.stage,plan.rows[2].selection.ownerId));
      }
      return services.transport(method,params);
    }}),/TRACKED_READBACK_(?:STAGE|DISK)/);
    assert.equal(dialogs,2);
    await fs.writeFile(receipt,JSON.stringify({...result,installedDisabled:1}));
    await assert.rejects(reviewInterruptedUpdate(()=>assert.fail(),{...input,settledSHA256:await pin(receipt)}),/SETTLEMENT/);
}

test('worker closure is independently pinned and never upgrades a sealed update to released',
  {skip:process.platform!=='win32'||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {captureSealedUpdatePrefix}=await import('./tracked-remaining-review.mjs');
    const requestIds=['previous-0','previous-1','previous-2'];
    const disk=await settledDisk(t,{update:true,second:true});
    const {file,launchSHA256,plan,emit,read}=await fixture(t,['released','renderer_sealed','no_intent_observed'],{
      patch:disk.patches,async prepare(p,write){
        const {update}=await disk.prepare(p,requestIds);
        await write('UPDATE-REVIEW.json',update.review);
        p.preflightSHA256=await write('baseline.json',update.observation);
      }});
    const input={file:file('LAUNCH.json'),launchSHA256,approvedPlan:plan,requestIds};
    const {observation:initial}=await captureSealedUpdatePrefix(disk.read,input);
    const {sessionId,index,...binding}=JSON.parse(await fs.readFile(file('command-1.json')));
    const workerPid=345,base=binding.operationId;
    const frame={...binding,workerPid,phase:'custody_closed_after_eof',closed:true,retainedHandles:0,
      poisoned:false,closeUncertain:false};
    const nativeReceiptSHA256=hash(await fs.readFile(file(base+'.renderer.json')));
    const stop={schema:'tracked-owner-custody-stop/1',sessionId,index,workerPid,nativeReceiptSHA256,
      exitCode:73,exitSignal:null,frame};
    const name=base+'.custody-stop.json';
    const pin=await emit(name,stop);
    const {report,observation}=await captureSealedUpdatePrefix(disk.read,input);
    assert.equal(report.custodyStopSHA256,pin);
    assert.equal(observation.phase,'renderer_sealed');
    assert.equal(observation.registeredDisabled,2);
    assert.equal(observation.released,1);
    assert.equal(observation.settlementAllowed,false);
    await assert.rejects(captureSealedUpdatePrefix(disk.read,input,initial.prefixSHA256),/PREFIX_CHANGED/);
    for(const delta of [{sessionId:'1'.repeat(32)},{index:0},{workerPid:333},
      ...[321,325,4294967296].map(workerPid=>({workerPid,frame:{...frame,workerPid}})),{exitCode:0},{exitSignal:'SIGTERM'},
      {nativeReceiptSHA256:hash('wrong')},{extra:true},...[{heldReceiptSHA256:hash('other')},{closed:false},
        {retainedHandles:1},{closeUncertain:true},{poisoned:true},{requestSHA256:hash('lost')}].map(x=>({frame:{...frame,...x}}))]){
      await fs.writeFile(file(name),JSON.stringify({...stop,...delta}));
      await assert.rejects(read(),/TRACKED_BATCH_CUSTODY_STOP/);
    }
  });

test('lost controller confirmation binds two independent observations without releasing or replaying',
  {skip:process.platform!=='win32'||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {captureSealedUpdatePrefix,compareTrackedUpdatePrefix}=await import('./tracked-remaining-review.mjs');
    const requestIds=['previous-0','previous-1','previous-2'];
    for(const phase of ['renderer_sealed','registration','release_intent']){
      const disk=await settledDisk(t,{update:true,second:true});
      const {file,launchSHA256,plan}=await fixture(t,['released',phase,'no_intent_observed'],{
        patch:disk.patches,async prepare(p,write){
          const {update}=await disk.prepare(p,requestIds);
          await write('UPDATE-REVIEW.json',update.review);
          p.preflightSHA256=await write('baseline.json',update.observation);
        }});
      const input={file:file('LAUNCH.json'),launchSHA256,approvedPlan:plan,requestIds};
      const allowed=new Set(['health','read_collection_release_state','read_inventory_page',
        'read_tracked_nexus_original','reconcile_operation']);
      const read=(name,args)=>{assert.ok(allowed.has(name),name);return disk.read(name,args);};
      const names=await fs.readdir(file(''));
      const {packet,report,observation:first}=await captureSealedUpdatePrefix(read,input);
      assert.throws(()=>compareTrackedUpdatePrefix(packet,report),/TRACKED_REMAINING_PHASE/);
      assert.equal(first.status,'held');
      assert.equal(first.phase,phase);
      assert.equal(first.released,1);
      assert.equal(first.registeredDisabled,2);
      assert.equal(first.unobserved,1);
      assert.equal(first.priorMatched,false);
      assert.deepEqual(first.installed.map(r=>r.nexusFileId),[997,998]);
      for(const field of ['retryAllowed','settlementAllowed','nativeEffects','persistenceVerified'])
        assert.equal(first[field],false,field);
      assert.match(report.protectedDiskSHA256,/^[a-f0-9]{64}$/);
      const again=await captureSealedUpdatePrefix(read,input,first.prefixSHA256);
      assert.deepEqual(again.observation,{...first,priorMatched:true});
      assert.deepEqual(await fs.readdir(file('')),names);
      if(phase==='renderer_sealed'){
        await assert.rejects(captureSealedUpdatePrefix(read,input,hash('unrelated')),/PREFIX_CHANGED/);
        await assert.rejects(captureSealedUpdatePrefix(()=>assert.fail(),input,null),/PREFIX_PIN/);
        await assert.rejects(captureSealedUpdatePrefix(async(name,args)=>{
          const value=await read(name,args);
          if(name==='read_inventory_page'){
            const item=value.rows.find(r=>r.id===plan.rows[1].selection.downloadId);
            if(item)delete item.installedModId;
          }
          return value;
        },input),/OWNER_PREFIX|MARKER|PROGRESS|INVENTORY|LINK/);
        const row=plan.rows[1];
        const target=join(plan.stage,row.selection.ownerId,row.files[0].path);
        const bytes=await fs.readFile(target);
        await fs.writeFile(target,bytes);
        await assert.rejects(captureSealedUpdatePrefix(read,input,first.prefixSHA256),/PREFIX_CHANGED/);
      }
    }
  });

test('recheck a settled three-ZIP batch through original receipts, retained bytes and fresh route preflight',
  {skip:process.platform!=='win32'||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {reviewRemainingBatch}=await import('./tracked-remaining-review.mjs');
    const disk=await settledDisk(t);
    const input=await settledFixture(t,disk.patches,undefined,disk);
    const {diskReview,draft,observation}=await reviewRemainingBatch(disk.read,input);
    assert.deepEqual(draft.packages.map(p=>p.fileId),[998,999]);
    assert.equal(diskReview.quarantinedFilesVerified,2);
    assert.equal(diskReview.originalArchivesVerified,3);
    assert.equal(diskReview.releasedOwnersVerified,1);
    assert.equal(diskReview.retryAllowed,false);
    assert.equal(observation.routeReview.payloadFilesVerified,4);
    let modified=false;
    await assert.rejects(reviewRemainingBatch(async(name,args)=>{
      if(name==='read_collection_release_state' && !modified){
        modified=true;
        const row=input.approvedPlan.rows[0];
        await fs.writeFile(join(disk.context.stagingPath,row.selection.ownerId,row.files[0].path),'new');
      }
      return disk.read(name,args);
    },input),/STAGE_GENERATION/);
    assert.equal(modified,true);
  });

test('reconcile a single-window prefix against a fresh paged inventory before preparing the suffix',
  {skip:process.platform!=='win32'||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {reviewRemainingBatch,deriveRemainingReview}=await import('./tracked-remaining-review.mjs');
    const disk=await settledDisk(t,{update:true});
    const input=await settledFixture(t,disk.patches,undefined,disk);
    const original=structuredClone(input.approvedPlan);
    const {compareTrackedUpdatePrefix,captureQuarantinedUpdatePrefix}=await import('./tracked-remaining-review.mjs');
    const alien=structuredClone(disk.update.post);
    alien.approvedIntent.sessionId='b'.repeat(32);
    await assert.rejects(captureQuarantinedUpdatePrefix(()=>assert.fail(),alien),/PREFIX_SCOPE/);
    const {captureSealedUpdatePrefix}=await import('./tracked-remaining-review.mjs');
    // Reject the pre-dispatch path before calling any authenticated reader.
    await assert.rejects(captureSealedUpdatePrefix(()=>assert.fail('unexpected host read'),input),
      /TRACKED_RECOVERY_SEALED_PREFIX/);
    // Three original downloads, one receipt phase and one archive phase.
    // The second phase may start only after every receipt has been checked.
    const observed=[],finished=[];
    const post=await captureQuarantinedUpdatePrefix(async(name,args)=>{
      observed.push(name);
      if(name==='reconcile_operation'){
        if(args.requestId===input.requestIds[0])await new Promise(resolve=>setImmediate(resolve));
        const value=await disk.read(name,args);
        finished.push(args.requestId);
        return value;
      }
      if(name==='read_tracked_nexus_original')assert.equal(finished.length,3);
      return disk.read(name,args);
    },disk.update.post);
    assert.deepEqual(finished.slice().sort(),input.requestIds);
    assert.deepEqual(observed,[
      ...Array(3).fill('reconcile_operation'),...Array(3).fill('read_tracked_nexus_original'),
      'health','read_collection_release_state','read_inventory_page','read_collection_release_state','health',
    ]);
    assert.equal(post.comparison.installed.length,1);
    // A bad receipt must drain its already-started siblings and stop the batch.
    const rejected=[],drained=[];
    const disconnected=Error('lost original receipt');
    await assert.rejects(captureQuarantinedUpdatePrefix(async(name,args)=>{
      rejected.push(name);
      if(args.requestId===input.requestIds[0])throw disconnected;
      await new Promise(resolve=>setImmediate(resolve));
      const value=await disk.read(name,args);
      drained.push(args.requestId);
      return value;
    },disk.update.post),error=>error===disconnected);
    assert.deepEqual(rejected,Array(3).fill('reconcile_operation'));
    assert.deepEqual(drained.sort(),input.requestIds.slice(1));
    const {packet,report}=disk.update.capture;
    for(const delta of [{beforeStateSHA256:hash('wrong')},{afterStateSHA256:hash('wrong')},
      {planSHA256:hash('wrong')},{projectionSHA256:hash('wrong')},{preflightSHA256:hash('wrong')},
      {downloadReceiptsVerified:0},{downloadEvidenceSHA256:[]},{heldTreesVerified:1},{heldFilesVerified:0},
      {originalArchivesVerified:0},{absentDestinationsObserved:0},{deploymentManifestVerified:false},
      {persistenceVerified:true},{filesVerified:true},{strictReadbackRefused:true}]){
      assert.throws(()=>compareTrackedUpdatePrefix(packet,{...report,...delta}),/TRACKED_REMAINING_/,
        'unbound report '+Object.keys(delta)[0]);
    }
    for(const delta of [{destination:'observed_absent'},{heldFileCount:null}]){
      const changed=structuredClone(report);
      Object.assign(changed.items[1],delta);
      assert.throws(()=>compareTrackedUpdatePrefix(packet,changed),/TRACKED_REMAINING_CAPTURE/);
    }
    const partial=structuredClone(report);
    delete partial.items[1].projection;
    assert.throws(()=>compareTrackedUpdatePrefix(packet,partial),/TRACKED_REMAINING_/);
    for(const phase of ['dispatch_intent','renderer_unsealed','renderer_sealed','registration','release_intent']){
      const uncertain=structuredClone(report);
      Object.assign(uncertain.items[1],{phase,projection:'both'});
      assert.throws(()=>compareTrackedUpdatePrefix(packet,uncertain),/TRACKED_REMAINING_PHASE/,phase);
    }
    const requests=[];
    const result=await reviewRemainingBatch(async(name,args)=>{
      if(name==='reconcile_operation')requests.push(args.requestId);
      return disk.read(name,args);
    },input);
    const {draft,observation,diskReview,windowDraft}=result;
    assert.equal(draft.status,'review_required');
    assert.equal(draft.approved,false);
    assert.deepEqual(draft,await deriveRemainingReview(input));
    assert.deepEqual(draft.packages.map(p=>p.fileId),[998,999]);
    assert.deepEqual(draft.packages.map(p=>p.requestId),input.requestIds.slice(1));
    assert.deepEqual(draft.packages.map(p=>p.format),['rar5','zip']);
    assert.deepEqual([...new Set(requests)].sort(),input.requestIds);
    assert.equal(diskReview.releasedOwnersVerified,1);
    assert.equal(diskReview.originalArchivesVerified,3);
    assert.equal(diskReview.quarantinedFilesVerified,2);
    assert.equal(diskReview.retryAllowed,false);
    assert.equal(diskReview.inventoryRows,3);
    assert.equal(observation.routeReview.kind,'reviewed-update');
    assert.equal(windowDraft.updateBaselineSHA256,observation.protectedStateSHA256);
    assert.equal(windowDraft.approved,false);
    assert.equal(windowDraft.nativeEffects,false);
    assert.notEqual(windowDraft.updateBaselineSHA256,original.updateBaselineSHA256);
    assert.deepEqual(windowDraft.rows.map(r=>r.selection.downloadId),['download-1','download-2']);
    assert.ok(windowDraft.rows.every(row=>!original.rows.some(old=>old.requestSHA256===row.requestSHA256)));
    assert.deepEqual(input.approvedPlan,original);

    await assert.rejects(deriveRemainingReview({...input,requestIds:['changed-id',...input.requestIds.slice(1)]}),/REQUEST/);
    await assert.rejects(reviewRemainingBatch(async(name,args)=>{
      const value=await disk.read(name,args);
      if(name==='read_collection_release_state')value.raw.mods[0].recordSHA256=hash('different');
      return value;
    },input),/DRIFT|CHANGED/);
    await assert.rejects(reviewRemainingBatch(async(name,args)=>{
      const value=await disk.read(name,args);
      if(name==='read_tracked_nexus_original' && args.downloadId==='download-0')value.trackedMD5Verified=false;
      return value;
    },input),/UNVERIFIED_MD5/);
    let readPage=false;
    await assert.rejects(reviewRemainingBatch(async(name,args)=>{
      const value=await disk.read(name,args);
      if(name==='read_inventory_page'){
        readPage=true;
        const row=value.rows.find(r=>r.id==='download-0');
        delete row.installedModId;
      }
      return value;
    },input),/MARKER|PROGRESS|PREFIX|LINK|INVENTORY|DRIFT/);
    assert.ok(readPage);
  });

for(const version of [3,4])
test('one enriched release preserves conflict through a sealed command, quarantine and a fresh suffix review v'+version,
  interruptionOptions,async t=>{
    const {compareTrackedUpdatePrefix,compareEnrichedUpdatePrefix,captureEnrichedUpdatePrefix,
      captureQuarantinedUpdatePrefix,deriveRemainingReview,reviewRemainingBatch}=await import('./tracked-remaining-review.mjs');
    const disk=await settledDisk(t,{update:true,enrichedVersion:version});
    const {fields}=disk.update;
    const drift=async(name,args)=>name==='read_mod_record_fingerprints'?
      fields(args,r=>{r.attributes.category++;}):disk.read(name,args);
    disk.update.checkBeforeClose=async(params,pin)=>{
      const never=()=>assert.fail('an invalid pin must stop before transport');
      await assert.rejects(captureEnrichedUpdatePrefix(never,params,pin),/ENRICHED_SESSION/);
      await assert.rejects(captureEnrichedUpdatePrefix(never,params,pin,async()=>false),/ENRICHED_SESSION/);
      let verified=0;
      await assert.rejects(captureEnrichedUpdatePrefix(disk.read,params,pin,async()=>++verified===1),
        /ENRICHED_SESSION/);
      assert.equal(verified,2);
      await assert.rejects(captureEnrichedUpdatePrefix(never,params,{...pin,comparisonSHA256:hash('wrong')},never),
        /ENRICHED_PIN/);
      let samples=0;
      await assert.rejects(captureEnrichedUpdatePrefix(async(name,args)=>{
        if(name==='read_mod_record_fingerprints' && ++samples===2)return drift(name,args);
        return disk.read(name,args);
      },params,pin,async()=>{}),/ENRICHED_CHANGED/);
      assert.equal(samples,2);
    };
    const input=await settledFixture(t,disk.patches,undefined,disk);
    const {pin,pre,post,fieldsArgs}=disk.update;
    const {packet,report,fingerprints}=pin;
    const original=structuredClone(pin);
    assert.deepEqual(report.items.map(r=>[r.phase,r.projection]),[
      ['released','conflict'],['command_sealed','neither'],['no_intent_observed','neither']]);
    assert.throws(()=>compareTrackedUpdatePrefix(packet,report),/REMAINING_OWNER_PREFIX/);
    const x=compareEnrichedUpdatePrefix(packet,report,fingerprints);
    assert.deepEqual(x,pre.comparison);
    assert.equal(x.schema,'tracked-enriched-update-prefix/1');
    assert.equal(x.originalProjection,'conflict');
    assert.equal(x.strictComparison,'TRACKED_REMAINING_OWNER_PREFIX');
    assert.equal(x.status,'held');
    for(const k of ['nativeEffects','persistenceVerified','retryAllowed','settlementAllowed'])assert.equal(x[k],false);
    assert.equal(x.installed.length,1);
    const [row]=x.installed;
    assert.equal(row.enabled,false);
    assert.equal(row.expectedRecordSHA256,disk.update.recordSHA256);
    assert.equal(row.recordSHA256,packet.after.state.raw.mods.find(r=>r.id===row.ownerId).recordSHA256);
    assert.notEqual(row.recordSHA256,row.expectedRecordSHA256);
    assert.equal(row.recordDigest,fingerprints.records[0].recordDigest);
    assert.deepEqual(row.addedKeys,['allowRating','author','category','description','endorsed','pictureUrl','shortDescription']);
    assert.doesNotMatch(JSON.stringify(x),/Synthetic description|synthetic[.]invalid/);
    for(const alter of [
      r=>{delete r.attributes.author;},r=>{r.attributes.eighth=true;},r=>{r.attributes.version='other';},
      r=>{r.attributes.installTime=new Date(r.attributes.installTime);},r=>{r.attributes.fileList=[];},
      r=>{r.rules=[];},r=>{r.fileOverrides=[];},r=>{r.archiveId='other';},
    ])assert.throws(()=>compareEnrichedUpdatePrefix(packet,report,fields(fieldsArgs,alter)),/TRACKED_ENRICHMENT_/);
    const marker=structuredClone(packet);
    const pages=marker.inventoryPageSet;
    pages.rows.find(r=>r.id===row.downloadId).installedModId='wrong';
    pages.projectionSHA256=hash(JSON.stringify([pages.context,pages.stateSHA256,pages.generationSHA256,pages.total,pages.rows]));
    assert.throws(()=>compareEnrichedUpdatePrefix(marker,{...report,projectionSHA256:pages.projectionSHA256},fingerprints),
      /TRACKED_READBACK_METADATA_CONFLICT/);
    const uncertain=structuredClone(report);
    uncertain.items[1].phase='dispatch_intent';
    assert.throws(()=>compareEnrichedUpdatePrefix(packet,uncertain,fingerprints),/REMAINING_PHASE/);
    assert.deepEqual((await captureQuarantinedUpdatePrefix(disk.read,post)).comparison,x);
    await assert.rejects(captureQuarantinedUpdatePrefix(drift,post),/ENRICHED_CHANGED/);
    await assert.rejects(captureQuarantinedUpdatePrefix(disk.read,{...post,enrichedPrefix:undefined}),/OWNER_PREFIX/);
    await assert.rejects(deriveRemainingReview({...input,enrichedPrefix:undefined}),/PREFIX_READBACK/);
    const stale=structuredClone(pin);
    stale.report.ledgerSHA256=hash('other ledger');
    await assert.rejects(deriveRemainingReview({...input,enrichedPrefix:stale}),/ENRICHED_BINDING/);
    const draft=await deriveRemainingReview(input);
    assert.equal(draft.status,'review_required');
    assert.equal(draft.excluded,1);
    assert.equal(draft.quarantinedFileId,998);
    assert.deepEqual(draft.packages.map(p=>p.fileId),[998,999]);
    for(const key of ['approved','retryAllowed','nativeEffects'])assert.equal(draft[key],false);
    const result=await reviewRemainingBatch(disk.read,input);
    assert.deepEqual(result.draft,draft);
    assert.equal(result.diskReview.releasedOwnersVerified,1);
    assert.equal(result.diskReview.originalArchivesVerified,3);
    assert.equal(result.diskReview.quarantinedFilesVerified,2);
    assert.equal(result.diskReview.retryAllowed,false);
    assert.deepEqual(result.windowDraft.rows.map(r=>r.selection.downloadId),['download-1','download-2']);
    assert.equal(result.windowDraft.approved,false);
    assert.equal(result.windowDraft.nativeEffects,false);
    await assert.rejects(reviewRemainingBatch(drift,input),/ENRICHED_CHANGED/);
    assert.deepEqual(pin,original);
  });

test('a partial update requires the original renderer and exact visible inventory count',
  {skip:process.platform!=='win32'||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {deriveRemainingReview}=await import('./tracked-remaining-review.mjs');
    // A foreign renderer now fails in the live observation, before an offline review exists.
    const foreign=await settledDisk(t,{update:true});
    foreign.patches['renderer-ready.json']={pid:302};
    await assert.rejects(settledFixture(t,foreign.patches,undefined,foreign),/TRACKED_BATCH_RENDERER/);
    for(const [name,change,code] of [
      ['recovery/restore/PERSISTED-READBACK.json',{inventoryRows:4},/PREFIX_READBACK/],
      ['recovery/restore/stock-start-observed.json',{mainCreationCim:'2026-01-01T00:00:00.000Z'},/SNAPSHOT/],
    ]){
      const disk=await settledDisk(t,{update:true});
      disk.patches[name]=change;
      const input=await settledFixture(t,disk.patches,undefined,disk);
      await assert.rejects(deriveRemainingReview(input),code);
    }
  });

test('a remaining ZIP plan cannot silently claim the same destination twice',
  {skip:process.platform!=='win32'||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {reviewRemainingBatch}=await import('./tracked-remaining-review.mjs');
    const disk=await settledDisk(t,{overlap:true});
    const input=await settledFixture(t,disk.patches,undefined,disk);
    await assert.rejects(reviewRemainingBatch(disk.read,input),/TRACKED_WINDOW_PATH_COLLISION/);
  });
