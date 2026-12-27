import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { inspectTrackedOwnerCloseReadiness, observeOrdinary } from './tracked-owner-close-readiness.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function write(file,value) {
  const contents=JSON.stringify(value)+'\n';
  await fs.writeFile(file,contents);
  return digest(contents);
}
async function stamp(file) {
  const value=await fs.lstat(file,{bigint:true});
  return [value.dev,value.ino,value.birthtimeNs,value.ctimeNs].join(':');
}

const exe212='835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae';
const asar212='3d28030c189c8b2d25c51bd7878dd18dceb21bd2aff124a0e3053771d160f15a';
const runtime212={appVersion:'2.12.0',exeSHA256:exe212,appAsarSHA256:'56fa7d364b6f2811fde5809a792ab943af682c487659304335a3f1d80bb00e9a'};
const stock212={stockExeSHA256:exe212,stockAppAsarSHA256:asar212};
async function fixture(t, runtime={}, stock={},rendererFields={}) {
  const task=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-close-test-'));
  t.after(()=>fs.rm(task,{recursive:true,force:true}));
  const root=path.join(task,'operation');
  const runtimeWorkspace=path.join(task,'workspace');
  const stage=path.join(task,'stage');
  const receipts=path.join(runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  const launch=path.join(root,'launch.json');
  const review=path.join(root,'restore','ROOT-RESTART-REVIEW.json');
  const ordinaryLock=path.join(receipts,'mutation.lock');
  const dialogLock=path.join(receipts,'native-dialog-control','mutation.lock');
  await Promise.all([path.dirname(review),path.dirname(dialogLock)].map(dir=>fs.mkdir(dir,{recursive:true})));
  const sessionId='a'.repeat(32);
  const operationId='op_'+'b'.repeat(32);
  const requestSHA256='c'.repeat(64);
  const identity=fileId=>({schema:'win-file-id128/1',volumeSerialNumber:'763',fileId:String(fileId)});
  const files=[{path:'r6/module.reds',bytes:3,sha256:digest('abc')}];
  const parentIdentity=identity(32);
  const plan={schema:'tracked-owner-launch/1',approved:true,exclusiveWindow:true,sessionId,runtimeWorkspace,
    gameId:'cyberpunk2077',profileId:'fixture',appVersion:'2.11.0',stage,
    exeSHA256:'de0d6e37fed4ddf81f6e09090cc3e5cd30eb662a454e8a11cca9d85f7a567efb',
    appAsarSHA256:'3feccd1c0d9dc91e18e28ab5b9cb39abc0425a2430b3b7e7c678ff6df88d838f',
    ...runtime,rows:[{format:'zip',files,requestSHA256,selection:{profileId:'fixture',nexusModId:55,nexusFileId:73,downloadId:'dl',ownerId:'owner'}}]};
  const launchSHA256=await write(launch,plan);
  const startSHA256=await write(path.join(root,'start-observed.json'),{
    sessionId,launchSHA256,mainPid:325,mainGeneration:'134410176000000000',
    stockExeSHA256:'de0d6e37fed4ddf81f6e09090cc3e5cd30eb662a454e8a11cca9d85f7a567efb',
    stockAppAsarSHA256:'5b9e9d725775e1c7f507680fc89840cbad7e8a4c83e410b7be22ef66009c7e4d',...stock,
  });
  const intentSHA256=await write(path.join(root,'window-intent.json'),{
    schema:'tracked-owner-window-intent/1',sessionId,launchSHA256,startSHA256,ordinaryLock,dialogLock,
    rendererPid:321,rendererGeneration:'134410177000000000',
  });
  const commonLock={schema:'tracked-owner-window-lock/1',launchSHA256,sessionId,ledger:root};
  const ordinarySHA=await write(ordinaryLock,{...commonLock,lane:'ordinary'});
  const dialogSHA=await write(dialogLock,{...commonLock,lane:'native-dialog'});
  const heldReceiptSHA256=await write(path.join(root,operationId+'.held.json'),{
    phase:'held',operationId,requestSHA256,destination:{leaf:'owner',parent:stage,parentIdentity,directoryIdentity:identity(33)},
    files:files.map(f=>({...f,destinationIdentity:identity(34)})),
  });
  const command={sessionId,index:0,operationId,requestSHA256,heldReceiptSHA256};
  await write(path.join(root,'renderer-ready.json'),{sessionId,pid:321,count:1});
  await fs.writeFile(path.join(root,'renderer-ready.json.ready'),'');
  await write(path.join(root,operationId+'.intent.json'),{
    schema:'tracked-owner-custody/1',operationId,requestSHA256,ownerId:'owner',destinationParent:stage,
    parentIdentity,sourceIdentity:identity(40),sourceRoot:path.join(task,'source'),
    files:files.map(f=>({...f,sourceRelative:'member-0000'})),
  });
  await write(path.join(root,'command-0.json'),command);
  await fs.writeFile(path.join(root,'command-0.json.ready'),'');
  await write(path.join(root,operationId+'.dispatch-intent.json'),command);
  const renderer=path.join(root,operationId+'.renderer.json');
  const nativeReceiptSHA256=await write(renderer,{
    schema:'tracked-owner-renderer-registration/1',operationId,requestSHA256,heldReceiptSHA256,ownerId:'owner',downloadId:'dl',nexusFileId:73,
    disabled:true,archiveMarkerMatched:true,protectedStateUnchanged:true,
    nexusModId:55,profileId:'fixture',persistenceVerified:false,...rendererFields,
  });
  await fs.writeFile(renderer+'.ready','');
  const registrationReceiptSHA256=await write(path.join(root,operationId+'.registration.json'),{
    operationId,requestSHA256,nativeReceiptSHA256,ownerId:'owner',disabled:true,archiveMarkerMatched:true,
  });
  const control={operationId,requestSHA256,action:'release',registrationReceiptSHA256};
  const terminal={phase:'released',...control};
  await write(path.join(root,operationId+'.release-intent.json'),control);
  await write(path.join(root,operationId+'.released.json'),terminal);
  const windowSHA256=await write(path.join(root,'window-dispatched.json'),{
    schema:'tracked-owner-window-dispatched/1',launchSHA256,sessionId,results:[{fileId:73,operationId,terminal}],
    persistenceVerified:false,retainedMutationLock:ordinaryLock,retainedDialogLock:dialogLock,
  });
  const reviewValue={
    schema:'vortex-private-driver-restart-close-review/1',nativeCloseApproved:true,restartOnly:true,
    exclusiveWindowConfirmed:true,updaterUpgradeAuthorized:false,runtimeWorkspace,
    issuedAtUTC:new Date(Date.now()-1000).toISOString(),expiresAtUTC:new Date(Date.now()+60000).toISOString(),
    close:{mode:'reviewed-native-normal-close',priorMainPid:325,priorMainCreationTime:'134410176000000000'},
    trackedOwnerRole:'candidate-to-stock',trackedOwnerLedger:root,trackedOwnerSessionId:sessionId,
    trackedOwnerLaunchSHA256:launchSHA256,trackedOwnerStartSHA256:startSHA256,
    trackedOwnerWindowIntentSHA256:intentSHA256,trackedOwnerWindowDispatchedSHA256:windowSHA256,
    trackedOwnerOrdinaryLockSHA256:ordinarySHA,trackedOwnerOrdinaryLockGeneration:await stamp(ordinaryLock),
    trackedOwnerDialogLockSHA256:dialogSHA,trackedOwnerDialogLockGeneration:await stamp(dialogLock),
  };
  const reviewSHA256=await write(review,reviewValue);
  return {root,receipts,ordinaryLock,dialogLock,operationId,review,reviewValue,launch,reviewSHA256};
}

const windows={skip:process.platform!=='win32'};
const forward=file=>file.replaceAll('\\','/');

test('2.12 --check completes the ledger import and reports failures from either side of it',windows,async t=>{
  const f=await fixture(t,runtime212,stock212);
  const cli=path.join(import.meta.dirname,'tracked-owner-close-readiness.mjs');
  const run=pin=>spawnSync(process.execPath,[cli,'--check',f.launch,f.review,pin],
    {encoding:'utf8',windowsHide:true,timeout:15000});
  const before=await Promise.all([f.ordinaryLock,f.dialogLock].map(stamp));
  const result=run(f.reviewSHA256);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stderr,'');
  assert.deepEqual(JSON.parse(result.stdout),{
    verified:true,mainPid:325,mainGeneration:'134410176000000000',
    rendererPid:321,rendererGeneration:'134410177000000000',rows:1,
  });
  await write(path.join(f.root,'renderer-ready.json'),{sessionId:f.reviewValue.trackedOwnerSessionId,pid:322,count:1});
  for(const [pin,reason] of [['bad','TRACKED_CLOSE_INVALID_PIN'],[f.reviewSHA256,'TRACKED_CLOSE_BATCH_RENDERER']]){
    const rejected=run(pin);
    assert.equal(rejected.status,1,rejected.stderr);
    assert.equal(rejected.stdout,'');
    assert.equal(rejected.stderr.trim(),reason);
  }
  assert.deepEqual(await Promise.all([f.ordinaryLock,f.dialogLock].map(stamp)),before);
});

test('Windows slash spelling preserves bytes, physical identity and the pinned close review',windows,async t=>{
  const f=await fixture(t,runtime212,stock212);
  const expected=await observeOrdinary(f.launch);
  assert.deepEqual(await observeOrdinary(forward(f.launch)),expected);
  assert.deepEqual(await observeOrdinary(f.launch.replace('\\','/')),expected);
  const inspect=(launch,review)=>inspectTrackedOwnerCloseReadiness(launch,review,f.reviewSHA256);
  assert.deepEqual(await inspect(forward(f.launch),forward(f.review)),await inspect(f.launch,f.review));
});

test('Windows aliases, traversal and device paths fail before filesystem access',windows,async t=>{
  const unexpected=()=>{throw Error('unexpected path lookup');};
  t.mock.method(fs,'realpath',unexpected);
  for(const name of [
    'file.json','C:file.json','/file.json','//server/share/file','\\\\server\\share\\file',
    '//?/C:/file','//./C:/file','\\\\?\\C:\\file','\\\\.\\pipe\\file',
    'C:/task/../file','C:/task\\..//file','C:/./file','C://file','C:/task//file','C:/task/file/',
    'C:/task./file','C:/task /file','C:/task/file:stream','C:/NUL.json','C:/COM1/file','C:/TASK~1/file',
  ]) await assert.rejects(observeOrdinary(name),/TRACKED_CLOSE_UNSAFE_PATH/,name);
});

test('Windows slash spelling still rejects junctions, hardlinks and same-byte substitution',windows,async t=>{
  const f=await fixture(t);
  const alias=path.join(path.dirname(f.root),'alias');
  await fs.symlink(f.root,alias,'junction');
  await assert.rejects(observeOrdinary(forward(path.join(alias,'launch.json'))),/TRACKED_CLOSE_UNSAFE_PATH/);
  await fs.link(f.launch,f.launch+'.link');
  await assert.rejects(observeOrdinary(forward(f.launch)),/TRACKED_CLOSE_UNSAFE_FILE/);
  const open=fs.open;
  t.mock.method(fs,'open',async (file,flags)=>{
    await fs.rename(file,file+'.prior');
    await fs.copyFile(file+'.prior',file);
    return open(file,flags);
  });
  await assert.rejects(observeOrdinary(forward(f.review)),/TRACKED_CLOSE_CHANGED/);
});

test('a pinned ledger comparison rejects dot segments even when they resolve to the right folder',async t=>{
  const f=await fixture(t);
  const trackedOwnerLedger=f.root+path.sep+'restore'+path.sep+'..';
  const pin=await write(f.review,{...f.reviewValue,trackedOwnerLedger});
  await assert.rejects(inspectTrackedOwnerCloseReadiness(f.launch,f.review,pin),/TRACKED_CLOSE_REVIEW_SCOPE/);
});

test('proves both exact retained locks and actual release chain without consuming them',async t=>{
  const f=await fixture(t);
  const before=await Promise.all([f.ordinaryLock,f.dialogLock].map(stamp));
  assert.deepEqual(await inspectTrackedOwnerCloseReadiness(f.launch,f.review,f.reviewSHA256),{
    verified:true,mainPid:325,mainGeneration:'134410176000000000',
    rendererPid:321,rendererGeneration:'134410177000000000',rows:1,
  });
  assert.deepEqual(await Promise.all([f.ordinaryLock,f.dialogLock].map(stamp)),before);
});

test('rejects unrelated unresolved markers in either lane even when both retained locks are owned',async t=>{
  for(const name of ['unresolved.json','native-dialog-control/unresolved.json']){
    const f=await fixture(t);
    await write(path.join(f.receipts,name),{});
    await assert.rejects(inspectTrackedOwnerCloseReadiness(f.launch,f.review,f.reviewSHA256),/TRACKED_CLOSE_UNRESOLVED/);
  }
});

test('rejects same-byte physical lock replacement and wrong approved role or generation',async t=>{
  const f=await fixture(t);
  const contents=await fs.readFile(f.dialogLock);
  await fs.rename(f.dialogLock,f.dialogLock+'.prior');
  await fs.writeFile(f.dialogLock,contents,{flag:'wx'});
  await assert.rejects(inspectTrackedOwnerCloseReadiness(f.launch,f.review,f.reviewSHA256),/TRACKED_CLOSE_LANE_OWNER/);
  const wrongRole=await write(f.review,{...f.reviewValue,trackedOwnerRole:'stock-to-candidate'});
  await assert.rejects(inspectTrackedOwnerCloseReadiness(f.launch,f.review,wrongRole),/TRACKED_CLOSE_REVIEW_SCOPE/);
  const wrongGeneration=await write(f.review,{...f.reviewValue,close:{
    ...f.reviewValue.close,priorMainCreationTime:'134410176000000009',
  }});
  await assert.rejects(inspectTrackedOwnerCloseReadiness(f.launch,f.review,wrongGeneration),/TRACKED_CLOSE_WINDOW_SCOPE/);
});

test('rejects a claim of released custody when an actual release journal or renderer seal changed',async t=>{
  const f=await fixture(t);
  const file=path.join(f.root,f.operationId+'.released.json');
  const prior=await fs.readFile(file);
  await write(file,{phase:'released'});
  await assert.rejects(inspectTrackedOwnerCloseReadiness(f.launch,f.review,f.reviewSHA256),/TRACKED_CLOSE_RELEASE_CHAIN/);
  await fs.writeFile(file,prior);
  await fs.writeFile(path.join(f.root,f.operationId+'.renderer.json.ready'),'foreign seal');
  await assert.rejects(inspectTrackedOwnerCloseReadiness(f.launch,f.review,f.reviewSHA256),/TRACKED_CLOSE_UNSAFE_FILE/);
});

test('2.12 close accepts only a reviewed plain launch bound to the corresponding stock start',async t=>{
  const inspect=f=>inspectTrackedOwnerCloseReadiness(f.launch,f.review,f.reviewSHA256);
  assert.equal((await inspect(await fixture(t,runtime212,stock212))).verified,true);
  for(const [plan,stock] of [
    [runtime212,{}], [{},stock212], [runtime212,{...stock212,stockExeSHA256:'0'.repeat(64)}],
    [runtime212,{...stock212,stockAppAsarSHA256:runtime212.appAsarSHA256}],
    [{...runtime212,appAsarSHA256:asar212},stock212], [{...runtime212,appVersion:'2.12.1'},stock212],
    [{...runtime212,schema:'tracked-owner-patched-launch/1'},stock212],
  ]){
    await assert.rejects(inspect(await fixture(t,plan,stock)),/TRACKED_CLOSE_(REVIEW|WINDOW)_SCOPE/);
  }
});

test('2.12 close requires the complete command chain and the exact ready renderer',async t=>{
  const f=await fixture(t,runtime212,stock212);
  const inspect=()=>inspectTrackedOwnerCloseReadiness(f.launch,f.review,f.reviewSHA256);
  assert.equal((await inspect()).verified,true);
  for(const name of [f.operationId+'.intent.json','command-0.json','command-0.json.ready',
    f.operationId+'.dispatch-intent.json','renderer-ready.json','renderer-ready.json.ready']){
    const file=path.join(f.root,name);
    await fs.rename(file,path.join(f.root,'saved-proof'));
    try{await assert.rejects(inspect(),/TRACKED_CLOSE_BATCH/,name);}
    finally{await fs.rename(path.join(f.root,'saved-proof'),file);}
  }
  for(const [name,edit] of [
    [f.operationId+'.dispatch-intent.json',{sessionId:'d'.repeat(32)}],
    ['command-0.json',{index:1}], ['renderer-ready.json',{pid:322}],
    ['renderer-ready.json',{count:2}], ['renderer-ready.json',{sessionId:'d'.repeat(32)}],
  ]){
    const file=path.join(f.root,name),bytes=await fs.readFile(file);
    await write(file,{...JSON.parse(bytes),...edit});
    await assert.rejects(inspect(),/TRACKED_CLOSE_BATCH/,name);
    await fs.writeFile(file,bytes);
  }
  assert.equal((await inspect()).verified,true);
  await fs.writeFile(path.join(f.root,'command-1.json.ready'),'');
  await assert.rejects(inspect(),/TRACKED_CLOSE_BATCH/);
});

test('a sealed registration must bind the expected profile, project and persistence phase',async t=>{
  for(const delta of [{profileId:'unrelated'},{nexusModId:56},{nexusModId:undefined},
    {persistenceVerified:true},{extra:'changed'}]){
    const f=await fixture(t,runtime212,stock212,delta);
    await assert.rejects(inspectTrackedOwnerCloseReadiness(f.launch,f.review,f.reviewSHA256),/TRACKED_CLOSE_RELEASE_CHAIN/);
  }
});
