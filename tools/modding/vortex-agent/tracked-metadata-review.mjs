import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {validCompletion} from './receipts.cjs';
import {LOCAL_DOWNLOAD,releaseRulesSHA256 as canonicalHash} from './collection-release-state.cjs';
import {diagnoseTrackedDownloadDrift,initialCacheFields} from './tracked-download-reconciliation.mjs';
import {inspectDriftedRegistration} from './tracked-owner-persisted-readback.mjs';
import {parseTrackedStartupCensus} from './tracked-owner-start.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_DRIFT_'+code);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Input is the pinned BEFORE and a fresh observation plus independently
// reviewed archive proof, scoped renderer log and original local-install
// reconciliations. Never manufacture an ordinary "unchanged" receipt.
export function reviewTrackedMetadata(input){
  return review(input,false);
}

function review(input,initial,window){
  const {before,after,localInstalls,archiveProofText}=input;
  check(typeof archiveProofText==='string','PROOF');
  check(before?.context?.filesystemIds && same(input.plan.filesystemIds,before.context.filesystemIds),'ROOTS');
  check(Array.isArray(localInstalls) && localInstalls.length>0 && localInstalls.length<=32,'RECEIPTS');
  const installedAt=new Map(localInstalls.map(r=>[r?.completion?.downloadId,r?.completion?.at]));
  const diagnosis=diagnoseTrackedDownloadDrift({...input,archiveProof:Buffer.from(archiveProofText)},installedAt,window);
  const {selectedMarkersVerified,installed}=inspectDriftedRegistration(input);
  const {rows}=diagnosis;
  if(!initial)check(rows.every(row=>row.metadataOnly===true),'LOCAL_UNEXPLAINED');
  check(localInstalls.length===rows.length,'RECEIPTS');
  const pending=new Map(rows.map(row=>[row.downloadId,row]));
  check(cacheRequestIds(localInstalls.map(rec=>rec?.attempt?.requestId),rows.length),'RECEIPT');
  for(const rec of localInstalls){
    const {attempt,completion}=rec;
    verifyCacheReceipt(rec,'install_local_archive');
    const proof=pending.get(completion.downloadId);
    check(proof && pending.delete(completion.downloadId),'BINDING');
    const original=verifyLocalBinding(before,proof,rec);
    if(initial)verifyInitialCacheOwner(input,original,proof,rec,attempt.parameters.size);
  }
  check(!pending.size,'RECEIPTS');
  if(initial)return {
    schema:'tracked-initial-cache-observation/1',status:'evidence_only',host:initialCacheHostBinding(input.host),
    gameId:before.context.gameId,profileId:before.context.profileId,
    beforeStateSHA256:before.stateSHA256,afterStateSHA256:after.stateSHA256,
    deploymentManifestSHA256:after.deploymentManifestSHA256,installed,rows,
    strictCode:diagnosis.reason,strictReadbackRefused:true,otherDownloadsUnchanged:false,
    rendererLogSHA256:diagnosis.rendererLogSHA256,
    profilesUnchanged:true,existingModsAndRulesUnchanged:true,markersSHA256:canonicalHash(input.downloadMarkers),
    retryAllowed:false,settlementAllowed:false,nativeEffects:false,deployedFilesVerified:false
  };
  return {schema:'tracked-metadata-review/1',status:'evidence_only',strictReadbackRefused:true,
    strictError:diagnosis.reason,selectedMarkersVerified,localInstallsVerified:localInstalls.length,
    beforeStateSHA256:before.stateSHA256,afterStateSHA256:after.stateSHA256,
    deploymentManifestSHA256:after.deploymentManifestSHA256,archiveProofSHA256:diagnosis.archiveProofSHA256,
    rendererLogSHA256:diagnosis.rendererLogSHA256,rows,
    retryAuthorized:false,settlementAuthorized:false,diskDeploymentVerified:false,nativeEffects:false};
}

export function cacheRequestIds(ids,count){
  return Array.isArray(ids) && ids.length===count && count>0 && count<=32
    && Array.from(ids).every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id))
    && new Set(ids.map(id=>id.toLowerCase())).size===count;
}

export function verifyCacheReceipt(rec,operation){
  const {attempt,completion}=rec;
  check(attempt?.operation===operation && validCompletion(completion,attempt)
    && rec.terminalOperationVerified===true && rec.adapterTerminalReceiptObserved===true
    && rec.incompleteCompletionObserved===false
    && (!Object.hasOwn(rec,'protocol') || rec.protocol===attempt.protocol)
    && (!Object.hasOwn(rec,'interlockCleared') || rec.interlockCleared===false)
    && (!Object.hasOwn(rec,'enabledFlags') || same(rec.enabledFlags,[]))
    && (!Object.hasOwn(rec,'deployment') || rec.deployment===null)
    && rec.interlock===null && rec.failure===null && same(rec.receiptIssues,[]),'RECEIPT');
}

// The receipt proves the initial disabled install. Reconciliation observes
// the current flag in the pinned profile, which may have changed since then.
export function verifyLocalBinding(before,proof,{attempt,completion,localInstall,download}){
  const {downloadId,modId}=completion;
  const original=before.state.raw.mods.find(mod=>mod.archiveId===downloadId);
  const snapshot=before.state.localDownloadFingerprints;
  const fields=snapshot?.rows.find(row=>row.downloadId===downloadId)?.fieldSHA256;
  const active=before.state.raw.profiles.find(p=>p.id===before.context.profileId).modState;
  const enabled=Object.hasOwn(active,modId)?active[modId]?.enabled:false;
  const params=attempt.parameters;
  check(original?.id===modId && proof.downloadId===downloadId
    && same(params,{...before.context,requestId:attempt.requestId,archivePath:params.archivePath,
      size:params.size,sha256:proof.reportedArchiveSHA256})
    && proof.reportedFiles===completion.payloadFilesVerified
    && (!snapshot || fields?.size===hash([snapshot.schema,downloadId,'size',params.size])
      && fields.fileMD5===hash([snapshot.schema,downloadId,'fileMD5',original.attributes.fileMD5]))
    && typeof enabled==='boolean' && original.enabled===enabled
    && same(localInstall,{modId,downloadId,installed:true,enabled,replayAllowed:false})
    && same(download,[{id:downloadId,state:'finished',terminalObserved:true}]),'BINDING');
  return original;
}

export function verifyInitialCacheOwner({before,after,inventory},owner,row,{attempt,completion},size){
  const {downloadId,beforeSHA256,afterSHA256}=row;
  const refs=inventory.rows.filter(r=>r.downloadId===downloadId);
  const archives=inventory.archives.filter(r=>r.downloadId===downloadId);
  const ref=refs[0],file=archives[0],a=owner.attributes;
  const old=before.state.raw.downloads.find(d=>d.id===downloadId);
  check(refs.length===1 && archives.length===1 && ref.modId===owner.id
    && ref.nexusModId===null && file.nexusModId===null && file.nexusFileId===null
    && ref.archiveBytes===size && file.archiveBytes===size && file.status==='held'
    && same(file.reasons,['OWNED','LOCAL_OR_UNKNOWN'])
    && owner.installationPath===owner.id && a.modId===undefined && a.fileId===undefined
    && [undefined,'unknown'].includes(a.source) && same(old.recordKeys,LOCAL_DOWNLOAD.keys)
    && !Object.hasOwn(old,'installedForOtherGame'),'LOCAL_OWNER');
  const changed=initialCacheFields(ref.initialCacheProof,beforeSHA256,afterSHA256);
  if(before.state.localDownloadFingerprints){
    const fields=state=>state.localDownloadFingerprints.rows.find(r=>r.downloadId===downloadId).fieldSHA256;
    const prior=fields(before.state),next=fields(after.state);
    const expected={'modInfo.source':'unknown','modInfo.meta.fileMD5':a.fileMD5,
      'modInfo.meta.fileSizeBytes':size,'modInfo.meta.gameId':before.context.gameId,'modInfo.meta.fileVersion':''};
    const delta=LOCAL_DOWNLOAD.fields.filter(k=>k.startsWith('modInfo.meta.') || changed.includes(k));
    check(row.remainderChanged && same(row.changedFields,delta)
      && delta.every(k=>prior[k]===null && next[k]!==null)
      && Object.entries(expected).every(([k,v])=>next[k]===hash([LOCAL_DOWNLOAD.schema,downloadId,k,v])),
    'INITIAL_FIELDS');
  }
  row.changedFields=changed;
  row.installSHA256=canonicalHash({attempt,completion,proof:ref.initialCacheProof});
}

// Keep absolute executable paths in the private input only.
export function initialCacheHostBinding(host){
  const {main,renderer}=host??{};
  check(main && renderer && same(host,{main,renderer}),'INITIAL_HOST');
  const processes=parseTrackedStartupCensus(JSON.stringify({schema:'tracked-owner-process-census/1',rows:[main,renderer]}));
  check(main.role==='main' && renderer.role==='renderer' && renderer.parent===main.pid && renderer.exe===main.exe
    && BigInt(renderer.generation)>=BigInt(main.generation)
    && processes.every(p=>Date.parse(p.creationCim)<=Date.now() && Date.parse(p.creationCim)===Number(BigInt(p.generation)/10000n)-11644473600000),
  'INITIAL_HOST');
  return {mainPid:main.pid,mainGeneration:main.generation,rendererPid:renderer.pid,
    rendererGeneration:renderer.generation,censusSHA256:canonicalHash(host)};
}

export function inspectInitialCacheRegistration(input,window){
  const {plan,inventory,before,after,downloadMarkers}=input;
  check(plan.schema==='tracked-owner-launch/1' && plan.appVersion==='2.12.0'
    && plan.rows.every(r=>r.format==='zip') && same(downloadMarkers.context,after.context)
    && inventory?.metadataOnly===true && inventory.removalSupported===false
    && inventory.gameId===plan.gameId && inventory.profileId===plan.profileId
    && Array.isArray(inventory.rows) && Array.isArray(inventory.archives)
    && [before,after].every(({state})=>!Object.hasOwn(state,'localDownloadFingerprints')
      || Array.isArray(state.localDownloadFingerprints?.rows)),
  'INITIAL_SCOPE');
  return review(input,true,window);
}

export function inspectInitialCacheRegistrationPair(plan,{candidate,stock},window){
  check(same(plan,candidate.plan) && same(plan,stock.plan),'INITIAL_PLAN');
  const first=inspectInitialCacheRegistration(candidate,window);
  const second=inspectInitialCacheRegistration(stock,window);
  check(candidate.host.main.exe===plan.exe && candidate.host.main.exe.toLowerCase()!==stock.host.main.exe.toLowerCase()
    && BigInt(first.host.rendererGeneration)<BigInt(second.host.mainGeneration),'INITIAL_HOST_PAIR');
  check(same({...first,host:second.host},second) && same(candidate.before,stock.before) && same(candidate.after,stock.after)
    && same(candidate.downloadMarkers,stock.downloadMarkers),'INITIAL_CHANGED');
  return second;
}
