import {settleReviewReads} from './settle-review-reads.mjs';
import path from 'node:path';
import { TRACKED_ARCHIVES } from './receipts.cjs';
import {validSwitchPlan} from './owner-switch.cjs';
import serialization from './serialization.cjs';
import localArchivePolicy from './local-archive-policy.cjs';
import { trackedReview, validateBatchSteps, validateRemainderSteps } from './tracked-batch.cjs';

export const CONTEXT_KEYS = ['gameId', 'profileId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds'];
export const ROOTS = ['gamePath', 'stagingPath', 'downloadPath'];
const requestId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(value);
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\x00-\x1f]/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, expected) => object(value) && Object.keys(value).sort().join(',') === [...expected].sort().join(',');
function insist(value, code) { if (!value) throw new Error(code); }
function curated(value, code) {
  try {serialization.safe(value, null, 'parameters');}
  catch {throw Error(code);}
}

export function validateContext(value) {
  insist(keys(value, CONTEXT_KEYS) && id(value.gameId) && id(value.profileId), 'INVALID_PLAN_CONTEXT');
  insist(keys(value.filesystemIds, ROOTS), 'INVALID_PLAN_CONTEXT');
  for (const key of ROOTS) {
    insist(typeof value[key] === 'string' && value[key].length <= 200 && /^[a-z]:[\\/]/i.test(value[key])
      && !/[\x00-\x1f]/.test(value[key]) && typeof value.filesystemIds[key] === 'string'
      && /^\d+:\d+$/.test(value.filesystemIds[key]), 'INVALID_PLAN_CONTEXT');
  }
  // Match the adapter's pure URI/value policy before durable local persistence.
  // This does not access native state or establish credential-overlap admission.
  curated(value, 'INVALID_PLAN_CONTEXT');
  return value;
}

export function hasSwitchGuard(plan) {
  return plan?.version===1 && Array.isArray(plan.steps) && plan.steps.some(step=>step && Object.hasOwn(step,'switchGuard'));
}

export function validatePlan(input, {historical = false} = {}) {
  if (input?.version === 2) {
    const plan = structuredClone(input);
    const remainder = Object.hasOwn(plan, 'remainingOf');
    insist(keys(plan, ['version', 'context', 'initialStateSHA256', 'steps', 'deploy', ...(remainder ? ['remainingOf'] : [])])
      && plan.version === 2 && plan.deploy === null && typeof plan.initialStateSHA256 === 'string'
      && /^[a-f0-9]{64}$/.test(plan.initialStateSHA256), 'INVALID_PLAN');
    insist(validateContext(plan.context).gameId === 'cyberpunk2077', 'INVALID_PLAN_CONTEXT');
    if (remainder) {
      insist(keys(plan.remainingOf, ['planId', 'evidenceSHA256'])
        && [plan.remainingOf.planId, plan.remainingOf.evidenceSHA256]
          .every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)), 'INVALID_TRACKED_BATCH');
      validateRemainderSteps(plan.steps);
    } else validateBatchSteps(plan.steps);
    for (const {requestId, downloadId, modId} of plan.steps)
      curated({requestId, downloadId, modId}, 'INVALID_PLAN_STEP');
    return plan;
  }
  insist(keys(input, ['version', 'context', 'steps', 'deploy']) && input.version === 1, 'INVALID_PLAN');
  validateContext(input.context);
  insist(Array.isArray(input.steps) && input.steps.length <= 100, 'INVALID_PLAN_STEPS');
  if (hasSwitchGuard(input)) {
    insist(validSwitchPlan(input),'INVALID_SWITCH_PLAN');
    for (const step of input.steps) curated(step,'INVALID_SWITCH_PLAN');
    return structuredClone(input);
  }
  // Windows receipt paths alias by case. Legacy non-install v1 journals used
  // exact-case IDs; accept those only while reconstructing their history.
  const legacyIds = historical && !input.steps.some(step => step?.operation === 'install_local_archive');
  const receiptId = value => legacyIds ? value : value.toLowerCase();
  const ids = new Set(), installedIds = new Set(); let activationSeen = false;
  for (const step of input.steps) {
    if (step?.operation === 'download_nexus') {
      insist(keys(step, ['operation', 'requestId', 'nexusModId', 'nexusFileId', 'size', 'sha256', 'reuseOnly'])
        && requestId(step.requestId) && ['nexusModId', 'nexusFileId', 'size'].every(k => Number.isSafeInteger(step[k]) && step[k] > 0)
        && typeof step.sha256 === 'string' && /^[a-f0-9]{64}$/.test(step.sha256) && typeof step.reuseOnly === 'boolean', 'INVALID_PLAN_STEP');
    } else if (step?.operation === 'install_local_archive') {
      insist(keys(step, ['operation', 'requestId', 'archivePath', 'size', 'sha256']) && requestId(step.requestId)
        && input.context.gameId === 'cyberpunk2077' && !activationSeen
        && typeof step.archivePath === 'string' && step.archivePath.length <= 4096 && step.archivePath.endsWith('.zip')
        && /^[a-z]:[\\/]/i.test(step.archivePath) && path.win32.isAbsolute(step.archivePath)
        && !/[\x00-\x1f\x7f]/.test(step.archivePath)
        && Number.isSafeInteger(step.size) && step.size > 0 && step.size <= 64 * 1024 * 1024
        && typeof step.sha256 === 'string' && /^[a-f0-9]{64}$/.test(step.sha256), 'INVALID_PLAN_STEP');
      let expectedId;
      try {expectedId = localArchivePolicy.validateLocalArchiveName(path.win32.basename(step.archivePath));}
      catch {throw Error('INVALID_PLAN_STEP');}
      insist(!installedIds.has(expectedId.toLowerCase()), 'INVALID_PLAN_STEP');
      installedIds.add(expectedId.toLowerCase());
      curated({archivePath: step.archivePath}, 'INVALID_PLAN_STEP');
    } else {
      insist(keys(step, ['operation', 'requestId', 'modIds', 'enabled']) && step.operation === 'set_mods_enabled'
        && requestId(step.requestId) && typeof step.enabled === 'boolean' && Array.isArray(step.modIds)
        && step.modIds.length > 0 && step.modIds.length <= 100 && step.modIds.every(id)
        && new Set(step.modIds).size === step.modIds.length, 'INVALID_PLAN_STEP');
      curated({modIds: step.modIds}, 'INVALID_PLAN_STEP');
      activationSeen = true;
    }
    insist(!ids.has(receiptId(step.requestId)), 'DUPLICATE_REQUEST_ID'); ids.add(receiptId(step.requestId));
  }
  if (input.deploy !== null) {
    insist(keys(input.deploy, ['requestId']) && requestId(input.deploy.requestId), 'INVALID_DEPLOY_STEP');
    insist(!ids.has(receiptId(input.deploy.requestId)), 'DUPLICATE_REQUEST_ID');
  }
  insist(input.steps.length > 0 || input.deploy !== null, 'EMPTY_PLAN');
  // Detach the queue from caller changes while asynchronous checks are pending.
  return JSON.parse(JSON.stringify(input));
}

export function validReviewedCounts(operation, counts) {
  const route=TRACKED_ARCHIVES.find(row=>row.install===operation);
  return !!route && keys(counts,['payloadFilesVerified','documentFiles'])
    && Number.isSafeInteger(counts.payloadFilesVerified) && counts.payloadFilesVerified>0
    && Number.isSafeInteger(counts.documentFiles) && counts.documentFiles>=0 && counts.documentFiles<=8
    && counts.payloadFilesVerified+counts.documentFiles<=route.maxEntries;
}

export function planQueue(input, options) {
  const plan = validatePlan(input, options);
  if (plan.version === 2) {
    return plan.steps.map(({operation, sourceSHA256, archiveGenerationSHA256, ...parameters}) => resolvePlanItem(
      {operation, args: {...plan.context, ...parameters}, sourceSHA256, archiveGenerationSHA256}, plan.initialStateSHA256));
  }
  const queue = plan.steps.map(({operation, ...parameters}) => ({operation, args: {...plan.context, ...parameters}}));
  if (plan.deploy !== null) queue.push({operation: 'deploy_mods', args: {...plan.context, requestId: plan.deploy.requestId}});
  return queue;
}

// Only a tracked item's state pin can advance. Keep the approved source
// outside the single-install arguments and never mutate the original queue.
export function resolvePlanItem(item, stateSHA256) {
  if (!Object.hasOwn(item, 'sourceSHA256')) return item;
  const reviewSHA256 = trackedReview(item.operation, item.sourceSHA256, stateSHA256);
  return {...item, args: {...structuredClone(item.args), reviewSHA256}};
}

// Independent, read-only observations only. Drain in-flight calls on refusal.
// A second phase (e.g. original hashes) requires the whole group's receipts.
export async function groupedReviewReads(items,first,second) {
  insist(Array.isArray(items) && items.length>0 && items.length<=8,'INVALID_REVIEW_BATCH');
  for(let i=0;i<items.length;i++)insist(Object.hasOwn(items,i),'INVALID_REVIEW_BATCH');
  items=items.slice();
  const values=[];
  async function phase(group,offset,read) {
    const settled=await settleReviewReads(group.map(async(item,i)=>read(item,offset+i)));
    const failure=settled.find(row=>row.status==='rejected');
    if(failure) throw failure.reason;
    return settled.map(row=>row.value);
  }
  for(let offset=0;offset<items.length;offset+=3) {
    const initial=await phase(items.slice(offset,offset+3),offset,first);
    values.push(...(second?await phase(initial,offset,second):initial));
  }
  return values;
}
