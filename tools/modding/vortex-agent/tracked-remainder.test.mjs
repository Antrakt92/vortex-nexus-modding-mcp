import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {schedule,inspectQueue} from './agent-queue.mjs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {canonicalPlanId, createPlanJournal} from './plan-journal.mjs';
import {clientRemote} from './bridge.mjs';
import {batchInventory} from './dispatch-boundary-fixture.mjs';
import {main as sessionCLI, inspectPlan, preflightPlan, reviewTrackedRemainder, runPlan} from './session.mjs';
import receipts from './receipts.cjs';

const protocol='vortex-agent/1', batch='read_tracked_nexus_batch_plan';
const sha=value=>createHash('sha256').update(value).digest('hex');
const unused={protocol,receiptIssues:[],incompleteCompletionObserved:false,adapterTerminalReceiptObserved:false,
  terminalOperationVerified:false,attempt:null,completion:null,failure:null,interlock:null};
const pins=({downloadId,nexusModId,nexusFileId,size,sha256})=>({downloadId,nexusModId,nexusFileId,size,sha256});
const source=step=>({...pins(step),operation:step.operation,requestId:step.requestId});
const reviewTool=step=>step.operation==='install_tracked_nexus_zip'?'read_tracked_nexus_zip_plan':'read_tracked_nexus_rar5_plan';

// The journal is real. The model keeps durable receipts separate from replies and
// advances global state even if the caller never receives an acknowledgement.
function fixture(t, formats=['zip','rar5','zip']) {
  const root=path.join(fixtureDirectory(t,tmpdir(),'remainder-'),'journal');
  const context={gameId:'cyberpunk2077',profileId:'fixture',gamePath:'F:/Game',stagingPath:'F:/Stage',
    downloadPath:'F:/Downloads',filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'}};
  const steps=formats.map((format,i)=>({operation:'install_tracked_nexus_'+format,requestId:'reviewed_'+i,
    downloadId:'archive_'+i,nexusModId:11+i,nexusFileId:73+i,size:300+i,sha256:sha('archive'+i),
    modId:'owner'+i,archiveGenerationSHA256:sha('generation'+i),sourceSHA256:sha('source'+i)}));
  const plan={version:2,context,initialStateSHA256:sha('initial'),deploy:null,steps};
  const ledger=new Map(), writes=[], reads=[];
  let state=plan.initialStateSHA256;
  async function call(name,args,beforeSend) {
    if(name.startsWith('install_')) {
      beforeSend?.(true);
      writes.push({name,args:structuredClone(args)});
      const {downloadId,requestId,modId,nexusModId,nexusFileId,reviewSHA256}=args;
      const {archiveGenerationSHA256}=steps.find(row=>row.downloadId===downloadId);
      state=sha('after '+requestId);
      const ack={protocol,operation:name,requestId,operationCompleted:true,diskDeploymentVerified:false,
        verificationRequired:receipts.VERIFICATION,modId,downloadId,nexusModId,nexusFileId,reviewSHA256,
        installedRecordVerified:true,enabled:false,archiveSha256Verified:true,payloadFilesVerified:3,documentFiles:1,
        stateSHA256:state,archiveGenerationSHA256};
      const identity={protocol,requestId,gameId:context.gameId,profileId:context.profileId,receiptVersion:receipts.VERSION,
        operation:name,at:'2026-01-01T00:00:00.000Z'};
      ledger.set(requestId,{...unused,terminalOperationVerified:true,adapterTerminalReceiptObserved:true,
        trackedInstall:{installed:true,disabled:true,archiveVerified:true,soleOwnerVerified:true,stagedBytesVerified:true,
          generationVerified:true,replayAllowed:false,payloadFiles:3,documentFiles:1},
        attempt:{...identity,parameters:structuredClone(args)},completion:{...identity,...ack}});
      return ack;
    }
    reads.push({name,args:structuredClone(args)});
    if(name==='health')return {protocol,...structuredClone(context)};
    if(name==='reconcile_operation') {
      const row=ledger.get(args.requestId);
      return row?{...structuredClone(row),trackedStateMatchesCompletion:row.completion.stateSHA256===state}:structuredClone(unused);
    }
    const suffix=steps.slice(writes.length);
    if(name===batch)return structuredClone({...plan,initialStateSHA256:state,steps:suffix});
    const step=suffix[0];
    if(step && name===reviewTool(step)) {
      const {modId,downloadId,nexusModId,nexusFileId,sourceSHA256,archiveGenerationSHA256}=step;
      return {modId,downloadId,nexusModId,nexusFileId,reviewSHA256:sha('legacy-single'),payloadFilesVerified:3,
        documentFiles:1,archiveFiles:4,archiveCRCVerified:true,archiveSha256Verified:true,unclaimedAcrossGames:true,
        archiveOnlyDocuments:true,conflictsChecked:true,nativeEffects:false,sourceSHA256,archiveGenerationSHA256,stateSHA256:state};
    }
    throw Error('UNEXPECTED_TEST_CALL');
  }
  return {root,plan,call,writes,reads,ledger,journal:createPlanJournal({root}),reopen:()=>createPlanJournal({root})};
}

async function stop(f, plan=f.plan, count=1, loseReply=false) {
  const controller=new AbortController(), limit=f.writes.length+count;
  const call=async(...args)=>{
    const value=await f.call(...args);
    if(value.operationCompleted && f.writes.length===limit) {
      if(loseReply)throw Error('SYNTHETIC_REPLY_LOST');
      controller.abort();
    }
    return value;
  };
  const result=await runPlan(plan,{...f,call,signal:controller.signal,apply:true});
  assert.equal(result.status,'stopped');
  assert.equal(result.code,loseReply?'SYNTHETIC_REPLY_LOST':'PLAN_CANCELLED');
  assert.equal(f.writes.length,limit);
  assert.equal(f.journal.read(result.planId).state,'stopped');
  return result.planId;
}

function checkWrites(f) {
  let state=f.plan.initialStateSHA256;
  assert.deepEqual(f.writes,f.plan.steps.map(step=>{
    const {operation,sourceSHA256,requestId,modId}=step;
    const reviewSHA256=sha(JSON.stringify(['tracked-archive-review/2',operation,sourceSHA256,state]));
    state=sha('after '+requestId);
    return {name:operation,args:{...f.plan.context,...pins(step),requestId,modId,reviewSHA256}};
  }));
}

async function review(f,id) {
  const prefix=f.writes.length, steps=f.plan.steps.slice(prefix), {context}=f.plan;
  const prior=f.journal.read(id);
  f.reads.length=0;
  const result=await reviewTrackedRemainder(id,{call:f.call,journal:f.reopen()});
  assert.equal(result.status,'review_required',result.code);
  assert.equal(result.nativeEffects,false);
  assert.equal(result.planId,id);
  const {evidenceSHA256}=result.plan.remainingOf;
  assert.match(evidenceSHA256,/^[a-f0-9]{64}$/);
  assert.deepEqual(result.plan,{...f.plan,steps,remainingOf:{planId:id,evidenceSHA256},
    initialStateSHA256:f.ledger.get(f.plan.steps[prefix-1].requestId).completion.stateSHA256});
  assert.equal(result.remainingPlanId,canonicalPlanId(result.plan));
  assert.equal(f.journal.read(result.remainingPlanId),null);
  assert.deepEqual(f.journal.read(id),prior);
  const expected=steps.length===1 ? {name:reviewTool(steps[0]),args:{...context,...pins(steps[0])}}
    : {name:batch,args:{context,sources:steps.map(source)}};
  const proposals=f.reads.filter(r=>r.name.startsWith('read_tracked_'));
  assert.ok(proposals.length>0);
  for(const proposal of proposals)assert.deepEqual(proposal,expected);
  assert.equal(f.writes.length,prefix);
  return result.plan;
}

for(const [kind,formats,count,lost] of [
  ['single ZIP',['rar5','zip'],1,false],
  ['single RAR5 after a lost reply',['zip','zip','rar5'],2,true],
  ['mixed batch',['zip','rar5','zip'],1,false],
  ['mixed batch after a lost reply',['rar5','zip','rar5','zip'],2,true],
])test('tracked remainder reviews and dispatches once for '+kind,async t=>{
  const f=fixture(t,formats), id=await stop(f,f.plan,count,lost);
  const old=f.journal.read(id);
  assert.equal(old.pending,lost?count-1:null);
  const plan=await review(f,id);
  assert.deepEqual(await review(f,id),plan);
  assert.equal((await preflightPlan(plan,f)).status,'ready');
  assert.equal((await runPlan(plan,f)).status,'validated');
  assert.equal(f.writes.length,count);
  const done=await runPlan(plan,{...f,apply:true});
  assert.equal(done.status,'completed',done.code);
  assert.equal(done.planId,canonicalPlanId(plan));
  assert.deepEqual(done.completed.map(row=>row.requestId),plan.steps.map(step=>step.requestId));
  const history=await inspectPlan(done.planId,{call:f.call,journal:f.reopen()});
  assert.equal(history.status,'completed');
  assert.equal(history.retryAllowed,false);
  assert.equal(history.currentStateVerified,false);
  assert.equal((await inspectPlan(id,f)).status,'partial');
  assert.equal((await reviewTrackedRemainder(id,f)).status,'blocked');
  assert.equal((await reviewTrackedRemainder(done.planId,f)).status,'blocked');
  for(const used of [f.plan,plan]) {
    assert.equal((await preflightPlan(used,f)).status,'blocked');
    assert.equal((await runPlan(used,{...f,apply:true})).status,'stopped');
  }
  checkWrites(f);
  assert.deepEqual(f.journal.read(id),old);
});

// A separate client owns a real SQLite queue in this test's temporary
// workspace. Only the HTTP boundary and credential reader are simulated.
async function queued(t,f,plan){
  const worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(`
    import {workerData,parentPort} from 'node:worker_threads';
    import {clientRemote} from '${new URL('./bridge.mjs',import.meta.url).href}';
    import {createPlanJournal} from '${new URL('./plan-journal.mjs',import.meta.url).href}';
    import credential from '${new URL('./credential.cjs',import.meta.url).href}';
    const replies=new Map();
    let index=0;
    credential.readToken=async()=>'synthetic';
    globalThis.fetch=async(_,options)=>{
      const {id,method,params}=JSON.parse(options.body),key=++index;
      if(method==='tools/list')return Response.json({jsonrpc:'2.0',id,result:workerData.inventory});
      const response=Promise.withResolvers();
      replies.set(key,response);
      parentPort.postMessage({key,params});
      const structuredContent=await response.promise;
      return Response.json({jsonrpc:'2.0',id,result:{structuredContent,content:[{type:'text',text:JSON.stringify(structuredContent)}]}});
    };
    parentPort.on('message',({key,value})=>{replies.get(key).resolve(value);replies.delete(key);});
    const {root,plan}=workerData;
    const response=await clientRemote('tools/call',{name:'run_mod_plan',arguments:{plan,apply:true}},
      undefined,{journal:createPlanJournal({root})});
    parentPort.postMessage({result:response.structuredContent});
    parentPort.close();
  `)),{workerData:{root:f.root,plan,inventory:batchInventory()},env:{...process.env,NEXUS_WORKSPACE:path.dirname(f.root)}});
  t.after(()=>worker.terminate());
  return new Promise((resolve,reject)=>{
    let output;
    worker.on('message',({params,key,result})=>{
      if(result){output=result;return;}
      f.call(params.name,params.arguments).then(value=>worker.postMessage({key,value}),reject);
    });
    worker.once('error',reject);
    worker.once('exit',code=>code===0&&output?resolve(output):reject(Error('QUEUE_CLIENT_EXIT')));
  });
}

async function interrupted(f,...plans) {
  const file=path.join(path.dirname(f.root),'local-state','vortex-agent-build','agent-queue-v1.sqlite');
  if(!plans.length)plans.push(f.plan);
  for (const plan of plans) await schedule('run_mod_plan',plan,()=>true,{file,planId:canonicalPlanId(plan)});
  // Model process loss in the gap between the terminal journal record and finish().
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite'),db=new DatabaseSync(file);
  try{assert.equal(db.prepare("UPDATE jobs SET state='interrupted' WHERE state='returned'").run().changes,plans.length);}
  finally{db.close();}
  return file;
}

test('interrupted plan ticket admits only its proven untouched suffix, once',async t=>{
  const f=fixture(t),parent=await stop(f),child=await review(f,parent),file=await interrupted(f);
  assert.equal((await preflightPlan(child,f)).status,'ready');
  assert.equal((await queued(t,f,f.plan)).code,'QUEUE_INSPECT_INTERRUPTED_REQUEST');
  const changed=structuredClone(child);
  changed.remainingOf.evidenceSHA256=sha('changed');
  const rejected=await queued(t,f,changed);
  assert.equal(rejected.code,'TRACKED_REMAINDER_HISTORY');
  assert.equal(rejected.planId,canonicalPlanId(changed));
  assert.equal(rejected.nativeEffects,false);
  assert.equal(f.writes.length,1);
  assert.equal(f.journal.remainingId(parent),null);
  const done=await queued(t,f,child);
  assert.equal(done.status,'completed',done.code);
  const replay=await queued(t,f,child);
  assert.equal(replay.code,'PLAN_JOURNAL_EXISTS_HOLD');
  assert.equal(replay.planId,done.planId);
  assert.equal(inspectQueue(file).recent.find(r=>r.planId===parent).state,'interrupted');
  checkWrites(f);
});

test('a different interrupted ticket and changed prefix receipts both block the suffix',async t=>{
  for(const other of [true,false]){
    const f=fixture(t),parent=await stop(f),child=await review(f,parent);
    const original=structuredClone(f.plan);
    if(other)original.steps[0].downloadId='different';
    else f.ledger.get(f.plan.steps[0].requestId).trackedInstall.disabled=false;
    await interrupted(f,original);
    const result=await queued(t,f,child);
    assert.equal(result.status,'stopped');
    assert.equal(result.code,other?'QUEUE_INSPECT_INTERRUPTED_REQUEST':'TRACKED_BATCH_OBSERVATION_UNCERTAIN');
    assert.equal(result.planId,canonicalPlanId(child));
    assert.equal(result.nativeEffects,false);
    assert.equal(f.writes.length,1);
    assert.equal(f.journal.remainingId(parent),null);
  }
});

test('a remaining plan checks each interrupted ancestor without replaying either prefix',async t=>{
  const f=fixture(t,['zip','rar5','zip','rar5']);
  const first=await stop(f),child=await review(f,first);
  const second=await stop(f,child),suffix=await review(f,second);
  const file=await interrupted(f,f.plan,child);
  const result=await queued(t,f,suffix);
  assert.equal(result.status,'completed',result.code);
  const holds=inspectQueue(file).recent.filter(row=>row.state==='interrupted').map(row=>row.planId);
  assert.deepEqual(holds.sort(),[first,second].sort());
  checkWrites(f);
});

test('missing, prepared, empty or fully dispatched journals never offer a remainder',async t=>{
  const f=fixture(t), id=canonicalPlanId(f.plan);
  assert.equal((await reviewTrackedRemainder(id,f)).status,'blocked');
  const writer=f.journal.begin(f.plan);
  assert.equal((await reviewTrackedRemainder(id,f)).status,'blocked');
  writer.finish('stopped','PLAN_CANCELLED');
  assert.equal((await reviewTrackedRemainder(id,f)).status,'blocked');
  assert.equal(f.writes.length,0);
  const g=fixture(t), full=await stop(g,g.plan,3,true);
  assert.equal((await reviewTrackedRemainder(full,g)).status,'blocked');
  checkWrites(g);
});

test('an observed prefix without a durable stop cannot start a second plan',async t=>{
  const f=fixture(t), controller=new AbortController();
  const journal={...f.journal,begin:plan=>({...f.journal.begin(plan),finish(){throw Error('SIMULATED_IO_FAILURE');}})};
  const call=async(...args)=>{
    const value=await f.call(...args);
    if(value.operationCompleted)controller.abort();
    return value;
  };
  const result=await runPlan(f.plan,{journal,call,signal:controller.signal,apply:true});
  assert.equal(result.journalIssue,'SIMULATED_IO_FAILURE');
  assert.equal(f.reopen().read(result.planId).state,'running');
  assert.equal((await reviewTrackedRemainder(result.planId,f)).status,'blocked');
  assert.equal(f.writes.length,1);
});

test('cancellation at the send boundary keeps the unsent intent out of any new plan',async t=>{
  const f=fixture(t), controller=new AbortController();
  const call=async(name,args,beforeSend)=>{
    if(name===f.plan.steps[1].operation)controller.abort();
    return f.call(name,args,beforeSend);
  };
  const result=await runPlan(f.plan,{journal:f.journal,call,signal:controller.signal,apply:true});
  assert.equal(result.code,'PLAN_CANCELLED');
  assert.equal(result.invocationAttempted,false);
  assert.equal(f.journal.read(result.planId).pending,1);
  assert.equal((await reviewTrackedRemainder(result.planId,f)).status,'blocked');
  assert.equal(f.writes.length,1);
});

test('an unfinished intent is never folded back into untouched work, even if its ID looks unused',async t=>{
  const f=fixture(t), id=await stop(f,f.plan,2,true);
  const {requestId}=f.plan.steps[1], row=f.ledger.get(requestId);
  f.ledger.delete(requestId);
  assert.equal((await reviewTrackedRemainder(id,f)).status,'blocked');
  f.ledger.set(requestId,{...row,terminalOperationVerified:false,incompleteCompletionObserved:true});
  assert.equal((await reviewTrackedRemainder(id,f)).status,'blocked');
  f.ledger.set(requestId,row);
  const plan=await review(f,id);
  assert.equal(plan.steps.length,1);
  assert.equal(f.writes.length,2);
});

function changeReplies(f,change) {
  return {...f,call:async(...params)=>{
    const value=await f.call(...params);
    change(value,...params);
    return value;
  }};
}

test('remainder needs each prior owner, the latest state, unused suffix IDs and fresh source pins',async t=>{
  const f=fixture(t,['zip','rar5','zip','rar5']), id=await stop(f,f.plan,2);
  const plan=await review(f,id);
  const reject=async (label,change)=>{
    const altered=changeReplies(f,change);
    assert.equal((await reviewTrackedRemainder(id,altered)).status,'blocked',label);
    assert.equal((await preflightPlan(plan,altered)).status,'blocked',label);
  };
  for(const key of ['disabled','archiveVerified','soleOwnerVerified','stagedBytesVerified','generationVerified'])
    await reject(key,(r,name,args)=>{if(args.requestId==='reviewed_0')r.trackedInstall[key]=false;});
  await reject('earlier state',(r,name,args)=>{if(args.requestId==='reviewed_0')r.completion.stateSHA256=sha('changed');});
  await reject('latest state',(r,name,args)=>{if(args.requestId==='reviewed_1')r.trackedStateMatchesCompletion=false;});
  await reject('generation',(r,name,args)=>{if(args.requestId==='reviewed_1')r.completion.archiveGenerationSHA256=sha('other');});
  await reject('unclean suffix',(r,name,args)=>{if(args.requestId==='reviewed_3')r.attempt={};});
  await reject('profile',(r,name)=>{if(name==='health')r.profileId='other';});
  await reject('changed source',(r,name)=>{if(name===batch)r.steps[1].sourceSHA256=sha('replacement');});
  await reject('changed baseline',(r,name)=>{if(name===batch)r.initialStateSHA256=sha('changed');});
  assert.equal(f.writes.length,2);
});

test('a legacy or drifted single review cannot stand in for v2 source, generation and state',async t=>{
  const f=fixture(t,['zip','rar5']), id=await stop(f), plan=await review(f,id);
  const single=reviewTool(plan.steps[0]);
  for(const field of ['sourceSHA256','archiveGenerationSHA256','stateSHA256'])for(const missing of [true,false]){
    const altered=changeReplies(f,(value,name)=>{
      if(name===single) {
        if(missing)delete value[field];
        else value[field]=sha('substitution');
      }
    });
    assert.equal((await reviewTrackedRemainder(id,altered)).status,'blocked',field);
    assert.equal((await preflightPlan(plan,altered)).status,'blocked',field);
  }
  assert.equal(f.writes.length,1);
});

test('a remainder cannot rewrite the prefix witness, request IDs, order or archive identity',async t=>{
  const f=fixture(t), id=await stop(f), plan=await review(f,id);
  for(const edit of [
    p=>p.remainingOf.evidenceSHA256=sha('other evidence'),
    p=>p.remainingOf.planId=sha('missing parent'),
    p=>p.steps.reverse(),
    p=>p.steps[0].requestId='another_id',
    p=>p.steps[0].sourceSHA256=sha('replacement'),
    p=>p.initialStateSHA256=sha('replacement'),
  ]) {
    const changed=structuredClone(plan);
    edit(changed);
    // Even a fresh adapter proposal matching the edit cannot amend the original approval.
    const altered=changeReplies(f,(r,name)=>{
      if(name===batch)Object.assign(r,{steps:structuredClone(changed.steps),initialStateSHA256:changed.initialStateSHA256});
    });
    assert.equal((await preflightPlan(changed,altered)).status,'blocked');
    assert.equal((await runPlan(changed,{...altered,apply:true})).status,'stopped');
    assert.equal(f.writes.length,1);
  }
});

test('preflight and dispatch recheck the original journal around asynchronous work',async t=>{
  const f=fixture(t), id=await stop(f), plan=await review(f,id);
  const old=f.journal.read(id);
  let changed=false;
  const journal={...f.journal,read(key){
    const value=f.journal.read(key);
    if(changed && key===id)value.events[0].at='2020-01-01T00:00:00.000Z';
    return value;
  }};
  const duringRead=changeReplies(f,(_,name)=>{if(name===batch)changed=true;});
  assert.equal((await preflightPlan(plan,{...duringRead,journal})).status,'blocked');
  assert.equal(changed,true);
  changed=false;
  assert.equal((await preflightPlan(plan,{...f,journal})).status,'ready');
  const call=async(name,...args)=>{
    if(name.startsWith('install_'))changed=true;
    return f.call(name,...args);
  };
  const stopped=await runPlan(plan,{journal,call,apply:true});
  assert.equal(changed,true);
  assert.equal(stopped.status,'stopped');
  assert.equal(f.writes.length,1);
  assert.deepEqual(f.journal.read(id),old);
});

test('apply alone rechecks a once valid receipt even after preflight succeeded',async t=>{
  const f=fixture(t,['zip','rar5']), id=await stop(f,f.plan,1,true), plan=await review(f,id);
  assert.equal((await preflightPlan(plan,f)).status,'ready');
  const row=f.ledger.get('reviewed_0');
  // Still a valid terminal completion, but not the receipt that was reviewed.
  row.completion.at='2026-01-02T00:00:00.000Z';
  assert.ok(receipts.validCompletion(row.completion,row.attempt));
  assert.equal((await preflightPlan(plan,f)).status,'blocked');
  assert.equal((await runPlan(plan,{...f,apply:true})).status,'stopped');
  assert.equal(f.writes.length,1);
});

for(const concurrent of [false,true])
test('a different valid parent receipt cannot duplicate a '+(concurrent?'concurrent':'stopped')+' child',async t=>{
  const f=fixture(t,['zip','rar5']), parent=await stop(f,f.plan,1,true), child=await review(f,parent);
  const altered=changeReplies(f,(row,name,args)=>{
    if(args.requestId==='reviewed_0')row.completion.at='2026-01-02T00:00:00.000Z';
  });
  // Two clients obtained reviews before either had reserved the suffix.
  const sibling=await review(altered,parent);
  const sent=[];
  const lost=reader=>async(name,args,beforeSend)=>{
    if(!name.startsWith('install_'))return reader(name,args,beforeSend);
    beforeSend(true);
    sent.push(args.requestId);
    throw Error('SYNTHETIC_REPLY_LOST');
  };
  const start=(plan,client)=>runPlan(plan,{journal:f.reopen(),call:lost(client.call),apply:true});
  if(concurrent) {
    const results=await Promise.all([start(child,f),start(sibling,altered)]);
    assert.deepEqual(sent,['reviewed_1']);
    assert.ok(results.every(row=>row.status==='stopped'));
    assert.equal(results.filter(row=>row.invocationAttempted).length,1);
    return;
  }
  const first=await start(child,f);
  assert.equal(first.invocationAttempted,true);
  assert.equal(f.reopen().read(first.planId).pending,0);
  assert.equal((await reviewTrackedRemainder(parent,f)).status,'blocked');
  const again=await reviewTrackedRemainder(parent,altered);
  const preflight=await preflightPlan(sibling,altered);
  const second=await start(sibling,altered);
  assert.deepEqual(sent,['reviewed_1']);
  assert.equal(again.status,'blocked');
  assert.equal(again.remainingPlanId,first.planId);
  assert.equal(preflight.status,'blocked');
  assert.equal(second.status,'stopped');
});

for(const [owner,field] of [['parent','completion'],['child','completion'],['child','attempt']])
test('receipt drift while applying a remainder stops the next send for '+owner+' '+field,async t=>{
  const f=fixture(t), parent=await stop(f,f.plan,1,true), child=await review(f,parent);
  let changed=false;
  const altered=changeReplies(f,(value,name,args)=>{
    if(changed || name!=='reconcile_operation' || args.requestId!=='reviewed_1' || !value.terminalOperationVerified)return;
    // The returned snapshot is still intact. The next read sees a newer valid record.
    const row=f.ledger.get(owner==='parent'?'reviewed_0':'reviewed_1');
    row[field].at=field==='completion'?'2026-01-02T00:00:00.000Z':'2025-12-31T23:59:59.000Z';
    changed=receipts.validCompletion(row.completion,row.attempt);
  });
  const result=await runPlan(child,{...altered,apply:true});
  assert.equal(changed,true);
  assert.equal(result.status,'stopped');
  assert.deepEqual(f.writes.map(row=>row.args.requestId),['reviewed_0','reviewed_1']);
  assert.equal(f.journal.read(result.planId).observed,1);
});

test('seven consecutive stops preserve all ancestors and never retry their confirmed prefixes',async t=>{
  const f=fixture(t,['zip','rar5','zip','rar5','zip','rar5','zip','rar5']);
  let plan=f.plan;
  const parents=[];
  for(let i=0;i<7;i++) {
    const id=await stop(f,plan,1,true);
    assert.equal(f.journal.read(id).observed,0);
    parents.push(id);
    plan=await review(f,id);
    assert.equal((await preflightPlan(plan,f)).status,'ready');
  }
  const orphan={...f.journal,read:key=>key===parents[0]?null:f.journal.read(key)};
  assert.equal((await preflightPlan(plan,{...f,journal:orphan})).status,'blocked');
  const changed=changeReplies(f,(r,name,args)=>{if(args.requestId==='reviewed_0')r.trackedInstall.generationVerified=false;});
  assert.equal((await reviewTrackedRemainder(parents.at(-1),changed)).status,'blocked');
  assert.equal((await preflightPlan(plan,changed)).status,'blocked');
  for(const [i,id] of parents.entries()) {
    const row=f.ledger.get('reviewed_'+i);
    const earlier=row.attempt.at;
    row.attempt.at='2025-12-31T23:59:59.000Z';
    assert.ok(receipts.validCompletion(row.completion,row.attempt));
    assert.equal((await preflightPlan(plan,f)).status,'blocked',id);
    assert.equal((await runPlan(plan,{...f,apply:true})).status,'stopped',id);
    assert.equal(f.journal.read(canonicalPlanId(plan)),null);
    row.attempt.at=earlier;
  }
  assert.equal(f.writes.length,7);
  const done=await runPlan(plan,{...f,apply:true});
  assert.equal(done.status,'completed',done.code);
  assert.equal((await inspectPlan(done.planId,f)).status,'completed');
  f.ledger.get('reviewed_0').completion.at='2026-01-02T00:00:00.000Z';
  assert.equal((await inspectPlan(done.planId,f)).status,'partial');
  checkWrites(f);
});

test('corrupting an active intent during credential lookup stops the transport',async t=>{
  const f=fixture(t), parent=await stop(f), child=await review(f,parent);
  const call=async(name,...args)=>{
    if(name.startsWith('install_'))
      fs.appendFileSync(path.join(f.root,canonicalPlanId(child),'000001.json'),'X');
    return f.call(name,...args);
  };
  const result=await runPlan(child,{...f,call,apply:true});
  assert.equal(f.writes.length,1);
  assert.equal(result.status,'stopped');
  assert.equal(result.invocationAttempted,false);
  assert.equal((await reviewTrackedRemainder(parent,f)).status,'blocked');
});

test('a later request ID becoming unavailable during source review prevents any child send',async t=>{
  const f=fixture(t), parent=await stop(f), child=await review(f,parent);
  const changed=()=>{
    let late=false;
    return changeReplies(f,(fact,name,args)=>{
      if(name===batch)late=true;
      if(late && args.requestId==='reviewed_2')fact.attempt={};
    });
  };
  const proposal=await reviewTrackedRemainder(parent,changed());
  const check=await preflightPlan(child,changed());
  const result=await runPlan(child,{...changed(),apply:true});
  assert.equal(f.writes.length,1);
  assert.equal(result.status,'stopped');
  assert.equal(proposal.status,'blocked');
  assert.equal(check.status,'blocked');
  for(const row of [proposal,check,result]) {
    assert.equal(row.requestId,'reviewed_2');
    assert.equal(row.operation,child.steps[1].operation);
  }
  assert.equal(f.journal.remainingId(parent),null);
});

test('single remainder must satisfy the full tracked file and document limits',async t=>{
  const f=fixture(t,['zip','rar5']), parent=await stop(f), child=await review(f,parent);
  for(const [payloadFilesVerified,documentFiles] of [[3,9],[2048,1],[0,2],[0.2,0],[1,-1]]) {
    const changed=changeReplies(f,(fact,name)=>{
      if(name===reviewTool(child.steps[0]))Object.assign(fact,{payloadFilesVerified,documentFiles,
        archiveFiles:payloadFilesVerified+documentFiles});
    });
    assert.equal((await preflightPlan(child,changed)).status,'blocked');
  }
  assert.equal((await preflightPlan(child,f)).status,'ready');
});

test('historical inspection reports the cause of a stop even with all receipts present',async t=>{
  const f=fixture(t,['zip','rar5']), parent=await stop(f), child=await review(f,parent);
  const drift=changeReplies(f,fact=>{
    if(fact.operationCompleted)f.ledger.get('reviewed_0').trackedInstall.stagedBytesVerified=false;
  });
  const result=await runPlan(child,{...drift,apply:true});
  assert.equal(result.code,'TRACKED_BATCH_OBSERVATION_UNCERTAIN');
  const status=await inspectPlan(result.planId,f);
  assert.equal(status.journalState,'stopped');
  assert.equal(status.journalStopCode,result.code);
  assert.equal(status.currentStateVerified,false);
  assert.equal(status.steps[0].state,'adapter_completed');
});

test('MCP and CLI require an exact request and capable adapter, then propose the same plan',async t=>{
  const f=fixture(t,['zip','rar5']), planId=await stop(f);
  const reviewArgs={planId,reviewRemaining:true}, methods=[];
  let inventory=batchInventory();
  const transport=async(method,params)=>{
    methods.push(method);
    if(method==='tools/list')return inventory;
    assert.equal(method,'tools/call');
    return {structuredContent:await f.call(params.name,params.arguments)};
  };
  const invoke=(args,name='inspect_mod_plan')=>clientRemote('tools/call',{name,arguments:args},transport,{journal:f.reopen()});
  const cli=async (...argv)=>{
    let reply;
    const exit=await sessionCLI(argv,{transport,journal:f.reopen(),output:value=>{reply=value;}});
    return {exit,reply};
  };
  for(const args of [{planId,apply:true},{...reviewArgs,apply:true},{...reviewArgs,planId:'../no'},
    ...[false,1,'true',null].map(reviewRemaining=>({planId,reviewRemaining}))])
    assert.equal((await invoke(args)).isError,true);
  assert.deepEqual(methods,[]);
  const status=(await invoke({planId})).structuredContent;
  assert.equal(status.journalStopCode,'PLAN_CANCELLED');
  assert.deepEqual(methods.splice(0),['tools/call']);
  inventory.tools.pop();
  const blocked=await cli('plan-remaining',planId);
  assert.equal(blocked.exit,1);
  assert.equal(blocked.reply.code,'TRACKED_BATCH_ADAPTER_UPDATE_REQUIRED');
  assert.equal(blocked.reply.planId,planId);
  assert.deepEqual(methods.splice(0),['tools/list']);
  inventory=batchInventory();
  const proposal=(await invoke(reviewArgs)).structuredContent;
  assert.equal(proposal.status,'review_required',proposal.code);
  assert.deepEqual(await cli('plan-remaining',planId),{exit:0,reply:proposal});
  const args={plan:proposal.plan};
  assert.equal((await invoke(args,'preflight_mod_plan')).structuredContent.status,'ready');
  assert.equal((await invoke(args,'run_mod_plan')).structuredContent.status,'validated');
  assert.equal(f.writes.length,1);
  const done=(await invoke({...args,apply:true},'run_mod_plan')).structuredContent;
  assert.equal(done.status,'completed',done.code);
  assert.equal(done.planId,proposal.remainingPlanId);
  const after=(await invoke(reviewArgs)).structuredContent;
  assert.equal(after.status,'blocked');
  assert.equal(after.remainingPlanId,done.planId);
  assert.equal((await invoke({planId:done.planId})).structuredContent.status,'completed');
  checkWrites(f);
});

test('a later completion must never return the protected state to an ancestor',async t=>{
  const f=fixture(t), parent=await stop(f), child=await review(f,parent);
  const stale=f.plan.initialStateSHA256;
  const altered=changeReplies(f,(fact,name,args)=>{
    if(args.requestId==='reviewed_1') {
      if(fact.operationCompleted)fact.stateSHA256=stale;
      if(fact.completion)fact.completion.stateSHA256=stale;
    }
  });
  const result=await runPlan(child,{...altered,apply:true});
  assert.equal(result.code,'TRACKED_BATCH_RECEIPT_STATE_CHANGED');
  assert.equal(f.writes.length,2);
  assert.equal(f.journal.read(result.planId).observed,0);
  assert.equal(result.reconciliation.terminalOperationVerified,false);
  const status=await inspectPlan(result.planId,altered);
  assert.equal(status.steps[0].state,'uncertain');
  assert.equal((await reviewTrackedRemainder(result.planId,altered)).status,'blocked');
});

test('a later intent cannot predate the completion used to authorize it',async t=>{
  const f=fixture(t), parent=await stop(f,f.plan,2,true);
  const a=f.ledger.get('reviewed_0');
  a.completion.at='2026-01-01T00:01:00.000Z';
  assert.ok(receipts.validCompletion(a.completion,a.attempt));
  const result=await reviewTrackedRemainder(parent,f);
  assert.equal(result.status,'blocked');
  assert.equal(result.code,'TRACKED_BATCH_RECEIPT_ORDER_CHANGED');
  assert.equal((await inspectPlan(parent,f)).steps[1].state,'uncertain');
  const g=fixture(t), id=await stop(g), child=await review(g,id);
  const altered=changeReplies(g,(fact,name,args)=>{
    if(args.requestId==='reviewed_1' && fact.attempt)fact.attempt.at='2025-12-31T23:59:59.000Z';
  });
  const held=await runPlan(child,{...altered,apply:true});
  assert.equal(held.code,'TRACKED_BATCH_RECEIPT_ORDER_CHANGED');
  assert.equal(held.reconciliation.terminalOperationVerified,false);
  assert.equal(g.writes.length,2);
});

test('single ZIP and RAR5 receipts must match the just-reviewed payload and document counts',async t=>{
  for(const kind of ['zip','rar5'])for(const lost of [false,true])for(const field of ['documentFiles','payloadFilesVerified']) {
    const f=fixture(t,['zip',kind]), parent=await stop(f), child=await review(f,parent);
    const changed=changeReplies(f,(fact,name)=>{
      if(lost && name.startsWith('install_'))throw Error('SYNTHETIC_REPLY_LOST');
      if(name===reviewTool(child.steps[0])) {
        fact[field]++;
        fact.archiveFiles++;
      }
    });
    const result=await runPlan(child,{...changed,apply:true});
    assert.equal(result.code,lost?'SYNTHETIC_REPLY_LOST':'TRACKED_REMAINDER_COUNTS_CHANGED');
    assert.equal(result.reconciliation.terminalOperationVerified,false);
    assert.deepEqual(result.reconciliation.receiptIssues,['TRACKED_REMAINDER_COUNTS_CHANGED']);
    assert.equal(f.reopen().read(result.planId).pending,0);
    const after=await inspectPlan(result.planId,{...f,journal:f.reopen()});
    assert.equal(after.status,'partial');
    assert.equal(after.steps[0].state,'uncertain');
    assert.equal(after.steps[0].code,'TRACKED_REMAINDER_COUNTS_CHANGED');
    assert.equal((await reviewTrackedRemainder(parent,f)).status,'blocked');
    assert.equal(f.writes.length,2);
  }
});
