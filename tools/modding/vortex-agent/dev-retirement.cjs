'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {readModLifecycle} = require('./lifecycle-inspection.cjs');
const {packageProof,verifyTrackedStagedPayload,noNexus} = require('./local-archive-install.cjs');
const {assertQuiet} = require('./download-retirement-readiness.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function need(ok,code) { if (!ok) throw Error('DEV_RETIRE_'+code); }
function protectedDigest(state,a) {
  const {mods,downloads,profiles,collections} = state.persistent;
  const {[a.modId]:ignored,...others} = mods[a.gameId];
  const {[a.downloadId]:zip,...otherFiles} = downloads.files;
  const {installed,...fields} = zip;
  const flags=Object.entries(profiles).map(([id,p])=>{
    if(p.gameId!==a.gameId)return [id,p];
    const {[a.modId]:removed,...rest}=p.modState??{};
    need(removed===undefined || removed.enabled===false,'ACTIVE');
    return [id,{...p,modState:rest}];
  });
  return sha(JSON.stringify([{...mods,[a.gameId]:others},otherFiles,fields,flags,collections]));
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
function manifest(a,initial) {
  const bytes=fs.readFileSync(path.join(a.gamePath,'vortex.deployment.json'));
  if(initial)need(sha(bytes)===a.manifestSHA256,'MANIFEST');
  const {deploymentTime,...m}=JSON.parse(bytes);
  need(m.gameId===a.gameId && m.deploymentMethod==='hardlink_activator'
    && path.resolve(m.stagingPath).toLowerCase()===path.resolve(a.stagingPath).toLowerCase()
    && path.resolve(m.targetPath).toLowerCase()===path.resolve(a.gamePath).toLowerCase()
    && m.files.every(f=>typeof f.source==='string' && f.source.toLowerCase()!==a.modId.toLowerCase()),'DEPLOYED');
  return sha(JSON.stringify(m));
}
async function retireLocalDev(api,selectors,util,a,admit,effect,beforeCompletion,signal) {
  need(require('./receipts.cjs').validParameters(a,'retire_local_dev'),'PARAMETERS');
  const admission=await admit();
  need(admission.hostVersion==='2.12.0' && admission.nativeProfileWitness!==true,'HOST');
  const quiet=()=>{
    const s=api.getState();
    need(!signal?.aborted && s.settings.automation.deploy===false
      && !s.persistent.deployment.needToDeploy[a.gameId],'BUSY');
    assertQuiet(api,selectors,util,a,s);
  };
  quiet();
  checkOwner(api,selectors,util,a);
  const stage=path.join(a.stagingPath,a.modId), archivePath=path.join(a.downloadPath,a.modId+'.zip');
  need(fs.realpathSync.native(stage).toLowerCase()===stage.toLowerCase(),'STAGE');
  const baseline=protectedDigest(api.getState(),a), deployed=manifest(a,true);
  const pkg=packageProof({archivePath,size:a.size,sha256:a.sha256});
  try {
    const verify=verifyTrackedStagedPayload(stage,pkg);
    await effect(()=>new Promise((resolve,reject)=>{
      if(!api.events.emit('remove-mod',a.gameId,a.modId,err=>err?reject(err):resolve(),{silent:true}))
        reject(Error('DEV_RETIRE_NO_LISTENER'));
    }),()=>{
      quiet(); checkOwner(api,selectors,util,a);
      need(protectedDigest(api.getState(),a)===baseline && manifest(a,true)===deployed,'DRIFT');
      pkg.verify(); verify(true);
    });
    const check=()=>{
      quiet();
      const state=api.getState(), zip=state.persistent.downloads.files[a.downloadId];
      need(!Object.hasOwn(state.persistent.mods[a.gameId],a.modId)
        && fs.lstatSync(stage,{throwIfNoEntry:false})===undefined,'INCOMPLETE');
      need(zip && (!zip.installed || zip.installed.modId===a.modId && zip.installed.gameId===a.gameId),'ZIP');
      need(protectedDigest(state,a)===baseline,'STATE_CHANGED');
      need(manifest(a,false)===deployed,'DEPLOYMENT_CHANGED');
      pkg.verifyPath(true);
    };
    // Stock calls back before stopActivity. Never repeat the removal.
    for(let i=0;i<60;i++){
      await new Promise(resolve=>setTimeout(resolve,100));
      try{assertQuiet(api,selectors,util,a,api.getState());break;}catch{}
    }
    check(); beforeCompletion(check);
    return {modId:a.modId,downloadId:a.downloadId,archiveSha256Verified:true,
      payloadFilesVerified:Object.keys(pkg.payload).length,protectedStatePreserved:true};
  } finally {pkg.close();}
}
module.exports={retireLocalDev};
