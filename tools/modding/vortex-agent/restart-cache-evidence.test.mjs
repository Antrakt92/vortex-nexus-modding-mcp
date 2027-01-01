import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdir,stat,writeFile,appendFile,rename} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {reviewedTrackedPins} from './collection-wizard-tracked.cjs';
import {cacheHost,initialCacheFixture,withLocalEvidence} from './tracked-window-fixture.mjs';
import {captureRestartCacheEvidence} from './restart-cache-evidence.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const hashState=state=>sha(JSON.stringify(state));
const windows={skip:process.platform!=='win32'};

async function fixture(t){
  const root=fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'restart-proof-');
  const scope={gameId:'cyberpunk2077',profileId:'active'}, {gameId,profileId}=scope;
  const context={...scope,filesystemIds:{}},reviewRoot=join(root,'reviews');
  await mkdir(reviewRoot);
  for(const key of ['gamePath','stagingPath','downloadPath']){
    const dir=context[key]=join(root,key);
    await mkdir(dir);
    const info=await stat(dir,{bigint:true});
    context.filesystemIds[key]=info.dev+':'+info.ino;
  }
  const manifest=join(context.gamePath,'vortex.deployment.json');
  await writeFile(manifest,'{}');
  const member={index:0,modId:100,fileId:101,archiveBytes:123,originalMD5:'d'.repeat(32),
    originalSHA256:sha('original'),tag:'demo',fileList:[]};
  const recipe=Buffer.from(JSON.stringify({mods:[{domainName:gameId,source:{type:'nexus',modId:100,
    fileId:101,fileSize:123,md5:member.originalMD5,tag:'demo'}}]}));
  const entries=[['r6/scripts/Example/Main.reds',Buffer.from('example')],['collection.json',recipe]];
  const zips=entries.map(e=>storedZip([e]));
  const review={schema:'required-nexus-collection-review/1',candidateArchiveSHA256:sha(zips[1]),
    candidateArchiveBytes:zips[1].length,recipeSHA256:sha(recipe),required:[member],patches:[],
    stagedRootFiles:{'collection.json':sha(recipe)}};
  const reviewText=JSON.stringify(review),trackedReviewSHA256=sha(reviewText);
  await writeFile(join(reviewRoot,trackedReviewSHA256+'.json'),reviewText);
  const native={settings:{profiles:{nextProfileId:profileId},automation:{deploy:true,install:false,enable:false,start:true,minimized:true}},
    persistent:{mods:{[gameId]:{}},profiles:{[profileId]:{id:profileId,gameId,modState:{}}},downloads:{files:{}}}};
  const cache=initialCacheFixture(gameId,profileId,{count:2});
  cache.prepare(native.persistent);
  const archives=[],staged=[];
  for(const [i,id] of cache.localIds.entries()){
    const item=native.persistent.downloads.files[id],modId=item.installed.modId;
    const owner=native.persistent.mods[gameId][modId];
    item.fileMD5=owner.attributes.fileMD5=createHash('md5').update(zips[i]).digest('hex');
    item.received=item.size=zips[i].length;
    if(i===1){
      owner.type='collection';
      owner.rules=[{type:'requires',phase:0,reference:{
        repo:{repository:'nexus',gameId,campaign:'collection',modId:member.modId,fileId:member.fileId},
        gameId,tag:member.tag,fileMD5:member.originalMD5,fileSize:member.archiveBytes},extra:{}}];
      reviewedTrackedPins(review,owner.rules);
    }
    archives.push(join(context.downloadPath,modId+'.zip'));
    staged.push(join(context.stagingPath,modId,entries[i][0]));
    await writeFile(archives[i],zips[i]);
    await mkdir(dirname(staged[i]),{recursive:true});
    await writeFile(staged[i],entries[i][1]);
  }
  const snapshot=()=>{
    const state=readCollectionReleaseState({getState:()=>native},{activeGameId:()=>gameId,activeProfileId:()=>profileId},scope);
    return {context,state,stateSHA256:hashState(state),deploymentManifestSHA256:sha('{}')};
  };
  const before=snapshot();
  cache.hydrate(native.persistent);
  const after=snapshot();
  const {input:{inventory,rendererLog,localInstalls}}=withLocalEvidence(
    {input:{plan:{},downloadMarkers:{},before,after},native},cache.localIds);
  const [local,stage]=localInstalls;
  for(const rec of localInstalls){
    Object.assign(rec,{protocol:'vortex-agent/1',enabledFlags:[],deployment:null,interlockCleared:false});
    rec.completion.at=rec.attempt.at='2025-12-30T00:00:00.000Z';
    rec.completion.payloadFilesVerified=1;
  }
  local.attempt.parameters.sha256=sha(zips[0]);
  stage.attempt.operation=stage.completion.operation='stage_reviewed_collection';
  stage.completion.trackedReviewSHA256=trackedReviewSHA256;
  delete stage.completion.archiveSha256Verified;
  delete stage.localInstall;
  stage.download=[];
  stage.attempt.parameters={...context,modId:stage.completion.modId,requestId:stage.attempt.requestId,
    trackedReviewSHA256,releaseBaseline:{candidateSHA256:sha(zips[1]),manifestSHA256:sha('{}'),stateSHA256:sha('old')}};
  const host=cacheHost(true),priorHost=cacheHost(),calls=[];
  priorHost.renderer.exe=priorHost.main.exe=host.main.exe;
  const packet={before,after,priorHost,host,rendererLog,requestIds:localInstalls.map(r=>r.attempt.requestId).reverse()};
  async function read(name,args){
    calls.push(name);
    if(name==='health'){assert.deepEqual(args,{});return context;}
    if(name==='read_native_preflight'){
      assert.deepEqual(args,{});
      return {context,appVersion:{available:true,value:'2.12.0'},nativeEffects:false};
    }
    if(name==='reconcile_operation'){
      assert.deepEqual(Object.keys(args),['requestId']);
      return localInstalls.find(r=>r.attempt.requestId===args.requestId);
    }
    assert.deepEqual(args,scope);
    if(name==='read_cleanup_inventory')return inventory;
    assert.equal(name,'read_collection_release_state');
    return after.state;
  }
  const options={reviewRoot,run:()=>{
    const {main,renderer}=cacheHost(true);
    return [renderer.pid,JSON.stringify({schema:'tracked-owner-process-census/1',rows:[main,renderer]}),renderer.pid].join('\n');
  }};
  const run=(reader=read)=>captureRestartCacheEvidence(reader,packet,options);
  return {root,calls,read,run,census:options.run,packet,local,stage,manifest,archives,staged,inventory,
    reviewFile:join(reviewRoot,trackedReviewSHA256+'.json')};
}

test('standalone restart reports incompleteness before reading the adapter',async()=>{
  let called=false;
  for(const packet of [undefined,null,{},[],{before:null},{before:{},after:null}]){
    await assert.rejects(captureRestartCacheEvidence(()=>{called=true;},packet,{reviewRoot:'.'}),
      /^Error: TRACKED_RESTART_CACHE_INPUT$/);
  }
  assert.equal(called,false);
});

test('a missing manifest reports a code without exposing its path',windows,async t=>{
  const {manifest,run}=await fixture(t);
  await rename(manifest,manifest+'.moved');
  await assert.rejects(run(),/^Error: TRACKED_RESTART_CACHE_FILE_UNAVAILABLE$/);
});

test('default review lookup follows the runtime workspace and never falls back to another copy',windows,async t=>{
  const {root,reviewFile,census,read,packet}=await fixture(t);
  const previous=process.env.NEXUS_RUNTIME_WORKSPACE;
  const runtime=join(root,'runtime'), reviews=join(runtime,'local-state','vortex-agent-build','collection-review');
  await mkdir(dirname(reviews),{recursive:true});
  await rename(dirname(reviewFile),reviews);
  try {
    process.env.NEXUS_RUNTIME_WORKSPACE=runtime;
    const capture=()=>captureRestartCacheEvidence(read,packet,{run:census});
    assert.equal((await capture()).status,'evidence_only');
    process.env.NEXUS_RUNTIME_WORKSPACE=root;
    await assert.rejects(capture(),/COLLECTION_WIZARD_|TRACKED_RESTART_CACHE_FILE_UNAVAILABLE/);
  } finally {
    if(previous===undefined)delete process.env.NEXUS_RUNTIME_WORKSPACE;
    else process.env.NEXUS_RUNTIME_WORKSPACE=previous;
  }
});

test('standalone restart observes active local and disabled collection on disk without any registration',windows,async t=>{
  const {run,packet,calls}=await fixture(t);
  const original=structuredClone(packet);
  const result=await run();
  assert.deepEqual(packet,original);
  assert.equal(result.status,'evidence_only');
  assert.equal(result.nativeEffects,false);
  assert.equal(result.settlementAllowed,false);
  assert.equal(result.retryAllowed,false);
  assert.equal(result.diskDeploymentVerified,false);
  assert.equal(result.priorHost.mainPid,packet.priorHost.main.pid);
  assert.deepEqual(result.rows.map(r=>r.changedFields),[['modInfo.source','modInfo.meta'],['modInfo.meta']]);
  assert.equal(calls.filter(n=>n==='read_collection_release_state').length,2);
  assert.equal(calls.filter(n=>n==='reconcile_operation').length,2);
  assert.doesNotMatch(JSON.stringify(result),/archivePath|Main\.reds|Fixture-DEV|lookup mod meta|collection\.json|[A-Z]:\\\\/i);
});

test('a Stage without an optional release baseline still requires its reviewed archive and entire tree',windows,async t=>{
  const {run,stage,archives}=await fixture(t);
  delete stage.attempt.parameters.releaseBaseline;
  assert.equal((await run()).rows.length,2);
  await appendFile(archives[1],'!');
  await assert.rejects(run(),/COLLECTION_WIZARD_PRIVATE_ROOT_/);
});

test('restart evidence rejects stale context, unrelated metadata, incomplete proofs, and earlier lookups',windows,async t=>{
  for(const modify of [
    f=>f.packet.host.renderer.pid++,
    f=>f.packet.priorHost=structuredClone(f.packet.host),
    f=>f.packet.priorHost=cacheHost(),
    f=>f.stage.completion.at=f.packet.host.main.creationCim,
    f=>f.local.completion.at='2026-01-01T04:05:06.000Z',
    f=>delete f.local.protocol,
    f=>delete f.local.interlockCleared,
    f=>delete f.local.enabledFlags,
    f=>delete f.stage.deployment,
    f=>delete f.packet.requestIds[0],
    f=>f.packet.requestIds.pop(),
    f=>f.packet.requestIds[0]=f.packet.requestIds[1],
    f=>f.packet.before.stateSHA256=sha('other'),
    f=>{const a=f.packet.after;a.state.automation.deploy=false;a.stateSHA256=hashState(a.state);},
    f=>f.packet.rendererLog=f.packet.rendererLog.replaceAll('2026-01-01T10:00:00','2026-01-01T00:00:02'),
    f=>f.packet.rendererLog='',
    f=>f.inventory.archives[0].nexusFileId=120,
    f=>f.local.terminalOperationVerified=false,
    f=>f.local.interlock={},
    f=>f.local.localInstall.enabled=false,
    f=>f.stage.attempt.parameters.releaseBaseline.candidateSHA256=sha('other'),
    f=>f.stage.completion.payloadFilesVerified++,
    f=>f.stage.attempt.parameters.profileId='other',
    f=>appendFile(f.manifest,'x'),
    f=>appendFile(f.archives[0],'x'),
    f=>appendFile(f.archives[1],'x'),
    f=>writeFile(f.staged[0],'changed'),
    f=>writeFile(f.staged[1],'changed'),
    f=>writeFile(join(dirname(f.staged[1]),'extra'),'x'),
  ]){
    const f=await fixture(t);
    await modify(f);
    await assert.rejects(f.run(),/TRACKED_|PROTECTED_STATE|COLLECTION_WIZARD_|LOCAL_ARCHIVE_|CACHE_|OWN_BINDER_/,String(modify));
  }
});

test('restart evidence checks both bookends and both trees after its last awaited read',windows,async t=>{
  for(const mutate of [
    ({staged})=>writeFile(staged[0],'changed'),
    ({staged})=>writeFile(staged[1],'changed'),
    ({archives})=>appendFile(archives[1],'x'),
    ({reviewFile})=>appendFile(reviewFile,' '),
    ({manifest})=>appendFile(manifest,'x'),
    ()=>({profileId:'other'}),
  ]){
    const f=await fixture(t);
    let count=0;
    await assert.rejects(f.run(async(name,args)=>{
      const value=await f.read(name,args);
      if(name==='read_collection_release_state' && ++count===2)return (await mutate(f))??value;
      return value;
    }),/TRACKED_|COLLECTION_WIZARD_|LOCAL_ARCHIVE_/,String(mutate));
    assert.equal(count,2);
  }
});
