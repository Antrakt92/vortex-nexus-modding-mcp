import {test} from 'node:test';
import assert from 'node:assert/strict';
import {retireReviewedDevs} from './dev-retirement-batch.mjs';
import path from 'node:path';

const rows=[1,2].map(n=>({gameId:'cyberpunk2077',profileId:'active',requestId:'reviewed_'+n,
  gamePath:path.resolve('game'),downloadPath:path.resolve('zip'),stagingPath:path.resolve('stage'),
  filesystemIds:{gamePath:'1:1',downloadPath:'1:2',stagingPath:'1:3'},
  modId:'Clean-Inventory-DEV-'+n,downloadId:'zip'+n,size:1,sha256:'1'.repeat(64),
  manifestSHA256:'2'.repeat(64),reviewSHA256:'3'.repeat(64),confirmedObsolete:true,keepArchive:true}));
function mock(fault={}){
  const effects=[];
  return {effects,verify:done=>{if(fault.drift&&done.length)throw Error('drift');return rows[0].manifestSHA256;},
    record:()=>{if(fault.write)throw Error('disk');},
    call:(name,a)=>{
      if(name==='retire_local_dev'){effects.push(a.modId);throw Error('timeout');}
      const parameters=rows.find(r=>r.requestId===a.requestId);
      return {...devProof(parameters),...fault};
    }};
}
test('lost response uses original proof without a second removal',async()=>{
  const io=mock();assert.equal((await retireReviewedDevs(rows,io)).length,2);
  assert.deepEqual(io.effects,rows.map(r=>r.modId));
});
test('refuse entire list before effects',async()=>{
  for(const delta of [{profileId:'other'},{keepArchive:false},{confirmedObsolete:false},{modId:'Release'},{downloadId:'zip1'}]){
    const io=mock();await assert.rejects(retireReviewedDevs([rows[0],{...rows[1],...delta}],io));assert.equal(io.effects.length,0);
  }
});
test('stop before next owner on any uncertain outcome',async()=>{
  for(const fault of [{interlock:{}},{drift:true},{attempt:{parameters:{}}},{write:true},{receiptIssues:['partial']},{terminalOperationVerified:false}]){
    const io=mock(fault);await assert.rejects(retireReviewedDevs(rows,io));assert.equal(io.effects.length,fault.write?0:1);
  }
});

import {reviewCleanup,applyReviewedCleanup} from './reviewed-cleanup.mjs';
const unused={protocol:'vortex-agent/1',receiptIssues:[],incompleteCompletionObserved:false,
  adapterTerminalReceiptObserved:false,terminalOperationVerified:false,
  attempt:null,completion:null,failure:null,interlock:null};
const groupIds=row=>[row,...(row.additional??[])].map(r=>r.modId);
function devProof(parameters){
  const {requestId,gameId,profileId,modId,downloadId,additional}=parameters;
  const identity={protocol:unused.protocol,receiptVersion:VERSION,requestId,gameId,profileId,
    operation:'retire_local_dev',at:'2026-01-01T00:00:00.000Z'};
  return {...unused,adapterTerminalReceiptObserved:true,terminalOperationVerified:true,
    attempt:{...identity,parameters},
    completion:{...identity,operationCompleted:true,diskDeploymentVerified:false,verificationRequired:VERIFICATION,
      modId,downloadId,...(additional?{modIds:groupIds(parameters)}:{}),payloadFilesVerified:1,
      archiveSha256Verified:true,protectedStatePreserved:true}};
}
function mixed(devs=rows){
  const context=Object.fromEntries(['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds','manifestSHA256'].map(k=>[k,rows[0][k]]));
  const archives=[{downloadId:'unused',requestId:'free_archive',size:3,nexusModId:1,nexusFileId:2}];
  const inv={...context,rows:devs.map(r=>({...r,status:'needs_dev_review',archiveBytes:1,reasons:[]})),
    archives:[{...archives[0],status:'needs_review',archiveBytes:3,reasons:[]}]};
  const calls=[];
  let parameters;
  async function call(name,args){
    calls.push(name);
    if(name==='read_cleanup_inventory' && args.devReview)return {verified:true,nativeEffects:false,
      requestId:args.devReview.requestId,modIds:groupIds(args.devReview)};
    if(name==='read_cleanup_inventory')return inv;
    const results=status=>archives.map(({requestId,downloadId})=>({requestId,downloadId,status}));
    if(name==='read_cleanup_batch')return {status:'reviewed',reviewSHA256:'a'.repeat(64),results:results('reviewed')};
    if(name==='apply_cleanup_batch')return {status:'completed',results:results('verified')};
    if(name==='retire_local_dev'){parameters=args;throw Error('response lost');}
    assert.equal(name,'reconcile_operation');
    if(!parameters)return unused;
    return devProof(parameters);
  }
  return {input:{context,devs,archives},inv,calls,call,verify:()=>context.manifestSHA256,
    record:()=>{},externalInputsAndRollbackExcluded:true};
}
test('mixed cleanup groups two DEV owners, separate archive, one lost response',async()=>{
  const io=mixed(),plan=await reviewCleanup(io.input,io.call);
  const report=await applyReviewedCleanup(plan,io);
  assert.equal(report.retired.length,2);
  assert.equal(report.recycled.length,1);
  assert.equal(io.calls.filter(name=>name==='retire_local_dev').length,1);
});

test('a stale, duplicated or incomplete review cannot clear even the first archive',async()=>{
  const io=mixed();
  io.input.archives.push({...io.input.archives[0],requestId:'free_archive2',downloadId:'unused2'});
  io.inv.archives.push({...io.inv.archives[0],downloadId:'unused2'});
  const valid=await reviewCleanup(io.input,io.call);
  for(const change of [
    r=>r.results.reverse(),r=>r.results.pop(),r=>r.results[1]=r.results[0],
    r=>r.results[1].requestId='wrong_request',r=>delete r.results,
    r=>r.results[0].status='verified',r=>r.results[0].extra=0,
  ]){
    const call=async(name,args)=>{
      const report=await io.call(name,args);
      if(name==='read_cleanup_batch')change(report);
      return report;
    };
    await assert.rejects(applyReviewedCleanup(valid,{...io,call}),/ARCHIVE_PREFLIGHT_FAILED/,String(change));
    assert(!io.calls.includes('apply_cleanup_batch'));
    assert(!io.calls.includes('retire_local_dev'));
  }
});
test('DEV review requires the exact shared context before any adapter read',async()=>{
  for(const withArchives of [false,true]){
    const io=mixed();
    const input=structuredClone(io.input);
    if(!withArchives)input.archives=[];
    const {context}=input;
    const invalid=['filesystemIds','gamePath','downloadPath','stagingPath','manifestSHA256','gameId','profileId'].map(key=>{
      const partial={...context};
      delete partial[key];
      return partial;
    });
    invalid.push({...context,keepArchive:true},
      {...context,filesystemIds:{...context.filesystemIds,stagingPath:'1:4'}},
      {...context,manifestSHA256:'a'.repeat(64)});
    for(const changed of invalid){
      await assert.rejects(reviewCleanup({...input,context:changed},io.call),/DEV_CONTEXT_MISMATCH/);
      assert.deepEqual(io.calls,[]);
    }
    await reviewCleanup(input,io.call);
    assert.equal(io.calls[0],'read_cleanup_inventory');
  }
});
test('review binds the original inputs across asynchronous reads',async()=>{
  const io=mixed(structuredClone(rows));
  const review=reviewCleanup(io.input,io.call);
  io.input.devs[0].requestId='unchecked';
  assert.equal((await review).plan.devs[0].requestId,rows[0].requestId);
});
test('refuse held rows, changed plans and protected inputs before any archive removal',async()=>{
  for(const change of [
    (io,p)=>p.plan.devs[1].size++,
    io=>io.inv.rows[1].reasons.push('OTHER_PROFILE'),
    io=>io.inv.archives[0].status='held',
    io=>io.externalInputsAndRollbackExcluded=false]){
    const io=mixed(),p=await reviewCleanup(io.input,io.call);
    change(io,p);
    await assert.rejects(applyReviewedCleanup(p,io));
    assert(!io.calls.includes('apply_cleanup_batch'));
  }
  const io=mixed();
  await assert.rejects(reviewCleanup({...io.input,protectedIds:['zip1']},io.call));
});

import {compareCleanupSnapshots} from './reviewed-cleanup.mjs';
import release from './collection-release-state.cjs';
test('exact first negative lookup only, no extra changes, no missing external evidence',()=>{
  const {gameId,profileId,modId,downloadId}=rows[0],fileMD5='a'.repeat(32);
  const owner={id:modId,archiveId:downloadId,installationPath:modId,state:'installed',attributes:{downloadGame:gameId,fileMD5}};
  const file={game:[gameId],installed:{gameId,modId},state:'finished',fileMD5,fileTime:1234,
    localPath:modId+'.zip',received:1,size:1,urls:[],modInfo:{}};
  const snapshot=()=>({gameId,profileId,raw:{mods:[owner],downloads:[{id:downloadId,recordSHA256:release.modRecordDigest(file)}]}});
  const before=snapshot();
  file.modInfo={source:'unknown',meta:{fileMD5,fileSizeBytes:1,gameId,fileVersion:'',sourceURI:'',expires:1234}};
  const after=snapshot(),proof=release.initialCacheProof(downloadId,file,gameId,owner);
  const inventory={gameId,profileId,rows:[{modId,downloadId,initialCacheProof:proof}]};
  const verifiedLocal=[{modId,downloadId,archiveVerified:true,stagingVerified:true,receiptVerified:true,lookupVerified:true,
    beforeSHA256:before.raw.downloads[0].recordSHA256,afterSHA256:after.raw.downloads[0].recordSHA256}];
  assert.equal(compareCleanupSnapshots(before,after,{inventory,verifiedLocal}).length,1);
  assert.throws(()=>compareCleanupSnapshots(before,after,{inventory}));
  // A contradictory proof must not disappear behind a successful find/filter.
  const extra={...verifiedLocal[0],modId:'another-owner'};
  assert.throws(()=>compareCleanupSnapshots(before,after,{inventory,verifiedLocal:[...verifiedLocal,extra]}),/CACHE_EVIDENCE/);
  for(const snapshot of [before,after])snapshot.raw.mods.push({...owner,id:'shared-owner'});
  assert.throws(()=>compareCleanupSnapshots(before,after,{inventory,verifiedLocal}),/CACHE_OWNER/);
  for(const snapshot of [before,after])snapshot.raw.mods.pop();
  for(const snapshot of [before,after])snapshot.raw.downloads.push({...snapshot.raw.downloads[0]});
  assert.throws(()=>compareCleanupSnapshots(before,after,{inventory,verifiedLocal}),/DUPLICATE_DOWNLOAD/);
  for(const snapshot of [before,after])snapshot.raw.downloads.pop();
  file.modInfo.meta.extra=1;
  assert.equal(release.initialCacheProof(downloadId,file,gameId,owner),null);
  assert.throws(()=>compareCleanupSnapshots(before,snapshot(),{inventory,verifiedLocal}));
});

import {shortlistCleanup} from './reviewed-cleanup.mjs';
import {validateDevPlan} from './dev-retirement-batch.mjs';
import {validParameters,VERSION,VERIFICATION} from './receipts.cjs';
test('duplicate hints never override protected inputs or dependencies',()=>{
  const io=mixed();
  io.inv.rows[0].sameMD5Count=4;
  io.inv.rows[1].reasons.push('REQUIRED');
  const list=shortlistCleanup(io.inv,['zip1']);
  assert(list.owners.every(o=>!o.reviewable));
  assert(list.owners[0].duplicateHint);
  assert(list.downloads[0].reviewable);
});
test('limit and bind every group including nested members',()=>{
  const batch=Array.from({length:114},(_,i)=>({...rows[0],modId:'Clean-Inventory-DEV-'+i,requestId:'cleanup_'+i,downloadId:'zip'+i}));
  assert.deepEqual(validateDevPlan(batch,8).map(g=>g.length),[...Array(14).fill(8),2]);
  assert.equal(validateDevPlan(rows.map(row=>({...row,size:40*1024**2})),8).length,2);
  const {size,sha256,reviewSHA256,modId,downloadId}=rows[1],member={size,sha256,reviewSHA256,modId,downloadId};
  const valid=additional=>validParameters({...rows[0],additional},'retire_local_dev');
  assert(valid([member]));
  for(const delta of [{size:0},{profileId:'changed'},{reviewSHA256:null},{modId:rows[0].modId},{downloadId:rows[0].downloadId}])
    assert(!valid([{...member,...delta}]));
  assert(!valid([]));
});

test('a stale last DEV blocks the whole mixed plan before archive dispatch',async()=>{
  const io=mixed(), reviewed=await reviewCleanup(io.input,io.call);
  let checked=0;
  const call=async(name,args)=>{
    if(args.devReview){
      assert.equal(args.devReview.additional.at(-1).modId,rows[1].modId);
      checked++;
      throw Error('DEV_RETIRE_OWNER');
    }
    return io.call(name,args);
  };
  await assert.rejects(applyReviewedCleanup(reviewed,{...io,call}),/DEV_RETIRE_OWNER/);
  assert.equal(checked,1);
  assert(!io.calls.includes('apply_cleanup_batch'));
  assert(!io.calls.includes('retire_local_dev'));
});

test('preflight all DEV groups again before recycling, including the last request ID',async()=>{
  const devs=Array.from({length:17},(_,i)=>({...rows[0],modId:'Clean-Inventory-DEV-'+i,
    requestId:'cleanup_'+i,downloadId:'zip'+i}));
  for(const fault of [null,{attempt:{}},{interlock:{}},{incompleteCompletionObserved:true},
    {receiptIssues:['INVALID_RECEIPT']},{failure:{}},{completion:{}},{protocol:undefined}]){
    const io=mixed(devs),reviewed=await reviewCleanup(io.input,io.call);
    const inspected=[];
    const call=async(name,args)=>{
      if(args.devReview){
        inspected.push(args.devReview.requestId);
        if(!fault && args.devReview.requestId==='cleanup_16')throw Error('DEV_RETIRE_OWNER');
      }
      if(fault && name==='reconcile_operation' && args.requestId==='cleanup_16')return {...unused,...fault};
      return io.call(name,args);
    };
    await assert.rejects(applyReviewedCleanup(reviewed,{...io,call}),
      fault?/REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN/:/DEV_RETIRE_OWNER/);
    if(!fault)assert.deepEqual(inspected,['cleanup_0','cleanup_8','cleanup_16']);
    assert(!io.calls.includes('apply_cleanup_batch'));
    assert(!io.calls.includes('retire_local_dev'));
  }
});

test('never start a second DEV group on incomplete or contradictory terminal evidence',async()=>{
  for(const fault of [{incompleteCompletionObserved:true},{adapterTerminalReceiptObserved:false},
    {protocol:undefined},{completion:{...devProof(rows[0]).completion,payloadFilesVerified:0}}]){
    const io=mock(fault);
    await assert.rejects(retireReviewedDevs(rows,io));
    assert.deepEqual(io.effects,[rows[0].modId]);
  }
});
test('journaling may redact its own copy without altering the reviewed targets or proof',async()=>{
  const io=mixed(), reviewed=await reviewCleanup(io.input,io.call);
  io.record=(phase,data)=>{
    if(phase==='archive-intent')data.targets.length=0;
    if(phase==='intent')delete data.additional;
    if(phase==='observation')delete data.proof.completion;
  };
  const report=await applyReviewedCleanup(reviewed,io);
  assert.equal(report.retired.length,2);
  assert.equal(report.recycled.length,1);
});
test('archive-only final verification must retain the deployment manifest',async()=>{
  const io=mixed([]), reviewed=await reviewCleanup(io.input,io.call);
  io.verify=()=>io.calls.includes('apply_cleanup_batch')?'e'.repeat(64):io.input.context.manifestSHA256;
  await assert.rejects(applyReviewedCleanup(reviewed,io));
  assert.equal(io.calls.filter(name=>name==='apply_cleanup_batch').length,1);
});

test('a held archive review preserves the stop index and only a safe diagnostic code',async()=>{
  for(const [code,expected] of [['CLEANUP_BUSY','CLEANUP_BUSY'],['private / message','HELD'],['[redacted]_BUSY','HELD']]){
    const io=mixed();
    const call=async(name,args)=>{
      const result=await io.call(name,args);
      if(name!=='read_cleanup_batch')return result;
      return {status:'held',code,stoppedAt:0,results:result.results};
    };
    await assert.rejects(reviewCleanup(io.input,call),e=>
      e.message==='ARCHIVE_PREFLIGHT_FAILED' && e.stoppedAt===0 && e.reason===expected);
    assert(!io.calls.includes('apply_cleanup_batch'));
  }
});
test('a partial archive batch stops before DEV dispatch even if the logger changes its copy',async()=>{
  const io=mixed(), reviewed=await reviewCleanup(io.input,io.call);
  const call=async(name,args)=>{
    const result=await io.call(name,args);
    if(name==='apply_cleanup_batch'){
      result.status='held';
      result.stoppedAt=0;
      result.code='CLEANUP_MISSING_RECEIPT';
      result.results[0].status='uncertain';
    }
    return result;
  };
  io.record=(phase,data)=>{
    if(phase==='archive-result'){
      data.status='completed';
      data.results[0].status='verified';
    }
  };
  await assert.rejects(applyReviewedCleanup(reviewed,{...io,call}),/CHECK_ARCHIVE_RECEIPTS/);
  assert.equal(io.calls.filter(name=>name==='apply_cleanup_batch').length,1);
  assert(!io.calls.includes('retire_local_dev'));
});

test('DEV verification requires a fresh final manifest digest and permits a new timestamp',async()=>{
  for(const final of [undefined,42,'invalid','3'.repeat(64)]) {
    const io=mock();
    io.verify=(_,item)=>item ? rows[0].manifestSHA256 : final;
    const run=retireReviewedDevs(rows,io);
    if(final==='3'.repeat(64))assert.equal((await run).length,2);
    else await assert.rejects(run,/CHECK_DEV_FINAL_MANIFEST/);
    assert.deepEqual(io.effects,rows.map(r=>r.modId));
  }
});
