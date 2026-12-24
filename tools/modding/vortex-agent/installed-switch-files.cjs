'use strict';

// Revalidate physical identities at each flag boundary. This protects the
// reviewed selection against a changed tree, not a substitute for the
// independent content hashes and preference checks before and after Deploy.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {ownerKey,safeComponent,switchOwners,checkOwnerPaths,orderReview}=require('./owner-switch.cjs');
const {readDeploymentFile}=require('./reviewed-after-files.cjs');

const need=(ok,code)=>{if(!ok) throw Error('OWNER_SWITCH_'+code);};
const node=s=>s.dev+':'+s.ino;
const generation=s=>[node(s),s.size,s.nlink,s.mtimeNs,s.ctimeNs].join(':');
const sample=file=>fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
function parts(rel) {
  need(typeof rel==='string' && rel.length<=4096,'PATH');
  const list=rel.split(/[\\/]/);
  need(list.length<=32 && list.every(safeComponent),'PATH');
  return list;
}

function observe(snapshot,pairs,manifest) {
  const {context}=snapshot;
  checkOwnerPaths(context,'OWNER_SWITCH_ROOTS');
  const mods=switchOwners(snapshot,pairs);
  manifest??=readDeploymentFile(context);
  need(manifest,'MANIFEST');
  const deployed=new Map();
  for(const entry of manifest.files) {
    const rel=parts(entry?.relPath).join('/');
    const key=ownerKey(rel);
    need(!deployed.has(key) && safeComponent(entry.source) && (entry.target===undefined || entry.target===''),'MANIFEST');
    deployed.set(key,{rel,source:entry.source});
  }

  const primary=new Map(pairs.flatMap(({priorId,nextId},i)=>[[priorId,i],[nextId,i]]));
  const live=new Map(), directories=new Set(), nodes=new Set(Object.values(context.filesystemIds));
  // Check both directions, including dependencies on a now-disabled ID.
  for(const field of ['priorId','nextId']) {
    const ids=new Set(pairs.map(pair=>pair[field]));
    const owners=mods.filter(m=>primary.has(m.id)?ids.has(m.id):m.enabled);
    const {reasons}=orderReview(new Map(owners.map(m=>[m.id,m])));
    if(reasons.length)throw Error('OWNER_SWITCH_'+reasons[0]);
  }
  const deployedOwners=new Map(), matched=new Set(), rows=[];
  const selected=new Set(mods.slice(0,primary.size).map(m=>m.installationPath));
  const providers=new Set(mods.filter(m=>m.enabled||primary.has(m.id)).map(m=>m.installationPath));
  const locations=new Set([ownerKey('vortex.deployment.json')]);
  const gameParents=new Set();
  let entries=0;
  function gameFile(rel) {
    let dir=context.gamePath;
    const tokens=parts(rel);
    for(const name of tokens.slice(0,-1)) {
      dir=path.join(dir,name);
      if(gameParents.has(dir))continue;
      const s=sample(dir);
      if(!s)return;
      need(!s.isSymbolicLink() && s.isDirectory() && s.ino>0n,'GAME_PARENT');
      gameParents.add(dir);
    }
    return sample(path.join(dir,tokens.at(-1)));
  }
  function inspectFile(mod,rel,s,dormant) {
    need(s.isFile(),'STAGE');
    if(dormant) {
      need(s.nlink===1n,'DORMANT_LINKS');
      return;
    }
    const key=ownerKey(rel), pair=primary.get(mod.id);
    need(!locations.has(key) && !directories.has(key),'PATH_COLLISION');
    const peer=live.get(key);
    // Only the two versions of one project may claim the very same path.
    if(peer) need(pair!==undefined && peer.pair===pair && peer.rel===rel && peer.id!==mod.id,'PATH_CONFLICT');
    live.set(key,{rel,pair,id:mod.id});
    if(pair===undefined)return;
    const winner=deployed.get(key);
    if(winner) {
      need(winner.rel===rel && selected.has(winner.source),'FOREIGN_OWNER');
      const current=gameFile(rel);
      need(current?.isFile() && !current.isSymbolicLink() && current.nlink===2n,'GAME_FILE');
      if(winner.source===mod.installationPath) {
        need(generation(current)===generation(s),'HARDLINK');
        matched.add(key);
        deployedOwners.set(mod.id,(deployedOwners.get(mod.id)??0)+1);
      } else need(s.nlink===1n,'UNEXPECTED_LINK');
    } else {
      need(!gameFile(rel) && s.nlink===1n,'UNMANAGED_DESTINATION');
    }
  }

  function walk(mod,root,rel,dormant) {
    need(++entries<=16000,'FILE_LIMIT');
    const tokens=rel ? parts(rel) : [];
    const file=path.join(root,...tokens);
    const s=sample(file);
    need(s && !s.isSymbolicLink() && s.ino>0n && !nodes.has(node(s)),'ALIAS');
    nodes.add(node(s));
    rows.push([mod.id,rel,generation(s)]);
    if(s.isFile()) {
      need(rel,'STAGE');
      inspectFile(mod,rel,s,dormant);
      return 1;
    }
    need(s.isDirectory() && tokens.length<32,'DIRECTORY');
    if(rel && !dormant) {
      const key=ownerKey(rel);
      need(!live.has(key) && !locations.has(key),'PATH_COLLISION');
      directories.add(key);
    }
    let count=0;
    const names=fs.readdirSync(file);
    need(names.length<=16000-entries,'FILE_LIMIT');
    for(const name of names.sort()) {
      need(safeComponent(name),'PATH');
      count+=walk(mod,root,rel?rel+'/'+name:name,dormant);
    }
    need(generation(sample(file))===generation(s),'CHANGED');
    return count;
  }

  for(const mod of mods.slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)) {
    const dormant=!primary.has(mod.id) && !mod.enabled;
    need(mod.type==='' && !mod.fileOverrides.length && !mod.nativeIdMismatch,'DEPLOYMENT_TYPE_OR_OVERRIDE');
    const root=path.join(context.stagingPath,mod.installationPath);
    const count=walk(mod,root,'',dormant);
    need(count>0,'STAGE_EMPTY');
    if(deployedOwners.has(mod.id))need(deployedOwners.get(mod.id)===count,'PARTIAL_DEPLOYMENT');
  }
  for(const [key,row] of deployed) {
    need(providers.has(row.source),'UNEXPECTED_DEPLOYMENT');
    if(selected.has(row.source))need(matched.has(key),'MISSING_STAGE');
  }
  const deployedPrior=deployedOwners.has(pairs[0].priorId);
  for(const {priorId,nextId} of pairs) {
    need(deployedOwners.has(priorId)===deployedPrior,'MIXED_DEPLOYMENT');
    need(deployedOwners.has(priorId)!==deployedOwners.has(nextId),'DEPLOYED_PAIR');
  }
  const filesSHA256=createHash('sha256').update(JSON.stringify([manifest.pin,rows])).digest('hex');
  return {filesSHA256,manifestSHA256:manifest.sha256,deployedPrior};
}

function switchFiles(snapshot,pairs,manifest) {
  try {return observe(snapshot,pairs,manifest);}
  catch(error) {
    if(/^OWNER_(SWITCH|DEPLOY)_[A-Z_]+$/.test(error?.message))throw error;
    throw Error('OWNER_SWITCH_FILES_UNVERIFIED');
  }
}
module.exports={switchFiles};
