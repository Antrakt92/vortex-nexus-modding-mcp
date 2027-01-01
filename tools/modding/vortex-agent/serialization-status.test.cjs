'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {safe} = require('./serialization.cjs');
const {inventoryPage, listMods} = require('./inspection.cjs');
const {readModLifecycle} = require('./lifecycle-inspection.cjs');
const {switchPlan} = require('./owner-switch.cjs');
const receipts = require('./receipts.cjs');
const {fixtureDirectory} = require('./test-fixture-directory.cjs');

const gameId='cyberpunk2077', profileId='sample', modId='Own-Example', downloadId='original';
const context={gameId,profileId,gamePath:'F:/Game',stagingPath:'F:/Stage',downloadPath:'F:/Downloads',
  filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'}};
function fixture() {
  const profile={id:profileId,gameId,modState:{}};
  const state={persistent:{profiles:{[profileId]:profile},nexus:{userInfo:{name:'stall',label:'finish'}},
    mods:{[gameId]:{[modId]:{state:'installed',type:'',archiveId:downloadId}}}}};
  const api={getState:()=>state};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,activeProfile:()=>profile,
    knownGames:()=>[{id:gameId}]};
  const util={renderModName:()=> 'installed',testModReference:()=>false};
  return {api,profile,selectors,util};
}

test('the inventory and lifecycle keep installed as a state while redacting the same display text',()=>{
  const {api,selectors,util}=fixture();
  const direct=safe(listMods(api,selectors,util,{gameId}),api,'list_mods');
  const page=inventoryPage(api,selectors,util,{gameId,kind:'list_mods',offset:0});
  const rows=safe(page,api,'read_inventory_page').rows;
  assert.equal(rows[0].installationState,'installed');
  assert.equal(rows[0].name,'in[redacted]ed');
  assert.deepEqual(rows,direct);
  const lifecycle=readModLifecycle(api,selectors,util,{gameId,modIds:[modId]});
  assert.equal(safe(lifecycle,api,'read_mod_lifecycle').mods[0].installationState,'installed');
});

test('only recognized states in the matching result arrays survive account-name overlap',()=>{
  const {api}=fixture();
  const row={state:'finished',installationState:'installed'};
  const masked={state:'[redacted]ed',installationState:'in[redacted]ed'};
  assert.deepEqual(safe([row],api,'list_mods'),[{...masked,installationState:'installed'}]);
  assert.deepEqual(safe([row],api,'list_downloads'),[{...masked,state:'finished'}]);
  const data={download:[row,{state:'finish_note'}],debug:[row],other:{download:[row]}};
  assert.deepEqual(safe(data,api,'reconcile_operation'),{
    download:[{...masked,state:'finished'},{state:'[redacted]_note'}],debug:[masked],other:{download:[masked]}});
  assert.equal(safe({mods:[{installationState:'stall_note'}]},api,'read_mod_lifecycle')
    .mods[0].installationState,'[redacted]_note');
  assert.deepEqual(safe({mods:{0:row}},api,'read_mod_lifecycle'),{mods:{0:masked}});
  assert.deepEqual(safe({download:{0:row}},api,'reconcile_operation'),{download:{0:masked}});
  assert.deepEqual(safe({kind:'list_mods',rows:{0:row}},api,'read_inventory_page').rows,{0:masked});
  assert.throws(()=>safe({kind:'list_downloads',rows:[{state:'finish_note'}]},api,'read_inventory_page'),
    /OPERATIONAL_VALUE_NOT_CURATED/);
  for (const [kind,value,secret] of [
    ['read_inventory_page',{kind:'list_mods',rows:[row]},'stalled'],
    ['read_mod_lifecycle',{mods:[row]},'stalled'],
    ['reconcile_operation',{download:[row]},'finish'],
    ['list_downloads',[row],'finish']
  ]) assert.throws(()=>safe(value,api,kind,[secret]),/OPERATIONAL_SECRET_OVERLAP/);
  assert.throws(()=>safe([row],api,'list_mods',['stall']),/PROPERTY_KEY_NOT_CURATED/);
  api.getState().persistent.nexus.userInfo={name:'finish',token:'finished'};
  assert.throws(()=>safe(data,api,'reconcile_operation'),/OPERATIONAL_SECRET_OVERLAP/);
});

test('known installation and download labels are specific to their producer',()=>{
  const {api}=fixture();
  for (const installationState of ['installed','installing','downloaded','unknown']) {
    api.getState().persistent.nexus.userInfo={name:installationState};
    const rows=[{installationState}];
    assert.deepEqual(safe(rows,api,'list_mods'),rows);
    assert.deepEqual(safe({kind:'list_mods',rows},api,'read_inventory_page').rows,rows);
    if (installationState!=='installed') assert.equal(safe({mods:rows},api,'read_mod_lifecycle')
      .mods[0].installationState,'[redacted]');
  }
  for (const state of ['finished','started','paused','failed','init','finalizing','redirect','cancelled','canceled','removed']) {
    api.getState().persistent.nexus.userInfo={name:state};
    const download=[{state}];
    assert.deepEqual(safe({download},api,'reconcile_operation').download,download);
    const expected=['cancelled','canceled','removed'].includes(state)?'[redacted]':state;
    assert.equal(safe(download,api,'list_downloads')[0].state,expected);
    assert.equal(safe({download},api,'display').download[0].state,'[redacted]');
  }
});

test('a curated installed switch plan survives account overlap and still rejects credential overlap',()=>{
  const {api}=fixture();
  const guard={requestPrefix:'switch_001',pairs:[{priorId:'Old',nextId:'New'}],
    stateSHA256:'a'.repeat(64),lifecycleSHA256:'b'.repeat(64),manifestSHA256:'c'.repeat(64),filesSHA256:'d'.repeat(64)};
  const review={status:'review_required',nativeEffects:false,plan:switchPlan(context,guard),
    stateSHA256:guard.stateSHA256,lifecycleSHA256:guard.lifecycleSHA256,
    deploymentManifestSHA256:guard.manifestSHA256,switchFilesSHA256:guard.filesSHA256};
  for (const name of ['review','required']) {
    api.getState().persistent.nexus.userInfo={name};
    assert.equal(JSON.stringify(safe(review,api,'read_installed_switch_plan')),JSON.stringify(review));
    assert.throws(()=>safe(review,api,'read_installed_switch_plan',[name]),/OPERATIONAL_SECRET_OVERLAP/);
    assert.equal(safe({status:review.status},api).status,review.status.replace(name,'[redacted]'));
  }
  assert.throws(()=>safe({...review,status:'approval_required'},api,'read_installed_switch_plan'),
    /OWNER_SWITCH_PLAN_NOT_CURATED/);
});

test('a modeled local install, receipt check and activation reach the reviewed deploy once',async t=>{
  const {runPlan}=await import('./session.mjs');
  const {createPlanJournal}=await import('./plan-journal.mjs');
  const journal=createPlanJournal({root:path.join(fixtureDirectory(t,tmpdir(),'status-test-'),'plans')});
  const {api,profile,selectors,util}=fixture();
  const mods=api.getState().persistent.mods[gameId];
  const pending=mods[modId];
  delete mods[modId];
  const plan={version:1,context,steps:[
    {operation:'install_local_archive',requestId:'review_install',archivePath:'F:/Input/Own-Example.zip',size:42,sha256:'a'.repeat(64)},
    {operation:'set_mods_enabled',requestId:'review_enable',modIds:[modId],enabled:true}
  ],deploy:{requestId:'review_deploy'}};
  const protocol='vortex-agent/1', records=new Map(), writes=[];
  const unused={protocol,attempt:null,completion:null,failure:null,interlock:null,receiptIssues:[],
    incompleteCompletionObserved:false,adapterTerminalReceiptObserved:false,terminalOperationVerified:false};
  function model(operation,args) {
    if(operation==='health')return {protocol,...context,inventoryPageVersion:1};
    if(operation==='read_local_install_readiness')return {localArchiveInstallSupported:true,
      sourceAdmissionVerified:true,hostVersion:'2.12.0',reviewedDynamicExtensions:0,nativeEffects:false};
    if(operation==='read_inventory_page')return inventoryPage(api,selectors,util,args);
    const {requestId}=args;
    if(operation==='reconcile_operation'){
      const observed=records.get(requestId)??unused;
      if(!observed.localInstall)return observed;
      return {...observed,localInstall:{...observed.localInstall,enabled:profile.modState[modId]?.enabled??false}};
    }
    const identity={protocol,requestId,operation,gameId,profileId,receiptVersion:receipts.VERSION,
      at:'2026-01-01T00:00:00.000Z'};
    const record={...unused,attempt:{...identity,parameters:args},adapterTerminalReceiptObserved:true,
      terminalOperationVerified:true};
    const result={protocol,requestId,operation,operationCompleted:true,diskDeploymentVerified:false,
      verificationRequired:receipts.VERIFICATION};
    if(operation==='install_local_archive'){
      mods[modId]=pending;
      Object.assign(result,{modId,downloadId,installedRecordVerified:true,enabled:false,
        archiveSha256Verified:true,payloadFilesVerified:1});
      record.localInstall={modId,downloadId,installed:true,enabled:false,replayAllowed:false};
      record.download=[{id:downloadId,state:'finished',terminalObserved:true}];
    }else if(operation==='set_mods_enabled'){
      profile.modState[modId]={enabled:true};
      Object.assign(result,{modIds:[modId],enabled:true,enabledFlagsVerified:true});
      record.enabledFlags=[{modId,enabled:true,requested:true,requestedFlagObserved:true,installed:true}];
    }else{
      assert.equal(operation,'deploy_mods');
      result.deploymentPromiseResolved=true;
      record.deployment={needToDeploy:false,diskDeploymentVerified:false};
    }
    record.completion={...result,...identity};
    records.set(requestId,record);
    writes.push(operation);
    return result;
  }
  const result=await runPlan(plan,{apply:true,journal,call:async (name,args)=>safe(model(name,args),api,name)});
  assert.equal(result.status,'completed',result.code);
  assert.deepEqual(writes,['install_local_archive','set_mods_enabled','deploy_mods']);
  assert.equal(result.diskDeploymentVerified,false);
});
