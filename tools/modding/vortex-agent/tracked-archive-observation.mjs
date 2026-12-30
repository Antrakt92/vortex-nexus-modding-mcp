// The only admitted prefix is dialog then ordinary. An intent does not
// prove a move. Never reconstruct a missing file or authorize a second move.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {safeComponent,ownerKey} from './owner-context.mjs';
import {parseDeployment,proveCurrentDeployment} from './capture-disk-baseline.mjs';
import {retainedUtcNs} from './tracked-prestart-review.mjs';
import {checkTrackedDeployment} from './tracked-window-counts.mjs';
import {trackedArchiveLane} from './tracked-switch-review.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_ARCHIVE_'+code);};
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const key=s=>ownerKey(s.replaceAll('\\','/'));
const stamp=s=>typeof s==='string' && /^\d+:[1-9]\d*:[1-9]\d*:[1-9]\d*$/.test(s);

// The independent records are retained before registration. For a new
// checkpoint generate the legacy projection in manifest order and pin the
// exact identities and link counts separately, including across a lost reply.
export async function captureInterruptedDeployment(plan,context,records){
  const manifestSHA256=plan.deploymentManifestSHA256;
  const baseline={manifestSHA256,files:{}};
  const disk=await deploymentProof({context,baseline},records,true);
  baseline.physicalSHA256=disk.physicalSHA256;
  const deployment={schema:'tracked-owner-protected-deployment/1',manifestSHA256,profileId:plan.profileId,
    baselineSHA256:hash(baseline),hardlinkIdentityAndBytesMatch:true,newOwnersDeployed:false,nativeEffects:false,
    files:records.length,bytes:records.reduce((n,row)=>n+row.bytes,0)};
  checkTrackedDeployment(plan,deployment,baseline);
  return {baseline,deployment,recheck:disk.recheck};
}

// Reopen the independently retained records, never paths from the manifest.
// Do not use rounded JSON numbers for the actual hardlink equality proof.
export async function deploymentProof({context,baseline},records,creating=false){
  const file=path.join(context.gamePath,'vortex.deployment.json');
  const manifest=await observeOrdinary(file,16*1024**2);
  check(manifest.sha256===baseline.manifestSHA256,'MANIFEST');
  const {files}=parseDeployment(manifest.buffer,context);
  const old=new Map(Object.entries(baseline.files).map(([rel,entry])=>[key(rel),entry]));
  check(Array.isArray(records) && records.length===files.length && (creating || records.length===old.size),'DEPLOYMENT');
  const pairs=records.map((record,i)=>{
    const {source,relPath,target}=files[i];
    const {game,stage,nodeId,links,bytes,sha256}=record;
    check(safeComponent(source) && (target===undefined || target==='')
      && typeof relPath==='string' && relPath.split(/[\\/]/).every(safeComponent) && typeof nodeId==='string'
      && /^\d+:[1-9]\d*$/.test(nodeId) && Number.isSafeInteger(links) && links>=2
      && path.join(context.gamePath,relPath)===game && path.join(context.stagingPath,source,relPath)===stage,
    'DEPLOYMENT');
    // Bind the numerical legacy projection as well as the exact string from
    // the independent capture. Always rehash once, even with cached stamps.
    const [dev,ino]=nodeId.split(':').map(Number);
    if(creating){
      check(!old.has(key(relPath)),'DEPLOYMENT');
      old.set(key(relPath),true);
      Object.defineProperty(baseline.files,relPath,{enumerable:true,
        value:{owner:source,device:dev,fileIndex:ino,bytes,sha256}});
    }else{
      const prior=old.get(key(relPath));
      check(prior && old.delete(key(relPath)) && prior.owner===source && prior.bytes===bytes
        && prior.sha256===sha256 && prior.device===dev && prior.fileIndex===ino,'DEPLOYMENT');
    }
    return {game,stage,nodeId,links,bytes,sha256};
  });
  const physicalSHA256=hash(pairs);
  if(Object.hasOwn(baseline,'physicalSHA256'))check(baseline.physicalSHA256===physicalSHA256,'DEPLOYMENT');
  const verify=proveCurrentDeployment(context,pairs);
  const recheck=async()=>{
    verify();
    const again=await observeOrdinary(file,16*1024**2);
    check(manifest.generation===again.generation && manifest.sha256===again.sha256,'MANIFEST');
  };
  return {physicalSHA256,manifestPin:[file,manifest.sha256,manifest.generation],recheck};
}

// Hold the same disk witnesses and independently approved scope through
// all steps. An existing journal can never bootstrap its own authority.
export function createArchiveGuard(physical,bindingSHA256){
  let disk,binding;
  return {
    async verifyPhysical(progress){
      disk??=await deploymentProof(progress,physical);
      await disk.recheck();
    },
    async verify(progress,host){
      const {controls,terminal,directoryId,originalSHA256}=progress;
      const {sessionId,launchSHA256,returnSHA256}=terminal;
      check(stamp(host.generation),'ADAPTER');
      const scope={schema:'tracked-interrupted-archive/1',sessionId,launchSHA256,returnSHA256,
        physicalSHA256:disk.physicalSHA256,originalSHA256,
        controlsSHA256:hash(controls.map(({root,rows})=>[root,rows])),hostSHA256:hash(host)};
      if(directoryId!==null || bindingSHA256!==undefined)check(bindingSHA256===hash(scope),'BINDING');
      if(directoryId!==null)check(terminal.bindingSHA256===bindingSHA256,'BINDING');
      binding??=scope;
      check(same(binding,scope) && same(progress.binding,directoryId===null?null:binding),'BINDING');
      await disk.recheck();
      progress.pins.push(disk.manifestPin);
      return structuredClone(binding);
    },
  };
}

const prefixNames=['BINDING.json','native-dialog.intent.json','native-dialog.mutation.lock','native-dialog.result.json',
  'ordinary.intent.json','ordinary.mutation.lock','ordinary.result.json'];
const id=s=>[s.dev,s.ino,s.birthtimeNs].join(':');
async function exists(file){
  try{await fs.lstat(file);return true;}
  catch(e){if(e.code==='ENOENT')return false;throw e;}
}
async function directory(dir){
  const stat=await fs.lstat(dir,{bigint:true});
  check(stat.isDirectory() && stat.ino>0n && path.isAbsolute(dir) && path.resolve(dir)===dir
    && path.relative(await fs.realpath(dir),dir)==='','DIRECTORY');
  return id(stat);
}

// A completed Cancel may have released its own control mutex between two
// reads. Pin the receipt names and generations too. Never read their bodies.
async function controlStamp(dir){
  const rows=[];
  const root=await directory(dir);
  const before=await fs.lstat(dir,{bigint:true});
  const items=(await fs.readdir(dir)).sort();
  check(items.length<=50000,'CONTROL_LIMIT');
  for(let i=0;i<items.length;i+=32){
    const files=items.slice(i,i+32).filter(n=>n!=='mutation.lock');
    rows.push(...await Promise.all(files.map(async name=>{
      const s=await fs.lstat(path.join(dir,name),{bigint:true});
      check(!s.isSymbolicLink() && s.ino>0n && (s.isFile() || s.isDirectory()),'CONTROL');
      return [name,id(s),s.isDirectory()?null:[s.ctimeNs,s.mtimeNs,s.size,s.nlink].join(':')];
    })));
  }
  const after=await fs.lstat(dir,{bigint:true});
  check(root===await directory(dir) && id(before)===root && id(after)===root
    && before.ctimeNs===after.ctimeNs && before.mtimeNs===after.mtimeNs,'CONTROL');
  return {root,changed:String(after.ctimeNs),rows};
}

export async function inspectArchiveProgress(context,proof,load,terminal){
  const {settled,stock,window}=context;
  const cache=terminal.schema==='tracked-cache-settlement/1';
  const end=cache?'INITIAL-CACHE.json':'INTERRUPTED.json';
  const names=[...prefixNames,end];
  const receipts=path.dirname(window.retainedMutationLock);
  const dialogs=path.dirname(window.retainedDialogLock);
  const present=await exists(settled);
  const directoryId=present?await directory(settled):null;
  const files=present?await fs.readdir(settled):[];
  check(!present || files.length>0 && files.length<=names.length
    && same(files.slice().sort(),names.slice(0,files.length).sort()),'PREFIX');
  const read=name=>load(path.join(settled,name));
  const binding=present?(await read('BINDING.json')).row:null;
  check(!present || binding?.schema===(cache?'tracked-cache-archive/1':'tracked-interrupted-archive/1'),'BINDING');
  if(present)terminal={...terminal,schema:cache?terminal.schema:'tracked-interrupted-settlement/2',bindingSHA256:hash(binding)};
  const controls=await Promise.all([controlStamp(receipts),controlStamp(dialogs)]);
  const lanes=[];
  let at=(BigInt(stock.mainGeneration)-116444736000000000n)*100n;
  if(cache && stock.lateObservation)at=retainedUtcNs(stock.lateObservedAtUTC,'TRACKED_ARCHIVE_TIME');
  for(const lane of ['native-dialog','ordinary']){
    const records=trackedArchiveLane(context,lane);
    const {source,destination,generation,sha256}=records.intent;
    const moved=files.includes(lane+'.mutation.lock');
    const confirmed=files.includes(lane+'.result.json');
    check(!await exists(path.join(path.dirname(source),'unresolved.json')),'UNRESOLVED');
    check(await exists(source)!==moved && await exists(destination)===moved,'LOCATION');
    const lock=await load(moved?destination:source,sha256);
    check(same(lock.row,records.lock) && (moved?same(lock.generation.split(':',3),generation.split(':',3))
      :lock.generation===generation),'LOCK');
    if(files.includes(lane+'.intent.json')){
      const {row:move}=await read(lane+'.intent.json');
      check(same(move,{...records.intent,atUTC:move.atUTC}),'INTENT');
      const ns=retainedUtcNs(move.atUTC,'TRACKED_ARCHIVE_TIME');
      check(ns>=at && ns<=BigInt(Date.now())*1000000n,'TIME');
      at=ns;
      check(moved,'MOVE_UNCERTAIN');
    }
    if(confirmed)check(same((await read(lane+'.result.json')).row,records.result),'RESULT');
    lanes.push({...records,generation:lock.generation,moved,confirmed});
  }
  let settledSHA256;
  if(files.includes(end)){
    const final=await read(end);
    check(same(final.row,terminal),'TERMINAL');
    settledSHA256=final.sha256;
  }
  return {settled,directoryId,controls,lanes,binding,terminal,settledSHA256,
    context:proof.after.snapshot.context,baseline:proof.baseline};
}
