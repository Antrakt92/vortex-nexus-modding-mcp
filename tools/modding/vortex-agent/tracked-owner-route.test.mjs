import hosts from './official-vortex-hosts.cjs';
import {assertReviewLayout,isTrackedOwnerLaunchable,plainRenderer212,updateRenderer212} from './tracked-owner-start.mjs';
import {verifyReviewedUpdateWindow} from './tracked-update-materials.mjs';
import {catalogRenderer212,companionRenderer212,metadataRenderer212} from './tracked-update-renderers.mjs';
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
import {inventoryPage,listDownloads} from './inspection.cjs';
import {inspectTrackedOwnerWindow} from './tracked-owner-preflight.mjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {bindZipReview,inspectArchivePairs} from './tracked-zip-review.mjs';

test('a renderer inspection cannot hide the second archive refusal',async t=>{
  t.mock.method(Promise,'allSettled',reads=>Promise.all(reads.map(async read=>{
    try { const value=await read; return {isFulfilled:()=>true,value:()=>value}; }
    catch (reason) { return {isFulfilled:()=>false,reason:()=>reason}; }
  })));
  const seen=[];
  await assert.rejects(inspectArchivePairs([1,2,3],'ZIP',async n=>{
    seen.push(n);
    if(n===2) throw Error('TRACKED_ARCHIVE_CHANGED');
    return n;
  }),/TRACKED_ZIP_1_TRACKED_ARCHIVE_CHANGED/);
  assert.deepEqual(seen,[1,2]);
});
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
    knownGames:()=>[{id:gameId},{id:'skyrim'}],activeProfile:()=>({id:profileId,...state.persistent.profiles.review}),
    installPathForGame:()=>stagingPath,downloadPathForGame:()=>downloadPath};
  const api={getState:()=>state};
  const operations=createOperations(api,{},selectors,{receipts:path.join(root,'receipts'),stopped:()=>{}});
  const result=await operations.download_nexus({...context,requestId,nexusModId:p.modId,nexusFileId:p.fileId,
    size:p.bytes,sha256:p.sha256,reuseOnly:false});
  assert.equal(result.reused,true);
  const activity={available:true,runningToolCount:0,modActivityCount:0,otherActivityCount:0,
    deploymentPending:false,deploying:false,purging:false};
  const fixed={health:context,read_native_host_activity:{...scope,activity,nativeEffects:false},read_collection_health:{collectionSession:{present:false}},
    read_deployment_automation:{...scope,enabled:false,pendingDeployment:false,idle:true,nativeEffects:false,globalSetting:true},
    read_native_preflight:{context,nativeEffects:false,appVersion:{available:true,value:'2.12.0'},updater:{available:true,state:'idle',sequence:1}}};
  const calls=[];
  const reader=(edit=()=>{})=>async(name,args)=>{
    calls.push(name);
    let response;
    if(name==='read_collection_release_state')response=readCollectionReleaseState(api,selectors,args);
    else if(name==='list_downloads')response=listDownloads(api,selectors,args);
    else if(name==='read_inventory_page')response=inventoryPage(api,selectors,{},args);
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
    [[{...zip,archiveFilename:'TRACKED.zip'}],/WINDOW_DUPLICATE/],
    [[{...zip,version:'v'.repeat(81)}],/REVIEW_INPUT/],
    [[{...zip,archiveFilename:'x.rar'}],/REVIEW_INPUT/],
  ])await assert.rejects(inspectTrackedOwnerWindow(packages,profileId,()=>assert.fail(),{reviewRoute:true}),reason);
});

function paged(name,value){
  if(name==='health')Object.assign(value,{inventoryPageVersion:1,inventoryMaxPageSize:2000});
}

test('marker-free legacy review must see the selected archive even beyond 500 downloads',{skip:!windows},async t=>{
  const {state,run,calls}=await fixture(t);
  const files=state.persistent.downloads.files;
  for(let i=1;i<=500;i++)files['extra-'+i]={game:[gameId],state:'finished',size:i,startTime:i};
  await assert.rejects(run(),/TRACKED_WINDOW_DOWNLOAD_NOT_VISIBLE/);
  assert.equal(calls.filter(n=>n==='list_downloads').length,1);
  assert(!calls.includes('reconcile_operation'));
  files[downloadId].startTime=501;
  assert.equal((await run()).planned.length,1);
  assert.equal(calls.filter(n=>n==='list_downloads').length,2);
});

test('marker-free paging checks the actual game limit and accepts a larger mixed catalog',{skip:!windows},async t=>{
  const {state,run,calls}=await fixture(t);
  const files=state.persistent.downloads.files;
  for(let i=1;i<=10000;i++)files['x'+i]={game:[gameId],state:'finished',startTime:i};
  await assert.rejects(run(paged),/INVENTORY_LIMIT_REACHED/);
  assert(!calls.includes('list_downloads'));
  assert(!calls.includes('reconcile_operation'));
  files.x1.game=['skyrim'];
  calls.length=0;
  const review=await run(paged);
  assert.equal(review.baseline.state.raw.downloads.length,10001);
  assert.equal(review.baseline.state.raw.gameDownloads,10000);
  assert.equal(calls.filter(n=>n==='read_inventory_page').length,5);
  assert(!calls.includes('list_downloads'));
});

test('marker-free review refuses an incomplete or changed page without falling back',{skip:!windows},async t=>{
  const {state,run,calls}=await fixture(t);
  const files=state.persistent.downloads.files;
  for(let i=1;i<=500;i++)files['x'+i]={game:[gameId],state:'finished',size:i};
  for(const [change,code] of [
    [page=>{page.total=500;},/TRACKED_MARKER_INVENTORY_INCOMPLETE/],
    [()=>{files.x500.size++;},/INVENTORY_GENERATION_CHANGED/],
  ])await assert.rejects(run((name,value)=>{
    if(name==='health')value.inventoryPageVersion=1;
    if(name==='read_inventory_page' && !value.offset)change(value);
  }),code);
  assert(!calls.includes('list_downloads'));
  assert(!calls.includes('reconcile_operation'));
});

test('marker-free review binds the visible Nexus pair, size and owner to a fresh observation',{skip:!windows},async t=>{
  const {state,run,calls}=await fixture(t);
  for(const change of [{nexusModId:123},{nexusFileId:404},{size:1},{installedModId:'other'},
    {identityVerified:false,identityAmbiguous:true,nexusFileId:null}]){
    await assert.rejects(run((name,value)=>{
      if(name==='list_downloads')Object.assign(value[0],change);
    }),/TRACKED_WINDOW_DOWNLOAD_IDENTITY/);
  }
  const files=state.persistent.downloads.files;
  files.extra={game:[gameId],state:'finished',size:10};
  await assert.rejects(run((name,value)=>{
    if(name==='list_downloads')Object.assign(value[1],value[0],{id:'extra'});
  }),/TRACKED_WINDOW_DOWNLOAD_DUPLICATE/);
  assert(!calls.includes('reconcile_operation'));
  await assert.rejects(run(name=>{
    if(name==='list_downloads')files.extra.size++;
  }),/TRACKED_WINDOW_DRIFT/);
});

test('visible markers for a different file cannot claim a proposed owner', {skip:!windows},async t=>{
  const {state,run,calls}=await fixture(t);
  state.persistent.downloads.files.extra={game:[gameId],state:'finished',size:10,
    installed:{gameId,modId:'Fixture Mod.installing'}};
  await assert.rejects(run(paged),/TRACKED_MARKER_OWNER_CONFLICT/);
  assert(!calls.includes('read_tracked_nexus_original'));
  state.persistent.downloads.files.extra.installed.modId='previous';
  assert.equal((await run(paged)).planned.length,1);
  assert.equal(calls.filter(n=>n==='read_inventory_page').length,2);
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
    ['read_native_host_activity',v=>v.profileId='wrong',/NATIVE_CONTEXT/],
    ['read_native_host_activity',v=>v.gameId='wrong',/NATIVE_CONTEXT/],
    ['read_native_preflight',v=>v.context.profileId='wrong',/NATIVE_CONTEXT/],
    ['read_native_preflight',v=>v.context.filesystemIds.stagingPath='1:2',/NATIVE_CONTEXT/],
    ['read_collection_release_state',v=>v.raw.gameDownloads=1000,/INVENTORY/],
    ['read_native_preflight',v=>v.appVersion.value='2.11.0',/VERSION_UNSUPPORTED/],
    ['read_native_preflight',v=>v.updater.state='downloaded',/UPDATER/],
    ['read_native_host_activity',v=>v.activity.otherActivityCount=1,/BUSY/],
    ['read_deployment_automation',v=>v.enabled=true,/AUTO_DEPLOY/],
    ['read_collection_health',v=>v.collectionSession.present=true,/BUSY/],
    ['read_collection_release_state',v=>v.raw.profiles[0].modState['Fixture Mod.installing']={enabled:false},/OWNER_CONFLICT/],
    ['read_collection_release_state',v=>v.raw.mods[0].attributes.fileMD5=zip.md5,/OWNER_CONFLICT/],
    ['read_collection_release_state',v=>v.raw.mods[0].archiveId=zip.downloadId.toUpperCase(),/OCCUPIED/],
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

test('a late native context mismatch is never folded into the active context', {skip:!windows},async t=>{
  const {run}=await fixture(t);
  let observations=0;
  await assert.rejects(run((name,value)=>{
    if(name==='read_native_preflight' && ++observations===2)value.context.profileId='wrong';
  }),/TRACKED_WINDOW_NATIVE_CONTEXT/);
  assert.equal(observations,2);
});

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

const batchOptions={skip:!windows||!process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR};
async function windowBatch(t,count=9,sameProject=false){
  const {p,bytes,payload}=sample();
  const scenario=await fixture(t,p,bytes);
  const {state,operations,context,downloadPath}=scenario;
  const sources=[{kind:'zip',packages:[p],payloadText:payload.toString()}];
  for(let i=1;i<count;i++){
    const name='r6/scripts/Example'+i+'.reds',data=Buffer.from('test '+i);
    const bytes=storedZip([[name,data]]);
    const archiveFilename='Unique '+i+'.zip',downloadId='tracked-'+i,requestId='download-extra-'+i;
    const fileId=zip.fileId+i,modId=sameProject?zip.modId:zip.modId+i,size=bytes.length,md5=hash(bytes,'md5'),sha256=hash(bytes);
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
  return {...scenario,input:{profileId,sources}};
}

for(const schema of ['tracked-single-window/1','tracked-single-window/2','tracked-single-window/3','tracked-single-window/4'])
test('preflight accounts for growth from every future owner before a receipt '+schema,{skip:!windows},async t=>{
  const {input,read,state,calls}=await windowBatch(t,2);
  input.schema=schema;
  for(const source of input.sources)source.kind='original';
  const tags=state.persistent.mods[gameId].old.attributes.referenceTags=Array(8192).fill('a'.repeat(250));
  const projection=await read('read_collection_release_state',{gameId,profileId});
  const frame=Buffer.byteLength(JSON.stringify({id:'',recordKeys:[],recordSHA256:hash('')}));
  const limit=2*1024**2+(schema.endsWith('/1')?0:projection.raw.downloads.length*frame);
  // Room for the first new record and marker, but not the second.
  tags.push('b'.repeat(limit-Buffer.byteLength(JSON.stringify(projection))-850));
  const before=await read('read_collection_release_state',{gameId,profileId});
  assert(Buffer.byteLength(JSON.stringify(before))<limit);
  await assert.rejects(inspectPreparedWindow(input,'all',read),/TRACKED_UPDATE_(LEGACY_)?CATALOG_LIMIT/);
  assert(!calls.includes('reconcile_operation'));
  assert(!calls.includes('read_tracked_nexus_original'));
});

test('the first review also requires the second window to be visible before any receipt',{skip:!windows},async t=>{
  const {state,input,read,calls}=await windowBatch(t);
  const files=state.persistent.downloads.files;
  for(let i=1;i<=492;i++)files['x'+i]={game:[gameId],state:'finished',startTime:i};
  await assert.rejects(inspectPreparedWindow(input,'all',async(name,args)=>{
    assert.notEqual(name,'reconcile_operation');
    return read(name,args);
  }),/TRACKED_WINDOW_DOWNLOAD_NOT_VISIBLE/);
  assert.equal(calls.filter(n=>n==='list_downloads').length,1);
});

test('standalone payload can check two different files from one Nexus project',batchOptions,async t=>{
  const {input,read}=await windowBatch(t,2,true);
  const items=input.sources.flatMap(source=>JSON.parse(source.payloadText).packages);
  const payloadBytes=Buffer.from(JSON.stringify({packages:items}));
  const packages=input.sources.flatMap(s=>s.packages).map(p=>({...p,manifestSHA256:hash(payloadBytes)}));
  const result=await inspectTrackedOwnerWindow(packages,profileId,read,{reviewRoute:true,payloadBytes});
  assert.equal(result.routeReview.payloadFilesVerified,3);
  assert.deepEqual(result.planned.map(row=>row.nexusFileId),[210,211]);
  await assert.rejects(inspectPreparedWindow(input,'all',()=>assert.fail()),/TRACKED_BATCH_DUPLICATE/);
});

test('multi-window review measures a large catalog with every original and receipt',
  {skip:batchOptions.skip||process.env.VORTEX_BENCH_TRACKED_PLAN!=='1'},async t=>{
    const {state,input,read,calls}=await windowBatch(t,17);
    const {profiles,mods,downloads}=state.persistent;
    for(let i=0;i<461;i++){
      const id='old-'+i;
      mods[gameId][id]={id,state:'installed',attributes:{modId:50000+i,fileId:60000+i}};
    }
    for(let i=0;i<12;i++){
      const modState=Object.fromEntries(Object.keys(mods[gameId]).map(id=>[id,{enabled:i%2===0}]));
      profiles['extra-'+i]={gameId,modState};
    }
    for(let i=0;i<620;i++)downloads.files['other-'+i]={game:[gameId],state:'finished',size:i+1};
    const samples=[];
    for(let i=0;i<6;i++){
      calls.length=0;
      const start=performance.now();
      const {checks,observation}=await inspectPreparedWindow(input,'all',read);
      const ms=performance.now()-start;
      assert.deepEqual(checks.map(c=>[c.receipts,c.filesVerified]),[[8,9],[8,8],[1,1]]);
      assert.equal(observation.baseline.state.raw.downloads.length,637);
      for(const name of ['read_tracked_nexus_original','reconcile_operation'])
        assert.equal(calls.filter(n=>n===name).length,17);
      if(i)samples.push(Math.round(ms));
    }
    t.diagnostic(JSON.stringify({windows:3,mods:462,profiles:14,downloads:637,
      catalogs:calls.filter(n=>n==='read_collection_release_state').length,
      samples,medianMs:samples.toSorted((a,b)=>a-b)[2]}));
  });

test('bad receipt aborts a parallel group before any expensive original proofs',batchOptions,async t=>{
  const {read,calls,input}=await windowBatch(t,4);
  await assert.rejects(inspectPreparedWindow(input,'all',async(name,args)=>{
    const value=await read(name,args);
    if(name==='reconcile_operation' && args.requestId===requestId)value.terminalOperationVerified=false;
    return value;
  }),/TRACKED_WINDOW_DOWNLOAD_RECEIPT/);
  assert.equal(calls.filter(n=>n==='reconcile_operation').length,3);
  assert.equal(calls.filter(n=>n==='read_tracked_nexus_original').length,0);
});

for(const at of [3,4])test('same-byte manifest replacement at health '+at+' invalidates the batch',batchOptions,async t=>{
  const {input,read,gamePath}=await windowBatch(t);
  const manifest=path.join(gamePath,'vortex.deployment.json');
  let health=0;
  await assert.rejects(inspectPreparedWindow(input,'all',async(name,args)=>{
    if(name==='health' && ++health===at){
      await fs.rename(manifest,path.join(gamePath,'prior-manifest'));
      await fs.writeFile(manifest,'{}',{flag:'wx'});
    }
    return read(name,args);
  }),/TRACKED_WINDOW_MANIFEST/);
  assert.equal(health,at);
});

test('reject a local selection overlapping any later window before reading the host',batchOptions,async t=>{
  const {input}=await windowBatch(t);
  await assert.rejects(inspectPreparedWindow(input,'all',()=>assert.fail('read before validation'),
    {localDownloadIds:[input.sources.at(-1).packages[0].downloadId]}),/TRACKED_WINDOW_LOCAL_SELECTION/);
});

test('one reviewed input checks nine ZIPs, holds a changed second window and drafts only the first eight',
  batchOptions,async t=>{
    const {input,read,state,calls}=await windowBatch(t);
    const result=await inspectPreparedWindow(input,'all',read);
    assert.deepEqual(result.checks.map(x=>[x.receipts,x.filesVerified]),[[8,9],[1,1]]);
    assert.equal(result.draft.rows.length,8);
    assert.equal(calls.filter(n=>n==='read_collection_release_state').length,3);
    assert.equal(calls.filter(n=>n==='list_downloads').length,1);
    assert.equal(calls.filter(n=>n==='read_tracked_nexus_original').length,9);
    assert.equal(calls.filter(n=>n==='reconcile_operation').length,9);
    const later=await inspectPreparedWindow(input,1,read);
    assert.equal(later.draft.rows.length,1);
    assert.equal(later.index,1);
    assert.equal(calls.filter(n=>n==='read_collection_release_state').length,5);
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

test('a legacy prefix cannot hide another installed marker, a truncated page cannot prove absence',
  {skip:!windows},async t=>{
    const {state,run,calls}=await fixture(t);
    const files=state.persistent.downloads.files;
    for(let i=1;i<=500;i++)files['extra-'+i]={game:[gameId],state:'finished',size:i};
    files['extra-500'].installed={gameId,modId:'Fixture Mod'};
    for(const mode of ['legacy','short','full']){
      await assert.rejects(run((name,value)=>{
        if(name==='health' && mode!=='legacy')value.inventoryPageVersion=1;
        if(name==='read_inventory_page' && mode==='short')value.total=500;
      }),mode==='full'?/TRACKED_MARKER_OWNER_CONFLICT/:/TRACKED_MARKER_INVENTORY_INCOMPLETE/);
    }
    assert(!calls.includes('read_tracked_nexus_original'));
  });

test('hidden installed markers require native evidence of a different game', {skip:!windows},async t=>{
  const {state,run,calls}=await fixture(t);
  state.persistent.mods.skyrim={other:{id:'other',archiveId:'extra',state:'installed'}};
  const item=state.persistent.downloads.files.extra={game:['skyrim'],state:'finished',size:10,
    installed:{gameId,modId:'Fixture Mod'}};
  await assert.rejects(run(paged),/TRACKED_MARKER_INVENTORY_INCOMPLETE/);
  assert(!calls.includes('read_tracked_nexus_original'));
  item.installed={gameId:'skyrim',modId:'other'};
  assert.equal((await run(paged)).planned.length,1);
});

for(const [schema,renderer,other] of [
  ['tracked-single-window/1',updateRenderer212,'0e6245b802a6610065b8b54c1943871ae7632ba30f7ddcb1b655a8b413d7a5ea'],
  ['tracked-single-window/2','0e6245b802a6610065b8b54c1943871ae7632ba30f7ddcb1b655a8b413d7a5ea',updateRenderer212],
  ['tracked-single-window/3',companionRenderer212,catalogRenderer212],
  ['tracked-single-window/4',metadataRenderer212,companionRenderer212],
])test('the single-window controller binds the full transport review before opening custody '+schema,batchOptions,async t=>{
  const {input,read,gamePath:game,stagingPath:stage,downloadPath:downloads,context}=await windowBatch(t,2);
  input.schema=schema;
  input.sources.forEach(source=>source.kind='original');
  const root=path.dirname(game);
  const review=path.join(root,'UPDATE-REVIEW.json'),baseline=path.join(root,'baseline.json');
  const {observation,draft}=await inspectPreparedWindow(input,'all',read);
  assert.equal(draft.approved,false);
  const bytes=Buffer.from(JSON.stringify(observation));
  await fs.writeFile(baseline,bytes,{flag:'wx'});
  await fs.writeFile(review,JSON.stringify(input),{flag:'wx'});
  const plan={schema:'tracked-owner-update-launch/1',approved:true,exclusiveWindow:true,
    gameId,profileId,game,stage,downloads,filesystemIds:context.filesystemIds,appVersion:'2.12.0',
    exeSHA256:hosts.officialLocalInstallHost('2.12.0').provenance.vortexExeSha256,
    appAsarSHA256:renderer,deploymentPending:observation.deploymentPending,
    deploymentManifestSHA256:draft.manifestSHA256,preflightSHA256:hash(bytes),
    updateBaselineSHA256:draft.updateBaselineSHA256,updateReviewSHA256:draft.updateReviewSHA256,rows:draft.rows};
  await assertReviewLayout(root,plan);
  await assert.rejects(assertReviewLayout(root,{schema:'tracked-owner-launch/1'}),/REVIEW_LAYOUT/);
  assert.ok(isTrackedOwnerLaunchable(plan));
  const observed=116444736000000000n+BigInt(Date.parse(observation.observedAtUTC))*10000n;
  await assert.rejects(verifyReviewedUpdateWindow({...plan,appAsarSHA256:other},root,undefined,String(observed)),/UPDATE_REVIEW/);
  const open=await verifyReviewedUpdateWindow(plan,root,undefined,String(observed));
  await assert.rejects(verifyReviewedUpdateWindow(plan,root,undefined,String(observed+1n)),/UPDATE_BASELINE/);
  for(const [i,row] of draft.rows.entries())await open(i,async ({files})=>{
    assert.deepEqual(files.map(({path,sha256,bytes})=>({path,bytes,sha256})),row.files);
  });
  assert.deepEqual(await fs.readdir(stage),[]);
  assert.equal(isTrackedOwnerLaunchable({...plan,approved:false}),false);
  await assert.rejects(verifyReviewedUpdateWindow({...plan,preflightSHA256:hash('wrong')},root),/BASELINE_PIN/);
  for(const mutate of [
    doc=>delete doc.planned[0].oldOwners,
    doc=>doc.planned[0].oldOwners[0].recordSHA256=hash('another owner'),
    doc=>doc.planned[0].oldOwners[0].modId='other',
    doc=>doc.observedAtUTC='January 1, 2001',
    doc=>doc.observedAtUTC=doc.observedAtUTC.replace('Z','0001Z'),
  ]){
    const stale=structuredClone(observation);
    mutate(stale);
    const value=JSON.stringify(stale);
    await fs.writeFile(baseline,value);
    await assert.rejects(verifyReviewedUpdateWindow({...plan,preflightSHA256:hash(value)},root),/TRACKED_UPDATE_BASELINE/);
  }
  const changed=structuredClone(observation);
  changed.routeReview.archives[0].proofSHA256=hash('another archive');
  const replacement=JSON.stringify(changed);
  await fs.writeFile(baseline,replacement);
  await assert.rejects(verifyReviewedUpdateWindow({...plan,preflightSHA256:hash(replacement)},root),/UPDATE_BASELINE/);
  await fs.writeFile(baseline,bytes);
  await fs.writeFile(review,JSON.stringify({...input,sources:input.sources.slice(1)}));
  await assert.rejects(verifyReviewedUpdateWindow(plan,root),/UPDATE_REVIEW/);
  const original=path.join(downloads,draft.rows[0].selection.fileName);
  await fs.rename(original,original+'.old');
  await fs.copyFile(original+'.old',original);
  await assert.rejects(async()=>open(0,()=>assert.fail('stale generation')),/GENERATION|ARCHIVE_CHANGED/);
  const plain={...plan,schema:'tracked-owner-launch/1',appAsarSHA256:plainRenderer212(draft.packages).candidateAsarSHA256};
  assert.equal(isTrackedOwnerLaunchable(plain),false);
  delete plain.updateBaselineSHA256;
  delete plain.updateReviewSHA256;
  assert.equal(isTrackedOwnerLaunchable(plain),false);
  plain.rows=plain.rows.map(({requestSHA256,...row})=>({...row,requestSHA256:hash(JSON.stringify(row))}));
  assert.equal(isTrackedOwnerLaunchable(plain),true);
  assert.equal(isTrackedOwnerLaunchable({...plain,updateLocalDownloadIds:['legacy']}),false);
});
