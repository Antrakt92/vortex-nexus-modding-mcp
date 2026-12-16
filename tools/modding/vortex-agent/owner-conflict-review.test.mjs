import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModLifecycle} from './lifecycle-inspection.cjs';
import {previewOwnerUpdate} from './owner-update-plan.mjs';
import {previewOwnerConflicts} from './owner-conflict-review.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const gameId='cyberpunk2077', profileId='active';
const context={gameId,profileId,gamePath:'F:/Game',stagingPath:'F:/Mods',downloadPath:'D:/Downloads',
  filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'2:4'}};
const edge = (type,id) => ({type,reference:{id}});
const overlap = {path:'r6/scripts/owner.reds',modIds:['next','left']};

function fixture(rules={},conflicts=[]) {
  const mods={}, files={}, modState={};
  for (const [i,id] of ['prior','next','left','right'].entries()) {
    const archiveId='download-'+i;
    files[archiveId]={state:'finished',game:[gameId]};
    mods[id]={id,state:'installed',type:'',archiveId,rules:rules[id]??[],
      attributes:{modId:i<2 ? 1 : i,fileId:i+1,source:'nexus',downloadGame:gameId}};
    if (id!=='next') modState[id]={enabled:true};
  }
  const profiles={active:{gameId,modState},rollback:{gameId,modState:structuredClone(modState)}};
  const state={persistent:{profiles,mods:{[gameId]:mods},downloads:{files}}, settings:{
    automation:{deploy:false,install:false,enable:true,start:false,minimized:true}}};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const api={getState:()=>state};
  function snapshot() {
    const state=readCollectionReleaseState(api,selectors,{gameId,profileId});
    const stateSHA256=hash(state);
    const lifecycle=readModLifecycle(api,selectors,{testModReference:(mod,ref)=>mod.id===ref.id},
      {modIds:['prior','next'],expectedStateSHA256:stateSHA256});
    return {context,state,stateSHA256,lifecycle,deploymentManifestSHA256:hash('manifest')};
  }
  const input={before:snapshot(),pairs:[{priorId:'prior',nextId:'next'}],requestPrefix:'review-test'};
  const reviewed=previewOwnerUpdate(input);
  const completed=reviewed.plan.steps.map(({operation,requestId})=>({operation,requestId,adapterReceiptVerified:true}));
  modState.prior.enabled=false;
  modState.next={enabled:true};
  return {...input,reviewed,after:snapshot(),completion:{status:'completed',planId:reviewed.planId,completed,diskDeploymentVerified:false},
    scan:{conflicts,entriesScanned:20,truncated:false,totalCount:conflicts.length,winnerVerified:false}};
}

test('even an empty post-switch scan does not authorize deployment or return a plan',()=>{
  const input=fixture({left:[edge('after','right')],right:[edge('before','left')]});
  const initial=structuredClone(input);
  const result=previewOwnerConflicts(input);
  assert.equal(result.status,'review_required');
  assert.deepEqual(result.order,{edgeCount:1,unresolved:0,cycleDetected:false});
  assert.equal(result.scanSHA256,hash(input.scan));
  assert.equal(result.deploymentAuthorized,false);
  assert.equal(result.scanScopeVerified,false);
  assert.equal(result.winnerVerified,false);
  assert.equal(result.nativeOrderVerified,false);
  assert.equal(result.nativeEffects,false);
  assert(!Object.hasOwn(result,'plan'));
  assert.deepEqual(input,initial);
});

test('hold competing files including unrelated overlaps without exposing paths or owner names',()=>{
  const result=previewOwnerConflicts(fixture({},[overlap,{path:'other/file',modIds:['left','right']}]));
  assert.equal(result.status,'held');
  assert.deepEqual(result.reasons,['COMPETING_OWNERS']);
  assert.equal(result.affected,1);
  assert.deepEqual(result.overlaps.map(row=>row.replacements),[1,0]);
  assert(!JSON.stringify(result).includes('owner.reds'));
});

test('hold projected cycles and ambiguous, stale or compound references',()=>{
  assert.deepEqual(previewOwnerConflicts(fixture({left:[edge('conflicts','right')]})).reasons,
    ['UNRESOLVED_CONFLICT_RULE']);
  for (const rules of [{left:[edge('before','left')]},{left:[edge('after','right')],right:[edge('after','left')]}]) {
    assert.deepEqual(previewOwnerConflicts(fixture(rules)).reasons,['ORDER_CYCLE']);
  }
  for (const reference of [{id:'prior'},{tag:'x'},{idHint:'right'},{id:'right',fileMD5:'a'.repeat(32)}]) {
    assert.deepEqual(previewOwnerConflicts(fixture({left:[{type:'after',reference}]})).reasons,['UNRESOLVED_ORDER']);
  }
});

test('fail on truncated, contradictory or unsupported scan evidence',()=>{
  for (const patch of [{truncated:true},{entriesScanned:1},{entriesScanned:20001},{winnerVerified:true},
    {totalCount:0},{nameFilter:'filter'},{conflicts:[{...overlap,path:'../file'}]},
    {totalCount:2,conflicts:[overlap,{...overlap,path:overlap.path.toUpperCase()}]},
    ...[['left'],['next','prior'],['next','next'],['next','unknown']].map(modIds=>({conflicts:[{...overlap,modIds}]}))]) {
    const input=fixture({},[overlap]);
    Object.assign(input.scan,patch);
    assert.throws(()=>previewOwnerConflicts(input), /OWNER_CONFLICT_/);
  }
});

test('do not assess a partial switch or altered rollback profile',()=>{
  const input=fixture();
  input.completion.completed.pop();
  assert.throws(()=>previewOwnerConflicts(input), /RECEIPTS/);
  const original=fixture();
  const after=original.after;
  after.state.raw.profiles.find(row=>row.id==='rollback').modState.right.enabled=false;
  after.stateSHA256=after.lifecycle.stateSHA256=hash(after.state);
  assert.throws(()=>previewOwnerConflicts(original), /DRIFT/);
});
