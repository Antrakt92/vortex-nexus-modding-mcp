'use strict';

const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual:same} = require('node:util');
const {readDeploymentAutomation} = require('./deployment-automation.cjs');
const {readNativeHostActivity} = require('./native-preflight.cjs');
const {releaseRulesSHA256} = require('./collection-release-state.cjs');
const {TERMINAL} = require('./download-identity.cjs');
const {packageProof,verifyStagedPayload,noNexus} = require('./local-archive-install.cjs');
const {validateLocalArchiveName} = require('./local-archive-policy.cjs');
const {proveAfterGraph} = require('./reviewed-after-graph.cjs');
const {prepareAfterFiles} = require('./reviewed-after-files.cjs');

const need = (condition,code) => {if (!condition) throw Error('REVIEWED_AFTER_' + code);};
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function localProof(args, original, owner, downloads, checkTime) {
  const {attempt,completion} = original;
  need(original.terminalOperationVerified && !original.interlock && attempt?.operation==='install_local_archive'
    && attempt.requestId===args.installRequestId && completion?.modId===args.ruleOwnerId
    && completion.downloadId===owner.archiveId && owner.installationPath===owner.id,'INSTALL_REQUIRED');
  const p = attempt.parameters;
  for (const k of ['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds'])
    need(same(p[k],args[k]),'INSTALL_CONTEXT');
  const record = downloads.files[owner.archiveId];
  need(record?.state==='finished' && same(record.game,[args.gameId]) && record.localPath===path.basename(p.archivePath)
    && validateLocalArchiveName(record.localPath)===owner.id,'ARCHIVE_CHANGED');
  const {installed,...metadata} = record;
  need(installed===undefined || same(installed,{gameId:args.gameId,modId:owner.id}),'ARCHIVE_CHANGED');
  noNexus(metadata);
  noNexus(owner.attributes);
  const pkg = packageProof({...p,archivePath:path.join(args.downloadPath,record.localPath)});
  try {
    need(pkg.payloadFiles===completion.payloadFilesVerified && Object.hasOwn(pkg.payload,args.conflictPath),'ZIP_MEMBER');
    const stage = verifyStagedPayload(path.join(args.stagingPath,owner.id),pkg,checkTime);
    pkg.verify();
    return {sha256:pkg.payload[args.conflictPath],verify(){pkg.verifyPath();stage();}};
  } finally {pkg.close();}
}

// Mirror 2.12 sort's metadata query without passing a reference source or
// dispatching attribute updates. Missing or failed observations cannot authorize.
async function metadataRules(api, args, mods, flags, checkTime, bounded) {
  const rows = Object.values(mods).filter(m=>flags[m.id]?.enabled || m.id===args.ruleOwnerId);
  need(rows.length<=512 && typeof api.lookupModMeta==='function','METADATA_LIMIT');
  const entries = [];
  for (let i=0;i<rows.length;i+=4) {
    checkTime();
    const results = await bounded(()=>Promise.all(rows.slice(i,i+4).map(async mod=>{
      const {fileMD5,fileSize,fileName,downloadGame} = mod.attributes ?? {};
      const gameId = downloadGame || args.gameId;
      need(gameId===args.gameId || same(gameId,[args.gameId]),'METADATA_GAME');
      let filePath;
      if (fileName!==undefined) {
        need(typeof fileName==='string' && fileName.length>0 && !/[\\/:<>|?*"\x00-\x1f]|[. ]$/.test(fileName),'METADATA_PATH');
        filePath=path.join(args.downloadPath,fileName);
        // ExtensionManager would hash this path and emit filehash-calculated,
        // which mutates download records even if the lookup returns no rules.
        need(fileMD5!==undefined,'METADATA_HASH_REQUIRED');
      }
      if (fileMD5===undefined) return [mod.id,[]]; // stock resolves [] without a path and hash
      need(typeof fileMD5==='string' && /^[a-f0-9]{32}$/i.test(fileMD5),'METADATA_HASH_REQUIRED');
      const result = await api.lookupModMeta({filePath,fileMD5,fileSize,gameId});
      need(Array.isArray(result) && (!result.length || (result[0]?.value && fileMD5!==undefined)),'METADATA_UNVERIFIED');
      const rules = result.length ? result[0].value.rules : undefined;
      need(rules===undefined || Array.isArray(rules),'METADATA_UNVERIFIED');
      return [mod.id,structuredClone(rules ?? [])];
    })));
    entries.push(...results);
  }
  return Object.fromEntries(entries);
}

function protectedView(state,gameId) {
  const {profiles,downloads,collections,deployment} = state.persistent;
  const {needToDeploy,...other}=deployment;
  return {profiles,downloads,collections,settings:state.settings,other,
    pending:Object.fromEntries(Object.entries(needToDeploy).filter(([id])=>id!==gameId))};
}

async function reviewedAfterRule(api,actions,selectors,util,args,original,admit,effect,beforeCompletion, timeoutMs=25000) {
  const {gameId,profileId,priorId,ruleOwnerId,targetId,conflictPath} = args;
  const deadline=performance.now()+timeoutMs;
  const checkTime=()=>need(performance.now()<deadline,'DEADLINE');
  async function bounded(start) {
    checkTime();
    let timer;
    try {
      return await Promise.race([new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('REVIEWED_AFTER_DEADLINE')),Math.max(1,deadline-performance.now()));
      }),start()]);
    } finally {clearTimeout(timer);}
  }
  const host=await bounded(admit);
  need(host.hostVersion==='2.12.0' && !host.nativeProfileWitness && host.sourceAdmitted===true && typeof actions.addModRule==='function'
    && typeof util.testModReference==='function','SOURCE');
  const state=api.getState(), {profiles,mods:allMods,downloads}=state.persistent;
  const mods=allMods[gameId], flags=profiles[profileId].modState;
  const prior=mods[priorId], owner=mods[ruleOwnerId], target=mods[targetId];
  need(gameId==='cyberpunk2077' && prior && owner && target && flags && new Set([priorId,ruleOwnerId,targetId]).size===3
    && Object.values(profiles).every(p=>p.gameId!==gameId || !Object.hasOwn(p.modState ?? {},ruleOwnerId)
      || (p===profiles[profileId] && p.modState[ruleOwnerId]?.enabled===false)),'OWNER_SCOPE');
  for (const mod of [prior,owner,target]) {
    need(typeof mod.installationPath==='string' && Object.values(mods).filter(other=>
      other.installationPath?.toUpperCase()===mod.installationPath.toUpperCase()).length===1,'SHARED_STAGE');
  }
  need(Object.values(mods).filter(m=>m.archiveId===owner.archiveId).length===1,'SHARED_ARCHIVE');
  const quiet=(allowConflicts=false)=>{
    checkTime();
    admit.revalidate(host);
    const status=readDeploymentAutomation(api,selectors,util,args);
    const current=api.getState();
    need(!status.enabled && current.settings.profiles.nextProfileId===profileId,'BUSY_OR_AUTOMATION');
    if (!status.idle) {
      need(allowConflicts,'BUSY_OR_AUTOMATION');
      const {activity}=readNativeHostActivity(api,selectors,util,args);
      need(activity.available && activity.runningToolCount===0 && activity.otherActivityCount===0
        && activity.modActivityCount===1 && current.session.base.activity.mods?.[0]==='conflicts'
        && current.session.collections?.activeSession===undefined
        && current.session.notifications?.dialogs?.length===0,'BUSY_OR_AUTOMATION');
    }
    return status;
  };
  const pending=quiet().pendingDeployment;
  need(Object.values(downloads.files).every(d=>TERMINAL.has(d.state)),'DOWNLOAD_BUSY');
  const baseline=structuredClone(protectedView(state,gameId)), previous=structuredClone(allMods);
  const zip=localProof(args,original,owner,downloads,checkTime);
  const files=await prepareAfterFiles(args,prior,owner,target);
  need(zip.sha256===files.proof.ownerSHA256,'ZIP_MEMBER_CHANGED');
  const metadata=await metadataRules(api,args,mods,flags,checkTime,bounded);
  const rule=proveAfterGraph(mods,flags,priorId,ruleOwnerId,targetId,
    (mod,ref)=>util.testModReference(mod,structuredClone(ref)),metadata);
  const reviewSHA256=sha(['reviewed-after/1',gameId,profileId,priorId,ruleOwnerId,targetId,conflictPath,original.attempt,original.completion,
    previous,baseline.profiles,downloads.files[owner.archiveId],pending,files.proof,metadata,rule]);
  const verify=(expected,after,allowConflicts=false)=>{
    const {pendingDeployment:currentPending,idle}=quiet(allowConflicts), current=api.getState();
    need(currentPending===pending || (after && currentPending),'DEPLOYMENT_CHANGED');
    need(same(protectedView(current,gameId),baseline),'PROTECTED_STATE_CHANGED');
    need(same(current.persistent.mods,expected),'MOD_STATE_CHANGED');
    zip.verify();
    files.verify();
    checkTime();
    return idle;
  };
  const before=()=>verify(previous,false);
  before();
  const rulesSHA256=releaseRulesSHA256([rule]);
  if (!effect) return {reviewSHA256,rulesSHA256,...files.proof,nativeEffects:false};
  need(args.reviewSHA256===reviewSHA256,'REVIEW_CHANGED');
  const expected=structuredClone(previous);
  expected[gameId][ruleOwnerId].rules=[rule];
  const action=actions.addModRule(gameId,ruleOwnerId,structuredClone(rule));
  need(action?.type==='ADD_MOD_RULE' && same(action.payload,{gameId,modId:ruleOwnerId,rule}),'ACTION');
  await effect(()=>api.store.dispatch(action),before);
  const after=()=>verify(expected,true);
  // The rules listener can start computing conflicts during the pending receipt fsync.
  // Share one wait budget across both boundaries. Never repeat the dispatch.
  let waitUntil;
  const settle=async (checkContext)=>{
    checkContext();
    if (quiet(true).idle) return;
    waitUntil ??= Math.min(deadline,performance.now()+2000);
    for (;;) {
      checkContext();
      const idle=verify(expected,true,true);
      const left=waitUntil-performance.now();
      need(left>0,'CONFLICTS_TIMEOUT');
      if (idle) return;
      await new Promise(resolve=>setTimeout(resolve,Math.min(50,left)));
    }
  };
  beforeCompletion(after,settle);
  return {ruleOwnerId,reviewSHA256,rulesSHA256,manifestSHA256:files.proof.manifestSHA256,
    profilesPreserved:true,enabled:false,addedCount:1};
}

module.exports={reviewedAfterRule};
