// Private, read-only controller. Only the operator's absolute workspace
// and launch paths reach the filesystem. The stdin packet supplies no paths
// to open and cannot authorize a flag change, deployment or settlement.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseStrictJSON} from './strict-json.cjs';
import {checkUpdateRoute} from './tracked-update-materials.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';
import {checkTrackedObservation,matchesPlannedOwners,reviewDecoder212} from './tracked-owner-preflight.mjs';
import {inspectTrackedWindowEvidence} from './tracked-window-counts.mjs';
import {inspectRecoveryBaseline} from './tracked-recovery-capture.mjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {checkRecordedRegistration,inspectObservation} from './tracked-owner-persisted-readback.mjs';
import {retainedUtcNs} from './tracked-prestart-review.mjs';
import {isTrackedOwnerLaunchable} from './tracked-owner-start.mjs';
import {validSelection} from './owner-switch.cjs';
import {prepareSwitchScope,previewOwnerUpdate} from './owner-update-plan.mjs';
import {previewSwitchConflicts} from './owner-conflict-review.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_SWITCH_'+code);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const digest=value=>sha(JSON.stringify(value));
const pin=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const exact=(value,keys)=>value && typeof value==='object' && !Array.isArray(value)
  && same(Object.keys(value).sort(),keys.split(' ').sort());
const utcNs=s=>retainedUtcNs(s,'TRACKED_SWITCH_TIME');
// The physical ledger permits 0–7 fractional digits. Only pad short UTC
// fractions here; native close and startup receipts keep their stricter format.
function captureNs(s) {
  const short=typeof s==='string' && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,2}))?Z$/.exec(s);
  return utcNs(short?short[1]+'.'+(short[2]??'').padEnd(3,'0')+'Z':s);
}
const fileTime=s=>(BigInt(s)-116444736000000000n)*100n;
const createdMs=s=>fileTime(s)/1000000n*1000000n;
const maxBytes=48*1024*1024;
const parse=bytes=>parseStrictJSON(bytes,{maxBytes,maxTokens:2000000,maxDepth:64});
const limits={nativeEffects:false,flagsAuthorized:false,deploymentAuthorized:false,retryAllowed:false};

function absolute(file){
  check(typeof file==='string','PATH');
  const native=process.platform==='win32'?file.replaceAll('/','\\'):file;
  check(path.isAbsolute(native) && path.resolve(native)===native,'PATH');
  return native;
}

// An interrupted window has the initial readiness sample only. Completed
// windows also need the last sample, which must extend the same startup log.
export function checkIntentStartup({start,intent,plan},...additionalSamples){
  const first=intent.persistenceStartup;
  const {mainPid,mainGeneration,hostLogIdentity}=start;
  check(/^\d+:[1-9]\d*:[1-9]\d*$/.test(hostLogIdentity)
    && Number.isSafeInteger(plan.deadline) && Date.parse(intent.atUTC)<plan.deadline
    && plan.deadline<=Number(createdMs(mainGeneration)/1000000n)+120000,'STARTUP');
  for(const sample of [first,...additionalSamples]){
    check(sample?.mainPid===mainPid && sample.mainGeneration===mainGeneration
      && sample.hostLogIdentity===hostLogIdentity && sample.persistenceVerified===false
      && Number.isSafeInteger(sample.bytes) && sample.bytes>0 && sample.bytes<=8*1024*1024 && pin(sample.sha256),
      'STARTUP');
    for(const key of ['queryReadyUTC','setupCompleteUTC'])
      check(sample[key]===first[key] && utcNs(sample[key])>=createdMs(mainGeneration)
        && utcNs(sample[key])<=utcNs(intent.atUTC),'STARTUP');
  }
}

function checkStartup(evidence){
  const {intent,window,review}=evidence;
  const first=intent.persistenceStartup,last=window.lastPreDispatchStartup;
  checkIntentStartup(evidence,last);
  check(utcNs(review.issuedAtUTC)>=utcNs(intent.atUTC) && last.bytes>=first.bytes
    && (last.bytes!==first.bytes || last.sha256===first.sha256),'STARTUP');
}

// The original close and readback do not prove release of either lock.
// Check the two archived files and their intents/results, in controller order.
async function checkArchive(runtime,root,pins,evidence,observe){
  const {plan,stock,review,window}=evidence;
  const {sessionId}=plan;
  const {launchSHA256,readbackSHA256,deploymentSHA256,completeSHA256}=pins;
  const settled=path.join(runtime,'local-state','vortex-agent-build','tracked-owners-settled-'+sessionId);
  const identities=[];
  const read=async(name,pin)=>{
    const data=await observe(path.join(settled,name),pin,16384);
    identities.push([name,data.sha256,data.generation]);
    return {row:parse(data.buffer),generation:data.generation};
  };
  const {row:done}=await read('COMPLETE.json',completeSHA256);
  check(same(done,{sessionId,launchSHA256,readbackSHA256,deploymentSHA256,
    ordinaryLockArchived:true,dialogLockArchived:true,installedDisabled:plan.rows.length}),'COMPLETE');
  const at=await checkArchivedLanes({root,settled,read,sessionId,stock,review,window,launchSHA256,readbackSHA256,deploymentSHA256});
  return {at,archiveSHA256:digest(identities)};
}

// Shared evidence check only. Each caller must verify its own terminal
// outcome before interpreting archived locks as an interruption or success.
export function trackedArchiveLane({root,settled,sessionId,stock,review,window,
  launchSHA256,readbackSHA256,deploymentSHA256},lane){
  const ordinary=lane==='ordinary';
  check(ordinary || lane==='native-dialog','LOCK_ARCHIVE');
  const sha256=ordinary?stock.heldLockSHA256:stock.heldDialogLockSHA256;
  const generation=ordinary?review.trackedOwnerOrdinaryLockGeneration:review.trackedOwnerDialogLockGeneration;
  const source=ordinary?window.retainedMutationLock:window.retainedDialogLock;
  const destination=path.join(settled,lane+'.mutation.lock');
  return {
    lock:{schema:'tracked-owner-window-lock/1',launchSHA256,sessionId,ledger:root,lane},
    intent:{schema:'tracked-owner-lock-archive-intent/1',sessionId,lane,source,destination,
      sha256,generation,readbackSHA256,deploymentSHA256},
    result:{sessionId,lane,path:destination,sha256,confirmed:true},
  };
}

export async function checkArchivedLanes(context){
  const {read,stock}=context;
  let at=fileTime(stock.mainGeneration);
  for(const lane of ['native-dialog','ordinary']){
    const expected=trackedArchiveLane(context,lane);
    const {sha256,generation}=expected.intent;
    const lock=await read(lane+'.mutation.lock',sha256);
    const {row:move}=await read(lane+'.intent.json');
    const {row:result}=await read(lane+'.result.json');
    check(same(lock.row,expected.lock) && same(lock.generation.split(':',3),generation.split(':',3))
      && same(move,{...expected.intent,atUTC:move.atUTC}) && same(result,expected.result),'LOCK_ARCHIVE');
    const next=utcNs(move.atUTC);
    check(next>=at && next<=BigInt(Date.now())*1000000n,'ARCHIVE_TIME');
    at=next;
  }
  return at;
}

async function checkPayload(route,window,expected,root,heldReceipts,observe){
  if(window.kind==='reviewed-update')return checkUpdateRoute(route,window);
  const common='kind candidateAsarSHA256 requestIds inputSHA256 downloadReceiptsVerified payloadFilesVerified installationApproved nativeEffects';
  const fields={
    patched:'manifestSHA256 patchesReviewed compiledFilesVerified',
    'plain-zip':'manifestSHA256 decoderSHA256 archives',
    'jinguji-rar5':'decoderSHA256 files',
  };
  check(exact(route,common+' '+fields[window.kind]),'ROUTE');
  if(window.kind==='patched'){
    check(route.manifestSHA256===window.payloadSHA256 && route.patchesReviewed===window.patches
      && route.compiledFilesVerified===expected.stagedFiles && route.payloadFilesVerified===expected.stagedFiles,'PATCH');
    return;
  }
  check(route.decoderSHA256===reviewDecoder212,'DECODER');
  if(window.kind==='jinguji-rar5'){
    check(same(route.files,window.rows[0].files) && route.payloadFilesVerified===expected.stagedFiles,'RAR');
    return;
  }
  // The planner already validated the complete manifest, including both
  // Input Loader caches. Only the managed projection belongs in staging.
  const items=parse(Buffer.from(window.payloadText)).packages;
  check(route.manifestSHA256===expected.payloadSHA256 && Array.isArray(route.archives)
    && route.archives.length===items.length,'ZIP');
  let verified=0;
  for(const [i,item] of items.entries()){
    const managed=new Set(window.rows[i].files.map(f=>f.path));
    const extra=item.files.map(f=>f.path).filter(name=>!managed.has(name)).sort();
    const row=route.archives[i];
    check(exact(row,'index archiveSHA256 filesVerified bytesVerified managedFiles verifiedOnly proofSHA256 decoderSHA256')
      && row.index===i && row.archiveSHA256===item.archiveSHA256 && row.decoderSHA256===reviewDecoder212
      && row.filesVerified===item.files.length && row.managedFiles===managed.size && pin(row.proofSHA256)
      && row.bytesVerified===item.files.reduce((n,f)=>n+f.bytes,0)
      && Array.isArray(row.verifiedOnly) && same([...row.verifiedOnly].sort(),extra),'ZIP');
    if(extra.length){
      const id=heldReceipts[i].operationId;
      check(/^op_[a-f0-9]{32}$/.test(id),'PROJECTION');
      const receipt=await observe(path.join(root,id+'.archive-proof.json'),undefined,2*1024*1024);
      check(digest(parse(receipt.buffer).proof)===row.proofSHA256,'PROJECTION');
    }
    verified+=item.files.length;
  }
  check(route.payloadFilesVerified===verified,'ZIP');
}

async function bindWindow(evidence,window,doc,expected,root,observe){
  const {plan,post}=evidence;
  const {routeReview:route,baseline}=doc;
  checkTrackedObservation(doc.context,baseline.state,doc);
  check(doc.approved===false && doc.liveTransportVerified===false && plan.deploymentPending===false
    && doc.deploymentPending===false && doc.protectedStateSHA256===post.comparison.beforeStateSHA256
    && matchesPlannedOwners(doc,window.packages)
    && route?.inputSHA256===expected.requestSetSHA256 && route.kind===expected.kind
    && route.candidateAsarSHA256===expected.candidateAsarSHA256
    && route.downloadReceiptsVerified===true && route.installationApproved===false && route.nativeEffects===false
    && post.snapshot.inventoryCount===baseline.state.raw.downloads.length,
    'BASELINE');
  await checkPayload(route,window,expected,root,evidence.heldReceipts,observe);
  const draft=prepareWindowRows(window,window.kind==='reviewed-update'
    ? {...doc,observedAtUTC:plan.rows[0].selection.installTime}:doc);
  if(window.kind==='reviewed-update'){
    check(plan.schema===updateSchema && plan.updateReviewSHA256===draft.updateReviewSHA256
      && plan.updateBaselineSHA256===draft.updateBaselineSHA256 && same(plan.rows,draft.rows),'UPDATE');
  }
  check(isTrackedOwnerLaunchable(plan) && plan.appAsarSHA256===expected.candidateAsarSHA256
    && plan.patchedPayloadSHA256===draft.patchedPayloadSHA256 && plan.patchedPayloadFile===draft.patchedPayloadFile
    && plan.rows.length===draft.rows.length,'LAUNCH');
  const sampled=utcNs(doc.observedAtUTC), approved=utcNs(evidence.enterReview.issuedAtUTC);
  check(createdMs(evidence.original.main.generation)<=sampled && sampled<=approved,'TIME');
  for(const [index,row] of plan.rows.entries()){
    // The controller can stamp installation time between baseline and
    // approval. validRetainedMember already bound requestSHA256 to the row.
    const expectedRow=draft.rows[index];
    const installed=utcNs(row.selection.installTime);
    check(installed>=sampled && installed<=approved,'TIME');
    expectedRow.selection.installTime=row.selection.installTime;
    expectedRow.requestSHA256=row.requestSHA256;
    check(same(row,expectedRow),'LAUNCH');
  }
}

// Legacy window baselines use case-folded relative paths, and fileIndex
// can exceed the exact JSON number range. Compare every owner and byte here.
// Current identities and link counts are verified by the independent review.
function deploymentRows(files){
  const rows=new Map();
  for(const [path,{owner,bytes,sha256}] of Object.entries(files)){
    const key=path.replaceAll('\\','/').toLowerCase();
    check(!rows.has(key),'DEPLOYMENT');
    rows.set(key,{owner,bytes,sha256});
  }
  return rows;
}

function checkPrior(deployment,proof){
  const manifest=parse(Buffer.from(proof.manifestText));
  check(manifest.files.length===deployment.size,'DEPLOYMENT');
  for(const [i,{relPath,source}] of manifest.files.entries()){
    const {sha256,bytes}=proof.disk.records[i];
    const key=relPath.replaceAll('\\','/').toLowerCase();
    check(same(deployment.get(key),{owner:source,sha256,bytes}) && deployment.delete(key),'DEPLOYMENT');
  }
}

function checkTrees(records,proof){
  const trees=new Map(proof.trees.owners.map(tree=>[tree.directory,tree]));
  let files=0;
  // NTFS full file IDs come from custody. The independent Node reader uses
  // the low volume DWORD, and never compares legacy rounded JSON numbers.
  const node=identity=>(BigInt(identity.volumeSerialNumber)&0xffffffffn)+':'+identity.fileId;
  for(const {destination,files:held} of records){
    const tree=trees.get(destination.leaf),volume=destination.parentIdentity.volumeSerialNumber;
    check(tree && tree.files.length===held.length && tree.nodeId===node(destination.directoryIdentity)
      && destination.directoryIdentity.volumeSerialNumber===volume
      && proof.trees.health.filesystemIds.stagingPath===node(destination.parentIdentity),'TREE');
    const byName=new Map(tree.files.map(file=>[file.relativePath,file]));
    for(const item of held){
      const file=byName.get(item.path);
      check(file && file.links===1 && file.bytes===item.bytes && file.sha256===item.sha256
        && item.destinationIdentity.volumeSerialNumber===volume && file.nodeId===node(item.destinationIdentity),'FILE');
      files++;
    }
  }
  return files;
}

function verifySwitch({packet,adapterPreview,scopeSHA256},scope,records,lastTime,deployment){
  check(scopeSHA256===scope.scopeSHA256 && exact(packet,'before pairs requestPrefix proof')
    && packet.requestPrefix===scope.preview.requestPrefix && same(packet.pairs,scope.pairs),'SELECTION');
  const {before,proof}=packet;
  check(same(before.context,scope.preview.context) && before.stateSHA256===scope.lifecycle.expectedStateSHA256
    && before.deploymentManifestSHA256===scope.deploymentManifestSHA256 && pin(before.switchFilesSHA256),
    'SNAPSHOT');
  const {planId,...preview}=previewOwnerUpdate(packet);
  check(same(preview,adapterPreview) && preview.plan.steps.every(step=>step.switchGuard),'PREVIEW');
  const conflicts=previewSwitchConflicts(packet);
  checkPrior(deployment,proof);
  const files=checkTrees(records,proof);
  const observed=captureNs(proof.disk.observedAtUTC), now=BigInt(Date.now())*1000000n;
  const diskEnd=captureNs(proof.disk.atUTC), treesEnd=captureNs(proof.trees.atUTC);
  check(observed>=lastTime && diskEnd>=observed && treesEnd>=observed
    && diskEnd<=now && treesEnd<=now,'PROOF_TIME');
  const result={schema:'tracked-switch-review/1',status:conflicts.status,scopeSHA256,
    files,conflicts,rollbackProofSHA256:conflicts.rollbackProofSHA256,...limits};
  return conflicts.status==='held'?result:{...result,planId,plan:preview.plan};
}

export async function inspectTrackedSwitch(mode,input,locations){
  const verify=mode==='verify';
  const fields='batchText batchSHA256 initialStateSHA256 requestPrefix pins current';
  check((verify||mode==='scope') && exact(input,fields+(verify?' scopeSHA256 packet adapterPreview':'')),'INPUT');
  input=structuredClone(input);
  const {batchText,batchSHA256,initialStateSHA256,requestPrefix,pins,current}=input;
  check(typeof batchText==='string' && batchText.isWellFormed() && Buffer.byteLength(batchText)<=maxBytes
    && sha(batchText)===batchSHA256 && pin(initialStateSHA256),'BATCH_PIN');
  const batch=parse(Buffer.from(batchText));
  check(exact(batch,'profileId sources') || exact(batch,'schema profileId sources'),'BATCH');
  const {report,windows}=prepareTrackedUpdate(batch);
  check(report.status==='review_required' && report.archives<=10 && Array.isArray(pins)
    && pins.length===windows.length && Array.isArray(locations) && locations.length===1+windows.length,'WINDOWS');
  const [runtime,...paths]=Array.from(locations,absolute);
  check(exact(current,'context state stateSHA256 deploymentManifestSHA256'),'CURRENT');
  const {context,mods}=inspectObservation(current,batch.profileId);
  const checks=[],records=[],pairs=[],history=[],sessions=new Set(),ops=new Set();
  async function observe(target,expected,max){
    const data=await observeOrdinary(target,max);
    check(expected===undefined || expected===data.sha256,'PIN');
    const {sha256,generation}=data;
    checks.push(async()=>{
      const end=await observeOrdinary(target,max);
      check(end.generation===generation && end.sha256===sha256,'CHANGED');
    });
    return data;
  }
  let previous,deployment,lastTime=0n;
  for(const [i,window] of windows.entries()){
    const item=pins[i];
    check(exact(item,'launchSHA256 stockSHA256 readbackSHA256 deploymentSHA256 completeSHA256')
      && Object.values(item).every(pin),'PINS');
    const evidence=await inspectTrackedWindowEvidence({...item,file:paths[i]});
    const {plan,original,post,heldReceipts,counts}=evidence;
    check(plan.runtimeWorkspace===runtime && !sessions.has(plan.sessionId) && same(context,original.context)
      && plan.deploymentManifestSHA256===current.deploymentManifestSHA256 && pin(plan.preflightSHA256),'CONTEXT');
    sessions.add(plan.sessionId);
    checkStartup(evidence);
    const root=path.dirname(paths[i]);
    const baseline=await observe(path.join(root,'baseline.json'),plan.preflightSHA256,64*1024*1024);
    const doc=inspectRecoveryBaseline(plan,baseline.buffer,window.packages.map(p=>p.requestId));
    await bindWindow(evidence,window,doc,report.windows[i],root,observe);
    check(utcNs(doc.observedAtUTC)>=lastTime,'TIME');
    const deployed=deploymentRows(evidence.deployment);
    if(previous){
      check(same(deployment,deployed),'DEPLOYMENT');
      check(same(previous.main,original.main) && previous.bundle===original.bundle,'STOCK_RETURN');
      checkRecordedRegistration({...previous,after:doc.baseline},previous.comparison);
    }else check(initialStateSHA256===doc.protectedStateSHA256,'INITIAL');
    deployment=deployed;
    const archived=await checkArchive(runtime,root,item,evidence,observe);
    lastTime=archived.at;
    previous={plan,before:doc.baseline,comparison:post.comparison,main:post.snapshot.main,bundle:post.snapshot.bundle};
    history.push({...item,ledgerSHA256:counts.ledgerSHA256,archiveSHA256:archived.archiveSHA256});
    checks.push(evidence.revalidate);
    for(const [index,held] of heldReceipts.entries()){
      check(!ops.has(held.operationId),'OPERATION');
      ops.add(held.operationId);
      check(!records.length || same(records[0].destination.parentIdentity,held.destination.parentIdentity),'STAGE');
      records.push(held);
      const {ownerId,nexusModId}=plan.rows[index].selection;
      const active=[...mods.values()].filter(m=>m.enabled===true && Number(m.attributes?.modId)===nexusModId);
      check(active.length===1 && active[0].attributes.modId===nexusModId,'PRIOR');
      pairs.push({priorId:active[0].id,nextId:ownerId});
    }
  }
  checkRecordedRegistration({...previous,after:current},previous.comparison);
  check(validSelection(pairs,requestPrefix) && !requestPrefix.endsWith('-undo'),'PAIRS');
  // Lifecycle on 2.12 always binds the standard release projection. Compare
  // the *entire* extended state above before deriving that separate digest.
  const state={...current.state};
  delete state.localDownloadFingerprints;
  const {arguments:lifecycle}=prepareSwitchScope({state,stateSHA256:digest(state),pairs});
  const scope={schema:'tracked-switch-scope/1',status:'review_required',batchSHA256,initialStateSHA256,
    stateSHA256:current.stateSHA256,deploymentManifestSHA256:current.deploymentManifestSHA256,
    history,pairs,lifecycle,preview:{context,pairs,requestPrefix},...limits};
  scope.scopeSHA256=digest(scope);
  const result=verify?verifySwitch(input,scope,records,lastTime,deployment):scope;
  for(const checkAgain of checks)await checkAgain();
  return result;
}

async function main(){
  try{
    const [mode,expected,...paths]=process.argv.slice(2);
    check(pin(expected) && ['scope','verify'].includes(mode) && paths.length>=2 && paths.length<=11,'USAGE');
    const chunks=[];
    let size=0;
    for await(const chunk of process.stdin){
      check((size+=chunk.length)<=maxBytes,'LIMIT');
      chunks.push(chunk);
    }
    const input=Buffer.concat(chunks);
    check(sha(input)===expected,'INPUT_PIN');
    const result=await inspectTrackedSwitch(mode,parse(input),paths);
    console.log(JSON.stringify(result));
    if(result.status==='held')process.exitCode=2;
  }catch(error){
    const code=/^(TRACKED|OWNER)_[A-Z0-9_]{1,90}$/.test(error?.message)?error.message:'TRACKED_SWITCH_INVALID';
    console.log(JSON.stringify({status:'held',code,...limits}));
    process.exitCode=1;
  }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)void main();
