'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {stripTypeScriptTypes} = require('node:module');
const {runInNewContext} = require('node:vm');
const {releaseRulesSHA256} = require('./collection-release-state.cjs');
const {rebindPrivateCollectionOrdering} = require('./private-order-rebind.cjs');
const {validAttempt,validCompletion,VERIFICATION} = require('./receipts.cjs');
const {safe} = require('./serialization.cjs');

function fixture(t, onModsChanged = (_api, _before, _after, setPending) => setPending()) {
  const gamePath = fs.mkdtempSync(path.join(os.tmpdir(),'order-rebind-'));
  t.after(()=>fs.rmSync(gamePath,{recursive:true,force:true}));
  const manifest = path.join(gamePath,'vortex.deployment.json');
  fs.writeFileSync(manifest,'manifest');
  const gameId='cyberpunk2077', profileId='live', ruleOwnerId='cp-mod';
  const rule = (id,archiveId) => ({type:'after',source:{tag:'custom-rule'},reference:{id,idHint:id,archiveId}});
  const owner = (id,archiveId,rules=[]) => ({id,archiveId,state:'installed',attributes:{version:'1.0'},rules});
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
    const previous=state.persistent.mods;
    const current=previous[gameId];
    const target=current[action.modId];
    const next=target.rules.filter(rule=>!action.replacements.some(row=>row.oldRule.reference.id===rule.reference.id));
    state={...state,persistent:{...state.persistent,
      mods:{...previous,[gameId]:{...current,[action.modId]:{...target,rules:[...next,...action.replacements.map(row=>row.newRule)]}}}}};
    onModsChanged(api,previous,state.persistent.mods,()=>{
      const deployment=state.persistent.deployment;
      state={...state,persistent:{...state.persistent,deployment:{...deployment,needToDeploy:{...deployment.needToDeploy,[gameId]:true}}}};
    });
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

function triple(t) {
  const f=fixture(t), mods=f.api.getState().persistent.mods.cyberpunk2077;
  for (const id of ['oldHG','newHG']) mods[id]={id,archiveId:'archive-hg',state:'installed',rules:[]};
  f.profiles.live.modState.newHG={enabled:true};
  f.cp.rules.push({type:'after',reference:{id:'oldHG',idHint:'oldHG',archiveId:'archive-hg'}});
  f.args.expectedRulesSHA256=releaseRulesSHA256(f.cp.rules);
  f.args.edgeIndexes=[3,4,7];
  f.args.oldTargetIds.push('oldHG');
  f.ordering.push({...f.ordering[0],targetId:'newHG'});
  f.ordering.forEach((row,i)=>{row.index=f.args.edgeIndexes[i];});
  return f;
}

for(const count of [2,3]) test(`one reducer action replaces ${count} rules with bound receipts`, async t=>{
  const f=count===2?fixture(t):triple(t);
  const result=await f.run();
  assert.equal(result.replacedCount,count);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0].replacements.map(row=>row.newRule.reference.id),f.ordering.map(r=>r.targetId));
  for (const {oldRule,newRule} of f.calls[0].replacements) assert.deepEqual(newRule.source,oldRule.source);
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
  for(const n of [1,5-count,4]) assert(!validCompletion({...completion,replacedCount:n},attempt));
});

for (const [label, mutate, reason] of [
  ['shared profile',f=>{f.profiles.rollback.modState['cp-mod']={enabled:true};},'SHARED_OWNER'],
  ['changed rules',f=>{f.cp.rules.push({type:'after',reference:{id:'another'}});},'RULE_PREIMAGE_CHANGED'],
  ['existing new reference',f=>{f.cp.rules.push({type:'requires',reference:{id:'newCE'}});
    f.args.expectedRulesSHA256=releaseRulesSHA256(f.cp.rules);},'REFERENCE_COLLISION'],
  ['unapproved mismatch',f=>{f.ordering[1].index=6;},'EDGES_CHANGED'],
  ['automatic deployment on',f=>{f.api.getState().settings.automation.deploy=true;},'AUTO_DEPLOY_ENABLED'],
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
  assert.throws(f.checkCompletion,/PROFILES_CHANGED/);
});

for (const [field, mutate, reason] of [
  ['native conflict activity', state=>{state.session.base.activity.mods=['conflicts'];}, 'HOST_BUSY'],
  ['automation', state=>{state.settings={...state.settings,automation:{deploy:true}};}, 'AUTO_DEPLOY_ENABLED'],
  ['settings', state=>{state.settings={...state.settings,mods:{}};}, 'SETTINGS_CHANGED'],
  ['profiles', state=>{state.persistent.profiles=structuredClone(state.persistent.profiles);}, 'PROFILES_CHANGED'],
  ['downloads', state=>{state.persistent.downloads={...state.persistent.downloads};}, 'DOWNLOADS_CHANGED'],
  ['another game deployment', state=>{state.persistent.deployment.needToDeploy.other=true;}, 'DEPLOYMENT_STATE_CHANGED'],
  ['collection records', state=>{state.persistent.collections={};}, 'COLLECTIONS_CHANGED'],
]) {
  test(`identifies protected ${field} changes after the native action`, async t=>{
    const f=fixture(t);
    await assert.rejects(f.run((apply,check)=>{
      check();
      apply();
      assert.equal(f.api.getState().persistent.deployment.needToDeploy.cyberpunk2077,true);
      mutate(f.api.getState());
    }), new RegExp(`^Error: COLLECTION_ORDER_REBIND_${reason}$`));
    assert.equal(f.calls.length,1);
  });
}

const stockSource = process.env.VORTEX_ORDER_REBIND_FIXTURE_SOURCE;
test('stock 2.11 ordering and conflict listeners interact with the guarded receipt checks',
  {skip:stockSource ? false : 'Set VORTEX_ORDER_REBIND_FIXTURE_SOURCE to the reviewed Vortex source checkout'}, async t=>{
  const commit='9c785f8ae3741def2421d6a1ed66cf52b1035414';
  function readStock(file,sha) {
    const bytes=execFileSync('git',['-C',stockSource,'show',`${commit}:${file}`]);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),sha);
    return bytes.toString('utf8');
  }
  function between(source,start,end) {
    const from=source.indexOf(start), to=source.indexOf(end,from+start.length);
    assert(from>=0&&to>from, `Missing pinned source section ${start}`);
    return source.slice(from,to);
  }
  const management=readStock('src/renderer/src/extensions/mod_management/eventHandlers.ts',
    '41a8bdafda53c1818088f1a04b29b53db53ec2445910a5075fc9ef9d664544d8');
  const dependencies=readStock('extensions/mod-dependency-manager/src/index.tsx',
    '3e29b62dfd52d1e6311692db3fa5402b1b9fc0dac16b58b21930ba651cd0c2ec');
  const managementListener=between(management,'function loadOrderRulesChanged','async function undeploy')
    .replace('export function onModsChanged','function onModsChanged');
  const dependencyMatcher=between(dependencies,'function changeMayAffectRules','function makeLoadOrderAttribute');
  const dependencyListener=between(dependencies,'  api.onStateChange(["persistent", "mods"]', '\n\n  api.onAsync(');
  const copy=(obj,predicate)=>Object.fromEntries(Object.entries(obj).filter(([k,v])=>predicate(v,k)));
  const graphSame=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
  const getSafe=(object,keys,fallback)=>keys.reduce((item,key)=>item?.[key],object)??fallback;
  const pending=[],listeners=[],queued=[];
  const observer=runInNewContext(stripTypeScriptTypes(managementListener+dependencyMatcher)+
    '\n;({onModsChanged,register(api,store){'+dependencyListener+'}});',{
      _: {omit:(o,keys)=>copy(o,(_,k)=>!keys.includes(k)),omitBy:(o,p)=>copy(o,v=>!p(v)),
        xorWith:(a,b,eq)=>[...a.filter(x=>!b.some(y=>eq(x,y))),...b.filter(x=>!a.some(y=>eq(x,y)))],isEqual:graphSame},
      selectors:{activeGameId:()=> 'cyberpunk2077',getCollectionActiveSession:state=>state.session.collections.activeSession},
      activeGameId:()=> 'cyberpunk2077',getSafe,util:{getSafe},setDeploymentNecessary:(gameId,required)=>({gameId,required}),
      updateRulesDebouncer:{schedule:(callback,gameId)=>queued.push({callback,gameId})},
      updateConflictDebouncer:{schedule:(_callback,calculateOverrides)=>pending.push(calculateOverrides)},
    });
  const f=fixture(t,(api,before,after,markPending)=>{
    const stock={...api,store:{getState:api.getState,dispatch(action){
      assert.equal(action.gameId,'cyberpunk2077');assert.equal(action.required,true);markPending();
    }},onStateChange(keys,listener){assert.equal(keys.join('.'),'persistent.mods');listeners.push(listener);}};
    observer.register(stock,stock.store);
    observer.onModsChanged(stock,before,after);
    listeners[0](before,after);
  });
  await f.run();
  const state=f.api.getState();
  assert.equal(state.persistent.deployment.needToDeploy.cyberpunk2077,true);
  assert.equal(queued.length,1);assert.equal(queued[0].gameId,'cyberpunk2077');
  queued[0].callback();
  assert.deepEqual(pending,[true]);
  // The resident conflict worker marks mods:conflicts while its asynchronous scan runs.
  state.session.base.activity.mods=['conflicts'];
  assert.throws(f.checkCompletion,/COLLECTION_ORDER_REBIND_HOST_BUSY/);
  state.session.base.activity.mods=[];
  assert.doesNotThrow(f.checkCompletion);
  assert.equal(f.calls.length,1);
});

for (const [label,change] of [
  ['incomplete pair', f=>{f.args.oldTargetIds.pop();}],
  ['partial subset', f=>{f.args.edgeIndexes.pop();f.args.oldTargetIds.pop();}],
  ['repeated old target', f=>{f.args.oldTargetIds[2]='oldCE';}],
  ['unordered indices', f=>{f.args.edgeIndexes[2]=2;}],
  ['four entries', f=>{f.args.edgeIndexes.push(8);f.args.oldTargetIds.push('oldOther');}],
  ['reverse third edge', f=>{f.ordering[2].reverseCount=1;}],
  ['changed third archive', f=>{f.api.getState().persistent.mods.cyberpunk2077.oldHG.archiveId='changed';}],
  ['duplicate new target', f=>{
    f.ordering[2].targetId='newCE';
    f.api.getState().persistent.mods.cyberpunk2077.oldHG.archiveId='archive-ce';
    f.cp.rules.at(-1).reference.archiveId='archive-ce';
    f.args.expectedRulesSHA256=releaseRulesSHA256(f.cp.rules);
  }],
]) test('three-edge plan refuses '+label+' before dispatch',async t=>{
  const f=triple(t);change(f);
  await assert.rejects(f.run(),/COLLECTION_ORDER_REBIND_/);
  assert.equal(f.calls.length,0);
});
