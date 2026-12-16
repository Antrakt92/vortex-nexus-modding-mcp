import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import lifecycle from './lifecycle-inspection.cjs';
import release from './collection-release-state.cjs';
import {planQueue} from './plan-contract.mjs';
import {previewOwnerUpdate, previewOwnerRollback, previewInterruptedUpdate} from './owner-update-plan.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const gameId = 'cyberpunk2077', profileId = 'active';
const context = {gameId, profileId, gamePath:'F:\\Game', stagingPath:'F:\\Mods', downloadPath:'D:\\Downloads',
  filesystemIds:{gamePath:'1:2', stagingPath:'1:3', downloadPath:'2:4'}};

function fixture(count=2, edit=()=>{}, interrupted=false) {
  const pairs = Array.from({length:count}, (_,i) => ({priorId:'Old '+i, nextId:'New '+i}));
  const mods = {}, files = {}, modState = {}, modIds = [];
  for (const [i,{priorId,nextId}] of pairs.entries()) {
    for (const id of [priorId,nextId]) {
      modIds.push(id);
      const archiveId = 'archive-'+modIds.length;
      files[archiveId] = {game:[gameId], state:'finished', size:42};
      mods[id] = {id, archiveId, state:'installed', type:'', attributes:{modId:i+1, fileId:modIds.length,
        downloadGame:gameId, source:'nexus'}};
    }
    modState[priorId] = {enabled:true};
  }
  const profiles = {active:{id:profileId, gameId, modState}, dev:{id:'dev', gameId, modState:structuredClone(modState)}};
  const automation = {deploy:false, install:false, enable:true, start:false, minimized:true};
  const native = {persistent:{profiles, mods:{[gameId]:mods}, downloads:{files}}, settings:{automation}};
  const api = {getState:()=>native};
  const selectors = {activeGameId:()=>gameId, activeProfileId:()=>profileId};
  const util = {testModReference:(mod,ref)=>mod.id === ref.id};
  function snapshot() {
    const state = release.readCollectionReleaseState(api, selectors, {gameId,profileId});
    return {state, stateSHA256:digest(state), context:structuredClone(context), deploymentManifestSHA256:digest('manifest'),
      lifecycle:lifecycle.readModLifecycle(api, selectors, util, {modIds,expectedStateSHA256:digest(state)})};
  }
  edit({mods, files, modState, automation});
  const before = snapshot();
  for (const {priorId,nextId} of pairs) {
    modState[priorId].enabled = false;
    if (!interrupted) modState[nextId] = {enabled:true};
  }
  return {before, pairs, requestPrefix:'request-01', after:snapshot()};
}

test('durable stop after disable only permits a new review of restoring original flags', async () => {
  const x = fixture(10,undefined,true);
  x.reviewed = previewOwnerUpdate(x);
  const {planId,plan} = x.reviewed;
  const [a,b] = plan.steps;
  const {runPlan,inspectPlan}=await import('./session.mjs');
  const {createPlanJournal}=await import('./plan-journal.mjs');
  const {default:schema}=await import('./receipts.cjs');
  const {default:fs}=await import('node:fs');
  const {default:os}=await import('node:os');
  const {default:path}=await import('node:path');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'interrupted-update-'));
  const journal=createPlanJournal({root:path.join(temp,'plans')});
  const controller=new AbortController();
  const protocol='vortex-agent/1';
  const empty={protocol,attempt:null,completion:null,failure:null,interlock:null,receiptIssues:[],
    incompleteCompletionObserved:false,adapterTerminalReceiptObserved:false,terminalOperationVerified:false};
  let receipt;
  async function call(operation,args) {
    if(operation==='health') return {protocol,...context};
    const {requestId}=args;
    if(operation==='reconcile_operation') return requestId===a.requestId && receipt ? receipt : empty;
    assert.equal(operation,'set_mods_enabled');
    assert.equal(requestId,a.requestId);
    assert.equal(receipt,undefined);
    controller.abort();
    const ack={protocol,operation,requestId,operationCompleted:true,diskDeploymentVerified:false,
      modIds:args.modIds,enabled:false,enabledFlagsVerified:true};
    const identity={protocol,operation,requestId,gameId,profileId,receiptVersion:schema.VERSION,at:new Date().toISOString()};
    receipt={...empty,terminalOperationVerified:true,adapterTerminalReceiptObserved:true,
      attempt:{...identity,parameters:args},completion:{...ack,...identity,verificationRequired:schema.VERIFICATION}};
    return ack;
  }
  try {
    x.completion=await runPlan(plan,{apply:true,journal,call,signal:controller.signal});
    x.history=await inspectPlan(planId,{journal,call});
    assert.equal(x.completion.code,'PLAN_CANCELLED');
    assert.equal(x.history.journalState,'stopped');
  } finally { fs.rmSync(temp,{recursive:true}); }
  const restore=previewInterruptedUpdate(x);
  assert.deepEqual(restore.plan.steps,[{...a,enabled:true,requestId:x.requestPrefix+'-restore'}]);
  assert.equal(restore.nativeEffects,false);
  assert.equal(restore.plan.deploy,null);
  const bytes=Buffer.from(JSON.stringify(x));
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  assert.deepEqual(await reviewOwnerInput(['interrupted',digest(x)],[bytes]),restore);
  Object.assign(x.completion,{operation:b.operation,requestId:b.requestId,invocationAttempted:false});
  assert.deepEqual(previewInterruptedUpdate(x),restore);
  for(const mutate of [
    y=>y.history.journalUsable=false,y=>y.history.code='ERROR',y=>y.history.retryAllowed=true,
    y=>y.completion.code='REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN',y=>delete y.completion.code,
    y=>y.history.journalAdvanced=true,y=>y.history.journalState='running',
    y=>y.history.steps[1].state='uncertain',y=>y.history.steps[0].remoteChecked=false,
    y=>y.completion.invocationAttempted=true,y=>y.completion.journalIssue='ERROR',
    y=>y.completion.requestId=a.requestId,y=>y.completion.completed=[],
    y=>y.after=fixture(10).after,y=>y.after.deploymentManifestSHA256=digest('other'),
    y=>y.after=fixture(10,z=>{z.files['archive-1'].size=43;},true).after,
  ]) {
    const y=structuredClone(x);
    mutate(y);
    assert.throws(()=>previewInterruptedUpdate(y),/OWNER_UPDATE/);
  }
});

function completed(count) {
  const input = fixture(count);
  const reviewed = previewOwnerUpdate(input);
  const completion = {status:'completed', planId:reviewed.planId, diskDeploymentVerified:false,
    completed:reviewed.plan.steps.map(({operation,requestId}) => ({operation,requestId,adapterReceiptVerified:true}))};
  return {...input,reviewed,completion};
}

for (const count of [1,2,10]) test('flags-only v1 preview and verified inverse for '+count+' pair(s)', () => {
  const input = completed(count);
  const original = structuredClone(input);
  const inverse = previewOwnerRollback(input);
  const forward = planQueue(input.reviewed.plan), reverse = planQueue(inverse.plan);
  assert.equal(inverse.status,'review_required');
  assert.equal(inverse.nativeEffects,false);
  assert.equal(inverse.plan.deploy,null);
  assert.notEqual(input.reviewed.planId, inverse.planId);
  assert.equal(new Set([...forward,...reverse].map(step => step.args.requestId)).size,4);
  for (const queue of [forward,reverse]) {
    assert.deepEqual(queue.map(step => step.operation),['set_mods_enabled','set_mods_enabled']);
    assert.deepEqual(queue.map(step => step.args.enabled),[false,true]);
    assert.deepEqual(queue[0].args.modIds,input.pairs.map(row => queue === forward ? row.priorId : row.nextId));
    assert.deepEqual(queue[1].args.modIds,input.pairs.map(row => queue === forward ? row.nextId : row.priorId));
  }
  assert.deepEqual(input,original);
});

test('rejects unsafe owner selection, active consumers and source drift', () => {
  for (const [edit,code] of [
    [x => x.automation.deploy = true, /CONTEXT/],
    [x => x.mods['New 0'].attributes.modId = 42, /LINEAGE/],
    [x => x.mods['New 0'].type = 'collection', /OWNER/],
    [x => x.files['archive-2'].state = 'failed', /SOURCE/],
    [x => x.modState['New 0'] = {enabled:true}, /OWNER/],
    [x => x.mods['Old 0'].fileOverrides = ['file'], /OWNER/],
    [x => {
      x.mods.consumer = {id:'consumer', state:'installed', type:'collection', rules:[{type:'requires',reference:{id:'Old 0'}}]};
      x.modState.consumer = {enabled:true};
    }, /DEPENDENCY/],
    [x => {
      x.mods.third = {id:'third', state:'installed', type:'', attributes:{modId:1}};
      x.modState.third = {enabled:true};
    }, /EXTRA_PROVIDER/],
  ]) assert.throws(() => previewOwnerUpdate(fixture(1, edit)),code);
});

test('reject invalid stage leaves and overlapping selected owners even in disabled records', () => {
  for (const leaf of ['../Old 0', 'sub\\New', 'Old 0.', 'Old 0 ', 'NUL.txt', 'CON .log', 'COM²',
    'NEWVER~1', 'C:Old', 'NUL', 'Old:stream', 'X\x00', 'nEw 1', 'OLD 0']) {
    const input = fixture(2, x => { x.mods['New 0'].installationPath = leaf; });
    assert.throws(() => previewOwnerUpdate(input), /STAGE/, leaf);
  }
  for (const enabled of [false,true]) {
    const input = fixture(1, x => {
      x.mods.third = {id:'third', state:'installed', type:'', installationPath:'neW 0'};
      x.modState.third = {enabled};
    });
    assert.throws(() => previewOwnerUpdate(input), /STAGE/);
  }
});

test('partial operations, foreign receipts and changed review never produce a rollback', () => {
  for (const edit of [
    x => x.completion.status = 'failed',
    x => x.completion.planId = digest('other'),
    x => x.completion.completed.pop(),
    x => x.completion.completed.reverse(),
    x => x.completion.completed[0].adapterReceiptVerified = false,
    x => x.reviewed.plan.steps[0].enabled = true,
    x => x.after.context.profileId = 'dev',
    x => x.after.deploymentManifestSHA256 = digest('changed'),
    x => x.after.lifecycle.mods[0].profiles.pop(),
  ]) {
    const input = completed();
    edit(input);
    assert.throws(() => previewOwnerRollback(input), /OWNER_UPDATE_/);
  }
});

test('recomputed state digests cannot hide unexpected exposed state changes', () => {
  for (const edit of [
    raw => raw.profiles[1].modState['Old 0'].enabled = false,
    raw => raw.mods[0].recordSHA256 = digest('drift'),
    raw => raw.downloads[0].recordSHA256 = digest('drift'),
    raw => raw.profiles[0].modState.extra = {enabled:true},
    raw => raw.profiles[0].modState['Old 0'].enabled = true,
  ]) {
    const input = completed();
    edit(input.after.state.raw);
    input.after.stateSHA256 = digest(input.after.state);
    input.after.lifecycle.stateSHA256 = input.after.stateSHA256;
    assert.throws(() => previewOwnerRollback(input), /OWNER_UPDATE_/);
  }
});

test('offline review command requires exact bytes, strict keys and a distinct rollback request', async () => {
  const {reviewOwnerInput} = await import('./owner-review.mjs');
  const input = completed(2);
  const {before,pairs,requestPrefix}=input;
  const forward={before,pairs,requestPrefix};
  const command=(mode,value,pin,extra='')=>{
    const bytes=Buffer.from(JSON.stringify(value).replace(/}$/,extra+'}'));
    return reviewOwnerInput([mode,pin??createHash('sha256').update(bytes).digest('hex')],[bytes]);
  };
  assert.deepEqual(await command('update',forward),input.reviewed);
  assert.deepEqual(await command('rollback',input),previewOwnerRollback(input));
  await assert.rejects(command('update',forward,'a'.repeat(64)),/CHANGED/);
  await assert.rejects(command('update',{...forward,apply:true}),/FIELDS/);
  await assert.rejects(command('update',forward,undefined,',"pairs":[]'),/STRICT_JSON/);
  await assert.rejects(command('apply',forward),/USAGE/);
});

test('reject stale lifecycle data and aliased context before suggesting any flag changes',()=>{
  const consumer=requires=>fixture(1,x=>{
    x.mods.consumer={id:'consumer',state:'installed',type:'collection',
      rules:requires?[{type:'requires',reference:{id:'Old 0'}}]:[]};
    x.modState.consumer={enabled:true};
  });
  const drift=consumer(true);
  drift.before.lifecycle=consumer(false).before.lifecycle;
  assert.throws(()=>previewOwnerUpdate(drift),/COVERAGE/);
  const alias=fixture(1);
  alias.before.context.filesystemIds.stagingPath=alias.before.context.filesystemIds.gamePath;
  assert.throws(()=>previewOwnerUpdate(alias),/CONTEXT/);
  for (const root of ['F:/','F:/Mods.','F:/Mods /nested','F:/../Other','F:/Mods/nested','F:/CON','F:/NUL.txt','F:/Game/COM1/old','F:/COM²','F:/OLDGAM~1']) {
    const bad=fixture(1);
    bad.before.context.gamePath=root;
    assert.throws(()=>previewOwnerUpdate(bad),/CONTEXT/);
  }
  const stray=fixture(1,x=>{x.modState['new 0']={enabled:true};});
  assert.throws(()=>previewOwnerUpdate(stray),/FLAG_ALIAS/);
  const twin=fixture(1);
  twin.before.context.downloadPath='f:/mods/';
  assert.throws(()=>previewOwnerUpdate(twin),/CONTEXT/);
  const pending=fixture(1,x=>{x.mods['New 0'].installationPath='New 0.installing';});
  assert.throws(()=>previewOwnerUpdate(pending),/STAGE/);
});

test('a different rule reference invalidates a lifecycle observation even at equal counts',()=>{
  const withRef=id=>fixture(1,x=>{
    x.mods.consumer={id:'consumer',state:'installed',type:'collection',rules:[{type:'requires',reference:{id}}]};
    x.modState.consumer={enabled:true};
  });
  const a=withRef('Other'),b=withRef('Old 0');
  assert.equal(a.before.lifecycle.ruleCount,b.before.lifecycle.ruleCount);
  b.before.lifecycle=a.before.lifecycle;
  assert.throws(()=>previewOwnerUpdate(b),/LIFECYCLE_GENERATION/);
});

test('lifecycle rejects an incorrect release digest on the same Redux root',()=>{
  const game={persistent:{profiles:{active:{gameId,modState:{}}},mods:{[gameId]:{
    old:{id:'old',state:'installed',type:''}}},downloads:{files:{}}},
    settings:{automation:{deploy:false,install:false,enable:false,start:false,minimized:true}}};
  let reads=0;
  const api={getState(){reads++;return game;}};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  assert.throws(()=>lifecycle.readModLifecycle(api,selectors,{testModReference:()=>false},
    {gameId,modIds:['old'],expectedStateSHA256:'a'.repeat(64)}),/LIFECYCLE_STATE_CHANGED/);
  assert.equal(reads,1);
});
