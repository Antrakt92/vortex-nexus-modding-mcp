// Trusted, read-only SDK for an ordinary restart. Nothing here opens the
// source archive from a receipt, changes a journal or dispatches a mutation.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import paths from './paths.cjs';
import {LIMITS} from './own-zip.cjs';
import {provePrivateCollectionRoot,proveStagedReview,readTrackedReview} from './collection-wizard-tracked.cjs';
import {verifyRootInventory} from './private-collection-stage.cjs';
import {assertTrackedOwnerRoots} from './tracked-owner-host.mjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {readTrackedContext} from './tracked-owner-markers.mjs';
import {bindMetadataBaseline} from './tracked-metadata-snapshot.mjs';
import {lookupIds} from './tracked-download-reconciliation.mjs';
import {captureLocalFiles,readCacheHost} from './tracked-initial-cache-capture.mjs';
import {cacheRequestIds,verifyCacheReceipt,verifyLocalBinding,verifyInitialCacheOwner,initialCacheHostBinding} from './tracked-metadata-review.mjs';
import {compareCleanupSnapshots} from './reviewed-cleanup.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_RESTART_CACHE_'+code);};

async function captureCollectionFiles(context,rec,reviewRoot){
  const {attempt,completion:{modId,trackedReviewSHA256}}=rec;
  const {releaseBaseline}=attempt.parameters;
  const expected={...context,requestId:attempt.requestId,modId,trackedReviewSHA256};
  if(releaseBaseline!==undefined)expected.releaseBaseline=releaseBaseline;
  check(same(attempt.parameters,expected)
    && !Object.hasOwn(rec,'localInstall') && same(rec.download,[]),'STAGE');
  const review=readTrackedReview(reviewRoot,trackedReviewSHA256);
  const {candidateArchiveSHA256:sha256,candidateArchiveBytes:size,stagedRootFiles}=review;
  check(!releaseBaseline || releaseBaseline.candidateSHA256===sha256,'STAGE_ARCHIVE');
  const archive=provePrivateCollectionRoot(context.downloadPath,modId,review);
  const bytes=await observeOrdinary(archive.file,LIMITS.archiveBytes);
  check(bytes.sha256===sha256,'STAGE_ARCHIVE');
  const md5=createHash('md5').update(bytes.buffer).digest('hex');
  const dir=path.join(context.stagingPath,modId);
  const stage=await proveStagedReview(context.stagingPath,modId,review);
  function verifyDisk(){
    archive.revalidate();
    verifyRootInventory(dir,stagedRootFiles);
    stage();
  }
  verifyDisk();
  function recheck(){
    readTrackedReview(reviewRoot,trackedReviewSHA256);
    verifyDisk();
  }
  return {md5,size,sha256,files:Object.keys(stagedRootFiles).length,recheck};
}

function changedDownloads(before,after){
  const {scope}=bindMetadataBaseline(before);
  bindMetadataBaseline(after);
  check(same(before.context,after.context) && before.deploymentManifestSHA256===after.deploymentManifestSHA256
    && !Object.hasOwn(before.state,'localDownloadFingerprints') && !Object.hasOwn(after.state,'localDownloadFingerprints'),
  'CONTEXT');
  const old=before.state.raw.downloads, current=after.state.raw.downloads;
  check(current.length===old.length,'DOWNLOADS');
  const pending=new Map();
  for(const [i,row] of current.entries()){
    const prior=old[i];
    check(prior.id===row.id && same({...row,recordSHA256:prior.recordSHA256},prior),'DOWNLOADS');
    if(prior.recordSHA256===row.recordSHA256)continue;
    check(prior.state==='finished','DOWNLOADS');
    pending.set(row.id,{downloadId:row.id,beforeSHA256:prior.recordSHA256,afterSHA256:row.recordSHA256});
  }
  return {scope,pending};
}

function runtimeReviewRoot(){
  const runtime=paths.absolute(process.env.NEXUS_RUNTIME_WORKSPACE ?? paths.workspace,'NEXUS_RUNTIME_WORKSPACE');
  return path.join(runtime,'local-state','vortex-agent-build','collection-review');
}

export async function captureRestartCacheEvidence(read,packet,options){
  check(typeof read==='function' && packet?.before?.state && packet?.after?.state,'INPUT');
  try {
    return await capture(read,packet,options);
  } catch(error) {
    // Filesystem failures can include the full absolute path. Keep the
    // diagnostic usable without copying the path into a caller's report.
    if (typeof error?.path==='string' && /^E[A-Z0-9_]+$/.test(error.code))
      throw Object.assign(Error('TRACKED_RESTART_CACHE_FILE_UNAVAILABLE'),{code:error.code});
    throw error;
  }
}

async function capture(read,packet,{run,reviewRoot=runtimeReviewRoot()}={}){
  const {before,after,priorHost,host,rendererLog,requestIds}=structuredClone(packet);
  const {scope,pending}=changedDownloads(before,after);
  check(pending.size<=32,'LIMIT');
  check(cacheRequestIds(requestIds,pending.size),'REQUESTS');
  const priorBinding=initialCacheHostBinding(priorHost),binding=initialCacheHostBinding(host);
  check(priorHost.main.exe===host.main.exe && BigInt(priorBinding.rendererGeneration)<BigInt(binding.mainGeneration),
    'HOST_TRANSITION');
  const {context,deploymentManifestSHA256}=before;
  const roots={game:context.gamePath,stage:context.stagingPath,downloads:context.downloadPath,
    filesystemIds:context.filesystemIds};
  async function stable(){
    check(same(readCacheHost(run),host),'HOST');
    await readTrackedContext(read,context);
    const preflight=await read('read_native_preflight',{});
    check(preflight?.nativeEffects===false && preflight.appVersion?.available===true
      && preflight.appVersion.value==='2.12.0' && same(preflight.context,context),'PREFLIGHT');
    check(same(await read('read_collection_release_state',scope),after.state),'STATE');
    assertTrackedOwnerRoots(roots);
    const disk=await observeOrdinary(path.join(roots.game,'vortex.deployment.json'),16*1024**2);
    check(disk.sha256===deploymentManifestSHA256,'MANIFEST');
    return disk.generation;
  }
  const manifestGeneration=await stable();
  const inventory=structuredClone(await read('read_cleanup_inventory',scope));
  check(inventory?.metadataOnly===true && inventory.removalSupported===false && Array.isArray(inventory.rows)
    && Array.isArray(inventory.archives) && inventory.gameId===scope.gameId && inventory.profileId===scope.profileId,
  'INVENTORY');
  const checks=[], proof=new Map(), installedAt=new Map();
  for(const requestId of requestIds){
    const rec=structuredClone(await read('reconcile_operation',{requestId}));
    check(rec?.attempt?.requestId===requestId,'REQUEST');
    const {downloadId,modId}=rec.completion??{},row=pending.get(downloadId);
    const owner=before.state.raw.mods.find(m=>m.archiveId===downloadId);
    check(row && pending.delete(downloadId) && owner?.id===modId && owner.state==='installed'
      && owner.installationPath===modId && owner.attributes?.downloadGame===scope.gameId,'OWNER');
    const collection=owner.type==='collection';
    verifyCacheReceipt(rec,collection?'stage_reviewed_collection':'install_local_archive');
    check(rec.protocol===rec.attempt.protocol && rec.interlockCleared===false && rec.deployment===null
      && same(rec.enabledFlags,[]) && Date.parse(rec.completion.at)<Date.parse(host.main.creationCim),'RECEIPT');
    assertTrackedOwnerRoots(roots);
    const disk=collection?await captureCollectionFiles(context,rec,reviewRoot):captureLocalFiles(context,rec);
    check(disk.md5===owner.attributes.fileMD5 && disk.files===rec.completion.payloadFilesVerified,'FILES');
    checks.push(disk.recheck);
    Object.assign(row,{reportedArchiveSHA256:disk.sha256,reportedFiles:disk.files});
    if(!collection)verifyLocalBinding(before,row,rec);
    verifyInitialCacheOwner({before,after,inventory},owner,row,rec,disk.size);
    proof.set(downloadId,{...row,modId,md5:disk.md5});
    installedAt.set(downloadId,rec.completion.at);
  }
  const window={start:Date.parse(host.renderer.creationCim),end:Date.now()};
  const lookups=lookupIds(rendererLog,proof,installedAt,window);
  check(!pending.size && lookups.size===proof.size,'LOOKUP');
  const verifiedLocal=[...proof.values()].map(({downloadId,modId,beforeSHA256,afterSHA256})=>({
    downloadId,modId,beforeSHA256,afterSHA256,receiptVerified:true,archiveVerified:true,
    stagingVerified:true,lookupVerified:lookups.has(downloadId)}));
  const rows=compareCleanupSnapshots(before.state,after.state,{inventory,verifiedLocal});
  check(await stable()===manifestGeneration,'MANIFEST');
  for(const verify of checks)verify();
  assertTrackedOwnerRoots(roots);
  check(same(readCacheHost(run),host),'HOST');
  return {schema:'restart-cache-evidence/1',status:'evidence_only',priorHost:priorBinding,host:binding,...scope,
    beforeStateSHA256:before.stateSHA256,afterStateSHA256:after.stateSHA256,deploymentManifestSHA256,
    rendererLogSHA256:createHash('sha256').update(rendererLog).digest('hex'),
    rows:rows.map(row=>{
      const {installSHA256,reportedArchiveSHA256,reportedFiles}=proof.get(row.downloadId);
      return {...row,installSHA256,reportedArchiveSHA256,reportedFiles};
    }),nativeEffects:false,diskDeploymentVerified:false,settlementAllowed:false,retryAllowed:false,resumeSupported:false};
}
