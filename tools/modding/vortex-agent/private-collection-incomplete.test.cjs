'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createOperations, identity } = require('./guard.cjs');
const { dismissIncompletePrivateCollection } = require('./private-collection-incomplete.cjs');
const { fixtureDirectory } = require('./test-fixture-directory.cjs');

const gameId = 'cyberpunk2077', profileId = 'private-profile', modId = 'private-root', downloadId = 'local-archive';
const sessionId = 'private-root_private-profile', startRequestId = 'start_request_01', requestId = 'dismiss_request_01';

function fixture(t, options = {}) {
  const dir = fixtureDirectory(t,os.tmpdir(),'vortex-dismiss-test-');
  const manifest = path.join(dir,'vortex.deployment.json');
  const data = JSON.stringify({gameId,targetPath:dir,stagingPath:dir,files:[]});
  fs.writeFileSync(manifest,data);
  const active = { gameId, profileId, collectionId:modId, sessionId, totalRequired:2, totalOptional:0,
    stalled:true, mods:{ requires_ok:{ type:'requires', status:'installed', modId:'member' },
      'requires_failed':{ type:'requires', status:'failed' } } };
  const root = {state:'installed',type:'collection',archiveId:downloadId,installationPath:modId,
    attributes:{version:'0',installStartedAt:1,collectionPauseCount:1,collectionResumeCount:2},rules:[]};
  const state = {
    settings:{profiles:{nextProfileId:profileId},gameMode:{discovered:{[gameId]:{path:dir}}}},
    persistent:{
      profiles:{[profileId]:{gameId,modState:{[modId]:{enabled:true},member:{enabled:true}}},
        other:{gameId,modState:{member:{enabled:false}}}},
      mods:{[gameId]:{[modId]:root,member:{state:'installed'}}},
      downloads:{files:{[downloadId]:{state:'finished',localPath:modId+'.zip',game:[gameId]}}},
      deployment:{needToDeploy:{[gameId]:false}},
    },
    session:{collections:{activeSession:active,sessionHistory:{previous:{sessionId:'previous'}}},
      notifications:{dialogs:[]},base:{toolsRunning:{},activity:{mods:[]}}},
  };
  const args = {gameId,profileId,modId,downloadId,sessionId,startRequestId,requestId,
    failedMemberKeys:['requires_failed'],manifestSHA256:createHash('sha256').update(data).digest('hex'),
    trackedReviewSHA256:'a'.repeat(64),gamePath:dir,stagingPath:dir,downloadPath:dir,
    filesystemIds:{gamePath:identity(dir),stagingPath:identity(dir),downloadPath:identity(dir)}};
  const binding = {...args,committed:true,requestId:startRequestId,prepared:{verifyFiles() {}},
    matchesActiveSession:current=>current===active && !options.stale};
  const events=new EventEmitter();
  const api={events,getState:()=>state,translate:()=> 'Revision 0'};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,
    installPathForGame:()=>dir,downloadPathForGame:()=>dir};
  const util={renderModName:mod=>mod.attributes?.name ?? 'Private'};
  const calls=[];
  const modal={};
  let phase=options.initialDone ? 'incomplete_followup' : 'incomplete_close';
  let clock=0;
  const close={click() {
    calls.push('close');
    phase=options.followup || options.activeFollowup ? 'incomplete_followup' : 'idle';
    if (options.activeFollowup) return;
    events.emit('did-install-collection',gameId,modId);
    for (const key of ['installStartedAt','collectionPauseCount','collectionResumeCount']) delete root.attributes[key];
    const c=state.session.collections;
    c.sessionHistory[sessionId]=options.corruptHistory ? {...active,stalled:false} : active;
    c.lastActiveSessionId=sessionId;
    c.activeSession=undefined;
    options.after?.(state,events,manifest);
  }};
  const done={click(){calls.push('done');phase='idle';}};
  const inspectDOM=()=>{
    if (phase==='idle') {
      if (options.expireOnTerminalObservation) clock=800;
      return {status:'idle'};
    }
    return {status:'observed',phase,name:options.name ?? 'Private',revisionLabel:'Revision 0',
      candidate:{element:phase==='incomplete_close' ? close : done,
        modal:options.foreignFollowup && phase==='incomplete_followup' ? {} : modal}};
  };
  const receipts=path.join(dir,'receipts');
  const ops=createOperations(api,{},selectors,{receipts,stopped:()=>{},
    privateCollectionDismissIncomplete:(parameters,effect,completed,release)=>
      dismissIncompletePrivateCollection(api,selectors,util,parameters,binding,effect,completed,release,{
        inspectDOM,now:()=>clock,wait:async ms=>{clock+=ms;},timeoutMs:800,
      })});
  return {args,active,calls,events,ops,receipts,state};
}

test('direct Close archives exactly the failed session, preserving deployment and failed outcome',async t=>{
  const f=fixture(t);
  const result=await f.ops.dismiss_incomplete_private_collection(f.args);
  assert.deepEqual(f.calls,['close']);
  assert.equal(result.dismissedIncomplete,true);
  assert.equal(result.failedCount,1);
  assert.equal(result.installationCompleted,false);
  assert.equal(result.followupDismissed,false);
  assert.equal(result.deploymentManifestPreserved,true);
  assert.deepEqual(f.state.session.collections.sessionHistory[sessionId],f.active);
  assert.equal(f.events.listenerCount('did-install-collection'),0);
  const reconciled=await f.ops.reconcile_operation({requestId});
  assert.equal(reconciled.completion.installationCompleted,false);
  assert.deepEqual(reconciled.attempt.parameters.failedMemberKeys,f.args.failedMemberKeys);
  await assert.rejects(f.ops.dismiss_incomplete_private_collection(f.args));
  assert.deepEqual(f.calls,['close']);
});

test('one visible residual Done is accepted only after exact failed history is durable in native state',async t=>{
  const f=fixture(t,{followup:true});
  const result=await f.ops.dismiss_incomplete_private_collection(f.args);
  assert.deepEqual(f.calls,['close','done']);
  assert.equal(result.followupDismissed,true);
  assert.equal(result.installationCompleted,false);
});

test('incomplete Close and residual Done require a unique normalized card',async t=>{
  for (const duplicate of [false,true]) {
    const f=fixture(t,{name:'Private Collection',followup:true});
    const mods=f.state.persistent.mods[gameId];
    mods[modId].attributes.name=' Private\t Collection ';
    if (duplicate) {
      mods.other={state:'installed',type:'collection',attributes:{name:'Private\u00a0Collection'}};
      await assert.rejects(f.ops.dismiss_incomplete_private_collection(f.args),/REVIEW_SURFACE_UNVERIFIED/);
      assert.deepEqual(f.calls,[]);
    } else {
      await f.ops.dismiss_incomplete_private_collection(f.args);
      assert.deepEqual(f.calls,['close','done']);
    }
  }
});

for (const [options,change,code] of [
  [{initialDone:true},{},/REVIEW_SURFACE_UNVERIFIED/],
  [{stale:true},{},/START_GENERATION_CHANGED/],
  [{},{failedMemberKeys:['wrong']},/FAILED_MEMBERS_CHANGED/],
  [{},{manifestSHA256:'b'.repeat(64)},/MANIFEST_CHANGED/],
  [{},{failedMemberKeys:['requires_failed','requires_failed']},/UNVERIFIED|INVALID/],
]) test('pre-effect refusal '+code,async t=>{
  const f=fixture(t,options);
  await assert.rejects(f.ops.dismiss_incomplete_private_collection({...f.args,...change}),code);
  assert.deepEqual(f.calls,[]);
  assert.equal(fs.existsSync(path.join(f.receipts,'unresolved.json')),false);
});

for (const [options,code] of [
  [{followup:true,corruptHistory:true},/SESSION_HISTORY_UNVERIFIED/],
  [{followup:true,foreignFollowup:true},/FOLLOWUP_CONTROL_CHANGED/],
  [{activeFollowup:true},/TERMINAL_TIMEOUT/],
  [{expireOnTerminalObservation:true},/TERMINAL_TIMEOUT/],
  [{followup:true,after:state=>{state.persistent.profiles.other.modState.member.enabled=true;}},/PROTECTED_STATE_CHANGED_PROFILES/],
  [{followup:true,after:state=>{state.persistent.deployment.needToDeploy[gameId]=true;}},/PROTECTED_STATE_CHANGED_DEPLOYMENT/],
  [{followup:true,after:(_state,events)=>events.emit('did-install-collection',gameId,'other')},/NATIVE_EVENT_UNVERIFIED/],
  [{followup:true,after:(_state,_events,manifest)=>fs.appendFileSync(manifest,' ')},/MANIFEST_CHANGED/],
]) test('post-effect reconciliation prevents another click on '+code,async t=>{
  const f=fixture(t,options);
  await assert.rejects(f.ops.dismiss_incomplete_private_collection(f.args),code);
  assert.deepEqual(f.calls,['close']);
  const held=await f.ops.reconcile_operation({requestId});
  assert.equal(held.failure.effectsMayHaveOccurred,true);
  assert.equal(held.interlock.requestId,requestId);
  assert.equal(f.events.listenerCount('did-install-collection'),0);
});
