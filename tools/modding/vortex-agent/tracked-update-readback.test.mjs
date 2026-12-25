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
    next.persistent.mods[gameId][ownerId]={state:'installed',id:ownerId,archiveId:downloadId,
      attributes:{source:'nexus',modId:selection.nexusModId,fileId:selection.nexusFileId,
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
