import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runTrackedOwnerMailbox } from './tracked-owner-mailbox.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const operationId='op_'+'1'.repeat(32);
const sessionId='2'.repeat(32);
const requestSHA256='3'.repeat(64);

async function setup(t) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-mailbox-'));
  const root=path.join(temp,'ledger'),stage=path.join(temp,'stage'),downloads=path.join(temp,'downloads');
  for (const dir of [root,stage,downloads]) await fs.mkdir(dir);
  const ownerId='New Owner', fileName='owned.zip', bytes='reviewed scratch bytes', file='mod.txt';
  const owner=path.join(stage,ownerId);
  await fs.mkdir(owner);
  for (const filename of [path.join(downloads,fileName),path.join(owner,file)]) await fs.writeFile(filename,bytes,{flag:'wx'});
  const held={phase:'held',operationId,requestSHA256,destination:{leaf:ownerId,parent:stage},files:[{}]};
  const heldBytes=JSON.stringify(held);
  await fs.writeFile(path.join(root,operationId+'.held.json'),heldBytes,{flag:'wx'});
  t.after(async()=>{
    for (const file of await fs.readdir(root)) await fs.unlink(path.join(root,file));
    await fs.unlink(path.join(downloads,fileName));
    await fs.unlink(path.join(owner,file));
    for(const dir of [owner,stage,downloads,root,temp]) await fs.rmdir(dir);
  });
  return {
    command:{sessionId,index:0,operationId,requestSHA256,heldReceiptSHA256:hash(heldBytes)},
    params:{root,stage,downloads,sessionId,deadline:Date.now()+10000,
      rows:[{requestSHA256,selection:{ownerId,fileName,size:Buffer.byteLength(bytes)},archiveSHA256:hash(bytes),
        files:[{path:file,bytes:Buffer.byteLength(bytes),sha256:hash(bytes)}]}],
      verifyHost:()=>{},readback:()=>({status:'absent'}),register:()=>assert.fail('dispatch was not allowed')},
  };
}

for (const [label,mutate,error] of [
  ['command from another session',c=>({...c,sessionId:'4'.repeat(32)}),/TRACKED_MAILBOX_COMMAND/],
  ['stale custody receipt',c=>({...c,heldReceiptSHA256:'5'.repeat(64)}),/TRACKED_MAILBOX_HELD_CHANGED/],
  ['payload with no live Windows seal',c=>c,/TRACKED_MAILBOX_CUSTODY_LOST/],
]) {
  test('renderer refuses '+label, {skip:process.platform!=='win32'}, async t=>{
    const {command,params}=await setup(t);
    await fs.writeFile(path.join(params.root,'command-0.json'),JSON.stringify(mutate(command)),{flag:'wx'});
    await fs.writeFile(path.join(params.root,'command-0.json.ready'),'',{flag:'wx'});
    await assert.rejects(runTrackedOwnerMailbox(params),error);
    await assert.rejects(fs.access(path.join(params.root,operationId+'.dispatch-intent.json')),{code:'ENOENT'});
  });
}
