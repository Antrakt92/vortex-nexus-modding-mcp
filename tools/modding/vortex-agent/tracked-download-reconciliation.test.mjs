import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {VERIFICATION} from './receipts.cjs';
import {reviewTrackedMetadata} from './tracked-metadata-review.mjs';
import {diagnoseTrackedDownloadDrift as diagnose,compareLocalDownloadFingerprints as compare,
  validateLocalDownloadFingerprints as validate} from './tracked-download-reconciliation.mjs';
import release from './collection-release-state.cjs';
import {compareTrackedOwnerPersistedState} from './tracked-owner-persisted-readback.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const gameId = 'cyberpunk2077', profileId = 'active';
const md5 = 'a'.repeat(32);
const context = {gameId, profileId, gamePath:'F:\\Game', stagingPath:'F:\\Mods', downloadPath:'D:\\Downloads',
  filesystemIds:{gamePath:'1:2', stagingPath:'1:3', downloadPath:'2:4'}};
const deploymentManifestSHA256 = hash('manifest');
const selection = {profileId, ownerId:'new', downloadId:'target', nexusModId:1, nexusFileId:2,
  version:'2.0', size:1, md5};
const plan = {schema:'tracked-owner-launch/1', gameId, profileId, rows:[{selection}],
  deploymentManifestSHA256, game:context.gamePath, stage:context.stagingPath, downloads:context.downloadPath};

function fixture(count=2) {
  const proofs = Array.from({length:count}, (_,i) => ({
    id:'download-'+i, owner:'owner-'+i, md5, sha256:hash('archive'+i), files:i+1, differences:[],
    before:hash('before'+i), after:hash('after'+i),
  }));
  function observation(after) {
    const mods = proofs.map(({owner:id,id:archiveId}) => ({id, archiveId, state:'installed',
      enabled:false, ruleHash:hash('[]'), recordSHA256:hash(id), attributes:{fileMD5:md5, downloadGame:gameId}}));
    if (after) mods.push({id:'new', archiveId:'target', enabled:false, state:'installed', ruleHash:hash('[]'), recordSHA256:hash('new')});
    const downloads = [...proofs, {id:'target', before:hash('old'), after:hash('new')}].map(row => ({
      id:row.id, state:'finished', recordKeys:['installed'], recordSHA256:after ? row.after : row.before,
    }));
    const raw = {mods, downloads, gameDownloads:downloads.length,
      profiles:[{id:profileId, gameId, recordSHA256:hash(profileId), modState:{}}],
      serializationSchema:'sorted-object-keys-arrays-ordered-Date-ISO-v1'};
    const state = {raw, gameId, profileId, otherGames:{}, nativeEffects:false, diskDeploymentVerified:false,
      automation:{deploy:false,install:false,enable:false,start:true,minimized:true},
      tags:mods.map(({id}) => ({id, referenceTag:null, referenceTags:[]}))};
    return {state, context, deploymentManifestSHA256, stateSHA256:hash(JSON.stringify(state))};
  }
  const rendererLog = proofs.map(({id}) =>
    '2026-12-15T20:37:10.448Z [\x1b[32mINFO\x1b[39m] [RENDERER] lookup mod meta info '+JSON.stringify({dlId:id, md5})
  ).join('\r\n');
  return {plan, before:observation(false), after:observation(true), rendererLog, proofs:proofs.reverse()};
}

function run(input) {
  const archiveProof = Buffer.from(JSON.stringify(input.proofs));
  return diagnose({archiveProof, archiveProofSHA256:hash(archiveProof), ...input});
}

test('joins by exact ID, preserves the refusal and avoids exposing owner names or mutating evidence', () => {
  const input = fixture(32);
  const original = structuredClone(input);
  const result = run(input);
  assert.equal(result.status,'held');
  assert.equal(result.retryAuthorized,false);
  assert.equal(result.causeVerified,false);
  assert.equal(result.rows.length,32);
  assert.equal(result.rows[0].reportedFiles,1);
  assert(!JSON.stringify(result).includes('owner-'));
  assert.deepEqual(input, original);
  assert.throws(() => run(fixture(33)), /DRIFT_INCOMPLETE/);
});

test('rejects conflicting duplicate proof fields even under a matching byte pin', () => {
  const input = fixture();
  for (const field of ['"differences"', '"differ\\u0065nces"']) {
    const archiveProof = Buffer.from(JSON.stringify(input.proofs).replace('"differences":[]',
      field + ':["mismatch"],"differences":[]'));
    assert.throws(() => diagnose({...input,archiveProof,archiveProofSHA256:hash(archiveProof)}), /DRIFT_PROOF_PARSE/);
  }
});

test('rejects stale, incomplete and ambiguous proof sets', () => {
  for (const [edit,code] of [
    [x => x.archiveProofSHA256 = hash('wrong'), /PROOF_PIN/],
    [x => x.proofs.pop(), /PROOF_COUNT/],
    [x => x.proofs[1] = x.proofs[0], /PROOF_ROW/],
    [x => x.proofs[0].differences.push('secret'), /PROOF_ROW/],
    [x => x.proofs[0].files = 0, /PROOF_ROW/],
    [x => x.proofs[0].id = 'target', /DRIFT_PAIR/],
    [x => x.proofs[0].before = hash('stale'), /DRIFT_PAIR/],
    [x => x.proofs[0].after = hash('other'), /DRIFT_PAIR/],
    [x => x.proofs[0].owner = 'wrong', /DRIFT_OWNER/],
    [x => x.rendererLog = '', /LOOKUP_MISSING/],
    [x => x.rendererLog += '\n'+x.rendererLog.replace(md5,'b'.repeat(32)), /LOOKUP_CONFLICT/],
    [x => x.rendererLog = x.rendererLog.replace(md5,'secret'), /LOG_FORMAT/],
  ]) {
    const input = fixture();
    edit(input);
    assert.throws(() => run(input),code);
  }
});

test('propagates readback failures and checks after-owner uniqueness even for matching digest pairs', () => {
  for (const [edit,code] of [
    [raw => raw.mods.at(-1).archiveId = 'download-1', /DRIFT_OWNER/],
    [raw => raw.profiles[0].modState = {changed:{enabled:true}}, /PROFILES_CHANGED/],
    [raw => raw.downloads[0].recordKeys.push('changed'), /DRIFT_PAIR/],
    [raw => raw.mods[0].recordSHA256 = hash('other'), /OLD_MOD_CHANGED/],
  ]) {
    const input = fixture();
    edit(input.after.state.raw);
    input.after.stateSHA256 = hash(JSON.stringify(input.after.state));
    assert.throws(() => run(input),code);
  }
});

test('requires a finished download, a distinct old owner and matching owner MD5', () => {
  for (const [edit,code] of [
    [raw => raw.downloads[0].state = 'failed', /DRIFT_PAIR/],
    [raw => raw.mods[0].attributes.fileMD5 = 'b'.repeat(32), /DRIFT_OWNER/],
    [raw => raw.mods[0].state = 'installing', /DRIFT_OWNER/],
  ]) {
    const input = fixture();
    for (const observation of [input.before, input.after]) {
      edit(observation.state.raw);
      observation.stateSHA256 = hash(JSON.stringify(observation.state));
    }
    assert.throws(() => run(input),code);
  }
  const input = fixture();
  input.plan = structuredClone(plan);
  input.plan.rows[0].selection.ownerId = 'OWNER-0';
  assert.throws(() => run(input), /DRIFT_OWNER/);
});

test('offline review command preserves opaque hold and never echoes logs',async()=>{
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  const {plan,before,after,proofs,rendererLog}=fixture();
  const archiveProofText=JSON.stringify(proofs);
  const bytes=Buffer.from(JSON.stringify({plan,before,after,rendererLog,archiveProofText,archiveProofSHA256:hash(archiveProofText)}));
  const result=await reviewOwnerInput(['drift',hash(bytes)],[bytes]);
  assert.equal(result.status,'held');
  assert.equal(result.retryAuthorized,false);
  assert.equal(result.rows.length,2);
  assert.ok(!JSON.stringify(result).includes('lookup mod meta info'));
});

function snapshots(change, setup=()=>{}, targetAttributes={}) {
  const ids = ['download-1','download-0'];
  const data = {settings:{automation:{deploy:false,install:false,enable:false,start:true,minimized:true}},
    persistent:{profiles:{[profileId]:{gameId,modState:{}}},downloads:{files:{}},mods:{[gameId]:{}}}};
  const files = data.persistent.downloads.files, mods = data.persistent.mods[gameId];
  for (const id of ids) {
    const owner = 'owner-' + id.at(-1), size = 1234 + Number(id.at(-1));
    mods[owner] = {state:'installed',archiveId:id,attributes:{fileMD5:md5,downloadGame:gameId}};
    files[id] = {state:'finished',fileMD5:md5,fileTime:1234,game:[gameId],installed:{gameId,modId:owner},
      localPath:owner+'.zip',received:size,size,urls:[],modInfo:{source:'unknown',
        meta:{fileMD5:md5,fileSizeBytes:size,gameId,fileVersion:'',sourceURI:'',expires:123456}}};
  }
  files.target={state:'finished',game:[gameId]};
  const read = () => release.readCollectionReleaseState({getState:()=>data},
    {activeGameId:()=>gameId,activeProfileId:()=>profileId},{gameId,profileId,localDownloadIds:ids});
  const downloadId = 'download-0';
  setup(files[downloadId],data);
  const before = read();
  change(files[downloadId]);
  mods.new = {state:'installed',archiveId:'target',attributes:targetAttributes};
  files.target.installed = {gameId,modId:'new'};
  return {before,after:read(),downloadId};
}

test('only a numeric expiry change on the existing local negative cache is metadata-only', () => {
  const expires = file => file.modInfo.meta.expires++;
  const pair = snapshots(expires);
  const input = structuredClone(pair);
  assert.equal(validate(pair.before,['download-1','download-0']),true);
  assert.deepEqual(pair.before.localDownloadFingerprints.rows.map(row=>row.downloadId),['download-0','download-1']);
  const result = compare(pair);
  assert.deepEqual(result.changedFields,['modInfo.meta.expires']);
  assert.equal(result.metadataOnly,true);
  assert.equal(result.remainderChanged,false);
  assert.notEqual(result.beforeSHA256,result.afterSHA256);
  assert.deepEqual(pair,input);
  assert.equal(compare(snapshots(()=>{})).metadataOnly,false);
  for (const change of [
    file=>file.fileTime++,
    file=>delete file.modInfo.source,
    file=>file.modInfo.meta.fileVersion='new',
    file=>file.modInfo.meta.hidden={privateField:'secret'},
    file=>file.modInfo.meta['nested.expires']=10,
    file=>Object.assign(file.modInfo.meta,JSON.parse('{"nested":{"__proto__":42}}')),
  ]) {
    const delta=compare(snapshots(file=>{expires(file);change(file);}));
    assert.equal(delta.metadataOnly,false);
    assert.equal(delta.remainderChanged,true);
    assert.doesNotMatch(JSON.stringify(delta),/secret|privateField|hidden|nested|proto/);
  }
  assert.equal(compare(snapshots(expires,file=>file.modInfo.meta.extra=5)).metadataOnly,false);
  const missing = compare(snapshots(file=>delete file.modInfo.meta.expires));
  assert.equal(missing.metadataOnly,false);
  const initial = compare(snapshots(file=>file.modInfo.source='unknown',file=>delete file.modInfo.source));
  assert.deepEqual(initial.changedFields,['modInfo.source']);
  assert.equal(initial.metadataOnly,false);
});

test('paired evidence refuses swapped, duplicate, stale and incomplete records or field sets', () => {
  const original=snapshots(file=>file.modInfo.meta.expires++);
  for (const ids of [[],['download-1'],['download-1','download-1'],['download-0','unselected']])
    assert.throws(()=>validate(original.before,ids),/TRACKED_DRIFT_LOCAL/);
  for (const edit of [
    (s,p)=>p.rows.reverse(),
    (s,p)=>p.rows.pop(),
    (s,p)=>p.rows[1]=p.rows[0],
    (s,p)=>p.rows[0].remainderSHA256=p.rows[1].remainderSHA256,
    (s,p)=>p.rows[0].fieldSHA256.size=p.rows[1].fieldSHA256.size,
    (s,p)=>p.rows[0].fieldSHA256.secret='secret',
    (s,p)=>delete p.rows[0].fieldSHA256.fileMD5,
    (s,p)=>p.rows[0].bindingSHA256='bad',
    (s,p)=>{
      // Recomputing a row binding must not hide a change on an unchanged sibling.
      p.rows[1].remainderSHA256 = p.rows[0].remainderSHA256;
      p.rows[1].bindingSHA256 = release.localBinding(p.rows[1]);
    },
    (s,p)=>p.rows[0].recordSHA256=original.before.raw.downloads[0].recordSHA256,
    s=>s.raw.downloads.reverse(),
    s=>s.raw.downloads[0].recordKeys.reverse(),
    s=>s.raw.downloads[0].unexpected=true,
    s=>s.raw.downloads[0].state='started',
    s=>s.raw.downloads[0].recordSHA256=hash('stale'),
    s=>s.profileId='other',
    s=>delete s.localDownloadFingerprints,
  ]) {
    const pair = structuredClone(original);
    edit(pair.after,pair.after.localDownloadFingerprints);
    assert.throws(()=>compare(pair),/TRACKED_DRIFT_LOCAL/);
  }
  assert.throws(()=>compare({...original,downloadId:'target'}),/TRACKED_DRIFT_LOCAL_SELECTION/);
});

test('a pinned expiry diagnosis never suppresses a strict persisted readback failure', () => {
  const pair = snapshots(file=>file.modInfo.meta.expires++);
  const input = fixture(1);
  for (const phase of ['before','after']) {
    input[phase].state = pair[phase];
    input[phase].stateSHA256 = hash(JSON.stringify(pair[phase]));
    input.proofs[0][phase] = pair[phase].raw.downloads[0].recordSHA256;
  }
  assert.throws(()=>compareTrackedOwnerPersistedState(input),/TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED/);
  const hold = run(input);
  assert.equal(hold.status,'held');
  assert.equal(hold.causeVerified,false);
  assert.equal(hold.retryAuthorized,false);
  assert.equal(hold.rows[0].metadataOnly,true);
  assert.deepEqual(hold.rows[0].changedFields,['modInfo.meta.expires']);
});

test('the bridge forwards monitored IDs and the stock reader refuses a silent downgrade', async () => {
  const {clientRemote} = await import('./bridge.mjs');
  const {trackedSnapshotReader} = await import('./tracked-owner-markers.mjs');
  const {before,after} = snapshots(file=>file.modInfo.meta.expires++);
  const calls = [];
  const transport = async (method,params) => {
    calls.push({method,...params});
    return after;
  };
  const read = trackedSnapshotReader((name,args)=>clientRemote('tools/call',
    {name,arguments:args},transport),{gameId,profileId},{state:before});
  assert.deepEqual(await read(),after);
  assert.deepEqual(calls,[{method:'tools/call',name:'read_collection_release_state',
    arguments:{gameId,profileId,localDownloadIds:['download-0','download-1']}}]);
  delete after.localDownloadFingerprints;
  await assert.rejects(read(),/TRACKED_DRIFT_LOCAL_PROJECTION/);
  assert.equal(calls.length,2);
});

function metadataInput(active=false) {
  const target={...selection,md5:'b'.repeat(32)};
  const pair=snapshots(file=>file.modInfo.meta.expires++,(_,data)=>{
    if(active)data.persistent.profiles[profileId].modState['owner-0']={enabled:true};
  },{modId:target.nexusModId,fileId:target.nexusFileId,fileMD5:target.md5,version:target.version,
    source:'nexus',downloadGame:gameId});
  const {proofs:[archive]}=fixture(1);
  const input={plan:{...plan,rows:[{selection:target}],filesystemIds:context.filesystemIds}};
  for(const phase of ['before','after']){
    const state=pair[phase];
    input[phase]={state,context,deploymentManifestSHA256,stateSHA256:hash(JSON.stringify(state))};
    archive[phase]=state.raw.downloads.find(row=>row.id===archive.id).recordSHA256;
  }
  const {id:downloadId,owner:modId,sha256}=archive;
  const common={protocol:'vortex-agent/1',receiptVersion:2,requestId:'local-install-01',
    operation:'install_local_archive',gameId,profileId,at:'2025-01-01T10:00:00.000Z'};
  const receipt={protocol:common.protocol,interlockCleared:false,enabledFlags:[],deployment:null,
    installDiagnostics:null,installDiagnosticsSource:'unavailable',diagnosticsIssues:[],
    attempt:{...common,parameters:{...context,requestId:common.requestId,
      archivePath:path.resolve(modId+'.zip'),size:1234,sha256}},
    completion:{...common,modId,downloadId,operationCompleted:true,installedRecordVerified:true,
      enabled:false,diskDeploymentVerified:false,verificationRequired:VERIFICATION,archiveSha256Verified:true,
      payloadFilesVerified:archive.files},
    localInstall:{modId,downloadId,installed:true,enabled:active,replayAllowed:false},
    download:[{id:downloadId,state:'finished',terminalObserved:true}],failure:null,interlock:null,
    incompleteCompletionObserved:false,receiptIssues:[],adapterTerminalReceiptObserved:true,terminalOperationVerified:true};
  const archiveProofText=JSON.stringify([archive]);
  return {...input,localInstalls:[receipt],archiveProofText,archiveProofSHA256:hash(archiveProofText),
    rendererLog:common.at+' [INFO] [RENDERER] lookup mod meta info '+JSON.stringify({dlId:downloadId,md5}),
    downloadMarkers:{status:'ok',observationComplete:true,errors:[],gameId,context,
      source:'release-state+reconcile_operation+tracked-original+installed-markers',
      inventoryCount:input.after.state.raw.downloads.length,inventorySHA256:input.after.stateSHA256,
      files:[{nexusModId:target.nexusModId,nexusFileId:target.nexusFileId,availability:'finished',
        duplicateCandidates:false,candidates:[{downloadId:target.downloadId,state:'finished',
          size:target.size,installedModId:target.ownerId}]}]}};
}

test('local reconciliation separates initial disabled install from current active profile flags',()=>{
  for(const enabled of [false,true]){
    const result=reviewTrackedMetadata(metadataInput(enabled));
    assert.equal(result.localInstallsVerified,1);
    assert.equal(result.status,'evidence_only');
    for(const key of ['nativeEffects','settlementAuthorized','retryAuthorized'])assert.equal(result[key],false);
  }
});

test('local receipt refuses unrelated parameters, contradictory download and stale profile or request',()=>{
  for(const edit of [
    r=>r.attempt.parameters.downloadId='other',r=>r.attempt.parameters.nexusModId=999,
    r=>r.attempt.parameters.enabled=true,r=>r.localInstall.profileId='other',
    r=>r.download[0].installedModId='other',r=>r.interlockCleared=true,r=>r.protocol='other',
    r=>r.enabledFlags=[{enabled:true}],r=>r.deployment={needToDeploy:true},
    r=>r.completion.requestId='other-install',r=>r.localInstall.downloadId='other',
    r=>r.completion.profileId=r.attempt.profileId=r.attempt.parameters.profileId='other',
  ]){
    const input=metadataInput();
    edit(input.localInstalls[0]);
    assert.throws(()=>reviewTrackedMetadata(input),/TRACKED_DRIFT_(RECEIPT|BINDING)/,String(edit));
  }
});

test('matching local receipt and owner flags still require a matching active profile flag',()=>{
  for(const value of [undefined,null,1,true]){
    const input=metadataInput();
    const {localInstall}=input.localInstalls[0];
    const set=row=>{if(value===undefined)delete row.enabled; else row.enabled=value;};
    set(localInstall);
    for(const item of [input.before,input.after]){
      set(item.state.raw.mods.find(mod=>mod.id===localInstall.modId));
      item.stateSHA256=hash(JSON.stringify(item.state));
    }
    input.downloadMarkers.inventorySHA256=input.after.stateSHA256;
    assert.throws(()=>reviewTrackedMetadata(input),/TRACKED_READBACK_PROFILE_OWNER_MISMATCH/,String(value));
    const receiptOnly=metadataInput();
    set(receiptOnly.localInstalls[0].localInstall);
    assert.throws(()=>reviewTrackedMetadata(receiptOnly),/TRACKED_DRIFT_BINDING/,String(value));
  }
});

import {compareCleanupSnapshots} from './reviewed-cleanup.mjs';
test('cleanup accepts only a verified expiry refresh and holds unrelated drift',()=>{
  const {before,after,downloadId}=snapshots(f=>f.modInfo.meta.expires++);
  const updated=structuredClone(before);
  updated.localDownloadFingerprints=after.localDownloadFingerprints;
  updated.raw.downloads=before.raw.downloads.map(r=>r.id===downloadId?after.raw.downloads.find(d=>d.id===downloadId):r);
  assert.equal(compareCleanupSnapshots(before,updated).length,1);
  assert.throws(()=>compareCleanupSnapshots(before,after));
  updated.raw.mods[0].enabled=true;
  assert.throws(()=>compareCleanupSnapshots(before,updated));
});
