import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {ownerKey,persistentSegment,reviewContext,safeComponent} from './owner-context.mjs';
import {verifyDownloadReceipt} from './tracked-owner-markers.mjs';
import { createToolCaller } from './session.mjs';
import { remote } from './bridge.mjs';
import { groupedReviewReads } from './plan-contract.mjs';
import { assertTrackedArchiveGeneration, assertTrackedOwnerRoots } from './tracked-owner-host.mjs';

const require = (condition, code) => { if (!condition) throw Error(code); };
const digest = value => createHash('sha256').update(value).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const maximumMailboxArchiveBytes = 256 * 1024 ** 2;
const downloadId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const contextKeys = ['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds'];

function reviewPackageScope(packages,owners,profileId){
  const validId=value=>!['__proto__','constructor','prototype'].includes(value.toLowerCase());
  const fields=['archiveFilename','bytes','downloadId','fileId','format','manifestSHA256','md5',
    'modId','requestId','sha256','version'];
  require(validId(profileId) && packages.every(p=>validId(p.downloadId) && isDeepStrictEqual(Object.keys(p).sort(),fields)
    && typeof p.requestId==='string' && /^[a-zA-Z0-9_-]{8,80}$/.test(p.requestId)
    && typeof p.version==='string' && p.version.length>0 && p.version.length<=80
    && !/\p{C}/u.test(p.version) && p.version.trim()===p.version
    && typeof p.md5==='string' && /^[a-f0-9]{32}$/.test(p.md5)
    && path.extname(p.archiveFilename).toLowerCase()===(p.format.startsWith('rar')?'.rar':'.'+p.format)),
  'TRACKED_WINDOW_REVIEW_INPUT');
  require(new Set(packages.map(p=>ownerKey(p.requestId))).size===packages.length
    && ['md5','sha256'].every(key=>new Set(packages.map(p=>p[key])).size===packages.length)
    && new Set(owners.map(ownerKey)).size===packages.length,'TRACKED_WINDOW_DUPLICATE');
  // The wildcard in the suffix mirrors stock refreshMods.ts, which
  // strips one arbitrary character before "installing" during discovery.
  require(owners.every(id=>persistentSegment(id) && safeComponent(id) && validId(id)
    && id.toLowerCase()!=='__folder_managed_by_vortex' && /^[\x20-\x7e]+$/.test(id)
    && !(/^(?:0|[1-9]\d{0,9})$/.test(id) && Number(id)<0xffffffff)
    && !/^(?:com|lpt)0\s*(?:\.|$)/i.test(id) && !/.installing$/i.test(id)),
    'TRACKED_WINDOW_OWNER_NAME');
}

function checkRouteState(context,state,native,automation){
  const {activity,appVersion,updater}=native;
  require(appVersion?.available===true && appVersion.value==='2.12.0','TRACKED_WINDOW_VERSION_UNSUPPORTED');
  require(state.gameId===context.gameId && state.profileId===context.profileId && state.nativeEffects===false
    && state.raw?.profiles?.some(p=>p.id===context.profileId && p.gameId===context.gameId)
    && Array.isArray(state.raw.mods) && Array.isArray(state.raw.downloads),'TRACKED_WINDOW_INVENTORY');
  require(state.raw.profiles.length<=2000 && state.raw.mods.length<=10000
    && state.raw.profiles.reduce((count,p)=>count+(p.gameId===context.gameId?Object.keys(p.modState??{}).length:0),0)<=50000,
  'TRACKED_WINDOW_INVENTORY_LIMIT');
  require(updater?.available===true && updater.state==='idle','TRACKED_WINDOW_UPDATER');
  require(activity?.available===true && activity.runningToolCount===0 && activity.modActivityCount===0
    && activity.otherActivityCount===0 && activity.deploying===false && activity.purging===false
    && state.raw.downloads.every(row=>['finished','failed','paused','redirect'].includes(row?.state))
    && native.activeCollection===false && automation.idle===true
    && activity.deploymentPending===false && typeof automation.pendingDeployment==='boolean'
    && automation.gameId===context.gameId && automation.profileId===context.profileId && automation.nativeEffects===false,'TRACKED_WINDOW_BUSY');
  require(state.automation.deploy===false && automation.enabled===false,'TRACKED_WINDOW_AUTO_DEPLOY');
}

function checkOriginal(context,row,ownerId,proof,raw){
  require(proof.gameId===context.gameId && proof.profileId===context.profileId && proof.downloadId===row.downloadId
    && proof.nexusModId===row.modId && proof.nexusFileId===row.fileId && proof.sha256===row.sha256
    && proof.size===row.bytes && proof.md5===row.md5 && proof.nativeEffects===false
    && proof.installSupported===false,'TRACKED_WINDOW_PROOF_SCOPE');
  const matches=raw.downloads.filter(item=>item.id===row.downloadId);
  require(matches.length===1 && matches[0].state==='finished' && Array.isArray(matches[0].recordKeys)
    && !matches[0].recordKeys.includes('installed'),'TRACKED_WINDOW_ASSOCIATED');
  require(!matches[0].recordKeys.includes('fileMD5') || proof.trackedMD5Verified===true,
    'TRACKED_WINDOW_UNVERIFIED_MD5');
  const claims=value=>{
    if(typeof value!=='string')return false;
    const leaf=value.replace(/.installing$/i,'');
    return ownerKey(leaf)===ownerKey(ownerId) || leaf.toLowerCase()===ownerId.toLowerCase();
  };
  require(!raw.mods.some(mod=>mod.state==='installing' || mod.nativeIdMismatch===true || claims(mod.id) || claims(mod.installationPath)
      || (mod.attributes?.fileMD5!==undefined && (typeof mod.attributes.fileMD5!=='string'
        || mod.attributes.fileMD5.toLowerCase()===row.md5)))
    && raw.profiles.every(p=>p.modState && typeof p.modState==='object' && !Array.isArray(p.modState)
      && !Object.keys(p.modState).some(claims)),'TRACKED_WINDOW_OWNER_CONFLICT');
}

export function validateTrackedPackages(packages,profileId,reviewRoute=true) {
  require(downloadId(profileId) && Array.isArray(packages) && packages.length >= 1 && packages.length <= 8,
    'TRACKED_WINDOW_SCOPE');
  require(new Set(packages.map(row=>row.downloadId)).size === packages.length
    && new Set(packages.map(row=>row.fileId)).size === packages.length,
    'TRACKED_WINDOW_DUPLICATE');
  for (const row of packages) require(downloadId(row.downloadId) && [row.modId,row.fileId,row.bytes].every(positive)
    && row.bytes<=maximumMailboxArchiveBytes
    && sha(row.sha256) && sha(row.manifestSHA256) && ['zip','7z','rar4','rar5'].includes(row.format)
    && typeof row.archiveFilename === 'string' && /^[^ .<>:"/\\|?*~\x00-\x1f][^<>:"/\\|?*~\x00-\x1f]{0,192}\.(zip|7z|rar)$/i.test(row.archiveFilename),
  'TRACKED_WINDOW_ORIGINAL');
  const ownerIds=packages.map(({archiveFilename})=>path.basename(archiveFilename,path.extname(archiveFilename)));
  require(ownerIds.every(id=>id===id.trim() && !id.endsWith('.') && !/\.installing$/i.test(id)),
    'TRACKED_WINDOW_OWNER_NAME');
  require(new Set(ownerIds.map(id=>id.toLowerCase())).size===ownerIds.length,
    'TRACKED_WINDOW_DUPLICATE_OWNER');

  if(reviewRoute)reviewPackageScope(packages,ownerIds,profileId);
  return ownerIds;
}

// Each window owns its reader. Check the advertised capability once for all
// parallel originals; a newer CLI can be connected to an older adapter.
export function createTrackedWindowReader(transport) {
  const call=createToolCaller(transport);
  let capability;
  async function checkClaims(){
    const inventory=await transport('tools/list',{});
    const tools=Array.isArray(inventory?.tools)
      ? inventory.tools.filter(t=>t?.name==='read_tracked_nexus_original') : [];
    const key=tools[0]?.inputSchema?.properties?.requireUnclaimed;
    require(tools.length===1 && (key?.const===true || isDeepStrictEqual(key?.enum,[true])),
      'TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE');
  }
  return async (name,args)=>{
    if(name==='read_tracked_nexus_original' && args?.requireUnclaimed===true){
      capability??=checkClaims();
      await capability;
    }
    return call(name,args);
  };
}

/** Read-only observation. This never approves a renderer or starts file custody. */
export async function inspectTrackedOwnerWindow(packages, profileId, reader, {includeBaseline=false,reviewRoute=false,payloadBytes,patchSource,localDownloadIds,signal:caller}={}) {
  const stop=new AbortController();
  const signal=caller?AbortSignal.any([caller,stop.signal]):stop.signal;
  signal.throwIfAborted();
  // Abort only this observation's HTTP requests. An injected reader may
  // ignore cancellation, so drain every started read before returning.
  require(reader===undefined || typeof reader==='function','TRACKED_WINDOW_READER');
  const read=reader??createTrackedWindowReader((method,params)=>remote(method,params,undefined,undefined,signal));
  async function guarded(fn){
    signal.throwIfAborted();
    try{
      const value=await fn();
      signal.throwIfAborted();
      return value;
    }catch(error){
      stop.abort(error);
      throw signal.reason;
    }
  }
  async function join(promises){
    // The promises are already running. Attach handlers even if a reader
    // synchronously aborted while the argument array was being constructed.
    const results=await Promise.all(promises.map(p=>p.catch(error=>stop.abort(error))));
    signal.throwIfAborted();
    return results;
  }
  const call=(tool,args)=>guarded(async()=>structuredClone(await read(tool,structuredClone(args))));

  packages=structuredClone(packages);
  const ownerIds=validateTrackedPackages(packages,profileId,reviewRoute);
  if(localDownloadIds!==undefined){
    localDownloadIds=structuredClone(localDownloadIds);
    require(Array.isArray(localDownloadIds) && localDownloadIds.length>=1 && localDownloadIds.length<=32
      && new Set(localDownloadIds).size===localDownloadIds.length
      && Array.from(localDownloadIds).every(id=>downloadId(id)
        && !['__proto__','constructor','prototype'].includes(id.toLowerCase())
        && !packages.some(p=>p.downloadId===id)),'TRACKED_WINDOW_LOCAL_SELECTION');
  }
  let route,zipRows,patched;
  require(patchSource===undefined || reviewRoute===true && payloadBytes===undefined,'TRACKED_WINDOW_PATCH_MODE');
  require(payloadBytes===undefined || reviewRoute===true,'TRACKED_WINDOW_PAYLOAD_MODE');
  if(reviewRoute){
    if(payloadBytes!==undefined){
      require(Buffer.isBuffer(payloadBytes) && payloadBytes.length<=16*1024*1024,'TRACKED_WINDOW_PAYLOAD_INPUT');
      payloadBytes=Buffer.from(payloadBytes);
    }
    if(patchSource!==undefined){
      const source=structuredClone(patchSource);
      const {prepareTrackedUpdate}=await import('./tracked-update-plan.mjs');
      const {windows,report}=prepareTrackedUpdate({profileId,sources:[source]});
      require(report.status==='review_required' && source.kind==='patched'
        && isDeepStrictEqual(windows[0].packages,packages),'TRACKED_WINDOW_PATCH_SCOPE');
      patched=windows[0];
      route={kind:'patched',candidateAsarSHA256:windows[0].candidateAsarSHA256,
        manifestSHA256:windows[0].payloadSHA256,patchesReviewed:windows[0].patches};
    }else route=(await import('./tracked-owner-start.mjs')).plainRenderer212(packages);
    if(payloadBytes!==undefined){
      const {bindZipReview}=await import('./tracked-zip-review.mjs');
      zipRows=bindZipReview(packages,payloadBytes);
    }
  }
  const health=await call('health',{});
  const scope={gameId:'cyberpunk2077',profileId};
  require(health.gameId === scope.gameId && health.profileId === profileId, 'TRACKED_WINDOW_PROFILE_CHANGED');
  const context=Object.fromEntries(contextKeys.map(key=>[key,health[key]]));
  const verifyRoots=()=>{
    reviewContext(context,'TRACKED_WINDOW_ROOTS');
    assertTrackedOwnerRoots({game:path.resolve(context.gamePath),stage:path.resolve(context.stagingPath),
      downloads:path.resolve(context.downloadPath),filesystemIds:context.filesystemIds});
  };
  if(route)verifyRoots();
  const readState=async()=>{
    if(!localDownloadIds)return call('read_collection_release_state',scope);
    const state=await call('read_collection_release_state',{...scope,localDownloadIds});
    const {validateLocalDownloadFingerprints}=await import('./tracked-download-reconciliation.mjs');
    validateLocalDownloadFingerprints(state,localDownloadIds);
    return state;
  };
  const manifestPath=path.join(context.gamePath,'vortex.deployment.json');
  let manifestGeneration;
  const readManifest=async()=>{
    signal.throwIfAborted();
    if(!route)return digest(await fs.readFile(manifestPath,{signal}));
    const {observeOrdinary}=await import('./tracked-owner-close-readiness.mjs');
    const {buffer,sha256,generation}=await observeOrdinary(manifestPath,16*1024*1024);
    require(buffer.length>0 && (manifestGeneration===undefined || manifestGeneration===generation),
      'TRACKED_WINDOW_MANIFEST');
    manifestGeneration=generation;
    return sha256;
  };
  const readAutomation=()=>call('read_deployment_automation',scope);
  const readNativeStatus=async()=>{
    const [host,collection,native]=await join([
      call('read_native_host_activity',scope),call('read_collection_health',{}),call('read_native_preflight',{}),
    ]);
    return {activity:host.activity,activeCollection:collection.collectionSession?.present,
      updater:native.updater,appVersion:native.appVersion};
  };
  const [before,manifest,nativeBefore,automation]=await join([
    readState(),readManifest(),readNativeStatus(),readAutomation(),
  ]);
  if(route)checkRouteState(context,before,nativeBefore,automation);
  const otherGames=route && Object.keys(before.otherGames??{}).length>0;
  const planned=await groupedReviewReads(packages,(row,index)=>guarded(async()=>{
    const proof=await call('read_tracked_nexus_original',{...context,downloadId:row.downloadId,
      ...(otherGames?{requireUnclaimed:true}:{}),
      nexusModId:row.modId,nexusFileId:row.fileId,size:row.bytes,sha256:row.sha256});
    require(proof.archiveSha256Verified === true && proof.format === row.format && sha(proof.archiveGenerationSHA256),
      'TRACKED_WINDOW_ARCHIVE_UNVERIFIED');
    require(sha(proof.archiveFilenameSHA256),'TRACKED_WINDOW_ARCHIVE_FILENAME_PROOF_UNAVAILABLE');
    require(proof.archiveFilenameSHA256===digest(row.archiveFilename),'TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED');
    const oldOwners=before.raw.mods.filter(owner=>Number(owner.attributes?.modId)===row.modId);
    const ownerId=ownerIds[index];
    if(route){
      require(!otherGames || proof.unclaimedAcrossGames===true,'TRACKED_WINDOW_OTHER_GAMES');
      checkOriginal(context,row,ownerId,proof,before.raw);
      const rec=await call('reconcile_operation',{requestId:row.requestId});
      try{
        verifyDownloadReceipt(rec,context,row.requestId,{downloadId:row.downloadId,size:row.bytes,
          sha256:row.sha256,nexusModId:row.modId,nexusFileId:row.fileId});
      }catch{throw Error('TRACKED_WINDOW_DOWNLOAD_RECEIPT');}
    }
    const occupied=before.raw.mods.some(owner=>owner.archiveId===row.downloadId
      || (Number(owner.attributes?.modId)===row.modId && Number(owner.attributes?.fileId)===row.fileId)
      || [owner.id,owner.installationPath].some(name=>name?.toLowerCase()===ownerId.toLowerCase()));
    const present=await join(['','.installing'].map(suffix=>fs.lstat(path.join(context.stagingPath,ownerId+suffix))
      .then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;})));
    return {ownerId,nexusModId:row.modId,nexusFileId:row.fileId,archiveName:row.archiveFilename,downloadId:row.downloadId,
      archiveSHA256:row.sha256,archiveBytes:row.bytes,archiveGenerationSHA256:proof.archiveGenerationSHA256,
      manifestSHA256:row.manifestSHA256,expectedEnabled:false,occupied:occupied||present.some(Boolean),
      oldOwners:oldOwners.map(owner=>({modId:owner.id,ruleHash:owner.ruleHash,recordSHA256:owner.recordSHA256}))};
  }));
  if(route){
    require(planned.every(row=>!row.occupied),'TRACKED_WINDOW_OCCUPIED');
    if(zipRows){
      const {inspectZipReview}=await import('./tracked-zip-review.mjs');
      route.archives=await inspectZipReview(context.downloadPath,planned,zipRows,signal);
      route.manifestSHA256=packages[0].manifestSHA256;
      route.decoderSHA256=route.archives[0].decoderSHA256;
    }
    if(patched){
      const {inspectCompiledPayload}=await import('./tracked-update-plan.mjs');
      route.compiledFilesVerified=await inspectCompiledPayload(patched,context,{signal});
    }
    if(route.kind==='jinguji-rar5'){
      const [row]=packages;
      const source=path.join(context.downloadPath,row.archiveFilename);
      assertTrackedArchiveGeneration(source,planned[0].archiveGenerationSHA256);
      const {proveTrackedPayload212}=await import('./tracked-native-payload.mjs');
      const proof=await proveTrackedPayload212(source,{bytes:row.bytes,sha256:row.sha256,format:row.format},route.files,signal);
      require(proof.archivePayloadVerified===true && proof.files.length===2
        && proof.decoderSHA256==='9a664d93966c888be7d4a3d585e9d71aee98afa70796188a6f4ee2d4457693a9',
        'TRACKED_WINDOW_DECODER');
      route.decoderSHA256=proof.decoderSHA256;
    }
  }
  const [after,newManifest,afterHealth,afterAutomation,nativeAfter]=await join([
    readState(),readManifest(),call('health',{}),readAutomation(),readNativeStatus(),
  ]);
  require(isDeepStrictEqual(nativeBefore,nativeAfter),'TRACKED_WINDOW_NATIVE_DRIFT');
  const protectedStateSHA256=digest(JSON.stringify(before));
  require(protectedStateSHA256===digest(JSON.stringify(after)) && manifest===newManifest
    && typeof automation.pendingDeployment==='boolean' && automation.enabled===before.automation.deploy
    && JSON.stringify(automation)===JSON.stringify(afterAutomation)
    && JSON.stringify(context)===JSON.stringify(Object.fromEntries(contextKeys.map(key=>[key,afterHealth[key]]))),
  'TRACKED_WINDOW_DRIFT');
  if(route){
    verifyRoots();
    const {inspectStageNames,inspectObservation}=await import('./tracked-owner-persisted-readback.mjs');
    inspectObservation({context,state:before,stateSHA256:protectedStateSHA256,deploymentManifestSHA256:manifest},profileId);
    await inspectStageNames(context.stagingPath,ownerIds,0);
  }
  for (const row of planned) {
    try {
      assertTrackedArchiveGeneration(path.join(context.downloadPath,row.archiveName),row.archiveGenerationSHA256);
    } catch (error) {
      throw new Error('TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED',{cause:error});
    }
  }
  const observation={schema:'tracked-side-by-side-window-observation/1',observedAtUTC:new Date().toISOString(),
    context,planned,deploymentManifestSHA256:manifest,protectedStateSHA256,
    ...nativeAfter,autoDeploy:before.automation.deploy,deploymentPending:automation.pendingDeployment,
    liveTransportVerified:false,approved:false};
  if(route)observation.routeReview={...route,requestIds:packages.map(row=>row.requestId),
    inputSHA256:digest(JSON.stringify(packages)),downloadReceiptsVerified:true,
    payloadFilesVerified:route.compiledFilesVerified??route.archives?.reduce((n,r)=>n+r.filesVerified,0)??route.files?.length??0,installationApproved:false,nativeEffects:false};
  if(includeBaseline) observation.baseline={context,state:before,stateSHA256:protectedStateSHA256,
    deploymentManifestSHA256:manifest};
  signal.throwIfAborted();
  return observation;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input,profileId,option,...extra]=process.argv.slice(2);
    const full=option==='--review-payload';
    const reviewRoute=full || option==='--review-route';
    require(path.isAbsolute(input ?? '') && (full?extra.length===1 && path.isAbsolute(extra[0])
      :!extra.length && [undefined,'--include-baseline','--review-route'].includes(option)),
      'Usage: tracked-owner-preflight.mjs ABSOLUTE_PLAN PROFILE_ID [--include-baseline|--review-route|--review-payload ABSOLUTE_PAYLOAD]');
    const {observeOrdinary}=await import('./tracked-owner-close-readiness.mjs');
    const document=parseStrictJSON((await observeOrdinary(input,2*1024*1024)).buffer,{maxBytes:2*1024*1024});
    if(reviewRoute)require(document && (isDeepStrictEqual(Object.keys(document),['packages'])
      || isDeepStrictEqual(Object.keys(document).sort(),['localDownloadIds','packages'])),
      'TRACKED_WINDOW_REVIEW_INPUT');
    const payloadBytes=full?(await observeOrdinary(extra[0],16*1024*1024)).buffer:undefined;
    const controller=new AbortController();
    const cancel=()=>controller.abort(Error('TRACKED_WINDOW_CANCELLED'));
    process.on('SIGINT',cancel);
    try {
      const result=await inspectTrackedOwnerWindow(document.packages,profileId,undefined,
        {includeBaseline:option!==undefined,reviewRoute,payloadBytes,localDownloadIds:document.localDownloadIds,signal:controller.signal});
      controller.signal.throwIfAborted();
      console.log(JSON.stringify(result,null,2));
    } finally { process.off('SIGINT',cancel); }
  } catch (error) {
    console.error(/^[A-Z][A-Z0-9_]{1,96}$/.test(error.message)?error.message:'TRACKED_WINDOW_PREFLIGHT_FAILED');
    process.exitCode=1;
  }
}
