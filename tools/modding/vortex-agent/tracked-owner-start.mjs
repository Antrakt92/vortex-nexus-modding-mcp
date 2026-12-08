import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const require=(condition,code)=>{if(!condition)throw Error(code);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const processes="@(Get-CimInstance Win32_Process -Filter \"Name='Vortex.exe' OR Name='Cyberpunk2077.exe' OR Name='REDprelauncher.exe' OR Name='REDlauncher.exe'\").Count";
const powershell=command=>execFileSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command',command],
  {encoding:'utf8',timeout:8000,windowsHide:true}).trim();

async function observe(file, maxBytes) {
  const stat=await fs.lstat(file,{bigint:true});
  require(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1n
    && path.relative(await fs.realpath(file),file)==='' && stat.size<=BigInt(maxBytes),'TRACKED_START_FILE');
  return fs.readFile(file);
}

async function writeOnce(file,data) {
  const out=await fs.open(file,'wx');
  try { await out.writeFile(JSON.stringify(data)+'\n'); await out.sync(); }
  finally { await out.close(); }
}

async function start(launchFile,launchSHA256,closeSHA256) {
  require(process.platform==='win32' && typeof launchFile==='string' && path.resolve(launchFile)===launchFile
    && sha(launchSHA256) && sha(closeSHA256),'TRACKED_START_INPUT');
  const bytes=await observe(launchFile,2*1024*1024);
  require(digest(bytes)===launchSHA256,'TRACKED_START_PLAN_CHANGED');
  const plan=JSON.parse(bytes);
  require(plan.approved===true && plan.exclusiveWindow===true && plan.schema==='tracked-owner-launch/1'
    && plan.appVersion==='2.11.0' && plan.gameId==='cyberpunk2077'
    && typeof plan.profileId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(plan.profileId)
    && typeof plan.sessionId==='string' && /^[a-f0-9]{32}$/.test(plan.sessionId)
    && Number.isSafeInteger(plan.deadline) && plan.deadline>Date.now() && plan.deadline-Date.now()<=120000,
  'TRACKED_START_NOT_APPROVED');
  const root=path.dirname(launchFile);
  const close=await observe(path.join(root,'close-result.json'),16384);
  require(digest(close)===closeSHA256,'TRACKED_START_CLOSE_CHANGED');
  const closed=JSON.parse(close);
  require(closed.allVortexProcessesExited===true && closed.forceUsed===false
    && closed.mode==='reviewed-native-normal-close' && Number.isSafeInteger(closed.priorMainPid)
    && Date.parse(closed.observedAtUTC)<=Date.now() && Date.parse(closed.observedAtUTC)>=Date.now()-600000,
  'TRACKED_START_CLOSE_UNVERIFIED');
  const ordinaryData=path.join(process.env.APPDATA,'Vortex');
  require(typeof plan.exe==='string' && plan.exe.toLowerCase()!==path.join(process.env.ProgramFiles,'Vortex','Vortex.exe').toLowerCase()
    && path.relative(plan.resources,path.join(path.dirname(plan.exe),'resources'))===''
    && path.relative(plan.userData,ordinaryData)==='' && path.relative(await fs.realpath(ordinaryData),ordinaryData)==='',
  'TRACKED_START_SCOPE');
  require(typeof plan.runtimeWorkspace==='string' && path.resolve(plan.runtimeWorkspace)===plan.runtimeWorkspace,
    'TRACKED_START_WORKSPACE');
  const receipts=path.join(plan.runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  require(path.relative(await fs.realpath(receipts),receipts)==='','TRACKED_START_RECEIPTS_PATH');
  for(const name of ['unresolved.json','mutation.lock','native-dialog-control/unresolved.json','native-dialog-control/mutation.lock']){
    require(!await fs.lstat(path.join(receipts,name)).then(()=>true,error=>{
      if(error.code==='ENOENT')return false;
      throw error;
    }),'TRACKED_START_UNRECONCILED');
  }
  require(digest(await observe(plan.exe,512*1024*1024))===plan.exeSHA256
    && digest(await observe(path.join(plan.resources,'app.asar'),512*1024*1024))===plan.appAsarSHA256
    && digest(await observe(path.join(plan.game,'vortex.deployment.json'),16*1024*1024))===plan.deploymentManifestSHA256,
  'TRACKED_START_PINS_CHANGED');
  require(powershell(processes)==='0','TRACKED_START_COMPETING_PROCESS');
  await writeOnce(path.join(root,'start-intent.json'),{launchSHA256,closeSHA256,sessionId:plan.sessionId});
  const env={...process.env,NEXUS_WORKSPACE:plan.runtimeWorkspace,NEXUS_VORTEX_TRACKED_OWNER_PLAN:launchFile,
    NEXUS_VORTEX_TRACKED_OWNER_PLAN_SHA256:launchSHA256,VORTEX_ENABLE_LOGGING:'1'};
  for(const key of ['VORTEX_E2E','VORTEX_E2E_HEADLESS','VORTEX_AGENT_NATIVE_FIXTURE','ELECTRON_RUN_AS_NODE',
    'ELECTRON_USERDATA','ELECTRON_APPDATA','NEXUS_VORTEX_REGISTRATION_PERSISTENCE']) delete env[key];
  require(powershell(processes)==='0'&&Date.now()<plan.deadline,'TRACKED_START_COMPETING_PROCESS');
  const log=await fs.open(path.join(root,'host-start.log'),'wx');
  const child=spawn(plan.exe,['--start-minimized'],{env,detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});
  const started=new Promise((resolve,reject)=>{
    child.once('spawn',resolve);
    child.once('error',reject);
  });
  started.catch(()=>{});
  await log.close();
  await started;
  const check=`$p=Get-Process -Id ${child.pid} -ErrorAction Stop; ConvertTo-Json -Compress -InputObject @{generation=$p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString();path=$p.Path}`;
  let observed;
  try {
    while(!observed && Date.now()<plan.deadline){
      try { observed=JSON.parse(powershell(check)); }
      catch { await delay(50); }
    }
    require(observed && path.relative(observed.path,plan.exe)==='' && /^\d{17,20}$/.test(observed.generation),
      'TRACKED_START_IDENTITY_UNPROVEN');
    const result={launchSHA256,sessionId:plan.sessionId,mainPid:child.pid,mainGeneration:observed.generation};
    await writeOnce(path.join(root,'start-observed.json'),result);
    return result;
  } finally { child.unref(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode,file,launchSHA,closeSHA,...extra]=process.argv.slice(2);
    require(mode==='--apply' && !extra.length,'Usage: tracked-owner-start.mjs --apply ABSOLUTE_LAUNCH_PLAN LAUNCH_SHA256 CLOSE_SHA256');
    console.log(JSON.stringify(await start(file,launchSHA,closeSHA)));
  } catch(error) { console.error(error.message); process.exitCode=1; }
}
