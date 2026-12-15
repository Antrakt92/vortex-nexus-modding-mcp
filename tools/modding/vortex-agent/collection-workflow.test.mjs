import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import paths from './paths.cjs';
import receipts from './receipts.cjs';
import fixtures from './test-fixture-directory.cjs';
import {collectionWorkflowStatus, preflightCollectionWorkflow, registerCollectionWorkflow,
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
  const before = write('RELEASE-STATE-AND-DISK.json',{schema:'collection-release-state-and-disk/1',context,
    candidate:{sha256:candidateSHA256}});
  const expected = write('expected.json',{schema:'collection-expected-deployment/1',candidateSHA256,
    files:[{path:'valid.txt',owner:'fixture-owner',bytes:1,sha256:sha('x')}]});
  const rootSHA = sha('collection.json');
  const review = JSON.stringify({schema:'required-nexus-collection-review/1',candidateArchiveSHA256:sha('fixture'),
    candidateArchiveBytes:123, recipeSHA256:rootSHA,stagedRootFiles:{'collection.json':rootSHA},patches:[],
    required:[{tag:'tag',modId:12,fileId:34,archiveBytes:123,originalSHA256:sha('fixture original')},
      {tag:'other',modId:56,fileId:78}]});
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
    assert.deepEqual(args,{gameId:'cyberpunk2077',limit:500});
    return [{id:'archive',state:'finished',identityVerified:true,identityAmbiguous:false,
      gameId:'cyberpunk2077',nexusModId:12,nexusFileId:34}];
  }});
  assert.deepEqual(calls,['health','list_downloads','read_mod_lifecycle','health']);
  assert.deepEqual(result.files.map(file => file.observation),['finished','not_observed']);
  assert.equal(result.archiveIntegrityVerified,false);
  assert.deepEqual(result.lifecycle[0].incomingRequires,[{ownerId:'another-collection'}]);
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
  const stopped = await runCollectionWorkflow(options);
  assert.equal(stopped.status,'dialog_reconciliation_required');
  assert.equal(stopped.requestId,`cw_${workflowId}_d0`);
  assert.equal(writes,1);
  assert.deepEqual(await runCollectionWorkflow({...options}),stopped);
  assert.equal(runs,2);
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

test('a replaced expected deployment pin does not allocate or dispatch an approved download', async t => {
  const f = fixture(t);
  const {workflowId} = await f.registration({...f.plan,downloadApprovals:['tag']});
  fs.writeFileSync(f.plan.deployment.expected.path,'{"different":true}');
  await assert.rejects(runCollectionWorkflow({workflowId,workspace:f.workspace,call:async () => {
    assert.fail('invalid deployment pin allowed a native call');
  }}), /RELEASE_CAPTURE_FILE_CHANGED/);
  assert.equal(fs.existsSync(path.join(f.journal(workflowId),'archive-0.intent.json')),false);
});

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
});
