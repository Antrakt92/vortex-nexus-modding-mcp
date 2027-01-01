'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createOperations, identity } = require('./guard.cjs');
const { pauseCollectionInstall } = require('./private-collection-pause.cjs');
const { fixtureDirectory } = require('./test-fixture-directory.cjs');

const gameId = 'cyberpunk2077', profileId = 'active-profile', modId = 'private-root', downloadId = 'local-archive';
const sessionId = 'private-root_active-profile', startRequestId = 'start_request_01', requestId = 'pause_request_01';

function fixture(t, options = {}) {
  const dir = fixtureDirectory(t, os.tmpdir(), 'vortex-pause-test-');
  const manifest = path.join(dir,'vortex.deployment.json');
  if (!options.noManifest) fs.writeFileSync(manifest, '{"files":[]}');
  const active = { gameId, profileId, collectionId:modId, sessionId, totalRequired:1, totalOptional:0,
    mods:{ requires_reviewed:{ type:'requires', status:'installed', modId:'member' } } };
  const root = { state:'installed', type:'collection', archiveId:downloadId, installationPath:modId, attributes:{ version:options.version ?? '0' } };
  const state = { settings:{ profiles:{ nextProfileId:profileId }, gameMode:{ discovered:{[gameId]:{path:dir}} } },
    persistent:{ profiles:{ [profileId]:{ gameId, modState:{ [modId]:{ enabled:true }, member:{ enabled:true } } },
      spare:{ gameId, modState:{ keep:{enabled:false} } } },
    mods:{ [gameId]:{ [modId]:root, member:{ state:'installed' } } },
    downloads:{ files:{ [downloadId]:{ state:'finished', localPath:modId+'.zip', game:[gameId] } } },
    collections:{ pendingVotes:{} } },
    session:{ collections:{ activeSession:active, sessionHistory:{ old:{ sessionId:'old' } } },
      notifications:{ dialogs:[] }, base:{ toolsRunning:{}, activity:{ mods:[] } } } };
  const args = { gameId, profileId, modId, downloadId, sessionId, startRequestId, requestId,
    trackedReviewSHA256:'a'.repeat(64), gamePath:dir, stagingPath:dir, downloadPath:dir,
    filesystemIds:{ gamePath:identity(dir), stagingPath:identity(dir), downloadPath:identity(dir) } };
  const binding = { ...args, committed:true, requestId:startRequestId, prepared:{ hostVersion:options.hostVersion ?? '2.11.0', verifyFiles() {} },
    matchesActiveSession:current=>current===active && options.staleGeneration!==true,
    postprocessVerified:()=>options.noPostprocess!==true };
  const events = new EventEmitter(), calls = [];
  let visible = !options.early, clock = 0;
  if (options.early) {
    active.totalRequired++;
    active.mods.requires_retry={type:'requires', status:'installing'};
    active.downloadedCount=2;
    state.settings.automation={deploy:false};
    state.settings.gameMode.discovered[gameId].tools={'V2077-game-exe-modded':{timestamp:1,path:'unchanged.exe'}};
    state.session.base.activity.installing_dependencies=[modId];
    args.earlyPause={acceptNativePostprocess:true,pendingMemberKeys:['requires_retry']};
  }
  events.on('pause-collection', (...values) => {
    calls.push(values);
    if (options.noTransition) return;
    if (!options.noPauseMarker) root.attributes.collectionPauseCount=(root.attributes.collectionPauseCount??0)+1;
    const c=state.session.collections;
    c.sessionHistory[sessionId]=options.corruptHistory ? { ...active, bad:true } : active;
    if (options.resyncStatus) {
      c.sessionHistory[sessionId]=structuredClone(active);
      c.sessionHistory[sessionId].mods.requires_retry.status=options.resyncStatus;
      if (options.resyncStatus==='pending') c.sessionHistory[sessionId].downloadedCount--;
    }
    c.lastActiveSessionId=sessionId;
    c.activeSession=undefined;
    visible=false;
    if (options.early && !options.noPostprocessEvents) {
      state.session.base.activity.installing_dependencies=[];
      events.emit('deploy-mods',()=>{},undefined,undefined,{isCollectionPostprocessCall:true});
      events.emit('collection-postprocess-complete',gameId,modId);
    }
    options.after?.(state,events,manifest);
  });
  const api = { events, getState:()=>state, translate:(_, {replace})=> 'Revision ' + replace.number };
  const selectors={ activeGameId:()=>gameId, activeProfileId:()=>profileId,
    installPathForGame:()=>dir, downloadPathForGame:()=>dir };
  const util={ renderModName:owner=>owner.attributes?.name ?? 'Private' };
  const inspectDOM=()=>visible ? { status:'observed', phase:'finish', name:options.name ?? 'Private', revisionLabel:options.revisionLabel ?? 'Revision 0',
    buttons:[{ action:'done', enabled:options.doneDisabled!==true }] } : { status:'idle' };
  const receipts=path.join(dir,'receipts');
  const pause = (...params) => pauseCollectionInstall(api, selectors, util, ...params,
    { inspectDOM, now:()=>clock, wait:async ms=>{clock+=ms;}, timeoutMs:250 });
  const ops=createOperations(api,{},selectors,{receipts,stopped:()=>{},
    privateCollectionPause:(parameters,effect,completed,release)=>pause(parameters,binding,effect,completed,release)});
  const listeners = ['did-install-collection','did-install-dependencies','collection-postprocess-complete','deploy-mods'];
  const counts = () => listeners.map(name => events.listenerCount(name));
  const baseline = counts();
  t.after(() => assert.deepEqual(counts(),baseline,'pause retained native event listeners'));
  return { args, binding, state, root, active, calls, ops, receipts, manifest };
}

test('stock pause binds one settled private session, proves +1 marker and retains exact history', async t => {
  const f=fixture(t);
  const result=await f.ops.pause_collection_install(f.args);
  assert.deepEqual(f.calls,[[gameId,modId,'user']]);
  assert.equal(result.paused,true);
  assert.equal(result.installationCompleted,false);
  assert.equal(result.pauseCountBefore,0);
  assert.equal(result.pauseCountAfter,1);
  assert.equal(f.state.session.collections.activeSession,undefined);
  assert.deepEqual(f.state.session.collections.sessionHistory[sessionId],f.active);
  assert.equal(f.state.persistent.profiles[profileId].modState.member.enabled,true);
  const check=await f.ops.reconcile_operation({ requestId });
  assert.equal(check.terminalOperationVerified,true);
  assert.equal(check.completion.startRequestId,startRequestId);
});

test('pause can preserve a deployment with no manifest', async t => {
  const f=fixture(t,{noManifest:true});
  const result=await f.ops.pause_collection_install(f.args);
  assert.deepEqual(f.calls,[[gameId,modId,'user']]);
  assert.equal(result.deploymentManifestPreserved,true);
  assert.equal(fs.existsSync(f.manifest),false);
});

test('2.12 unfinished pause waits for its own dependency round and preserves the manifest without postprocess',async t=>{
  const f=fixture(t,{early:true,hostVersion:'2.12.0',noPostprocessEvents:true,resyncStatus:'downloaded',after:(state,events)=>{
    state.session.base.activity.installing_dependencies=[];
    events.emit('did-install-dependencies',gameId,modId,false);
  }});
  const result=await f.ops.pause_collection_install(f.args);
  assert.equal(result.nativePostprocessObserved,false);
  assert.equal(result.nativePostprocessDeferred,true);
  assert.equal(result.deploymentManifestPreserved,true);
  assert.equal(result.nativeToolDiscoveryTimestampRefreshed,false);
  assert.equal((await f.ops.reconcile_operation({requestId})).terminalOperationVerified,true);
  const load=kind=>JSON.parse(fs.readFileSync(path.join(f.receipts,requestId+'.'+kind+'.json'),'utf8'));
  const attempt=load('attempt'),completion=load('completion');
  const {validCompletion}=require('./receipts.cjs');
  assert.equal(validCompletion(completion,attempt),true);
  for(const drift of [{nativePostprocessObserved:true},{deploymentManifestPreserved:false},
    {nativePostprocessDeferred:false},{nativeToolDiscoveryTimestampRefreshed:true}])
    assert.equal(validCompletion({...completion,...drift},attempt),false);
});

for (const [label,change,code] of [
  ['no round',()=>{},/TERMINAL_TIMEOUT/],
  ['unrelated round',e=>e.emit('did-install-dependencies',gameId,'other',false),/EARLY_POSTPROCESS_UNVERIFIED/],
  ['recommendations',e=>e.emit('did-install-dependencies',gameId,modId,true),/EARLY_POSTPROCESS_UNVERIFIED/],
  ['repeated round',e=>{for(let i=0;i<2;i++)e.emit('did-install-dependencies',gameId,modId,false);},/EARLY_POSTPROCESS_UNVERIFIED/],
  ['postprocess',e=>e.emit('collection-postprocess-complete',gameId,modId),/EARLY_POSTPROCESS_UNVERIFIED/],
  ['deploy',e=>e.emit('deploy-mods',()=>{},profileId,undefined,{isCollectionPostprocessCall:true}),/EARLY_POSTPROCESS_UNVERIFIED/],
  ['manifest drift',(_,file)=>fs.writeFileSync(file,'changed'),/DEPLOYMENT_MANIFEST_CHANGED/],
]) test('2.12 unfinished pause refuses '+label,async t=>{
  const f=fixture(t,{early:true,hostVersion:'2.12.0',noPostprocessEvents:true,after:(state,events,file)=>{
    state.session.base.activity.installing_dependencies=[];
    change(events,file);
  }});
  await assert.rejects(f.ops.pause_collection_install(f.args),code);
  assert.equal(f.calls.length,1);
});

test('early pause verifies the original generation, retains resynced unfinished history and reports a changed manifest',async t=>{
  const f=fixture(t,{early:true,resyncStatus:'downloaded',after:(_state,_events,file)=>fs.writeFileSync(file,'{"files":[],"postprocessed":true}')});
  const result=await f.ops.pause_collection_install(f.args);
  assert.deepEqual(f.calls,[[gameId,modId,'user']]);
  assert.equal(result.earlyPause,true);
  assert.equal(result.nativePostprocessObserved,true);
  assert.equal(result.installationCompleted,false);
  assert.equal(result.deploymentManifestPreserved,false);
  assert.equal(f.state.session.collections.sessionHistory[sessionId].mods.requires_retry.status,'downloaded');
  const check=await f.ops.reconcile_operation({requestId});
  assert.equal(check.terminalOperationVerified,true);
  assert.equal(check.completion.deploymentManifestPreserved,false);
});

test('early pause accepts only the native pending resync and its downloaded counter adjustment',async t=>{
  const f=fixture(t,{early:true,resyncStatus:'pending'});
  const result=await f.ops.pause_collection_install(f.args);
  assert.equal(result.earlyPause,true);
  assert.equal(f.state.session.collections.sessionHistory[sessionId].downloadedCount,1);
});

test('early pause verifies the managed discovery timestamp refresh without accepting other settings changes',async t=>{
  const tool=state=>state.settings.gameMode.discovered[gameId].tools['V2077-game-exe-modded'];
  const f=fixture(t,{early:true,after:state=>{tool(state).timestamp=Date.now();}});
  const result=await f.ops.pause_collection_install(f.args);
  assert.equal(result.nativeToolDiscoveryTimestampRefreshed,true);
  const changed=fixture(t,{early:true,after:state=>{
    tool(state).timestamp=Date.now();
    tool(state).path='changed.exe';
  }});
  await assert.rejects(changed.ops.pause_collection_install(changed.args),/PROTECTED_STATE_CHANGED_SETTINGS/);
});

test('early pause holds any false installed result in native history',async t=>{
  const f=fixture(t,{early:true,resyncStatus:'installed'});
  await assert.rejects(f.ops.pause_collection_install(f.args),/SESSION_HISTORY_UNVERIFIED/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.receipts,'unresolved.json'))).requestId,requestId);
});

for (const [label,opts,change,code] of [
  ['different generation',{staleGeneration:true},()=>{},/EARLY_SESSION_GENERATION_UNVERIFIED/],
  ['wrong pending members',{},f=>{f.args.earlyPause.pendingMemberKeys=['requires_other'];},/EARLY_PENDING_MEMBERS_CHANGED/],
  ['other native activity',{},f=>{f.state.session.base.activity.mods=['unrelated'];},/HOST_BUSY_OR_COMPLETED/],
  ['automatic deployment enabled',{},f=>{f.state.settings.automation.deploy=true;},/EARLY_SESSION_GENERATION_UNVERIFIED/],
  ['queued native dialog',{},f=>{f.state.session.notifications.dialogs.push({id:'other'});},/HOST_BUSY_OR_COMPLETED/],
]) test('early pause refuses '+label,async t=>{
  const f=fixture(t,{early:true,...opts});
  change(f);
  await assert.rejects(f.ops.pause_collection_install(f.args),code);
  assert.deepEqual(f.calls,[]);
});

test('early pause retains the original interlock when the renderer stops before postprocessing is proven',async t=>{
  const f=fixture(t,{early:true,noPostprocessEvents:true});
  await assert.rejects(f.ops.pause_collection_install(f.args),/TERMINAL_TIMEOUT/);
  assert.deepEqual(f.calls,[[gameId,modId,'user']]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.receipts,'unresolved.json'))).requestId,requestId);
});

test('an enabled Done does not authorize pause before postprocess completion', async t => {
  const f=fixture(t,{ noPostprocess:true });
  await assert.rejects(f.ops.pause_collection_install(f.args),/POSTPROCESS_COMPLETION_UNPROVEN/);
  assert.deepEqual(f.calls,[]);
});

test('refuses early while stock Done is disabled', async t => {
  const f=fixture(t,{doneDisabled:true});
  await assert.rejects(f.ops.pause_collection_install(f.args),/DONE_REVIEW_SURFACE_UNPROVEN/);
  assert.deepEqual(f.calls,[]);
});

test('refuses an unrelated Start ID on the same reusable native session ID', async t => {
  const f=fixture(t);
  await assert.rejects(f.ops.pause_collection_install({...f.args,startRequestId:'unrelated_01'}),/START_BINDING_REQUIRED/);
  assert.deepEqual(f.calls,[]);
});

test('refuses a session with active native downloads', async t => {
  const f=fixture(t);
  f.state.persistent.downloads.files.other={state:'started'};
  await assert.rejects(f.ops.pause_collection_install(f.args),/HOST_BUSY_OR_COMPLETED/);
  assert.deepEqual(f.calls,[]);
});

for(const [title, options, expected] of [
  ['completion instead of pause', {after:(_state,events)=>events.emit('did-install-collection',gameId,modId)}, /HOST_BUSY_OR_COMPLETED/],
  ['missing native pause marker', {noPauseMarker:true}, /SESSION_HISTORY_UNVERIFIED/],
  ['changed history', {corruptHistory:true}, /SESSION_HISTORY_UNVERIFIED/],
  ['protected profile drift', {after:state=>{state.persistent.profiles.spare.modState.keep.enabled=true;}}, /PROTECTED_STATE_CHANGED/],
  ['appearance of a deployment manifest', {noManifest:true,after:(_state,_events,file)=>fs.writeFileSync(file,'{"files":[]}')}, /DEPLOYMENT_MANIFEST_CHANGED/],
  ['disappearance of a deployment manifest', {after:(_state,_events,file)=>fs.unlinkSync(file)}, /DEPLOYMENT_MANIFEST_CHANGED/],
  ['native timeout', {noTransition:true}, /TERMINAL_TIMEOUT/],
]) {
  test('holds the original request after ' + title, async t => {
    const f=fixture(t,options);
    await assert.rejects(f.ops.pause_collection_install(f.args),expected);
    assert.deepEqual(f.calls,[[gameId,modId,'user']]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.receipts,'unresolved.json'))).requestId,requestId);
  });
}

test('settled pause distinguishes an empty version from revision zero', async t => {
  const wrong = fixture(t,{version:''});
  await assert.rejects(wrong.ops.pause_collection_install(wrong.args), /DONE_REVIEW_SURFACE_UNPROVEN/);
  assert.deepEqual(wrong.calls, []);
  const f = fixture(t,{version:'',revisionLabel:'Revision'});
  assert.equal((await f.ops.pause_collection_install(f.args)).paused,true);
});

test('settled pause accepts whitespace in a unique rendered name', async t => {
  const f = fixture(t,{name:'Private Collection'});
  f.root.attributes.name = ' Private \t\u00a0 Collection ';
  assert.equal((await f.ops.pause_collection_install(f.args)).paused,true);
  assert.deepEqual(f.calls,[[gameId,modId,'user']]);
});

test('settled pause refuses a normalized duplicate or a different collection without dispatch', async t => {
  for (const duplicate of [true,false]) {
    const f = fixture(t,{name:'Private Collection'});
    f.root.attributes.name = duplicate ? 'Private Collection' : 'private Collection';
    f.state.persistent.mods[gameId].other = {state:'installed',type:'collection',attributes:{name:'Private\u00a0 Collection'}};
    await assert.rejects(f.ops.pause_collection_install(f.args), /DONE_REVIEW_SURFACE_UNPROVEN/);
    assert.deepEqual(f.calls,[]);
  }
});
