'use strict';

const {createHash}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {assertContext}=require('./guard.cjs');
const {readModLifecycle,LIMITS}=require('./lifecycle-inspection.cjs');
const {assertQuiet,prepareDownloadRetirement}=require('./download-retirement-readiness.cjs');
const {manifestPin}=require('./download-retirement.cjs');

const need=(ok,code)=>{if(!ok)throw Error('CLEANUP_'+code);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const positive=value=>Number.isSafeInteger(value)&&value>0 ? value : null;
const version=m=>typeof m.attributes?.version==='string' ? m.attributes.version.slice(0,100) : null;
const md5=value=>typeof value==='string' && /^[a-f0-9]{32}$/i.test(value) ? value.toLowerCase() : null;

// One immutable Redux snapshot. Never infer ownership from a name or file hash.
function cleanupInventory(api,selectors,util,{gameId,profileId}) {
  const state=api.getState();
  need(selectors.activeGameId(state)===gameId && selectors.activeProfileId(state)===profileId
    && state.persistent.profiles[profileId]?.gameId===gameId
    && (state.settings.profiles.nextProfileId??profileId)===profileId,'CONTEXT');
  const {mods,downloads:{files}}=state.persistent;
  const local=mods[gameId], ids=Object.keys(local), sources=Object.entries(files);
  need(ids.length<=2000 && sources.length<=20000,'INVENTORY_LIMIT');
  const owners=new Map(),copies=new Map(),families=new Map();
  for(const game of Object.values(mods)) for(const m of Object.values(game)){
    if(m.archiveId) owners.set(m.archiveId,(owners.get(m.archiveId)||0)+1);
  }
  for(const [,file] of sources){
    const digest=md5(file.fileMD5);
    if(digest) copies.set(digest,(copies.get(digest)||0)+1);
  }
  const installed=ids.filter(id=>local[id].state==='installed');
  const rows=[];
  // A shared archive contributes its whole reference list for every target.
  for(let i=0;i<installed.length;){
    const modIds=[];
    let cost=0;
    while(i<installed.length && modIds.length<LIMITS.targets){
      const next=owners.get(local[installed[i]].archiveId)||0;
      if(modIds.length && cost+next>LIMITS.archiveReferences) break;
      modIds.push(installed[i++]);
      cost+=next;
    }
    const page=readModLifecycle({getState:()=>state},selectors,util,{gameId,modIds});
    for(const entry of page.mods){
      const m=local[entry.id], source=files[entry.archiveId];
      const nexusModId=m.attributes?.source==='nexus' ? positive(m.attributes.modId) : null;
      const dev=!nexusModId && require('./receipts.cjs').isLocalDevName(entry.id)
        && m.attributes?.source!=='nexus' && m.installationPath===entry.id
        && source?.localPath===entry.id+'.zip' && source.installed?.modId===entry.id
        && source.installed.gameId===gameId && source.game?.length===1 && source.game[0]===gameId
        && source.state==='finished' && md5(source.fileMD5) && md5(source.fileMD5)===md5(m.attributes?.fileMD5);
      const reasons=dev?[]:['NO_REVERSIBLE_OWNER_REMOVAL'];
      if(entry.activeEnabled) reasons.push('ACTIVE');
      if(entry.profiles.some(p=>p.id!==profileId&&p.enabled)) reasons.push('OTHER_PROFILE');
      if(entry.profiles.some(p=>p.enabled===null||p.pendingRemove!==false)) reasons.push('PROFILE_UNCERTAIN');
      if(entry.incomingRequires.length) reasons.push('REQUIRED');
      if(m.rules?.length||m.fileOverrides?.length) reasons.push('RULES_OR_OVERRIDES');
      if(m.type) reasons.push('SPECIAL_OWNER');
      if(entry.archiveReferences.length>1) reasons.push('SHARED_ARCHIVE');
      if(!nexusModId&&!dev) reasons.push('LOCAL_OR_UNKNOWN');
      if(dev && reasons.length===0 && Object.values(local).some(other=>
        other!==m && other.rules?.some(rule=>!rule.reference || rule.reference.id===entry.id
          || util.testModReference({...m,id:entry.id},rule.reference)!==false))) reasons.push('REFERENCED');
      const info={modId:entry.id,version:version(m),nexusModId,downloadId:entry.archiveId,
        archiveBytes:positive(source?.size),sameMD5Count:copies.get(md5(source?.fileMD5))||0,reasons,
        status:dev&&!reasons.length?'needs_dev_review':'held'};
      if(source && !nexusModId && entry.archiveReferences.length===1){
        try {
          const proof=require('./collection-release-state.cjs').initialCacheProof(entry.archiveId,source,gameId,{...m,id:entry.id});
          if(proof)info.initialCacheProof=proof;
        }catch{ /* Unsupported local metadata has no exemption. */ }
      }
      rows.push(info);
      if(nexusModId){
        if(!families.has(nexusModId)) families.set(nexusModId,{nexusModId,current:[],other:[]});
        families.get(nexusModId)[entry.activeEnabled?'current':'other'].push(entry.id);
      }
    }
  }
  const archives=[];
  for(const [downloadId,file] of sources){
    if(!Array.isArray(file.game)||!file.game.includes(gameId)) continue;
    const ids=file.modInfo?.nexus?.ids;
    const nexusModId=positive(Number(ids?.modId)), nexusFileId=positive(Number(ids?.fileId));
    const reasons=[];
    if(owners.has(downloadId)||file.installed!=null) reasons.push('OWNED');
    if(file.game.length!==1||file.state!=='finished') reasons.push('SHARED_OR_UNFINISHED');
    if(!nexusModId||!nexusFileId) reasons.push('LOCAL_OR_UNKNOWN');
    if(families.has(nexusModId)) reasons.push('POSSIBLE_ROLLBACK');
    archives.push({downloadId,nexusModId,nexusFileId,archiveBytes:positive(file.size),
      sameMD5Count:copies.get(md5(file.fileMD5))||0,reasons,
      status:reasons.length?'held':'needs_review'});
  }
  const result={metadataOnly:true,removalSupported:false,gameId,profileId,rows,archives,
    families:[...families.values()],otherStates:ids.length-installed.length};
  need(Buffer.byteLength(JSON.stringify(result))<3*1024*1024,'INVENTORY_LIMIT');
  return result;
}

function checkExtraConsumers(state,row){
  const files=state.persistent.downloads.files, file=files[row.downloadId];
  const digest=md5(file?.fileMD5);
  for(const [game,mods] of Object.entries(state.persistent.mods)){
    for(const mod of Object.values(mods)){
      need(!digest || md5(mod.attributes?.fileMD5)!==digest,'SHARED_CONTENT');
      need(game!==row.gameId || Number(mod.attributes?.modId)!==row.nexusModId,'POSSIBLE_ROLLBACK');
      for(const rule of mod.rules??[]){
        const ref=rule.reference;
        need(ref && ![ref.id,ref.idHint,ref.archiveId].includes(row.downloadId)
          && (!digest || ![md5(ref.fileMD5),md5(ref.md5Hint)].includes(digest))
          && Number(ref.repo?.fileId)!==row.nexusFileId,'RULE_REFERENCE');
      }
    }
  }
}

function scopeDigest(state,ids){
  const {mods,profiles,downloads,deployment,collections}=state.persistent;
  const files=Object.entries(downloads.files).filter(([id])=>!ids.has(id));
  return hash([mods,profiles,{...downloads,files},deployment,collections,state.settings?.automation]);
}

async function receipt(ops,row){
  const r=await ops.reconcile_operation({requestId:row.requestId});
  need(!r.interlock && !r.failure && !r.incompleteCompletionObserved && r.receiptIssues.length===0,'RECONCILE_REQUIRED');
  if(!r.attempt && !r.completion && !r.adapterTerminalReceiptObserved) return false;
  const d=r.downloadRetirement;
  need(r.terminalOperationVerified && r.attempt?.operation==='retire_download'
    && same(r.attempt.parameters,row) && r.completion?.archiveRecycled===true
    && d?.recycleProofVerified===true && d.recordPresent===false
    && d.archivePresent===false && d.heldArchivePresent===false,'RECONCILE_REQUIRED');
  return true;
}

// The client retains the reviewed list. Each child has its own durable native
// intent and completion. Only a verified contiguous prefix can be skipped.
async function cleanupBatch({api,selectors,util,catalog,ops,admit,stop},args,signal,apply=false){
  const {context,targets}=args;
  const ids=new Set(targets.map(t=>t.downloadId));
  need(targets.length>=1 && targets.length<=32 && ids.size===targets.length
    && new Set(targets.map(t=>t.requestId.toLowerCase())).size===targets.length
    && new Set(targets.map(t=>t.archivePath.toLowerCase())).size===targets.length,'DUPLICATE_OR_LIMIT');
  const requests=targets.map(t=>({...context,...t}));
  const results=targets.map(({requestId,downloadId})=>({requestId,downloadId,status:'unstarted'}));
  const report={status:'held',results};
  let index=0;
  try {
    assertContext(api,selectors,context,stop);
    const host=await admit();
    need(host.hostVersion==='2.12.0' && host.nativeProfileWitness!==true,'HOST');
    const verifyManifest=manifestPin(context);
    const baseline=scopeDigest(api.getState(),ids);
    const reviewSHA256=hash(['cleanup/1',requests,baseline]);
    if(apply) need(args.externalInputsAndRollbackExcluded===true && args.reviewSHA256===reviewSHA256,'REVIEW_CHANGED');
    function verify(){
      need(!signal?.aborted,'CANCELLED');
      admit.revalidate(host);
      assertContext(api,selectors,context,()=>{});
      const state=api.getState();
      assertQuiet(api,selectors,util,context,state);
      verifyManifest();
      need(scopeDigest(state,ids)===baseline,'STATE_CHANGED');
    }
    const checks=new Map();
    for(const [i,row] of requests.entries()){
      index=i;
      verify();
      if(await receipt(ops,row)){
        need(apply && !checks.size,'NON_PREFIX_RECEIPT');
        results[i].status='previously_verified';
        continue;
      }
      checkExtraConsumers(api.getState(),row);
      const {readiness:r,verifyBefore}=await prepareDownloadRetirement(api,selectors,util,row,catalog,signal);
      need(row.requestId.length<=r.maxRequestIdLength && row.archivePath===r.file
        && row.sha256===r.sha256 && row.size===r.size
        && row.archiveGenerationSHA256===r.archiveGenerationSHA256,'ARCHIVE_CHANGED');
      checks.set(i,verifyBefore);
      results[i].status='reviewed';
    }
    verify();
    for(const [i,check] of checks){index=i;check();}
    if(!apply) return {...report,status:'reviewed',reviewSHA256};
    for(const [i,check] of checks){
      index=i;
      const row=requests[i];
      need(!await receipt(ops,row),'RECONCILE_REQUIRED');
      verify();
      check();
      results[i].status='uncertain';
      await ops.retire_download(row,signal,verify);
      need(await receipt(ops,row),'MISSING_RECEIPT');
      results[i].status='verified';
      verify();
    }
    for(const [i,row] of requests.entries()){
      index=i;
      need(await receipt(ops,row),'MISSING_RECEIPT');
    }
    verify();
    report.status='completed';
  }catch(error){
    report.stoppedAt=index;
    report.code=/^[A-Z][A-Z_0-9]{1,149}$/.test(error?.message??'')?error.message:'CLEANUP_CHECK_FAILED';
  }
  return report;
}

module.exports={cleanupInventory,cleanupBatch};
