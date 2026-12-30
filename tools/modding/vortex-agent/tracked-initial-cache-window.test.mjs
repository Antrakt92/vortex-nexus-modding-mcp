import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {captureInitialCacheRegistration} from './tracked-initial-cache-capture.mjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {fileURLToPath} from 'node:url';
import {appendFile,mkdir,stat,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {cacheHost,observations,retained} from './tracked-window-fixture.mjs';
import {inspectInitialCacheRegistration,initialCacheHostBinding} from './tracked-metadata-review.mjs';
import {inspectInitialCacheWindowEvidence,inspectTrackedWindowCounts} from './tracked-window-counts.mjs';

test('a stock renderer cannot report a consistent creation time in the future',()=>{
  const host=cacheHost(true),future=Date.now()+86400000;
  host.renderer.creationCim=new Date(future).toISOString();
  host.renderer.generation=String((BigInt(future)+11644473600000n)*10000n);
  assert.throws(()=>initialCacheHostBinding(host),/INITIAL_HOST/);
});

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

test('matching synthetic owner digests cannot override actual stock records',async t=>{
  const {pins,pair}=await retained(t,row=>{row.ownerDigests[0]='0'.repeat(64);});
  await assert.rejects(inspectInitialCacheWindowEvidence(pins,pair),/TRACKED_COUNTS_INITIAL_OWNERS/);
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
  const plan={...scope,deploymentPending:false,schema:'tracked-owner-launch/1',appVersion:'2.12.0',deploymentManifestSHA256:manifest,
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
  await exerciseStock(result.input,scope);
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

async function exerciseStock(stock,scope){
  const {verifyStock}=await import('./tracked-cache-stock.mjs');
  const {plan,before,after,inventory,localInstalls}=stock;
  const {context}=before,{main,renderer}=stock.host=cacheHost(true);
  const row=plan.rows[0],s=row.selection,requestId='original-1';
  const {downloadId,nexusModId,nexusFileId,size}=s;
  row.archiveSHA256='c'.repeat(64);
  row.archiveGenerationSHA256='d'.repeat(64);
  const original={...context,nexusModId,nexusFileId,size,sha256:row.archiveSHA256};
  const baselineBytes=Buffer.from(JSON.stringify({schema:'tracked-side-by-side-window-observation/1',
    baseline:before,autoDeploy:false,context,protectedStateSHA256:before.stateSHA256,
    deploymentManifestSHA256:before.deploymentManifestSHA256,planned:[{...row,...s,archiveName:s.fileName,
      archiveBytes:size,occupied:false,expectedEnabled:false}]}));
  const sha=x=>createHash('sha256').update(x).digest('hex');
  plan.preflightSHA256=sha(baselineBytes);
  const post={snapshot:{main,context,stateSHA:after.stateSHA256,bundle:'f'.repeat(64)},
    comparison:inspectInitialCacheRegistration(stock),staging:{verified:true}};
  const rows=[{id:downloadId,gameId:scope.gameId,nexusModId,nexusFileId,size,identityVerified:true,
    identityAmbiguous:false,state:'finished',installedModId:s.ownerId},
    {id:'dev-00',state:'finished',installedModId:'Fixture-DEV-0'}];
  const answers={
    health:{...context,inventoryPageVersion:1,protocol:'vortex-agent/1',rendererAppVersion:'2.12.0'},
    read_collection_release_state:after.state,read_cleanup_inventory:inventory,
    read_native_dialog:{schema:'native-dialog-readiness/1',status:'empty',queueSize:0,eligibleActions:[]},
    read_local_install_readiness:{hostVersion:'2.12.0',sourceAdmissionVerified:true,localArchiveInstallSupported:true,nativeEffects:false},
    read_collection_health:{collectionSession:{present:false}},
    read_deployment_automation:{...scope,enabled:false,idle:true,pendingDeployment:false,nativeEffects:false},
    read_native_host_activity:{...scope,nativeEffects:false,activity:{available:true,runningToolCount:0,
      modActivityCount:0,otherActivityCount:0,deploying:false,purging:false,deploymentPending:false}},
    read_native_preflight:{context,nativeEffects:false,appVersion:{available:true,value:'2.12.0'},updater:{available:true,state:'idle'}},
    read_tracked_nexus_original:{...original,downloadId,format:'zip',archiveSha256Verified:true,md5:s.md5,
      archiveGenerationSHA256:row.archiveGenerationSHA256,archiveFilenameSHA256:sha(s.fileName)},
  };
  const download={terminalOperationVerified:true,adapterTerminalReceiptObserved:true,incompleteCompletionObserved:false,
    receiptIssues:[],failure:null,interlock:null,download:[{id:downloadId,state:'finished',terminalObserved:true}],
    attempt:{operation:'download_nexus',requestId,parameters:{...original,requestId,reuseOnly:false}},
    completion:{operation:'download_nexus',operationCompleted:true,downloadId,requestId,archiveSha256Verified:true,autoInstall:false}};
  let hashes=0,checks=0;
  const services={
    async transport(method,{name,arguments:args}){
      assert.equal(method,'tools/call');
      const value=name==='read_inventory_page'?{...args,rows,total:2,generationSHA256:'e'.repeat(64)}
        :name==='reconcile_operation'?(args.requestId===requestId?download:localInstalls[0]):answers[name];
      assert.ok(value,name);
      return {content:[{type:'text',text:JSON.stringify(value)}]};
    },
    observeHost:()=>({stockExecutable:main.exe,adapterSHA256:post.snapshot.bundle,generation:'1:2:3:4',
      processes:[main,renderer],listenerPid:renderer.pid}),
    run:()=>[renderer.pid,JSON.stringify({schema:'tracked-owner-process-census/1',rows:[main,renderer]}),renderer.pid].join('\n'),
    proveStage:()=>post.staging,
    proveDisk:()=>{hashes++;return {recheck(){checks++;},physicalSHA256:'e'.repeat(64)};},
  };
  const memo={},verify=()=>verifyStock({plan,post,baselineBytes,requestIds:[requestId]},{stock},[],memo,services);
  await verify();
  await verify();
  assert.equal(hashes,1);
  assert.equal(checks,4);
  answers.read_deployment_automation.idle=false;
  await assert.rejects(verify(),/BUSY/);
}
