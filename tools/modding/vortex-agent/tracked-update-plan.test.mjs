import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {jinguji,patchCase} from './tracked-update-fixture.mjs';
import {prepareTrackedUpdate,inspectPreparedWindow} from './tracked-update-plan.mjs';
import {reviewOwnerInput} from './owner-review.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
const profileId='profile';
const makeInput=(...sources)=>({profileId,sources});
test('single-window reviews bind the catalog budget to a specific renderer',async()=>{
  const source={...zip([1]),kind:'original'};
  const pins=[
    ['tracked-single-window/1','243ee53b762b8b372003561dd776c91b83d192aacc7060cc7eaa8f295cc86550'],
    ['tracked-single-window/2','0e6245b802a6610065b8b54c1943871ae7632ba30f7ddcb1b655a8b413d7a5ea'],
    ['tracked-single-window/3','39ed0971b243a7f1ba9954580a4f21cd44b9b0f35ddc14b82361f4372d7cf791'],
    ['tracked-single-window/4','3302bb953fea9439087b4434aa888d34f31cdc2a864480e8fa7f25a868489274'],
  ];
  const digests=new Set();
  for(const [schema,pin] of pins){
    const input={schema,...makeInput(source)},bytes=Buffer.from(JSON.stringify(input));
    const {report,windows:[window]}=prepareTrackedUpdate(input);
    assert.equal(window.candidateAsarSHA256,pin);
    assert.equal(window.payloadSHA256,hash(bytes));
    digests.add(window.payloadSHA256);
    assert.deepEqual(await reviewOwnerInput(['batch-plan',hash(bytes)],[bytes]),report);
  }
  assert.equal(digests.size,pins.length);
  for(const schema of ['tracked-single-window/5','constructor',['tracked-single-window/2'],null])
    assert.throws(()=>prepareTrackedUpdate({schema,...makeInput(source)}),/UPDATE_SCOPE/);
});
function zip(ids,destination){
  const payloads=ids.map(i=>({nexusModId:100+i,nexusFileId:200+i,archiveSHA256:hash('archive'+i),
    archiveBytes:1024,archiveMD5:hash('md5'+i).slice(0,32),version:'1',
    files:[{path:destination??'r6/scripts/script'+i+'.reds',bytes:501,sha256:hash('file'+i)}]}));
  const payloadText=JSON.stringify({packages:payloads},null,2);
  return {kind:'zip',payloadText,packages:payloads.map(p=>({modId:p.nexusModId,fileId:p.nexusFileId,
    downloadId:'download-'+p.nexusFileId,archiveFilename:'owner-'+p.nexusFileId+'.zip',format:'zip',version:'1',
    sha256:p.archiveSHA256,md5:p.archiveMD5,bytes:p.archiveBytes,manifestSHA256:hash(payloadText),
    requestId:'request-'+p.nexusFileId}))};
}
function patch(edit){
  const {packages:[p],payloadText}=zip([99]);
  p.archiveFilename='patch.rar';
  p.format='rar5';
  return patchCase(p,JSON.parse(payloadText).packages[0].files[0],undefined,edit);
}

test('repack verified ZIP inputs in original order with new byte pins and no launch',async()=>{
  const input=makeInput(zip([1,2]),zip([3]),zip([4,5,6,7,8]),zip([9]));
  const copy=structuredClone(input);
  const {windows,report}=prepareTrackedUpdate(input);
  assert.deepEqual(input,copy);
  assert.equal(report.status,'review_required');
  assert.equal(report.registrationApproved,false);
  assert.equal(report.deployApproved,false);
  assert.deepEqual(report.windows.map(w=>w.archives),[8,1]);
  assert.equal(report.coalescedSources,2);
  assert.deepEqual(windows[0].packages.map(p=>p.fileId),[201,202,203,204,205,206,207,208]);
  assert(windows[0].packages.every(p=>p.manifestSHA256===hash(windows[0].payloadText)));
  assert.equal(windows[1].payloadText,input.sources[3].payloadText);
  const bytes=Buffer.from(JSON.stringify(input));
  assert.deepEqual(await reviewOwnerInput(['batch-plan',hash(bytes)],[bytes]),report);
  assert(!JSON.stringify(report).includes('.zip'));
});

test('reject corruption, cross-group aliases, duplicate request and protected profile before any read',async()=>{
  for(const [edit,code] of [
    [a=>a.sources[1].payloadText+=' ',/MANIFEST_PIN/],
    [a=>a.sources[1].packages[0].sha256=hash('tampered'),/ZIP_ROW/],
    [a=>a.sources[1].packages[0].archiveFilename='OWNER-201.zip',/BATCH_DUPLICATE/],
    [a=>a.sources[1].packages[0].downloadId='DOWNLOAD-201',/BATCH_DUPLICATE/],
    [a=>a.sources[1].packages[0].downloadId='OWNER-201',/BATCH_DUPLICATE/],
    [a=>a.sources[1].packages[0].archiveFilename='Download-201.zip',/BATCH_DUPLICATE/],
    [a=>a.sources[1].packages[0].requestId='request-201',/BATCH_DUPLICATE/],
    [a=>a.sources[1].packages[0].requestId='REQUEST-201',/BATCH_DUPLICATE/],
    [a=>a.profileId='__proto__',/WINDOW_REVIEW_INPUT/],
    [a=>a.sources[1].kind='patched',/BATCH_FIELDS/],
  ]){
    const input=makeInput(zip([1]),zip([2]));
    edit(input);
    await assert.rejects(inspectPreparedWindow(input,0,()=>assert.fail('read before validation')),code);
  }
  await assert.rejects(inspectPreparedWindow(makeInput(zip([1])),0,()=>({profileId:'changed',gameId:'cyberpunk2077'})),
    /WINDOW_PROFILE_CHANGED/);
});

test('unqualified patched row blocks the whole pass and keeps compatible groups separate',async()=>{
  const input=makeInput(zip([1]),patch(),zip([2]));
  const {report}=prepareTrackedUpdate(input);
  assert.equal(report.status,'held');
  assert.equal(report.unsupportedWindows,1);
  assert.equal(report.windows[1].patches,1);
  assert.deepEqual(report.windows.map(w=>w.kind),['plain-zip','patched','plain-zip']);
  await assert.rejects(inspectPreparedWindow(input,0,()=>assert.fail('no partial start')),/BATCH_WINDOW_HELD/);
  const clash=prepareTrackedUpdate(makeInput(zip([1]),zip([2],'R6/Scripts/Script1.reds')));
  assert.equal(clash.report.status,'held');
  assert.equal(clash.report.overlappingDestinations,1);
});

test('revalidate original, CRC, diff, replay, postimage and native spec even when documents are re-pinned',()=>{
  for(const [edit,code] of [
    [({delta})=>delta.originalSHA256=hash('other'),/DELTA_TREE/],
    [({op})=>op.original.crc32='00000000',/PATCH_REPLAY/],
    [({op})=>op.patch.sha256=hash('other'),/PATCH_REPLAY/],
    [({op})=>op.patch.bytes=512,/PATCH_REPLAY/],
    [({op})=>op.replaySHA256Matched=false,/PATCH_REPLAY/],
    [({replay})=>replay.operations.push(replay.operations[0]),/REPLAY_COUNT/],
    [({replay})=>replay.planSHA256=hash('other'),/REPLAY_PLAN/],
    [({replay})=>replay.wasmSHA256=hash('other'),/BATCH_REPLAY/],
    [({pkg})=>pkg.files[0].sha256=hash('other'),/PATCH_MEMBER/],
    [({pkg})=>pkg.collectionInstallSpec.fileList.push({}),/PATCH_SOURCE/],
  ])assert.throws(()=>prepareTrackedUpdate(makeInput(patch(edit))),code);
});

test('the exact qualified singleton stays isolated even next to ZIP sources',()=>{
  const rar=jinguji();
  const {report}=prepareTrackedUpdate(makeInput(zip([1]),rar,zip([2])));
  assert.deepEqual(report.windows.map(w=>w.kind),['plain-zip','jinguji-rar5','plain-zip']);
  assert.equal(report.windows[1].stagedFiles,2);
  rar.packages[0].bytes++;
  assert.throws(()=>prepareTrackedUpdate(makeInput(rar)),/RAR5_NOT_REVIEWED/);
});

test('refuse a staged file colliding with an ancestor on a different row or window',()=>{
  const a=zip([1],'r6/scripts/one.reds'),b=zip([2],'R6/Scripts/one.reds/other.reds');
  for(const rows of [[a,b],[b,a],[b,patch(),a]]){
    const {report}=prepareTrackedUpdate(makeInput(...rows));
    assert.equal(report.status,'held');
    assert.equal(report.overlappingDestinations,1);
  }
  const input=zip([1,2]);
  input.packages[1].requestId=input.packages[0].requestId.toUpperCase();
  assert.throws(()=>prepareTrackedUpdate(makeInput(input)),/WINDOW_DUPLICATE/);
});

test('every combined window accounts for the complete draft before any host call',async()=>{
  const large=Array.from({length:8},(_,i)=>{
    const source=zip([i]);
    const doc=JSON.parse(source.payloadText);
    const item=doc.packages[0],p=source.packages[0];
    item.archiveBytes=p.bytes=1048576;
    item.files=Array.from({length:1939+(i<2?1:0)},(_,j)=>({
      path:'r6/scripts/ownerfolderx'+i+'/m'+String(j).padStart(4,'0')+'.reds',
      bytes:501,sha256:hash('member'+j)}));
    source.payloadText=JSON.stringify(doc);
    p.manifestSHA256=hash(source.payloadText);
    return source;
  });
  // 15,502 members fit as rows alone, but even the minimum launch JSON
  // would exceed 2 MiB. Keep space for the controller's enclosing fields.
  const tight=large.map((source,i)=>{
    const doc=JSON.parse(source.payloadText);
    doc.packages[0].files.length=i<6?1938:1937;
    const payloadText=JSON.stringify(doc);
    return {...source,payloadText,packages:source.packages.map(p=>({...p,manifestSHA256:hash(payloadText)}))};
  });
  assert.deepEqual(prepareTrackedUpdate(makeInput(...tight)).report.windows.map(w=>w.archives),[7,1]);
  const first=zip([21,22,23,24,25,26,27,28]);
  const {report,windows}=prepareTrackedUpdate(makeInput(first,...large));
  assert.deepEqual(report.windows.map(w=>w.archives),[8,7,1]);
  assert.equal(windows[2].payloadText,large.at(-1).payloadText);
  const payloadText=JSON.stringify({packages:large.flatMap(x=>JSON.parse(x.payloadText).packages)});
  const packages=large.flatMap(x=>x.packages).map(p=>({...p,manifestSHA256:hash(payloadText)}));
  await assert.rejects(inspectPreparedWindow(makeInput(first,{kind:'zip',packages,payloadText}),'all',
    ()=>assert.fail('capacity must be checked before the first read')),/TRACKED_BATCH_DRAFT_LIMIT/);
});

test('prepare a full set of single-archive ZIP inputs in original order',
  {skip:process.env.VORTEX_BENCH_TRACKED_PLAN!=='1'},t=>{
    const input=makeInput(...Array.from({length:32},(_,i)=>{
      const source=zip([i]);
      const manifest=JSON.parse(source.payloadText);
      const item=manifest.packages[0],p=source.packages[0];
      item.archiveBytes=p.bytes=1048576;
      item.files=Array.from({length:400},(_,j)=>({
        path:'r6/scripts/package'+i+'/m'+j+'.reds',bytes:501,sha256:hash('member'+j)}));
      source.payloadText=JSON.stringify(manifest);
      p.manifestSHA256=hash(source.payloadText);
      return source;
    }));
    const samples=[];
    for(let i=0;i<8;i++){
      const start=performance.now();
      const {report,windows}=prepareTrackedUpdate(input);
      if(i)samples.push(Math.round(performance.now()-start));
      assert.deepEqual(report.windows.map(w=>[w.archives,w.stagedFiles]),Array(4).fill([8,3200]));
      assert.deepEqual(windows.flatMap(w=>w.packages.map(p=>p.fileId)),input.sources.map(s=>s.packages[0].fileId));
      assert(windows.every(w=>w.packages.every(p=>p.manifestSHA256===hash(w.payloadText))));
    }
    t.diagnostic(JSON.stringify({sources:32,files:12800,samples,medianMs:samples.toSorted((a,b)=>a-b)[3]}));
  });
