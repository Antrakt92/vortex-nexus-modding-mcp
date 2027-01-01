import {test as nodeTest} from 'node:test';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createOperations,context as readContext,safe} from './guard.cjs';
import {createPlanJournal,canonicalPlanId} from './plan-journal.mjs';
import {preflightPlan,runPlan,inspectPlan} from './session.mjs';
import {validSwitchPlan} from './owner-switch.cjs';
import {readModLifecycle} from './lifecycle-inspection.cjs';

const test=(description,fn)=>nodeTest(description,{skip:process.platform!=='win32'},fn);
const gameId='cyberpunk2077',profileId='switch-test';
const fixture=(t,count=1)=>{
  const root=fixtureDirectory(t,os.tmpdir(),'vortex-switch-');
  const [gamePath,stagingPath,downloadPath]=['game','stage','downloads'].map(name=>{
    const dir=path.join(root,name);
    fs.mkdirSync(dir);
    return dir;
  });
  const pairs=Array.from({length:count},(_,i)=>({priorId:'Old '+i,nextId:'New '+i}));
  const mods={},files={},modState={},requests=[];
  const rel=i=>'r6/scripts/owner'+i+'.reds';
  const staged=(id,i=0)=>path.join(stagingPath,id,rel(i));
  const live=i=>path.join(gamePath,rel(i));
  const manifest=path.join(gamePath,'vortex.deployment.json');
  fs.mkdirSync(path.dirname(live(0)),{recursive:true});
  for(const [i,pair] of pairs.entries()) {
    for(const [index,id] of [pair.priorId,pair.nextId].entries()) {
      const fileId=100+i*2+index,archiveId='zip-'+fileId;
      mods[id]={id,archiveId,state:'installed',type:'',installationPath:id,
        attributes:{source:'nexus',modId:20+i,fileId,downloadGame:gameId}};
      files[archiveId]={game:[gameId],state:'finished',size:1200,
        modInfo:{source:'nexus',nexus:{ids:{modId:20+i,fileId,gameId}}}};
      if(!index)modState[id]={enabled:true};
      fs.mkdirSync(path.dirname(staged(id,i)),{recursive:true});
      fs.writeFileSync(staged(id,i),'// fixture '+fileId);
    }
  }
  const deployment={needToDeploy:{[gameId]:false}};
  function deploy() {
    const rows=pairs.map(({priorId,nextId},i)=>{
      const source=modState[nextId]?.enabled?nextId:priorId;
      if(fs.existsSync(live(i)))fs.unlinkSync(live(i));
      fs.linkSync(staged(source,i),live(i));
      return {source,relPath:rel(i)};
    });
    fs.writeFileSync(manifest,JSON.stringify({gameId,targetPath:gamePath,stagingPath,deploymentMethod:'hardlink_activator',files:rows}));
    deployment.needToDeploy[gameId]=false;
  }
  deploy();
  const profiles={[profileId]:{id:profileId,gameId,modState},dev:{id:'dev',gameId,modState:structuredClone(modState)}};
  const state={persistent:{profiles,mods:{[gameId]:mods},downloads:{files},deployment},
    settings:{automation:{enable:false,deploy:false,start:false,minimized:false,install:false},
      profiles:{nextProfileId:profileId},gameMode:{discovered:{[gameId]:{path:gamePath}}}},
    session:{base:{activity:{},toolsRunning:{}},notifications:{dialogs:[]}}};
  const api={getState:()=>state};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,installPathForGame:()=>stagingPath,
    downloadPathForGame:()=>downloadPath};
  const context=readContext(api,selectors);
  const review={context,pairs,requestPrefix:'switch-test'};
  const setup={mods,profiles,files,staged,manifest,state,modState,requests,review,deploy,live,root};
  const actions={setModsEnabled:(app,profile,ids,enabled,options)=>{
    assert.equal(app,api);
    assert.deepEqual(options,{allowAutoDeploy:false,reason:'user_manual',installed:true});
    assert.equal(profile,profileId);
    requests.push({ids,enabled});
    for(const id of ids)modState[id]={...modState[id],enabled,[enabled?'enabledTime':'disabledTime']:Date.now()};
    deployment.needToDeploy[gameId]=true;
    setup.onAction?.();
  }};
  const proof={hostVersion:'2.12.0',sourceAdmitted:true};
  const receipts=path.join(root,'receipts');
  const ops=createOperations(api,actions,selectors,{receipts,stopped:()=>{},
    util:{testModReference:(record,ref)=>record.id===ref.id,getVortexPath:()=>root},
    switchAdmission:()=>Object.assign(async()=>proof,{revalidate:p=>assert.equal(p,proof)})});
  const journal=createPlanJournal({root:path.join(root,'journal')});
  const call=async(name,args)=>{
    if(name==='health')return {protocol:'vortex-agent/1',...context};
    const value=name==='read_mod_lifecycle'
      ?readModLifecycle(api,selectors,{testModReference:(record,ref)=>record.id===ref.id},args)
      :await ops[name](args);
    assert.deepEqual(safe(value,api,name),value);
    return value;
  };
  return Object.assign(setup,{proof,ops,call,journal,api,receipts,read:()=>call('read_installed_switch_plan',review)});
};

test('exact installed switch is guarded, reversible and does not deploy',async t=>{
  const {read,call,journal,requests,deploy,review,modState}=fixture(t,2);
  const first=await read();
  assert.ok(validSwitchPlan(first.plan));
  assert.equal((await preflightPlan(first.plan,{call,journal})).status,'ready');
  const result=await runPlan(first.plan,{call,journal,apply:true});
  assert.equal(result.status,'completed',JSON.stringify(result));
  assert.equal((await inspectPlan(result.planId,{call,journal})).status,'completed');
  assert.equal(modState['New 0'].enabled,true);
  deploy();
  const second=await call('read_installed_switch_plan',{...review,requestPrefix:review.requestPrefix+'-undo',
    pairs:review.pairs.map(({priorId,nextId})=>({priorId:nextId,nextId:priorId}))});
  assert.notEqual(first.switchFilesSHA256,second.switchFilesSHA256);
  const undo=await runPlan(second.plan,{call,journal,apply:true});
  assert.equal(undo.status,'completed',JSON.stringify(undo));
  assert.equal(requests.length,4);
  assert.equal(modState['New 0'].enabled,false);
  assert.equal(modState['Old 0'].enabled,true);
});

function reverse({context,pairs,requestPrefix}) {
  return {context,pairs:pairs.map(({priorId,nextId})=>({priorId:nextId,nextId:priorId})),requestPrefix:requestPrefix+'-undo'};
}
function dispatch(x,plan,index=0) {
  const {operation,...step}=plan.steps[index];
  return x.call(operation,{...plan.context,...step});
}
async function interrupt(x,review) {
  const {plan}=await x.call('read_installed_switch_plan',review);
  const c=new AbortController();
  const result=await runPlan(plan,{apply:true,journal:x.journal,signal:c.signal,call:async(name,args)=>{
    const value=await x.call(name,args);
    if(name==='set_mods_enabled')c.abort();
    return value;
  }});
  assert.equal(result.code,'PLAN_CANCELLED',JSON.stringify(result));
  assert.equal(result.completed.length,1);
  assert.equal(result.planId,canonicalPlanId(plan));
  return result.planId;
}

test('switch preflight and apply check all reserved rollback requests before disable',async t=>{
  for(const suffix of ['-restore','-undo-restore','-recover']) {
    const x=fixture(t),{journal,review}=x;
    let {plan}=await x.read();
    const occupied=review.requestPrefix+suffix;
    if(suffix!=='-restore') {
      assert.equal((await runPlan(plan,{journal,apply:true,call:x.call})).status,'completed');
      plan=(await x.call('read_installed_switch_plan',reverse(review))).plan;
    }
    const before=x.requests.length;
    const call=async(name,args)=>{
      const value=await x.call(name,args);
      if(name==='reconcile_operation' && args.requestId===occupied)return {...value,attempt:{requestId:occupied}};
      return value;
    };
    const preview=await preflightPlan(plan,{journal,call});
    assert.equal(preview.status,'blocked',occupied);
    assert.equal(preview.requestId,occupied);
    const held=await runPlan(plan,{journal,call,apply:true});
    assert.equal(held.code,'REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN');
    assert.equal(held.requestId,occupied);
    assert.equal(held.invocationAttempted,false);
    assert.equal(journal.read(held.planId),null);
    assert.equal(x.requests.length,before);
  }
});

test('a busy read before restore or recover leaves the exact approved recovery available',async t=>{
  for(const recovery of ['restore','recover']) {
    const x=fixture(t),{journal,review}=x;
    if(recovery==='recover') {
      const {plan}=await x.read();
      assert.equal((await runPlan(plan,{journal,apply:true,call:x.call})).status,'completed');
    }
    const direction=recovery==='restore'?review:reverse(review);
    const parent=await interrupt(x,direction), original=journal.read(parent), before=x.requests.length;
    const {plan}=await x.call('read_installed_switch_plan',{...direction,recovery});
    assert.equal((await preflightPlan(plan,x)).status,'ready');
    let reads=0;
    const held=await runPlan(plan,{journal,apply:true,call:async(name,args)=>{
      if(name==='reconcile_operation' && args.requestId===plan.steps[0].requestId && ++reads===1)
        throw Error('TEMPORARY_BUSY');
      return x.call(name,args);
    }});
    assert.equal(held.code,'TEMPORARY_BUSY');
    assert.equal(held.invocationAttempted,false);
    assert.equal(journal.read(held.planId),null);
    assert.equal(x.requests.length,before);
    assert.equal((await preflightPlan(plan,x)).status,'ready');
    const done=await runPlan(plan,{journal,call:x.call,apply:true});
    assert.equal(done.status,'completed');
    assert.equal(done.planId,held.planId);
    assert.deepEqual(journal.read(parent),original);
    assert.equal((await runPlan(plan,{journal,call:x.call,apply:true})).code,'PLAN_JOURNAL_EXISTS_HOLD');
    assert.equal(x.requests.length,before+1);
  }
});

for(const direction of ['restore','recover','forward'])for(const paged of [true,false]){
  test('the complete switch remains bound at settlement '+direction+' paged='+paged,async t=>{
    for(const drift of ['sibling','archive','missing','answer','none']){
      const x=fixture(t,2),{journal,review}=x;
      if(direction==='recover'){
        const {plan}=await x.read();
        assert.equal((await runPlan(plan,{journal,apply:true,call:x.call})).status,'completed');
      }
      const selected=direction==='recover'?reverse(review):review;
      if(direction!=='forward')await interrupt(x,selected);
      const {plan}=await x.call('read_installed_switch_plan',direction==='forward'?selected:{...selected,recovery:direction});
      const checkpoint=x.requests.length;
      const call=async(name,args)=>{
        const answer=await x.call(name,args);
        if(name==='health' && paged)Object.assign(answer,{inventoryPageVersion:1,inventoryMaxPageSize:2000});
        if(name==='set_mods_enabled' && args.enabled){
          const other=direction==='forward'?'Old 1':'New 1';
          if(drift==='sibling')x.modState[other]={enabled:true,enabledTime:Date.now()};
          if(drift==='archive')x.mods[other].archiveId='replacement';
        }
        if(name==='read_mod_lifecycle'){
          if(drift==='missing')answer.mods.pop();
          if(drift==='answer')answer.mods[1].activeEnabled=!answer.mods[1].activeEnabled;
        }
        return answer;
      };
      const result=await runPlan(plan,{call,journal,apply:true});
      assert.equal(result.status,drift==='none'?'completed':'stopped',drift+' '+JSON.stringify(result));
      if(drift!=='none')assert.equal(result.code,
        ['sibling','archive'].includes(drift)?'LIFECYCLE_STATE_CHANGED':'PLAN_FINAL_OWNER_CHANGED');
      assert.equal(result.completed.length,plan.steps.length);
      assert.equal(journal.read(result.planId).observed,plan.steps.length);
      assert.equal(journal.read(result.planId).state,result.status);
      assert.equal((await runPlan(plan,{call,journal,apply:true})).code,'PLAN_JOURNAL_EXISTS_HOLD');
      assert.equal(x.requests.length,checkpoint+plan.steps.length);
    }
  });
}

test('recovery requires the original durable stop, a stable journal and exact terminal state',async t=>{
  const x=fixture(t),{review,journal,call}=x;
  const original=await interrupt(x,review);
  const request={...review,recovery:'restore'};
  const {plan}=await call('read_installed_switch_plan',request);
  assert.equal((await preflightPlan(plan,{call,journal})).status,'ready');
  for(const drift of ['changed','fault','missing','state']) {
    let count=0;
    const fake={read:id=>{
      const row=journal.read(id);
      if(id===original && ++count===3) {
        if(drift==='fault')throw Error('PLAN_JOURNAL_CHANGED');
        if(drift==='changed')row.events[2].code='CHANGED';
        if(drift==='missing')row.events.splice(1,1);
      }
      return row;
    }};
    const observed=await preflightPlan(plan,{journal:fake,call:async(name,args)=>{
      const value=await call(name,args);
      if(name==='read_installed_switch_plan' && drift==='state')value.stateSHA256='f'.repeat(64);
      return value;
    }});
    assert.equal(observed.status,'blocked',drift);
  }
  assert.equal(x.requests.length,1);
  const result=await runPlan(plan,{apply:true,call,journal});
  assert.equal(result.status,'completed',JSON.stringify(result));
  assert.equal(x.modState['Old 0'].enabled,true);
  assert.equal(x.modState['New 0'],undefined);
  assert.equal((await inspectPlan(result.planId,{call,journal})).status,'completed');
  const mismatched=await inspectPlan(result.planId,{journal,call:async(name,args)=>{
    const value=await call(name,args);
    if(name==='reconcile_operation' && args.requestId===plan.steps[0].requestId)value.completion.previousStateSHA256='d'.repeat(64);
    return value;
  }});
  assert.equal(mismatched.steps[0].state,'uncertain');
  await assert.rejects(call('read_installed_switch_plan',request),/PREDECESSOR/);
  assert.equal((await runPlan(plan,{apply:true,call,journal})).status,'stopped');
  assert.equal(x.requests.length,2);
});

for (const stage of ['preflight','apply','intent','settle']) {
  test('recovery cannot outlive its original journal at '+stage,async t=>{
    const x=fixture(t), original=await interrupt(x,x.review);
    const {plan}=await x.call('read_installed_switch_plan',{...x.review,recovery:'restore'});
    let seenPreview=false, absent=false;
    const store={
      read:id=>id===original && absent?null:x.journal.read(id),
      begin:input=>{
        const writer=x.journal.begin(input);
        return {...writer,intent(...args) {
          const outcome=writer.intent(...args);
          if(stage==='intent')absent=true;
          return outcome;
        }};
      },
    };
    const call=async(name,args)=>{
      const result=await x.call(name,args);
      if(name==='read_installed_switch_plan')seenPreview=true;
      if(name==='health' && seenPreview && ['preflight','apply'].includes(stage))absent=true;
      if(stage==='settle' && name==='set_mods_enabled')absent=true;
      return result;
    };
    const preview=stage==='preflight';
    const result=preview?await preflightPlan(plan,{call,journal:store})
      :await runPlan(plan,{apply:true,call,journal:store});
    assert.equal(absent,true);
    assert.equal(result.status,preview?'blocked':'stopped',JSON.stringify(result));
    assert.equal(result.code,'OWNER_SWITCH_RECOVERY_HISTORY');
    assert.equal(x.requests.length,stage==='settle'?2:1);
    const record=x.journal.read(canonicalPlanId(plan));
    if(preview || stage==='apply')assert.equal(record,null);
    else {
      assert.equal(record.state,'stopped');
      assert.equal(record.events.filter(e=>e.kind==='intent').length,1);
      assert.equal(record.observed,stage==='settle'?1:0);
    }
  });
}

test('parked inverse cancelled between steps can restore only the original deployed provider',async t=>{
  const x=fixture(t),{review,call,journal}=x;
  const {plan}=await x.read();
  await assert.rejects(call('read_installed_switch_plan',{...review,requestPrefix:'unbound1-undo'}),/PREDECESSOR/);
  assert.equal((await runPlan(plan,{call,journal,apply:true})).status,'completed');
  const undo=reverse(review);
  await assert.rejects(call('read_installed_switch_plan',{...undo,requestPrefix:'unrelated'}),/UNRELATED_PENDING/);
  await interrupt(x,undo);
  await assert.rejects(call('read_installed_switch_plan',{...undo,recovery:'restore'}),/RECOVERY/);
  const recovery=await call('read_installed_switch_plan',{...undo,recovery:'recover'});
  assert.equal(recovery.plan.steps[0].requestId,review.requestPrefix+'-recover');
  const result=await runPlan(recovery.plan,{call,journal,apply:true});
  assert.equal(result.status,'completed',JSON.stringify(result));
  assert.equal(x.modState['Old 0'].enabled,true);
  assert.equal(x.modState['New 0'].enabled,false);
  assert.equal(x.requests.length,4);
});

test('a late profile switch stops the client without forgetting or resending either flag change',async t=>{
  const x=fixture(t),{plan}=await x.read(),{journal,requests}=x;
  let changed=false;
  const call=async(name,args)=>{
    const value=await x.call(name,args);
    if(name==='reconcile_operation' && args.requestId===plan.steps.at(-1).requestId && value.completion)changed=true;
    return changed && name==='health'?{...value,profileId:'dev'}:value;
  };
  const result=await runPlan(plan,{call,journal,apply:true});
  assert.equal(changed,true);
  assert.equal(result.status,'stopped');
  assert.equal(result.code,'PLAN_CONTEXT_DRIFT');
  assert.equal(result.completed.length,2);
  assert.ok(result.completed.every(step=>step.adapterReceiptVerified));
  assert.equal(result.invocationAttempted,undefined);
  assert.equal(journal.read(result.planId).state,'stopped');
  assert.equal(journal.read(result.planId).observed,2);
  const history=await inspectPlan(result.planId,{call,journal});
  assert.equal(history.journalState,'stopped');
  assert.equal(history.currentStateVerified,false);
  assert.equal(history.retryAllowed,false);
  assert.equal((await runPlan(plan,{call:x.call,journal,apply:true})).status,'stopped');
  assert.equal(requests.length,2);
});

test('a guarded switch detects a prior owner re-enabled after the replacement receipt',async t=>{
  const x=fixture(t),{plan}=await x.read(),{journal}=x;
  const call=async(name,args)=>{
    const value=await x.call(name,args);
    if(name==='reconcile_operation' && args.requestId===plan.steps[1].requestId && value.completion)
      x.modState['Old 0'].enabled=true;
    return value;
  };
  const result=await runPlan(plan,{call,journal,apply:true});
  assert.equal(result.status,'stopped');
  // The pinned lifecycle read refuses a changed generation before returning any flags.
  assert.equal(result.code,'LIFECYCLE_STATE_CHANGED');
  assert.equal(result.completed.length,2);
  assert.equal(result.invocationAttempted,undefined);
  const history=await inspectPlan(result.planId,{call:x.call,journal});
  assert.equal(history.journalState,'stopped');
  assert.ok(history.steps.every(step=>step.state==='adapter_completed'));
  assert.equal(x.requests.length,2);
});

test('a missing acknowledgement field or a foreign field cannot authorize enable',async t=>{
  for (const alter of [ack=>{delete ack.verificationRequired;},ack=>{ack.receiptVersion=1;}]) {
    const x=fixture(t),{plan}=await x.read();
    const result=await runPlan(plan,{journal:x.journal,apply:true,call:async(name,args)=>{
      const response=await x.call(name,args);
      if(name!=='set_mods_enabled') return response;
      const copy=structuredClone(response);
      alter(copy);
      return copy;
    }});
    assert.equal(result.status,'stopped');
    assert.equal(result.code,'OWNER_SWITCH_ACK_UNCERTAIN');
    assert.equal(x.requests.length,1);
    assert.equal(result.reconciliation.terminalOperationVerified,true);
  }
});

test('lost acknowledgement or contradictory observed flags cannot trigger another dispatch',async t=>{
  for(const mode of ['lost','flags','final']) {
    const x=fixture(t),{journal}=x;
    const {plan}=await x.read();
    const result=await runPlan(plan,{journal,apply:true,call:async(name,args)=>{
      const response=await x.call(name,args);
      if(name==='set_mods_enabled' && mode==='lost')throw Error('LOST_RESPONSE');
      if(response.completion && args.requestId===plan.steps[mode==='final'?1:0].requestId)
        response.enabledFlags[0].requestedFlagObserved=false;
      return response;
    }});
    assert.equal(result.status,'stopped');
    assert.equal(result.code,mode==='lost'?'LOST_RESPONSE':'OWNER_SWITCH_FLAGS_CHANGED');
    assert.equal((await inspectPlan(result.planId,{call:x.call,journal})).steps[0].state,'adapter_completed');
    assert.equal((await runPlan(plan,{journal,call:x.call,apply:true})).status,'stopped');
    assert.equal(x.requests.length,mode==='final'?2:1);
  }
});

test('recheck step two against the disable receipt, including dormant owners and the game',async t=>{
  for(const change of [
    x=>x.mods['New 0'].attributes.version='same-id-replaced',
    x=>x.profiles.dev.modState['New 0']={enabled:true},
    x=>x.profiles['switch-test'].name='new name',
    x=>fs.appendFileSync(x.staged('New 0'),' changed'),
    x=>fs.appendFileSync(x.manifest,' '),
    x=>x.state.settings.automation.deploy=true,
    x=>x.state.settings.profiles.nextProfileId='dev',
    x=>x.state.persistent.deployment.needToDeploy[gameId]=false,
  ]) {
    const x=fixture(t),{plan}=await x.read();
    await dispatch(x,plan);
    change(x);
    await assert.rejects(dispatch(x,plan,1),/OWNER_SWITCH_|PROFILE_TRANSITION_PENDING|OWNER_UPDATE_/);
    assert.deepEqual(x.requests,[{ids:['Old 0'],enabled:false}]);
    const receipt=await x.call('reconcile_operation',{requestId:plan.steps[1].requestId});
    if(receipt.failure)assert.equal(receipt.failure.effectsMayHaveOccurred,false);
  }
});

test('switch refuses contradictory identities and active consumers before writes',async t=>{
  for(const [change,code] of [
    [x=>x.profiles[profileId].id='other',/PROFILE_ID/],
    [x=>delete x.mods['New 0'].id,/MOD_ID/],
    [x=>x.mods['Old 0'].id='other',/MOD_ID/],
    [x=>x.files['zip-101'].game=['skyrim'],/IDENTITY/],
    [x=>x.files['zip-101'].modInfo.nexus.ids.modId=999,/IDENTITY/],
    [x=>x.files['zip-101'].modInfo.nexus.fileInfo={file_id:999},/IDENTITY/],
    [x=>x.mods['Old 0'].attributes.fileMD5='1'.repeat(32),/MD5/],
    [x=>x.files['zip-101'].state='started',/DOWNLOAD_BUSY/],
    [x=>x.mods['New 0'].installationPath='../outside',/TREE|STAGE_PATH/],
    [x=>x.mods['New 0'].fileOverrides=['r6/file'],/OVERRIDE|OWNER/],
    [x=>x.proof.hostVersion='2.11.0',/HOST_VERSION/],
    [x=>x.state.persistent.deployment.needToDeploy[gameId]=true,/DIRECTION/],
    [x=>x.state.session.notifications.dialogs.push({id:'busy'}),/BUSY/],
    [x=>x.state.persistent.mods.other={dup:{state:'installed',type:'',archiveId:'zip-101'}},/BINDING/],
    [x=>{x.mods.helper={id:'helper',state:'installed',type:'',installationPath:'helper',
      rules:[{type:'after',reference:{id:'Old 0'}}]};x.modState.helper={enabled:true};},/UNRESOLVED_ORDER/],
    [x=>{x.mods.root={id:'root',state:'installed',type:'collection',installationPath:'root',
      rules:[{type:'requires',reference:{id:'Old 0'}}]};x.modState.root={enabled:true};},/DEPENDENCY/],
  ]) {
    const x=fixture(t);
    change(x);
    await assert.rejects(x.read(),code);
    assert.equal(x.requests.length,0);
  }
});

test('reject partial, ambiguous and foreign winners, unmanaged paths and altered file generations',async t=>{
  for(const [change,code] of [
    [x=>fs.writeFileSync(x.staged('Old 0')+'.missing','data'),/PARTIAL_DEPLOYMENT/],
    [x=>fs.linkSync(x.staged('New 0'),x.staged('Old 0')+'.link'),/LINK|ALIAS/],
    [x=>{fs.writeFileSync(x.live(0)+'.new','unmanaged');fs.writeFileSync(x.staged('New 0')+'.new','other');},/UNMANAGED_DESTINATION/],
    [x=>{const m=JSON.parse(fs.readFileSync(x.manifest));m.files[0].source='unknown';
      fs.writeFileSync(x.manifest,JSON.stringify(m));},/FOREIGN_OWNER/],
    [x=>{x.modState['New 0']={enabled:true};x.deploy();delete x.modState['New 0'];},/DEPLOYED_DIRECTION/],
  ]) {
    const x=fixture(t);
    change(x);
    await assert.rejects(x.read(),code);
  }
  const x=fixture(t);
  fs.writeFileSync(x.staged('New 0')+'.new','new-only');
  const {plan}=await x.read();
  fs.appendFileSync(x.staged('New 0'),'changed');
  await assert.rejects(dispatch(x,plan),/STALE_PLAN/);
  assert.equal(x.requests.length,0);
});

test('unguarded steps, unreviewed output and unverified completions are refused',async t=>{
  const x=fixture(t),review=await x.read(),{plan}=review;
  for(const change of [
    p=>p.steps.reverse(),p=>p.steps.pop(),p=>delete p.steps[0].switchGuard,
    p=>p.steps[1].switchGuard.pairs[0].nextId='changed',p=>p.deploy={requestId:'automatic-01'},
    p=>p.steps[0].enabled=true,p=>p.steps[1].modIds.push('extra'),
  ]) {
    const altered=structuredClone(plan);
    change(altered);
    await assert.rejects(runPlan(altered,{journal:x.journal,call:x.call,apply:true}),/INVALID_SWITCH_PLAN/);
  }
  assert.throws(()=>safe({...review,extra:'personal'},x.api,'read_installed_switch_plan'),/NOT_CURATED/);
  assert.throws(()=>safe(review,x.api,'read_installed_switch_plan',['Old 0']),/SECRET_OVERLAP/);
  await assert.rejects(dispatch(x,plan,1),/PREDECESSOR/);
  assert.equal(x.requests.length,0);
});

test('only recognized transient activity settles, unrelated state changes retain the interlock',async t=>{
  const x=fixture(t),{plan}=await x.read();
  x.onAction=()=>{
    setTimeout(()=>{x.state.session.base.activity.mods=['conflicts'];},120);
    setTimeout(()=>{x.state.session.base.activity.mods=[];},760);
  };
  await dispatch(x,plan);
  x.onAction=()=>{x.profiles[profileId].name='unexpected';};
  await assert.rejects(dispatch(x,plan,1),/PROTECTED_STATE/);
  const observed=await x.call('reconcile_operation',{requestId:plan.steps[1].requestId});
  assert.equal(observed.failure.effectsMayHaveOccurred,true);
  assert.equal(observed.completion,null);
  assert.equal(observed.interlock.requestId,plan.steps[1].requestId);
});
