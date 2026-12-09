import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runTrackedOwnerMailbox } from './tracked-owner-mailbox.mjs';
import { withTrackedOwnerCustody } from './tracked-owner-custody.mjs';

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
  const nativeIdentity=async location=>{
    const stat=await fs.lstat(location,{bigint:true});
    return {schema:'win-file-id128/1',volumeSerialNumber:String(stat.dev),fileId:String(stat.ino)};
  };
  const held={phase:'held',operationId,requestSHA256,destination:{leaf:ownerId,parent:stage,
    parentIdentity:await nativeIdentity(stage),directoryIdentity:await nativeIdentity(owner)},
    files:[{path:file,bytes:Buffer.byteLength(bytes),sha256:hash(bytes),destinationIdentity:await nativeIdentity(path.join(owner,file))}]};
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
    archivePath:path.join(owner,file),
    params:{root,stage,downloads,sessionId,deadline:Date.now()+10000,
      rows:[{requestSHA256,selection:{ownerId,fileName,size:Buffer.byteLength(bytes)},archiveSHA256:hash(bytes),
        files:[{path:file,bytes:Buffer.byteLength(bytes),sha256:hash(bytes)}]}],
      verifyHost:()=>{},verifyArchive:()=>{},readback:()=>({status:'absent'}),register:()=>assert.fail('dispatch was not allowed')},
  };
}

test('renderer refuses a replacement with identical bytes and a different physical generation',
  {skip:process.platform!=='win32'}, async t=>{
    const {command,params,archivePath}=await setup(t);
    const bytes=await fs.readFile(archivePath);
    const old=archivePath+'.previous';
    await fs.rename(archivePath,old);
    await fs.writeFile(archivePath,bytes,{flag:'wx'});
    await fs.unlink(old);
    await fs.writeFile(path.join(params.root,'command-0.json'),JSON.stringify(command),{flag:'wx'});
    await fs.writeFile(path.join(params.root,'command-0.json.ready'),'',{flag:'wx'});
    await assert.rejects(runTrackedOwnerMailbox(params),/TRACKED_MAILBOX_CUSTODY_GENERATION/);
    await assert.rejects(fs.access(path.join(params.root,operationId+'.dispatch-intent.json')),{code:'ENOENT'});
  });

test('real Windows custody joins held files by destination when decoder order differs from review',
  {skip:process.platform!=='win32'}, async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-join-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const stage=path.join(root,'stage'),downloads=path.join(root,'downloads'),sourceRoot=path.join(root,'source');
    await Promise.all([stage,downloads,sourceRoot].map(directory=>fs.mkdir(directory)));
    const selection={ownerId:'New Owner',fileName:'owned.zip',size:3};
    await fs.writeFile(path.join(downloads,selection.fileName),'zip');
    const files=['z.txt','a.txt'].map((name,index)=>({
      sourceRelative:'member-000'+index,path:name,bytes:name.length,sha256:hash(name),
    }));
    await Promise.all(files.map(row=>fs.writeFile(path.join(sourceRoot,row.sourceRelative),row.path)));
    const python=execFileSync('python',['-I','-S','-B','-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim();
    const nativePins='import json,sys; from pathlib import Path; print(json.dumps([{"schema":"win-file-id128/1","volumeSerialNumber":str(s.st_dev),"fileId":str(s.st_ino)} for s in (Path(x).stat() for x in sys.argv[1:])]))';
    const [sourceIdentity,parentIdentity]=JSON.parse(execFileSync(python,['-I','-S','-B','-c',nativePins,sourceRoot,stage]));
    const deadline=Date.now()+10000;
    let registered=false;
    const pending=runTrackedOwnerMailbox({root,stage,downloads,sessionId,deadline,
      rows:[{selection,files:[...files].reverse(),requestSHA256,archiveSHA256:hash('zip')}],
      verifyHost:()=>{},verifyArchive:()=>{},
      readback:()=>({status:registered?'registered-disabled':'absent'}),
      register:()=>{
        registered=true;
        return {disabled:true,archiveMarkerMatched:true,protectedStateUnchanged:true};
      },
    });
    const result=await withTrackedOwnerCustody(python,root,{
      schema:'tracked-owner-custody/1',operationId,requestSHA256,sourceRoot,sourceIdentity,
      destinationParent:stage,parentIdentity,ownerId:selection.ownerId,files,
    },async ()=>{
      const heldReceiptSHA256=hash(await fs.readFile(path.join(root,operationId+'.held.json')));
      await fs.writeFile(path.join(root,'command-0.json'),
        JSON.stringify({sessionId,index:0,operationId,requestSHA256,heldReceiptSHA256}),{flag:'wx'});
      await fs.writeFile(path.join(root,'command-0.json.ready'),'',{flag:'wx'});
      const [receipt]=await pending;
      return {...receipt,nativeReceiptSHA256:hash(await fs.readFile(path.join(root,operationId+'.renderer.json')))};
    },{deadline});
    assert.equal(result.terminal.phase,'released');
    assert.equal(registered,true);
  });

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
