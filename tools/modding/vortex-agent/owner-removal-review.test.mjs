import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reviewOwnerInput} from './owner-review.mjs';
import lifecycle from './lifecycle-inspection.cjs';
import release from './collection-release-state.cjs';
import fs from 'node:fs';
import {rehearsalFixture} from './owner-restore-fixture.mjs';
import path from 'node:path';
import {prepareRemovalRehearsal,previewOwnerRemoval} from './owner-removal-review.mjs';

const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const gameId='cyberpunk2077',profileId='active',modId='Original 1.0',downloadId='file-1';
const context={gameId,profileId,gamePath:'F:\\Game',stagingPath:'F:\\Mods',downloadPath:'D:\\Downloads',
  filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'2:4'}};
test('ambiguous and damaged persistent keys cannot support restoration',()=>{
  for(const id of [modId+'###other','Other#','Other##','toString','constructor','Damaged\ufffd']) {
    const input=fixture(({mods,other})=>{
      delete mods[gameId].Other;
      mods[gameId][id]={...other,id};
    });
    assert.throws(()=>previewOwnerRemoval(input),/PERSISTENCE_KEY/);
  }
  for(const edit of [
    ({profiles})=>{profiles.backup.modState['missing###flag']={enabled:false};},
    ({profiles})=>{profiles['stale#']={...profiles.backup,id:'stale#'};},
    ({files})=>{files['file###other']={...files[downloadId]};},
  ]) assert.throws(()=>previewOwnerRemoval(fixture(edit)),/PERSISTENCE_KEY/);
  assert.ok(previewOwnerRemoval(fixture(({mods,other})=>{
    mods[gameId]['#pack 1']={...other,id:'#pack 1'};
  })));
});

function fixture(edit=()=>{},targetId=modId){
  const attributes={source:'nexus',downloadGame:gameId,modId:8318,fileId:139622,fileMD5:'d'.repeat(32)};
  const owner={id:targetId,state:'installed',type:'',archiveId:downloadId,installationPath:targetId,attributes};
  const other={id:'Other',state:'installed',type:'',rules:[]};
  const profiles={active:{id:profileId,gameId,modState:{[targetId]:{enabled:false}}},
    backup:{id:'backup',gameId,modState:{Other:{enabled:true}}}};
  const files={[downloadId]:{game:[gameId],state:'finished',size:17102}};
  const mods={[gameId]:{[targetId]:owner,Other:other}};
  const automation={deploy:false,install:false,enable:true,start:false,minimized:true};
  edit({owner,other,profiles,files,mods,automation});
  const native={persistent:{profiles,mods,downloads:{files}},settings:{automation}};
  const api={getState:()=>native};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const util={testModReference:(mod,ref)=>mod.id===ref.id};
  const state=release.readCollectionReleaseState(api,selectors,{gameId,profileId});
  return {modId:targetId,before:{context,state,stateSHA256:digest(state),deploymentManifestSHA256:digest('manifest'),
    lifecycle:lifecycle.readModLifecycle(api,selectors,util,{modIds:[targetId],expectedStateSHA256:digest(state)})},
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

test('the native mod ID must agree with the store key',()=>{
  const input=fixture(({owner})=>{owner.id='Different';});
  assert.throws(()=>previewOwnerRemoval(input),/OWNER_REMOVAL_OWNER/);
});

test('stock refresh aliases include any one character before installing',()=>{
  for(const suffix of ['.installing','Xinstalling','xINSTALLING']){
    const alias=fixture(({other})=>{other.installationPath=modId.toLowerCase()+suffix;});
    assert.throws(()=>previewOwnerRemoval(alias),/STAGE_ALIAS/);
    const pending=fixture(undefined,modId+suffix);
    assert.throws(()=>previewOwnerRemoval(pending),/OWNER_REMOVAL_OWNER/);
  }
  const distinct=fixture(({other})=>{other.installationPath=modId+'XXinstalling';});
  assert.equal(previewOwnerRemoval(distinct).status,'review_required');
});

test('keep the only disabled Nexus rollback when a sibling is enabled in any profile',()=>{
  function variants(profile,extra){
    return fixture(({mods,profiles,files,owner})=>{
      const add=(id,fileId)=>{
        const archiveId='download-'+id;
        files[archiveId]={game:[gameId],state:'finished',size:100};
        mods[gameId][id]={...owner,id,installationPath:id,archiveId,
          attributes:{...owner.attributes,fileId,fileMD5:digest(id).slice(0,32)}};
      };
      add('Current',139623);
      profiles[profile].modState.Current={enabled:true};
      if(extra){
        add('Older',139621);
        extra(mods[gameId].Older,files,profiles,mods[gameId].Current);
      }
    });
  }
  for(const profile of ['active','backup']){
    for(const extra of [undefined,row=>row.attributes.source='local',row=>row.attributes.modId++,
      row=>row.attributes.fileId=139623,row=>row.archiveId='download-Current',
      row=>row.installationPath='Current',row=>row.installationPath='CURRENT',
      (row,files,profiles,current)=>current.installationPath='Older.installing',
      (row,files,profiles,current)=>current.installationPath='OLDERXINSTALLING',
      (row,files)=>files[row.archiveId].state='failed',
      (row,files,profiles)=>profiles.backup.modState.Older={enabled:true}]){
      assert.throws(()=>previewOwnerRemoval(variants(profile,extra)),/OWNER_REMOVAL_ONLY_ROLLBACK/);
    }
    const review=previewOwnerRemoval(variants(profile,()=>{}));
    assert.equal(review.status,'review_required');
    assert.equal(review.removalSupported,false);
    assert.equal(review.effectsAllowed,false);
    assert.ok(review.mandatoryChecks.includes('independently_verify_retained_nexus_rollback'));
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
  const input=fixture();
  input.before.context=structuredClone(context);
  const {file,packet,reviewed,entry,proof,recheck}=rehearsalFixture(t,input);
  assert.equal(packet.treeSHA256,digest(packet.tree));
  assert.equal(packet.tree.files[0].sha256,entry.sha256);
  assert.equal(packet.removalSupported,false);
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
  fs.writeFileSync(copies[1],'changed');
  assert.throws(recheck,/HASH|REOPEN_DRIFT/);
  for(const bad of [[],[entry,entry],[{...entry,relativePath:'data/File.reds'}],[{...entry,bytes:8}],
    [{...entry,relativePath:'data/test~.reds'}],[{...entry,relativePath:'../file.reds'}],[{...entry,sha256:digest('different')}]]){
    assert.throws(()=>prepareRemovalRehearsal(input,reviewed,bad),/OWNER_REMOVAL_PAYLOAD/);
  }
  assert.throws(()=>prepareRemovalRehearsal(input,{...reviewed,modId:'Other'},[entry]),/REVIEW_CHANGED/);
  fs.writeFileSync(path.join(path.dirname(file),'extra'),'x');
  assert.throws(()=>prepareRemovalRehearsal(input,reviewed,[entry]),/PAYLOAD_CHANGED/);
});
