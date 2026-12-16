import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {win32,join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import {inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const identity=n=>({schema:'win-file-id128/1',volumeSerialNumber:'763',fileId:String(n)});
const sessionId='a'.repeat(32),profileId='profile-test';
const stage='D:\\Synthetic\\Stage',runtimeWorkspace='D:\\Synthetic\\Workspace';
const receipts=win32.join(runtimeWorkspace,'local-state','vortex-agent-build','receipts');
const ordinaryLock=win32.join(receipts,'mutation.lock');
const dialogLock=win32.join(receipts,'native-dialog-control','mutation.lock');
const phases=['no_intent_observed','custody_intent','held','command_unsealed','command_sealed',
  'dispatch_intent','renderer_unsealed','renderer_sealed','registration','release_intent','released'];
function planned(index) {
  const name='Synthetic Owner '+index;
  const selection={profileId,ownerId:name,downloadId:'download-'+index,fileName:name+'.zip',
    nexusModId:101+index,nexusFileId:997+index,size:230,md5:hash(name).slice(0,32),
    version:'1.0',installTime:'2026-01-02T03:04:05.000Z'};
  const files=['one','two'].map(leaf=>({path:'r6/'+leaf+'.reds',bytes:3,sha256:hash(leaf)}));
  return {selection,files,format:'zip',archiveSHA256:hash(name),archiveGenerationSHA256:hash('gen'+name),
    requestSHA256:hash(JSON.stringify(selection))};
}

// Physical files below are just scratch protocol records. The Windows paths
// inside the JSON are deliberately fictional and must never be dereferenced.
async function fixture(t,states,{complete=false,locked=false,reverse=false,patch={}}={}) {
  const root=fixtures.fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'batch-ledger-');
  const file=name=>join(root,name);
  async function emit(name,record) {
    const data=record===undefined?'':JSON.stringify({...record,...patch[name]})+'\n';
    await fs.writeFile(file(name),data,{flag:'wx'});
    return hash(data);
  }
  const rows=states.map((_,i)=>planned(i));
  const plan={schema:'tracked-owner-launch/1',approved:true,exclusiveWindow:true,sessionId,
    gameId:'cyberpunk2077',appVersion:'2.12.0',stage,runtimeWorkspace,profileId,rows,
    exeSHA256:'835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae',
    appAsarSHA256:'c3aa3e5a144d2dc61162ac435ab12131b732b0673f56f23cd4350a96d2f3c3e9'};
  const launchSHA256=await emit('LAUNCH.json',plan);
  const scope={launchSHA256,sessionId};
  const startSHA256=await emit('start-observed.json',{...scope,mainPid:325,mainGeneration:'134410176000000000',
    mainCreationCim:'20261208000000.000000+000',closeBindingSHA256:hash('close'),stockExeSHA256:plan.exeSHA256,
    stockAppAsarSHA256:'3d28030c189c8b2d25c51bd7878dd18dceb21bd2aff124a0e3053771d160f15a',
    retainedBundleSHA256:hash('bundle')});
  await emit('window-intent.json',{schema:'tracked-owner-window-intent/1',...scope,startSHA256,ordinaryLock,
    dialogLock,rendererPid:321,rendererGeneration:'134410177000000000',atUTC:'2026-12-08T00:02:00.000Z'});
  if(locked)await emit('window-lock-held.json',{schema:'tracked-owner-window-lock-held/1',...scope,
    ordinaryLock,dialogLock,ordinaryLane:'busy',dispatchAttempted:false,inspectBeforeRetry:true});
  const results=[];
  for(const [index,row] of rows.entries()){
    const step=phases.indexOf(states[index]);
    assert.ok(step>=0);
    if(!step)continue;
    const {ownerId,downloadId,nexusModId,nexusFileId}=row.selection;
    const operationId='op_'+String(index+1).repeat(32);
    const binding={operationId,requestSHA256:row.requestSHA256};
    const files=reverse?[...row.files].reverse():row.files;
    const parentIdentity=identity(32),id=100+10*index;
    await emit(operationId+'.intent.json',{schema:'tracked-owner-custody/1',...binding,
      sourceRoot:win32.join('D:\\Synthetic','Source'+index),sourceIdentity:identity(id),destinationParent:stage,
      parentIdentity,ownerId,files:files.map((f,i)=>({...f,sourceRelative:'member-'+String(i).padStart(4,'0')}))});
    if(step===1)continue;
    const heldReceiptSHA256=await emit(operationId+'.held.json',{phase:'held',...binding,
      destination:{parent:stage,parentIdentity,directoryIdentity:identity(id+1),leaf:ownerId},
      files:files.map((f,i)=>({...f,destinationIdentity:identity(id+2+i)}))});
    if(step===2)continue;
    const command={sessionId,index,...binding,heldReceiptSHA256};
    await emit('command-'+index+'.json',command);
    if(step===3)continue;
    await emit('command-'+index+'.json.ready');
    if(step===4)continue;
    await emit(operationId+'.dispatch-intent.json',command);
    if(step===5)continue;
    const observation={...binding,ownerId,disabled:true,archiveMarkerMatched:true};
    const nativeReceiptSHA256=await emit(operationId+'.renderer.json',{schema:'tracked-owner-renderer-registration/1',
      ...observation,heldReceiptSHA256,downloadId,nexusModId,nexusFileId,profileId,
      protectedStateUnchanged:true,persistenceVerified:false});
    if(step===6)continue;
    await emit(operationId+'.renderer.json.ready');
    if(step===7)continue;
    const registrationReceiptSHA256=await emit(operationId+'.registration.json',{...observation,nativeReceiptSHA256});
    if(step===8)continue;
    const control={...binding,action:'release',registrationReceiptSHA256};
    await emit(operationId+'.release-intent.json',control);
    if(step===9)continue;
    const terminal={phase:'released',...control};
    await emit(operationId+'.released.json',terminal);
    results.push({fileId:nexusFileId,operationId,terminal});
  }
  if(complete)await emit('window-dispatched.json',{schema:'tracked-owner-window-dispatched/1',...scope,results,
    persistenceVerified:false,retainedMutationLock:ordinaryLock,retainedDialogLock:dialogLock});
  return {file,read:(pin=launchSHA256)=>inspectTrackedBatchLedger(file('LAUNCH.json'),pin)};
}

test('released prefix, sealed pending command and unobserved suffix stay distinct',async t=>{
  const states=['released','command_sealed','no_intent_observed'];
  const {read}=await fixture(t,states);
  const {report,heldReceipts}=await read();
  assert.deepEqual(report.items.map(r=>r.phase),states);
  assert.deepEqual(report.items.map(r=>r.heldFileCount),[2,2,null]);
  assert.equal(heldReceipts.length,2);
  assert.equal(report.windowPhase,'intent');
  assert.equal(report.status,'held');
  for(const key of ['filesVerified','persistenceVerified','retryAllowed','settlementAllowed','nativeEffects'])
    assert.equal(report[key],false,key);
  assert.doesNotMatch(JSON.stringify(report),/Synthetic|download-|member-|\.reds/);
  assert.deepEqual((await read()).report,report);
});

test('each interrupted checkpoint reports just the observed prefix',async t=>{
  for(const phase of phases){
    const {read}=await fixture(t,[phase]);
    assert.equal((await read()).report.items[0].phase,phase);
  }
});

test('complete window binds all eight releases even with reversed decoder order',async t=>{
  const states=Array(8).fill('released');
  const {read}=await fixture(t,states,{complete:true,reverse:true});
  const {report}=await read();
  assert.equal(report.windowPhase,'dispatched');
  assert.deepEqual(report.items.map(r=>r.phase),states);
  assert.equal(report.persistenceVerified,false);
  assert.equal(report.settlementAllowed,false);
});

test('busy ordinary lane is evidence of no custody intent',async t=>{
  const {read}=await fixture(t,['no_intent_observed'],{locked:true});
  const {report}=await read();
  assert.equal(report.windowPhase,'lock_held');
  assert.equal(report.items[0].phase,'no_intent_observed');
});

const first='op_'+'1'.repeat(32);
for(const [label,states,options] of [
  ['relative stage',['no_intent_observed'],{patch:{'LAUNCH.json':{stage:'relative'}}}],
  ['duplicate PID',['released'],{patch:{'window-intent.json':{rendererPid:325}}}],
  ['gap',['no_intent_observed','held']],
  ['later custody after unsealed command',['command_unsealed','custody_intent']],
  ['held lock and released row',['released'],{locked:true}],
  ['premature window terminal',['command_sealed'],{complete:true}],
  ['foreign window',['released'],{patch:{'window-intent.json':{sessionId:'b'.repeat(32)}}}],
  ['wrong lane',['released'],{patch:{'window-intent.json':{dialogLock:ordinaryLock}}}],
  ['wrong command index',['command_sealed'],{patch:{'command-0.json':{index:1}}}],
  ['swapped command digest',['command_sealed'],{patch:{'command-0.json':{heldReceiptSHA256:hash('wrong')}}}],
  ['foreign native receipt',['released'],{patch:{[first+'.renderer.json']:{profileId:'other'}}}],
  ['stale registration',['released'],{patch:{[first+'.registration.json']:{nativeReceiptSHA256:hash('wrong')}}}],
  ['unrelated result',['released'],{complete:true,patch:{'window-dispatched.json':{results:[]}}}],
])test('rejects '+label,async t=>{
  const {read}=await fixture(t,states,options);
  await assert.rejects(read(),/TRACKED_BATCH_/);
});

test('rejects a stale launch digest or a hardlinked seal',async t=>{
  const {file,read}=await fixture(t,['command_sealed']);
  await assert.rejects(read(hash('stale')),/TRACKED_BATCH_PIN/);
  await fs.link(file('command-0.json.ready'),file('alias'));
  await assert.rejects(read(),/TRACKED_CLOSE_UNSAFE_FILE/);
});

test('archive-only evidence cannot borrow a released operation ID from another request',async t=>{
  const {file,read}=await fixture(t,['released','no_intent_observed']);
  await fs.writeFile(file(first+'.archive-proof.json'),JSON.stringify({
    operationId:first,requestSHA256:planned(1).requestSHA256,
  }),{flag:'wx'});
  await assert.rejects(read(),/TRACKED_BATCH_OPERATION/);
});
