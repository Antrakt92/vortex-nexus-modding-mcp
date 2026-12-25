import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {parseStrictJSON} from './strict-json.cjs';
import {matchesRegistrationReceipt} from './tracked-owner-close-readiness.mjs';
import { persistenceGuard } from './tracked-persistence-ready.mjs';
import { inputLoaderProjection, withTrackedOwnerArchive } from './tracked-native-payload.mjs';
import { assertTrackedOwnerRoots, assertTrackedArchiveGeneration } from './tracked-owner-host.mjs';
import { withTrackedOwnerCustody } from './tracked-owner-custody.mjs';
import { assertReviewLayout, isTrackedOwnerLaunchable, isTrackedOwnerRuntime, readTrackedStartupProcesses } from './tracked-owner-start.mjs';
import { updateSchema } from './tracked-update-212.mjs';
import { bindTrackedPatchedPayload } from './tracked-owner-patched-bindings.mjs';

const require=(condition,code)=>{if(!condition)throw Error(code);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const stockPath=()=>path.join(process.env.ProgramFiles,'Vortex','Vortex.exe');

function patchedLocalState(root) {
  for(let dir=root;dir!==path.dirname(dir);dir=path.dirname(dir)){
    if(path.basename(dir)==='local-state')return dir;
  }
  throw Error('TRACKED_WINDOW_PATCHED_SCOPE');
}

async function writeOnce(file,data) {
  const out=await fs.open(file,'wx');
  try { await out.writeFile(JSON.stringify(data)+'\n'); await out.sync(); }
  finally { await out.close(); }
}

async function plain(file, maxBytes) {
  const inspect=async()=>{
    const stat=await fs.lstat(file,{bigint:true});
    require(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1n
      && path.relative(await fs.realpath(file),file)==='' && stat.size<=BigInt(maxBytes),'TRACKED_WINDOW_FILE');
    return stat;
  };
  const stamp=stat=>[stat.dev,stat.ino,stat.nlink,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
  const before=await inspect();
  const handle=await fs.open(file,'r');
  try {
    const pin=stamp(before);
    require(stamp(await handle.stat({bigint:true}))===pin,'TRACKED_WINDOW_FILE_CHANGED');
    const bytes=Buffer.alloc(Number(before.size));
    for(let offset=0;offset<bytes.length;){
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      require(bytesRead>0,'TRACKED_WINDOW_FILE_CHANGED');
      offset+=bytesRead;
    }
    require(stamp(await handle.stat({bigint:true}))===pin && stamp(await inspect())===pin,'TRACKED_WINDOW_FILE_CHANGED');
    return bytes;
  } finally { await handle.close(); }
}

async function waitJSON(file, deadline, signal) {
  for (;;) {
    require(Date.now()<deadline,'TRACKED_WINDOW_TIMEOUT');
    try {
      require((await plain(file+'.ready',0)).length===0,'TRACKED_WINDOW_UNSEALED');
      const bytes=await plain(file,8192);
      signal?.throwIfAborted();
      return {value:parseStrictJSON(bytes,{maxBytes:8192}),sha256:digest(bytes)};
    }
    catch(error) { if(error.code!=='ENOENT')throw error; }
    await delay(50,undefined,{signal});
  }
}

const nativePinsScript='import json,sys; from pathlib import Path; print(json.dumps([{"schema":"win-file-id128/1","volumeSerialNumber":str(s.st_dev),"fileId":str(s.st_ino)} for s in (Path(x).stat() for x in sys.argv[1:])]))';
function assertProcess(plan,start,pid,rendererGeneration) {
  const cohort=readTrackedStartupProcesses();
  require(cohort.length>=2 && cohort.every(row=>row.name.toLowerCase()==='vortex.exe'
    && path.relative(plan.exe,row.exe)===''),
    'TRACKED_WINDOW_COMPETING_PROCESS');
  const mains=cohort.filter(row=>row.role==='main');
  const renderer=cohort.find(row=>row.pid===pid);
  require(mains.length===1 && mains[0].pid===start.mainPid && mains[0].generation===start.mainGeneration
    && mains[0].creationCim===start.mainCreationCim
    && renderer?.role==='renderer' && renderer.parent===mains[0].pid
    && (rendererGeneration===undefined || renderer.generation===rendererGeneration),'TRACKED_WINDOW_HOST_CHANGED');
  return renderer.generation;
}

/** Approved-launch driver. It always leaves the live lock for independent persisted-state reconciliation. */
export async function stageTrackedOwnerWindow(launchFile,launchSHA256,startSHA256,{patched=false,update=false}={}) {
  require(process.platform==='win32' && typeof launchFile==='string' && path.resolve(launchFile)===launchFile
    && sha(launchSHA256) && sha(startSHA256),'TRACKED_WINDOW_PLAN');
  const bytes=await plain(launchFile,2*1024*1024);
  require(digest(bytes)===launchSHA256,'TRACKED_WINDOW_PLAN_CHANGED');
  const plan=parseStrictJSON(bytes,{maxBytes:2*1024*1024,maxTokens:500000});
  const root=path.dirname(launchFile);
  require(typeof update==='boolean' && typeof patched==='boolean' && !(patched && update),'TRACKED_WINDOW_MODE');
  const expectedSchema=update?updateSchema:patched?'tracked-owner-patched-launch/1':'tracked-owner-launch/1';
  require(plan.approved===true && plan.exclusiveWindow===true && plan.schema===expectedSchema
    && isTrackedOwnerLaunchable(plan) && plan.gameId==='cyberpunk2077'
    && typeof plan.profileId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(plan.profileId)
    && typeof plan.deploymentPending==='boolean'
    && plan.rows.length>0 && plan.rows.length<=8 && plan.rows.every(row=>row.selection.profileId===plan.profileId)
    && new Set(plan.rows.map(row=>row.selection.nexusFileId)).size===plan.rows.length
    && Number.isSafeInteger(plan.deadline) && plan.deadline>Date.now() && plan.deadline-Date.now()<=120000
    && plan.exe.toLowerCase()!==stockPath().toLowerCase()
    && path.resolve(plan.exe)===plan.exe && path.resolve(plan.python)===plan.python,
  'TRACKED_WINDOW_NOT_APPROVED');
  require([plan.game,plan.stage,plan.downloads,plan.resources,plan.userData,plan.runtimeWorkspace]
    .every(value=>typeof value==='string' && path.isAbsolute(value) && path.resolve(value)===value),
  'TRACKED_WINDOW_PATHS');
  const targets=new Set();
  for(const row of plan.rows){
    const {fileName,ownerId,downloadId}=row.selection;
    const ordinaryName=value=>typeof value==='string' && value.length>0 && value.length<=204
      && path.basename(value)===value && value===value.trim() && !/[~:<>?"|*\x00-\x1f]/.test(value)
      && !value.startsWith('.') && !value.endsWith('.');
    require(ordinaryName(fileName) && ordinaryName(ownerId) && !/\.installing$/i.test(ownerId)
      && !targets.has(ownerId.toLowerCase()) && typeof downloadId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(downloadId)
      && sha(row.requestSHA256) && sha(row.archiveSHA256) && sha(row.archiveGenerationSHA256)
      && Array.isArray(row.files) && row.files.length>0,
    'TRACKED_WINDOW_PACKAGE');
    if(!patched && !update)inputLoaderProjection(plan.appVersion,row);
    targets.add(ownerId.toLowerCase());
  }
  require(new Set(plan.rows.map(row=>row.requestSHA256)).size===plan.rows.length
    && new Set(plan.rows.map(row=>row.selection.downloadId)).size===plan.rows.length,'TRACKED_WINDOW_DUPLICATE_PACKAGE');
  await assertReviewLayout(root,plan);
  const stageUpdate=update?await (await import('./tracked-update-materials.mjs')).verifyReviewedUpdateWindow(plan,root):undefined;
  const patchedRows=patched?await bindTrackedPatchedPayload(plan,{localStateRoot:patchedLocalState(root)}):undefined;
  require(digest(await plain(plan.exe,512*1024*1024))===plan.exeSHA256
    && digest(await plain(path.join(plan.resources,'app.asar'),512*1024*1024))===plan.appAsarSHA256
    && digest(await plain(plan.python,64*1024*1024))===plan.pythonSHA256,
  'TRACKED_WINDOW_HOST_BINARY');
  const receiptsPath=path.join(plan.runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  const receipts=await fs.lstat(receiptsPath);
  require(receipts.isDirectory() && path.relative(await fs.realpath(receiptsPath),receiptsPath)==='','TRACKED_WINDOW_RECEIPTS_PATH');
  for(const name of ['unresolved.json','mutation.lock','native-dialog-control/unresolved.json','native-dialog-control/mutation.lock']){
    require(!await fs.lstat(path.join(receiptsPath,name)).then(()=>true,error=>{
      if(error.code==='ENOENT')return false;
      throw error;
    }),'TRACKED_WINDOW_UNRESOLVED');
  }
  const started=await plain(path.join(root,'start-observed.json'),8192);
  require(digest(started)===startSHA256,'TRACKED_WINDOW_START_CHANGED');
  const start=parseStrictJSON(started);
  require(isTrackedOwnerRuntime(plan,start) && start.launchSHA256===launchSHA256 && start.sessionId===plan.sessionId
    && Number.isSafeInteger(start.mainPid) && start.mainPid>0 && /^\d{17,20}$/.test(start.mainGeneration),
  'TRACKED_WINDOW_START_SCOPE');
  const {value:ready}=await waitJSON(path.join(root,'renderer-ready.json'),plan.deadline);
  require(ready.sessionId===plan.sessionId && ready.count===plan.rows.length,'TRACKED_WINDOW_READY_SCOPE');
  const rendererGeneration=assertProcess(plan,start,ready.pid);
  const readiness=plan.appVersion==='2.12.0'?persistenceGuard(root,start,plan.deadline):undefined;
  const startup=await readiness?.();
  if(readiness)assertProcess(plan,start,ready.pid,rendererGeneration);
  assertTrackedOwnerRoots(plan);
  require(Date.now()<plan.deadline,'TRACKED_WINDOW_TIMEOUT');
  const dialogRoot=path.join(receiptsPath,'native-dialog-control');
  await fs.mkdir(dialogRoot,{recursive:true});
  require((await fs.lstat(dialogRoot)).isDirectory() && path.relative(await fs.realpath(dialogRoot),dialogRoot)==='',
    'TRACKED_WINDOW_RECEIPTS_PATH');
  const dialogLock=path.join(dialogRoot,'mutation.lock');
  const lock=path.join(receiptsPath,'mutation.lock');
  const lockPin={schema:'tracked-owner-window-lock/1',launchSHA256,sessionId:plan.sessionId,ledger:root};
  await writeOnce(path.join(root,'window-intent.json'),{
    schema:'tracked-owner-window-intent/1',launchSHA256,sessionId:plan.sessionId,startSHA256,
    rendererPid:ready.pid,rendererGeneration,ordinaryLock:lock,dialogLock,atUTC:new Date().toISOString(),
    ...(startup?{persistenceStartup:startup}:{}),
  });
  // Dialog cancellation takes the control mutex before any ordinary mutation.
  // Retain both ledgers until the same window is independently reconciled.
  await writeOnce(dialogLock,{...lockPin,lane:'native-dialog'});
  try {
    await writeOnce(lock,{...lockPin,lane:'ordinary'});
  } catch (error) {
    await writeOnce(path.join(root,'window-lock-held.json'),{
      schema:'tracked-owner-window-lock-held/1',launchSHA256,sessionId:plan.sessionId,
      dialogLock,ordinaryLock:lock,ordinaryLane:error.code==='EEXIST'?'busy':'uncertain',
      dispatchAttempted:false,inspectBeforeRetry:true,
    });
    throw error;
  }
  for(const name of ['unresolved.json','native-dialog-control/unresolved.json']){
    require(!await fs.lstat(path.join(receiptsPath,name)).then(()=>true,error=>{
      if(error.code==='ENOENT')return false;
      throw error;
    }),'TRACKED_WINDOW_UNRESOLVED');
  }
  const results=[];
  let lastReady;
  for(const [index,row] of plan.rows.entries()){
    assertProcess(plan,start,ready.pid,rendererGeneration);
    assertTrackedOwnerRoots(plan);
    require(Date.now()<plan.deadline,'TRACKED_WINDOW_TIMEOUT');
    const archive=path.join(plan.downloads,row.selection.fileName);
    assertTrackedArchiveGeneration(archive,row.archiveGenerationSHA256);
    const operationId='op_'+randomBytes(16).toString('hex');
    const stagePayload=async ({sourceRoot,files,proof,verifiedOnly})=>{
      if(verifiedOnly)await writeOnce(path.join(root,operationId+'.archive-proof.json'),{
        schema:'tracked-input-loader-projection/1',operationId,requestSHA256:row.requestSHA256,
        launchSHA256,proof,verifiedOnly,stagedPaths:files.map(f=>f.path),
      });
      const [sourceIdentity,parentIdentity]=JSON.parse(execFileSync(plan.python,
        ['-I','-S','-B','-c',nativePinsScript,sourceRoot,plan.stage],
        {windowsHide:true,timeout:8000,env:{SystemRoot:process.env.SystemRoot}}));
      const requestSHA256=row.requestSHA256;
      if(readiness){
        assertProcess(plan,start,ready.pid,rendererGeneration);
        await readiness();
      }
      assertTrackedOwnerRoots(plan);
      assertTrackedArchiveGeneration(archive,row.archiveGenerationSHA256);
      require(Date.now()<plan.deadline,'TRACKED_WINDOW_TIMEOUT');
      return withTrackedOwnerCustody(plan.python,root,{
        schema:'tracked-owner-custody/1',operationId,requestSHA256,
        sourceRoot,sourceIdentity,destinationParent:plan.stage,parentIdentity,ownerId:row.selection.ownerId,
        files:files.map(({sourceRelative,path,bytes,sha256})=>({sourceRelative,path,bytes,sha256})),
      },async (held,signal)=>{
        if(readiness)await readiness(signal);
        assertProcess(plan,start,ready.pid,rendererGeneration);
        const heldBytes=await plain(path.join(root,operationId+'.held.json'),2*1024*1024);
        const heldReceiptSHA256=digest(heldBytes);
        require(JSON.stringify(JSON.parse(heldBytes))===JSON.stringify(held),'TRACKED_WINDOW_HELD_CHANGED');
        require(held.destination.leaf===row.selection.ownerId,'TRACKED_WINDOW_HELD_SCOPE');
        if(readiness){
          assertTrackedOwnerRoots(plan);
          assertTrackedArchiveGeneration(archive,row.archiveGenerationSHA256);
        }
        require(Date.now()<plan.deadline,'TRACKED_WINDOW_TIMEOUT');
        const command=path.join(root,'command-'+index+'.json');
        signal.throwIfAborted();
        await writeOnce(command,{sessionId:plan.sessionId,index,operationId,requestSHA256,heldReceiptSHA256});
        // The mailbox waits for the seal, so failures while syncing the
        // command leave an unsealed intent and never authorize dispatch.
        if(readiness){
          lastReady=await readiness(signal);
          assertTrackedOwnerRoots(plan);
          assertTrackedArchiveGeneration(archive,row.archiveGenerationSHA256);
        }
        signal.throwIfAborted();
        require(Date.now()<plan.deadline,'TRACKED_WINDOW_TIMEOUT');
        const seal=await fs.open(command+'.ready','wx');
        try { await seal.sync(); }
        finally { await seal.close(); }
        const witnessPath=path.join(root,operationId+'.renderer.json');
        const {value:witness,sha256:nativeReceiptSHA256}=await waitJSON(witnessPath,plan.deadline,signal);
        require(matchesRegistrationReceipt(witness,row.selection,plan.profileId,operationId,requestSHA256,heldReceiptSHA256),
          'TRACKED_WINDOW_RENDERER_WITNESS');
        return {...witness,nativeReceiptSHA256};
      },{deadline:plan.deadline,...(update?{interruption:{sessionId:plan.sessionId,index,selection:row.selection}}:{})});
    };
    const result=update?await stageUpdate(index,stagePayload)
      :patched?await stagePayload(patchedRows[index])
        :await withTrackedOwnerArchive(archive,plan.appVersion,row,stagePayload);
    results.push({fileId:row.selection.nexusFileId,operationId,terminal:result.terminal});
  }
  const receipt={schema:'tracked-owner-window-dispatched/1',sessionId:plan.sessionId,launchSHA256,results,
    ...(lastReady?{lastPreDispatchStartup:lastReady}:{}),
    persistenceVerified:false,retainedMutationLock:lock,retainedDialogLock:dialogLock};
  await writeOnce(path.join(root,'window-dispatched.json'),receipt);
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode,file,launchSHA,startSHA,...extra]=process.argv.slice(2);
    require(['--apply','--apply-patched','--apply-update'].includes(mode) && !extra.length,
      'Usage: tracked-owner-window.mjs --apply|--apply-patched|--apply-update ABSOLUTE_LAUNCH_PLAN LAUNCH_SHA256 START_SHA256');
    console.log(JSON.stringify(await stageTrackedOwnerWindow(file,launchSHA,startSHA,{patched:mode==='--apply-patched',update:mode==='--apply-update'})));
  } catch(error) { console.error(error.message); process.exitCode=1; }
}
