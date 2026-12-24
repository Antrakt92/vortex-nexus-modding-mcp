// An offline comparison of two reviewed evidence packets. Never deploys or
// infers conflict resolution from the presence of a hardlink.
import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import schema from './receipts.cjs';
import {planQueue,groupedReviewReads} from './plan-contract.mjs';
import {ownerKey,safeComponent} from './owner-context.mjs';
import {protectedSwitchMods,switchOwners,guardedPreview} from './owner-switch.cjs';
export {switchOwners};
import {deployedInverse,previewOwnerRollback,verifyRestoredSelection,previewInterruptedUpdate,verifyInterruptedSelection,previewParkedUpdate,checkFlagHistory,previewStoppedUndo} from './owner-update-plan.mjs';
import {reviewedDiskSource,LIMITS} from './capture-disk-baseline.mjs';
import {parseStrictJSON} from './strict-json.cjs';

const need=(ok,code)=>{if(!ok) throw Error('OWNER_DEPLOY_'+code);};
const hash=s=>createHash('sha256').update(s).digest('hex');
const digest=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const identity=s=>typeof s==='string' && /^(?:0|[1-9]\d*):[1-9]\d*$/.test(s);
const norm=p=>win32.resolve(p).replaceAll('\\','/').toLowerCase();
function clock(value) {
  const ms=Date.parse(value);
  need(typeof value==='string' && Number.isFinite(ms) && ms<=Date.now()
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(value)
    && new Date(ms).toISOString().slice(0,19)===value.slice(0,19),'TIME');
  return ms;
}
function parts(s) {
  need(typeof s==='string' && s.length<=4096,'PATH');
  const result=s.split(/[\\/]/);
  need(result.length<=32 && result.every(safeComponent),'PATH');
  return result;
}
function checkFile(row,links) {
  need(identity(row.nodeId) && digest(row.sha256) && row.links===links
    && Number.isSafeInteger(row.bytes) && row.bytes>=0 && typeof row.generation==='string'
    && row.generation.startsWith([row.nodeId,row.bytes,links,''].join(':'))
    && /^\d+:\d+:\d+:\d+:-?\d+:-?\d+$/.test(row.generation),'FILE');
}
function packet(view,proof,pairs) {
  const {context,state,deploymentManifestSHA256}=view;
  const {disk,trees,manifestText}=proof;
  need(disk?.schema==='root-current-physical-ledger/1' && disk.noManagedWrites===true
    && disk.effectsAllowed===false && digest(disk.sourceProofSHA256)
    && trees?.schema==='owner-staging-trees/1' && trees.noManagedWrites===true
    && same(disk.health,context) && same(trees.health,context)
    && disk.manifestSHA256===deploymentManifestSHA256 && trees.manifestSHA256===deploymentManifestSHA256
    && typeof manifestText==='string' && hash(manifestText)===deploymentManifestSHA256,'PACKET');
  need(typeof proof.sourceText==='string' && hash(proof.sourceText)===disk.sourceProofSHA256,'SOURCE');
  const source=parseStrictJSON(Buffer.from(proof.sourceText));
  let excluded;
  try { excluded=reviewedDiskSource(source); }
  catch { throw Error('OWNER_DEPLOY_SOURCE'); }
  const discovery=disk.preferenceDiscovery;
  need(source.schema==='read-capture-disk-input/1' && source.manifestSHA256===deploymentManifestSHA256
    && source.observedAtUTC===disk.observedAtUTC && same(source.health,context)
    && Array.isArray(source.preferenceCandidates) && source.preferenceCandidates.length>0
    && discovery?.schema==='read-capture-preference-discovery/1' && Array.isArray(discovery.files)
    && same(discovery.roots,[win32.join(context.gamePath,'bin/x64/plugins/cyber_engine_tweaks/mods'),
      win32.join(context.gamePath,'red4ext/plugins')])
    && same(discovery.extensions,['.db','.ini','.json','.sqlite3'])
    && Array.isArray(discovery.excludedLogLinks)
    && same(discovery.excludedLogLinks,excluded)
    && Array.isArray(disk.settings),'DISCOVERY');
  const required=new Set([...source.preferenceCandidates,...discovery.files].map(norm));
  for (const setting of disk.settings) {
    need(required.delete(norm(setting.path)) && identity(setting.nodeId) && digest(setting.sha256)
      && Number.isSafeInteger(setting.bytes) && setting.bytes>=0
      && Number.isSafeInteger(setting.links) && setting.links>0,'PREFERENCE');
  }
  const roots=discovery.roots.map(p=>norm(p)+'/');
  const expectedFiles=disk.settings.map(row=>norm(row.path))
    .filter(p=>roots.some(root=>p.startsWith(root)) && discovery.extensions.includes(win32.extname(p))).sort();
  need(!required.size && same(expectedFiles,discovery.files),'PREFERENCE');
  const manifest=parseStrictJSON(Buffer.from(manifestText),{maxBytes:32*1024*1024,maxTokens:2000000,maxDepth:64});
  need(manifest.gameId===context.gameId && manifest.deploymentMethod==='hardlink_activator'
    && norm(manifest.targetPath)===norm(context.gamePath)
    && norm(manifest.stagingPath)===norm(context.stagingPath)
    && Array.isArray(manifest.files) && manifest.files.length>0 && manifest.files.length<=50000
    && Array.isArray(disk.records) && disk.records.length===manifest.files.length, 'MANIFEST');
  const mods=new Map(state.raw.mods.map(row=>[row.id,row]));
  const providers=new Map();
  for(const mod of mods.values()) {
    const key=ownerKey(mod.installationPath);
    providers.set(key,providers.has(key)?null:mod);
  }
  const dirs=protectedSwitchMods(mods,pairs);
  need(Array.isArray(trees.owners) && trees.owners.length===dirs.length,'OWNERS');
  const selected=new Set(), nodes=new Set(Object.values(context.filesystemIds));
  const active=new Map(), stable=[];
  for(const [index,owner] of trees.owners.entries()) {
    const mod=dirs[index];
    need(owner.directory===mod.installationPath && identity(owner.nodeId) && !nodes.has(owner.nodeId)
      && Array.isArray(owner.files) && owner.files.length>0,'TREE');
    nodes.add(owner.nodeId);
    selected.add(ownerKey(owner.directory));
    const paths=new Set();
    stable.push({directory:owner.directory,nodeId:owner.nodeId});
    for(const file of owner.files) {
      const rel=parts(file.relativePath).join('/');
      const key=ownerKey(rel);
      checkFile(file,mod.enabled?2:1);
      need(rel===file.relativePath && !paths.has(key) && !nodes.has(file.nodeId),'ALIAS');
      paths.add(key);nodes.add(file.nodeId);
      // Only a switched file may gain or lose its game link and change ctime.
      const stamp=index<2*pairs.length?file.generation.split(':')[4]:file.generation;
      stable.push({rel,nodeId:file.nodeId,bytes:file.bytes,sha256:file.sha256,stamp});
      if(mod.enabled) {
        need(!active.has(key),'OVERLAP');
        active.set(key,{directory:owner.directory,file});
      }
    }
  }
  const external=new Map(),seen=new Set();
  for(const [i,entry] of manifest.files.entries()) {
    const rel=parts(entry.relPath), dir=parts(entry.source), row=disk.records[i];
    const key=ownerKey(rel.join('/'));
    need(dir.length===1 && !seen.has(key) && (entry.target===undefined || entry.target==='')
      && row.game===win32.join(context.gamePath,...rel) && row.stage===win32.join(context.stagingPath,...dir,...rel),'PATH_BINDING');
    seen.add(key);
    const provider=providers.get(ownerKey(entry.source));
    need(provider?.enabled===true && provider.state==='installed'
      && provider.installationPath===entry.source,'PROVIDER');
    checkFile(row,2);
    if(selected.has(ownerKey(entry.source))) {
      const chosen=active.get(key);
      need(chosen && chosen.directory===entry.source && chosen.file.relativePath===rel.join('/')
        && ['nodeId','bytes','sha256','generation'].every(k=>chosen.file[k]===row[k]),'WINNER');
      active.delete(key);
    } else {
      need(!nodes.has(row.nodeId),'ALIAS');
      nodes.add(row.nodeId);
      external.set(key,row);
    }
  }
  need(!active.size,'MISSING');
  return {stable,external,settings:disk.settings,discovery:disk.preferenceDiscovery};
}

// The first trees cover pairs and dormant variants, followed by every other
// enabled owner in release inventory order. Check the deployed ledger too:
// a staged losing file is not necessarily a current deployment winner.
export function checkSwitchInventory(before,proof,pairs) {
  const count=before.lifecycle.mods.length;
  const {trees,disk}=proof;
  need(Array.isArray(trees?.owners) && trees.owners.length<=510,'OWNERS');
  const rollback={...proof,trees:{...trees,owners:trees.owners.slice(0,count)}};
  delete rollback.trees.destinationProbe;
  const {external}=packet(before,rollback,pairs);
  need(clock(disk.atUTC)>=clock(disk.observedAtUTC) && clock(trees.atUTC)>=clock(disk.observedAtUTC),'CHRONOLOGY');
  const seen=new Set(Object.values(before.context.filesystemIds));
  const settings=new Map();
  for(const entry of disk.preferenceDiscovery.excludedLogLinks) {
    need(!seen.has(entry.nodeId),'ALIAS');
    seen.add(entry.nodeId);
  }
  for(const entry of disk.settings) {
    need(!seen.has(entry.nodeId) && !settings.has(entry.nodeId),'ALIAS');
    settings.set(entry.nodeId,entry);
  }
  const ordered=switchOwners(before,pairs);
  need(ordered.length===trees.owners.length,'OWNERS');
  let entries=0,total=0;
  const rows=[];
  for(const [index,tree] of trees.owners.entries()) {
    const mod=ordered[index];
    need(mod.installationPath===tree.directory
      && identity(tree.nodeId) && !seen.has(tree.nodeId) && !settings.has(tree.nodeId)
      && Array.isArray(tree.files) && tree.files.length,'TREE');
    seen.add(tree.nodeId);
    const paths=new Set();
    for(const file of tree.files) {
      checkFile(file,file.links);
      const rel=parts(file.relativePath).join('/'), key=ownerKey(rel);
      need(rel===file.relativePath && !paths.has(key) && !seen.has(file.nodeId)
        && [1,2].includes(file.links) && ++entries<=LIMITS.entries
        && file.bytes<=LIMITS.fileBytes && (total+=file.bytes)<=LIMITS.totalBytes,'ALIAS');
      const setting=settings.get(file.nodeId);
      if(setting) need(index>=count && file.links===2
        && norm(setting.path)===norm(win32.join(before.context.gamePath,rel))
        && ['bytes','sha256','links'].every(k=>setting[k]===file[k]),'SETTING_ALIAS');
      seen.add(file.nodeId);
      paths.add(key);
      if(index>=count) {
        const match=external.get(key);
        if(match && match.stage===win32.join(before.context.stagingPath,tree.directory,rel)) {
          need(file.links===2 && ['nodeId','bytes','sha256','generation'].every(k=>file[k]===match[k]),'WINNER');
          external.delete(key);
        } else need(file.links===1,'UNKNOWN_LINK');
      }
    }
    rows.push({mod,tree});
  }
  need(!external.size,'MISSING');
  return {rows,rollback};
}

function terminal(response,item,last,currentEnabled=item.args.enabled) {
  const {attempt,completion}=response;
  need(response.protocol==='vortex-agent/1' && response.terminalOperationVerified===true
    && response.adapterTerminalReceiptObserved===true && response.incompleteCompletionObserved===false
    && response.interlockCleared===false && response.failure===null && response.interlock===null && same(response.receiptIssues,[])
    && attempt?.operation===item.operation && same(attempt.parameters,item.args)
    && schema.validCompletion(completion,attempt) && clock(attempt.at)>=last,'RECEIPT');
  if(item.operation==='deploy_mods') {
    need(response.deployment?.needToDeploy===false && response.deployment.diskDeploymentVerified===false,'PENDING');
  } else {
    const {enabled,modIds}=item.args;
    need(same(response.enabledFlags,modIds.map(modId=>({modId,enabled:currentEnabled,installed:true,requested:enabled,
      requestedFlagObserved:currentEnabled===enabled}))),'FLAGS');
  }
  return clock(completion.at);
}

// "after" is the actual post-flag/pre-deploy snapshot, never a synthesized
// baseline. Require an independent post-deploy observation of the same state.
export function previewDeployedRollback(input) {
  const {before,after,deployed,pairs,requestPrefix,reviewed,priorProof,currentProof,receipts}=input;
  const parked=previewOwnerRollback(input);
  need(['context','state','stateSHA256','lifecycle'].every(k=>same(after[k],deployed[k]))
    && digest(deployed.deploymentManifestSHA256)
    && deployed.deploymentManifestSHA256!==before.deploymentManifestSHA256,'STATE');
  const inverse=deployedInverse(input,parked);
  if(reviewed.plan.steps[0].switchGuard)
    need(deployed.switchFilesSHA256!==before.switchFilesSHA256,'SWITCH_PREVIEW');
  const first=packet(before,priorProof,pairs);
  const last=packet(deployed,currentProof,pairs);
  need(same(first,last),'DRIFT');
  verifySequence(reviewed.plan,requestPrefix,priorProof,currentProof,receipts,deployed.stateSHA256);
  return {...inverse,deploymentManifestSHA256:deployed.deploymentManifestSHA256,
    originalPlanId:reviewed.planId,proofSHA256:hash(JSON.stringify({priorProof,currentProof,receipts})),
    deploymentAuthorized:false,currentDiskVerified:false,conflictRefreshRequired:true,
    independentRedeployRequired:true};
}

// A deploy receipt belongs to a separate operation. It cannot be appended
// to the executable switch plan, even when verifying historical evidence.
function withDeploy(plan,prefix) {
  return [...planQueue(plan),...planQueue({version:1,context:plan.context,steps:[],deploy:{requestId:prefix+'-deploy'}})];
}

// A terminal receipt identifies one operation. Follow only the flag changes
// in this capture, skipping the separately verified Deploy and unused IDs.
function checkSwitchChain(queue,receipts,observed) {
  const guard=queue[0].args.switchGuard;
  if(!guard)return;
  let state=guard.stateSHA256;
  for(const [i,{args}] of queue.entries()) {
    const completion=receipts[i]?.completion;
    if(!args.switchGuard || !completion)continue;
    need(completion.previousStateSHA256===state && digest(completion.stateSHA256)
      && completion.stateSHA256!==state,'SWITCH_CHAIN');
    state=completion.stateSHA256;
  }
  need(state===observed,'SWITCH_CHAIN');
}

function verifySequence(plan,requestPrefix,priorProof,currentProof,receipts,observed) {
  let at=Math.max(clock(priorProof.disk.atUTC),clock(priorProof.trees.atUTC));
  const queue=withDeploy(plan,requestPrefix);
  need(Array.isArray(receipts) && receipts.length===queue.length,'RECEIPTS');
  for(const [i,item] of queue.entries()) at=terminal(receipts[i],item,at);
  checkSwitchChain(queue,receipts,observed);
  need(Math.min(clock(currentProof.disk.observedAtUTC),clock(currentProof.trees.atUTC))>=at
    && clock(currentProof.disk.atUTC)>=clock(currentProof.disk.observedAtUTC)
    && clock(priorProof.disk.atUTC)>=clock(priorProof.disk.observedAtUTC)
    && clock(priorProof.trees.atUTC)>=clock(priorProof.disk.observedAtUTC)
    && clock(currentProof.trees.atUTC)>=clock(currentProof.disk.observedAtUTC),'CHRONOLOGY');
}

export function verifyOwnerRestoration({forward,proposal,restored,restoredProof,receipts}) {
  const inverse=previewDeployedRollback(forward);
  need(same(proposal,inverse),'PROPOSAL');
  const {pairs,requestPrefix,currentProof,deployed}=forward;
  verifyRestoredSelection(deployed,restored,pairs);
  need(digest(restored.deploymentManifestSHA256) && restored.deploymentManifestSHA256!==deployed.deploymentManifestSHA256,
    'RESTORE_MANIFEST');
  need(same(packet(deployed,currentProof,pairs),packet(restored,restoredProof,pairs)),'RESTORE_DRIFT');
  verifySequence(inverse.plan,requestPrefix+'-undo',currentProof,restoredProof,receipts,restored.stateSHA256);
  return {status:'evidence_matched',planId:inverse.planId,stateSHA256:restored.stateSHA256,
    manifestSHA256:restored.deploymentManifestSHA256,proofSHA256:hash(JSON.stringify({restoredProof,receipts})),
    nativeEffects:false,currentDiskVerified:false,conflictRefreshRequired:true};
}

// A stopped journal does not prove that the second request ID is unused.
// Empty reconciliation replies have no ID, so bind each at the read boundary.
export async function captureInterruptedReceipts(read,forward) {
  const input=structuredClone(forward);
  const inverse=previewInterruptedUpdate(input);
  return captureFlags(read,input,[...input.reviewed.plan.steps,...inverse.plan.steps],
    input.reviewed.plan.steps[0].switchGuard?{pending:true}:{});
}

// Capture the reserved recovery ID even before a recovery is proposed.
// Never infer that an unrecorded journal intent implies an unused request.
export async function captureStoppedUndoReceipts(read,check) {
  const packet=structuredClone(check);
  const inverse=reviewParkedDisk(packet);
  const requests=rollbackQueue(packet.forward,inverse).map(item=>item.args);
  requests.push({requestId:packet.forward.requestPrefix+'-recover'});
  return captureFlags(read,packet.forward,requests,{pending:true});
}

function rollbackQueue(input,inverse) {
  return [...withDeploy(input.reviewed.plan,input.requestPrefix),...withDeploy(inverse.plan,input.requestPrefix+'-undo')];
}

export async function captureParkedReceipts(read,forward) {
  const input=structuredClone(forward);
  const inverse=previewParkedUpdate(input);
  return captureFlags(read,input,rollbackQueue(input,inverse).map(item=>item.args),{pending:true});
}

function checkAutomation(context,value,pendingDeployment=true) {
  const {gameId,profileId}=context;
  need(same(value,{gameId,profileId,enabled:false,pendingDeployment,idle:true,globalSetting:true,nativeEffects:false}),
    'AUTOMATION');
}

async function captureFlags(read,input,requests,{pending,manifestSHA256=input.before.deploymentManifestSHA256}={}) {
  const {context}=input.reviewed.plan;
  const {gameId,profileId}=context;
  const automation=async()=>structuredClone(await read('read_deployment_automation',{gameId,profileId}));
  async function checkContext() {
    const health=await read('health',{});
    need(health?.protocol==='vortex-agent/1' && Object.keys(context).every(k=>same(health[k],context[k])),'CONTEXT');
  }
  const observedAtUTC=new Date().toISOString();
  await checkContext();
  const {observeOrdinary}=await import('./tracked-owner-close-readiness.mjs');
  const status=pending!==undefined?await automation():undefined;
  if(pending!==undefined) checkAutomation(context,status,pending);
  const manifest=()=>observeOrdinary(win32.join(context.gamePath,'vortex.deployment.json'),32*1024*1024);
  const initial=await manifest();
  need(initial.sha256===manifestSHA256,'MANIFEST');
  const state=structuredClone(await read('read_collection_release_state',{gameId,profileId}));
  const stateSHA256=hash(JSON.stringify(state));
  const modIds=input.before.lifecycle.mods.map(m=>m.id);
  const lifecycle=structuredClone(await read('read_mod_lifecycle',{gameId,modIds,expectedStateSHA256:stateSHA256}));
  const lifecycleSHA256=hash(JSON.stringify(lifecycle));
  const receipts=await groupedReviewReads(requests,async({requestId})=>({
    requestId,response:structuredClone(await read('reconcile_operation',{requestId})),
  }));
  const snapshot={context,state,stateSHA256,lifecycle,deploymentManifestSHA256:initial.sha256};
  if(pending===false && input.reviewed.plan.steps[0].switchGuard) {
    // The first Deploy changes the manifest and link generations. Only a
    // fresh, read-only observation in the reverse direction can bind undo.
    if(stateSHA256===input.after.stateSHA256) {
      const requestPrefix=input.requestPrefix+'-undo';
      const pairs=input.pairs.map(({priorId,nextId})=>({priorId:nextId,nextId:priorId}));
      const fresh=structuredClone(await read('read_installed_switch_plan',structuredClone({context,pairs,requestPrefix})));
      snapshot.switchFilesSHA256=fresh?.switchFilesSHA256;
      need(digest(snapshot.switchFilesSHA256) && snapshot.switchFilesSHA256!==input.before.switchFilesSHA256
        && same(fresh,guardedPreview(snapshot,pairs,requestPrefix)),'SWITCH_PREVIEW');
    } else verifyRestoredSelection(input.after,snapshot,input.pairs);
  }
  need(hash(JSON.stringify(await read('read_collection_release_state',{gameId,profileId})))===stateSHA256,'STATE');
  await checkContext();
  if(pending!==undefined) checkAutomation(context,await automation(),pending);
  const final=await manifest();
  need(initial.sha256===final.sha256 && initial.generation===final.generation,'MANIFEST');
  const atUTC=new Date().toISOString();
  return {snapshot,receipts:{observedAtUTC,atUTC,stateSHA256,lifecycleSHA256,rows:receipts,
    ...(snapshot.switchFilesSHA256?{switchFilesSHA256:snapshot.switchFilesSHA256}:{}),
    ...(pending!==undefined?{automation:status}:{})}};
}

function flagEvidence(queue,capture,snapshot,proof) {
  const {observedAtUTC,atUTC,stateSHA256,lifecycleSHA256,rows:receipts}=capture;
  need(stateSHA256===snapshot.stateSHA256 && lifecycleSHA256===hash(JSON.stringify(snapshot.lifecycle))
    && clock(observedAtUTC)<=clock(atUTC) && clock(atUTC)<=clock(proof.disk.observedAtUTC),'CAPTURE');
  need(Array.isArray(receipts) && receipts.length===queue.length && queue.every(({args},i)=>
    receipts[i]?.requestId===args.requestId),'RECEIPTS');
  if(queue[0].args.switchGuard && capture.automation?.pendingDeployment===true && Object.hasOwn(snapshot,'switchFilesSHA256'))
    need(snapshot.switchFilesSHA256===queue[0].args.switchGuard.filesSHA256,'SWITCH_PREVIEW');
  checkSwitchChain(queue,receipts.map(row=>row.response),snapshot.stateSHA256);
  return queue;
}

function interruptionEvidence(forward,inverse,capture,snapshot,proof) {
  if(forward.reviewed.plan.steps[0].switchGuard)checkAutomation(forward.before.context,capture.automation);
  return flagEvidence([...planQueue(forward.reviewed.plan),...planQueue(inverse.plan)],capture,snapshot,proof);
}

function unused(reply) {
  need(reply?.protocol==='vortex-agent/1' && reply.attempt===null && reply.completion===null
    && reply.failure===null && reply.interlock===null && reply.interlockCleared===false
    && same(reply.receiptIssues,[]) && reply.incompleteCompletionObserved===false
    && reply.adapterTerminalReceiptObserved===false && reply.terminalOperationVerified===false
    && same(reply.enabledFlags,[]) && same(reply.download,[]) && reply.deployment===null,'UNUSED');
}

function unchangedDeployment(before,pairs,prior,current,steps) {
  // With no deployment, hardlinks still describe the original enabled state.
  // Compare full generations, including link counts and change timestamps.
  need(same(packet(before,prior,pairs),packet(before,current,pairs))
    && same(prior.disk.records,current.disk.records) && same(prior.trees.owners,current.trees.owners)
    && same(prior.manifestText,current.manifestText),'DISK_DRIFT');
  const end=Math.max(clock(prior.disk.atUTC),clock(prior.trees.atUTC));
  const finished=steps.reduce((at,[receipt,item])=>terminal(receipt,item,at),end);
  for(const proof of [prior,current]){
    const start=clock(proof.disk.observedAtUTC);
    need(clock(proof.disk.atUTC)>=start && clock(proof.trees.atUTC)>=start,'CHRONOLOGY');
  }
  need(clock(current.disk.observedAtUTC)>finished,'CHRONOLOGY');
}

export function reviewInterruptedDisk({forward,priorProof,stoppedProof,receipts}) {
  const inverse=previewInterruptedUpdate(forward);
  const [first]=interruptionEvidence(forward,inverse,receipts,forward.after,stoppedProof);
  need(clock(receipts.rows[0].response.completion?.at)<=clock(receipts.observedAtUTC),'CHRONOLOGY');
  unused(receipts.rows[1].response);
  unused(receipts.rows[2].response);
  unchangedDeployment(forward.before,forward.pairs,priorProof,stoppedProof,[[receipts.rows[0].response,first]]);
  return {...inverse,...(first.args.switchGuard?{pendingDeployment:true,switchFilesSHA256:first.args.switchGuard.filesSHA256}:{}),
    originalPlanId:forward.reviewed.planId,proofSHA256:hash(JSON.stringify({
    forward,priorProof,stoppedProof,receipts})),retryAllowed:false,currentDiskVerified:false,currentStateVerified:false,
    conflictRefreshRequired:true,deploymentAuthorized:false};
}

export function verifyInterruptedRestoration({check,proposal,restored,restoredProof,receipts}) {
  const inverse=reviewInterruptedDisk(check);
  const {forward}=check;
  need(same(inverse,proposal),'PROPOSAL');
  const [first,,restore]=interruptionEvidence(forward,inverse,receipts,restored,restoredProof);
  need(clock(receipts.rows[2].response.completion?.at)<=clock(receipts.observedAtUTC),'CHRONOLOGY');
  verifyInterruptedSelection(forward.after,restored,forward.pairs);
  unused(receipts.rows[1].response);
  // Reconciliation reports current flags even for the older disable receipt.
  const prior=check.receipts.rows[0].response;
  const disabled=receipts.rows[0].response;
  need(same(disabled.attempt,prior.attempt) && same(disabled.completion,prior.completion),'RECEIPT');
  terminal(disabled,first,0,true);
  unchangedDeployment(forward.before,forward.pairs,check.stoppedProof,restoredProof,[[receipts.rows[2].response,restore]]);
  return {status:'evidence_matched',planId:inverse.planId,stateSHA256:restored.stateSHA256,
    manifestSHA256:restored.deploymentManifestSHA256,
    ...(first.args.switchGuard?{pendingDeployment:true}:{}),
    proofSHA256:hash(JSON.stringify({proposal,restored,restoredProof,receipts})),
    nativeEffects:false,retryAllowed:false,currentDiskVerified:false,currentStateVerified:false,conflictRefreshRequired:true};
}

// Both toggles finished. The deployment still belongs to the original owners.
// Empty Deploy receipts only describe the two reserved IDs, not every writer.
function parkedEvidence(forward,inverse,capture,snapshot,prior,current,original) {
  const {before,pairs}=forward;
  const queue=flagEvidence(rollbackQueue(forward,inverse),capture,snapshot,current);
  checkAutomation(before.context,capture.automation);
  need(snapshot.deploymentManifestSHA256===before.deploymentManifestSHA256,'MANIFEST');
  const replies=capture.rows.map(row=>row.response);
  for(const i of [2,5]) unused(replies[i]);
  if(original){
    for(const i of [0,1]){
      const {attempt,completion}=original.rows[i].response;
      need(same(replies[i].attempt,attempt) && same(replies[i].completion,completion),'RECEIPT');
      terminal(replies[i],queue[i],0,!queue[i].args.enabled);
    }
  } else {
    unused(replies[3]);
    unused(replies[4]);
  }
  const i=original?3:0;
  need(clock(replies[i+1].completion?.at)<=clock(capture.observedAtUTC),'CHRONOLOGY');
  unchangedDeployment(before,pairs,prior,current,[[replies[i],queue[i]],[replies[i+1],queue[i+1]]]);
}

export function reviewParkedDisk({forward,priorProof,parkedProof,receipts}) {
  const inverse=previewParkedUpdate(forward);
  parkedEvidence(forward,inverse,receipts,forward.after,priorProof,parkedProof);
  return {...inverse,originalPlanId:forward.reviewed.planId,proofSHA256:hash(JSON.stringify({
    forward,priorProof,parkedProof,receipts})),retryAllowed:false,currentDiskVerified:false,currentStateVerified:false,
    pendingDeployment:true,conflictRefreshRequired:true,deploymentAuthorized:false};
}

export function verifyParkedRestoration({check,proposal,completion,history,restored,restoredProof,receipts}) {
  const inverse=reviewParkedDisk(check);
  need(same(inverse,proposal),'PROPOSAL');
  checkFlagHistory(inverse,completion,history);
  const {forward}=check;
  verifyRestoredSelection(forward.after,restored,forward.pairs);
  parkedEvidence(forward,inverse,receipts,restored,check.parkedProof,restoredProof,check.receipts);
  return {status:'evidence_matched',planId:inverse.planId,stateSHA256:restored.stateSHA256,
    manifestSHA256:restored.deploymentManifestSHA256,
    proofSHA256:hash(JSON.stringify({proposal,completion,history,restored,restoredProof,receipts})),
    nativeEffects:false,retryAllowed:false,currentDiskVerified:false,currentStateVerified:false,
    pendingDeployment:true,conflictRefreshRequired:true,deploymentAuthorized:false};
}

function undoEvidence(check,inverse,recovery,capture,snapshot,current,stop) {
  const {forward}=check;
  const {before,pairs}=forward;
  const queue=flagEvidence([...rollbackQueue(forward,inverse),...planQueue(recovery.plan)],capture,snapshot,current);
  checkAutomation(before.context,capture.automation);
  need(snapshot.deploymentManifestSHA256===before.deploymentManifestSHA256,'MANIFEST');
  const replies=capture.rows.map(row=>row.response);
  for(const i of [2,4,5]) unused(replies[i]);
  if(!stop) unused(replies[6]);
  for(const i of stop?[0,1,3]:[0,1]){
    const {attempt,completion}=(stop??check).receipts.rows[i].response;
    need(same(replies[i].attempt,attempt) && same(replies[i].completion,completion),'RECEIPT');
    terminal(replies[i],queue[i],0,i===0 && !!stop);
  }
  const i=stop?6:3;
  need(clock(replies[i].completion?.at)<=clock(capture.observedAtUTC),'CHRONOLOGY');
  unchangedDeployment(before,pairs,stop?stop.stoppedProof:check.parkedProof,current,[[replies[i],queue[i]]]);
}

export function reviewStoppedUndo({check,proposal,completion,history,stopped,stoppedProof,receipts}) {
  const inverse=reviewParkedDisk(check);
  need(same(inverse,proposal),'PROPOSAL');
  const recovery=previewStoppedUndo(check.forward,inverse,completion,history,stopped);
  undoEvidence(check,inverse,recovery,receipts,stopped,stoppedProof);
  const guard=recovery.plan.steps[0].switchGuard;
  return {...recovery,...(guard?{switchFilesSHA256:guard.filesSHA256}:{}),
    originalPlanId:check.forward.reviewed.planId,stoppedPlanId:inverse.planId,
    proofSHA256:hash(JSON.stringify({proposal,completion,history,stopped,stoppedProof,receipts})),
    retryAllowed:false,currentDiskVerified:false,currentStateVerified:false,pendingDeployment:true,
    conflictRefreshRequired:true,deploymentAuthorized:false};
}

export function verifyRecoveredUndo({stop,recovery,completion,history,restored,restoredProof,receipts}) {
  const reviewed=reviewStoppedUndo(stop);
  need(same(reviewed,recovery),'PROPOSAL');
  checkFlagHistory(reviewed,completion,history);
  const {forward}=stop.check;
  verifyInterruptedSelection(stop.stopped,restored,forward.pairs);
  verifyRestoredSelection(forward.after,restored,forward.pairs);
  undoEvidence(stop.check,stop.proposal,reviewed,receipts,restored,restoredProof,stop);
  return {status:'evidence_matched',planId:reviewed.planId,stateSHA256:restored.stateSHA256,
    manifestSHA256:restored.deploymentManifestSHA256,
    proofSHA256:hash(JSON.stringify({recovery,completion,history,restored,restoredProof,receipts})),
    nativeEffects:false,retryAllowed:false,currentDiskVerified:false,currentStateVerified:false,
    pendingDeployment:true,conflictRefreshRequired:true,deploymentAuthorized:false};
}

// Both directions reserve the same six IDs. Read each once, including
// unattempted operations whose empty replies carry no request identity.
export async function captureDeployedReceipts(read,forward,manifestSHA256) {
  need(digest(manifestSHA256),'MANIFEST');
  const input=structuredClone(forward);
  const inverse=previewOwnerRollback(input);
  const requests=rollbackQueue(input,inverse).map(item=>item.args);
  return captureFlags(read,input,requests,{pending:false,manifestSHA256});
}

function deploymentEvidence(forward,capture,proof,previous) {
  const {snapshot,receipts}=capture;
  const inverse=previewOwnerRollback(forward);
  const queue=flagEvidence(rollbackQueue(forward,inverse),receipts,snapshot,proof);
  checkAutomation(forward.before.context,receipts.automation,false);
  if(queue[0].args.switchGuard && !previous)
    need(digest(snapshot.switchFilesSHA256) && snapshot.switchFilesSHA256===receipts.switchFilesSHA256,'SWITCH_PREVIEW');
  const replies=receipts.rows.map(row=>row.response);
  if(previous){
    for(const i of [0,1,2]){
      const {attempt,completion}=previous.receipts.rows[i].response;
      need(same(replies[i]?.attempt,attempt) && same(replies[i]?.completion,completion),'RECEIPT');
      terminal(replies[i],queue[i],0,i===2?undefined:!queue[i].args.enabled);
    }
  } else {
    for(const row of replies.slice(3)) unused(row);
  }
  const active=previous?replies.slice(3):replies.slice(0,3);
  need(clock(active[2]?.completion?.at)<=clock(receipts.observedAtUTC),'CHRONOLOGY');
  return active;
}

function deployedReview({forward,priorProof,currentProof,capture}) {
  const receipts=deploymentEvidence(forward,capture,currentProof);
  const input={...forward,priorProof,currentProof,deployed:capture.snapshot,receipts};
  const inverse=previewDeployedRollback(input);
  const proposal={...inverse,proofSHA256:hash(JSON.stringify({forward,priorProof,currentProof,capture})),
    retryAllowed:false,currentStateVerified:false};
  return {input,inverse,proposal};
}

export function reviewDeployedSwitch(check) {
  return deployedReview(check).proposal;
}

export function verifyRedeployedSwitch({check,proposal,capture,restoredProof}) {
  const reviewed=deployedReview(check);
  need(same(reviewed.proposal,proposal),'PROPOSAL');
  const receipts=deploymentEvidence(check.forward,capture,restoredProof,check.capture);
  const verified=verifyOwnerRestoration({forward:reviewed.input,proposal:reviewed.inverse,
    restored:capture.snapshot,restoredProof,receipts});
  return {...verified,proofSHA256:hash(JSON.stringify({proposal,capture,restoredProof})),
    retryAllowed:false,currentStateVerified:false};
}
