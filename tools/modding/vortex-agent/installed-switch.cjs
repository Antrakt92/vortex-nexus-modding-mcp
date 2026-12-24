'use strict';

const {createHash}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {readCollectionReleaseState}=require('./collection-release-state.cjs');
const {readModLifecycle}=require('./lifecycle-inspection.cjs');
const {readDeploymentAutomation}=require('./deployment-automation.cjs');
const {readNativeHostActivity}=require('./native-preflight.cjs');
const {TERMINAL,resolveDownload,catalogSnapshot,gameDomainSnapshot,originalIdentity}=require('./download-identity.cjs');
const receipts=require('./receipts.cjs');
const {inspect,prepareSwitchScope,guardedPreview,validSelection,switchPhase,switchPlan,switchStep}=require('./owner-switch.cjs');
const {switchFiles}=require('./installed-switch-files.cjs');
const {readDeploymentFile}=require('./reviewed-after-files.cjs');

const need=(ok,code)=>{if(!ok)throw Error('OWNER_SWITCH_'+code);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function checkIdentities(host,root,context,modIds) {
  const {gameId,profileId}=context;
  const {profiles,mods,downloads}=root.persistent;
  need(profiles[profileId].id===profileId,'PROFILE_ID');
  const catalog=catalogSnapshot(host.catalog), games=gameDomainSnapshot(root,host.selectors);
  for(const id of modIds) {
    const mod=mods[gameId][id];
    need(mod?.id===id && mod.installationPath && mod.attributes,'MOD_ID');
    const archive=downloads.files[mod.archiveId], attr=mod.attributes;
    need(archive?.state==='finished' && Number.isSafeInteger(archive.size) && archive.size>0,'DOWNLOAD');
    const resolved=resolveDownload(archive,root,host.selectors,catalog,games);
    const md5=originalIdentity(archive,resolved,{nexusModId:attr.modId,nexusFileId:attr.fileId,size:archive.size});
    if(attr.fileMD5!=null)need(md5!==null && typeof attr.fileMD5==='string' && md5===attr.fileMD5.toLowerCase(),'MD5');
  }
}

function snapshot(host,context,pairs,priorEnabled) {
  const {api,selectors,util}=host;
  const root=api.getState();
  const view={getState:()=>root};
  const state=readCollectionReleaseState(view,selectors,context);
  const stateSHA256=hash(state);
  const scope=prepareSwitchScope({state,stateSHA256,pairs});
  // Both projections read the same captured Redux root synchronously. Do
  // not serialize the entire release state twice for a generation check.
  checkIdentities(host,root,context,scope.arguments.modIds);
  const lifecycle=readModLifecycle(view,selectors,util,{gameId:context.gameId,modIds:scope.arguments.modIds});
  lifecycle.stateSHA256=stateSHA256;
  const manifest=readDeploymentFile(context);
  need(manifest,'MANIFEST');
  const before={context,state,stateSHA256,lifecycle,deploymentManifestSHA256:manifest.sha256};
  inspect(before,pairs,priorEnabled);
  const disk=switchFiles(before,pairs,manifest);
  before.switchFilesSHA256=disk.filesSHA256;
  before.deployedPrior=disk.deployedPrior;
  need(root===api.getState(),'STATE_CHANGED');
  return before;
}

function readIdle(host,context,transition) {
  const {api,selectors,util}=host;
  const status=readDeploymentAutomation(api,selectors,util,context);
  const current=api.getState();
  need(!status.enabled,'AUTO_DEPLOY');
  need(Object.values(current.persistent.downloads.files).every(d=>TERMINAL.has(d.state)),'DOWNLOAD_BUSY');
  if(status.idle)return status;
  // Only wait on the rule refresh and the enabled owners' dependency
  // checks. There must be no other pending work or unanswered question.
  need(transition,'BUSY');
  const {activity}=readNativeHostActivity(api,selectors,util,context);
  const groups=current.session.base.activity;
  const deps=groups.installing_dependencies??[];
  need(activity.available && activity.runningToolCount===0 && activity.otherActivityCount===deps.length
    && (!deps.length || transition.enabled && deps.every(id=>transition.modIds.includes(id)))
    && (groups.mods??[]).every(k=>k==='conflicts')
    && current.session.collections?.activeSession===undefined
    && current.session.notifications?.dialogs?.length===0,'BUSY');
  return status;
}

async function unused(read,requestId) {
  const result=await read({requestId});
  need(result?.protocol==='vortex-agent/1' && result.terminalOperationVerified===false
    && result.adapterTerminalReceiptObserved===false && result.incompleteCompletionObserved===false
    && result.attempt===null && result.completion===null && result.interlock===null
    && result.failure===null && same(result.receiptIssues,[]),'REQUEST_USED');
}

async function confirmed(read,context,pairs,requestPrefix,phase) {
  const first=await read({requestId:requestPrefix+'-'+phase});
  const guard=first?.attempt?.parameters?.switchGuard;
  need(first?.protocol==='vortex-agent/1' && first.terminalOperationVerified===true
    && first.adapterTerminalReceiptObserved===true && first.incompleteCompletionObserved===false
    && first.failure===null && first.interlock===null && same(first.receiptIssues,[])
    && first.attempt?.operation==='set_mods_enabled' && guard?.requestPrefix===requestPrefix
    && same(guard.pairs,pairs) && receipts.validCompletion(first.completion,first.attempt),'PREDECESSOR');
  const {operation,...step}=switchStep(guard,phase);
  need(same(first.attempt.parameters,{...context,...step})
    && same(first.enabledFlags,step.modIds.map(modId=>({modId,enabled:step.enabled,installed:true,requested:step.enabled,
      requestedFlagObserved:true}))),'PREDECESSOR');
  return {guard,expected:first.completion.stateSHA256,initial:first.completion.previousStateSHA256};
}

async function predecessor(read,context,pairs,requestPrefix,phase) {
  const previous=await confirmed(read,context,pairs,requestPrefix,'disable');
  const alternatives=['enable','restore'];
  if(requestPrefix.endsWith('-undo') && requestPrefix.length>=13)alternatives.push('recover');
  for(const other of alternatives)if(other!==phase)await unused(read,switchStep(previous.guard,other).requestId);
  return previous;
}

// The reserved undo prefix alone is never evidence that a parked switch
// completed. A deployed rollback must also match both original receipts.
async function forwardProof(host,context,pairs,requestPrefix) {
  if(!requestPrefix.endsWith('-undo'))return null;
  const prefix=requestPrefix.slice(0,-5);
  const original=pairs.map(({priorId,nextId})=>({priorId:nextId,nextId:priorId}));
  const disabled=await confirmed(host.read,context,original,prefix,'disable');
  const enabled=await confirmed(host.read,context,original,prefix,'enable');
  need(same(disabled.guard,enabled.guard) && disabled.expected===enabled.initial,'UNDO_HISTORY');
  return enabled;
}

function verifyDirection(before,pending,forward) {
  need(before.deployedPrior===!pending,'DEPLOYED_DIRECTION');
  if(forward)need(forward.expected===before.stateSHA256,'UNDO_STATE');
  if(pending)need(forward && forward.guard.filesSHA256===before.switchFilesSHA256
    && forward.guard.manifestSHA256===before.deploymentManifestSHA256,'UNRELATED_PENDING');
}

function verifyDisabled(before,previous,phase) {
  if(phase==='recover')need(!before.deployedPrior && previous.guard.requestPrefix.endsWith('-undo'),'RECOVERY');
  if(phase==='restore')need(before.deployedPrior,'RECOVERY');
  need(before.stateSHA256===previous.expected,'PREDECESSOR_STATE');
  need(before.deploymentManifestSHA256===previous.guard.manifestSHA256
    && before.switchFilesSHA256===previous.guard.filesSHA256,'FILES_CHANGED');
}

async function admit(host,context) {
  need(same(host.pin(context),context),'CONTEXT');
  const proof=await host.admit();
  need(proof?.hostVersion==='2.12.0' && proof.sourceAdmitted===true,'HOST_VERSION');
  const check=()=>{
    host.admit.revalidate(proof);
    need(same(host.pin(context),context),'CONTEXT');
  };
  check();
  return check;
}

async function readSwitch(host,{context,pairs,requestPrefix,recovery}) {
  let phase='SELECTION';
  try {
    need(validSelection(pairs,requestPrefix) && (recovery===undefined || ['restore','recover'].includes(recovery)),'INPUT');
    phase='ADMISSION';
    const check=await admit(host,context);
    phase='HISTORY';
    const previous=recovery && await predecessor(host.read,context,pairs,requestPrefix,recovery);
    const forward=!recovery && await forwardProof(host,context,pairs,requestPrefix);
    phase='ACTIVITY';
    host.check(context);
    check();
    const {pendingDeployment}=readIdle(host,context);
    phase='OBSERVATION';
    const before=snapshot(host,context,pairs,!recovery);
    phase='REVIEW';
    if(!recovery) {
      verifyDirection(before,pendingDeployment,forward);
      return guardedPreview(before,pairs,requestPrefix);
    }
    need(pendingDeployment,'NOT_PENDING');
    verifyDisabled(before,previous,recovery);
    const plan=switchPlan(context,previous.guard,recovery);
    need(switchPhase(plan.steps[0])===recovery,'RECOVERY');
    return {status:'review_required',nativeEffects:false,plan,stateSHA256:before.stateSHA256,
      lifecycleSHA256:hash(before.lifecycle),deploymentManifestSHA256:before.deploymentManifestSHA256,
      switchFilesSHA256:before.switchFilesSHA256};
  } catch(error) {
    if(/^[A-Z][A-Z0-9_]+$/.test(error?.message??''))throw error;
    throw Error('OWNER_SWITCH_'+phase+'_UNVERIFIED');
  }
}

function protectedView(root,context) {
  const {profiles,deployment}=root.persistent;
  return {profile:profiles[context.profileId],deployment,settings:root.settings};
}

// 2.12 setModEnabled writes exactly one timestamp and enabled per changed
// owner. A name, option, hidden profile field or opposite timestamp must
// never hide behind the expected change to the active profile digest.
function verifyTransition(host,context,before,baseline,args,started) {
  const {api,selectors}=host;
  const now=api.getState();
  const view=protectedView(now,context);
  const expected=structuredClone(baseline);
  const key=args.enabled?'enabledTime':'disabledTime';
  for(const id of args.modIds) {
    const timestamp=view.profile.modState?.[id]?.[key];
    need(Number.isSafeInteger(timestamp) && started<=timestamp && timestamp<=Date.now(),'TIMESTAMP');
    expected.profile.modState[id]={...expected.profile.modState[id],[key]:timestamp,enabled:args.enabled};
  }
  expected.deployment.needToDeploy[context.gameId]=true;
  need(same(view,expected),'PROTECTED_STATE');
  const state=readCollectionReleaseState({getState:()=>now},selectors,context);
  const projected=structuredClone(before.state);
  const active=projected.raw.profiles.find(row=>row.id===context.profileId);
  active.recordSHA256=state.raw.profiles.find(row=>row.id===context.profileId).recordSHA256;
  for(const mod of projected.raw.mods)if(args.modIds.includes(mod.id)) {
    mod.enabled=args.enabled;
    active.modState[mod.id]={enabled:args.enabled};
  }
  need(same(projected,state),'PROTECTED_INVENTORY');
  return hash(state);
}

async function applySwitch(host,args,effect,beforeCompletion) {
  const phase=switchPhase(args);
  need(phase,'PHASE');
  const {requestId,modIds,enabled,switchGuard,...context}=args;
  const {requestPrefix,pairs}=switchGuard;
  const check=await admit(host,context);
  const previous=enabled && await predecessor(host.read,context,pairs,requestPrefix,phase);
  const forward=!enabled && await forwardProof(host,context,pairs,requestPrefix);
  if(!enabled) {
    await unused(host.read,requestPrefix+'-enable');
    await unused(host.read,requestPrefix+'-restore');
    if(requestPrefix.endsWith('-undo') && requestPrefix.length>=13)
      await unused(host.read,requestPrefix.slice(0,-5)+'-recover');
  }
  check();
  const {pendingDeployment}=readIdle(host,context);
  const before=snapshot(host,context,pairs,!enabled);
  if(enabled) {
    need(pendingDeployment && same(previous.guard,switchGuard),'PREDECESSOR_GUARD');
    verifyDisabled(before,previous,phase);
  } else {
    verifyDirection(before,pendingDeployment,forward);
    need(same(guardedPreview(before,pairs,requestPrefix).plan.steps[0].switchGuard,switchGuard),'STALE_PLAN');
  }
  const baseline=structuredClone(protectedView(host.api.getState(),context));
  const checkFiles=()=>{
    const disk=switchFiles(before,pairs);
    need(disk.filesSHA256===switchGuard.filesSHA256 && disk.manifestSHA256===switchGuard.manifestSHA256,'FILES_CHANGED');
  };
  let started;
  await effect(()=>{
    started=Date.now();
    return host.actions.setModsEnabled(host.api,context.profileId,modIds.slice(),enabled,
      {allowAutoDeploy:false,reason:'user_manual',installed:true});
  },()=>{
    // Called after the durable interlock is written. Keep the final native
    // context, lifecycle and generation checks in the dispatch turn.
    check();
    need(readIdle(host,context).pendingDeployment===pendingDeployment,'PENDING_CHANGED');
    const fresh=snapshot(host,context,pairs,!enabled);
    need(same(fresh,before) && same(protectedView(host.api.getState(),context),baseline),'DRIFT');
  });
  const stateSHA256=verifyTransition(host,context,before,baseline,args,started);
  const until=performance.now()+5000;
  // Stock schedules a debounced conflicts refresh on mods-enabled.
  // Yield the renderer to that timer before the first receipt check.
  await wait(600);
  async function settle() {
    while(!readIdle(host,context,args).idle) {
      need(performance.now()<until,'TIMEOUT');
      await wait(50);
    }
  }
  await settle();
  const verify=()=>{
    check();
    need(readIdle(host,context).pendingDeployment,'NOT_PENDING');
    need(verifyTransition(host,context,before,baseline,args,started)===stateSHA256,'DRIFT');
    checkFiles();
  };
  beforeCompletion(verify,settle);
  return {modIds,enabled,enabledFlagsVerified:true,previousStateSHA256:before.stateSHA256,stateSHA256};
}

module.exports={readSwitch,applySwitch};
