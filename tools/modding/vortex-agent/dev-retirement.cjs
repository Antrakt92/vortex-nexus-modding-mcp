'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {readModLifecycle} = require('./lifecycle-inspection.cjs');
const {packageProof,verifyTrackedStagedPayload,noNexus} = require('./local-archive-install.cjs');
const {assertQuiet} = require('./download-retirement-readiness.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function need(ok,code) { if (!ok) throw Error('DEV_RETIRE_'+code); }
function protectedDigest(state,rows) {
  const {mods,downloads,profiles,collections} = state.persistent;
  const {gameId}=rows[0], others={...mods[gameId]}, files={...downloads.files};
  for(const {modId,downloadId} of rows){
    delete others[modId];
    const {installed,...fields}=files[downloadId];
    files[downloadId]=fields;
  }
  const flags=Object.entries(profiles).map(([id,p])=>{
    if(p.gameId!==gameId)return [id,p];
    const rest={...p.modState};
    for(const {modId} of rows){
      need(rest[modId]===undefined || rest[modId].enabled===false,'ACTIVE');
      delete rest[modId];
    }
    return [id,{...p,modState:rest}];
  });
  return sha(JSON.stringify([{...mods,[gameId]:others},files,flags,collections]));
}
function checkOwner(api,selectors,util,a) {
  const state=api.getState(), {gameId,modId,downloadId}=a;
  const mods=state.persistent.mods[gameId], m=mods[modId], d=state.persistent.downloads.files[downloadId];
  need(m?.id===modId && m.state==='installed' && m.type==='' && m.installationPath===modId
    && m.archiveId===downloadId && !m.rules?.length && !m.fileOverrides?.length
    && require('./collection-release-state.cjs').modRecordDigest(m)===a.reviewSHA256,'OWNER');
  need(d?.state==='finished' && d.localPath===modId+'.zip' && d.size===a.size
    && d.game?.length===1 && d.game[0]===gameId && d.installed?.modId===modId
    && d.installed.gameId===gameId && d.fileMD5 && m.attributes?.fileMD5===d.fileMD5,'ARCHIVE');
  noNexus(d.modInfo); noNexus(m.attributes);
  const [row]=readModLifecycle(api,selectors,util,{gameId,modIds:[modId]}).mods;
  need(!row.incomingRequires.length && row.archiveReferences.length===1
    && row.profiles.every(p=>p.enabled===false && p.pendingRemove===false),'CONSUMER');
  for(const [id,other] of Object.entries(mods)) {
    if(id===modId)continue;
    need(other.installationPath?.toLowerCase()!==modId.toLowerCase(),'ALIAS');
    for(const rule of other.rules??[]) {
      need(rule.reference && rule.reference.id!==modId && util.testModReference(m,rule.reference)===false,'RULE');
    }
  }
}
function manifest(a,initial,owners) {
  const bytes=fs.readFileSync(path.join(a.gamePath,'vortex.deployment.json'));
  if(initial)need(sha(bytes)===a.manifestSHA256,'MANIFEST');
  const {deploymentTime,...m}=JSON.parse(bytes);
  need(m.gameId===a.gameId && m.deploymentMethod==='hardlink_activator'
    && path.resolve(m.stagingPath).toLowerCase()===path.resolve(a.stagingPath).toLowerCase()
    && path.resolve(m.targetPath).toLowerCase()===path.resolve(a.gamePath).toLowerCase()
    && m.files.every(f=>typeof f.source==='string' && !owners.has(f.source.toLowerCase())),'DEPLOYED');
  return sha(JSON.stringify(m));
}
async function inspectLocalDev(api,selectors,util,a,admit,signal) {
  return runDev(api,selectors,util,a,admit,null,null,signal,true);
}
async function retireLocalDev(api,selectors,util,a,admit,effect,beforeCompletion,signal) {
  return runDev(api,selectors,util,a,admit,effect,beforeCompletion,signal,false);
}
async function runDev(api,selectors,util,a,admit,effect,beforeCompletion,signal,inspect) {
  need(require('./receipts.cjs').validParameters(a,'retire_local_dev'),'PARAMETERS');
  const context=()=>require('./guard.cjs').assertContext(api,selectors,a);
  if(inspect)context();
  const admission=await admit();
  need(admission.hostVersion==='2.12.0' && admission.nativeProfileWitness!==true,'HOST');
  const quiet=()=>{
    const s=api.getState();
    need(!signal?.aborted && s.settings.automation.deploy===false
      && !s.persistent.deployment.needToDeploy[a.gameId],'BUSY');
    assertQuiet(api,selectors,util,a,s);
  };
  quiet();
  const {additional=[],...first}=a;
  const rows=[first,...additional.map(row=>({...first,...row}))];
  const ids=rows.map(r=>r.modId), owners=new Set(ids.map(id=>id.toLowerCase()));
  const baseline=protectedDigest(api.getState(),rows), deployed=manifest(a,true,owners);
  const held=[];
  try {
    for(const row of rows){
      checkOwner(api,selectors,util,row);
      const stage=path.join(a.stagingPath,row.modId), archivePath=path.join(a.downloadPath,row.modId+'.zip');
      need(fs.realpathSync.native(stage).toLowerCase()===stage.toLowerCase(),'STAGE');
      const pkg=packageProof({archivePath,size:row.size,sha256:row.sha256});
      const item={row,pkg,stage};
      held.push(item);
      item.verify=verifyTrackedStagedPayload(stage,pkg);
    }
    const checkBefore=()=>{
      quiet();
      need(protectedDigest(api.getState(),rows)===baseline && manifest(a,true,owners)===deployed,'DRIFT');
      for(const {row,pkg,verify} of held){
        checkOwner(api,selectors,util,row);
        pkg.verify(); verify(true);
      }
    };
    if(inspect){
      admit.revalidate(admission);
      context();
      checkBefore();
      return {nativeEffects:false,verified:true,requestId:a.requestId,modIds:ids,
        payloadFilesVerified:held.reduce((n,item)=>n+Object.keys(item.pkg.payload).length,0)};
    }
    await effect(()=>new Promise((resolve,reject)=>{
      const event=additional.length?'remove-mods':'remove-mod';
      if(!api.events.emit(event,a.gameId,additional.length?[...ids]:a.modId,err=>err?reject(err):resolve(),{silent:true}))
        reject(Error('DEV_RETIRE_NO_LISTENER'));
    }),checkBefore);
    const check=()=>{
      quiet();
      const state=api.getState();
      for(const {row,pkg,stage} of held){
        const zip=state.persistent.downloads.files[row.downloadId];
        need(!Object.hasOwn(state.persistent.mods[a.gameId],row.modId)
          && fs.lstatSync(stage,{throwIfNoEntry:false})===undefined,'INCOMPLETE');
        need(zip && (!zip.installed || zip.installed.modId===row.modId && zip.installed.gameId===a.gameId),'ZIP');
        pkg.verifyPath(true);
      }
      need(protectedDigest(state,rows)===baseline,'STATE_CHANGED');
      need(manifest(a,false,owners)===deployed,'DEPLOYMENT_CHANGED');
    };
    // Stock calls back before stopActivity. Never repeat the removal.
    for(let i=0;i<60;i++){
      await new Promise(resolve=>setTimeout(resolve,100));
      try{assertQuiet(api,selectors,util,a,api.getState());break;}catch{}
    }
    check(); beforeCompletion(check);
    return {modId:a.modId,downloadId:a.downloadId,archiveSha256Verified:true,
      ...(additional.length?{modIds:ids}:{}),
      payloadFilesVerified:held.reduce((n,item)=>n+Object.keys(item.pkg.payload).length,0),protectedStatePreserved:true};
  } finally {for(const item of held)item.pkg.close();}
}
module.exports={inspectLocalDev,retireLocalDev};
