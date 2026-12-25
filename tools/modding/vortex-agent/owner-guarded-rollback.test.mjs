import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import fs from 'node:fs/promises';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModLifecycle} from './lifecycle-inspection.cjs';
import {guardedPreview} from './owner-switch.cjs';
import {previewOwnerUpdate,previewInterruptedUpdate} from './owner-update-plan.mjs';
import {planQueue} from './plan-contract.mjs';
import receipts from './receipts.cjs';
import {
  captureDeployedReceipts,captureInterruptedReceipts,previewDeployedRollback,reviewDeployedSwitch,verifyRedeployedSwitch,
  reviewInterruptedDisk,verifyInterruptedRestoration,reviewParkedDisk,verifyParkedRestoration,reviewStoppedUndo,verifyRecoveredUndo,
} from './owner-deployed-rollback.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=value=>hash(JSON.stringify(value));
const time=second=>new Date(Date.UTC(2024,0,1,0,0,second)).toISOString();
const protocol='vortex-agent/1', gameId='cyberpunk2077', profileId='main';
const context={gameId,profileId,gamePath:'F:\\Model',stagingPath:'F:\\Stage',downloadPath:'D:\\Zip',
  filesystemIds:{gamePath:'1:1',stagingPath:'1:2',downloadPath:'2:1'}};
const pairs=[{priorId:'Old',nextId:'New'}], requestPrefix='guard-test';
const ids=['Old','New'], relPath='owner.reds';
const manifest=source=>JSON.stringify({gameId,deploymentMethod:'hardlink_activator',targetPath:context.gamePath,
  stagingPath:context.stagingPath,files:[{relPath,source}]});

function view(enabled,stamp,source='Old') {
  const mods={}, files={}, modState={};
  for(const [i,id] of ids.entries()) {
    const archiveId='zip-'+i;
    files[archiveId]={state:'finished',game:[gameId]};
    mods[id]={id,state:'installed',type:'',archiveId,installationPath:id,
      attributes:{source:'nexus',downloadGame:gameId,modId:20,fileId:i+1}};
    modState[id]={enabled:enabled===id,enabledTime:stamp};
  }
  const profiles={main:{gameId,modState},dev:{gameId,modState:{Old:{enabled:true}}}};
  const native={persistent:{profiles,mods:{[gameId]:mods},downloads:{files}},
    settings:{automation:{deploy:false,install:false,enable:true,start:false,minimized:true}}};
  const api={getState:()=>native},selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const state=readCollectionReleaseState(api,selectors,{gameId,profileId});
  const stateSHA256=digest(state);
  const lifecycle=readModLifecycle(api,selectors,{testModReference:()=>false},{modIds:ids,expectedStateSHA256:stateSHA256});
  return {context,state,stateSHA256,lifecycle,deploymentManifestSHA256:hash(manifest(source))};
}

// The staged versions retain their inode, payload and mtime throughout.
// For an interrupted or parked switch the game still links to Old.
function proof(source,atUTC) {
  const manifestText=manifest(source),manifestSHA256=hash(manifestText);
  const setting=win32.join(context.gamePath,'custom.ini');
  const sourceText=JSON.stringify({schema:'read-capture-disk-input/1',health:context,manifestSHA256,
    observedAtUTC:atUTC,preferenceCandidates:[setting]});
  const owners=ids.map((directory,i)=>{
    const nodeId='1:'+(10+i),links=directory===source?2:1;
    return {directory,nodeId:'1:'+(20+i),files:[{relativePath:relPath,nodeId,bytes:3,links,
      sha256:hash(directory),generation:nodeId+':3:'+links+':2:3'}]};
  });
  const common={health:context,manifestSHA256,noManagedWrites:true,atUTC};
  const record=owners.find(o=>o.directory===source).files[0];
  const disk={...common,schema:'root-current-physical-ledger/1',effectsAllowed:false,observedAtUTC:atUTC,
    sourceProofSHA256:hash(sourceText),settings:[{path:setting,nodeId:'1:30',bytes:3,links:1,sha256:hash('ini')}],
    preferenceDiscovery:{schema:'read-capture-preference-discovery/1',files:[],excludedLogLinks:[],
      extensions:['.db','.ini','.json','.sqlite3'],roots:['bin/x64/plugins/cyber_engine_tweaks/mods','red4ext/plugins']
        .map(root=>win32.join(context.gamePath,root))},
    records:[{...record,game:win32.join(context.gamePath,relPath),stage:win32.join(context.stagingPath,source,relPath)}]};
  return {sourceText,manifestText,disk,trees:{...common,schema:'owner-staging-trees/1',owners}};
}

function result({plan,planId},stop=false) {
  const common={planId,diskDeploymentVerified:false};
  const completed=plan.steps.slice(0,stop?1:plan.steps.length).map(({operation,requestId})=>
    ({operation,requestId,adapterReceiptVerified:true}));
  return {completion:{...common,completed,...(stop?{status:'stopped',code:'PLAN_CANCELLED'}:{status:'completed'})},
    history:{...common,status:stop?'partial':'completed',journalObserved:true,journalState:stop?'stopped':'completed',
      journalAdvanced:false,retryAllowed:false,resumeSupported:false,currentStateVerified:false,snapshotAtomic:false,
      executionLiveness:'unknown',steps:plan.steps.map(({operation,requestId},index)=>({operation,requestId,index,
        state:completed[index]?'adapter_completed':'intent_not_recorded',remoteChecked:!!completed[index]}))}};
}

function fixture(stop=false) {
  const before={...view('Old',0),switchFilesSHA256:hash('old files')};
  const reviewed=previewOwnerUpdate({before,pairs,requestPrefix});
  const off=view(null,1), after=stop?off:view('New',2);
  const forward={before,pairs,requestPrefix,reviewed,after,...result(reviewed,stop)};
  return {forward,off,priorProof:proof('Old',time(0)),restored:view('Old',4)};
}

const flags=plan=>planQueue(plan);
const withDeploy=({plan})=>[...flags(plan),{operation:'deploy_mods',args:{...context,
  requestId:plan.steps[0].switchGuard.requestPrefix+'-deploy'}}];
function capture(snapshot,queue,states,second,pendingDeployment=true) {
  const automation={gameId,profileId,enabled:false,pendingDeployment,idle:true,globalSetting:true,nativeEffects:false};
  const rows=queue.map(({operation,args},i)=>{
    const {modIds,enabled,requestId}=args;
    const response={protocol,attempt:null,completion:null,interlock:null,failure:null,receiptIssues:[],interlockCleared:false,
      incompleteCompletionObserved:false,terminalOperationVerified:false,adapterTerminalReceiptObserved:false,
      enabledFlags:[],download:[],deployment:null};
    if(states[i]) {
      const common={operation,requestId,gameId,profileId,at:time(i*10+1),protocol,receiptVersion:receipts.VERSION};
      response.attempt={...common,parameters:args};
      response.terminalOperationVerified=response.adapterTerminalReceiptObserved=true;
      const previousStateSHA256=states[i][0]?.stateSHA256,stateSHA256=states[i][1]?.stateSHA256;
      response.completion={...common,operationCompleted:true,diskDeploymentVerified:false,verificationRequired:receipts.VERIFICATION,
        ...(modIds?{modIds,enabled,enabledFlagsVerified:true,previousStateSHA256,stateSHA256}:{deploymentPromiseResolved:true})};
      if(!modIds)response.deployment={needToDeploy:false,diskDeploymentVerified:false};
      else response.enabledFlags=modIds.map(modId=>{
        const current=snapshot.state.raw.mods.find(mod=>mod.id===modId).enabled;
        return {modId,installed:true,enabled:current,requested:enabled,requestedFlagObserved:current===enabled};
      });
    }
    return {requestId,response};
  });
  return {stateSHA256:snapshot.stateSHA256,lifecycleSHA256:digest(snapshot.lifecycle),rows,
    automation,observedAtUTC:time(second),atUTC:time(second)};
}

const onlyWindows={skip:process.platform!=='win32'};
test('interrupted switch and restoration require a continuous chain, exact file pin and pending deployment',onlyWindows,()=>{
  const {forward,priorProof,restored}=fixture(true);
  const {reviewed,before,after}=forward;
  const queue=[...flags(reviewed.plan),...flags(previewInterruptedUpdate(forward).plan)];
  const states=[[before,after],null,null];
  const check={forward,priorProof,stoppedProof:proof('Old',time(4)),receipts:capture(after,queue,states,3)};
  const proposal=reviewInterruptedDisk(check);
  assert.equal(proposal.switchFilesSHA256,before.switchFilesSHA256);
  assert.equal(proposal.pendingDeployment,true);
  states[2]=[after,restored];
  const final={check,proposal,restored,restoredProof:proof('Old',time(24)),receipts:capture(restored,queue,states,23)};
  assert.equal(verifyInterruptedRestoration(final).status,'evidence_matched');
  for(const [packet,verify,index] of [[check,reviewInterruptedDisk,0],[final,verifyInterruptedRestoration,2]]) {
    const changed=structuredClone(packet);
    changed.receipts.automation.pendingDeployment=false;
    assert.throws(()=>verify(changed),/OWNER_DEPLOY_AUTOMATION/);
    const broken=structuredClone(packet);
    broken.receipts.rows[index].response.completion.stateSHA256=hash('other');
    assert.throws(()=>verify(broken),/OWNER_DEPLOY_SWITCH_CHAIN/);
  }
  final.receipts.rows[2].response.completion.previousStateSHA256=before.stateSHA256;
  assert.throws(()=>verifyInterruptedRestoration(final),/OWNER_DEPLOY_SWITCH_CHAIN/);
});

test('parked switch, undo and interrupted undo keep every state link, including the recovery',onlyWindows,()=>{
  const {forward,priorProof,restored,off}=fixture();
  const {before,after,reviewed}=forward;
  const stopped=view(null,3), reverse=[{priorId:'New',nextId:'Old'}];
  const undo=guardedPreview({...after,switchFilesSHA256:before.switchFilesSHA256},reverse,requestPrefix+'-undo');
  const queue=[...withDeploy(reviewed),...withDeploy(undo)];
  const states=[[before,off],[off,after],null,null,null,null];
  const check={forward,priorProof,parkedProof:proof('Old',time(14)),receipts:capture(after,queue,states,13)};
  const proposal=reviewParkedDisk(check);
  assert.deepEqual(proposal.plan,undo.plan);
  states[3]=[after,stopped];
  states[4]=[stopped,restored];
  const base={check,proposal};
  const done={...base,...result(proposal),restored,restoredProof:proof('Old',time(45)),
    receipts:capture(restored,queue,states,44)};
  assert.equal(verifyParkedRestoration(done).status,'evidence_matched');
  states[4]=null;
  queue.push({operation:'set_mods_enabled',args:{requestId:requestPrefix+'-recover'}});
  const stop={...base,...result(proposal,true),stopped,stoppedProof:proof('Old',time(35)),
    receipts:capture(stopped,queue,states,34)};
  const recovery=reviewStoppedUndo(stop);
  assert.equal(recovery.switchFilesSHA256,before.switchFilesSHA256);
  const reverseLifecycle={...stopped.lifecycle,mods:[...stopped.lifecycle.mods].reverse()};
  assert.deepEqual(reverseLifecycle.mods.map(m=>m.id),['New','Old']);
  assert.equal(recovery.lifecycleSHA256,digest(reverseLifecycle));
  assert.equal(stop.receipts.lifecycleSHA256,digest(stopped.lifecycle));
  queue[6]=flags(recovery.plan)[0];
  states[6]=[stopped,restored];
  const final={stop,recovery,...result(recovery),restored,restoredProof:proof('Old',time(65)),
    receipts:capture(restored,queue,states,64)};
  assert.equal(verifyRecoveredUndo(final).status,'evidence_matched');
  for(const [packet,verify,index] of [[check,reviewParkedDisk,1],[done,verifyParkedRestoration,4],
    [stop,reviewStoppedUndo,3],[final,verifyRecoveredUndo,6]]) {
    for(const field of ['previousStateSHA256','stateSHA256']) {
      const bad=structuredClone(packet);
      bad.receipts.rows[index].response.completion[field]=hash('wrong state');
      assert.throws(()=>verify(bad),/OWNER_DEPLOY_SWITCH_CHAIN/);
    }
  }
});

// Keep the SDK manifest read in memory. All other calls are synthetic read replies.
function reader(t) {
  const file=win32.join(context.gamePath,'vortex.deployment.json');
  const source={};
  const stat=()=>({isFile:()=>true,isSymbolicLink:()=>false,dev:1n,ino:31n,nlink:1n,birthtimeNs:1n,
    mtimeNs:1n,ctimeNs:1n,size:BigInt(source.bytes.length)});
  t.mock.method(fs,'realpath',async f=>{assert.equal(f,file);return file;});
  t.mock.method(fs,'lstat',async f=>{assert.equal(f,file);return stat();});
  t.mock.method(fs,'open',async(f,mode)=>{
    assert.equal(f,file);
    assert.equal(mode,'r');
    return {stat,read:buffer=>({bytesRead:source.bytes.copy(buffer)}),close(){}};
  });
  return (view,observations,preview)=>{
    source.bytes=Buffer.from(manifest(view.deploymentManifestSHA256===hash(manifest('New'))?'New':'Old'));
    return async(name,args)=>{
      if(name==='health')return {...context,protocol};
      if(name==='read_deployment_automation')return observations.automation;
      if(name==='read_collection_release_state')return view.state;
      if(name==='read_mod_lifecycle') {
        assert.deepEqual(args.modIds,ids);
        assert.equal(args.expectedStateSHA256,view.stateSHA256);
        return view.lifecycle;
      }
      if(name==='read_installed_switch_plan') {
        assert.deepEqual(args,{context,pairs:[{priorId:'New',nextId:'Old'}],requestPrefix:requestPrefix+'-undo'});
        assert.ok(preview,'unexpected second undo proposal');
        return preview;
      }
      assert.equal(name,'reconcile_operation');
      return observations.rows.find(r=>r.requestId===args.requestId).response;
    };
  };
}

test('guarded captures pin the current reverse selection after Deploy and recheck both directions',onlyWindows,async t=>{
  const {forward,priorProof,off,restored}=fixture();
  const {before,after,reviewed}=forward;
  const deployed={...after,deploymentManifestSHA256:hash(manifest('New')),switchFilesSHA256:hash('new files')};
  const current={...deployed,lifecycle:{...deployed.lifecycle,mods:[...deployed.lifecycle.mods].reverse()}};
  const reverse=[{priorId:'New',nextId:'Old'}];
  const undo=guardedPreview(current,reverse,requestPrefix+'-undo');
  const queue=[...withDeploy(reviewed),...withDeploy(undo)];
  const states=[[before,off],[off,after],[],null,null,null];
  const observed=capture(deployed,queue,states,22,false);
  const observe=reader(t);
  const read=preview=>captureDeployedReceipts(observe(deployed,observed,preview),forward,deployed.deploymentManifestSHA256);
  const stale=guardedPreview({...current,switchFilesSHA256:before.switchFilesSHA256},reverse,requestPrefix+'-undo');
  for(const bad of [stale,{...undo,switchFilesSHA256:before.switchFilesSHA256},{...undo,plan:reviewed.plan},
    {...undo,lifecycleSHA256:hash('wrong order')},{...undo,stateSHA256:hash('changed')}])
    await assert.rejects(read(bad),/OWNER_DEPLOY_SWITCH_PREVIEW/);
  const first=await read(undo);
  assert.deepEqual(first.snapshot,deployed);
  const check={forward,priorProof,currentProof:proof('New',first.receipts.atUTC),capture:first};
  const proposal=reviewDeployedSwitch(check);
  assert.deepEqual(proposal.plan,undo.plan);
  const badPin=structuredClone(check);
  badPin.capture.snapshot.switchFilesSHA256=before.switchFilesSHA256;
  assert.throws(()=>reviewDeployedSwitch(badPin),/OWNER_DEPLOY_SWITCH_PREVIEW/);
  const direct={...forward,priorProof,currentProof:check.currentProof,deployed,
    receipts:observed.rows.slice(0,3).map(row=>row.response)};
  assert.deepEqual(previewDeployedRollback(direct).plan,proposal.plan);
  for(const field of ['previousStateSHA256','stateSHA256']) {
    const bad=structuredClone(direct);
    bad.receipts[1].completion[field]=hash('other');
    assert.throws(()=>previewDeployedRollback(bad),/OWNER_DEPLOY_SWITCH_CHAIN/);
  }
  const bothOff=view(null,3);
  states.splice(3,3,[after,bothOff],[bothOff,restored],[]);
  const returned=capture(restored,queue,states,60,false);
  for(const {response} of returned.rows.slice(3))response.attempt.at=response.completion.at=first.receipts.atUTC;
  const currentRead=await captureDeployedReceipts(observe(restored,returned),forward,restored.deploymentManifestSHA256);
  const final={check,proposal,capture:currentRead,restoredProof:proof('Old',currentRead.receipts.atUTC)};
  assert.equal(verifyRedeployedSwitch(final).status,'evidence_matched');
  final.capture.receipts.rows[4].response.completion.stateSHA256=hash('mismatch');
  assert.throws(()=>verifyRedeployedSwitch(final),/OWNER_DEPLOY_SWITCH_CHAIN/);
});

test('guarded interruption brackets reconciliation with pending and idle automation reads',onlyWindows,async t=>{
  const {forward}=fixture(true);
  const {before,after,reviewed}=forward;
  const queue=[...flags(reviewed.plan),...flags(previewInterruptedUpdate(forward).plan)];
  const rows=capture(after,queue,[[before,after],null,null],4);
  const read=reader(t)(after,rows);
  const captured=await captureInterruptedReceipts(read,forward);
  assert.deepEqual(captured.receipts.automation,rows.automation);
  assert.deepEqual(captured.snapshot,after);
  for(const failAt of [1,2]) {
    let seen=0;
    await assert.rejects(captureInterruptedReceipts((name,args)=>
      name==='read_deployment_automation' && ++seen===failAt
        ?{...rows.automation,pendingDeployment:false}:read(name,args),forward),/OWNER_DEPLOY_AUTOMATION/);
  }
});
