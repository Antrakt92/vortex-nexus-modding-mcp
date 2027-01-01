import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import paths from './paths.cjs';
import receipts from './receipts.cjs';
import releaseProjection from './collection-release-state.cjs';
import fixtures from './test-fixture-directory.cjs';
import {workflowCommand, collectionWorkflowStatus, preflightCollectionWorkflow, registerCollectionWorkflow,
  registerWorkflowContinuation, runCollectionWorkflow} from './collection-workflow.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const workspace = fixtures.fixtureDirectory(t,path.join(paths.sourceWorkspace,'local-state','vortex-agent-tests'),'workflow-id-');
  const scratch = path.join(workspace,'local-state');
  const reviewRoot = path.join(scratch,'vortex-agent-build','collection-review');
  fs.mkdirSync(reviewRoot,{recursive:true});
  const context = {gameId:'cyberpunk2077',profileId:'fixture-profile',gamePath:path.join(workspace,'game'),
    stagingPath:path.join(workspace,'stage'),downloadPath:path.join(workspace,'downloads'),
    filesystemIds:{gamePath:'1:1',stagingPath:'1:2',downloadPath:'1:3'}};
  const write = (name, value) => {
    const file = path.join(scratch,name), data = JSON.stringify(value);
    fs.writeFileSync(file,data);
    return {path:file,sha256:sha(data)};
  };
  const candidateSHA256 = sha('fixture');
  const {gameId,profileId}=context;
  const native={settings:{automation:{enable:false,install:false,deploy:false,start:false,minimized:true}},
    persistent:{profiles:{[profileId]:{gameId,modState:{}}},downloads:{files:{}},
      mods:{[gameId]:{'fixture-owner':{state:'installed'}}}}};
  const state=releaseProjection.readCollectionReleaseState({getState:()=>native},
    {activeGameId:()=>gameId,activeProfileId:()=>profileId},context);
  const manifestSHA256=sha('manifest');
  const physical=write('ROOT-DISK-BEFORE.json',{schema:'root-current-physical-ledger/1',health:context,
    manifestSHA256,noManagedWrites:true,records:[{game:path.join(context.gamePath,'valid.txt'),
      stage:path.join(context.stagingPath,'fixture-owner','valid.txt'),bytes:1,sha256:sha('x'),links:2}]});
  const before = write('RELEASE-STATE-AND-DISK.json',{schema:'collection-release-state-and-disk/1',context,
    candidate:{sha256:candidateSHA256},nativeEffects:false,atUTC:new Date().toISOString(),
    state,stateSHA256:sha(JSON.stringify(state)),disk:{...physical,manifestSHA256}});
  const expected = write('expected.json',{schema:'collection-expected-deployment/1',candidateSHA256,
    files:[{path:'valid.txt',owner:'fixture-owner',bytes:1,sha256:sha('x')}]});
  const rootSHA = sha('collection.json');
  const review = JSON.stringify({schema:'required-nexus-collection-review/1',candidateArchiveSHA256:sha('fixture'),
    candidateArchiveBytes:123, recipeSHA256:rootSHA,stagedRootFiles:{'collection.json':rootSHA},patches:[],
    required:[{tag:'tag',modId:12,fileId:34,archiveBytes:123,originalSHA256:sha('fixture original')},
      {tag:'other',modId:56,fileId:78,archiveBytes:456,originalSHA256:sha('second original')}]});
  const root = {modId:'fixture-root',trackedReviewSHA256:sha(review)};
  fs.writeFileSync(path.join(reviewRoot,root.trackedReviewSHA256 + '.json'),review);
  const approval = {memberKey:'requires_tag',downloadId:'tracked-archive',nexusModId:12,nexusFileId:34,oldModId:'old-owner'};
  const plan = {schema:'collection-workflow/1',before,root,deployment:{expected},dialogApprovals:[approval]};
  let contents = write('plan.json',plan);
  const registration = async (value = plan) => {
    contents = write('plan.json',value);
    return registerCollectionWorkflow({workspace,file:contents.path,sha256:contents.sha256});
  };
  const health = {...context,protocol:'vortex-agent/1'};
  const journal = workflowId => path.join(scratch,'collection-workflows',workflowId);
  return {workspace,context,health,approval,plan,registration,write,journal};
}

test('workflow ID survives fresh clients and binds all reviewed inputs and choices', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration();
  assert.equal((await f.registration({root:f.plan.root,dialogApprovals:f.plan.dialogApprovals,deployment:f.plan.deployment,
    before:f.plan.before,schema:f.plan.schema})).workflowId,workflowId);
  assert.notEqual((await f.registration({...f.plan,dialogApprovals:[{...f.approval,oldModId:'another-owner'}]})).workflowId,workflowId);
  await assert.rejects(f.registration({...f.plan,deployment:{...f.plan.deployment,snapshot:f.plan.before}}),/PLAN_INVALID/);
  await assert.rejects(f.registration({...f.plan,after:f.plan.before}),/PLAN_INVALID/);
  const inspect = async ({requests,root}) => {
    assert.equal(root,undefined);
    assert.equal(requests.stage,`cw_${workflowId}_stage`);
    return {status:'awaiting_receipt',next:{step:'stage',requestId:requests.stage},nativeEffects:false};
  };
  const options = {workflowId,workspace:f.workspace,inspect};
  assert.deepEqual(await collectionWorkflowStatus(options),await collectionWorkflowStatus({...options}));
  const pending = path.join(path.dirname(f.plan.before.path),`RELEASE-INTENT-cw_${workflowId}_stage.json`);
  fs.writeFileSync(pending,'{}');
  assert.equal((await collectionWorkflowStatus(options)).status,'reconciliation_required');
  const refusal = await collectionWorkflowStatus({...options,inspect:async () => ({status:'start_query_refused',
    next:{step:'start',requestId:`cw_${workflowId}_stage`},nativeEffects:false})});
  assert.equal(refusal.status,'start_query_refused');
});

test('a continuation changes neither the registered ID nor the original stage IDs', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration();
  const addition = f.write('continuation.json',{schema:'collection-workflow-continuation/1',workflowId,
    finishRecovery:{requestId:'new-finish-request',reuseReviewSHA256:sha('supplement')}});
  const {continuationId} = await registerWorkflowContinuation({workspace:f.workspace,file:addition.path,sha256:addition.sha256});
  const invalid = f.write('invalid-continuation.json',{schema:'collection-workflow-continuation/1',workflowId,
    startFallback:null,reuseReviewSHA256:sha('valid independently')});
  await assert.rejects(registerWorkflowContinuation({workspace:f.workspace,file:invalid.path,sha256:invalid.sha256}),
    /CONTINUATION_INVALID/);
  const call = async name => {assert.equal(name,'health');return f.health;};
  const status = await runCollectionWorkflow({workflowId,continuationId,workspace:f.workspace,call,
    run:async args => {
      assert.equal(args.requests.finish,`cw_${workflowId}_finish`);
      assert.equal(args.finishRecovery.requestId,'new-finish-request');
      return {status:'held'};
    }});
  assert.equal(status.workflowId,workflowId);
  const {workflowId:other} = await f.registration({...f.plan,dialogApprovals:[]});
  await assert.rejects(runCollectionWorkflow({workflowId:other,continuationId,workspace:f.workspace,call}),
    /CONTINUATION_DIFFERS/);
});

test('preflight performs one bounded inventory join and labels missing data as unobserved', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration();
  const calls = [];
  const result = await preflightCollectionWorkflow({workflowId,workspace:f.workspace,call:async (name,args) => {
    calls.push(name);
    if (name === 'health') return f.health;
    if (name === 'read_mod_lifecycle') {
      assert.deepEqual(args,{gameId:'cyberpunk2077',modIds:[f.approval.oldModId]});
      return {gameId:f.context.gameId,profileId:f.context.profileId,effectsAllowed:false,
        mods:[{id:f.approval.oldModId,incomingRequires:[{ownerId:'another-collection'}],profiles:[]}]};
    }
    assert.deepEqual(args,{gameId:'cyberpunk2077',limit:500,
      states:['finished','started','paused','failed','init','finalizing','redirect']});
    return [{id:'archive',state:'finished',identityVerified:true,identityAmbiguous:false,
      gameId:'cyberpunk2077',nexusModId:12,nexusFileId:34}];
  }});
  assert.deepEqual(calls,['health','list_downloads','read_mod_lifecycle','health']);
  assert.deepEqual(result.files.map(file => file.observation),['finished','not_observed']);
  assert.equal(result.archiveIntegrityVerified,false);
  assert.deepEqual(result.lifecycle[0].incomingRequires,[{ownerId:'another-collection'}]);
});

test('legacy preflight explicitly observes redirects and never treats broken lists as a missing download',async t=>{
  const f=fixture(t);
  const {workflowId}=await f.registration({...f.plan,dialogApprovals:[]});
  const match={id:'redirected',state:'redirect',identityVerified:true,identityAmbiguous:false,
    gameId:'cyberpunk2077',nexusModId:12,nexusFileId:34};
  const check=(health,rows)=>preflightCollectionWorkflow({workflowId,workspace:f.workspace,call:async(name,args)=>{
    if(name==='health')return {...f.health,...health};
    assert.equal(name,'list_downloads');
    return rows.filter(r=>r!==match || args.states?.includes('redirect'));
  }});
  const result=await check({},[match,{id:'local',state:'finished'}]);
  assert.equal(result.observedDownloadCount,2);
  assert.equal(result.unverifiedIdentityCount,1);
  assert.equal(result.files[0].observation,'redirect');
  assert.equal((await check({},[match,{...match,id:'ready',state:'finished'}])).files[0].observation,'ambiguous');
  for(const row of [null,{...match,state:'unknown'},{...match,identityAmbiguous:true},
    {...match,gameId:'foreign'},{...match,id:'\u0000'},{...match,nexusFileId:0}])
    await assert.rejects(check({},[row]),/COLLECTION_WORKFLOW_DOWNLOADS_INVALID/);
  for(const caps of [{inventoryPageVersion:2},{inventoryMaxPageSize:2000}])
    await assert.rejects(check(caps,[]),/INVENTORY_CAPABILITIES/);
});

const empty = {protocol:'vortex-agent/1',attempt:null,completion:null,failure:null,interlock:null,
  terminalOperationVerified:false,adapterTerminalReceiptObserved:false,incompleteCompletionObserved:false,receiptIssues:[]};
function terminal(operation,args,data) {
  const {requestId,gameId,profileId} = args;
  const common = {protocol:'vortex-agent/1',receiptVersion:receipts.VERSION,operation,requestId,gameId,profileId,
    at:'2026-12-04T06:00:00.000Z'};
  return {...empty,terminalOperationVerified:true,adapterTerminalReceiptObserved:true,
    attempt:{...common,parameters:args},completion:{...common,operationCompleted:true,diskDeploymentVerified:false,
      verificationRequired:receipts.VERIFICATION,...data}};
}
test('only an exact approved dialog is attempted and unknown action is held across clients', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration();
  const inspect = async () => ({sessionId:'fixture-session',root:{...f.plan.root,downloadId:'root-archive'}});
  let writes = 0, incorrectlyAttributed = true, runs = 0;
  const run = async () => {runs++;return {status:'dialog_pending',next:{step:'finish'}};};
  const call = async (name,args) => {
    if (name === 'health') return f.health;
    if (name === 'reconcile_operation') return empty;
    if (name === 'read_private_collection_dialog') return {...f.approval,status:'ready',modId:f.plan.root.modId,
      archiveId:'root-archive',trackedReviewSHA256:f.plan.root.trackedReviewSHA256,startRequestId:`cw_${workflowId}_start`,
      sessionId:'fixture-session',dialogId:'visible-dialog',action:'update_current_profile',fingerprint:sha('observed-dialog'),
      gameId:f.health.gameId,profileId:f.health.profileId,oldModId:incorrectlyAttributed ? 'unapproved' : f.approval.oldModId};
    assert.equal(name,'respond_private_collection_dialog');
    assert.equal(args.oldModId,f.approval.oldModId);
    assert.ok(fs.existsSync(path.join(f.journal(workflowId),'dialog-0.intent.json')));
    writes++;
    throw Error('CONNECTION_LOST');
  };
  const options = {workflowId,workspace:f.workspace,call,run,inspect};
  assert.equal((await runCollectionWorkflow(options)).status,'dialog_needs_review');
  assert.equal(writes,0);
  incorrectlyAttributed = false;
  for (const [drift,reason] of [
    [{privateRootCheckVersion:1},/RELEASE_CAPTURE_PRIVATE_ROOT_VERSION/],
    [{profileId:'changed'},/COLLECTION_WORKFLOW_CONTEXT_DIFFERS/],
  ]) {
    let checked=0;
    await assert.rejects(runCollectionWorkflow({...options,call:async(name,args)=>{
      if(name==='health' && checked++>0)return {...f.health,...drift};
      return call(name,args);
    }}),reason);
    assert.equal(writes,0);
    assert.equal(fs.existsSync(path.join(f.journal(workflowId),'dialog-0.intent.json')),false);
  }
  const stopped = await runCollectionWorkflow(options);
  assert.equal(stopped.status,'dialog_reconciliation_required');
  assert.equal(stopped.requestId,`cw_${workflowId}_d0`);
  assert.equal(writes,1);
  assert.deepEqual(await runCollectionWorkflow({...options}),stopped);
  assert.equal(runs,4);
  assert.equal(writes,1);
  assert.equal((await collectionWorkflowStatus(options)).requestId,stopped.requestId);
});

test('one approved download survives lost reply, refreshes the baseline, and its journal cannot replace native proof', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration({...f.plan,downloadApprovals:['tag']});
  const updated = f.write('new-approved-snapshot.json',{});
  let retained = empty, effects = 0, installs = 0;
  const call = async (name,args) => {
    if (name === 'health') return f.health;
    if (name === 'reconcile_operation') return retained;
    assert.equal(name,'download_nexus');
    assert.equal(args.sha256,sha('fixture original'));
    assert.equal(args.nexusFileId,34);
    assert.ok(fs.existsSync(path.join(f.journal(workflowId),'archive-0.intent.json')));
    effects++;
    retained = terminal(name,args,{downloadId:'newly-downloaded',reused:false,archiveSha256Verified:true,size:args.size,
      autoInstall:false,archiveCRCVerified:false});
    retained.download = [{id:'newly-downloaded',state:'finished',terminalObserved:true}];
    throw Error('CONNECTION_LOST');
  };
  const reviewDownloads = async ({createdDownloadIds,before}) => {
    assert.deepEqual(createdDownloadIds,['newly-downloaded']);
    assert.deepEqual(before,f.plan.before);
    return updated;
  };
  const run = async args => {
    assert.deepEqual(args.before,updated);
    installs++;
    return {status:'native_chain_ready'};
  };
  const options = {workflowId,workspace:f.workspace,call,run,reviewDownloads};
  assert.equal((await runCollectionWorkflow(options)).status,'native_chain_ready');
  assert.equal((await runCollectionWorkflow(options)).status,'native_chain_ready');
  assert.equal(effects,1);
  assert.equal(installs,2);
  retained.download = [{id:'relabelled-archive',state:'finished',terminalObserved:true}];
  assert.equal((await runCollectionWorkflow(options)).status,'download_reconciliation_required');
  retained = empty;
  assert.equal((await runCollectionWorkflow(options)).status,'download_reconciliation_required');
  assert.equal(effects,1);
  assert.equal(installs,2);
});

for(const [change,problem] of [
  ['ledger',/RELEASE_CAPTURE_FILE_CHANGED/],
  ['adapter',/RELEASE_CAPTURE_PRIVATE_ROOT_VERSION/],
])test('a changed '+change+' between downloads blocks new effects and preserves the first receipt',async t=>{
  const f=fixture(t);
  const {workflowId}=await f.registration({...f.plan,downloadApprovals:['tag','other']});
  const disk=JSON.parse(fs.readFileSync(f.plan.before.path)).disk;
  const firstId='cw_'+workflowId+'_a0';
  let first, writes=0, reads=0;
  const call=async(name,args)=>{
    if(name==='health')return f.health;
    if(name==='reconcile_operation'){
      if(args.requestId!==firstId)return empty;
      reads++;
      return first??empty;
    }
    assert.equal(name,'download_nexus');
    writes++;
    assert.equal(args.requestId,firstId);
    first=terminal(name,args,{downloadId:'added',reused:false,archiveSha256Verified:true,size:args.size,
      autoInstall:false,archiveCRCVerified:false});
    first.download=[{id:'added',state:'finished',terminalObserved:true}];
    if(change==='ledger')fs.appendFileSync(disk.path,' ');
    else f.health.privateRootCheckVersion=1;
  };
  const options={workflowId,workspace:f.workspace,call};
  await assert.rejects(runCollectionWorkflow(options),problem);
  const prior=reads;
  assert.equal((await collectionWorkflowStatus(options)).status,'downloads_pending');
  await assert.rejects(runCollectionWorkflow(options),problem);
  assert.equal(reads,prior+2);
  assert.equal(writes,1);
  assert.equal(fs.existsSync(path.join(f.journal(workflowId),'archive-0.terminal.json')),true);
  assert.equal(fs.existsSync(path.join(f.journal(workflowId),'archive-1.intent.json')),false);
});

test('a later archive or dialog intent blocks a missing earlier download on inspection and resume', async t => {
  for (const file of ['archive-1.intent.json','archive-1.terminal.json','dialog-0.intent.json']) {
    const f=fixture(t);
    const {workflowId}=await f.registration({...f.plan,downloadApprovals:['tag','other']});
    fs.mkdirSync(f.journal(workflowId));
    fs.writeFileSync(path.join(f.journal(workflowId),file),'{}');
    const calls=[];
    const options={workflowId,workspace:f.workspace,call:async name=>{
      calls.push(name);
      return name==='health'?f.health:empty;
    }};
    for (const invoke of [collectionWorkflowStatus,runCollectionWorkflow])
      await assert.rejects(invoke(options),/COLLECTION_WORKFLOW_DOWNLOAD_INTENT_INVALID/);
    assert.ok(calls.every(name=>name==='health'));
    assert.deepEqual(fs.readdirSync(f.journal(workflowId)),[file]);
  }
});

test('a later archive intent appearing during reconciliation blocks publication', async t => {
  const f=fixture(t);
  const {workflowId}=await f.registration({...f.plan,downloadApprovals:['tag','other']});
  const dir=f.journal(workflowId);
  const call=async name=>{
    if(name==='health')return f.health;
    assert.equal(name,'reconcile_operation');
    fs.writeFileSync(path.join(dir,'archive-1.intent.json'),'{}',{flag:'wx'});
    return empty;
  };
  await assert.rejects(runCollectionWorkflow({workflowId,workspace:f.workspace,call}),
    /COLLECTION_WORKFLOW_DOWNLOAD_INTENT_INVALID/);
  assert.deepEqual(fs.readdirSync(dir),['archive-1.intent.json']);
});

test('one approved dialog with a verified lost reply advances, then rechecks the native journal on resume', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration();
  const inspect = async () => ({sessionId:'fixture-session',root:{...f.plan.root,downloadId:'root-archive'}});
  let writes = 0, observed = empty;
  const run = async () => writes ? {status:'native_chain_ready'} : {status:'dialog_pending',next:{step:'finish'}};
  const call = async (name,args) => {
    if (name === 'health') return f.health;
    if (name === 'reconcile_operation') return observed;
    if (name === 'read_private_collection_dialog') return {...f.approval,status:'ready',modId:f.plan.root.modId,
      archiveId:'root-archive',trackedReviewSHA256:f.plan.root.trackedReviewSHA256,startRequestId:`cw_${workflowId}_start`,
      sessionId:'fixture-session',dialogId:'visible-dialog',action:'update_current_profile',fingerprint:sha('observed-dialog'),
      gameId:f.health.gameId,profileId:f.health.profileId};
    assert.equal(name,'respond_private_collection_dialog');
    writes++;
    const {gameId,profileId,gamePath,stagingPath,downloadPath,filesystemIds,requestId,...identity} = args;
    observed = terminal(name,args,{...identity,nativeDialogDismissalVerified:true,installationCompleted:false});
    throw Error('CONNECTION_LOST');
  };
  const options = {workflowId,workspace:f.workspace,call,run,inspect};
  const deployment = f.plan.deployment.expected.path;
  const bytes = fs.readFileSync(deployment);
  let health = 0;
  await assert.rejects(runCollectionWorkflow({...options,call:async (name,args) => {
    if (name === 'health' && ++health === 2) fs.appendFileSync(deployment,' ');
    return call(name,args);
  }}),/RELEASE_CAPTURE_FILE_CHANGED/);
  assert.equal(writes,0);
  assert.deepEqual(fs.readdirSync(f.journal(workflowId)),[]);
  fs.writeFileSync(deployment,bytes);
  assert.equal((await runCollectionWorkflow(options)).status,'native_chain_ready');
  assert.equal((await runCollectionWorkflow(options)).status,'native_chain_ready');
  assert.equal(writes,1);
  observed = empty;
  assert.equal((await runCollectionWorkflow(options)).status,'dialog_reconciliation_required');
  assert.equal(writes,1);
});

test('workflow waits on bounded progress cursors without inventing a native effect', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration({...f.plan,dialogApprovals:[]});
  const cursor = sha('visible');
  let runs = 0, reads = 0;
  const options = {workflowId,workspace:f.workspace,run:async () => ({status:++runs < 3 ? 'waiting_for_done_control' : 'native_chain_ready'}),
    call:async (name,args) => {
      if (name === 'health') return f.health;
      assert.equal(name,'wait_for_collection_activity');
      assert.equal(args.afterCursor,reads++ === 0 ? undefined : cursor);
      return {nativeEffects:false,status:'snapshot',cursor};
    }};
  assert.equal((await runCollectionWorkflow(options)).status,'native_chain_ready');
  assert.equal(reads,2);
});

test('workflow returns a required-member diagnosis without polling native progress', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration();
  const blocked = {status:'collection_members_need_review',next:{step:'finish'},
    diagnosis:{issues:[{memberKey:'requires_exact',issue:'failed'}]}};
  let runs = 0;
  const result = await runCollectionWorkflow({workflowId,workspace:f.workspace,
    run:async () => {runs++;return blocked;},
    call:async name => {assert.equal(name,'health');return f.health;}});
  assert.deepEqual(result,{...blocked,workflowId});
  assert.equal(runs,1);
});

for(const [kind,reason] of [
  ['host upgraded',/RELEASE_CAPTURE_PRIVATE_ROOT_VERSION/],
  ['host downgraded',/RELEASE_CAPTURE_PRIVATE_ROOT_VERSION/],
  ['duplicate owner',/RELEASE_CAPTURE_NATIVE_DUPLICATE/],
  ['unreadable disk',/RELEASE_CAPTURE_FILE_CHANGED/],
  ['different review',/COLLECTION_WORKFLOW_CANDIDATE_DIFFERS/],
]) test('invalid approved baseline is refused before a download intent: '+kind,async t=>{
  const f=fixture(t);
  const before=JSON.parse(fs.readFileSync(f.plan.before.path));
  if(kind==='host upgraded')f.health.privateRootCheckVersion=1;
  if(kind==='host downgraded')before.privateRootMatches=[];
  if(kind==='duplicate owner') before.state.raw.mods.push(before.state.raw.mods[0]);
  if(kind==='unreadable disk') fs.writeFileSync(before.disk.path,'{}');
  if(kind==='different review'){
    const expected=JSON.parse(fs.readFileSync(f.plan.deployment.expected.path));
    before.candidate.sha256=expected.candidateSHA256=sha('other archive');
    f.plan.deployment.expected=f.write('expected.json',expected);
  }
  before.stateSHA256=sha(JSON.stringify(before.state));
  const {workflowId}=await f.registration({...f.plan,before:f.write('RELEASE-STATE-AND-DISK.json',before),
    downloadApprovals:['tag']});
  let effects=0;
  const call=async name=>{
    if(name==='health')return f.health;
    if(name==='reconcile_operation')return empty;
    if(name==='list_downloads')return [];
    if(name==='read_mod_lifecycle')return {mods:[]};
    effects++;
    throw Error('unexpected dispatch');
  };
  await assert.rejects(runCollectionWorkflow({workflowId,workspace:f.workspace,call}),reason);
  await assert.rejects(preflightCollectionWorkflow({workflowId,workspace:f.workspace,call}),reason);
  assert.equal(effects,0);
  assert.equal(fs.existsSync(path.join(f.journal(workflowId),'archive-0.intent.json')),false);
});

test('a replaced expected deployment pin does not allocate or dispatch an approved download', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration({...f.plan,downloadApprovals:['tag']});
  fs.writeFileSync(f.plan.deployment.expected.path,'{"different":true}');
  const options = {workflowId,workspace:f.workspace,call:async () => {
    assert.fail('invalid deployment pin allowed a native call');
  }};
  await assert.rejects(preflightCollectionWorkflow(options), /RELEASE_CAPTURE_FILE_CHANGED/);
  await assert.rejects(runCollectionWorkflow(options), /RELEASE_CAPTURE_FILE_CHANGED/);
  assert.equal(fs.existsSync(path.join(f.journal(workflowId),'archive-0.intent.json')),false);
});

for (const mode of ['preflight','download']) for (const subject of ['review','before','ledger','expected']) {
  test(mode+' refuses a changed '+subject+' during the final health read', async t => {
    const f = fixture(t);
    const {workflowId} = await f.registration({...f.plan,dialogApprovals:[],downloadApprovals:['tag']});
    const file = {
      review:path.join(f.workspace,'local-state','vortex-agent-build','collection-review',f.plan.root.trackedReviewSHA256+'.json'),
      before:f.plan.before.path,
      ledger:JSON.parse(fs.readFileSync(f.plan.before.path)).disk.path,
      expected:f.plan.deployment.expected.path,
    }[subject];
    let health = 0, writes = 0;
    const call = async name => {
      if (name === 'health') {
        if (++health === 2) fs.appendFileSync(file,' ');
        return f.health;
      }
      if (name === 'list_downloads') return [];
      if (name === 'reconcile_operation') return empty;
      writes++;
      assert.fail('unexpected dispatch '+name);
    };
    const run = mode === 'preflight' ? preflightCollectionWorkflow : runCollectionWorkflow;
    await assert.rejects(run({workflowId,workspace:f.workspace,call}),
      subject === 'review' ? /TRACKED_REVIEW_CHANGED/ : /RELEASE_CAPTURE_FILE_CHANGED/);
    assert.equal(health,2);
    assert.equal(writes,0);
    assert.equal(fs.existsSync(path.join(f.journal(workflowId),'archive-0.intent.json')),false);
  });
}

test('preflight overlaps at most two lifecycle reads and preserves order, partial errors and final context', async t => {
  const f = fixture(t);
  const dialogApprovals = Array.from({length: 62}, (_, i) => ({
    ...f.approval, memberKey: String(i).padStart(3, '0'), downloadId: 'd' + i, oldModId: 'owner' + Math.min(i,60),
  }));
  const {workflowId} = await f.registration({...f.plan, dialogApprovals});
  const run = async drift => {
    let calls = 0, pending = 0, peak = 0, health = 0;
    const call = async (name, args) => {
      if (name === 'health') {
        assert.equal(pending, 0);
        return ++health === 2 && drift ? {...f.health, profileId:'other'} : f.health;
      }
      if (name === 'list_downloads') return [];
      assert.equal(name, 'read_mod_lifecycle');
      const index = calls++;
      peak = Math.max(peak, ++pending);
      if (index % 2 === 0) await new Promise(resolve => setImmediate(resolve));
      pending--;
      if (index === 1) throw Error('LIFECYCLE_READ_LIMIT');
      return {gameId:f.context.gameId, profileId:f.context.profileId, effectsAllowed:false,
        mods:args.modIds.map(id => ({id, incomingRequires:[], profiles:[]}))};
    };
    const result = await preflightCollectionWorkflow({workflowId,workspace:f.workspace,call});
    assert.equal(peak, 2);
    assert.equal(calls, 4);
    assert.equal(health, 2);
    assert.deepEqual(result.lifecycle.map(row => row.modId), dialogApprovals.slice(0,61).map(row => row.oldModId));
    assert.deepEqual(result.lifecycle.map(row => row.status), Array.from({length:61},(_,i) =>
      i >= 20 && i < 40 ? 'unavailable' : 'observed'));
    assert.equal(result.nativeEffects, false);
  };
  await run(false);
  await assert.rejects(run(true), /COLLECTION_WORKFLOW_CONTEXT_DIFFERS/);
  let dispatched=0,drained=false;
  await assert.rejects(preflightCollectionWorkflow({workflowId,workspace:f.workspace,call:async(name,args)=>{
    if(name==='health')return f.health;
    if(name==='list_downloads')return [];
    if(++dispatched===1)throw new DOMException('cancelled','AbortError');
    await new Promise(resolve=>setImmediate(resolve));
    drained=true;
    return {...f.context,effectsAllowed:false,mods:args.modIds.map(id=>({id,profiles:[],incomingRequires:[]}))};
  }}), {name:'AbortError'});
  assert.equal(dispatched,2);
  assert.equal(drained,true);
});

test('pending start observes disabled to enabled transitions before the five second ticket expires', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration();
  let runs = 0;
  const timeouts = [];
  const result = await runCollectionWorkflow({workflowId,workspace:f.workspace,waitMs:45000,
    run:async () => ({status: ['waiting_for_start_query','waiting_for_start_query','waiting_for_members','native_chain_ready'][runs++]}),
    call:async (name,args) => {
      if (name === 'health') return f.health;
      assert.equal(name,'wait_for_collection_activity');
      timeouts.push(args.timeoutMs);
      return {nativeEffects:false,status:'snapshot',cursor:sha('unchanged')};
    }});
  assert.equal(result.status,'native_chain_ready');
  assert.deepEqual(timeouts,[250,250,2500]);
});

test('one-command plan reopens the same journal after an interrupted response and reports only timings', async t => {
  const f = fixture(t);
  const file = f.write('execute.json', f.plan);
  const args = ['--execute-plan',file.path,file.sha256,'--apply','--wait-ms','0'];
  let calls = 0, clock = 0;
  const options = {workspace:f.workspace,now:()=>clock,call:async name=>{
    assert.equal(name,'health');
    clock += 7;
    return f.health;
  },run:async ({requests,restartConfirmed}) => {
    assert.equal(restartConfirmed,false);
    calls++;
    if (calls === 1) throw Error('private data from transport');
    return {status:'reconciliation_required',next:{step:'stage',requestId:requests.stage}};
  }};
  for (const bad of [args.slice(0,3),[...args,'--invalid'],[...args.slice(0,4),'--after-restart'],
    [...args.slice(0,4),'--wait-ms','45001']]) await assert.rejects(workflowCommand(bad,options),/USAGE/);
  assert.equal(calls,0);
  const lost = await workflowCommand(args,options);
  assert.equal(lost.error,'COLLECTION_WORKFLOW_REFUSED');
  assert.equal(lost.report.nextCheck,'inspect_workflow_status');
  assert.equal(lost.replayAllowed,false);
  assert(!JSON.stringify(lost).includes('private data'));
  const stopped = await workflowCommand(args,options);
  assert.equal(stopped.workflowId,lost.workflowId);
  assert.equal(stopped.report.requestId,'cw_'+lost.workflowId+'_stage');
  assert.equal(stopped.report.nextCheck,'reconcile_original_request');
  assert.deepEqual(stopped.report.operations,{health:{calls:1,errors:0,elapsedMs:7}});
  assert(!JSON.stringify(stopped.report).includes(f.workspace));
  assert.equal(calls,2);
  fs.appendFileSync(file.path,' ');
  await assert.rejects(workflowCommand(args,options),/PLAN_SHA_DIFFERS/);
  assert.equal(calls,2);
});

test('read-only report distinguishes unavailable sources from a verified restart and preserves legacy responses',async t=>{
  const f=fixture(t);
  const {workflowId}=await f.registration();
  for (const [status,nextCheck] of [['start_source_unavailable','read_private_collection_start'],
    ['restart_required','review_normal_restart'],['collection_session_stalled','diagnose_collection_install']]) {
    const options={workspace:f.workspace,call:async()=>assert.fail('unexpected native operation'),inspect:async()=>({status})};
    assert.deepEqual(await workflowCommand(['--status',workflowId],options),{status,workflowId});
    const result=await workflowCommand(['--status',workflowId,'--report'],options);
    assert.equal(result.report.nextCheck,nextCheck);
    assert.deepEqual(result.report.operations,{});
  }
});

test('compare exact member and patch identities offline, including changed assets with unchanged Nexus IDs', async t=>{
  const f=fixture(t);
  const directory=path.join(f.workspace,'local-state','vortex-agent-build','collection-review');
  const template=JSON.parse(fs.readFileSync(path.join(directory,f.plan.root.trackedReviewSHA256+'.json')));
  const member=(tag,n)=>({tag,modId:n,fileId:n*2,originalSHA256:sha(tag),archiveBytes:100});
  function review(change,required) {
    const patch={tag:'changed',modId:2,fileId:4,assetPath:'patches/own.diff',assetSHA256:sha(change),targetSHA256:sha('target')};
    const data=JSON.stringify({...template,required,patches:[patch],stagedRootFiles:{...template.stagedRootFiles,[patch.assetPath]:patch.assetSHA256}});
    fs.writeFileSync(path.join(directory,sha(data)+'.json'),data);
    return sha(data);
  }
  const both=[member('keep',1),member('changed',2)];
  const previous=review('before',[...both,member('removed',3),member('new-version',4)]);
  const current=review('after',[...both,member('added',5),member('new-version',6)]);
  const register=async hash=>(await f.registration({...f.plan,root:{...f.plan.root,trackedReviewSHA256:hash}})).workflowId;
  const options={workspace:f.workspace,call:async()=>assert.fail('comparison must stay offline')};
  const workflowId=await register(current);
  const result=await workflowCommand(['--changes',workflowId,previous],options);
  assert.equal(result.effectsAllowed,false);
  assert.equal(result.dependencyVerificationRequired,true);
  assert.deepEqual(result.changes.map(c=>c.reason),['patch_changed','removed','member_changed','added']);
  assert.deepEqual(result.metadataRequests[0].files.map(m=>m.nexusModId),[2,6,5]);
  assert.deepEqual((await workflowCommand(['--changes',workflowId,current],options)).changes,[]);
  const moved=review('after',[member('added',5),...both,member('new-version',6)]);
  const reordered=await workflowCommand(['--changes',workflowId,moved],options);
  assert.deepEqual(reordered.changes.map(c=>c.reason),Array(3).fill('position_changed'));
  assert.deepEqual(reordered.metadataRequests,[]);
  const dialogApprovals=[1,2,3,7].map(n=>({...f.approval,memberKey:'m'+n,oldModId:'owner'+n,
    downloadId:'d'+n,nexusModId:n,nexusFileId:n*2}));
  const observed=await f.registration({...f.plan,root:{...f.plan.root,trackedReviewSHA256:current},dialogApprovals});
  const calls=[];
  const selected=await workflowCommand(['--changes',observed.workflowId,previous,'--inspect','--report'],{
    workspace:f.workspace,call:async(name,args)=>{
      calls.push(name);
      if(name==='health')return f.health;
      assert.deepEqual(args.modIds,['owner2','owner3']);
      return {gameId:f.context.gameId,profileId:f.context.profileId,effectsAllowed:false,
        mods:args.modIds.map(id=>({id,incomingRequires:[],profiles:[]}))};
    }});
  assert.deepEqual(calls,['health','read_mod_lifecycle','health']);
  assert.deepEqual(selected.lifecycle.map(row=>row.modId),['owner2','owner3']);
  assert.deepEqual(selected.unobservedProjects,[4,6,5]);
  assert.equal(selected.approvedOwnerCount,4);
  assert.equal(selected.unavailableOwners,0);
  assert.equal(selected.report.operations.read_mod_lifecycle.calls,1);
  const previousBytes=JSON.parse(fs.readFileSync(path.join(directory,current+'.json')));
  const repacked=JSON.stringify({...previousBytes,candidateArchiveSHA256:sha('repacked')});
  fs.writeFileSync(path.join(directory,sha(repacked)+'.json'),repacked);
  const repack=await workflowCommand(['--changes',workflowId,sha(repacked)],options);
  assert.equal(repack.archiveChanged,true);
  assert.equal(repack.recipeChanged,false);
  assert.deepEqual(repack.changes,[]);
  const policy=JSON.stringify({...previousBytes,reusedOwners:[{tag:'keep'}]});
  fs.writeFileSync(path.join(directory,sha(policy)+'.json'),policy);
  let reads=0;
  const policyArgs=['--changes',observed.workflowId,sha(policy),'--inspect','--report'];
  const missing=await workflowCommand(policyArgs,{workspace:f.workspace,call:async(name,args)=>{
    if(name==='health')return f.health;
    assert.equal(name,'read_mod_lifecycle');
    reads++;
    assert.deepEqual(args.modIds,['owner1','owner2','owner3','owner7']);
    throw Error('LIFECYCLE_READ_LIMIT');
  }});
  assert.equal(reads,1);
  assert.equal(missing.policyChanged,true);
  assert.equal(missing.unavailableOwners,4);
  assert.equal(missing.report.nextCheck,'read_mod_lifecycle');
  assert.equal(missing.report.operations.read_mod_lifecycle.errors,1);
  let count=0;
  await assert.rejects(workflowCommand(policyArgs,{workspace:f.workspace,call:async name=>{
    if(name==='health')return count++ ? {...f.health,profileId:'changed'} : f.health;
    throw Error('LIFECYCLE_READ_LIMIT');
  }}),/CONTEXT_DIFFERS/);
  await assert.rejects(workflowCommand(policyArgs,{workspace:f.workspace,call:async name=>{
    if(name==='health')return f.health;
    fs.appendFileSync(path.join(directory,sha(policy)+'.json'),' ');
    throw Error('LIFECYCLE_READ_LIMIT');
  }}),/REVIEW_CHANGED/);
  const duplicate=review('duplicate',[...both,member('keep',8)]);
  await assert.rejects(workflowCommand(['--changes',workflowId,duplicate],options),/MEMBER_INVALID/);
  fs.appendFileSync(path.join(directory,previous+'.json'),' ');
  await assert.rejects(workflowCommand(['--changes',workflowId,previous],options),/REVIEW_CHANGED/);
});

test('interrupted one-command download keeps its durable intent and never resends an unknown effect',async t=>{
  const f=fixture(t);
  const plan=f.write('approved.json',{...f.plan,downloadApprovals:['tag']});
  let writes=0, requestId;
  const opts={workspace:f.workspace,call:async (name,args)=>{
    if(name==='health')return f.health;
    if(name==='reconcile_operation')return empty;
    if(name!=='download_nexus')throw Error('UNEXPECTED_OPERATION');
    requestId=args.requestId;
    writes++;
    throw Error('CONNECTION_LOST');
  },run:async()=>assert.fail('install must remain held')};
  const command=['--execute-plan',plan.path,plan.sha256,'--apply'];
  const first=await workflowCommand(command,opts);
  assert.equal(first.status,'download_reconciliation_required');
  assert.equal(first.report.requestId,requestId);
  assert.equal(first.report.operations.download_nexus.errors,1);
  assert.equal(first.report.nextCheck,'reconcile_original_request');
  // A changed adapter and a damaged ledger cannot obscure an already-issued request.
  f.health.privateRootCheckVersion=1;
  fs.appendFileSync(JSON.parse(fs.readFileSync(f.plan.before.path)).disk.path,' ');
  for(const args of [command,['--status',first.workflowId,'--report'],['--run',first.workflowId,'--report']]){
    const next=await workflowCommand(args,opts);
    assert.equal(next.status,first.status);
    assert.equal(next.report.requestId,requestId);
    assert.equal(next.report.operations.download_nexus,undefined);
  }
  assert.equal(writes,1);
});

test('aggregates timing before rounding repeated short calls',async t=>{
  const f=fixture(t);
  const {workflowId}=await f.registration();
  let elapsed=0;
  const result=await workflowCommand(['--preflight',workflowId,'--report'],{
    workspace:f.workspace,now:()=>elapsed,call:async name=>{
      elapsed+=0.4;
      if(name==='health')return f.health;
      if(name==='list_downloads')return [];
      throw Error('LIFECYCLE_READ_LIMIT');
    }});
  assert.equal(result.report.operations.health.elapsedMs,1);
  assert.equal(result.report.elapsedMs,2);
});
test('a missing dialog intent cannot hide a retained terminal or a later intent on resume', async t => {
  const f = fixture(t);
  const approvals = [f.approval,{...f.approval,memberKey:'other',downloadId:'different'}];
  for (const [index,file] of ['dialog-0.terminal.json','dialog-1.intent.json'].entries()) {
    const {workflowId} = await f.registration({...f.plan,dialogApprovals:approvals.slice(0,index+1)});
    fs.mkdirSync(f.journal(workflowId));
    fs.writeFileSync(path.join(f.journal(workflowId),file),'{}');
    const options = {workflowId,workspace:f.workspace,call:async () => f.health,
      inspect:async () => assert.fail('unexpected inspection'),run:async () => assert.fail('unexpected advance')};
    await assert.rejects(runCollectionWorkflow(options),/DIALOG_INTENT_INVALID/);
    await assert.rejects(collectionWorkflowStatus(options),/DIALOG_INTENT_INVALID/);
  }
});

test('preflight joins the second page and rejects partial legacy catalogs and capability drift', async t=>{
  const f=fixture(t);
  const {workflowId}=await f.registration();
  async function check(mode) {
    let count=0;
    return preflightCollectionWorkflow({workflowId,workspace:f.workspace,call:async(name,args)=>{
      if(name==='health')return mode==='legacy'||(++count===2&&mode==='drift')?f.health:{...f.health,inventoryPageVersion:1,
        ...(mode==='roots'&&count===2?{privateRootCheckVersion:1}:{}),
        ...(mode==='large'||(mode==='shrink'&&count===1)?{inventoryMaxPageSize:2000}:{})};
      if(name==='read_mod_lifecycle')return {gameId:f.context.gameId,profileId:f.context.profileId,effectsAllowed:false,
        mods:[{id:f.approval.oldModId,incomingRequires:[],profiles:[]}]};
      if(name==='list_downloads')return Array.from({length:500},(_,i)=>({id:String(i)}));
      assert.equal(name,'read_inventory_page');
      const {gameId,offset,kind}=args;
      assert.equal(kind,'list_downloads');
      assert.equal(args.pageSize,['large','shrink'].includes(mode)?2000:undefined);
      const rows=Array.from({length:Math.min(args.pageSize??500,501-offset)},(_,i)=>({id:'archive'+(i+offset),state:'finished',
        identityVerified:true,identityAmbiguous:false,gameId,nexusModId:12,nexusFileId:offset+i===500?34:99}));
      return {...args,total:501,rows,generationSHA256:'a'.repeat(64)};
    }});
  }
  for(const mode of ['stable','large'])assert.equal((await check(mode)).files[0].candidates[0].downloadId,'archive500');
  await assert.rejects(check('shrink'),/CONTEXT_DIFFERS/);
  await assert.rejects(check('roots'),/CONTEXT_DIFFERS/);
  await assert.rejects(check('drift'),/CONTEXT_DIFFERS/);
  await assert.rejects(check('legacy'),/INVENTORY_LIMIT_REACHED/);
});

test('patched preflight uses two read slots, drains errors and retains requested order',async t=>{
  const f=fixture(t);
  const dir=path.join(f.workspace,'local-state','vortex-agent-build','collection-review');
  const template=JSON.parse(fs.readFileSync(path.join(dir,f.plan.root.trackedReviewSHA256+'.json')));
  const required=Array.from({length:245},(_,i)=>({tag:'m'+String(i).padStart(3,'0'),modId:i+1,fileId:i+2,
    originalSHA256:sha('member'+i),archiveBytes:100}));
  const patches=required.slice(0,95).map(({tag,modId,fileId})=>({tag,modId,fileId,
    assetPath:'patches/'+tag+'.diff',assetSHA256:sha(tag),targetSHA256:sha(tag+'-target')}));
  const data=JSON.stringify({...template,required,patches,stagedRootFiles:{...template.stagedRootFiles,
    ...Object.fromEntries(patches.map(p=>[p.assetPath,p.assetSHA256]))}});
  const trackedReviewSHA256=sha(data);
  fs.writeFileSync(path.join(dir,trackedReviewSHA256+'.json'),data);
  const dialogApprovals=required.slice(0,120).map(({tag,modId,fileId})=>({...f.approval,memberKey:'requires_'+tag,
    nexusModId:modId,nexusFileId:fileId,downloadId:'d'+tag,oldModId:'old'+tag}));
  const {workflowId}=await f.registration({...f.plan,dialogApprovals,root:{...f.plan.root,trackedReviewSHA256}});
  const bench=process.env.VORTEX_WORKFLOW_TIMING==='1';
  async function run(fail) {
    let pending=0,peak=0,overlap=false,early=false,health=0,inventory=false,first=false;
    const calls=[];
    const call=async(name,args)=>{
      if(name==='health'){ assert.equal(pending,0); health++; return f.health; }
      peak=Math.max(peak,++pending);
      calls.push(name);
      const wait=async ms=>bench?new Promise(r=>setTimeout(r,ms)):new Promise(r=>setImmediate(r));
      try {
        if(name==='list_downloads'){
          inventory=true;
          await wait(12);
          inventory=false;
          if(fail===name) throw Error('INVENTORY_ERROR');
          return [];
        }
        if(name==='read_collection_release_state'){
          overlap=inventory;
          await wait(12);
          if(fail===name) throw Error('STATE_ERROR');
          return {gameId:f.context.gameId,profileId:f.context.profileId,nativeEffects:false,raw:{mods:[]}};
        }
        assert.equal(name,'read_mod_lifecycle');
        if(args.modIds[0]==='oldm000'){
          first=true;
          for(let i=0;i<5;i++) await wait(6);
          first=false;
        }else{
          if(args.modIds[0]==='oldm040') early=first;
          await wait(5);
        }
        return {...f.context,effectsAllowed:false,mods:args.modIds.slice().reverse().map(id=>({id,profiles:[],incomingRequires:[]}))};
      } finally {pending--;}
    };
    const start=performance.now();
    const result=preflightCollectionWorkflow({workflowId,workspace:f.workspace,call});
    if(fail) await assert.rejects(result, fail==='list_downloads'?/INVENTORY_ERROR/:/STATE_ERROR/);
    else {
      const row=await result;
      assert.deepEqual(row.lifecycle.map(m=>m.modId),dialogApprovals.map(d=>d.oldModId));
      assert.ok(row.lifecycle.every(m=>m.status==='observed'));
      assert.equal(row.files.length,245);
    }
    assert.equal(pending,0);
    assert.equal(health,fail?1:2);
    return {ms:performance.now()-start,peak,overlap,early,calls};
  }
  if(bench) {
    const times=[];
    for(let i=0;i<12;i++){const {ms}=await run(); if(i>=2)times.push(ms);}
    t.diagnostic(JSON.stringify({medianMs:(times.sort((a,b)=>a-b)[4]+times[5])/2,times}));
  }
  const row=await run();
  assert.equal(row.peak,2);
  assert.equal(row.overlap,true);
  assert.equal(row.early,true);
  for(const name of ['list_downloads','read_collection_release_state']){
    const failed=await run(name);
    assert.deepEqual(failed.calls,['list_downloads','read_collection_release_state']);
  }
});
