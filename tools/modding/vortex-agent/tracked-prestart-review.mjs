// Compare retained evidence only. A matching later stock snapshot cannot
// supply the missing DuckDB marker or authorize either launch.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {pathToFileURL} from 'node:url';
import hosts from './official-vortex-hosts.cjs';
import {ownerKey,reviewContext,safeComponent} from './owner-context.mjs';
import {parseStrictJSON} from './strict-json.cjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {checkOwnerEvidencePlan,checkUpdateBaseline,inspectObservation} from './tracked-owner-persisted-readback.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {matchUpdateReview} from './tracked-update-materials.mjs';
import {inputLoaderProjection,reviewedOwnerFiles} from './tracked-native-payload.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_PRESTART_'+code);};
const sha=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const parse=bytes=>parseStrictJSON(bytes,{maxBytes:64*1024*1024,maxTokens:2000000});
const positive=n=>Number.isSafeInteger(n) && n>0;
const unique=(rows,key)=>new Set(rows.map(key)).size===rows.length;
const toNs=ms=>BigInt(ms)*1000000n;
const stock=hosts.officialLocalInstallHost('2.12.0');

export const updateReviewLimit=48*1024**2;

// The launch binds the strict JSON value, while the evidence reader observes
// the bytes and generation of the original file across all other reads.
export function verifyRetainedUpdateReview(plan,bytes){
  const review=parseStrictJSON(bytes,{maxBytes:updateReviewLimit,maxTokens:2000000,maxDepth:64});
  if(digest(review)!==plan.updateReviewSHA256)throw Error('TRACKED_UPDATE_REVIEW');
  matchUpdateReview(plan,review);
}

// Stock close records use 3–7 fractional digits. Keep the sub-millisecond
// part when comparing events with other records and Windows FILETIME.
export function retainedUtcNs(value,code='TRACKED_PRESTART_TIME'){
  if(typeof value!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,7}Z$/.test(value))throw Error(code);
  const ms=Date.parse(value);
  if(!Number.isFinite(ms) || new Date(ms).toISOString().slice(0,23)!==value.slice(0,23))throw Error(code);
  return toNs(ms)+BigInt(value.slice(23,-1).padEnd(6,'0'));
}

// Validate the historical request and its managed tree, without granting
// admission to the historical renderer on the currently installed host.
export function validRetainedMember({requestSHA256,...row}){
  const {files,format,selection,archiveSHA256,archiveGenerationSHA256}=row;
  const {fileName,ownerId,downloadId,md5,version,size}=selection;
  const extension=format==='rar5'?'.rar':format==='zip'?'.zip':null;
  if(!(sha(archiveSHA256) && sha(archiveGenerationSHA256) && digest(row)===requestSHA256
    && positive(size) && size<=256*1024**2 && typeof version==='string' && version.length>0
    && version.length<=80 && version.trim()===version && !/\p{C}/u.test(version)
    && safeComponent(fileName) && safeComponent(ownerId) && !/.installing$/i.test(ownerId)
    && path.win32.extname(fileName).toLowerCase()===extension
    && path.win32.parse(fileName).name===ownerId && typeof downloadId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(downloadId)
    && typeof md5==='string' && /^[a-f0-9]{32}$/.test(md5)))return false;
  try{
    // The projected Input Loader launch already excludes two generated caches.
    if(!inputLoaderProjection('2.12.0',row))reviewedOwnerFiles(row,files);
    return true;
  }catch{return false;}
}

function unclaimed(state,selection){
  const {ownerId,downloadId,nexusModId,nexusFileId,md5}=selection;
  const key=ownerKey(ownerId);
  // Match refreshMods' wildcard before "installing", including inactive profiles.
  const claims=value=>ownerKey(value.replace(/.installing$/i,''))===key;
  return !state.raw.mods.some(m=>m.archiveId===downloadId || claims(m.id) || claims(m.installationPath)
    || m.attributes.fileMD5?.toLowerCase()===md5
    || Number(m.attributes.modId)===nexusModId && Number(m.attributes.fileId)===nexusFileId)
    && !state.raw.profiles.some(p=>Object.keys(p.modState).some(claims));
}

// Only the abandoned directory is expected to stop at the two close records.
// The separate later window can already have its own effects and receipts.
async function census(root,restore=false){
  const stat=await fs.lstat(root,{bigint:true});
  check(stat.isDirectory() && !stat.isSymbolicLink() && stat.ino>0n
    && path.relative(root,await fs.realpath(root))==='','DIRECTORY');
  const result=[stat.dev,stat.ino,stat.birthtimeNs,stat.ctimeNs];
  const allowed=restore?['archive-owned-locks.ps1','read-state.mjs']:[
    'LAUNCH.json','UPDATE-REVIEW.json','baseline.json','before-native.json','ROOT-RESTART-REVIEW.json',
    'RESTART-CLOSE-INTENT.json','RESTART-CLOSE-DISPATCH.json','close.ps1','read-state.mjs',
    'LAUNCH-CHECK.json','PACKAGES.json','PAYLOAD.json','PINS.json','PROTECTED-DEPLOY-BASELINE.json',
    'apply-window.ps1','restore-window.ps1','prepare-restore-close.py','verify-deployment.py',
    'tracked-owner-close-readiness.mjs','tracked-owner-start.mjs','tracked-owner-window.mjs',
  ];
  const entries=await fs.readdir(root,{withFileTypes:true});
  for(const entry of entries){
    if(!restore && entry.isDirectory() && entry.name==='restore'){
      result.push(await census(path.join(root,'restore'),true));
    }else check(entry.isFile() && (allowed.includes(entry.name)
      || (!restore && /^(?:check-[a-z]+|tracked-[a-z]+-212)\.mjs$/.test(entry.name))),'EXTRA_EVIDENCE');
  }
  return [...result,entries.map(e=>e.name).sort()];
}

export async function inspectTrackedPrestartReview({intent,hold,holdSHA256,recovered,recoveredSHA256,nextReview,nextReviewSHA256}){
  check([holdSHA256,recoveredSHA256,nextReviewSHA256].every(sha)
    && path.basename(intent)==='RESTART-CLOSE-INTENT.json' && path.basename(nextReview)==='ROOT-RESTART-REVIEW.json','INPUT');
  const seen=[];
  const missing=file=>fs.lstat(file).then(()=>false,error=>error.code==='ENOENT');
  async function read(file,pin,raw=false){
    check(sha(pin),'PIN');
    const data=await observeOrdinary(file,64*1024*1024);
    check(data.sha256===pin,'PIN');
    seen.push({file,pin,generation:data.generation});
    if(!raw)return parse(data.buffer);
  }
  const h=await read(hold,holdSHA256);
  check(h.cleanAppEnd===true && h.duckDBMarkerMissing===true && h.closeAccepted===false
    && h.dispatchToCandidate===false && sha(h.logSHA),'HOLD');
  const i=await read(intent,h.intent);
  const root=path.dirname(intent),first=await census(root);
  const dispatch=await read(path.join(root,'RESTART-CLOSE-DISPATCH.json'),h.dispatch);
  const posted=retainedUtcNs(dispatch.atUTC);
  check(i.schema==='vortex-private-driver-restart-close-intent/1' && i.mode==='reviewed-native-normal-close'
    && i.priorMainPid===h.closedPID && i.hostExeSHA256===stock.provenance.vortexExeSha256
    && i.hostAsarSHA256===stock.appAsarSha256 && positive(i.logOffset) && /^[a-f0-9]{64}$/i.test(i.logPrefixTailSHA256)
    && Array.isArray(i.windows) && i.windows.length<=128 && i.windows.every(positive)
    && new Set(i.windows).size===i.windows.length && positive(dispatch.posted) && dispatch.posted<=i.windows.length
    && dispatch.forceUsed===false && retainedUtcNs(i.atUTC)<=posted,'CLOSE');

  async function window(file,pin){
    const r=await read(file,pin),dir=path.dirname(file);
    const sibling=(name,sha256,raw)=>read(path.join(dir,name),sha256,raw);
    const launch=await sibling('LAUNCH.json',r.trackedOwnerLaunchSHA256);
    checkOwnerEvidencePlan(launch,'TRACKED_PRESTART_REVIEW');
    const {sessionId,deadline,rows,preflightSHA256,...plan}=launch;
    const update=plan.schema===updateSchema,reviewFile=path.join(dir,'UPDATE-REVIEW.json');
    if(update){
      const data=await observeOrdinary(reviewFile,updateReviewLimit);
      verifyRetainedUpdateReview(launch,data.buffer);
      seen.push({file:reviewFile,pin:data.sha256,generation:data.generation});
    }else{
      check(await missing(reviewFile),'EXTRA_EVIDENCE');
      seen.push({file:reviewFile,absent:true});
    }
    const {observedAtUTC,...observation}=await sibling('baseline.json',preflightSHA256);
    const native=await sibling('before-native.json',r.beforeNativeSHA256);
    await sibling('close.ps1',r.hostSHA256,true);
    await sibling('read-state.mjs',r.queueReaderSHA256,true);
    const {main,context,manifest,bundle,stateSHA}=native;
    const {gameId,profileId}=plan;
    const observed=retainedUtcNs(observedAtUTC),issued=retainedUtcNs(r.issuedAtUTC),expires=retainedUtcNs(r.expiresAtUTC);
    check(r.schema==='vortex-private-driver-restart-close-review/1' && r.trackedOwnerRole==='stock-to-candidate'
      && r.nativeCloseApproved===true && r.exclusiveWindowConfirmed===true && r.restartOnly===true
      && r.updaterUpgradeAuthorized===false && r.trackedOwnerLedger===path.resolve(dir)
      && r.runtimeWorkspace.replaceAll('/','\\')===plan.runtimeWorkspace
      && typeof sessionId==='string' && /^[a-f0-9]{32}$/.test(sessionId) && r.trackedOwnerSessionId===sessionId
      && plan.approved===true && plan.exclusiveWindow===true && plan.appVersion==='2.12.0'
      && gameId==='cyberpunk2077' && plan.exeSHA256===i.hostExeSHA256 && sha(plan.appAsarSHA256)
      && Array.isArray(rows) && rows.length>=1 && rows.length<=8,'REVIEW');
    check(main.role==='main' && main.name==='Vortex.exe' && positive(main.pid)
      && typeof main.exe==='string' && /^[A-Z]:[\\/]/i.test(main.exe) && main.exe.slice(3).split(/[\\/]/).every(safeComponent)
      && path.win32.basename(main.exe).toLowerCase()==='vortex.exe'
      && typeof main.generation==='string' && /^[1-9]\d{16,18}$/.test(main.generation)
      && same(r.close,{mode:i.mode,priorMainPid:main.pid,priorMainCreationTime:main.generation})
      && sha(bundle) && bundle===r.retainedBundleSHA256 && bundle===i.retainedBundleSHA256,'HOST');
    const started=(BigInt(main.generation)-116444736000000000n)*100n;
    check(started<=observed && observed<=issued && issued<=toNs(Date.now()) && positive(deadline)
      && toNs(deadline)>issued && toNs(deadline)-issued<=toNs(120000) && expires>issued && expires-issued<=toNs(1800000),'TIME');
    const {baseline,planned}=observation;
    reviewContext(context,'TRACKED_PRESTART_CONTEXT');
    const {state,profiles,mods,downloads}=inspectObservation(baseline,profileId);
    if(update)checkUpdateBaseline(launch,baseline);
    const active=profiles.get(profileId).modState;
    check(same(context,{gameId,profileId,gamePath:plan.game,downloadPath:plan.downloads,
      stagingPath:plan.stage,filesystemIds:plan.filesystemIds}) && same(native.scope,{gameId,profileId})
      && observation.schema==='tracked-side-by-side-window-observation/1' && observation.autoDeploy===false
      && observation.activeCollection===false && same(observation.context,context) && same(baseline.context,context)
      && sha(manifest) && [plan,observation,baseline].every(x=>x.deploymentManifestSHA256===manifest)
      && stateSHA===observation.protectedStateSHA256 && stateSHA===baseline.stateSHA256
      && ['deploy','install','enable','start','minimized'].every(k=>typeof state.automation[k]==='boolean')
      && state.raw.gameDownloads>=rows.length && state.raw.gameDownloads<=downloads.size && mods.size>0
      && state.raw.profiles.every(p=>Object.values(p.modState).every(flag=>typeof flag?.enabled==='boolean'))
      && state.raw.mods.every(m=>typeof m.state==='string' && m.state!=='installing'
        && typeof m.installationPath==='string' && m.attributes && typeof m.attributes==='object'
        && !Array.isArray(m.attributes) && (m.attributes.fileMD5===undefined || typeof m.attributes.fileMD5==='string')
        && m.enabled===(active[m.id]?.enabled===true) && Array.isArray(m.rules)
        && Array.isArray(m.fileOverrides) && digest(m.fileOverrides)===m.fileOverridesSHA256)
      && state.raw.downloads.every(d=>['finished','failed','paused','redirect'].includes(d.state)
        && d.recordKeys.includes('state') && same(d.recordKeys,[...d.recordKeys].sort()))
      && Array.isArray(planned) && planned.length===rows.length,'BASELINE');
    const members=rows.map(({requestSHA256,...row},index)=>{
      const {installTime,...selection}=row.selection,p=planned[index];
      // The update request instead binds the whole review, baseline and
      // deployment. Its exact row has already been reconstructed above.
      if(!update)check(validRetainedMember(rows[index]),'MEMBER');
      const source=downloads.get(selection.downloadId);
      const installed=retainedUtcNs(installTime);
      check(installed>=observed && installed<=issued
        && source?.state==='finished' && !source.recordKeys.includes('installed')
        && ['game','size','localPath'].every(k=>source.recordKeys.includes(k))
        && unclaimed(state,selection)
        && selection.profileId===profileId && selection.ownerId===p.ownerId && selection.downloadId===p.downloadId
        && selection.fileName===p.archiveName && selection.size===p.archiveBytes && positive(p.archiveBytes)
        && sha(p.archiveSHA256) && sha(p.archiveGenerationSHA256) && positive(p.nexusFileId) && positive(p.nexusModId)
        && selection.nexusFileId===p.nexusFileId && selection.nexusModId===p.nexusModId
        && p.archiveSHA256===row.archiveSHA256 && p.archiveGenerationSHA256===row.archiveGenerationSHA256
        && p.expectedEnabled===false && p.occupied===false,'MEMBER');
      return {...row,selection};
    });
    check([m=>m.selection.downloadId,m=>m.selection.nexusFileId,m=>ownerKey(m.selection.ownerId),
      m=>m.archiveSHA256,m=>m.archiveGenerationSHA256,m=>m.selection.md5].every(key=>unique(members,key)),'DUPLICATE');
    return {r,main,sessionId,started,observed,issued,expires,deadline,plan,members,observation};
  }
  const prior=await window(path.join(root,'ROOT-RESTART-REVIEW.json'),i.rootReviewSHA256);
  check(prior.sessionId===h.session && prior.issued<=retainedUtcNs(i.atUTC) && posted<toNs(prior.deadline) && posted<prior.expires
    && ['beforeNativeSHA256','hostSHA256','queueReaderSHA256'].every(k=>prior.r[k]===i[k])
    && prior.main.pid===i.priorMainPid && prior.main.generation===i.priorMainCreationTime,'BINDING');
  const next=await window(nextReview,nextReviewSHA256);
  check(prior.sessionId!==next.sessionId && prior.r.trackedOwnerLedger!==next.r.trackedOwnerLedger,'REUSED_SESSION');
  check(next.started>posted && next.main.exe===prior.main.exe,'STALE_HOST');
  check(same(prior.observation,next.observation) && same(prior.plan,next.plan) && same(prior.members,next.members),'DRIFT');
  const envelope=await read(recovered,recoveredSHA256);
  // The legacy stock envelope has no timestamp. Its file time can reject a
  // stale copy, but the independent later native snapshot must still match.
  const stat=await fs.lstat(recovered,{bigint:true});
  check([stat.dev,stat.ino,stat.birthtimeNs,stat.ctimeNs].join(':')===seen.at(-1).generation
    && stat.mtimeNs>=next.started && stat.mtimeNs<=next.observed && same(Object.keys(envelope),['content'])
    && Array.isArray(envelope.content) && envelope.content.length===1 && envelope.content[0].type==='text'
    && typeof envelope.content[0].text==='string','STOCK_CAPTURE');
  const state=parse(Buffer.from(envelope.content[0].text));
  check(same(state,prior.observation.baseline.state) && digest(state)===prior.observation.protectedStateSHA256,'STOCK_DRIFT');
  for(const {file,pin,generation,absent} of seen){
    if(absent){
      check(await missing(file),'CHANGED');
      continue;
    }
    const end=await observeOrdinary(file,64*1024*1024);
    check(end.sha256===pin && end.generation===generation,'CHANGED');
  }
  check(same(first,await census(root)),'CHANGED');
  return {schema:'tracked-owner-prestart-review/1',status:'evidence_only',holdSHA256,recoveredSHA256,nextReviewSHA256,
    sessionId:prior.sessionId,nextSessionId:next.sessionId,stockStateSHA256:digest(state),planned:prior.members.length,
    stockProjectionMatched:true,priorStartEvidenceObserved:false,duckDBCloseVerified:false,closeAccepted:false,
    diskDeploymentVerified:false,nativeEffects:false,launchAuthorized:false,retryAllowed:false,settlementAllowed:false};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const [mode,intent,hold,holdSHA256,recovered,recoveredSHA256,nextReview,nextReviewSHA256,...extra]=process.argv.slice(2);
    check(mode==='--check' && !extra.length,'INPUT');
    console.log(JSON.stringify(await inspectTrackedPrestartReview({
      intent,hold,holdSHA256,recovered,recoveredSHA256,nextReview,nextReviewSHA256})));
  }catch(error){
    const code=/^TRACKED_(PRESTART|CLOSE|READBACK)_[A-Z_]+$/.test(error?.message)?error.message:'TRACKED_PRESTART_INVALID';
    console.log(JSON.stringify({status:'held',code}));
    process.exitCode=1;
  }
}
