import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import {parseStrictJSON} from './strict-json.cjs';
import { safeComponent } from './owner-context.mjs';
import { isTrackedOwnerCandidate, isTrackedOwnerRuntime } from './tracked-owner-start.mjs';

const need=(value,code)=>{if(!value)throw Error(code);};
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
// Convert separators only. Resolving an input here would erase traversal and duplicate separators.
const nativePath=value=>process.platform==='win32' && typeof value==='string'?value.replaceAll('/','\\'):value;
function canonical(value) {
  if(typeof value!=='string' || !path.isAbsolute(value))return false;
  if(process.platform==='win32' && (!/^[a-zA-Z]:\\/.test(value)
    || !value.slice(3).split('\\').every(safeComponent)))return false;
  return path.resolve(value)===value;
}
const samePath=(left,right)=>canonical(nativePath(left)) && canonical(nativePath(right)) && path.relative(left,right)==='';
const exact=(value,fields)=>value && !Array.isArray(value) && typeof value==='object'
  && Object.keys(value).sort().join(',')===fields.slice().sort().join(',');
const operation=value=>typeof value==='string' && /^op_[a-f0-9]{32}$/.test(value);
const generation=value=>[value.dev,value.ino,value.birthtimeNs,value.ctimeNs].join(':');

export async function observeOrdinary(file,maxBytes=16384) {
  file=nativePath(file);
  need(canonical(file) && samePath(file,await fs.realpath(file)),'TRACKED_CLOSE_UNSAFE_PATH');
  const before=await fs.lstat(file,{bigint:true});
  need(before.isFile() && !before.isSymbolicLink() && before.ino>0n && before.nlink===1n
    && before.size<=BigInt(maxBytes),'TRACKED_CLOSE_UNSAFE_FILE');
  const opened=await fs.open(file,'r');
  try {
    const stat=await opened.stat({bigint:true});
    const identity=info=>[info.dev,info.ino,info.nlink,info.size,info.birthtimeNs,info.mtimeNs].join(':');
    need(identity(before)===identity(stat),'TRACKED_CLOSE_CHANGED');
    const buffer=Buffer.alloc(Number(before.size));
    let offset=0;
    while(offset<buffer.length){
      const {bytesRead}=await opened.read(buffer,offset,buffer.length-offset,offset);
      need(bytesRead>0,'TRACKED_CLOSE_CHANGED');
      offset+=bytesRead;
    }
    const after=await fs.lstat(file,{bigint:true});
    const end=await opened.stat({bigint:true});
    need(!after.isSymbolicLink() && generation(after)===generation(before) && generation(end)===generation(stat)
      && identity(after)===identity(before) && identity(end)===identity(stat)
      && samePath(file,await fs.realpath(file)),'TRACKED_CLOSE_CHANGED');
    return {buffer,sha256:digest(buffer),generation:generation(after)};
  } finally { await opened.close(); }
}

async function bindJSON(file,sha256,maxBytes) {
  need(sha(sha256),'TRACKED_CLOSE_INVALID_PIN');
  const observed=await observeOrdinary(file,maxBytes);
  need(observed.sha256===sha256,'TRACKED_CLOSE_DIGEST');
  return {...observed,value:parseStrictJSON(observed.buffer,{maxBytes:maxBytes??16384,maxTokens:500000})};
}

async function ensureAbsent(file) {
  try { await fs.lstat(file); }
  catch(error) { if(error.code==='ENOENT') return; throw error; }
  throw Error('TRACKED_CLOSE_UNRESOLVED');
}

const lockLanes=[
  {relative:'mutation.lock',lane:'ordinary',sha:'trackedOwnerOrdinaryLockSHA256',
    generation:'trackedOwnerOrdinaryLockGeneration',windowField:'retainedMutationLock',intentField:'ordinaryLock'},
  {relative:'native-dialog-control/mutation.lock',lane:'native-dialog',sha:'trackedOwnerDialogLockSHA256',
    generation:'trackedOwnerDialogLockGeneration',windowField:'retainedDialogLock',intentField:'dialogLock'},
];

async function validateLocks({review,root,receipts,plan,window,intent}) {
  await Promise.all(['unresolved.json','native-dialog-control/unresolved.json']
    .map(relative=>ensureAbsent(path.join(receipts,relative))));
  for(const specification of lockLanes){
    const file=path.join(receipts,specification.relative);
    need(samePath(window[specification.windowField],file) && samePath(intent[specification.intentField],file),
      'TRACKED_CLOSE_LANE_PATH');
    const observed=await bindJSON(file,review[specification.sha]);
    const lock=observed.value;
    need(observed.generation===review[specification.generation]
      && exact(lock,['schema','launchSHA256','sessionId','ledger','lane'])
      && lock.schema==='tracked-owner-window-lock/1' && lock.lane===specification.lane
      && lock.launchSHA256===review.trackedOwnerLaunchSHA256 && lock.sessionId===plan.sessionId
      && samePath(lock.ledger,root),'TRACKED_CLOSE_LANE_OWNER');
  }
}

// Apply the same complete renderer contract before releasing custody, at
// candidate close and during offline reconciliation. Persistence is separate.
export function matchesRegistrationReceipt(value,selection,profileId,operationId,requestSHA256,heldReceiptSHA256){
  const {ownerId,downloadId,nexusModId,nexusFileId}=selection;
  return typeof profileId==='string' && profileId===selection.profileId
    && Number.isSafeInteger(nexusModId) && nexusModId>0 && Number.isSafeInteger(nexusFileId) && nexusFileId>0
    && isDeepStrictEqual(value,{schema:'tracked-owner-renderer-registration/1',operationId,
      requestSHA256,heldReceiptSHA256,ownerId,downloadId,nexusModId,nexusFileId,profileId,
      disabled:true,archiveMarkerMatched:true,protectedStateUnchanged:true,persistenceVerified:false});
}

async function proveReleased(root,stage,profileId,planned,observed) {
  const id=observed.operationId;
  const terminal=observed.terminal;
  need(operation(id) && terminal?.phase==='released' && terminal.action==='release'
    && terminal.operationId===id && terminal.requestSHA256===planned.requestSHA256
    && observed.fileId===planned.selection.nexusFileId && sha(terminal.registrationReceiptSHA256),
  'TRACKED_CLOSE_RELEASE_BINDING');
  const receipt=await bindJSON(path.join(root,id+'.registration.json'),terminal.registrationReceiptSHA256);
  const registration=receipt.value;
  const native=await bindJSON(path.join(root,id+'.renderer.json'),registration.nativeReceiptSHA256);
  const release=parseStrictJSON((await observeOrdinary(path.join(root,id+'.released.json'))).buffer);
  const {phase,...control}=release;
  const releaseIntent=parseStrictJSON((await observeOrdinary(path.join(root,id+'.release-intent.json'))).buffer);
  const held=await bindJSON(path.join(root,id+'.held.json'),native.value.heldReceiptSHA256,2*1024*1024);
  const published=await observeOrdinary(path.join(root,id+'.renderer.json.ready'),0);
  need(isDeepStrictEqual(release,terminal) && isDeepStrictEqual(releaseIntent,control)
    && registration.operationId===id && registration.requestSHA256===planned.requestSHA256
    && registration.ownerId===planned.selection.ownerId
    && registration.disabled===true && registration.archiveMarkerMatched===true
    && matchesRegistrationReceipt(native.value,planned.selection,profileId,id,planned.requestSHA256,held.sha256)
    && held.value.phase==='held' && held.value.operationId===id && held.value.requestSHA256===planned.requestSHA256
    && held.value.destination?.leaf===planned.selection.ownerId && samePath(held.value.destination.parent,stage)
    && published.buffer.length===0
    && phase==='released','TRACKED_CLOSE_RELEASE_CHAIN');
}

/**
 * Read-only candidate-close evidence. This verifies why these two existing
 * mutexes are expected and preserves them. Native queue, process, updater and
 * normal-close authorization are still required in the close controller.
 */
export async function inspectTrackedOwnerCloseReadiness(launchFile,reviewFile,reviewSHA256) {
  launchFile=nativePath(launchFile);
  reviewFile=nativePath(reviewFile);
  need(canonical(launchFile) && canonical(reviewFile),'TRACKED_CLOSE_INPUT');
  const root=path.dirname(launchFile);
  need(samePath(path.dirname(reviewFile),path.join(root,'restore')),'TRACKED_CLOSE_REVIEW_PATH');
  const reviewRecord=await bindJSON(reviewFile,reviewSHA256);
  const review=reviewRecord.value;
  const launchRecord=await bindJSON(launchFile,review.trackedOwnerLaunchSHA256,2*1024*1024);
  const plan=launchRecord.value;
  const now=Date.now();
  need(review.schema==='vortex-private-driver-restart-close-review/1'
    && review.nativeCloseApproved===true && review.restartOnly===true && review.exclusiveWindowConfirmed===true
    && review.updaterUpgradeAuthorized===false && review.trackedOwnerRole==='candidate-to-stock'
    && samePath(review.trackedOwnerLedger,root) && samePath(review.runtimeWorkspace,plan.runtimeWorkspace)
    && isTrackedOwnerCandidate(plan)
    && plan.approved===true && plan.exclusiveWindow===true
    && plan.gameId==='cyberpunk2077'
    && canonical(plan.runtimeWorkspace) && canonical(plan.stage)
    && typeof plan.sessionId==='string' && /^[a-f0-9]{32}$/.test(plan.sessionId) && plan.sessionId===review.trackedOwnerSessionId
    && Number.isFinite(Date.parse(review.issuedAtUTC)) && Date.parse(review.issuedAtUTC)<=now
    && Number.isFinite(Date.parse(review.expiresAtUTC)) && Date.parse(review.expiresAtUTC)>now
    && Date.parse(review.expiresAtUTC)-Date.parse(review.issuedAtUTC)<=1800000
    && Array.isArray(plan.rows) && plan.rows.length>0 && plan.rows.length<=8,
  'TRACKED_CLOSE_REVIEW_SCOPE');
  const receipts=path.join(plan.runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  const [start,intent,window]=await Promise.all([
    bindJSON(path.join(root,'start-observed.json'),review.trackedOwnerStartSHA256),
    bindJSON(path.join(root,'window-intent.json'),review.trackedOwnerWindowIntentSHA256),
    bindJSON(path.join(root,'window-dispatched.json'),review.trackedOwnerWindowDispatchedSHA256,2*1024*1024),
  ]).then(records=>records.map(record=>record.value));
  const bound=value=>value.sessionId===plan.sessionId && value.launchSHA256===review.trackedOwnerLaunchSHA256;
  const positivePid=value=>Number.isSafeInteger(value) && value>0 && value<=0xffffffff;
  const nativeGeneration=value=>typeof value==='string' && /^[1-9][0-9]{16,18}$/.test(value);
  need(isTrackedOwnerRuntime(plan,start) && bound(start) && bound(intent) && bound(window)
    && intent.schema==='tracked-owner-window-intent/1' && intent.startSHA256===review.trackedOwnerStartSHA256
    && window.schema==='tracked-owner-window-dispatched/1' && window.persistenceVerified===false
    && Array.isArray(window.results) && window.results.length===plan.rows.length
    && new Set(window.results.map(row=>row.operationId)).size===window.results.length
    && positivePid(start.mainPid) && nativeGeneration(start.mainGeneration)
    && review.close?.mode==='reviewed-native-normal-close'
    && start.mainPid===review.close.priorMainPid && start.mainGeneration===review.close.priorMainCreationTime
    && positivePid(intent.rendererPid) && nativeGeneration(intent.rendererGeneration) && intent.rendererPid!==start.mainPid,
  'TRACKED_CLOSE_WINDOW_SCOPE');
  const input={review,root,receipts,plan,window,intent};
  await validateLocks(input);
  for(const [index,row] of plan.rows.entries()) await proveReleased(root,plan.stage,plan.profileId,row,window.results[index]);
  if(plan.appVersion==='2.12.0'){
    // The final receipt alone does not establish who actually sent each command.
    const {verifyDispatchedChain}=await import('./tracked-batch-ledger.mjs');
    try{await verifyDispatchedChain(root,plan,review);}
    catch(error){
      const reason=/^TRACKED_BATCH_[A-Z_]+$/.test(error?.message)?error.message.slice(14):'INVALID';
      throw Error('TRACKED_CLOSE_BATCH_'+reason,{cause:error});
    }
    const [currentLaunch,currentReview]=await Promise.all([
      observeOrdinary(launchFile,2*1024*1024),observeOrdinary(reviewFile),
    ]);
    need(currentLaunch.sha256===launchRecord.sha256 && currentLaunch.generation===launchRecord.generation
      && currentReview.sha256===reviewRecord.sha256 && currentReview.generation===reviewRecord.generation,'TRACKED_CLOSE_CHANGED');
  }
  // Repeat comparison after all witness reads so this observation never
  // blesses a changed physical lock or an unresolved file created mid-read.
  await validateLocks(input);
  need(Date.now()<Date.parse(review.expiresAtUTC),'TRACKED_CLOSE_REVIEW_EXPIRED');
  return {verified:true,mainPid:start.mainPid,mainGeneration:start.mainGeneration,
    rendererPid:intent.rendererPid,rendererGeneration:intent.rendererGeneration,rows:window.results.length};
}

async function checkCLI(){
  try {
    const [mode,launchFile,reviewFile,reviewSHA256,...extra]=process.argv.slice(2);
    need(process.platform==='win32' && mode==='--check' && extra.length===0,
      'Usage: tracked-owner-close-readiness.mjs --check ABSOLUTE_LAUNCH_PLAN ABSOLUTE_CLOSE_REVIEW CLOSE_REVIEW_SHA256');
    console.log(JSON.stringify(await inspectTrackedOwnerCloseReadiness(launchFile,reviewFile,reviewSHA256)));
  } catch(error) {console.error(error.message);process.exitCode=1;}
}

// The 2.12 ledger imports this module. Finish module evaluation before
// waiting for its dynamic import, or the CLI deadlocks on its own exports.
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)void checkCLI();
