import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {ownerKey,persistentSegment,reviewContext,safeComponent,discoveredLeaf} from './owner-context.mjs';
import downloadIdentity from './download-identity.cjs';
import {verifyDownloadReceipt,visibleDownloadLinks,assertNoCompetingMarker} from './tracked-owner-markers.mjs';
import { createToolCaller } from './session.mjs';
import { remote, supportsUnclaimedOriginal } from './bridge.mjs';
import { groupedReviewReads } from './plan-contract.mjs';
import { assertTrackedArchiveGeneration, assertTrackedOwnerRoots } from './tracked-owner-host.mjs';
import {checkUpdateGrowth} from './tracked-update-renderers.mjs';

const require = (condition, code) => { if (!condition) throw Error(code); };
const digest = value => createHash('sha256').update(value).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
export const reviewDecoder212='9a664d93966c888be7d4a3d585e9d71aee98afa70796188a6f4ee2d4457693a9';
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
    && new Set([...owners,...packages.map(p=>p.downloadId)].map(ownerKey)).size===2*packages.length,'TRACKED_WINDOW_DUPLICATE');
  // The wildcard in the suffix mirrors stock refreshMods.ts, which
  // strips one arbitrary character before "installing" during discovery.
  require(owners.every(id=>persistentSegment(id) && safeComponent(id) && validId(id)
    && id.toLowerCase()!=='__folder_managed_by_vortex' && /^[\x20-\x7e]+$/.test(id)
    && !(/^(?:0|[1-9]\d{0,9})$/.test(id) && Number(id)<0xffffffff)
    && !/^(?:com|lpt)0\s*(?:\.|$)/i.test(id) && !/.installing$/i.test(id)),
    'TRACKED_WINDOW_OWNER_NAME');
}

export function checkTrackedObservation(context,state,native){
  const {activity,appVersion,updater}=native;
  require(appVersion?.available===true && appVersion.value==='2.12.0','TRACKED_WINDOW_VERSION_UNSUPPORTED');
  require(state.gameId===context.gameId && state.profileId===context.profileId && state.nativeEffects===false
    && state.raw?.profiles?.some(p=>p.id===context.profileId && p.gameId===context.gameId)
    && Array.isArray(state.raw.mods) && Array.isArray(state.raw.downloads)
    && Number.isSafeInteger(state.raw.gameDownloads) && state.raw.gameDownloads>=0
    && state.raw.gameDownloads<=state.raw.downloads.length,'TRACKED_WINDOW_INVENTORY');
  require(state.raw.profiles.length<=2000 && state.raw.mods.length<=10000
    && state.raw.profiles.reduce((count,p)=>count+(p.gameId===context.gameId?Object.keys(p.modState??{}).length:0),0)<=50000,
  'TRACKED_WINDOW_INVENTORY_LIMIT');
  require(updater?.available===true && updater.state==='idle','TRACKED_WINDOW_UPDATER');
  require(activity?.available===true && activity.runningToolCount===0 && activity.modActivityCount===0
    && activity.otherActivityCount===0 && activity.deploying===false && activity.purging===false
    && state.raw.downloads.every(row=>['finished','failed','paused','redirect'].includes(row?.state))
    && native.activeCollection===false && activity.deploymentPending===false,'TRACKED_WINDOW_BUSY');
}

const ownerEvidence=owner=>({modId:owner.id,ruleHash:owner.ruleHash,recordSHA256:owner.recordSHA256});

export function matchesPlannedOwners(doc,packages){
  return doc.planned.length===packages.length && doc.planned.every((r,i)=>
    r.manifestSHA256===packages[i].manifestSHA256 && isDeepStrictEqual(r.oldOwners,
      doc.baseline.state.raw.mods.filter(m=>Number(m.attributes?.modId)===r.nexusModId).map(ownerEvidence)));
}

export async function readTrackedWindowState(call,scope,localDownloadIds){
  if(!localDownloadIds)return call('read_collection_release_state',scope);
  const state=await call('read_collection_release_state',{...scope,localDownloadIds});
  const {validateLocalDownloadFingerprints}=await import('./tracked-download-reconciliation.mjs');
  validateLocalDownloadFingerprints(state,localDownloadIds);
  return state;
}

export async function readTrackedNativeStatus(call,context,reviewRoute,join){
  const scope={gameId:context.gameId,profileId:context.profileId};
  const [host,collection,native]=await join([
    call('read_native_host_activity',scope),call('read_collection_health',{}),call('read_native_preflight',{}),
  ]);
  if(reviewRoute)require(isDeepStrictEqual(native.context,context) && native.nativeEffects===false
    && host.gameId===scope.gameId && host.profileId===scope.profileId && host.nativeEffects===false,
    'TRACKED_WINDOW_NATIVE_CONTEXT');
  return {activity:host.activity,activeCollection:collection.collectionSession?.present,
    updater:native.updater,appVersion:native.appVersion};
}

export function checkRouteState(context,state,native,automation){
  checkTrackedObservation(context,state,native);
  require(automation.idle===true && typeof automation.pendingDeployment==='boolean'
    && automation.gameId===context.gameId && automation.profileId===context.profileId && automation.nativeEffects===false,'TRACKED_WINDOW_BUSY');
  require(state.automation.deploy===false && automation.enabled===false,'TRACKED_WINDOW_AUTO_DEPLOY');
}

// Private to one observation. Index the old owners in source order and
// retain both stock name comparisons, including inactive profile flags.
function indexOwnerCatalog(raw) {
  const claims=new Set(),lower=new Set(),digests=new Set(),byMod=new Map();
  const downloads=new Map(),duplicates=new Set(),archives=new Set();
  let busy=false;
  function claim(value){
    if(typeof value!=='string')return;
    const leaf=discoveredLeaf(value);
    claims.add(ownerKey(leaf));
    lower.add(leaf.toLowerCase());
  }
  for(const item of raw.downloads){
    if(downloads.has(item.id))duplicates.add(item.id);
    downloads.set(item.id,item);
  }
  for(const mod of raw.mods){
    const id=Number(mod.attributes?.modId),md5=mod.attributes?.fileMD5;
    if(!byMod.has(id))byMod.set(id,[]);
    byMod.get(id).push(mod);
    if(typeof mod.archiveId==='string')archives.add(ownerKey(mod.archiveId));
    claim(mod.id);
    claim(mod.installationPath);
    if(typeof md5==='string')digests.add(md5.toLowerCase());
    else if(md5!==undefined)busy=true;
    if(mod.state==='installing' || mod.nativeIdMismatch===true)busy=true;
  }
  for(const {modState} of raw.profiles){
    if(!modState || typeof modState!=='object' || Array.isArray(modState))busy=true;
    else for(const id of Object.keys(modState))claim(id);
  }
  return {claims,lower,digests,byMod,archives,downloads,duplicates,busy};
}

function checkOriginal(context,row,proof,catalog){
  require(proof.gameId===context.gameId && proof.profileId===context.profileId && proof.downloadId===row.downloadId
    && proof.nexusModId===row.modId && proof.nexusFileId===row.fileId && proof.sha256===row.sha256
    && proof.size===row.bytes && proof.md5===row.md5 && proof.nativeEffects===false
    && proof.installSupported===false,'TRACKED_WINDOW_PROOF_SCOPE');
  require(!catalog.downloads.get(row.downloadId).recordKeys.includes('fileMD5') || proof.trackedMD5Verified===true,
    'TRACKED_WINDOW_UNVERIFIED_MD5');
}

function checkAvailable(catalog,row,ownerId){
  require(!catalog.duplicates.has(row.downloadId),'TRACKED_WINDOW_ASSOCIATED');
  const target=catalog.downloads.get(row.downloadId);
  require(target?.state==='finished' && Array.isArray(target.recordKeys)
    && !target.recordKeys.includes('installed'),'TRACKED_WINDOW_ASSOCIATED');
  require(!catalog.busy && !catalog.claims.has(ownerKey(ownerId)) && !catalog.lower.has(ownerId.toLowerCase())
    && !catalog.digests.has(row.md5),'TRACKED_WINDOW_OWNER_CONFLICT');
}

// Persistence needs a positive marker witness for each selected archive.
// Check the same view before registration, even in a marker-free catalog.
// Receipt and original checks still prove uniqueness beyond a legacy prefix.
function checkVisibleSelections(links,frames,gameId){
  const byId=new Map(),pairs=new Map();
  for(const link of links){
    byId.set(link.id,link);
    if(!link.identityVerified)continue;
    const key=link.nexusModId+':'+link.nexusFileId;
    pairs.set(key,(pairs.get(key)??0)+1);
  }
  for(const {packages} of frames)for(const {downloadId,modId,fileId,bytes} of packages){
    const link=byId.get(downloadId);
    require(link,'TRACKED_WINDOW_DOWNLOAD_NOT_VISIBLE');
    require(link.gameId===gameId && link.identityVerified===true && link.identityAmbiguous===false
      && link.nexusModId===modId && link.nexusFileId===fileId && link.size===bytes
      && link.state==='finished' && link.installedModId===undefined,'TRACKED_WINDOW_DOWNLOAD_IDENTITY');
    require(pairs.get(modId+':'+fileId)===1,'TRACKED_WINDOW_DOWNLOAD_DUPLICATE');
  }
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
    require(supportsUnclaimedOriginal(inventory),'TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE');
  }
  return async (name,args)=>{
    if(name==='read_tracked_nexus_original' && args?.requireUnclaimed===true){
      capability??=checkClaims();
      await capability;
    }
    return call(name,args);
  };
}

function validateLocalSelection(ids,packages) {
  if(ids===undefined)return;
  const keys=new Set(packages.map(p=>ownerKey(p.downloadId)));
  require(Array.isArray(ids) && ids.length>=1 && ids.length<=32
    && Array.from(ids).every(id=>downloadId(id)
      && !['__proto__','constructor','prototype'].includes(id.toLowerCase())
      && !keys.has(ownerKey(id))) && new Set(ids.map(ownerKey)).size===ids.length,
    'TRACKED_WINDOW_LOCAL_SELECTION');
}

// A route is always reconstructed from validated inputs inside this module.
// Never accept a caller's candidate hash or compiled rows as approval.
function frameFor(window,profileId){
  const {kind,packages,candidateAsarSHA256,rows}=window;
  const ownerIds=validateTrackedPackages(packages,profileId);
  const route={kind,candidateAsarSHA256};
  if(kind==='reviewed-update'){
    route.manifestSHA256=window.payloadSHA256;
    route.patchesReviewed=window.patches;
    return {packages,ownerIds,route,update:window,patched:window.patched};
  }
  if(kind==='patched'){
    route.manifestSHA256=window.payloadSHA256;
    route.patchesReviewed=window.patches;
    return {packages,ownerIds,route,patched:window};
  }
  if(kind==='jinguji-rar5')route.files=rows[0].files;
  return {packages,ownerIds,route,zipRows:kind==='plain-zip'?rows:undefined};
}

export async function inspectTrackedPlanWindows(input,index,reader,{localDownloadIds,signal}={}){
  signal?.throwIfAborted();
  input=structuredClone(input);
  localDownloadIds=structuredClone(localDownloadIds);
  const {prepareTrackedUpdate}=await import('./tracked-update-plan.mjs');
  const {report,windows}=prepareTrackedUpdate(input);
  const all=index==='all',first=all?0:index;
  require(report.status==='review_required' && Number.isInteger(first) && first>=0 && first<windows.length,
    'TRACKED_BATCH_WINDOW_HELD');
  validateLocalSelection(localDownloadIds,windows.flatMap(w=>w.packages));
  const frames=(all?windows:[windows[first]]).map(w=>frameFor(w,report.profileId));
  const planned=performance.now();
  const result=await observeWindows(frames,report.profileId,reader,
    {includeBaseline:true,reviewRoute:true,localDownloadIds,signal});
  return {...result,report,first,window:windows[first],planned};
}

/** Read-only observation. This never approves a renderer or starts file custody. */
export async function inspectTrackedOwnerWindow(packages, profileId, reader,
  {includeBaseline=false,reviewRoute=false,payloadBytes,patchSource,localDownloadIds,signal}={}) {
  signal?.throwIfAborted();
  packages=structuredClone(packages);
  localDownloadIds=structuredClone(localDownloadIds);
  const ownerIds=validateTrackedPackages(packages,profileId,reviewRoute);
  validateLocalSelection(localDownloadIds,packages);
  require(patchSource===undefined || reviewRoute===true && payloadBytes===undefined,'TRACKED_WINDOW_PATCH_MODE');
  require(payloadBytes===undefined || reviewRoute===true,'TRACKED_WINDOW_PAYLOAD_MODE');
  let frame={packages,ownerIds};
  if(patchSource!==undefined){
    const source=structuredClone(patchSource);
    require(source?.kind==='patched' && isDeepStrictEqual(source.packages,packages),'TRACKED_WINDOW_PATCH_SCOPE');
    const {prepareTrackedUpdate}=await import('./tracked-update-plan.mjs');
    const {windows,report}=prepareTrackedUpdate({profileId,sources:[source]});
    require(report.status==='review_required','TRACKED_WINDOW_PATCH_SCOPE');
    frame=frameFor(windows[0],profileId);
  }else if(reviewRoute){
    if(payloadBytes!==undefined){
      require(Buffer.isBuffer(payloadBytes) && payloadBytes.length<=16*1024*1024,'TRACKED_WINDOW_PAYLOAD_INPUT');
      payloadBytes=Buffer.from(payloadBytes);
    }
    frame.route=(await import('./tracked-owner-start.mjs')).plainRenderer212(packages);
    if(payloadBytes!==undefined){
      // A standalone approved window can contain distinct files of one
      // Nexus project. The update planner selects one new version per mod.
      const {bindZipReview}=await import('./tracked-zip-review.mjs');
      const {overlappingDestinations}=await import('./tracked-update-plan.mjs');
      frame.zipRows=bindZipReview(packages,payloadBytes);
      require(!overlappingDestinations(frame.zipRows),'TRACKED_WINDOW_PATH_COLLISION');
    }
  }
  const {observation}=await observeWindows([frame],profileId,reader,{includeBaseline,reviewRoute,localDownloadIds,signal});
  return observation;
}

async function observeWindows(frames,profileId,reader,{includeBaseline,reviewRoute,localDownloadIds,signal:caller}){
  const started=performance.now();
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

  const owners=frames.flatMap(w=>w.ownerIds);
  const health=await call('health',{});
  const scope={gameId:'cyberpunk2077',profileId};
  require(health.gameId === scope.gameId && health.profileId === profileId, 'TRACKED_WINDOW_PROFILE_CHANGED');
  const context=Object.fromEntries(contextKeys.map(key=>[key,health[key]]));
  const verifyRoots=()=>{
    reviewContext(context,'TRACKED_WINDOW_ROOTS');
    assertTrackedOwnerRoots({game:path.resolve(context.gamePath),stage:path.resolve(context.stagingPath),
      downloads:path.resolve(context.downloadPath),filesystemIds:context.filesystemIds});
  };
  if(reviewRoute)verifyRoots();
  const readState=()=>readTrackedWindowState(call,scope,localDownloadIds);
  const manifestPath=path.join(context.gamePath,'vortex.deployment.json');
  let manifestGeneration;
  const readManifest=async()=>{
    signal.throwIfAborted();
    if(!reviewRoute)return digest(await fs.readFile(manifestPath,{signal}));
    const {observeOrdinary}=await import('./tracked-owner-close-readiness.mjs');
    const {buffer,sha256,generation}=await observeOrdinary(manifestPath,16*1024*1024);
    require(buffer.length>0 && (manifestGeneration===undefined || manifestGeneration===generation),
      'TRACKED_WINDOW_MANIFEST');
    manifestGeneration=generation;
    return sha256;
  };
  const readAutomation=()=>call('read_deployment_automation',scope);
  const readNativeStatus=()=>readTrackedNativeStatus(call,context,reviewRoute,join);
  const [before,manifest,nativeBefore,automation]=await join([
    readState(),readManifest(),readNativeStatus(),readAutomation(),
  ]);
  if(reviewRoute)checkRouteState(context,before,nativeBefore,automation);
  const protectedStateSHA256=digest(JSON.stringify(before));
  const otherGames=reviewRoute && Object.keys(before.otherGames??{}).length>0;
  let catalog;
  if(reviewRoute){
    catalog=indexOwnerCatalog(before.raw);
    for(const frame of frames){
      frame.packages.forEach((row,i)=>checkAvailable(catalog,row,frame.ownerIds[i]));
      if(frame.update)checkUpdateGrowth(frame,before);
    }
    require(downloadIdentity.validInventoryCapabilities(health),'TRACKED_MARKER_INVENTORY_CAPABILITIES');
    const links=await visibleDownloadLinks(call,scope.gameId,before.raw,
      {version:health.inventoryPageVersion,maximum:health.inventoryMaxPageSize});
    for(const id of owners)assertNoCompetingMarker(links,id);
    checkVisibleSelections(links,frames,scope.gameId);
  }
  const compiled=[];
  async function reviewFrame({packages,ownerIds,route,zipRows,patched,update}){
    const checkReceipt=row=>guarded(async()=>{
      if(route){
        const rec=await call('reconcile_operation',{requestId:row.requestId});
        try{
          verifyDownloadReceipt(rec,context,row.requestId,{downloadId:row.downloadId,size:row.bytes,
            sha256:row.sha256,nexusModId:row.modId,nexusFileId:row.fileId});
        }catch{throw Error('TRACKED_WINDOW_DOWNLOAD_RECEIPT');}
      }
      return row;
    });
    const planned=await groupedReviewReads(packages,checkReceipt,(row,index)=>guarded(async()=>{
      const proof=await call('read_tracked_nexus_original',{...context,downloadId:row.downloadId,
        ...(otherGames?{requireUnclaimed:true}:{}),
        nexusModId:row.modId,nexusFileId:row.fileId,size:row.bytes,sha256:row.sha256});
      require(proof.archiveSha256Verified === true && proof.format === row.format && sha(proof.archiveGenerationSHA256),
        'TRACKED_WINDOW_ARCHIVE_UNVERIFIED');
      require(sha(proof.archiveFilenameSHA256),'TRACKED_WINDOW_ARCHIVE_FILENAME_PROOF_UNAVAILABLE');
      require(proof.archiveFilenameSHA256===digest(row.archiveFilename),'TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED');
      const oldOwners=catalog?(catalog.byMod.get(row.modId)??[]):before.raw.mods.filter(owner=>Number(owner.attributes?.modId)===row.modId);
      const ownerId=ownerIds[index];
      if(route){
        require(!otherGames || proof.unclaimedAcrossGames===true,'TRACKED_WINDOW_OTHER_GAMES');
        checkOriginal(context,row,proof,catalog);
        if(update?.rows[index].collectionInstallSpec)
          require(proof.trackedMD5Verified===true,'TRACKED_WINDOW_UNVERIFIED_MD5');
      }
      const occupied=catalog?catalog.archives.has(ownerKey(row.downloadId))
        || oldOwners.some(mod=>Number(mod.attributes?.fileId)===row.fileId)
        :before.raw.mods.some(owner=>owner.archiveId===row.downloadId
        || (Number(owner.attributes?.modId)===row.modId && Number(owner.attributes?.fileId)===row.fileId)
        || [owner.id,owner.installationPath].some(name=>name?.toLowerCase()===ownerId.toLowerCase()));
      const present=await join(['','.installing'].map(suffix=>fs.lstat(path.join(context.stagingPath,ownerId+suffix))
        .then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;})));
      return {ownerId,nexusModId:row.modId,nexusFileId:row.fileId,archiveName:row.archiveFilename,downloadId:row.downloadId,
        archiveSHA256:row.sha256,archiveBytes:row.bytes,archiveGenerationSHA256:proof.archiveGenerationSHA256,
        manifestSHA256:row.manifestSHA256,expectedEnabled:false,occupied:occupied||present.some(Boolean),
        oldOwners:oldOwners.map(ownerEvidence)};
    }));
    if(route){
      require(planned.every(row=>!row.occupied),'TRACKED_WINDOW_OCCUPIED');
      if(update){
        const {inspectUpdateArchives}=await import('./tracked-update-materials.mjs');
        route.archives=await inspectUpdateArchives(update,context.downloadPath,planned,signal);
        route.decoderSHA256=route.archives[0].decoderSHA256;
      }
      if(zipRows){
        const {inspectZipReview}=await import('./tracked-zip-review.mjs');
        route.archives=await inspectZipReview(context.downloadPath,planned,zipRows,signal);
        route.manifestSHA256=packages[0].manifestSHA256;
        route.decoderSHA256=route.archives[0].decoderSHA256;
      }
      if(patched){
        const {beginCompiledReview}=await import('./tracked-update-plan.mjs');
        compiled.push({index:reviews.length,review:await beginCompiledReview(patched,context,{signal})});
      }
      if(route.kind==='jinguji-rar5'){
        const [row]=packages;
        const source=path.join(context.downloadPath,row.archiveFilename);
        assertTrackedArchiveGeneration(source,planned[0].archiveGenerationSHA256);
        const {proveTrackedPayload212}=await import('./tracked-native-payload.mjs');
        const proof=await proveTrackedPayload212(source,{bytes:row.bytes,sha256:row.sha256,format:row.format},route.files,signal);
        require(proof.archivePayloadVerified===true && proof.files.length===2
          && proof.decoderSHA256===reviewDecoder212,
          'TRACKED_WINDOW_DECODER');
        route.decoderSHA256=proof.decoderSHA256;
      }
    }
    const routeReview=route && {...route,requestIds:packages.map(row=>row.requestId),
      inputSHA256:digest(JSON.stringify(packages)),downloadReceiptsVerified:true,
      payloadFilesVerified:route.archives?.reduce((n,r)=>n+r.filesVerified,0)
        ??route.files?.length??0,installationApproved:false,nativeEffects:false};
    return {planned,routeReview};
  }

  // A boundary capture closes one review and opens the next. Do not retain
  // anything between calls, including a later single-window registration.
  const checkHealth=h=>require(isDeepStrictEqual(context,Object.fromEntries(contextKeys.map(k=>[k,h[k]])))
    && (!reviewRoute || h.inventoryPageVersion===health.inventoryPageVersion
      && h.inventoryMaxPageSize===health.inventoryMaxPageSize),'TRACKED_WINDOW_DRIFT');
  const reviews=[];
  let start=started;
  for(const [index,frame] of frames.entries()){
    const current=await reviewFrame(frame);
    const more=index+1<frames.length;
    checkHealth(await call('health',{}));
    const [after,newManifest,afterAutomation,nativeAfter]=await join([
      readState(),readManifest(),readAutomation(),readNativeStatus(),
    ]);
    if(!more && frames.length>1)checkHealth(await call('health',{}));
    require(isDeepStrictEqual(nativeBefore,nativeAfter),'TRACKED_WINDOW_NATIVE_DRIFT');
    require(protectedStateSHA256===digest(JSON.stringify(after)) && manifest===newManifest
      && typeof automation.pendingDeployment==='boolean' && automation.enabled===before.automation.deploy
      && JSON.stringify(automation)===JSON.stringify(afterAutomation),
      frames.length>1?'TRACKED_BATCH_BASELINE_CHANGED':'TRACKED_WINDOW_DRIFT');
    if(reviewRoute)verifyRoots();
    const now=performance.now();
    reviews.push({...current,readAndVerifyMs:now-start});
    start=now;
  }
  if(reviewRoute){
    const {inspectStageNames,inspectObservation}=await import('./tracked-owner-persisted-readback.mjs');
    inspectObservation({context,state:before,stateSHA256:protectedStateSHA256,deploymentManifestSHA256:manifest},profileId);
    await inspectStageNames(context.stagingPath,owners,0);
  }
  for(const {index,review} of compiled){
    const t=performance.now();
    const route=reviews[index].routeReview;
    route.compiledFilesVerified=await review.finish();
    if(!route.archives)route.payloadFilesVerified=route.compiledFilesVerified;
    const elapsed=performance.now()-t;
    reviews[index].readAndVerifyMs+=elapsed;
    start+=elapsed;
  }
  if(frames.length>1 || compiled.length){
    require(await readManifest()===manifest,'TRACKED_WINDOW_MANIFEST');
    verifyRoots();
  }
  for (const {planned} of reviews) for (const row of planned) {
    try {
      assertTrackedArchiveGeneration(path.join(context.downloadPath,row.archiveName),row.archiveGenerationSHA256);
    } catch (error) {
      throw new Error('TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED',{cause:error});
    }
  }
  reviews.at(-1).readAndVerifyMs+=performance.now()-start;
  const {planned,routeReview}=reviews[0];
  const observation={schema:'tracked-side-by-side-window-observation/1',observedAtUTC:new Date().toISOString(),
    context,planned,deploymentManifestSHA256:manifest,protectedStateSHA256,
    ...nativeBefore,autoDeploy:before.automation.deploy,deploymentPending:automation.pendingDeployment,
    liveTransportVerified:false,approved:false};
  if(routeReview)observation.routeReview=routeReview;
  if(includeBaseline) observation.baseline={context,state:before,stateSHA256:protectedStateSHA256,
    deploymentManifestSHA256:manifest};
  signal.throwIfAborted();
  return {observation,reviews};
}

// Finish module evaluation before loading the planner or CLI dependencies.
async function main(){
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
