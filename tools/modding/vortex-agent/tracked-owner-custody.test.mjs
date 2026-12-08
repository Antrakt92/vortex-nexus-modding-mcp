import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { withTrackedOwnerCustody } from './tracked-owner-custody.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const pythonScript = 'import json,sys; from pathlib import Path; print(json.dumps([{"schema":"win-file-id128/1","volumeSerialNumber":str(s.st_dev),"fileId":str(s.st_ino)} for s in (Path(x).stat() for x in sys.argv[1:])]))';

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-custody-'));
  const sourceRoot=path.join(root,'source'), destinationParent=path.join(root,'stage'), ledger=path.join(root,'ledger');
  for (const dir of [sourceRoot,destinationParent,ledger]) await fs.mkdir(dir);
  const bytes=Buffer.from('reviewed private fixture\n');
  await fs.writeFile(path.join(sourceRoot,'member-0000'),bytes,{flag:'wx'});
  const python=execFileSync('python',['-B','-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim();
  const [sourceIdentity,parentIdentity]=JSON.parse(execFileSync(python,['-B','-c',pythonScript,sourceRoot,destinationParent]));
  const request={schema:'tracked-owner-custody/1',operationId:'op_'+randomBytes(16).toString('hex'),
    requestSHA256:digest(bytes),sourceRoot,sourceIdentity,destinationParent,parentIdentity,ownerId:'Fixture Owner',
    files:[{sourceRelative:'member-0000',path:'own.bin',bytes:bytes.length,sha256:digest(bytes)}]};
  const target=path.join(destinationParent,request.ownerId,'own.bin');
  const ledgerFile=phase=>path.join(ledger,request.operationId+'.'+phase+'.json');
  t.after(async()=>{
    for (const name of await fs.readdir(ledger)) await fs.unlink(path.join(ledger,name));
    for (const file of [target,path.join(sourceRoot,'member-0000')]) {
      await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
    }
    for (const dir of [path.dirname(target),sourceRoot,destinationParent,ledger,root]) {
      await fs.rmdir(dir).catch(error=>{if(error.code!=='ENOENT')throw error;});
    }
  });
  return {python,ledger,request,target,bytes,ledgerFile};
}

test('native transfer keeps file custody until the bound registration witness', {skip:process.platform!=='win32'}, async t=>{
  const {python,ledger,request,target,bytes,ledgerFile}=await fixture(t);
  const result=await withTrackedOwnerCustody(python,ledger,request,async held=>{
    assert.equal(held.destination.leaf,request.ownerId);
    const assertIdentity=async (file,native)=>{
      const observed=await fs.lstat(file,{bigint:true});
      const [expected]=JSON.parse(execFileSync(python,['-I','-S','-B','-c',pythonScript,file]));
      assert.deepEqual(native,expected);
      // Windows Node stats expose the legacy DWORD serial; the worker retains
      // the full FILE_ID_INFO serial returned by the native transfer.
      assert.equal(observed.dev,BigInt(native.volumeSerialNumber) & 0xffffffffn);
      assert.equal(observed.ino,BigInt(native.fileId));
    };
    await assertIdentity(request.destinationParent,held.destination.parentIdentity);
    await assertIdentity(path.dirname(target),held.destination.directoryIdentity);
    assert.equal(held.files.length,1);
    assert.equal(held.files[0].path,request.files[0].path);
    await assertIdentity(target,held.files[0].destinationIdentity);
    assert.deepEqual(await fs.readFile(target),bytes);
    await assert.rejects(fs.writeFile(target,'unrelated write'));
    await assert.rejects(fs.rename(target,target+'.other'));
    return {nativeReceiptSHA256:digest('native fixture proof'),disabled:true,archiveMarkerMatched:true};
  });
  assert.equal(result.terminal.phase,'released');
  assert.deepEqual(await fs.readFile(target),bytes);
  assert.deepEqual(JSON.parse(await fs.readFile(ledgerFile('released'))),result.terminal);
});

test('missing registration acknowledgement keeps original intent and refuses replay', {skip:process.platform!=='win32'}, async t=>{
  const {python,ledger,request,target,bytes,ledgerFile}=await fixture(t);
  await assert.rejects(withTrackedOwnerCustody(python,ledger,request,async()=>{throw Error('ACK_LOST');}),/ACK_LOST/);
  assert.deepEqual(await fs.readFile(target),bytes);
  await fs.access(ledgerFile('intent'));
  await fs.access(ledgerFile('held'));
  await assert.rejects(fs.access(ledgerFile('released')),{code:'ENOENT'});
  await assert.rejects(withTrackedOwnerCustody(python,ledger,request,async()=>assert.fail('replayed')),/NOT_HELD/);
});

async function copiedWrapper(t, changeWorker) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-worker-fixture-'));
  const files=['tracked-owner-custody.mjs','tracked-owner-custody.py','owned-file-transfer.py'];
  t.after(async()=>{
    for (const name of files) await fs.unlink(path.join(dir,name));
    await fs.rmdir(dir);
  });
  const [runner,worker,helper]=await Promise.all(files.map(name=>fs.readFile(new URL(name,import.meta.url))));
  const {nextWorker,nextRunner}=changeWorker(worker,runner);
  await Promise.all([nextRunner,nextWorker,helper].map((data,index)=>fs.writeFile(path.join(dir,files[index]),data,{flag:'wx'})));
  return (await import(pathToFileURL(path.join(dir,files[0])))).withTrackedOwnerCustody;
}

test('pinned worker source is checked before any custody effect', {skip:process.platform!=='win32'}, async t=>{
  const {python,ledger,request,target,ledgerFile}=await fixture(t);
  const call=await copiedWrapper(t,(worker,runner)=>({
    nextRunner:runner,nextWorker:Buffer.concat([worker,Buffer.from('\n# different fixture generation\n')]),
  }));
  await assert.rejects(call(python,ledger,request,async()=>assert.fail('unverified worker registered')),
    /TRACKED_CUSTODY_SOURCE_UNVERIFIED/);
  await assert.rejects(fs.access(ledgerFile('intent')),{code:'ENOENT'});
  await assert.rejects(fs.access(target),{code:'ENOENT'});
});

test('custody ignores ambient Python package paths and startup hooks', {skip:process.platform!=='win32'}, async t=>{
  const {python,ledger,request,ledgerFile}=await fixture(t);
  const site=path.join(ledger,'sitecustomize.py');
  const marker=ledgerFile('ambient-ran');
  await fs.writeFile(site,`from pathlib import Path\nPath(${JSON.stringify(marker)}).touch()\n`,{flag:'wx'});
  const environment={...process.env,PYTHONPATH:ledger,PYTHONHOME:path.join(ledger,'unused')};
  execFileSync(python,['-B','-c','pass'],{env:{...environment,PYTHONHOME:''},windowsHide:true});
  await fs.unlink(marker);
  const before=Object.fromEntries(['PYTHONHOME','PYTHONPATH'].map(key=>[key,process.env[key]]));
  try {
    process.env.PYTHONHOME=environment.PYTHONHOME;
    process.env.PYTHONPATH=environment.PYTHONPATH;
    const result=await withTrackedOwnerCustody(python,ledger,request,async()=>({
      nativeReceiptSHA256:digest('native fixture proof'),disabled:true,archiveMarkerMatched:true,
    }));
    assert.equal(result.terminal.phase,'released');
  } finally {
    for (const [key,value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key]=value;
    }
  }
  await assert.rejects(fs.access(marker),{code:'ENOENT'});
});

test('deadline aborts command publication without waiting for a blocked worker', {skip:process.platform!=='win32'}, async t=>{
  const {python,ledger,request,ledgerFile}=await fixture(t);
  const marker=ledgerFile('fixture-exited');
  const nextWorker=Buffer.from(`
import json
import os
from pathlib import Path
from sys import stdin
from time import sleep
request = json.loads(stdin.readline())
print(json.dumps({'operationId': request['operationId'], 'requestSHA256':request['requestSHA256'],
                  'phase':'held'}), flush=True)
sleep(3)
Path(os.environ['VORTEX_TRACKED_CUSTODY_LEDGER'], request['operationId']+'.fixture-exited.json').touch()
`);
  const call=await copiedWrapper(t,(worker,runner)=>({
    nextWorker,nextRunner:runner.toString().replace(digest(worker),digest(nextWorker)),
  }));
  let observedSignal, callback, latePublish=false;
  const started=Date.now();
  await assert.rejects(call(python,ledger,request,async (_held,signal)=>{
    observedSignal=signal;
    callback=delay(2500).then(()=>{
      if (signal.aborted) return;
      latePublish=true;
    });
    await callback;
    return {nativeReceiptSHA256:digest('late'),disabled:true,archiveMarkerMatched:true};
  },{deadline:started+1200}),/TRACKED_CUSTODY_TIMED_OUT/);
  assert.ok(observedSignal?.aborted);
  await assert.rejects(fs.access(marker),{code:'ENOENT'});
  await callback;
  assert.equal(latePublish,false);
  await assert.rejects(fs.access(ledgerFile('registration')),{code:'ENOENT'});
  const waitUntil=Date.now()+5000;
  while (Date.now()<waitUntil) {
    try { await fs.access(marker); break; }
    catch(error) { if(error.code!=='ENOENT')throw error; await delay(50); }
  }
  await fs.access(marker);
});

test('a custody worker exit aborts the registration callback', {skip:process.platform!=='win32'}, async t=>{
  const {python,ledger,request,ledgerFile}=await fixture(t);
  const nextWorker=Buffer.from(`
import json
from sys import stdin
from time import sleep
request = json.loads(stdin.readline())
print(json.dumps({'operationId': request['operationId'], 'requestSHA256':request['requestSHA256'],
                  'phase':'held'}), flush=True)
sleep(0.1)
`);
  const call=await copiedWrapper(t,(worker,runner)=>({
    nextWorker,nextRunner:runner.toString().replace(digest(worker),digest(nextWorker)),
  }));
  let observedSignal;
  await assert.rejects(call(python,ledger,request,async (_held,signal)=>{
    observedSignal=signal;
    await delay(5000,undefined,{signal});
    assert.fail('registration continued without the custody worker');
  }),/TRACKED_CUSTODY_LOST/);
  assert.ok(observedSignal?.aborted);
  await assert.rejects(fs.access(ledgerFile('registration')),{code:'ENOENT'});
});
