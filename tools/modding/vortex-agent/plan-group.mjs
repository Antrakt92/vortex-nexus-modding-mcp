import {win32} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {validatePlan, hasSwitchGuard} from './plan-contract.mjs';
import {canonicalPlanId} from './plan-journal.mjs';
import {ownerKey, persistentSegment, safeComponent} from './owner-switch.cjs';

// Match Windows owner names and archive identity in both admission paths.
// Keep these identifiers in memory only. Queue storage uses their digests.
export function resourceKeys(step) {
  const keys=[];
  const claim=(kind,value)=>{
    if (typeof value==='string' && value) keys.push(kind+':'+ownerKey(value));
  };
  // A rule review and an installed-version switch depend on every endpoint,
  // even when this particular action only mutates one of the owners.
  for (const id of [step.modId,step.oldModId,step.priorId,step.ruleOwnerId,step.targetId]) claim('owner',id);
  for (const ids of [step.modIds,step.oldTargetIds]) {
    if (Array.isArray(ids)) for (const id of ids) claim('owner',id);
  }
  if (Array.isArray(step.switchGuard?.pairs)) for (const pair of step.switchGuard.pairs) {
    claim('owner',pair?.priorId);
    claim('owner',pair?.nextId);
  }
  if (typeof step.archivePath==='string') claim('owner',win32.parse(step.archivePath).name);
  claim('download',step.downloadId);
  claim('download',step.archiveId); // Collection wizard's Vortex download key.
  claim('sha',step.sha256);
  if (Number.isSafeInteger(step.nexusModId)) claim('mod',String(step.nexusModId));
  if (Number.isSafeInteger(step.nexusFileId)) claim('file',String(step.nexusFileId));
  return keys;
}

function resources(step) {
  if (!['download_nexus','install_local_archive','set_mods_enabled'].includes(step.operation))
    throw Error('PLAN_GROUP_UNSUPPORTED');
  if (step.modIds?.some(id=>!persistentSegment(id) || !safeComponent(id)))
    throw Error('PLAN_GROUP_OWNER_INVALID');
  return resourceKeys(step);
}

// Explicit opt-in only. State-pinned switch, tracked and recovery plans cannot
// be spliced into another journal. Never invent or discard a deployment ID.
export function combinePlans(plans) {
  if (!Array.isArray(plans) || plans.length < 2 || plans.length > 10) throw Error('PLAN_GROUP_SIZE');
  const members = [], claims = new Set(), installs = [], rest = [];
  let context, deploy;
  for (const input of plans) {
    const source = validatePlan(input);
    if (source.version !== 1 || hasSwitchGuard(source)) throw Error('PLAN_GROUP_UNSUPPORTED');
    if (!members.length) ({context, deploy} = source);
    if (!same(context, source.context)) throw Error('PLAN_GROUP_CONTEXT_MISMATCH');
    if (!same(deploy, source.deploy)) throw Error('PLAN_GROUP_DEPLOY_MISMATCH');

    const keys = new Set(source.steps.flatMap(resources));
    for (const key of keys) {
      if (claims.has(key)) throw Error('PLAN_GROUP_OVERLAP');
      claims.add(key);
    }
    // Preserve each source's order while fitting every install before the
    // first activation, as required by the existing v1 plan contract.
    const split = source.steps.findLastIndex(step => step.operation === 'install_local_archive') + 1;
    installs.push(...source.steps.slice(0, split));
    rest.push(...source.steps.slice(split));
    const requestIds = source.steps.map(step => step.requestId);
    if (deploy) requestIds.push(deploy.requestId);
    members.push({sourcePlanId: canonicalPlanId(source), requestIds});
  }
  const plan = validatePlan({version: 1, context, steps: [...installs, ...rest], deploy});
  return {plan, members};
}

// Only the grouped plan has an execution journal. Even a verified prefix
// must not imply a successful deployment or authorize a retry after a stop.
export function groupResults(members, result) {
  const verified = new Set(result.completed?.filter(row => row.adapterReceiptVerified === true).map(row => row.requestId));
  return members.map(({sourcePlanId, requestIds}) => {
    const completedRequestIds = requestIds.filter(id => verified.has(id));
    const complete = result.status === 'completed' && completedRequestIds.length === requestIds.length;
    return {sourcePlanId, requestIds, status: result.status === 'validated' ? 'validated' : complete ? 'completed' : 'stopped',
      completedRequestIds, diskDeploymentVerified: false};
  });
}
