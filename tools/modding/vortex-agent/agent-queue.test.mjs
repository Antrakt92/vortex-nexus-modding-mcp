import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {schedule,inspectQueue} from './agent-queue.mjs';
import {clientRemote} from './bridge.mjs';

function workspace(t) {
  const root=fixtureDirectory(t,tmpdir(),'queue-test-');
  return {root,file:join(root,'local-state','vortex-agent-build','agent-queue-v1.sqlite')};
}
function worker(root,id,crash=false,name='deploy_mods',participants=1) {
  const source=`
    import {inspectQueue,schedule} from '${new URL('./agent-queue.mjs',import.meta.url).href}';
    import {setTimeout as delay} from 'node:timers/promises';
    await schedule(${JSON.stringify(name)},{requestId:${JSON.stringify(id)}},async()=>{
      if (${crash}) process.exit(35);
      // Process startup can take longer than the simulated write. Require
      // actual contention before measuring how long the queued clients waited.
      if (${participants}>1 && inspectQueue().active[0].ticket===1) {
        const deadline=performance.now()+15000;
        while (inspectQueue().active.length<${participants}) {
          if (performance.now()>deadline) throw Error('FIFO_PARTICIPANTS_MISSING');
          await delay(20);
        }
      }
      await delay(50);
    });
  `;
  return runClient(root,source,crash?35:0);
}

async function runClient(root,source,expected=0) {
  const child=spawn(process.execPath,['--input-type=module','-e',source],
    {env:{...process.env,NEXUS_WORKSPACE:root},windowsHide:true,stdio:['ignore','ignore','pipe']});
  let errors='';
  child.stderr.on('data',chunk=>{errors+=chunk;});
  const code=await new Promise((resolve,reject)=>child.on('close',resolve).on('error',reject));
  assert.equal(code,expected,errors);
}

for (const n of [2,5,10]) test('FIFO across '+n+' independent Node clients',async t=>{
  const {root,file}=workspace(t);
  await Promise.all(Array.from({length:n},(_,i)=>worker(root,'load_agent_'+i,false,'deploy_mods',n)));
  const {active,recent}=inspectQueue(file);
  assert.deepEqual(active,[]);
  assert.equal(new Set(recent.map(r=>r.pid)).size,n);
  assert.equal(recent.length,n);
  for (const [i,row] of recent.entries()) {
    assert.equal(row.state,'returned');
    if (i) assert.ok(row.finished<=recent[i-1].started);
  }
  assert.ok(recent.some(row=>row.waitMs>=25));
});

test('owner loss persists, never replays and rejects stale approvals',async t=>{
  const {root,file}=workspace(t);
  await worker(root,'crash_id',true);
  assert.equal(inspectQueue(file).active[0].ownerExited,true);
  await assert.rejects(schedule('deploy_mods',{},assert.fail,{file}),/QUEUE_RECHECK_REQUIRED/);
  assert.equal(inspectQueue(file).recent[0].state,'interrupted');
  await assert.rejects(schedule('deploy_mods',{requestId:'CRASH_ID'},assert.fail,{file}),/QUEUE_INSPECT_INTERRUPTED/);
  await schedule('deploy_mods',{requestId:'fresh_id'},async()=>{}, {file});
});

test('FIFO cancellation, duplicate IDs, same Windows owner and redacted status',async t=>{
  const {file}=workspace(t);
  const ready=Promise.withResolvers();
  const first=schedule('install_local_archive',{requestId:'my_request',archivePath:'F:/private/SecretName.zip'},
    ()=>ready.promise,{file});
  try {
    await assert.rejects(schedule('deploy_mods',{requestId:'MY_REQUEST'},assert.fail,{file}),/QUEUE_DUPLICATE/);
    await assert.rejects(schedule('set_mods_enabled',{modIds:['secretname']},assert.fail,{file}),/QUEUE_TARGET_OVERLAP/);
    const ctrl=new AbortController();
    const waiting=schedule('deploy_mods',{},assert.fail,{file,signal:ctrl.signal});
    assert.deepEqual(inspectQueue(file).active.map(r=>r.state),['running','waiting']);
    ctrl.abort();
    await assert.rejects(waiting,{name:'AbortError'});
    assert.ok(!readFileSync(file).includes('SecretName'));
    assert.equal(inspectQueue(file).recent[0].state,'cancelled');
  } finally { ready.resolve(); await first; }
});

test('nested admission observes cancellation even inside the running ticket',async t=>{
  const {file}=workspace(t);
  await schedule('run_mod_plan',{},async()=>{
    await assert.rejects(schedule('deploy_mods',{},assert.fail,{file,signal:AbortSignal.abort()}),{name:'AbortError'});
  },{file});
  assert.equal(inspectQueue(file).recent.length,1);
});

for (const [operation,args,owners] of [
  ['add_reviewed_after_rule',{priorId:'Old',ruleOwnerId:'New',targetId:'Other'},['old','new','other']],
  ['rebind_private_collection_ordering',{ruleOwnerId:'Root',oldTargetIds:['One','Two']},['root','one','two']],
  ['advance_collection_update_prompt',{oldModId:'Root'},['root']],
  ['set_mods_enabled',{modIds:['Old'],switchGuard:{pairs:[{priorId:'Old',nextId:'New'}]}},['new']],
  ['advance_collection_wizard',{archiveId:'LocalDownload'},[]]
]) test(operation+' claims its related resources before other clients can queue',async t=>{
  const {file}=workspace(t), gate=Promise.withResolvers();
  const first=schedule(operation,args,()=>gate.promise,{file});
  const checks=owners.map(id=>schedule('set_mods_enabled',{modIds:[id]},assert.fail,{file}));
  if (args.archiveId) checks.push(schedule('retire_download',{downloadId:'localdownload'},assert.fail,{file}));
  gate.resolve();
  await Promise.all([first,...checks.map(call=>assert.rejects(call,/QUEUE_TARGET_OVERLAP_REVIEW/))]);
  assert.equal(inspectQueue(file).recent.length,1);
});

test('matching cancellation text from a transport cannot authorize the next write',async t=>{
  const {file}=workspace(t);
  await assert.rejects(schedule('deploy_mods',{},()=>{throw Error('QUEUE_CANCELLED_BEFORE_DISPATCH');},{file}),
    /QUEUE_CANCELLED_BEFORE_DISPATCH/);
  await schedule('install_tracked_nexus_zip',{},()=>({structuredContent:{
    status:'stopped',code:'TRACKED_INSTALL_CANCELLED_BEFORE_DISPATCH',nativeEffects:false,applied:false
  }}),{file});
  assert.deepEqual(inspectQueue(file).recent.map(job=>job.state),['inspect','inspect']);
});

test('nested work shares one ticket, exceptions stop pending approvals',async t=>{
  const {file}=workspace(t);
  const gate=Promise.withResolvers();
  const first=schedule('run_mod_plan',{},async()=>{
    await schedule('set_mods_enabled',{},()=>gate.promise,{file});
    throw Error('lost');
  },{file});
  const next=schedule('deploy_mods',{},assert.fail,{file});
  gate.resolve();
  await assert.rejects(first,/lost/);
  await assert.rejects(next,/QUEUE_RECHECK_REQUIRED/);
  assert.deepEqual(inspectQueue(file).recent.map(row=>row.state),['recheck','inspect']);
});

test('only the head executes and checks the fresh profile',async t=>{
  const {file}=workspace(t);
  let profile='old',effects=0;
  const first=schedule('run_mod_plan',{},async()=>{await delay(30);profile='new';},{file});
  const next=schedule('run_mod_plan',{},async()=>{
    if (profile!=='old') return {status:'stopped'};
    effects++;
  },{file});
  await first;
  assert.equal((await next).status,'stopped');
  assert.equal(effects,0);
});

test('status accepts no path or task input',async()=>{
  const result=await clientRemote('tools/call',{name:'inspect_agent_queue',arguments:{path:'D:/'}},assert.fail);
  assert.equal(result.structuredContent.code,'INVALID_QUEUE_REQUEST');
});

for (const name of ['apply_cleanup_batch','run_collection_wizard']) test(name+' retains its exact recovery path',async t=>{
  const {root,file}=workspace(t);
  await worker(root,'resume_id',true,name);
  const input={requestId:'resume_id'};
  await assert.rejects(schedule(name,input,assert.fail,{file}),/QUEUE_RECHECK_REQUIRED/);
  await assert.rejects(schedule(name,{...input,modified:true},assert.fail,{file}),/QUEUE_INSPECT_INTERRUPTED/);
  assert.equal(await schedule(name,input,()=>42,{file}),42);
});

for (const name of ['apply_cleanup_batch','run_collection_wizard','reviewed_cleanup'])
  test(name+' recovery ignores JSON object order but preserves values, array order and legacy pins', async t=>{
    const {root,file}=workspace(t);
    const context={gameId:'cyberpunk2077',profileId:'fake'};
    const targets=[{requestId:'old_zip1',downloadId:'alpha'},{requestId:'old_zip2',downloadId:'beta'}];
    const wizard=name==='run_collection_wizard', nested=name==='reviewed_cleanup';
    const original=wizard
      ? {context,modId:'owner',startRequestId:'start_01',doneRequestId:'done_002',apply:true}
      : {context,targets,reviewSHA256:'a'.repeat(64),externalInputsAndRollbackExcluded:true};
    const action=wizard ? name : 'apply_cleanup_batch';
    const dispatch=`schedule('${action}',${JSON.stringify(original)},()=>process.exit(35))`;
    await runClient(root,`
      import {schedule} from '${new URL('./agent-queue.mjs',import.meta.url).href}';
      await ${nested ? `schedule('reviewed_cleanup',${JSON.stringify({targets})},()=>${dispatch})` : dispatch};
    `,35);
    const reverseKeys=value=>Array.isArray(value)?value.map(reverseKeys)
      : value && typeof value==='object'?Object.fromEntries(Object.entries(value).reverse().map(([key,v])=>[key,reverseKeys(v)])):value;
    const reordered=reverseKeys(original);
    assert.deepEqual(reordered,original);
    assert.notEqual(JSON.stringify(reordered),JSON.stringify(original));
    const admit=args=>schedule(action,args,()=>42,{file});
    await assert.rejects(admit(reordered),/QUEUE_RECHECK_REQUIRED/);
    await assert.rejects(admit({...reordered,context:{...context,profileId:'other'}}),/QUEUE_INSPECT_INTERRUPTED/);
    if (!wizard) await assert.rejects(admit({...reordered,targets:[...targets].reverse()}),/QUEUE_INSPECT_INTERRUPTED/);
    assert.equal(await admit(reordered),42);
    // A previous client recorded only the digest of the original JSON bytes.
    // Reconstruct that historical row without adding any argument material.
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
    const db=new DatabaseSync(file);
    try {
      const {details}=db.prepare("SELECT details FROM jobs WHERE state='interrupted'").get();
      const {operation,requestIds,resources}=JSON.parse(details);
      const field=nested?'archiveChildSHA256':'resumeSHA256';
      const digest=createHash('sha256').update(JSON.stringify(original)).digest('hex');
      assert.equal(JSON.parse(details)[field],digest);
      db.prepare("UPDATE jobs SET details=? WHERE state='interrupted'")
        .run(JSON.stringify({operation,requestIds,resources,[field]:digest}));
    } finally {db.close();}
    await assert.rejects(admit(reordered),/QUEUE_INSPECT_INTERRUPTED/);
    assert.equal(await admit(original),42);
  });

test('partial cleanup through MCP invalidates previously queued deploy',async t=>{
  const {file}=workspace(t);
  const gate=Promise.withResolvers();
  const first=schedule('apply_cleanup_batch',{},()=>gate.promise,{file});
  const next=schedule('deploy_mods',{},assert.fail,{file});
  gate.resolve({structuredContent:{status:'held'}});
  await first;
  await assert.rejects(next,/QUEUE_RECHECK_REQUIRED/);
});

const writeFixture=`
  import path from 'node:path';
  import receipts from '${new URL('./receipts.cjs',import.meta.url).href}';
  const context={gameId:'cyberpunk2077',profileId:'main',gamePath:path.resolve('Game'),
    stagingPath:path.resolve('Mods'),downloadPath:path.resolve('Downloads'),
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'2:4'}};
  const flags={modIds:['Example'],enabled:false};
  const argsFor=(requestId,name)=>({...context,requestId,...(name==='set_mods_enabled'?flags:{})});
  const ack=(operation,requestId,fields={})=>({protocol:'vortex-agent/1',operation,requestId,
    operationCompleted:true,diskDeploymentVerified:false,verificationRequired:receipts.VERIFICATION,...fields});
  const reply=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
  const success=value=>({...reply(value),structuredContent:value});
  const health=reply({protocol:'vortex-agent/1',...context});
`;

test('two real bridge callers share the lane, read status during work and cancel waiting writes',async t=>{
  const {root}=workspace(t);
  const source=`
    import assert from 'node:assert/strict';
    import {handler,clientRemote} from '${new URL('./bridge.mjs',import.meta.url).href}';
    import credential from '${new URL('./credential.cjs',import.meta.url).href}';
    ${writeFixture}
    const entered=Promise.withResolvers(),release=Promise.withResolvers(),sent=[];
    credential.readToken=async()=> 'test';
    globalThis.fetch=async (_url,{body})=>{
      const {name,arguments:args}=JSON.parse(body).params;
      if(name!=='health') {
        sent.push(args.requestId);
        entered.resolve();
        await release.promise;
      }
      const result=name==='health'?health:success(ack(name,args.requestId,
        name==='deploy_mods'?{deploymentPromiseResolved:true}:{...flags,enabledFlagsVerified:true}));
      return Response.json({jsonrpc:'2.0',id:1,result});
    };
    const a=handler(), b=handler();
    const init={jsonrpc:'2.0',method:'initialize',id:0};
    for (const handle of [a,b]) assert.ok((await handle(init)).result);
    const call=(handle,id,name)=>handle({jsonrpc:'2.0',method:'tools/call',id,params:{name,
      arguments:name==='health'?{}:argsFor(id,name)}});
    const first=call(a,'request_first','deploy_mods');
    await entered.promise;
    const second=call(b,'request_second','set_mods_enabled');
    const status=await clientRemote('tools/call',{name:'inspect_agent_queue'});
    assert.deepEqual(status.structuredContent.active.map(r=>r.state),['running','waiting']);
    assert.ok((await call(b,'read_only','health')).result);
    await b({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'request_second'}});
    await second;
    release.resolve();
    assert.ok((await first).result);
    assert.deepEqual(sent,['request_first']);
    const lookup=Promise.withResolvers(),token=Promise.withResolvers();
    credential.readToken=()=>{lookup.resolve();return token.promise;};
    const admitted=call(a,'cancel_before_send','deploy_mods');
    await lookup.promise;
    const queued=call(b,'request_still_waiting','set_mods_enabled');
    await a({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'cancel_before_send'}});
    token.resolve('fixture');
    const stopped=await admitted;
    assert.ok((await queued).result);
    assert.deepEqual(sent,['request_first','request_still_waiting']);
    assert.equal(stopped.error.message,'QUEUE_CANCELLED_BEFORE_DISPATCH');
    const discovery=Promise.withResolvers(),pending=Promise.withResolvers();
    credential.readToken=()=>{discovery.resolve();return pending.promise;};
    const tracked=call(a,'cancel_discovery','install_tracked_nexus_zip');
    await discovery.promise;
    const next=call(b,'request_after_discovery','deploy_mods');
    await a({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'cancel_discovery'}});
    pending.resolve('fixture');
    assert.equal((await tracked).result.structuredContent.code,'TRACKED_INSTALL_CANCELLED_BEFORE_DISPATCH');
    assert.ok((await next).result);
    assert.deepEqual(sent,['request_first','request_still_waiting','request_after_discovery']);
  `;
  await runClient(root,source);
});

test('a cancelled v1 deployment waiting for admission has no native effects',async()=>{
  const plan={version:1,context:{gameId:'cyberpunk2077',profileId:'fake',gamePath:'F:/Game',
    stagingPath:'F:/Mods',downloadPath:'D:/Downloads',filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'2:4'}},
    steps:[],deploy:{requestId:'shared_deploy'}};
  const result=await clientRemote('tools/call',{name:'run_mod_plan',arguments:{plan,apply:true}},
    undefined,{signal:AbortSignal.abort()});
  assert.equal(result.structuredContent.code,'PLAN_CANCELLED');
  assert.equal(result.structuredContent.nativeEffects,false);
});

test('invalid direct write results invalidate waiting approvals before the queue is released',async t=>{
  const {root}=workspace(t);
  await runClient(root,`
    import assert from 'node:assert/strict';
    import {handler,clientRemote} from '${new URL('./bridge.mjs',import.meta.url).href}';
    import {createToolCaller} from '${new URL('./session.mjs',import.meta.url).href}';
    import credential from '${new URL('./credential.cjs',import.meta.url).href}';
    ${writeFixture}
    let response,entered,release;
    const sent=[];
    credential.readToken=async()=> 'synthetic';
    globalThis.fetch=async (_url,{body})=>{
      const {name}=JSON.parse(body).params;
      if(name!=='health') {
        sent.push(name);
        entered.resolve();
        await release.promise;
      }
      return Response.json({jsonrpc:'2.0',id:1,result:name==='health'?health:response});
    };
    const a=handler(), b=handler(), direct=createToolCaller();
    for (const h of [a,b]) assert.ok((await h({jsonrpc:'2.0',method:'initialize',id:0})).result);
    const call=(h,id,name,args=argsFor(id,name))=>h({jsonrpc:'2.0',method:'tools/call',id,params:{name,arguments:args}});
    const deploy={deploymentPromiseResolved:true};
    const download={nexusModId:4,nexusFileId:5,size:123,sha256:'a'.repeat(64),reuseOnly:true};
    const downloaded={downloadId:'Archive',reused:true,archiveSha256Verified:true,size:123,autoInstall:false,archiveCRCVerified:false};
    let index=0;
    async function refuse(name,extra,makeResult) {
      entered=Promise.withResolvers();
      release=Promise.withResolvers();
      const id='first_write_'+index;
      const args=name==='apply_cleanup_batch'?extra:{...argsFor(id,name),...extra};
      response=makeResult(id);
      const first=index%2===0 ? call(a,id,name,args)
        : direct(name,args).catch(error=>({error}));
      await entered.promise;
      const next=call(b,'next_write_'+index,'deploy_mods');
      release.resolve();
      const [refused,waiting]=await Promise.all([first,next]);
      assert.ok(refused.error,'accepted invalid result '+index+' for '+name);
      assert.equal(waiting.error?.message,'QUEUE_RECHECK_REQUIRED');
      const queue=await clientRemote('tools/call',{name:'inspect_agent_queue'});
      assert.deepEqual(queue.structuredContent.recent.slice(0,2).map(row=>row.state),['recheck','inspect']);
      assert.deepEqual(sent.splice(0),[name]);
      index++;
    }
    for (const result of [{},null,{content:[]},{...health,isError:'false'},
      {...health,structuredContent:{protocol:'other'}},{content:[{type:'text',text:'not JSON'}]},reply(null),reply({})])
      await refuse('deploy_mods',{},()=>result);
    for (const override of [{operationCompleted:false},{requestId:'another_request'},{operation:'download_nexus'},
      {protocol:'other'},{diskDeploymentVerified:true},{verificationRequired:undefined},
      {deploymentPromiseResolved:undefined},{deploymentPromiseResolved:false},{receiptVersion:2}])
      await refuse('deploy_mods',{},id=>success(ack('deploy_mods',id,{...deploy,...override})));
    await refuse('set_mods_enabled',{},id=>success(ack('set_mods_enabled',id,
      {...flags,modIds:['Another'],enabledFlagsVerified:true})));
    await refuse('download_nexus',download,id=>success(ack('download_nexus',id,{...downloaded,reused:false})));
    const automation={enabled:false,expectedEnabled:true};
    const changed={enabled:false,previousEnabled:true,globalSetting:true,deploymentManifestPreserved:true};
    await refuse('set_deployment_automation',automation,id=>success(ack('set_deployment_automation',id,
      {...changed,deploymentManifestPreserved:false})));
    const batch={context:{...context,manifestSHA256:'b'.repeat(64)},externalInputsAndRollbackExcluded:true,
      reviewSHA256:'c'.repeat(64),targets:[1,2].map(n=>({requestId:'recycle_'+n,downloadId:'archive_'+n,
        archivePath:path.join(context.downloadPath,n+'.zip'),archiveGenerationSHA256:'d'.repeat(64),
        size:100,sha256:'e'.repeat(64),nexusModId:n,nexusFileId:n}))};
    const results=batch.targets.map(({requestId,downloadId},i)=>({requestId,downloadId,
      status:i?'verified':'previously_verified'}));
    for (const rows of [[],results.slice(0,1),[...results].reverse(),[results[0],{...results[1],status:'uncertain'}],
      [results[0],{...results[1],requestId:'another_request'}],[results[0],{...results[1],downloadId:'other'}],
      [{...results[0],status:'verified'},{...results[1],status:'previously_verified'}]])
      await refuse('apply_cleanup_batch',batch,()=>success({status:'completed',results:rows}));
    await refuse('apply_cleanup_batch',batch,()=>success({status:'completed',results,code:'FAILED'}));
    await refuse('apply_cleanup_batch',batch,()=>success({status:'held',results,code:'FAILED',stoppedAt:2}));
    async function accept(name,extra,makeResult,state='returned') {
      const id='example_'+index++;
      response=makeResult(id);
      const args=name==='apply_cleanup_batch'?extra:{...argsFor(id,name),...extra};
      const observed=await call(a,id,name,args);
      assert.deepEqual(observed.result?.content,response.content,name);
      assert.equal(observed.result.isError,response.isError);
      const queue=await clientRemote('tools/call',{name:'inspect_agent_queue'});
      assert.equal(queue.structuredContent.recent[0].state,state);
      assert.deepEqual(sent.splice(0),[name]);
    }
    for(const wrap of [reply,success,value=>({content:[],structuredContent:value})])
      await accept('deploy_mods',{},id=>wrap(ack('deploy_mods',id,deploy)));
    await accept('deploy_mods',{},()=>({...reply({error:'TOOL_CONCURRENCY_LIMIT'}),isError:true}),'inspect');
    await accept('download_nexus',download,id=>success(ack('download_nexus',id,downloaded)));
    await accept('set_deployment_automation',automation,id=>success(ack('set_deployment_automation',id,changed)));
    await accept('apply_cleanup_batch',batch,()=>success({status:'completed',results}));
    for(const wrap of [reply,success])
      await accept('apply_cleanup_batch',batch,()=>wrap({status:'held',code:'MISSING_RECEIPT',stoppedAt:1,
        results:[results[0],{...results[1],status:'uncertain'}]}),'inspect');
  `);
});

test('polling does not reserve a SQLite write transaction behind a live owner',async t=>{
  const {file}=workspace(t), gate=Promise.withResolvers();
  const first=schedule('deploy_mods',{},()=>gate.promise,{file});
  const next=schedule('run_mod_plan',{},()=>42,{file});
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
  const db=new DatabaseSync(file);
  try {
    db.exec('BEGIN IMMEDIATE');
    // A competing write transaction here would synchronously block the
    // poller until its busy timeout, then fail the pending request.
    await delay(260);
    assert.deepEqual(inspectQueue(file).active.map(r=>r.state),['running','waiting']);
  } finally {
    db.close();
    gate.resolve();
    await first;
  }
  assert.equal(await next,42);
});

test('a fresh private continuation refers to an interrupted Start without claiming its request ID',async t=>{
  const {root,file}=workspace(t);
  const start='start_reviewed_private_collection',id='private_start';
  await worker(root,id,true,start);
  await assert.rejects(schedule(start,{requestId:id},assert.fail,{file}),/QUEUE_RECHECK_REQUIRED/);
  for(const name of ['finish_reviewed_private_collection','pause_collection_install','dismiss_incomplete_private_collection']){
    const requestId='next_'+name;
    await schedule(name,{requestId,startRequestId:id},()=>{}, {file});
    assert.deepEqual(inspectQueue(file).recent[0].requestIds,[requestId]);
  }
  await assert.rejects(schedule(start,{requestId:id},assert.fail,{file}),/QUEUE_INSPECT_INTERRUPTED/);
  await assert.rejects(schedule('run_collection_wizard',{startRequestId:id,doneRequestId:'fresh_done'},assert.fail,{file}),
    /QUEUE_INSPECT_INTERRUPTED/);
});

test('only the exact dispatched archive child can reconcile after the mixed parent exits',async t=>{
  const {root,file}=workspace(t);
  const targets=[{requestId:'old_zip1'},{requestId:'old_zip2'}],dev={requestId:'dev_keep'};
  const child={targets,reviewSHA256:'a'.repeat(64),externalInputsAndRollbackExcluded:true};
  const parent={targets:[...targets,dev]};
  await runClient(root,`
    import {schedule} from '${new URL('./agent-queue.mjs',import.meta.url).href}';
    await schedule('reviewed_cleanup',${JSON.stringify(parent)},()=>
      schedule('apply_cleanup_batch',${JSON.stringify(child)},()=>process.exit(35)));
  `,35);
  const batch='apply_cleanup_batch';
  await assert.rejects(schedule(batch,child,assert.fail,{file}),/QUEUE_RECHECK_REQUIRED/);
  for(const [name,args] of [['reviewed_cleanup',parent],['retire_download',targets[0]],
    [batch,{...child,reviewSHA256:'b'.repeat(64)}],[batch,{...child,targets:[dev]}]])
    await assert.rejects(schedule(name,args,assert.fail,{file}),/QUEUE_INSPECT_INTERRUPTED/);
  assert.equal(await schedule(batch,child,()=>42,{file}),42);
});
