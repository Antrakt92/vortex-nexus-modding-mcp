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
  return {args,ops,state,mod,manifest,receipts,bin,called,held:downloadRetirementPaths(downloadPath,archivePath,requestId).heldArchivePath};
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
