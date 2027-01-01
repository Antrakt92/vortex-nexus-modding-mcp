import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {validateLocalArchiveName} from './local-archive-policy.cjs';
import {packageProof,verifyStagedPayload} from './local-archive-install.cjs';
import {assertTrackedOwnerRoots} from './tracked-owner-host.mjs';
import {readTrackedStockHost} from './tracked-owner-start.mjs';
import {readTrackedContext,trackedSnapshotReader} from './tracked-owner-markers.mjs';
import {inspectDriftedRegistration} from './tracked-owner-persisted-readback.mjs';
import {cacheRequestIds,inspectInitialCacheRegistration,verifyCacheReceipt} from './tracked-metadata-review.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_DRIFT_'+code);};

export function readCacheHost(run){
  const {listenerPid,processes}=readTrackedStockHost({run});
  const main=processes.find(p=>p.role==='main');
  const renderer=processes.find(p=>p.pid===listenerPid);
  check(main && renderer?.role==='renderer' && renderer.parent===main.pid
    && processes.every(p=>p.exe===main.exe && (p.role!=='main' || p===main))
    && BigInt(renderer.generation)>=BigInt(main.generation),'CAPTURE_HOST');
  return {main,renderer};
}

// Only inspect the managed copy. Never follow a historical source path.
export function captureLocalFiles(context,rec){
  const {modId}=rec.completion;
  const {size,sha256,archivePath}=rec.attempt.parameters;
  const name=modId+'.zip';
  check(validateLocalArchiveName(name)===modId && path.basename(archivePath)===name,'CAPTURE_OWNER');
  const pkg=packageProof({archivePath:path.join(context.downloadPath,name),size,sha256});
  try{
    const stage=verifyStagedPayload(path.join(context.stagingPath,modId),pkg);
    pkg.verify();
    return {md5:pkg.md5,sha256,size,files:pkg.payloadFiles,recheck(){pkg.verifyPath(true);stage(true);}};
  }finally{pkg.close();}
}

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
    && cacheRequestIds(requestIds,rows.length),'CAPTURE_SCOPE');
  input.host=readCacheHost(run);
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
    verifyCacheReceipt(rec,'install_local_archive');
    check(attempt.requestId===requestId,'RECEIPT');
    const {modId,downloadId}=completion,delta=pending.get(downloadId);
    const {archivePath,size,sha256}=attempt.parameters;
    check(delta && pending.delete(downloadId)
      && same(attempt.parameters,{...before.context,requestId,archivePath,size,sha256})
      && before.state.raw.mods.some(m=>m.id===modId && m.archiveId===downloadId
        && m.installationPath===modId),'CAPTURE_OWNER');
    assertTrackedOwnerRoots(plan);
    const {md5,files,recheck:verify}=captureLocalFiles(before.context,rec);
    recheck.push(verify);
    proofs.push({id:downloadId,owner:modId,md5,sha256,files,
      differences:[],before:delta.beforeSHA256,after:delta.afterSHA256});
    input.localInstalls.push(rec);
  }
  input.archiveProofText=JSON.stringify(proofs);
  input.archiveProofSHA256=createHash('sha256').update(input.archiveProofText).digest('hex');
  const comparison=inspectInitialCacheRegistration(input);
  await stable();
  for(const verify of recheck)verify();
  assertTrackedOwnerRoots(plan);
  check(same(input.host,readCacheHost(run)),'CAPTURE_HOST_CHANGED');
  return {input,comparison};
}
