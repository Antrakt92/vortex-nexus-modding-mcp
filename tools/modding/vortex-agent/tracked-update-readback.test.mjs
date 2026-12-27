import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {updateRequestSHA256,updateSchema} from './tracked-update-212.mjs';
import {updateCatalogSHA256,updateHandlers} from './tracked-update-host.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const gameId='cyberpunk2077',profileId='primary';

function fixture({rejected=-1,status='conflict',refused=-1,nearLimit=false,missingMarker=-1}={}){
  const files={},reads=[],previews=[],writes=[];
  const state={settings:{profiles:{activeProfileId:profileId,nextProfileId:profileId},
    automation:{deploy:false,install:false,enable:false,start:false,minimized:false}},persistent:{
    profiles:{[profileId]:{gameId,modState:{old:{enabled:true}}}},downloads:{files},
    mods:{[gameId]:{old:{state:'installed',archiveId:'previous'}}},
  }};
  const plan={schema:updateSchema,approved:true,exclusiveWindow:true,appVersion:'2.12.0',gameId,profileId,
    patchedPayloadFile:path.resolve('fixture','PATCHED-PAYLOAD.json'),patchedPayloadSHA256:hash('payload'),
    deploymentManifestSHA256:hash('deploy'),updateReviewSHA256:hash('review')};
  plan.rows=['zip','rar5','rar5'].map((format,i)=>{
    const ownerId='new-'+i,downloadId='archive-'+i,fileName=ownerId+(format==='zip'?'.zip':'.rar');
    const selection={profileId,ownerId,downloadId,fileName,nexusModId:400+i,nexusFileId:500+i,
      size:100+i,md5:hash(downloadId).slice(0,32),version:'2.0',installTime:'2026-02-01T00:00:00.000Z'};
    files[downloadId]={game:[gameId],state:'finished',fileMD5:selection.md5,localPath:fileName,size:selection.size};
    const member='r6/scripts/'+ownerId+'/mod.reds';
    const row={selection,archiveSHA256:hash(fileName),archiveGenerationSHA256:hash(ownerId),
      format,files:[{path:member,bytes:15,sha256:hash(member)}]};
    if(i===1)row.collectionInstallSpec={patches:{[member]:'AABBCCDD'},fileList:[]};
    return row;
  });
  if(nearLimit){
    // Leave room for one more projected owner, but not the whole batch.
    const tags=Array(8192).fill('t'.repeat(250));
    state.persistent.mods[gameId].old.attributes={referenceTags:tags};
    const projection=readCollectionReleaseState({getState:()=>state},
      {activeGameId:()=>gameId,activeProfileId:()=>profileId},plan);
    tags.push('t'.repeat(2*1024**2-Buffer.byteLength(JSON.stringify(projection))-800));
  }
  plan.updateBaselineSHA256=updateCatalogSHA256(state,plan);
  for(const row of plan.rows)row.requestSHA256=updateRequestSHA256(row,plan.updateReviewSHA256,
    plan.updateBaselineSHA256,plan.deploymentManifestSHA256);
  function apply(before,selection,spec){
    const {ownerId,downloadId}=selection;
    const next=structuredClone(before);
    next.persistent.mods[gameId][ownerId]={state:'installed',id:ownerId,archiveId:downloadId,type:'',installationPath:ownerId,
      attributes:{name:ownerId,fileName:selection.fileName,fileSize:selection.size,installTime:selection.installTime,
        source:'nexus',modId:selection.nexusModId,fileId:selection.nexusFileId,
        fileMD5:selection.md5,version:selection.version,downloadGame:gameId,...spec}};
    next.persistent.downloads.files[downloadId].installed={gameId,modId:ownerId};
    return next;
  }
  const bind=()=>updateHandlers(plan,{
    getState:()=>state,
    preview(before,selection,spec){
      previews.push([selection,spec,Object.keys(before.persistent.mods[gameId])]);
      return selection.ownerId==='new-'+refused?before:apply(before,selection,spec);
    },
    readback(selection,spec){
      reads.push([selection,spec]);
      if(selection.ownerId==='new-'+rejected)return {status};
      return {status:state.persistent.mods[gameId][selection.ownerId]?'registered-disabled':'absent'};
    },
    register(selection,_binding,spec){
      writes.push([selection,spec]);
      state.persistent=apply(state,selection,spec).persistent;
      if(selection.ownerId==='new-'+missingMarker)delete state.persistent.downloads.files[selection.downloadId].installed;
      return {disabled:true,protectedStateUnchanged:true,archiveMarkerMatched:true};
    },
  });
  return {state,plan,reads,previews,writes,bind};
}

const nexusMetadata=()=>({allowRating:true,author:'Fixture',category:12,description:'Full description',
  endorsed:'Undecided',pictureUrl:'https://example.invalid/fixture.png',shortDescription:'Short'});

function stepThrough(f){
  const handlers=f.bind();
  const row=i=>f.plan.rows[i];
  const pre=i=>assert.equal(handlers.readback(row(i).selection).status,'absent');
  const register=i=>handlers.register(row(i).selection,{requestSHA256:row(i).requestSHA256});
  const confirm=i=>assert.equal(handlers.readback(row(i).selection).status,'registered-disabled');
  const owner=i=>f.state.persistent.mods[gameId][row(i).selection.ownerId];
  const enrich=i=>Object.assign(owner(i).attributes,nexusMetadata());
  return {pre,register,confirm,owner,enrich,step(i){pre(i);register(i);confirm(i);}};
}

test('one stock metadata pass can land between confirmed commands, including a patched owner',()=>{
  for(const grouped of [false,true]){
    const f=fixture(),s=stepThrough(f);
    s.step(0);
    if(!grouped)s.enrich(0);
    s.step(1);
    if(grouped)s.enrich(0);
    s.enrich(1);
    const before=structuredClone(f.state.persistent.mods[gameId]);
    s.step(2);
    assert.equal(f.writes.length,3);
    for(const [id,mod] of Object.entries(before))assert.deepEqual(f.state.persistent.mods[gameId][id],mod);
  }
});

test('metadata cannot cover other changes, incomplete keys or another owner',()=>{
  for(const change of [
    (s,p)=>{p.profiles[profileId].modState.old.enabled=false;},
    (s,p)=>{p.downloads.files['archive-1'].size++;},
    (s,p)=>{p.mods[gameId].old.attributes=nexusMetadata();},
    s=>{s.owner(0).attributes.fileMD5='0'.repeat(32);},
    s=>{s.owner(0).attributes.installTime='2026-03-01T00:00:00.000Z';},
    s=>{s.owner(0).attributes.fileName='different.zip';},
    s=>{s.owner(0).attributes.endorsed='pending';},
    s=>{s.owner(0).rules=[];},s=>{s.owner(0).attributes.newestVersion='3';},
    s=>{delete s.owner(0).attributes.endorsed;},s=>{s.owner(0).attributes.category={};},
    s=>{s.owner(0).attributes.allowRating=1;},s=>{s.owner(0).attributes.pictureUrl=[];},
    s=>{s.owner(0).attributes.description='x'.repeat(1048577);},
  ]){
    const f=fixture(),s=stepThrough(f);
    s.step(0);s.enrich(0);change(s,f.state.persistent);
    assert.throws(()=>s.pre(1),/TRACKED_UPDATE_CATALOG_CHANGED/);
    assert.equal(f.writes.length,1);
  }
});

test('no addition during CAS, no second revision or disappearance after admission',()=>{
  for(const phase of ['before-confirm','at-register','changed','removed','patched']){
    const f=fixture(),s=stepThrough(f);
    s.pre(0);s.register(0);
    if(phase==='before-confirm'){
      s.enrich(0);
      assert.throws(()=>s.confirm(0),/TRACKED_UPDATE_CATALOG_CHANGED/);
      continue;
    }
    s.confirm(0);
    if(phase==='at-register'){
      s.pre(1);s.enrich(0);
      assert.throws(()=>s.register(1),/TRACKED_UPDATE_CATALOG_CHANGED/);
      continue;
    }
    s.enrich(0);s.step(1);
    if(phase==='removed')for(const key of Object.keys(nexusMetadata()))delete s.owner(0).attributes[key];
    if(phase==='changed')s.owner(0).attributes.author='Edited';
    s.enrich(1);
    if(phase==='patched')s.owner(1).attributes.fileList=[{file:'unknown'}];
    assert.throws(()=>s.pre(2),/TRACKED_UPDATE_CATALOG_CHANGED/);
    assert.equal(f.writes.length,2);
  }
});

test('update refuses a later conflicting or already registered owner before the mailbox can open',()=>{
  for(const [index,status] of [[1,'conflict'],[2,'conflict'],[2,'registered-disabled']]){
    const {plan,reads,writes,bind}=fixture({rejected:index,status});
    assert.throws(bind,/^Error: TRACKED_UPDATE_NOT_FRESH$/);
    assert.deepEqual(reads,plan.rows.slice(0,index+1).map(r=>[r.selection,r.collectionInstallSpec]));
    assert.deepEqual(writes,[]);
  }
});

test('update refuses non-leaf owners and excessive retained handles before any native lookup',()=>{
  for(const reason of ['SELECTION','HANDLE_LIMIT']){
    const {plan,reads,writes,bind}=fixture();
    const row=plan.rows.at(-1);
    if(reason==='SELECTION'){
      row.selection.ownerId='subdir/new-2';
      row.selection.fileName=row.selection.ownerId+'.rar';
    }else{
      // 29 unique parent directories per file, plus two handles per file.
      row.files=Array.from({length:600},(_,i)=>({...row.files[0],
        path:'r6/scripts/dir'+i+'/'+'f/'.repeat(28)+'mod.reds'}));
    }
    delete row.requestSHA256;
    row.requestSHA256=updateRequestSHA256(row,plan.updateReviewSHA256,
      plan.updateBaselineSHA256,plan.deploymentManifestSHA256);
    assert.throws(bind,{message:'TRACKED_UPDATE_'+reason});
    assert.deepEqual(reads,[]);
    assert.deepEqual(writes,[]);
  }
});

test('update previews the cumulative native result and refuses a final no-op before dispatch',()=>{
  const {plan,state,previews,writes,bind}=fixture({refused:2});
  const original=structuredClone(state);
  assert.throws(bind,/^Error: TRACKED_UPDATE_PREVIEW_REFUSED$/);
  assert.deepEqual(previews,plan.rows.map((r,i)=>[r.selection,r.collectionInstallSpec,
    ['old','new-0','new-1'].slice(0,i+1)]));
  assert.deepEqual(state,original);
  assert.deepEqual(writes,[]);
});

test('the entire predicted catalog must fit the release reader before any owner is registered',()=>{
  const {state,plan,previews,writes,bind}=fixture({nearLimit:true});
  assert.throws(bind,/COLLECTION_RELEASE_STATE_LIMIT/);
  assert.ok(previews.length>=2);
  assert.equal(updateCatalogSHA256(state,plan),plan.updateBaselineSHA256);
  assert.deepEqual(writes,[]);
});

test('update checks every native selection with its own patch scope and still checks the catalog at use',()=>{
  const {state,plan,reads,writes,bind}=fixture();
  const handlers=bind();
  assert.deepEqual(reads,plan.rows.map(r=>[r.selection,r.collectionInstallSpec]));
  const {selection,requestSHA256}=plan.rows[0];
  assert.equal(handlers.readback(selection).status,'absent');
  assert.equal(reads.length,4);
  state.persistent.profiles[profileId].modState.old.enabled=false;
  assert.throws(()=>handlers.register(selection,{requestSHA256}),/TRACKED_UPDATE_CATALOG_CHANGED/);
  assert.deepEqual(writes,[]);
});

test('only the predicted next registration advances the catalog and a missing marker stops the batch',()=>{
  for(const diverge of [false,true]){
    const {plan,bind,writes}=fixture({missingMarker:diverge?1:-1});
    const handlers=bind();
    assert.deepEqual(writes,[]);
    const apply=i=>handlers.register(plan.rows[i].selection,{requestSHA256:plan.rows[i].requestSHA256,
      operationId:'op_'+hash('operation-'+i).slice(0,32),heldReceiptSHA256:hash('held-'+i)});
    assert.throws(()=>apply(1),/TRACKED_UPDATE_ORDER/);
    apply(0);
    if(diverge){
      assert.throws(()=>apply(1),/TRACKED_UPDATE_CATALOG_CHANGED/);
      assert.throws(()=>apply(2),/TRACKED_UPDATE_(?:ORDER|CATALOG_CHANGED)/);
    }else{
      apply(1);
      apply(2);
      for(const row of plan.rows)assert.equal(handlers.readback(row.selection).status,'registered-disabled');
    }
    assert.deepEqual(writes,plan.rows.slice(0,diverge?2:3).map(r=>[r.selection,r.collectionInstallSpec]));
  }
});
