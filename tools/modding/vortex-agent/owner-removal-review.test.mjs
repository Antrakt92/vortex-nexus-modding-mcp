import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reviewOwnerInput} from './owner-review.mjs';
import lifecycle from './lifecycle-inspection.cjs';
import release from './collection-release-state.cjs';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import {prepareRemovalRehearsal,previewOwnerRemoval} from './owner-removal-review.mjs';

const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const gameId='cyberpunk2077',profileId='active',modId='Original 1.0',downloadId='file-1';
const context={gameId,profileId,gamePath:'F:\\Game',stagingPath:'F:\\Mods',downloadPath:'D:\\Downloads',
  filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'2:4'}};
function fixture(edit=()=>{}){
  const attributes={source:'nexus',downloadGame:gameId,modId:8318,fileId:139622,fileMD5:'d'.repeat(32)};
  const owner={id:modId,state:'installed',type:'',archiveId:downloadId,installationPath:modId,attributes};
  const other={id:'Other',state:'installed',type:'',rules:[]};
  const profiles={active:{id:profileId,gameId,modState:{[modId]:{enabled:false}}},
    backup:{id:'backup',gameId,modState:{Other:{enabled:true}}}};
  const files={[downloadId]:{game:[gameId],state:'finished',size:17102}};
  const mods={[gameId]:{[modId]:owner,Other:other}};
  const automation={deploy:false,install:false,enable:true,start:false,minimized:true};
  edit({owner,other,profiles,files,mods,automation});
  const native={persistent:{profiles,mods,downloads:{files}},settings:{automation}};
  const api={getState:()=>native};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const util={testModReference:(mod,ref)=>mod.id===ref.id};
  const state=release.readCollectionReleaseState(api,selectors,{gameId,profileId});
  return {modId,before:{context,state,stateSHA256:digest(state),deploymentManifestSHA256:digest('manifest'),
    lifecycle:lifecycle.readModLifecycle(api,selectors,util,{modIds:[modId],expectedStateSHA256:digest(state)})},
    archive:{gameId,profileId,downloadId,nexusModId:8318,nexusFileId:139622,size:17102,format:'rar5',
      md5:'d'.repeat(32),trackedMD5Verified:true,sha256:digest('original'),archiveFilesystemId:'2:98',
      archiveSha256Verified:true,archiveGenerationSHA256:digest('generation'),archiveFilenameSHA256:digest('filename'),
      nativeEffects:false,installSupported:false,archivePayloadVerified:false}};
}

test('removal review uses actual release and lifecycle projections and never grants removal',()=>{
  for(const input of [fixture(),fixture(({profiles})=>{delete profiles.active.modState[modId];})]){
    const initial=structuredClone(input);
    const out=previewOwnerRemoval(input);
    assert.deepEqual(input,initial);
    assert.equal(out.status,'review_required');
    for(const k of ['effectsAllowed','nativeEffects','diskDeploymentVerified','removalSupported'])assert.equal(out[k],false);
    assert.equal(out.archiveProofSHA256,digest(input.archive));
    assert.equal(out.downloadId,downloadId);
    assert.equal(Object.hasOwn(out,'plan'),false);
    assert.ok(out.mandatoryChecks.includes('exact_stock_remove_mod_event_only_no_archive_removal'));
  }
});

test('rejects incoming references, shared sources, profile use, ambiguous stages and opaque rules',()=>{
  for(const edit of [
    ({profiles})=>{profiles.active.modState[modId].enabled=true;},
    ({profiles})=>{profiles.backup.modState[modId]={enabled:false};},
    ({profiles})=>{profiles.backup.modState[modId]={enabled:true};},
    ({profiles})=>{profiles.active.pendingRemove=true;},
    ({owner})=>{owner.type='collection';},
    ({owner})=>{owner.attributes.source='local';},
    ({owner})=>{owner.attributes.referenceTags=['member'];},
    ({owner})=>{owner.fileOverrides=['x'];},
    ({owner})=>{owner.installationPath='../Other';},
    ({owner})=>{owner.rules=[{type:'requires',reference:{id:'Other'}}];},
    ({other})=>{other.installationPath=modId.toLowerCase();},
    ({other})=>{other.archiveId=downloadId;},
    ({other,owner})=>{other.attributes=owner.attributes;},
    ({mods})=>{mods.otherGame={x:{archiveId:downloadId}};},
    ({files})=>{files[downloadId].state='started';},
    ({automation})=>{automation.deploy=true;},
    ...[false,true].map(ignored=>({other})=>{other.rules=[{type:'requires',reference:{id:modId},ignored}];}),
    ...[{id:modId},{idHint:modId},{fileMD5:'D'.repeat(32)},{archiveId:downloadId}].map(reference=>
      ({other})=>{other.rules=[{type:'after',reference}];}),
    ({other})=>{other.rules=[{type:'recommends',reference:{id:modId}}];},
  ]) {
    const input=fixture(edit);
    assert.throws(()=>previewOwnerRemoval(input),/OWNER_REMOVAL_/,String(edit));
  }
});

test('invalid or stale joins do not yield a removal review',()=>{
  for(const edit of [
    x=>x.before.stateSHA256=digest('other'),
    x=>x.before.lifecycle.profileId='other',
    x=>x.before.lifecycle.mods[0].profiles=[],
    x=>x.before.lifecycle.mods[0].archiveReferences=[],
    x=>x.before.lifecycle.matcherChecks++,
    x=>x.before.lifecycle.unknownProfileFlagCount++,
    x=>x.before.lifecycle.modCount++,
    x=>x.before.context={...x.before.context,filesystemIds:{...context.filesystemIds,stagingPath:context.filesystemIds.gamePath}},
    x=>x.before.lifecycle.removalSupported=true,
    x=>x.archive.downloadId='other',
    x=>x.archive.installSupported=true,
    x=>x.archive.size=Number.MAX_SAFE_INTEGER,
    x=>x.archive.nexusFileId++,
    x=>x.archive.profileId='other',
    x=>x.archive.trackedMD5Verified=false,
    x=>x.archive.archiveSha256Verified=false,
    x=>x.archive.archiveGenerationSHA256=null,
    x=>x.archive.md5='f'.repeat(32),
    x=>x.archive.archiveFilesystemId='2:0',
    ...['1:2','2:4','999:98','02:98'].map(id=>x=>x.archive.archiveFilesystemId=id),
    ...[['zip',3],['7z',5],['rar4',6],['rar5',7]].map(([format,size])=>x=>Object.assign(x.archive,{format,size})),
  ]) {
    const input=fixture();
    edit(input);
    assert.throws(()=>previewOwnerRemoval(input),/OWNER_REMOVAL_/,String(edit));
  }
});

test('offline removal mode binds strict input bytes and never accepts an apply option',async()=>{
  const input=fixture(),bytes=Buffer.from(JSON.stringify(input));
  const args=['removal',digest(input)];
  assert.deepEqual(await reviewOwnerInput(args,[bytes]),previewOwnerRemoval(input));
  await assert.rejects(reviewOwnerInput([...args,'--apply'],[bytes]),/OWNER_REVIEW_USAGE/);
  await assert.rejects(reviewOwnerInput(args,[bytes,Buffer.from(' ')]),/OWNER_REVIEW_CHANGED/);
});

test('rehearsal preparation binds the disabled record, exact stage inventory and deployed hardlinks',
    {skip:process.platform!=='win32'},t=>{
  const scratch=fileURLToPath(new URL('../../../local-state/',import.meta.url));
  const root=fixtures.fixtureDirectory(t,scratch,'removal-rehearsal-');
  const input=fixture(), c=input.before.context=structuredClone(context);
  for(const name of ['gamePath','stagingPath','downloadPath']) {
    c[name]=path.join(root,name);
    fs.mkdirSync(c[name]);
    const st=fs.statSync(c[name],{bigint:true});
    c.filesystemIds[name]=st.dev+':'+st.ino;
  }
  input.archive.archiveFilesystemId=c.filesystemIds.downloadPath.split(':')[0]+':98';
  const file=path.join(c.stagingPath,modId,'data','file.reds');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'example');
  const active=path.join(c.stagingPath,'Other','other.reds');
  fs.mkdirSync(path.dirname(active));
  fs.writeFileSync(active,'other');
  fs.linkSync(active,path.join(c.gamePath,'other.reds'));
  const manifest={gameId,deploymentMethod:'hardlink_activator',targetPath:c.gamePath,stagingPath:c.stagingPath,
    files:[{relPath:'other.reds',source:'Other',target:''}]};
  fs.writeFileSync(path.join(c.gamePath,'vortex.deployment.json'),JSON.stringify(manifest));
  input.before.deploymentManifestSHA256=digest(manifest);
  const reviewed=previewOwnerRemoval(input);
  const entry={relativePath:'data/file.reds',bytes:7,sha256:createHash('sha256').update('example').digest('hex')};
  const packet=prepareRemovalRehearsal(input,reviewed,[entry]);
  assert.equal(packet.treeSHA256,digest(packet.tree));
  assert.equal(packet.tree.files[0].sha256,entry.sha256);
  assert.equal(packet.removalSupported,false);
  const output=path.join(root,'scratch');
  fs.mkdirSync(output);
  const program=`
import importlib.util,json,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location('rehearsal',sys.argv[1])
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
r._SCRATCH=Path(sys.argv[2])
p=json.loads(sys.stdin.buffer.read())
print(json.dumps(r.rehearse(p['context'],p['modId'],p['tree'],'restore-test')))
`;
  const run=spawnSync('python',['-B','-c',program,
    fileURLToPath(new URL('./owner-restore-rehearsal.py',import.meta.url)),output],
    {encoding:'utf8',input:JSON.stringify(packet),timeout:20000,windowsHide:true});
  assert.equal(run.status,0,run.stderr);
  const proof=JSON.parse(run.stdout);
  assert.equal(proof.byteRehearsalVerified,true);
  assert.equal(proof.contextSHA256,packet.contextSHA256);
  assert.equal(proof.treeSHA256,packet.treeSHA256);
  assert.equal(proof.nativeRestorationVerified,false);
  assert.equal(proof.durabilityVerified,false);
  assert.equal(proof.managedWrites,false);
  assert.equal(proof.removalAuthorized,false);
  const copies=[file,...[proof.keeper,proof.restored].map(r=>path.join(r.path,entry.relativePath))];
  assert.equal(new Set(copies.map(f=>fs.statSync(f,{bigint:true}).ino)).size,3);
  for(const copy of copies) assert.equal(fs.readFileSync(copy,'utf8'),'example');
  for(const bad of [[],[entry,entry],[{...entry,relativePath:'data/File.reds'}],[{...entry,bytes:8}],
    [{...entry,relativePath:'data/test~.reds'}],[{...entry,relativePath:'../file.reds'}],[{...entry,sha256:digest('different')}]]){
    assert.throws(()=>prepareRemovalRehearsal(input,reviewed,bad),/OWNER_REMOVAL_PAYLOAD/);
  }
  assert.throws(()=>prepareRemovalRehearsal(input,{...reviewed,modId:'Other'},[entry]),/REVIEW_CHANGED/);
  fs.writeFileSync(path.join(path.dirname(file),'extra'),'x');
  assert.throws(()=>prepareRemovalRehearsal(input,reviewed,[entry]),/PAYLOAD_CHANGED/);
});
