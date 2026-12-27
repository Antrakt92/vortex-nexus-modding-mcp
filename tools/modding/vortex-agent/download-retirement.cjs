'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual: same} = require('node:util');
const {prepareDownloadRetirement,assertQuiet,downloadRetirementPaths,assertDownloadRetirementPathLength} = require('./download-retirement-readiness.cjs');
const {durable} = require('./guard.cjs');
const {validDownloadRetirementParameters} = require('./receipts.cjs');

const need = (condition, reason) => { if (!condition) throw Error(`DOWNLOAD_RETIRE_${reason}`); };
const sha = data => createHash('sha256').update(data).digest('hex');
const absent = file => fs.lstatSync(file,{throwIfNoEntry:false})===undefined;
const stamp = stat => [stat.dev,stat.ino,stat.nlink,stat.size,stat.birthtimeNs,stat.mtimeNs,stat.ctimeNs].join(':');
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));

function manifestPin(args) {
  const file=path.join(args.gamePath,'vortex.deployment.json');
  const observe=()=>{
    const stat=fs.lstatSync(file,{bigint:true});
    need(stat.isFile() && !stat.isSymbolicLink() && stat.size<=16n*1024n*1024n
      && path.relative(file,fs.realpathSync.native(file))==='', 'MANIFEST_UNVERIFIABLE');
    return stamp(stat);
  };
  const baseline=observe();
  need(sha(fs.readFileSync(file))===args.manifestSHA256,'MANIFEST_CHANGED');
  const verify=()=>need(observe()===baseline,'MANIFEST_CHANGED');
  verify();
  return verify;
}

function protectedState(state,downloadId) {
  const {mods,profiles,downloads,deployment,collections}=state.persistent;
  const files=Object.fromEntries(Object.entries(downloads.files).filter(([id])=>id!==downloadId));
  return {mods,profiles,downloads:{...downloads,files},deployment,collections,settings:state.settings};
}

async function retireDownload(api,selectors,util,args,catalog,admit,native,receiptDir,effect,beforeCompletion,
  {wait=sleep,timeoutMs=10000,signal}={}) {
  need(validDownloadRetirementParameters(args) && typeof native?.stage==='function' && typeof native.recycle==='function','ARGUMENTS');
  const admission=await admit();
  need(['2.11.0','2.12.0'].includes(admission.hostVersion) && admission.nativeProfileWitness!==true,'HOST_UNREVIEWED');
  const {readiness,verifyBefore,verifyRoot,sourceNodeId}=await prepareDownloadRetirement(api,selectors,util,args,catalog,signal);
  const source=readiness.file;
  need(path.normalize(args.archivePath)===path.normalize(source) && readiness.size===args.size
    && readiness.sha256===args.sha256 && readiness.archiveGenerationSHA256===args.archiveGenerationSHA256,'ARCHIVE_PIN_CHANGED');
  const {heldDirectory:hold,heldArchivePath:held}=downloadRetirementPaths(args.downloadPath,source,args.requestId);
  assertDownloadRetirementPathLength(hold);
  assertDownloadRetirementPathLength(held);
  const verifyManifest=manifestPin(args);
  const before=api.getState();
  const protectedBefore=structuredClone(protectedState(before,args.downloadId));
  const targetBefore=structuredClone(before.persistent.downloads.files[args.downloadId]);
  const transfer={sha256:args.sha256,size:args.size,sourceNodeId};
  const intent={schema:'vortex-download-retirement-intent/1',requestId:args.requestId,downloadId:args.downloadId,
    archivePath:source,heldArchivePath:held,archiveGenerationSHA256:args.archiveGenerationSHA256,...transfer};
  const evidence=(suffix,record)=>durable(path.join(receiptDir,`${args.requestId}.retirement-${suffix}.json`),record);
  const checkRequested=()=>need(!signal?.aborted,'REQUEST_CANCELLED');
  function checkCommon() {
    admit.revalidate(admission);
    const current=api.getState();
    assertQuiet(api,selectors,util,args,current);
    verifyRoot(current);
    verifyManifest();
    need(same(protectedState(current,args.downloadId),protectedBefore),'PROTECTED_STATE_CHANGED');
    return current;
  }
  function checkHeld() {
    const stat=fs.lstatSync(held,{bigint:true});
    need(stat.isFile() && stat.nlink===1n && `${stat.dev}:${stat.ino}`===sourceNodeId && stat.size===BigInt(args.size)
      && path.relative(held,fs.realpathSync.native(held))==='', 'HELD_ARCHIVE_CHANGED');
  }
  function verifyRetiredRecord() {
    const current=checkCommon();
    const files=current.persistent.downloads.files;
    need(absent(source) && !Object.values(files).some(item=>typeof item.localPath==='string'
      && item.localPath.toLowerCase()===path.basename(source).toLowerCase()),'WATCHER_TARGET_REAPPEARED');
    need(!Object.hasOwn(files,args.downloadId),'WATCHER_RECORD_RETAINED');
  }
  checkRequested();
  await evidence('stage-intent',intent);
  const staged=await effect(()=>native.stage({source,heldDirectory:hold,...transfer}),()=>{
    checkRequested();
    checkCommon();
    verifyBefore();
    need(absent(hold),'RETAINED_PATH_EXISTS');
  });
  need(staged?.stageVerified===true && staged.file===held && staged.sha256===args.sha256
    && staged.size===args.size && absent(source),'STAGE_RESULT_UNVERIFIED');
  checkHeld();
  await evidence('stage-result',{...intent,stageVerified:true});
  const expires=performance.now()+timeoutMs;
  for (;;) {
    checkRequested();
    const current=checkCommon();
    need(absent(source),'WATCHER_TARGET_REAPPEARED');
    const files=current.persistent.downloads.files;
    if (!Object.hasOwn(files,args.downloadId)) break;
    need(same(files[args.downloadId],targetBefore),'WATCHER_TARGET_CHANGED');
    need(performance.now()<expires,'WATCHER_TIMEOUT');
    await wait(100);
  }
  verifyRetiredRecord();
  await evidence('recycle-intent',intent);
  const recycled=await effect(()=>native.recycle({file:held,...transfer}),()=>{
    checkRequested();
    verifyRetiredRecord();
    checkHeld();
  });
  need(recycled?.recycled===true && recycled.recycleEntryVerified===true && recycled.file===held
    && recycled.sha256===args.sha256 && recycled.size===args.size && absent(held),'RECYCLE_RESULT_UNVERIFIED');
  // Once Windows settles the recycle, verify and issue the receipt even if the
  // client has disconnected. No new effects are needed to finalize this result.
  const finalCheck=()=>{
    verifyRetiredRecord();
    need(absent(held),'HELD_ARCHIVE_REAPPEARED');
  };
  const proof={...intent,downloadRecordRemoved:true,recycled:true,recycleEntryVerified:true};
  await evidence('recycle-result',proof);
  finalCheck();
  const recycleProofSHA256=sha(JSON.stringify(proof));
  beforeCompletion(finalCheck);
  return {downloadId:args.downloadId,archiveRecycled:true,downloadRecordRemoved:true,recycleProofSHA256,
    protectedStatePreserved:true,deploymentManifestPreserved:true};
}

module.exports = {retireDownload,manifestPin};
