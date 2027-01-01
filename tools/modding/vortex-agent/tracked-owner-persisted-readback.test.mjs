import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {reviewTrackedMetadata,inspectInitialCacheRegistration,inspectInitialCacheRegistrationPair} from './tracked-metadata-review.mjs';
import {withLocalEvidence,initialCacheFixture,cacheHost} from './tracked-window-fixture.mjs';
import { readTrackedOwnerMarkers, trackedSnapshotReader } from './tracked-owner-markers.mjs';
import release from './collection-release-state.cjs';
import candidate from './native-patches/vortex-2.12.0/update.json' with {type:'json'};
import {updateRequestSHA256,updateSchema} from './tracked-update-212.mjs';
import { compareTrackedOwnerPersistedState, inspectHeldPrefix, verifyTrackedOwnerPersistedStaging } from './tracked-owner-persisted-readback.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const gameId = 'cyberpunk2077', profileId = 'live';
const context = {gameId,profileId,gamePath:'F:\\Game',stagingPath:'F:\\Stage',downloadPath:'D:\\Downloads',
  filesystemIds:{gamePath:'123:456',stagingPath:'123:457',downloadPath:'234:567'}};
const scope = {gameId,profileId};
const deploymentManifestSHA256 = digest({not:'changed'});
const rows = Array.from({length:5}, (_, i)=>({selection:{
  profileId,ownerId:'Fixture Mod '+i,downloadId:'fixture-download-'+i,nexusModId:100+i,nexusFileId:200+i,
  size:1000+i,md5:digest(i).slice(0,32),version:'2.0.0',fileName:'fixture-'+i+'.zip',
}}));
const plan = {schema:'tracked-owner-launch/1',gameId,profileId,rows,deploymentManifestSHA256,
  game:context.gamePath,stage:context.stagingPath,downloads:context.downloadPath};
const profiles = [profileId,'dev','rollback'];

function fixture(count=6,local=false,sources=rows,cache) {
  const mod = {id:'Old Mod',state:'installed',type:'',installationPath:'Old Mod',
    attributes:{modId:100,fileId:150,fileMD5:'a'.repeat(32),version:'1.0.0',source:'nexus',downloadGame:gameId}};
  const collection = {id:'Collection',type:'collection',state:'installed',
    rules:[{type:'requires',reference:{id:'Old Mod',fileMD5:'a'.repeat(32)}}]};
  const native = {settings:{profiles:{nextProfileId:profileId},
    automation:{deploy:false,install:false,enable:true,start:false,minimized:true}},
  persistent:{mods:{[gameId]:{'Old Mod':mod,Collection:collection},skyrim:{Other:{id:'Other'}}},
    profiles:{...Object.fromEntries(profiles.map(id=>[id,{id,gameId,settings:{value:id},modState:{'Old Mod':{enabled:true,enabledTime:17}}}])),
      skyrim:{id:'skyrim',gameId:'skyrim',modState:{Other:{enabled:true}}}},
    downloads:{files:{unrelated:{state:'finished',game:['skyrim'],size:7},...Object.fromEntries(sources.map(({selection})=>
      [selection.downloadId,{state:'finished',game:[gameId],size:selection.size,localPath:selection.fileName}]))}}}};
  const selectors = {activeGameId:()=>gameId,activeProfileId:()=>profileId};
  function observation(current) {
    const localDownloadIds=local?['dev-id']:cache?.ids;
    const state = release.readCollectionReleaseState({getState:()=>current},selectors,{...scope,localDownloadIds});
    return {context:structuredClone(context),state,stateSHA256:digest(state),deploymentManifestSHA256};
  }
  for(let i=6;i<count;i++) native.persistent.downloads.files['extra-'+i]={state:'finished',game:[gameId],size:i};
  if(local){
    native.persistent.mods[gameId].Dev={id:'Dev',archiveId:'dev-id',state:'installed',installationPath:'Dev',
      attributes:{fileMD5:'e'.repeat(32),downloadGame:gameId}};
    native.persistent.downloads.files['dev-id']={state:'finished',game:[gameId],installed:{gameId,modId:'Dev'},
      urls:[],localPath:'Dev.zip',fileMD5:'e'.repeat(32),fileTime:1,size:17,received:17,
      modInfo:{source:'unknown',meta:{fileMD5:'e'.repeat(32),fileSizeBytes:17,gameId,fileVersion:'',sourceURI:'',expires:1}}};
  }
  cache?.prepare(native.persistent);
  const before = observation(native);
  cache?.hydrate(native.persistent);
  if(local)native.persistent.downloads.files['dev-id'].modInfo.meta.expires=2;
  const files = sources.map(({selection:s})=>{
    native.persistent.mods[gameId][s.ownerId] = {id:s.ownerId,state:'installed',archiveId:s.downloadId,type:'',
      installationPath:s.ownerId,attributes:{modId:s.nexusModId,fileId:s.nexusFileId,fileMD5:s.md5,
        version:s.version,source:'nexus',downloadGame:gameId}};
    native.persistent.downloads.files[s.downloadId].installed = {gameId,modId:s.ownerId};
    return {nexusModId:s.nexusModId,nexusFileId:s.nexusFileId,availability:'finished',duplicateCandidates:false,
      candidates:[{downloadId:s.downloadId,state:'finished',size:s.size,installedModId:s.ownerId}]};
  });
  return {native,observation,input:{plan:structuredClone({...plan,rows:sources}),before,after:observation(native),downloadMarkers:{
    status:'ok',observationComplete:true,context:structuredClone(context),gameId,files,errors:[],
  }}};
}

function updateFixture(local=false) {
  const sources=rows.slice(0,2).map(({selection:s},i)=>{
    const format=i?'rar5':'zip';
    const selection={...s,fileName:s.ownerId+(i?'.rar':'.zip'),installTime:'2026-01-01T00:00:00.000Z'};
    const files=[0,1].map(j=>({path:'r6/scripts/owner'+i+'/'+j+'.reds',bytes:5,sha256:digest([i,j])}));
    return {selection,format,archiveSHA256:digest(['archive',i]),archiveGenerationSHA256:digest(['file',i]),files,
      ...(i?{collectionInstallSpec:{patches:{[files[1].path]:'AABBCCDD'},
        fileList:files.map(({path},j)=>({path,md5:digest(['original',j]).slice(0,32)}))}}:{})};
  });
  const {native,observation,input}=fixture(6,local,sources);
  const p=input.plan;
  if(local){
    p.updateLocalDownloadIds=['dev-id'];
    native.persistent.downloads.files['dev-id'].modInfo.meta.expires=1;
  }
  Object.assign(p,{schema:updateSchema,approved:true,exclusiveWindow:true,appVersion:'2.12.0',
    exeSHA256:candidate.stockExeSHA256,appAsarSHA256:candidate.candidateAsarSHA256,
    filesystemIds:context.filesystemIds,updateReviewSHA256:digest('review'),updateBaselineSHA256:input.before.stateSHA256,
    patchedPayloadFile:path.resolve('PATCHED-PAYLOAD.json'),patchedPayloadSHA256:digest('compiled')});
  const owners=p.rows.map(row=>{
    row.requestSHA256=updateRequestSHA256(row,p.updateReviewSHA256,p.updateBaselineSHA256,deploymentManifestSHA256);
    const {ownerId,fileName,size,installTime}=row.selection;
    const owner=native.persistent.mods[gameId][ownerId];
    Object.assign(owner.attributes,{name:ownerId,fileName,fileSize:size,installTime,...structuredClone(row.collectionInstallSpec)});
    return owner;
  });
  input.after=observation(native);
  return {input,owners,read:()=>compareTrackedOwnerPersistedState({...input,after:observation(native)})};
}

test('update readback binds the full renderer record for both originals and patched owners',()=>{
  assert.equal(updateFixture(true).read().installed.length,2);
  const {input,read}=updateFixture();
  const {installed}=read();
  assert.equal(installed.length,2);
  for(const item of installed)
    assert.equal(item.recordSHA256,input.after.state.raw.mods.find(mod=>mod.id===item.ownerId).recordSHA256);
  for(const change of [
    ([plain])=>plain.attributes.fileSize++,
    ([plain])=>plain.attributes.fileList=[],
    ([,patched])=>delete patched.attributes.patches,
    ([,patched])=>patched.attributes.patches['r6/scripts/owner1/1.reds']='DDCCBBAA',
    ([,patched])=>patched.attributes.fileList.reverse(),
    ([,patched])=>patched.attributes.fileList[1].md5='d'.repeat(32),
  ]){
    const changed=updateFixture();
    change(changed.owners);
    assert.throws(changed.read,/DISABLED_OWNER_MISMATCH/,String(change));
  }
});

test('update readback refuses relabelling, stale requests, before-state substitution and other renderers',()=>{
  for(const change of [
    ({plan})=>plan.schema='tracked-owner-launch/1',
    ({plan})=>plan.schema='tracked-owner-patched-launch/1',
    ({plan})=>plan.appAsarSHA256=digest('other'),
    ({plan})=>plan.rows[0].files[0].sha256=digest('other'),
    ({plan})=>plan.updateLocalDownloadIds=['unreviewed'],
    ({before,after})=>{for(const snap of [before,after]){
      snap.state.otherGames.skyrim=digest('other');snap.stateSHA256=digest(snap.state);
    }},
  ]){
    const {input}=updateFixture();
    change(input);
    assert.throws(()=>compareTrackedOwnerPersistedState(input),/TRACKED_/,String(change));
  }
});

for (const [what,edit,reason] of [
  ['impossible game total',raw=>{raw.gameDownloads=raw.downloads.length+1;},/TRACKED_READBACK_PROJECTION/],
  ['contradictory old owner',raw=>{raw.mods.find(m=>m.id==='Old Mod').enabled=false;},/OWNER_MISMATCH/],
]) test('identical malformed persisted projections still refuse '+what,()=>{
  const {input}=fixture();
  for (const snapshot of [input.before,input.after]) {
    edit(snapshot.state.raw);
    snapshot.stateSHA256=digest(snapshot.state);
  }
  assert.throws(()=>compareTrackedOwnerPersistedState(input),reason);
});

test('joins five exact stock owner and marker pairs with unchanged protected state', () => {
  const {input} = fixture();
  const original = JSON.stringify(input);
  const result = compareTrackedOwnerPersistedState(input);
  assert.equal(result.installed.length,5);
  assert.ok(result.installed.every(row=>row.enabled === false));
  assert.equal(result.profilesUnchanged,true);
  assert.equal(result.existingModsAndRulesUnchanged,true);
  assert.equal(result.otherDownloadsUnchanged,true);
  assert.equal(result.deploymentManifestSHA256,deploymentManifestSHA256);
  assert.equal(result.selectedDownloadOpaqueFieldsVerified,false);
  assert.equal(result.deployedFilesVerified,false);
  assert.equal(result.nativeEffects,false);
  assert.equal(JSON.stringify(input),original);
});

test('refuses a pre-existing case-alias profile entry for a proposed owner', () => {
  const {input} = fixture();
  for (const observation of [input.before,input.after]) {
    const profile = observation.state.raw.profiles.find(row=>row.id === 'rollback');
    profile.modState[rows[0].selection.ownerId.toLowerCase()] = {enabled:false};
    observation.stateSHA256 = digest(observation.state);
  }
  assert.throws(()=>compareTrackedOwnerPersistedState(input),
    {message:'TRACKED_READBACK_DISABLED_OWNER_MISMATCH'});
});

for (const [label,code,change] of [
  ['native requires', 'OLD_MOD_CHANGED', s=>{s.persistent.mods[gameId].Collection.rules[0].ignored=true;}],
  ['DEV flag', 'PROFILES_CHANGED', s=>{s.persistent.profiles.dev.modState['Old Mod'].enabled=false;}],
  ['foreign profile setting','PROFILES_CHANGED',s=>{s.persistent.profiles.skyrim.lastActivated=15;}],
  ['old owner attributes','OLD_MOD_CHANGED',s=>{s.persistent.mods[gameId]['Old Mod'].attributes.version='drift';}],
  ['foreign game','PROTECTED_STATE_CHANGED', s=>{s.persistent.mods.skyrim.Other.state='changed';}],
  ['unrelated download','OTHER_DOWNLOAD_CHANGED',s=>{s.persistent.downloads.files.unrelated.size+=1;}],
  ['newly enabled owner','PROFILES_CHANGED',s=>{s.persistent.profiles.live.modState[rows[0].selection.ownerId]={enabled:true};}],
  ['missing owner','INVENTORY_CHANGED',s=>{delete s.persistent.mods[gameId][rows[0].selection.ownerId];}],
  ['store key differs from mod ID','PROJECTION',s=>{s.persistent.mods[gameId][rows[0].selection.ownerId].id='stale';}],
  ['wrong Nexus identity','DISABLED_OWNER_MISMATCH',s=>{s.persistent.mods[gameId][rows[0].selection.ownerId].attributes.fileId+=42;}],
  ['unexpected selected download key','ARCHIVE_MARKER_MISMATCH',s=>{s.persistent.downloads.files[rows[0].selection.downloadId].other=true;}],
]) test('refuses '+label+' drift', () => {
  const {input,native,observation} = fixture();
  change(native);
  input.after = observation(native);
  assert.throws(()=>compareTrackedOwnerPersistedState(input),{message:'TRACKED_READBACK_'+code});
});

for (const [label,code,change] of [
  ['changed manifest hash','DEPLOYMENT_CHANGED',input=>{input.after.deploymentManifestSHA256=digest('other');}],
  ['changed filesystem identity','CONTEXT_CHANGED',input=>{input.after.context.filesystemIds.stagingPath='123:900';}],
  ['unsealed baseline','OBSERVATION',input=>{input.before.state.automation.minimized=false;}],
  ['missing marker','ARCHIVE_MARKER_MISMATCH',input=>{delete input.downloadMarkers.files[0].candidates[0].installedModId;}],
  ['wrong marker owner','ARCHIVE_MARKER_MISMATCH',input=>{input.downloadMarkers.files[0].candidates[0].installedModId='wrong';}],
  ['partial download read','DOWNLOAD_OBSERVATION',input=>{input.downloadMarkers.observationComplete=false;}],
  ['duplicate candidate','ARCHIVE_MARKER_MISMATCH',input=>{input.downloadMarkers.files[0].duplicateCandidates=true;}],
]) test('refuses '+label, () => {
  const {input} = fixture();
  change(input);
  assert.throws(()=>compareTrackedOwnerPersistedState(input),{message:'TRACKED_READBACK_'+code});
});

const hashBytes = value=>createHash('sha256').update(value).digest('hex');
const pythonPins = 'import json,sys; from pathlib import Path; print(json.dumps('
  +'[{"schema":"win-file-id128/1","volumeSerialNumber":str(s.st_dev),"fileId":str(s.st_ino)}'
  +' for s in (Path(x).stat() for x in sys.argv[1:])]))';

test('update readback authenticates a held prefix against the full plan and verifies patched postimages on disk',
  {skip:process.platform!=='win32'},async t=>{
    const {fixtureDirectory}=await import('./test-fixture-directory.cjs');
    const stage=await fs.realpath(fixtureDirectory(t,os.tmpdir(),'update-staging-'));
    const {input:{plan}}=updateFixture();
    const python=execFileSync('python',['-I','-S','-B','-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim();
    Object.assign(plan,{stage,python,pythonSHA256:hashBytes(await fs.readFile(python))});
    const heldReceipts=[];
    for(const [i,row] of plan.rows.entries()){
      const leaf=row.selection.ownerId,folder=path.join(stage,leaf);
      const targets=row.files.map(f=>path.join(folder,f.path));
      for(const [j,target] of targets.entries()){
        await fs.mkdir(path.dirname(target),{recursive:true});
        await fs.writeFile(target,JSON.stringify([i,j]),{flag:'wx'});
      }
      const [parentIdentity,directoryIdentity,...ids]=JSON.parse(execFileSync(python,
        ['-I','-S','-B','-c',pythonPins,stage,folder,...targets],{encoding:'utf8'}));
      heldReceipts.push({phase:'held',operationId:'op_'+String(i+1).repeat(32),requestSHA256:row.requestSHA256,
        destination:{parent:stage,leaf,parentIdentity,directoryIdentity},
        files:row.files.map((file,j)=>({...file,destinationIdentity:ids[j]}))});
      if(i===0){
        const prefix=await inspectHeldPrefix({plan,heldReceipts});
        assert.equal(prefix.owners.length,1);
        assert.ok(!prefix.stagedPayloadsVerified);
        await assert.rejects(verifyTrackedOwnerPersistedStaging({plan,heldReceipts}),/STAGE_PLAN/);
        const stale=structuredClone(plan);
        stale.rows[1].collectionInstallSpec.fileList.reverse();
        await assert.rejects(inspectHeldPrefix({plan:stale,heldReceipts}),/TRACKED_UPDATE_REQUEST/);
      }
    }
    const inspect=()=>verifyTrackedOwnerPersistedStaging({plan,heldReceipts});
    assert.equal((await inspect()).owners.length,2);
    await fs.writeFile(path.join(stage,plan.rows[1].selection.ownerId,plan.rows[1].files[1].path),'wrong');
    await assert.rejects(inspect(),/STAGE_BYTES_CHANGED/);
  });

async function stagingFixture(t) {
  const siblings = [];
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-readback-')));
  const stage = path.join(root,'stage'), ownerId = 'Fixture Owner', owner = path.join(stage,ownerId);
  const nested = path.join(owner,'nested'), target = path.join(nested,'module.bin'), empty = path.join(owner,'empty.bin');
  const extra = path.join(owner,'unexpected.bin'), previous = path.join(root,'previous.bin');
  t.after(async()=>{
    for (const file of [target,empty,extra,previous])
      await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
    for (const directory of [nested,owner]) await fs.rmdir(directory);
    for (const cleanup of siblings) await cleanup();
    for (const directory of [stage,root]) await fs.rmdir(directory);
  });
  for (const directory of [stage,owner,nested]) await fs.mkdir(directory);
  const bytes = Buffer.from('staged exact bytes\n');
  await fs.writeFile(target,bytes,{flag:'wx'});
  await fs.writeFile(empty,Buffer.alloc(0),{flag:'wx'});
  const python = execFileSync('python',['-I','-S','-B','-c','import sys; print(sys.executable)'],
    {encoding:'utf8'}).trim();
  const [parentIdentity,directoryIdentity,targetIdentity,emptyIdentity] = JSON.parse(execFileSync(python,
    ['-I','-S','-B','-c',pythonPins,stage,owner,target,empty],{encoding:'utf8'}));
  const files = [{path:'nested/module.bin',bytes:bytes.length,sha256:hashBytes(bytes)},
    {path:'empty.bin',bytes:0,sha256:hashBytes('')}];
  const requestSHA256 = digest('fixture staging request');
  const heldReceipts = [{phase:'held',operationId:'op_'+'1'.repeat(32),requestSHA256,
    destination:{parent:stage,leaf:ownerId,parentIdentity,directoryIdentity},
    files:files.map((file,i)=>({...file,destinationIdentity:[targetIdentity,emptyIdentity][i]}))}];
  return {siblings,bytes,target,previous,extra,heldReceipts,plan:{schema:'tracked-owner-launch/1', gameId,
    stage,python,pythonSHA256:hashBytes(await fs.readFile(python)),approved:true,exclusiveWindow:true,
    rows:[{selection:{ownerId},requestSHA256,files}]}};
}

async function multiOwnerFixture(t,count) {
  const data = await stagingFixture(t);
  const {plan,heldReceipts} = data;
  for (let i=1;i<count;i++) {
    const ownerId = 'Fixture Owner '+i, folder = path.join(plan.stage,ownerId);
    await fs.mkdir(folder);
    const target = path.join(folder,'data.bin');
    data.siblings.push(async()=>{ await fs.unlink(target); await fs.rmdir(folder); });
    await fs.writeFile(target,data.bytes,{flag:'wx'});
    const [directoryIdentity,destinationIdentity] = JSON.parse(execFileSync(plan.python,
      ['-I','-S','-B','-c',pythonPins,folder,target],{encoding:'utf8'}));
    const file = {path:'data.bin',bytes:data.bytes.length,sha256:hashBytes(data.bytes)};
    const requestSHA256 = digest(i);
    plan.rows.push({selection:{ownerId},requestSHA256,files:[file]});
    heldReceipts.push({phase:'held',operationId:'op_'+String(i+1).repeat(32),requestSHA256,
      destination:{parent:plan.stage,leaf:ownerId,parentIdentity:heldReceipts[0].destination.parentIdentity,directoryIdentity},
      files:[{...file,destinationIdentity}]});
  }
  return data;
}

test('batch staging binds all owner identities and refuses a swapped final file pin',
  {skip:process.platform!=='win32'},async t=>{
    const data=await multiOwnerFixture(t,8);
    const result=await verifyTrackedOwnerPersistedStaging(data);
    assert.deepEqual(result.owners.map(o=>o.destinationIdentity),
      data.heldReceipts.map(h=>h.destination.directoryIdentity));
    data.heldReceipts[7].files[0].destinationIdentity=data.heldReceipts[6].files[0].destinationIdentity;
    await assert.rejects(verifyTrackedOwnerPersistedStaging(data),/STAGE_GENERATION/);
  });

test('reads exact staged tree and both Windows serial domains without writes',
  {skip:process.platform!=='win32'},async t=>{
    const {plan,heldReceipts} = await stagingFixture(t);
    const result = await verifyTrackedOwnerPersistedStaging({plan,heldReceipts});
    assert.equal(result.nativeIdentityDomain,'win-file-id128/1');
    assert.equal(result.nodeVolumeDomain,'win32-volume-dword');
    assert.equal(result.stagedPayloadsVerified,true);
    assert.equal(result.nativeEffects,false);
    assert.equal(result.owners[0].files,2);
    assert.deepEqual(result.owners[0].destinationIdentity,heldReceipts[0].destination.directoryIdentity);
  });

test('reads staged bytes and NTFS identities after a patched-owner restart',
  {skip:process.platform!=='win32'},async t=>{
    const {plan,heldReceipts} = await stagingFixture(t);
    plan.schema='tracked-owner-patched-launch/1';
    const result = await verifyTrackedOwnerPersistedStaging({plan,heldReceipts});
    assert.equal(result.stagedPayloadsVerified,true);
    assert.equal(result.owners[0].files,2);
  });

test('rejects a same-byte replacement while the original file is still present',
  {skip:process.platform!=='win32'},async t=>{
    const {plan,heldReceipts,bytes,target,previous} = await stagingFixture(t);
    await fs.rename(target,previous);
    await fs.writeFile(target,bytes,{flag:'wx'});
    assert.deepEqual(await fs.readFile(target),await fs.readFile(previous));
    await assert.rejects(verifyTrackedOwnerPersistedStaging({plan,heldReceipts}),
      {message:'TRACKED_READBACK_STAGE_GENERATION'});
  });

test('rejects a full-volume mismatch even when the Node DWORD still matches',
  {skip:process.platform!=='win32'},async t=>{
    const {plan,heldReceipts,target} = await stagingFixture(t);
    const identity = heldReceipts[0].files[0].destinationIdentity;
    identity.volumeSerialNumber = String(BigInt(identity.volumeSerialNumber) ^ (1n << 32n));
    assert.equal(BigInt(identity.volumeSerialNumber) & 0xffffffffn,(await fs.stat(target,{bigint:true})).dev);
    await assert.rejects(verifyTrackedOwnerPersistedStaging({plan,heldReceipts}),
      {message:'TRACKED_READBACK_STAGE_GENERATION'});
  });

test('refuses to traverse a substituted staged junction with the original file bytes',
  {skip:process.platform!=='win32'},async t=>{
    const {plan,heldReceipts,target} = await stagingFixture(t);
    const nested = path.dirname(target);
    const substituted = path.join(path.dirname(plan.stage),'substitute');
    await fs.rename(nested,substituted);
    try {
      await fs.symlink(substituted,nested,'junction');
      await assert.rejects(verifyTrackedOwnerPersistedStaging({plan,heldReceipts}),
        {message:'TRACKED_READBACK_STAGE_NATIVE_PINS'});
    } finally {
      await fs.unlink(nested).catch(error=>{if(error.code!=='ENOENT')throw error;});
      await fs.rename(substituted,nested);
    }
  });

for (const [label,code,change] of [
  ['bytes','STAGE_BYTES_CHANGED',f=>fs.writeFile(f.target,Buffer.alloc(f.bytes.length,0x2a))],
  ['extra file','STAGE_UNEXPECTED_ENTRY',f=>fs.writeFile(f.extra,'unexpected',{flag:'wx'})],
  ['hard link','STAGE_PATH',f=>fs.link(f.target,f.previous)],
  ['held request','STAGE_BINDING',f=>{f.heldReceipts[0].requestSHA256=digest('other request');}],
  ['unapproved plan','STAGE_PLAN',f=>{f.plan.approved=false;}],
]) test('refuses changed staging '+label,{skip:process.platform!=='win32'},async t=>{
  const fixture = await stagingFixture(t);
  await change(fixture);
  await assert.rejects(verifyTrackedOwnerPersistedStaging(fixture),{message:'TRACKED_READBACK_'+code});
});

function downloadDrift(input) {
  input.after.stateSHA256=digest(input.after.state);
  let detail;
  assert.throws(()=>compareTrackedOwnerPersistedState(input),error=>{
    assert.equal(error.message,'TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED');
    detail=error.downloadDrift;
    return true;
  });
  assert.ok(detail);
  return detail;
}

test('reports the opaque digest transition without accepting it or assuming its cause',()=>{
  const {input,native,observation}=fixture();
  native.persistent.downloads.files.unrelated.size++;
  input.after=observation(native);
  const old=input.before.state.raw.downloads.find(row=>row.id==='unrelated');
  const next=input.after.state.raw.downloads.find(row=>row.id==='unrelated');
  assert.deepEqual(downloadDrift(input),{count:1,truncated:false,rows:[{
    downloadId:'unrelated',beforeSHA256:old.recordSHA256,afterSHA256:next.recordSHA256,
    changedFields:['recordSHA256'],opaqueOnly:true,
  }]});
});

test('exposes only field categories for visible changes, including unknown projection data',()=>{
  const {input}=fixture();
  const next=input.after.state.raw.downloads.find(row=>row.id==='unrelated');
  Object.assign(next,{state:'private-state',recordKeys:['private-key'],recordSHA256:digest(1),'private-extra':'sensitive'});
  const detail=downloadDrift(input);
  assert.deepEqual(detail.rows[0].changedFields,['state','recordKeys','recordSHA256','other']);
  assert.equal(detail.rows[0].opaqueOnly,false);
  assert.doesNotMatch(JSON.stringify(detail),/private|sensitive/);
});

test('distinguishes missing and replacement rows and redacts unsafe IDs',()=>{
  const {input}=fixture();
  input.after.state.raw.downloads.find(row=>row.id==='unrelated').id='D:/private/path';
  const detail=downloadDrift(input);
  assert.equal(detail.count,2);
  assert.deepEqual(detail.rows.map(r=>[r.downloadId,r.changedFields,r.opaqueOnly]),
    [['unrelated',['removed'],false],[null,['added'],false]]);
  assert.equal(detail.rows[0].afterSHA256,null);
  assert.equal(detail.rows[1].beforeSHA256,null);
  assert.doesNotMatch(JSON.stringify(detail),/private/);
});

test('large unrelated changes report a bounded sample and exact total',()=>{
  const {input}=fixture();
  for(const obs of [input.before,input.after]){
    for(let i=0;i<35;i++)obs.state.raw.downloads.push({id:'extra-'+i,state:'finished',recordKeys:[],
      recordSHA256:digest([i,obs===input.after])});
    obs.stateSHA256=digest(obs.state);
  }
  const detail=downloadDrift(input);
  assert.equal(detail.count,35);
  assert.equal(detail.rows.length,32);
  assert.equal(detail.truncated,true);
});

function largeCatalog(count) {
  const {input}=fixture(count);
  const requests=[], receipts=new Map(), proofs=new Map(), visible=[];
  for(const [i,row] of input.plan.rows.entries()){
    const requestId='test-download-'+i;
    requests.push(requestId);
    const {downloadId,ownerId,nexusModId,nexusFileId,size,fileName,md5}=row.selection;
    const sha256=digest(fileName);
    Object.assign(row,{archiveSHA256:sha256,archiveGenerationSHA256:digest(i),format:'zip'});
    const original={...context,nexusModId,nexusFileId,size,sha256};
    receipts.set(requestId,{
      terminalOperationVerified:true,adapterTerminalReceiptObserved:true,incompleteCompletionObserved:false,
      receiptIssues:[],failure:null,interlock:null,
      attempt:{operation:'download_nexus',requestId,parameters:{...original,requestId,reuseOnly:false}},
      completion:{operation:'download_nexus',operationCompleted:true,downloadId,requestId,archiveSha256Verified:true,autoInstall:false},
      download:[{id:downloadId,state:'finished',terminalObserved:true}],
    });
    proofs.set(downloadId,{...original,downloadId,archiveSha256Verified:true,md5,format:'zip',
      archiveGenerationSHA256:digest(i),archiveFilenameSHA256:createHash('sha256').update(fileName).digest('hex')});
    visible.push({id:downloadId,gameId,nexusModId,nexusFileId,size,identityVerified:true,
      identityAmbiguous:false,state:'finished',installedModId:ownerId});
  }
  for(let i=6;i<count;i++) visible.push({id:'extra-'+i,state:'finished'});
  let snapshots=0;
  const state=input.after.state;
  const data={visible,receipt:receipts.get(requests[0]),proof:proofs.values().next().value,
    state,second:structuredClone(state),requests,input};
  async function read(tool,args){
    switch(tool){
      case 'health':return context;
      case 'read_collection_release_state':return snapshots++ ? data.second : state;
      case 'list_downloads':return visible.slice(0,args.limit);
      case 'reconcile_operation':return receipts.get(args.requestId);
      case 'read_tracked_nexus_original':return proofs.get(args.downloadId);
      default:throw Error('unexpected tool '+tool);
    }
  }
  data.run=(wrap=fn=>fn)=>readTrackedOwnerMarkers(wrap(read),input.plan,input.before,requests);
  return data;
}

for(const count of [499,500,501,502,598]){
  test('full receipt join, one unrelated game, '+count+' total downloads',async()=>{
    const {input,run}=largeCatalog(count);
    const markers=await run();
    assert.equal(markers.inventoryCount,count);
    assert.equal(markers.inventorySHA256,input.after.stateSHA256);
    assert.deepEqual(markers.files,input.downloadMarkers.files);
    assert.equal(compareTrackedOwnerPersistedState({...input,downloadMarkers:markers}).installed.length,5);
  });
}
for(const [reason,change] of Object.entries({
  invisible:d=>d.visible.push(d.visible.shift()),
  duplicateBeyondList:d=>d.receipt.download.push({id:'extra-597',state:'finished',terminalObserved:true}),
  missingOwner:d=>delete d.visible[0].installedModId,
  switchedOwner:d=>d.visible[0].installedModId='other',
  wrongRequest:d=>d.requests.reverse(),
  repeatedRequest:d=>d.requests[1]=d.requests[0],
  staleGeneration:d=>d.proof.archiveGenerationSHA256=digest('other'),
  missingInventoryRow:d=>d.state.raw.downloads.pop(),
  changedBetweenReads:d=>d.second.raw.downloads.at(-1).recordSHA256=digest('changed'),
  ambiguous:d=>d.visible[0].identityAmbiguous=true,
  incomplete:d=>d.receipt.incompleteCompletionObserved=true,
  interlock:d=>d.receipt.interlock={active:true},
  profile:d=>d.input.plan.profileId='other',
  operation:d=>d.receipt.completion.operation='other',
  wrongSelectionProfile:d=>d.input.plan.rows[0].selection.profileId='other',
  wrongMod:d=>d.state.raw.mods.find(m=>m.archiveId===d.visible[0].id).attributes.modId++,
  autoInstall:d=>d.receipt.completion.autoInstall=true,
})){
  test('large catalog refuses '+reason,async()=>{
    const data=largeCatalog(598);
    change(data);
    await assert.rejects(data.run(),assert.AssertionError);
  });
}

test('a short legacy listing cannot conceal an installed marker beyond its prefix',async()=>{
  const {run,visible}=largeCatalog(501);
  visible.at(-1).installedModId=rows[0].selection.ownerId;
  await assert.rejects(run(read=>async(name,args)=>{
    const result=await read(name,args);
    return name==='list_downloads'?result.slice(0,499):result;
  }),/TRACKED_MARKER_INVENTORY_INCOMPLETE/);
});

test('full inventory marker evidence cannot cross snapshots',async()=>{
  const {input,run}=largeCatalog(598);
  const markers=await run();
  for(const delta of [{inventoryCount:500},{inventorySHA256:digest('other')}]){
    assert.throws(()=>compareTrackedOwnerPersistedState({...input,downloadMarkers:{...markers,...delta}}),
      /TRACKED_READBACK_MARKER_SNAPSHOT/);
  }
});

async function interruptedFixture() {
  const {native,observation,input}=fixture(599);
  const {inventoryPage}=await import('./inspection.cjs');
  const {safe}=await import('./serialization.cjs');
  const {readTrackedOwnerProgress}=await import('./tracked-owner-markers.mjs');
  const before=structuredClone(native);
  const selectors={activeProfile:()=>native.persistent.profiles.live,knownGames:()=>[{id:gameId},{id:'skyrim'}]};
  const api={getState:()=>native};
  const calls=[];
  for(const [index,{selection:s}] of rows.entries()){
    for(const state of [native,before]){
      const file=state.persistent.downloads.files[s.downloadId];
      file.modInfo={name:'private-name',source:'nexus',nexus:{ids:{gameId,modId:s.nexusModId,fileId:s.nexusFileId}}};
      if(state===before || index===1 || index===3) delete state.persistent.mods[gameId][s.ownerId];
      if(state===before || index===2 || index===3) delete file.installed;
      else if(index===4) file.installed.gameId='skyrim';
    }
  }
  native.persistent.nexus={userInfo:{name:'private-name'}};
  input.before=observation(before);
  input.after=observation(native);
  async function run(edit=()=>{}){
    return readTrackedOwnerProgress(async(tool,args)=>{
      calls.push(tool);
      let result;
      if(tool==='health') result={...structuredClone(context),inventoryPageVersion:1};
      else if(tool==='read_collection_release_state') result=observation(native).state;
      else if(tool==='read_inventory_page'){
        result=JSON.parse(JSON.stringify(safe(inventoryPage(api,selectors,{},args),api,tool)));
        for(const item of result.rows)
          if(rows.some(x=>x.selection.downloadId===item.id))assert.equal(item.name,'[redacted]');
      } else assert.fail('unexpected tool');
      edit(tool,result,args,calls);
      return result;
    },input);
  }
  return {input,native,observation,run,calls};
}

test('large recovery page preserves the redacted projection and rejects capability loss',async()=>{
  const legacy=await interruptedFixture(),large=await interruptedFixture();
  const baseline=await legacy.run();
  const result=await large.run((tool,value)=>{
    if(tool==='health')value.inventoryMaxPageSize=2000;
    if(tool==='read_inventory_page')assert.equal(value.pageSize,2000);
  });
  assert.deepEqual(result,baseline);
  assert.equal(large.calls.filter(tool=>tool==='read_inventory_page').length,1);
  let initial=true;
  await assert.rejects(large.run((tool,value)=>{
    if(tool==='health' && initial){value.inventoryMaxPageSize=2000;initial=false;}
  }),/TRACKED_READBACK_PROGRESS_CONTEXT/);
});

test('standalone progress preserves the retained context order in its projection digest',async()=>{
  const {input,run}=await interruptedFixture();
  const reversed=value=>Object.fromEntries(Object.entries(value).reverse());
  const context=reversed(input.after.context);
  context.filesystemIds=reversed(context.filesystemIds);
  input.after.context=context;
  const {packet,review}=await run();
  assert.equal(review.items[0].projection,'both');
  assert.equal(JSON.stringify(packet.inventoryPageSet.context),JSON.stringify(context));
});

test('standalone progress cannot replace the expected snapshot while reading health',async()=>{
  const {input,run,calls}=await interruptedFixture();
  const actual=structuredClone(input.after);
  Object.assign(input.after,structuredClone(input.before));
  await assert.rejects(run(tool=>{
    if(tool==='health')Object.assign(input.after,actual);
  }),/TRACKED_READBACK_PROGRESS_CHANGED/);
  assert.deepEqual(calls,['health','read_collection_release_state']);
});

test('later reads cannot retroactively change the page captured for recovery',async()=>{
  const {run}=await interruptedFixture();
  let selected;
  const {review}=await run((name,value)=>{
    if(name==='read_inventory_page')selected??=value.rows.find(r=>r.id===rows[0].selection.downloadId);
    if(name==='read_collection_release_state' && selected)selected.installedModId='wrong';
  });
  assert.equal(selected.installedModId,'wrong');
  assert.equal(review.items[0].projection,'both');
});

test('interrupted 598-download batch distinguishes half registrations without authorizing replay',async()=>{
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  const {run,calls,input}=await interruptedFixture();
  assert.throws(()=>compareTrackedOwnerPersistedState(input),/INVENTORY_CHANGED/);
  const {packet,review}=await run();
  assert.deepEqual(calls,['health','read_collection_release_state','read_inventory_page',
    'read_inventory_page','read_collection_release_state','health']);
  assert.deepEqual(review.items.map(x=>x.projection),['both','marker_only','owner_only','neither','conflict']);
  assert.equal(review.status,'held');
  for(const k of ['retryAllowed','settlementAllowed','nativeEffects','filesVerified','persistenceVerified'])
    assert.equal(review[k],false);
  assert.ok(!JSON.stringify(review).includes('Fixture Mod'));
  assert.ok(!JSON.stringify(packet.inventoryPageSet).includes('private-name'));
  assert.deepEqual(await reviewOwnerInput(['batch-progress',digest(packet)],[Buffer.from(JSON.stringify(packet))]),review);
});

for(const [label,reason,change] of [
  ['legacy inventory',/PROGRESS_CONTEXT/,(tool,result)=>{if(tool==='health')delete result.inventoryPageVersion;}],
  ['page drift',/GENERATION_CHANGED/,(tool,result,args)=>{if(args.offset===500)result.generationSHA256=digest(4);}],
  ['truncated page',/INVALID_INVENTORY_RESPONSE/,(tool,result,args)=>{if(args.offset===500)result.rows.pop();}],
  ['contradictory identity',/INVALID_INVENTORY_RESPONSE/,(tool,result,args)=>{
    if(args.offset===0)result.rows[0].identityAmbiguous=true;
  }],
  ['missing target',/PROGRESS_TARGET/,(tool,result,args)=>{
    if(args.offset===0)Object.assign(result.rows[0],{identityVerified:false,identityAmbiguous:true,nexusModId:null,nexusFileId:null});
  }],
  ['unverified complete pair',/INVALID_INVENTORY_RESPONSE/,(tool,result,args)=>{
    if(args.offset===500)Object.assign(result.rows[0],{nexusModId:100,nexusFileId:200});
  }],
  ['duplicate pair',/PROGRESS_TARGET/,(tool,result,args)=>{
    if(args.offset===500)Object.assign(result.rows[0],{identityVerified:true,identityAmbiguous:false,nexusModId:100,nexusFileId:200});
  }],
  ['late state drift',/PROGRESS_CHANGED/,(tool,result,args,calls)=>{
    if(tool==='read_collection_release_state' && calls.length>2)result.automation.deploy=true;
  }],
  ['late profile drift',/PROGRESS_CONTEXT/,(tool,result,args,calls)=>{
    if(tool==='health' && calls.length>1)result.profileId='dev';
  }],
])test('partial inspection refuses '+label,async()=>{
  const {run}=await interruptedFixture();
  await assert.rejects(run(change),reason);
});

test('batch progress refuses snapshot substitution and a silently changed rollback profile',async()=>{
  const {diagnoseTrackedOwnerProgress}=await import('./tracked-owner-persisted-readback.mjs');
  const {run,input,native,observation}=await interruptedFixture();
  const {packet}=await run();
  for(const change of [p=>p.rows.pop(),p=>p.rows.reverse(),p=>p.generationSHA256=digest(42),
    p=>p.rows[0].installedModId='other',p=>p.context.profileId='dev']){
    const bad=structuredClone(packet);
    change(bad.inventoryPageSet);
    assert.throws(()=>diagnoseTrackedOwnerProgress(bad),/PROGRESS_INVENTORY/);
  }
  native.persistent.profiles.rollback.modState['Old Mod'].enabled=false;
  input.after=observation(native);
  await assert.rejects(run(),/PROFILES_CHANGED/);
});

test('strict comparison refuses a prior owner with the same installation directory',()=>{
  const {input}=fixture();
  for(const snapshot of [input.before,input.after]){
    snapshot.state.raw.mods.find(x=>x.id==='Old Mod').installationPath='fIXTURE mOD 0';
    snapshot.stateSHA256=digest(snapshot.state);
  }
  assert.throws(()=>compareTrackedOwnerPersistedState(input),/DISABLED_OWNER_MISMATCH/);
});

test('positive markers on a later page survive inferred domain rows and privacy filtering',async()=>{
  const {input,run,native,observation}=await interruptedFixture();
  const extra=native.persistent.downloads.files['extra-6'];
  delete extra.game;
  extra.modInfo={nexus:{ids:{gameId,modId:900,fileId:998}}};
  for(const [id,d] of Object.entries(native.persistent.downloads.files))
    if(id.startsWith('extra-'))d.startTime=5;
  input.after=observation(native);
  const old=input.before.state.raw, current=input.after.state.raw;
  old.gameDownloads=current.gameDownloads;
  old.downloads=old.downloads.map(row=>row.id.startsWith('extra-')?current.downloads.find(x=>x.id===row.id):row);
  input.before.stateSHA256=digest(input.before.state);
  const {packet,review}=await run();
  assert.ok(packet.inventoryPageSet.rows.findIndex(x=>x.id===rows[0].selection.downloadId)>=500);
  assert.equal(review.pageRows,598);
  assert.equal(review.explicitGameRows,597);
  assert.equal(review.items[0].projection,'both');
});

for(const [label,edit] of [
  ['foreign target archive',(mod,s)=>{mod.archiveId=s.downloadId;}],
  ['foreign target stage',(mod,s)=>{mod.installationPath=s.ownerId+'.installing';}],
  ['foreign target digest',(mod,s)=>{mod.attributes.fileMD5=s.md5.toUpperCase();}],
  ['competing download marker',(mod,s,download)=>{download.installed.modId=s.ownerId;}],
])test('partial inspection refuses to report neither for '+label,async()=>{
  const {input,run,native,observation}=await interruptedFixture();
  edit(native.persistent.mods[gameId][rows[0].selection.ownerId],rows[3].selection,
    native.persistent.downloads.files[rows[0].selection.downloadId]);
  input.after=observation(native);
  const {review}=await run();
  assert.equal(review.items[3].projection,'conflict');
  assert.equal(review.items[0].projection,'conflict');
});

test('strict readback rejects duplicate plan digests, busy aliases and earlier archive digests',()=>{
  const duplicate=fixture().input;
  duplicate.plan.rows[1].selection.md5=duplicate.plan.rows[0].selection.md5;
  assert.throws(()=>compareTrackedOwnerPersistedState(duplicate),/READBACK_PLAN/);
  for(const change of [
    old=>{old.attributes.fileMD5=rows[0].selection.md5.toUpperCase();},
    old=>{old.installationPath='Fixture Mod 0.installing';},
    (old,raw)=>{raw.profiles[0].modState['Fixture Mod 0.installing']={enabled:false};},
  ]){
    const {input}=fixture();
    for(const snapshot of [input.before,input.after]){
      const raw=snapshot.state.raw;
      change(raw.mods.find(x=>x.id==='Old Mod'),raw);
      snapshot.stateSHA256=digest(snapshot.state);
    }
    assert.throws(()=>compareTrackedOwnerPersistedState(input),/DISABLED_OWNER_MISMATCH/);
  }
});

async function recoveryFixture(t,prepare){
    const {fixtureDirectory}=await import('./test-fixture-directory.cjs');
    const {fileURLToPath}=await import('node:url');
    const root=fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'held-prefix-');
    const {plan,heldReceipts:[held],target,bytes}=await stagingFixture(t);
    const {operationId,requestSHA256}=held;
    const sessionId='a'.repeat(32);
    Object.assign(plan,{runtimeWorkspace:root,sessionId,appVersion:'2.12.0',profileId});
    Object.assign(plan.rows[0].selection,{profileId,nexusModId:1,nexusFileId:2,downloadId:'sample'});
    plan.rows.push({...structuredClone(plan.rows[0]),requestSHA256:digest(9),
      selection:{profileId,nexusModId:3,nexusFileId:4,ownerId:'Missing Owner',downloadId:'second'}});
    const write=async(name,value)=>{
      const data=JSON.stringify(value);
      await fs.writeFile(path.join(root,name),data,{flag:'wx'});
      return hashBytes(data);
    };
    const file=path.join(root,'LAUNCH.json');
    const game=path.join(root,'game'),downloads=path.join(root,'downloads');
    await fs.mkdir(game);
    await fs.mkdir(downloads);
    const manifest=path.join(game,'vortex.deployment.json');
    await fs.writeFile(manifest,'{}');
    const identity=async file=>{
      const s=await fs.lstat(file,{bigint:true});
      return s.dev+':'+s.ino;
    };
    Object.assign(plan,{game,downloads,deploymentManifestSHA256:hashBytes('{}'),filesystemIds:{
      gamePath:await identity(game),stagingPath:await identity(plan.stage),downloadPath:await identity(downloads)}});
    for(const [index,row] of plan.rows.entries()){
      const data=Buffer.from('PK\x03\x04'+index);
      row.format='zip';
      Object.assign(row.selection,{version:'1.0',md5:createHash('md5').update(data).digest('hex')});
      const fileName=row.selection.ownerId+'.zip';
      const source=path.join(downloads,fileName);
      await fs.writeFile(source,data);
      const s=await fs.lstat(source,{bigint:true});
      Object.assign(row.selection,{fileName,size:data.length});
      row.archiveSHA256=hashBytes(data);
      row.archiveGenerationSHA256=hashBytes([s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':'));
    }
    if(prepare)await prepare(plan,write);
    const launchSHA256=await write('LAUNCH.json',plan);
    const startSHA256=await write('start-observed.json',{sessionId,launchSHA256,mainPid:3,mainGeneration:'134410176000000000'});
    const receipts=path.join(root,'local-state','vortex-agent-build','receipts');
    await write('window-intent.json',{schema:'tracked-owner-window-intent/1',sessionId,launchSHA256,startSHA256,
      rendererPid:4,rendererGeneration:'134410177000000000',ordinaryLock:path.join(receipts,'mutation.lock'),
      dialogLock:path.join(receipts,'native-dialog-control','mutation.lock')});
    await write(operationId+'.intent.json',{schema:'tracked-owner-custody/1',operationId,requestSHA256,
      destinationParent:plan.stage,ownerId:held.destination.leaf,parentIdentity:held.destination.parentIdentity,
      files:plan.rows[0].files.map((f,i)=>({...f,sourceRelative:'member-000'+i}))});
    await write(operationId+'.held.json',held);
    return {file,launchSHA256,plan,held,target,bytes,manifest,downloads};
}

test('partial recovery verifies all originals, the held prefix and unoccupied suffix on NTFS',
  {skip:process.platform!=='win32'},async t=>{
    const {inspectHeldStaging,inspectBatchRecovery}=await import('./tracked-batch-ledger.mjs');
    const {file,launchSHA256,plan,held,target,bytes,manifest,downloads}=await recoveryFixture(t);
    const root=path.dirname(file);
    const review=()=>inspectBatchRecovery(file,launchSHA256,plan);
    const {inspectRecoveryDisk}=await import('./tracked-owner-persisted-readback.mjs');
    const tail={...plan,rows:plan.rows.slice(1)};
    const empty=await inspectRecoveryDisk(tail,[],[]);
    assert.deepEqual(empty.owners,[]);
    await empty.recheck();
    const wrong=structuredClone(tail);
    wrong.rows[0].archiveSHA256=digest('other');
    await assert.rejects(inspectRecoveryDisk(wrong,[],[]),/DISK_ARCHIVE/);
    await assert.rejects(inspectRecoveryDisk(tail,[],[held.destination.directoryIdentity]),/DISK_PARENT/);
    wrong.rows[0].selection.fileName='../escape.zip';
    await assert.rejects(inspectRecoveryDisk(wrong,[],[]),/DISK_ROW/);
    const late=path.join(plan.stage,'Missing Owner');
    let reads=0;
    const open=fs.open;
    const mock=t.mock.method(fs,'open',async (file,...args)=>{
      if(file===manifest && ++reads===2)await fs.mkdir(late);
      return open(file,...args);
    });
    try{await assert.rejects(review(),/STAGE_OCCUPIED|DISK_CHANGED/);}
    finally{
      mock.mock.restore();
      if(reads>=2)await fs.rmdir(late);
    }
    const evidence=await review();
    assert.equal(evidence.originalArchivesVerified,2);
    assert.equal(evidence.absentDestinationsObserved,1);
    assert.equal(evidence.heldFilesVerified,2);
    assert.equal(evidence.deploymentManifestVerified,true);
    assert.equal(evidence.retryAllowed,false);
    assert.equal(evidence.settlementAllowed,false);
    assert.match(evidence.diskGenerationSHA256,/^[a-f0-9]{64}$/);
    for(const name of ['Missing Owner','Missing Owner.installing','Missing OwnerXinstalling','Fixture Owner.installing']){
      const collision=path.join(plan.stage,name);
      await fs.mkdir(collision);
      try{await assert.rejects(review(),/STAGE_OCCUPIED/);}
      finally{await fs.rmdir(collision);}
    }
    await fs.writeFile(manifest,'[]');
    await assert.rejects(review(),/DISK_MANIFEST/);
    await fs.writeFile(manifest,'{}');
    await fs.writeFile(path.join(downloads,'Missing Owner.zip'),'other');
    await assert.rejects(review(),/ARCHIVE_GENERATION_CHANGED/);
    await assert.rejects(inspectHeldStaging(file,launchSHA256,{...plan,stage:root}),/PLAN_CHANGED/);
    const report=await inspectHeldStaging(file,launchSHA256,plan);
    assert.deepEqual(report.items.map(r=>r.phase),['held','no_intent_observed']);
    assert.equal(report.heldTreesVerified,1);
    assert.equal(report.heldFilesVerified,2);
    assert.equal(report.settlementAllowed,false);
    await fs.writeFile(target,Buffer.alloc(bytes.length));
    await assert.rejects(inspectHeldStaging(file,launchSHA256,plan),/STAGE_BYTES_CHANGED/);
  });

test('joint ledger preserves contradictory metadata and refuses a different launch',async t=>{
  const {fixtureDirectory}=await import('./test-fixture-directory.cjs');
  const {fileURLToPath}=await import('node:url');
  const {inspectTrackedBatchLedger}=await import('./tracked-batch-ledger.mjs');
  const root=fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'joint-progress-');
  const {run,input}=await interruptedFixture();
  const sessionId='a'.repeat(32),runtimeWorkspace='D:\\Fixture';
  Object.assign(input.plan,{sessionId,runtimeWorkspace,appVersion:'2.12.0',approved:true,exclusiveWindow:true});
  for(const [i,row] of input.plan.rows.entries()){
    row.requestSHA256=digest(i);
    row.files=[{path:'mod.bin',sha256:digest('payload'),bytes:1}];
  }
  const {packet}=await run();
  const write=async(name,value)=>{
    const data=JSON.stringify(value);
    await fs.writeFile(path.join(root,name),data,{flag:'wx'});
    return hashBytes(data);
  };
  const launchSHA256=await write('LAUNCH.json',input.plan);
  const startSHA256=await write('start-observed.json',{sessionId,launchSHA256,mainPid:3,mainGeneration:'134410176000000000'});
  const receipts=path.win32.join(runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  await write('window-intent.json',{schema:'tracked-owner-window-intent/1',sessionId,launchSHA256,startSHA256,
    rendererPid:4,rendererGeneration:'134410177000000000',ordinaryLock:path.win32.join(receipts,'mutation.lock'),
    dialogLock:path.win32.join(receipts,'native-dialog-control','mutation.lock')});
  const file=path.join(root,'LAUNCH.json');
  const {report}=await inspectTrackedBatchLedger(file,launchSHA256,packet);
  assert.equal(report.status,'held');
  assert.equal(report.items[0].phase,'no_intent_observed');
  assert.equal(report.items[0].projection,'both');
  assert.equal(report.projectionSHA256,packet.inventoryPageSet.projectionSHA256);
  const other=structuredClone(packet);
  other.plan.sessionId='f'.repeat(32);
  await assert.rejects(inspectTrackedBatchLedger(file,launchSHA256,other),/PLAN_CHANGED/);
});

test('recovery joins original receipts, paged Vortex state and NTFS without replay',
  {skip:process.platform!=='win32'},async t=>{
    const {createOperations}=await import('./guard.cjs');
    const {inventoryPage}=await import('./inspection.cjs');
    const {captureBatchRecovery,bindRecoveryBaseline}=await import('./tracked-recovery-capture.mjs');
    const requestIds=['download-100','download-200'];
    let ctx,read,doc,persistent;
    const calls=[];
    const {file,launchSHA256,plan,target}=await recoveryFixture(t,async(p,write)=>{
      const {native}=fixture(599);
      persistent=native.persistent;
      const files=persistent.downloads.files;
      for(const row of rows){
        delete files[row.selection.downloadId];
        delete native.persistent.mods[gameId][row.selection.ownerId];
      }
      native.settings.gameMode={discovered:{[gameId]:{path:p.game}}};
      const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,discoveryByGame:()=>({path:p.game}),
        activeProfile:()=>native.persistent.profiles.live,knownGames:()=>[{id:gameId},{id:'skyrim'}],
        installPathForGame:()=>p.stage,downloadPathForGame:()=>p.downloads};
      const api={getState:()=>native};
      const ops=createOperations(api,{},selectors,{receipts:path.join(p.runtimeWorkspace,'receipts'),stopped:()=>{}});
      ctx={gameId,profileId,gamePath:p.game,downloadPath:p.downloads,stagingPath:p.stage,filesystemIds:p.filesystemIds};
      const planned=[];
      for(const [index,row] of p.rows.entries()){
        const {downloadId,ownerId,fileName,nexusModId,nexusFileId,size,md5}=row.selection;
        files[downloadId]={game:[gameId],state:'finished',size,localPath:fileName,fileMD5:md5,
          modInfo:{source:'nexus',nexus:{ids:{gameId,modId:nexusModId,fileId:nexusFileId}}}};
        const receipt=await ops.download_nexus({...ctx,requestId:requestIds[index],nexusModId,nexusFileId,
          size,sha256:row.archiveSHA256,reuseOnly:false});
        assert.equal(receipt.reused,true);
        planned.push({ownerId,downloadId,nexusModId,nexusFileId,archiveName:fileName,archiveBytes:size,
          archiveSHA256:row.archiveSHA256,archiveGenerationSHA256:row.archiveGenerationSHA256,
          occupied:false,expectedEnabled:false});
      }
      const state=release.readCollectionReleaseState(api,selectors,scope);
      const baseline={context:ctx,state,stateSHA256:digest(state),deploymentManifestSHA256:p.deploymentManifestSHA256};
      doc={schema:'tracked-side-by-side-window-observation/1',planned,baseline,context:ctx,autoDeploy:false,
        deploymentManifestSHA256:p.deploymentManifestSHA256,protectedStateSHA256:baseline.stateSHA256,routeReview:{requestIds}};
      p.preflightSHA256=await write('baseline.json',doc);
      read=async(tool,args)=>{
        calls.push(tool);
        if(tool==='health')return {...ctx,inventoryPageVersion:1};
        if(tool==='read_inventory_page')return inventoryPage(api,selectors,{},args);
        if(tool==='read_collection_release_state')return release.readCollectionReleaseState(api,selectors,args);
        assert.ok(['reconcile_operation','read_tracked_nexus_original'].includes(tool));
        return ops[tool](args);
      };
    });
    const args={file,launchSHA256,approvedPlan:plan,requestIds};
    const {packet,report}=await captureBatchRecovery(read,args);
    assert.deepEqual(report.items.map(r=>[r.phase,r.projection,r.destination]),
      [['held','neither','verified_tree'],['no_intent_observed','neither','observed_absent']]);
    assert.equal(report.downloadReceiptsVerified,2);
    assert.equal(report.retryAllowed,false);
    assert.equal(report.settlementAllowed,false);
    assert.equal(calls.filter(x=>x==='read_inventory_page').length,2);
    assert.equal(packet.inventoryPageSet.total,595);
    assert.deepEqual(calls,[
      'health','read_collection_release_state','read_inventory_page','read_inventory_page',
      'read_collection_release_state','health',
      'reconcile_operation','reconcile_operation','read_tracked_nexus_original','read_tracked_nexus_original',
      'read_collection_release_state','health',
    ]);
    // Keep an independent observation after paging, before any receipt or archive.
    let pages=0,probes=0,shared;
    await assert.rejects(captureBatchRecovery(async(name,params)=>{
      if(name==='read_inventory_page')++pages;
      if(name==='reconcile_operation')++probes;
      const result=await read(name,params);
      if(name==='read_collection_release_state'){
        shared??=result;
        if(pages)shared.raw.downloads[0].state='paused';
        return shared;
      }
      return result;
    },args),/TRACKED_READBACK_PROGRESS_CHANGED/);
    assert.deepEqual([pages,probes],[2,0]);
    for(const edge of [1,3]){
      let n=0;
      await assert.rejects(captureBatchRecovery(async(name,params)=>{
        const value=await read(name,params);
        if(name==='health' && ++n===edge)value.profileId='wrong';
        return value;
      },args),{message:'TRACKED_RECOVERY_CONTEXT'});
      assert.equal(n,edge);
    }
    for(const maximum of [undefined,2000])for(const changed of [2,3]){
      let healthReads=0;
      await assert.rejects(captureBatchRecovery(async(name,args)=>{
        const value=await read(name,args);
        if(name==='health')value.inventoryMaxPageSize=++healthReads===changed?(maximum?undefined:2000):maximum;
        return value;
      },args),/CONTEXT/);
      assert.equal(healthReads,changed);
    }
    assert.ok(!JSON.stringify(report).includes('Fixture Owner'));
    await assert.rejects(captureBatchRecovery(read,{...args,requestIds:[...requestIds].reverse()}),/REQUESTS/);
    const s=plan.rows[0].selection;
    persistent.downloads.files[s.downloadId].installed={gameId,modId:s.ownerId};
    const partial=await captureBatchRecovery(read,args);
    assert.equal(partial.report.items[0].projection,'marker_only');
    persistent.mods[gameId][s.ownerId]={id:s.ownerId,state:'installed',archiveId:s.downloadId,type:'',
      installationPath:s.ownerId,attributes:{modId:s.nexusModId,fileId:s.nexusFileId,fileMD5:s.md5,
        version:s.version,source:'nexus',downloadGame:gameId}};
    const registered=await captureBatchRecovery(read,args);
    assert.equal(registered.report.items[0].projection,'both');
    assert.equal(registered.report.items[0].phase,'held');
    assert.equal(registered.report.settlementAllowed,false);
    let previous;
    const isolated=await captureBatchRecovery(async(name,params)=>{
      if(name==='read_tracked_nexus_original'){
        previous.completion.downloadId='changed-after-read';
        const value=await read(name,params);
        params.filesystemIds.gamePath='1:2';
        return value;
      }
      const result=await read(name,params);
      if(name==='reconcile_operation')previous=result;
      return result;
    },args);
    assert.deepEqual(isolated.report.downloadEvidenceSHA256,report.downloadEvidenceSHA256);
    // Bind faults to the final read after all originals, independent of
    // how many earlier observations were needed to project the inventory.
    function atFinalSnapshot(change){
      let originals=0,applied=false;
      return async(name,params)=>{
        if(name==='read_collection_release_state' && originals===plan.rows.length){
          assert.equal(applied,false);
          applied=true;
          return change(()=>read(name,params));
        }
        const result=await read(name,params);
        if(name==='read_tracked_nexus_original')originals++;
        return result;
      };
    }
    await assert.rejects(captureBatchRecovery(atFinalSnapshot(async observe=>{
      const result=await observe();
      result.profileId='wrong';
      return result;
    }),args),/STATE_CHANGED/);
    const disconnected=Error('final snapshot disconnected');
    await assert.rejects(captureBatchRecovery(atFinalSnapshot(()=>{throw disconnected;}),args),
      error=>error===disconnected);
    const legacy={...doc};delete legacy.routeReview;
    const bytes=Buffer.from(JSON.stringify(legacy));
    assert.deepEqual(bindRecoveryBaseline({...plan,preflightSHA256:hashBytes(bytes)},bytes,requestIds),doc.baseline);
    assert.throws(()=>bindRecoveryBaseline(plan,bytes,requestIds),/BASELINE_PIN/);
    for(const [tool,edit,reason] of [
      ['reconcile_operation',v=>v.interlock={},/INTERLOCK_0/],
      ['reconcile_operation',v=>v.completion.downloadId='wrong',/RECEIPT_0/],
      ['read_tracked_nexus_original',v=>v.md5='f'.repeat(32),/ORIGINAL_0/],
    ]){
      await assert.rejects(captureBatchRecovery(async(name,params)=>{
        const value=await read(name,params);
        if(name===tool)edit(value);
        return value;
      },args),reason);
    }
    // A renderer or installer can publish the next directory while the last
    // profile read is still in flight. Its absence must not be reported.
    const late=path.join(plan.stage,plan.rows[1].selection.ownerId);
    let lateWrite=false;
    try{
      await assert.rejects(captureBatchRecovery(atFinalSnapshot(async observe=>{
        const result=await observe();
        await fs.mkdir(late);
        lateWrite=true;
        return result;
      }),args),/TRACKED_READBACK_STAGE_OCCUPIED|TRACKED_READBACK_DISK_CHANGED/);
      assert.equal(lateWrite,true);
    }finally{
      if(lateWrite)await fs.rmdir(late);
    }
    // A held file can also change after its hash was checked.
    await assert.rejects(captureBatchRecovery(atFinalSnapshot(async observe=>{
      const result=await observe();
      await fs.writeFile(target,'late');
      return result;
    }),args),/TRACKED_READBACK_STAGE_GENERATION/);
  });

test('settled recovery binds the renamed quarantine tree to original file identities and bytes',
  {skip:process.platform!=='win32'},async t=>{
    const {inspectRetainedPayload}=await import('./tracked-owner-persisted-readback.mjs');
    const {plan,heldReceipts:[held],bytes}=await stagingFixture(t);
    const parent=path.join(path.dirname(plan.stage),'quarantine');
    const old=path.join(plan.stage,held.destination.leaf);
    const destination=path.join(parent,'retained-'+held.operationId);
    await fs.mkdir(parent);
    await fs.rename(old,destination);
    try{
      const names=['nested','nested/module.bin','empty.bin'];
      const [targetParentIdentity,...ids]=JSON.parse(execFileSync(plan.python,
        ['-I','-S','-B','-c',pythonPins,parent,...names.map(n=>path.join(destination,n))],{encoding:'utf8'}));
      const tree=Object.fromEntries(names.map((n,i)=>[n,[ids[i].volumeSerialNumber+':'+ids[i].fileId,
        [4096,bytes.length,0][i],1,134417405212697500,134417405212697500,i===0?16:32]]));
      const intent={destination,targetParentIdentity,tree,held};
      const review=(x=intent)=>inspectRetainedPayload(plan,0,parent,x);
      const proof=await review();
      assert.equal(proof.files,2);
      assert.equal(proof.bytes,bytes.length);
      await proof.recheck();
      await assert.rejects(review({...intent,destination:old}),/RETAINED_SCOPE/);
      await assert.rejects(review({...intent,targetParentIdentity:held.destination.parentIdentity}),/STAGE_GENERATION/);
      const swapId=(key,other)=>({...intent,tree:{...tree,[key]:[tree[other][0],...tree[key].slice(1)]}});
      await assert.rejects(review(swapId('nested','empty.bin')),/STAGE_GENERATION/);
      await assert.rejects(review(swapId('empty.bin','nested')),/RETAINED_TREE/);
      await assert.rejects(review({...intent,tree:{...tree,nested:[tree.nested[0]]}}),/RETAINED_TREE/);
      const renamed=path.join(parent,path.basename(destination).toUpperCase());
      await fs.rename(destination,renamed);
      try{await assert.rejects(review(),/STAGE_NATIVE_PINS/);}finally{await fs.rename(renamed,destination);}
      for(const entry of [destination,path.join(destination,'nested'),path.join(destination,names[1])]){
        const beforeStream=await review();
        const stream=entry+':unexpected';
        await fs.writeFile(stream,'unexpected',{flag:'wx'});
        try{
          await assert.rejects(review(),/STAGE_NATIVE_PINS/);
          await assert.rejects(beforeStream.recheck(),/STAGE_NATIVE_PINS/);
        }finally{await fs.unlink(stream);}
      }
      const extra=path.join(destination,'extra');
      await fs.writeFile(extra,'extra',{flag:'wx'});
      try{await assert.rejects(review(),/STAGE_UNEXPECTED_ENTRY/);}finally{await fs.unlink(extra);}
      const fresh=await review();
      const file=path.join(destination,names[1]);
      await fs.writeFile(file,Buffer.alloc(bytes.length));
      await assert.rejects(fresh.recheck(),/STAGE_GENERATION/);
      await assert.rejects(review(),/STAGE_BYTES_CHANGED/);
      await fs.writeFile(file,bytes);
      await fs.rename(file,extra);
      await fs.writeFile(file,bytes,{flag:'wx'});
      await fs.unlink(extra);
      await assert.rejects(review(),/STAGE_GENERATION/);
    }finally{
      await fs.rename(destination,old);
      await fs.rmdir(parent);
    }
  });

test('five marker checks drain bounded receipt groups before hashing in launch order',async()=>{
  for(const failure of ['none','receipt','original']){
    const data=largeCatalog(598);
    let active=0,peak=0;
    const calls=[],done=[];
    const pending=data.run(read=>async(tool,args)=>{
      if(!['reconcile_operation','read_tracked_nexus_original'].includes(tool)){
        assert.equal(active,0);
        return read(tool,args);
      }
      const phase=tool==='reconcile_operation'?'receipt':'original';
      const index=Number((args.requestId??args.downloadId).split('-').at(-1));
      calls.push(phase+index);
      peak=Math.max(peak,++active);
      try {
        await new Promise(resolve=>setTimeout(resolve,index===0?10:1));
        if(phase===failure && index!==2)throw Error('refusal-'+index);
        return await read(tool,args);
      }finally{active--;done.push(phase+index);}
    });
    if(failure==='none')assert.deepEqual((await pending).files,data.input.downloadMarkers.files);
    else await assert.rejects(pending,/refusal-0/);
    assert.equal(active,0);
    assert.equal(peak,3);
    const expected=['receipt0','receipt1','receipt2'];
    if(failure!=='receipt')expected.push('original0','original1','original2');
    if(failure==='none')expected.push('receipt3','receipt4','original3','original4');
    assert.deepEqual(calls,expected);
    assert.equal(done.length,expected.length);
  }
});

test('marker batches retain original selections and IDs across a delayed third receipt',async()=>{
  const data=largeCatalog(598);
  const expected=structuredClone(data.input.downloadMarkers.files);
  const result=await data.run(read=>async(tool,args)=>{
    const value=await read(tool,args);
    if(tool==='reconcile_operation' && args.requestId==='test-download-2'){
      const rows=data.input.plan.rows;
      rows[0].archiveSHA256=digest('replacement');
      rows[1].archiveGenerationSHA256=digest('changed');
      [rows[0],rows[1]]=[rows[1],rows[0]];
      data.requests.reverse();
      data.input.before.context.filesystemIds.gamePath='8:1';
    }
    return value;
  });
  assert.deepEqual(result.files,expected);
  assert.deepEqual(result.context,context);
});

test('prepared archive read rejects reuse and cannot follow caller changes',async()=>{
  const {prepareTrackedOriginal}=await import('./tracked-owner-markers.mjs');
  const data=largeCatalog(598);
  const target=data.input.plan.rows[0];
  const calls=[];
  const verify=await prepareTrackedOriginal(async(tool,args)=>{
    calls.push(tool);
    if(tool==='reconcile_operation')return data.receipt;
    assert.equal(args.sha256,data.proof.sha256);
    return data.proof;
  },data.input.before.context,target,data.requests[0]);
  target.archiveSHA256=digest('other');
  target.archiveGenerationSHA256=digest('other');
  data.receipt.completion.operationCompleted=false;
  const first=verify();
  await assert.rejects(verify(),/TRACKED_ORIGINAL_ALREADY_READ/);
  const result=await first;
  assert.equal(result.completion.operationCompleted,true);
  result.completion.operationCompleted=false;
  await assert.rejects(verify(),/TRACKED_ORIGINAL_ALREADY_READ/);
  assert.deepEqual(calls,['reconcile_operation','read_tracked_nexus_original']);
});

test('marker review refuses sparse batches and never hashes unbound rows',async()=>{
  for(const field of ['rows','requests']){
    const data=largeCatalog(598);
    delete (field==='rows'?data.input.plan.rows:data.requests)[1];
    let calls=0;
    await assert.rejects(data.run(read=>(...args)=>{calls++;return read(...args);}),assert.AssertionError);
    assert.equal(calls,0);
  }
});

test('review groups preserve the entire queue even if the caller truncates it',async()=>{
  const {groupedReviewReads}=await import('./plan-contract.mjs');
  const ids=['a','b','c','d','e'];
  const original=ids.slice();
  assert.deepEqual(await groupedReviewReads(ids,async id=>{
    ids.length=3;
    return id;
  }),original);
});

function metadataFixture(){
  return withLocalEvidence(fixture(637,true),['dev-id'],{includeInventory:false});
}

function firstLookupFixture(fingerprints=false,mutate=()=>{}){
  const sources=rows.slice(0,2).map(row=>({...row,format:'zip'}));
  const cache=initialCacheFixture(gameId,profileId,{fingerprints,mutate});
  const {input}=withLocalEvidence(fixture(637,false,sources,cache),cache.localIds);
  input.plan.appVersion='2.12.0';
  input.host=cacheHost();
  input.plan.exe=input.host.main.exe;
  return input;
}

test('first negative lookup on thirteen DEV archives retains the original strict refusal',()=>{
  for(const fingerprints of [false,true]){
    const input=firstLookupFixture(fingerprints);
    assert.equal(input.inventory.rows.filter(row=>row.initialCacheProof).length,13);
    assert.throws(()=>compareTrackedOwnerPersistedState(input),/TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED/);
    assert.throws(()=>reviewTrackedMetadata(input),/TRACKED_DRIFT_LOCAL_UNEXPLAINED/);
  }
});

test('cache review rejects two receipts with request IDs that alias the same Windows record',()=>{
  const input=firstLookupFixture();
  const [first,second]=input.localInstalls;
  const alias=first.attempt.requestId.toUpperCase();
  assert.notEqual(alias,first.attempt.requestId);
  second.attempt.requestId=second.attempt.parameters.requestId=second.completion.requestId=alias;
  assert.throws(()=>inspectInitialCacheRegistration(input),/TRACKED_DRIFT_RECEIPT/);
});

test('first cache review joins all thirteen local receipts and both markers without rewriting snapshots',async()=>{
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  for(const fingerprints of [false,true]){
    const input=firstLookupFixture(fingerprints);
    input.localInstalls.reverse();
    const stock=structuredClone(input);
    const result=inspectInitialCacheRegistration(input);
    assert.equal(result.schema,'tracked-initial-cache-observation/1');
    assert.equal(result.host.mainPid,input.host.main.pid);
    assert.equal(result.host.mainGeneration,input.host.main.generation);
    assert.equal(JSON.stringify(result).includes('Vortex.exe'),false);
    assert.equal(result.strictReadbackRefused,true);
    for(const key of ['otherDownloadsUnchanged','retryAllowed','settlementAllowed'])assert.equal(result[key],false);
    assert.deepEqual(result.installed.map(r=>[r.ownerId,r.enabled]),[['Fixture Mod 0',false],['Fixture Mod 1',false]]);
    assert.equal(result.rows.length,13);
    const changes=new Map(result.rows.map(row=>[row.downloadId,row.changedFields]));
    assert.deepEqual(changes.get('dev-00'),['modInfo.source','modInfo.meta']);
    assert.deepEqual(changes.get('dev-01'),['modInfo.meta']);
    const bytes=Buffer.from(JSON.stringify(input));
    const pin=createHash('sha256').update(bytes).digest('hex');
    assert.deepEqual(await reviewOwnerInput(['initial-cache',pin],[bytes]),result);
    assert.deepEqual(input,stock);
    assert.throws(()=>inspectInitialCacheRegistrationPair(input.plan,{candidate:input,stock}),/INITIAL_HOST_PAIR/);
    stock.host=cacheHost(true);
    const pair=inspectInitialCacheRegistrationPair(input.plan,{candidate:input,stock});
    assert.equal(pair.retryAllowed,false);
    assert.equal(pair.settlementAllowed,false);
  }
});

test('a pinned selection must cover every changed local archive',()=>{
  const input=firstLookupFixture(true);
  for(const sample of [input.before,input.after]){
    sample.state.localDownloadFingerprints.rows.pop();
    sample.stateSHA256=digest(sample.state);
  }
  input.downloadMarkers.inventorySHA256=input.after.stateSHA256;
  assert.throws(()=>inspectInitialCacheRegistration(input),/TRACKED_DRIFT_LOCAL_SELECTION/);
});

test('one unrelated change among thirteen local archives blocks the whole first cache review',()=>{
  for(const edit of [
    file=>file.fileTime++,
    file=>file.modInfo.meta.modId=42,
    file=>file.modInfo.meta.fileVersion='1.0',
    file=>file.modInfo.meta.fileSizeBytes++,
    file=>file.modInfo.meta.fileMD5='a'.repeat(32),
    file=>file.modInfo.source='nexus',
    file=>file.installed.modId='other',
    file=>file.state='started',
  ]){
    const input=firstLookupFixture(false,edit);
    assert.throws(()=>inspectInitialCacheRegistration(input),/^Error: TRACKED_/,String(edit));
  }
});

test('initial cache review refuses missing, stale or contradictory evidence and mixed host observations',()=>{
  const candidate=firstLookupFixture(true);
  for(const edit of [
    x=>x.inventory.rows.push(x.inventory.rows.find(row=>row.downloadId==='dev-12')),
    x=>x.inventory.archives.find(row=>row.downloadId==='dev-12').nexusFileId=55,
    x=>x.inventory.rows.find(row=>row.downloadId==='dev-12').archiveBytes++,
    x=>x.inventory.profileId='other',
    x=>x.localInstalls.at(-1).localInstall.enabled=false,
    x=>x.localInstalls.at(-1).completion.payloadFilesVerified++,
    x=>x.localInstalls.at(-1).attempt.parameters.sha256=digest('other'),
    x=>x.localInstalls.at(-1).interlock={},
    x=>x.localInstalls.pop(),
    x=>x.rendererLog=x.rendererLog.split('\n').slice(0,-1).join('\n'),
    x=>x.downloadMarkers.files[1].candidates[0].installedModId='other',
    x=>x.downloadMarkers.files.pop(),
    x=>x.plan.rows[1].format='rar5',
    x=>x.plan.appVersion='2.11.0',
    x=>delete x.after.state.localDownloadFingerprints,
    x=>x.before.state.localDownloadFingerprints=x.after.state.localDownloadFingerprints=null,
    x=>x.after.state.raw.mods.find(mod=>mod.id==='Fixture-DEV-12').recordSHA256=digest('changed'),
  ]){
    const stock=structuredClone(candidate);
    edit(stock);
    stock.before.stateSHA256=digest(stock.before.state);
    stock.downloadMarkers.inventorySHA256=stock.after.stateSHA256=digest(stock.after.state);
    assert.throws(()=>inspectInitialCacheRegistration(stock),/^Error: TRACKED_/,String(edit));
  }
  const stock=structuredClone(candidate);
  stock.localInstalls.pop();
  assert.throws(()=>inspectInitialCacheRegistrationPair(candidate.plan,{candidate,stock}));
  const unselected=firstLookupFixture(false);
  unselected.host=cacheHost(true);
  inspectInitialCacheRegistration(unselected);
  assert.throws(()=>inspectInitialCacheRegistrationPair(candidate.plan,{candidate,stock:unselected}));
});

test('reconcile only an isolated expiry change with full local receipts and all fresh target markers',async()=>{
  const {input}=metadataFixture();
  const original=structuredClone(input);
  assert.throws(()=>compareTrackedOwnerPersistedState(input),/OTHER_DOWNLOAD_CHANGED/);
  const report=reviewTrackedMetadata(input);
  assert.equal(report.selectedMarkersVerified,5);
  assert.equal(report.localInstallsVerified,1);
  assert.deepEqual(report.rows[0].changedFields,['modInfo.meta.expires']);
  assert.equal(report.strictReadbackRefused,true);
  assert.equal(report.settlementAuthorized,false);
  assert.equal(report.retryAuthorized,false);
  assert.deepEqual(input,original);
  const observe=trackedSnapshotReader(async(name,args)=>{
    assert.equal(name,'read_collection_release_state');
    assert.deepEqual(args,{...scope,localDownloadIds:['dev-id']});
    return input.after.state;
  },context,input.before);
  assert.deepEqual(await observe(),input.after.state);
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  const bytes=Buffer.from(JSON.stringify(input));
  assert.deepEqual(await reviewOwnerInput(['metadata',createHash('sha256').update(bytes).digest('hex')],[bytes]),report);
});

test('metadata review never masks partial registration, unrelated or ambiguous changes',()=>{
  for(const [edit,expected] of [
    [x=>x.plan.filesystemIds.gamePath='1:999',/DRIFT_ROOTS/],
    [x=>x.rendererLog=x.rendererLog.replace('2026','2005'),/DRIFT_LOOKUP/],
    [x=>x.downloadMarkers.files.pop(),/DOWNLOAD_OBSERVATION/],
    [x=>x.downloadMarkers.inventorySHA256=digest('other'),/MARKER_SNAPSHOT/],
    [x=>x.downloadMarkers.files[0].duplicateCandidates=true,/MARKER_MISMATCH/],
    [x=>x.localInstalls[0].completion.payloadFilesVerified++,/DRIFT_BINDING/],
    [x=>x.localInstalls[0].attempt.parameters.size++,/DRIFT_BINDING/],
    [x=>x.localInstalls[0].attempt.parameters.sha256=digest('other'),/DRIFT_BINDING/],
    [x=>x.localInstalls[0].interlock={},/DRIFT_RECEIPT/],
    [x=>x.localInstalls[0].localInstall.replayAllowed=true,/DRIFT_BINDING/],
    [x=>x.localInstalls[0].attempt.parameters.gamePath=path.resolve('other'),/DRIFT_BINDING/],
    [x=>x.after.state.raw.mods.find(r=>r.id==='Fixture Mod 0').enabled=true,/OWNER_MISMATCH/],
    [x=>x.after.state.raw.profiles[0].recordSHA256=digest('other'),/PROFILES_CHANGED/],
    [x=>{delete x.after.state.localDownloadFingerprints;delete x.before.state.localDownloadFingerprints;},/LOCAL_UNEXPLAINED/],
  ]){
    const {input}=metadataFixture();
    edit(input);
    input.before.stateSHA256=digest(input.before.state);
    if(input.downloadMarkers.inventorySHA256===input.after.stateSHA256)
      input.downloadMarkers.inventorySHA256=digest(input.after.state);
    input.after.stateSHA256=digest(input.after.state);
    assert.throws(()=>reviewTrackedMetadata(input),expected);
  }
});
