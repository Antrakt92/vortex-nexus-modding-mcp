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
  const root = { state:'installed', type:'collection', archiveId:downloadId, installationPath:modId, attributes:{ version:'0' } };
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
  const binding = { ...args, committed:true, requestId:startRequestId, prepared:{ verifyFiles() {} },
    postprocessVerified:()=>options.noPostprocess!==true };
  const events = new EventEmitter(), calls = [];
  let visible = true, clock = 0;
  events.on('pause-collection', (...values) => {
    calls.push(values);
    if (options.noTransition) return;
    if (!options.noPauseMarker) root.attributes.collectionPauseCount=(root.attributes.collectionPauseCount??0)+1;
    const c=state.session.collections;
    c.sessionHistory[sessionId]=options.corruptHistory ? { ...active, bad:true } : active;
    c.lastActiveSessionId=sessionId;
    c.activeSession=undefined;
    visible=false;
    options.after?.(state,events,manifest);
  });
  const api = { events, getState:()=>state, translate:()=> 'Revision 0' };
  const selectors={ activeGameId:()=>gameId, activeProfileId:()=>profileId,
    installPathForGame:()=>dir, downloadPathForGame:()=>dir };
  const util={ renderModName:()=> 'Private' };
  const inspectDOM=()=>visible ? { status:'observed', phase:'finish', name:'Private', revisionLabel:'Revision 0',
    buttons:[{ action:'done', enabled:options.doneDisabled!==true }] } : { status:'idle' };
  const receipts=path.join(dir,'receipts');
  const pause = (...params) => pauseCollectionInstall(api, selectors, util, ...params,
    { inspectDOM, now:()=>clock, wait:async ms=>{clock+=ms;}, timeoutMs:250 });
  const ops=createOperations(api,{},selectors,{receipts,stopped:()=>{},
    privateCollectionPause:(parameters,effect,completed,release)=>pause(parameters,binding,effect,completed,release)});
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
