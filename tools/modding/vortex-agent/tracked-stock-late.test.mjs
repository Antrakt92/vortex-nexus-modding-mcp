import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fixture,cacheHost} from './tracked-window-fixture.mjs';
import {inspectTrackedWindowEvidence} from './tracked-window-counts.mjs';
import {createHash} from 'node:crypto';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {readLateStockInputs,inspectStockJournal,assertFreshStockStart} from './tracked-owner-start.mjs';
import {lateHostIdentity} from './tracked-stock-late.mjs';

test('late evidence needs an explicit pin, never authorizes a launch, conflicts block revalidation',async t=>{
  const input=await fixture(t,5,{late:true});
  const restore=join(dirname(input.file),'restore');
  const report=await inspectStockJournal(restore);
  assert.equal(report.phase,'late_evidence');
  assert.equal(report.launchAuthorized,false);
  await assert.rejects(assertFreshStockStart(restore),/RECONCILE_LATE_EVIDENCE/);
  await assert.rejects(inspectTrackedWindowEvidence(input),/STOCK_JOURNAL/);
  const proof=await inspectTrackedWindowEvidence({...input,late:true});
  assert.equal(proof.counts.lateObservation,true);
  assert.equal(proof.counts.released,5);
  assert.equal(proof.counts.settlementAllowed,false);
  const cli=spawnSync(process.execPath,[fileURLToPath(new URL('./tracked-window-counts.mjs',import.meta.url)),
    input.file,input.launchSHA256,input.stockSHA256,input.readbackSHA256,input.deploymentSHA256,'--late'],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stdout+cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout),proof.counts);
  await fs.writeFile(join(restore,'stock-start-observed.json'),'{}',{flag:'wx'});
  assert.equal((await inspectStockJournal(restore)).phase,'conflicting_observations');
  await assert.rejects(proof.revalidate(),/STOCK_JOURNAL/);
});

test('wrong host, competing processes and unrelated listener are rejected',()=>{
  const {main,renderer}=cacheHost(true);
  const sample=(processes,listenerPid=renderer.pid)=>lateHostIdentity({processes,listenerPid},main.exe);
  assert.equal(sample([main,renderer]).mainPid,main.pid);
  for(const rows of [[main],[main,renderer,main],[main,renderer,{name:'7z.exe'}],
    [main,{...renderer,parent:3}],[main,{...renderer,exe:'other'}]])assert.throws(()=>sample(rows),/LATE_HOST/);
  assert.throws(()=>sample([main,renderer],main.pid),/LATE_HOST/);
});

for(const [file,change] of [
  ['spawned',{childPid:999}],['spawned',{spawnedAtUTC:'2026-01-01T00:01:03.900Z'}],
  ['spawned',{intentSHA256:'5'.repeat(64)}],['intent',{approved:true}],
  ['late',{lateObservedAtUTC:'2026-01-01T00:01:12.000Z'}],['late',{rendererPid:421}],
  ['late',{lateObservation:false}],['late',{mainGeneration:'134117856000000000'}]
])test('rejects inconsistent '+file+' '+Object.keys(change)[0],async t=>{
  const input=await fixture(t,1,{late:true,edit(name,row){
    if(name==='restore/stock-start-'+file+'.json')Object.assign(row,change);
  }});
  await assert.rejects(inspectTrackedWindowEvidence({...input,late:true}),/TRACKED_STOCK_LATE_/);
});

test('an ordinary observation cannot smuggle late fields',async t=>{
  const input=await fixture(t,1,{edit(name,row){
    if(name==='restore/stock-start-observed.json')row.lateObservation=true;
  }});
  await assert.rejects(inspectTrackedWindowEvidence(input),/STOCK_FIELDS/);
});

test('late input requires the exact linked intent and spawn after expiry, with no overlapping attempt',async t=>{
  const make=async deadline=>{
    const dir=fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'late-stock-');
    const write=async(name,value)=>{
      const data=JSON.stringify(value);
      await fs.writeFile(join(dir,name),data,{flag:'wx'});
      return createHash('sha256').update(data).digest('hex');
    };
    const intentSHA256=await write('stock-start-intent.json',{deadline});
    const pin=await write('stock-start-spawned.json',{intentSHA256});
    await write('stock-start.log','');
    return {dir,pin,write};
  };
  const pending=await make(Date.now()+60000);
  await assert.rejects(readLateStockInputs(pending.dir,pending.pin),/LATE_PENDING/);
  const {dir,pin,write}=await make(1);
  await assert.rejects(readLateStockInputs(dir,'0'.repeat(64)),/PROOF_CHANGED/);
  assert.equal((await readLateStockInputs(dir,pin)).intent.deadline,1);
  await write('stock-recovery-intent.json',{});
  await assert.rejects(readLateStockInputs(dir,pin),/LATE_ARTIFACTS/);
});
