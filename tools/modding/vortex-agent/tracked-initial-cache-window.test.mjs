import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {captureInitialCacheRegistration} from './tracked-initial-cache-capture.mjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {fileURLToPath} from 'node:url';
import {appendFile,mkdir,stat,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {cacheHost,fixture,initialCacheFixture,withLocalEvidence} from './tracked-window-fixture.mjs';
import {inspectInitialCacheRegistration,initialCacheHostBinding} from './tracked-metadata-review.mjs';
import {inspectInitialCacheWindowEvidence,inspectTrackedWindowCounts} from './tracked-window-counts.mjs';

test('a stock renderer cannot report a consistent creation time in the future',()=>{
  const host=cacheHost(true),future=Date.now()+86400000;
  host.renderer.creationCim=new Date(future).toISOString();
  host.renderer.generation=String((BigInt(future)+11644473600000n)*10000n);
  assert.throws(()=>initialCacheHostBinding(host),/INITIAL_HOST/);
});

// Produce the two observations with the actual projection readers. The only
// older owner remains active while both new Nexus owners register disabled.
function observations(plan,{scope,context,manifest},zip){
  const {gameId,profileId}=scope;
  const cache=initialCacheFixture(gameId,profileId,{count:1});
  const mods={},files={},profiles={[profileId]:{id:profileId,gameId,modState:{}}};
  const native={settings:{profiles:{nextProfileId:profileId},
    automation:{deploy:false,start:false,enable:false,install:false,minimized:true}},
    persistent:{profiles,mods:{[gameId]:mods},downloads:{files}}};
  const api={getState:()=>native},selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const observe=()=>{
    const state=readCollectionReleaseState(api,selectors,scope);
    return {context,state,deploymentManifestSHA256:manifest,
      stateSHA256:createHash('sha256').update(JSON.stringify(state)).digest('hex')};
  };
  for(const {selection:s} of plan.rows)
    files[s.downloadId]={state:'finished',game:[gameId],size:s.size,localPath:s.fileName};
  cache.prepare(native.persistent);
  if(zip){
    const file=files[cache.localIds[0]];
    file.fileMD5=mods[file.installed.modId].attributes.fileMD5=createHash('md5').update(zip).digest('hex');
    file.received=file.size=zip.length;
  }
  const before=observe();
  cache.hydrate(native.persistent);
  const markers=plan.rows.map(({selection:s})=>{
    const {ownerId,downloadId,nexusModId,nexusFileId,version,md5,size}=s;
    mods[ownerId]={id:ownerId,state:'installed',archiveId:downloadId,installationPath:ownerId,type:'',
      attributes:{modId:nexusModId,fileId:nexusFileId,version,fileMD5:md5,source:'nexus',downloadGame:gameId}};
    files[downloadId].installed={gameId,modId:ownerId};
    return {nexusModId,nexusFileId,availability:'finished',duplicateCandidates:false,
      candidates:[{downloadId,state:'finished',size,installedModId:ownerId}]};
  });
  const packet={plan,before,after:observe(),host:cacheHost(),
    downloadMarkers:{status:'ok',observationComplete:true,context,gameId,errors:[],files:markers}};
  const {input}=withLocalEvidence({input:packet,native},cache.localIds);
  // A prior local install, then a lookup inside the candidate's process window.
  const rec=input.localInstalls[0];
  rec.attempt.at=rec.completion.at='2025-12-31T12:00:00.000Z';
  input.rendererLog='2026-01-01T00:00:15.000Z'+input.rendererLog.slice(24);
  return input;
}

async function retained(t,edit=()=>{},stamp,late=false){
  let plan,input,stock;
  const pins=await fixture(t,2,{late,edit(name,row){
    if(name==='LAUNCH.json')plan=JSON.parse(JSON.stringify(row));
    if(name==='before-native.json'){
      input=observations(plan,row);
      if(stamp)input.rendererLog=stamp+input.rendererLog.slice(24);
      stock={...structuredClone(input),host:cacheHost(true)};
      row.stateSHA=input.before.stateSHA256;
    }
    if(row?.comparison){
      row.snapshot.stateSHA=input.after.stateSHA256;
      row.snapshot.inventoryCount=input.downloadMarkers.inventoryCount;
      row.comparison=inspectInitialCacheRegistration(name==='restore/PERSISTED-READBACK.json'?stock:input);
      edit(row);
    }
  }});
  return {pins,pair:{candidate:input,stock}};
}

test('a complete plain ZIP window admits first cache evidence only with both observations',async t=>{
  const {pins,pair}=await retained(t);
  await assert.rejects(inspectTrackedWindowCounts(pins),/TRACKED_COUNTS_READBACK/);
  const {counts,revalidate}=await inspectInitialCacheWindowEvidence(pins,pair);
  assert.equal(counts.schema,'tracked-initial-cache-counts/1');
  assert.equal(counts.status,'evidence_only');
  assert.equal(counts.initialCaches,1);
  assert.equal(counts.released,2);
  assert.equal(counts.installedDisabled,2);
  assert.equal(counts.stagedFiles,2);
  assert.equal(counts.strictReadbackRefused,true);
  assert.equal(counts.strictCode,'TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED');
  assert.equal(counts.nativeEffects,false);
  assert.equal(counts.retryAllowed,false);
  assert.equal(counts.settlementAllowed,false);
  await revalidate();
  await assert.rejects(inspectInitialCacheWindowEvidence(pins,{stock:pair.stock}),/TRACKED_COUNTS_INITIAL_CACHE/);
  for(const edit of [
    x=>x.stock=structuredClone(x.candidate),
    x=>x.candidate.host.renderer.pid++,
    x=>x.candidate.host.main.pid++,
    x=>x.stock.host.main.generation=String(BigInt(x.stock.host.main.generation)+1n),
  ]){
    const changed=structuredClone(pair);
    edit(changed);
    await assert.rejects(inspectInitialCacheWindowEvidence(pins,changed),/TRACKED_COUNTS_INITIAL_(HOST|RENDERER)/);
  }
  const swapped=structuredClone(pair);
  const rec=swapped.stock.localInstalls[0];
  rec.attempt.requestId=rec.completion.requestId=rec.attempt.parameters.requestId='install-alt-01';
  inspectInitialCacheRegistration(swapped.stock);
  await assert.rejects(inspectInitialCacheWindowEvidence(pins,swapped),/TRACKED_DRIFT_INITIAL_CHANGED/);
  const checking=inspectInitialCacheWindowEvidence(pins,pair);
  pair.stock.downloadMarkers.files[1].candidates[0].installedModId=pair.stock.localInstalls[0].completion.modId;
  await checking; // The pair is snapshotted before asynchronous ledger reads.
  await assert.rejects(inspectInitialCacheWindowEvidence(pins,pair),/TRACKED_READBACK_ARCHIVE_MARKER_MISMATCH/);
  await appendFile(join(dirname(pins.file),'restore','PERSISTED-READBACK.json'),' ');
  await assert.rejects(revalidate(),/TRACKED_COUNTS_CHANGED/);
});

test('matching but altered persisted comparisons cannot replace recomputed cache proof',async t=>{
  const {pins,pair}=await retained(t,row=>{row.comparison.installed[0].enabled=true;});
  await assert.rejects(inspectInitialCacheWindowEvidence(pins,pair),/TRACKED_COUNTS_/);
});

test('capture reads only local proofs, rechecks actual ZIP and staged bytes and stops on drift',
  {skip:process.platform!=='win32'},async t=>{
  const root=fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'cache-test-');
  const scope={gameId:'cyberpunk2077',profileId:'live'},context={...scope,filesystemIds:{}};
  for(const key of ['gamePath','stagingPath','downloadPath']){
    context[key]=join(root,key);
    await mkdir(context[key]);
    const info=await stat(context[key],{bigint:true});
    context.filesystemIds[key]=info.dev+':'+info.ino;
  }
  const manifest='a'.repeat(64),member='r6/scripts/Example/Main.reds',content=Buffer.from('example');
  const zip=storedZip([[member,content]]);
  const plan={...scope,schema:'tracked-owner-launch/1',appVersion:'2.12.0',deploymentManifestSHA256:manifest,
    game:context.gamePath,stage:context.stagingPath,downloads:context.downloadPath,
    rows:[{format:'zip',selection:{profileId:scope.profileId,ownerId:'New',downloadId:'tracked',
      nexusModId:101,nexusFileId:102,fileName:'new.zip',version:'1.0',size:21,md5:'b'.repeat(32)}}]};
  const {before,after,downloadMarkers,rendererLog,inventory,localInstalls}=observations(plan,{context,scope,manifest},zip);
  const rec=localInstalls[0],{completion,attempt}=rec;
  completion.payloadFilesVerified=1;
  attempt.parameters.sha256=createHash('sha256').update(zip).digest('hex');
  const archive=join(plan.downloads,completion.modId+'.zip'),staged=join(plan.stage,completion.modId,member);
  await mkdir(dirname(staged),{recursive:true});
  await writeFile(archive,zip);
  await writeFile(staged,content);
  const packet={plan,before,after,downloadMarkers,rendererLog,requestIds:[attempt.requestId]};
  let observationsRead=0;
  const read=async(name,args)=>{
    if(name==='health'){assert.deepEqual(args,{});return context;}
    if(name==='reconcile_operation'){assert.deepEqual(args,{requestId:attempt.requestId});return rec;}
    assert.deepEqual(args,scope);
    if(name==='read_cleanup_inventory')return inventory;
    assert.equal(name,'read_collection_release_state');
    observationsRead++;
    return after.state;
  };
  let samples=0;
  const capture=(reader,packet,edit=()=>{})=>captureInitialCacheRegistration(reader,packet,{run(){
    const {main,renderer}=cacheHost();
    edit(++samples,main,renderer);
    return [renderer.pid,JSON.stringify({schema:'tracked-owner-process-census/1',rows:[main,renderer]}),renderer.pid].join('\n');
  }});
  const result=await capture(read,packet);
  assert.equal(samples,2);
  assert.deepEqual(result.input.host,cacheHost());
  assert.equal(result.comparison.installed.length,1);
  assert.equal(observationsRead,2);
  assert.deepEqual(inspectInitialCacheRegistration(result.input),result.comparison);
  await assert.rejects(capture(async(...args)=>{
    const value=await read(...args);
    return observationsRead===4?{...value,profileId:'elsewhere'}:value;
  },packet),/CAPTURE_CHANGED/);
  let healthReads=0;
  await assert.rejects(capture(async(name,args)=>{
    const value=await read(name,args);
    return name==='health' && ++healthReads===2?{...value,downloadPath:root}:value;
  },packet),/CONTEXT_CHANGED/);
  for(const edit of [
    (main,renderer)=>{renderer.parent=++main.pid;},
    main=>main.generation=String(BigInt(main.generation)+1n),
    (_,renderer)=>renderer.pid++,
    (_,renderer)=>renderer.parent++,
  ]){
    samples=0;
    await assert.rejects(capture(read,packet,(n,...args)=>{if(n===2)edit(...args);}),/CAPTURE_HOST/);
  }
  await writeFile(staged,'changed');
  await assert.rejects(capture(read,packet),/STAGED_BYTES/);
  await writeFile(staged,content);
  await appendFile(archive,'!');
  await assert.rejects(capture(read,packet),/SIZE_MISMATCH/);
});

test('a genuine local lookup outside the registering process window stays held',async t=>{
  for(const stamp of ['2025-12-31T23:59:50.000Z','2026-01-01T00:01:04.000Z']){
    const {pins,pair}=await retained(t,undefined,stamp);
    await assert.rejects(inspectInitialCacheWindowEvidence(pins,pair),/LOOKUP_TIME/);
  }
});

test('late cache evidence binds the renderer that owns the stock listener',async t=>{
  const {pins,pair}=await retained(t,undefined,undefined,true);
  const result=await inspectInitialCacheWindowEvidence({...pins,late:true},pair);
  assert.equal(result.counts.lateObservation,true);
  pair.stock.host.renderer.pid++;
  await assert.rejects(inspectInitialCacheWindowEvidence({...pins,late:true},pair),/INITIAL_RENDERER/);
});
