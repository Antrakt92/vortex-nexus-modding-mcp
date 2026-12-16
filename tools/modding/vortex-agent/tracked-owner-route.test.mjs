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
import {row as rar} from './jinguji-test-fixture.mjs';

const windows=process.platform==='win32';
const hash=(data,algo='sha256')=>createHash(algo).update(data).digest('hex');
const gameId='cyberpunk2077',profileId='review',downloadId='tracked',requestId='download-123';
const zip={archiveFilename:'Fixture Mod.zip',modId:101,fileId:210,format:'zip',version:'1.0',downloadId,requestId,
  manifestSHA256:hash('fixture'),bytes:4,sha256:hash('PK\x03\x04'),md5:hash('PK\x03\x04','md5')};
const jinguji={archiveFilename:rar.selection.fileName,modId:8318,fileId:139622,format:'rar5',version:'2.11',
  downloadId,requestId,manifestSHA256:hash('fixture'),bytes:rar.selection.size,sha256:rar.archiveSHA256,md5:rar.selection.md5};

async function fixture(t,p=zip){
  const root=fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'route-test-');
  const gamePath=path.join(root,'game'),downloadPath=path.join(root,'downloads'),stagingPath=path.join(root,'staging');
  for(const dir of [gamePath,downloadPath,stagingPath])await fs.mkdir(dir);
  const bytes=p.format==='rar5'?await fs.readFile(process.env.VORTEX_JINGUJI_RAR5_FIXTURE):Buffer.from('PK\x03\x04');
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
  const run=(edit=()=>{})=>inspectTrackedOwnerWindow([p],profileId,async(name,args)=>{
    calls.push(name);
    let response;
    if(name==='read_collection_release_state')response=readCollectionReleaseState(api,selectors,args);
    else if(name==='read_tracked_nexus_original'||name==='reconcile_operation')response=await operations[name](args);
    else {assert.ok(Object.hasOwn(fixed,name));response=structuredClone(fixed[name]);}
    await edit(name,response,calls);
    return response;
  },{reviewRoute:true,includeBaseline:true});
  return {run,state,calls,gamePath};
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
