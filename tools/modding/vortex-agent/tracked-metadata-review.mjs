import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {validCompletion} from './receipts.cjs';
import {diagnoseTrackedDownloadDrift} from './tracked-download-reconciliation.mjs';
import {inspectDriftedRegistration} from './tracked-owner-persisted-readback.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_DRIFT_'+code);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Input is the pinned BEFORE and a fresh observation plus independently
// reviewed archive proof, scoped renderer log and original local-install
// reconciliations. Never manufacture an ordinary "unchanged" receipt.
export function reviewTrackedMetadata(input){
  const {before,after,localInstalls,archiveProofText}=input;
  check(typeof archiveProofText==='string','PROOF');
  check(before?.context?.filesystemIds && same(input.plan.filesystemIds,before.context.filesystemIds),'ROOTS');
  check(Array.isArray(localInstalls) && localInstalls.length>0 && localInstalls.length<=32,'RECEIPTS');
  const installedAt=new Map(localInstalls.map(r=>[r?.completion?.downloadId,r?.completion?.at]));
  const diagnosis=diagnoseTrackedDownloadDrift({...input,archiveProof:Buffer.from(archiveProofText)},installedAt);
  const {selectedMarkersVerified}=inspectDriftedRegistration(input);
  const {rows}=diagnosis;
  check(rows.every(row=>row.metadataOnly===true),'LOCAL_UNEXPLAINED');
  check(localInstalls.length===rows.length,'RECEIPTS');
  const pending=new Map(rows.map(row=>[row.downloadId,row]));
  const active=before.state.raw.profiles.find(p=>p.id===before.context.profileId).modState;
  const requests=new Set();
  for(const rec of localInstalls){
    const {attempt,completion,localInstall}=rec;
    check(attempt?.operation==='install_local_archive' && validCompletion(completion,attempt)
      && !requests.has(attempt.requestId) && rec.terminalOperationVerified===true
      && rec.adapterTerminalReceiptObserved===true && rec.incompleteCompletionObserved===false
      && (!Object.hasOwn(rec,'protocol') || rec.protocol===attempt.protocol)
      && (!Object.hasOwn(rec,'interlockCleared') || rec.interlockCleared===false)
      && (!Object.hasOwn(rec,'enabledFlags') || same(rec.enabledFlags,[]))
      && (!Object.hasOwn(rec,'deployment') || rec.deployment===null)
      && rec.interlock===null && rec.failure===null && same(rec.receiptIssues,[]),'RECEIPT');
    requests.add(attempt.requestId);
    const {downloadId,modId}=completion, proof=pending.get(downloadId);
    const original=before.state.raw.mods.find(mod=>mod.archiveId===downloadId);
    const snapshot=before.state.localDownloadFingerprints;
    const fields=snapshot.rows.find(row=>row.downloadId===downloadId)?.fieldSHA256;
    const params=attempt.parameters;
    // Completion proves the initial disabled install. Reconciliation observes
    // the current flag in the pinned profile, which may have changed since then.
    const enabled=Object.hasOwn(active,modId)?active[modId]?.enabled:false;
    check(proof && pending.delete(downloadId) && original?.id===modId
      && same(params,{...before.context,requestId:attempt.requestId,archivePath:params.archivePath,
        size:params.size,sha256:proof.reportedArchiveSHA256})
      && proof.reportedFiles===completion.payloadFilesVerified
      && fields?.size===hash([snapshot.schema,downloadId,'size',params.size])
      && fields.fileMD5===hash([snapshot.schema,downloadId,'fileMD5',original.attributes.fileMD5])
      && typeof enabled==='boolean' && original.enabled===enabled
      && same(localInstall,{modId,downloadId,installed:true,enabled,replayAllowed:false})
      && same(rec.download,[{id:downloadId,state:'finished',terminalObserved:true}]),'BINDING');
  }
  check(!pending.size,'RECEIPTS');
  return {schema:'tracked-metadata-review/1',status:'evidence_only',strictReadbackRefused:true,
    strictError:diagnosis.reason,selectedMarkersVerified,localInstallsVerified:requests.size,
    beforeStateSHA256:before.stateSHA256,afterStateSHA256:after.stateSHA256,
    deploymentManifestSHA256:after.deploymentManifestSHA256,archiveProofSHA256:diagnosis.archiveProofSHA256,
    rendererLogSHA256:diagnosis.rendererLogSHA256,rows,
    retryAuthorized:false,settlementAuthorized:false,diskDeploymentVerified:false,nativeEffects:false};
}
