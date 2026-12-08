import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { withTrackedNativePayload } from './tracked-native-payload.mjs';
import { withTrackedOwnerCustody } from './tracked-owner-custody.mjs';

const require=(condition,code)=>{if(!condition)throw Error(code);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const powershellPath=()=>path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const stockPath=()=>path.join(process.env.ProgramFiles,'Vortex','Vortex.exe');

async function writeOnce(file,data) {
  const out=await fs.open(file,'wx');
  try { await out.writeFile(JSON.stringify(data)+'\n'); await out.sync(); }
  finally { await out.close(); }
}

async function plain(file, maxBytes) {
  const stat=await fs.lstat(file,{bigint:true});
  require(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1n
    && path.relative(await fs.realpath(file),file)==='' && stat.size<=BigInt(maxBytes),'TRACKED_WINDOW_FILE');
  return fs.readFile(file);
}

async function waitJSON(file, deadline) {
  for (;;) {
    require(Date.now()<deadline,'TRACKED_WINDOW_TIMEOUT');
    try {
      require((await plain(file+'.ready',0)).length===0,'TRACKED_WINDOW_UNSEALED');
      return JSON.parse(await plain(file,8192));
    }
    catch(error) { if(error.code!=='ENOENT')throw error; }
    await delay(50);
  }
}

const nativePinsScript='import json,sys; from pathlib import Path; print(json.dumps([{"schema":"win-file-id128/1","volumeSerialNumber":str(s.st_dev),"fileId":str(s.st_ino)} for s in (Path(x).stat() for x in sys.argv[1:])]))';
const processScript=String.raw`
$ErrorActionPreference='Stop'
$rows=@(Get-CimInstance Win32_Process -Filter "Name='Vortex.exe' OR Name='Cyberpunk2077.exe' OR Name='REDprelauncher.exe' OR Name='REDlauncher.exe'")
ConvertTo-Json -Compress -InputObject @($rows | ForEach-Object {
  [pscustomobject]@{name=$_.Name;pid=$_.ProcessId;parent=$_.ParentProcessId;file=$_.ExecutablePath;
    generation=(Get-Process -Id $_.ProcessId).StartTime.ToUniversalTime().ToFileTimeUtc().ToString();
    helper=[bool]($_.CommandLine -match '(?:^|\s)--type=')}
})
`;

function assertProcess(plan,start,pid) {
  const cohort=JSON.parse(execFileSync(powershellPath(),['-NoProfile','-NonInteractive','-Command',processScript],
    {encoding:'utf8',timeout:8000,windowsHide:true}));
  require(cohort.length>=2 && cohort.every(row=>row.name==='Vortex.exe' && row.file
    && row.file.toLowerCase()===plan.exe.toLowerCase()),'TRACKED_WINDOW_COMPETING_PROCESS');
  const mains=cohort.filter(row=>!row.helper);
  const renderer=cohort.find(row=>row.pid===pid);
  require(mains.length===1 && mains[0].pid===start.mainPid && mains[0].generation===start.mainGeneration && renderer?.helper===true
    && renderer.parent===mains[0].pid,'TRACKED_WINDOW_HOST_CHANGED');
}

/** Approved-launch driver. It always leaves the live lock for independent persisted-state reconciliation. */
export async function stageTrackedOwnerWindow(launchFile,launchSHA256,startSHA256) {
  require(process.platform==='win32' && typeof launchFile==='string' && path.resolve(launchFile)===launchFile
    && sha(launchSHA256) && sha(startSHA256),'TRACKED_WINDOW_PLAN');
  const bytes=await plain(launchFile,2*1024*1024);
  require(digest(bytes)===launchSHA256,'TRACKED_WINDOW_PLAN_CHANGED');
  const plan=JSON.parse(bytes);
  const root=path.dirname(launchFile);
  require(plan.approved===true && plan.exclusiveWindow===true && plan.schema==='tracked-owner-launch/1'
    && plan.appVersion==='2.11.0' && plan.gameId==='cyberpunk2077'
    && typeof plan.profileId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(plan.profileId)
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
      && sha(row.requestSHA256) && sha(row.archiveSHA256) && Array.isArray(row.files) && row.files.length>0,
    'TRACKED_WINDOW_PACKAGE');
    targets.add(ownerId.toLowerCase());
  }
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
  const start=JSON.parse(started);
  require(start.launchSHA256===launchSHA256 && start.sessionId===plan.sessionId
    && Number.isSafeInteger(start.mainPid) && start.mainPid>0 && /^\d{17,20}$/.test(start.mainGeneration),
  'TRACKED_WINDOW_START_SCOPE');
  const ready=await waitJSON(path.join(root,'renderer-ready.json'),plan.deadline);
  require(ready.sessionId===plan.sessionId && ready.count===plan.rows.length,'TRACKED_WINDOW_READY_SCOPE');
  assertProcess(plan,start,ready.pid);
  const lock=path.join(receiptsPath,'mutation.lock');
  await writeOnce(lock,{schema:'tracked-owner-window-lock/1',launchSHA256,sessionId:plan.sessionId,ledger:root});
  const results=[];
  for(const [index,row] of plan.rows.entries()){
    assertProcess(plan,start,ready.pid);
    require(Date.now()<plan.deadline,'TRACKED_WINDOW_TIMEOUT');
    const archive=path.join(plan.downloads,row.selection.fileName);
    const operationId='op_'+randomBytes(16).toString('hex');
    const result=await withTrackedNativePayload(archive,{
      bytes:row.selection.size,sha256:row.archiveSHA256,format:row.format,
    },row.files,async ({sourceRoot,files})=>{
      const [sourceIdentity,parentIdentity]=JSON.parse(execFileSync(plan.python,
        ['-B','-c',nativePinsScript,sourceRoot,plan.stage],{windowsHide:true,timeout:8000}));
      const requestSHA256=row.requestSHA256;
      return withTrackedOwnerCustody(plan.python,root,{
        schema:'tracked-owner-custody/1',operationId,requestSHA256,
        sourceRoot,sourceIdentity,destinationParent:plan.stage,parentIdentity,ownerId:row.selection.ownerId,
        files:files.map(({sourceRelative,path,bytes,sha256})=>({sourceRelative,path,bytes,sha256})),
      },async held=>{
        assertProcess(plan,start,ready.pid);
        const heldReceiptSHA256=digest(await plain(path.join(root,operationId+'.held.json'),2*1024*1024));
        require(held.destination.leaf===row.selection.ownerId,'TRACKED_WINDOW_HELD_SCOPE');
        const command=path.join(root,'command-'+index+'.json');
        await writeOnce(command,{sessionId:plan.sessionId,index,operationId,requestSHA256,heldReceiptSHA256});
        const seal=await fs.open(command+'.ready','wx');
        try { await seal.sync(); }
        finally { await seal.close(); }
        const witnessPath=path.join(root,operationId+'.renderer.json');
        const witness=await waitJSON(witnessPath,plan.deadline);
        require(witness.schema==='tracked-owner-renderer-registration/1' && witness.operationId===operationId
          && witness.requestSHA256===requestSHA256 && witness.heldReceiptSHA256===heldReceiptSHA256
          && witness.downloadId===row.selection.downloadId && witness.nexusFileId===row.selection.nexusFileId
          && witness.ownerId===row.selection.ownerId && witness.protectedStateUnchanged===true
          && witness.disabled===true && witness.archiveMarkerMatched===true,'TRACKED_WINDOW_RENDERER_WITNESS');
        return {...witness,nativeReceiptSHA256:digest(await plain(witnessPath,8192))};
      });
    });
    results.push({fileId:row.selection.nexusFileId,operationId,terminal:result.terminal});
  }
  const receipt={schema:'tracked-owner-window-dispatched/1',sessionId:plan.sessionId,launchSHA256,results,
    persistenceVerified:false,retainedMutationLock:lock};
  await writeOnce(path.join(root,'window-dispatched.json'),receipt);
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode,file,launchSHA,startSHA,...extra]=process.argv.slice(2);
    require(mode==='--apply' && !extra.length,'Usage: tracked-owner-window.mjs --apply ABSOLUTE_LAUNCH_PLAN LAUNCH_SHA256 START_SHA256');
    console.log(JSON.stringify(await stageTrackedOwnerWindow(file,launchSHA,startSHA)));
  } catch(error) { console.error(error.message); process.exitCode=1; }
}
