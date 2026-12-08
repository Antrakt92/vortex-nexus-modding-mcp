import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { inspectTrackedOwnerCloseReadiness } from './tracked-owner-close-readiness.mjs';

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

async function fixture(t) {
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
  const plan={schema:'tracked-owner-launch/1',approved:true,exclusiveWindow:true,sessionId,runtimeWorkspace,
    gameId:'cyberpunk2077',appVersion:'2.11.0',stage,rows:[{requestSHA256,selection:{nexusFileId:73,downloadId:'dl',ownerId:'owner'}}]};
  const launchSHA256=await write(launch,plan);
  const startSHA256=await write(path.join(root,'start-observed.json'),{
    sessionId,launchSHA256,mainPid:325,mainGeneration:'134410176000000000',
  });
  const intentSHA256=await write(path.join(root,'window-intent.json'),{
    schema:'tracked-owner-window-intent/1',sessionId,launchSHA256,startSHA256,ordinaryLock,dialogLock,
    rendererPid:321,rendererGeneration:'134410177000000000',
  });
  const commonLock={schema:'tracked-owner-window-lock/1',launchSHA256,sessionId,ledger:root};
  const ordinarySHA=await write(ordinaryLock,{...commonLock,lane:'ordinary'});
  const dialogSHA=await write(dialogLock,{...commonLock,lane:'native-dialog'});
  const heldReceiptSHA256=await write(path.join(root,operationId+'.held.json'),{
    phase:'held',operationId,requestSHA256,destination:{leaf:'owner',parent:stage},
  });
  const renderer=path.join(root,operationId+'.renderer.json');
  const nativeReceiptSHA256=await write(renderer,{
    schema:'tracked-owner-renderer-registration/1',operationId,requestSHA256,heldReceiptSHA256,ownerId:'owner',downloadId:'dl',nexusFileId:73,
    disabled:true,archiveMarkerMatched:true,protectedStateUnchanged:true,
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
