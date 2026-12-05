'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const {stage,recycle} = require('./download-retirement-windows.cjs');

const supported = process.platform==='win32' && process.arch==='x64';
const native = {skip:!supported || 'set VORTEX_DOWNLOAD_RECYCLE_FIXTURE=1 for the Windows Recycle Bin fixture'};
const windows = {skip:!supported};

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vortex-download-retirement-fixture-'));
  const source=path.join(root,'Synthetic Archive.zip');
  const heldDirectory=path.join(root,'held');
  const body=Buffer.from('Synthetic archived bytes only');
  fs.writeFileSync(source,body,{flag:'wx'});
  const file=path.join(heldDirectory,path.basename(source));
  const info=fs.lstatSync(source,{bigint:true});
  const sourceNodeId=`${info.dev}:${info.ino}`;
  const sha256=createHash('sha256').update(body).digest('hex');
  const size=body.length;
  const intent=path.join(root,'fixture-recycle-intent.json');
  const result=path.join(root,'fixture-recycle-result.json');
  t.after(()=>{
    // Leave the test operation's intent and evidence together for reconciliation.
    if (fs.existsSync(intent)) return;
    for (const extra of [source,file,path.join(root,'alias.zip'),path.join(root,'prior.zip'),path.join(root,'junction'),path.join(heldDirectory,'prior.zip')]) {
      if (fs.existsSync(extra)) fs.unlinkSync(extra);
    }
    if (fs.existsSync(heldDirectory)) fs.rmdirSync(heldDirectory);
    fs.rmdirSync(root);
  });
  return {source,heldDirectory,body,file,sha256,size,sourceNodeId,intent,result};
}

function durable(file,value) {
  const handle=fs.openSync(file,'wx');
  try { fs.writeFileSync(handle,JSON.stringify(value)+'\n'); fs.fsyncSync(handle); }
  finally { fs.closeSync(handle); }
}

test('same-volume staging preserves the Node device and inode for the original archive', windows, async t=>{
  const f=fixture(t);
  assert.deepEqual(await stage(f),{file:f.file,sha256:f.sha256,size:f.size,sourceNodeId:f.sourceNodeId,stageVerified:true});
  const stat=fs.lstatSync(f.file,{bigint:true});
  assert.equal(`${stat.dev}:${stat.ino}`,f.sourceNodeId);
  assert.deepEqual(fs.readFileSync(f.file),f.body);
  assert.equal(fs.existsSync(f.source),false);
});

test('stage refuses a replacement file with the same bytes and a different node ID', windows, async t=>{
  const f=fixture(t);
  fs.renameSync(f.source,path.join(path.dirname(f.source),'prior.zip'));
  fs.writeFileSync(f.source,f.body,{flag:'wx'});
  await assert.rejects(stage(f),/DOWNLOAD_RETIRE_WINDOWS_FILE_IDENTITY_CHANGED/);
  assert.deepEqual(fs.readFileSync(f.source),f.body);
  assert.equal(fs.existsSync(f.file),false);
});

test('stage refuses a wrong content hash, a hardlink and an occupied destination', windows, async t=>{
  const f=fixture(t);
  await assert.rejects(stage({...f,sha256:'f'.repeat(64)}),/DOWNLOAD_RETIRE_WINDOWS_FILE_SHA256_CHANGED/);
  const alias=path.join(path.dirname(f.source),'alias.zip');
  fs.linkSync(f.source,alias);
  await assert.rejects(stage(f),/DOWNLOAD_RETIRE_WINDOWS_FILE_IDENTITY_CHANGED/);
  fs.unlinkSync(alias);
  fs.mkdirSync(f.heldDirectory);
  fs.writeFileSync(f.file,'fixture keeper',{flag:'wx'});
  await assert.rejects(stage(f),/DOWNLOAD_RETIRE_WINDOWS_HELD_DIRECTORY_EXISTS/);
  assert.equal(fs.readFileSync(f.file,'utf8'),'fixture keeper');
  assert.deepEqual(fs.readFileSync(f.source),f.body);
});

test('stage refuses a junction in an absolute source path', windows, async t=>{
  const f=fixture(t);
  const root=path.dirname(f.source);
  const junction=path.join(root,'junction');
  fs.symlinkSync(root,junction,'junction');
  await assert.rejects(stage({...f,source:path.join(junction,path.basename(f.source))}),
    /DOWNLOAD_RETIRE_WINDOWS_HANDLE_IDENTITY_UNAVAILABLE/);
  assert.deepEqual(fs.readFileSync(f.source),f.body);
  assert.equal(fs.existsSync(f.heldDirectory),false);
});

test('recycle refuses a same-bytes replacement within the protected held directory', windows, async t=>{
  const f=fixture(t);
  const moved=await stage(f);
  const prior=path.join(f.heldDirectory,'prior.zip');
  fs.renameSync(moved.file,prior);
  fs.writeFileSync(moved.file,f.body,{flag:'wx'});
  await assert.rejects(recycle(moved),/DOWNLOAD_RETIRE_WINDOWS_FILE_IDENTITY_CHANGED/);
  assert.deepEqual(fs.readFileSync(prior),f.body);
  assert.deepEqual(fs.readFileSync(moved.file),f.body);
});

test('stage refuses a path containing a traversal component without launching the native backend', async()=>{
  await assert.rejects(stage({source:'C:\\bad\\..\\archive.zip',heldDirectory:'C:\\hold',sha256:'a'.repeat(64),
    size:1,sourceNodeId:'1:2'}),/DOWNLOAD_RETIRE_WINDOWS_INVALID_PATH/);
});

test('Windows recycle-only Shell call verifies the original path and immutable bytes in the Bin',
  process.env.VORTEX_DOWNLOAD_RECYCLE_FIXTURE==='1' ? windows : native, async t=>{
    const f=fixture(t);
    const moved=await stage(f);
    durable(f.intent,{schema:'synthetic-download-retirement-fixture/1',literalTarget:moved.file,
      sha256:moved.sha256,size:moved.size,sourceNodeId:moved.sourceNodeId});
    t.diagnostic('Synthetic receipt directory: '+path.dirname(f.intent));
    const recycled=await recycle(moved);
    durable(f.result,recycled);
    assert.equal(recycled.recycleEntryVerified,true);
    assert.equal(recycled.recycled,true);
    assert.equal(recycled.sourceNodeId,f.sourceNodeId);
    assert.equal(fs.existsSync(f.file),false);
    assert.equal(fs.existsSync(f.source),false);
    assert(!JSON.stringify(recycled).includes('$Recycle.Bin'));
  });
