import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {ownerKey} from './owner-context.mjs';
import {assertTrackedArchiveGeneration} from './tracked-owner-host.mjs';
import {inspectStageNames} from './tracked-owner-persisted-readback.mjs';
import {validateTrackedPackages,inspectTrackedOwnerWindow} from './tracked-owner-preflight.mjs';
import {plainRenderer212,reviewedPatchedRenderer212} from './tracked-owner-start.mjs';
import {validatePatchedOwnerEvidence} from './tracked-owner-patched-payload.mjs';
import {patchFitsNativeCap,reviewedCodec} from './collection-hdiff.mjs';
import fs from 'node:fs/promises';
import {bindZipReview} from './tracked-zip-review.mjs';
import {reviewedOwnerFiles} from './tracked-native-payload.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_BATCH_'+code);};
const hash=data=>createHash('sha256').update(data).digest('hex');
const pin=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const exact=(obj,fields)=>obj && !Array.isArray(obj) && same(Object.keys(obj).sort(),fields.split(' ').sort());
function parse(text,maxBytes=1024**2) {
  check(typeof text==='string' && text.isWellFormed(),'DOCUMENT');
  return parseStrictJSON(Buffer.from(text),{maxBytes,maxTokens:1000000});
}

const localState=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../local-state');
export function isPatchedTaskFile(file,root=localState){
  return typeof file==='string' && path.isAbsolute(file) && path.resolve(file)===file
    && path.basename(file)==='PATCHED-PAYLOAD.json'
    && path.relative(root,path.dirname(path.dirname(file)))==='';
}

// Early draft check only. Never pass a fabricated approval to the pinned
// renderer binder, which repeats the complete check at custody time.
export async function inspectCompiledPayload(window,context,{localStateRoot=localState,signal}={}){
  const {patchedPayloadFile:file,payloadSHA256,rows}=structuredClone(window);
  const task=path.dirname(file);
  const outside=(a,b)=>{const rel=path.relative(a,b);return rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel);};
  check(isPatchedTaskFile(file,localStateRoot) && [context.gamePath,context.stagingPath,context.downloadPath]
    .every(root=>path.isAbsolute(root)&&outside(task,root)&&outside(root,task)),'PATCH_ROOT');
  const start=await observeOrdinary(file,1024**2);
  check(start.sha256===payloadSHA256,'PATCH_BINDING');
  const {packages}=parse(start.buffer.toString());
  check(packages.length===rows.length && rows.length>=1 && rows.length<=8,'PATCH_BINDING');
  const pins=[],directories=[];
  let total=0;
  for(const [index,pkg] of packages.entries()){
    const root=path.join(task,'payload-'+index);
    const members=pkg.files.map((_,j)=>'member-'+String(j).padStart(4,'0'));
    check(pkg.sourceRoot===root && members.length===rows[index].files.length
      && members.length>0 && members.length<=4096,'PATCH_ROOT');
    const census=async()=>{
      const stat=await fs.lstat(root,{bigint:true});
      check(stat.isDirectory()&&!stat.isSymbolicLink()&&stat.ino>0n&&path.relative(root,await fs.realpath(root))===''
        && same((await fs.readdir(root)).sort(),members),'COMPILED_TREE');
      return [stat.dev,stat.ino,stat.ctimeNs,stat.mtimeNs];
    };
    directories.push({census,before:await census()});
    for(const [j,name] of members.entries()){
      signal?.throwIfAborted();
      const {sourceRelative,...row}=pkg.files[j];
      check(sourceRelative===name && same(row,rows[index].files[j])
        && Number.isSafeInteger(row.bytes) && row.bytes>=0 && row.bytes<=64*1024**2
        && (total+=row.bytes)<=256*1024**2,'COMPILED_FILE');
      const member=path.join(root,name);
      const observed=await observeOrdinary(member,row.bytes);
      check(observed.sha256===row.sha256 && observed.buffer.length===row.bytes,'COMPILED_FILE');
      pins.push({member,row,generation:observed.generation});
    }
  }
  // Directory timestamps cannot detect an in-place change to an earlier file.
  for(const {member,row,generation} of pins){
    signal?.throwIfAborted();
    const current=await observeOrdinary(member,row.bytes);
    check(current.sha256===row.sha256 && current.generation===generation,'COMPILED_FILE');
  }
  for(const {census,before} of directories)check(same(before,await census()),'COMPILED_TREE');
  const end=await observeOrdinary(file,1024**2);
  check(end.sha256===start.sha256 && end.generation===start.generation,'PATCH_BINDING');
  return pins.length;
}

// Compare the compiler's three immutable inputs in memory. The controller must
// still re-open the actual archive, payload and reviewed renderer before use.
function patchedWindow({packages,payloadText,evidenceText,replayText}){
  const payload=parse(payloadText), receipt=parse(replayText);
  const review=validatePatchedOwnerEvidence(parse(evidenceText));
  const manifestSHA256=hash(payloadText);
  check(exact(payload,'schema evidenceSHA256 patchArchiveSHA256 nativeReplaySHA256 packages nativeEffects')
    && payload.schema==='tracked-owner-patched-payload/1' && payload.nativeEffects===false
    && payload.nativeReplaySHA256===hash(replayText) && payload.evidenceSHA256===hash(evidenceText)
    && pin(payload.patchArchiveSHA256) && Array.isArray(payload.packages)
    && payload.packages.length===packages.length && packages.length===review.packages.length
    && packages.every(p=>p.manifestSHA256===manifestSHA256),'PATCH_BINDING');
  check(receipt?.schema==='collection-hdiff-result/1' && receipt.nativeEffects===false
    && reviewedCodec(receipt.appAsarSHA256,receipt.wasmSHA256) && pin(receipt.planSHA256)
    && Array.isArray(receipt.operations) && receipt.operations.length<=packages.length*64,'REPLAY');
  const results=new Map(receipt.operations.map(op=>[op.id,op]));
  check(results.size===receipt.operations.length,'REPLAY_COUNT');
  const task=path.dirname(payload.packages[0].sourceRoot);
  check(path.isAbsolute(task) && path.resolve(task)===task,'PATCH_ROOT');
  const operations=[];
  const rows=packages.map((p,index)=>{
    const pkg=payload.packages[index],source=review.packages[index];
    const {canonicalArchive,originalAndFinalFullTree:tree,binaryPatches,...scope}=source;
    const {sourceRoot,files,...actual}=pkg;
    check(same(scope,actual) && sourceRoot===path.join(task,'payload-'+index)
      && path.basename(canonicalArchive)===p.archiveFilename && Array.isArray(files)
      && tree.length===files.length && p.modId===pkg.nexusModId && p.fileId===pkg.nexusFileId
      && p.bytes===pkg.archiveBytes && p.sha256===pkg.archiveSHA256 && p.md5===pkg.archiveMD5
      && p.version===pkg.version,'PATCH_SOURCE');
    const lookup=new Map(tree.map(entry=>[entry.path,entry]));
    const deltas=new Map(binaryPatches.map(d=>[d.destination,d]));
    const outputs=files.map((f,j)=>{
      const original=lookup.get(f.path),d=deltas.get(f.path);
      check(exact(f,'sourceRelative path bytes sha256') && original && lookup.delete(f.path)
        && f.sourceRelative==='member-'+String(j).padStart(4,'0') && f.sha256===original.expectedSHA256
        && f.bytes===(d?d.postimageBytes:original.originalBytes),'PATCH_MEMBER');
      if(d){
        const id='p'+index+'-'+j,op=results.get(id);
        const dir='original-'+index+'/';
        operations.push({id,action:'apply',
          original:{path:dir+f.sourceRelative,sha256:d.originalSHA256,crc32:d.originalCRC32},
          patch:{path:dir+id+'.diff',sha256:d.assetSHA256},
          target:{sha256:d.targetSHA256,bytes:d.postimageBytes}});
        check(op?.action==='apply' && results.delete(id) && op.output===id+'.patched'
          && op.original?.bytes===d.originalBytes && op.original.sha256===d.originalSHA256
          && op.original.crc32===d.originalCRC32 && op.patch?.sha256===d.assetSHA256
          && Number.isSafeInteger(op.patch.bytes) && op.patch.bytes>0
          && patchFitsNativeCap(d.originalBytes,op.patch.bytes) && op.nativeSizeValidatorPassed===true
          && op.replaySHA256Matched===true && op.postimage?.sha256===f.sha256
          && op.postimage.bytes===f.bytes,'PATCH_REPLAY');
      }
      return {path:f.path,sha256:f.sha256,bytes:f.bytes};
    });
    const selection={fileName:p.archiveFilename,nexusModId:p.modId,nexusFileId:p.fileId,
      size:p.bytes,md5:p.md5,version:p.version};
    const row={selection,archiveSHA256:p.sha256,format:p.format,collectionInstallSpec:pkg.collectionInstallSpec};
    const members=reviewedOwnerFiles(row,outputs);
    check(members.length===files.length,'PATCH_PROJECTION');
    return {...row,files:members};
  });
  check(results.size===0 && Buffer.byteLength(JSON.stringify(rows))<=2*1024**2,'REPLAY_COUNT');
  const plan={schema:'collection-hdiff-plan/1',output:'replay',operations};
  check(receipt.planSHA256===hash(JSON.stringify(plan)+'\n'),'REPLAY_PLAN');
  const payloadFile=path.join(task,'PATCHED-PAYLOAD.json');
  const candidateAsarSHA256=isPatchedTaskFile(payloadFile)?reviewedPatchedRenderer212(rows,payloadFile,manifestSHA256):null;
  return {kind:'patched',packages,rows,candidateAsarSHA256,patchedPayloadFile:payloadFile,
    patches:receipt.operations.length,payloadSHA256:manifestSHA256};
}

// Re-bind a newly combined ZIP manifest only after validating every input pin.
// Do not split an approved group, reorder rows or merge across renderer types.
function zipWindow(packages,payloadText){
  const rows=bindZipReview(packages,Buffer.from(payloadText));
  return {...plainRenderer212(packages),packages,payloadText,rows,patches:0,payloadSHA256:hash(payloadText)};
}
function combined(left,right){
  if(left?.kind!=='plain-zip' || right.kind!=='plain-zip' || left.packages.length+right.packages.length>8)return;
  const items=w=>parse(w.payloadText,16*1024**2).packages;
  const payloadText=JSON.stringify({packages:[...items(left),...items(right)]})+'\n';
  if(Buffer.byteLength(payloadText)>16*1024**2)return;
  const manifestSHA256=hash(payloadText);
  const packages=[...left.packages,...right.packages].map(p=>({...p,manifestSHA256}));
  try{return zipWindow(packages,payloadText);}
  catch(error){if(error.message!=='TRACKED_ZIP_LAUNCH_LIMIT')throw error;}
}

export function prepareTrackedUpdate({profileId,sources}){
  check(Array.isArray(sources) && sources.length>0 && sources.length<=32,'SOURCES');
  sources=structuredClone(sources);
  const windows=[],owners=[],all=[],paths=new Map(),directories=new Set();
  for(const [index,source] of sources.entries()){
    const {kind,packages,payloadText}=source;
    check(exact(source,kind==='patched'?'kind packages payloadText evidenceText replayText':
      kind==='rar5'?'kind packages':'kind packages payloadText'),'FIELDS');
    const names=validateTrackedPackages(packages,profileId);
    owners.push(...names.map(ownerKey));
    all.push(...packages);
    check(all.length<=32,'LIMIT');
    let window;
    if(kind==='patched')window=patchedWindow(source);
    else if(kind==='zip' && typeof payloadText==='string')window=zipWindow(packages,payloadText);
    else{
      check(kind==='rar5' && packages.length===1 && packages[0].format==='rar5','KIND');
      const route=plainRenderer212(packages);
      window={kind:route.kind,candidateAsarSHA256:route.candidateAsarSHA256,packages,
        rows:[{files:route.files}],patches:0,payloadSHA256:packages[0].manifestSHA256};
    }
    for(const row of window.rows)for(const file of row.files){
      const key=ownerKey(file.path);
      for(let end=key.indexOf('/');end>=0;end=key.indexOf('/',end+1))directories.add(key.slice(0,end));
      paths.set(key,(paths.get(key)??0)+1);
    }
    const last=windows.at(-1),merged=combined(last,window);
    if(merged)windows[windows.length-1]={...merged,inputs:[...last.inputs,index]};
    else windows.push({...window,inputs:[index]});
  }
  check(new Set(owners).size===owners.length && new Set(all.map(p=>ownerKey(p.requestId))).size===all.length
    && ['downloadId','fileId','modId','md5','sha256']
    .every(k=>new Set(all.map(p=>p[k])).size===all.length),'DUPLICATE');
  const conflicts=[...paths].filter(([key,n])=>n>1 || directories.has(key)).length;
  const unknown=windows.filter(w=>!w.candidateAsarSHA256).length;
  const report={schema:'tracked-update-plan/1',status:unknown||conflicts?'held':'review_required',
    profileId,gameId:'cyberpunk2077',appVersion:'2.12.0',archives:all.length,
    overlappingDestinations:conflicts,unsupportedWindows:unknown,coalescedSources:sources.length-windows.length,
    windows:windows.map(w=>({kind:w.kind,inputs:w.inputs,archives:w.packages.length,
      candidateAsarSHA256:w.candidateAsarSHA256,requestSetSHA256:hash(JSON.stringify(w.packages)),
      payloadSHA256:w.payloadSHA256,patches:w.patches,stagedFiles:w.rows.reduce((n,r)=>n+r.files.length,0),
      needsFreshBaseline:true})),registrationApproved:false,deployApproved:false,nativeEffects:false};
  return {report,windows};
}

// Review every planned window before the first change. Only the next one
// gets a draft. New disabled records make this baseline stale immediately.
export async function inspectPreparedWindow(input,index,read,options={}){
  const started=performance.now();
  const {signal}=options;
  signal?.throwIfAborted();
  const localDownloadIds=structuredClone(options.localDownloadIds);
  const {report,windows}=prepareTrackedUpdate(input);
  const all=index==='all', first=all?0:index;
  check(report.status==='review_required' && Number.isInteger(first) && first>=0 && first<windows.length,
    'WINDOW_HELD');
  // Freeze the patch bindings before the first asynchronous host read.
  const patchInputs=windows.map(w=>w.kind==='patched'?structuredClone(input.sources[w.inputs[0]]):undefined);
  const planned=performance.now();
  const checks=[],originals=[];
  let observation;
  for(let i=first;i<(all?windows.length:first+1);i++){
    const w=windows[i],start=performance.now();
    const current=await inspectTrackedOwnerWindow(w.packages,report.profileId,read,{
      signal,localDownloadIds,includeBaseline:i===first,reviewRoute:true,
      patchSource:patchInputs[i],payloadBytes:w.payloadText===undefined?undefined:Buffer.from(w.payloadText)});
    check(current.routeReview.candidateAsarSHA256===w.candidateAsarSHA256
      && current.routeReview.inputSHA256===report.windows[i].requestSetSHA256,'REVIEW_CHANGED');
    if(i===first)observation=current;
    else check(same(observation.context,current.context)
      && observation.protectedStateSHA256===current.protectedStateSHA256
      && observation.deploymentManifestSHA256===current.deploymentManifestSHA256
      && same(observation.updater,current.updater)
      && observation.deploymentPending===current.deploymentPending,'BASELINE_CHANGED');
    originals.push(...current.planned);
    checks.push({index:i,receipts:current.planned.length,filesVerified:current.routeReview.payloadFilesVerified,
      readAndVerifyMs:performance.now()-start});
  }
  if(checks.length>1){
    const {stagingPath,downloadPath}=observation.context;
    await inspectStageNames(stagingPath,originals.map(x=>x.ownerId),0);
    for(const row of originals)assertTrackedArchiveGeneration(
      path.join(downloadPath,row.archiveName),row.archiveGenerationSHA256);
  }
  signal?.throwIfAborted();
  const verified=performance.now();
  const draft=prepareWindowRows(windows[first],observation);
  return {report,index:first,checks,observation,draft,durationsMs:{plan:planned-started,
    readAndVerify:verified-planned,assemble:performance.now()-verified}};
}

// Use only with the observation returned by the full review above. This
// private draft lacks an approval, launch session, binary paths and deadline.
function prepareWindowRows(window,observation){
  const {profileId}=observation.context;
  const rows=window.packages.map((p,i)=>{
    const original=observation.planned[i];
    const selection={profileId,downloadId:p.downloadId,ownerId:original.ownerId,fileName:p.archiveFilename,
      nexusModId:p.modId,nexusFileId:p.fileId,size:p.bytes,md5:p.md5,version:p.version,
      installTime:observation.observedAtUTC};
    const row={selection,format:p.format,archiveSHA256:p.sha256,archiveGenerationSHA256:original.archiveGenerationSHA256};
    if(window.kind==='patched')row.collectionInstallSpec=window.rows[i].collectionInstallSpec;
    row.files=window.rows[i].files.map(({path,bytes,sha256})=>({path,bytes,sha256}));
    return {...row,requestSHA256:hash(JSON.stringify(row))};
  });
  check(Buffer.byteLength(JSON.stringify(rows))<=2*1024**2,'DRAFT_LIMIT');
  return {schema:'tracked-update-window-draft/1',packages:window.packages,rows,
    ...(window.payloadText===undefined?{}:{payloadText:window.payloadText}),
    ...(window.kind==='patched'?{patchedPayloadFile:window.patchedPayloadFile,patchedPayloadSHA256:window.payloadSHA256}:{}),
    payloadSHA256:window.payloadSHA256,manifestSHA256:observation.deploymentManifestSHA256,
    stateSHA256:observation.protectedStateSHA256,approved:false,nativeEffects:false};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const stop=new AbortController();
  const cancel=()=>stop.abort(Error('TRACKED_BATCH_CANCELLED'));
  process.on('SIGINT',cancel);
  try{
    const [mode,file,sha,index,...ids]=process.argv.slice(2);
    check(mode==='--review-window' && pin(sha) && /^(?:all|0|[1-9][0-9]?)$/.test(index) && ids.length<=32,'USAGE');
    const maxBytes=48*1024**2;
    const source=await observeOrdinary(file,maxBytes);
    check(source.sha256===sha,'INPUT_CHANGED');
    const input=parseStrictJSON(source.buffer,{maxBytes,maxTokens:2000000,maxDepth:64});
    check(exact(input,'profileId sources'),'FIELDS');
    const result=await inspectPreparedWindow(input,index==='all'?index:Number(index),undefined,
      {signal:stop.signal,localDownloadIds:ids.length?ids:undefined});
    const final=await observeOrdinary(file,maxBytes);
    check(final.sha256===sha && final.generation===source.generation,'INPUT_CHANGED');
    stop.signal.throwIfAborted();
    console.log(JSON.stringify({inputSHA256:sha,...result}));
  }catch(error){
    const code=/^TRACKED_[A-Z0-9_]{1,88}$/.test(error?.message)?error.message:'TRACKED_BATCH_FAILED';
    console.error(code);
    process.exitCode=1;
  }finally{process.off('SIGINT',cancel);}
}
