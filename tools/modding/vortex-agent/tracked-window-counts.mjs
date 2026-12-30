// Read-only consistency check for complete 2.12 windows. Read only fixed
// sibling paths. Host health, lock archival and completion stay with the caller.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {inspectTrackedArchiveLedger,inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {checkLateStock} from './tracked-stock-late.mjs';
import {inspectStockJournal,parseTrackedStartupCensus,validateTrackedOwnerClose} from './tracked-owner-start.mjs';
import {ownerKey,reviewContext,safeComponent} from './owner-context.mjs';
import {retainedUtcNs,validRetainedMember} from './tracked-prestart-review.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {inspectEnrichedRegistrationPair,updateOwnerRecordSHA256} from './tracked-owner-persisted-readback.mjs';
import {initialCacheHostBinding,inspectInitialCacheRegistrationPair} from './tracked-metadata-review.mjs';
import hosts from './official-vortex-hosts.cjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_COUNTS_'+code);};
const sha=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const maxBytes=2*1024*1024;
const official=hosts.officialLocalInstallHost('2.12.0');
const filetimeMs=value=>Number(BigInt(value)/10000n)-11644473600000;
const filetimeNs=value=>(BigInt(value)-116444736000000000n)*100n;
const utcNs=value=>retainedUtcNs(value,'TRACKED_COUNTS_TIME');

function durations(...times){
  const names=['stockClose','stockClosedToWindowIntent','windowIntentToCandidateCloseIntent','candidateClose'];
  const result={};
  let previous;
  for(const [i,time] of times.entries()){
    if(time===undefined)continue;
    const ns=utcNs(time);
    check(previous===undefined || ns>=previous,'TIME');
    if(i>0 && times[i-1]!==undefined)result[names[i-1]]=Number((ns-previous)/1000000n);
    previous=ns;
  }
  return result;
}

function checkProcess(main,exe,pid,generation){
  parseTrackedStartupCensus(JSON.stringify({schema:'tracked-owner-process-census/1',rows:[main]}));
  check(main.role==='main' && main.pid===pid && main.generation===generation && main.exe===exe
    && Date.parse(main.creationCim)===filetimeMs(generation),'PROCESS');
}

export function checkTrackedDeployment(plan,disk,baseline){
  check(disk.schema==='tracked-owner-protected-deployment/1' && disk.profileId===plan.profileId
    && disk.manifestSHA256===plan.deploymentManifestSHA256 && disk.hardlinkIdentityAndBytesMatch===true
    && disk.newOwnersDeployed===false && disk.nativeEffects===false
    && baseline.manifestSHA256===disk.manifestSHA256 && baseline.files
    && typeof baseline.files==='object' && !Array.isArray(baseline.files),'DEPLOYMENT');
  const paths=Object.keys(baseline.files).map(p=>p.replaceAll('\\','/'));
  check(paths.every(p=>p.split('/').every(safeComponent)) && new Set(paths.map(ownerKey)).size===paths.length,
    'DEPLOYMENT_PATHS');
  // Historical ledgers include 64-bit Windows numbers. Require the identity
  // fields, but never use a rounded JSON number to prove hardlink equality.
  const rows=Object.values(baseline.files),newOwners=new Set(plan.rows.map(r=>ownerKey(r.selection.ownerId)));
  check(rows.length>0 && rows.length===disk.files && rows.every(r=>typeof r.owner==='string' && r.owner.length
    && [r.device,r.fileIndex].every(n=>Number.isInteger(n) && n>0)
    && !newOwners.has(ownerKey(r.owner)) && sha(r.sha256) && Number.isSafeInteger(r.bytes) && r.bytes>=0)
    && Number.isSafeInteger(disk.bytes) && rows.reduce((n,r)=>n+r.bytes,0)===disk.bytes,'DEPLOYMENT_TOTALS');
}

function checkSnapshot(plan,snapshot,source,exe,bundle,comparison){
  checkProcess(snapshot.main,exe,source.mainPid,source.mainGeneration);
  check(snapshot.main.creationCim===source.mainCreationCim
    && snapshot.bundle===bundle && snapshot.stateSHA===comparison.afterStateSHA256
    && snapshot.manifest===plan.deploymentManifestSHA256,'SNAPSHOT');
}

export function checkCandidateSnapshot(plan,pre,start){
  check(sha(start.retainedBundleSHA256) && Number.isSafeInteger(pre.snapshot.inventoryCount)
    && pre.snapshot.inventoryCount>=plan.rows.length,'RESTART_DRIFT');
  checkSnapshot(plan,pre.snapshot,start,plan.exe,start.retainedBundleSHA256,pre.comparison);
}

export function checkTrackedSnapshots(plan,pre,post,start,stock){
  check(pre.snapshot.inventoryCount===post.snapshot.inventoryCount
    && pre.comparison.afterStateSHA256===post.comparison.afterStateSHA256,'RESTART_DRIFT');
  checkCandidateSnapshot(plan,pre,start);
  checkSnapshot(plan,post.snapshot,stock,stock.stockExecutable,start.retainedBundleSHA256,post.comparison);
}

export function checkTrackedOrigin(plan,original,post,start){
  const {comparison}=post;
  const {gameId,profileId,game,stage,downloads,filesystemIds}=plan;
  check(same(original.scope,{gameId,profileId}) && same(original.context,post.snapshot.context)
    && original.stateSHA===comparison.beforeStateSHA256 && original.bundle===start.retainedBundleSHA256
    && (plan.schema!==updateSchema || original.stateSHA===plan.updateBaselineSHA256)
    && original.manifest===plan.deploymentManifestSHA256,'BASELINE');
  check(same(reviewContext(post.snapshot.context,'TRACKED_COUNTS_ROOTS'),
    {gameId,profileId,gamePath:game,stagingPath:stage,downloadPath:downloads,filesystemIds}),'ROOTS');
}

function countOwners(plan,held,original,pre,post,start,stock,supplement){
  const {comparison,staging}=post;
  const initial=supplement?.initialCache===true;
  if(!supplement)check(comparison.schema==='tracked-owner-persisted-readback/1'
    && !Object.hasOwn(comparison,'strictReadbackRefused'),'READBACK');
  if(initial){
    const {candidate,stock:restored}=supplement.pair;
    if(stock.lateObservation)check(restored.host?.renderer?.pid===stock.rendererPid
      && restored.host.renderer.generation===stock.rendererGeneration,'INITIAL_RENDERER');
    if(Object.hasOwn(pre,'ownerDigests') || Object.hasOwn(post,'ownerDigests')){
      const mods=new Map(restored.after.state.raw.mods.map(row=>[row.id,row.recordSHA256]));
      const digests=plan.rows.map(row=>mods.get(row.selection.ownerId));
      check(digests.every(sha) && same(pre.ownerDigests,digests) && same(post.ownerDigests,digests),'INITIAL_OWNERS');
    }
    check(same(candidate.host?.main,pre.snapshot.main) && same(restored.host?.main,post.snapshot.main)
      && same(pre.comparison.host,initialCacheHostBinding(candidate.host)),'INITIAL_HOST');
  }
  check(same(initial?{...pre.comparison,host:comparison.host}:pre.comparison,comparison) && same(pre.staging,staging)
    && same(pre.snapshot.context,post.snapshot.context),'RESTART_DRIFT');
  checkTrackedOrigin(plan,original,post,start);
  const supplemental=initial?inspectInitialCacheRegistrationPair(plan,supplement.pair,supplement.window)
    :supplement && inspectEnrichedRegistrationPair(plan,supplement.pair);
  if(supplemental){
    const sample=initial?supplement.pair.stock:supplement.pair.stock.input;
    check(same(comparison,supplemental)
      && same(post.snapshot.context,sample.after.context)
      && post.snapshot.inventoryCount===sample.downloadMarkers.inventoryCount,initial?'INITIAL_CACHE':'ENRICHMENT');
  }
  check(comparison.profileId===plan.profileId && comparison.gameId===plan.gameId
    && comparison.deploymentManifestSHA256===plan.deploymentManifestSHA256
    && sha(comparison.beforeStateSHA256) && sha(comparison.afterStateSHA256)
    && comparison.profilesUnchanged===true && comparison.existingModsAndRulesUnchanged===true
    && comparison.otherDownloadsUnchanged===(!initial)
    && comparison.nativeEffects===false
    && staging.schema==='tracked-owner-staging-readback/1' && staging.stagedPayloadsVerified===true
    && staging.nativeEffects===false,'READBACK');
  checkTrackedSnapshots(plan,pre,post,start,stock);
  const {installed}=comparison,{owners}=staging;
  check([installed,owners,held].every(list=>Array.isArray(list) && list.length===plan.rows.length),'SIZE');
  for(const [i,{selection,files}] of plan.rows.entries()){
    const {ownerId,downloadId,nexusModId,nexusFileId}=selection;
    const expected={ownerId,downloadId,nexusModId,nexusFileId,enabled:false};
    if(plan.schema===updateSchema){
      expected.recordSHA256=supplemental?.installed[i].recordSHA256 ?? updateOwnerRecordSHA256(plan.rows[i]);
    }else if(plan.schema==='tracked-owner-patched-launch/1'){
      check(sha(installed[i]?.recordSHA256),'FINGERPRINT');
      expected.recordSHA256=installed[i].recordSHA256;
    }
    check(same(installed[i],expected),'INSTALLED');
    check(same(owners[i],{ownerId,files:files.length,bytes:files.reduce((n,f)=>n+f.bytes,0),
      destinationIdentity:held[i].destination.directoryIdentity}),'STAGED');
  }
  return {installedDisabled:installed.length,stagedOwners:owners.length,stagedFiles:owners.reduce((n,x)=>n+x.files,0)};
}

// Both a complete registration and a settled interruption must originate
// from the same authorized stock-to-candidate transition. Reads are confined
// to the launcher's fixed siblings. Recheck their pins before returning.
async function readClose(read,{plan,root,launchSHA256,start},link,returning=false){
  const prefix=returning?'restore/':'',role=returning?'candidate-to-stock':'stock-to-candidate';
  const intent=await read(prefix+'RESTART-CLOSE-INTENT.json',link.closeIntentSHA256);
  const dispatch=await read(prefix+'RESTART-CLOSE-DISPATCH.json',link.closeDispatchSHA256);
  const result=await read(prefix+'RESTART-CLOSE-RESULT.json',link.closeResultSHA256);
  const review=await read(prefix+'ROOT-RESTART-REVIEW.json',result.rootReviewSHA256);
  // Archived evidence only. Evaluate the original review at its recorded close,
  // never use this time for a live admission, launch or retry.
  const expected={sessionId:plan.sessionId,launchSHA256,role,ledger:root,runtimeWorkspace:plan.runtimeWorkspace,
    startSHA256:returning?link.startSHA256:undefined,priorMainPid:start.mainPid,priorMainGeneration:start.mainGeneration,
    priorExeSHA256:plan.exeSHA256,priorAppAsarSHA256:prefix?plan.appAsarSHA256:start.stockAppAsarSHA256};
  validateTrackedOwnerClose({binding:link,intent,dispatch,result,review,expected,now:Date.parse(result.observedAtUTC)});
  check(result.retainedBundleSHA256===start.retainedBundleSHA256
    && utcNs(review.issuedAtUTC)<=utcNs(intent.atUTC)
    && utcNs(intent.atUTC)<=utcNs(dispatch.atUTC) && utcNs(dispatch.atUTC)<=utcNs(result.observedAtUTC),'CLOSE');
  return {intent,result,review};
}

export async function inspectTrackedEntry(read,scope){
  const {plan,start,stock}=scope;
  check((plan.schema===updateSchema || plan.rows.every(validRetainedMember))
    && [r=>r.archiveSHA256,r=>r.archiveGenerationSHA256,r=>r.selection.md5]
      .every(key=>new Set(plan.rows.map(key)).size===plan.rows.length),'MEMBER');
  check(sha(start.closeBindingSHA256)
    && plan.appVersion===official.vortexVersion && plan.exeSHA256===official.provenance.vortexExeSha256
    && start.stockExeSHA256===plan.exeSHA256 && start.stockAppAsarSHA256===official.appAsarSha256
    && sha(start.retainedBundleSHA256) && sha(plan.deploymentManifestSHA256),'SCOPE');
  const initial=await read('close-binding.json',start.closeBindingSHA256);
  check(initial.sessionId===plan.sessionId && initial.launchSHA256===scope.launchSHA256,'SCOPE');
  const enter=await readClose(read,scope,initial);
  const original=await read('before-native.json',enter.result.beforeNativeSHA256);
  checkProcess(original.main,stock.stockExecutable,enter.result.priorMainPid,enter.result.priorMainCreationTime);
  check(filetimeNs(original.main.generation)<=utcNs(enter.intent.atUTC)
    && plan.rows.every(row=>utcNs(row.selection.installTime)<=utcNs(enter.intent.atUTC))
    && utcNs(enter.result.observedAtUTC)<=filetimeNs(start.mainGeneration),'CHRONOLOGY');
  return {enter,original};
}

export async function inspectTrackedWindowCounts(input){
  return (await inspectTrackedWindowEvidence(input)).counts;
}

// Private SDK for a subsequent comparison. Keep the original file identities,
// launch and comparison together. The count-only CLI never prints this data.
export async function inspectTrackedWindowEvidence(pins){
  return inspectWindow(pins);
}

// Separate evidence path for a complete window. Never admit a partial
// ledger or a stock-only sample, and never return ordinary strict counts.
export async function inspectEnrichedWindowEvidence(pins,pair){
  check(pair?.candidate && pair?.stock,'ENRICHMENT');
  return inspectWindow(pins,{initialCache:false,pair:structuredClone(pair)});
}

export async function inspectInitialCacheWindowEvidence(pins,pair){
  check(pair?.candidate && pair?.stock,'INITIAL_CACHE');
  return inspectWindow(pins,{initialCache:true,pair:structuredClone(pair)});
}

async function inspectWindow({file,launchSHA256,stockSHA256,readbackSHA256,deploymentSHA256,late=false},supplement){
  check(typeof late==='boolean','INPUT');
  if(process.platform==='win32' && typeof file==='string')file=file.replaceAll('/','\\');
  check(typeof file==='string' && path.isAbsolute(file) && path.resolve(file)===file
    && /^launch\.json$/i.test(path.basename(file)),'INPUT');
  const pins={launchSHA256,stockSHA256,readbackSHA256,deploymentSHA256};
  check(Object.values(pins).every(sha),'PIN');
  const root=path.dirname(file),seen=[];
  async function read(name,pin){
    check(sha(pin),'PIN');
    const target=path.join(root,name),data=await observeOrdinary(target,maxBytes);
    check(data.sha256===pin,'PIN');
    seen.push({target,pin,generation:data.generation});
    return parseStrictJSON(data.buffer,{maxBytes,maxTokens:500000});
  }

  const plan=await read(path.basename(file),launchSHA256);
  if(late)check(plan.appVersion==='2.12.0','STOCK_VERSION');
  // The cache archive needs the same journal generations as the reviewed
  // window. Retain them from this read instead of performing a separate scan.
  const readLedger=supplement?.initialCache?inspectTrackedArchiveLedger:inspectTrackedBatchLedger;
  const first=await readLedger(file,launchSHA256);
  const {report,heldReceipts}=first;
  check(report.windowPhase==='dispatched' && report.items.every(row=>row.phase==='released'),'PARTIAL');
  // The ledger has already validated the update candidate and rebuilt every
  // reviewed row against UPDATE-REVIEW.json under this exact launch pin.
  const bound=x=>x.sessionId===plan.sessionId && x.launchSHA256===launchSHA256;
  async function checkJournal(){
    const {phase}=await inspectStockJournal(path.join(root,'restore'));
    check(phase===(late?'late_evidence':'observation_present'),'STOCK_JOURNAL');
  }
  await checkJournal();
  const stock=await read(late?'restore/stock-start-late.json':'restore/stock-start-observed.json',stockSHA256);
  if(!late)check(same(Object.keys(stock).sort(),[
    'schema','launchSHA256','sessionId','previousMainPid','previousMainGeneration','observedAtUTC',
    'heldLockSHA256','heldDialogLockSHA256','stockExecutable','persistenceVerified','approved',
    'closeBindingSHA256','mainPid','mainGeneration','mainCreationCim'].sort()),'STOCK_FIELDS');
  const binding=await read('restore/close-binding.json',stock.closeBindingSHA256);
  const start=await read('start-observed.json',binding.startSHA256);
  const window=await read('window-dispatched.json',binding.windowSHA256);
  check([stock,start,binding,window].every(bound)
    && Array.isArray(window.results) && window.results.length===plan.rows.length
    && window.results.every((r,i)=>r.operationId===heldReceipts[i].operationId && r.fileId===report.items[i].nexusFileId)
    && stock.schema===(late?'tracked-owner-stock-start-late/1':'tracked-owner-stock-start-observed/1')
    && stock.persistenceVerified===false && stock.approved===false
    && stock.heldLockSHA256===binding.lockSHA256 && stock.heldDialogLockSHA256===binding.dialogLockSHA256
    && stock.previousMainPid===start.mainPid && stock.previousMainGeneration===start.mainGeneration,'SCOPE');
  const scope={plan,root,launchSHA256,start,stock};
  const {enter,original}=await inspectTrackedEntry(read,scope);
  const exit=await readClose(read,scope,binding,true);
  const {review}=exit;
  if(late){
    const intent=await read('restore/stock-start-intent.json',stock.intentSHA256);
    const spawn=await read('restore/stock-start-spawned.json',stock.spawnSHA256);
    checkLateStock({stock,intent,spawn,intentSHA256:stock.intentSHA256,spawnSHA256:stock.spawnSHA256,
      close:exit.result,review});
  }
  const intent=await read('window-intent.json',review.trackedOwnerWindowIntentSHA256);
  const locks=[review.trackedOwnerOrdinaryLockGeneration,review.trackedOwnerDialogLockGeneration];
  check(review.trackedOwnerStartSHA256===binding.startSHA256 && intent.startSHA256===binding.startSHA256
    && review.trackedOwnerOrdinaryLockSHA256===binding.lockSHA256 && review.trackedOwnerDialogLockSHA256===binding.dialogLockSHA256
    && binding.lockSHA256!==binding.dialogLockSHA256
    && locks.every(value=>typeof value==='string' && /^(?:0|[1-9]\d*):[1-9]\d*:\d+:\d+$/.test(value))
    && new Set(locks.map(value=>value.split(':',2).join(':'))).size===2
    && review.trackedOwnerWindowDispatchedSHA256===binding.windowSHA256 && bound(intent),'RESTORE');
  const pre=await read('restore/before-native.json',exit.result.beforeNativeSHA256);
  const post=await read('restore/PERSISTED-READBACK.json',readbackSHA256);
  const disk=await read('restore/PROTECTED-DEPLOYMENT-READBACK.json',deploymentSHA256);
  const baseline=await read('PROTECTED-DEPLOY-BASELINE.json',disk.baselineSHA256);
  checkTrackedDeployment(plan,disk,baseline);
  if(supplement?.initialCache){
    const renderer=supplement.pair.candidate.host?.renderer;
    check(renderer?.pid===intent.rendererPid && renderer?.generation===intent.rendererGeneration,'INITIAL_RENDERER');
    supplement.window={start:filetimeMs(intent.rendererGeneration),end:Date.parse(exit.intent.atUTC)};
  }
  const counts=countOwners(plan,heldReceipts,original,pre,post,start,stock,supplement);
  // stock-start-observed inherits its time from a pre-spawn observation.
  // Neither startup readiness nor registration duration can be inferred from it.
  const durationsMs=durations(enter.intent.atUTC,enter.result.observedAtUTC,intent.atUTC,
    exit.intent.atUTC,exit.result.observedAtUTC);
  check(BigInt(start.mainGeneration)<BigInt(intent.rendererGeneration)
    && filetimeNs(intent.rendererGeneration)<=utcNs(intent.atUTC??exit.intent.atUTC)
    && utcNs(exit.result.observedAtUTC)<=utcNs(stock.observedAtUTC)
    && utcNs(stock.observedAtUTC)<=filetimeNs(stock.mainGeneration)
    && filetimeMs(stock.mainGeneration)<=Date.now(),'CHRONOLOGY');
  async function revalidate(){
    await checkJournal();
    check(same(first,await readLedger(file,launchSHA256)),'CHANGED');
    for(const {target,pin,generation} of seen){
      const current=await observeOrdinary(target,maxBytes);
      check(current.sha256===pin && current.generation===generation,'CHANGED');
    }
  }
  await revalidate();
  const scopeProof=supplement?.initialCache===true
    ?{schema:'tracked-initial-cache-counts/1',strictReadbackRefused:true,
      strictCode:post.comparison.strictCode,initialCaches:post.comparison.rows.length,
      markersSHA256:post.comparison.markersSHA256}
    :supplement?{schema:'tracked-update-enriched-counts/1',strictReadbackRefused:true,
    strictCode:post.comparison.strictCode,enrichedOwners:post.comparison.enriched.length,
    fingerprintsSHA256:post.comparison.fingerprintsSHA256,markersSHA256:post.comparison.markersSHA256}
    :{schema:'tracked-owner-window-counts/1'};
  const summary={...scopeProof,...(late?{lateObservation:true}:{}),status:'evidence_only',...pins,ledgerSHA256:report.ledgerSHA256,
    planned:plan.rows.length,dispatched:window.results.length,released:report.items.length,...counts,durationsMs,
    nativeEffects:false,retryAllowed:false,settlementAllowed:false};
  return {counts:summary,plan,heldReceipts,original,stock,post,review,intent,window,start,
    baseline,receiptPins:seen.map(({target,pin,generation})=>[target,pin,generation]),
    ...(first.journal?{journal:first.journal}:{}),
    deployment:baseline.files,enterReview:enter.review,revalidate};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const [file,launchSHA256,stockSHA256,readbackSHA256,deploymentSHA256,...flags]=process.argv.slice(2);
    check(!flags.length || same(flags,['--late']),'INPUT');
    console.log(JSON.stringify(await inspectTrackedWindowCounts({file,launchSHA256,stockSHA256,readbackSHA256,
      deploymentSHA256,late:flags.length===1})));
  }catch(error){
    const code=/^TRACKED_(COUNTS|BATCH|CLOSE|READBACK|START_CLOSE|STOCK_LATE)_[A-Z_]+$/.test(error?.message)?error.message:'TRACKED_COUNTS_INVALID';
    console.log(JSON.stringify({status:'held',code}));
    process.exitCode=1;
  }
}
