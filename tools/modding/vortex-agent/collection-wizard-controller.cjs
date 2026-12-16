'use strict';
const {performance}=require('node:perf_hooks');
const path=require('node:path');
const {inspect}=require('./collection-wizard-dom.cjs');
const {observeNative,completedSessionProof}=require('./collection-wizard-native.cjs');
const {validateCollectionWizard}=require('./collection-wizard-policy.cjs');
const {prepareBundleRules,verifyBundleSession}=require('./collection-wizard-bundles.cjs');
const {trackedDownloadReadiness,readTrackedReview,reviewedTrackedPins,proveStagedReview,proveTrackedDownloads,verifyTrackedSession,proveTrackedPatchTargets}=require('./collection-wizard-tracked.cjs');
const {createWizardHostAdmission,supportsPrivateCollection}=require('./collection-wizard-host.cjs');
const controllers=new WeakMap();
const need=(v,code)=>{if(!v)throw Error('COLLECTION_WIZARD_'+code);};
const stable=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
 ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const positive=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const reviewDigest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function rulesAfterStart(rules,revision){
 // Extend both indexes only as far as Array.find would read. In particular
 // an unrelated fileId, or a malformed row after the last hit, is never used.
 const projects=new Map();
 let cursor=0;
 function find(repo){
  while(!projects.size){
   if(cursor>=revision.modFiles.length)return undefined;
   if(revision.modFiles[cursor].file)break;
   cursor++;
  }
  const projectId=String(repo.modId);
  let project=projects.get(projectId);
  let fileId;
  for(;;){
   if(project){
    fileId??=String(repo.fileId);
    if(project.index.has(fileId))return project.index.get(fileId);
    while(project.next<project.rows.length){
     const row=project.rows[project.next++],key=String(row.file.fileId);
     if(!project.index.has(key))project.index.set(key,row);
     if(key===fileId)return row;
    }
   }
   if(cursor>=revision.modFiles.length)return undefined;
   const row=revision.modFiles[cursor++];
   if(!row.file)continue;
   const key=String(row.file.modId);
   let group=projects.get(key);
   if(!group)projects.set(key,group={rows:[],index:new Map(),next:0});
   group.rows.push(row);
   if(key===projectId)project=group;
  }
 }
 return rules.map(rule=>{
  const repo=rule.reference?.repo;
  const match=repo&&find(repo);
  return match?{...rule,extra:{...rule.extra,fileName:match.file.uri}}:rule;
 });
}
function checkStartRules(rules,hostVersion,state,selectors,util){
 if(supportsPrivateCollection(hostVersion)){
  const plan=prepareBundleRules(rules);
  if(!plan)throw Error('COLLECTION_WIZARD_'+(trackedDownloadReadiness(rules,state,selectors,util)??'REQUIRED_BUNDLE_NOT_REVIEWED'));
  return plan;
 }
 // Stock Vortex can persist ignored:true while starting a collection. A
 // pending optional choice is outside the reviewed rule-change projection.
 need(!rules.some(rule=>rule.type==='recommends'&&rule.ignored===undefined),'OPTIONAL_DECISIONS_UNREVIEWED');
 return null;
}
function uniqueReferences(rules){
 need(Array.isArray(rules)&&rules.length<=10000,'RULES_UNAVAILABLE');
 const rows=rules.map(rule=>{
  need(rule.reference&&typeof rule.reference==='object'&&!Array.isArray(rule.reference),'RULE_REFERENCE_UNAVAILABLE');
  const ref=Object.fromEntries(Object.entries(rule.reference).filter(([,v])=>v!==undefined));
  return {ref,idOnly:ref.id!==undefined&&Object.keys(ref).filter(k=>!['archiveId','versionMatch','idHint'].includes(k)).length===1};
 });
 // Stock source643 referenceEqual, after reducer596 omits undefined values.
 const ids=new Map(),keys=new Set();
 for(const {ref} of rows)ids.set(ref.id,(ids.get(ref.id)||0)+1);
 for(const {ref,idOnly} of rows){
  if(idOnly){need(ids.get(ref.id)===1,'DUPLICATE_RULE_REFERENCE');continue;}
  const key=stable(Object.fromEntries(['fileMD5','logicalFileName','fileExpression','versionMatch','repo','tag'].filter(k=>Object.hasOwn(ref,k)).map(k=>[k,ref[k]])));
  need(!keys.has(key),'DUPLICATE_RULE_REFERENCE');keys.add(key);
 }
}
async function bounded(run,milliseconds,code){
 const deadline=performance.now()+milliseconds;
 let timer;
 try{
  const result=await Promise.race([
   Promise.resolve().then(run),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('COLLECTION_WIZARD_'+code)),milliseconds);}),
  ]);
  need(performance.now()<deadline,code);
  return result;
 }finally{clearTimeout(timer);}
}
function createCollectionWizardController(api,options){
 const {selectors,util}=options;
 const doc=()=>options.getDocument?options.getDocument():typeof document==='object'?document:null;
 const t=(...args)=>api.translate(...args);
 const hostAdmission={requiredBundledWizard:true};
 const admit=options.admit||createWizardHostAdmission(api,util,hostAdmission);
 const admitRead=options.admitRead||createWizardHostAdmission(api,util,hostAdmission);
 const inspectDOM=options.inspectDOM||inspect;
 let ready=false,invalidated=false,binding=null,epochIds=new Set(),prepared=null,proof=null;
 let readQueue=Promise.resolve();
 const state=()=>api.getState();
 const rawOwner=(id)=>state().persistent?.mods?.cyberpunk2077?.[id];
 const native=(sourceAdmitted=proof!==null)=>observeNative({state:state(),selectors,util,t,modId:binding?.modId,sourceAdmitted});
 const dom=n=>inspectDOM(doc(),{t,profileLabel:n?.profileLabel});
 const context=()=>({gameId:selectors.activeGameId(state()),profileId:selectors.activeProfileId(state())});
 function invalidate(){invalidated=true;if(binding)binding.invalidated=true;}
 function event(kind,gameId,archiveId,modId){
  const owner=rawOwner(modId);
  if(gameId!=='cyberpunk2077'||owner?.type!=='collection')return;
  if(!ready||binding||kind!=='new-owner-installed'){invalidate();return;}
  try{
   const c=context();need(c.gameId===gameId&&owner.archiveId===archiveId&&owner.state==='installed','EVENT_IDENTITY_CHANGED');
   need(!epochIds.has(modId),'OWNER_PREEXISTED');
   binding={kind,...c,modId,archiveId,epochReady:true,invalidated:false,ownerAbsentAtEpoch:true};
   // Persist the event-time identity and inputs, not a DOM name-based guess.
   binding.ownerIdentity=stable(native().owner);
   binding.rules=stable(owner.rules??[]);
  }catch(_){invalidate();}
 }
 api.events.on('did-install-mod',(gameId,archiveId,modId)=>event('new-owner-installed',gameId,archiveId,modId));
 // Resume starts immediately in stock Vortex; it is not an Install Now query.
 // Refuse an unrelated resume instead of using it to authorize a different view.
 api.events.on('resume-collection',(gameId,modId)=>event('resume',gameId,rawOwner(modId)?.archiveId,modId));
 api.events.on('did-install-collection',(gameId,modId)=>{
  if(!binding||!prepared?.consumed||!(prepared.bundlePlan||prepared.trackedPlan)||prepared.action==='install_now'
   ||binding.gameId!==gameId||binding.modId!==modId)return;
  try{
   const {n}=observe();
   const raw=state().session.collections.activeSession;
   if(n.profileId===binding.profileId&&n.nextProfileId===binding.profileId&&raw?.sessionId===prepared.sessionId
    &&completedSessionProof(raw)===prepared.completedSession){
    verifyReviewedSession(raw,prepared);
    prepared.closeEvents++;
   }
  }catch(_){invalidate();}
 });
 const initialized=bounded(()=>api.awaitUI(),180000,'UI_TIMEOUT').then(()=>{
  const s=state();
  need(s.session?.collections&&s.session.collections.activeSession===undefined,'PREEXISTING_SESSION');
  need(inspectDOM(doc(),{t}).status==='idle','PREEXISTING_WIZARD');
  epochIds=new Set(Object.keys(s.persistent?.mods?.cyberpunk2077??{}));
  ready=true;
 }).catch(()=>{invalidate();});
 function observe(sourceAdmitted=proof!==null){
  need(ready&&!invalidated&&binding&&!binding.invalidated,'BINDING_UNAVAILABLE');
  const n=native(sourceAdmitted);need(stable(n.owner)===binding.ownerIdentity,'OWNER_CHANGED');
  return {n,d:dom(n)};
 }
 function requireObservedSession(){
  const sessionId=binding.sessionId;
  need(typeof sessionId==='string'&&sessionId.length>0
   &&sessionId===state().session.collections.activeSession?.sessionId,'SESSION_NOT_OBSERVED');
 }
 function requireMissingOptional(plan){
  if(plan.optionalId===undefined)return;
  const optional=plan.rules.find(rule=>rule.type==='recommends');
  need(typeof util.findModByRef==='function','OPTIONAL_MATCHER_UNAVAILABLE');
  const mods=state().persistent?.mods?.[binding.gameId];
  need(mods&&util.findModByRef(optional.reference,mods)===undefined,'OPTIONAL_MEMBER_ALREADY_PRESENT');
 }
 function validateActionRules(args,hostVersion,reading=false){
  const starting=args.action==='install_now';
  if(!starting)requireObservedSession();
  const rules=rawOwner(args.modId).rules??[];
  uniqueReferences(rules);
  if(args.trackedReviewSHA256!==undefined)need(reviewDigest(args.trackedReviewSHA256)&&supportsPrivateCollection(hostVersion),'TRACKED_REVIEW_DIGEST_INVALID');
  const tracked=starting?args.trackedReviewSHA256!==undefined:binding.trackedPlan!==undefined;
  if(!starting&&!reading){
   need(args.trackedReviewSHA256===binding.trackedPlan?.digest,'TRACKED_REVIEW_CHANGED');
  }
  const bundlePlan=starting?(tracked?null:checkStartRules(rules,hostVersion,state(),selectors,util)):binding.bundlePlan;
  const ruleKey=stable(rules);
  if(bundlePlan){
   requireMissingOptional(bundlePlan);
   if(!starting){
    const action=bundlePlan.optionalId===undefined?'done':'finish_without_optionals';
    need(args.action===action,'BUNDLE_FINISH_ACTION_CHANGED');
    need(ruleKey===binding.augmentedRules,'RULES_CHANGED');
    verifyReviewedSession(state().session.collections.activeSession,{bundlePlan});
   }
  }else if(tracked&&!starting){
   need(args.action==='done'&&ruleKey===binding.augmentedRules,'RULES_CHANGED');
   verifyReviewedSession(state().session.collections.activeSession,binding);
  }else need(args.action!=='finish_without_optionals','OPTIONAL_PLAN_UNAVAILABLE');
  need(ruleKey===binding.rules||(!starting&&ruleKey===binding.augmentedRules),'RULES_CHANGED');
  return {rules,ruleKey,bundlePlan,tracked};
 }
 function installedMods(){return state().persistent?.mods?.[binding.gameId];}
 function verifyReviewedSession(raw,{bundlePlan,trackedPlan}){
  if(bundlePlan)need(verifyBundleSession(raw,bundlePlan,{complete:true}),'BUNDLE_SESSION_UNVERIFIED');
  if(trackedPlan)need(verifyTrackedSession(raw,trackedPlan,installedMods(),{complete:true}),'TRACKED_SESSION_UNVERIFIED');
 }
 function validate(args){
  need(prepared&&prepared.requestId===args.requestId&&!prepared.consumed,'PREPARATION_REQUIRED');
  admit.revalidate(proof);
  const {n,d}=observe();
  validateCollectionWizard({expected:args,native:n,dom:d,binding});
  if(args.action!=='install_now'){
   requireObservedSession();
   const raw=state().session.collections.activeSession;
   need(completedSessionProof(raw)===prepared.completedSession,'SESSION_MEMBERS_CHANGED');
   verifyReviewedSession(raw,prepared);
  }
  if(prepared.bundlePlan)requireMissingOptional(prepared.bundlePlan);
  prepared.trackedPlan?.revalidate();
  prepared.verifyPatchTargets?.();
  need(stable(rawOwner(args.modId).rules??[])===prepared.rules,'RULES_CHANGED');
  need(stable(state().persistent.downloads.files[args.archiveId].modInfo)===prepared.downloadInfo,'DOWNLOAD_METADATA_CHANGED');
  need(d.candidate&&d.candidate.element===prepared.element&&d.candidate.modal===prepared.modal,'DOM_REPLACED');
  return true;
 }
 async function versionPreflight(args){
  const s=state(),download=s.persistent.downloads.files[args.archiveId];
  const info=download.modInfo,ids=info.nexus.ids,slug=ids.collectionSlug;
  need(typeof slug==='string'&&/^[a-zA-Z0-9_-]{1,200}$/.test(slug),'SLUG_UNAVAILABLE');
  need(Number(ids.revisionNumber)===args.revisionNumber,'DOWNLOAD_REVISION_CHANGED');
  need(s.persistent.nexus?.userInfo!=null,'NEXUS_AUTH_REQUIRED');
  // InstallDriver.startInstall prefers this exact embedded revision. A fresh
  // external fetch does not prove what its private InfoCache will consume.
  const revision=info.nexus.revisionInfo;
  need(revision&&Array.isArray(revision.modFiles),'EMBEDDED_REVISION_REQUIRED');
  need(revision&&revision.id===args.revisionId&&revision.revisionNumber===args.revisionNumber
   &&revision.collection?.id===args.collectionId&&revision.collection.slug===slug
   &&revision.collection.game?.domainName==='cyberpunk2077','REVISION_METADATA_CHANGED');
  need(Array.isArray(revision.gameVersions)&&revision.gameVersions.every(v=>typeof v.reference==='string')
   &&Array.isArray(revision.modFiles),'REVISION_METADATA_UNAVAILABLE');
  const game=util.getGame(args.gameId),discovery=selectors.discoveryByGame(state(),args.gameId);
  need(typeof game?.getInstalledVersion==='function'&&discovery,'GAME_VERSION_UNAVAILABLE');
  const version=await bounded(()=>game.getInstalledVersion(discovery),5000,'GAME_VERSION_TIMEOUT');
  need(typeof version==='string'&&version!=='0.0.0'&&version.length>0,'GAME_VERSION_UNAVAILABLE');
  need(!revision.gameVersions.length||revision.gameVersions.some(v=>v.reference===version),'GAME_VERSION_MISMATCH');
  return revision;
 }
 async function prepareTracked(args,rules,projectedRules,proveArchive){
  need(typeof proveArchive==='function','TRACKED_ARCHIVE_VERIFIER_UNAVAILABLE');
  const digest=args.trackedReviewSHA256;
  const root=options.reviewRoot??path.join(require('./paths.cjs').build,'collection-review');
  const review=readTrackedReview(root,digest);
  const pins=reviewedTrackedPins(review,rules);
  const installationPath=rawOwner(args.modId).installationPath;
  const archive=await proveArchive({downloadId:args.archiveId,size:review.candidateArchiveBytes,sha256:review.candidateArchiveSHA256});
  const staged=await proveStagedReview(args.stagingPath,installationPath,review);
  const members=await proveTrackedDownloads({rules,readState:state,selectors,util,pins,proveArchive});
  const byTag=rows=>new Map(rows.map(rule=>[rule.reference.tag,JSON.parse(JSON.stringify(rule))]));
  return {digest,bindings:members.bindings,rules:byTag(rules),augmentedRules:byTag(projectedRules),patches:review.patches,
   revalidate(){
    need(rawOwner(args.modId).installationPath===installationPath,'TRACKED_REVIEW_OWNER_PATH_CHANGED');
    archive();staged();members.revalidate();
   }};
 }
 async function provePatchTargets(args,raw,trackedPlan){
  return proveTrackedPatchTargets(args.stagingPath,raw,trackedPlan,installedMods);
 }
 function checkTransition(args){
  need(prepared?.consumed&&prepared.requestId===args.requestId,'CLICK_REQUIRED');
  const {n}=observe();
  need(n.gameId===args.gameId&&n.profileId===args.profileId&&n.nextProfileId===args.profileId,'ACTIVE_CONTEXT_CHANGED');
  const rules=stable(rawOwner(args.modId).rules??[]);
  need(rules===prepared.rules||rules===prepared.augmentedRules,'RULES_CHANGED');
  const raw=state().session.collections.activeSession;
  if(args.action==='install_now'){
   if(raw===undefined){
    need(n.pendingDialogCount===0,'NATIVE_DIALOG_PENDING');
    return false;
   }
   // A member question can appear before start acknowledgement. A known queue
   // does not undo proof that this exact collection session has started.
   need(Number.isSafeInteger(n.pendingDialogCount)&&n.pendingDialogCount>=0,'NATIVE_DIALOG_PENDING');
   need(n.session.collectionId===args.modId&&n.session.profileId===args.profileId&&n.session.gameId===args.gameId,'SESSION_IDENTITY_CHANGED');
   need(typeof raw.sessionId==='string'&&raw.sessionId.length>0&&!prepared.oldSessions.has(raw.sessionId),'SESSION_PREEXISTED');
   need(binding.sessionId===undefined||binding.sessionId===raw.sessionId,'SESSION_IDENTITY_CHANGED');
   binding.sessionId=raw.sessionId;
   if(prepared.bundlePlan){
    requireMissingOptional(prepared.bundlePlan);
    return rules===prepared.augmentedRules&&verifyBundleSession(raw,prepared.bundlePlan);
   }
   if(prepared.trackedPlan)return rules===prepared.augmentedRules&&verifyTrackedSession(raw,prepared.trackedPlan,installedMods());
   return true;
  }
  need(n.pendingDialogCount===0,'NATIVE_DIALOG_PENDING');
  if(raw!==undefined){
   need(raw.sessionId===prepared.sessionId,'SESSION_IDENTITY_CHANGED');
   need(completedSessionProof(raw)===prepared.completedSession,'SESSION_MEMBERS_CHANGED');
   verifyReviewedSession(raw,prepared);
   return false;
  }
  if(prepared.bundlePlan){
   requireMissingOptional(prepared.bundlePlan);
   need(prepared.closeEvents===1,'BUNDLE_NATIVE_CLOSE_UNVERIFIED');
  }
  if(prepared.trackedPlan)need(prepared.closeEvents===1,'TRACKED_NATIVE_CLOSE_UNVERIFIED');
  const c=state().session.collections,h=c.sessionHistory?.[prepared.sessionId];
  need(c.lastActiveSessionId===prepared.sessionId&&h&&completedSessionProof(h)===prepared.completedSession,'FINISH_HISTORY_UNVERIFIED');
  verifyReviewedSession(h,prepared);
  // Redux history can update before React removes the closing modal.
  // Keep polling the same verified session until its native view is gone.
  return dom(n).status==='idle';
 }
 return {
  initialized,
  dialogBinding(){
   need(ready&&!invalidated&&binding&&!binding.invalidated,'BINDING_UNAVAILABLE');
   const n=native();need(stable(n.owner)===binding.ownerIdentity,'OWNER_CHANGED');
   const raw=state().session.collections.activeSession;
   need(raw&&raw.collectionId===binding.modId&&raw.gameId===binding.gameId&&raw.profileId===binding.profileId,'SESSION_IDENTITY_CHANGED');
   need(n.gameId===binding.gameId&&n.profileId===binding.profileId&&n.nextProfileId===binding.profileId,'ACTIVE_CONTEXT_CHANGED');
   // InstallManager can emit will-install-mod before the click's asynchronous
   // transition poll resumes. Only the consumed, fresh Install Now epoch may
   // supply this early session; an existing/history session is never adopted.
   const sessionId=binding.sessionId??(prepared?.consumed&&prepared.action==='install_now'
    &&typeof raw.sessionId==='string'&&!prepared.oldSessions.has(raw.sessionId)?raw.sessionId:null);
   need(typeof sessionId==='string'&&sessionId.length>0&&raw.sessionId===sessionId,'SESSION_NOT_OBSERVED');
   const rules=stable(rawOwner(binding.modId).rules??[]);
   need(rules===binding.rules||rules===binding.augmentedRules,'RULES_CHANGED');
   binding.sessionId=sessionId;
   return {...Object.fromEntries(['gameId','profileId','modId','archiveId'].map(k=>[k,binding[k]])),
    ...Object.fromEntries(['collectionId','revisionId','revisionNumber'].map(k=>[k,n.owner[k]])),
    sessionId,epochReady:true,invalidated:false};
  },
  async readiness(){
   const work=readQueue.then(async()=>{
   await initialized;
   const out={schema:'collection-wizard-readiness/1',protocol:'vortex-agent/1',observedAtUTC:new Date().toISOString(),
    status:'held',phase:null,action:null,reason:'COLLECTION_WIZARD_BINDING_UNAVAILABLE',sourceAdmitted:false,
    bindingReady:false,writesAvailable:false,nativeTransitionVerified:false};
   try{
    // Independent issuer/cache: a source-read can never invalidate the write
    // proof held across asynchronous preparation or native session observation.
    const readProof=await admitRead();admitRead.revalidate(readProof);out.sourceAdmitted=true;
    if(!binding){const d=dom();if(ready&&!invalidated&&d.status==='idle'){out.status='idle';out.reason='COLLECTION_WIZARD_IDLE';}return out;}
    need(!prepared?.consumed||prepared.completed,'ACTION_ALREADY_CONSUMED');
    const {n,d}=observe(true);
    Object.assign(out,{gameId:n.gameId,profileId:n.profileId,modId:n.owner.id,archiveId:n.owner.archiveId,
     collectionId:n.owner.collectionId,revisionId:n.owner.revisionId,revisionNumber:n.owner.revisionNumber,
     phase:d.phase??null,action:d.phase==='start'?'install_now'
      :d.phase==='finish'?(binding.bundlePlan?.optionalId===undefined?'done':'finish_without_optionals'):null,sourceAdmitted:true,bindingReady:true});
    validateCollectionWizard({expected:out,native:n,dom:d,binding});
    validateActionRules(out,readProof.hostVersion,true);
    out.status='ready';out.reason='COLLECTION_WIZARD_PREFLIGHT_REQUIRED';
    // Readiness never substitutes for asynchronous metadata/source preparation.
   }catch(e){out.reason=/^COLLECTION_WIZARD_[A-Z0-9_]+$/.test(e.message)?e.message:
    /^LOCAL_INSTALL_HOST_[A-Z0-9_]+$/.test(e.message)?'COLLECTION_WIZARD_'+e.message:'COLLECTION_WIZARD_SOURCE_UNAVAILABLE';}
   return out;
   });
   readQueue=work.catch(()=>{});return work;
  },
  async prepare(args,proveArchive){
   await initialized;need(!prepared?.consumed||prepared.completed,'ACTION_ALREADY_CONSUMED');
   need(positive(args.collectionId)&&positive(args.revisionId)&&positive(args.revisionNumber),'REMOTE_IDENTITY_INVALID');
   proof=await admit();const {n,d}=observe();validateCollectionWizard({expected:args,native:n,dom:d,binding});
   need(d.candidate,'DOM_ACTION_UNAVAILABLE');
   const {rules,ruleKey,bundlePlan,tracked}=validateActionRules(args,proof.hostVersion);
   const downloadInfo=stable(state().persistent.downloads.files[args.archiveId].modInfo);
   const revision=args.action==='install_now'?await versionPreflight(args):null;
   const raw=state().session.collections.activeSession;
   const projected=revision?rulesAfterStart(bundlePlan?.rules??rules,revision):rules;
   const trackedPlan=tracked?(revision?await prepareTracked(args,rules,projected,proveArchive):binding.trackedPlan):undefined;
   const verifyPatchTargets=trackedPlan&&!revision?await provePatchTargets(args,raw,trackedPlan):undefined;
   prepared={requestId:args.requestId,action:args.action,consumed:false,completed:false,element:d.candidate.element,modal:d.candidate.modal,
    rules:ruleKey,downloadInfo,augmentedRules:stable(projected),
    oldSessions:new Set(Object.keys(state().session.collections.sessionHistory??{})),sessionId:raw?.sessionId,
    bundlePlan:bundlePlan?structuredClone(bundlePlan):null,trackedPlan,verifyPatchTargets,closeEvents:0,
    completedSession:args.action==='install_now'?null:completedSessionProof(raw)};
   validate(args);
   if(args.action==='install_now'){
    binding.augmentedRules=prepared.augmentedRules;
    binding.bundlePlan=prepared.bundlePlan;
    binding.trackedPlan=trackedPlan;
   }
  },
  validate,
  click(args){validate(args);prepared.consumed=true;prepared.element.click();return true;},
  async waitForTransition(args){
   const deadline=performance.now()+(options.transitionTimeoutMs??15000);
   for(;;){
    need(performance.now()<deadline,'TRANSITION_TIMEOUT');
    const observed=checkTransition(args),remaining=deadline-performance.now();
    need(remaining>0,'TRANSITION_TIMEOUT');if(observed)break;
    await new Promise(resolve=>setTimeout(resolve,Math.min(options.pollMs??100,Math.ceil(remaining))));
   }
   return Object.fromEntries([...['modId','archiveId','collectionId','revisionId','revisionNumber','action'].map(k=>[k,args[k]]),
    ...(prepared.trackedPlan?[['trackedReviewSHA256',prepared.trackedPlan.digest]]:[]),
    ['transition',args.action==='install_now'?'started':'finished'],['nativeTransitionVerified',true]]);
  },
  verifyTransition(args,result){admit.revalidate(proof);prepared.trackedPlan?.revalidate();prepared.verifyPatchTargets?.();need(checkTransition(args),'TRANSITION_UNVERIFIED');need(result.nativeTransitionVerified===true,'TRANSITION_UNVERIFIED');prepared.completed=true;return true;},
  committed(args){
   // A new epoch starts only AFTER the shared guard published its receipt and
   // released the mutation lock. Never clear an uncertain action in memory.
   if(args.action==='install_now')return;
   try{
    need(prepared?.completed&&prepared.requestId===args.requestId,'COMMIT_UNVERIFIED');
    need(state().session.collections.activeSession===undefined&&dom().status==='idle','EPOCH_NOT_IDLE');
    epochIds=new Set(Object.keys(state().persistent?.mods?.cyberpunk2077??{}));binding=null;prepared=null;
   }catch(_){invalidate();}
  },
 };
}
function getCollectionWizardController(api,options){
 if(!controllers.has(api))controllers.set(api,createCollectionWizardController(api,options));
 return controllers.get(api);
}
module.exports={getCollectionWizardController,createCollectionWizardController,rulesAfterStart};
