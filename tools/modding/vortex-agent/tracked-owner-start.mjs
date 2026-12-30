import {isDeepStrictEqual} from 'node:util';
import {checkLateStock,lateHostIdentity} from './tracked-stock-late.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {parseStrictJSON} from './strict-json.cjs';
import {initialLogIdentity} from './tracked-persistence-ready.mjs';
import {isPatchedNG212} from './tracked-ng-212.mjs';
import {isPatchedDDR212} from './tracked-ddr-212.mjs';
import hosts from './official-vortex-hosts.cjs';
import {assertUpdatePlan,updateSchema} from './tracked-update-212.mjs';
import {isUpdateRenderer,supportsUpdateCompanions} from './tracked-update-renderers.mjs';
import { supportsTrackedOwnerHostPlan } from './tracked-owner-host.mjs';

const require=(condition,code)=>{if(!condition)throw Error(code);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const refreshBound212='c3aa3e5a144d2dc61162ac435ab12131b732b0673f56f23cd4350a96d2f3c3e9';
const patchedNG212='b523c58c151ecb3cee1790787b851a9a357c1e3daa6d7af7998d67af4b63a4c5';
const patchedDDR212='bdfd114f1a03aabdbf1c1500396d3a48aa63853d0af30a7d8d2c8f4f89335b1f';
const legacy212='56fa7d364b6f2811fde5809a792ab943af682c487659304335a3f1d80bb00e9a';
const plain211='3feccd1c0d9dc91e18e28ab5b9cb39abc0425a2430b3b7e7c678ff6df88d838f';
const patched211='641ce0c0836246cf57f934dda0c4ab916addaa7b3139915deca66c4820dd829b';
const jinguji212='d8b66bd2721b08c99602ce47afa1e088a61a593f22362e9992a857110121efa9';

function jingujiMembers(){
  return new Map([
    ['archive/pc/mod/JingujiOnline.archive',[20480,'cc3bb7c0c3869d0f3735feb1a15ae1e07b32ffa6d97582a3ee5bd77306f4d567']],
    ['r6/scripts/JingujiOnline-atelier-store.reds',[10490,'c6b74b824ff973172252f5b8ed68977c0f77e9ae2bd8f80d4432868520ee7565']],
  ]);
}

// Format selection only. This never approves a plan or verifies a binary.
export function plainRenderer212(packages) {
  require(Array.isArray(packages) && packages.length>0 && packages.length<=8,'TRACKED_WINDOW_SCOPE');
  if(packages.every(p=>p.format==='zip'))return {kind:'plain-zip',candidateAsarSHA256:refreshBound212};
  require(packages.length===1 && packages[0].format==='rar5','TRACKED_WINDOW_FORMAT_OR_MIX_UNSUPPORTED');
  const p=packages[0];
  const files=Array.from(jingujiMembers(),([path,[bytes,sha256]])=>({path,bytes,sha256}));
  const row={format:p.format,archiveSHA256:p.sha256,files,selection:{fileName:p.archiveFilename,
    nexusModId:p.modId,nexusFileId:p.fileId,size:p.bytes,md5:p.md5,version:p.version}};
  require(isJingujiPlan({schema:'tracked-owner-launch/1',appVersion:'2.12.0',gameId:'cyberpunk2077',rows:[row]}),
    'TRACKED_WINDOW_RAR5_NOT_REVIEWED');
  return {kind:'jinguji-rar5',candidateAsarSHA256:jinguji212,files};
}

// This production renderer shares the plain startup guard. Only the reviewed
// singleton is admitted here, even though its host also understands ZIP rows.
function isJingujiPlan(plan) {
  const row=plan.rows?.[0], s=row?.selection;
  if(plan.schema!=='tracked-owner-launch/1' || plan.appVersion!=='2.12.0'
    || plan.gameId!=='cyberpunk2077' || !Array.isArray(plan.rows) || plan.rows.length!==1
    || Object.hasOwn(plan,'patchedPayloadFile') || Object.hasOwn(plan,'patchedPayloadSHA256')
    || row?.format!=='rar5' || Object.hasOwn(row,'collectionInstallSpec')
    || row.archiveSHA256!=='41b0992ee6934c044ad66738121b864992a031dd75fe4f5077be4ce24125c135'
    || s?.nexusModId!==8318 || s.nexusFileId!==139622 || s.version!=='2.11'
    || s.fileName!=='Jinguji Personal Shopping Service - Full Version-8318-2-11-1773521603.rar'
    || s.size!==17102 || s.md5!=='0dac2568f4fa3f3456f6b96bd0520332'
    || !Array.isArray(row.files) || row.files.length!==2) return false;
  const members=jingujiMembers();
  for(const file of row.files){
    const pin=members.get(file?.path);
    if(!pin || file.bytes!==pin[0] || file.sha256!==pin[1])return false;
    members.delete(file.path);
  }
  return members.size===0;
}

const stock211=hosts.officialLocalInstallHost('2.11.0');
const stock212=hosts.officialLocalInstallHost('2.12.0');
export {updateRenderer212} from './tracked-update-renderers.mjs';
const hasCompanions=plan=>Array.isArray(plan?.rows)
  && plan.rows.some(row=>row && Object.hasOwn(row,'unchangedSHA256'));
export function isTrackedOwnerCandidate(plan) {
  if(hasCompanions(plan) && (plan.schema!==updateSchema
    || !supportsUpdateCompanions(plan.appAsarSHA256)))return false;
  if(plan?.schema===updateSchema){
    if(!isUpdateRenderer(plan.appAsarSHA256)
      || plan.exeSHA256!==stock212.provenance.vortexExeSha256)return false;
    try{assertUpdatePlan(plan);return true;}catch{return false;}
  }
  if(plan?.appAsarSHA256===jinguji212)
    return plan.exeSHA256===stock212.provenance.vortexExeSha256 && isJingujiPlan(plan);
  if(plan?.appAsarSHA256===patchedNG212)
    return plan.exeSHA256===stock212.provenance.vortexExeSha256 && isPatchedNG212(plan);
  if(plan?.appAsarSHA256===patchedDDR212)
    return plan.exeSHA256===stock212.provenance.vortexExeSha256 && isPatchedDDR212(plan);
  if(!supportsTrackedOwnerHostPlan(plan) || !sha(plan.exeSHA256) || !sha(plan.appAsarSHA256)) return false;
  if(plan.appVersion===stock211.vortexVersion)
    return plan.exeSHA256===stock211.provenance.vortexExeSha256
      && ((plan.schema==='tracked-owner-launch/1' && plan.appAsarSHA256===plain211)
        || (plan.schema==='tracked-owner-patched-launch/1' && plan.appAsarSHA256===patched211));
  return plan.appVersion===stock212.vortexVersion && plan.exeSHA256===stock212.provenance.vortexExeSha256
    && [legacy212,refreshBound212].includes(plan.appAsarSHA256);
}

// The old renderer remains identifiable for close and restore only. Its startup
// snapshot can classify a newly held directory as a manual addition.
export function isTrackedOwnerLaunchable(plan) {
  if(!isTrackedOwnerCandidate(plan) || plan.appAsarSHA256===legacy212)return false;
  if(plan.schema===updateSchema)return true;
  if(hasUpdateFields(plan))return false;
  // Renderer selection also runs on unapproved shapes. An approved legacy
  // window must have its own row digests, even if all update keys were stripped.
  return plan.appVersion!=='2.12.0' || plan.approved!==true || plan.rows.every(row=>{
    if(!row || typeof row!=='object')return false;
    const {requestSHA256,...input}=row;
    return sha(requestSHA256) && requestSHA256===digest(JSON.stringify(input));
  });
}

export function hasUpdateFields(plan){
  return hasCompanions(plan)
    || ['updateReviewSHA256','updateBaselineSHA256','updateLocalDownloadIds'].some(key=>Object.hasOwn(plan,key));
}

export async function assertReviewLayout(root,plan){
  const files=(await fs.readdir(root)).filter(file=>/^update-review[.]/i.test(file));
  require(plan.schema===updateSchema ? files.length===1 && files[0]==='UPDATE-REVIEW.json'
    : files.length===0,'TRACKED_START_REVIEW_LAYOUT');
}

// Select only among previously qualified, matching 2.12 patched renderers.
// No caller-supplied renderer or launch authority is accepted by the planner.
export function reviewedPatchedRenderer212(rows,patchedPayloadFile,patchedPayloadSHA256) {
  const shape={schema:'tracked-owner-patched-launch/1',gameId:'cyberpunk2077',appVersion:'2.12.0',
    exeSHA256:stock212.provenance.vortexExeSha256,rows,patchedPayloadFile,patchedPayloadSHA256};
  return [patchedDDR212,patchedNG212].find(appAsarSHA256=>isTrackedOwnerLaunchable({...shape,appAsarSHA256}))??null;
}

export function isTrackedOwnerRuntime(plan,start) {
  if(!isTrackedOwnerCandidate(plan) || !sha(start?.stockExeSHA256) || !sha(start.stockAppAsarSHA256)) return false;
  const stock=plan.appVersion===stock211.vortexVersion?stock211:stock212;
  return start.stockExeSHA256===plan.exeSHA256 && start.stockAppAsarSHA256===stock.appAsarSha256;
}

const pid=value=>Number.isSafeInteger(value) && value>0 && value<=0xffffffff;
const generation=value=>typeof value==='string' && /^[1-9][0-9]{16,18}$/.test(value)
  && BigInt(value)<=0x7fffffffffffffffn;
const same=(left,right)=>typeof left==='string' && typeof right==='string' && path.relative(left,right)==='';
const exact=(value,fields)=>value && !Array.isArray(value) && typeof value==='object'
  && Object.keys(value).sort().join(',')===fields.slice().sort().join(',');
const censusBudgetMs=8000;
const censusChurnStatus=75;
function utc(value) {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,7}Z$/.test(value)) return false;
  const timestamp=Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0,23)===value.slice(0,23);
}
const processes=postSpawn=>String.raw`
$ErrorActionPreference='Stop'
$postSpawn=${postSpawn?'$true':'$false'}
$censusChurn=${censusChurnStatus}
$filter="Name='Vortex.exe' OR Name='Cyberpunk2077.exe' OR Name='REDprelauncher.exe' OR Name='REDlauncher.exe' OR Name='7z.exe'"
$checked=@(Get-CimInstance Win32_Process -ErrorAction Stop -Filter $filter)
$held=@{}
$helperPattern='(?:^|\s)"?--type='
try {
  $rows=@($checked | ForEach-Object {
    if($_.Name -ieq 'Vortex.exe'){
      $incomplete=-not $_.ExecutablePath -or -not $_.CommandLine
      if($incomplete -and -not $postSpawn){throw 'Incomplete Vortex census'}
      try {
        $item=Get-Process -Id $_.ProcessId -ErrorAction Stop
      } catch {
        if($_.FullyQualifiedErrorId -eq 'NoProcessFoundForGivenId,Microsoft.PowerShell.Commands.GetProcessCommand'){
          exit $censusChurn
        }
        throw
      }
      $held[$_.ProcessId]=$item
      $null=$item.Handle
      if($item.HasExited){exit $censusChurn}
      if(-not $item.Path -or ($_.ExecutablePath -and $item.Path -ine $_.ExecutablePath)){throw 'Vortex census identity changed'}
      $command=$_.CommandLine
      $role=if($command -match '(?:^|\s)(?:"--type=renderer"|--type=renderer)(?=\s|$)'){'renderer'}
            elseif($command -match $helperPattern){'helper'} else {'main'}
      if($incomplete){
        $role=if($command -and $role -eq 'main'){'incomplete-main'}else{'incomplete'}
      }
      [ordered]@{name=$_.Name;pid=[long]$_.ProcessId;parent=[long]$_.ParentProcessId;exe=$item.Path;
        generation=$item.StartTime.ToUniversalTime().ToFileTimeUtc().ToString();
        creationCim=$_.CreationDate.ToUniversalTime().ToString('o');role=$role}
    } else {
      [ordered]@{name=$_.Name;pid=[long]$_.ProcessId}
    }
  })
  $final=@{}
  @(Get-CimInstance Win32_Process -ErrorAction Stop -Filter $filter) | ForEach-Object {$final[$_.ProcessId]=$_}
  if($final.Count -ne $checked.Count){exit $censusChurn}
  for($index=0;$index -lt $checked.Count;$index++){
    $before=$checked[$index]
    $current=$final[$before.ProcessId]
    if(-not $current){exit $censusChurn}
    if($before.CreationDate -isnot [datetime] -or $current.CreationDate -isnot [datetime]){
      throw 'Incomplete process census generation'
    }
    if($current.CreationDate -ne $before.CreationDate -or
       ($held.ContainsKey($before.ProcessId) -and $held[$before.ProcessId].HasExited)){
      exit $censusChurn
    }
    # Keep the first row incomplete so a newly filled field only permits a fresh census.
    $canFill=$postSpawn -and $held.ContainsKey($before.ProcessId)
    $pathFilled=$canFill -and -not $before.ExecutablePath -and $current.ExecutablePath -and
      $current.ExecutablePath -ieq $held[$before.ProcessId].Path
    $commandFilled=$canFill -and -not $before.CommandLine -and $current.CommandLine
    if($current.Name -ine $before.Name -or $current.ParentProcessId -ne $before.ParentProcessId -or
       (-not $pathFilled -and $current.ExecutablePath -ine $before.ExecutablePath) -or
       (-not $commandFilled -and $current.CommandLine -cne $before.CommandLine)){
      throw 'Process census metadata changed without a generation change'
    }
    if($commandFilled -and $current.CommandLine -notmatch $helperPattern){$rows[$index].role='incomplete-main'}
  }
  ConvertTo-Json -Compress -Depth 4 -InputObject ([ordered]@{schema='tracked-owner-process-census/1';rows=@($rows)})
} finally {
  foreach($item in $held.Values){$item.Dispose()}
}
`;
const powershell=(command,timeout)=>execFileSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command',command],
  {encoding:'utf8',timeout,windowsHide:true}).trim();

async function observe(file, maxBytes, pinnedGeneration) {
  const stat=await fs.lstat(file,{bigint:true});
  require(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1n
    && same(await fs.realpath(file),file) && stat.size>0n && stat.size<=BigInt(maxBytes),'TRACKED_START_FILE');
  const expected=s=>[s.dev,s.ino,s.size,s.nlink,s.mtimeNs,s.birthtimeNs].join(':');
  if(pinnedGeneration!==undefined) require([stat.dev,stat.ino,stat.birthtimeNs,stat.ctimeNs].join(':')===pinnedGeneration,
    'TRACKED_START_LOCK_GENERATION_CHANGED');
  const fd=await fs.open(file,'r');
  try {
    const opened=await fd.stat({bigint:true});
    require(expected(opened)===expected(stat),'TRACKED_START_FILE_CHANGED');
    const bytes=Buffer.alloc(Number(stat.size));
    let offset=0;
    while (offset<bytes.length) {
      const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);
      require(bytesRead>0,'TRACKED_START_FILE_CHANGED');
      offset+=bytesRead;
    }
    const finished=await fd.stat({bigint:true});
    const after=await fs.lstat(file,{bigint:true});
    require(expected(finished)===expected(opened) && finished.ctimeNs===opened.ctimeNs
      && expected(after)===expected(stat) && after.ctimeNs===stat.ctimeNs && !after.isSymbolicLink()
      && same(await fs.realpath(file),file),'TRACKED_START_FILE_CHANGED');
    return bytes;
  } finally { await fd.close(); }
}

async function writeOnce(file,data) {
  const out=await fs.open(file,'wx');
  try { await out.writeFile(JSON.stringify(data)+'\n'); await out.sync(); }
  finally { await out.close(); }
}

// The ordinary bridge uses one fixed IPv4 loopback endpoint. Reject shared
// or wildcard listeners before asking it for any authenticated observations.
const stockListener=`
$ErrorActionPreference='Stop'
$owners=@(Get-NetTCPConnection -State Listen -LocalPort 3701 -ErrorAction Stop)
if($owners.Count -ne 1 -or $owners[0].LocalAddress -cne '127.0.0.1'){throw 'Unexpected listener'}
$owners[0].OwningProcess
`;
function listenerProcess(pidText){
  require(typeof pidText==='string' && /^[1-9][0-9]{0,9}$/.test(pidText)
    && pid(Number(pidText)),'TRACKED_START_LISTENER');
  return Number(pidText);
}

export function readTrackedStockListener(run=powershell) {
  return listenerProcess(run(stockListener,censusBudgetMs));
}

const censusChanged=error=>error?.status===censusChurnStatus && error.signal===null;

// One PowerShell invocation per stable sample. Preserve the two independent
// listener queries around the native process census, including the first PID
// on an early churn exit. Missing output is never a reason to retry.
export function readTrackedStockHost({run=powershell,clock,timeoutMs}={}){
  let listenerPid;
  function retain(line){
    const value=listenerProcess(line);
    require(listenerPid===undefined || listenerPid===value,'TRACKED_START_LISTENER_CHANGED');
    listenerPid=value;
  }
  const processes=readTrackedStartupProcesses({clock,timeoutMs,run:(script,budget)=>{
    let output;
    try{output=run(stockListener+script+stockListener,budget);}
    catch(error){
      if(censusChanged(error)){
        require(typeof error.stdout==='string','TRACKED_START_LISTENER');
        retain(error.stdout.replace(/\r?\n$/,''));
      }
      throw error;
    }
    const parts=typeof output==='string'?output.split(/\r?\n/):[];
    require(parts.length===3,'TRACKED_START_LISTENER');
    retain(parts[0]);
    retain(parts[2]);
    return parts[1];
  }});
  return {listenerPid,processes};
}

export function parseTrackedStartupCensus(output) {
  return parseCensus(output);
}

function parseCensus(output,postSpawn) {
  const census=JSON.parse(output);
  require(exact(census,['schema','rows']) && census.schema==='tracked-owner-process-census/1'
    && Array.isArray(census.rows) && census.rows.length<=512,'TRACKED_START_CENSUS');
  const seen=new Set();
  for(const row of census.rows){
    require(row && typeof row.name==='string' && pid(row.pid) && !seen.has(row.pid),'TRACKED_START_CENSUS');
    seen.add(row.pid);
    if(row.name.toLowerCase()==='vortex.exe'){
      require(exact(row,['name','pid','parent','exe','generation','creationCim','role'])
        && pid(row.parent) && path.win32.isAbsolute(row.exe) && generation(row.generation)
        && utc(row.creationCim) && (['main','renderer','helper'].includes(row.role)
          || (postSpawn && ['incomplete','incomplete-main'].includes(row.role))),'TRACKED_START_CENSUS');
    } else {
      require(exact(row,['name','pid']) && ['cyberpunk2077.exe','redprelauncher.exe','redlauncher.exe','7z.exe']
        .includes(row.name.toLowerCase()),'TRACKED_START_CENSUS');
    }
  }
  return census.rows;
}

export function readTrackedStartupProcesses({run = powershell, timeoutMs = censusBudgetMs,
  clock = () => performance.now(),postSpawn} = {}) {
  require(Number.isInteger(timeoutMs) && timeoutMs>0 && timeoutMs<=censusBudgetMs,'TRACKED_START_CENSUS_TIMEOUT');
  // A newly spawned Electron process can lack CIM metadata even when its
  // native identity is readable. Never pass a partial row to any consumer.
  const deadline=clock()+timeoutMs;
  for(let attempt=0;attempt<3;attempt++){
    const remaining=Math.ceil(deadline-clock());
    require(remaining>0,'TRACKED_START_CENSUS_TIMEOUT');
    let output;
    try { output=run(processes(postSpawn),remaining); }
    catch(error) {
      if(!censusChanged(error)) throw error;
      continue;
    }
    const cohort=parseCensus(output,postSpawn);
    require(clock()<deadline,'TRACKED_START_CENSUS_TIMEOUT');
    if(postSpawn && cohort.some(row=>row.role?.startsWith('incomplete'))){
      require(cohort.every(row=>same(row.exe,postSpawn.exe)
        && (row.pid===postSpawn.pid || (row.parent===postSpawn.pid && !['main','incomplete-main'].includes(row.role)))),
        'TRACKED_START_COMPETING_PROCESS');
      continue;
    }
    return cohort;
  }
  throw Error('TRACKED_START_CENSUS_UNSTABLE');
}

const closeFields=['beforeNativeSHA256','retainedBundleSHA256','rootReviewSHA256','hostSHA256',
  'mode','priorMainPid','priorMainCreationTime'];
const intentFields=['schema',...closeFields,'atUTC','logOffset','logPrefixTailSHA256','windows',
  'queueReaderSHA256','hostExeSHA256','hostAsarSHA256'];
const resultFields=['schema',...closeFields,'observedAtUTC','allVortexProcessesExited','forceUsed'];
const bindingFields=['schema','role','sessionId','launchSHA256','closeIntentSHA256','closeDispatchSHA256','closeResultSHA256'];
const lifecyclePlan=(plan,launchSHA256,role,ledger)=>({
  sessionId:plan.sessionId,launchSHA256,role,ledger,runtimeWorkspace:plan.runtimeWorkspace,
  ...(role==='stock-to-candidate' && plan.schema===updateSchema
    ? {updateInstallTimes:plan.rows.map(r=>r.selection.installTime)}:{}),
});

export function validateTrackedOwnerClose({binding,intent,dispatch,result,review,expected,now=Date.now()}) {
  const restore=expected.role==='candidate-to-stock';
  require((restore||expected.role==='stock-to-candidate')
    && exact(binding,restore?[...bindingFields,'startSHA256','windowSHA256','lockSHA256','dialogLockSHA256']:bindingFields)
    && binding.schema==='tracked-owner-close-binding/1' && binding.role===expected.role
    && binding.sessionId===expected.sessionId && /^[a-f0-9]{32}$/.test(binding.sessionId)
    && binding.launchSHA256===expected.launchSHA256
    && [binding.launchSHA256,binding.closeIntentSHA256,binding.closeDispatchSHA256,binding.closeResultSHA256].every(sha)
    && (!restore || [binding.startSHA256,binding.windowSHA256,binding.lockSHA256,binding.dialogLockSHA256].every(sha)
      && binding.startSHA256===expected.startSHA256),
  'TRACKED_START_CLOSE_BINDING');
  require(exact(intent,intentFields) && intent.schema==='vortex-private-driver-restart-close-intent/1'
    && exact(dispatch,['posted','atUTC','forceUsed'])
    && exact(result,resultFields) && result.schema==='vortex-private-driver-restart-close-result/1'
    && closeFields.every(key=>intent[key]===result[key])
    && closeFields.filter(key=>key.endsWith('SHA256')).every(key=>sha(result[key]))
    && [intent.queueReaderSHA256,intent.hostExeSHA256,intent.hostAsarSHA256].every(sha)
    && intent.mode==='reviewed-native-normal-close' && pid(intent.priorMainPid)
    && generation(intent.priorMainCreationTime)
    && (!restore || intent.priorMainPid===expected.priorMainPid && intent.priorMainCreationTime===expected.priorMainGeneration)
    && intent.hostExeSHA256===expected.priorExeSHA256 && intent.hostAsarSHA256===expected.priorAppAsarSHA256
    && Number.isSafeInteger(intent.logOffset) && intent.logOffset>0
    && typeof intent.logPrefixTailSHA256==='string' && /^[a-fA-F0-9]{64}$/.test(intent.logPrefixTailSHA256)
    && Array.isArray(intent.windows) && intent.windows.length>0 && intent.windows.length<=128
    && intent.windows.every(value=>Number.isSafeInteger(value)&&value>0)
    && new Set(intent.windows).size===intent.windows.length
    && Number.isSafeInteger(dispatch.posted) && dispatch.posted>0 && dispatch.posted<=intent.windows.length
    && result.allVortexProcessesExited===true && result.forceUsed===false && dispatch.forceUsed===false
    && [intent.atUTC,dispatch.atUTC,result.observedAtUTC].every(utc)
    && Date.parse(intent.atUTC)<=Date.parse(dispatch.atUTC) && Date.parse(dispatch.atUTC)<=Date.parse(result.observedAtUTC)
    && Date.parse(result.observedAtUTC)<=now && Date.parse(intent.atUTC)>now-600000,
  'TRACKED_START_CLOSE_UNVERIFIED');
  require(review?.schema==='vortex-private-driver-restart-close-review/1'
    && review.nativeCloseApproved===true && review.restartOnly===true && review.exclusiveWindowConfirmed===true
    && review.updaterUpgradeAuthorized===false && same(review.runtimeWorkspace,expected.runtimeWorkspace)
    && review.trackedOwnerSessionId===expected.sessionId && same(review.trackedOwnerLedger,expected.ledger)
    && review.trackedOwnerLaunchSHA256===expected.launchSHA256 && review.trackedOwnerRole===expected.role
    && ['beforeNativeSHA256','retainedBundleSHA256','hostSHA256','queueReaderSHA256'].every(key=>review[key]===intent[key])
    && exact(review.close,['mode','priorMainPid','priorMainCreationTime'])
    && Object.keys(review.close).every(key=>review.close[key]===intent[key])
    && utc(review.issuedAtUTC) && utc(review.expiresAtUTC)
    && (expected.updateInstallTimes===undefined || expected.updateInstallTimes.every(time=>
      utc(time) && Date.parse(time)<=Date.parse(review.issuedAtUTC)))
    && Date.parse(review.issuedAtUTC)<=Date.parse(intent.atUTC)
    && Date.parse(review.expiresAtUTC)>Date.parse(result.observedAtUTC)
    && Date.parse(review.expiresAtUTC)-Date.parse(review.issuedAtUTC)<=1800000,
  'TRACKED_START_CLOSE_REVIEW');
  return result;
}

async function boundJSON(file,sha256,maxBytes=16384,pinnedGeneration) {
  const bytes=await observe(file,maxBytes,pinnedGeneration);
  require(sha(sha256)&&digest(bytes)===sha256,'TRACKED_START_PROOF_CHANGED');
  return parseStrictJSON(bytes,{maxBytes,maxTokens:500000});
}

async function readClose(root,binding,baseExpected,{historical=false}={}) {
  const [intent,dispatch,result]=await Promise.all([
    boundJSON(path.join(root,'RESTART-CLOSE-INTENT.json'),binding.closeIntentSHA256),
    boundJSON(path.join(root,'RESTART-CLOSE-DISPATCH.json'),binding.closeDispatchSHA256),
    boundJSON(path.join(root,'RESTART-CLOSE-RESULT.json'),binding.closeResultSHA256),
  ]);
  const review=await boundJSON(path.join(root,'ROOT-RESTART-REVIEW.json'),result.rootReviewSHA256);
  validateTrackedOwnerClose({binding,intent,dispatch,result,review,expected:baseExpected,
    now:historical?Date.parse(result.observedAtUTC):Date.now()});
  return {result,review};
}

async function readLaunch(launchFile,launchSHA256,closeBindingSHA256) {
  require(process.platform==='win32' && typeof launchFile==='string' && path.resolve(launchFile)===launchFile
    && sha(launchSHA256) && sha(closeBindingSHA256),'TRACKED_START_INPUT');
  const plan=await boundJSON(launchFile,launchSHA256,2*1024*1024);
  require(plan.approved===true && plan.exclusiveWindow===true
    && isTrackedOwnerCandidate(plan) && plan.gameId==='cyberpunk2077'
    && typeof plan.profileId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(plan.profileId)
    && typeof plan.sessionId==='string' && /^[a-f0-9]{32}$/.test(plan.sessionId)
    && typeof plan.deploymentPending==='boolean'
    && Number.isSafeInteger(plan.deadline) && Array.isArray(plan.rows) && plan.rows.length>0 && plan.rows.length<=8,
  'TRACKED_START_NOT_APPROVED');
  const root=path.dirname(launchFile);
  const ordinaryData=path.join(process.env.APPDATA,'Vortex');
  const stock=path.join(process.env.ProgramFiles,'Vortex');
  require(typeof plan.exe==='string' && path.resolve(plan.exe)===plan.exe
    && !same(plan.exe,path.join(stock,'Vortex.exe')) && same(plan.resources,path.join(path.dirname(plan.exe),'resources'))
    && same(plan.userData,ordinaryData) && same(await fs.realpath(ordinaryData),ordinaryData),
  'TRACKED_START_SCOPE');
  require(typeof plan.runtimeWorkspace==='string' && path.resolve(plan.runtimeWorkspace)===plan.runtimeWorkspace,
    'TRACKED_START_WORKSPACE');
  require(typeof plan.game==='string' && path.resolve(plan.game)===plan.game
    && sha(plan.deploymentManifestSHA256),'TRACKED_START_SCOPE');
  const receipts=path.join(plan.runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  require(same(await fs.realpath(receipts),receipts),'TRACKED_START_RECEIPTS_PATH');
  return {plan,root,stock,receipts};
}

export function trackedOwnerHostEnv(inherited,runtimeWorkspace,candidate) {
  const env=Object.fromEntries(Object.entries(inherited).filter(([key]) =>
    !/^(?:ELECTRON_|VORTEX_|NEXUS_VORTEX_|NEXUS_WORKSPACE$)/i.test(key)));
  env.NEXUS_WORKSPACE=runtimeWorkspace;
  env.VORTEX_ENABLE_LOGGING='1';
  if(candidate){
    require(!candidate.update || !candidate.patched,'TRACKED_START_CONFLICT');
    const key=candidate.update?'NEXUS_VORTEX_TRACKED_UPDATE_PLAN'
      :candidate.patched?'NEXUS_VORTEX_TRACKED_PATCHED_OWNER_PLAN':'NEXUS_VORTEX_TRACKED_OWNER_PLAN';
    env[key]=candidate.launchFile;
    env[key+'_SHA256']=candidate.launchSHA256;
  }
  return env;
}

async function assertAdapter(plan,expected) {
  const installed=path.join(plan.userData,'plugins','vortex-agent','index.js');
  require(sha(expected) && digest(await observe(installed,16*1024*1024))===expected,'TRACKED_START_ADAPTER_CHANGED');
}

async function assertReceiptPathsAbsent(receipts,names) {
  for(const name of names){
    try { await fs.lstat(path.join(receipts,name)); }
    catch(error) { if(error.code==='ENOENT')continue; throw error; }
    throw Error('TRACKED_START_UNRECONCILED');
  }
}

const censusTimeLeft=(deadline,now)=>Math.min(censusBudgetMs,Math.floor(deadline-now()));

export async function observeTrackedStartupHost(child,exe,deadline,
  {readCensus=readTrackedStartupProcesses,now=Date.now,wait=delay}={}) {
  const running=()=>child.exitCode===null && child.signalCode===null;
  while(running()){
    const timeoutMs=censusTimeLeft(deadline,now);
    if(timeoutMs<=0) break;
    let cohort;
    try { cohort=readCensus({timeoutMs,postSpawn:{pid:child.pid,exe}}); }
    catch(error) {
      if(error?.message!=='TRACKED_START_CENSUS_UNSTABLE') throw error;
    }
    if(cohort){
      require(cohort.every(row=>same(row.exe,exe)),'TRACKED_START_COMPETING_PROCESS');
      const mains=cohort.filter(row=>row.role==='main');
      require(mains.length<=1 && (!mains[0] || mains[0].pid===child.pid),'TRACKED_START_COMPETING_PROCESS');
      if(mains[0]){
        require(now()<deadline && running(),'TRACKED_START_IDENTITY_UNPROVEN');
        return {mainPid:child.pid,mainGeneration:mains[0].generation,mainCreationCim:mains[0].creationCim};
      }
    }
    const remaining=deadline-now();
    if(remaining>0 && running()) await wait(Math.min(50,remaining));
  }
  throw Error('TRACKED_START_IDENTITY_UNPROVEN');
}

async function launchObservedHost(exe,logFile,deadline,env,recheck,checkInterlocks,onSpawn,bindLog=false) {
  const log=await fs.open(logFile,'wx');
  let child,hostLogIdentity;
  try {
    await recheck();
    const timeoutMs=censusTimeLeft(deadline,Date.now);
    require(timeoutMs>0,'TRACKED_START_PROOF_EXPIRED');
    require(readTrackedStartupProcesses({timeoutMs}).length===0,'TRACKED_START_COMPETING_PROCESS');
    await checkInterlocks(log);
    if(bindLog)hostLogIdentity=await initialLogIdentity(logFile,log);
    require(Date.now()<deadline,'TRACKED_START_PROOF_EXPIRED');
    // Stock takes a separate custom-persistence branch for --user-data, even
    // for the ordinary path. Preserve the existing default behavior.
    child=spawn(exe,['--start-minimized'],{env,detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});
    await new Promise((resolve,reject)=>{
      child.once('spawn',resolve);
      child.once('error',reject);
    });
    if(onSpawn)await onSpawn(child.pid);
  } finally {
    child?.unref();
    await log.close();
  }
  const observed=await observeTrackedStartupHost(child,exe,deadline);
  return bindLog?{...observed,hostLogIdentity}:observed;
}

async function start(launchFile,launchSHA256,closeBindingSHA256) {
  const {plan,root,stock,receipts}=await readLaunch(launchFile,launchSHA256,closeBindingSHA256);
  const now=Date.now();
  require(isTrackedOwnerLaunchable(plan) && now<plan.deadline && plan.deadline-now<=120000,'TRACKED_START_NOT_APPROVED');
  await assertReviewLayout(root,plan);
  const [exe,asar]=await Promise.all([observe(path.join(stock,'Vortex.exe'),512*1024*1024),
    observe(path.join(stock,'resources','app.asar'),512*1024*1024)]);
  const closeBinding=await boundJSON(path.join(root,'close-binding.json'),closeBindingSHA256);
  const stockExeSHA256=digest(exe);
  const stockAppAsarSHA256=digest(asar);
  require(isTrackedOwnerRuntime(plan,{stockExeSHA256,stockAppAsarSHA256}),'TRACKED_START_HOST_MISMATCH');
  const {result:close}=await readClose(root,closeBinding,{
    ...lifecyclePlan(plan,launchSHA256,'stock-to-candidate',root),
    priorExeSHA256:stockExeSHA256,priorAppAsarSHA256:stockAppAsarSHA256,
  });
  if(plan.schema===updateSchema){
    const {verifyReviewedUpdateWindow}=await import('./tracked-update-materials.mjs');
    await verifyReviewedUpdateWindow(plan,root,undefined,close.priorMainCreationTime);
    require(Date.now()<plan.deadline,'TRACKED_START_EXPIRED');
  }
  const lockNames=['unresolved.json','mutation.lock','native-dialog-control/unresolved.json','native-dialog-control/mutation.lock'];
  await assertReceiptPathsAbsent(receipts,lockNames);
  require(digest(await observe(plan.exe,512*1024*1024))===plan.exeSHA256
    && digest(await observe(path.join(plan.resources,'app.asar'),512*1024*1024))===plan.appAsarSHA256
    && digest(await observe(path.join(plan.game,'vortex.deployment.json'),16*1024*1024))===plan.deploymentManifestSHA256,
  'TRACKED_START_PINS_CHANGED');
  await assertAdapter(plan,close.retainedBundleSHA256);
  const timeoutMs=censusTimeLeft(plan.deadline,Date.now);
  require(timeoutMs>0,'TRACKED_START_PROOF_EXPIRED');
  require(readTrackedStartupProcesses({timeoutMs}).length===0,'TRACKED_START_COMPETING_PROCESS');
  await writeOnce(path.join(root,'start-intent.json'),{launchSHA256,closeBindingSHA256,sessionId:plan.sessionId,
    previousMainPid:close.priorMainPid,previousMainGeneration:close.priorMainCreationTime});
  const env=trackedOwnerHostEnv(process.env,plan.runtimeWorkspace,{launchFile,launchSHA256,
    patched:plan.schema==='tracked-owner-patched-launch/1',update:plan.schema===updateSchema});
  const observeHost=await launchObservedHost(plan.exe,path.join(root,'host-start.log'),plan.deadline,env,async()=>{
    await assertAdapter(plan,close.retainedBundleSHA256);
    await assertReceiptPathsAbsent(receipts,lockNames);
    require(digest(await observe(path.join(stock,'Vortex.exe'),512*1024*1024))===stockExeSHA256
      && digest(await observe(path.join(stock,'resources','app.asar'),512*1024*1024))===stockAppAsarSHA256
      && digest(await observe(plan.exe,512*1024*1024))===plan.exeSHA256
      && digest(await observe(path.join(plan.resources,'app.asar'),512*1024*1024))===plan.appAsarSHA256
      && digest(await observe(path.join(plan.game,'vortex.deployment.json'),16*1024*1024))===plan.deploymentManifestSHA256,
    'TRACKED_START_PINS_CHANGED');
  },()=>assertReceiptPathsAbsent(receipts,lockNames),undefined,plan.appVersion==='2.12.0');
  const result={launchSHA256,sessionId:plan.sessionId,...observeHost,closeBindingSHA256,stockExeSHA256,stockAppAsarSHA256,
    retainedBundleSHA256:close.retainedBundleSHA256};
  await writeOnce(path.join(root,'start-observed.json'),result);
  return result;
}

// Presence is sufficient to stop a launch. Empty, partial and untrusted
// receipts cannot prove that a previous process did or did not run.
const stockArtifacts=[
  'stock-start-intent.json','stock-start.log','stock-start-spawned.json','stock-start-observed.json','stock-start-late.json',
  'stock-recovery-review.json','stock-recovery-intent.json','stock-recovery.log','stock-recovery-observed.json',
  'PERSISTED-READBACK.json','PROTECTED-DEPLOYMENT-READBACK.json',
];
export async function inspectStockJournal(restore) {
  const stat=await fs.lstat(restore);
  require(stat.isDirectory() && !stat.isSymbolicLink() && same(await fs.realpath(restore),restore),
    'TRACKED_STOCK_JOURNAL_PATH');
  const artifacts=[];
  for(const name of stockArtifacts){
    try { await fs.lstat(path.join(restore,name)); artifacts.push(name); }
    catch(error){ if(error.code!=='ENOENT')throw error; }
  }
  const originalIntentWithoutObservation=artifacts.includes('stock-start-intent.json')
    && !artifacts.includes('stock-start-observed.json');
  const phase=artifacts.some(name=>name.startsWith('stock-recovery'))?'recovery_evidence'
    :artifacts.includes('stock-start-late.json')?
      (artifacts.includes('stock-start-observed.json')?'conflicting_observations':'late_evidence')
    :artifacts.includes('stock-start-observed.json')?'observation_present'
    :originalIntentWithoutObservation?'intent_without_observation'
    :artifacts.length?'orphan_evidence':'no_evidence';
  return {phase,artifacts,originalIntentWithoutObservation,launchAuthorized:false};
}

export async function assertFreshStockStart(restore) {
  const report=await inspectStockJournal(restore);
  require(!report.artifacts.length,'TRACKED_STOCK_RECONCILE_'+report.phase.toUpperCase());
}

export async function checkPendingStockStart(restore,intentSHA256,log) {
  const {artifacts}=await inspectStockJournal(restore);
  require(artifacts.length===2 && artifacts.includes('stock-start.log')
    && artifacts.includes('stock-start-intent.json'),'TRACKED_STOCK_RECONCILE_PENDING');
  await boundJSON(path.join(restore,'stock-start-intent.json'),intentSHA256);
  const [opened,current]=await Promise.all([
    log.stat({bigint:true}),fs.lstat(path.join(restore,'stock-start.log'),{bigint:true}),
  ]);
  require([opened,current].every(stat=>stat.isFile() && !stat.isSymbolicLink()
    && stat.size===0n && stat.nlink===1n)
    && ['dev','ino','birthtimeNs'].every(key=>opened[key]===current[key]),
    'TRACKED_STOCK_LOG_CHANGED');
}

export async function readLateStockInputs(restore,spawnSHA256){
  const {artifacts}=await inspectStockJournal(restore);
  require(isDeepStrictEqual(artifacts,['stock-start-intent.json','stock-start.log','stock-start-spawned.json']),
    'TRACKED_STOCK_LATE_ARTIFACTS');
  const log=await fs.lstat(path.join(restore,'stock-start.log'));
  require(log.isFile() && log.nlink===1 && !log.isSymbolicLink(),'TRACKED_STOCK_LOG_CHANGED');
  const spawn=await boundJSON(path.join(restore,'stock-start-spawned.json'),spawnSHA256);
  const intent=await boundJSON(path.join(restore,'stock-start-intent.json'),spawn.intentSHA256);
  require(Number.isSafeInteger(intent.deadline) && Date.now()>=intent.deadline,'TRACKED_STOCK_LATE_PENDING');
  return {intent,spawn,intentSHA256:spawn.intentSHA256,spawnSHA256};
}

async function verifyRestore(launchFile,launchSHA256,closeBindingSHA256,{launchStock=false,inspectOnly=false,lateSHA}={}) {
  const {plan,root,stock,receipts}=await readLaunch(launchFile,launchSHA256,closeBindingSHA256);
  const restore=path.join(root,'restore');
  const binding=await boundJSON(path.join(restore,'close-binding.json'),closeBindingSHA256);
  if(inspectOnly){
    require(binding.sessionId===plan.sessionId && binding.launchSHA256===launchSHA256
      && binding.role==='candidate-to-stock','TRACKED_START_RESTORE_SCOPE');
    return inspectStockJournal(restore);
  }
  if(lateSHA!==undefined)require(plan.appVersion==='2.12.0' && !launchStock,'TRACKED_STOCK_LATE_SCOPE');
  const late=lateSHA===undefined?null:await readLateStockInputs(restore,lateSHA);
  if(!late)await assertFreshStockStart(restore);
  const lock=path.join(receipts,'mutation.lock');
  const dialogLock=path.join(receipts,'native-dialog-control','mutation.lock');
  const [started,window,ownedLock,ownedDialogLock]=await Promise.all([
    boundJSON(path.join(root,'start-observed.json'),binding.startSHA256),
    boundJSON(path.join(root,'window-dispatched.json'),binding.windowSHA256),
    boundJSON(lock,binding.lockSHA256),
    boundJSON(dialogLock,binding.dialogLockSHA256),
  ]);
  const isOwnLock=(entry,lane)=>exact(entry,['schema','launchSHA256','sessionId','ledger','lane'])
    && entry.schema==='tracked-owner-window-lock/1' && entry.lane===lane
    && entry.launchSHA256===launchSHA256 && entry.sessionId===plan.sessionId && same(entry.ledger,root);
  require(started.launchSHA256===launchSHA256 && started.sessionId===plan.sessionId
    && pid(started.mainPid) && generation(started.mainGeneration)
    && isTrackedOwnerRuntime(plan,started)
    && window.schema==='tracked-owner-window-dispatched/1' && window.persistenceVerified===false
    && window.launchSHA256===launchSHA256 && window.sessionId===plan.sessionId
    && same(window.retainedMutationLock,lock) && same(window.retainedDialogLock,dialogLock)
    && Array.isArray(window.results) && window.results.length===plan.rows.length
    && window.results.every((row,index)=>row.fileId===plan.rows[index].selection.nexusFileId
      && typeof row.operationId==='string' && /^op_[a-f0-9]{32}$/.test(row.operationId)
      && row.terminal?.phase==='released'
      && row.terminal.operationId===row.operationId && sha(row.terminal.registrationReceiptSHA256))
    && new Set(window.results.map(row=>row.operationId)).size===window.results.length
    && isOwnLock(ownedLock,'ordinary') && isOwnLock(ownedDialogLock,'native-dialog'),
  'TRACKED_START_RESTORE_SCOPE');
  const {result:close,review}=await readClose(restore,binding,{
    ...lifecyclePlan(plan,launchSHA256,'candidate-to-stock',root),
    startSHA256:binding.startSHA256,priorMainPid:started.mainPid,priorMainGeneration:started.mainGeneration,
    priorExeSHA256:plan.exeSHA256,priorAppAsarSHA256:plan.appAsarSHA256,
  },{historical:!!late});
  require(review.trackedOwnerStartSHA256===binding.startSHA256
    && review.trackedOwnerWindowDispatchedSHA256===binding.windowSHA256,'TRACKED_START_RESTORE_SCOPE');
  const intent=await boundJSON(path.join(root,'window-intent.json'),review.trackedOwnerWindowIntentSHA256);
  require(intent.schema==='tracked-owner-window-intent/1' && intent.sessionId===plan.sessionId
    && intent.launchSHA256===launchSHA256 && intent.startSHA256===binding.startSHA256
    && same(intent.ordinaryLock,lock) && same(intent.dialogLock,dialogLock),'TRACKED_START_RESTORE_SCOPE');
  require(close.retainedBundleSHA256===started.retainedBundleSHA256,'TRACKED_START_ADAPTER_CHANGED');
  const stockExecutable=path.join(stock,'Vortex.exe');
  const sample=()=>lateHostIdentity(readTrackedStockHost(),stockExecutable);
  const first=late?sample():null;
  const assertStockFiles=async()=>{
    await assertAdapter(plan,close.retainedBundleSHA256);
    require(digest(await observe(stockExecutable,512*1024*1024))===started.stockExeSHA256
      && digest(await observe(path.join(stock,'resources','app.asar'),512*1024*1024))===started.stockAppAsarSHA256
      && digest(await observe(path.join(plan.game,'vortex.deployment.json'),16*1024*1024))===plan.deploymentManifestSHA256,
    'TRACKED_START_RESTORE_PINS_CHANGED');
  };
  await assertStockFiles();
  require(review.trackedOwnerOrdinaryLockSHA256===binding.lockSHA256
    && review.trackedOwnerDialogLockSHA256===binding.dialogLockSHA256
    && [review.trackedOwnerOrdinaryLockGeneration,review.trackedOwnerDialogLockGeneration]
      .every(value=>typeof value==='string' && /^\d+:\d+:\d+:\d+$/.test(value)),
  'TRACKED_START_RESTORE_SCOPE');
  if(!late)require(readTrackedStartupProcesses().length===0,'TRACKED_START_COMPETING_PROCESS');
  const assertRestoreLocks=async()=>{
    await assertReceiptPathsAbsent(receipts,['unresolved.json','native-dialog-control/unresolved.json']);
    await Promise.all([boundJSON(lock,binding.lockSHA256,16384,review.trackedOwnerOrdinaryLockGeneration),
      boundJSON(dialogLock,binding.dialogLockSHA256,16384,review.trackedOwnerDialogLockGeneration)]);
  };
  await assertRestoreLocks();
  const result={schema:'tracked-owner-restore-observation/1',launchSHA256,sessionId:plan.sessionId,
    previousMainPid:close.priorMainPid,previousMainGeneration:close.priorMainCreationTime,
    observedAtUTC:late?late.intent.observedAtUTC:new Date().toISOString(),heldLockSHA256:binding.lockSHA256,
    heldDialogLockSHA256:binding.dialogLockSHA256,stockExecutable,
    persistenceVerified:false,approved:false};
  if(late){
    const {intent,intentSHA256,spawnSHA256}=late;
    require(isDeepStrictEqual(intent,{...result,closeBindingSHA256,deadline:intent.deadline})
      && isDeepStrictEqual(first,sample()),'TRACKED_STOCK_LATE_DRIFT');
    const proof={...intent,schema:'tracked-owner-stock-start-late/1',intentSHA256,spawnSHA256,
      lateObservation:true,lateObservedAtUTC:new Date().toISOString(),...first};
    checkLateStock({...late,stock:proof,close,review});
    await assertRestoreLocks();
    require(isDeepStrictEqual(late,await readLateStockInputs(restore,lateSHA)),'TRACKED_STOCK_LATE_DRIFT');
    await writeOnce(path.join(restore,'stock-start-late.json'),proof);
    require((await inspectStockJournal(restore)).phase==='late_evidence','TRACKED_STOCK_LATE_DRIFT');
    return proof;
  }
  await assertFreshStockStart(restore);
  if(!launchStock)return result;
  const deadline=Math.min(Date.now()+30000,Date.parse(close.observedAtUTC)+120000,Date.parse(review.expiresAtUTC));
  require(Date.now()<deadline,'TRACKED_START_STOCK_PROOF_EXPIRED');
  const pending={...result,closeBindingSHA256,deadline};
  const intentSHA256=digest(JSON.stringify(pending)+'\n');
  await writeOnce(path.join(restore,'stock-start-intent.json'),pending);
  const env=trackedOwnerHostEnv(process.env,plan.runtimeWorkspace);
  const observeHost=await launchObservedHost(result.stockExecutable,path.join(restore,'stock-start.log'),deadline,env,async()=>{
    await assertRestoreLocks();
    await assertStockFiles();
  },async log=>{
    await assertRestoreLocks();
    await checkPendingStockStart(restore,intentSHA256,log);
  },async childPid=>{
    await writeOnce(path.join(restore,'stock-start-spawned.json'),{
      schema:'tracked-owner-stock-spawn/1',sessionId:plan.sessionId,intentSHA256,
      childPid,spawnedAtUTC:new Date().toISOString(),
    });
  });
  const startedStock={...result,schema:'tracked-owner-stock-start-observed/1',closeBindingSHA256,...observeHost};
  await writeOnce(path.join(restore,'stock-start-observed.json'),startedStock);
  return startedStock;
}

async function startCLI() {
  try {
    const [mode,file,launchSHA,closeSHA,...extra]=process.argv.slice(2);
    const late=mode==='--observe-stock-late';
    require(late?extra.length===1 && sha(extra[0])
      :['--apply','--inspect-restore','--verify-restore','--restore-stock'].includes(mode) && !extra.length,
      'Usage: tracked-owner-start.mjs --apply|--inspect-restore|--verify-restore|--restore-stock|--observe-stock-late ABSOLUTE_LAUNCH_PLAN LAUNCH_SHA256 CLOSE_BINDING_SHA256 [SPAWN_SHA256]');
    console.log(JSON.stringify(await (mode==='--apply'?start(file,launchSHA,closeSHA)
      :verifyRestore(file,launchSHA,closeSHA,{launchStock:mode==='--restore-stock',inspectOnly:mode==='--inspect-restore',lateSHA:extra[0]}))));
  } catch(error) { console.error(error.message); process.exitCode=1; }
}

// Update materials import this module through the planner. Let the module
// finish evaluating before the CLI awaits the materials check.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void startCLI();
