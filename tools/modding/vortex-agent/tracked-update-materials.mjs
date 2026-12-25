import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {assertTrackedOwnerRoots,assertTrackedArchiveGeneration} from './tracked-owner-host.mjs';
import {withReviewedArchive212} from './tracked-native-payload.mjs';
import {checkTrackedObservation,matchesPlannedOwners,reviewDecoder212} from './tracked-owner-preflight.mjs';
import {inspectArchivePairs} from './tracked-zip-review.mjs';
import {persistentSegment,safeComponent} from './owner-context.mjs';
import {assertUpdatePlan} from './tracked-update-212.mjs';
import {updateRendererForSchema} from './tracked-update-renderers.mjs';
import {bindUpdatePayload} from './tracked-update-host.mjs';
import {isPatchedTaskFile,prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_UPDATE_'+code);};
const digest=(bytes,algorithm='sha256')=>createHash(algorithm).update(bytes).digest('hex');

// A reviewed file list names originals. The separately bound compiler output
// describes the installed tree. Never use a postimage as the decoder's input.
async function withOriginal(window,index,downloads,generation,consume,signal){
  const {archiveFilename,format,bytes,sha256,md5}=window.packages[index];
  const source=path.join(downloads,archiveFilename);
  const verify=()=>assertTrackedArchiveGeneration(source,generation);
  verify();
  const raw=await observeOrdinary(source,bytes);
  check(raw.buffer.length===bytes && raw.sha256===sha256 && digest(raw.buffer,'md5')===md5,'ARCHIVE');
  verify();
  const spec=window.rows[index].collectionInstallSpec;
  return withReviewedArchive212(source,{format,bytes,sha256},window.originals[index],async decoded=>{
    if(spec){
      const files=new Map(decoded.files.map(f=>[f.path,f]));
      for(const [name,crc] of Object.entries(spec.patches))
        check(files.get(name)?.crc32?.toUpperCase()===crc,'PATCH_CRC');
      for(const {path:name,md5} of spec.fileList){
        signal?.throwIfAborted();
        const file=files.get(name);
        check(file,'FILE_LIST');
        const original=await observeOrdinary(path.join(decoded.sourceRoot,file.sourceRelative),file.bytes);
        check(original.sha256===file.sha256 && digest(original.buffer,'md5')===md5,'FILE_LIST');
      }
    }
    verify();
    signal?.throwIfAborted();
    return consume(decoded);
  },signal);
}

async function verifyReplay(window,signal){
  if(!window.patched)return;
  const dir=path.dirname(window.patched.patchedPayloadFile);
  const read=async(name,pin,size)=>{
    signal?.throwIfAborted();
    const source=await observeOrdinary(path.join(dir,name),size??1024**2);
    check(source.sha256===pin && (size===undefined || size===source.buffer.length),'REPLAY_CHANGED');
    return source.buffer;
  };
  const document=async(name,pin)=>parseStrictJSON(await read(name,pin),{maxBytes:1024**2,maxTokens:1000000});
  const manifest=await document('PATCHED-PAYLOAD.json',window.patched.payloadSHA256);
  const receipt=await document('replay/NATIVE-HDIFF.json',manifest.nativeReplaySHA256);
  // patchedWindow reconstructs this exact plan (including all relative paths)
  // before these files are opened. Only compiler-derived paths are followed.
  const plan=await document('NATIVE-REPLAY-PLAN.json',receipt.planSHA256);
  const results=new Map(receipt.operations.map(op=>[op.id,op]));
  for(const op of plan.operations){
    const row=results.get(op.id);
    check(/^p[0-7]-\d{1,4}$/.test(op.id) && row?.output===op.id+'.patched'
      && /^original-[0-7]\/member-\d{4}$/.test(op.original.path)
      && op.patch.path==='original-'+op.id[1]+'/'+op.id+'.diff','REPLAY_PATH');
    await read(op.original.path,op.original.sha256,row.original.bytes);
    await read(op.patch.path,op.patch.sha256,row.patch.bytes);
    await read('replay/'+row.output,op.target.sha256,op.target.bytes);
  }
}

export async function inspectUpdateArchives(window,downloads,planned,signal){
  signal?.throwIfAborted();
  const size=window?.packages?.length;
  check(window?.kind==='reviewed-update' && size>=1 && size<=8
    && [window.packages,window.originals,window.rows,planned].every(a=>Array.isArray(a) && a.length===size),'INPUT');
  ({window,planned}=structuredClone({window,planned}));
  for(let i=0;i<size;i++){
    const name=window.packages[i]?.archiveFilename;
    check(safeComponent(name) && persistentSegment(name) && path.win32.basename(name)===name
      && planned[i] && window.rows[i]
      && Array.isArray(window.originals[i]),'INPUT');
  }
  check(!window.patched || isPatchedTaskFile(window.patched.patchedPayloadFile),'PATCH_ROOT');
  await verifyReplay(window,signal);
  return inspectArchivePairs(window.packages,'UPDATE',async(p,index)=>{
    const row=planned[index];
    check(p.fileId===row.nexusFileId && p.modId===row.nexusModId && p.archiveFilename===row.archiveName
      && p.downloadId===row.downloadId && p.bytes===row.archiveBytes && p.sha256===row.archiveSHA256,'INPUT');
    return withOriginal(window,index,downloads,row.archiveGenerationSHA256,({proof})=>({
      index,archiveSHA256:proof.archiveSHA256,filesVerified:proof.files.length,
      bytesVerified:proof.total,managedFiles:window.rows[index].files.length,
      proofSHA256:digest(JSON.stringify(proof)),decoderSHA256:proof.decoderSHA256,
    }),signal);
  },signal);
}

export function matchUpdateReview(plan,input){
  assertUpdatePlan(plan);
  const renderer=updateRendererForSchema(input?.schema);
  check(renderer && renderer===plan.appAsarSHA256 && input.profileId===plan.profileId,'REVIEW');
  const {windows:[window]}=prepareTrackedUpdate(input);
  check(window.rows.length===plan.rows.length,'REVIEW');
  const draft=prepareWindowRows(window,{context:{profileId:plan.profileId},
    deploymentManifestSHA256:plan.deploymentManifestSHA256,protectedStateSHA256:plan.updateBaselineSHA256,
    observedAtUTC:plan.rows[0].selection.installTime,planned:plan.rows.map(r=>({
      ownerId:r.selection.ownerId,archiveGenerationSHA256:r.archiveGenerationSHA256}))});
  check(draft.updateReviewSHA256===plan.updateReviewSHA256 && same(draft.rows,plan.rows)
    && draft.patchedPayloadFile===plan.patchedPayloadFile
    && draft.patchedPayloadSHA256===plan.patchedPayloadSHA256,'REVIEW');
  return window;
}

// Complete the whole batch before the first lock. Reopen each original under
// the lock and let the custody worker verify every exact destination byte.
export async function verifyUpdateInputs(input,root,signal){
  return (await inspectMaterials(input,root,signal)).stageRow;
}

async function inspectMaterials(input,root,signal){
  const plan=structuredClone(input);
  const file=path.join(root,'UPDATE-REVIEW.json');
  const maxBytes=48*1024**2;
  const start=await observeOrdinary(file,maxBytes);
  const window=matchUpdateReview(plan,parseStrictJSON(start.buffer,{maxBytes,maxTokens:2000000,maxDepth:64}));
  assertTrackedOwnerRoots(plan);
  let local=root;
  while(local!==path.dirname(local) && path.basename(local)!=='local-state')local=path.dirname(local);
  check(path.basename(local)==='local-state','ROOT');
  const archives=await inspectUpdateArchives(window,plan.downloads,plan.rows.map(row=>({
    nexusFileId:row.selection.nexusFileId,nexusModId:row.selection.nexusModId,archiveName:row.selection.fileName,
    archiveBytes:row.selection.size,downloadId:row.selection.downloadId,archiveSHA256:row.archiveSHA256,
    archiveGenerationSHA256:row.archiveGenerationSHA256})),signal);
  const compiled=await bindUpdatePayload(plan,local);
  const end=await observeOrdinary(file,maxBytes);
  check(start.sha256===end.sha256 && start.generation===end.generation,'REVIEW_CHANGED');
  assertTrackedOwnerRoots(plan);
  for(const row of plan.rows)
    assertTrackedArchiveGeneration(path.join(plan.downloads,row.selection.fileName),row.archiveGenerationSHA256);
  const stageRow=(index,stage)=>{
    const row=plan.rows[index],payload=compiled.get(row.selection.ownerId);
    check(!!row.collectionInstallSpec===!!payload,'PATCH_SCOPE');
    return withOriginal(window,index,plan.downloads,row.archiveGenerationSHA256,
      original=>stage(payload??original),signal);
  };
  return {stageRow,archives,window};
}

export function checkUpdateRoute(route,window){
  const files=rows=>rows.reduce((n,r)=>n+r.files.length,0);
  const compiled=window.patched?{compiledFilesVerified:files(window.patched.rows)}:{};
  const {archives,...fields}=route;
  check(same(fields,{kind:'reviewed-update',candidateAsarSHA256:window.candidateAsarSHA256,
    manifestSHA256:window.payloadSHA256,patchesReviewed:window.patches,...compiled,
    requestIds:window.packages.map(p=>p.requestId),inputSHA256:digest(JSON.stringify(window.packages)),
    downloadReceiptsVerified:true,payloadFilesVerified:files(window.rows),decoderSHA256:reviewDecoder212,
    installationApproved:false,nativeEffects:false}),'ROUTE');
  check(Array.isArray(archives) && archives.length===window.rows.length,'ARCHIVES');
  for(const [index,original] of window.originals.entries()){
    const item=archives[index];
    check(typeof item?.proofSHA256==='string' && /^[a-f0-9]{64}$/.test(item.proofSHA256)
      && same(item,{index,archiveSHA256:window.packages[index].sha256,filesVerified:original.length,
        bytesVerified:original.reduce((n,f)=>n+f.bytes,0),managedFiles:window.rows[index].files.length,
        proofSHA256:item.proofSHA256,decoderSHA256:reviewDecoder212}),'ARCHIVES');
  }
}

// Both the production start and the custody controller require the actual
// pinned transport review. A file-only verification cannot open that route.
export async function verifyReviewedUpdateWindow(input,root,signal,priorMainGeneration){
  const plan=structuredClone(input);
  const {inspectRecoveryBaseline}=await import('./tracked-recovery-capture.mjs');
  const {checkUpdateBaseline}=await import('./tracked-owner-persisted-readback.mjs');
  const {retainedUtcNs}=await import('./tracked-prestart-review.mjs');
  const baseline=path.join(root,'baseline.json');
  const {buffer,generation}=await observeOrdinary(baseline,64*1024**2);
  const {stageRow,window,archives}=await inspectMaterials(plan,root,signal);
  const doc=inspectRecoveryBaseline(plan,buffer,window.packages.map(p=>p.requestId));
  checkUpdateBaseline(plan,doc.baseline);
  checkTrackedObservation(doc.context,doc.baseline.state,doc);
  checkUpdateRoute(doc.routeReview,window);
  const observed=retainedUtcNs(doc.observedAtUTC,'TRACKED_UPDATE_BASELINE_TIME');
  check(plan.appAsarSHA256===window.candidateAsarSHA256 && doc.deploymentPending===plan.deploymentPending
    && doc.baseline.state.automation.deploy===false
    && doc.approved===false && doc.liveTransportVerified===false && same(archives,doc.routeReview.archives)
    && matchesPlannedOwners(doc,window.packages)
    && (priorMainGeneration===undefined || observed>=(BigInt(priorMainGeneration)-116444736000000000n)*100n)
    && observed<=retainedUtcNs(plan.rows[0].selection.installTime,'TRACKED_UPDATE_BASELINE_TIME'),'BASELINE');
  const after=await observeOrdinary(baseline,64*1024**2);
  check(after.sha256===plan.preflightSHA256 && after.generation===generation,'BASELINE_CHANGED');
  return stageRow;
}
