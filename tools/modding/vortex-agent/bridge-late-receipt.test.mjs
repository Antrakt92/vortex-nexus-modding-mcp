import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {remote, clientRemote} from './bridge.mjs';
import {canonicalPlanId} from './plan-journal.mjs';
import receipts from './receipts.cjs';

const protocol = 'vortex-agent/1', operation = 'install_local_archive';
const context = {gameId:'cyberpunk2077', profileId:'active', gamePath:'F:/Game', stagingPath:'F:/Mods',
  downloadPath:'D:/Downloads', filesystemIds:{gamePath:'1:2', stagingPath:'1:3', downloadPath:'2:4'}};
const step = {operation, requestId:'install_case_01', archivePath:'D:/Inbox/owned.zip', size:123, sha256:'b'.repeat(64)};
const plan = {version:1, context, steps:[step], deploy:null};
const {operation:unusedName, ...params} = step;
const args = {...context,...params};
const unused = {protocol, attempt:null, completion:null, failure:null, interlock:null, interlockCleared:false,
  adapterTerminalReceiptObserved:false, terminalOperationVerified:false, incompleteCompletionObserved:false, receiptIssues:[]};
const ack = {protocol, operation, requestId:step.requestId, operationCompleted:true, diskDeploymentVerified:false,
  verificationRequired:receipts.VERIFICATION, modId:'owned', downloadId:'dl-1', installedRecordVerified:true,
  enabled:false, archiveSha256Verified:true, payloadFilesVerified:3};
const reply = value => Response.json({jsonrpc:'2.0', id:1, result:{content:[{type:'text', text:JSON.stringify(value)}]}});
function fixture({edit=()=>{}, initial=unused, lostRead=false, pending=false, changedProfile=false, switchAfterReceipt=false, afterHealth={}}={}) {
  const calls = [];
  let record,postInstallChecks=0;
  const fetcher = async (_url, {body}) => {
    const {name,arguments:parameters} = JSON.parse(body).params;
    calls.push(name);
    if (name==='health') {
      if(record)postInstallChecks++;
      const switched=record && (changedProfile || (switchAfterReceipt && postInstallChecks>1));
      return reply({protocol,...context,...(record ? afterHealth : {}),...(switched ? {profileId:'changed'} : {})});
    }
    if (name==='read_local_install_readiness') return reply({localArchiveInstallSupported:true,
      sourceAdmissionVerified:true, hostVersion:'2.12.0', nativeEffects:false, reviewedDynamicExtensions:1});
    if (name==='reconcile_operation') {
      assert.deepEqual(parameters, {requestId:step.requestId});
      if (lostRead && record) throw Error('unavailable');
      if (pending && record) {
        const interlock=pending==='foreign'?{...record.attempt,requestId:'another_id'}:record.attempt;
        if(pending==='cleanup'){pending=false;return reply({...record,interlock});}
        pending=false;
        return reply({...unused,attempt:record.attempt,interlock});
      }
      return reply(record ?? initial);
    }
    assert.equal(name, operation);
    assert.deepEqual(parameters, args);
    await delay(4);
    const identity = {protocol, operation, receiptVersion:receipts.VERSION, gameId:args.gameId,
      profileId:args.profileId, requestId:args.requestId, at:new Date().toISOString()};
    record = {...unused, terminalOperationVerified:true, adapterTerminalReceiptObserved:true,
      attempt:{...identity, parameters}, completion:{...identity,...ack},
      localInstall:{modId:ack.modId, installed:true, enabled:false, downloadId:ack.downloadId, replayAllowed:false},
      download:[{id:ack.downloadId, state:'finished', terminalObserved:true}]};
    edit(record);
    return Response.json({jsonrpc:'2.0', id:1, error:{code:-32000, message:'lost reply'}});
  };
  const transport = (method,params) => remote(method,params,fetcher,async ()=>'synthetic');
  const journal = {begin:()=>({planId:canonicalPlanId(plan), intent(){}, observed(){}, finish(){}})};
  return {calls, direct:()=>transport('tools/call',{name:operation,arguments:args}),
    run:async()=> (await clientRemote('tools/call',{name:'run_mod_plan',arguments:{plan,apply:true}},transport,{journal})).structuredContent};
}

test('direct lost reply recovers only acknowledgement fields after one targeted read', async()=>{
  const f=fixture();
  const response=await f.direct();
  assert.deepEqual(response.structuredContent,ack);
  assert.deepEqual(JSON.parse(response.content[0].text),ack);
  assert.deepEqual(f.calls,[operation,'reconcile_operation','health']);
  const changed=fixture({changedProfile:true});
  await assert.rejects(changed.direct(),/do not retry install_local_archive/);
  assert.deepEqual(changed.calls,[operation,'reconcile_operation','health']);
});

test('a late receipt accepts Windows spelling changes only for the same three roots and identities',async()=>{
  const keys=['gamePath','stagingPath','downloadPath'];
  const spelling=Object.fromEntries(keys.map(key=>[key,context[key].replaceAll('/','\\').toUpperCase()]));
  const f=fixture({afterHealth:spelling});
  assert.equal((await f.run()).status,'completed');
  assert.equal(f.calls.filter(name=>name===operation).length,1);
  for (const key of keys) {
    const changedId={...context.filesystemIds,[key]:'99:99'};
    for (const afterHealth of [{...spelling,[key]:spelling[key]+'2'},{...spelling,filesystemIds:changedId}]) {
      const stale=fixture({afterHealth});
      await assert.rejects(stale.direct(),/do not retry install_local_archive/);
      assert.equal(stale.calls.filter(name=>name===operation).length,1);
    }
    const wrongAttempt=fixture({afterHealth:spelling,edit:r=>{r.attempt.parameters[key]=spelling[key];}});
    await assert.rejects(wrongAttempt.direct(),/do not retry install_local_archive/);
  }
});

test('direct uncertain receipts preserve lost-transport guidance without repeating the effect', async()=>{
  for (const edit of [
    r=>r.attempt.at='2020-01-01T00:00:00.000Z',
    r=>r.completion.at='2099-01-01T00:00:00.000Z',
    r=>r.attempt.parameters.sha256='a'.repeat(64),
    r=>r.attempt.parameters.filesystemIds.gamePath='1:8',
    r=>r.attempt.parameters.requestId='same_zip_other_request',
    r=>r.completion.enabled=true,
    r=>r.completion.extra='unexpected',
    r=>r.localInstall.enabled=true,
    r=>r.localInstall.downloadId='other',
    r=>r.download=[],
    r=>r.receiptIssues=['ISSUE'],
    r=>r.interlock={},
    r=>r.failure={},
    r=>r.terminalOperationVerified=false,
    r=>r.incompleteCompletionObserved=true,
    r=>r.attempt=null,
  ]) {
    const f=fixture({edit});
    await assert.rejects(f.direct(),/do not retry install_local_archive/);
    assert.deepEqual(f.calls,[operation,'reconcile_operation']);
  }
  const offline=fixture({lostRead:true});
  await assert.rejects(offline.direct(),/do not retry install_local_archive/);
  assert.deepEqual(offline.calls,[operation,'reconcile_operation']);
});

test('a cancelled observation neither waits for an unresponsive reader nor repeats an effect', async()=>{
  const controller = new AbortController();
  const calls = [];
  const fetcher = async (_url, {body,signal}) => {
    const request = JSON.parse(body).params;
    calls.push(request.name);
    if (request.name === operation) throw new DOMException('lost','AbortError');
    assert.equal(signal.aborted,false);
    controller.abort();
    return new Promise(()=>{});
  };
  await assert.rejects(remote('tools/call',{name:operation,arguments:args},fetcher,async ()=>'synthetic',
    controller.signal),/do not retry install_local_archive/);
  assert.deepEqual(calls,[operation,'reconcile_operation']);
});

test('run_mod_plan independently verifies a recovered acknowledgement, stops on interlock', async()=>{
  const f=fixture(), completed=await f.run();
  assert.equal(completed.status,'completed',JSON.stringify(completed));
  assert.deepEqual(f.calls.slice(f.calls.indexOf(operation)),[operation,'reconcile_operation','health','reconcile_operation','health']);
  const held=fixture({initial:{...unused,interlock:{}}});
  assert.equal((await held.run()).status,'stopped');
  assert.deepEqual(held.calls,['reconcile_operation']);
  const later=fixture({edit:r=>r.interlock={}});
  assert.equal((await later.run()).status,'stopped');
  assert.equal(later.calls.filter(x=>x===operation).length,1);
});

test('a late profile switch retains the verified archive receipt and stops the plan without replay',async()=>{
  const f=fixture({switchAfterReceipt:true});
  const result=await f.run();
  assert.equal(result.status,'stopped');
  assert.equal(result.code,'PLAN_CONTEXT_DRIFT');
  assert.equal(result.completed.length,1);
  assert.equal(result.completed[0].downloadId,ack.downloadId);
  assert.equal(f.calls.filter(name=>name===operation).length,1);
  assert.deepEqual(f.calls.slice(-2),['reconcile_operation','health']);
});

test('one still-running attempt can settle without another install, a foreign lock stops immediately',async()=>{
  for (const pending of [true,'cleanup']) {
    const ongoing=fixture({pending});
    assert.deepEqual((await ongoing.direct()).structuredContent,ack);
    assert.deepEqual(ongoing.calls,[operation,'reconcile_operation','reconcile_operation','health']);
  }
  const other=fixture({pending:'foreign'});
  await assert.rejects(other.direct(),/do not retry install_local_archive/);
  assert.deepEqual(other.calls,[operation,'reconcile_operation']);
});
