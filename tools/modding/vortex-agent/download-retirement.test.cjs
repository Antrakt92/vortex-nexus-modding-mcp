'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {createOperations,identity} = require('./guard.cjs');
const {readDownloadRetirementReadiness,downloadRetirementPaths,MAX_RETIREMENT_PATH_LENGTH} = require('./download-retirement-readiness.cjs');
const {retireDownload} = require('./download-retirement.cjs');
const sha = data => createHash('sha256').update(data).digest('hex');

async function fixture(t, options={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-retire-fixture-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const [gamePath,stagingPath,downloadPath,receipts,bin]=['game','stage','downloads','receipts','bin'].map(n=>{
    const dir=path.join(root,n);
    fs.mkdirSync(dir);
    return dir;
  });
  const gameId='cyberpunk2077',profileId='primary',downloadId='synthetic-target',requestId='retirement-test-1';
  const file=options.filenameFor?.(downloadPath) ?? 'Synthetic.zip';
  const archivePath=path.join(downloadPath,file),data=Buffer.from('protected fixture content');
  fs.writeFileSync(archivePath,data);
  const manifest=path.join(gamePath,'vortex.deployment.json');
  fs.writeFileSync(manifest,'{}');
  const mod={state:'installed',archiveId:'unrelated',attributes:{version:'1.0'}};
  const state={settings:{profiles:{activeProfileId:profileId,nextProfileId:profileId},gameMode:{discovered:{[gameId]:{path:gamePath}}}},
    session:{notifications:{dialogs:[]},collections:{},base:{activity:{},toolsRunning:{}}},
    persistent:{profiles:{[profileId]:{gameId,modState:{unrelated:{enabled:true}}}},mods:{[gameId]:{unrelated:mod}},
      downloads:{checkpoints:{},files:{[downloadId]:{game:[gameId],state:'finished',localPath:file,size:data.length,
        modInfo:{nexus:{ids:{gameId,modId:11,fileId:22}}}}}},deployment:{needToDeploy:{[gameId]:false}},collections:{}}};
  const api={getState:()=>state};
  const selectors={activeGameId:s=>s.persistent.profiles[s.settings.profiles.activeProfileId]?.gameId,
    activeProfileId:s=>s.settings.profiles.activeProfileId,installPathForGame:()=>stagingPath,downloadPathForGame:()=>downloadPath};
  const util={findDownloadByRef:()=>undefined,getVortexPath:()=>root};
  const admit=async()=>({hostVersion:options.hostVersion ?? '2.11.0'});
  admit.revalidate=()=>{};
  const args={gameId,profileId,downloadId,nexusModId:11,nexusFileId:22,requestId,gamePath,stagingPath,downloadPath,
    filesystemIds:{gamePath:identity(gamePath),stagingPath:identity(stagingPath),downloadPath:identity(downloadPath)},
    archivePath,size:data.length,sha256:sha(data),manifestSHA256:sha('{}')};
  const pre=await readDownloadRetirementReadiness(api,selectors,util,args);
  args.archiveGenerationSHA256=pre.archiveGenerationSHA256;
  const called=[];
  const native={
    async stage({source,heldDirectory,sha256,size}) {
      const requestId=path.basename(heldDirectory).slice('vortex-mcp-retained-'.length);
      const downloadId=Object.keys(state.persistent.downloads.files).find(id=>state.persistent.downloads.files[id].localPath===path.basename(source));
      called.push('stage');
      const intent=JSON.parse(fs.readFileSync(path.join(receipts,`${requestId}.retirement-stage-intent.json`)));
      assert.equal(intent.archivePath,source);
      assert.equal(intent.sha256,sha256);
      assert(fs.existsSync(path.join(receipts,'unresolved.json')));
      const staged=path.join(heldDirectory,path.basename(source));
      fs.mkdirSync(heldDirectory);
      fs.renameSync(source,staged);
      if (!options.noWatcher) delete state.persistent.downloads.files[downloadId];
      options.afterStage?.(state,staged);
      return {file:staged,sha256,size,stageVerified:true};
    },
    async recycle({file,sha256,size}) {
      const requestId=path.basename(path.dirname(file)).slice('vortex-mcp-retained-'.length);
      called.push('recycle');
      assert(fs.existsSync(path.join(receipts,`${requestId}.retirement-recycle-intent.json`)));
      if (options.recycleError) throw Error('WINDOWS_RECYCLE_PROOF_UNAVAILABLE');
      fs.renameSync(file,path.join(bin,path.basename(file)));
      options.afterRecycle?.(state);
      return {file,sha256,size,recycled:true,recycleEntryVerified:true};
    },
  };
  const ops=createOperations(api,{},selectors,{receipts,stopped:()=>{},
    retireDownload:(args,effect,verify,dir,signal)=>retireDownload(api,selectors,util,args,undefined,admit,native,dir,effect,verify,
      {signal,timeoutMs:0,wait:async()=>{}})});
  return {api,selectors,util,args,ops,state,mod,manifest,receipts,bin,called,held:downloadRetirementPaths(downloadPath,archivePath,requestId).heldArchivePath};
}

for (const hostVersion of ['2.11.0','2.12.0']) test(hostVersion + ' guard commits a positively observed recycle and leaves protected data unchanged',async t=>{
  const f=await fixture(t,{hostVersion});
  const result=await f.ops.retire_download(f.args);
  assert.equal(result.archiveRecycled,true);
  assert.equal(result.downloadRecordRemoved,true);
  assert.equal(sha(fs.readFileSync(path.join(f.receipts,`${f.args.requestId}.retirement-recycle-result.json`))),result.recycleProofSHA256);
  const read=await f.ops.reconcile_operation(f.args);
  assert.equal(read.terminalOperationVerified,true);
  assert.equal(read.interlock,null);
  assert.equal(read.downloadRetirement.archivePresent,false);
  assert.equal(read.downloadRetirement.heldArchivePresent,false);
  assert.equal(read.downloadRetirement.recycleProofPresent,true);
  assert.equal(read.downloadRetirement.recordPresent,false);
  assert.equal(read.downloadRetirement.replayAllowed,false);
  assert.equal(sha(fs.readFileSync(path.join(f.bin,path.basename(f.args.archivePath)))),f.args.sha256);
  assert.equal(fs.readFileSync(f.manifest,'utf8'),'{}');
  assert.deepEqual(f.called,['stage','recycle']);
});

for (const [label,edit,reason] of [
  ['wrong archive generation',f=>{f.args.archiveGenerationSHA256='f'.repeat(64);},'ARCHIVE_PIN_CHANGED'],
  ['archive staged by another mod',f=>{f.mod.archiveId=f.args.downloadId;},'TARGET_IN_USE'],
  ['any live Vortex archive transfer',f=>{f.state.persistent.downloads.files.sibling={state:'started'};},'DOWNLOAD_ACTIVITY'],
  ['changed deployment manifest',f=>{fs.writeFileSync(f.manifest,'{"changed":true}');},'MANIFEST_CHANGED'],
]) {
  test(`pre-effect refusal for ${label}`,async t=>{
    const f=await fixture(t);
    edit(f);
    await assert.rejects(f.ops.retire_download(f.args),new RegExp(`DOWNLOAD_RETIRE_${reason}`));
    const read=await f.ops.reconcile_operation(f.args);
    assert.equal(read.failure.effectsMayHaveOccurred,false);
    assert.equal(read.interlock,null);
    assert.equal(read.downloadRetirement.recordPresent,true);
    assert.equal(read.downloadRetirement.archivePresent,true);
    assert.deepEqual(f.called,[]);
  });
}

for (const [label,options,reason,calls] of [
  ['missed watcher',{noWatcher:true},'DOWNLOAD_RETIRE_WATCHER_TIMEOUT',['stage']],
  ['unexpected profile drift',{afterStage:state=>{state.persistent.profiles.primary.modState.unrelated.enabled=false;}},'DOWNLOAD_RETIRE_PROTECTED_STATE_CHANGED',['stage']],
  ['unknown recycle result',{recycleError:true},'WINDOWS_RECYCLE_PROOF_UNAVAILABLE',['stage','recycle']],
]) {
  test(`retains the original attempt on ${label}`,async t=>{
    const f=await fixture(t,options);
    await assert.rejects(f.ops.retire_download(f.args),new RegExp(reason));
    const read=await f.ops.reconcile_operation(f.args);
    assert.equal(read.failure.effectsMayHaveOccurred,true);
    assert.equal(read.interlock.requestId,f.args.requestId);
    assert.equal(read.completion,null);
    assert.equal(read.downloadRetirement.archivePresent,false);
    assert.equal(read.downloadRetirement.heldArchivePresent,true);
    assert.equal(read.downloadRetirement.replayAllowed,false);
    assert.equal(sha(fs.readFileSync(f.held)),f.args.sha256);
    await assert.rejects(f.ops.retire_download({...f.args,requestId:'retirement-test-2'}),/UNRESOLVED_OPERATION_INTERLOCK/);
    assert.deepEqual(f.called,calls);
  });
}


test('client cancellation after staging preserves the held archive and does not start recycle',async t=>{
  const controller=new AbortController();
  const f=await fixture(t,{afterStage:()=>controller.abort()});
  await assert.rejects(f.ops.retire_download(f.args,controller.signal),/DOWNLOAD_RETIRE_REQUEST_CANCELLED/);
  const receipt=await f.ops.reconcile_operation(f.args);
  assert.equal(receipt.failure.effectsMayHaveOccurred,true);
  assert.equal(receipt.interlock.requestId,f.args.requestId);
  assert.equal(receipt.downloadRetirement.heldArchivePresent,true);
  assert.equal(receipt.downloadRetirement.recycleIntentPresent,false);
  assert.deepEqual(f.called,['stage']);
});

test('client cancellation during recycle still allows a verified terminal receipt',async t=>{
  const controller=new AbortController();
  const f=await fixture(t,{afterRecycle:()=>controller.abort()});
  const result=await f.ops.retire_download(f.args,controller.signal);
  assert.equal(result.archiveRecycled,true);
  const receipt=await f.ops.reconcile_operation(f.args);
  assert.equal(receipt.terminalOperationVerified,true);
  assert.equal(receipt.downloadRetirement.recycleProofVerified,true);
  assert.equal(receipt.failure,null);
  assert.equal(receipt.interlock,null);
  assert.deepEqual(f.called,['stage','recycle']);
});


test('client cancellation during recycle still refuses completion when protected state changes',async t=>{
  const controller=new AbortController();
  const f=await fixture(t,{afterRecycle:state=>{
    state.persistent.profiles.primary.modState.unrelated.enabled=false;
    controller.abort();
  }});
  await assert.rejects(f.ops.retire_download(f.args,controller.signal),/DOWNLOAD_RETIRE_PROTECTED_STATE_CHANGED/);
  const receipt=await f.ops.reconcile_operation(f.args);
  assert.equal(receipt.terminalOperationVerified,false);
  assert.equal(receipt.downloadRetirement.recycleProofPresent,true);
  assert.equal(receipt.failure.effectsMayHaveOccurred,true);
  assert.equal(receipt.interlock.requestId,f.args.requestId);
  assert.deepEqual(f.called,['stage','recycle']);
});


test('a requested retained path above the native cap is refused before arming',async t=>{
  let requestId;
  const f=await fixture(t,{filenameFor(dir){
    const base=downloadRetirementPaths(dir,path.join(dir,'p.zip'),'').heldArchivePath;
    const available=MAX_RETIREMENT_PATH_LENGTH+1-base.length;
    assert(available>=9, 'Fixture must fit the eight-character minimum request ID');
    requestId='r'.repeat(Math.min(80,available));
    return 'p'.repeat(1+available-requestId.length)+'.zip';
  }});
  f.args.requestId=requestId;
  assert.equal(downloadRetirementPaths(f.args.downloadPath,f.args.archivePath,requestId).heldArchivePath.length,
    MAX_RETIREMENT_PATH_LENGTH+1);
  await assert.rejects(f.ops.retire_download(f.args),/DOWNLOAD_RETIRE_ARCHIVE_PATH_TOO_LONG/);
  const result=await f.ops.reconcile_operation(f.args);
  assert.equal(result.interlock,null);
  assert.equal(result.downloadRetirement.stageIntentPresent,false);
  assert.deepEqual(f.called,[]);
});

test('reconciliation distinguishes valid retained native proof from an operation held in postflight',async t=>{
  const f=await fixture(t,{afterRecycle:state=>{state.persistent.profiles.primary.modState.unrelated.enabled=false;}});
  await assert.rejects(f.ops.retire_download(f.args),/DOWNLOAD_RETIRE_PROTECTED_STATE_CHANGED/);
  const result=await f.ops.reconcile_operation(f.args);
  assert.equal(result.completion,null);
  assert.equal(result.interlock.requestId,f.args.requestId);
  assert.equal(result.downloadRetirement.stageResultVerified,true);
  assert.equal(result.downloadRetirement.recycleProofVerified,true);
  assert.equal(result.downloadRetirement.replayAllowed,false);
});

test('reconciliation refuses a terminal proof with a missing prior phase',async t=>{
  const f=await fixture(t);
  await f.ops.retire_download(f.args);
  const name=path.join(f.receipts,`${f.args.requestId}.retirement-stage-result.json`);
  fs.renameSync(name,name+'.retained');
  const result=await f.ops.reconcile_operation(f.args);
  assert.equal(result.terminalOperationVerified,false);
  assert.equal(result.downloadRetirement.recycleProofVerified,false);
  assert(result.receiptIssues.includes('DOWNLOAD_RETIRE_PHASE_EVIDENCE_INVALID'));
});

const {cleanupInventory,cleanupBatch}=require('./cleanup-batch.cjs');
const {safe}=require('./serialization.cjs');

async function cleanupFixture(t){
  const f=await fixture(t,{hostVersion:'2.12.0'});
  const {gameId,profileId,gamePath,stagingPath,downloadPath,filesystemIds,manifestSHA256,...first}=f.args;
  const context={gameId,profileId,gamePath,stagingPath,downloadPath,filesystemIds,manifestSHA256};
  const files=f.state.persistent.downloads.files;
  const second={...first,requestId:'retirement-test-2',downloadId:'second',archivePath:path.join(downloadPath,'Second.zip'),
    nexusModId:12,nexusFileId:23};
  fs.copyFileSync(first.archivePath,second.archivePath);
  files.second={...files[first.downloadId],localPath:'Second.zip',modInfo:{nexus:{ids:{gameId,modId:12,fileId:23}}}};
  const admit=async()=>({hostVersion:'2.12.0'});
  admit.revalidate=()=>{};
  const deps={...f,admit,stop:()=>{}};
  second.archiveGenerationSHA256=(await readDownloadRetirementReadiness(f.api,f.selectors,f.util,{...context,...second})).archiveGenerationSHA256;
  const args={context,targets:[first,second]};
  const run=(apply=false,signal)=>cleanupBatch(deps,args,signal,apply);
  const review=await run();
  assert.equal(review.status,'reviewed',JSON.stringify(review));
  assert.deepEqual(f.called,[]);
  args.reviewSHA256=review.reviewSHA256;
  args.externalInputsAndRollbackExcluded=true;
  return {...f,run,args,first,second};
}

test('cleanup verifies both native receipts and never repeats a completed list',async t=>{
  const f=await cleanupFixture(t);
  const out=await f.run(true);
  assert.equal(out.status,'completed',JSON.stringify(out));
  assert.deepEqual(out.results.map(x=>x.status),['verified','verified']);
  assert.deepEqual((await f.run(true)).results.map(x=>x.status),['previously_verified','previously_verified']);
  assert.deepEqual(f.called,['stage','recycle','stage','recycle']);
  fs.writeFileSync(f.first.archivePath,'reappeared');
  assert.equal((await f.run(true)).status,'held');
  assert.equal(f.called.length,4);
});

test('cleanup preserves typed identifiers and statuses when an account name overlaps',async t=>{
  const f=await cleanupFixture(t);
  f.state.persistent.nexus={userInfo:{name:'retirement',label:'second',first:'verified',last:'completed'}};
  const review=await f.run();
  assert.deepEqual(safe(review,f.api,'read_cleanup_batch'),review);
  const result=await f.run(true);
  assert.equal(result.status,'completed');
  assert.deepEqual(safe(result,f.api,'apply_cleanup_batch'),result);
  assert.equal(safe(result,f.api).results[0].requestId,'[redacted]-test-1');
  const resumed=await f.run(true);
  assert.equal(resumed.results[0].status,'previously_verified');
  assert.deepEqual(safe(resumed,f.api,'apply_cleanup_batch'),resumed);
  assert.deepEqual(f.called,['stage','recycle','stage','recycle']);
});

test('cleanup curates only exact receipt fields and leaves failure codes subject to redaction',()=>{
  const row={requestId:'retire_123',downloadId:'test-download',status:'verified'};
  const report={status:'completed',results:[row]};
  const api={getState:()=>({persistent:{nexus:{userInfo:{name:'PRIVATE'}}}})};
  const serialize=(value,credentials)=>safe(value,api,'apply_cleanup_batch',credentials);
  for(const secret of ['retire_123','test-download','verified','completed'])
    assert.throws(()=>serialize(report,[secret]),/OPERATIONAL_SECRET_OVERLAP/);
  for(const invalid of [{requestId:'PRIVATE'},{downloadId:'C:/PRIVATE.zip'},{downloadId:'https://example.invalid'},
    {status:'PRIVATE'},{status:['verified']},{nested:{requestId:'PRIVATE_123'}}])
    assert.throws(()=>serialize({...report,results:[{...row,...invalid}]}),/OPERATIONAL_VALUE_NOT_CURATED/);
  assert.throws(()=>serialize({...report,status:'PRIVATE'}),/OPERATIONAL_VALUE_NOT_CURATED/);
  assert.throws(()=>serialize({...report,results:{0:row}}),/OPERATIONAL_VALUE_NOT_CURATED/);
  const held={status:'held',stoppedAt:0,code:'PRIVATE_REASON',results:[{...row,status:'uncertain'}]};
  assert.equal(serialize(held).code,'[redacted]_REASON');
  const second={...row,requestId:'retire_456',downloadId:'test-next',status:'previously_verified'};
  assert.throws(()=>serialize({...report,results:[row,second]}),/OPERATIONAL_VALUE_NOT_CURATED/);
  assert.throws(()=>serialize({...report,results:[row,row]}),/OPERATIONAL_VALUE_NOT_CURATED/);
  assert.throws(()=>safe({...held,results:[row]},api,'read_cleanup_batch'),/OPERATIONAL_VALUE_NOT_CURATED/);
  assert.deepEqual(serialize({...report,results:[second,row]}).results,[second,row]);
  // Preparation, dispatch and final receipt verification have distinct stop shapes.
  const heldPair=(a,b,stoppedAt=0)=>({...held,stoppedAt,results:[{...row,status:a},{...second,status:b}]});
  for (const [a,b,i] of [['uncertain','verified',0],['reviewed','verified',1],
    ['unstarted','reviewed',0],['verified','unstarted',1],['unstarted','unstarted',1],
    ['reviewed','uncertain',1],['uncertain','unstarted',0],['reviewed','unstarted',0]]) {
    assert.throws(()=>serialize(heldPair(a,b,i)),/OPERATIONAL_VALUE_NOT_CURATED/);
  }
  assert.throws(()=>safe(heldPair('unstarted','reviewed'),api,'read_cleanup_batch'),/OPERATIONAL_VALUE_NOT_CURATED/);
  for (const [a,b,i] of [['verified','verified',0],['previously_verified','previously_verified',0],
    ['uncertain','reviewed',0],['previously_verified','unstarted',1],['reviewed','unstarted',1],
    ['verified','reviewed',0],['verified','reviewed',1],['unstarted','unstarted',0]]) {
    const pair=heldPair(a,b,i);
    assert.deepEqual(serialize(pair).results,pair.results);
  }
});

test('read-only cleanup review binds both inventory shapes despite account-name overlap',async t=>{
  const {reviewCleanup}=await import('./reviewed-cleanup.mjs');
  const f=await cleanupFixture(t);
  const {context,targets}=f.args,{gameId,profileId}=context;
  const modId='Clean-Inventory-DEV1',downloadId='dev-copy',fileMD5='a'.repeat(32);
  const dev={...context,modId,downloadId,requestId:'review_dev_1',confirmedObsolete:true,keepArchive:true,
    size:1,sha256:sha('fixture'),reviewSHA256:sha('review')};
  f.mod.type='';
  f.state.persistent.mods[gameId][modId]={type:'',state:'installed',installationPath:modId,
    archiveId:downloadId,attributes:{fileMD5,version:'review'}};
  f.state.persistent.downloads.files[downloadId]={game:[gameId],state:'finished',size:1,fileMD5,
    localPath:modId+'.zip',installed:{gameId,modId}};
  f.state.persistent.nexus={userInfo:{name:'review',profile:profileId,game:gameId,alias:'second',
    dev:'DEV',file:downloadId}};
  const inventory=cleanupInventory(f.api,f.selectors,{testModReference:()=>false},{gameId,profileId});
  const preflight={verified:true,nativeEffects:false,requestId:dev.requestId,modIds:[modId],payloadFilesVerified:1};
  const read=async(name,args)=>{
    if(name==='reconcile_operation')return f.ops.reconcile_operation(args);
    if(name==='read_cleanup_batch')return safe(await f.run(),f.api,name);
    assert.equal(name,'read_cleanup_inventory');
    return safe(args.devReview?preflight:inventory,f.api,name);
  };
  const review=await reviewCleanup({context,archives:targets,devs:[dev]},read);
  assert.deepEqual(review.plan.devs,[dev]);
  assert.equal(review.plan.archives.length,2);
  assert.deepEqual(f.called,[]);
  const view=await read('read_cleanup_inventory',{});
  assert.equal(view.rows.find(r=>r.modId===modId).version,'[redacted]');
  for(const [record,secret] of [[inventory,'review'],[inventory,'second'],[preflight,'DEV']])
    assert.throws(()=>safe(record,f.api,'read_cleanup_inventory',[secret]),/OPERATIONAL_SECRET_OVERLAP/);
});

test('cleanup inventory keeps ordinary redaction for unrelated, untyped or misplaced values',()=>{
  const digest=sha('example'),api={getState:()=>({persistent:{nexus:{userInfo:{name:'PRIVATE',label:digest}}}})};
  const serialize=value=>safe(value,api,'read_cleanup_inventory');
  const report={metadataOnly:true,removalSupported:false,gameId:'cyberpunk2077',profileId:'main',
    rows:[{modId:'PRIVATE',downloadId:'PRIVATE',status:'held',reasons:['PRIVATE'],version:'PRIVATE',
      initialCacheProof:{recordSHA256:digest,initialSHA256:'PRIVATE',extra:digest}}],
    archives:[{downloadId:'C:/PRIVATE.zip',status:'needs_review',reasons:[]},
      {downloadId:'PRIVATE',status:'PRIVATE',reasons:[]}],families:[{current:['PRIVATE']}]};
  const {rows:[owner],archives,families}=serialize(report);
  assert.equal(owner.modId,'[redacted]');
  assert.equal(owner.downloadId,'[redacted]');
  assert.equal(owner.reasons[0],'[redacted]');
  assert.deepEqual(owner.initialCacheProof,{recordSHA256:digest,initialSHA256:'[redacted]',extra:'[redacted]'});
  assert.equal(archives[0].downloadId,'C:/[redacted].zip');
  assert.equal(archives[1].status,'[redacted]');
  assert.equal(archives[1].downloadId,'[redacted]');
  assert.equal(families[0].current[0],'[redacted]');
  const other={nativeEffects:false,verified:true,requestId:'PRIVATE-123',modIds:['PRIVATE'],payloadFilesVerified:1};
  assert.equal(serialize(other).requestId,'[redacted]-123');
  assert.equal(serialize(other).modIds[0],'[redacted]');
});

test('batch rechecks protected state inside the native guard before staging',async t=>{
  const f=await cleanupFixture(t);
  const retire=f.ops.retire_download;
  f.ops.retire_download=(...args)=>{
    f.mod.attributes.version='changed';
    return retire(...args);
  };
  const out=await f.run(true);
  assert.equal(out.status,'held');
  assert.equal(out.code,'CLEANUP_STATE_CHANGED');
  assert.deepEqual(f.called,[]);
});

test('lost acknowledgement resumes after verified prefix only',async t=>{
  const f=await cleanupFixture(t);
  const retire=f.ops.retire_download;
  f.ops.retire_download=async a=>{await retire(a);throw Error('LOST_RESPONSE');};
  const out=await f.run(true);
  assert.equal(out.status,'held');
  assert.deepEqual(out.results.map(x=>x.status),['uncertain','reviewed']);
  f.ops.retire_download=retire;
  assert.deepEqual((await f.run(true)).results.map(x=>x.status),['previously_verified','verified']);
  assert.deepEqual(f.called,['stage','recycle','stage','recycle']);
});

for(const [reason,drift] of Object.entries({
  profile:f=>{f.state.settings.profiles.activeProfileId='other';},
  busy:f=>{f.state.session.notifications.dialogs.push({});},
  cancelled:f=>{f.cancel.abort();},
  archive:f=>fs.appendFileSync(f.second.archivePath,'x'),
  manifest:f=>fs.appendFileSync(f.manifest,'x'),
  missingReview:f=>{delete f.args.externalInputsAndRollbackExcluded;},
  rollback:f=>{f.mod.attributes.modId=12;},
  anotherGame:f=>{f.state.persistent.mods.other={x:{state:'installed',archiveId:'second'}};},
  unknownReceipt:f=>fs.writeFileSync(path.join(f.receipts,f.second.requestId+'.attempt.json'),'{}'),
  conflict:f=>{f.mod.rules=[{type:'after',reference:{archiveId:'second'}}];}
}))test('cleanup stops before first dispatch on '+reason,async t=>{
  const f=await cleanupFixture(t);
  f.cancel=new AbortController();
  drift(f);
  assert.equal((await f.run(true,f.cancel.signal)).status,'held');
  assert.deepEqual(f.called,[]);
});

test('cleanup inventory groups 570 owners including disabled DEV, cross-profile use and shared archives',async t=>{
  const f=await cleanupFixture(t);
  const {gameId,profileId}=f.args.context;
  const {profiles,mods,downloads}=f.state.persistent;
  profiles.other={gameId,modState:{m1:{enabled:true}}};
  for(let i=1;i<570;i++) mods[gameId]['m'+i]={state:'installed',type:'',archiveId:'second',
    attributes:{source:'nexus',modId:12,version:String(i)}};
  f.mod.type='';
  for(let i=0;i<600;i++) downloads.files['dev'+i]={state:'finished',game:[gameId],size:1};
  const result=cleanupInventory(f.api,f.selectors,{testModReference:()=>false},{gameId,profileId});
  assert.equal(result.rows.length,570);
  assert.equal(result.archives.length,602);
  assert.ok(result.rows[1].reasons.includes('OTHER_PROFILE'));
  assert.ok(result.rows[1].reasons.includes('SHARED_ARCHIVE'));
  assert.equal(result.archives.at(-1).status,'held');
  assert.equal(result.removalSupported,false);
});
