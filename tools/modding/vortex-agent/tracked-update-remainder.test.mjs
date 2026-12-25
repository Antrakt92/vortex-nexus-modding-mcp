import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {patchCase} from './tracked-update-fixture.mjs';
import {prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';
import {prepareTrackedUpdateRemainder,prepareConfirmedRemainder} from './tracked-update-remainder.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const member=(id,name='main')=>({path:'r6/scripts/owner'+id+'/'+name+'.reds',
  bytes:2000+id,sha256:hash('member-'+id+name)});
const download=id=>'download-'+id;
const released=(...ids)=>ids.map(download);
const noEffects={approved:false,nativeEffects:false,retryAllowed:false};

function original(...ids){
  const packages=ids.map(id=>({nexusModId:300+id,nexusFileId:400+id,archiveBytes:1000+id,
    version:'1.0',archiveSHA256:hash('archive-'+id),archiveMD5:hash('md5-'+id).slice(0,32),files:[member(id)]}));
  const payloadText=JSON.stringify({packages},null,2)+'\n';
  return {kind:'original',payloadText,packages:packages.map((p,i)=>({
    modId:p.nexusModId,fileId:p.nexusFileId,version:p.version,sha256:p.archiveSHA256,md5:p.archiveMD5,
    bytes:p.archiveBytes,format:ids[i]%2?'zip':'rar5',archiveFilename:'owner-'+ids[i]+(ids[i]%2?'.zip':'.rar'),
    manifestSHA256:hash(payloadText),requestId:'download-original-'+ids[i],downloadId:download(ids[i])}))};
}

// Model a new compiler task. Each package has one unchanged file and one
// patched file. Reseal all three documents even in semantic drift cases.
function patched(ids,task,edit=()=>{}){
  const inputs=ids.map(id=>patchCase(original(id).packages[0],member(id),{
    other:[member(id,'base')],targetSHA:hash('post-'+id),
    fileList:[member(id,'base'),member(id)].map(f=>({path:f.path,md5:hash(f.path).slice(0,32)})),
  },({delta})=>{delta.assetPath='patches/'+id+'.diff';}));
  const collect=field=>inputs.map(input=>JSON.parse(input[field]));
  const reviews=collect('evidenceText'),receipts=collect('replayText'),manifests=collect('payloadText');
  const review={...reviews[0],packages:reviews.map(r=>r.packages[0])};
  const replay={...receipts[0],operations:receipts.map((r,i)=>({
    ...r.operations[0],id:'p'+i+'-1',output:'p'+i+'-1.patched'}))};
  const payload={...manifests[0],packages:manifests.map((m,i)=>{
    const p=m.packages[0];
    return {...p,sourceRoot:path.resolve(p.sourceRoot,'../..',task,'payload-'+i)};
  })};
  edit({review,replay,payload});
  const operations=replay.operations.map(({id,original,patch,postimage},i)=>({
    id,action:'apply',
    original:{path:'original-'+i+'/member-0001',sha256:original.sha256,crc32:original.crc32},
    patch:{path:'original-'+i+'/'+id+'.diff',sha256:patch.sha256},
    target:{sha256:postimage.sha256,bytes:postimage.bytes},
  }));
  replay.planSHA256=hash(JSON.stringify({schema:'collection-hdiff-plan/1',output:'replay',operations})+'\n');
  const replayText=JSON.stringify(replay)+'\n',evidenceText=JSON.stringify(review)+'\n';
  payload.nativeReplaySHA256=hash(replayText);
  payload.evidenceSHA256=hash(evidenceText);
  const payloadText=JSON.stringify(payload)+'\n';
  return {kind:'patched',packages:inputs.map(x=>({...x.packages[0],manifestSHA256:hash(payloadText)})),
    payloadText,evidenceText,replayText};
}

const batch=(...sources)=>({schema:'tracked-single-window/1',profileId:'fixture',sources});
const fixture=()=>batch(original(1,2),patched([3,4,5],'first-task'),original(6,7));
const documents=({payloadText,replayText,evidenceText})=>({payloadText,replayText,evidenceText});
const plan=input=>prepareTrackedUpdate(input).windows[0];

test('all non-empty proper prefixes preserve order, download receipts, original and final trees',()=>{
  const input=fixture(),before=structuredClone(input),parent=plan(input);
  for(let n=1;n<parent.rows.length;n++){
    const completed=parent.packages.slice(0,n).map(p=>p.downloadId);
    const recompiled=n===3||n===4?documents(patched(n===3?[4,5]:[5],'next-task')):undefined;
    const result=prepareTrackedUpdateRemainder(input,{released:completed,recompiled});
    assert.deepEqual(prepareConfirmedRemainder(input,completed,recompiled),result);
    assert.deepEqual(result,{status:'review_required',input:result.input,...noEffects});
    const child=plan(result.input);
    assert.equal(result.input.profileId,input.profileId);
    assert.deepEqual(child.rows,parent.rows.slice(n));
    assert.deepEqual(child.originals,parent.originals.slice(n));
    const identity=({manifestSHA256,...p})=>p;
    assert.deepEqual(child.packages.map(identity),parent.packages.slice(n).map(identity));
    if(n<=2)assert.deepEqual(result.input.sources.at(-2),input.sources[1]);
    if(n<=5)assert.deepEqual(result.input.sources.at(-1),input.sources[2]);
    if(n===1)assert.notEqual(child.packages[0].manifestSHA256,parent.packages[1].manifestSHA256);
    result.input.sources.at(-1).packages[0].requestId='changed-after-return';
    assert.deepEqual(input,before);
  }
});

test('cutting the patch group requires a separate compiler result, never a partial replay',()=>{
  const input=fixture();
  for(const [done,pending] of [[[1,2,3],[4,5]],[[1,2,3,4],[5]]]){
    assert.deepEqual(prepareTrackedUpdateRemainder(input,{released:released(...done)}),{
      status:'recompile_required',patchDownloadIds:released(...pending),...noEffects});
  }
  const options={released:released(1,2,3),recompiled:documents(patched([4,5],'second-task'))};
  const child=prepareTrackedUpdateRemainder(input,options);
  const next=prepareTrackedUpdateRemainder(child.input,{released:released(4),
    recompiled:documents(patched([5],'third-task'))});
  assert.deepEqual(plan(next.input).rows,plan(input).rows.slice(4));
});

test('a single patched RAR5 keeps its original download receipt but gets a fresh registration hash',()=>{
  const input=batch(patched([3,4],'first-task'));
  const parent=plan(input);
  const child=prepareTrackedUpdateRemainder(input,{released:released(3),
    recompiled:documents(patched([4],'second-task'))});
  const draft=(group,baseline)=>prepareWindowRows(group,{
    context:{profileId:input.profileId},observedAtUTC:'2026-01-01T10:00:00.000Z',
    deploymentManifestSHA256:hash('deployment'),protectedStateSHA256:hash(baseline),
    planned:group.packages.map(p=>({ownerId:p.archiveFilename.slice(0,-4),archiveGenerationSHA256:hash(p.downloadId)})),
  });
  const old=draft(parent,'before'),fresh=draft(plan(child.input),'settled');
  assert.equal(fresh.packages[0].requestId,old.packages[1].requestId);
  assert.equal(fresh.rows[0].format,'rar5');
  assert.equal(fresh.rows[0].archiveGenerationSHA256,old.rows[1].archiveGenerationSHA256);
  assert.deepEqual(fresh.rows[0].collectionInstallSpec,old.rows[1].collectionInstallSpec);
  assert.notEqual(fresh.rows[0].requestSHA256,old.rows[1].requestSHA256);
  assert.notEqual(fresh.updateReviewSHA256,old.updateReviewSHA256);
  assert.equal(fresh.approved,false);
});

test('requires a dense exact download prefix and original request identities, never a count',()=>{
  const input=fixture();
  for(const value of [0,1,[],Array(1),[...released(1),,download(3)],['DOWNLOAD-1'],['download-original-1'],
    released(1,3),released(2,1),released(1,1),released(1,2,3,4,5,6,7),released(1,2,3,4,5,6,7,8)]){
    assert.throws(()=>prepareTrackedUpdateRemainder(input,{released:value}),/REMAINDER_PREFIX/);
    assert.throws(()=>prepareConfirmedRemainder(input,value),/REMAINDER_PREFIX/);
  }
  for(const extra of [{approved:true},{requestIds:['substitute']},{count:1},{recompiled:null},
    {recompiled:documents(input.sources[1])}]){
    assert.throws(()=>prepareTrackedUpdateRemainder(input,{released:released(1),...extra}),/REMAINDER_/);
  }
  const bad=structuredClone(input);
  bad.sources[2].packages[1].requestId=bad.sources[0].packages[0].requestId.toUpperCase();
  assert.throws(()=>prepareTrackedUpdateRemainder(bad,{released:released(1)}),/DUPLICATE/);
  assert.throws(()=>prepareTrackedUpdateRemainder({...input,schema:undefined},{released:released(1)}));
});

test('rejects recompiled documents for another scope, stale task, alias or malformed receipt',()=>{
  const input=fixture(),fresh=documents(patched([4,5],'second-task'));
  for(const supplied of [
    documents(input.sources[1]),documents(patched([4,5],'first-task')),documents(patched([4,5],'FIRST-TASK')),
    documents(patched([5,4],'second-task')),documents(patched([4],'second-task')),
    {...fresh,approved:true},{...fresh,replayText:fresh.replayText+' '},{...fresh,payloadText:'{'},null,
  ]){
    assert.throws(()=>prepareTrackedUpdateRemainder(input,{released:released(1,2,3),recompiled:supplied}),/TRACKED_|STRICT_JSON/);
  }
});

test('rejects independently valid recompilations that change protected evidence or replay pins',()=>{
  const input=fixture();
  for(const mutate of [
    ({review})=>review.reviewSHA256=hash('other-review'),
    ({payload})=>payload.patchArchiveSHA256=hash('other-bundle'),
    ({review})=>review.packages[0].binaryPatches[0].nativeReplayReportSHA256=hash('other-prior'),
    ({review})=>review.packages[0].binaryPatches[0].assetPath='patches/substitute.diff',
    ({review,replay})=>review.packages[0].binaryPatches[0].assetSHA256=replay.operations[0].patch.sha256=hash('other-diff'),
    ({replay})=>replay.operations[1].patch.bytes++,
    ({replay})=>replay.operations[0].postimage.crc32='1234ABCD',
    ({review,replay,payload})=>{
      review.packages[0].originalAndFinalFullTree[1].expectedSHA256=review.packages[0].binaryPatches[0].targetSHA256=
        replay.operations[0].postimage.sha256=payload.packages[0].files[1].sha256=hash('other-post');
    },
    ({review,replay})=>{
      review.packages[1].originalAndFinalFullTree[1].originalSHA256=review.packages[1].binaryPatches[0].originalSHA256=
        replay.operations[1].original.sha256=hash('other-original');
    },
    ({review,replay,payload})=>{
      const p=review.packages[0],delta=p.binaryPatches[0];
      delta.originalCRC32=replay.operations[0].original.crc32=p.collectionInstallSpec.patches[delta.destination]=
        payload.packages[0].collectionInstallSpec.patches[delta.destination]='1234ABCD';
    },
    ({review,payload})=>{
      for(const doc of [review,payload])doc.packages[1].collectionInstallSpec.fileList.reverse();
    },
  ]){
    const fresh=patched([4,5],'second-task',mutate);
    assert.doesNotThrow(()=>plan(batch(fresh)),String(mutate));
    assert.throws(()=>prepareTrackedUpdateRemainder(input,{released:released(1,2,3),recompiled:documents(fresh)}),
      /REMAINDER_/,String(mutate));
  }
});

test('a bad parent is rejected even when the changed source was fully released',()=>{
  const input=fixture();
  input.sources[0].payloadText+=' ';
  assert.throws(()=>prepareTrackedUpdateRemainder(input,{released:released(1,2,3)}),/MANIFEST_PIN/);
});
