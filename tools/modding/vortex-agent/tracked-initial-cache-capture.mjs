import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {validCompletion} from './receipts.cjs';
import {validateLocalArchiveName} from './local-archive-policy.cjs';
import {packageProof,verifyStagedPayload} from './local-archive-install.cjs';
import {assertTrackedOwnerRoots} from './tracked-owner-host.mjs';
import {readTrackedStockHost} from './tracked-owner-start.mjs';
import {readTrackedContext,trackedSnapshotReader} from './tracked-owner-markers.mjs';
import {inspectDriftedRegistration} from './tracked-owner-persisted-readback.mjs';
import {inspectInitialCacheRegistration} from './tracked-metadata-review.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_DRIFT_'+code);};

// Trusted SDK only. The offline stdin command never opens supplied paths.
// Use only the approved roots and the managed copy, never the source path
// recorded in the historical local installer request.
export async function captureInitialCacheRegistration(read,packet,{run}={}){
  const {plan,before,after,downloadMarkers,rendererLog,requestIds}=structuredClone(packet);
  const input={plan,before,after,downloadMarkers,rendererLog,localInstalls:[]};
  const {downloadDrift:{rows}}=inspectDriftedRegistration(input);
  const {gameId,profileId}=plan;
  check(plan.schema==='tracked-owner-launch/1' && plan.appVersion==='2.12.0'
    && plan.rows.every(r=>r.format==='zip') && same(plan.filesystemIds,before.context.filesystemIds)
    && Array.isArray(requestIds) && requestIds.length===rows.length
    && requestIds.every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id))
    && new Set(requestIds).size===rows.length,'CAPTURE_SCOPE');
  const sample=()=>{
    const {listenerPid,processes}=readTrackedStockHost({run});
    const main=processes.find(p=>p.role==='main');
    const renderer=processes.find(p=>p.pid===listenerPid);
    check(main && renderer?.role==='renderer' && renderer.parent===main.pid
      && processes.every(p=>p.exe===main.exe && (p.role!=='main' || p===main))
      && BigInt(renderer.generation)>=BigInt(main.generation),'CAPTURE_HOST');
    return {main,renderer};
  };
  input.host=sample();
  const snapshot=trackedSnapshotReader(read,before.context,before);
  const stable=async()=>{
    check(same(await snapshot(),after.state),'CAPTURE_CHANGED');
    await readTrackedContext(read,before.context);
    assertTrackedOwnerRoots(plan);
  };
  await stable();
  input.inventory=structuredClone(await read('read_cleanup_inventory',{gameId,profileId}));
  const pending=new Map(rows.map(row=>[row.downloadId,row]));
  const proofs=[],recheck=[];
  for(const requestId of requestIds){
    const rec=structuredClone(await read('reconcile_operation',{requestId}));
    const {attempt,completion}=rec;
    check(attempt?.operation==='install_local_archive' && attempt.requestId===requestId
      && validCompletion(completion,attempt),'RECEIPT');
    const {modId,downloadId}=completion,delta=pending.get(downloadId);
    const {archivePath,size,sha256}=attempt.parameters;
    const name=modId+'.zip';
    check(delta && pending.delete(downloadId) && validateLocalArchiveName(name)===modId
      && same(attempt.parameters,{...before.context,requestId,archivePath,size,sha256})
      && before.state.raw.mods.some(m=>m.id===modId && m.archiveId===downloadId
        && m.installationPath===modId),'CAPTURE_OWNER');
    assertTrackedOwnerRoots(plan);
    const pkg=packageProof({archivePath:path.join(plan.downloads,name),size,sha256});
    try{
      const stage=verifyStagedPayload(path.join(plan.stage,modId),pkg);
      pkg.verify();
      recheck.push(()=>{pkg.verifyPath(true);stage(true);});
      proofs.push({id:downloadId,owner:modId,md5:pkg.md5,sha256,files:pkg.payloadFiles,
        differences:[],before:delta.beforeSHA256,after:delta.afterSHA256});
    }finally{pkg.close();}
    input.localInstalls.push(rec);
  }
  input.archiveProofText=JSON.stringify(proofs);
  input.archiveProofSHA256=createHash('sha256').update(input.archiveProofText).digest('hex');
  const comparison=inspectInitialCacheRegistration(input);
  await stable();
  for(const verify of recheck)verify();
  assertTrackedOwnerRoots(plan);
  check(same(input.host,sample()),'CAPTURE_HOST_CHANGED');
  return {input,comparison};
}
