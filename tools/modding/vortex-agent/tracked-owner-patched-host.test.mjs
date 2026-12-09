import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runTrackedOwnerHost } from './tracked-owner-host.mjs';
import { bindPatchedOwnerHandlers, runTrackedPatchedOwnerHost } from './tracked-owner-patched-host.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const profileId='fixture';
const sharedSelection={profileId,size:12345,version:'3.0',md5:'4'.repeat(32),installTime:'2026-12-08T11:00:00.000Z'};
const rows=()=>[
  {selection:{...sharedSelection,ownerId:'NCTO',downloadId:'exact-ncto',nexusModId:25552,nexusFileId:189000,fileName:'ncto.rar'},
    collectionInstallSpec:{patches:{'r6/script.reds':'012345AB'},fileList:[]}},
  {selection:{...sharedSelection,ownerId:'TWR',downloadId:'exact-twr',nexusModId:19747,nexusFileId:189084,fileName:'twr.zip'},
    collectionInstallSpec:{patches:{'r6/another.reds':'AABBCCDD'},fileList:[
      {path:'r6/another.reds',md5:'a'.repeat(32)},{path:'r6/last.reds',md5:'b'.repeat(32)},
    ]}},
];

test('binds distinct exact patched specs to both callbacks without mutable aliases',()=>{
  const packages=rows(), originals=structuredClone(packages), seen=[];
  const handlers=bindPatchedOwnerHandlers(packages,{
    register(selection,binding,spec) {
      seen.push({selection,binding,spec});
      assert.equal(Object.isFrozen(selection),true);
      assert.equal(Object.isFrozen(spec.patches),true);
      assert.equal(Object.isFrozen(spec.fileList),true);
      return 'registered';
    },
    readback(selection,spec) {
      seen.push({selection,spec});
      assert.equal(Object.isFrozen(spec.fileList[0]),true);
      return 'result';
    },
  });
  packages[0].collectionInstallSpec.patches['r6/script.reds']='BADDA7AB';
  packages[1].collectionInstallSpec.fileList[0].md5='d'.repeat(32);
  const binding={requestSHA256:'a'.repeat(64)};
  assert.equal(handlers.register(originals[0].selection,binding),'registered');
  assert.equal(handlers.readback(originals[1].selection),'result');
  assert.deepEqual(seen,[
    {selection:originals[0].selection,binding,spec:originals[0].collectionInstallSpec},
    {selection:originals[1].selection,spec:originals[1].collectionInstallSpec},
  ]);
  for (const change of [
    {downloadId:'wrong'}, {nexusFileId:189311}, {nexusModId:1}, {profileId:'wrong'}, {ownerId:'wrong'},
    {unreviewedProperty:true}, {fileName:'twr.zip'}, {md5:'a'.repeat(32)}, {size:12344}, {version:'3.1'},
  ]) {
    const wrong={...originals[0].selection,...change};
    assert.throws(()=>handlers.register(wrong,binding),/TRACKED_PATCHED_HOST_SELECTION_CHANGED/);
    assert.throws(()=>handlers.readback(wrong),/TRACKED_PATCHED_HOST_SELECTION_CHANGED/);
  }
  assert.equal(seen.length,2);
});

test('a duplicate owner cannot select another payload spec',()=>{
  const packages=rows();
  packages[1].selection.ownerId=packages[0].selection.ownerId;
  assert.throws(()=>bindPatchedOwnerHandlers(packages,{register:()=>{},readback:()=>{}}),
    /TRACKED_PATCHED_HOST_HANDLERS/);
});

test('only the dedicated source route accepts its own launch schema',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-patched-host-'));
  const file=path.join(root,'LAUNCH.json');
  t.after(async()=>{ await fs.unlink(file); await fs.rmdir(root); });
  const options={launchFile:file,actual:()=>assert.fail('wrong schema reached the native host'),
    getState:()=>assert.fail('wrong schema read native state'),register:()=>{},readback:()=>{}};
  for(const [schema,wrong] of [
    ['tracked-owner-launch/1',runTrackedPatchedOwnerHost],
    ['tracked-owner-patched-launch/1',runTrackedOwnerHost],
  ]){
    const bytes=JSON.stringify({schema,approved:true,gameId:'cyberpunk2077',appVersion:'2.11.0',
      rows:rows(),deploymentManifestSHA256:'a'.repeat(64)});
    await fs.writeFile(file,bytes);
    await assert.rejects(wrong({...options,launchSHA256:hash(bytes)}),/TRACKED_HOST_LAUNCH_PLAN/);
  }
});

test('a pinned launch with the wrong payload digest cannot publish renderer readiness',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-patched-binding-'));
  const localState=path.join(root,'local-state'), task=path.join(localState,'launch');
  const payloadHome=path.join(localState,'replay'),file=path.join(task,'LAUNCH.json');
  const payloadFile=path.join(payloadHome,'PATCHED-PAYLOAD.json');
  const context={appVersion:'2.11.0',stage:path.join(root,'stage'),game:path.join(root,'game'),
    downloads:path.join(root,'downloads'),userData:path.join(root,'userdata'),resources:path.join(root,'resources')};
  const manifest=path.join(context.game,'vortex.deployment.json');
  const dirs=[localState,task,payloadHome,context.stage,context.game,context.downloads,context.userData,context.resources];
  for(const dir of dirs) await fs.mkdir(dir);
  t.after(async()=>{
    for(const owned of [file,payloadFile,manifest]) await fs.unlink(owned);
    for(const dir of [...dirs].reverse()) await fs.rmdir(dir);
    await fs.rmdir(root);
  });
  const marker='{"files":[]}';
  await fs.writeFile(manifest,marker);
  await fs.writeFile(payloadFile,'{}');
  const filesystemIds={};
  for(const [key,field] of [['game','gamePath'],['stage','stagingPath'],['downloads','downloadPath']]){
    const stat=await fs.stat(context[key],{bigint:true});
    filesystemIds[field]=stat.dev+':'+stat.ino;
  }
  const plan={...context,schema:'tracked-owner-patched-launch/1',approved:true,gameId:'cyberpunk2077',profileId,
    rows:rows(),filesystemIds,deploymentPending:false,deploymentManifestSHA256:hash(marker),
    patchedPayloadFile:payloadFile,patchedPayloadSHA256:'a'.repeat(64)};
  const bytes=JSON.stringify(plan);
  await fs.writeFile(file,bytes);
  const native={settings:{profiles:{activeProfileId:profileId,nextProfileId:profileId},automation:{deploy:false}},
    persistent:{profiles:{[profileId]:{gameId:'cyberpunk2077'}},deployment:{needToDeploy:{}},downloads:{files:{}}},
    session:{collections:{},notifications:{dialogs:[]},base:{activity:{mods:[]},toolsRunning:{}}}};
  await assert.rejects(runTrackedPatchedOwnerHost({launchFile:file,launchSHA256:hash(bytes),actual:()=>context,
    getState:()=>native,register:()=>assert.fail('wrong receipt reached registration'),
    readback:()=>assert.fail('wrong receipt reached readback')}),/TRACKED_PATCHED_BIND_RECEIPT_SHA/);
  assert.deepEqual(await fs.readdir(task),['LAUNCH.json']);
});
