'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {releaseRulesSHA256} = require('./collection-release-state.cjs');
const {rebindPrivateCollectionOrdering} = require('./private-order-rebind.cjs');
const {validAttempt,validCompletion,VERIFICATION} = require('./receipts.cjs');
const {safe} = require('./serialization.cjs');

function fixture(t) {
  const gamePath = fs.mkdtempSync(path.join(os.tmpdir(),'order-rebind-'));
  t.after(()=>fs.rmSync(gamePath,{recursive:true,force:true}));
  const manifest = path.join(gamePath,'vortex.deployment.json');
  fs.writeFileSync(manifest,'manifest');
  const gameId='cyberpunk2077', profileId='live', ruleOwnerId='cp-mod';
  const rule = (id,archiveId) => ({type:'after',source:{tag:'custom-rule'},reference:{id,idHint:id,archiveId}});
  const owner = (id,archiveId,rules=[]) => ({id,archiveId,state:'installed',rules});
  const invariant = rule('unrelated','archive-unrelated');
  const cp = owner(ruleOwnerId,'root-cp',[rule('oldCE','archive-ce'),invariant,rule('oldUtil','archive-util')]);
  const originalMods = {[ruleOwnerId]:cp,oldCE:owner('oldCE','archive-ce'),oldUtil:owner('oldUtil','archive-util'),
    newCE:owner('newCE','archive-ce'),newUtil:owner('newUtil','archive-util')};
  const profiles = {live:{gameId,modState:{[ruleOwnerId]:{enabled:true},newCE:{enabled:true},newUtil:{enabled:true}}},
    rollback:{gameId,modState:{oldCE:{enabled:true},oldUtil:{enabled:true}}}};
  let state={settings:{automation:{deploy:false},profiles:{nextProfileId:profileId}},
    persistent:{mods:{[gameId]:originalMods},profiles,downloads:{},deployment:{needToDeploy:{[gameId]:false}}},
    session:{base:{activity:{},toolsRunning:{}},collections:{},notifications:{dialogs:[]}}};
  const api={getState:()=>state,store:{dispatch(action){
    calls.push(action);
    const current=state.persistent.mods[gameId];
    const target=current[action.modId];
    const next=target.rules.filter(rule=>!action.replacements.some(row=>row.oldRule.reference.id===rule.reference.id));
    state={...state,persistent:{...state.persistent,deployment:{needToDeploy:{[gameId]:true}},
      mods:{[gameId]:{...current,[action.modId]:{...target,rules:[...next,...action.replacements.map(row=>row.newRule)]}}}}};
  }}};
  const calls=[], selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const actions={modRulesReplaced:(gameId,modId,replacements)=>({type:'MOD_RULES_REPLACED',gameId,modId,replacements})};
  const util={getVortexPath:()=>gamePath};
  const args={gameId,profileId,gamePath,stagingPath:gamePath,downloadPath:gamePath,modId:'root',
    requestId:'order_fixture_001',downloadId:'collection-zip',trackedReviewSHA256:'a'.repeat(64),
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'},ruleOwnerId,
    expectedRulesSHA256:releaseRulesSHA256(cp.rules),
    manifestSHA256:createHash('sha256').update('manifest').digest('hex'),
    edgeIndexes:[4,5],oldTargetIds:['oldCE','oldUtil']};
  const ordering=['newCE','newUtil'].map((targetId,index)=>({index:index+4,sourceId:ruleOwnerId,targetId,
    type:'after',matched:false,matchingCount:0,reverseCount:0}));
  const watch={before:()=>{},after:()=>{}};
  const prepare=async()=>({result:{ordering},revalidate:()=>watch.before(),verifyProofs:()=>watch.after()});
  let completion;
  const run=(effect=(apply,check)=>{check();return apply();})=>rebindPrivateCollectionOrdering(api,actions,selectors,
    util,args,undefined,effect,v=>{completion=v;},prepare);
  return {api,args,run,profiles,calls,cp,invariant,manifest,ordering,watch,checkCompletion:()=>completion()};
}

test('one reducer action replaces exactly two rules and both durable receipt phases validate', async t=>{
  const f=fixture(t);
  const result=await f.run();
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0].replacements.map(row=>row.newRule.reference.id),['newCE','newUtil']);
  assert.deepEqual(f.calls[0].replacements.map(row=>row.newRule.source),[{tag:'custom-rule'},{tag:'custom-rule'}]);
  const state=f.api.getState();
  assert.equal(state.persistent.profiles,f.profiles);
  assert.deepEqual(state.persistent.mods.cyberpunk2077['cp-mod'].rules[0],f.invariant);
  assert.doesNotThrow(f.checkCompletion);
  const base={protocol:'vortex-agent/1',receiptVersion:2,gameId:f.args.gameId,profileId:f.args.profileId,
    requestId:f.args.requestId,operation:'rebind_private_collection_ordering',at:'2026-12-05T05:00:00.000Z'};
  const attempt={...base,parameters:f.args};
  const completion={...base,operationCompleted:true,diskDeploymentVerified:false,verificationRequired:VERIFICATION,...result};
  assert(validAttempt(safe(attempt,f.api,'receipt')));
  assert(validCompletion(safe(completion,f.api,'receipt'),attempt));
  assert(!validAttempt({...attempt,parameters:{...f.args,edgeIndexes:[4,4]}}));
  assert(!validCompletion({...completion,replacedCount:1},attempt));
});

for (const [label, mutate, reason] of [
  ['shared profile',f=>{f.profiles.rollback.modState['cp-mod']={enabled:true};},'SHARED_OWNER'],
  ['changed rules',f=>{f.cp.rules.push({type:'after',reference:{id:'another'}});},'RULE_PREIMAGE_CHANGED'],
  ['existing new reference',f=>{f.cp.rules.push({type:'requires',reference:{id:'newCE'}});
    f.args.expectedRulesSHA256=releaseRulesSHA256(f.cp.rules);},'REFERENCE_COLLISION'],
  ['unapproved mismatch',f=>{f.ordering[1].index=6;},'EDGES_CHANGED'],
  ['automatic deployment on',f=>{f.api.getState().settings.automation.deploy=true;},'PROTECTED_STATE_CHANGED'],
]) {
  test('refuses '+label+' before any dispatch',async t=>{
    const f=fixture(t);mutate(f);
    await assert.rejects(f.run(),new RegExp(reason));
    assert.equal(f.calls.length,0);
  });
}

test('a late manifest change prevents dispatch and a later profile change invalidates completion',async t=>{
  const f=fixture(t);
  await assert.rejects(f.run((apply,check)=>{fs.writeFileSync(f.manifest,'different');check();apply();}),/MANIFEST_CHANGED/);
  assert.equal(f.calls.length,0);
  fs.writeFileSync(f.manifest,'manifest');
  await f.run();
  f.profiles.rollback.modState.oldCE.enabled=false;
  assert.throws(f.checkCompletion,/PROTECTED_STATE_CHANGED/);
});
