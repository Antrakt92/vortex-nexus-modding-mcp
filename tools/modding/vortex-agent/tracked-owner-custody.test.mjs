import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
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
