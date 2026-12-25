import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bindTrackedPatchedPayload } from './tracked-owner-patched-bindings.mjs';
import {beginCompiledReview,inspectCompiledPayload,isPatchedTaskFile} from './tracked-update-plan.mjs';

const hash = (value, algorithm = 'sha256') => createHash(algorithm).update(value).digest('hex');
const id = async file => {
  const stat = await fs.lstat(file,{bigint:true});
  return `${stat.dev}:${stat.ino}`;
};

async function fixture(t, {unfilteredMembers=2, unfilteredPatches=1, listedMembers=2} = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'patched-owner-bindings-')));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const localStateRoot = path.join(root,'local-state');
  const task = path.join(localStateRoot,'qualified');
  const game = path.join(root,'game'), stage = path.join(root,'stage'), downloads = path.join(root,'downloads');
  for (const dir of [localStateRoot,task,game,stage,downloads]) await fs.mkdir(dir);
  const receipt = {
    schema:'tracked-owner-patched-payload/1',
    evidenceSHA256:hash('evidence'),patchArchiveSHA256:hash('assets'),nativeReplaySHA256:hash('native replay'),
    packages:[],nativeEffects:false,
  };
  for (const index of [0,1]) {
    const sourceRoot = path.join(task,'payload-'+index);
    await fs.mkdir(sourceRoot);
    const files = [];
    const memberCount = index === 0 ? unfilteredMembers : listedMembers;
    for (let member = 0; member < memberCount; member++) {
      const data = member === 0 ? Buffer.from('fixture modified postimage') : Buffer.alloc(0);
      const sourceRelative = 'member-'+String(member).padStart(4,'0');
      const destination = `r6/scripts/fixture-${index}/file-${1-member}.reds`;
      await fs.writeFile(path.join(sourceRoot,sourceRelative),data,{flag:'wx'});
      files.push({sourceRelative,path:destination,bytes:data.length,sha256:hash(data)});
    }
    receipt.packages.push({
      nexusModId:25552+index,nexusFileId:189000+index,version:'3.07.'+index,
      archiveSHA256:hash('archive'+index),archiveMD5:hash('archive'+index,'md5'),archiveBytes:1234+index,
      collectionInstallSpec:{
        patches:Object.fromEntries(files.slice(0,index === 0 ? unfilteredPatches : 1)
          .map(({path}) => [path,'ABCD0123'])),
        fileList:index ? files.map(file => ({path:file.path,md5:hash(file.path,'md5')})) : [],
      },
      sourceRoot,files,
    });
  }
  const rows = receipt.packages.map(pkg => ({
    selection:{nexusModId:pkg.nexusModId,nexusFileId:pkg.nexusFileId,version:pkg.version,md5:pkg.archiveMD5,size:pkg.archiveBytes},
    archiveSHA256:pkg.archiveSHA256,collectionInstallSpec:structuredClone(pkg.collectionInstallSpec),
    files:pkg.files.map(({sourceRelative,...file}) => file).reverse(),
  })).reverse();
  const plan = {
    schema:'tracked-owner-patched-launch/1',approved:true,game,stage,downloads,
    filesystemIds:{gamePath:await id(game),stagingPath:await id(stage),downloadPath:await id(downloads)},
    patchedPayloadFile:path.join(task,'PATCHED-PAYLOAD.json'),patchedPayloadSHA256:'',rows,
  };
  async function setReceipt(bytes = Buffer.from(JSON.stringify(receipt)+'\n')) {
    await fs.writeFile(plan.patchedPayloadFile,bytes);
    plan.patchedPayloadSHA256 = hash(bytes);
  }
  await setReceipt();
  const bind = (value=plan) => bindTrackedPatchedPayload(value,{localStateRoot});
  return {root,task,game,stage,plan,receipt,setReceipt,bind};
}

test('joins both compiled packages in launch order without rearranging private source members',async t=>{
  const {plan,receipt,bind} = await fixture(t);
  const before = structuredClone(plan);
  const bound = await bind();
  assert.deepEqual(bound,[...receipt.packages].reverse().map(({sourceRoot,files}) => ({sourceRoot,files})));
  assert.deepEqual(plan,before);
});

test('launch binds the native limit and preserves a larger unfiltered tree', async t => {
  const {bind} = await fixture(t,{unfilteredMembers:257,unfilteredPatches:64,listedMembers:256});
  const result = await bind();
  assert.deepEqual(result.map(pkg => pkg.files.length),[256,257]);
});

test('launch rejects a compiled payload with too many native patch entries', async t => {
  const {bind} = await fixture(t,{unfilteredMembers:65,unfilteredPatches:65});
  await assert.rejects(bind(),/TRACKED_PATCHED_BIND_SPEC/);
});

test('launch rejects a compiled payload with an oversized explicit native file list', async t => {
  const {bind} = await fixture(t,{listedMembers:257});
  await assert.rejects(bind(),/TRACKED_PATCHED_BIND_SPEC/);
});

test('rejects stale receipt digest, duplicate JSON keys, and cross-task receipt aliases',async t=>{
  const {root,plan,receipt,setReceipt,bind} = await fixture(t);
  await assert.rejects(bind({...plan,patchedPayloadSHA256:hash('stale')}),/RECEIPT_SHA/);
  await setReceipt(Buffer.from('{"schema":"ignored",'+JSON.stringify(receipt).slice(1)));
  await assert.rejects(bind(),/RECEIPT_JSON/);
  await setReceipt();
  const sibling = path.join(root,'PATCHED-PAYLOAD.json');
  await fs.copyFile(plan.patchedPayloadFile,sibling);
  await assert.rejects(bind({...plan,patchedPayloadFile:sibling}),/TASK_PATH/);
});

test('checks every exact Nexus identity, archive pin, ordered specification and compiled file row',async t=>{
  const {plan,bind} = await fixture(t);
  for (const [change,error] of [
    [row => { row.selection.nexusFileId++; },/SELECTION/],
    [row => { row.selection.nexusModId++; },/SELECTION/],
    [row => { row.selection.md5 = hash('wrong archive','md5'); },/PACKAGE_CHANGED/],
    [row => { row.selection.size++; },/PACKAGE_CHANGED/],
    [row => { row.selection.version = '5.0'; },/PACKAGE_CHANGED/],
    [row => { row.archiveSHA256 = hash('wrong archive'); },/PACKAGE_CHANGED/],
    [row => { row.collectionInstallSpec.fileList.reverse(); },/PACKAGE_CHANGED/],
    [row => { row.files[0].sha256 = hash('wrong postimage'); },/FILES_CHANGED/],
    [row => { row.files.push({...row.files[0]}); },/FILE_ALIAS/],
  ]) {
    const changed = structuredClone(plan);
    change(changed.rows[0]);
    await assert.rejects(bind(changed),error);
  }
});

test('refuses changed file bytes, extra inventory and a reparse source directory',async t=>{
  const {root,plan,receipt,bind} = await fixture(t);
  const {sourceRoot,files} = receipt.packages[0];
  const member = path.join(sourceRoot,files[0].sourceRelative);
  const original = await fs.readFile(member);
  await fs.writeFile(member,Buffer.alloc(original.length,1));
  await assert.rejects(bind(),/SOURCE_DIGEST/);
  await fs.writeFile(member,original);
  const extra = path.join(sourceRoot,'unexpected-regular-file');
  await fs.writeFile(extra,'unexpected',{flag:'wx'});
  await assert.rejects(bind(),/SOURCE_CHANGED/);
  await fs.unlink(extra);
  const moved = path.join(root,'former-payload');
  await fs.rename(sourceRoot,moved);
  await fs.symlink(moved,sourceRoot,process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(bind(plan),/UNSAFE_DIRECTORY/);
});

test('refuses changed staging generation and proof/member physical aliases',async t=>{
  const {root,stage,plan,receipt,bind} = await fixture(t);
  const receiptAlias = path.join(root,'receipt-alias');
  await fs.link(plan.patchedPayloadFile,receiptAlias);
  await assert.rejects(bind(),/UNSAFE_FILE/);
  await fs.unlink(receiptAlias);
  const {sourceRoot,files} = receipt.packages[0];
  const memberAlias = path.join(root,'member-alias');
  await fs.link(path.join(sourceRoot,files[0].sourceRelative),memberAlias);
  await assert.rejects(bind(),/UNSAFE_FILE/);
  await fs.unlink(memberAlias);
  await fs.rename(stage,path.join(root,'old-stage'));
  await fs.mkdir(stage);
  await assert.rejects(bind(),/TRACKED_HOST_ROOT_GENERATION_CHANGED/);
});

test('read-only preparation verifies compiled payload bytes without approving a launch',async t=>{
  const {plan,root,task,bind,receipt}=await fixture(t);
  const rows=receipt.packages.map(pkg=>({files:pkg.files.map(({sourceRelative,...file})=>file)}));
  const localStateRoot=path.join(root,'local-state');
  const window={patchedPayloadFile:plan.patchedPayloadFile,payloadSHA256:plan.patchedPayloadSHA256,rows};
  const context={gamePath:plan.game,stagingPath:plan.stage,downloadPath:plan.downloads,filesystemIds:plan.filesystemIds};
  assert.ok(isPatchedTaskFile(window.patchedPayloadFile,localStateRoot));
  assert.equal(isPatchedTaskFile(path.join(root,'elsewhere','PATCHED-PAYLOAD.json'),localStateRoot),false);
  assert.equal(await inspectCompiledPayload(window,context,{localStateRoot}),4);
  await assert.rejects(bind({...plan,approved:false}),/BIND_PLAN/);
  await assert.rejects(inspectCompiledPayload(window,{...context,gamePath:task},{localStateRoot}),/BATCH_PATCH_ROOT/);
  await fs.writeFile(path.join(task,'payload-0','member-0000'),'fixture modified postimagE');
  await assert.rejects(inspectCompiledPayload(window,context,{localStateRoot}),/BATCH_COMPILED_FILE/);
});

test('a late write invalidates a retained patch review even when the bytes were restored',async t=>{
  const {root,task,plan,receipt}=await fixture(t);
  const localStateRoot=path.join(root,'local-state');
  const window={patchedPayloadFile:plan.patchedPayloadFile,payloadSHA256:plan.patchedPayloadSHA256,
    rows:receipt.packages.map(pkg=>({files:pkg.files.map(({sourceRelative,...file})=>file)}))};
  const context={gamePath:plan.game,stagingPath:plan.stage,downloadPath:plan.downloads};
  const review=await beginCompiledReview(window,context,{localStateRoot});
  const first=path.join(task,'payload-0','member-0000');
  const original=await fs.readFile(first);
  await fs.writeFile(first,'fixture modified postimagE');
  await fs.writeFile(first,original);
  await fs.utimes(first,new Date(1000),new Date(1000));
  assert.equal(await inspectCompiledPayload(window,context,{localStateRoot}),4);
  await assert.rejects(review.finish(),/BATCH_COMPILED_FILE/);
});

test('draft refuses a change to an earlier postimage while reading the next member',async t=>{
  const {root,task,plan,receipt}=await fixture(t);
  const localStateRoot=path.join(root,'local-state');
  const window={patchedPayloadFile:plan.patchedPayloadFile,payloadSHA256:plan.patchedPayloadSHA256,
    rows:receipt.packages.map(pkg=>({files:pkg.files.map(({sourceRelative,...file})=>file)}))};
  const context={gamePath:plan.game,stagingPath:plan.stage,downloadPath:plan.downloads};
  const {open}=fs;
  let changed=false;
  t.mock.method(fs,'open',async (file,...args)=>{
    if(!changed && file===path.join(task,'payload-0','member-0001')){
      changed=true;
      await fs.writeFile(path.join(task,'payload-0','member-0000'),'fixture modified postimagE');
    }
    return open(file,...args);
  });
  await assert.rejects(inspectCompiledPayload(window,context,{localStateRoot}),/BATCH_COMPILED_FILE/);
  assert.equal(changed,true);
});

test('a postimage changed during the final payload receipt read invalidates the batch',async t=>{
  const {root,task,plan,receipt}=await fixture(t);
  const localStateRoot=path.join(root,'local-state');
  const window={patchedPayloadFile:plan.patchedPayloadFile,payloadSHA256:plan.patchedPayloadSHA256,
    rows:receipt.packages.map(pkg=>({files:pkg.files.map(({sourceRelative,...file})=>file)}))};
  const context={gamePath:plan.game,stagingPath:plan.stage,downloadPath:plan.downloads};
  const {open}=fs;
  let reads=0;
  t.mock.method(fs,'open',async (file,...args)=>{
    if(file===plan.patchedPayloadFile && ++reads===2)
      await fs.writeFile(path.join(task,'payload-0','member-0000'),'fixture modified postimagE');
    return open(file,...args);
  });
  await assert.rejects(inspectCompiledPayload(window,context,{localStateRoot}),/BATCH_COMPILED_FILE/);
  assert.equal(reads,2);
});
