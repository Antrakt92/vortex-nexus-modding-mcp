import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {ownerKey,safeComponent,persistentSegment} from './owner-context.mjs';
import {validateTrackedPackages,inspectTrackedPlanWindows} from './tracked-owner-preflight.mjs';
import {plainRenderer212,reviewedPatchedRenderer212} from './tracked-owner-start.mjs';
import {supportsUpdateCompanions,updateRendererForSchema} from './tracked-update-renderers.mjs';
import {validatePatchedOwnerEvidence} from './tracked-owner-patched-payload.mjs';
import {patchFitsNativeCap,reviewedCodec} from './collection-hdiff.mjs';
import fs from 'node:fs/promises';
import {assertUpdateTrees,unchangedTreeSHA256,updateRequestSHA256} from './tracked-update-212.mjs';
import {inspectOriginalManifest,inspectZipManifest} from './tracked-zip-review.mjs';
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
export async function inspectCompiledPayload(window,context,options){
  const review=await beginCompiledReview(window,context,options);
  return review.finish();
}

// Keep the first generations across intervening windows. A count is returned
// only after the second full byte verification, never from the initial scan.
export async function beginCompiledReview(window,context,{localStateRoot=localState,signal}={}){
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
  return {async finish(){
    signal?.throwIfAborted();
    const end=await observeOrdinary(file,1024**2);
    check(end.sha256===start.sha256 && end.generation===start.generation,'PATCH_BINDING');
    // Directory timestamps cannot detect an in-place change to an earlier file.
    for(const {member,row,generation} of pins){
      signal?.throwIfAborted();
      const current=await observeOrdinary(member,row.bytes);
      check(current.sha256===row.sha256 && current.buffer.length===row.bytes
        && current.generation===generation,'COMPILED_FILE');
    }
    for(const {census,before} of directories)check(same(before,await census()),'COMPILED_TREE');
    signal?.throwIfAborted();
    return pins.length;
  }};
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

const launchLimit=2*1024**2;
// Leave room when automatically combining archives. The launch controller
// checks the real paths, approvals, binary pins and final serialized size.
const combinedRowsLimit=launchLimit-16*1024;
const maxManifestBytes=16*1024**2;
const jsonBytes=value=>Buffer.byteLength(JSON.stringify(value));

function draftRow(window,index,profileId,ownerId,installTime,archiveGenerationSHA256){
  const p=window.packages[index];
  const selection={profileId,downloadId:p.downloadId,ownerId,fileName:p.archiveFilename,
    nexusModId:p.modId,nexusFileId:p.fileId,size:p.bytes,md5:p.md5,version:p.version,installTime};
  const row={selection,format:p.format,archiveSHA256:p.sha256,archiveGenerationSHA256};
  if(window.rows[index].collectionInstallSpec)row.collectionInstallSpec=window.rows[index].collectionInstallSpec;
  if(Object.hasOwn(window.rows[index],'unchangedSHA256'))row.unchangedSHA256=window.rows[index].unchangedSHA256;
  row.files=window.rows[index].files.map(({path,bytes,sha256})=>({path,bytes,sha256}));
  return row;
}

// IDs are fixed by the reviewed filenames. ISO timestamps and SHA-256 fields
// have fixed JSON widths. Count only here, never emit a provisional digest.
function draftBytes(window,profileId,names){
  const width='x'.repeat(64);
  return jsonBytes(names.map((name,i)=>({
    ...draftRow(window,i,profileId,name,'x'.repeat(24),width),requestSHA256:width,
  })));
}

function zipWindow(packages,payloadText){
  check(payloadText.isWellFormed(),'DOCUMENT');
  const {rows,items}=inspectZipManifest(packages,Buffer.from(payloadText));
  const window={...plainRenderer212(packages),packages,payloadText,rows,patches:0,payloadSHA256:hash(payloadText)};
  return {window,items};
}

// Preserve the exact bytes of a single input. Re-bind a combined manifest once,
// after checking the pins of each constituent, without splitting any source.
function finishZip(group){
  const {window,items,inputs}=group;
  if(inputs.length===1)return {...window,inputs};
  const payloadText=JSON.stringify({packages:items})+'\n';
  const manifestSHA256=hash(payloadText);
  const packages=group.packages.map(p=>({...p,manifestSHA256}));
  return {...zipWindow(packages,payloadText).window,inputs};
}

export function overlappingDestinations(rows){
  const paths=new Map(),directories=new Set();
  for(const row of rows)for(const file of row.files){
    const key=ownerKey(file.path);
    for(let end=key.indexOf('/');end>=0;end=key.indexOf('/',end+1))directories.add(key.slice(0,end));
    paths.set(key,(paths.get(key)??0)+1);
  }
  return [...paths].filter(([key,n])=>n>1 || directories.has(key)).length;
}

// Explicit opt-in. The previous planner still selects only exact historical
// candidates. One compiled patch group may be surrounded by plain groups.
function singleWindow(input){
  const {profileId,sources}=input;
  const candidateAsarSHA256=updateRendererForSchema(input.schema);
  check(exact(input,'schema profileId sources') && candidateAsarSHA256
    && Array.isArray(sources) && sources.length>=1 && sources.length<=8,'UPDATE_SCOPE');
  const packages=[],rows=[],originals=[];
  let patched;
  for(const source of sources){
    const patch=source?.kind==='patched';
    check((patch || source?.kind==='original') && exact(source,patch?
      'kind packages payloadText evidenceText replayText':'kind packages payloadText'),'FIELDS');
    const group=source.packages;
    validateTrackedPackages(group,profileId);
    check(group.every(p=>['zip','rar5'].includes(p.format) && p.bytes<=64*1024**2
      && /^[a-z0-9.+_-]{1,64}$/i.test(p.version)),'UPDATE_FORMAT');
    packages.push(...group);
    if(patch){
      check(!patched,'PATCH_GROUP');
      patched=patchedWindow(source);
      check(isPatchedTaskFile(patched.patchedPayloadFile),'PATCH_ROOT');
      rows.push(...patched.rows);
      for(const pkg of parse(source.evidenceText).packages){
        originals.push(pkg.originalAndFinalFullTree.map(f=>({path:f.path,bytes:f.originalBytes,sha256:f.originalSHA256})));
      }
    }else{
      check(typeof source.payloadText==='string' && source.payloadText.isWellFormed(),'DOCUMENT');
      const manifest=inspectOriginalManifest(group,Buffer.from(source.payloadText));
      for(const [i,row] of manifest.rows.entries()){
        check(row.files.length===manifest.items[i].files.length,'UPDATE_PROJECTION');
        rows.push(row);
        originals.push(row.files);
      }
    }
  }
  const names=validateTrackedPackages(packages,profileId);
  // The update renderer applies its component rules to persistent IDs too.
  check([profileId,...names,...packages.map(p=>p.downloadId)].every(id=>
    safeComponent(id) && persistentSegment(id) && !/^(?:com|lpt)0 *(?:\.|$)/i.test(id)
    && !/^(?:fomod|vortex_override_instructions\.json|__folder_managed_by_vortex)$/i.test(id)),'UPDATE_NAME');
  check(new Set(packages.map(p=>p.modId)).size===packages.length,'DUPLICATE');
  if(supportsUpdateCompanions(candidateAsarSHA256))for(const [i,row] of rows.entries()){
    const pin=unchangedTreeSHA256(row,originals[i]);
    if(pin)row.unchangedSHA256=pin;
  }
  assertUpdateTrees(rows);
  assertUpdateTrees(rows.map((r,i)=>({...r,files:originals[i]})));
  const updateReviewSHA256=hash(JSON.stringify(input));
  const window={kind:'reviewed-update',packages,rows,originals,patched,patches:patched?.patches??0,
    inputs:sources.map((_,i)=>i),payloadSHA256:updateReviewSHA256,candidateAsarSHA256};
  check(draftBytes(window,profileId,names)<=combinedRowsLimit,'DRAFT_LIMIT');
  return summarize(profileId,packages,sources,[window],0);
}

export function prepareTrackedUpdate(input){
  if(Object.hasOwn(input,'schema'))return singleWindow(structuredClone(input));
  const {profileId}=input;
  let {sources}=input;
  check(Array.isArray(sources) && sources.length>0 && sources.length<=32,'SOURCES');
  sources=structuredClone(sources);
  const windows=[],owners=[],all=[],destinations=[];
  let pending;
  function flush(){
    if(pending)windows.push(finishZip(pending));
    pending=undefined;
  }
  for(const [index,source] of sources.entries()){
    const {kind,packages,payloadText}=source;
    check(exact(source,kind==='patched'?'kind packages payloadText evidenceText replayText':
      kind==='rar5'?'kind packages':'kind packages payloadText'),'FIELDS');
    const names=validateTrackedPackages(packages,profileId);
    owners.push(...names.map(ownerKey));
    all.push(...packages);
    check(all.length<=32,'LIMIT');
    let window,items;
    if(kind==='patched')window=patchedWindow(source);
    else if(kind==='zip' && typeof payloadText==='string')({window,items}=zipWindow(packages,payloadText));
    else{
      check(kind==='rar5' && packages.length===1 && packages[0].format==='rar5','KIND');
      const route=plainRenderer212(packages);
      window={kind:route.kind,candidateAsarSHA256:route.candidateAsarSHA256,packages,
        rows:[{files:route.files}],patches:0,payloadSHA256:packages[0].manifestSHA256};
    }
    destinations.push(...window.rows);
    const bytes=draftBytes(window,profileId,names);
    const schema=kind==='patched'?'tracked-owner-patched-launch/1':'tracked-owner-launch/1';
    check(bytes+jsonBytes({schema,profileId,rows:[]})-2<=launchLimit,'DRAFT_LIMIT');
    if(kind!=='zip'){
      flush();
      windows.push({...window,inputs:[index]});
      continue;
    }
    const manifestBytes=jsonBytes({packages:items})+1;
    // Joining two non-empty arrays replaces "][" with ",". For the manifest
    // also remove a repeated object wrapper and the extra trailing newline.
    const delta=manifestBytes-jsonBytes({packages:[]});
    if(pending && pending.packages.length+packages.length<=8 && pending.bytes+bytes-1<=combinedRowsLimit
      && pending.manifestBytes+delta<=maxManifestBytes){
      pending.inputs.push(index);
      pending.packages.push(...packages);
      pending.items.push(...items);
      pending.bytes+=bytes-1;
      pending.manifestBytes+=delta;
    }else{
      flush();
      pending={window,items,inputs:[index],packages:packages.slice(),bytes,manifestBytes};
    }
  }
  flush();
  check(new Set([...owners,...all.map(p=>ownerKey(p.downloadId))]).size===2*all.length
    && new Set(all.map(p=>ownerKey(p.requestId))).size===all.length
    && ['fileId','modId','md5','sha256']
    .every(k=>new Set(all.map(p=>p[k])).size===all.length),'DUPLICATE');
  return summarize(profileId,all,sources,windows,overlappingDestinations(destinations));
}

function summarize(profileId,all,sources,windows,conflicts){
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
  options={...options,localDownloadIds:structuredClone(options.localDownloadIds)};
  signal?.throwIfAborted();
  const {report,first,window,observation,reviews,planned}=await inspectTrackedPlanWindows(input,index,read,options);
  const checks=reviews.map(({routeReview,planned,readAndVerifyMs},offset)=>{
    const i=first+offset;
    check(routeReview.candidateAsarSHA256===report.windows[i].candidateAsarSHA256
      && routeReview.inputSHA256===report.windows[i].requestSetSHA256,'REVIEW_CHANGED');
    return {index:i,receipts:planned.length,filesVerified:routeReview.payloadFilesVerified,readAndVerifyMs};
  });
  signal?.throwIfAborted();
  const verified=performance.now();
  const draft=prepareWindowRows(window,observation);
  if(window.kind==='reviewed-update' && options.localDownloadIds)draft.updateLocalDownloadIds=options.localDownloadIds;
  return {report,index:first,checks,observation,draft,durationsMs:{plan:planned-started,
    readAndVerify:verified-planned,assemble:performance.now()-verified}};
}

// Use only with the observation returned by the full review above. This
// private draft lacks an approval, launch session, binary paths and deadline.
export function prepareWindowRows(window,observation){
  const {profileId}=observation.context;
  const rows=window.packages.map((_,i)=>{
    const original=observation.planned[i];
    const row=draftRow(window,i,profileId,original.ownerId,observation.observedAtUTC,original.archiveGenerationSHA256);
    const requestSHA256=window.kind==='reviewed-update'
      ? updateRequestSHA256(row,window.payloadSHA256,observation.protectedStateSHA256,observation.deploymentManifestSHA256)
      : hash(JSON.stringify(row));
    return {...row,requestSHA256};
  });
  check(jsonBytes(rows)<=launchLimit,'DRAFT_LIMIT');
  return {schema:'tracked-update-window-draft/1',packages:window.packages,rows,
    ...(window.kind==='reviewed-update'?{updateReviewSHA256:window.payloadSHA256,
      updateBaselineSHA256:observation.protectedStateSHA256,
      ...(window.patched?{patchedPayloadFile:window.patched.patchedPayloadFile,
        patchedPayloadSHA256:window.patched.payloadSHA256}:{})}:{}),
    ...(window.payloadText===undefined?{}:{payloadText:window.payloadText}),
    ...(window.kind==='patched'?{patchedPayloadFile:window.patchedPayloadFile,patchedPayloadSHA256:window.payloadSHA256}:{}),
    payloadSHA256:window.payloadSHA256,manifestSHA256:observation.deploymentManifestSHA256,
    stateSHA256:observation.protectedStateSHA256,approved:false,nativeEffects:false};
}

// Finish module evaluation before loading the planner or CLI dependencies.
async function main(){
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
    check(exact(input,'profileId sources') || exact(input,'schema profileId sources'),'FIELDS');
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

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) void main();
