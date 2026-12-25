import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {reviewContext} from './owner-context.mjs';
import {validatePlan} from './plan-contract.mjs';
import {canonicalPlanId} from './plan-journal.mjs';

import {inspect as inspectSelection,guardedPreview,switchStep,switchLifecycleSHA256} from './owner-switch.cjs';
export {protectedSwitchMods,prepareSwitchScope} from './owner-switch.cjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const need = (ok, code) => { if (!ok) throw Error('OWNER_UPDATE_' + code); };

function inspect(snapshot,pairs,priorEnabled=true) {
  reviewContext(snapshot.context,'OWNER_UPDATE_CONTEXT');
  inspectSelection(snapshot,pairs,priorEnabled);
}

function preview(snapshot, pairs, requestPrefix) {
  need(Array.isArray(pairs) && pairs.length > 0 && pairs.length <= 10
    && typeof requestPrefix === 'string' && /^[a-z0-9_-]{8,65}$/.test(requestPrefix), 'INPUT');
  if (Object.hasOwn(snapshot,'switchFilesSHA256')) {
    reviewContext(snapshot.context,'OWNER_UPDATE_CONTEXT');
    const review=guardedPreview(snapshot,pairs,requestPrefix);
    validatePlan(review.plan);
    return {...review,planId:canonicalPlanId(review.plan)};
  }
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

function inverseSelection(before,after,reverse,requestPrefix) {
  const guarded=Object.hasOwn(before,'switchFilesSHA256');
  const snapshot=guarded ? {...after,switchFilesSHA256:before.switchFilesSHA256} : after;
  need(!Object.hasOwn(after,'switchFilesSHA256') || guarded && before.switchFilesSHA256===after.switchFilesSHA256,'GUARD');
  return preview(snapshot,reverse,requestPrefix+'-undo');
}

// Deploy rewrites the manifest. Bind the reverse request to that actual
// observation, never to the pre-deploy digest from the parked switch.
export function deployedInverse({before,deployed,pairs,requestPrefix},inverse) {
  if(!Object.hasOwn(before,'switchFilesSHA256')) return inverse;
  need(Object.hasOwn(deployed,'switchFilesSHA256'),'GUARD');
  return preview(deployed,pairs.map(({priorId,nextId})=>({priorId:nextId,nextId:priorId})),requestPrefix+'-undo');
}

function rollbackSelection({before, pairs, requestPrefix, reviewed, completion, after, history}, parked) {
  const original = previewOwnerUpdate({before, pairs, requestPrefix});
  need(same(reviewed, original), 'REVIEW');
  if (parked) checkFlagHistory(original,completion,history);
  else checkFlagCompletion(original,completion);
  need(same(before.context, after.context) && before.deploymentManifestSHA256 === after.deploymentManifestSHA256, 'DRIFT');
  const reverse = pairs.map(({priorId,nextId}) => ({priorId:nextId, nextId:priorId}));
  const rollback = inverseSelection(before,after,reverse,requestPrefix);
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
  need(!Object.hasOwn(after,'switchFilesSHA256') || after.switchFilesSHA256===stepToEnable.switchGuard?.filesSHA256,'GUARD');
  inspect(after,pairs,false);
  verifyDelta(before,after,pairs,false);
  const step = stepToEnable.switchGuard
    ? switchStep(stepToEnable.switchGuard,stepToEnable.enabled?'recover':'restore')
    : {...stepToEnable,enabled:true,requestId};
  need(step.requestId===requestId,'RESTORE_ID');
  const plan = validatePlan({version:1,context:after.context,steps:[step],deploy:null});
  return {status:'review_required',nativeEffects:false,plan,planId:canonicalPlanId(plan),
    stateSHA256:after.stateSHA256,
    lifecycleSHA256:step.switchGuard?switchLifecycleSHA256(after,pairs):digest(after.lifecycle),
    deploymentManifestSHA256:after.deploymentManifestSHA256,
    ...(step.switchGuard?{switchFilesSHA256:step.switchGuard.filesSHA256}:{})};
}

// Validate the reverse transition by replaying the disable in memory.
// Only the active profile record digest may differ from the original state.
export function verifyInterruptedSelection(after,restored,pairs) {
  need(same(after.context,restored.context)
    && after.deploymentManifestSHA256===restored.deploymentManifestSHA256,'DRIFT');
  inspect(restored,pairs);
  verifyDelta(restored,after,pairs,false);
}
