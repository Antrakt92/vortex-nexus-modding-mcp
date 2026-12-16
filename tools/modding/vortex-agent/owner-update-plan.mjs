import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {reviewContext,ownerKey,safeComponent,persistentSegment} from './owner-context.mjs';
import {validatePlan} from './plan-contract.mjs';
import {canonicalPlanId} from './plan-journal.mjs';

const gameId = 'cyberpunk2077';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
const positive = value => Number.isSafeInteger(value) && value > 0;
const need = (ok, code) => { if (!ok) throw Error('OWNER_UPDATE_' + code); };

// Compare the projected Windows directory names only. Physical directory
// identity, links and contents still require the independent disk check.
function stageKey(leaf) {
  need(safeComponent(leaf), 'STAGE_PATH');
  return ownerKey(leaf);
}

function index(rows) {
  need(Array.isArray(rows) && rows.length <= 12000 && rows.every(row => id(row?.id)), 'INVENTORY');
  need(new Set(rows.map(row => ownerKey(row.id))).size === rows.length, 'AMBIGUOUS_ID');
  return new Map(rows.map(row => [row.id, row]));
}

// Read every local owner of a selected archive. Other games are not in the
// release projection and must still be excluded by native archiveReferences.
function switchScope(mods,pairs) {
  need(Array.isArray(pairs) && pairs.length>=1 && pairs.length<=10,'INPUT');
  const selected=new Set(), archives=new Map(), byKey=new Map();
  for(const pair of pairs) {
    need(pair && same(Object.keys(pair).sort(),['nextId','priorId']),'PAIR');
    for(const key of [pair.priorId,pair.nextId]) {
      const row=mods.get(key);
      need(row && !selected.has(key),'PAIR');
      need(persistentSegment(key),'PERSISTENCE_KEY');
      const archive=row.archiveId;
      need(typeof archive==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(archive),'SOURCE');
      need(!byKey.has(ownerKey(archive)),'LINEAGE');
      byKey.set(ownerKey(archive),archive);
      selected.add(key);
      archives.set(archive,[key]);
    }
  }
  const additional=[];
  for(const mod of mods.values()) {
    if(selected.has(mod.id) || typeof mod.archiveId!=='string') continue;
    const archive=byKey.get(ownerKey(mod.archiveId));
    if(archive===undefined) continue;
    need(archive===mod.archiveId && persistentSegment(mod.id),'ARCHIVE_ALIAS');
    archives.get(archive).push(mod.id);
    additional.push(mod.id);
  }
  const modIds=[...selected,...additional];
  need(modIds.length<=20,'TARGETS');
  // Unicode lowercase equivalence can differ from the uppercase inventory key.
  need(new Set(modIds.map(id=>id.toLowerCase())).size===modIds.length,'AMBIGUOUS_ID');
  return {modIds,archives,additional,selected};
}

// Use the same order for physical rollback samples as for the native read.
export function protectedSwitchMods(mods,pairs) {
  return switchScope(mods,pairs).modIds.map(id=>mods.get(id));
}

export function prepareSwitchScope({state,stateSHA256,pairs}) {
  need(state?.gameId===gameId && id(state.profileId) && digest(state)===stateSHA256
    && state.nativeEffects===false && state.diskDeploymentVerified===false
    && state.raw?.serializationSchema==='sorted-object-keys-arrays-ordered-Date-ISO-v1','CONTEXT');
  const {modIds,additional}=switchScope(index(state.raw.mods),pairs);
  return {status:'review_required',arguments:{gameId,modIds,expectedStateSHA256:stateSHA256},
    additionalOwners:additional.length,nativeEffects:false,flagsAuthorized:false};
}

function inspect(snapshot, pairs, priorEnabled = true) {
  const {context, state, stateSHA256, deploymentManifestSHA256, lifecycle} = snapshot;
  const {profileId} = reviewContext(context,'OWNER_UPDATE_CONTEXT');
  need(context.gameId === gameId && state?.gameId === gameId && state.profileId === profileId
    && state.automation?.deploy === false && state.nativeEffects === false && state.diskDeploymentVerified === false
    && sha(deploymentManifestSHA256) && digest(state) === stateSHA256
    && state.raw?.serializationSchema === 'sorted-object-keys-arrays-ordered-Date-ISO-v1', 'CONTEXT');
  const {raw} = state;
  const mods = index(raw.mods), downloads = index(raw.downloads), profiles = index(raw.profiles);
  const profile = profiles.get(profileId);
  need(profile?.gameId === gameId && sha(profile.recordSHA256) && profile.modState
    && typeof profile.modState === 'object' && !Array.isArray(profile.modState), 'PROFILE');
  need(lifecycle?.protocol === 'vortex-agent/1' && lifecycle.gameId === gameId && lifecycle.profileId === profileId
    && lifecycle.metadataOnly === true && lifecycle.effectsAllowed === false && lifecycle.unknownProfileFlagCount === 0
    && lifecycle.profileCount === profiles.size && lifecycle.modCount === mods.size, 'LIFECYCLE');
  const targets = index(lifecycle.mods);
  const scope=switchScope(mods,pairs);
  need(targets.size===scope.modIds.length && scope.modIds.every(key=>targets.has(key)),'TARGETS');
  const canonicalMods = new Map([...mods.keys()].map(id=>[ownerKey(id),id]));
  need(persistentSegment(profileId) && [...targets.keys()].every(persistentSegment), 'PERSISTENCE_KEY');
  for (const candidate of profiles.values()) {
    if (candidate.gameId !== gameId) continue;
    for (const flag of Object.keys(candidate.modState)) {
      const known = canonicalMods.get(ownerKey(flag));
      need(known === undefined || known === flag, 'FLAG_ALIAS');
      need(persistentSegment(flag), 'PERSISTENCE_KEY');
    }
  }
  const projects = new Set();
  const requires = new Map();
  let ruleCount = 0, matcherChecks = 0;
  const stageCounts = new Map(), refreshing = new Set();
  for (const mod of mods.values()) {
    need(Array.isArray(mod.rules) && mod.rules.every(r=>typeof r?.type==='string'), 'RULE_COVERAGE');
    const count = mod.rules.filter(rule=>rule.type==='requires').length;
    requires.set(mod.id,count);
    matcherChecks += count*targets.size;
    ruleCount += mod.rules.length;
    const leaf = stageKey(mod.installationPath);
    stageCounts.set(leaf, (stageCounts.get(leaf) ?? 0) + 1);
    // 2.12 refreshMods strips any one character followed by installing.
    const refreshed = mod.installationPath.replace(/.installing$/i, '');
    if (refreshed !== mod.installationPath) refreshing.add(ownerKey(refreshed));
    const present = Object.hasOwn(profile.modState, mod.id);
    const enabled = present ? profile.modState[mod.id]?.enabled : false;
    need(typeof enabled === 'boolean' && mod.enabled === enabled && sha(mod.recordSHA256), 'FLAGS');
  }

  need(ruleCount === lifecycle.ruleCount && matcherChecks === lifecycle.matcherChecks, 'RULE_COVERAGE');

  need(lifecycle.stateSHA256 === stateSHA256, 'LIFECYCLE_GENERATION');
  function owner(key, enabled) {
    const references=scope.archives.get(mods.get(key).archiveId);
    const row = mods.get(key), target = targets.get(key);
    need(row?.state === 'installed' && row.enabled === enabled && typeof row.type === 'string' && row.type !== 'collection'
      && id(row.installationPath) && same(row.rules, []) && same(row.fileOverrides, []), 'OWNER');
    const leaf = stageKey(row.installationPath);
    need(!/.installing$/i.test(row.installationPath) && !refreshing.has(leaf)
      && stageCounts.get(leaf) === 1, 'STAGE_ALIAS');
    const attr = row.attributes, archive = downloads.get(row.archiveId);
    need(attr?.source === 'nexus' && attr.downloadGame === gameId && positive(attr.modId) && positive(attr.fileId)
      && archive?.state === 'finished' && sha(archive.recordSHA256), 'SOURCE');
    need(target?.installationState === 'installed' && target.activeEnabled === enabled
      && target.archiveId === row.archiveId && target.type === row.type
      && Array.isArray(target.archiveReferences) && target.archiveReferences.length===references.length
      && target.archiveReferences.every(ref=>ref?.gameId===gameId && same(ref,{gameId,modId:ref.modId}))
      && same(new Set(target.archiveReferences.map(r=>r.modId)),new Set(references))
      && Array.isArray(target.incomingRequires) && Array.isArray(target.profiles), 'BINDING');
    const flags = index(target.profiles);
    for (const candidate of profiles.values()) {
      if (candidate.gameId !== gameId) continue;
      const present = Object.hasOwn(candidate.modState, key);
      if (!present && candidate.id !== profileId) continue;
      const flag = flags.get(candidate.id);
      need(flag?.gameId === gameId && flag.pendingRemove === false && flag.present === present
        && typeof flag.enabled === 'boolean' && flag.enabled === (present ? candidate.modState[key]?.enabled : false), 'BINDING');
      flags.delete(candidate.id);
    }
    need(flags.size === 0, 'BINDING');
    const matched = new Map();
    for (const rule of target.incomingRequires) {
      const consumer = mods.get(rule?.ownerId);
      need(consumer && consumer.type === rule.ownerType && consumer.enabled === false && !targets.has(consumer.id), 'DEPENDENCY');
      const count = (matched.get(consumer.id) ?? 0) + 1;
      need(count <= requires.get(consumer.id), 'RULE_COVERAGE');
      matched.set(consumer.id,count);
    }
    return row;
  }

  for (const pair of pairs) {
    const prior = owner(pair.priorId, priorEnabled), next = owner(pair.nextId, false);
    const project = prior.attributes.modId;
    need(!projects.has(project) && project === next.attributes.modId && prior.attributes.fileId !== next.attributes.fileId
      && prior.type === next.type && prior.archiveId !== next.archiveId, 'LINEAGE');
    projects.add(project);
  }
  for(const key of scope.additional) {
    const variant=owner(key,false);
    const primary=mods.get(scope.archives.get(variant.archiveId)[0]);
    const attr=variant.attributes;
    need(variant.type===primary.type && attr.modId===primary.attributes.modId && attr.fileId===primary.attributes.fileId
      && typeof attr.fileMD5==='string' && /^[a-f0-9]{32}$/.test(attr.fileMD5)
      && attr.fileMD5===primary.attributes.fileMD5,'ARCHIVE_VARIANT');
  }
  for (const row of mods.values()) {
    if (row.enabled && projects.has(Number(row.attributes?.modId))) need(scope.selected.has(row.id), 'EXTRA_PROVIDER');
  }
}

function preview(snapshot, pairs, requestPrefix) {
  need(Array.isArray(pairs) && pairs.length > 0 && pairs.length <= 10
    && typeof requestPrefix === 'string' && /^[a-z0-9_-]{8,65}$/.test(requestPrefix), 'INPUT');
  inspect(snapshot, pairs);
  const steps = [false, true].map(enabled => ({
    operation:'set_mods_enabled', enabled, requestId:requestPrefix + (enabled ? '-enable' : '-disable'),
    modIds:pairs.map(pair => enabled ? pair.nextId : pair.priorId),
  }));
  const plan = validatePlan({version:1, context:snapshot.context, steps, deploy:null});
  return {status:'review_required', nativeEffects:false, plan, planId:canonicalPlanId(plan),
    stateSHA256:snapshot.stateSHA256, lifecycleSHA256:digest(snapshot.lifecycle),
    deploymentManifestSHA256:snapshot.deploymentManifestSHA256};
}

// Offline only. The caller must review files, dependencies and conflicts and
// regenerate against a fresh snapshot in an exclusive window before applying.
// Two operations are not atomic. A partial failure requires separate recovery.
export function previewOwnerUpdate({before, pairs, requestPrefix}) {
  need(typeof requestPrefix === 'string' && requestPrefix.length <= 60, 'INPUT');
  return preview(before, pairs, requestPrefix);
}

// Restore *enabled flags* only, before deployment. The active profile digest
// changes with its flags. This cannot attest to unprojected profile fields or
// remove a newly created disabled flag. Never apply implicitly.
export function previewOwnerRollback(input) {
  return rollbackSelection(input,false);
}

function checkFlagCompletion({plan,planId},completion,allowCancelled=false) {
  const cancelled=allowCancelled && completion?.status==='stopped' && completion.code==='PLAN_CANCELLED';
  need((cancelled || (completion?.status==='completed' && !Object.hasOwn(completion,'code')))
    && completion.planId===planId && completion.diskDeploymentVerified===false
    && !['journalIssue','reconciliation','invocationAttempted','operation','requestId'].some(k=>Object.hasOwn(completion,k))
    && same(completion.completed,plan.steps.map(({operation,requestId})=>({operation,requestId,adapterReceiptVerified:true}))),
    'RECEIPTS');
  return cancelled;
}

// inspectPlan describes verified steps. Its journalState separately records
// cancellation after the last acknowledgement. Preserve both observations.
export function checkFlagHistory(reviewed,completion,history) {
  const {plan,planId}=reviewed;
  const cancelled=checkFlagCompletion(reviewed,completion,true);
  need(history?.status==='completed' && history.planId===planId && history.journalObserved===true
    && history.journalState===(cancelled?'stopped':'completed') && history.journalAdvanced===false
    && history.retryAllowed===false && history.resumeSupported===false && history.diskDeploymentVerified===false
    && history.currentStateVerified===false && history.snapshotAtomic===false && history.executionLiveness==='unknown'
    && !['journalIssue','journalUsable','code'].some(k=>Object.hasOwn(history,k))
    && same(history.steps,plan.steps.map(({operation,requestId},index)=>({
      index,operation,requestId,state:'adapter_completed',remoteChecked:true}))), 'HISTORY');
}

export function previewParkedUpdate(input) {
  return rollbackSelection(input,true);
}

function rollbackSelection({before, pairs, requestPrefix, reviewed, completion, after, history}, parked) {
  const original = previewOwnerUpdate({before, pairs, requestPrefix});
  need(same(reviewed, original), 'REVIEW');
  if (parked) checkFlagHistory(original,completion,history);
  else checkFlagCompletion(original,completion);
  need(same(before.context, after.context) && before.deploymentManifestSHA256 === after.deploymentManifestSHA256, 'DRIFT');
  const reverse = pairs.map(({priorId,nextId}) => ({priorId:nextId, nextId:priorId}));
  const rollback = preview(after, reverse, requestPrefix + '-undo');
  verifyDelta(before, after, pairs, true);
  return rollback;
}

// Final state must satisfy the original selection, even if a previously
// absent flag now exists and is explicitly disabled.
export function verifyRestoredSelection(deployed, restored, pairs) {
  need(same(deployed.context,restored.context), 'DRIFT');
  inspect(restored,pairs);
  verifyDelta(deployed,restored,pairs.map(({priorId,nextId})=>({priorId:nextId,nextId:priorId})),true);
}

function verifyDelta(before, after, pairs, switched) {
  const state = structuredClone(before.state);
  const profile = state.raw.profiles.find(row => row.id === state.profileId);
  const current = after.state.raw.profiles.find(row => row.id === state.profileId);
  need(profile.recordSHA256 !== current.recordSHA256, 'PROFILE_DIGEST');
  profile.recordSHA256 = current.recordSHA256;
  const flags = new Map(pairs.map(({priorId}) => [priorId,false]));
  if (switched) for (const {nextId} of pairs) flags.set(nextId,true);
  for (const mod of state.raw.mods) {
    if (!flags.has(mod.id)) continue;
    mod.enabled = flags.get(mod.id);
    Object.defineProperty(profile.modState, mod.id, {value:{enabled:mod.enabled}, enumerable:true});
  }
  need(same(state, after.state), 'DRIFT');
  const lifecycle = structuredClone(before.lifecycle);
  lifecycle.stateSHA256 = after.stateSHA256;
  for (const row of lifecycle.mods) {
    if (!flags.has(row.id)) continue;
    row.activeEnabled = flags.get(row.id);
    const active = row.profiles.find(p => p.id === state.profileId);
    active.present = true;
    active.enabled = row.activeEnabled;
  }
  need(same(lifecycle, after.lifecycle), 'LIFECYCLE_DRIFT');
}

// Only a durable stop between operations can qualify. Never infer a stopped
// executor from a missing response, or reissue the interrupted forward plan.
export function previewInterruptedUpdate({before, pairs, requestPrefix, reviewed, completion, history, after}) {
  const original = previewOwnerUpdate({before,pairs,requestPrefix});
  need(same(original,reviewed), 'REVIEW');
  checkSingleDisable(original,completion,history);
  return restorePriorFlags(before,after,pairs,original.plan.steps[0],requestPrefix+'-restore');
}

function checkSingleDisable(original,completion,history) {
  const [first,second] = original.plan.steps;
  const {planId} = original;
  need(completion?.status === 'stopped' && completion.code === 'PLAN_CANCELLED' && completion.planId === planId
    && completion.diskDeploymentVerified === false && !Object.hasOwn(completion,'journalIssue')
    && !Object.hasOwn(completion,'reconciliation')
    && same(completion.completed,[{operation:first.operation,requestId:first.requestId,adapterReceiptVerified:true}]),
    'RECEIPTS');
  const dispatched = ['requestId','operation','invocationAttempted'].some(k=>Object.hasOwn(completion,k));
  need(!dispatched || (completion.invocationAttempted === false && completion.requestId === second.requestId
    && completion.operation === second.operation), 'DISPATCH');
  need(history?.status === 'partial' && history.planId === planId && history.journalObserved === true
    && history.retryAllowed === false && history.resumeSupported === false && history.diskDeploymentVerified === false
    && history.currentStateVerified === false && history.snapshotAtomic === false && history.executionLiveness === 'unknown'
    && !Object.hasOwn(history,'journalUsable') && !Object.hasOwn(history,'code')
    && history.journalState === 'stopped' && history.journalAdvanced === false && !Object.hasOwn(history,'journalIssue')
    && same(history.steps,[
      {index:0,operation:first.operation,requestId:first.requestId,state:'adapter_completed',remoteChecked:true},
      {index:1,operation:second.operation,requestId:second.requestId,state:'intent_not_recorded',remoteChecked:false},
    ]), 'HISTORY');
}

// A stopped inverse disabled the replacements. The next step must restore
// the original owners, not re-enable the replacements or reuse the undo ID.
export function previewStoppedUndo(forward,inverse,completion,history,stopped) {
  const expected=previewParkedUpdate(forward);
  need(same(expected.plan,inverse?.plan) && expected.planId===inverse.planId,'REVIEW');
  checkSingleDisable(expected,completion,history);
  const reverse=forward.pairs.map(({priorId,nextId})=>({priorId:nextId,nextId:priorId}));
  return restorePriorFlags(forward.after,stopped,reverse,expected.plan.steps[1],forward.requestPrefix+'-recover');
}

function restorePriorFlags(before,after,pairs,stepToEnable,requestId) {
  need(same(before.context,after.context) && before.deploymentManifestSHA256 === after.deploymentManifestSHA256,'DRIFT');
  inspect(after,pairs,false);
  verifyDelta(before,after,pairs,false);
  const step = {...stepToEnable,enabled:true,requestId};
  const plan = validatePlan({version:1,context:after.context,steps:[step],deploy:null});
  return {status:'review_required',nativeEffects:false,plan,planId:canonicalPlanId(plan),
    stateSHA256:after.stateSHA256,lifecycleSHA256:digest(after.lifecycle),
    deploymentManifestSHA256:after.deploymentManifestSHA256};
}

// Validate the reverse transition by replaying the disable in memory.
// Only the active profile record digest may differ from the original state.
export function verifyInterruptedSelection(after,restored,pairs) {
  need(same(after.context,restored.context)
    && after.deploymentManifestSHA256===restored.deploymentManifestSHA256,'DRIFT');
  inspect(restored,pairs);
  verifyDelta(restored,after,pairs,false);
}
