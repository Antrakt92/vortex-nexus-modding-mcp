'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {setTimeout: delay} = require('node:timers/promises');
const {positiveId,catalogSnapshot} = require('./download-identity.cjs');
const {readDeploymentAutomation} = require('./deployment-automation.cjs');
const {selectUnusedDownloadForZip} = require('./download-retirement-readiness.cjs');
const {trackedInstallProof,verifyStagedPayload} = require('./local-archive-install.cjs');
const {readDeploymentFile} = require('./reviewed-after-files.cjs');

const need = (condition,code) => {if (!condition) throw Error('TRACKED_ZIP_'+code);};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const empty = items => items === undefined || (Array.isArray(items) && !items.length);
const directoryKey = name => name.replace(/[ .]+$/,'').toLowerCase();
const same = (value,id) => value === undefined || positiveId(value) === id;

function ownerName(file) {
  const name = path.basename(file).slice(0,-4);
  need(/^[a-z0-9][a-z0-9 ._()+-]{0,179}$/i.test(name) && !/[ .]$/.test(name)
    && !Object.hasOwn(Object.prototype,name) && !/\.installing$/i.test(name),'UNSAFE_OWNER_NAME');
  return name;
}

function checkMetadata(meta,args,md5,catalog) {
  need(meta && typeof meta === 'object' && empty(meta.rules)
    && !['revoked','unpublished'].includes(meta.status)
    && (meta.fileMD5 === undefined || (typeof meta.fileMD5==='string' && meta.fileMD5.toLowerCase()===md5))
    && (meta.fileSizeBytes === undefined || positiveId(meta.fileSizeBytes) === args.size)
    && (meta.domainName === undefined || meta.domainName === args.gameId)
    && (meta.gameId === undefined || meta.gameId === args.gameId
      || (positiveId(meta.gameId)!==null && catalogSnapshot(catalog)(positiveId(meta.gameId))===args.gameId))
    && same(meta.details?.modId,args.nexusModId) && same(meta.details?.fileId,args.nexusFileId)
    && (meta.additionalLogicalFileNames===undefined || (Array.isArray(meta.additionalLogicalFileNames)
      && meta.additionalLogicalFileNames.length<=64 && meta.additionalLogicalFileNames.every(name=>typeof name==='string')))
    && !meta.collectionId && !meta.revisionId,'METADATA_CONFLICT');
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
  for (const profile of Object.values(profiles)) {
    if (profile.gameId === args.gameId)
      need(!Object.keys(profile.modState ?? {}).some(id=>directoryKey(id)===key),'PROFILE_OWNER_PRESENT');
  }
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
        ...(metadata?.additionalLogicalFileNames ?? [])].filter(Boolean))],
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

function inspectPaths(args,pkg,modId,owners,installed=false) {
  const stage = args.stagingPath, game = args.gamePath;
  const roots = [game,stage,args.downloadPath].map(p=>path.resolve(p).toLowerCase()+path.sep);
  need(!roots.some((p,i)=>roots.some((q,j)=>i!==j && p.startsWith(q))),'ROOT_OVERLAP');
  const targets = new Set(Object.keys(pkg.payload).map(p=>p.toLowerCase()));
  const manifest = readDeploymentFile(args);
  const prefixes=new Set();
  for (const file of targets) {
    for(let i=file.indexOf('/');i>=0;i=file.indexOf('/',i+1)) prefixes.add(file.slice(0,i));
  }
  if (manifest) for (const entry of manifest.files) {
    const rel=entry?.relPath;
    need(typeof rel==='string' && rel.length<=4096,'MANIFEST_PATH');
    const name=rel.replaceAll('\\','/').toLowerCase();
    need(name.split('/').every(part=>part && !/[. ]$/.test(part) && !part.includes(':')),'MANIFEST_PATH');
    need(!targets.has(name) && !prefixes.has(name),'DEPLOYED_PATH_CONFLICT');
    for(let i=name.indexOf('/');i>=0;i=name.indexOf('/',i+1))
      need(!targets.has(name.slice(0,i)),'DEPLOYED_PATH_CONFLICT');
  }
  for (const file of Object.keys(pkg.payload)) {
    need(path.join(stage,modId+'.installing',file).length<=248 && path.join(game,file).length<=248,'PATH_LIMIT');
  }
  // Walk only the prefixes we intend to write. A deployed file, disabled
  // provider, orphan folder or prefix alias must never become an overwrite.
  const key=directoryKey(modId);
  let work=0;
  const probe = (root,code) => {
    const absent=new Set(), checked=new Set();
    for (const file of Object.keys(pkg.payload)) {
      let current=root;
      const parts=file.split('/');
      for (const [i,part] of parts.entries()) {
        current=path.join(current,part);
        if (absent.has(current)) break;
        if (checked.has(current)) continue;
        need(++work<=100000,'CONFLICT_SCAN_LIMIT');
        const s=fs.lstatSync(current,{throwIfNoEntry:false});
        if (!s) { absent.add(current);break; }
        need(!s.isSymbolicLink(),'REPARSE_PATH');
        need(i<parts.length-1 && s.isDirectory(),code);
        checked.add(current);
      }
    }
  };
  probe(game,'GAME_PATH_CONFLICT');
  const present = new Set();
  const folders = fs.readdirSync(stage,{withFileTypes:true});
  need(folders.length <= 10000,'CONFLICT_SCAN_LIMIT');
  for(const folder of folders) {
    const k=directoryKey(folder.name);
    need(!folder.isSymbolicLink(),'REPARSE_PATH');
    if (installed && folder.name===modId && folder.isDirectory()) {
      present.add(k);
      continue;
    }
    need(k!==key && k!==key+'.installing','DIRECTORY_COLLISION');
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

function verifyOwner(state,args,pkg) {
  const {gameId,downloadId,modId} = args;
  const record=state.persistent.downloads.files[downloadId], mod=state.persistent.mods[gameId]?.[modId];
  const attrs=mod?.attributes;
  need(mod && mod.state==='installed' && mod.id===modId && mod.installationPath===modId
    && mod.archiveId===downloadId && !mod.type && empty(mod.rules) && empty(mod.fileOverrides)
    && attrs?.source==='nexus' && positiveId(attrs.modId)===args.nexusModId && positiveId(attrs.fileId)===args.nexusFileId
    && attrs.fileMD5?.toLowerCase()===pkg.md5 && attrs.modSize===pkg.stagedBytes
    && isDeepStrictEqual(record?.installed,{gameId,modId}),'OWNER_MISMATCH');
  for(const profile of Object.values(state.persistent.profiles)) {
    if(profile.gameId!==gameId || !Object.hasOwn(profile.modState??{},modId)) continue;
    need(profile.modState[modId]?.enabled===false,'UNEXPECTED_ENABLE');
  }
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
        if (returned) {violation='DUPLICATE_CALLBACK';return;}
        returned=true;
        if (error || id!==modId) reject(Error('TRACKED_ZIP_NATIVE_FAILED_RECONCILE'));
        else resolve();
      };
      try {need(events.emit('start-install-download',downloadId,options,done),'NATIVE_HANDLER');}
      catch (error) {clearTimeout(timer);reject(error);}
    }),()=>permit(false));
    guard(will && did && !dispatching,'NATIVE_RESULT');
    guard(metadataSeen===(metadata!==undefined),'NATIVE_METADATA_CHANGED');
  } finally {
    for (const [event,listener] of listeners) events.removeListener(event,listener);
    if (expired && !returned && !will) events.prependListener('will-install-mod',refuseLate);
    expired=true;
  }
}

async function trackedZip(api,args,context,signal,effect,beforeCompletion) {
  const {selectors,util,catalog,admit,check,prove,unclaimed}=context;
  const {gameId,downloadId}=args;
  need(typeof admit==='function' && typeof api.lookupModMeta==='function','HOST_REQUIRED');
  check(args);
  need(args.size<=64*1024**2,'SIZE_LIMIT');
  const current=()=>api.getState();
  const quiet=()=>pinHost(current(),args,api,selectors,util);
  quiet();
  need(!signal?.aborted,'CANCELLED');
  // After dispatch a disconnected caller cannot revoke the native operation.
  // Keep the receipt and postflight alive even if the HTTP transport disappears.
  const {original,recheck}=await prove(args,effect ? undefined : signal,async()=>{
    need((await admit())?.hostVersion==='2.12.0','HOST_VERSION');
  });
  need(original.format==='zip' && original.trackedMD5Verified,'MD5_REQUIRED');
  const modId=ownerName(original.archivePath);
  const pkg=trackedInstallProof({archivePath:original.archivePath,size:args.size,sha256:args.sha256});
  try {
    recheck();
    const state=current();
    unclaimed(state,args,pkg.md5);
    let record;
    try {record=selectUnusedDownloadForZip(state,selectors,util,args,catalog);}
    catch (error) {
      if (/^DOWNLOAD_RETIRE_[A-Z_]+$/.test(error.message))
        throw Error(error.message.replace('DOWNLOAD_RETIRE_','TRACKED_ZIP_'));
      throw error;
    }
    checkOwners(state,args,modId,record,catalog);
    const before=hash(baseline(state));
    const manifest=inspectPaths(args,pkg,modId,state.persistent.mods[gameId]);
    const metadata=await api.lookupModMeta({gameId,fileMD5:pkg.md5,fileSize:pkg.bytes});
    need(Array.isArray(metadata) && metadata.length<=1,'METADATA_AMBIGUOUS');
    if (metadata.length) checkMetadata(metadata[0]?.value,args,pkg.md5,catalog);
    const match=structuredClone(metadata[0]?.value);
    checkReferences(state.persistent.mods[gameId],args,projectedOwner(record,args,modId,match),util);
    const reviewSHA256=hash(['tracked-nexus-zip/1',gameId,args.profileId,downloadId,modId,
      ...['gamePath','stagingPath','downloadPath'].map(key=>[args[key],args.filesystemIds[key]]),
      args.nexusModId,args.nexusFileId,args.sha256,original.generationSHA256,
      original.filenameSHA256,before,manifest,match,pkg.fileList,pkg.documents]);
    const permit=inside=>{
      check(args);
      recheck();
      if (!inside) {
        need(!signal?.aborted,'CANCELLED');
        quiet();
      }
      need(current().persistent.downloads.files[downloadId]===record && hash(baseline(current()))===before,
        'STALE_STATE');
      need(inspectPaths(args,pkg,modId,state.persistent.mods[gameId])===manifest,'MANIFEST_CHANGED');
      pkg.verifyPath(true);
    };
    const summary={modId,downloadId,reviewSHA256,payloadFilesVerified:pkg.payloadFiles,documentFiles:pkg.documents.length,
      nexusModId:args.nexusModId,nexusFileId:args.nexusFileId,archiveSha256Verified:true};
    if (!effect) {
      permit(false);
      return {...summary,archiveFiles:pkg.archiveFiles,archiveCRCVerified:true,unclaimedAcrossGames:true,
        archiveOnlyDocuments:true,conflictsChecked:true,nativeEffects:false};
    }
    need(args.modId===modId && args.reviewSHA256===reviewSHA256,'REVIEW_CHANGED');
    need((await admit())?.hostVersion==='2.12.0','HOST_VERSION');
    await register(api,args,record,pkg,match,permit,effect);
    // Stock calls back before modSize and its activities settle. Poll reads only.
    const until=performance.now()+15000;
    let readySince;
    while (true) {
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
    const stage=verifyStagedPayload(path.join(args.stagingPath,modId),pkg,()=>{});
    const verify=(afterSync=false)=>{
      quiet();
      unchangedAfter(current(),args,pkg,before);
      need(inspectPaths(args,pkg,modId,current().persistent.mods[gameId],true)===manifest,'MANIFEST_CHANGED');
      recheck();
      pkg.verifyPath(afterSync);
      stage(afterSync);
      pkg.verifyPath();
    };
    verify();
    beforeCompletion(verify);
    return {...summary,installedRecordVerified:true,enabled:false};
  } finally {pkg.close();}
}

async function observeTrackedInstall(api,args,prove) {
  const result={installed:false,disabled:false,archiveVerified:false,stagedBytesVerified:false,replayAllowed:false};
  let pkg;
  try {
    const {original,recheck}=await prove(args);
    need(original.format==='zip' && original.trackedMD5Verified && ownerName(original.archivePath)===args.modId,'ARCHIVE_CHANGED');
    pkg=trackedInstallProof({archivePath:original.archivePath,size:args.size,sha256:args.sha256});
    recheck();
    result.archiveVerified=true;
    result.payloadFiles=pkg.payloadFiles;
    result.documentFiles=pkg.documents.length;
    const state=api.getState(),mod=state.persistent.mods[args.gameId]?.[args.modId];
    const marker=state.persistent.downloads.files[args.downloadId]?.installed;
    result.installed=mod?.state==='installed' && mod.id===args.modId && mod.archiveId===args.downloadId
      && mod.installationPath===args.modId && mod.attributes?.source==='nexus'
      && positiveId(mod.attributes.modId)===args.nexusModId && positiveId(mod.attributes.fileId)===args.nexusFileId
      && marker?.gameId===args.gameId && marker.modId===args.modId;
    verifyOwner(state,args,pkg);
    result.disabled=true;
    verifyStagedPayload(path.join(args.stagingPath,args.modId),pkg,()=>{})(true);
    recheck();
    pkg.verifyPath(true);
    result.stagedBytesVerified=true;
  } catch { /* Missing or changed evidence cannot authorize a replay. */ }
  finally {pkg?.close();}
  return result;
}
module.exports={trackedZip,observeTrackedInstall};
