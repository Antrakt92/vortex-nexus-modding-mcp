import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {retained} from './tracked-window-fixture.mjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';

const native={skip:process.platform!=='win32'};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const absent=file=>assert.rejects(fs.lstat(file),{code:'ENOENT'});
const identity=async file=>{
  const stat=await fs.lstat(file,{bigint:true});
  return [stat.dev,stat.ino,stat.birthtimeNs];
};

// Only substitute the live Vortex observation. The launch, paired cache
// proof, startup records, directory generations and NTFS moves stay real.
async function setup(t,late=false){
  const python=execFileSync('python',['-I','-S','-B','-c','import sys;print(sys.executable)'],{encoding:'utf8'}).trim();
  const interpreter={python,pythonSHA256:digest(await fs.readFile(python))};
  const {pins,pair}=await retained(t,undefined,undefined,late,{interpreter,holdLocks:true,cacheCount:14,baseline:{fixture:true}});
  const approvedPlan=pair.stock.plan;
  const {sessionId,runtimeWorkspace}=approvedPlan;
  const build=join(runtimeWorkspace,'local-state','vortex-agent-build');
  const settled=join(build,'tracked-owners-settled-'+sessionId);
  const receipts=join(build,'receipts');
  const ordinary=join(receipts,'mutation.lock');
  const dialog=join(receipts,'native-dialog-control','mutation.lock');
  const manifest=join(runtimeWorkspace,'fixture-manifest');
  await fs.writeFile(manifest,'manifest',{flag:'wx'});
  const {sha256,generation}=await observeOrdinary(manifest,1024);
  const physical=[{sha256}];
  const host={generation:'1:2:3:4',physicalSHA256:digest(JSON.stringify(physical)),manifestPin:[manifest,sha256,generation]};
  const stock=new URL('./tracked-cache-stock.mjs',import.meta.url).href;
  const hooks=registerHooks({load(url,context,next){
    if(url!==stock)return next(url,context);
    return {shortCircuit:true,format:'module',source:`
      export let verifyStock;
      export function setVerifier(fn){verifyStock=fn;}
    `};
  }});
  t.after(()=>hooks.deregister());
  const mock=await import(stock);
  const model={check:async()=>{}};
  mock.setVerifier(async (evidence,observations,records)=>{
    assert.deepEqual(evidence.plan,approvedPlan);
    assert.deepEqual(observations,pair);
    assert.deepEqual(records,physical);
    await model.check();
    return structuredClone(host);
  });
  const {archiveInitialCacheWindow}=await import('./tracked-interrupted-archive.mjs');
  const source={...pins,late,approvedPlan,requestIds:['download_original1','download_original2']};
  const run=options=>archiveInitialCacheWindow(source,pair,physical,options);
  const review=async options=>{
    const {status,summary}=await run(options);
    assert.equal(status,'archive_review_required');
    assert.match(summary.archiveSHA256,/^[a-f0-9]{64}$/);
    assert.match(summary.bindingSHA256,/^[a-f0-9]{64}$/);
    return {approval:summary.archiveSHA256,bindingSHA256:summary.bindingSHA256};
  };
  return {run,review,source,pair,ordinary,dialog,settled,model,host,receipts};
}

test('cache archive requires independent approval and preserves both lock identities and strict refusal',native,async t=>{
  const {run,review,ordinary,dialog,settled,source}=await setup(t);
  const before=await Promise.all([dialog,ordinary].map(identity));
  const options=await review();
  await assert.rejects(run({...options,approval:'0'.repeat(64)}),/APPROVAL/);
  await assert.rejects(run({...options,bindingSHA256:'0'.repeat(64)}),/BINDING/);
  await absent(settled);
  const result=await run(options);
  assert.equal(result.status,'initial_cache_settled');
  const terminal=JSON.parse(await fs.readFile(join(settled,'INITIAL-CACHE.json')));
  assert.equal(terminal.installedDisabled,2);
  assert.equal(terminal.initialCaches,14);
  assert.equal(terminal.strictReadbackRefused,true);
  assert.equal(terminal.strictCode,'TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED');
  assert.equal(terminal.bindingSHA256,options.bindingSHA256);
  assert.equal(terminal.retryAllowed,false);
  const reopened=await run({bindingSHA256:options.bindingSHA256});
  assert.equal(reopened.summary.settledSHA256,result.summary.settledSHA256);
  assert.equal(reopened.summary.archiveSteps,0);
  assert.equal(terminal.readbackSHA256,source.readbackSHA256);
  await absent(join(settled,'COMPLETE.json'));
  await absent(join(settled,'INTERRUPTED.json'));
  for(const [i,lane] of ['native-dialog','ordinary'].entries()){
    await absent(i?ordinary:dialog);
    assert.deepEqual(await identity(join(settled,lane+'.mutation.lock')),before[i]);
  }
});

test('changed stock, incomplete cache proof and foreign interlock leave both locks held',native,async t=>{
  const {run,review,pair,host,ordinary,dialog,settled,receipts}=await setup(t);
  const options=await review();
  const candidate=pair.candidate;
  delete pair.candidate;
  await assert.rejects(run(options),/INITIAL_CACHE/);
  pair.candidate=candidate;
  host.generation='1:2:3:5';
  await assert.rejects(run(options),/BINDING|APPROVAL/);
  host.generation='1:2:3:4';
  await fs.writeFile(join(receipts,'unresolved.json'),'{}',{flag:'wx'});
  await assert.rejects(run(options),/UNRESOLVED/);
  await absent(settled);
  await Promise.all([dialog,ordinary].map(identity));
});

test('identical contents in a different lock cannot authorize archival',native,async t=>{
  const {run,review,ordinary,settled}=await setup(t);
  const options=await review();
  await fs.rename(ordinary,ordinary+'.prior');
  await fs.copyFile(ordinary+'.prior',ordinary);
  await assert.rejects(run(options),/LOCK/);
  await absent(settled);
});

test('late stock and a stopped archive require fresh review after the first lane',native,async t=>{
  const {run,review,model,ordinary,dialog,settled}=await setup(t,true);
  const options=await review();
  const {bindingSHA256}=options;
  model.check=async()=>{
    if((await fs.readdir(settled).catch(e=>{if(e.code==='ENOENT')return [];throw e;}))
        .includes('native-dialog.result.json'))throw Error('fixture stopped');
  };
  await assert.rejects(run(options),/fixture stopped/);
  await absent(dialog);
  await identity(ordinary);
  const moved=join(settled,'native-dialog.mutation.lock'),id=await identity(moved);
  model.check=async()=>{};
  await assert.rejects(run(options),/APPROVAL/);
  const renewed=await review({bindingSHA256});
  assert.notEqual(renewed.approval,options.approval);
  assert.equal(renewed.bindingSHA256,bindingSHA256);
  assert.equal((await run(renewed)).status,'initial_cache_settled');
  assert.deepEqual(await identity(moved),id);
  await absent(ordinary);
});

test('preflight evidence must still be the original file at approval',native,async t=>{
  const {run,review,source,settled,dialog,ordinary}=await setup(t);
  const options=await review();
  await fs.appendFile(join(dirname(source.file),'baseline.json'),' ');
  await assert.rejects(run(options),/BASELINE|PIN/);
  await absent(settled);
  await Promise.all([dialog,ordinary].map(identity));
});

test('an interlock created during stock verification prevents a stale preview',native,async t=>{
  const {run,model,receipts,settled,ordinary,dialog}=await setup(t);
  model.check=()=>fs.writeFile(join(receipts,'unresolved.json'),'{}',{flag:'wx'});
  await assert.rejects(run(),/UNRESOLVED|CHANGED/);
  await absent(settled);
  await Promise.all([dialog,ordinary].map(identity));
});

test('a replaced settlement during the last stock read cannot be reported as confirmed',native,async t=>{
  const {run,model,review,settled}=await setup(t);
  const options=await review();
  await run(options);
  model.check=()=>fs.appendFile(join(settled,'INITIAL-CACHE.json'),' ');
  await assert.rejects(run({bindingSHA256:options.bindingSHA256}),/CHANGED/);
});

test('stock may not return a stale manifest pin to a dry review',native,async t=>{
  const {run,model,host,settled}=await setup(t);
  model.check=()=>fs.appendFile(host.manifestPin[0],' ');
  await assert.rejects(run(),/CHANGED|MANIFEST/);
  await absent(settled);
});

test('both moves survive a lost ordinary confirmation without a second rename',native,async t=>{
  const {run,review,model,ordinary,dialog,settled}=await setup(t);
  const options=await review();
  const result=join(settled,'ordinary.result.json');
  model.check=async()=>{
    if(await fs.stat(result).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}))
      throw Error('fixture stopped before terminal');
  };
  await assert.rejects(run(options),/fixture stopped before terminal/);
  model.check=async()=>{};
  await absent(join(settled,'INITIAL-CACHE.json'));
  await Promise.all([dialog,ordinary].map(absent));
  const lock=join(settled,'ordinary.mutation.lock');
  const id=await identity(lock);
  const lost=join(dirname(settled),'lost-result.json');
  await fs.rename(result,lost);
  const {bindingSHA256}=options;
  const {summary}=await run({bindingSHA256});
  assert.equal(summary.movedLanes,2);
  assert.equal(summary.confirmedLanes,1);
  await assert.rejects(run(options),/APPROVAL/);
  const done=await run({bindingSHA256,approval:summary.archiveSHA256});
  assert.equal(done.status,'initial_cache_settled');
  assert.equal(done.summary.archiveSteps,2);
  assert.deepEqual(await identity(lock),id);
  assert.deepEqual(await fs.readFile(result),await fs.readFile(lost));
});
