import {inspectPreparedWindow} from './tracked-update-plan.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {createOperations,identity} from './guard.cjs';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {inspectTrackedOwnerWindow} from './tracked-owner-preflight.mjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {bindZipReview} from './tracked-zip-review.mjs';
import {row as rar} from './jinguji-test-fixture.mjs';

const windows=process.platform==='win32';
const hash=(data,algo='sha256')=>createHash(algo).update(data).digest('hex');
const gameId='cyberpunk2077',profileId='review',downloadId='tracked',requestId='download-123';
const zip={archiveFilename:'Fixture Mod.zip',modId:101,fileId:210,format:'zip',version:'1.0',downloadId,requestId,
  manifestSHA256:hash('fixture'),bytes:4,sha256:hash('PK\x03\x04'),md5:hash('PK\x03\x04','md5')};
const jinguji={archiveFilename:rar.selection.fileName,modId:8318,fileId:139622,format:'rar5',version:'2.11',
  downloadId,requestId,manifestSHA256:hash('fixture'),bytes:rar.selection.size,sha256:rar.archiveSHA256,md5:rar.selection.md5};

async function fixture(t,p=zip,zipBytes){
  const root=fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'route-test-');
  const gamePath=path.join(root,'game'),downloadPath=path.join(root,'downloads'),stagingPath=path.join(root,'staging');
  for(const dir of [gamePath,downloadPath,stagingPath])await fs.mkdir(dir);
  const bytes=p.format==='rar5'?await fs.readFile(process.env.VORTEX_JINGUJI_RAR5_FIXTURE):zipBytes??Buffer.from('PK\x03\x04');
  assert.equal(hash(bytes),p.sha256);
  await fs.writeFile(path.join(gamePath,'vortex.deployment.json'),'{}',{flag:'wx'});
  await fs.writeFile(path.join(downloadPath,p.archiveFilename),bytes,{flag:'wx'});
  const scope={gameId,profileId};
  const context={...scope,gamePath,downloadPath,stagingPath,filesystemIds:{
    gamePath:identity(gamePath),downloadPath:identity(downloadPath),stagingPath:identity(stagingPath)}};
  const state={settings:{profiles:{nextProfileId:profileId},gameMode:{discovered:{[gameId]:{path:gamePath}}},
    automation:{deploy:false,enable:false,install:false,start:false,minimized:false}},
    persistent:{profiles:{review:{gameId,modState:{}},other:{gameId,modState:{}}},
      mods:{[gameId]:{old:{id:'old',state:'installed',attributes:{modId:p.modId,fileId:100}}}},
      downloads:{files:{[downloadId]:{game:[gameId],state:'finished',size:p.bytes,localPath:p.archiveFilename,
        fileMD5:p.md5,modInfo:{source:'nexus',nexus:{ids:{gameId,modId:p.modId,fileId:p.fileId}}}}}}}};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,discoveryByGame:()=>({path:gamePath}),
    installPathForGame:()=>stagingPath,downloadPathForGame:()=>downloadPath};
  const api={getState:()=>state};
  const operations=createOperations(api,{},selectors,{receipts:path.join(root,'receipts'),stopped:()=>{}});
  const result=await operations.download_nexus({...context,requestId,nexusModId:p.modId,nexusFileId:p.fileId,
    size:p.bytes,sha256:p.sha256,reuseOnly:false});
  assert.equal(result.reused,true);
  const activity={available:true,runningToolCount:0,modActivityCount:0,otherActivityCount:0,
    deploymentPending:false,deploying:false,purging:false};
  const fixed={health:context,read_native_host_activity:{activity},read_collection_health:{collectionSession:{present:false}},
    read_deployment_automation:{...scope,enabled:false,pendingDeployment:false,idle:true,nativeEffects:false,globalSetting:true},
    read_native_preflight:{appVersion:{available:true,value:'2.12.0'},updater:{available:true,state:'idle',sequence:1}}};
  const calls=[];
  const reader=(edit=()=>{})=>async(name,args)=>{
    calls.push(name);
    let response;
    if(name==='read_collection_release_state')response=readCollectionReleaseState(api,selectors,args);
    else if(name==='read_tracked_nexus_original'||name==='reconcile_operation')response=await operations[name](args);
    else {assert.ok(Object.hasOwn(fixed,name));response=structuredClone(fixed[name]);}
    await edit(name,response,calls);
    return response;
  };
  const run=(edit,payloadBytes,signal)=>inspectTrackedOwnerWindow([p],profileId,reader(edit),
    {reviewRoute:true,includeBaseline:true,payloadBytes,signal});
  return {run,read:reader(),state,calls,gamePath,stagingPath,downloadPath,operations,context};
}

test('route uses the host manifest checks on both snapshots',{skip:!windows},async t=>{
  const {run,gamePath}=await fixture(t);
  const manifest=path.join(gamePath,'vortex.deployment.json');
  await fs.writeFile(manifest,'');
  await assert.rejects(run(),/TRACKED_WINDOW_MANIFEST/);
  await fs.writeFile(manifest,'{}');
  await assert.rejects(run(async name=>{
    if(name==='reconcile_operation'){
      await fs.rename(manifest,path.join(gamePath,'previous'));
      await fs.writeFile(manifest,'{}',{flag:'wx'});
    }
  }),/TRACKED_WINDOW_MANIFEST/);
  await fs.link(manifest,path.join(gamePath,'alias'));
  await assert.rejects(run(),/TRACKED_CLOSE_UNSAFE_FILE/);
});

test('plain ZIP route checks original and receipt without claiming payload approval', {skip:!windows},async t=>{
  const {run,state,calls}=await fixture(t);
  const before=structuredClone(state);
  const result=await run();
  assert.equal(result.approved,false);
  assert.equal(result.routeReview.kind,'plain-zip');
  assert.equal(result.routeReview.downloadReceiptsVerified,true);
  assert.equal(result.routeReview.installationApproved,false);
  assert.equal(result.routeReview.payloadFilesVerified,0);
  assert.equal(calls.filter(n=>n==='read_tracked_nexus_original').length,1);
  assert.deepEqual(state,before);
});

test('exact RAR5 route streams two pinned members from the isolated tracked archive',
  {skip:!windows||!process.env.VORTEX_JINGUJI_RAR5_FIXTURE},async t=>{
    const {run,state}=await fixture(t,jinguji);
    const before=structuredClone(state);
    const {routeReview:review}=await run();
    assert.equal(review.kind,'jinguji-rar5');
    assert.equal(review.payloadFilesVerified,2);
    assert.deepEqual(review.files,rar.files);
    assert.equal(review.candidateAsarSHA256,'d8b66bd2721b08c99602ce47afa1e088a61a593f22362e9992a857110121efa9');
    assert.equal(review.installationApproved,false);
    assert.deepEqual(state,before);
  });

test('unsupported scopes fail before reading the host',async()=>{
  for(const [packages,reason] of [
    [[{...jinguji,format:'rar4'}],/FORMAT_OR_MIX/],
    [[{...jinguji,fileId:99}],/RAR5_NOT_REVIEWED/],
    [[{...jinguji,md5:'0'.repeat(32)}],/RAR5_NOT_REVIEWED/],
    [[{...jinguji,version:'2.10'}],/RAR5_NOT_REVIEWED/],
    [[{...jinguji,collectionInstallSpec:{}}],/REVIEW_INPUT/],
    [[{...jinguji,requestId:'second-123',downloadId:'second'},zip],/FORMAT_OR_MIX/],
    ...['CON.zip','M\u00f3d.zip','123.zip','COM0.zip','__folder_managed_by_vortex.zip','Prototype.zip','Reinstalling.zip']
      .map(archiveFilename=>[[{...zip,archiveFilename}],/OWNER_NAME/]),
    [[{...zip,downloadId:'Prototype'}],/REVIEW_INPUT/],
    [[{...zip,version:'v'.repeat(81)}],/REVIEW_INPUT/],
    [[{...zip,archiveFilename:'x.rar'}],/REVIEW_INPUT/],
  ])await assert.rejects(inspectTrackedOwnerWindow(packages,profileId,()=>assert.fail(),{reviewRoute:true}),reason);
});

test('host, receipts, hashes and inactive owners are independently checked',{skip:!windows},async t=>{
  const {run}=await fixture(t);
  const pending=await run((name,value)=>{if(name==='read_deployment_automation')value.pendingDeployment=true;});
  assert.equal(pending.deploymentPending,true);
  for(const [tool,change,reason] of [
    ['read_collection_release_state',v=>v.raw.profiles.push(...Array(2000).fill(v.raw.profiles[0])),/INVENTORY_LIMIT/],
    ['health',v=>v.filesystemIds.gamePath='1:2',/ROOT_GENERATION_CHANGED|ROOTS/],
    ['read_collection_release_state',v=>v.raw.downloads.push({id:'other',state:'started'}),/BUSY/],
    ['read_deployment_automation',v=>v.profileId='other',/BUSY/],
    ['read_native_host_activity',v=>v.activity.deploymentPending=true,/BUSY/],
    ['read_native_preflight',v=>v.appVersion.value='2.11.0',/VERSION_UNSUPPORTED/],
    ['read_native_preflight',v=>v.updater.state='downloaded',/UPDATER/],
    ['read_native_host_activity',v=>v.activity.otherActivityCount=1,/BUSY/],
    ['read_deployment_automation',v=>v.enabled=true,/AUTO_DEPLOY/],
    ['read_collection_health',v=>v.collectionSession.present=true,/BUSY/],
    ['read_collection_release_state',v=>v.raw.profiles[0].modState['Fixture Mod.installing']={enabled:false},/OWNER_CONFLICT/],
    ['read_collection_release_state',v=>v.raw.mods[0].attributes.fileMD5=zip.md5,/OWNER_CONFLICT/],
    ['read_collection_release_state',v=>v.raw.downloads[0].recordKeys.push('installed'),/ASSOCIATED/],
    ['read_tracked_nexus_original',v=>v.md5='0'.repeat(32),/PROOF_SCOPE/],
    ['reconcile_operation',v=>v.completion.requestId='different',/DOWNLOAD_RECEIPT/],
    ['reconcile_operation',v=>v.interlock={},/DOWNLOAD_RECEIPT/],
  ])await assert.rejects(run((name,value)=>{if(name===tool)change(value);}),reason);
});

function sample(){
  const entries=[['r6/scripts/Example.reds',Buffer.from('test')],['archive/pc/mod/Empty.archive',Buffer.alloc(0)]];
  const bytes=storedZip(entries);
  const files=entries.map(([path,data])=>({path,bytes:data.length,sha256:hash(data)}));
  const item={nexusModId:zip.modId,nexusFileId:zip.fileId,archiveSHA256:hash(bytes),archiveBytes:bytes.length,
    archiveMD5:hash(bytes,'md5'),version:zip.version,files};
  const payload=Buffer.from(JSON.stringify({packages:[item]}));
  const p={...zip,bytes:bytes.length,sha256:item.archiveSHA256,md5:item.archiveMD5,manifestSHA256:hash(payload)};
  return {bytes,payload,p,item};
}

test('payload review rejects changed identities and unsafe trees before any bridge read',async()=>{
  const {p,item,payload}=sample();
  assert.throws(()=>bindZipReview([p],Buffer.concat([payload,Buffer.from('\n')])),/MANIFEST_PIN/);
  for(const [edit,code] of [
    [v=>v.archiveBytes++,/ROW_0/],
    [v=>v.version='wrong',/ROW_0/],
    [v=>v.patch={},/ROW_0/],
    [v=>v.files[0].path='r6/COM0.txt',/INVALID_INPUT/],
    [v=>v.files[0].path='../other',/PATH_REFUSED/],
    [v=>v.files[0].bytes=256*1024**2+1,/TRANSFER_LIMIT/],
    [v=>v.files[1].path='R6/test.txt',/PATH_COLLISION/],
    [v=>v.files[1].path='r6/scripts',/PATH_COLLISION/],
  ]){
    const row=structuredClone(item);
    edit(row);
    const data=Buffer.from(JSON.stringify({packages:[row]}));
    await assert.rejects(inspectTrackedOwnerWindow([{...p,manifestSHA256:hash(data)}],profileId,()=>assert.fail(),
      {reviewRoute:true,payloadBytes:data}),code);
  }
});

test('pinned ZIP decoder verifies every member including empty files, no installation',
  {skip:!windows||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {p,bytes,payload,item}=sample();
    const {run,state,downloadPath}=await fixture(t,p,bytes);
    const {proveTrackedPayload212}=await import('./tracked-native-payload.mjs');
    const changedPin={format:p.format,bytes:p.bytes,sha256:'a'.repeat(64)};
    const pending=proveTrackedPayload212(path.join(downloadPath,p.archiveFilename),changedPin,item.files);
    changedPin.sha256=p.sha256;
    await assert.rejects(pending,/ORIGINAL_CHANGED/);
    const initial=structuredClone(state);
    const {routeReview:review}=await run(undefined,payload);
    assert.equal(review.payloadFilesVerified,2);
    assert.equal(review.archives[0].managedFiles,2);
    assert.equal(review.archives[0].bytesVerified,4);
    assert.equal(review.installationApproved,false);
    assert.deepEqual(initial,state);
    item.files[0].sha256=hash('bad');
    const changed=Buffer.from(JSON.stringify({packages:[item]}));
    p.manifestSHA256=hash(changed);
    await assert.rejects(run(undefined,changed),/TRACKED_ZIP_0_/);
  });

test('late discovery aliases after the first occupancy check stop review',{skip:!windows},async t=>{
  const {run,stagingPath}=await fixture(t);
  await assert.rejects(run(async(name,response,calls)=>{
    if(name==='health' && calls.filter(n=>n==='health').length===2)
      await fs.mkdir(path.join(stagingPath,'Fixture ModXinstalling'));
  }),/STAGE_OCCUPIED/);
});

test('reject a payload larger than the launcher can carry before any decoding',()=>{
  const {p,item}=sample();
  const files=Array.from({length:2000},(_,i)=>({path:'x'.repeat(220)+'/'+i,bytes:1,sha256:hash('a')}));
  const payload=Buffer.from(JSON.stringify({packages:Array.from({length:4},(_,i)=>({...item,nexusFileId:i+1,files}))}));
  const pin=hash(payload);
  const selected=Array.from({length:4},(_,i)=>({...p,fileId:i+1,manifestSHA256:pin}));
  assert.throws(()=>bindZipReview(selected,payload),/LAUNCH_LIMIT/);
});

test('a reader reusing its response cannot rewrite the initial snapshot',{skip:!windows},async t=>{
  const {run}=await fixture(t);
  let shared;
  await assert.rejects(run((name,value)=>{
    if(name!=='read_collection_release_state')return;
    if(!shared)shared=value;
    else shared.raw.mods[0].state=value.raw.mods[0].state='installing';
  }),/WINDOW_DRIFT/);
});

for(const format of ['zip','rar5']){
  test('cancel '+format+' route during private copy, release handles and omit final observation',
    {skip:!windows || (format==='rar5'&&!process.env.VORTEX_JINGUJI_RAR5_FIXTURE)},async t=>{
      const {p,bytes,payload}=format==='zip'?sample():{p:jinguji};
      const {run,state,calls,downloadPath}=await fixture(t,p,bytes);
      const before=structuredClone(state);
      const controller=new AbortController();
      const open=fs.open;
      const privateName=format==='zip'?'original.zip':'original.rar';
      let copied;
      t.mock.method(fs,'open',async function(file,flags,...rest){
        const handle=await open(file,flags,...rest);
        if(flags==='wx' && path.basename(file)===privateName){
          copied={handle,dir:path.dirname(file)};
          controller.abort(Error('STOP_PRIVATE_COPY'));
        }
        return handle;
      });
      await assert.rejects(run(undefined,payload,controller.signal),/STOP_PRIVATE_COPY/);
      assert.equal(copied.handle.fd,-1);
      await assert.rejects(fs.lstat(copied.dir),{code:'ENOENT'});
      assert.equal(hash(await fs.readFile(path.join(downloadPath,p.archiveFilename))),p.sha256);
      assert.equal(calls.filter(n=>n==='health').length,1);
      assert.equal(calls.filter(n=>n==='reconcile_operation').length,1);
      assert.deepEqual(state,before);
    });
}

test('direct ZIP review cannot drop a later invalid row by shrinking the input arrays',
  {skip:!windows||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {p,bytes,payload}=sample();
    const {run,downloadPath}=await fixture(t,p,bytes);
    const {planned}=await run();
    const {inspectZipReview}=await import('./tracked-zip-review.mjs');
    const [row]=bindZipReview([p],payload);
    const rows=[row,row,row];
    planned.push(planned[0],{...planned[0],archiveSHA256:hash('wrong')});
    const pending=inspectZipReview(downloadPath,planned,rows);
    rows.length=planned.length=2;
    await assert.rejects(pending,/TRACKED_ZIP_2_TRACKED_ZIP_BINDING/);
  });

test('sparse ZIP batches are rejected before opening any archive',async()=>{
  const {inspectZipReview}=await import('./tracked-zip-review.mjs');
  const hole=new Array(1);
  assert.throws(()=>bindZipReview(hole,Buffer.from('{"packages":[{}]}')),/TRACKED_ZIP_MISSING_ROW/);
  for(const [planned,rows] of [[[{}],hole],[hole,[{}]],[[{},{},{}],[{},{},,]]])
    await assert.rejects(inspectZipReview('unused',planned,rows),/TRACKED_ZIP_MISSING_ROW/);
});

test('batch draft uses a fresh verified ZIP, binds the row and has no registration authority',
  {skip:!windows||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {p,bytes,payload}=sample();
    const {state,calls,read,downloadPath}=await fixture(t,p,bytes);
    const input={profileId,sources:[{kind:'zip',packages:[p],payloadText:payload.toString()}]};
    const before=structuredClone(state);
    await assert.rejects(inspectPreparedWindow(input,1,read),/WINDOW_HELD/);
    assert.deepEqual(calls,[]);
    const {observation,draft,durationsMs}=await inspectPreparedWindow(input,0,read);
    const [{requestSHA256,...row}]=draft.rows;
    assert.equal(requestSHA256,hash(JSON.stringify(row)));
    assert.equal(row.selection.profileId,profileId);
    assert.equal(row.selection.downloadId,p.downloadId);
    assert.equal(row.archiveSHA256,p.sha256);
    assert.equal(row.archiveGenerationSHA256,observation.planned[0].archiveGenerationSHA256);
    assert.equal(row.files.length,2);
    assert.equal(observation.routeReview.payloadFilesVerified,2);
    assert.equal(Object.hasOwn(draft,'patchedPayloadFile'),false);
    assert.equal(draft.approved,false);
    assert.equal(draft.nativeEffects,false);
    assert.ok(Object.values(durationsMs).every(ms=>Number.isFinite(ms)&&ms>=0));
    assert.deepEqual(state,before);
    bytes[bytes.length-1]^=1;
    await fs.writeFile(path.join(downloadPath,p.archiveFilename),bytes);
    await assert.rejects(inspectPreparedWindow(input,0,read),/PACKAGE_PIN_MISMATCH|TRACKED_ORIGINAL_MD5_MISMATCH/);
  });

test('one reviewed input checks nine ZIPs, holds a changed second window and drafts only the first eight',
  {skip:!windows||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR},async t=>{
    const {p,bytes,payload}=sample();
    const {state,read,operations,context,downloadPath}=await fixture(t,p,bytes);
    const sources=[{kind:'zip',packages:[p],payloadText:payload.toString()}];
    for(let i=1;i<=8;i++){
      const name='r6/scripts/Example'+i+'.reds',data=Buffer.from('test '+i);
      const bytes=storedZip([[name,data]]);
      const archiveFilename='Unique '+i+'.zip',downloadId='tracked-'+i,requestId='download-extra-'+i;
      const fileId=zip.fileId+i,modId=zip.modId+i,size=bytes.length,md5=hash(bytes,'md5'),sha256=hash(bytes);
      const item={nexusModId:modId,nexusFileId:fileId,archiveSHA256:sha256,archiveBytes:size,
        archiveMD5:md5,version:zip.version,files:[{path:name,bytes:data.length,sha256:hash(data)}]};
      const payloadText=JSON.stringify({packages:[item]});
      sources.push({kind:'zip',payloadText,packages:[{...zip,archiveFilename,modId,fileId,requestId,downloadId,
        bytes:size,md5,sha256,manifestSHA256:hash(payloadText)}]});
      await fs.writeFile(path.join(downloadPath,archiveFilename),bytes,{flag:'wx'});
      state.persistent.downloads.files[downloadId]={game:[gameId],state:'finished',size,localPath:archiveFilename,
        fileMD5:md5,modInfo:{source:'nexus',nexus:{ids:{gameId,modId,fileId}}}};
      const result=await operations.download_nexus({...context,requestId,nexusModId:modId,nexusFileId:fileId,
        size,sha256,reuseOnly:false});
      assert.ok(result.reused);
    }
    const input={profileId,sources};
    const result=await inspectPreparedWindow(input,'all',read);
    assert.deepEqual(result.checks.map(x=>[x.receipts,x.filesVerified]),[[8,9],[1,1]]);
    assert.equal(result.draft.rows.length,8);
    assert.equal(result.draft.approved,false);
    let initialHealths=0;
    await assert.rejects(inspectPreparedWindow(input,'all',(name,args)=>{
      if(name==='health' && ++initialHealths===3) state.persistent.profiles.other.modState.old={enabled:true};
      return read(name,args);
    }),/BASELINE_CHANGED/);
  });

test('route rejects cross-game archive consumers and incomplete snapshots before a draft', {skip:!windows}, async t=>{
  const {run,state}=await fixture(t);
  const extra=state.persistent.mods.othergame={a:{state:'installed',archiveId:zip.downloadId}};
  await assert.rejects(run(),/TRACKED_ORIGINAL_IN_USE/);
  extra.a.archiveId='unrelated';
  extra.a.attributes={fileMD5:zip.md5.toUpperCase()};
  await assert.rejects(run(),/TRACKED_ORIGINAL_IN_USE/);
  delete extra.a.attributes;
  assert.equal((await run()).routeReview.installationApproved,false);
  await assert.rejects(run((name,value)=>{
    if(name==='read_tracked_nexus_original')delete value.unclaimedAcrossGames;
  }),/TRACKED_WINDOW_OTHER_GAMES/);
  delete state.persistent.mods.othergame;
  state.persistent.downloads.files[zip.downloadId].fileMD5=null;
  await assert.rejects(run(),/TRACKED_WINDOW_UNVERIFIED_MD5/);
  delete state.persistent.downloads.files[zip.downloadId].fileMD5;
  assert.equal((await run()).routeReview.installationApproved,false);
  state.persistent.mods[gameId].old.id='Fixture Mod';
  await assert.rejects(run(),/TRACKED_WINDOW_OWNER_CONFLICT/);
  state.persistent.mods[gameId].old.id='old';
  for(const change of [s=>delete s.raw.serializationSchema,s=>delete s.raw.mods[0].recordSHA256,
    s=>s.raw.mods.push(s.raw.mods[0])]){
    await assert.rejects(run((name,value)=>{
      if(name==='read_collection_release_state')change(value);
    }),/TRACKED_READBACK_/);
  }
});
