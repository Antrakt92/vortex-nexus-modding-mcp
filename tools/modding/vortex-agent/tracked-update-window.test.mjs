import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {inspectUpdateArchives} from './tracked-update-materials.mjs';
import {reviewOwnerInput} from './owner-review.mjs';
import {patchCase} from './tracked-update-fixture.mjs';
import {prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const member=i=>({path:'r6/scripts/owner'+i+'/main.reds',bytes:4096,sha256:hash('member'+i)});
const profileId='fixture-primary';

function original(i,format='zip',file=member(i)){
  const data={nexusModId:7000+i,nexusFileId:8000+i,version:'2.0.0',archiveSHA256:hash('archive'+i),
    archiveMD5:hash('md5'+i).slice(0,32),archiveBytes:100+i,files:[file]};
  const payloadText=JSON.stringify({packages:[data]});
  return {kind:'original',payloadText,packages:[{format,downloadId:'download-'+i,requestId:'download-request-'+i,
    archiveFilename:'owner-'+i+(format==='rar5'?'.rar':'.zip'),version:data.version,bytes:data.archiveBytes,
    md5:data.archiveMD5,sha256:data.archiveSHA256,modId:data.nexusModId,fileId:data.nexusFileId,
    manifestSHA256:hash(payloadText)}]};
}

function fixture(){
  const patch=patchCase(original(3,'rar5').packages[0],member(3));
  return {schema:'tracked-single-window/1',profileId,sources:[original(1),patch,original(2,'rar5')]};
}

test('one reviewed update keeps plain and patched rows in input order without granting authority',()=>{
  const input=fixture(),copy=structuredClone(input);
  const {windows,report}=prepareTrackedUpdate(input);
  assert.deepEqual(input,copy);
  assert.equal(windows.length,1);
  assert.equal(report.registrationApproved,false);
  assert.equal(report.deployApproved,false);
  assert.equal(report.windows[0].patches,1);
  assert.deepEqual(report.windows[0].inputs,[0,1,2]);
  const [window]=windows;
  const draft=prepareWindowRows(window,{context:{profileId},observedAtUTC:'2026-01-01T10:00:00.000Z',
    deploymentManifestSHA256:hash('manifest'),protectedStateSHA256:hash('before'),
    planned:[1,3,2].map(i=>({ownerId:'owner-'+i,archiveGenerationSHA256:hash('gen'+i)}))});
  assert.equal(draft.approved,false);
  assert.deepEqual(draft.rows.map(r=>[r.selection.nexusFileId,r.format,!!r.collectionInstallSpec]),
    [[8001,'zip',false],[8003,'rar5',true],[8002,'rar5',false]]);
  assert.equal(draft.rows[1].files[0].sha256,hash('target'));
  assert.equal(draft.rows[1].collectionInstallSpec.patches[member(3).path],'AABBCCDD');
  assert.equal(draft.patchedPayloadSHA256,input.sources[1].packages[0].manifestSHA256);
  assert.equal(path.basename(draft.patchedPayloadFile),'PATCHED-PAYLOAD.json');
  assert.equal(draft.updateReviewSHA256,hash(JSON.stringify(input)));
});

test('explicit opt-in, independent inputs and complete disjoint payloads are mandatory',()=>{
  for(const mutate of [
    x=>delete x.schema, x=>x.schema='other', x=>x.renderer='unreviewed',
    x=>x.sources.push(x.sources[0]),x=>x.sources.push(x.sources[1]),
    x=>x.sources[0].payloadText+=' ',x=>x.sources[1].evidenceText+=' ',
    x=>x.sources[1].replayText+=' ',x=>x.sources[1].payloadText+=' ',
    x=>x.sources[0].packages[0].format='rar5',
    x=>x.sources[0].packages[0].archiveFilename='owner-3.zip',
    x=>x.sources[0]=original(1,'zip',member(3)),
    x=>x.sources[0]=original(1,'zip',{...member(1),path:member(3).path+'/mod.reds'}),
    x=>x.sources[0]=original(1,'zip',{...member(1),path:'r6/ScRipts/owner3/data.reds'}),
    x=>x.sources[0]=original(1,'zip',{...member(1),path:'r6/cache/inputContexts.xml'}),
    x=>x.sources[0]=original(1,'zip',{...member(1),path:'setup.exe'}),
    x=>x.sources=Array.from({length:9},(_,i)=>original(i))
  ]){
    const input=fixture();mutate(input);
    assert.throws(()=>prepareTrackedUpdate(input),/TRACKED_/,String(mutate));
  }
});

test('offline CLI and renderer agree about reserved names before any host access',async()=>{
  const run=input=>{
    const bytes=Buffer.from(JSON.stringify(input));
    return reviewOwnerInput(['batch-plan',hash(bytes)],[bytes]);
  };
  const expected=await run(fixture());
  assert.equal(expected.registrationApproved,false);
  assert.equal(expected.windows.length,1);
  for(const name of ['Fomod','vortex_override_instructions.json','FOMOD']){
    const input=fixture();
    input.sources[0].packages[0].archiveFilename=name+'.zip';
    await assert.rejects(run(input),/TRACKED_.*NAME/);
  }
  for(const key of ['profileId','downloadId']){
    const input=fixture();
    (key==='profileId'?input:input.sources[0].packages[0])[key]='Com0';
    await assert.rejects(run(input),/TRACKED_.*NAME/);
  }
});

test('archive inspection snapshots its selection and refuses empty, sparse or redirected inputs',async()=>{
  const window=()=>prepareTrackedUpdate({schema:'tracked-single-window/1',profileId,sources:[original(1)]}).windows[0];
  const w=window(),planned=[{}];
  const review=inspectUpdateArchives(w,path.resolve('missing'),planned);
  w.packages.length=planned.length=0;
  await assert.rejects(review,/TRACKED_UPDATE_(0_.*)?INPUT/);
  await assert.rejects(inspectUpdateArchives(w,path.resolve('missing'),[]),/TRACKED_UPDATE_INPUT/);
  for(const field of ['packages','rows','originals']){
    const bad=window();
    delete bad[field][0];
    await assert.rejects(inspectUpdateArchives(bad,path.resolve('missing'),[{}]),/TRACKED_UPDATE_INPUT/);
  }
  const redirect=window();
  redirect.packages[0].archiveFilename='../owner.zip';
  await assert.rejects(inspectUpdateArchives(redirect,path.resolve('missing'),[{}]),/TRACKED_UPDATE_INPUT/);
  await assert.rejects(inspectUpdateArchives(window(),path.resolve('missing'),Array(1)),/TRACKED_UPDATE_INPUT/);
});
