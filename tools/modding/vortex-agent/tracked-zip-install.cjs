'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {setTimeout: delay} = require('node:timers/promises');
const {positiveId,catalogSnapshot} = require('./download-identity.cjs');
const {readDeploymentAutomation} = require('./deployment-automation.cjs');
const {selectUnusedDownloadForInstall} = require('./download-retirement-readiness.cjs');
const {trackedInstallProof,trackedRar5Proof,verifyTrackedStagedPayload} = require('./local-archive-install.cjs');
const {readDeploymentFile} = require('./reviewed-after-files.cjs');
const {isOwnerName,trackedReview,validateBatchSources,validateBatchSteps}=require('./tracked-batch.cjs');

const need = (condition,code) => {if (!condition) throw Error('TRACKED_ZIP_'+code);};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const empty = items => items === undefined || (Array.isArray(items) && !items.length);
const directoryKey = name => name.replace(/[ .]+$/,'').toLowerCase();
const same = (value,id) => value === undefined || positiveId(value) === id;

function ownerName(file) {
  const name = path.basename(file).slice(0,-4);
  need(isOwnerName(name),'UNSAFE_OWNER_NAME');
  return name;
}

const logicalName=value=>typeof value==='string' && value.length>0 && value.length<=512 && !/[\x00-\x1f]/.test(value);
function checkMetadata(meta,args,md5,catalog) {
  need(meta && typeof meta === 'object' && empty(meta.rules)
    && !['revoked','unpublished'].includes(meta.status)
    && (meta.fileMD5 === undefined || (typeof meta.fileMD5==='string' && meta.fileMD5.toLowerCase()===md5))
    && (meta.fileSizeBytes === undefined || positiveId(meta.fileSizeBytes) === args.size)
    && (meta.domainName === undefined || meta.domainName === args.gameId)
    && (meta.gameId === undefined || meta.gameId === args.gameId
      || (positiveId(meta.gameId)!==null && catalogSnapshot(catalog)(positiveId(meta.gameId))===args.gameId))
    && same(meta.details?.modId,args.nexusModId) && same(meta.details?.fileId,args.nexusFileId)
    && (meta.logicalFileName==null || logicalName(meta.logicalFileName))
    && (meta.additionalLogicalFileNames===undefined || (Array.isArray(meta.additionalLogicalFileNames)
      && meta.additionalLogicalFileNames.length<=64 && meta.additionalLogicalFileNames.every(logicalName)))
    && !meta.collectionId && !meta.revisionId,'METADATA_CONFLICT');
}

const table = value => value !== null && typeof value==='object' && !Array.isArray(value);

// Before dispatch even a disabled reference is a collision. After dispatch
// only the exact owner key may appear and it must be explicitly disabled.
function profileOwnerState(profiles,args,modId) {
  if (!table(profiles) || profiles[args.profileId]?.gameId!==args.gameId || Object.keys(profiles).length>2000)
    return 'unknown';
  const key=directoryKey(modId);
  let status='absent';
  for (const profile of Object.values(profiles)) {
    if (!table(profile) || typeof profile.gameId!=='string') return 'unknown';
    if (profile.gameId!==args.gameId || profile.modState===undefined) continue;
    if (!table(profile.modState)) return 'unknown';
    for (const id of Object.keys(profile.modState)) {
      if (directoryKey(id)!==key) continue;
      const flag=profile.modState[id];
      if (id!==modId || !table(flag) || typeof flag.enabled!=='boolean') return 'unknown';
      if (flag.enabled) return 'enabled';
      status='disabled';
    }
  }
  return status;
}

function checkOwners(state,args,modId,record,catalog) {
  const {mods,profiles,downloads} = state.persistent, info = record.modInfo;
  need(record.installed===undefined,'INSTALLED_LINK_PRESENT');
  need(isDeepStrictEqual(record.game,[args.gameId]) && info.custom === undefined
    && info.nexus.revisionInfo == null && info.nexus.collectionInfo == null
    && same(info.nexus.modInfo?.mod_id,args.nexusModId) && same(info.nexus.fileInfo?.mod_id,args.nexusModId)
    && ['collectionId','revisionId','collectionSlug','revisionNumber'].every(k=>info.ids?.[k]===undefined)
    && (info.game === undefined || info.game === args.gameId),'UNSAFE_DOWNLOAD_METADATA');
  if (info.meta != null) checkMetadata(info.meta,args,record.fileMD5.toLowerCase(),catalog);
  for (const [id,d] of Object.entries(downloads.files)) {
    if (id !== args.downloadId && d.fileMD5!=null)
      need(typeof d.fileMD5==='string' && d.fileMD5.toLowerCase()!==record.fileMD5.toLowerCase(),'DUPLICATE_ARCHIVE');
  }
  const key = directoryKey(modId);
  const flags=profileOwnerState(profiles,args,modId);
  need(flags!=='unknown','PROFILE_STATE_UNVERIFIED');
  need(flags==='absent','PROFILE_OWNER_PRESENT');
  for (const [id,mod] of Object.entries(mods[args.gameId])) {
    const attrs = mod.attributes;
    need(![id,mod.id,mod.installationPath].some(value=>typeof value==='string' && directoryKey(value)===key),
      'OWNER_NAME_COLLISION');
    if (mod.type !== 'collection') {
      need(positiveId(attrs?.modId)!==args.nexusModId && positiveId(attrs?.fileId)!==args.nexusFileId
        && positiveId(attrs?.newestFileId)!==args.nexusFileId,'PREVIOUS_PROVIDER');
    }
  }
}

function projectedOwner(record,args,modId,metadata) {
  const {nexus,referenceTag,referenceTags}=record.modInfo;
  const name=nexus.modInfo?.name, file=nexus.fileInfo?.name ?? record.localPath;
  // Stock may use a lookup logical name, Nexus name or a combined display
  // name. Do not guess if the extractor would decode an HTML entity.
  need([name,file].every(s=>s===undefined || (typeof s==='string' && !/&#?\w+;/.test(s))),'METADATA_NAME');
  return {id:modId,archiveId:args.downloadId,state:'installed',installationPath:modId,
    attributes:{source:'nexus',modId:args.nexusModId,fileId:args.nexusFileId,fileMD5:record.fileMD5,
      fileSize:args.size,fileName:record.localPath,logicalFileName:metadata?.logicalFileName ?? file,
      additionalLogicalFileNames:[...new Set([file,record.modInfo.meta?.logicalFileName,
        ...(record.modInfo.meta?.additionalLogicalFileNames ?? []),...(metadata?.additionalLogicalFileNames ?? [])].filter(Boolean))],
      modName:name,customFileName:name && name+' - '+file,referenceTag,referenceTags,
      version:nexus.fileInfo?.version ?? nexus.modInfo?.version,game:[args.gameId]}};
}

function checkReferences(owners,args,owner,util) {
  const modId=owner.id;
  const candidates={[modId]:owner};
  need(typeof util?.findModByRef==='function','NATIVE_MATCHER_UNAVAILABLE');
  for (const mod of Object.values(owners)) {
    if (mod===owner) continue;
    for (const rule of mod.rules ?? []) {
      if (mod.type!=='collection' && !['requires','recommends','conflicts','before','after'].includes(rule.type)) continue;
      const ref=rule.reference;
      need(ref && ref.id!==modId && ref.idHint!==modId && positiveId(ref.repo?.modId)!==args.nexusModId
        && positiveId(ref.repo?.fileId)!==args.nexusFileId
        && util.findModByRef(ref,candidates)===undefined,'REFERENCED_OWNER');
    }
  }
}

// The archive reader has already rejected aliases and file/directory overlaps.
// Reuse only its path structure. Never cache a filesystem observation.
function payloadTree(pkg,{stagingPath,gamePath},modId,tree=new Map()) {
  for (const file of Object.keys(pkg.payload)) {
    need(path.join(stagingPath,modId+'.installing',file).length<=248 && path.join(gamePath,file).length<=248,'PATH_LIMIT');
    let level=tree;
    const parts=file.split('/');
    for (const [i,name] of parts.entries()) {
      const key=name.toLowerCase(),leaf=i===parts.length-1;
      const previous=level.get(key);
      // A file cannot also contain another entry. Merge only directories
      // whose literal casing agrees across the complete proposed batch.
      if (previous && (leaf || previous.leaf || previous.name!==name))
        throw Error('TRACKED_BATCH_PATH_CONFLICT');
      if (!previous) level.set(key,{name,leaf,children:new Map()});
      level=level.get(key).children;
    }
  }
  return tree;
}

function checkManifestPath(rel,tree) {
  need(typeof rel==='string' && rel.length<=4096,'MANIFEST_PATH');
  const parts=rel.replaceAll('\\','/').toLowerCase().split('/');
  need(parts.every(part=>part && !/[. ]$/.test(part) && !part.includes(':')),'MANIFEST_PATH');
  let level=tree;
  for (const [i,part] of parts.entries()) {
    const node=level.get(part);
    if (!node) return;
    // Neither file may be the other file's containing directory.
    need(node.children.size>0 && i<parts.length-1,'DEPLOYED_PATH_CONFLICT');
    level=node.children;
  }
}

function inspectPaths(args,tree,modId,owners,installed=false,reservedProbes=0) {
  const stage = args.stagingPath, game = args.gamePath;
  const roots = [game,stage,args.downloadPath].map(p=>path.resolve(p).toLowerCase()+path.sep);
  need(!roots.some((p,i)=>roots.some((q,j)=>i!==j && p.startsWith(q))),'ROOT_OVERLAP');
  const manifest=readDeploymentFile(args);
  if (manifest) for (const entry of manifest.files) checkManifestPath(entry?.relPath,tree);
  const ids=Array.isArray(modId)?modId:[modId];
  const keys=new Set(ids.flatMap(id=>[directoryKey(id),directoryKey(id)+'.installing']));
  let work=reservedProbes;
  const probe = (root,code,level=tree) => {
    for (const {name,children} of level.values()) {
      need(++work<=100000,'CONFLICT_SCAN_LIMIT');
      const current=path.join(root,name);
      const s=fs.lstatSync(current,{throwIfNoEntry:false});
      if (!s) continue;
      need(!s.isSymbolicLink(),'REPARSE_PATH');
      need(children.size>0 && s.isDirectory(),code);
      probe(current,code,children);
    }
  };
  probe(game,'GAME_PATH_CONFLICT');
  const present = new Set();
  const folders = fs.readdirSync(stage,{withFileTypes:true});
  need(folders.length+(installed?0:ids.length)<=10000,'CONFLICT_SCAN_LIMIT');
  for(const folder of folders) {
    const k=directoryKey(folder.name);
    need(!folder.isSymbolicLink(),'REPARSE_PATH');
    if (installed && folder.name===modId && folder.isDirectory()) {
      present.add(k);
      continue;
    }
    need(!keys.has(k),'DIRECTORY_COLLISION');
    if(!folder.isDirectory()) continue;
    need(!k.endsWith('.installing'),'STAGING_BUSY');
    present.add(k);
    probe(path.join(stage,folder.name),'STAGED_PATH_CONFLICT');
  }
  for (const mod of Object.values(owners)) {
    need(typeof mod.installationPath==='string' && present.has(directoryKey(mod.installationPath)),'OWNER_PATH_UNVERIFIED');
  }
  return manifest?.pin ?? null;
}

function baseline(state) {
  const {mods,profiles,downloads,deployment}=state.persistent;
  return {mods,profiles,files:downloads.files,checkpoints:downloads.checkpoints,
    automation:state.settings.automation,pending:deployment?.needToDeploy};
}

function trackedStateMatches(state,digest) {
  if(!digest)return false;
  try {return hash(baseline(state))===digest;} catch {return false;}
}

// The record and profile flags are observable even when an archive is no longer
// available. These checks alone never establish current byte or custody proof.
function installedOwner(state,args) {
  const {gameId,downloadId,modId}=args;
  const record=state.persistent?.downloads?.files?.[downloadId];
  const mod=state.persistent?.mods?.[gameId]?.[modId];
  const attrs=mod?.attributes;
  if (mod?.state==='installed' && mod.id===modId && mod.installationPath===modId && mod.archiveId===downloadId
    && attrs?.source==='nexus' && positiveId(attrs.modId)===args.nexusModId && positiveId(attrs.fileId)===args.nexusFileId
    && typeof attrs.fileMD5==='string' && /^[a-f0-9]{32}$/i.test(attrs.fileMD5)
    && typeof record?.fileMD5==='string' && attrs.fileMD5.toLowerCase()===record.fileMD5.toLowerCase()
    && isDeepStrictEqual(record.installed,{gameId,modId})) return mod;
}

function disabledInProfiles(state,args) {
  return ['absent','disabled'].includes(profileOwnerState(state.persistent?.profiles,args,args.modId));
}

function verifyOwner(state,args,pkg,mod=installedOwner(state,args)) {
  need(mod && !mod.type && empty(mod.rules) && empty(mod.fileOverrides)
    && mod.attributes.fileMD5.toLowerCase()===pkg.md5 && mod.attributes.modSize===pkg.stagedBytes,'OWNER_MISMATCH');
  need(disabledInProfiles(state,args),'UNEXPECTED_ENABLE');
}

function unchangedAfter(state,args,pkg,before) {
  verifyOwner(state,args,pkg);
  const after=structuredClone(baseline(state));
  delete after.mods[args.gameId][args.modId];
  delete after.files[args.downloadId].installed;
  const profile=after.profiles[args.profileId];
  if (profile.modState) delete profile.modState[args.modId];
  need(hash(after)===before,'PROTECTED_STATE_CHANGED');
}

function pinHost(state,args,api,selectors,util) {
  need(state.app?.appVersion==='2.12.0','HOST_VERSION');
  const status=readDeploymentAutomation(api,selectors,util,args);
  need(status.idle && !status.pendingDeployment,'HOST_BUSY');
}

// The only mutable event exposed here is stock start-install-download.
// The target and list are produced by inspection, never provided by the caller.
async function register(api,args,record,pkg,metadata,permit,effect) {
  const events=api.events;
  const {gameId,profileId,downloadId,modId}=args;
  const fileList=Object.freeze(pkg.fileList.map(({path:name,md5})=>Object.freeze({path:name.split('/').join(path.sep),md5})));
  const options=Object.freeze({profileId,allowAutoEnable:false,fileList});
  const listeners=[];
  let metadataSeen=false;
  let started=false,dispatching=false,will=false,did=false,returned=false,violation,expired=false;
  // Only an unanswered, timed-out invocation can still reach will-install
  // with our original download. Never retain a global veto over other work.
  const refuseLate=(game,id,_owner,info)=>{
    if (game===gameId && id===downloadId && info?.download===record)
      throw Error('TRACKED_ZIP_EXPIRED_RECONCILE');
  };
  const guard = (condition,code) => {
    if (!condition) violation ??= code;
    need(!violation,violation);
  };
  const on=(event,listener)=>{
    events.prependListener(event,listener);
    listeners.push([event,listener]);
  };
  const gated = fn => (...values)=>{
    try {return fn(...values);}
    catch (error) {violation ??= 'NATIVE_GUARD';throw error;}
  };
  need(typeof events?.prependListener==='function' && typeof events.removeListener==='function'
    && events.listenerCount('start-install-download')===1,'NATIVE_HANDLER');
  try {
    on('start-install-download',gated((id,opts)=>{
      guard(dispatching && id===downloadId && opts===options,'UNOWNED_INSTALL');
      dispatching=false;
    }));
    for (const event of ['start-install','remove-mod','remove-mods','deploy-mods','will-remove-mods'])
      on(event,()=>guard(false,'UNEXPECTED_NATIVE_ACTION'));
    // Vortex 2.12 catches rejected onAsync listeners. Use its synchronous event
    // boundary and validate the captured download, not just the current record.
    on('will-install-mod',gated((game,id,owner,info)=>{
      guard(!expired && started && !will && game===gameId && id===downloadId && owner===modId
        && info?.profileId===profileId && info.download===record && info.choices===undefined
        && info.meta===undefined && info.custom===undefined,'NATIVE_TARGET');
      will=true;
      let assigned;
      Object.defineProperty(info,'meta',{configurable:false,enumerable:true,
        get:()=>assigned,
        set:gated(value=>{
          guard(!expired && metadata!==undefined && assigned===undefined && isDeepStrictEqual(value,metadata),
            'NATIVE_METADATA_CHANGED');
          permit(true);
          metadataSeen=true;
          assigned=value;
        })});
      permit(true);
    }));
    // Stock calls back, then emits did inside its installation transaction.
    // Throwing from this notification can make stock remove the installed tree.
    on('did-install-mod',(game,id,owner)=>{
      if (!will || did || game!==gameId || id!==downloadId || owner!==modId) violation ??= 'NATIVE_RESULT';
      else did=true;
    });
    await effect(()=>new Promise((resolve,reject)=>{
      started=dispatching=true;
      const timer=setTimeout(()=>{expired=true;reject(Error('TRACKED_ZIP_TIMEOUT_RECONCILE'));},120000);
      const done=(error,id)=>{
        clearTimeout(timer);
        if (expired) events.removeListener('will-install-mod',refuseLate);
        if (returned) {violation ??= 'DUPLICATE_CALLBACK';return;}
        returned=true;
        if (error || id!==modId) reject(Error('TRACKED_ZIP_NATIVE_FAILED_RECONCILE'));
        else resolve();
      };
      try {need(events.emit('start-install-download',downloadId,options,done),'NATIVE_HANDLER');}
      catch (error) {
        clearTimeout(timer);
        // Rejecting an already resolved Promise cannot withdraw that result.
        if (returned) violation ??= 'NATIVE_RESULT';
        reject(error);
      }
    }),()=>permit(false));
    guard(will && did && !dispatching,'NATIVE_RESULT');
    guard(metadataSeen===(metadata!==undefined),'NATIVE_METADATA_CHANGED');
    // Keep only the callback verdict through settlement and receipt fsync.
    // Event listeners must be released as soon as the dispatch finishes.
    return () => need(!violation,violation);
  } finally {
    for (const [event,listener] of listeners) events.removeListener(event,listener);
    if (expired && !returned && !will) events.prependListener('will-install-mod',refuseLate);
    expired=true;
  }
}

async function inspectArchive(original,args,format,signal) {
  need(original.format===format,'FORMAT_MISMATCH');
  need(original.trackedMD5Verified,'MD5_REQUIRED');
  const source={archivePath:original.archivePath,size:args.size,sha256:args.sha256};
  return format==='rar5'?trackedRar5Proof(source,signal):trackedInstallProof(source);
}

function requireReady(api,args,context,signal){
  need(typeof context.admit==='function' && typeof api.lookupModMeta==='function','HOST_REQUIRED');
  need(!signal?.aborted,'CANCELLED');
  context.check(args);
  pinHost(api.getState(),args,api,context.selectors,context.util);
}

async function prepareSource(api,args,context,signal,{writing=false,batch}={}){
  const {format,selectors,util,catalog,admit,prove,checkArchiveConsumers}=context;
  const {gameId}=args;
  need(args.size<=64*1024**2,'SIZE_LIMIT');
  need(!signal?.aborted,'CANCELLED');
  // After dispatch a disconnected caller cannot revoke the native operation.
  // Keep the receipt and postflight alive even if the HTTP transport disappears.
  const {original,recheck}=await prove(args,writing ? undefined : signal,async()=>{
    if(!batch)need((await admit())?.hostVersion==='2.12.0','HOST_VERSION');
  });
  const modId=ownerName(original.archivePath);
  const pkg=await inspectArchive(original,args,format,signal);
  try {
    recheck();
    const state=api.getState();
    checkArchiveConsumers(state,args,pkg.md5,undefined,batch?.count ?? 1);
    let record;
    try {record=selectUnusedDownloadForInstall(state,selectors,util,args,catalog);}
    catch (error) {
      if (/^DOWNLOAD_RETIRE_[A-Z_]+$/.test(error.message))
        throw Error(error.message.replace('DOWNLOAD_RETIRE_','TRACKED_ZIP_'));
      throw error;
    }
    checkOwners(state,args,modId,record,catalog);
    const before=batch?.before ?? hash(baseline(state));
    const tree=payloadTree(pkg,args,modId,batch?.tree);
    const manifest=batch ? undefined : inspectPaths(args,tree,modId,state.persistent.mods[gameId]);
    const metadata=await api.lookupModMeta({gameId,fileMD5:pkg.md5,fileSize:pkg.bytes});
    need(Array.isArray(metadata) && metadata.length<=1,'METADATA_AMBIGUOUS');
    if (metadata.length) checkMetadata(metadata[0]?.value,args,pkg.md5,catalog);
    const match=structuredClone(metadata[0]?.value);
    const owner=projectedOwner(record,args,modId,match);
    checkReferences(state.persistent.mods[gameId],args,owner,util);
    return {original,modId,record,pkg,recheck,before,tree,manifest,match,owner};
  } catch(error) {pkg.close();throw error;}
}

function sourceDigest(args,{original,modId,match,pkg,before},manifest,single=false) {
  const identities=[args.gameId,args.profileId,args.downloadId,modId,
    ...['gamePath','stagingPath','downloadPath'].map(key=>[args[key],args.filesystemIds[key]]),
    args.nexusModId,args.nexusFileId];
  const archive=[args.sha256,original.generationSHA256,original.filenameSHA256];
  const contents=[manifest,match,pkg.fileList,pkg.documents];
  // Preserve the single-review digest and write arguments for older clients.
  // Only a batch review binds its source and its evolving state separately.
  return single
    ? hash(['tracked-nexus-'+original.format+'/1',...identities,...archive,before,...contents])
    : hash(['tracked-source/2',original.format,...identities,args.size,...archive,...contents]);
}

// One merged disk walk for the proposal. Each write still opens its original
// and repeats all checks against the exact preceding, verified state.
async function readTrackedBatch(api,input,installs,signal) {
  const {context,sources}=structuredClone(input);
  validateBatchSources(sources);
  const host=installs.get(sources[0].operation);
  requireReady(api,context,host,signal);
  const initialStateSHA256=hash(baseline(api.getState()));
  need((await host.admit())?.hostVersion==='2.12.0','HOST_VERSION');
  const batch={before:initialStateSHA256,count:sources.length,tree:new Map()},opened=[],names=new Set();
  try {
    for(const [index,source] of sources.entries()) {
      const args={...context,...source};
      const route=installs.get(source.operation);
      const candidate=await prepareSource(api,args,route,signal,{batch}).catch(error=>{
        // Report only a position and a bounded diagnostic, never a path or a raw decoder error.
        const code=error?.message;
        if(!/^[A-Z][A-Z0-9_]{1,78}$/.test(code) || code.startsWith('TRACKED_BATCH_'))throw error;
        throw Error('TRACKED_BATCH_'+(index+1)+'_'+(route.format==='rar5'?code.replace(/^TRACKED_ZIP_/,'TRACKED_RAR5_'):code));
      });
      opened.push(candidate);
      const attrs=candidate.owner.attributes;
      const aliases=new Set([candidate.modId,attrs.fileName,attrs.logicalFileName,...attrs.additionalLogicalFileNames]
        .filter(name=>name!==undefined).map(name=>directoryKey(name)));
      for(const name of aliases){
        if(!name || names.has(name))throw Error('TRACKED_BATCH_OWNER_COLLISION');
        names.add(name);
      }
    }
    requireReady(api,context,host,signal);
    const state=api.getState();
    need(hash(baseline(state))===initialStateSHA256,'STALE_STATE');
    // A later step must fit the probe limit even if every earlier owner
    // shares all its directory prefixes. Each tree node costs at most one probe.
    const extra=Math.max(...opened.map(({pkg},i)=>i*(pkg.payloadFiles+pkg.payloadDirectories.length)));
    const manifest=inspectPaths(context,batch.tree,opened.map(row=>row.modId),state.persistent.mods[context.gameId],false,extra);
    const steps=opened.map((candidate,index)=>{
      candidate.recheck();
      candidate.pkg.verifyPath(true);
      const source=sources[index];
      return {...source,modId:candidate.modId,archiveGenerationSHA256:candidate.original.generationSHA256,
        sourceSHA256:sourceDigest({...context,...source},candidate,manifest)};
    });
    validateBatchSteps(steps);
    return {version:2,context,initialStateSHA256,steps,deploy:null};
  } finally {
    let failed=false;
    for(const {pkg} of opened)try{pkg.close();}catch{failed=true;}
    if(failed)throw Error('TRACKED_BATCH_CLOSE_UNVERIFIED');
  }
}

async function trackedInstall(api,args,context,signal,effect,beforeCompletion) {
  const {selectors,util,admit,check,operation}=context;
  const {gameId,downloadId}=args;
  const current=()=>api.getState();
  const quiet=()=>pinHost(current(),args,api,selectors,util);
  requireReady(api,args,context,signal);
  const candidate=await prepareSource(api,args,context,signal,{writing:!!effect});
  const {modId,record,pkg,recheck,before,tree,manifest,match}=candidate;
  try {
    const single=sourceDigest(args,candidate,manifest,true);
    const batch=!!effect && args.reviewSHA256!==single;
    const reviewSHA256=batch ? trackedReview(operation,sourceDigest(args,candidate,manifest),before) : single;
    const permit=inside=>{
      check(args);
      recheck();
      if (!inside) {
        need(!signal?.aborted,'CANCELLED');
        quiet();
      }
      need(current().persistent.downloads.files[downloadId]===record && hash(baseline(current()))===before,
        'STALE_STATE');
      need(inspectPaths(args,tree,modId,current().persistent.mods[gameId])===manifest,'MANIFEST_CHANGED');
      pkg.verifyPath(true);
    };
    const summary={modId,downloadId,reviewSHA256,payloadFilesVerified:pkg.payloadFiles,documentFiles:pkg.documents.length,
      nexusModId:args.nexusModId,nexusFileId:args.nexusFileId,archiveSha256Verified:true};
    if (!effect) {
      permit(false);
      // A one-item remainder must still match its original batch pins. The
      // independent single-install digest stays unchanged for old callers.
      return {...summary,sourceSHA256:sourceDigest(args,candidate,manifest),stateSHA256:before,
        archiveGenerationSHA256:candidate.original.generationSHA256,
        archiveFiles:pkg.archiveFiles,archiveCRCVerified:pkg.crcVerified,unclaimedAcrossGames:true,
        archiveOnlyDocuments:true,conflictsChecked:true,nativeEffects:false};
    }
    need(args.modId===modId && args.reviewSHA256===reviewSHA256,'REVIEW_CHANGED');
    need((await admit())?.hostVersion==='2.12.0','HOST_VERSION');
    const verifyCallback=await register(api,args,record,pkg,match,permit,effect);
    // Stock calls back before modSize and its activities settle. Poll reads only.
    const until=performance.now()+15000;
    let readySince;
    while (true) {
      verifyCallback();
      const after=current();
      const status=readDeploymentAutomation(api,selectors,util,args);
      need(!status.pendingDeployment && !after.session?.collections?.activeSession
        && !after.session?.notifications?.dialogs?.length,'UNEXPECTED_ACTIVITY');
      const installed=after.persistent.mods[gameId]?.[modId];
      if (status.idle && installed?.attributes?.modSize===pkg.stagedBytes) {
        if (readySince?.owner!==installed) readySince={owner:installed,at:performance.now()};
        if (performance.now()-readySince.at>=400) break;
      } else readySince=undefined;
      need(performance.now()<until,'SETTLEMENT_TIMEOUT_RECONCILE');
      await delay(100);
    }
    check(args);
    const mods=current().persistent.mods[gameId];
    checkReferences(mods,args,mods[modId],util);
    const stage=verifyTrackedStagedPayload(path.join(args.stagingPath,modId),pkg);
    const stateSHA256=hash(baseline(current()));
    const verify=(afterSync=false)=>{
      quiet();
      unchangedAfter(current(),args,pkg,before);
      need(hash(baseline(current()))===stateSHA256,'COMPLETION_STATE_CHANGED');
      need(inspectPaths(args,tree,modId,current().persistent.mods[gameId],true)===manifest,'MANIFEST_CHANGED');
      recheck();
      pkg.verifyPath(afterSync);
      stage(afterSync);
      pkg.verifyPath();
      verifyCallback();
    };
    verify();
    beforeCompletion(verify);
    return {...summary,installedRecordVerified:true,enabled:false,
      ...(batch?{stateSHA256,archiveGenerationSHA256:candidate.original.generationSHA256}:{})};
  } finally {pkg.close();}
}

// Staging can be missing or already changed after an uncertain install.
// It must never prevent an independent observation of the original archive.
function observeStage(state,args,pkg,checkArchiveConsumers) {
  try {
    const owner=installedOwner(state,args);
    verifyOwner(state,args,pkg,owner);
    checkArchiveConsumers(state,args,pkg.md5,owner);
    return verifyTrackedStagedPayload(path.join(args.stagingPath,args.modId),pkg);
  } catch { return undefined; }
}

function currentObservation(state,args,checkArchiveConsumers,pkg,stage) {
  const owner=installedOwner(state,args);
  const result={installed:!!owner,disabled:!!owner && disabledInProfiles(state,args),
    archiveVerified:!!pkg,soleOwnerVerified:false,stagedBytesVerified:false,replayAllowed:false};
  if (!pkg) return result;
  result.payloadFiles=pkg.payloadFiles;
  result.documentFiles=pkg.documents.length;
  if (!owner) return result;
  try {
    checkArchiveConsumers(state,args,pkg.md5,owner);
    result.soleOwnerVerified=true;
    verifyOwner(state,args,pkg,owner);
    if (stage) {
      stage();
      result.stagedBytesVerified=true;
    }
  } catch { /* Leave unproven facts false. No observation authorizes replay. */ }
  return result;
}

async function observeTrackedInstall(api,args,{prove,checkArchiveConsumers,format},generation) {
  let pkg;
  try {
    const {original,recheck}=await prove(args);
    need(ownerName(original.archivePath)===args.modId,'ARCHIVE_CHANGED');
    pkg=await inspectArchive(original,args,format);
    recheck();
    let stage=observeStage(api.getState(),args,pkg,checkArchiveConsumers);
    pkg.verifyPath(true);
    if (stage) {
      try {stage(true);} catch {stage=undefined;}
    }
    recheck();
    pkg.verifyPath();
    // Read every current owner/flag from the same last snapshot. A failed
    // archive recheck invalidates the dependent counts and staging proof.
    const observed=currentObservation(api.getState(),args,checkArchiveConsumers,pkg,stage);
    if(generation)observed.generationVerified=original.generationSHA256===generation;
    return observed;
  } catch {
    return currentObservation(api.getState(),args,checkArchiveConsumers);
  } finally {pkg?.close();}
}
module.exports={trackedInstall,observeTrackedInstall,readTrackedBatch,trackedStateMatches};
